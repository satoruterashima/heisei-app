# Durable Objectsセッション設計（具体化）

作成日: 2026-12-11
作成: Claude Code（HEISEI-WEB-003 Phase 6）
位置づけ: `docs/architecture/2026-12-web-auth-implementation-plan.md`（HEISEI-WEB-002、セッションストアをDurable Objects方式に**推奨確定**済み）を実装可能な水準まで具体化したもの。実装済みプロトタイプ（`apps/web/lib/session-store.ts`の`InMemorySessionStore`）は引き続き開発・テスト専用であり、本書はそれを置き換える本番実装の設計である。**実際のDurable Objectsのデプロイ・作成は行っていない。**

---

## 1. 前提（既存実装からの再利用）

`packages/domain/src/durable-quota-store.ts`の`DurableObjectQuotaStore`／`LocalDurableObjectStorage`が、既にこのプロジェクトにおけるDurable Objects活用の確立パターンである。セッションストアもこのパターンを踏襲し、**新しい設計思想を持ち込まない**。

## 2. Session ID生成方式

- `crypto.randomUUID()`（`apps/web/lib/session-store.ts`で既に使用中のプロトタイプ実装と同じ）。Cloudflare Workers runtimeは`crypto.randomUUID()`をネイティブサポートしており、追加依存は不要。
- Session IDは**Durable ObjectのIDそのものには使わない**。`env.SESSION_DO.idFromName(sessionId)`で決定的にDOインスタンスへマッピングする（`idFromName`はSHA-256ベースのハッシュを内部で使用するため、Session ID自体の推測可能性とは独立した強度を持つ）。
- Cookie値としてブラウザへ渡すのはこのSession ID（不透明な文字列）のみ。`bearerToken`・`userId`等の中身はCookieに一切含めない（`apps/web/lib/session-cookie.ts`で既に実装・契約テスト済みの方針を継続）。

## 3. セッション保存構造（Durable Object内部）

```ts
interface SessionDoState {
  userId: string;
  bearerToken: string;       // apps/api 呼び出し用。packages/auth の JwksJwtVerifier が検証可能な形式
  createdAt: number;
  lastSeenAt: number;        // 最終アクセス時刻（複数端末のうちどれが最近使われたか等の監査に利用）
  expiresAt: number;
  deviceLabel?: string;      // 4節「複数端末」参照。Cookie作成時にUser-Agent等から簡易生成、必須ではない
}
```

- `this.state.storage.put('session', value)` で単一DOインスタンス内に保存（DurableObjectQuotaStoreと同じ`state.storage`パターン）。
- `this.state.storage.setAlarm(expiresAt)` を`create`/`touch`のたびに更新し、**alarm()ハンドラでDO自身を失効・自己破棄**する（`InMemorySessionStore`のコメントに既に記載した「eager eviction」方針の本番実装）。

## 4. ユーザー単位・セッション単位の失効方式／複数端末／ログアウト

- **セッション単位の失効（通常ログアウト）**: 該当DOインスタンスの`destroy()`を呼び、`state.storage.deleteAll()`する。既存プロトタイプの`SessionStore.destroy(sessionId)`契約をそのまま実装として満たす。
- **ユーザー単位の一括失効（全端末ログアウト、不正検知時の強制ログアウト等）**: Durable Objectは`idFromName`で個々のセッションごとに分離されるため、「このuserIdの全セッションを失効」は単一DO呼び出しでは完結しない。別途**ユーザー単位のセッションID一覧を持つ補助インデックス**が必要。
  - 方式案: `env.USER_SESSIONS_DO.idFromName(userId)`という**別のDO**（1ユーザー1インスタンス）に「有効なセッションIDのSet」を保持し、セッション作成時に登録、破棄時に削除。「全端末ログアウト」時はこのインデックスDOから全セッションIDを読み出し、各セッションDOへ破棄を並列実行する。
  - これは`packages/domain`に新規実装が必要な部分であり、**本書では設計のみ、実装は行っていない**。
- **複数端末**: 同一`userId`で複数の`sessionId`（＝複数Cookie、複数ブラウザ/デバイス）が同時に有効であることを許容する設計とする（上記のユーザー単位インデックスがこれを前提にしている）。

## 5. セッション期限・トークン更新

- プロトタイプでは`SESSION_TTL_MS = 24時間`を仮値としている（`apps/web/lib/session-store.ts`）。**正式な値はCEO/CTO確認事項**（`docs/decisions/open-questions.md`に類する運用判断であり、本書では確定しない）。
- `bearerToken`（上流JWT）自体の有効期限が先に切れた場合の扱い: セッションDOは`bearerToken`の`exp`クレームを検証する責務を持たない（それは引き続き`apps/api`側の`packages/auth`の役割）。セッションDOが保持する`bearerToken`が期限切れになった場合、`apps/web`のBFFルートは`apps/api`から401を受け取り、**セッションを破棄してブラウザに再ログインを促す**（トークンの自動リフレッシュは、リフレッシュトークン機構自体が`packages/auth`に存在しないため、本書の範囲では実装しない。リフレッシュトークン導入は別途の設計判断）。
- `touch()`操作（セッションDOへの通常アクセス時に`lastSeenAt`とalarmを更新）はスライディング有効期限（アクセスのたびに延長）を実現するために必要。固定有効期限とスライディング有効期限のどちらを採用するかは**CEO/CTO確認事項**とする。

## 6. CSRF・Cookie属性

変更なし。`apps/web/lib/session-cookie.ts`（HttpOnly/Secure/SameSite=Strict）、`apps/web/lib/origin-guard.ts`（Origin検証）は既に実装・契約テスト済みであり、セッションストアの実装先がDurable Objectsになってもこの2つのファイルのインターフェースは変わらない（`SessionStore`インターフェースの実装を差し替えるだけで済む設計、2節参照）。

## 7. 認証済み応答のキャッシュ禁止

`apps/web/app/api/auth/session/route.ts`は既に`Cache-Control: no-store`を設定済み（契約テストで検証済み）。Durable Objects版への切替後も、BFFルート側のこのレスポンスヘッダー方針は変更しない。

## 8. セッション固定攻撃対策（セッションフィクセーション）

- ログイン成功時に**必ず新しいSession IDを発行**し、ログイン前に存在していた可能性のある古いCookie値を使い回さない（`mock-login`ルートは既に`sessionStore.create()`で新規IDを発行しており、この方針に合致）。
- 本番実装時の追加対策: ログイン成功時、もし既存のセッションCookieが送られてきていた場合は、それを再利用せず明示的に無視し、新規作成したセッションIDで上書きする実装にする（現在のプロトタイプは常に新規作成のため既にこの性質を満たすが、本番実装時にこの前提を壊さないようコメントで明記すべき）。

## 9. Durable Objects障害時の動作

- Cloudflare Durable Objectsは単一リージョンの単一インスタンスであるため、**そのDOが配置されたデータセンターの障害時は該当セッションにアクセスできなくなる**（Cloudflareの一般的なDO可用性特性）。
- フェイルモード: セッションDOへのアクセスが失敗した場合、BFFルートは**フェイルクローズ**（未認証として扱い、401を返す）を既定とする。フェイルオープン（エラー時に認証済み扱いにする）は絶対に採用しない。
- 既存の`packages/domain`のquota実装（`DurableObjectQuotaStore`）における障害時方針があれば、セッションストアもそれに合わせることが望ましい（本書では`packages/domain`の既存コードを変更していないため、既存方針の確認はCEO/CTOまたは実装時の追加調査事項とする）。

## 10. リプレイ対策

- Cookie自体はTLS（Secure属性）配下でのみ送信されるため、ネットワーク盗聴によるリプレイは通常のHTTPS保護範囲内。
- Session IDの**使い回し検知**（同一Session IDが短時間に地理的に離れた複数IPから使われる等の異常検知）は、本書の範囲では設計していない（将来の不正検知機能として別途検討、`packages/auth`の`access-policy.ts`的な設計と組み合わせる余地がある）。

## 11. InMemorySessionStoreの本番利用禁止の仕組み

重要なセキュリティ要件（HEISEI-WEB-003 9章）: **InMemorySessionStoreが本番で誤って有効化されない**ことを保証する必要がある。

実装済みの対策（HEISEI-WEB-003）:
- `apps/web/lib/session-store.ts`の`isMockAuthAllowed()`は、`NODE_ENV`が`development`または`test`のときだけ真になる許可リスト方式（未定義なら無効）。
- 偽の場合、`/api/auth/mock-login`は404、`InMemorySessionStore.create`は例外、`get`は常に`null`（認証済みルートは401）。
- 契約テストで`production`と未定義の両方を検証。`next build`＋`next start`で`mock-login`が404になることも確認した。vinext/OpenNext上では未確認。

ルート自体はビルド出力に残る。本番実装ではDurable Objects版の`SessionStore`に差し替え、`mock-login`を削除する。

## 12. 未決定・持ち越し事項（CEO/CTO確認が必要）

- セッション有効期限の正式な値（固定 or スライディング）。
- ユーザー単位の全端末ログアウト機能の実装要否・優先度。
- Durable Objects障害時のフェイルクローズ方針の正式承認（本書では安全側の推奨として記載したのみ）。
- 実認証の実装時に`mock-login`ルートを削除する（本番では無効化済み）。
- リフレッシュトークン機構の要否（現状`packages/auth`に存在しないため、導入するか、JWT期限切れ時は常に再ログインを求める方針で割り切るかの判断）。

## 13. 期限・失効・競合の補完（2026-12-22、HEISEI-WEB-003-R1）

以下は**CEO未承認の提案**。実装はWEB-004で行う。4章の「インデックスを読んで各セッションを破棄」と5章の期限の記述は、本章で置き換える。

### 13.1 期限（提案）

| 項目 | 値・方針 |
|---|---|
| アイドル期限 | 7日（認証済みの利用者操作で延長。状態確認とトークン更新では延長しない。2026-12-22 CEO承認） |
| 絶対期限 | 30日（延長しない。2026-12-22 CEO承認） |
| Session ID再生成 | ログイン、認証レベル・権限・認証情報の変更時。旧IDは失効させる |
| ログアウト | サーバー側で失効してからCookieを削除する |
| 全端末失効 | アカウント停止、電話番号・メール・パスワードの変更時 |
| 再認証 | 課金、退会、認証情報の変更、管理操作 |
| DO障害 | フェイルクローズ（401または503）。認証済みとして扱わない |

### 13.2 失効の正は「世代番号」

複数のDOをまたぐ原子的トランザクションは無い。そこで失効の判定を、ユーザー単位DO（`UserSessionsDO`）の1か所で決まる形にする。

- `UserSessionsDO`は`generation`（整数）と`disabled`を持つ。
- セッションDOは作成時の`generation`を保存する。
- **すべての認証要求で**、セッションの期限に加えて「保存した`generation`が現在値と一致し、`disabled`でない」ことを確認する。どちらかの呼び出しが失敗したら認証しない。
- 全端末失効は`generation`を1増やすだけで完了する。この1回の書き込みが成功した時点で、以後の要求はすべて拒否される。個々のセッションDOの削除は後片付けで、失敗しても認証は復活しない。
- セッションID一覧は後片付けと端末一覧の表示にだけ使う。一覧に漏れがあっても失効には影響しない。

### 13.3 競合・部分失敗

| 状況 | 扱い |
|---|---|
| 作成中に全端末失効が起きた | 作成の最初に`generation`を読み、その値を保存する。失効が後なら値が古くなり、拒否される |
| `touch`とログアウトの競合 | 同じセッションDOで直列化される。`touch`は既存レコードがある場合だけ更新し、レコードを作らない |
| ログアウトの応答が失われて再試行 | 削除は何度実行しても同じ結果。`create`は新しいIDでのみ行うため、再試行で旧セッションは戻らない |
| 期限切れのalarmが遅れた | alarmに頼らず、要求ごとに期限を確認する |
| 失効の書き込みが失敗した | 成功として応答しない。再試行するかエラーを返す |

キャッシュ（`generation`をBFFや別の場所に保持すること）は失効の遅れを生むため行わない。要求ごとにDO呼び出しが2回になる費用は、WEB-004で測定する。


## 14. authenticate() と進行中リクエストの限界（WEB-004-A-R2）

- 手順: (1) セッションDOでread、(2) アカウントDO（停止・世代）を確認、(3) セッションDOの `touch()`（または touch 不要時は再 `read()`）で生存を再判定し、結果が無ければ未認証、(4) 世代とアカウント状態を再確認。`touch()` は期限切れ・削除・失効のときは `null` を返し、成功として扱わない。
- セッションDOとアカウントDOは別オブジェクトのため、全体を一つの原子操作にはできない。(3) の後に停止・全端末失効が確定したリクエストは、(4) で検知できなければ最後まで処理される可能性がある。この窓は「1回のリクエスト処理時間」に限られ、次のリクエストでは必ず未認証になる。
- DO呼び出しが失敗した場合は例外として上位に伝え、認証成功とは扱わない（BFFは失敗応答）。状態確認や更新（`touch:false`）は期限を延長しない。
- 実workerdで次を試験済み: 読取後のログアウト、読取後の期限切れ、読取後の全端末ログアウト、読取後の停止、touch後の停止、touch呼び出し失敗。
