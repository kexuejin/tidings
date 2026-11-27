// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BotAutomationSchedulerTest {

    @Test
    fun cronAndScheduleNextRunCalculation() {
        assertNull(BotCronSchedule.validateCron("30 9 * * 1-5"))
        assertNotNull(BotCronSchedule.validateCron("bad cron"))

        val zone = ZoneId.of("Asia/Shanghai")
        val mon8am = ZonedDateTime.of(2026, 11, 30, 8, 0, 0, 0, zone).toInstant().toEpochMilli()

        val nextInt = BotCronSchedule.computeNextRunAt(true, "interval", 30, "09:00", "", mon8am, zone)
        assertEquals(mon8am + 30 * 60_000L, nextInt)

        val nextWeekday = BotCronSchedule.computeNextRunAt(true, "weekdays", 60, "09:30", "", mon8am, zone)
        assertNotNull(nextWeekday)
        val wd = ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(nextWeekday), zone)
        assertEquals(9, wd.hour)
        assertEquals(30, wd.minute)

        val nextCron = BotCronSchedule.computeNextRunAt(true, "cron", 60, "", "15 10 * * *", mon8am, zone)
        assertNotNull(nextCron)
        val cr = ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(nextCron), zone)
        assertEquals(10, cr.hour)
        assertEquals(15, cr.minute)
    }

    @Test
    fun schedulerPersistsWith0600AndDispatchesToAnyRegisteredBot() {
        val dir = Files.createTempDirectory("tenon-bot-sched-")
        try {
            val stateFile = dir.resolve("bot-host-automations.json")
            var now = 1_760_000_000_000L
            val registry = BotRegistry(hostNodeId = "desk-1", clock = { now })
            registry.registerBot(
                rawBotId = "chief",
                displayName = "统筹路由",
                deliveryMode = BotDeliveryMode.LONG_POLL,
            )
            registry.registerBot(
                rawBotId = "rss",
                displayName = "RSS 简报",
                deliveryMode = BotDeliveryMode.LONG_POLL,
            )
            val grants = BotGrantPolicy(initialOwnerNodeIds = setOf("desk-1"))
            val bus = BotDeliveryBus(registry, grants, BotMessageSink { }, clock = { now })

            val sched = BotAutomationScheduler(
                registry = registry,
                bus = bus,
                stateFile = stateFile,
                clock = { now },
                zoneProvider = { ZoneId.of("UTC") },
            )

            // 1. Rule targeting team-bot's chief in a group
            val bugRule = sched.upsertRule(
                BotAutomationDraft(
                    name = "每小时排查 Bug",
                    scheduleType = "interval",
                    intervalMinutes = 60,
                    targetBotId = "chief",
                    conversationId = "group:dev-room",
                    prompt = "排查最近失败测试并修复",
                ),
            )
            // 2. Rule targeting rss-bot with slash command in DM
            val rssRule = sched.upsertRule(
                BotAutomationDraft(
                    name = "每日早报",
                    scheduleType = "daily",
                    timeOfDay = "08:00",
                    targetBotId = "rss",
                    conversationId = "",
                    prompt = "/latest",
                ),
            )

            // Verify 0600 permissions & persistence reload
            runCatching {
                assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(stateFile)))
            }
            val reloaded = BotAutomationScheduler(registry, bus, stateFile, clock = { now })
            assertEquals(2, reloaded.listRules().size)

            // Run both immediately
            val bugOutcome = sched.runNow(bugRule.id, "manual")
            assertTrue(bugOutcome.ok, bugOutcome.detail)
            val rssOutcome = sched.runNow(rssRule.id, "manual")
            assertTrue(rssOutcome.ok, rssOutcome.detail)

            val chiefUpdates = bus.pollUpdates(setOf("chief"), afterOffset = 0L, timeoutMs = 0L)
            assertEquals(1, chiefUpdates.size)
            assertEquals("group:dev-room", chiefUpdates[0].event.conversationId)
            assertEquals("message", chiefUpdates[0].event.type)
            assertEquals("排查最近失败测试并修复", chiefUpdates[0].event.text)

            val rssUpdates = bus.pollUpdates(setOf("rss"), afterOffset = 0L, timeoutMs = 0L)
            assertEquals(1, rssUpdates.size)
            assertEquals("bot:desk-1:rss", rssUpdates[0].event.conversationId)
            assertEquals("command", rssUpdates[0].event.type)
            assertEquals("latest", rssUpdates[0].event.command)

            // Advance clock past interval and verify tickDueRules fires automatically
            now += 61 * 60_000L
            val fired = sched.tickDueRules()
            assertTrue(fired >= 1)
            assertEquals(2, sched.getRule(bugRule.id)?.runCount)

            // Toggle disable & delete
            sched.setEnabled(bugRule.id, false)
            assertFalse(sched.getRule(bugRule.id)!!.enabled)
            assertTrue(sched.deleteRule(bugRule.id))
            assertEquals(1, sched.listRules().size)
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun gatewayLoopbackAutomationRoutesCreateRunToggleDelete() {
        val dir = Files.createTempDirectory("tenon-gw-auto-")
        val registry = BotRegistry(hostNodeId = "desk-gw")
        registry.registerBot(rawBotId = "chief", displayName = "统筹路由", deliveryMode = BotDeliveryMode.LONG_POLL)
        val grants = BotGrantPolicy(initialOwnerNodeIds = setOf("desk-gw"))
        val bus = BotDeliveryBus(registry, grants, BotMessageSink { })
        val sched = BotAutomationScheduler(registry, bus, stateFile = dir.resolve("automations.json"))
        val gateway = BotGatewayServer(registry = registry, bus = bus, scheduler = sched).start()
        try {
            val http = HttpClient.newHttpClient()
            val createBody = """
                {
                  "name": "3小时巡检",
                  "scheduleType": "interval",
                  "intervalMinutes": 180,
                  "targetBotId": "chief",
                  "conversationId": "group:dev-1",
                  "prompt": "排查问题并闭环修复"
                }
            """.trimIndent()
            val created = http.send(
                HttpRequest.newBuilder(URI.create("${gateway.baseUrl}/v1/automations"))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(createBody))
                    .build(),
                HttpResponse.BodyHandlers.ofString(),
            )
            assertEquals(200, created.statusCode(), created.body())
            val id = Regex(""""id":"([^"]+)"""").find(created.body())!!.groupValues[1]

            val listed = http.send(
                HttpRequest.newBuilder(URI.create("${gateway.baseUrl}/v1/automations")).GET().build(),
                HttpResponse.BodyHandlers.ofString(),
            )
            assertEquals(200, listed.statusCode())
            assertTrue(listed.body().contains(id))

            val runRes = http.send(
                HttpRequest.newBuilder(URI.create("${gateway.baseUrl}/v1/automations/run"))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"id":"$id"}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(),
            )
            assertEquals(200, runRes.statusCode(), runRes.body())
            val updates = bus.pollUpdates(setOf("chief"), afterOffset = 0L, timeoutMs = 0L)
            assertEquals(1, updates.size)
            assertEquals("group:dev-1", updates[0].event.conversationId)

            val toggleRes = http.send(
                HttpRequest.newBuilder(URI.create("${gateway.baseUrl}/v1/automations/toggle"))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"id":"$id","enabled":false}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(),
            )
            assertEquals(200, toggleRes.statusCode())
            assertFalse(sched.getRule(id)!!.enabled)

            val delRes = http.send(
                HttpRequest.newBuilder(URI.create("${gateway.baseUrl}/v1/automations/delete"))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"id":"$id"}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(),
            )
            assertEquals(200, delRes.statusCode())
            assertEquals(0, sched.listRules().size)
        } finally {
            gateway.close()
            sched.close()
            dir.toFile().deleteRecursively()
        }
    }
}
