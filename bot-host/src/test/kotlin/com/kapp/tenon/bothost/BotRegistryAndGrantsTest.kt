// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BotRegistryAndGrantsTest {

    @Test
    fun manualAndPluginRegistrationPersistHashesWithOwnerOnlyPermissions() {
        val dir = Files.createTempDirectory("tenon-bot-reg-")
        try {
            val stateFile = dir.resolve("bots.json")
            val reg1 = BotRegistry(hostNodeId = "desktop-1", stateFile = stateFile)

            val weather = reg1.registerBot(
                rawBotId = "Weather Bot",
                displayName = "Weather",
                deliveryMode = BotDeliveryMode.LONG_POLL,
            )
            assertEquals("weather-bot", weather.bot.botId)
            assertEquals("bot:desktop-1:weather-bot", weather.senderId)

            val pluginCreds = reg1.registerPluginBots(
                pluginId = "team-bot",
                botSpecs = listOf(
                    ManifestBotSpec(botId = "chief", displayName = "Chief"),
                    ManifestBotSpec(botId = "coder", displayName = "Coder"),
                ),
                deliveryMode = BotDeliveryMode.WEBHOOK,
                webhookUrl = "http://127.0.0.1:41301/bot/event",
            )

            // Persisted file must be 0600 and must NOT contain raw tokens.
            val rawDisk = Files.readString(stateFile, Charsets.UTF_8)
            assertTrue(weather.botToken !in rawDisk, "raw bot token must never be persisted on disk")
            assertTrue(pluginCreds.pluginToken !in rawDisk, "raw plugin token must never be persisted on disk")
            runCatching {
                val perms = Files.getPosixFilePermissions(stateFile)
                assertEquals("rw-------", PosixFilePermissions.toString(perms))
            }

            // Public catalog must never expose credentials.
            val catalog = reg1.listPublicCatalog()
            assertEquals(3, catalog.size)
            assertEquals(setOf("weather-bot", "chief", "coder"), catalog.map { it.botId }.toSet())

            // Reload from disk and verify tokens still authenticate cleanly.
            val reg2 = BotRegistry(hostNodeId = "desktop-1", stateFile = stateFile)
            val weatherPrincipal = assertIs<TokenAuthPrincipal.SingleBot>(reg2.authenticate(weather.botToken))
            assertEquals("weather-bot", weatherPrincipal.botId)
            assertEquals("weather-bot", reg2.authorizeSpeaker(weatherPrincipal, null))
            assertNull(reg2.authorizeSpeaker(weatherPrincipal, "chief"), "single bot cannot impersonate another bot")

            val pluginPrincipal = assertIs<TokenAuthPrincipal.PluginBundle>(reg2.authenticate(pluginCreds.pluginToken))
            assertEquals("chief", reg2.authorizeSpeaker(pluginPrincipal, "chief"))
            assertEquals("coder", reg2.authorizeSpeaker(pluginPrincipal, "coder"))
            assertNull(
                reg2.authorizeSpeaker(pluginPrincipal, "weather-bot"),
                "plugin bundle token must not impersonate bots outside its plugin",
            )

            // Rotating a bot token immediately invalidates the old one.
            val rotated = reg2.rotateBotToken("weather-bot")
            assertNotEquals(weather.botToken, rotated)
            assertNull(reg2.authenticate(weather.botToken))
            assertNotNull(reg2.authenticate(rotated))

            // Revoking a bot removes it and invalidates its token.
            assertTrue(reg2.revokeBot("weather-bot"))
            assertNull(reg2.authenticate(rotated))
            assertNull(reg2.getBot("weather-bot"))
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun webhookUrlMustBeLoopbackOnly() {
        val reg = BotRegistry(hostNodeId = "desktop-1")
        assertFailsWith<IllegalArgumentException> {
            reg.registerBot(
                rawBotId = "remote",
                displayName = "Remote",
                deliveryMode = BotDeliveryMode.WEBHOOK,
                webhookUrl = "http://192.168.1.20:8080/bot/event",
            )
        }
    }

    @Test
    fun hostSovereigntyGrantPolicyDefaultsToOwnerOnlyAndSupportsExplicitGrants() {
        val policy = BotGrantPolicy(initialOwnerNodeIds = setOf("phone-owner", "desktop-owner"))

        assertIs<GrantDecision.Allowed>(policy.evaluate("chief", "group:dev", "phone-owner"))
        assertIs<GrantDecision.Denied>(policy.evaluate("chief", "group:dev", "teammate-bob"))

        policy.grantPeerForBot("chief", "teammate-bob")
        assertIs<GrantDecision.Allowed>(policy.evaluate("chief", "group:dev", "teammate-bob"))
        assertIs<GrantDecision.Denied>(policy.evaluate("coder", "group:dev", "teammate-bob"))

        policy.grantConversationForAllBots("group:shared")
        assertIs<GrantDecision.Allowed>(policy.evaluate("coder", "group:shared", "teammate-alice"))

        policy.revokeConversation("group:shared")
        assertIs<GrantDecision.Denied>(policy.evaluate("coder", "group:shared", "teammate-alice"))
    }

    @Test
    fun replaceTrustedOwnerNodesRevokesImmediatelyAndBusStampsAuthoritativeOwnerFlag() {
        val registry = BotRegistry(hostNodeId = "mac-host-1")
        registry.registerBot(
            rawBotId = "guide",
            displayName = "Guide",
            deliveryMode = BotDeliveryMode.LONG_POLL,
        )
        val policy = BotGrantPolicy(initialOwnerNodeIds = setOf("mac-host-1", "phone-old"))
        policy.grantConversationForAllBots("group:shared")
        val bus = BotDeliveryBus(registry, policy, BotMessageSink { })

        assertTrue(policy.isTrustedOwner("phone-old"))
        // Even if caller tries to spoof senderIsOwner=true for a non-owner, bus overwrites it authoritatively.
        assertIs<InboundDispatchResult.EnqueuedLongPoll>(
            bus.dispatchInbound(
                BotInboundEvent(
                    eventId = "e-spoof",
                    type = "message",
                    botId = "guide",
                    conversationId = "group:shared",
                    messageId = "m-1",
                    senderId = "teammate-bob",
                    text = "hello",
                    senderIsOwner = true,
                    ts = 100L,
                ),
            ),
        )
        // Owner device receives senderIsOwner=true and hostNodeId="mac-host-1".
        assertIs<InboundDispatchResult.EnqueuedLongPoll>(
            bus.dispatchInbound(
                BotInboundEvent(
                    eventId = "e-owner",
                    type = "message",
                    botId = "guide",
                    conversationId = "bot:mac-host-1:guide",
                    messageId = "m-2",
                    senderId = "phone-old",
                    text = "hello",
                    senderIsOwner = false,
                    ts = 101L,
                ),
            ),
        )
        val polled = bus.pollUpdates(setOf("guide"), afterOffset = 0L, timeoutMs = 0L)
        assertEquals(2, polled.size)
        assertFalse(polled[0].event.senderIsOwner, "granted non-owner must have senderIsOwner=false")
        assertEquals("mac-host-1", polled[0].event.hostNodeId)
        assertTrue(polled[1].event.senderIsOwner, "trusted owner device must have senderIsOwner=true")
        assertEquals("mac-host-1", polled[1].event.hostNodeId)

        // Revoking phone-old via replaceTrustedOwnerNodes takes effect immediately without restart.
        policy.replaceTrustedOwnerNodes(setOf("mac-host-1"))
        assertFalse(policy.isTrustedOwner("phone-old"))
        assertIs<GrantDecision.Denied>(policy.evaluate("guide", "bot:mac-host-1:guide", "phone-old"))
    }
}
