// SPDX-License-Identifier: GPL-3.0-only

// 仓库顺序：默认官方源在前（境外贡献者不必先走国内镜像），阿里云留作兜底。
//
// 注意 Gradle 的回退规则：只有仓库明确返回 404 时才会试下一个仓库；连不上
// （TLS 握手中断、DNS 污染等）会直接失败，不会自动落到阿里云。dl.google.com
// 在部分网络下不可达，所以给一个显式开关：加 `-PrelayMirror=aliyun`，或设环境变量
// `RELAY_MAVEN_MIRROR=aliyun`，就把阿里云提到最前面。
pluginManagement {
    val mirrorFirst =
        (providers.gradleProperty("relayMirror").orNull ?: System.getenv("RELAY_MAVEN_MIRROR")) == "aliyun"
    repositories {
        if (mirrorFirst) {
            maven { url = uri("https://maven.aliyun.com/repository/google") }
            maven { url = uri("https://maven.aliyun.com/repository/public") }
            maven { url = uri("https://maven.aliyun.com/repository/gradle-plugin") }
        }
        mavenCentral()
        google()
        gradlePluginPortal()
        if (!mirrorFirst) {
            maven { url = uri("https://maven.aliyun.com/repository/google") }
            maven { url = uri("https://maven.aliyun.com/repository/public") }
            maven { url = uri("https://maven.aliyun.com/repository/gradle-plugin") }
        }
    }
}

val mirrorFirst =
    (providers.gradleProperty("relayMirror").orNull ?: System.getenv("RELAY_MAVEN_MIRROR")) == "aliyun"

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        // N0：luciola 统一到公开 0.11.0，依赖只从公共仓解析；
        // 不再有 本地私有仓优先（仅本地私有仓 会让新检出/CI 编不过，AGENTS §2.7-1）。
        //
        // **已知欠账 / 发布后必须删除**：WAN 承载需要 luciola 0.13.0（含 connectWanStream），
        // 该版本尚未发布到公共仓，只存在于本机 ~/.m2（mavenLocal）。它排在公共仓**之后**，
        // 只在公共仓确实没有 0.13.0 时才生效；但它使干净 clone 无法构建（AGENTS §2.7-1）。
        // 解除条件：0.13.0 发布到 Maven Central 后删除本行并把 libs.versions.toml 的版本
        // 钉回公共可解析版本。删除前本仓不得声称「干净 clone 可构建」。
        mavenLocal()
        if (mirrorFirst) {
            maven { url = uri("https://maven.aliyun.com/repository/google") }
            maven { url = uri("https://maven.aliyun.com/repository/public") }
        }
        mavenCentral()
        google()
        if (!mirrorFirst) {
            maven { url = uri("https://maven.aliyun.com/repository/google") }
            maven { url = uri("https://maven.aliyun.com/repository/public") }
        }
    }
}

rootProject.name = "tenon"

include(":composeApp")
include(":androidApp")
// Tenon core：协议 + 传输 + 会话，KMP 库，不含 Compose。
// composeApp（手机 UI）与 agentNode（headless JVM）共用这一份实现。
include(":core")
// app：领域层（控制器/状态/存储/数据库/平台契约）。**零 Compose 依赖** ——
// 见 app/build.gradle.kts 的说明：UI 换一套方案时这一层原样复用。
include(":app")
// cli：一个**没有 UI** 的 Tenon 客户端。它不是产品功能，是阶段 2 的验收物 ——
// 它只链接 :app（+ :agentNode），所以只要能编译运行，就证明领域层里没有 Compose。
include(":cli")
// testsupport：源码级守卫测试共用的读盘工具。**只被 testImplementation 引用**，
// 因此永远不会出现在 APK / Tenon.app 里（它曾经在 :app 的 main 源集，实测被打进 app-jvm.jar）。
include(":testsupport")
// agentNode：agent 侧节点 + localhost HTTP 控制面（JVM only，**库**；由 desktopApp 同进程承载）。
include(":agentNode")
// agent-contract：驱动层**纯接口模块**（会话制契约 + 事件七型 + 驱动键归一）。
// 从 :agentNode 的 drivers 包里原样搬出：类型全限定名不变，所以这次搬移对使用方零改动。
// 依赖方向是单向的（:agent-contract ← :agentNode / :bot-im ← :desktopApp）：本模块不许反向依赖
// 任何上游模块，也不许引入 Compose / Ktor / 进程与文件系统 —— bot 桥与「没有 UI 的验收物」
// 因此可以只依赖契约，不必把整个控制面拖进依赖图。
include(":agent-contract")
// bot-im：进程外 bot 插件输出 → IM 普通文本消息的投影桥。独立成模块让桌面壳与 bot
// 通道单向依赖它；编排主体移除后它仍是宿主 bot 消息通道的一部分。只依赖 agent-contract / core / app。
include(":bot-im")
// bot-host：新一代纯 IM Bot 底座与通用插件/MCP 托管宿主（JVM only，库模块）。
// 零 agent/driver/worktree 领域耦合，只依赖 :core，渐进替代旧 :agentNode。
include(":bot-host")
// desktopApp：桌面栈（KMP Compose Desktop），与移动端共用同一份 KMP 代码
// （:composeApp / :core / :agentNode）—— 桌面与移动不再各维护
// 一套 UI 与业务实现。DMG/MSI/DEB 由本模块的打包任务产出，见
// .github/workflows/release.yml。
// desktop-native/（Tauri）待退役、源码保留；本仓不删其源码，桌面产物不再从它出。
include(":desktopApp")

