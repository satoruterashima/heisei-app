# HEISEI-WEB-003 セキュリティ監査記録

- 調査日: 2026-12-11
- 情報源: GitHub Advisory Database（`gh api advisories?ecosystem=npm&affects=<pkg>@<ver>`、読み取り専用）、`pnpm audit --json`（本ブランチのlockfile、devを含む全依存）
- 限界: 上記2つに登録された情報のみ。ペネトレーションテストや実行時の検証ではない。調査日以降の公開分は含まない。

## 1. Next.js / React

| 対象 | 影響 | 修正版 | 本ブランチ |
|---|---|---|---|
| `next@14.2.18`（変更前） | 多数。critical: GHSA-2464-fhr4-w9xw / GHSA-2xp9-vwfh-vxw4（Image Optimization RCE）、GHSA-p293-qw3h-jr36（Windowsホストでの未認証RCE）、GHSA-f82v-jwr5-mffw（CVE-2025-29927） | 15.5.x / 16.x系（14系の最終修正より後の多くは14系に修正なし） | `next@16.5.0`。該当Advisoryは0件 |
| CVE-2025-29927（middleware認可回避） | 13.0.0以上14.2.25未満など | 14.2.25 / 15.2.3 | 14.2.18は版としては対象だったが、`apps/web`に`middleware`/`proxy`は無く、認可を任せている箇所は無かった |
| CVE-2026-23864（GHSA-83fc-fqcc-2hmg、React Server ComponentsのDoS） | `react-server-dom-*` 19.0.0〜19.2.3 | 19.0.4 / 19.1.5 / 19.2.4、Next 15・16系 | 解消 |
| CVE-2026-126187（GHSA-xqc2-xf4c-x3h3、RSCの未認証RCE、critical） | `react-server-dom-*` 19系（19.3は19.3.1未満） | 19.3.1 | `next@16.5.0`と`react@19.3.1`に該当Advisoryは0件 |

2026-12-15に追加のNext.jsセキュリティリリースがあるという二次情報があるが、公式には未確認。公開後に版を再確認すること。

## 2. デプロイアダプタ（未導入）

| 対象 | 内容 | 使う場合の最低版 |
|---|---|---|
| `@opennextjs/cloudflare` | GHSA-2vc4-c4r6-p6v6 / CVE-2026-100409（middleware回避、high） | 1.20.2。以前の「1.17.1以降」は不十分 |
| 同上 | GHSA-5crp-j778-fgmr（二次情報のみ。GitHub Advisory Databaseでは404で確認できず） | 念のため最新版を指定 |
| `vinext@1.4.8` | 該当Advisoryは0件 | - |

## 3. 本ブランチで対処した依存

| 対象 | 対処 |
|---|---|
| `next>postcss>nanoid`、`source-map-js`（high） | `pnpm-workspace.yaml`のoverrideをpostcss 8.5系に限定して適用（`~3.3.18` / `~1.2.2`） |
| `apps/web`の`vitest@1.5.3`系（vitest・tinypool critical、vite high） | `apps/web`のみ`vitest` 4.1系＋`vite` 6.4.4以上へ更新 |

`apps/web`経由のhigh / criticalは0件（moderateの`terser`が残る）。`apps/mobile`・`packages/ui`・`apps/api`の依存ツリーは、更新前のlockfileと比較して同一。

途中のコミット`7a942b4`は上限なしのoverride（`>=3.3.18`）を含み、`nanoid` 6系がExpoと`wrangler`の依存にも入っていた。後続コミットで修正済み。`7a942b4`単独ではチェックアウトして使わないこと。

## 4. 残っている指摘（未修正）

2026-12-11時点の記録。最新の状態は7章。

監査全体: critical 7 / high 75 / moderate 57 / low 18（同一パッケージの複数経路を含む）。

| 経路 | 主な内容 | 影響の見立て | 必要な対応 |
|---|---|---|---|
| ルート・`packages/testing`のvitest 1.5.3 | critical: vitest（UI/APIサーバー待受時のRCE）、tinypool | テストは`vitest run`のみで`--ui`/`--api`は使っていない。開発環境限定 | vitest 4系へ更新。`@cloudflare/vitest-pool-workers`の移行を伴う |
| `packages/database`の`drizzle-orm@0.30.10` | high: SQL識別子のエスケープ不備（GHSA-gpj5-g38j-94v9、修正0.45.2） | 使用は`schema.ts`のテーブル定義のみで、`sql.identifier`や動的な識別子は使っていない | 0.45系へ更新し、migration差分を確認 |
| `hono@4.13.1`（`apps/api`ほか） | moderate: `app.mount`/RegExpRouterのmiddleware回避など（修正4.13.16） | `mount`・`csrf`・`validator`は未使用。認証はパス指定の`app.use`。回避条件の該当有無は未検証 | パッチ更新（小さいので次のIssueで優先） |
| `zod@3`（`packages/validation`） | high: 大きなコレクション検証時のメモリ枯渇（修正4.6.6） | 本リポジトリのスキーマは文字列中心で、本文サイズも制限している。到達性は低いと推定（未検証） | zod 4への移行 |
| `wrangler@3`経由の`undici`・`sharp`・`ws` | high | ローカル開発・ビルド用ツール | wrangler 4への更新 |
| `apps/mobile`のExpo CLI配下 | critical: `tar`・`cross-spawn`、high多数 | 開発ツール。Expo資産保全の指示により未変更 | Expo SDK更新を別Issueで実施 |

High/Criticalが残っているため、リポジトリ全体を「脆弱性なし」とは判定しない。

## 5. アプリケーション側の確認

| 項目 | 結果 |
|---|---|
| `GET /api/v1/access`の`targetUserId`未正規化 | 修正し回帰テストを追加（`1b0d817`）。存在推測や認可回避は確認されなかった |
| 同ルートの監査ログ・キャッシュ | 監査ログは書かない読み取り専用の判定。応答は`Cache-Control: no-store`。サーバー側キャッシュキーは無い |
| `cors()`が全ルートに無指定で適用 | **未修正**。Bearer認証のためCookie型CSRFには直結しないが、許可Originの限定を推奨 |
| モック認証の本番到達 | `NODE_ENV`が`development`/`test`以外では404・無効（許可リスト方式）。`next start`の本番ビルドで404を確認。vinext/OpenNext上では未確認 |

## 6. 本番Web/APIの残存脆弱性の評価（2026-12-21、HEISEI-WEB-003-R1）

`pnpm audit --prod`（vinext導入後のlockfile）。`--prod`の結果にはExpoと`packages/testing`の依存も含まれるため、本番Web/APIに関係するものを抜き出した。

| 対象 | 指摘 | 到達性の評価（コード検索による。実行時の検証はしていない） |
|---|---|---|
| `apps/web` | 0件 | - |
| `apps/api`の`hono@4.13.1` | moderate 9 / low 1（修正4.13.16） | `toSSG`、`parseBody`、`hono/jsx`、`css`、`serveStatic`、`mount`、`csrf`、`validator`は未使用。残るのはクエリ解析の差異とRegExpRouterのwildcard middleware回避で、wildcardで登録しているのは`cors()`のみ。到達性は低いと推定するが、更新を推奨 |
| `packages/validation`の`zod@3` | high 1（大きなコレクションの検証でメモリ枯渇） | 配列・Set・Mapなどのコレクションのスキーマは使っていない。該当しないと推定 |
| `packages/database`の`drizzle-orm@0.30.10` | high 1（SQL識別子のエスケープ） | テーブル定義のみで使用。動的な識別子は無い |

開発依存を含む全体では critical 8 / high 75 / moderate 61 / low 18。criticalの1件増は2026-12-16公開のvite（GHSA-p4f5-76q4-ffq7、開発サーバー）で、ルートと`packages/testing`のvite 5系が対象。`apps/web`のvite 8.4.4は対象外。開発サーバーをネットワークに公開しないこと。

## 7. 対応後の状態（2026-12-22、HEISEI-WEB-003-R1）

### 7.1 対応したもの

| 対象 | 対応 |
|---|---|
| `hono`（moderate / low） | 4.13.27へ更新。監査の指摘は0件。`drizzle-kit`経由で残る旧版は、対象を限定したoverrideで同じ版にした |
| `cors()`の無指定適用（5章） | 許可Originの一覧方式に変更。未設定なら他Originからの読み取りを許可しない。Credentialは使わない |
| `GET /api/v1/access`の不正な`targetUserId` | 未指定扱いをやめ、400にした（空文字、複数指定を含む） |

### 7.2 残っているHigh / Critical（`pnpm audit --prod`）

| 対象 | 用途 | 到達性（コード検索と依存経路の確認。実行時の検証はしていない） | 本番公開ブロッカー | 対応計画 |
|---|---|---|---|---|
| `zod@3.25.76`（GHSA-mrhx-c7xc-m3w5、high） | `apps/api`の実行時（`packages/validation`） | 発生条件は長さ制限の無い配列スキーマ。zodを読み込むのは`packages/validation`だけで、配列スキーマは無い。該当しないと判定 | 条件付き。配列スキーマを追加する前にzod 4へ移行する | WEB-004以降でzod 4へ移行 |
| `drizzle-orm@0.30.10`（GHSA-gpj5-g38j-94v9、high） | `apps/api`の依存（`packages/database`） | 発生条件は外部入力を識別子・別名にすること。使用は`schema.ts`の定義だけで、クエリは`pg`に固定のSQLと値の引数で発行している。該当しないと判定 | 条件付き。drizzleのクエリを使う前に0.45.2以上へ更新する | 0.45系への更新とmigration差分の確認 |
| `vite@5`、`vitest@1`、`tinypool`（critical / high） | 開発（`packages/testing`、ルート） | 開発・テストのみ。本番の成果物に含まれない | 非該当 | vitest 4系へ更新（`@cloudflare/vitest-pool-workers`の移行を伴う） |
| `tar`、`cross-spawn`ほか（critical / high） | `apps/mobile`（Expo） | 主に開発用CLIの依存。今回の修正対象外 | **モバイル公開の前に解消が必要** | Expo SDK更新を別Issueで実施 |

本番Web（`apps/web`）のhigh / criticalは0件。本番Web/APIで、該当すると判定したHigh / Criticalは無い。

全依存では critical 8 / high 75 / moderate 52 / low 17。開発用の`wrangler@3`にもhighがあり、更新は別Issueとする。開発サーバーはネットワークに公開しない。

Next.js、React、vinext、Vite、Wrangler 3.114.17は、2026-12-22時点のGitHub Advisory Databaseで該当0件（`wrangler@3.77.0`はhigh 2件、開発用）。

## 8. 認証基盤追加後の再監査（2026-12-22、HEISEI-WEB-004-A-R1）

`pnpm audit --prod`（HEAD時点のlockfile）: critical 7 / high 63 / moderate 35 / low 10。7.2章の記録（critical 8 / high 75…は全依存、`--prod`は別集計）から、`--prod`の値は同一の依存経路で増減している。件数の差はAdvisory Databaseの更新による。lockfileはWEB-004-Aから変更していない（`miniflare`追加分のみ）。

### 8.1 認証・本番Web/APIに関係するもの

認証基盤で新しく追加したコード（`packages/auth`、`apps/web/lib/auth`、`apps/web/worker`、`apps/api`の登録ルート、`packages/database`のidentity／registry）について、zodとdrizzle-ormの条件を再確認した（再利用ではなく、今回の差分に対するコード検索）。

| 対象 | 発生条件 | 新しい認証コードでの到達性 | 判定 |
|---|---|---|---|
| `zod@3.25.76`（GHSA-mrhx-c7xc-m3w5） | 長さ制限の無い配列などのコレクションの検証 | zodを読み込むのは`packages/validation`と`packages/database/schema.ts`のみ。認証コードはzodを使わない。`z.array`／`z.set`／`z.map`／`z.record`は全リポジトリで0件 | 該当しない（条件付き。コレクションのスキーマを追加する前にzod 4へ） |
| `drizzle-orm@0.30.10`（GHSA-gpj5-g38j-94v9） | 外部入力を識別子・別名として使う | 使用は`schema.ts`のテーブル定義のみ。`db.select`等、`sql.identifier`、`sql.raw`は0件。認証コードの問い合わせは`pg`への固定SQLと引数（`auth_identities`の参照、`heisei_register_account`の呼び出し） | 該当しない（条件付き。drizzleのクエリを使う前に0.45.2以上へ） |
| `ws`（Expo経由）、`postcss`／`nanoid`／`source-map-js` | `apps/mobile`の開発CLI経由 | `apps/web`・`apps/api`の依存木には含まれない（閉包の比較: `apps/mobile` 961 → 961、`packages/ui` 572、`apps/api` 107） | 本番Web/APIは非該当 |

`apps/web`の本番依存のhigh／criticalは0件。認証に影響するHigh／Criticalは無い。

### 8.2 認証に関係しない残り

`vitest@1`・`tinypool`・`vite@5`系（`packages/testing`、開発）、`tar`・`cross-spawn`・`node-forge`・`@xmldom/xmldom`ほか（`apps/mobile`のExpo CLI）。7.2章の記録と同じで、モバイル公開前の解消が必要。Expo資産の保全指示のため今回も更新していない。依存の一括更新、ワークスペース全体への上限なしoverrideは行っていない。

### 8.3 本番成果物の確認

- 本番ビルド（`next build`、`vinext build`）の配信対象（`.next/static`、`dist/client`）にソースマップは0件。ページが参照する全JS/CSSについて、`sourceMappingURL`の記載と`.map`の取得（HTTP 200）が無いことをHTTPで確認した（`next start`、`vite preview`の両方）。
- サーバー側（`.next/server`）のソースマップには元ソースの文字列が含まれるが、公開パスに無く、デプロイ対象にもならない（`dist`は0件）。
- テスト認証の識別子（`test-user:`、`fake-provider.test`、`devSessionService`、`mock-login`、`InMemorySessionStore`）は、本番出力（`.next/server`のソースマップを除く、`.next/static`、`dist`）に存在しない。
