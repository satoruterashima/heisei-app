# ADR-0003: DBプロバイダ — Neon PostgreSQL正式採用

状態: **ACCEPTED（CEO承認 2026-12-21、HEISEI-WEB-003-R1-CEO-APPROVAL）**
日付: 2026-12-11
関連: [ADR-0002（Web/PWA先行への正式決定）](0002-web-pwa-first.md) 20-21行目 — 「DBプロバイダ（Supabase vs Neon）は未決定事項」「既存Neon stagingリソースの状態は変更しない」としていた対象の決定案。[DB構成整理：Neon vs Supabase（2026-12時点）](../architecture/2026-12-database-decision-report.md) — 本ADRの詳細な調査根拠。

## 承認範囲

- 承認されたもの: Neon PostgreSQLを正式なDBとすること、Supabaseとの記述不一致を解消する文書修正。
- 承認されていないもの: Hyperdriveの導入、新規DB作成、新規契約・課金、既存Neon stagingへの接続・変更、認証事業者の選定。
- 既存のPostgreSQLスキーマ、RLS、DBロール、マイグレーションは変更しない。

## 背景

[2026-12-database-decision-report.md](../architecture/2026-12-database-decision-report.md)の調査により、現行実装（`packages/database`, `apps/api`）は100%Neon/生PostgreSQL前提で書かれており、Supabase固有機能への依存は一切ないことが確認済み。一方、`.claude/rules/architecture.md`・`.claude/rules/database.md`・`docs/architecture/api-db-trust-boundaries.md`は依然としてSupabase PostgreSQL/Authと記載しており、ADR-0002はこの不一致を「未決定」として保留していた。

## 決定

1. **Neon PostgreSQLを継続採用する。** 新規DB作成・移行は行わない。既存の`packages/database/src/production-config.ts`、`pg`ドライバをそのまま正式な実装方針とする。
2. **Hyperdriveの導入は本承認に含まれない。** 導入する場合は別途承認を得る。参考情報: Hyperdriveを使う場合はNeonのpooled接続を併用しない（[Neon公式Hyperdrive FAQ](https://neon.com/blog/hyperdrive-neon-faq)）。
3. **RLS・DBロール設計は現行のまま維持する。** `packages/database/drizzle/roles.sql`の`heisei_app`/`heisei_staff`/`heisei_block_writer`等のカスタムロール、`CREATE ROLE ... NOLOGIN NOSUPERUSER NOBYPASSRLS`方式は標準PostgreSQL機能のみに依存しており、Neon上でそのまま動作する（確認済み、Supabase移行時のようなロール体系の衝突懸念がない）。
4. **既存Neon stagingリソースを保護する。** [`docs/audits/HEISEI-RECONCILE-PROOF-12-CLOSEOUT.md`](../audits/HEISEI-RECONCILE-PROOF-12-CLOSEOUT.md)に記録されたproof環境2件・既存staging4件、計6件の`uncertain`予約、および関連するNeon project/branch、Durable Objects、Hyperdrive、Access application/policyは、**本ADRに基づく作業では一切停止・削除・更新しない**。ADR-0002 21行目の方針をそのまま引き継ぐ。
5. **接続情報・Secrets管理**：Neon接続文字列はCloudflare Workersのsecrets機構（`wrangler secret`相当）で管理し、リポジトリ・ドキュメント・コミットメッセージに平文で残さない（既存の`.claude/rules/architecture.md`8章のセキュリティ方針を継続する）。
6. **バックアップと復旧**：Neonのポイントインタイムリストア機能（プランにより保持期間が異なる）を利用する。ブランチ機能により任意時点のコピー作成が容易な点は、障害復旧手順・検証環境構築の両方で活用できる（具体的な保持期間・復旧手順書の整備は別タスクとする）。
7. **無料枠を超えた場合の運用**：Neonは従量課金（Launch: $0.106/CU時間〜）であり、月1,000〜5,000円程度という`資料/V2/HEISEI_技術選定書_v2.0.docx`の費用目安との整合は、実使用量が明確になった時点で別途CEOに確認する。無料枠超過時に自動的に有料プランへ移行する設定（カード登録等）を事前に行うかどうかはCEO判断事項とする（本ADRでは決定しない）。

## 対象外（本ADRでは確定しない事項）

- 本番運用開始前の正式な費用シミュレーション。
- 既存ドキュメント（`architecture.md`等）の実際の書き換え — 下記「承認後の文書修正案」はCEO承認後に実施する。
- Supabaseを将来的に別用途（例: Realtime機能）で部分的に併用するか — 今回は範囲外。

## 反映した文書（2026-12-21）

`.claude/rules/architecture.md`・`database.md`、`.claude/agents/`の3件、`AGENTS.md`、`docs/architecture/api-db-trust-boundaries.md`、`docs/index.md`、`docs/adr/0002-web-pwa-first.md`（追記のみ）、`packages/database/drizzle/README.md`。

変更しないもの:

- 監査記録・調査メモ・過去の設計書（`docs/audits/`、`docs/dev/`、`docs/design/`、日付付きの`docs/architecture/`）は当時の記録として残す。
- マイグレーションSQL内の「Do not run against Supabase …」というコメントは、ファイルを変えないために残す。
- `資料/V2/`の技術選定書（docx）はSupabaseのまま。改版するまでDBは本ADRを優先する。
- Supabase Realtimeを前提にしていた通知方式は未確定になった。

## 理由

- 実装（`production-config.ts`、`roles.sql`）は既にNeon前提で書かれ、staging環境での実績もある。Supabaseへ切り替える場合は[比較資料](../architecture/2026-12-database-decision-report.md)3節「将来的な移行負荷」欄のとおり中〜高の移行コストが発生する。
- Supabase固有機能（Realtime、Storage、Supabase Auth）を現時点で利用する具体的な要件がない。
- ドキュメントを実装に合わせる方が、実装をドキュメント（Supabase前提）に合わせるより変更範囲が小さい。

## 残る未決定事項

1. Hyperdriveの導入可否。
2. 無料枠を超えた場合の有料プラン移行方針。
3. 既存Neon staging（`uncertain`予約6件を含む）の長期的な扱い。それまでは現状維持・保護。
4. 通知（Realtime）の方式。

本ADRの作成と反映にあたり、Neon・Supabaseへの接続、DB作成、マイグレーション実行は行っていない。
