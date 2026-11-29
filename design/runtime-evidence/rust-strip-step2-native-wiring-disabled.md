# 完整剥离 Rust 第二步：三端 native 接线去激活，生产回 Kotlin 纯路径

> 用户已授权「完整剥离」。本步**只做接线剥离**：改开关默认值为 false + 生产 install hook 去激活。
> **不删任何文件 / crate / oracle / 门禁 / 用例**，那一步留给 3c 统一处理。
> 工作树复用 `ra-orch`（起点 HEAD `7af34c9a`，即 3a 恢复四函数 Kotlin 算法之后的提交），未新建 worktree。

## 1. 改了什么

### 1.1 六个 DecisionSwitch：默认从「采信 Rust」反转为「不采信，Kotlin 权威」

| 文件 | 改前 | 改后 |
|---|---|---|
| `core/src/jvmMain/.../crypto/CryptoDecisionSwitch.kt` | `!isFalse(prop) && !isFalse(env)`（未设置即 true） | `isTrue(prop) \|\| isTrue(env)`（未设置即 false） |
| `core/src/jvmMain/.../protocol/ProtocolDecisionSwitch.kt` | 同上 | 同上 |
| `core/src/jvmMain/.../persist/PersistDecisionSwitch.kt` | 同上 | 同上 |
| `core/src/jvmMain/.../session/SessionDecisionSwitch.kt` | 同上 | 同上 |
| `core/src/jvmSharedMain/.../native/MobileDecisionSwitch.kt` | 四个 `!isFalse(prop)` | 四个 `isTrue(prop)` |
| `core/src/iosMain/.../native/IosDecisionSwitch.kt` | `objectForKey == null → true` | `objectForKey == null → false` |

语义不是「永久常量 false」，而是**默认 false、显式 true 才开**：保留 property / env / `setForTest`
入口，仅供对拍与调试环境显式打开。这与仓内既有的 `BotShadowSwitch`（`default-off switch: only an
explicit "true" turns it on; unset is off`）口径一致，也让对拍门禁在 3c 删除前仍有可控入口。
**生产不依赖这条入口**：下一节的 install hook 已把 native verdict 来源整个切断，开关即使被显式
打开也不会改变生产返回值。fail-closed 底线（缺 native / 分歧 / 抛错回 Kotlin）一字未放松。

### 1.2 生产 install hook 去激活（12 个平台钩子 + 1 个自动加载调用）

- `androidApp/src/main/kotlin/com/kapp/tenon/RelayApplication.kt:onCreate`：删掉
  `TenonNativeAutoLoader.tryLoadJniLibs()` 调用与 import，进程启动不再把 `libtenon_jni` 映射进进程、
  不再把四个 bridge 标记 ready。`TenonNativeAutoLoader` 本体本步不删（3c 统一删）。
- 四个域（crypto / codec / persist / session）× 三个平台（jvmMain / androidMain / iosMain）
  共 12 个 `installPlatform*Shadow()` actual：全部改为 `*ShadowSupport.install(null)`，
  不再构造 bridge-backed / cinterop shadow。于是 `ShadowSupport.ensureInstalled()` 装的是空 hook，
  `decide*()` 在 `hook == null` 分支直接返回 Kotlin 值，`nativeCalls` 恒为 0。

`Shadow` / `Support` / `Bridge` / `*IosNative` / `MobileShadowInstaller` 文件本体**全部保留**，
只是生产路径不再安装也不再调用；3c 统一删除。

## 2. 静态验证读数（未跑编译，原因见 §5）

| 判据 | 命令 / 方法 | 读数 |
|---|---|---|
| 6 开关默认 false | grep `fun enabled` / `fun *Enabled` / `objectForKey(key)` 六个文件 | 6/6 命中 `isTrue(...)` 或 `== null) false`；旧 `!isFalse` 全树 **0 处** |
| 生产无 native verdict 注入 | grep 12 个 `*ShadowPlatform.*.kt` 的 `install(null)` | **12/12** 全部为 `install(null)`，无 `object : *Shadow` 构造 |
| Android JNI 自动加载去激活 | grep 非测试源码的 `tryLoadJniLibs` 调用 | **0 处**（只剩 `TenonNativeAutoLoader.kt` 里的定义本体，未被调用） |
| 4 功能 Kotlin 路径完整 | grep `kotlinTruncateTableText` / `kotlinNextTransferSpeed` / `kotlinClampGroupTitle` / `kotlinOfferRetry*` 在 commonMain 的调用 | 4/4 由三个 Support + `SessionGroupTitleSupport` 调用；`TransferTableTextSupport.decideTruncate` 先算 `kotlinTruncateTableText` 再决定要不要对账，native 只进 `nativeMismatches` 不改返回值（3a 已钉，本步未改） |
| 引用无编译期断裂 | `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import`（exit 0） |
| expect/actual 配对 | grep `actual fun installPlatform*Shadow` | 4 域 × 3 平台 = **12** 个 actual，与 4 个 `expect` 一一对应，未删声明 |
| 未删文件 | `git diff --name-status` | 19 个改动文件全部 `M`，**0 个 D / R**；另有 1 个 `A`（本证据文档） |

## 3. 生产行为推导（静态）

改动前：`ensureInstalled()` → 真 bridge/cinterop shadow → `decide*()` 在开关默认 true + 两侧一致时
返回 Rust verdict。改动后两层同时切断：

1. `installPlatform*Shadow()` 只装 null → `decide*()` 走 `hook == null` 分支返回 Kotlin；
2. 即便 hook 被测试/对拍人为装回，六开关未显式置 true 时 `nativeDecideEnabled()==false` →
   `decisionFallbacks` 分支返回 Kotlin。

四条 Kotlin 权威实现都在 commonMain，且 3a 已用 1100/1100 golden 逐字节对拍证明与 Rust 一致：
`kotlinTruncateTableText` / `kotlinNextTransferSpeed` / `kotlinClampGroupTitle` /
`kotlinOfferRetryBackoff` + `kotlinOfferBudgetExhausted`。因此生产返回值零变化（Rust 与 Kotlin
逐字节等价），但采信权从 Rust 回到 Kotlin。

另外确认：`orchestration` 的 `RelayRustBridge`（控制面六个纯函数）与本步六个 shadow 开关**不是同一套
接线**——它是 Rust 主实现 + 缺库回 Kotlin，没有 shadow verdict 注入点；`BotShadowSwitch` 本就默认
false。二者均不在本步改动范围，留给 3c 删 crate 时统一处理。

## 4. 已知会变红的测试 / 门禁（如实记录，本步不强求绿）

默认从 true 反转为 false 后，以下**依赖「未设置即采信 Rust」**的断言会失败。按约束**未放宽任何
断言、未刷基线、未删任何用例**，原样留给 3c 与门禁一起移除：

- `core/src/jvmTest/.../native/MobileAuthoritySwitchWiringTest`：
  `mobileSwitchesAndWiredShadowsDefaultToTrustRust`、`mobileSwitchesCanBeExplicitlyDisabled`
  末尾「清掉即回默认 true」、`mobileSwitchIsExplicitAndSecondsReversible` 的首尾默认断言；
- `core/src/iosTest/.../native/IosAuthoritySwitchWiringTest`：
  `iosSwitchesDefaultToTrustRust`、`iosSwitchesCanBeExplicitlyDisabled` 末尾、
  `platformShadowsAdoptByDefaultWhenNativeAgrees`、`platformShadowsReadTheSwitchAndAreReversible` 末尾；
- `core/src/jvmTest/.../{crypto/CryptoShadowTest,protocol/CodecShadowTest,persist/PersistShadowTest,
  session/SessionShadowTest}`各自的「清掉即回默认 true」断言；
- 依赖 `installPlatform*Shadow()` 真装 bridge、断言 `nativeCalls > 0` / `nativeDecisions == 1`
  的 shadow / cutover / authority / dual-run 测试：hook 现在恒为 null，双跑计数不再增长。

Python 对拍门禁（crypto/protocol/session/persist/transport 等 `*ParityGate` + `*RandomDiffGate`）读
仓库 golden 与 cargo oracle，不读 Kotlin 开关，静态上不受默认值反转影响；但按本步约束**未实际运行**
确认。`nativeShadowClearGate` 读导出的 snapshot JSON，同理未跑。

## 5. 诚实边界：本步未编译

**因磁盘不足未跑任何 gradle / cargo。** 实测源码盘 `df -h`：188Gi 已用 188Gi、
仅剩 **671Mi（100% 容量）**，与交接说明的「源码盘极紧」一致；gradle 与 cargo 都会写缓存/产物，
此时启动有写满盘的风险。本步验证全部是源码级：grep 断言 + `tools/unused-imports.py --check` +
人工核对 diff（19 个文件全 M、0 删除）。

**下一轮 3c 删除 crate / oracle / 门禁 / Bridge 文件后，必须补跑全量测试证明不回退**，至少：

```
./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test \
          :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test \
          :desktopApp:test --continue --max-workers=1
python3 tools/unused-imports.py --check
```

外加 §1 的门禁清单（`--continue`），并清理 §4 那些已随 native 一并移除的断言/用例。
本步「静态全绿」**不等于**「编译通过 / 测试通过 / 门禁通过」，请勿据此宣称功能已验证。

## 6. 提交完整性自检

提交后核对（读数以提交后的 `git ls-tree -r HEAD --name-only` 为准）：

- apply 脚本 `tools/design-converge-apply.py` 仍在 HEAD；
- 门禁 py 共 **17** 个仍在 HEAD，含 `tools/native-shadow-clear-gate.py`、
  `tools/orchestrator-cutover-gate.py`、`tools/protocol-parity-gate.py`、
  `tools/crypto-parity-gate.py`、`tools/bot-shadow-parity-gate.py` 等；
- 本步 `git diff --name-status` 无 D/R：所有被去激活的开关、hook、Shadow/Support/Bridge 本体都还在，
  供 3c 统一删除；唯一的 A 是本证据文档。

自检命令：

```bash
git ls-tree -r HEAD --name-only | grep -E 'tools/.*(apply|gate).*\.(py|sh)$'
git show --stat --oneline HEAD
```
