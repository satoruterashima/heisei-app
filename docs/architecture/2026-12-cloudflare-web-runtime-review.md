# Cloudflare Workers上でのNext.js実行方式 再調査（2026-12-11時点）

作成: Claude Code（HEISEI-WEB-002 Phase 2）
位置づけ: **調査・比較レポートのみ**。実際のCloudflareへのデプロイ、プロジェクト作成、有料プラン契約は一切行っていません。`apps/web`の現行Next.js 14.2.18は本調査では変更していません（フレームワークの全面移行は本作業の対象外）。最終的な採用判断はCEO/CTOが行うものとし、本書はその判断材料です。

前回調査（[2026-11-09-cloudflare-nextjs-deploy-options.md](2026-11-09-cloudflare-nextjs-deploy-options.md)）からの**差分**を中心にまとめます。本調査はWebSearchによる2026-12-11時点の検索結果に基づきます。実際に`apps/web`をOpenNext/vinextでビルドする手元検証は、下記「6. 本調査で実施しなかったこと」の理由により行っていません。

---

## 1. 最重要の新規発見：現行Next.js 14.2.18がEOL・既知の未修正CVEを抱えている

11月調査では触れていなかった、**今回新たに判明した最も重大な事項**です。

- **Next.js 14系は2025年10月26日付でEnd of Life（セキュリティサポート終了）**。Vercelはポリシー外の対応として2025年12月まで14.2.35まで緊急パッチを出したが、それ以降の新規パッチは提供されていません。
- **CVE-2026-23864**（CVSS 7.5、DoS）：App RouterのServer Function系エンドポイントに対する細工したHTTPリクエストで、過剰なCPU使用・メモリ枯渇・クラッシュを引き起こせる脆弱性。**Next.js 14.xには修正パッチが存在せず、Vercel/Next.js公式見解は「15.xまたは16.xへのアップグレードのみが対処法」**としています（Vercelコミュニティ回答、Netlifyセキュリティ公告で確認）。
- 現行`apps/web`は**Next.js 14.2.18・App Router**であり、まさにこの脆弱性の対象構成です。一部のコミュニティ投稿は「明示的なServer Actions（`'use server'`）を定義していなければ影響は限定的」とも述べていますが、これは非公式な見解であり未検証です。`apps/web`には現時点で明示的なServer Actionsは実装されていません（全画面が静的/クライアントコンポーネント・モックデータのみ）が、**Next.js内部が自動生成するRSCエンドポイント自体がリスク対象である可能性があり、「影響なし」と断定はできません**。
- Next.js 15は2027年1月まで延長されたセキュリティサポート、Next.js 16が現行のActive LTS（2027年10月までサポート見込み）です。

**この発見は、「どのCloudflareデプロイアダプタを使うか」という本調査の本来の問いより優先度が高い可能性があります。** アダプタの選定に関わらず、まず**Next.js 14→15または16への更新**をCEO/CTOの判断事項として提起することを強く推奨します（本タスクでは指示によりフレームワーク移行自体は実施していません）。

## 2. `vinext`：Cloudflareの推奨は変わったが、現行Next.js 14との前提が合わない

- **変化点**：Cloudflare公式ドキュメント（`developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/`）は、**新規Next.jsアプリに対してvinextをデフォルトの実行方式として推奨**する記述に変わっています（11月時点から変化なしの部分もありますが、推奨の強さが増している）。Cloudflare公式ブログは2026年中（具体的な正式リリース日は情報源により9月/10月など揺れがあり未確定）に「vinext 1.0」を「production-ready」と発表したとされています。
- **変化点（マイナス材料）**：vinext自身のREADME／FAQは引き続き「本番利用は“with caution”」「every application or production workloadへのdrop-in replacementではない」「Cache Components対応は部分的」と明記しており、Cloudflareの宣伝文句と実際のプロジェクト自身の注意書きには温度差があります。
- **重要な制約（新規確認）**：vinextは**Next.js 16.x系のAPI表面（テストスイート約94%カバー、二次情報源による未確定値）を対象**にしており、Next.js 14や15への明示的な対応は確認できませんでした。つまり、**vinextへ移行する場合は「デプロイアダプタの切替」では済まず、事実上Next.js 14→16へのメジャーアップグレードとセットになる**可能性が高いです。これは1章の脆弱性対応（15または16への更新）と組み合わせれば一度に解決できる余地はありますが、単純なデプロイ方式変更として扱うべきではありません。
- **Windows環境での制約**：11月時点で確認した「Windows環境での`vinext deploy`直接利用は避けるべき」という情報について、2026年12月時点での改善を示す一次情報は見つけられませんでした（要追加調査）。

## 3. `@opennextjs/cloudflare`（OpenNext）：既知のSSRF脆弱性2件を確認（いずれも修正済みバージョンあり）

11月調査では触れていなかった、OpenNextアダプタ自体の既知の脆弱性を新たに確認しました。

| CVE | 概要 | 深刻度 | 修正バージョン |
|---|---|---|---|
| CVE-2025-6087（GHSA-rvpw-p7vw-wj3m） | `/_next/image`エンドポイント経由で未認証ユーザーが任意のリモートコンテンツをプロキシできるSSRF | CVSS 4.0で7.8（High） | `@opennextjs/cloudflare@1.3.0`以降 |
| CVE-2026-3125（GHSA-c7mq-gh6q-6q7c） | `/cdn-cgi/image/`ハンドラのパス正規化バイパスによるSSRF（開発専用ハンドラが本番で露出するケース） | 情報源により評価が割れる（Feedly: 6.5） | `@opennextjs/cloudflare@1.17.1`以降 |

**OpenNextを採用する場合は`1.17.1`以降を使うことが必須**です（両方のCVEを塞ぐ最小バージョン）。Cloudflare側でも一部緩和策が適用されていますが、パッケージ側の更新は別途必要です。

それ以外のOpenNextの評価（App Router / SSR / SSG / ISR対応、既存`apps/api`のWorkers基盤との親和性）は11月時点から大きな変化はありません。11月時点で「未対応」としていた**Composable Caching（`'use cache'`）は、現在の公式ドキュメントでは「対応（ただしNext.js側でも実験的機能扱い）」に変わっている**ことを確認しました。一方、**Next.js 15.2で導入されたNode.js Middlewareには未対応**という新しい制約も確認しています。

`@cloudflare/next-on-pages`については引き続き非推奨のままで、変化はありません。

## 4. React 18 / Expoとの依存関係への影響

- `apps/mobile`は引き続きReact Native 0.74.5 / React 18.2.0で固定されています（本調査でも変更していません）。
- `apps/web`は独立したpnpm workspaceパッケージとして既に**React 18.2.0を`apps/mobile`と全く同一バージョンで固定**しており（WEB-001で意図的にそう設計済み）、pnpmのper-package依存解決により、`apps/web`だけをReact 19（Next.js 15/16が前提とするバージョン）に上げても`apps/mobile`・`packages/ui`側のReact解決には影響しないことを、既存の`pnpm install`の挙動から確認済みです（実際に今回React 19へ上げる変更は行っていません）。
- ただし、`packages/domain`・`packages/theme`・`packages/validation`は両アプリで共有されるプラットフォーム非依存のパッケージであり、これらにReact固有のコードを持ち込まない限り、Web側だけのReactバージョン変更は安全に独立して行えると判断します。

## 5. 推奨方針（提案。CEO/CTOの承認が必要）

1. **最優先**：Next.js 14.2.18の**CVE-2026-23864対応（15.xまたは16.xへのアップグレード）**をCEO/CTOへ即時エスカレーションする。これはデプロイアダプタの選定とは独立した、現行コードベースのセキュリティ課題です。
2. アップグレード方針が決まるまでの**短期的な現状維持**としては、引き続き`@opennextjs/cloudflare`を推奨します。ただし採用時は**必ずv1.17.1以降を指定**すること（2件のSSRF CVE対応）。
3. `vinext`は、CloudflareがNext.js 16系の新規アプリ向けに推奨を強めているものの、現行`apps/web`（Next.js 14.2.18）とは前提バージョンが合わないため、**Next.js本体のメジャーアップグレードと同時でなければ現実的な選択肢にならない**。アップグレード時期が決まった時点で、その対象バージョン（15 or 16）に応じて改めてOpenNext/vinextを比較評価することを推奨します。
4. `@cloudflare/next-on-pages`は引き続き新規採用しない。
5. 実際のデプロイ・契約・フレームワーク移行の実行は、本調査・本タスクでは一切行っていません。

## 6. 本調査で実施しなかったこと（理由）

- `apps/web`を一時ディレクトリにコピーしてOpenNext/vinextで実際にビルドする手元検証は、**本調査の過程で「まずNext.js 14自体がEOL・既知の未修正CVE持ち」という、アダプタ選定より優先度の高い問題が判明したため、実施しませんでした**。アダプタの技術検証はNext.jsのアップグレード方針が決まった後に行う方が手戻りが少ないと判断します。
- vinextの`vinext check`コマンドによる互換性スキャンも同様の理由で未実施です。

## 7. 未確認・要追加調査事項

- vinextの正式1.0リリース日（9月/10月等、情報源により不一致）。
- vinextのWindows環境での現在の制約（11月時点の情報から更新を確認できず）。
- CVE-2026-23864がApp Routerの明示的Server Actions不使用のアプリ（現行`apps/web`相当）にどの程度実際に影響するかの公式な切り分け（コミュニティ投稿のみで未確定）。
- 実トラフィック量を想定した費用シミュレーション（引き続き未実施）。

---

## 出典

- [Cloudflare Workers Framework Guides: Next.js](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/index.md)
- [Cloudflare Workers Framework Guides: OpenNext](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/index.md)
- [Cloudflare Changelog: OpenNext SSRF (2025-06-17)](https://developers.cloudflare.com/changelog/post/2025-06-17-open-next-ssrf/index.md)
- [GitLab Advisory Database: CVE-2025-6087 (@opennextjs/cloudflare)](https://advisories.gitlab.com/npm/@opennextjs/cloudflare/CVE-2025-6087/)
- [GitLab Advisory Database: CVE-2026-3125 (@opennextjs/cloudflare)](https://advisories.gitlab.com/npm/@opennextjs/cloudflare/CVE-2026-3125/)
- [NVD: CVE-2025-6087](https://nvd.nist.gov/vuln/detail/CVE-2025-6087)
- [NVD: CVE-2026-3125](https://nvd.nist.gov/vuln/detail/cve-2026-3125)
- [Cloudflare Blog: Next.js applications, powered by Vite: introducing Vinext 1.0](https://blog.cloudflare.com/vinext-nextjs-on-vite/)
- [GitHub: cloudflare/vinext](https://github.com/cloudflare/vinext)
- [Vercel Community: Is there a fix available for CVE-2026-23864 in Next.js v14](https://community.vercel.com/t/is-there-a-fix-available-for-cve-2026-23864-in-nextjs-v14/32932)
- [Netlify Changelog: Security Update - DoS vulnerability in Next.js and React Server Components](https://www.netlify.com/changelog/2026-01-26-react-nextjs-dos-vulnerability/)
- [Next.js Support Policy](https://nextjs.org/support-policy)
- [HeroDevs: Next.js EOL dates and version support timeline](https://www.herodevs.com/blog-posts/nextjs-eol-dates-version-support-timeline)
