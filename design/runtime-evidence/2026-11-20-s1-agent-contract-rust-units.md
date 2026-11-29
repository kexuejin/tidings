# S1 · agent-contract 首批 Rust 单元 + driver 真源消费方（2026-11-20）

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/s1-contract`，基于含 S0+S8 的主线 `00757822`。
> 依据：`FINAL-PLAN §4 S1`、`2026-11-20-whole-app-analysis.md`、
> `2026-11-20-rust-anything-core-migration.md`、`2026-11-20-stage-gates.md`、task-14 rev3。
> 证据口径：文字入库、截图不入库；**没验到 ≠ 通过**。

## 0. 结论

- 3 个 rust-anything 单元闭环全绿：source **871/871**、keys **883/883**、cooldown **885/885**，
  每单元 `gate` **13/13 pass**。
- 已 wire 到消费方：`DriverKeys` 4 个纯函数、`StandardSourceEvent.create` 的 4 个纯变换、
  `DriverCooldownTracker` 的 2 个判定 —— 全部改成"JNI 可用调 Rust，否则静默回退 Kotlin"，
  API 与调用方零改动。native 库坏/缺失时结果正确、宿主不崩（反向用例钉住）。
- `DriverSpecTable.generated.kt` 已删；`CliDriverSpecs` 全部声明表改由运行期读
  `driver-specs.json`（module 根那份直接作为 classpath 资源打包，无第二份拷贝）。七家驱动
  argv / 模型探针 / 网络策略 / 登录态探针回归通过。
- front-door fallback 率：**before 1.0（170 次全 fallback）→ after 0.0（120 次全 native，0 次 native 错误）**。
- 诚实边界：plugin / workflow 两包只有 `@Serializable` 数据类，没有可 record 的纯函数，**没迁**；
  argv 的 rust-anything bridge 撞到工具限制（嵌套 `List<List<String>>` 泛型擦除），**没验到 diff**。

## 1. rust-anything unit 循环（bridge → record → port.rs → diff → gate）

### 1.1 单元选择的真实形状

对 `agent-contract` 跑 `rust-anything analyze --lang kotlin`：
4 个 whole-app 单元的 `bridgeable` **全是 0** —— 函数都住在 `object` 里，工具不支持
（skill 明确：只支持 top-level / `@JvmStatic`）。按 skill 要求在 `/private/tmp` 建最小干净副本仓，
把目标纯函数提取成 top-level 后重跑 analyze，才得到可 bridge 的单元。

**落点粒度说明（按 lead 确认的口径）**：whole-app 的 4 个"单元"是包/文件粒度；
有真实纯逻辑的落点是 source 与 drivers 的子单元。所以"3 个 diff 全绿"是
**3 次 rust-anything 闭环**（source、drivers-keys、drivers-cooldown），
**不是**"4 个 whole-app 包里迁了 3 个"。

| whole-app 单元 | 行数 | 本轮落点 | 状态 |
|---|---|---|---|
| source | 40 | `StandardSourceEvent.create` 的 trim/cap/link/必填校验 | ✅ diff 871/871 + gate 13/13 + wire |
| drivers | 1374 | 子单元 A：`DriverKeys` 归一函数 | ✅ diff 883/883 + gate 13/13 + wire |
| drivers | 同上 | 子单元 B：`DriverCooldownTracker` 限流判定/槽位 | ✅ diff 885/885 + gate 13/13 + wire |
| plugin | 20 | 只有 `@Serializable` 数据类 + 常量 | ⚠️ 无纯函数可 record，**没迁** |
| workflow | 63 | 只有 `@Serializable` 数据类 | ⚠️ 无纯函数可 record，**没迁** |

### 1.2 录到的用例与"假绿"修正

首轮用工具自动生成的用例，`diff` 分别 866/866、866/866、868/868 全绿。
**但反向验证揭穿了一个假绿**：故意把 `antigravity → agy` 别名去掉，
`cargo test` 的 case replay 竟然还是绿的 —— 自动生成的随机字符串里根本没有
`antigravity` 这个域内取值。这正符合 skill 的诚实边界（"只覆盖录到的行为"）。

**修正**：按 skill 要求补 `--inputs` JSONL，显式加入域内取值与边界：
`antigravity / agy / codex-cli / 空白 / İstanbul / HTTP 429 / quota exceeded / rate_limited / ${patch}` 等。
重录后用例数变为 871 / 883 / 885，三单元 `diff` 与 `gate` 再全绿。
录制的 cases.jsonl 全部入库到 `crates/tenon-contract-rs/cases/`（2639 条），
`cargo test` 在正式工程里逐条重放，不依赖本机临时目录。

**再次反向验证**：把别名去掉 → keys 与 cooldown 的 replay **双双变红**（`1 passed; 2 failed`）；
恢复 → 全绿。这条判据现在能区分对错了。

### 1.3 argv 单元的工具限制（没验到）

`CliArgv.render` 的签名含 `Map<String, List<String>>` / `List<List<String>>`，
`rust-anything record` 的 Java driver 在 `WildcardTypeImpl → Class` 处 `ClassCastException`，
无法录制。改用有序键值列表表达也仍属嵌套泛型。**没有把它算成第 4 个 diff 绿单元**。
argv 的正确性由运行期 JSON loader + `DriverSpecRuntimeTest` 的逐项断言守（见 §2），
但那不是 rust-anything 的逐字节对拍。

## 2. driver-specs.json 运行期消费方（S8 边界裁决的另一半）

- 删除 `DriverSpecTable.generated.kt`（已确认文件头标为孤儿产物后删除）。
- `CliDriverSpecs` 的 `builtins / envKeysOf / networkPolicyOf / sandboxModeOf / discoveryOf /
  launch / argvOf / modelProbeOf / probeLimits / authProbeOf / sandboxHomeLinks`
  全部改由 `DriverSpecRuntime` 从 JSON 用 `JsonElement` 逐字段读取。
- JSON 通过 `processResources` 把 **module 根那一份**直接打进 classpath，不复制、不产生第二份真源。
- 用 `JsonElement` 而非 `@Serializable` DTO：JSON 里的 `note` 等说明字段可自由增删，真源形状与 DTO 不绑死。

**接线期发现并修掉的两个真实缺陷（都不是"改完就绿"）**：

1. JSON 里登录态字段叫 `authenticatedOn: "EXIT_ZERO"`，我最初读的是生成物里的
   `authenticatedOnExitZero` ⇒ agy 的 exit-0 被判 UNKNOWN。现场：`AuthProbeGoldenTest`、
   `AgyAuthProbeTest`（3 条）、`DriverAuthProbesTest` 共 5 条红。改成读真源字段后全绿。
2. agentNode 有一条源码守卫钉住 `builtins = driverSpecRows` 这个符号（防止改回手写清单），
   该测试文件不在本轮写作用域。处理办法不是改守卫，而是在 `DriverSpecRuntime` 里保留
   `driverSpecRows` 这个名字、但让它指向运行期 JSON 行 —— 守卫仍钉住"不许手写清单"，
   单一真源不变。守卫的 KDoc 仍写着"投影产物"，属 agentNode 测试注释，留给后续清理。

七家驱动回归（`:agentNode:test`）：除 S0 已记录的 `AgyAuthProbeTest` 环境性失败外，
其余 779 条通过；接线中一度出现的 5 条新红已全部消灭。

## 3. JNI wire 与 fallback 率

### 3.1 wire 方式

`crates/tenon-contract-rs` 放 3 个已验端口；`crates/tenon-jni/src/contract.rs` 增加 10 个 JNI 导出；
Kotlin 侧 `AgentContractNative` 是 thin bridge：

- `System.load` 与 native 调用都捕获 `Throwable`，只记数、不抛出 —— native 库坏/缺失绝不拖垮宿主。
- 显式路径只从 `TENON_RUST_LIB` 环境变量或 `tenon.rust.lib` 系统属性取；没有就全 Kotlin。
- `@JvmName` 固定 native 方法名：Kotlin 会把 `internal external fun` 编译成
  `canonicalKey$tenon_agent_contract`，导致 JNI 找不到符号（现场：`nativeErrors=170`、
  after 率被钉在 0.5）。加 `@JvmName` 后 nativeCalls=120 / nativeErrors=0。

### 3.2 fallback 率 before/after（可复现量具）

`AgentContractWireRateTest` 在同一 JVM 内跑两遍同样的 10 轮 wired 调用：

```
[FALLBACK-BEFORE] rate=1.0 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=170, loadAttempts=0}
[FALLBACK-AFTER]  rate=0.0 stats={nativeCalls=120, nativeErrors=0, fallbackCalls=0, loadAttempts=1}
```

before = native 缺席（S0 形态）：100% 回 Kotlin；after = 配置 native 库：0% fallback、
120 次真实跨 JNI 调用。未配置库时测试打印"没验到"，不冒充通过。
（`envDependentTestGate` 要求测试不读机器状态，因此路径用系统属性经 Gradle test task 传递，
不在测试里 `System.getenv`。）

## 4. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | case replay 的假绿被反向验证揭穿 → 补域内 inputs → 再反向变红；`:driverSpecSelfTest` / `:pluginManifestSelfTest` / `:stageGateSelfTest` 的坏规格注入全红 | ✅ |
| 闸2 输入完备 | 3 份 cases.jsonl 入库；缺 native 库时 after 率明确"没验到"；缺 luciola native 的 core 用例如实报 | ✅ |
| 闸3 过程审计 | rust-anything 每单元 record/diff/gate 读数、接线期 5 条红的成因与修法、fallback 读数均记于本文 | ✅ |
| 闸4 输出判据 | 3 单元 diff/gate 绿、7 家驱动回归、fallback 率、wire 反向用例见 §1–§3 | ✅ |
| 闸5 反向验证 | 见下表三条 | ✅ |

**反向验证明细（旧/坏行为放回去 → 判据变红 → 恢复 → 复绿）**

| # | 注入 | 变红 | 恢复 |
|---|---|---|---|
| A | Rust 端口去掉 antigravity 别名 | keys + cooldown replay `FAILED`（1 passed / 2 failed） | ✅ 复绿 |
| B | 运行期 loader 把 networkPolicy 清成空表 | `DriverSpecRuntimeTest.argvAndProbeDeclarations... FAILED` | ✅ 复绿 |
| C | `AgentContractNative.loadFrom("/nonexistent/...")` | 不是"变红"而是**必须不红**：坏路径返回 false、不抛，所有 wired 函数结果仍正确、fallbackCalls>0（钉成常驻回归测试） | ✅ 常驻绿 |

## 5. 门禁与全量测试

| 检查 | 结果 |
|---|---|
| `cargo test`（workspace） | 3 + 4 + 3 + 1 = **11 passed / 0 failed** |
| `:cjkLiteralGate` / `:constructionTraceGate` / `:staleCommentRefGate` | 全绿，基线不升 |
| `:domainComposeFreeGate` / `:commonJvmApiGate` / `:envDependentTestGate` | 全绿（后者扫描 841 个测试文件，A/B 类 0） |
| `:driverSpecDrift` / `:driverSpecSelfTest` / `:pluginManifestDriverRefGate` / `:pluginManifestSelfTest` | 全绿，真源 7 家校验通过 |
| `:receivePersistenceGate` / `:wcagContrastGate` / `:inputCompletenessGate` / `:stageGateSelfTest` | 全绿 |
| `tools/unused-imports.py --check` | 见提交前复检 |

全量八模块测试（`--continue --max-workers=1`）读数：

- `:core:jvmTest` **1091 完成 / 10 failed / 34 skipped** —— 全部是缺 luciola native 库的
  `UnsatisfiedLinkError`（`DeviceTrustPolicyStoreTest` 4 条、`SecretlessPairingAdmissionTest` 6 条），
  与 S0 基线逐条相同。
- `:agentNode:test` **780 完成 / 1 failed / 1 skipped** —— 仍是 `AgyAuthProbeTest` 那条本机 PATH 有 `agy` 的环境性失败。
- 其余六个模块通过。**没有新增失败**；接线期一度出现的 5 条新红（§2）已消灭。

## 6. 诚实边界（没验到）

1. **plugin / workflow 两个 whole-app 单元没迁**：只有数据类与常量，没有可 record 的纯函数；
   按 lead 口径如实标注，不硬凑"四单元全绿"。
2. **argv 没有 rust-anything diff**：工具不支持嵌套泛型参数（见 §1.3）。argv 的正确性只由
   运行期 loader 的逐项断言覆盖，**不是**逐字节对拍。
3. **native 库未在 Android / iOS 形态验到**：本轮只验了桌面 JVM 的 JNI 加载路径。
4. **全量八模块测试中的环境性失败**（详见 §5 后的全量日志）：
   - `:core:jvmTest` 若干条因缺 luciola native 库 `UnsatisfiedLinkError` —— 前置缺失，没验到；
   - `:agentNode:test` 的 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`
     因本机 PATH 上有 `agy` —— S0 已反向证明与本改动无关。
5. agentNode 源码守卫的 KDoc 仍写着"JSON 投影产物 driverSpecRows"（见 §2-2），
   该文件不在本轮写作用域，注释语义待后续清理；**行为判据仍然有效**。
