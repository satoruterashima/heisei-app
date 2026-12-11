# PostgreSQL統合テストCI基盤 検証（2026-12時点）

作成: Claude Code（HEISEI-WEB-003 Phase 3、フォーク実行）
位置づけ: 既存CI資産の読み取り専用調査＋最小限の安全ガード追加。**GitHubへのpush・PR作成・merge・Secrets登録・リポジトリ設定変更は一切行っていません。ローカルでのファイル編集と構文確認のみです。**

## 1. 結論：新規workflow作成ではなく、既存`quality.yml`への最小拡張を選択

`.github/workflows/quality.yml`を確認した結果、本フェーズが要求する内容の**大部分は既に実装済み**でした。重複する新規workflowは作成していません。

既存`quality.yml`が既に満たしている要件:

| 要件 | 既存の実装 |
|---|---|
| 一時PostgreSQL環境のみ使用 | `scripts/test-database-local.sh`・`scripts/test-api-postgres-local.sh`がDockerで使い捨てコンテナを起動、`trap`で終了時に破棄 |
| 外部DB URLを信用しない | 両スクリプトとも冒頭コメントで明記、`docker run`で**毎回新規作成**した一時DBのみ使用。既存のNeon staging等への接続経路は存在しない |
| テスト専用DB・ロール | `heisei_local`DB、`heisei_test_login`等のテスト専用ロールをスクリプト内で都度`CREATE ROLE`。CI終了（コンテナ破棄）で消滅 |
| Secrets不要 | 両スクリプトともGitHub Secretsを一切参照しない（パスワードはスクリプト内ハードコードのローカル専用値） |
| 最小権限 | `permissions: contents: read`（ジョブ全体、書き込み権限なし） |
| テスト失敗でCI失敗 | `set -euo pipefail`（両スクリプト）、Vitestの非ゼロ終了コードがそのままジョブを失敗させる |
| Durable ObjectsテストのLinux CI統合 | **既に統合済み**。`test:do`ステップが`runs-on: ubuntu-latest`上で実行されており、ローカルWindows環境でのみ発生する`node:vm`非対応の制約を受けない |
| PostgreSQLバージョン | `postgres:16-alpine`（両スクリプトで統一） |

## 2. 今回追加した変更（最小限）

### 2.1 `scripts/test-api-postgres-local.sh`：統合テストの「全件スキップ」検出ガードを追加

本フェーズの明示的要求「統合テストが全件スキップされた場合もCIを失敗させる」に対応する、**既存コードには無かった**ガードです。

- `tests/postgres-api.integration.test.ts`・`tests/report-repository.integration.test.ts`・`tests/report-reconciliation.integration.test.ts`はいずれも`describe.skipIf(!container || !databaseUrl)`でガードされています（3ファイルとも`grep`で確認済み）。
- 本スクリプトは`HEISEI_LOCAL_PG_CONTAINER`・`HEISEI_LOCAL_PG_URL`を正しくexportした**直後**にこれらをvitestで実行しているため、通常は`skipIf`の条件が偽になりテストは実行されますが、**何らかの理由で環境変数がサブプロセスに伝播しなかった場合、全テストが静かにスキップされてもスクリプトは`PASS`と表示して正常終了してしまう**という潜在的な問題がありました（修正前のコード）。
- 新設した`run_real()`関数は、各ファイルのvitest出力をキャプチャし、「`N skipped`という文字列が含まれる」または「`N passed`という文字列が含まれない」場合に明示的に失敗（`exit 1`）させます。これにより「実行していないテストをPASS扱いにする」事態を防ぎます。

### 2.2 `.github/workflows/quality.yml`：外部Actionのコミットハッシュ固定

`actions/checkout@v4`・`actions/setup-node@v4`を、GitHub API（`gh api repos/actions/checkout/git/refs/tags/v4`等、読み取り専用）で取得した実際のコミットSHAに固定しました（タグ自体のコメントは維持）。タグの付け替え攻撃に対する防御です。

## 3. 本調査で実行・確認できなかったこと

- **実際のGitHub Actions上でのCI実行**：本フェーズではGitHub push・PR作成が禁止されているため、修正後の`quality.yml`・`test-api-postgres-local.sh`が実際のGitHub Actions Linuxランナー上で成功することは**未検証**です。
- このWindows環境にはDockerが存在しないため、修正した`run_real()`ガードをローカルで実行して動作確認することもできませんでした（`bash -n`による構文チェックのみ実施、文法エラーなしを確認）。
- したがって、本変更は「レビュー可能な状態」までであり、「CI上でPASSした」とは一切主張しません。

## 4. CEOへの実行依頼（必要な場合）

実際にこのCIを動かすには、ブランチをGitHubへpushしPRを作成する必要があります（本フェーズでは禁止されているため未実施）。CEOの承認を得てpush・PR作成を行えば、既存`quality.yml`がそのまま実行され、本変更分の差分（SHA固定・スキップ検出ガード）も含めて動作確認できます。
