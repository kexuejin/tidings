// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

import kotlinx.serialization.Serializable

/**
 * 驱动层暴露的能力项元数据。
 */
@Serializable
data class DriverCapability(
    val id: String,
    val name: String,
    val description: String,
    val category: String, // "system", "mcp", "model"
    val enabled: Boolean = true,
)

/**
 * 驱动层向上层总线发送的标准化增量事件。
 */
sealed interface DriverEvent {
    /** 思考过程增量（PPE-1 思考流解耦）。 */
    data class ThoughtDelta(val delta: String) : DriverEvent

    /** 正式文本回答增量。 */
    data class TokenDelta(val delta: String) : DriverEvent

    /** 工具调用事件。 */
    data class ToolCall(
        val toolCallId: String,
        val tool: String,
        val inputJson: String,
        val riskLevel: String = "L2",
    ) : DriverEvent

    /**
     * 声明式卡片（方案 §4.3）：插件自定义的 JSON 负载，宿主原样透传，
     * 由 IM 侧按 Design Token 渲染。字节预算（`Limits.CARD_BYTES`）由**发送侧**
     * 的宿主在构群帧时把关 —— 超限拒绝不截断（截断的 JSON 解不了）。
     */
    data class Card(val cardJson: String) : DriverEvent

    /**
     * 任务产物（进程内事件，T-3b）：沙箱 harvest 等交付物的**本机路径只走进程内**，
     * 绝不进协议帧 —— 「本机绝对路径不进协议」的既有收口不破。消费方（桌面执行桥）
     * 拿到后经控制器的群文件面投递；协议侧的展示元数据（name/bytes/mime）走卡片
     * 的 artifacts 块。
     */
    data class Artifact(
        val path: String,
        val name: String,
        val bytes: Long,
        val mime: String,
        val sha256: String,
    ) : DriverEvent

    /** 任务完成。 */
    data class Finished(
        val finishReason: String = "stop",
        val totalTokens: Int = 0,
    ) : DriverEvent

    /** 异常出错。 */
    data class Error(val message: String) : DriverEvent
}

/**
 * 一次会话的句柄（方案 §2.4 `openSession` 的定型返回值）。
 *
 * 插件会话的身份键就是 [sessionId]：后续 executeTask / handleAction / queryProgress
 * 都按它寻址。`resumed = true` 表示这是接续旧会话（[AgentDriver.openSession]
 * 的 `resumeSessionId` 非空）。
 */
@Serializable
data class SessionHandle(
    val sessionId: String,
    val wsPath: String? = null,
    val resumed: Boolean = false,
    val createdAt: Long = 0L,
)

/**
 * 任务进度的点查快照（方案 §2.4 `queryProgress` 的定型返回值）。
 *
 * `state` 与控制面 `/v1/bot/run` 的取值同域（running / succeeded / failed / cancelled）；
 * null 的返回值语义是「这个会话当前没有可报告的进度」，不是失败。
 */
@Serializable
data class TaskProgressSnapshot(
    val sessionId: String,
    val state: String,
    val stage: String? = null,
    val progressPercent: Int? = null,
    val updatedAt: Long = 0L,
)

/**
 * 通用 Agent 运行时驱动契约。
 *
 * 确立「PPE-1 统一总线 + 驱动适配器（Driver）」架构，实现底层引擎（Native / 进程外插件）
 * 与上层 P2P 通信、手机交互界面完全解耦。
 *
 * ## 能力 ACL 不在本接口上（M2 收编）
 *
 * `updateCapabilityAcl` / `isCapabilityAllowed` 由**宿主**在驱动外层把关
 * （`DriverRegistry`，能力清单的允许名单是宿主状态），**不透传给插件** ——
 * 进程外插件驱动永远不会把 ACL 调用转发到插件进程。
 * 驱动只自报声明（[listCapabilities]，插件驱动读 manifest）；需要在自己的执行路径里
 * 尊重宿主名单的驱动，经构造注入的谓词读宿主状态，而不是自己持有名单。
 *
 * ## 两条编排不变量（契约的一部分；改动必须连带守卫测试）
 *
 * 驱动只负责「跑一棒、报事件」，跨棒的秩序由宿主编排层负责。但下面两条秩序约束的正是
 * 本接口的**产物如何被交接与展示**，所以它们是驱动与宿主的共同契约，写在这里而不是
 * 只写在编排实现里：
 *
 * 1. **交接靠提交，不靠原始日志。** 下一棒的起点是上一棒落成的提交，加上一段压缩摘要与
 *    产物指针；拼 prompt 的唯一入口只吃「起点事实」这种形状（agent 时代的实现名
 *    `StageSeed` 已随责任链退役，但「签名里不装原始 stdout」这条契约不变）—— 它的签名里
 *    根本没有装原始 stdout 的参数。因此驱动**不得**把上一棒日志塞进 `executeTask` 的
 *    prompt，也不得假设宿主会转发日志：原始输出只服务本棒的事件流，不参与跨棒交接。
 * 2. **单卡单槽翻面刷新：`cardId` 固定、`rev` 严格递增。** 一次任务 / 一条链在对方
 *    界面上只占一个卡槽：驱动产出的卡片事件与宿主播报必须复用同一个 `cardId`，每次
 *    刷新把 `rev` 加一（宿主另有跨重启的 rev 台账在低位兜底）。为了表示「还是这张卡」
 *    而新开 `cardId`，会让手机上同一个位置重复出卡、旧卡永远停在未完成态。
 */
interface AgentDriver {
    /** 驱动唯一标识符（如 "native", "codex-cli"）。 */
    val driverId: String

    /** 驱动展示名称。 */
    val displayName: String

    /** 获取当前驱动支持的能力清单（插件驱动读 manifest 的 capabilities 声明）。 */
    suspend fun listCapabilities(): List<DriverCapability>

    /**
     * 返回「同一个驱动、本次任务改用 [model]」的实例。
     *
     * ## 默认 this 不是懒惰，是事实
     *
     * 不是每个驱动都能按次选模型：zcode 只能在应用内选模型；插件驱动用哪个模型由对方进程
     * 决定。契约层不能假设「都有」，所以默认原样返回。
     *
     * 注意 dsh **能**按次指定 —— 它没有 `--model` 旗标，走自己的 `--patch` 配置覆盖
     * （见 `CliDriverSpecs.ModelMechanism.CONFIG_PATCH`）。别把「没旗标」当成「不支持」。
     *
     * ## 但「不支持」不许静默
     *
     * 拿到非空 [model] 却只能忽略的驱动，必须在 [executeTask] 里报 [DriverEvent.Error]
     * （诊断文案取 [DriverModelFlags.unsupportedReason]），**不能跑默认模型还报成功** ——
     * 那是「配了没生效、两边都不报错」，本仓最贵的一类缺陷。
     *
     * @param model 空 / null = 不指定，沿用驱动自己的默认。
     */
    fun withModel(model: String?): AgentDriver = this

    /**
     * 开启（或接续）一个会话。返回的 [SessionHandle.sessionId] 是后续三个成员的寻址键。
     * 不支持会话的驱动应当大声失败，而不是编一个空的句柄出来。
     */
    suspend fun openSession(wsPath: String, resumeSessionId: String?): SessionHandle

    /**
     * 执行 Agent 任务并流式回调事件。
     */
    suspend fun executeTask(
        sessionId: String,
        prompt: String,
        onEvent: suspend (DriverEvent) -> Unit,
    )

    /**
     * 回传一次卡片操作（审批按钮等，方案 §5.3）。[decidedBy] 是操作者身份，
     * 宿主据此做审批防重；驱动透传给插件，不自行判定。
     */
    suspend fun handleAction(sessionId: String, actionId: String, decidedBy: String)

    /**
     * 点查一个会话的任务进度；null = 当前没有可报告的进度（不是失败）。
     */
    suspend fun queryProgress(sessionId: String): TaskProgressSnapshot?
}
