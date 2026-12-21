# ADR-0005: 認証事業者 — Firebase Authentication / Identity Platformを採用する方針

状態: **ACCEPTED（方針のみ。CEO承認 2026-12-22、HEISEI-WEB-004-A-R1）**
関連: [認証事業者の比較調査](../architecture/2026-12-auth-provider-comparison.md)、[認証・アカウント基盤](../architecture/2026-12-web-auth-foundation.md)、[セッション設計](../architecture/2026-12-session-store-design.md)

## 決定

1. 認証事業者はFirebase Authentication / Identity Platformを採用する方針とする。
2. 認証データの国内保存は必須としない（`資料/V2/`に国内保存の要件は見つかっていない。[比較調査 7.4](../architecture/2026-12-auth-provider-comparison.md)）。
3. 事業者との接続境界（`AuthProvider`）は維持する。Firebase固有の処理はアダプターに閉じ込める。
4. DBはNeon PostgreSQL（ADR-0003）、Web実行基盤はvinext（ADR-0004）を継続する。
5. セッション期限を正式に採用する。

| 項目 | 値 | 備考 |
|---|---|---|
| アイドル期限 | 7日 | 認証済みの利用者操作でのみ延長。状態確認の通信とトークン更新では延長しない |
| 絶対期限 | 30日 | 延長しない |
| 重要操作の再認証 | 認証から10分以内 | 事業者が署名したauth_timeを使う。トークンの発行時刻、更新時刻は使わない |

環境変数で値を変えられるが、不正値は既定値に戻し、上限は90日とする。

## この決定に含まれないこと（CEO未承認のまま）

- Firebase/Google Cloudの契約、アカウント登録、プロジェクト作成、実接続、実SMS送信、費用
- 年齢確認事業者の選定（認証事業者とは別の調達）
- 電話番号の再割り当て時の解放条件
- 本番公開

## 影響

- IDトークンのissuerは `https://securetoken.google.com/<プロジェクトID>`、audienceはプロジェクトID。署名鍵はJWKSではなくX.509証明書の配布（`securetoken@system.gserviceaccount.com`）で、アダプター側で扱う。値は接続時に公式資料で確認する。
- FirebaseのIDトークンとOAuthアクセストークンは別物。HEISEIはIDトークンを検証し、アクセストークンをセッションの根拠にしない。
- Identity Platformは米国のみに保存される（比較調査）。プライバシーポリシーへの記載が必要で、WEB-004-Bの前提とする。

## 代替案

Cognito（東京）。国内保存が必須になった場合の候補として比較調査に残す。切り替えには改めて承認が必要。
