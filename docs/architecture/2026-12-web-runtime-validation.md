# Cloudflare Workers実行基盤 検証結果（vinext / OpenNext）

検証日: 2026-12-11（HEISEI-WEB-003 Phase 4）
位置づけ: ローカル検証の結果。**採用方式はCEO/CTOが決定する（本書は推奨のみ）**。Cloudflareへのデプロイ、リソース作成、課金操作はしていない。
前段の調査: [2026-12-cloudflare-web-runtime-review.md](2026-12-cloudflare-web-runtime-review.md)（同書の「OpenNextは1.17.1以降」は本書の下記「OpenNextの最低版」で置き換える）

## 1. 検証条件

- 対象: `apps/web`（Next.js 16.5.0 / React 19.3.1）と依存する`packages/{domain,theme,validation}`を、方式ごとに別の一時ディレクトリへコピーして実施。本体の`apps/web`には両方式の設定を入れていない。
- 環境: Windows 11、Node 24.19.0、pnpm 11.20.0。previewはローカルworkerd、`127.0.0.1:8787〜8789`、HTTP。
- 版: vinext 1.4.8 / `@vinext/cloudflare` 1.5.1 / vite 8.3.0 / `@cloudflare/vite-plugin` 2.0.1 / `cf` 1.0.0、`@opennextjs/cloudflare` 1.20.20 / wrangler 4.173.1
- 確認方法: curl、ヘッドレスブラウザ（DevToolsプロトコル）、契約テスト（Vitest）

### OpenNextの最低版

**`@opennextjs/cloudflare` 1.20.2以上が必要**（[GHSA-2vc4-c4r6-p6v6 / CVE-2026-100409](https://advisories.gitlab.com/npm/@opennextjs/cloudflare/CVE-2026-100409/)、middleware回避、2026-10-15公開）。1.17.1では検証していない。今回は1.20.20で検証した。
追加で、二次情報には後続の GHSA-5crp-j778-fgmr（1.20.15以下、static-assets/regional cache構成でmiddleware保護を回避）の記載があるが、GitHub Advisory Databaseでは確認できなかった（404）。**採用する場合は1.20.16以上（できれば最新）**を指定する。

## 2. 検証結果

| 項目 | vinext | OpenNext | 備考 |
|---|---|---|---|
| 互換性チェック（`vinext check`） | PASS（92%、問題0・部分対応2） | 該当なし | 部分対応: turbopackの`rules`は無視（`resolveAlias`は有効）、App Routerの`reactStrictMode` |
| 本番ビルド | PASS | PASS | OpenNextは「Windowsは完全対応ではない」と警告。`pnpm`がPATHに無いと失敗 |
| ローカルpreview（workerd） | PASS | PASS | |
| App Router 5画面 / 404 | PASS | PASS | 200 / 存在しないパスは404 |
| RSC・クライアント遷移・ハイドレーション | PASS | PASS | 5遷移すべてソフトナビゲーション、文字数カウンタ反応、コンソールエラー0。ハッシュ無しの手書きRSCリクエストは404になるが実クライアントは200 |
| Route Handlers / BFF（`/api/auth/*`, `/api/bff/*`） | PASS | PASS | |
| Cookie（HttpOnly / SameSite=strict） | PASS | PASS | HTTPのためSecure属性は付かない（コードの仕様） |
| Secure属性（HTTPS） | NOT RUN | NOT RUN | |
| CSRF（Origin無し403・他Origin403・同一200・未認証401・logout後無効） | PASS | PASS | 条件は3章(1) |
| 契約テスト4件 | PASS | PASS | Node上で実行（workerd上ではない） |
| 静的アセット・アイコン | PASS | PASS | |
| `/_next/image` | PASS（200） | PASS（200） | リサイズ・最適化の効果は NOT RUN |
| PWA Manifest | PASS | PASS | |
| Service Worker | PASS（activated） | PASS（activated） | インストール操作・オフラインは NOT RUN |
| Cloudflare binding / Durable Objects | PASS | PASS | 検証用DO（SQLite）でカウンタが1→2→3。vinextは`ctx.exports`、OpenNextはカスタムworker＋`env`バインディング |
| 別Worker（`apps/api`）との接続 | NOT RUN | NOT RUN | |
| 静的ページのキャッシュ | PASS（`x-vinext-cache: HIT`） | 未構成（`x-nextjs-cache: MISS`） | OpenNextは既定設定では増分キャッシュ無し。設定は NOT RUN |
| `vinext deploy` / 実デプロイ（Windows含む） | NOT RUN | NOT RUN | 前段調査の「Windowsでの`vinext deploy`は避ける」は未再検証 |

### 依存関係監査（`pnpm audit --prod`、検証コピー）

| | vinext | OpenNext |
|---|---|---|
| critical / high / moderate / low | 0 / 2 / 7 / 1 | 5 / 4 / 8 / 1 |
| 主な内容 | high: vite（`vinext init`が8.3.0を固定、8.3.3以上で解消）、zod（`packages/validation`由来で方式と無関係） | critical: vitest・tinypool・cross-spawn（`wrangler`経由の依存に、ワークスペース固定のvitest 1.5.3が解決されたもの）、high: vite・cross-spawn・zod |

アダプタ本体への指摘はいずれの監査にも出ていない。

## 3. 検証で見つかった課題（方式に共通）

1. `NEXT_PUBLIC_APP_ORIGIN`は**ビルド時に埋め込まれる**。未指定でビルドすると、実行時に環境変数を与えてもlogoutとBFFのPOSTは500（フェイルクローズ、vinextで確認）。→ 検証後にサーバー専用の`APP_ORIGIN`へ変更した（`next start`で確認。vinext/OpenNext上での再確認はNOT RUN）。
2. 検証時点では`InMemorySessionStore`と`/api/auth/mock-login`がどちらのビルドでも到達可能だった（検証後に`development`/`test`以外で無効化するガードを追加。vinext/OpenNext上での再確認はNOT RUN）。ローカルで動いたのは単一isolateだからで、実環境ではDO実装が必須（[2026-12-session-store-design.md](2026-12-session-store-design.md)）。

## 4. 比較

| 観点 | vinext | OpenNext |
|---|---|---|
| セキュリティ | 本体のGHSAは今回の検索では見つからず（網羅調査ではない） | middleware回避・SSRFの修正履歴あり。版の追従が必須 |
| 公式サポート | Cloudflare公式が新規Next.jsの既定として案内。プロジェクト自身は本番利用に注意を促す（前段調査） | Cloudflare公式ガイドあり。Next.js 16.4.5以上に対応（peer指定） |
| HEISEIとの互換性 | 今回の機能範囲はすべて動作 | 同左 |
| ローカル開発 | Windowsで警告なし。ViteベースでNext.jsと挙動差の可能性 | `next dev`をそのまま使える。ビルドはWindowsで警告 |
| BFF / Durable Objects | `ctx.exports`で簡潔 | カスタムworkerが必要 |
| 設定の追加 | `vite.config.ts`、`cloudflare.config.ts`（新しい`cf/config`形式）、`"type": "module"` | `open-next.config.ts`、`wrangler.jsonc`（`apps/api`と同じ形式、ただしwrangler 4が必要） |
| パッケージ数（`.pnpm`直下、素のコピー約360） | 約510 | 約650 |
| サーバーバンドル | サーバーJS合計 約1.29MB（gzip 約386KB、DO検証込み） | `wrangler --dry-run`で 4753KiB（gzip 995KiB） |
| 運用コスト | Workers課金は同じ。実測は NOT RUN | 同左 |
| 将来の保守 | 若いプロジェクト（1.x）。Next.jsの再実装のため追従差のリスク | Next.js本体のビルド出力に依存。Nextの更新ごとに追従確認 |
| 移行の容易さ | `vinext init`（`--platform`等の指定が必要）。`next`系スクリプトは残るので戻しやすい | 設定2ファイル＋依存2件 |

サーバーバンドルは測定方法が違うため厳密な比較ではない。

## 5. 推奨（提案のみ）

- **第一候補: vinext**。今回の範囲は両方式とも動作したが、vinextは依存が少なく、バンドルが小さく、DOの接続が簡単で、Windowsでの警告もない。条件はviteを8.3.3以上にすること。
- **第二候補（退避先）: OpenNext 1.20.16以上**。Next.js本体の挙動を優先する場合に切り替える。
- 採用決定の前に必要な確認: Linux CIでのbuild/preview、承認を得たうえでのHTTPSステージング（Secure Cookie、実DO、キャッシュ）、3章の2件の対処。

## Next 16アップグレードの技術メモ

- (a) `apps/web/tsconfig.json`の`jsx`が`preserve`のままだと、forwardRef系コンポーネント（lucide-reactを含む）で型エラー（TS2786）になった。`react-jsx`で解消した。
- (b) TurbopackはNodeNext形式の`.js`指定を`.ts`へ解決できない。`next.config.mjs`の`turbopack.resolveAlias`（値は`apps/web`からの相対パス）で回避した。絶対パスや`file://`は失敗した。

## PWA最終確認（HEISEI-WEB-003 Phase 7）

`next build`＋`next start`（Next.js 16.5.0）を、CEOの作業環境と分離したヘッドレスEdgeで確認した。vinext/OpenNext上の結果ではない。確認後の変更はモック認証ガード、Origin環境変数、テスト用依存のみで、画面は変えていない。

| 項目 | 結果 |
|---|---|
| 5画面（375 / 768 / 1280px）、横スクロール無し | PASS |
| 下部ナビ（375pxのみ表示）、ヘッダーナビ（768px以上）、5遷移 | PASS |
| Manifest取得・インストール可能条件のエラー0件、アイコン192/512 | PASS |
| Service Workerがページを制御、Cache Storage・Web Storageが空 | PASS |
| `/api/auth/session`が`no-store`、本番ビルドの`mock-login`が404 | PASS |
| オフライン時 | ブラウザ標準のエラー画面（何もキャッシュしない仕様） |
| 実際のインストール操作、実機（iOS/Android） | NOT RUN |

軽微な指摘: ホームに`h1`が無い。`/friends`のタブ名が「HEISEI」のみ。

## 本体へのvinext導入後の確認（HEISEI-WEB-003-R1、2026-12-21）

vinext 1.4.9を`apps/web`に導入した状態（[ADR-0004](../adr/0004-vinext-cloudflare-workers.md)）で、ローカルのworkerdを使って確認した。

| 確認 | 結果 |
|---|---|
| `vite build`、`vite preview`で5画面・404・Manifest・Service Worker | PASS |
| 3つの画面幅、クライアント遷移5件、キャッシュ・Web Storageが空、インストール可能条件のエラー0件 | PASS |
| 本番ビルドの`mock-login`が404、偽のセッションCookieが401 | PASS |
| CSRF（同一Origin 200 / 他Origin・Origin無し 403）、`APP_ORIGIN`がWorkerの変数になる | PASS |
| `vite dev`でのログイン→BFF 200→ログアウト後は未認証、Cookieの`HttpOnly`/`SameSite=Strict` | PASS |
| Durable Object binding（一時的な検証用DOを追加して確認し、削除） | PASS |
| HTTPS上の`Secure`属性、実デプロイ | NOT RUN |

2026-12-22: 最終の依存バージョンで再確認した。本番相当previewは30/30、一時的な検証用Durable Objectを加えた構成は31/31、`vite dev`のログイン経路も成功。
