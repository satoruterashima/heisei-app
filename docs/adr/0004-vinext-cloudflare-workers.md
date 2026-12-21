# ADR-0004: Web実行基盤 — Cloudflare Workers向けにvinextを正式採用

状態: **ACCEPTED（CEO承認 2026-12-21、HEISEI-WEB-003-R1-CEO-APPROVAL）**
関連: [実行基盤の検証結果](../architecture/2026-12-web-runtime-validation.md)、[事前調査](../architecture/2026-12-cloudflare-web-runtime-review.md)

## 決定

`apps/web`のCloudflare Workers向けビルドにvinextを使う。承認範囲は設定の実装とローカル・CIでの検証まで。デプロイ、リソース作成、Secret登録、契約、課金は含まない。

## 理由

- ローカル検証で、5画面、Route Handler（BFF）、CSRF、PWA、Durable Object bindingがOpenNextと同様に動作した。
- OpenNextより依存が少なく、サーバーバンドルが小さく、Durable Objectを`ctx.exports`で扱える。Windowsでの警告もない。
- Cloudflareが新規Next.jsの既定として案内している。

## 構成

| 項目 | 内容 |
|---|---|
| 版 | vinext 1.4.9、`@vinext/cloudflare` 1.5.1、vite 8.4.4、`@cloudflare/vite-plugin` 2.2.0、`cf` 1.2.0、`@vitejs/plugin-rsc` 0.5.41（版は固定） |
| 設定 | `apps/web/vite.config.ts`、`apps/web/cloudflare.config.ts`、`package.json`の`"type": "module"` |
| コマンド | `dev:vinext` / `build:vinext` / `preview:vinext`。デプロイ用scriptは置かない |
| 併存 | `next dev` / `next build` / `next start`は残す。アプリのコードは変更していない |

版の確認（2026-12-21、GitHub Advisory Database）: 上表の版に該当するAdvisoryは0件。`@vitejs/plugin-rsc`の過去のcritical/highはすべて0.5.26以下が対象。

## 制約

- vinextはNext.jsの再実装で、若いプロジェクトである。`next build`との挙動差があり得るため、CIでは両方をビルドする。
- `vinext build`は`.next/types`を書き換えるため、`apps/web`の型チェックは`next typegen`で作り直してから実行する。
- `APP_ORIGIN`はビルドコマンドの環境変数から取り込み、Workerの変数になる。未設定だと状態変更ルートは500になる（フェイルクローズ）。環境ごとにビルドするか、デプロイ時の扱いを決める必要がある。
- 本番ビルドではモック認証が無効なため、本番相当のpreviewではログイン後の経路を確認できない（`vite dev`で確認する）。
- 静的ページのキャッシュ、画像最適化は未設定（none）。
- HTTPS上のSecure Cookie、実環境のDurable Objects、`apps/api`との接続は未確認。

## 代替案

OpenNext（`@opennextjs/cloudflare` 1.20.16以上）。vinextで解決できない問題が出た場合の候補として資料にだけ残し、本体に依存や設定は置かない。切り替えには改めて承認が必要。
