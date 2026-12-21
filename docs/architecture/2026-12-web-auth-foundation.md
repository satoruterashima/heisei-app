# Web認証・アカウント基盤（HEISEI-WEB-004-A）

外部の認証事業者には接続していない。本番ビルドでは登録・ログインは「利用できません」になる。

## 1. 責務の分担

| 担当 | 内容 |
|---|---|
| 認証事業者（未選定） | 本人がサインインしたことの証明、メール確認、SMS送信と確認、トークンの発行と更新 |
| HEISEI | 内部アカウント、認証レベルL0〜L4、ロール、アカウント状態、Block、通報、Quota、セッション |

確認状態は別々に扱う。メール確認、電話番号確認、18歳以上の自己申告、年齢確認、本人確認は互いに代用しない。認証レベルの定義と `DatabaseIdentityLoader` の証跡要件は変更していない。

## 2. 事業者との境界（`packages/auth/src/provider.ts`）

`AuthProvider` は、検証（`verifySignIn`）、更新（`refresh`）、失効（`revokeSession` と `revocationScope`）、アカウント状態（`accountState`）を分けて持つ。

- `revocationScope` が `session` の事業者だけ、通常ログアウトで事業者側を失効させる。`user`（ユーザー単位の失効）は通常ログアウトでは使わない。
- 鍵の取得方法は事業者アダプターの責務。JWKSを使う場合は `JwksJwtVerifier` を使う。issuerとJWKS URLはサーバー設定であり、リクエストやトークンからは取らない。
- `JwksJwtVerifier` に `audienceClaim`（`aud` / `client_id`）と `requiredClaims`（例 `token_use`）を追加した。許可アルゴリズムはRS256のみ。
- テスト用の偽事業者は `apps/web/lib/auth/testing/`。本番ビルドには含めない。

事業者を接続するときに確認すること（一般知識に基づくため、公式資料で要確認）: Firebase IDトークンとGoogle OAuthアクセストークンは別物であること。Cognitoのアクセストークンは `aud` を持たず `client_id` と `token_use` を使うこと。更新トークンの失効単位。

## 3. アカウントの識別（`0009_account_identity.sql`、移行案）

- 内部ID（`profiles.id`）と外部ID（issuer, subject）を分け、`auth_identities` で対応付ける。
- メールアドレスの一致で統合しない。
- 現行APIは `profiles.auth_subject` だけで検索するため、同じsubjectが既にあれば登録を拒否する。複数issuerを併用する前に、APIの検索を (issuer, subject) に変える必要がある。
- 既存の行はissuerが分からないので自動では埋めない。
- 登録関数は同じ (issuer, subject) に対して冪等で、並行実行はadvisory lockと一意制約で直列化する。
- 電話番号は保存しない。正規化した番号の鍵付きHMACだけを `phone_claims` に保存し、部分一意索引で重複を防ぐ。
- 鍵の交換中は新旧両方のdigestを作る。旧鍵を廃止できるのは、全件に新鍵のdigestが付いた後（平文がないため再確認が必要）。
- HMAC鍵はSecretsで管理し、DBと同じ場所に置かない。鍵が漏れると番号は総当たりで復元できる。
- 番号の再割り当て（解約後に別人が取得）は `released_at` を記録して解放する。解放の条件と手順は未決定。

## 4. セッション

| Durable Object | 持つもの |
|---|---|
| `SessionDO`（セッションごと） | アカウントID、世代、期限、確認状態、上流トークン、更新用の秘密 |
| `UserSessionsDO`（アカウントごと） | 世代番号、無効フラグ、セッション一覧 |
| `OneTimeDO` | 使い捨てのチャレンジ、交換済み資格情報 |

- セッションIDは256bitの乱数。Objectの名前はそのSHA-256。サインインのたびに作り直す。
- 認証のたびに期限と世代番号と無効フラグを確認する。世代番号はキャッシュしない。
- 全端末ログアウトと停止は世代番号を1回書き換える。個々の `SessionDO` の削除は後片付けで、失敗しても有効にはならない。
- 失効したIDには墓標を残し、遅れて届いた書き込みで復活しないようにする。
- 期限はアクセス時に判定する。alarmは容量の回収だけに使う。
- 更新は1件ずつ。事業者の応答を待つ間に失効した場合、結果は保存しない。
- DOが失敗した場合は認証済みにしない（503）。Cookieは残し、再試行できるようにする。
- 期限は暫定値（アイドル7日、絶対30日）。`HEISEI_SESSION_IDLE_SECONDS` と `HEISEI_SESSION_ABSOLUTE_SECONDS` で変更できる。CEO未承認。

## 5. BFFとブラウザ

- Cookie: `__Host-heisei_session`、HttpOnly、Secure、SameSite=Strict、Path=/、Domainなし。ローカルのhttpだけ `heisei_session`（Secureなし）。
- 状態を変える操作はOriginの完全一致を必須にする。`APP_ORIGIN` が未設定、不正、ローカル以外のhttpなら500。
- サインインはチャレンジ（5分、1回限り、同じブラウザのCookieと一致）を必須にする。資格情報は認証から5分以内で1回限り。
- 認証関係の応答は `Cache-Control: no-store`。Service Workerは何も保存しない。
- ブラウザの永続ストレージにトークンを置かない。将来Firebase SDKを使う場合はメモリ内の永続化を指定し、BFFへ渡した後に破棄する。
- 重要な操作は `withCriticalSession` を使う。認証から10分以内（提案値）であることと、書き込み直前の再確認を求める。

DB上のアカウント停止はセッションへ自動では反映されない。停止する側が `suspend` を呼ぶ必要がある。

残る隙間: 再確認とDBのコミットの間に失効した場合は、この仕組みでは検出できない。重要な書き込みは、DB側で同じトランザクション内にアカウント状態を確認する必要がある。

## 6. 開発用の認証

`HEISEI_TEST_AUTH=1` かつ開発ビルドのときだけ、偽事業者のテストアカウントが使える。`next build` と `vite build` の出力にはこの経路が含まれない。

```powershell
cd apps/web; $env:APP_ORIGIN='http://localhost:3000'; $env:HEISEI_TEST_AUTH='1'; pnpm dev
```

## 7. 未実装（WEB-004-B以降の候補）

- 実事業者のアダプター、ブラウザ側SDK、メール確認・SMS確認の実処理
- `apps/api` 側の登録・識別エンドポイントと、BFFから使う `AccountDirectory` の実装
- 停止処理（`suspend`）を呼ぶ管理側の経路
- 登録・ログインのレート制限（IP・端末単位）
- CSPなどのセキュリティヘッダー
- 18歳以上の自己申告
