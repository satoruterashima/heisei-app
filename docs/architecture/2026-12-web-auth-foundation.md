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
- **R1（2026-12-22）**: APIとDBの識別を (issuer, subject) に変えた。`PostgresIdentityRecordStore.findByIdentity(issuer, subject)` は `auth_identities` を経由し、RLSは `app.auth_issuer` と `app.auth_subject` の両方が一致する行だけを見せる。issuerもsubjectも署名検証済みトークンのclaimsだけから取り、リクエスト本文は読まない（`POST /api/v1/account/register`）。
- 旧来の `profiles.auth_subject` だけを持つ行は、対応行が無いので**ログインできない（fail-closed）**。issuerを推測して付けない。移行は運営が issuer を明示して `heisei_backfill_legacy_identities(issuer)` を実行する（オーナー権限のみ、アプリのロールには権限が無い）。
- 登録関数は、同じsubjectが `profiles.auth_subject` にある場合は旧来の行との衝突として拒否する（`identity_conflict`）。
- FirebaseのIDトークン（`token_use` 相当の確認、`aud`＝プロジェクトID、`iss`＝`https://securetoken.google.com/<プロジェクトID>`、`auth_time` 必須）とOAuthアクセストークンは別物で、アクセストークンは受け付けない。署名鍵はX.509証明書の配布で、アダプター側（WEB-004-B）で扱う。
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

## 7. 停止と失効（R1）

| 状態 | 正（source of truth） | 役割 |
|---|---|---|
| アカウントの状態（active / suspended / banned） | **DB**（`profiles.account_status`） | 判断の記録。APIは毎回DBから読む |
| `UserSessionsDO` の無効化・世代 | セッションの失効 | 判断を**伝える**だけ。判断はしない |

- 停止は2段階: ①`heisei_set_account_status`（DB、監査ログ付き）→ ②`UserSessionsDO.setDisabled`（世代を進めて旧セッションを失効）。②が失敗しても①は取り消さない。`suspend` は `pending` を返し、同じ呼び出しの再実行で完了する。その間もAPIはDBの状態でアカウントを拒否する。
- 停止の解除も世代を進める。停止前のセッションが復活することはない（再ログインが必要）。
- 通常のログアウト（そのセッションだけ）、全端末ログアウト（世代を進める）、停止（DB＋世代）は別の操作。通常ログアウトで事業者側のユーザー単位の失効は使わない。
- 重要な書き込みは、同じトランザクションで `heisei_assert_account_active(user_id)`（`SELECT … FOR SHARE`）を呼ぶ。状態変更の `UPDATE` はその行ロックを待つので、「確認した直後に停止された書き込み」と「停止後に始まった書き込み」のどちらも、DBが直列化する。プロフィール更新はこの関数を使う。外部のDOを確認しただけでは原子的とは見なさない。
- 順序の保証: 停止のコミット前に確認を通った書き込みは、その停止より前に完了する。停止のコミット後に始まる書き込みは拒否される。全端末ログアウト（DOだけの操作）とDB書き込みの間には、同様のDB側の保証は無い（`withCriticalSession` の直前確認までの保証）。

## 8. 期限・レート制限・ヘッダー（R1）

- 期限（CEO承認）: アイドル7日（認証済みの利用者操作でのみ延長。状態確認の通信とトークン更新では延長しない）、絶対30日（延長しない）、重要操作は認証から10分以内（プロバイダーの `auth_time` を使う。更新時刻は使わない）。
- レート制限: `RateLimitDO`（固定ウィンドウ、永続）。スコープは challenge（20回/10分）・login（10回/10分）・register（5回/60分）・refresh（セッションごと6回/分）で、全体の上限（challenge 2,000 / login 1,000 / register 300）も併用する。カウンターに到達できない場合は拒否する。呼び出し元は `cf-connecting-ip`（`HEISEI_TRUST_CF_CONNECTING_IP=1` のときだけ）で、`x-forwarded-for` などクライアントが書けるヘッダーは無視する。信頼できるIPが無いときは全員で1つのバケットを共有する（安全だが粗い）。
- SMS費用攻撃への対策（設計のみ、送信しない）: 電話番号・アカウント・端末・IPごとの回数上限、日次・月次の全体予算とアラート、送信先を日本の携帯番号に限定、登録・SMS送信の前にbot対策（Turnstile等、CEO承認後）を挟む。
- CSP: リクエストごとのnonceで`script-src`（`unsafe-inline`・`unsafe-eval`なし、開発のみ`unsafe-eval`）、`style-src 'self'`、外部オリジンなし。`proxy.ts`がnonceを作り、Next.jsとvinextの両方で動作を確認した。そのため`next/image`（インラインstyleを出す）はヘッダーのロゴでは使わない。

## 9. 未実装（WEB-004-B以降の候補）

- 実事業者のアダプター、ブラウザ側SDK、メール確認・SMS確認の実処理
- 停止処理（`suspend`）を呼ぶ管理側の経路（APIの管理機能）
- SMS費用攻撃の実装（設計のみ）
- 18歳以上の自己申告
