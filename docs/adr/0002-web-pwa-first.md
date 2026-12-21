# ADR-0002: Web/PWA先行への正式決定

状態: **承認済み（2026-11-09, CEO決定）**
日付: 2026-11-09
関連: [ADR-0001（iOS先行構成の提案）](0001-ios-first-proposal.md) — 本決定により現在は不採用（superseded）。[未決定事項](../decisions/open-questions.md)の「先行公開」行も本決定を反映して更新。

## 背景

ADR-0001（2026-10-22、DRAFT）は「iOS先行」を提案として記録したが、CEO/正式仕様の承認を得るまでは未確定の扱いだった（`docs/decisions/open-questions.md`「先行公開」行、`docs/index.md`「範囲と技術方針の注意」節）。2026-11-09、CEOはHEISEIの公開順序をWeb/PWA先行へ正式に決定した。これはv2.0正式技術選定書（`資料/V2/HEISEI_技術選定書_v2.0.docx`、`.claude/rules/architecture.md`）が元々示していたWeb/PWA先行の方針と一致する決定であり、ADR-0001で提案されたiOS先行は採用しない。

## 決定

1. **Web/PWAを第一段階とする。** Next.js App Routerを優先して`apps/web`を新設する。
2. **既存のHono API（`apps/api`）を再利用する。** Web/モバイル共通のAPIとして維持し、Web専用に作り直さない。
3. **React Native/Expo（`apps/mobile`）は将来資産として維持する。** 削除・改名・破壊は行わない。ADR-0001で構築された認証境界・ドメインロジックの知見はWebにも引き継ぐ。
4. **既存のDB・認可（`packages/auth`）・quota（Durable Objects）・通報（reports）実装を保護する。** Web追加に伴いこれらの既存の安全機構を破壊しない。

## 対象外（本決定では確定しない事項）

- **DBプロバイダ（Supabase vs Neon）は未決定事項として明示する。** `.claude/rules/database.md`・`docs/architecture/api-db-trust-boundaries.md`はSupabase PostgreSQL/Authと記載しているが、実装（`packages/database/src/production-config.ts`）はNeon Postgresを使用しており、本ADRはこの不一致を解決しない。本決定の実行（`apps/web`構築）では、DBプロバイダをいずれの方向にも変更しない。
  - 追記（2026-12-21）: Neon PostgreSQLに確定した（[ADR-0003](0003-neon-postgresql-continuation.md)）。上の記述は決定時点の記録として残す。
- **既存のCloudflare/Neon stagingリソースの状態は変更しない。** `docs/audits/HEISEI-RECONCILE-PROOF-12-CLOSEOUT.md`に記録されたproof/staging双方の`uncertain`予約（proof 2件・staging 4件）、および関連するNeon project/branch、Worker、Durable Objects、Hyperdrive、Access application/policyは、本ADR・本決定に基づく作業では停止・削除・更新しない。
- 会費（315円/550円）、決済方式の分離、コイン規約、認証事業者選定、コミュニティ作成条件等、`docs/decisions/open-questions.md`に記載の他の未決定事項は、本決定の対象外であり変更しない。

## 理由

- v2.0正式技術選定書の方針と一致し、正式資料との矛盾を解消できる。
- 既存Hono APIをWeb/モバイル共通基盤として再利用することで、ADR-0001下で構築された認証・認可・ドメインロジックの二重実装を避けられる。
- ADR-0001下で得たiOS実装の知見（JWT境界設計、`packages/auth`のvisibility/access-policy等）はWeb追加後も有効であり、資産として失われない。

## 影響

- `apps/web`（Next.js App Router + Tailwind CSS + shadcn/ui基盤 + 既存`packages/theme`/`packages/domain`/`packages/validation`）を新設する。
- `packages/ui`（React Native向け）はそのまま維持し、Web専用UIは`apps/web`内に新設するコンポーネントとして分離する。
- Web認証/API境界（Cookie、CSRF/Origin/CSP、BFF方式等）は別途設計する（本ADRでは確定しない。詳細は関連の設計ドキュメントを参照）。
- PWA基盤（Web App Manifest、Service Worker基本対応等）を追加する。認証済み画面・個人情報・トークンはキャッシュしない。

## 承認

CEO、2026-11-09。本ADRは承認済みとして記録する。本ADRの対象外とした事項（DBプロバイダ等）は、別途CEO/仕様側の決定を待つ。
