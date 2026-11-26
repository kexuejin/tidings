// SPDX-License-Identifier: GPL-3.0-only

plugins {
    alias(libs.plugins.kotlinMultiplatform) apply false
    // agentNode 是纯 JVM 模块。必须在根工程声明一次：Kotlin 插件已经在
    // classpath 上（kotlinMultiplatform 带进来的），模块里再写 version 会被
    // Gradle 拒绝（"already on the classpath with an unknown version"）。
    alias(libs.plugins.kotlinJvm) apply false
    alias(libs.plugins.androidKotlinMultiplatformLibrary) apply false
    alias(libs.plugins.androidApplication) apply false
    alias(libs.plugins.composeMultiplatform) apply false
    alias(libs.plugins.composeCompiler) apply false
    alias(libs.plugins.sqldelight) apply false
}

// P2-21：硬编码 CJK 文案的门禁。实现（词法器 + 基线棘轮）在
// tools/cjk-literal-gate.gradle.kts，根脚本只挂一行，免得把构建脚本淹掉。
//   ./gradlew :cjkLiteralGate            扫描生产源码并与基线比对
//   ./gradlew :cjkLiteralGateBaseline    有意更新基线（棘轮调整）
//   ./gradlew :cjkLiteralGateSelfTest    自检词法器
apply(from = "tools/cjk-literal-gate.gradle.kts")

// 设计契约门禁：spec 与代码逐键漂移、token 消费率棘轮、状态槽覆盖。
// 实现（投影器 + 两个棘轮）在 tools/design-contract-gate.gradle.kts 与同目录的 Python 工具。
//   ./gradlew :designSpecDrift         spec↔code 逐键一致 + 书写段引用完整
//   ./gradlew :designSpecProject       改了代码后重新投影 design-spec.json
//   ./gradlew :designTokenUsageGate    token 消费率棘轮（只降不升）
//   ./gradlew :designStateSlotGate     状态槽覆盖棘轮
//   ./gradlew :designStateSlotReport   打印状态槽覆盖报告
//   ./gradlew :designContractSelfTest  三个工具的量具自检
apply(from = "tools/design-contract-gate.gradle.kts")


// 驱动规格单一真源 + 插件清单 driver 引用门禁：driver-specs.json 是运行期唯一真源。
// 编译期投影任务 :driverSpecProject 已删除；加一家驱动只改 JSON，零 Kotlin 改动。
// 实现在 tools/driver-spec-gate.gradle.kts 与同目录的 Python 工具。
//   ./gradlew :driverSpecDrift              JSON 真源结构与取值域校验（CI）
//   ./gradlew :pluginManifestDriverRefGate  provider.driver 必须是真源引用
//   ./gradlew :driverSpecSelfTest / :pluginManifestSelfTest  量具自检（坏注入必红）
apply(from = "tools/driver-spec-gate.gradle.kts")


// brain 契约簇（spec / typed 文档 / gate / SelfTest / spike / example 插件）已整簇退役：
// 生产消费者 0，gate 只验 spec↔typed 对拍，不会因"重新引入大脑"判红；防重引入由
// platformBoundaryGate 的 deniedMarkers 承担。见 design/runtime-evidence/brain-contract-retired.md。


// IM bot 插件↔宿主 typed 契约单一源门禁（Plugin-First P0 第一刀）：四交互 command/message/
// callback/proactive 的语言无关字段与取值落成 agent-contract/bot-contract-spec.json，并与
// typed 文档逐项对拍。这是插件层 NDJSON 协议（/v1/plugin/task），不是 Telegram 平台 Bot API。
// 实现在 tools/bot-contract-gate.gradle.kts + tools/bot-contract-gate.py。
//   ./gradlew :botContractGate :botContractGateSelfTest
apply(from = "tools/bot-contract-gate.gradle.kts")


// P3-FOUNDATION 契约层：插件→宿主 port-invoke 请求/响应往返协议单一真源（复用现有已鉴权
// HTTP 回环，不是新 IPC）。字段/取值落成 agent-contract/plugin-port-invoke-spec.json，并与
// typed 文档逐项对拍；端口白名单是每插件 manifest 配置，不另立第二份协议。
// 实现在 tools/plugin-port-invoke-gate.gradle.kts + tools/plugin-port-invoke-gate.py。
//   ./gradlew :pluginPortInvokeGate :pluginPortInvokeGateSelfTest
apply(from = "tools/plugin-port-invoke-gate.gradle.kts")


// P3-FOUNDATION 第 4 步：插件写范围声明（writeScope）单一真源门禁（共享 schema + 每插件配置）。
// 字段/取值/跨平台能力表/受控写端口落成 agent-contract/plugin-write-scope-spec.json，并与 typed
// 文档逐项对拍；每插件 manifest 的 writeScope 声明逐条校验（缺声明 / 野路径 / 越权根即红）。
// 实现在 tools/plugin-write-scope-gate.gradle.kts + tools/plugin-write-scope-gate.py。
//   ./gradlew :pluginWriteScopeGate :pluginWriteScopeGateSelfTest
apply(from = "tools/plugin-write-scope-gate.gradle.kts")


// 「任意 CLI → 插件」可复制模板门禁（Plugin-First P1）：接新工具只写 plugin.yaml，
// 零宿主源码改动。校验模板齐备 / schema / driver 引用 / adapter 无工具硬编码，
// 并要求至少两份配置证明可复制；缺输入即红，不 SKIP。
// 实现在 tools/plugin-adapter-gate.gradle.kts + tools/plugin-adapter-gate.py。
//   ./gradlew :pluginAdapterGate :pluginAdapterGateSelfTest
apply(from = "tools/plugin-adapter-gate.gradle.kts")


// 状态协调层切换门禁（阶段2）：源码守卫 + 量具自检，生产仍 KOTLIN_ONLY。
//   ./gradlew :orchestratorCutoverGate :orchestratorCutoverGateSelfTest
apply(from = "tools/orchestrator-cutover-gate.gradle.kts")


// 四道 shadow parity 门（bot/ticket/autoMerge/quest）已随编排主体移除整批退役：
// 生产者（编排内 GatewayTest）、快照/用例、脚本、SelfTest、gradle 注册与三处同源同时清除，
// 未留"只删生产者让门 SKIP 假绿"。四门使命（验证编排决策可被插件替代）已完成。

// 三个防假绿门禁（接收侧落库 / WCAG 对比度 / 0 即失败输入完备）。
// 实现在 tools/stage-gates.gradle.kts；每把门都带反向用例，缺输入报错不是空过。
//   ./gradlew :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest
apply(from = "tools/stage-gates.gradle.kts")


// 能力边界门禁：基础能力（IM 协议/传输/存储/会话消息流/插件运行时/驱动契约/bot 身份）
// 与 super-agent 大脑（工单编排/责任链/自愈循环/台账治理/规划推理）的分界线。
// 后者一律做插件；判据单一来源 tools/platform-boundary-whitelist.json，带反向自检。
//   ./gradlew :platformBoundaryGate :platformBoundaryGateSelfTest
apply(from = "tools/platform-boundary-gate.gradle.kts")

// P0-1 协议门禁：topic 进 GROUP_TEXT_KEYS + 两端同版本对拍（带反向自检）。
apply(from = "tools/topic-wire-gate.gradle.kts")

// ARCH-B 实体单一源门禁：agent-contract/entity-spec.json 与 Rust/TS/Kotlin 投影逐项对拍。
// 判据带反向自检（:entitySpecSelfTest），改任一栈不同步必须红。
apply(from = "tools/entity-spec-parity-gate.gradle.kts")


// 注释里的 `X.kt:NN` 行号引用会被重构悄悄冲掉且毫无编译错误；
// 这条门禁把它换成符号名。注册 :staleCommentRefGate / :staleCommentRefGateBaseline。
apply(from = "tools/stale-comment-ref-gate.gradle.kts")

// 施工痕迹门禁：注释里的日期 / 真机型号 / 内网地址 / 本机路径 / 决议号 /
// 内部工作笔记指针。这些形态读起来都像正常技术说明，只有变成会报红的门禁，
// `docs/relay-comment-audit.md` §4 那六条政策才真的生效。
apply(from = "tools/construction-trace-gate.gradle.kts")
// 领域层零 Compose 依赖：换掉 UI 方案时 :app 原样复用。
// 它是根任务而非单元测试 —— 单元测试要先编译 :app，那时编译器会先于守卫失败，
// 「守卫红了」是错觉。见 tools/domain-compose-free-gate.gradle.kts 的说明。
apply(from = "tools/domain-compose-free-gate.gradle.kts")

// common 源集的 JVM 专有 API：`putIfAbsent` / `@JvmName` / `synchronized` 这类只在 JVM 上
// 存在，Android 与桌面照常绿、只有 iOS 目标编不过 —— 而 iOS 不在收工清单里，所以会静默躺着。
// 见 tools/common-jvm-api-gate.gradle.kts（与同目录 common-jvm-api-guard.py）。
apply(from = "tools/common-jvm-api-gate.gradle.kts")

// 测试结论不许依赖机器状态（网卡/时钟/固定 sleep 同步）。实现见
// tools/env-dependent-test-gate.gradle.kts 与同目录的 env-test-scan.py。
apply(from = "tools/env-dependent-test-gate.gradle.kts")

// 并发/存储改动后的验收：同一套测试连跑 N 轮（见 tools/repeat-tests.sh 的说明）。
apply(from = "tools/stability-gate.gradle.kts")

// 打包镜像的 JDK 模块门禁：jpackage 的默认模块集不含代码用到的每个 JDK 包，
// 缺了只在**打包产物**里抛 NoClassDefFoundError，而且会被桌面端刻意的容错吞掉
// （已实测：装机版缺 jdk.httpserver ⇒ 界面全正常、8788 永不监听）。
//   ./gradlew :jlinkModulesGate          先打包再核对镜像
//   ./gradlew :jlinkModulesGateSelfTest  量具自检
apply(from = "tools/jlink-modules-gate.gradle.kts")
