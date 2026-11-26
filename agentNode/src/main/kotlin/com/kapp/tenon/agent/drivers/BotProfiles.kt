// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

/**
 * bot 档案表 —— 驱动键与显示名/厂商的静态事实表。
 *
 * 曾经由它派生的自动组队/多棒审查选人链已随 agent 时代编排一起退役；本表仍被插件运行时
 * （registerProfile / unregisterProfile）与驱动键归一读取，故保留。
 * - **vendor（厂商）**：档案的厂商级分类（不是模型级；opencode 的上游模型可配置，
 *   单列一个桶比猜它背后是谁诚实）；
 * - **key 归一**：`codex-cli` / `codex` / `antigravity → agy` 的别名口径由
 *   `DriverKeys`（:agent-contract）**唯一**定义，这里与 `ControlPlane.resolveCliDriver`
 *   都调用它 —— 两处各写一份迟早分叉。
 *
 * 这是**静态声明表**：驱动是否真的在位（CLI 装没装、登录没登录）由
 * `ControlPlane.resolveCliDriver` 在运行时判定；档案表只回答「它是什么」，不回答「它在不在」。
 */
object BotProfiles {

    data class Profile(
        val key: String,
        val vendor: String,
        val displayName: String,
    )

    // 内置档案从身份卡（:agent-contract 的 CliDriverSpecs）派生 —— vendor / displayName
    // 只许有一份定义。新增一家时改身份卡即可；守卫 CliDriverCoverageGuardTest 会盯住
    // 发现/装配/凭证/UI 那几处没派生的消费面。
    private val known: Map<String, Profile> = CliDriverSpecs.builtins.associate { spec ->
        spec.key to Profile(
            key = spec.key,
            vendor = spec.vendor,
            displayName = spec.displayName,
        )
    }

    /**
     * 外部插件共用的 vendor。不能用 pluginId 当 vendor：同一厂商的两个插件 ID
     * 会被误当成两家厂商（历史编排层的独立审核判据已随编排删除；vendor 归一仍是本模块自己的判据）。
     */
    const val EXTERNAL_PLUGIN_VENDOR: String = "external-plugin"

    /** 动态注册的外部插件或自定义扩展驱动档案（线程安全）。 */
    private val dynamicProfiles = java.util.concurrent.ConcurrentHashMap<String, Profile>()

    /** 动态注册外部或插件驱动档案。 */
    fun registerProfile(profile: Profile) {
        val canonical = DriverKeys.canonicalKey(profile.key) ?: profile.key
        // 内置档案不可被外部插件覆盖（否则可伪造 displayName/vendor/角色）。
        if (known.containsKey(canonical)) return
        dynamicProfiles[canonical] = profile
    }

    /** 移除动态注册的驱动档案。 */
    fun unregisterProfile(key: String) {
        val canonical = DriverKeys.canonicalKey(key) ?: key
        dynamicProfiles.remove(canonical)
    }

    fun knownKeys(): Set<String> = known.keys + dynamicProfiles.keys

    fun profileOf(rawKey: String?): Profile? {
        val norm = normalizeKey(rawKey) ?: return null
        return dynamicProfiles[norm] ?: known[norm]
    }

    fun vendorOf(rawKey: String?): String? = profileOf(rawKey)?.vendor

    /**
     * 任意写法 → 档案键：`codex-cli`/`codex` 命中，`antigravity` 归一成 `agy`；
     * 未知键 → null。
     *
     * 归一规则本身在 [DriverKeys] 里（:agent-contract），与
     * [com.kapp.tenon.agent.ControlPlane.resolveCliDriver] 用的是同一个对象；
     * 这里只补「档案表里有没有这个键」这一步。
     */
    fun normalizeKey(rawKey: String?): String? {
        val key = DriverKeys.canonicalKey(rawKey) ?: return null
        if (known.containsKey(key) || dynamicProfiles.containsKey(key)) return key
        val stripped = DriverKeys.stripCliSuffix(key)
        if (known.containsKey(stripped) || dynamicProfiles.containsKey(stripped)) return stripped
        return null
    }

    /**
     * 把「群里点名的 token」解析成**在位档案键**。
     *
     * 群里的 `@` token 有两种形态：裸档案键（`@dsh`）与席位全名
     * （`@dsh-<host>-<workspace>`，来自 `virtualAgents[].name`）。后者不是档案键，
     * [normalizeKey] 会返回 null —— 触发判据认得它、执行侧却找不到驱动，症状是
     * 「@ 了、帧也到了，工单卡永远不出现」。解析只在 [availableKeys]（在位集合）里做，
     * 前缀命中取最长的一个，绝不猜、绝不回落到第一个：解析不出来就返回 null，
     * 由调用方走既有默认路径。
     */
    fun resolveKey(rawKey: String?, availableKeys: Set<String>): String? {
        val key = DriverKeys.canonicalKey(rawKey) ?: return null
        normalizeKey(key)?.takeIf { it in availableKeys }?.let { return it }
        return availableKeys.filter { key == it || key.startsWith("$it-") }
            .maxByOrNull { it.length }
    }
}
