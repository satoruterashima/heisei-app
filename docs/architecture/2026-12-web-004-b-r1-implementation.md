# WEB-004-B-R1 実装記録（認証フロー完成・セキュリティ強化）

対象ブランチ: `claude/heisei-web-004-b`（開始 72752e6）。すべてモック環境。Firebase実接続・実SMS・実メールは行っていない。

## 1. 認証証拠のDB反映（migration 0010、0009は無変更）
- `user_verifications.evidence_at` を追加。レベルは**証拠からのみ**計算（L1=メール、L2=メール+電話+年齢自己申告、L3=+年齢確認、L4=+本人確認）。
- `heisei_sync_identity_evidence`: 検証済み (issuer, subject) の証拠だけを反映。他アカウント・他issuerの証拠は適用できない。古い／同時刻の証拠は無視。メール未確認化でレベルを下げる。停止アカウントは拒否。失効境界以前の資格情報は拒否（同一秒も拒否＝fail closed）。
- `heisei_declare_age`: メール証拠が前提。`age_self_declared` のみ記録し、L3には届かない。
- `heisei_claim_phone` は証拠記録後にレベルを再計算。
- 内部関数は PUBLIC から EXECUTE 不可、アプリロールはテーブル直接参照不可（RLS有効・ポリシー無し）。ロールバック手順は migration 冒頭に記載。
- **ローカルにPostgreSQLが無いため、0010の実行検証はCIのみ**（`tests/auth-evidence.postgres.integration.test.ts`、`scripts/test-api-postgres-local.sh`）。

## 2. メール確認・パスワード再設定
- BFF: `POST /api/auth/email/resend`（`mail` 5/時）、`POST /api/auth/password-reset`（常に202、`reset` 5/時）、`GET /api/auth/status`。
- `/auth/action`: `oobCode` を1回だけ読み、即 `history.replaceState` でURLから除去。`continueUrl` は無視。`noindex`、`referrer: no-referrer`。
- 状態はサーバ側のみ。localStorage/sessionStorage/IndexedDB/Cache は使わない（実ブラウザで確認）。

## 3. プロバイダー失効の永続化
- `provider_revocations` 台帳（要求→リース→完了/失敗、指数バックオフ最大1時間）。古い要求の完了は新しい要求を閉じない。
- 「全端末ログアウト」は台帳記録 → セッション失効 → プロバイダー失効の順。`runProviderRevocationBatch` が管理者権限側で完了させる。

## 4. 電話・年齢（モック）
- 電話はモック送信のみ（`HEISEI_TEST_AUTH=1` かつ非本番）。実SMSは未実装・未接続。
- 年齢自己申告は年齢確認でも本人確認でもない（画面にも明記）。

## 5. 実ブラウザ検証（隔離プロファイル、モック）
- Next.js dev と vinext dev（workerd）で、登録→確認メール→`/auth/action`→再ログインでの反映→年齢自己申告→電話（誤コード拒否→正コード）→全端末ログアウト（401）を確認。レベルは2（email/phone/age_self）。
- 確認項目: URLからコード除去、各ストレージ0件、no-store、Cookie（JS不可視）。**実HTTPSのSecure Cookieは NOT RUN**（HTTP localhostのため）。

## 6. 既知の制約
- 同一秒の資格情報は失効境界で拒否される（安全側）。失効直後の再ログインは次の秒以降。
