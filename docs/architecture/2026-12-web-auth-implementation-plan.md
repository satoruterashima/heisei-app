# Web認証・API境界 実装計画（2026-12確定版）

作成日: 2026-12-11
作成: Claude Code（HEISEI-WEB-002 Phase 4）
位置づけ: `docs/architecture/2026-11-09-web-auth-api-boundary.md`（草案、HEISEI-WEB-001）を実装可能な水準まで具体化したもの。11月版は削除せず残す。本書も`docs/index.md`の優先順位では第5順位の草案のままであり、正式仕様・ADRではない。**本フェーズでは実際の認証サービス接続・Secret設定・本番セッション発行は一切行っていない。**

---

## 0. 今回新たに確認した前提（重要・未記録だった事実）

11月版作成時には明記していなかったが、今回のコード再確認で判明した事実：

- **`packages/auth`はJWT検証専用であり、JWT発行（ログイン）の実装はこのリポジトリのどこにも存在しない。** `apps/api`・`apps/mobile`を`grep`で検索しても`login`/`signin`/`/auth/`相当の実装は0件（確認済み）。既存のVitestテスト（例: `tests/postgres-api.integration.test.ts`の`signedToken()`）は、テスト専用に自前のRSA鍵ペアでJWTを署名しているだけで、実際の発行者（IdP）は存在しない。
- これは`.claude/rules/project.md`の「未選定: SMS認証・年齢確認事業者」と整合する事実だが、**Web固有の問題ではなくExpo側も含めたプラットフォーム全体の未解決事項**であることを明記しておく。
- したがって、本書が設計する「BFFセッション」は**「どこかでJWTが発行された後、それをどうCookieセッションに変換してWebで安全に使うか」**を扱うものであり、**JWTそのものの発行方法（認証事業者選定、SMS/メール認証フロー）は本書のスコープ外**。この点はCEOの未決定事項（project.md）の解決を待つ。

## 1. Cookie設計（確定、11月版から変更なし）

| 属性 | 値 |
|---|---|
| 名前 | `heisei_session`（`apps/web/lib/session-cookie.ts`の`SESSION_COOKIE_NAME`） |
| `HttpOnly` | 必須 |
| `Secure` | 必須（ローカルhttp開発時のみ例外） |
| `SameSite` | `Strict` |
| 値 | 不透明なセッションID（`crypto.randomUUID()`）のみ。JWT本体・userIdは**絶対に含めない** |

実装: [`apps/web/lib/session-cookie.ts`](../../apps/web/lib/session-cookie.ts)

## 2. セッションストアの確定（11月版の「未決定」を解消）

11月版は「Durable Objects / KV / DB、どれを使うかは未決定」としていたが、本書で**Durable Objects方式を推奨として確定**する。

| 比較観点 | Durable Objects（推奨） | Workers KV | 独自DBテーブル |
|---|---|---|---|
| 即時失効（ログアウト） | ✅ 単一インスタンスで強整合、即座に反映 | ❌ 最大60秒程度の伝播遅延があり得る（ログアウト後も旧セッションが有効に見える窓が生じる） | ✅ 強整合だが、既存`packages/database`のNeon/Postgres接続オーバーヘッドが毎リクエスト発生 |
| 既存実装との一貫性 | ✅ `packages/domain`の`DurableObjectQuotaStore`と同じパターンを踏襲できる | - | - |
| TTL処理 | `alarm()`による能動的失効が可能 | ネイティブTTLサポートあり | 自前で期限切れクリーンアップが必要 |
| 運用コスト | Cloudflare Workers無料枠内で小規模なら収まる見込み（実測は未実施） | 同上 | Neon接続のレイテンシが載る |

**推奨**: 本書のプロトタイプ（4節）は`InMemorySessionStore`（開発・契約テスト専用のモック）だが、実装時は`SessionRecord`を1セッション1 Durable Objectインスタンス（または`userId`単位でまとめる方式も検討可）として永続化する`SessionDurableObject`に置き換えることを推奨する。**最終決定はCEO/CTOが行う**（Workers KVの運用簡易性を優先する選択肢も残る）。

## 3. CSRF / Origin検証 / CORS

- **CSRF**: `SameSite=Strict`を一次防御、`Origin`ヘッダー検証（`apps/web/lib/origin-guard.ts`の`checkSameOrigin`）を二次防御とする二重防御。すべての状態変更BFFルート（POST/PUT/PATCH/DELETE）はこの順でチェックする：① Origin検証 → ② セッションCookie検証 → ③（実装時）認可確認。
- **CORS**: `apps/api`（Hono）側に**Web用のCORS許可を追加しない**ことを推奨する。BFF方式を採用する限り、ブラウザは`apps/api`を直接呼ばず、常にNext.jsサーバー経由（サーバー間通信）になるため、Hono側のCORS設定は変更不要（既存のExpo向けBearer JWT契約をそのまま維持）。これはアーキテクチャ上「ブラウザから直接Honoを叩けない」ことを保証する境界そのものでもある。
- **`APP_ORIGIN`環境変数**：Origin検証の比較対象。`NEXT_PUBLIC_`を付けないサーバー専用の実行時変数（付けるとビルド時に値が埋め込まれる。HEISEI-WEB-003で変更）。デプロイ時に設定必須とし、未設定の場合は`500`で失敗する実装にしている（フェイルクローズ、`apps/web/app/api/auth/logout/route.ts`等を参照）。

## 4. 実装したプロトタイプ（モックのみ、実認証・実API接続なし）

以下を新規作成し、Vitestによる契約テストで検証した。**`apps/api`への実際の通信、`packages/auth`との接続、実認証プロバイダへの接続は一切行っていない。**

| ファイル | 役割 |
|---|---|
| `apps/web/lib/session-store.ts` | `SessionStore`インターフェースと`InMemorySessionStore`（開発/テスト専用モック、コメントで明記） |
| `apps/web/lib/session-cookie.ts` | Cookie属性の定数・ヘルパー |
| `apps/web/lib/origin-guard.ts` | Origin検証ヘルパー |
| `apps/web/app/api/auth/mock-login/route.ts` | **開発専用モック**：実認証なしでセッションを作成（本番では実認証プロバイダ連携後のコードに置き換える） |
| `apps/web/app/api/auth/logout/route.ts` | セッション破棄＋Cookie削除、Origin検証付き |
| `apps/web/app/api/auth/session/route.ts` | ログイン状態確認のみ返す（`Cache-Control: no-store`） |
| `apps/web/app/api/bff/example-action/route.ts` | 認証済み状態変更ルートの雛形（Origin検証→セッション検証の順序のみ実証。実際の`apps/api`呼び出しはコメントで示すのみで未実装） |
| `apps/web/tests/bff-session.contract.test.ts` | 契約テスト（5節） |

## 5. 契約テストの内容

`apps/web/tests/bff-session.contract.test.ts`で以下を検証（実行結果は最終報告の品質検証一覧を参照）：

1. ログイン時のSet-CookieがHttpOnly/Secure/SameSite=Strictを持ち、**bearerTokenやuserIdの値そのものを一切含まない**こと。
2. ログイン→セッション確認（true）→ログアウト→セッション確認（false）が**遅延なく即座に反映**されること（2節の即時失効要件の検証）。
3. Origin未指定・Origin不一致の状態変更リクエストが403で拒否されること。
4. セッションCookie無しの状態変更リクエストが（Originが正しくても）401で拒否されること。

## 6. 既存の認可処理・block/report/quota制御との整合性

- 認可ロジック（`packages/auth/src/access-policy.ts`, `visibility.ts`）は本フェーズで一切変更していない。Web側のBFFは「Cookie↔セッション↔bearerToken」というトランスポート層のみを追加し、認可判断はこれまで通りapps/api側（`AccessPolicyService`）に委ねる設計を維持する。
- block/report/quotaの各制御（`packages/database`のRLS、`packages/domain`のquota、`PostgresBlockMutationStore`等）には一切触れていない。

## 7. Issue #44（公開プロフィールAPI）との接続方針

- `packages/auth/src/visibility.ts`の認可ロジックは実装・テスト済みだが、`apps/api/src/index.ts`に対応するGETルートが存在しない（HANDOFF-002/WEB-001時点で確認済み、今回のコード確認でも変化なし）。
- 実装順序案：① `apps/api`に`GET /api/v1/profiles/:userId`等の公開プロフィール取得ルートを追加（`visibility.ts`の`evaluateUserVisibility`を呼ぶ）→② `apps/web`に`app/api/bff/profile/[userId]/route.ts`相当を追加し、本書のセッション機構経由で①を呼ぶ→③ Server Componentからそれを利用する画面を実装。
- 本フェーズでは①②③のいずれも実装していない（4節のプロトタイプは「仕組みの実証」のみで、Issue #44本体の実装は次期Issueとして別途提案する、最終報告11章参照）。

## 8. 未決定・持ち越し事項（CEO/CTO確認が必要）

- **JWT発行（ログイン）フロー自体が未実装**（0節）。認証事業者選定（project.md「未選定」）が決まらない限り、本書のBFF設計を実際の「ログイン」に接続できない。
- セッションストアの最終実装先（2節：Durable Objects推奨だがKVも選択肢）。
- セッションの有効期間: **2026-12-22 CEO承認**（アイドル7日、絶対30日、重要操作10分。[ADR-0005](../adr/0005-auth-provider-firebase.md)）。24時間は旧プロトタイプの仮置き。
- 認証事業者: **2026-12-22 CEO決定**（Firebase Authentication / Identity Platform採用方針）。契約・登録・実接続・実SMSは未承認。
- Supabase/Neon不一致（`docs/architecture/2026-12-database-decision-report.md`参照、本書では解消していない）。
- OAuth等の外部IdP導入時のCookie SameSite緩和方針（11月版から持ち越し、未検討のまま）。

以上はすべて設計上の提案であり、CEOの正式決定・既存の未決定事項（`docs/decisions/open-questions.md`）を上書きするものではない。
