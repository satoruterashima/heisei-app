# HEISEI 開発ドキュメント索引

更新日: 2026-10-22

## 仕様の優先順位

1. ユーザーが明示的に承認した最新の決定と、その承認記録。
2. `資料/V2/`の正式設計書（承認済み変更がない項目）。
3. `.claude/rules/`のHEISEI固有ルール（v2.0の要約・補足）。
4. 既存のコード・テスト（事実としての実装状況。仕様の承認そのものではない）。
5. `docs/`の草案・Issue・提案。**草案は正式な決定ではない**。

## 正式な資料

- `資料/V2/HEISEI_企画要件定義_基本設計書_v2.0.docx`
- `資料/V2/HEISEI_会員ワークフロー仕様書_v2.0.docx`
- `資料/V2/HEISEI_技術選定書_v2.0.docx`
- `資料/V2/HEISEI_正式デザイン方針書_v2.0.docx`
- `.claude/rules/project.md`、`architecture.md`、`database.md`、`design.md`
- `CLAUDE.md`、`モックアップ/`（正式UIと販促用を区別）

## 新規の作業資料

- [現状監査](audits/2026-10-22-baseline.md): GitHub上で確認できた実装の事実と欠落。
- [Codexワークフロー](CODEX_WORKFLOW.md): Issue、検証、報告、変更権限のルール。
- [HEISEI-001](issues/HEISEI-001-baseline-audit.md): Codexへ最初に依頼する作業。
- [AI運営追加要件](moderation/requirements-draft.md): 非AI監査＋必要時AI、可逆的処分、異議申し立て。
- [未決定事項](decisions/open-questions.md): 承認されるまで実装値を固定しない論点。
- [HEISEI-001調査保全](audits/heisei-001-findings.md): コード根拠付きの調査結果と仕様差分。
- [ADR-0001](adr/0001-ios-first-proposal.md): iOS先行構成の提案（2026-11-09時点: supersededだがコードは資産として維持）。
- [ADR-0002](adr/0002-web-pwa-first.md): Web/PWA先行への正式決定（2026-11-09, CEO承認済み）。
- [Claude実装状況メモ](dev/2026-11-09-claude-implementation-status.md) / [iOS実機検証レディネス](dev/2026-11-09-ios-device-readiness.md): HEISEI-CLAUDE-003で追加した草案レベルの開発状況メモ。
- [認証・権限マトリクス](auth/verification-and-permission-matrix.md): L0〜L4、会員、状態、関係による判定。
- [セッション・アカウント](auth/session-and-account-lifecycle.md): SecureStore、失効、退会、管理者MFA。
- [API・DB信頼境界](architecture/api-db-trust-boundaries.md): Expo、Hono、Neon PostgreSQLの責務。
- [DB概念設計](architecture/data-model-proposal.md): 初期テーブル、制約、migration方針。
- [認証・安全API契約](api/auth-and-safety-contracts.md): エンドポイント、形式、エラー契約。
- [認証・権限テスト計画](testing/auth-permission-test-plan.md): API、DB、iOSの受入テスト。

## 範囲と技術方針の注意

**2026-11-09更新**: 先行プラットフォームはCEOにより**確定**した（[ADR-0002](adr/0002-web-pwa-first.md)）。Web/PWA（`apps/web`, Next.js App Router）を第一段階とする。既存のv2.0技術選定書と一致する決定である。GitHubに現存する`apps/mobile`（React Native + Expo, [ADR-0001](adr/0001-ios-first-proposal.md)）は、ADR-0002によりsupersededとなった提案に基づくが、**削除・改名は行わず将来資産として維持する**。既存コードを勝手にNext.jsへ移し替えたり削除したりしないでください（この注意は変更なし）。

**2026-12-21更新**: DBプロバイダはCEO承認によりNeon PostgreSQLに**確定**した（[ADR-0003](adr/0003-neon-postgresql-continuation.md)）。認証事業者は未確定。`資料/V2/`の技術選定書（docx）にはSupabaseの記載が残るが、DBはADR-0003を優先する。

AI運営基盤は、新しい要求を整理した草案です。ユーザーが承認するまでAIに処分の自動実行を許可しないでください。開発上の標準は手動レビュー＋監査可能な提案処理です。

## 文書更新方針

既存v2.0の原本は保管します。新決定は日付・決定者・影響・差分を記録してから仕様に反映します。変更の必要がない資料を一括で書き直さないでください。
