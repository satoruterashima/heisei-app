# HEISEI-WEB-003-R1 コミット対応表

作成日: 2026-12-22

GitHubのメール非公開設定に合わせ、未公開の25コミットの作者・コミッターのメールアドレスをnoreplyへ置き換えた。ファイル内容、日時、件名は変えていない。公開済みのコミットは変更していない。旧コミットはローカルのbackup refにだけ残し、pushしない。古いコミットの本文にある旧IDは、この表で読み替える。

| 旧 | 新 | 件名 |
|---|---|---|
| `3014119` | `3998eb7` | feat(mobile/ui): integrate local Design System gallery and 141-char CharacterCounter |
| `0375a9a` | `5d78953` | docs(dev): add Claude implementation-status memo and iOS device-readiness checklist |
| `fc8d119` | `f74bdef` | docs(adr): record CEO's 2026-11-09 Web/PWA-first decision as ADR-0002 |
| `ed2b04d` | `50fa041` | fix(sec-002): normalize block-route UUID casing to close an existence oracle |
| `80ca625` | `8cf2c0c` | feat(web): scaffold apps/web (Next.js App Router) with initial screens and PWA basics |
| `280bfa8` | `aefd8f0` | test(sec-002): add store-level UUID-normalization regression test |
| `ab2cae1` | `719698d` | feat(web): implement BFF session prototype and finalize auth design doc |
| `fbac0ff` | `5c44b67` | docs(architecture): Dec-2026 Cloudflare runtime and DB provider research |
| `7fa85a1` | `7a942b4` | fix(web): upgrade Next.js 14.2.18 -> 16.5.0 to resolve CVE-2026-23864 |
| `522563d` | `1b0d817` | fix(sec-002): normalize targetUserId in GET /api/v1/access |
| `bc42c48` | `71e9922` | ci: pin action SHAs and fail-closed on silently-skipped PG integration tests |
| `79a299f` | `9f196c7` | docs: Neon continuation ADR draft, auth-provider comparison, DO session design |
| `3e9a02b` | `6201c83` | fix(deps): scope and bound overrides, keep Expo tree unchanged, update web test stack |
| `5bceb81` | `7b8a38e` | fix(web): disable mock auth outside development/test, read origin at runtime |
| `1c34ab1` | `ed307c5` | docs: add Cloudflare runtime validation and WEB-003 security audit record |
| `2cb9204` | `ece2e8d` | docs: record WEB-003 PWA verification results |
| `5fe2f6f` | `6b21bc4` | docs: accept ADR-0003 (Neon PostgreSQL) and align Supabase references |
| `83f6ed7` | `9a5effe` | docs: compare authentication services (email, SMS, JWT, cost, export, data location) |
| `b54476b` | `a2a7d4e` | ci: run web contract tests, Next.js build and vinext build |
| `e5a7975` | `67bb6d5` | feat(web): adopt vinext for Cloudflare Workers builds (ADR-0004) |
| `991379e` | `761cfd3` | docs: record R1 production vulnerability assessment and vinext verification |
| `508b281` | `8df6319` | fix(api): reject invalid targetUserId and allow only listed CORS origins |
| `755a268` | `075860b` | fix(deps): update hono to 4.13.27 |
| `3d44cd4` | `51e39ff` | ci: self-check skipped-test detection and drop persisted checkout credentials |
| `dc1a6d5` | `cb9dc4a` | docs: record residual vulnerabilities, auth comparison, session revocation design and run rules |
