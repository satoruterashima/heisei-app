# ADR-0003: DBプロバイダ — Neon PostgreSQL継続（CTO技術推奨）

状態: **DRAFT（CTO技術推奨、CEO正式承認前）**
日付: 2026-12-11
関連: [ADR-0002（Web/PWA先行への正式決定）](0002-web-pwa-first.md) 20-21行目 — 「DBプロバイダ（Supabase vs Neon）は未決定事項」「既存Neon stagingリソースの状態は変更しない」としていた対象の決定案。[DB構成整理：Neon vs Supabase（2026-12時点）](../architecture/2026-12-database-decision-report.md) — 本ADRの詳細な調査根拠。

**重要**: 本ADRはHEISEI-WEB-003におけるCTOの技術推奨を記録したものであり、**CEOの正式承認を得るまでは「決定」ではない**。承認前に本ADRの内容を実装・既存文書修正に反映してはならない。

---

## 背景

[2026-12-database-decision-report.md](../architecture/2026-12-database-decision-report.md)の調査により、現行実装（`packages/database`, `apps/api`）は100%Neon/生PostgreSQL前提で書かれており、Supabase固有機能への依存は一切ないことが確認済み。一方、`.claude/rules/architecture.md`・`.claude/rules/database.md`・`docs/architecture/api-db-trust-boundaries.md`は依然としてSupabase PostgreSQL/Authと記載しており、ADR-0002はこの不一致を「未決定」として保留していた。

## 決定（CTO技術推奨、CEO承認待ち）

1. **Neon PostgreSQLを継続採用する。** 新規DB作成・移行は行わない。既存の`packages/database/src/production-config.ts`、`pg`ドライバ、Hyperdriveバインディング方式をそのまま正式な実装方針とする。
2. **Hyperdriveを採用する。** Neon公式・Cloudflare公式ともHyperdrive連携をサポート済み（[Cloudflare Hyperdrive Neon例](https://developers.cloudflare.com/hyperdrive/examples/neon)）。**Neon自身のコネクションプーラー（pooled接続文字列）とHyperdriveの併用は非推奨**であり、Hyperdrive側のグローバルプールのみを使う非pooled接続文字列を用いること（前回調査[Neon公式Hyperdrive FAQ](https://neon.com/blog/hyperdrive-neon-faq)で確認済み）。
3. **RLS・DBロール設計は現行のまま維持する。** `packages/database/drizzle/roles.sql`の`heisei_app`/`heisei_staff`/`heisei_block_writer`等のカスタムロール、`CREATE ROLE ... NOLOGIN NOSUPERUSER NOBYPASSRLS`方式は標準PostgreSQL機能のみに依存しており、Neon上でそのまま動作する（確認済み、Supabase移行時のようなロール体系の衝突懸念がない）。
4. **既存Neon stagingリソースを保護する。** [`docs/audits/HEISEI-RECONCILE-PROOF-12-CLOSEOUT.md`](../audits/HEISEI-RECONCILE-PROOF-12-CLOSEOUT.md)に記録されたproof環境2件・既存staging4件、計6件の`uncertain`予約、および関連するNeon project/branch、Durable Objects、Hyperdrive、Access application/policyは、**本ADRに基づく作業では一切停止・削除・更新しない**。ADR-0002 21行目の方針をそのまま引き継ぐ。
5. **接続情報・Secrets管理**：Neon接続文字列・Hyperdriveバインディング設定はCloudflare Workersのsecrets機構（`wrangler secret`相当）で管理し、リポジトリ・ドキュメント・コミットメッセージに平文で残さない（既存の`.claude/rules/architecture.md`8章のセキュリティ方針を継続する）。
6. **バックアップと復旧**：Neonのポイントインタイムリストア機能（プランにより保持期間が異なる）を利用する。ブランチ機能により任意時点のコピー作成が容易な点は、障害復旧手順・検証環境構築の両方で活用できる（具体的な保持期間・復旧手順書の整備は別タスクとする）。
7. **無料枠を超えた場合の運用**：Neonは従量課金（Launch: $0.106/CU時間〜）であり、月1,000〜5,000円程度という`資料/V2/HEISEI_技術選定書_v2.0.docx`の費用目安との整合は、実使用量が明確になった時点で別途CEOに確認する。無料枠超過時に自動的に有料プランへ移行する設定（カード登録等）を事前に行うかどうかはCEO判断事項とする（本ADRでは決定しない）。

## 対象外（本ADRでは確定しない事項）

- 本番運用開始前の正式な費用シミュレーション。
- 既存ドキュメント（`architecture.md`等）の実際の書き換え — 下記「承認後の文書修正案」はCEO承認後に実施する。
- Supabaseを将来的に別用途（例: Realtime機能）で部分的に併用するか — 今回は範囲外。

## 承認後の文書修正案（CEO承認後に実施、今回は未実施）

| ファイル | 現在の記述（行） | 承認後の修正案 |
|---|---|---|
| `.claude/rules/architecture.md:5` | `+ Supabase PostgreSQL/Auth/Realtime + ...`という技術スタック一覧 | 「Supabase PostgreSQL/Auth/Realtime」を「Neon PostgreSQL（Hyperdrive経由）+ 自前JWT認証（`packages/auth`）」に修正 |
| `.claude/rules/architecture.md:7` | 構成表内「DB」欄「Supabase PostgreSQL（詳細はdatabase.md）」 | 「Neon PostgreSQL（詳細はdatabase.md）」に修正 |
| `.claude/rules/architecture.md:11` | 構成表内「認証」欄「Supabase Auth（メール）＋SMS OTPプロバイダー」 | 自前JWT/JWKS方式（`packages/auth`）に書き換え。SMS OTP事業者は別途Phase 6の認証事業者選定を参照 |
| `.claude/rules/database.md:7` | 「DB本体はSupabase PostgreSQL」 | 「DB本体はNeon PostgreSQL」に修正、Hyperdrive経由の接続方式を追記 |
| `docs/architecture/api-db-trust-boundaries.md:4` | 「Expo/iOS --Bearer JWT--> Hono/Workers --認可・監査--> Supabase/PostgreSQL」 | 「...--> Neon/PostgreSQL（Hyperdrive経由）」に修正 |
| `docs/architecture/api-db-trust-boundaries.md:9` | 「Supabase Authは認証セッションと失効を担当」 | 自前JWT/JWKS検証（`packages/auth/src/jwt.ts`）の説明に置き換え。セッション失効の扱いは`docs/architecture/2026-12-web-auth-implementation-plan.md`を参照する形に変更 |
| `packages/database/drizzle/0000_auth_foundation.sql:3`・`0001_profile_visibility.sql:3`・`drizzle/README.md:63` | 「Do not run against Supabase, staging, production, or a shared database.」 | Supabase採用を示唆する誤読を避けるため「Do not run against any staging, production, or shared database.」等、Supabaseを名指ししない一般化した文言に整理（[2026-12-database-decision-report.md](../architecture/2026-12-database-decision-report.md)4節で既に指摘済みの点） |

いずれも**CEO承認前の今回は変更していない**。

## 理由

- 実装（`production-config.ts`、`roles.sql`、Hyperdriveバインディング）は既にNeon前提で書かれ、staging環境での実績もある。Supabaseへ切り替える場合は[比較資料](../architecture/2026-12-database-decision-report.md)3節「将来的な移行負荷」欄のとおり中〜高の移行コストが発生する。
- Supabase固有機能（Realtime、Storage、Supabase Auth）を現時点で利用する具体的な要件がない。
- ドキュメントを実装に合わせる方が、実装をドキュメント（Supabase前提）に合わせるより変更範囲が小さい。

## CEOの承認が必要な事項

1. 本ADR（Neon継続）そのものの承認可否。
2. 承認する場合、上記「承認後の文書修正案」の実施時期（本ADR承認と同時か、別タスクとするか）。
3. 無料枠超過時の有料プラン移行方針（事前カード登録の要否）。
4. 既存Neon staging（uncertain予約6件含む）の長期的な扱い（本ADRは「現状維持・保護」のみを決定し、恒久対応は別途判断）。

以上、本ADR作成にあたり実際のNeon・Supabaseへの接続、新規DB作成、マイグレーション実行は一切行っていません。
