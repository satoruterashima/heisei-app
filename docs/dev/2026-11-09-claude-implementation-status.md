# Claude作業ガイド: 実装状況メモ（2026-11-09）

作成者: Claude（HEISEI-CLAUDE-003の一環として作成）
位置づけ: これは**追加の開発状況メモ**であり、正式仕様・ADRではありません。既存の`資料/V2/`、`.claude/rules/*`、`docs/adr/0001-ios-first-proposal.md`、`docs/decisions/open-questions.md`の内容・承認状態は変更していません。本ファイルは`docs/index.md`が定める「仕様の優先順位」（5段階、本ファイルは第5順位の「草案」に相当）にそのまま従います。

本ファイルの目的は、(a) 現時点の事実、(b) 旧仕様（v2.0正式文書）、(c) 提案中・未承認の方針、の3つを混同せずに一覧できるようにすることです。既存のCodex向けドキュメント（`AGENTS.md`、`docs/CODEX_WORKFLOW.md`等）は削除・改変していません。

---

## (a) 現時点の事実（コードから確認できること）

| 項目 | 事実 | 根拠 |
|---|---|---|
| クライアント実装 | `apps/mobile`（Expo + React Native, iOS中心）のみが存在。`apps/web`は存在しない | `apps/`配下のディレクトリ構成 |
| API実装 | `apps/api`（Hono / Cloudflare Workers） | `apps/api/package.json` |
| 認証実装 | `packages/auth`は**Supabase依存なし**の自前JWT実装（JWT発行・検証、access-policy、visibility、middleware） | `packages/auth/src/*.ts`（"supabase"文字列 0件） |
| DB実装 | 本番向け接続設定（`packages/database/src/production-config.ts`）は**Neon Postgres**を明示的に参照 | `packages/database/src/production-config.ts:29`「direct Neon connections retain certificate verification」 |
| ステージング検証（PR#61記載） | Neon staging branch/DB、Cloudflare Worker、Durable Objects、Hyperdrive、Access保護Workerを実際に起動・検証 | PR #61本文（GitHub） |

## (b) 旧仕様（v2.0正式文書・現在の実装と異なる記述）

| 項目 | 旧仕様の記述 | 現在の実装との差異 | 根拠 |
|---|---|---|---|
| クライアント先行順位 | 「Web/PWAを第一段階、将来的にネイティブアプリを想定」 | 実装はExpo/iOSのみ、Web/PWAは未着手 | `CLAUDE.md:5` |
| 採用技術（第一候補） | 「Next.js（App Router）+ ... + Supabase PostgreSQL/Auth/Realtime + ...」 | Next.js・apps/webは不存在。認証はSupabase不使用の自前JWT | `.claude/rules/architecture.md:5,7,11` |
| モノレポ構成（設計時点） | `apps/web - Next.jsフロントエンド`を含む構成を明記 | `apps/web`は実在しない | `.claude/rules/architecture.md:35` |
| ネイティブクライアントの位置づけ | 「将来のReact Native/Flutterから同じAPIを利用できるようにする」＝将来の第二クライアント想定 | 実際はReact Nativeが現時点で唯一のクライアント | `.claude/rules/architecture.md:28` |
| DB | 「DB本体はSupabase PostgreSQL」 | 本番向け設定はNeon Postgresを参照（Supabaseコードは認証・DBのいずれにも見当たらない） | `.claude/rules/database.md:7` vs `packages/database/src/production-config.ts:29` |
| API/DB信頼境界図 | 「Expo/iOS --Bearer JWT--> Hono/Workers --認可・監査--> Supabase/PostgreSQL」「Supabase Authは認証セッションと失効を担当」 | `packages/auth`にSupabase連携コードが存在しない（自前JWT） | `docs/architecture/api-db-trust-boundaries.md:4,9` |

**注記**: 上記のSupabase→Neonの差異は、今回のドキュメント精査で新たに確認した事実であり、`docs/index.md`や`docs/decisions/open-questions.md`にはまだ論点として明記されていません（推測: 単純な見落とし、または意図的な技術選定変更が未記録のまま進んだ可能性。いずれかはコード履歴のみからは判断できません）。

## (c) 提案中・未承認の方針（確定していない事項）

- **ADR-0001（iOS先行構成の提案）は現在も「状態: DRAFT（CEO/仕様承認前）」のまま**です（`docs/adr/0001-ios-first-proposal.md:3`）。本メモ作成時点でこの承認状態を変更していません。
- `docs/decisions/open-questions.md:7`「先行公開: v2.0はWeb/PWA先行、現存コードはExpo iOS中心｜現在の状況：未確定」も変更していません。
- `docs/index.md:40`は「先行プラットフォームは未確定として扱い、既存コードを勝手にNext.jsへ移し替えたり削除したりしないでください」と明記しており、本メモもこの方針に従い、**Web/PWAへの差し戻しやNext.jsへの移植は行っていません**。
- 上記(b)で新たに確認したSupabase→Neonの技術選定差異についても、Claudeの側で正式仕様や設計書を書き換える判断は行っていません。CEO/正式仕様側での確認・記録が必要な論点として本メモに記載するのみです。

---

## 結論（推測を含む要約）

- 現在の実装方向（Expo/iOS + Hono + 自前JWT + Neon）は、`資料/V2/`の正式技術選定書（Next.js Web先行 + Supabase）とは**複数箇所で**異なっています。
- この差異自体は既に`docs/index.md`・`docs/decisions/open-questions.md`・ADR-0001で「未確定」として適切に管理されていますが、**DBプロバイダ（Supabase→Neon）の差異は今回新たに文書化した論点**です。
- いずれの差異も、CEOによる正式な方針確定（ADR-0001の承認、DBプロバイダの正式決定を含む）を待つべき事項であり、本メモはその判断を代行するものではありません。
