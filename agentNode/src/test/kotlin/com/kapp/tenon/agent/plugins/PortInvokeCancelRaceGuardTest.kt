// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * P1-2 反向钉：callId 取消不能丢在 `set.remove` 与 `putIfAbsent` 之间的缝里。
 *
 * 旧写法只在插入前查一次取消集：cancel 恰落在插入前检查之后、putIfAbsent 之前时，
 * 那时在途表还没有条目，翻不到在途标志，取消只进了 set —— 本次调用照常执行掉。
 * 修法是插入后再查一次 set 并撤掉刚插入的在途条目：取消在插入前/后都可见。
 *
 * 源码守卫是确定性钉（旧写法一条 remove 必红）；行为测试钉住既有语义不回退：
 * 预先取消、在途取消、在途重入、超预算判负都不变。
 *
 * 测试里的中文只是断言消息（CJK 门禁只扫生产源码）。
 */
class PortInvokeCancelRaceGuardTest {

    private fun parsed(callId: String, port: String, timeoutMs: Int = 5000): PortInvokeProtocol.Parsed.Request =
        PortInvokeProtocol.parse(
            "{\"schemaVersion\":1,\"callId\":\"$callId\",\"port\":\"$port\",\"args\":{},\"timeoutMs\":$timeoutMs}",
        ) as PortInvokeProtocol.Parsed.Request

    @Test
    fun cancellationSignalIsCheckedBothBeforeAndAfterInsertion() {
        val source = GuardSourceScan.resolve(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginPortRegistry.kt",
        ).readText()
        val live = GuardSourceScan.stripComments(source)
        val invokeBody = live.substring(live.indexOf("fun invoke("))
        val marker = "cancelledCallIds.remove(callId)"
        val first = invokeBody.indexOf(marker)
        val second = invokeBody.indexOf(marker, first + marker.length)
        assertTrue(first >= 0 && second >= 0, "取消标志必须在 putIfAbsent 前/后都可见（两处检查）")
        val insert = invokeBody.indexOf("inFlight.putIfAbsent(callId, record)")
        assertTrue(first < insert && insert < second, "第二次检查必须在 putIfAbsent 之后，否则堵不住那条缝")
        val rollback = invokeBody.indexOf("inFlight.remove(callId, record)", second)
        val started = invokeBody.indexOf("val started", second)
        assertTrue(
            rollback >= 0 && rollback < started,
            "消费插入后的取消时必须撤掉刚插入的在途条目，别把它留给后续的合法调用",
        )
        // 诚实边界钉：超时只能是 handler 返回后的事后判负，源码里不得伪装有中断点。
        val checks = invokeBody.split("if (record.cancelled)").size - 1
        assertEquals(3, checks, "取消标志应在 handler 前/后/返回前共三处检查，不能以「真超时」自居")
    }

    @Test
    fun preCancelledCallIsConsumedOnceThenCallIdReusable() {
        val registry = PluginPortRegistry()
        assertTrue(registry.cancel("c-race-pre"))
        val denied = registry.invoke(parsed("c-race-pre", "ping"))
        assertTrue(denied is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.CANCELLED, denied.code)
        assertFalse(registry.isInFlight("c-race-pre"), "取消消费后在途条目必须清掉")
        // 旧语义不回退：一次性取消只吃掉那一次，后续同 callId 仍可执行（插件须生成唯一 id）。
        assertTrue(registry.invoke(parsed("c-race-pre", "ping")) is PortInvokeProtocol.Outcome.Ok)
    }

    @Test
    fun cancelDuringHandlerStillWinsOverTheResult() {
        val registry = PluginPortRegistry()
        var sawInFlight = false
        registry.registerTestPort("self-cancel") {
            sawInFlight = registry.isInFlight("c-race-live")
            registry.cancel("c-race-live")
            buildJsonObject { put("ignored", true) }
        }
        val outcome = registry.invoke(parsed("c-race-live", "self-cancel"))
        assertTrue(sawInFlight, "取消发生时调用必须在途")
        assertTrue(outcome is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.CANCELLED, outcome.code)
    }

    @Test
    fun synchronousHandlerOverBudgetFailsClosedWithoutPretendingTrueTimeout() {
        var now = 0L
        val registry = PluginPortRegistry(elapsedNanos = { now })
        registry.registerTestPort("slow") {
            now = 2_000_000L // handler 内部推进 2ms，超过 timeoutMs=1（不靠固定 delay）
            buildJsonObject { put("ignored", true) }
        }
        val outcome = registry.invoke(parsed("c-race-timeout", "slow", timeoutMs = 1))
        assertTrue(outcome is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.TIMEOUT, outcome.code)
        // handler 确实跑完了：这里守的是「超预算结果不当成功返回」，不是「到点掐断」。
        assertEquals(setOf("slow"), registry.declaredPorts() - setOf("ping", "echo", "sum"))
    }
}
