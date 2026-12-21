# Cloudflare Workers上でのNext.js実行方式 比較調査（2026-11-09）

作成: Claude Code（HEISEI-WEB-001 第8節の調査タスク）
位置づけ: **調査・比較レポートのみ**。実際のCloudflareへのデプロイ、プロジェクト作成、有料プラン契約は一切行っていません。最終的なデプロイ方式の決定はCEO/CTOが行うものとし、本書はその判断材料としての推奨案を示すのみです。

参照した一次情報源はファイル末尾の「出典」にまとめています。断定できない情報は「確認できなかった」「要追加調査」と明記しています。

---

## 1. 比較対象

| 方式 | 概要 |
|---|---|
| `@cloudflare/next-on-pages` | Cloudflare **Pages** 向けにNext.jsをビルドするアダプタ。 |
| `@opennextjs/cloudflare`（OpenNext） | `next build`の出力をCloudflare **Workers** 上で動かすアダプタ。Cloudflareが既存Next.jsプロジェクトの移行先として推奨。 |
| `vinext` | Cloudflareが2026年2月に公開した、Next.jsのAPI表面をVite上に再実装するフレームワーク。**新規**Next.jsアプリに対してCloudflareが推奨する方式（既存プロジェクトはOpenNextのまま、互換性が整った時点で移行、という位置づけ）。 |

## 2. 各方式の評価

### 2.1 `@cloudflare/next-on-pages`

- **互換性**: App Router自体は対応するが、Next.jsの新しいバージョンへの追従が遅れており、機能制約が指摘されている。
- **安定性・成熟度**: **非推奨（deprecated）であることを複数の一次情報（npm配布ページの`Status: deprecated`表示、パッケージ自身のGitHub READMEでOpenNextへの移行を明記）で確認済み**。2025年12月時点の既知の不具合報告（ビルド後の関数サイズ肥大化等）もある。
- **費用**: Cloudflare Pages Functionsの無料枠はWorkers無料枠のリクエスト数にカウントされる（別建てではない）。
- **運用リスク**: **高い**。非推奨パッケージを新規プロジェクトの基盤にするのはリスクが大きい。
- **結論**: **新規採用は推奨しない**。

### 2.2 `@opennextjs/cloudflare`（OpenNext）

- **互換性**: Cloudflare公式ドキュメントでApp Router、Pages Router、Route Handlers、React Server Components、SSR/SSG/ISR、Partial Prerendering、`after()`に対応と明記。ただしNext.js 15の「Composable Caching (`'use cache'`)」はOpenNext公式サイトの記述時点では未対応（確認時点の情報。最新のchangelog確認を推奨）。
- **安定性・成熟度**: Cloudflare公式が既存Next.jsプロジェクトの移行先として案内しており、2026年時点でも現役。vinext登場後も「既存プロジェクトはOpenNextのまま使う」という位置づけで、短期的な廃止の兆候はない。
- **費用**: Cloudflare Workers課金モデルに準拠。無料プランは1日10万リクエスト・CPU時間10ms/リクエストの制限、有料プラン（Workers Paid、**最低$5/月**、リクエスト数無制限、CPU時間は最大5分まで設定可）。本プロジェクトの技術選定書が目安とする「1,000ユーザー規模で月1,000〜5,000円程度」の範囲内に収まる可能性が高いが、実際のトラフィック量次第で変動する（要継続監視）。
- **運用リスク**: 中程度。`next build`の出力を変換するアダプタ方式のため、Next.jsの大型バージョンアップ時に追従が必要。ビルド構成がやや複雑（Node.js互換性設定、`wrangler.jsonc`の調整等）。
- **既存リポジトリとの適合性**: 既存`apps/api`は素のCloudflare Workers + Hono + wrangler 3.114.17構成であり、OpenNextも同じWorkers実行環境を前提とするため、インフラ面（Workers/KV/D1等のバインディング、同一wranglerエコシステム）での一貫性が高い。
- **結論**: **現時点で最も実績があり、リスクが低い選択肢**。

### 2.3 `vinext`

- **互換性**: Next.js 16.x系のAPI表面を対象に、OpenNext公式情報源によれば**テストスイートの94%をカバー**（確認時点の情報。一次情報の日本語記事による）。Cloudflare公式ドキュメントは新規Next.jsアプリの既定の実行方式として位置づけている。
- **安定性・成熟度**: **2026年2月24日公開、まだ実験的（experimental）」と明記されており、大規模本番運用での実績はまだ確認できていない**。また「Cloudflareが将来のNext.jsバージョンとの互換性を保証するものではない」という注記も確認されている。
- **費用**: OpenNextと同様、Cloudflare Workers課金モデルに準拠すると見られる（vinext固有の追加費用は確認できなかった）。
- **運用リスク**: **現時点では高い**。実験的ステータス、本番実績の不足、Windows環境での`vinext deploy`直接利用は避けるべきという情報（コミュニティ記事）もあり、本プロジェクトの開発環境（Windows）との相性にも注意が必要。
- **既存リポジトリとの適合性**: `vinext init --platform=cloudflare`による自動セットアップが提供されるが、既存の`apps/api`（素のWorkers+Hono）や`packages/theme`等との統合実績は確認できていない（要追加調査）。
- **結論**: 将来的な有力候補だが、**現時点でHEISEIの新規apps/webに採用するのは時期尚早**と判断する（推奨案。最終決定はCEO/CTOに委ねる）。

## 3. 推奨方針（提案。CEO/CTOの承認が必要）

1. **短期（apps/web立ち上げ時点）**: `@opennextjs/cloudflare`（OpenNext）を採用する。実績・安定性・既存Workers基盤との整合性の観点から、現時点でリスクが最も低い。
2. **`@cloudflare/next-on-pages`は新規採用しない**（非推奨のため）。
3. **`vinext`は採用を見送るが、将来の再評価候補として記録する**。実験的ステータスが外れ、本番実績が蓄積された時点で移行コストを再評価することを推奨する。
4. 実際の採用・デプロイ実行（Cloudflareプロジェクト作成、課金発生、DNS切替等）は、本調査では一切行っていない。CEO/CTOの承認後、別Issueとして着手することを推奨する。

## 4. 未確認・要追加調査事項

- OpenNextの`'use cache'`対応状況は本調査時点の情報であり、実装着手時に最新のchangelogで再確認が必要。
- vinextと既存`apps/api`（Hono + Workers）・`packages/theme`等のworkspace構成との実際の統合可否は未検証。
- 実際のトラフィック量を想定した費用シミュレーションは行っていない（本調査はアーキテクチャ選定のための比較のみ）。

---

## 出典

- [Cloudflare Workers Framework Guides: OpenNext](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/)
- [OpenNext Cloudflare adapter](https://opennext.js.org/cloudflare)
- [Cloudflare Workers Framework Guides: Next.js](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/index.md)
- [Cloudflare公式ブログ: Deploying Next.js apps to Cloudflare Workers with the OpenNext adapter](https://blog.cloudflare.com/ru-ru/deploying-nextjs-apps-to-cloudflare-workers-with-the-opennext-adapter)
- [gihyo.jp: Cloudflare「vinext」公開記事（日本語）](https://gihyo.jp/article/2026/02/vinext)
- [IT Brief: Cloudflare unveils vinext, a Vite-based Next.js rival](https://itbrief.co.uk/story/cloudflare-unveils-vinext-a-vite-based-next-js-rival)
- [npm: @cloudflare/next-on-pages（deprecatedステータス）](https://npmjs.com/@cloudflare/next-on-pages)
- [Cloudflare Workers Pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)
