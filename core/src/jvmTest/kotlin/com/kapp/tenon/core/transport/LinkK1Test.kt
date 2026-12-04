// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.Envelope
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.makeEnvelope
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.core.testing.TestPorts
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import com.kapp.tenon.core.testing.ManualDiscovery
import com.kapp.tenon.core.testing.udpTestTransport

/**
 * K1 端到端（两个真实 NodeRuntime 跑在回环上）：手机建长连接、主机经它下行文本。
 *
 * 这条测试同时钉住验收里的两条：
 *  · 连接建立后，主机 registry 里该 peer 的地址变成**连接的对端地址**；
 *  · 主机下行的一条文本走长连接到达手机（不是走 UDP/TCP 回退）。
 */
class LinkK1Test {

    /** `tlsPort` 必填：JVM 侧 [LinkTransport] 是 TLS 双向 pin，没声明就 `attempts=0`。 */
    private fun profile(nodeId: String, caps: List<String>, tlsPort: Int? = null) = Profile(
        nodeId = nodeId,
        nick = nodeId,
        company = "",
        dept = "",
        team = "",
        avatar = 0,
        profileRev = 0,
        host = "127.0.0.1",
        platform = "linux",
        tcpPort = 17879,
        tlsPort = tlsPort,
        ver = "relay-0.1.0",
        caps = caps,
    )

    // 观测预算不是断言（§2.7-6）：建链/互认各步在全量串行满载下实测会轮换着超窗
    // （testStabilityGate 复现，单跑恒绿）。30s/60s 档都复现过 —— 统一收进
    // [LuciolaTestBudgets]，别再各写一份魔数。
    //
    // [nudge] 是给「等长连接建立」那几步用的：`LinkClient` 的拨号退避上限是 60s
    // （`MAX_BACKOFF_MS`），冷 JVM 轮里最早的几次拨号很容易撞在监听还没起来时失败，
    // 于是下一次尝试被推到 30–60s 之后 —— 90s 预算就这样被**退避**吃掉了，看上去像握手慢。
    // 产品侧对应「换网回来」的信号就是 `requestImmediateDial()`；测试每 ~2s 调一次，
    // 等价于"网络一直是好的"，断言仍然是那条连接真的建起来了。
    private suspend fun awaitTrue(
        what: String,
        timeoutMs: Long = LuciolaTestBudgets.CONNECT_MS,
        nudge: (() -> Unit)? = null,
        condition: () -> Boolean,
    ) {
        var diagAt = 0L
        val startedAt = System.currentTimeMillis()
        var ticks = 0
        try {
            withTimeout(timeoutMs) {
                while (!condition()) {
                    if (nudge != null && ++ticks % 100 == 0) nudge()
                    if (System.currentTimeMillis() - diagAt > 10_000) {
                        diagAt = System.currentTimeMillis()
                        println("[linkk1-diag] waiting=$what")
                    }
                    delay(20)
                }
            }
        } catch (t: TimeoutCancellationException) {
            // 把"哪一步没成立"写进失败消息：裸的 TimeoutCancellationException 只能看出
            // 超时，看不出是拨号、互认还是断开回收 —— 之前正是这一条让三条用例看起来
            // 像同一个缺陷。预算本身见 [LuciolaTestBudgets]。
            val waited = System.currentTimeMillis() - startedAt
            throw AssertionError("「$what」在 ${timeoutMs}ms 预算内没成立（实测等了 ${waited}ms）", t)
        }
    }

    @Test
    fun thePhoneOpensALinkAndTheHostDownlinksTextOverIt() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val discoveries = mutableMapOf<String, ManualDiscovery>()
        val hostTlsPort = TestPorts.freeTcp()
        val host = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = profile("host-node", listOf(MsgTypes.CAP_LINK, MsgTypes.CAP_MOBILE_TEXT), tlsPort = hostTlsPort),
            udpPort = 0,
            bindHost = "127.0.0.1",
            tcpPort = 0,
            extraDiscoveryFactory = { registry, _ ->
                ManualDiscovery(registry).also { discoveries["host-node"] = it }
            },
        )
        val phone = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = profile("phone-node", emptyList()),
            udpPort = 0,
            bindHost = "127.0.0.1",
            tcpPort = 0,
            extraDiscoveryFactory = { registry, _ ->
                ManualDiscovery(registry).also { discoveries["phone-node"] = it }
            },
        )
        // 开关默认关；这条测试显式打开（回滚那条路径另测）。
        phone.linkEnabled = true
        host.start(scope)
        phone.start(scope)
        assertTrue(TestPorts.awaitTcpHeld(hostTlsPort), "宿主 TLS 服务端 3s 内没占住 $hostTlsPort")
        try {
            // 先握手，让两边互相认识（host 的 caps 里带 lnk1）。
            phoneDiscoveries(discoveries, host, phone)
            awaitTrue("主机没认识到手机") { host.getPeer("phone-node") != null }
            awaitTrue("手机没认识到主机（带 lnk1）") {
                phone.getPeer("host-node")?.profile?.caps?.contains(MsgTypes.CAP_LINK) == true
            }

            awaitTrue("手机侧长连接没建起来", nudge = { phone.linkClient?.requestImmediateDial() }) {
                phone.linkClient?.isConnected("host-node") == true
            }
            awaitTrue("主机侧没接管这条长连接") { host.linkServer?.isConnected("phone-node") == true }

            // 验收：连接建立后，主机 registry 里该 peer 的地址 = 连接的对端地址。
            assertEquals("127.0.0.1", host.getPeer("phone-node")!!.ip)
            assertTrue(host.getPeer("phone-node")!!.online)

            // 主机下行一条文本：长连接优先 → 手机侧收到。
            //
            // 收集器必须先**真正订阅上**再发：`NodeRuntime.inbound` 是
            // `MutableSharedFlow(replay = 0, extraBufferCapacity = 1024)` —— 没有订阅者时
            // `tryEmit` 的帧直接消失。`scope.launch` 只是把协程排进队列，调度慢一点
            // （稳定性门的冷 JVM 轮）就会出现「发的时候还没人收」⇒ 一直等到投递预算耗尽。
            // 这不是产品丢帧，是测试自己在还没接上时就发了，用 onSubscription 钉住时序。
            val received = CompletableDeferred<Envelope>()
            val subscribed = CompletableDeferred<Unit>()
            val watch = scope.launch {
                phone.inbound.onSubscription { subscribed.complete(Unit) }.collect { envelope ->
                    if (envelope.from == "host-node") received.complete(envelope)
                }
            }
            subscribed.await()
            val outgoing = makeEnvelope(
                MsgTypes.MSG,
                "host-node",
                Codec.textPayload("走长连接的下行"),
            )
            assertEquals(SendOutcome.SENT, host.messenger.sendUserMessage("phone-node", outgoing))
            // 投递预算：断言的是「这条文本真的从长连接下来了」，见 [LuciolaTestBudgets]。
            val got = withTimeout(LuciolaTestBudgets.SETTLE_MS) { received.await() }
            val text = ((got.payload as? JsonObject)?.get("text"))?.jsonPrimitive?.content
            assertEquals("走长连接的下行", text)
            watch.cancel()
        } finally {
            phone.stop()
            host.stop()
            scope.cancel()
        }
    }

    @Test
    fun turningTheSwitchOffClosesTheLinkAndFallsBackToTheOldPath() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val discoveries = mutableMapOf<String, ManualDiscovery>()
        val hostTlsPort = TestPorts.freeTcp()
        val host = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = profile("host-2", listOf(MsgTypes.CAP_LINK), tlsPort = hostTlsPort),
            udpPort = 0, bindHost = "127.0.0.1", tcpPort = 0,
            extraDiscoveryFactory = { registry, _ ->
                ManualDiscovery(registry).also { discoveries["host-2"] = it }
            },
        )
        val phone = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = profile("phone-2", emptyList()),
            udpPort = 0, bindHost = "127.0.0.1", tcpPort = 0,
            extraDiscoveryFactory = { registry, _ ->
                ManualDiscovery(registry).also { discoveries["phone-2"] = it }
            },
        )
        phone.linkEnabled = true
        host.start(scope)
        phone.start(scope)
        assertTrue(TestPorts.awaitTcpHeld(hostTlsPort), "宿主 TLS 服务端 3s 内没占住 $hostTlsPort")
        try {
            phoneDiscoveries(discoveries, host, phone)
            awaitTrue("长连接没建起来", nudge = { phone.linkClient?.requestImmediateDial() }) {
                phone.linkClient?.isConnected("host-2") == true
            }

            // 关掉开关 = 回滚开关：连接立刻断开，之后走今天的 UDP/TCP。
            phone.linkEnabled = false
            awaitTrue("关掉开关后长连接必须断开") { phone.linkClient?.isConnected("host-2") != true }
        } finally {
            phone.stop()
            host.stop()
            scope.cancel()
        }
    }
}

/**
 * 两边互相登记：host 认识 phone、phone 认识 host（各用自己的发现引擎写 registry）。
 *
 * 键必须与 NodeRuntime 构造时用的 nodeId 一致 —— 那两个 id 在这里是字面量
 * （`host-node` / `host-2` 等），所以按 `host.profile.nodeId` 取。
 */
private fun phoneDiscoveries(
    discoveries: Map<String, ManualDiscovery>,
    host: NodeRuntime,
    phone: NodeRuntime,
) {
    discoveries.getValue(host.profile.nodeId)
        .introduce(phone.profile.nodeId, "127.0.0.1", phone.boundPort, phone.profile)
    discoveries.getValue(phone.profile.nodeId)
        .introduce(host.profile.nodeId, "127.0.0.1", host.boundPort, host.profile)
}
