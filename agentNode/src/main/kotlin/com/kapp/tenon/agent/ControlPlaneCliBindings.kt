// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

/**
 * CLI 驱动的宿主绑定（沙箱中止、驱动解析、会话→会话键反查）。
 *
 * 从插件网关文件切出来：那两份执行通路（插件 HTTP / CLI 子进程）共用台账与事件映射，
 * 但这几个绑定只服务 CLI，与插件派单无关。按资源再切一刀，守的是
 * `ControlPlaneRouteSplitTest` 的 800 行预算 —— 不是就这一条塞进去的权宜。
 */

/**
 * 摘掉本机所有在跑的沙箱任务（入站「停」的确定性落点），返回个数。
 *
 * 为什么要这一条而不是只靠取消协程：取消是"请它自己停"，而 CLI 可能卡在阻塞读上；
 * 真机实测：卡片已经翻成 `Aborted by user request`，同一个沙箱里的
 * `codex exec` 七分钟后仍在跑。这条直接对 `Process` 动手，是「停」的最后一道。
 */
suspend fun ControlPlane.abortRunningSandboxes(): Int = cliDrivers?.abortRunningSandboxes() ?: 0

/** 本机当前有没有在跑的沙箱任务（决定入站「停」是不是该被消费）。 */
fun ControlPlane.hasRunningSandboxes(): Boolean = (cliDrivers?.runningSandboxCount() ?: 0) > 0

/** §9 StopAck 的「还剩几个」读数（[hasRunningSandboxes] 的计数版，同一事实源）。 */
fun ControlPlane.runningSandboxes(): Int = cliDrivers?.runningSandboxCount() ?: 0

/**
 * E1：群内派单的 **CLI 驱动解析** —— 用 agent 键去匹配已注册驱动的 `driverId`。
 *
 * 别名口径**不在这里定义**：`DriverKeys.driverIdAliases` 是唯一来源（键本身 /
 * `键-cli` / 去掉 `-cli` 再拼 / `antigravity → agy-cli`），岗位档案的
 * `BotProfiles.normalizeKey` 读的是同一个对象。两处各写一份的症状是
 * 「派单跑得到、查档案查不到」，而两边都能编译、都不会报错。
 * 找不到 = null（调用方走插件路径或 no-plugin）。
 */
fun ControlPlane.resolveCliDriver(agentKey: String): com.kapp.tenon.agent.drivers.AgentDriver? {
    val aliases = com.kapp.tenon.agent.drivers.DriverKeys.driverIdAliases(agentKey)
    if (aliases.isEmpty() || cliDrivers == null) return null
    return cliDrivers!!.listDrivers().firstOrNull { driver -> driver.driverId in aliases }
}
