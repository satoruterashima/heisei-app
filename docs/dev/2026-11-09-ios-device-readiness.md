# iOS実機検証レディネス チェックリスト（静的調査）

作成日: 2026-11-09
作成: Claude Code（静的コードレビューのみ。`expo start`・実機・シミュレータでの実行は一切行っていない）
対象: `apps/mobile`（Expo SDK 51 / React Native 0.74.5）, worktree `claude/heisei-handoff-002` @ 現HEAD

**重要な前提**: 本ドキュメントの記載は全てコードの静的確認に基づく。実際に`expo start`・ビルド・実機起動を試みた結果ではないため、「動作する」「PASS」と判定した項目は一つもない。確認できていない事項は必ず「未検証（実機確認が必要）」と明記する。

## 1. ナビゲーション構成

- **expo-router未使用**。`apps/mobile/package.json`に`expo-router`依存はなく、`App.tsx`/`src/screens/DesignSystemScreen.tsx`内にも`expo-router`・`@react-navigation/*`の import は存在しない（`grep`で確認、0件）。
- 画面遷移はすべて`App.tsx`内の`useState<'home'|'threads'|...|'designSystem'>`によるif分岐の手動切替。ルーティングライブラリは一切介在しない。
- 影響: 現状は1ファイル内の条件分岐で足りているが、本日のトレンディ／スレッド／コミュニティ等の実画面を追加する際、どこかで画面遷移の仕組み（expo-router導入か、独自ナビゲーション実装の継続か）を決める必要がある。**これは実装方針の選択であり、CEO/CTOの承認が必要な論点として別途提起すべき**（本調査では判断しない）。

## 2. 依存・設定ファイル

| ファイル | 状態 |
|---|---|
| `apps/mobile/package.json` | 存在。expo ~51.0.0, react-native 0.74.5, expo-status-bar, lucide-react-native, react-native-svg。`@heisei/api-client`が依存に入っているが、後述のとおり未使用。 |
| `apps/mobile/app.json` | 存在。bundleIdentifier `jp.co.satoworks.heisei` 設定済み。 |
| `apps/mobile/tsconfig.json` | 存在。`expo/tsconfig.base`を継承、`strict: true`。 |
| `babel.config.js` | **存在しない**（リポジトリ直下・apps/mobile配下のいずれにも無し）。`babel-preset-expo@11.0.15`自体はexpoの依存として`node_modules`にホイストされ存在するが、プロジェクト側に`babel.config.js`が無い。Expo CLIで新規作成した場合は通常自動生成されるファイルであり、欠落は非標準構成。これにより`expo start`が実際に失敗するか、デフォルト設定で動くかは**未検証（実機確認が必要）**。 |
| `metro.config.js` | **存在しない**。本リポジトリはpnpmワークスペース（monorepoで`@heisei/ui`等をシンボリックリンク経由で参照）であり、Metroのデフォルト設定はpnpmの`.pnpm`配下のシンボリックリンク解決に対応していないことが一般的に知られている。`metro.config.js`で`watchFolders`やシンボリックリンク解決（`unstable_enableSymlinks`等）を明示していない場合、`@heisei/ui`/`@heisei/theme`/`@heisei/validation`等のworkspace参照をMetroが解決できず、バンドル時にモジュール未検出エラーになるリスクがある。**これは本プロジェクトの構成上もっとも疑わしいブロッカーだが、実際に`expo start`を実行していないため確定ではない（未検証）**。 |

## 3. アセット欠落

`app.json`は以下の画像ファイルを参照しているが、**`apps/mobile/assets/`ディレクトリ自体が存在せず、4ファイルとも欠落している**（`ls`で`No such file or directory`を確認）。

- `./assets/icon.png`（iOSアプリアイコン）
- `./assets/splash.png`（起動スプラッシュ）
- `./assets/adaptive-icon.png`（Android用、参考情報）
- `./assets/favicon.png`（Web用、参考情報）

**これは確定した欠落であり、Expo CLIがアセット解決時にエラーまたは警告を出す可能性が高い実在のブロッカー。** 実機・Expo Goでの起動前に、最低限`icon.png`と`splash.png`を用意する必要がある（デザイン方針書のロゴ規定に沿った正式アセットが必要。仮アセットでの動作確認は可能だが、正式配布には正式アセットが必要）。

## 4. Windows→iPhone実機検証の想定手順（未実施・手順の記録のみ）

1. このマシンとiPhoneを同一LAN（Wi-Fi）に接続する。
2. iPhone側にApp Storeから無料の「Expo Go」アプリをインストールする（Apple Developer登録・費用は不要）。
3. Windows側で（本調査では未実施）`pnpm --filter @heisei/mobile start`等でMetroを起動し、表示されるQRコードをiPhoneのカメラ／Expo Goアプリでスキャンする。
4. 上記3のMetro起動が成功するかどうかは、2節のbabel/metro設定状況・3節のアセット欠落の両方に依存するため、**現状では起動できる保証がない（未検証）**。
5. ファイアウォールでMetroのポート（デフォルト8081）がブロックされていないかの確認が別途必要（Windows環境特有の論点、未検証）。

## 5. Expo Go と Development Build の機能差

- 本アプリの依存（`expo-status-bar`, `lucide-react-native`, `react-native-svg`）は、確認した範囲ではいずれもExpo Go（SDK 51相当）がサポートする標準的なネイティブモジュールの範囲内と見られる。カスタムネイティブコードや、Expo Goに含まれない独自ネイティブモジュールの使用は現状のソースコードには見当たらない。
- そのため、**現時点の機能範囲ではExpo Goでの確認で足りる可能性が高いが、これも実際にExpo Go上で起動して確認したわけではないため推測**。将来、Push通知のネイティブ設定やカスタムネイティブモジュール（例: 生体認証、特殊なカメラ機能等）を追加する場合はDevelopment Build（EAS Build、有料/無料枠の確認が必要）への移行が必要になる。

## 6. 認証・API接続

- `apps/mobile`のソース（`App.tsx`, `src/screens/DesignSystemScreen.tsx`）内に`fetch(`・`axios`・`@heisei/api-client`の実使用は**0件**（`grep`で確認）。
- `package.json`には`@heisei/api-client`が依存として宣言されているが、実際にimportして使っているコードは存在しない（未使用の依存）。
- つまり現状のモバイルアプリは**完全に静的なローカルUIのみ**で、`apps/api`（Hono）への接続・認証（JWT等）・データ取得は一切実装されていない。「本日のトレンディ」のサンプルテキストもハードコードされている。
- 認証・API接続を実装する際は、HANDOFF-002レポートで触れたとおり、現在`origin/main`側の`packages/auth`（JWT/認可/可視性）が対応しているため、モバイル側からのBearer Token送信・保存（SecureStore等）の設計が別途必要になる。これは次の実装Issue候補として扱うべき領域であり、本調査では実装しない。

## 7. UI Gallery / CharacterCounterの表示上の懸念（静的レビューのみ）

- `App.tsx`の`designSystem`タブ表示部分は、`<DesignSystemScreen />`と戻るボタン（`TouchableOpacity`, `position: 'absolute', bottom: 24`）を**プレーンな`<View style={{flex:1}}>`でラップ**している。`DesignSystemScreen`自身は内部で`SafeAreaView`（react-native標準）を使っているが、戻るボタンはその`SafeAreaView`の**外側**にあるため、ホームインジケーターのあるiPhone（X以降、現行モデル全て）では戻るボタンがセーフエリア境界に近接・干渉する可能性がある。react-native標準の`SafeAreaView`はiOSでのみ有効で、`react-native-safe-area-context`（より堅牢な代替）は依存に含まれていない。**実機での見た目は未検証**。
- `DesignSystemScreen.tsx`の`TextInput`（`multiline`, 141文字カウンターのテスト用）には`maxLength`指定が無く、141文字を超えて自由に入力できる。`CharacterCounter`は超過状態を色で表示するのみで、入力そのものを制限しない。デモ画面としての仕様であれば問題ないが、本番の投稿UIとして使う場合は`maxLength`等の入力制限方式を別途決定する必要がある（既存テスト・仕様に判定方式の規定は無く、本調査では変更していない）。
- その他、長い日本語文字列の折り返し・フォントレンダリング・ダークモード時の配色（`userInterfaceStyle: "light"`固定のため現状はダークモード非対応）は**いずれも未検証**。

## 8. 総括：実機起動前に必要な対応（優先順）

1. **（確定済み不足）** `apps/mobile/assets/`配下に`icon.png`・`splash.png`等を用意する。
2. **（要確認・疑わしい）** `metro.config.js`を追加し、pnpmワークスペースのシンボリックリンク解決を明示的に設定する（pnpm monorepo + Expo/Metroの既知の組み合わせ論点）。
3. **（要確認）** `babel.config.js`を追加する（Expo標準構成との差異を解消）。
4. 上記1〜3を対応した上で、実際に`expo start`をこの環境（または開発者のローカル環境）で実行し、Metro起動の成否を確認する（本調査では未実施）。
5. 成功後、Expo Goアプリでの実機スキャン確認を行う（Apple Developer登録・費用なしで可能）。
6. 7節の表示上の懸念（セーフエリア、入力制限）は実機確認時に目視で評価する。

以上はすべて静的コードレビューに基づく。実機・シミュレータでの起動確認、Metro起動確認は本調査の範囲外であり、「実機検証PASS」は一件も記録していない。
