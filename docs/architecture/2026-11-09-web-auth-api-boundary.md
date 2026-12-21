# Web認証・API境界設計（草案）

作成日: 2026-11-09
作成: Claude（HEISEI-WEB-001 第7節）
位置づけ: **設計ドキュメントのみ**。実際の認証サービス接続、Secret/環境変数の設定、本番セッションの発行は行っていない。`packages/auth`の既存実装（JWT検証・認可ロジック）は本ドキュメント作成にあたり一切変更していない。`docs/index.md`の資料優先順位に従い、本ファイルは第5順位の草案として扱う。

## 0. 前提（既存実装の確認結果）

- `packages/auth`は**プロバイダ中立の自前JWT実装**（`JwksJwtVerifier`、RS256/JWKS）。Supabase Authへの依存は無い（コード上に"supabase"文字列は0件）。`docs/architecture/api-db-trust-boundaries.md:9`は「Supabase Authは認証セッションと失効を担当」と記載しているが、これは実装と異なる旧記述であり、本ドキュメントは**実装（自前JWKS検証）を前提**に設計する。この不一致自体の解消はCEO/仕様側の決定事項であり、本ドキュメントでは変更しない。
- `packages/auth/src/middleware.ts`の`authMiddleware`/`optionalAuthMiddleware`は**完全にステートレス**：Bearerトークンを検証し`identityLoader`で信頼済みIdentityをロードするだけで、サーバー側セッションストアやトークン失効リスト、リフレッシュトークン機構は**存在しない**（確認済み、該当コード0件）。
- `packages/auth/src/access-policy.ts`の`AccessPolicyService`は`AuthContext`（＝検証済みJWT由来のIdentity）だけを入力とし、**クライアントの種類（Expo/Web）を一切区別しない**。既存の認可ルールはプラットフォーム中立であるため、Web側で新しい認可ルールを作る必要はない（6節で詳述）。
- `docs/architecture/api-db-trust-boundaries.md:15`は既に「Web導入時はCookie/CSRF/Origin/CSPを別境界として追加し、ExpoのBearer設計と混同しない」と明記しており、本ドキュメントはこの既存方針に沿って具体化するものである。

## 1. Cookie設計

| 属性 | 推奨値 | 理由 |
|---|---|---|
| `HttpOnly` | 必須 | JavaScriptからのトークン読み取りを防ぎ、XSS経由のトークン窃取を防止する。 |
| `Secure` | 必須 | 常にHTTPS経由でのみ送信する（ローカル開発のhttpは例外運用）。 |
| `SameSite` | **`Strict`を基本とし、外部からのログイン導線（OAuth等）が必要な画面のみ`Lax`を個別検討** | HEISEIはOAuthコールバック等の外部リダイレクト導線を現時点で持たない（メール/SMS認証が主）。`Strict`であればCSRF対策として最も堅牢。将来外部IdP連携を追加する場合はログインコールバックのみ`Lax`に緩和する。 |
| 値の内容 | トークン本体ではなく、**サーバー側セッションを指す不透明なセッションID**（下記3節のBFF方式を推奨するため） | Cookie自体にJWTを格納しない設計にすることで、Cookie窃取時の被害範囲をサーバー側で失効可能な単位に限定する。 |

## 2. CSRF / Origin検証 / CSP

- **CSRF**: Cookieを認証に使う場合、状態変更リクエスト（POST/PUT/DELETE/PATCH）には`SameSite=Strict`に加えて、Next.js Server Actions/Route Handler側で`Origin`ヘッダーが自ドメインと一致することを検証する二重防御を推奨。既存Expo側はCookieを使わずBearer JWTのみのため、この対策はWeb専用の追加境界となる（既存`docs/architecture/api-db-trust-boundaries.md:15`の方針と一致）。
- **CSP**: `default-src 'self'`を基本に、画像・フォント等の許可先を最小限列挙する。インラインスクリプトは避け、Next.jsのnonce機構を利用する。
- **Origin検証**: Hono API側（`apps/api`）がWebからの直接リクエストを受ける経路を持つ場合、許可Originのホワイトリスト検証を追加する（3節のBFF方式を採用する場合、ブラウザは直接Hono APIを呼ばないため、この検証はNext.jsサーバー↔Hono間では不要、Next.jsサーバー↔ブラウザ間のCSRF対策として扱う）。

## 3. Server-side APIアクセス（BFF方式の推奨）

**推奨: Next.jsをBFF（Backend For Frontend）として使い、ブラウザは直接Hono APIを呼ばない。**

- ブラウザ → Next.js（Server Actions / Route Handlers） → Hono API（サーバー間、Bearer JWT）
- JWT本体はNext.jsサーバー側のセッションストア（5節参照）にのみ保持し、ブラウザには不透明なセッションID（HttpOnly Cookie）のみを渡す。
- これにより、既存のExpo側と同じ「Hono APIはBearer JWTのみを受け付ける」契約を変更せずに済み、`apps/api`側の認証ミドルウェア（`authMiddleware`）は無改修で共用できる。

### BFF方式 vs Next.jsから直接Hono APIへ通信する方式の比較

| 観点 | BFF方式（推奨） | ブラウザ→Hono直接 |
|---|---|---|
| トークン露出 | ブラウザにJWTを渡さないため漏洩リスクが低い | ブラウザにJWTが渡る場合、XSS時の被害が大きい |
| CSRF対策 | Next.js側でCookie+Origin検証の一箇所に集約できる | Hono側にもCORS/Origin検証が必要になり境界が分散する |
| 既存Hono APIへの変更 | 不要（Bearer JWT契約を維持） | CORS設定・Cookie対応等の追加変更が必要になる可能性 |
| 実装コスト | Next.js側にプロキシ層を書く必要がある（やや増える） | 直接呼び出しのため実装は単純 |
| 本プロジェクトの規模感 | 1,000ユーザー規模・小規模チームでも許容できる複雑さ | 短期的には楽だが、将来Web特有の認証境界が曖昧になりやすい |

本プロジェクトは`資料/V2/HEISEI_技術選定書_v2.0.docx`が元々Web/PWAを想定していたこと、既存`apps/api`の契約（Bearer JWTのみ）を変えたくないことから、**BFF方式を推奨**する。最終決定はCEO/CTOが行うものとし、本ドキュメントは推奨案の提示に留める。

## 4. セッション失効の扱い

- 確認済りの通り、`packages/auth`にはトークン失効・リフレッシュの仕組みが無い。JWTは`exp`クレームでのみ有効期限が切れる（ステートレス）。
- Web側でCookieベースのセッション（3節のBFF方式）を採用する場合、**Next.jsサーバー側のセッションストア（Cookie→JWT/リフレッシュトークンのマッピング）を新設する必要がある**。これは新規コンポーネントであり、本ドキュメントでは設計方針の提示のみとし、実装は行っていない。
- 即時失効（ログアウト、不正検知時の強制ログアウト等）は、Cookieに紐づくサーバー側セッションレコードを削除するだけで実現できる（JWT自体の失効を待たない）。これはBFF方式の利点の一つである。
- Expo側（Bearer JWT直接保持、SecureStore）の即時失効は本ドキュメントの範囲外（既存`docs/auth/session-and-account-lifecycle.md`等を参照）。

## 5. 既存の認可処理との整合性

- `AccessPolicyService.decide()`は`AuthContext`（`identity`+`claims`）のみを入力とし、プラットフォームを区別しない。Next.jsサーバー側がHono APIから取得した（あるいはHono API呼び出し時に検証される）Identityをそのまま使えば、**Web用に新しい認可ルールを一切作る必要がない**。
- Web側で新規に必要になるのは「Cookie↔サーバーサイドのJWT/セッションの対応付け」という**トランスポート層**のみであり、**認可ロジック（`packages/auth/src/access-policy.ts`, `visibility.ts`）は変更しない**（今回変更していないことを確認済み）。
- Issue #44（公開プロフィールAPIの未結線）は、認可ロジック自体（`visibility.ts`）は既に実装・テスト済みであるため、**次の「認証・API実装段階」で`apps/api/src/index.ts`にルートを追加する作業**として扱う。本ドキュメントでは認可ルールの変更・新規実装は行っていない。

## 6. 未決定・持ち越し事項（CEO/CTO確認が必要）

- BFF方式の採用可否（3節の推奨案）。
- セッションストアの実装先（Durable Objects / KV / DB等、どれを使うかは未決定）。
- OAuth等の外部IdP導入時のCookie SameSite緩和方針。
- Supabase/Neonの不一致（0節）は本ドキュメントでは解消していない。

以上はすべて設計上の推奨であり、CEOの正式決定・既存の未決定事項（`docs/decisions/open-questions.md`）を上書きするものではない。
