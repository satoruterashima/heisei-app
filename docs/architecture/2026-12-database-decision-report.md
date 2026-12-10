# DB構成整理：Neon vs Supabase（2026-12時点）

作成日: 2026-12-11
作成: Claude Code（HEISEI-WEB-002 Phase 3、読み取り専用調査）
状態: **調査・比較資料。DB採用の最終決定はCEOが行う。本資料はその判断材料の提示に留まる。**

この資料は既存のNeon staging環境・本番DB・いかなる既存データベースへも接続・変更していません。コード調査（読み取りのみ）とWebSearchによる一般的な製品情報収集のみに基づきます。

---

## 1. 現状の実装はどこまでNeon/生PostgreSQL前提か（コード調査結果）

`packages/database`配下を全ファイル確認した結果、以下が確認できました。

| 確認項目 | 結果 | 根拠 |
|---|---|---|
| DBドライバ | 標準の`pg`（node-postgres） | `packages/database/package.json:12`（`"pg": "8.16.3"`）。`@supabase/supabase-js`等のSupabase専用SDKは依存関係に一切存在しない |
| migrationツール | `drizzle-kit`、`dialect: 'postgresql'`（汎用） | `packages/database/drizzle.config.ts:1-10` |
| 本番接続設定 | **Neonを名指しで前提** | `packages/database/src/production-config.ts:28-30`「`// Hyperdrive terminates the Worker-side connection using its secure binding protocol; direct Neon connections retain certificate verification.`」 |
| Cloudflare連携 | Hyperdriveバインディング経由（プロバイダ中立） | `apps/api/src/operator-worker.ts:4,27-31`、`apps/api/src/staging-worker.ts:8,55-65` — `env.HYPERDRIVE.connectionString`を`productionPostgresSettings(...)`に渡すだけで、Neon/Supabase固有のAPIは呼んでいない |
| RLS・ロール | 素のPostgreSQL `CREATE ROLE ... NOLOGIN NOSUPERUSER NOBYPASSRLS` | `packages/database/drizzle/roles.sql:5-27`（`heisei_app`, `heisei_staff`, `heisei_block_writer`等）。Supabase固有のロール（`authenticated`, `service_role`等）は使っていない |
| 認証 | 自前JWT/JWKS検証、Supabase Auth未使用 | `packages/auth/src/*.ts`に`supabase`の文字列は0件（`grep -rni supabase packages/auth/src`で確認） |
| Supabaseへの言及 | migrationの安全注記のみ | `packages/database/drizzle/0000_auth_foundation.sql:3`「Do not run against Supabase, staging, production, or a shared database.」、`0001_profile_visibility.sql:3`、`drizzle/README.md:63`も同様。これは「Supabaseを含む共有/本番環境に誤実行するな」という汎用的な注意書きであり、Supabaseを実際に使っている証拠ではない |

**結論**：実装は100% Neon/生PostgreSQL前提で書かれており、Supabase固有機能（Supabase Auth、Realtime、Storage、RLS補助関数`auth.uid()`等）への依存は一切ありません。Supabaseへの言及はmigrationの安全警告のみです。

## 2. Neon vs Supabase 比較表

| 評価項目 | Neon | Supabase | 備考 |
|---|---|---|---|
| 既存スキーマ（drizzle migration・RLS）との互換性 | ✅ そのまま動作（現状の前提そのもの） | △ 動作は可能（標準PostgreSQL機能のみ使用のため）だが、Supabase固有のRLSヘルパー（`auth.uid()`等）は未使用＝移行しても恩恵なし。カスタムロール作成はSupabaseのダッシュボード/CLI経由が基本で、現状の`roles.sql`のような生SQLでの`CREATE ROLE`運用がそのまま使えるかは要検証 | 根拠: Supabaseは管理下のロール体系を持つため、要追加確認 |
| RLS・ロール制御の実現方式 | 標準PostgreSQLのRLS＋カスタムロールをそのまま使用中 | 標準PostgreSQLのRLS機能自体は同じだが、Supabase独自のロール（`authenticated`/`service_role`）が既定で存在し、カスタムロールと共存させる設計が必要 | 既存実装の変更コストはSupabase移行の方が高い |
| Hono API（Cloudflare Workers）との接続 | `pg`ドライバ＋Hyperdrive、問題なく動作中（staging実績あり） | Cloudflare公式のSupabase接続例は`postgres.js`ドライバを使用（`pg`でも標準Postgresプロトコルのため動作する可能性は高いが、公式のSupabase向け動作確認は`postgres.js`ベース） | [Cloudflare Hyperdrive Supabase例](https://developers.cloudflare.com/hyperdrive/examples/supabase) |
| Cloudflare Workers / Hyperdriveの利用可能性 | ✅ 公式サポート。**NeonのPoolerとHyperdriveは併用非推奨**（psqlの接続文字列でpoolingチェックを外し、Hyperdrive側のグローバルプールのみ使う） | ✅ 公式サポート | [Cloudflare Hyperdrive Neon例](https://developers.cloudflare.com/hyperdrive/examples/neon)、[Neon公式Hyperdrive FAQ](https://neon.com/blog/hyperdrive-neon-faq) |
| 無料枠 | 100プロジェクト、プロジェクトあたり1GBストレージ、100 CU時間/月、5分でscale-to-zero（Neon公式ドキュメント記載。一部第三者ブログは0.5GBと記載するが更新が古い可能性あり） | 同時アクティブ2プロジェクトまで、500MB DB、5GB egress/月、7日未使用でプロジェクト一時停止 | 情報源は[neon.com/pricing](https://neon.com/pricing)、[supabase.com/pricing](https://supabase.com/pricing)。価格・枠は変動するため実装前に必ず最新ページで再確認すること |
| 有料プラン目安 | 従量課金（Launch: $0.106/CU時間〜、Scale: $0.222/CU時間〜、ストレージ別課金） | Pro $25/月〜（コンピュート・ストレージ・egressは別課金）、Team $599/月〜 | v2.0技術選定書の「月1,000〜5,000円程度」目安と比較すると、Neonの従量課金の方が小規模運用では低コストに収まりやすいと推測されるが、実使用量次第のため断定しない |
| バックアップ・復旧 | Point-in-time restore（プランにより保持期間が異なる、ブランチ機能で任意時点のコピー作成が容易） | Point-in-time recovery（Proプラン以上で対応、バックアップ機能はプラン依存） | 両者とも公式ドキュメントで詳細確認が必要（本調査では概要レベルの比較に留める） |
| 将来的な移行負荷 | （現状維持） | **中〜高**：ドライバ動作確認、カスタムロール運用のSupabase側制約確認、Hyperdrive接続文字列の再設定、既存の`docs/architecture/api-db-trust-boundaries.md`等の記述修正、ステージング環境の再構築が必要 | コード自体はベンダー中立に書かれているため、アプリケーションロジックの書き直しは基本的に不要という点は移行負荷を下げる要因 |

## 3. 既存コード・ADR・ドキュメントの不一致（ファイルパス:行付き）

1. `.claude/rules/architecture.md:5,7,11`・`.claude/rules/database.md:7`：「DB本体はSupabase PostgreSQL」「Supabase PostgreSQL/Auth/Realtime」と明記 → 実装は`production-config.ts:28-30`でNeonを前提、`packages/auth`はSupabase Auth非使用。
2. `docs/architecture/api-db-trust-boundaries.md:4,9`：「Expo/iOS --Bearer JWT--> Hono/Workers --認可・監査--> Supabase/PostgreSQL」「Supabase Authは認証セッションと失効を担当」と記載 → 実装は自前JWT（`packages/auth/src/jwt.ts`）で、Supabase Auth連携コードは存在しない。
3. `docs/adr/0002-web-pwa-first.md:20`：この不一致自体は既に「対象外（本決定では確定しない事項）」として明示されており、ADRレベルでは適切に「未決定」として管理されている（新たな矛盾ではない）。
4. **新規確認**：`packages/database/drizzle/0000_auth_foundation.sql:3`・`0001_profile_visibility.sql:3`・`drizzle/README.md:63`のSupabase言及は、実際の採用を示すものではなく「本番/共有DB全般への誤実行防止の注記」に過ぎない。これらの文言がSupabase採用を示唆するように誤読されるリスクがあるため、将来的にNeon正式採用が決定した場合は注記の文言自体も「本番/staging/共有DB」のみに整理することが望ましい（今回は変更していない）。

## 4. CEO判断が必要な事項

1. **DBプロバイダの正式決定**：Neon（実装・staging実績の現状維持）か、Supabase（正式資料`.claude/rules/database.md`・`architecture.md`の記載に合わせる）か。両者ともHyperdrive経由でCloudflare Workersと接続可能なため、技術的にどちらでも実装は成立する。決定要因は主にコスト・運用方針・将来の機能要件（Supabase Realtime等を将来使いたいか等）になると考えられる。
2. 正式決定後、どちらの文書を書き換えるか：Neon採用ならCLAUDE.md/architecture.md/database.md/api-db-trust-boundaries.mdのSupabase記述を修正、Supabase採用なら実装（`production-config.ts`のコメント、roles.sql運用、ドライバ）をSupabase向けに調整。
3. 無料枠で足りるか、最初から有料プランが必要かの判断（現状のユーザー規模試算次第）。
4. 既存のNeon staging環境（`docs/audits/HEISEI-RECONCILE-PROOF-12-CLOSEOUT.md`記載のuncertain予約6件を含む）を、Supabase採用時にどう扱うか（並行維持／廃止／移行）。

---

以上、Neon・Supabaseいずれの新規DB作成、マイグレーション実行、既存DBへの接続・変更も行っていません。
