# HEISEI

## 概要

HEISEIは、1989年〜2006年頃のインターネット文化・デジタルカルチャーを入口に、141文字投稿・スレッド・コミュニティ・マイフレ・交換日記・メール・足あと・キリ番・本日のトレンディ・着せ替えを通じて「話題と趣味でつながる」オンライン交流型SNSです。対象年齢は18歳以上、Web/PWAを第一段階、将来的にネイティブアプリを想定します。

> **2026-11-09追記**: 上記「Web/PWAを第一段階」はCEOにより正式決定として確定した（[ADR-0002](docs/adr/0002-web-pwa-first.md)）。これに先行して構築されたiOS版（`apps/mobile`, React Native/Expo, [ADR-0001](docs/adr/0001-ios-first-proposal.md)）は削除せず将来資産として維持する。

外向け広告では「平成をテーマにしたSNS」と説明できますが、サービス内では運営が「平成」「懐かしい」「あの頃」を過度に連呼せず、自然な現在のSNS体験として提示します。

## 一次情報源（仕様・設計の正）

本プロジェクトの正式な仕様・設計は `資料/V2/` 配下のドキュメントを正とします。以下のルールファイルは、それらを開発時に参照しやすい形で要約したものであり、詳細や数値の再確認が必要な場合は必ず一次資料に当たってください。

* `資料/V2/HEISEI_企画要件定義_基本設計書_v2.0.docx`
* `資料/V2/HEISEI_会員ワークフロー仕様書_v2.0.docx`
* `資料/V2/HEISEI_技術選定書_v2.0.docx`
* `資料/V2/HEISEI_正式デザイン方針書_v2.0.docx`
* `モックアップ/` - 画面モックアップ（本番用・販促用・没案）

## 詳細ルール

作業ルールの詳細は `.claude/rules/` 配下を参照してください。

* [`.claude/rules/project.md`](.claude/rules/project.md) - プロジェクト固有ルール（サービス仕様の要約・用語統一・数値仕様）
* [`.claude/rules/architecture.md`](.claude/rules/architecture.md) - 技術設計ルール（技術構成・API/ドメイン設計・セキュリティ）
* [`.claude/rules/database.md`](.claude/rules/database.md) - DB関連ルール（データモデル・DB運用方針）
* [`.claude/rules/design.md`](.claude/rules/design.md) - デザインルール（カラー・タイポグラフィ・コンポーネント・着せ替え）

## サブエージェント体制

本プロジェクトは仕様・設計を固めたのち、役職分担されたサブエージェント（`.claude/agents/` 配下）を用いて開発を進めます。各エージェントの役割・担当領域は [`.claude/agents/README.md`](.claude/agents/README.md) を参照してください。
