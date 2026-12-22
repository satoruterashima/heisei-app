# WEB-004-B Firebaseアダプターと認証フロー（実装記録）

作成: 2026-12-23。範囲はローカル実装と隔離検証。**Firebaseの実プロジェクト作成・契約・実接続・実SMS・実メール送信は一切していない。**

## 1. 実装したもの

| 領域 | 実装 | 場所 |
|---|---|---|
| IDトークン検証 | RS256署名、`iss`＝`https://securetoken.google.com/<project>`、`aud`＝project、`exp`／`iat`、`auth_time`必須（未来・`iat`より大幅に後は拒否）、`sub`（空・129文字以上・前後空白を拒否）、サインイン方式の許可リスト（既定は`password`のみ。匿名・custom拒否） | `packages/auth/src/firebase.ts` |
| 公開鍵 | 固定URL（`FIREBASE_JWKS_URL`）のみ。設定やトークンからURLは取らない。kidキャッシュ、未知kidは1回更新、1秒の連続ミス抑制、取得失敗は`unavailable`（キャッシュ期限後は古い鍵も使わない＝fail-closed） | 同上＋`jwt.ts` |
| 確認状態 | `email_verified`、電話は`phone_number`クレームの存在（Firebaseにboolean claimが無いため） | `jwt.ts`の`phoneNumberImpliesVerified` |
| 更新 | 固定URLのSecure Token APIへ。終了系エラー（`TOKEN_EXPIRED`等）は`rejected`、障害・不明は`unavailable`。返却IDトークンを再検証し、`user_id`と`sub`の一致を要求 | `firebase.ts` |
| アカウント状態・全端末失効 | `FirebaseAdminPort`（管理者認証情報が必要なため**ポートのみ**）。無い場合は`accountState`＝`active`（HEISEI DBが正）、`revokeUser`は`unavailable` | `firebase.ts`、`provider.ts`（`revokeUser?`を追加） |
| セッション連携 | 全端末ログアウト・停止で`revokeUser`を呼ぶ。失敗しても**HEISEI側の失効（世代番号）は完了**し、結果は`pending`。通常ログアウトは事業者を呼ばない | `session-service.ts` |
| ブラウザ | FirebaseのSDKではなく**REST**（メモリのみ・固定2ホスト・`credentials:'omit'`）。交換後に資格情報を破棄（`HeldCredential`） | `apps/web/lib/auth/firebase-client.ts` |
| 画面 | 既存`AuthPanel`にメール／パスワード形式を追加（Firebase設定時のみ）。パスワード再設定の依頼 | `components/auth/auth-panel.tsx` |
| 実行時配線 | `HEISEI_AUTH_PROVIDER=firebase`＋3変数が揃い、APIがHTTPSの時のみ有効。それ以外は従来どおり「利用不可」。本番でテスト認証は使われない | `lib/auth/firebase-runtime.ts` |
| CSP | `connect-src`に`identitytoolkit.googleapis.com`と`securetoken.googleapis.com`のみ（Firebase時のみ）。script／frame／imgは開けない。`unsafe-inline`・ワイルドカード無し | `lib/security-headers.ts` |
| 認証レベル | 証拠表を1箇所に（`REQUIRED_EVIDENCE_BY_LEVEL`）。事業者が証明できるのはメールと電話のみ。年齢・本人確認は別事業者が必要 | `packages/auth/src/auth-level.ts` |
| SMS | 送信・bot検査・カウンタ・コード保管・番号保持の**ポート**と、費用攻撃対策（IP／アカウント／番号／再送間隔／日次全体上限／障害時送信拒否）。送信実装は無し | `packages/auth/src/sms-verification.ts` |

### SDKを使わない理由
Firebase JS SDKの既定はIndexedDB等へのログイン状態の永続化で、メモリのみにするには設定と検証が要る。RESTにすると、(1) 永続化の経路が存在しない、(2) CSPが`connect-src`2ホストだけで済む、(3) Workers／vinextの互換性を気にしなくてよい、(4) 依存が増えない（lockfile無変更）。トレードオフ: reCAPTCHA／電話認証のUI部品は使えない。電話認証はSMS境界（上記）の将来の送信実装で扱う。

## 2. 認証フローの状況

| フロー | 状態 |
|---|---|
| メール登録・ログイン | 実装（クライアント＋BFF交換＋アダプター）。模擬のみで検証 |
| メール確認の送信・コード適用 | クライアント関数まで（`sendVerificationEmail`／`confirmEmail`）。確認用ページは**未作成**（Firebaseのアクション用URL設定が要るため、実接続の承認後） |
| 確認状態の再取得 | 再サインインで新しいIDトークンの`email_verified`を得る（クライアント関数あり）。**DBの証拠（`user_verifications`）への反映は未実装**（後述） |
| パスワード再設定 | 依頼（画面あり）・コード適用（クライアント関数）。確認用ページは未作成 |
| ログアウト／全端末ログアウト | 既存。全端末は事業者側失効を追加（管理者認証情報があれば） |
| 重要操作の再認証 | 既存の10分ルール＋再ログイン（新しい`auth_time`）。新たな実装は不要 |

## 3. 実接続に必要なもの（CEO承認後）

| 項目 | 内容 | 費用が発生しうる条件（金額は公式で要確認） |
|---|---|---|
| Google Cloud／Firebaseプロジェクト | プロジェクトID、メール／パスワードの有効化、匿名・他方式の無効化 | プロジェクト作成自体は無料枠から。Identity Platformへのアップグレード（請求先アカウントの紐付け）が必要になる構成では従量課金 |
| 変数 | `HEISEI_AUTH_PROVIDER=firebase`、`FIREBASE_PROJECT_ID`、`FIREBASE_WEB_API_KEY`（公開識別子）、`HEISEI_API_BASE_URL`（HTTPS）。API側は検証する発行者・audienceの設定 | なし |
| 管理者権限 | サービスアカウント（アカウント参照・更新、リフレッシュトークン失効）。**未実装**：サービスアカウントのJWTをWeb Cryptoで署名してトークンを得る処理＋鍵のSecret管理 | なし（権限管理のみ） |
| メール送信 | 確認・再設定メールの文面・送信元の承認 | 標準テンプレートは無料枠。独自ドメイン送信はSMTP等の別契約 |
| SMS | 送信元・文面・対象国・予算 | **SMS 1通ごとに従量課金**。不正利用で青天井になりうる（対策は§4、判断は別紙） |

## 4. 残存リスクの切り分け

| 項目 | 今回対応 | 将来対応 |
|---|---|---|
| 認証処理中の失効競合 | 変更なし（R2で`authenticate()`の入口側は是正済み。`touch()`後に確定した停止は、その1リクエストが完了しうる——設計書§14） | 重要書き込みは既にDB側ガード（`heisei_assert_account_active`） |
| 全端末ログアウトとDB書き込み | 生成番号方式を維持。事業者失効は`pending`として可視化 | 新規ID発行後の旧トークンは`authTime`で拒否済み。DB書き込みの競合は既存ガードで担保 |
| 複数issuer | しない（ADR-0005の複合ユニーク制約方針のまま） | 別マイグレーション＋RLS移行 |
| 依存の既知脆弱性 | 新規依存なし（lockfile無変更） | `pnpm audit`の網羅は別タスク |
| SMS費用攻撃 | 境界と上限機構を実装。値は未決定 | 値の確定、Turnstile等の導入、送信実装 |
| ブラウザ永続化 | RESTクライアント＋テストで禁止（ストレージAPI・Firebase SDKの使用を静的に検査） | — |
| 事業者障害時の認証不能 | 既存セッションは影響を受けない（更新時のみ`unavailable`）。新規サインインは拒否（fail-closed） | 状態表示・メンテナンス表示、復旧手順 |

## 5. 未実装（意図的）と理由

1. **メール確認のDB反映（L1）**: `heisei_register_account`は新規作成時のみ証拠を書く。確認後に再ログインしても`user_verifications`は変わらず、レベルは上がらない（安全側）。反映には、DB関数の変更（新マイグレーション）とAPI経路が要る。実PostgreSQLでの検証（CI）が必要なため、承認後の別タスクにした。
2. 管理者ポートの実体（サービスアカウント）。
3. 確認メール・再設定のアクション用ページ。
4. 電話確認の画面と送信実装、年齢自己申告の記録・画面。
5. `AccountDirectory.identitiesOf`のPostgres実装（全端末失効の事業者側呼び出しに必要。無い間は`pending`）。

## 6. 検証の注意
鍵は試験内で生成した。FirebaseのJWKS・Secure Token・Identity Toolkitは**実物と照合していない**（レスポンス形式は公式文書の記載に基づく想定）。実接続の承認後、テスト用プロジェクトで契約試験を再確認すること。
