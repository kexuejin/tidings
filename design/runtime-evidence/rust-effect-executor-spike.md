# 桌面 agent 编排「决策全 Rust」阶段 2 深水区 spike：EffectExecutor 地基真实读数

工作树：`.agents/worktrees/refactor/ra-orch`（分支 `refactor/ra-orch`，基线 HEAD `fdaa14ea`，全程未新建 worktree）。
新增 crate：`crates/effect-store/`（package `effect-store`），已注册 workspace members 并更新 `crates/Cargo.lock`。

设计依据：任务下达的「§3 EffectExecutor + §4 HostAPI store」语义描述，以及本仓已实现的 Kotlin 参考
`orchestration/.../CommitJournal.kt`（COMMITTING→写入→state CAS→COMMITTED 四阶段 + post-hash 恢复）、
`orchestration/.../FileStore.kt`（0600 + fsync + 原子 rename + 按 key 删除）、
`orchestration/.../HostStore.kt`（namespace + opaque key + bytes 接缝）。

> 说明：`docs/plans/STATE-COORDINATION-REFACTOR-DESIGN.md` 是被 `.gitignore` 排除的工作材料，
> 在这份工作树里**没有物理文件**（已在 main 仓 docs/plans、ra-orch 工作树、Spotlight 中逐一找过）。
> 因此本轮不是「照设计稿逐条实现并核对」，而是按任务给出的语义 + 已落地 Kotlin 参考实现；
> 这一点在 §6 如实记为边界，不假装读过一份不在场的文档。

---

## 0. 结论

- **Rust 侧最小可验证闭环已落地并真跑通过**：outbox 台账 + 多 key 原子提交 + 幂等 +
  receipt 回写 + 崩溃恢复 + 0600 原子文件适配器。
- **崩溃恢复能守住「恰好一次」**：五个崩溃边界，重启恢复后重放同一决策，effect 执行次数都是 1，
  状态只前进 1，outbox 只有 1 行。双 effect 批量提交同样全落或全不落。
- **反向注入逐条判红**：stale CAS / 篡改 post-hash / 损坏 journal / 同键不同 payload
  四类注入全部被检出；正向（正常提交 + 重放）绿。源码守卫自身也做了反向注入自检。
- **这是地基，不是完整执行器**：effect 真执行、HostAPI 接线、桌面路由接入都还没做（§6）。
- **验证方式不是 rust-anything diff**：本能力没有 Kotlin→Rust 的迁移源，靠崩溃点矩阵 +
  反向注入 + cargo test / clippy / 门禁证明，不能写「diff N/N 通过」（§6）。

---

## 1. 实现清单（严格限于地基）

| 能力 | 落点 | 做法 |
|---|---|---|
| outbox 台账 | `src/model.rs::OutboxEntry` | effect_id + idempotency_key + kind + payload_hash + status(pending/done/failed/uncertain) + receipt + error |
| 多 key 原子提交 | `src/lib.rs::commit_batch_seam` + `src/journal.rs` | journal COMMITTING → 写全部 outbox key → state CAS → journal COMMITTED；journal 的 `write_keys` 列出每个写入 key |
| 恢复 | `src/journal.rs::recover_journal` | post-hash 匹配 ⇒ 前滚（只补 COMMITTED 标记，不重放写入）；不匹配 ⇒ 按 write_keys 逐 key 回滚；损坏 ⇒ 记入 broken，不猜 |
| 幂等 | `commit_batch_seam` 预检 | 同 idempotency_key 命中且 payload_hash 相同 ⇒ AlreadyCommitted；同键不同 payload ⇒ ContractViolation；部分重复 ⇒ Conflict |
| receipt | `record_receipt` / `run_effects` | success 写 done + receipt；failure 写 failed + error；uncertain 不改 success；缺 outbox 行报 MissingEntry |
| 0600 原子写 | `src/store.rs::FileStore` | mode(0o600) → fsync 文件 → 原子 rename → fsync 目录；删除只按具名 key 逐一删，无递归删除 |
| 接缝纪律 | `FileStore::open(root, namespace)` | root 与 namespace 都是参数；不碰绝对路径 / home / 平台临时目录 / 子进程；key 经 hex 编码成扁平文件名，拒绝 `..` 与绝对路径命名空间，拒绝 symlink 根 |
| 源码守卫 | `tests/seam_guard.rs` | 剥注释后扫生产 .rs；反向注入 5 条必须全红，注释与不透明 key 不误报 |

相对 Kotlin 参考的**有意增强**：journal 增加 `integrity_hash`（对 payload 规范序列化的 SHA-256），
使「篡改 post-hash」「损坏 journal」能被判为 broken，而不是被当成正常的「state 未落地 ⇒ 回滚」。
详见 §7。

---

## 2. 真跑读数

### 2.1 新 crate（`cd crates && cargo test -p effect-store`）

| 测试二进制 | 结果 |
|---|---|
| `tests/crash_matrix.rs` | **2 passed / 0 failed**（五边界矩阵 + 多 key 批量矩阵） |
| `tests/functional.rs` | **2 passed / 0 failed**（功能闭环 + 0600 权限实测） |
| `tests/reverse_injection.rs` | **6 passed / 0 failed**（正向 1 + 反向 5） |
| `tests/seam_guard.rs` | **3 passed / 0 failed**（真实源码零命中 + 反向 5 条全红 + 不误报） |
| 合计 | **13 passed / 0 failed / 0 ignored** |

`cargo clippy -p effect-store --all-targets -- -D warnings`：**Finished，无告警**（0 warning）。
已修的 4 条 lint：needless borrow / manual_is_multiple_of / chunks_exact→as_chunks / cloned-ref-to-slice-refs，
都是按建议改写，没有用 `#[allow]` 放过。

### 2.2 全 workspace（`cargo test --workspace`）

**122 passed / 0 failed / 1 ignored**（exit 0）。
新 crate 12→13 条加入后从 121 变 122，其余 crate 全绿，无回退。
原始输出是会话内临时文件，不入库；§8 的命令可原样复现。

### 2.3 门禁全集

`./gradlew :cjkLiteralGate … :protocolParityGateSelfTest --continue`：
**BUILD SUCCESSFUL in 1m，35 个 task 实际执行，0 条 FAILED**（含 27 个具名门禁 + 依赖 task）。
其中：

- `orchestratorCutoverGate: PASS (5 checks)`，`orchestratorCutoverGateSelfTest` 通过；
- `protocolParityGateSelfTest`：12 条坏规格注入逐条 RED-OK，0 条漏判；
- 其余 selfTest（driverSpec / pluginManifest / stage / platformBoundary / topicWire / entitySpec）均执行且无 FAILED。

`python3 tools/unused-imports.py --check` ⇒ exit 0；
`python3 tools/check-design-palette.py --css-vars` ⇒ exit 0（原型与桌面 Web UI 均 OK）。
原始输出是会话内临时文件，不入库；§8 的命令可原样复现。

新 crate 与 workspace 注册**不会被这些门禁扫到**（它们的扫描根是 Kotlin/TS/Python 源集，
`orchestratorCutoverGate` 只扫 `crates/ticket-reducer/src`），所以门禁全绿只证明「没有回退」，
不证明「新 crate 被门禁覆盖」——新 crate 自己的覆盖来自 §2.1 的 13 条测试与源码守卫。

---

## 3. 崩溃点矩阵（真实读数）

`cargo test -p effect-store --test crash_matrix -- --nocapture` 的逐点输出：

```
running 2 tests
CRASH-MATRIX after-journal:     recover=(0,1,0,broken=0) replay=Applied          effects=1 state=1 outbox=1
CRASH-MATRIX after-writes:      recover=(0,1,0,broken=0) replay=Applied          effects=1 state=1 outbox=1
CRASH-MATRIX after-state-cas:   recover=(1,0,0,broken=0) replay=AlreadyCommitted effects=1 state=1 outbox=1
CRASH-MATRIX before-committed:  recover=(1,0,0,broken=0) replay=AlreadyCommitted effects=1 state=1 outbox=1
CRASH-MATRIX after-committed:   recover=(0,0,1,broken=0) replay=AlreadyCommitted effects=1 state=1 outbox=1
BATCH-MATRIX AfterJournal:    replay=Applied          effects=2 outbox=2 state=1
BATCH-MATRIX AfterWrites:     replay=Applied          effects=2 outbox=2 state=1
BATCH-MATRIX AfterStateCas:   replay=AlreadyCommitted effects=2 outbox=2 state=1
test result: ok. 2 passed; 0 failed
```

`recover=(前滚, 回滚, 已提交, broken)`。读法：

- **COMMITTING 后 / 写入后**：state CAS 未落地 ⇒ 回滚（删 journal 与具名 outbox key），宿主重放决策后
  重新提交 ⇒ 恰好一次。
- **state-cas 后 / COMMITTED 前**：state post-hash 匹配 ⇒ 前滚只补 COMMITTED 标记，不重复写入；
  重放命中幂等 ⇒ AlreadyCommitted ⇒ 恰好一次。
- **COMMITTED 后**：识别为已提交，重放幂等 ⇒ 恰好一次。
- 批量（2 个 effect）：任一边界崩溃后，恢复 + 重放得到 **2 个 outbox 行 / 2 次执行 / 1 次状态前进**，
  没有半提交批次存活。

「state-cas 后」与「COMMITTED 前」在本设计里是同一个持久化边界（两步之间没有写操作），
用两个注入点分别验证，得到相同读数；这是诚实标注，不是把一个点伪装成两个。

---

## 4. 反向验证（逐条红）

| 注入 | 期望 | 实测 |
|---|---|---|
| stale CAS（真实版本 1，注入 expected=0） | `CasFailed`，不留 outbox，state 不前进 | 红判成立：返回 `CasFailed`，outbox 无行，`decision_count==1` |
| 篡改 journal 的 post-hash（合法 64 hex、不改 integrity_hash） | recovery 记 broken，不前滚不回滚、不写 success | 红判成立：`broken.len()==1`，`rolled_forward==rolled_back==0`，outbox 仍 pending |
| 损坏 journal（写入非 JSON 字节） | recovery 记 broken | 红判成立：`broken==["journal/state"]` |
| 同 idempotency_key、不同 payload_hash | `ContractViolation`，原行不变 | 红判成立：返回 `ContractViolation`，原 `payload_hash==H1`，`decision_count==1` |
| 源码反向注入 5 种（绝对路径 / HOME / 子进程 / java.io.File / tmpdir） | 守卫逐条检出 | 红判成立：5 条全部命中 |
| 正向：正常提交 + 重放 | Applied → AlreadyCommitted | 绿判成立：1 个 outbox 行，`decision_count==1` |
| receipt 语义 | uncertain 不写 success；failure 写 error；缺行报 MissingEntry | 全部成立 |

---

## 5. 功能级闭环（证明「恰好一次」）

`tests/functional.rs::decision_effect_receipt_replay_is_exactly_once`：

1. 提交一个决策事件 `tick-1` ⇒ state 前进 1、processed_events=`[tick-1]`、outbox 1 行且 `pending`；
2. 通过注入的 effect runner 执行 ⇒ runner 计数 =1，receipt 回写为 `done` + `receipt:fx:fixed:0`；
3. 重新打开 store、recover、重放同一决策 ⇒ `AlreadyCommitted`，`run_effects` 无 pending 行，
   runner 计数仍 =1，outbox 仍 1 行，state 仍 `decision_count==1`。

另有 `file_permissions_are_0600` 实测：store 目录内每个文件权限位都是 `0600`，文件数 ≥3
（data + version + journal）。

---

## 6. 诚实边界（不要越过）

1. **这是地基，不是完整执行器**。effect 的**真实执行没有做**：`run_effects` 接收的是测试注入的
   runner 闭包，没有接 CLI / 子进程 / HTTP / 桌面 API。真实执行、失败补偿、单写者邮箱都还没做。
2. **HostAPI 接线没做**：Rust crate 自己持有一个 `FileStore` 适配器，但生产侧
   `HostAPI.openStore(namespace)` → Rust store 的桥接、桌面路由接入都没做；生产调用点零切换，
   和阶段 0/1 一样「只建能力，不切行为」。
3. **没有 Kotlin diff 源，验证口径与 rust-anything 迁移不同**。本能力是新增 crate，没有对应的
   Kotlin 实现可以 record→port→diff；判据是崩溃点矩阵 + 反向注入 + cargo test / clippy / 门禁，
   **不能写「diff N/N 通过 / gate 13/13」**。这是本轮与阶段 0/1 证据最大的口径差异。
4. **设计稿不在工作树**：§0 已说明，`STATE-COORDINATION-REFACTOR-DESIGN.md` 是被忽略的工作材料，
   本实现以任务语义 + Kotlin 参考为准，未逐条核对设计稿原文。
5. **journal 完整性哈希不是 HMAC**：`integrity_hash` 能挡住意外损坏与朴素篡改，但攻击者若能重算
   SHA-256 就能伪造。真实部署需要宿主持密钥的 MAC；本 spike 把它记为后续项，不声称抗恶意篡改。
6. **「uncertain 不写 success」是 fail-closed，不等于外部恰好一次**：claim 把 pending 变成 uncertain
   后再调用 runner；若在 claim 之后、effect 真正生效之前崩溃，该行停在 uncertain 且不会重试，
   外部效果可能是零。这是「不谎报成功」的代价，不是「外部副作用恰好一次」的证明。
7. **单写者假设**：commit 用 state key 的 CAS 检测并发写入，但没有实现单写者邮箱 / 租约；
   多进程同时写同一 namespace 的冲突处理留完整执行器阶段。
8. **只新增，不改存量**：除 `crates/Cargo.toml` 的 members 注册与 `crates/Cargo.lock` 的新条目外，
   既有 crate 与 Kotlin 源码一字未动；生产行为零改变。
9. **门禁覆盖面**：全量门禁绿只说明无回退，这些门禁的扫描根不包含新 crate（§2.3）。
   新 crate 的纪律由自己的 13 条测试与源码守卫承担，不能用「门禁全绿」替代。

---

## 7. 与 Kotlin 参考的对应与差异

| 维度 | Kotlin 参考 | 本 Rust spike |
|---|---|---|
| 提交阶段 | COMMITTING → 写入 → state CAS → COMMITTED | 同（hook 换成 `CrashPoint` 注入） |
| 恢复判据 | state post-image hash 比对，前滚/回滚 | 同，另加 journal `integrity_hash` 检损/检篡改 |
| outbox key | `outbox/<idem>` | 同 |
| 幂等 | 同 post-image 重放返回 ALREADY_COMMITTED | 同；同键不同 payload 另判 ContractViolation |
| 0600 原子写 | mode + fsync + ATOMIC_MOVE + fsyncDir | mode(0o600) + `sync_all` + `fs::rename` + 目录 fsync |
| key 编码 | hex → 扁平文件名 + `.ver` | 同 |
| 删除 | 只删具名 key，不递归 | 同 |
| 存储接缝 | `StoreHandle{get,put,delete,list,cas,version}` | 同名 trait，FileStore 实现 |
| 路径来源 | host `File(baseDirectory, namespace)` | `FileStore::open(root, namespace)`，root 由调用方传入 |
| 差异 | 单点提交（一份 writes map） | 同样支持多 key：`commit_batch_seam(&[EffectSpec])`，journal `write_keys` 列全部 |

---

## 8. 可复现命令

```bash
cd .agents/worktrees/refactor/ra-orch/crates
cargo test -p effect-store
cargo clippy -p effect-store --all-targets -- -D warnings
cargo test -p effect-store --test crash_matrix -- --nocapture   # §3 逐点读数
cargo test --workspace                                          # §2.2

cd ..
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
  :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
  :designTokenUsageGate :designStateSlotGate :designLocaleParityGate \
  :jlinkModulesGate :driverSpecDrift :driverSpecSelfTest \
  :pluginManifestDriverRefGate :pluginManifestSelfTest \
  :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
  :platformBoundaryGate :platformBoundaryGateSelfTest \
  :topicWireGate :topicWireGateSelfTest \
  :entitySpecParityGate :entitySpecSelfTest \
  :orchestratorCutoverGate :orchestratorCutoverGateSelfTest \
  :protocolParityGate :protocolParityGateSelfTest --continue
python3 tools/unused-imports.py --check
python3 tools/check-design-palette.py --css-vars
```
