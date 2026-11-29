# RelayCoreState 并发护栏修复（review 批次 1，2026-11-24）

> 基线：`refactor/ra-orch` @ `9e5d9a5d`（与 main 同步，未新建 worktree、未合并 main）。
> 依据：`design/runtime-evidence/CORE-CODE-REVIEW-2026-11-24.md` §2 app 段 P1-1~4。
> 范围：只改 app 模块的四条并发护栏 + 并发回归测试 + 本证据。未动协议 / 传输 / 存储 schema /
> UI / bot 桥 / agentNode / 编排已清路由。

## 0. 结论

四条都修了，四条都有能区分对错的并发测试，四条都做了反向验证（旧行为放回 → 测试变红）。
`app:jvmTest` 全量绿、`commonJvmApiGate` 绿（0 处 JVM 专有 API）、`envDependentTestGate` 绿
（A/B 类 0 个）、cjk / constructionTrace / staleCommentRef / domainComposeFree 门禁全绿。

`testStabilityGate` 单独说明见 §5 —— 第一次三连跑全红，根因是本机缺 `libluciola_uniffi.dylib`
的**环境性失败**（与本次改动无关），用已校验的 native 库重跑的读数见 §5。

## 1. 四条根因与修法

### P1-1 mDNS 回调在锁外读写受保护表

- 根因：`startMdnsBrowsing()` 的 found/lost 回调、`stopMdns()` 与 `onAppBackgrounded()` 的
  clear 直接读写 `core.mdnsServices` / `core.selfMdnsLabel`，并在 `_state.update` lambda 里
  `values.toList()`；平台回调（NsdManager / Bonjour）来自非受控线程，而 `RelayCoreState` 的
  并发约定把这几张表全归 `state.lock` 保护。并发 found/lost 时一边遍历一边改结构 → CME /
  快照里出现 null 元素 / 幽灵设备。
- 修法：三处回调与两处 clear 统一 `stateLock.withLock` 包住「改表 + 生成快照 + 落地」，
  `selfMdnsLabel` 的写入也进同一把锁。因为 `StateLock` 是**可重入阻塞锁**（jvm=`ReentrantLock` /
  ios=`NSRecursiveLock`，不是 kotlinx Mutex），而 `MutableStateFlow.update` 是**非 suspend** 的，
  把 flow 落地也放进临界区是安全的；这同时消除了「旧 mDNS 快照晚落地 → 幽灵设备」的窗口，
  与 P1-2 修好的 `commit` 形状一致。

### P1-2 commit 快照锁内取、flow.update 锁外落地

- 根因：`RelayStateWriter.commit()` 在 `state.lock.withLock` 内取 Snapshot、出锁后才
  `flow.update`。全场调用模式是「withLock 改表 → 出锁 → publish」，于是 A 取旧快照后挂起，
  B 取新快照先落地，A 恢复后旧快照把 B 的变更整体盖掉（`refreshPeers` 每 2s 自愈，
  非永久，但 UI 会闪回）。
- 修法：把 `flow.update` 搬进同一个 `state.lock.withLock` 临界区 —— 快照生成与落地成为单事务。
- **死锁核实（关键）**：`StateLock` 不是 kotlinx Mutex，jvm/android 是 `ReentrantLock`，
  iOS 是 `NSRecursiveLock`，`withLock` 是 inline 非 suspend 包装；嵌套取同一把锁安全。
  调用链核过：本仓只有 `publish()` / `publishExternalChange()` 调 `commit`，transform 都是纯
  `.copy`；`flow.update` 非 suspend，持锁期间不挂起；其它不经 commit 的 `_state.update`
  （banner / mDNS）只触发 CAS 重试、不碰这四张快照字段，重放纯函数 transform 不会写脏。
  全仓没有与 `state.lock` 构成锁序环的其它锁（写盘走 `persistMutex`，永远在锁外挂起）。

### P1-3 handlePersist 读-改-写无锁

- 根因：`handlePersist(settings)` 只做 `store.save(settings); _state.update{...}`，
  而 ~40 处调用点是 `state.value.settings.copy(...)` 在锁外算好再整份写回。两个后台协程
  （传输完成回执 / 网段同步 / 中继配置 / 群元数据等）拿到同一份陈旧 settings，后落的把先落的
  字段整体盖掉 —— 无异常、无日志，用户只看到设置「自己回去了」。
- 修法：新增原子入口 `handlePersist(transform: (RelaySettings) -> RelaySettings)`，
  用专用的可重入锁 `settingsLock` 包住「读当前 → 算新值 → 落盘 → 推 UI」。把 `store.save`
  放在**锁内、但 `_state.update` 的 lambda 外**：lambda 在 CAS 竞争下会重放，放里面会把同一份
  设置写多次盘、还会让别的 flow 更新卡在文件 IO 上。专用的锁独立于 `state.lock`，避免阻塞
  文件 IO 占着保护全部 core 表的锁；锁序无环。
- 配套：三个窄接口（Node/Transfer/Conversation DomainHost）暴露 transform 重载；把所有
  「读 `state.value.settings` 再 copy 再写」的生产调用点改成 transform 形式，计算搬进临界区。
  保留 `handlePersist(settings: RelaySettings)` 值重载，仅供「调用方已持有完整 settings」的
  恢复流程 / 测试夹具与接口委托使用，并在 KDoc 写明它无法修补锁外陈旧快照。

### P1-4 localSeq++ 非原子

- 根因：`localMessageId()` 在 commonMain，`localSeq++` 被多协程 `Dispatchers.Default` 调用，
  非原子读改写让两个协程拿到同一 seq、同一毫秒，产出同一个 `local-N-<ms>` id；落库
  `INSERT OR REPLACE` 按 id 覆盖，一条本地消息静默消失（本仓最贵的静默丢失类）。
- 修法：专用 `localSeqLock = createStateLock()`，`localMessageId()` 在锁内同时取 seq 与
  `nowMillis()`。为什么不用 `AtomicInteger`：`java.util.concurrent.atomic` 是 JVM 专有，
  本类在 commonMain，`commonJvmApiGate` 会红；`createStateLock()` 是既有的跨平台锁
  （jvm=ReentrantLock / ios=NSRecursiveLock），零新依赖。为什么不用 `stateLock`：只护一个
  计数器，独立锁不与 core 表锁互相牵连；调用链上没有任何地方持 stateLock 时调
  `localMessageId()`（grep 核实），且 StateLock 可重入，将来有也不会死锁。

## 2. 并发测试如何区分对错

测试文件：`app/src/jvmTest/kotlin/com/kapp/tenon/domain/RelayCoreStateConcurrencyFixTest.kt`。
四条都用「确定会发生的事件」做同步点（CountDownLatch / 回调探针），不用固定 delay 赌时序
（`:envDependentTestGate` A/B 类 0 个）。

| 测试 | 区分对错的判据 | 旧行为为什么会红 |
|---|---|---|
| `concurrentMdnsCallbacksNeverCorruptTheTable` | 6 线程 × 400 次 found/lost 并发回调；断言零异常 + 最终 UI 列表 == core 表 | 锁外遍历/改表，高并发下结构被改坏或旧快照晚落地 |
| `commitNeverLetsAnOldSnapshotOverwriteANewerOne` | transform 做探针：A 在 transform 里等 latch（=已取快照未落地），此时让 B 改表提交；最终 unread 必须同时含 A、B | 旧实现 A 的旧快照在 B 之后落地，B 的变更被盖掉 |
| `concurrentSettingsWritesKeepBothFields` | 8 线程各改 nick / themeMode 两个字段，最终两份都在、落盘增量=8、最后一次落盘==UI 状态 | 旧实现读在锁外，后写整份覆盖先写 |
| `concurrentLocalMessageIdsAreUnique` | 8 线程 × 2000 次生成；断言 id 全唯一且 localSeq==16000 | 旧实现 `++` 丢更新，同 seq+同 ms 产出重复 id |

## 3. 反向验证读数（把旧行为放回去，测试必须变红）

| 项 | 回退内容 | 红线读数 |
|---|---|---|
| P1-1 | 回调去掉 `stateLock.withLock` | `NullPointerException: MdnsServiceUi.getServiceName() ... it is null` —— 并发改表把快照迭代搞坏 |
| P1-2 | commit 恢复「锁内取快照、锁外 flow.update」 | `B 的变更被 A 的旧快照盖掉了 expected:<2> but was:<null>`（测试 :148） |
| P1-3 | handlePersist 恢复锁外读改、锁外写 | `nick 被并发写覆盖了：我的手机` |
| P1-4 | localMessageId 恢复 `localSeq++` | `生成了重复的 local id（970 种，首例：local-71-1795506113439=2）` |

四次回退都是临时改源码 → 真跑对应单条测试 → 记录读数 → 恢复；恢复后四条全绿。

## 4. 门禁读数

- `:app:jvmTest` 全量：绿（含新增 4 条回归用例，既有测试无回退）。
- `:commonJvmApiGate`：`OK — 扫描 698 个 common 文件，0 处 JVM 专有 API`。
- `:envDependentTestGate`：`扫描 732 个测试文件；A/B 类（会让测试说谎）0 个`。
- `:cjkLiteralGate`：`当前 51 = 基线 51`（未新增硬编码中文）。
- `:constructionTraceGate` / `:staleCommentRefGate`：命中 0 / broken 0（基线 0）。
- `:domainComposeFreeGate`：`0 处 Compose import`。
- `tools/unused-imports.py --check`：`OK：没有未使用的 import`。
- `:desktopApp:verifyLuciolaNative`：`85 checked, 0 mismatch, VERDICT= MATCH (contract version 29)`
  —— 用于给稳定性门禁补 native 库，不是拿未校验 dylib 补绿。

## 5. testStabilityGate 与诚实边界

首次 `:testStabilityGate` 三连跑全红，但失败全部集中在 `:core:jvmTest` 的
`DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`（10 条/轮），栈顶是
`UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` —— 本机缺 native dylib 的
环境性失败，与本次 app 模块改动无关（改动文件全在 `app/src`，core 用例不依赖它们）。
配置阶段也已打印「:core luciola 原生库未找到 —— 依赖真引擎的用例将被跳过（不是失败）」，
但这 10 条没有正确 skip。

用上面已校验的 native 库（`TENON_LUCIOLA_NATIVE=.../desktopApp/resources/common/native`，
`:desktopApp:verifyLuciolaNative` 85/0 MATCH 后才用）重跑的读数：3/3 仍红，但失败已换成
1 条 `:app:jvmTest` 的 `OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte`：
`等了 30000ms 仍未发生：B 收到 patch.diff 并传完`（1319 tests completed, 1 failed）。
**在干净 HEAD `9e5d9a5d` 的主检出上单跑同一条，得到逐字相同的超时读数** —— 该失败是既有问题，
与本次 app 并发护栏改动无关。没有放宽/跳过这条断言，也不拿未校验 dylib 补绿。

新增的四条并发用例本身连跑 3 轮（`:app:jvmTest --tests '*RelayCoreStateConcurrencyFixTest*'
--rerun-tasks`）全绿：17s / 15s / 15s，说明这批回归用例自身不轮换失败。

结论：`testStabilityGate` 这道门在当前环境无法变绿，卡点全是既有缺陷（缺 native 库时的
core 用例不 skip；有 native 库时的一条文件通道超时），修复它们超出本批次「只改四条并发护栏」
的范围，按硬约束不动、如实记为 blocker。

诚实边界：
- 本轮并发测试跑在 JVM，靠高线程数 + 事件 latch 把窄竞态压成可复现的红；真机
  （Dispatchers.Default 的实际线程数、平台 mDNS 回调的真实线程模型）未测。
- P1-2 测试里的 `bDone.await(2s)` 是**观测** B 是否被锁挡住的事件探针，不是等待断言：
  两种实现都会放行 A 并走到最终断言，超时与否不改变最终判据。
- P1-3 只对「读 `state.value.settings` 再写」的生产路径做了完整改造；值重载仍存在于
  接口委托 / 恢复流程 / 测试夹具，其 KDoc 明确写了它不能修补锁外陈旧值。
- 未改存储 schema、协议帧、传输实现、UI、bot 桥、agentNode 或编排路由；没有放宽任何断言、
  没有刷基线、没有用固定 delay 赌时序。
