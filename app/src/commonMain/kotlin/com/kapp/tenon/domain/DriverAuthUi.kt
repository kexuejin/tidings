// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

/**
 * 驱动底座的名册 / 登录态 / 模型目录 UI 模型（员工登记与设置能力）。
 *
 * 这些模型原先住在团队执行档文件里；团队概念退场后它们是员工登记页与
 * 设置页的唯一形状来源，故原样搬出，字段与枚举一字未改。
 * `:app` 零 Compose 依赖边界不变（只有 String / 枚举）。
 */


/** 底座登录态的三态（与探针侧同口径：只报确定未登录，其余放行）。 */
/**
 * 盘面上一家底座的**名册行**（方案 §3.2/§3.9）：显示名、短名、厂商、在位与否、安装指引。
 * 由编排层从 `CliDriverSpecs` + 安装指引表投影出来 —— 这是「友好名」的唯一真相源。
 */
data class DriverRosterEntryUi(
    val key: String,
    val displayName: String,
    val shortName: String,
    val vendor: String,
    val installed: Boolean,
    val installUrl: String? = null,
    val supportsPerTaskModel: Boolean = false,
)

/** 检测台账里一行（只读快照；`checkedAt` = 0 表示从没检测过）。 */
data class DriverAuthCheckUi(
    val driverKey: String,
    val state: DriverAuthStateUi,
    val evidence: DriverAuthEvidenceUi,
    val remediation: DriverAuthRemediationUi,
    val remediationDetail: String,
    val checkedAt: Long = 0L,
)

enum class DriverAuthStateUi { AUTHENTICATED, NOT_AUTHENTICATED, UNKNOWN }

/** 证据强度：真跑子命令 = STRONG；只看凭证文件/环境在位 = HINT（未验真）。 */
enum class DriverAuthEvidenceUi { STRONG, HINT }

/**
 * 补凭证的引导类别（不是句子）：编排层按 driverKey 定这档，UI 按它选一条本地化文案。
 * 两边各只认这份枚举，不在 UI 里按驱动名再写一遍 if 链（词表抄两处必错）。
 */
enum class DriverAuthRemediationUi {
    /** 交互式 CLI：宿主终端跑一次登录命令（agy / codebuddy / claude / codex / opencode）。 */
    TERMINAL_LOGIN,
    /** 只认环境变量 key：配到宿主环境（dsh 出厂路由 / 通用兜底）。 */
    TOKEN_ENV,
    /** 登录态在桌面应用里：先在应用里选好默认模型（zcode）。 */
    APP_MODEL,
    /** 这条底座不需要单独登录（native / 无凭证面的驱动）。 */
    NONE,
}

/**
 * 一条底座登录态。字段全是 `String`/枚举，不携带任何驱动或平台类型 —— `:app` 零依赖边界。
 */
data class DriverAuthStateEntryUi(
    val driverKey: String,
    val state: DriverAuthStateUi,
    val evidence: DriverAuthEvidenceUi,
    val remediation: DriverAuthRemediationUi,
    /**
     * 这家驱动**确切**的补凭证动作：登录子命令 / 环境变量名（如 `codex login`、
     * `DEEPSEEK_API_KEY`）。由编排层按 driverKey 唯一派生，UI 只把它填进
     * [remediation] 对应的文案模板 —— 不许在 UI 里再写一遍驱动名 if 链。
     *
     * 空串 = 这家不需要单独动作（native / 无凭证面）。**不是**「没判定」的替代：
     * 状态仍由 [state] 与 [evidence] 如实表达。
     */
    val remediationDetail: String = "",
)

/**
 * 模型目录的一行：`id` 是派单时真正传给 CLI 的值，`label` 只用于显示
 * （CLI 自己给的可读名；没有就回落成 id）。
 */
data class DriverModelOptionUi(val id: String, val label: String)

/** 目录三态（与探针侧同口径：只报确定读到的，其余一律 UNKNOWN）。 */
enum class DriverModelCatalogStateUi {
    /** 真读到了模型列表。 */
    KNOWN,

    /** 没读到 —— 缺规格 / CLI 不在位 / 超时 / 解析不了。**不是**「没有模型」。 */
    UNKNOWN,

    /** 这一壳还没探过（端口方法没被调用）。 */
    NOT_PROBED,
}

/**
 * 一家底座的目录结论。字段全是 `String`/枚举，不携带驱动或平台类型 —— `:app` 零依赖边界。
 *
 * [note] 是诊断串（装配层写的原因），UI 不直接显示它 —— 显示文案按 [state] 走本地化资源。
 */
data class DriverModelCatalogEntryUi(
    val driverKey: String,
    val state: DriverModelCatalogStateUi,
    val models: List<DriverModelOptionUi> = emptyList(),
    val note: String = "",
)

