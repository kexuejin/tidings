// SPDX-License-Identifier: GPL-3.0-only

// bot→IM 投影桥（:bot-im）。
//
// ## 它是什么
//
// 把进程外 bot 插件输出的一条 DriverEvent 序列投影成 IM 会话里一条普通文本消息。
// 只依赖三样基础能力：驱动事件契约（:agent-contract）、core 身份（BotSenderId）、
// 领域消息写入口（:app 的 RelayController）。没有编排、没有 UI、没有控制面实现。
//
// ## 为什么独立成模块（而不是放进 :desktopApp）
//
// 编排已删除（历史见 b1-orchestration-removed.md），桥不再需要跟着编排的存亡走：
// 宿主只需单向依赖它。放进 :desktopApp 会让桥与桌面壳绑死；独立成模块让依赖边保持单向：
//
//     :agent-contract / :core / :app ← :bot-im ← :desktopApp
//
// 单个类独立成模块的代价是构建面多一档，换来的是桥只有一个落点，不随宿主形态变。
plugins {
    alias(libs.plugins.kotlinJvm)
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    // DriverEvent 出现在公开签名里，用 api 让消费者无需再单独声明。
    api(project(":agent-contract"))
    // BotSenderId：bot 身份的唯一来源（与 agentSenderIdFor 同一份实现）。
    api(project(":core"))
    // RelayController / MessageUi：消息写入口与投影结果，都是公开签名的一部分。
    api(project(":app"))
    implementation(libs.kotlinx.serialization.json)
    // bot-contract-spec.json 由 :agent-contract 的 processResources 原样打包，
    // 桥从 classpath 读它（缺资源大声失败，不用内置副本兜底）。
}
