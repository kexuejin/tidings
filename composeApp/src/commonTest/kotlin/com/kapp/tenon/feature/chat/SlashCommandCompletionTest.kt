// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.declarationFor
import com.kapp.tenon.domain.model.BotCommandUi
import com.kapp.tenon.domain.model.RegisteredBotUi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class SlashCommandCompletionTest {

    private val chief = RegisteredBotUi(
        botId = "chief",
        senderId = "bot:host-a:chief",
        hostNodeId = "host-a",
        displayName = "Chief",
        pluginId = "team-bot",
        online = true,
        commands = listOf(
            BotCommandUi("bots", "List team roles"),
            BotCommandUi("status", "Show running jobs"),
            BotCommandUi("stop", "Cancel active jobs"),
        ),
    )

    private val rss = RegisteredBotUi(
        botId = "rss",
        senderId = "bot:host-a:rss",
        hostNodeId = "host-a",
        displayName = "RSS",
        pluginId = "rss-bot",
        online = true,
        commands = listOf(
            BotCommandUi("feeds", "List feeds"),
            BotCommandUi("latest", "Fetch latest entries"),
        ),
    )

    @Test
    fun slashQueryAtStartMatchesOnlyUnspacedLeadingSlash() {
        assertEquals("", slashQueryAtStart("/"))
        assertEquals("st", slashQueryAtStart("/st"))
        assertNull(slashQueryAtStart(""))
        assertNull(slashQueryAtStart("hello /bots"))
        assertNull(slashQueryAtStart("/use /tmp/repo"))
        assertNull(slashQueryAtStart("/bots\nmore"))
    }

    @Test
    fun directBotDmShowsOnlyTargetBotCommands() {
        val items = slashCommandsForConversation(
            convId = "bot:host-a:rss",
            group = null,
            registeredBots = listOf(chief, rss),
        )
        assertEquals(listOf("feeds", "latest"), items.map { it.command })
    }

    @Test
    fun groupChatShowsCommandsOnlyForSeatedBots() {
        val group = GroupMeta.create(
            groupId = "g-1",
            name = "Dev",
            members = listOf("phone-1"),
            selfId = "host-a",
            updatedTs = 1L,
        ).copy(
            virtualAgents = listOf(
                declarationFor(
                    agentId = "chief",
                    hostNodeId = "host-a",
                    name = "Chief",
                    defaultWsId = null,
                    previous = null,
                ),
            ),
        )
        val items = slashCommandsForConversation(
            convId = "group:g-1",
            group = group,
            registeredBots = listOf(chief, rss),
        )
        assertEquals(listOf("bots", "status", "stop"), items.map { it.command })

        val filtered = filterSlashCommands(items, "st")
        assertEquals(listOf("status", "stop", "bots"), filtered.map { it.command })

        val exactPrefix = filterSlashCommands(items, "sto")
        assertEquals(listOf("stop"), exactPrefix.map { it.command })
    }
}
