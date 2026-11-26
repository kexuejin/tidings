# 榫卯 (Tenon)

<p align="center">
  <b>Local-First 去中心化点对点通信与私有智能体协同底座（近场 LAN + 远场 IPv6 双模）</b><br>
  无需公网服务端 · 公网通道 TLS + 双向证书指纹锁定 · 数据归属本地设备 · 桌面常驻约 64 MB 图形界面内存（非无界面守护的 4 MB 量级）
</p>

<p align="center">
  <a href="README.md"><b>简体中文</b></a> | <a href="README_EN.md"><b>English</b></a>
</p>

<p align="center">
  <a href="#快速上手与构建"><img src="https://img.shields.io/badge/Platform-Android%20%7C%20iOS%20%7C%20macOS%20%7C%20Linux%20%7C%20Windows-blue.svg" alt="Platforms"/></a>
  <a href="#核心特性"><img src="https://img.shields.io/badge/Desktop%20%7C%20Mobile-Compose%20Multiplatform-success.svg" alt="Stack"/></a>
  <a href="#核心特性"><img src="https://img.shields.io/badge/Bots-First--class%20%7C%20Plugins-Differentiated-purple.svg" alt="Agents"/></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0--only-orange.svg" alt="License"/></a>
</p>

---

## 架构定位与系统全景

**榫卯 (Tenon)** 把去中心化通信与私有智能体协作放在同一台设备上：桌面与移动端共用同一套 KMP 代码、各自保持原生体验，通信内核以可验证的协议事实为唯一基准。

1. **一套通信底座，三端共用代码**：桌面（Compose Desktop）与移动端（Android/iOS）共用协议、会话、存储与界面代码；同一份 KMP 内核适配三种设备形态。
2. **平台稳定，插件做差异**：底座只负责协议、连接、存储、会话消息流、插件运行时与智能体身份；任务编排、自治循环与行业智能体由插件承担。平台不与通用智能体比智力，比的是稳定与好接。
3. **智能体是一等群成员**：智能体以成员身份进群、按身份收消息与产消息；派活是一次明确的意图，不是靠识别特殊字符。机器人和插件共用同一套成员与消息通道。
4. **看板即投影**：看板、会话里的任务卡与侧栏活动读的是同一份任务数据，只是视角不同；来源涵盖群聊、机器人、定时与邮件，卡上能跳回源消息。
5. **近场与远场双模**：局域网内点对点直连、明文不出局域网；公网走 TLS 与双向证书指纹锁定，验证不通过就拒绝，绝不退回明文出网。局域网判据统一，避免把同网段的全局地址误判成公网。
6. **数据留在本地**：聊天与智能体事件分区存储，全文检索只维护必要索引；身份与会话可本地备份恢复，也可由对端按增量拉回。

---

## 核心特性

### 人机协同与任务卡
- 结构化任务卡替代原始消息：身份、状态、进度、来源与动作一屏可读。
- 高风险动作分级审批，支持差异预览、超时与「本次免审」；未确认不等于已执行。
- 审批与执行回执全群可见，卡片原地翻面，不产生重复卡。

### 私人助理与支线
- 置顶的私人助理会话，一句话派单即落为任务卡。
- 每个任务在隔离工作区执行，主工作树不受影响；产物经确认后合入，冲突如实报告。
- 任务可绑定门禁命令，验证通过才放行；进行中的任务可插话纠偏或叫停。

### bot 与插件
- 开箱支持主流命令行驱动；插件按任务拉起而非长期驻留，避免「装了却一直离线」。
- bot 以成员身份进群，按 bot 身份收发消息；派活是一次明确的意图。
- bot 与插件共用成员视图，不另开独立控制台。

### 通信与数据
- 局域网直连与公网加密双模，二维码交换证书指纹防中间人。
- 大文件分块传输与断点续传，接收端可在沙盒中打开与分享。
- 离线消息排队补发；按写入时刻增量拉取，不依赖设备时钟猜测。
- 桌面图形界面常驻内存约 64 MB；内存主要来自 WebView 渲染，不是后台运行时。

---

## 项目结构

```text
.
├── desktopApp/      桌面壳（Compose Desktop，与移动共用 KMP 代码，产出 DMG/MSI/DEB）
├── composeApp/      三端共享界面（Compose Multiplatform）
├── androidApp/      Android 原生壳
├── iosApp/          iOS 原生壳（XcodeGen 生成工程）
├── core/ app/       Kotlin 内核与领域层（零 Compose 依赖）
├── agent-contract/  智能体与驱动的纯契约、驱动规格单一源
├── agentNode/       JVM 侧控制面与插件装配
├── bot-im/          进程外 bot 插件输出 → IM 文本的投影桥（宿主 bot 消息通道）
├── desktop-native/  历史 Tauri 壳（待退役，源码保留）
├── crates/          历史 Rust 桌面栈（待退役，源码保留）
├── cli/             领域层脱离界面的可执行验收物
├── design/          设计规范与视觉基准
├── tools/           门禁与自动化工具
└── docs/            设计与验收材料
```

---

## 快速上手与构建

### 环境要求

- **JDK 21** 或更高版本
- **Rust**（含 cargo）与 **Node.js / npm**（桌面端构建所需）
- **Android Studio / Android SDK**（构建 Android 端所需）
- **macOS + Xcode 15+** 与 [XcodeGen](https://github.com/yonaskolb/XcodeGen)（构建 iOS 端所需）

首次构建 Android 前，在 `local.properties` 中配置本地 SDK 路径：

```properties
sdk.dir=/path/to/your/Android/sdk
```

### 构建桌面端

```bash
./gradlew :desktopApp:run                         # 本地运行（Compose Desktop）
./gradlew :desktopApp:packageDmg packageMsi packageDeb  # 本地打包（需 luciola 原生库）
```

桌面安装包（DMG/MSI/DEB）由发布流水线从 `desktopApp` 构建，与移动端共用 KMP 代码。历史 Tauri 栈（`desktop-native/` + `crates/`）待退役，不再发版。

### 构建移动端

```bash
./gradlew :androidApp:assembleDebug
```

iOS 需先生成工程：

```bash
./gradlew :composeApp:compileKotlinIosArm64
cd iosApp && xcodegen generate && open Tenon.xcodeproj
```

### 无界面验收客户端

```bash
./gradlew :cli:run
```

---

## 质量门禁与验证 (Quality Gates)

本项目实施严格的质量工程标准。提交前须确保以下全量流水线通过（口径与 [AGENTS.md](AGENTS.md) §1 完全一致）：

> 依赖：luciola 统一钉公开版 `0.11.0`，从公共仓解析；原生库与绑定必须同版并逐项校验，不一致则拒绝打包（错版启动即崩）。

```bash
# 测试（八个测试任务 / 七个模块，验收时加 --max-workers=1 避免并行竞争）
./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test \
          :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test \
          :desktopApp:test --continue --max-workers=1

# 质量门禁（缺一不可）
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
          :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
          :designTokenUsageGate :designStateSlotGate :designLocaleParityGate \
          :jlinkModulesGate :driverSpecDrift :driverSpecSelfTest \
          :pluginManifestDriverRefGate :pluginManifestSelfTest \
          :botContractGate :botContractGateSelfTest \
          :pluginPortInvokeGate :pluginPortInvokeGateSelfTest \
          :pluginWriteScopeGate :pluginWriteScopeGateSelfTest \
          :pluginAdapterGate :pluginAdapterGateSelfTest \
          :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
          :platformBoundaryGate :platformBoundaryGateSelfTest \
          :topicWireGate :topicWireGateSelfTest \
          :entitySpecParityGate :entitySpecSelfTest \
          :orchestratorCutoverGate :orchestratorCutoverGateSelfTest --continue
python3 tools/unused-imports.py --check
python3 tools/check-design-palette.py --css-vars
```

桌面由 `desktopApp` 构建（命令见上文「构建桌面端」）。改动界面、设计 token 或截图夹具时，还需运行设计契约门禁：`designScreenDiffGate`、`designIconGate`、`designConvergeGate`、`designFormPairingGate`、`designPreviewPairingGate`、`designDupFrameGate`、`designDpDebtGate`。

---

## 开源许可证

本项目采用 **[GPL-3.0-only](LICENSE)** 许可证开源。  
源码文件均标注 `SPDX-License-Identifier: GPL-3.0-only`。第三方依赖与版权声明详见 [NOTICE](NOTICE)。
