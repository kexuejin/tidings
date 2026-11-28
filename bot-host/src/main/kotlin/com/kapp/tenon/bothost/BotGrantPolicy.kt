// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

public sealed class GrantDecision {
    public data object Allowed : GrantDecision()
    public data class Denied(val reason: String) : GrantDecision()
}

/**
 * Host Sovereignty grant policy (no central server).
 *
 * By default, only the host owner's own trusted devices may trigger bots running on this
 * machine. In multi-user P2P groups, the host owner must explicitly grant a conversation
 * or specific peer node before that peer's mentions/commands are dispatched to plugins.
 */
public class BotGrantPolicy(
    initialOwnerNodeIds: Set<String> = emptySet(),
) {
    private val lock = ReentrantReadWriteLock()
    private val trustedOwnerNodes = HashSet<String>(initialOwnerNodeIds)
    private val grantedPeersByBot = HashMap<String, MutableSet<String>>()
    private val grantedConversationsByBot = HashMap<String, MutableSet<String>>()
    private val allowAllInConversation = HashSet<String>()

    public fun addTrustedOwnerNode(nodeId: String) = lock.write {
        val clean = nodeId.trim()
        require(clean.isNotEmpty()) { "owner nodeId must not be blank" }
        trustedOwnerNodes += clean
    }

    public fun removeTrustedOwnerNode(nodeId: String): Boolean = lock.write {
        trustedOwnerNodes.remove(nodeId.trim())
    }

    public fun replaceTrustedOwnerNodes(nodeIds: Collection<String>) = lock.write {
        trustedOwnerNodes.clear()
        for (raw in nodeIds) {
            val clean = raw.trim()
            if (clean.isNotEmpty()) trustedOwnerNodes += clean
        }
    }

    public fun isTrustedOwner(senderNodeId: String): Boolean = lock.read {
        senderNodeId.trim() in trustedOwnerNodes
    }

    public fun grantPeerForBot(botId: String, peerNodeId: String) = lock.write {
        grantedPeersByBot.getOrPut(botId.trim()) { HashSet() }.add(peerNodeId.trim())
    }

    public fun revokePeerForBot(botId: String, peerNodeId: String) = lock.write {
        grantedPeersByBot[botId.trim()]?.remove(peerNodeId.trim())
    }

    public fun grantConversationForBot(botId: String, conversationId: String) = lock.write {
        grantedConversationsByBot.getOrPut(botId.trim()) { HashSet() }.add(conversationId.trim())
    }

    public fun grantConversationForAllBots(conversationId: String) = lock.write {
        allowAllInConversation.add(conversationId.trim())
    }

    public fun revokeConversation(conversationId: String) = lock.write {
        val clean = conversationId.trim()
        allowAllInConversation.remove(clean)
        for (set in grantedConversationsByBot.values) {
            set.remove(clean)
        }
    }

    public fun evaluate(botId: String, conversationId: String, senderNodeId: String): GrantDecision = lock.read {
        val sender = senderNodeId.trim()
        if (sender in trustedOwnerNodes) return GrantDecision.Allowed
        if (conversationId in allowAllInConversation) return GrantDecision.Allowed
        if (grantedConversationsByBot[botId]?.contains(conversationId) == true) return GrantDecision.Allowed
        if (grantedPeersByBot[botId]?.contains(sender) == true) return GrantDecision.Allowed
        GrantDecision.Denied(
            "Sender '$sender' is not authorized by host owner to invoke bot '$botId' in '$conversationId'",
        )
    }
}
