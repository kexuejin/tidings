// M3 共享组件的双端帧（手机帧 + 桌面帧都进 componentSpecs.previews）。
package com.kapp.tenon.domain.screenshot

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.android.tools.screenshot.PreviewTest
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.GroupWorkspaceInfo
import com.kapp.tenon.core.protocol.VirtualAgentMember
import com.kapp.tenon.domain.HostDirectoryPort
import com.kapp.tenon.domain.HostDirectorySnapshotUi
import com.kapp.tenon.domain.HostDirectoryUi
import com.kapp.tenon.domain.WhitelistUi
import com.kapp.tenon.domain.model.WorkspaceUi
import com.kapp.tenon.feature.chat.AgentContextCapsule
import com.kapp.tenon.feature.chat.AgentStateBannerRow
import com.kapp.tenon.feature.chat.AgentTaskPickerSheet
import com.kapp.tenon.feature.chat.CapsuleAgentInfo
import com.kapp.tenon.feature.chat.CapsuleSelection
import com.kapp.tenon.feature.chat.CapsuleTaskOption
import com.kapp.tenon.feature.chat.CapsuleWorkspaceOption
import com.kapp.tenon.ui.a2ui.A2uiSurfaceRenderer
import com.kapp.tenon.ui.components.SetGroupAgentWorkspacesDialog
import com.kapp.tenon.ui.components.WorkspaceGroupCreateDialog
import com.kapp.tenon.ui.components.WorkspaceQrDialog
import com.kapp.tenon.ui.theme.AppTheme
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

private val DeskCardWidth = 720.dp

private fun previewA2uiBotCardEnvelopes(): JsonArray = buildJsonArray {
    add(
        buildJsonObject {
            put("version", "v0.9")
            putJsonObject("createSurface") {
                put("surfaceId", "rss-digest-preview")
                put("root", "root")
            }
        },
    )
    add(
        buildJsonObject {
            put("version", "v0.9")
            putJsonObject("updateComponents") {
                put("surfaceId", "rss-digest-preview")
                putJsonArray("components") {
                    add(
                        buildJsonObject {
                            put("id", "root")
                            put("type", "Card")
                            put("title", "RSS 每日科技简报")
                            putJsonArray("children") {
                                add("status_row")
                                add("kv_source")
                                add("progress")
                                add("actions")
                            }
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "status_row")
                            put("type", "Row")
                            putJsonArray("children") {
                                add("badge_ok")
                                add("badge_rev")
                            }
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "badge_ok")
                            put("type", "Badge")
                            put("label", "已同步")
                            put("tone", "success")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "badge_rev")
                            put("type", "Badge")
                            put("label", "rev 2")
                            put("tone", "muted")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "kv_source")
                            put("type", "KeyValue")
                            put("label", "订阅来源")
                            put("value", "Hacker News · Kotlin Blog")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "progress")
                            put("type", "Progress")
                            put("label", "摘要抓取 14 / 18")
                            put("value", 0.78)
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "actions")
                            put("type", "Row")
                            putJsonArray("children") {
                                add("btn_publish")
                                add("btn_snooze")
                            }
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "btn_publish")
                            put("type", "Button")
                            put("label", "推送到群")
                            put("actionId", "publish")
                            put("tone", "primary")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("id", "btn_snooze")
                            put("type", "Button")
                            put("label", "稍后提醒")
                            put("actionId", "snooze")
                            put("tone", "default")
                        },
                    )
                }
            }
        },
    )
}

private fun previewCapsuleAgent() = CapsuleAgentInfo(
    agentToken = "@dev-lead",
    agentName = "dev-lead",
    agentId = "dev-lead",
    hostNodeId = "preview-host",
    workspaces = listOf(
        CapsuleWorkspaceOption("teahouse-mobile", "Teahouse Mobile"),
        CapsuleWorkspaceOption("teahouse-backend", "Teahouse Backend"),
    ),
    defaultWsId = "teahouse-mobile",
)

private fun previewPanelAgents() = listOf(
    VirtualAgentMember(
        agentId = "dev-lead",
        hostNodeId = "preview-host-self",
        name = "dev-lead",
        allowedWorkspaces = listOf(
            GroupWorkspaceInfo(wsId = "ws-a", title = "Teahouse Mobile"),
            GroupWorkspaceInfo(wsId = "ws-b", title = "Teahouse Backend"),
        ),
        defaultWsId = "ws-a",
    ),
    VirtualAgentMember(
        agentId = "remote",
        hostNodeId = "preview-host-foreign",
        name = "remote-agent",
        defaultWsId = "ws-z",
    ),
)

private fun previewPanelWorkspaces() = listOf(
    WorkspaceUi(
        peerId = "preview-host-self",
        agentKey = "dev-lead",
        agentId = "dev-lead",
        wsId = "ws-a",
        wsTitle = "Teahouse Mobile",
        wsPath = "/srv/teahouse-mobile",
        agentKind = "DSH",
        online = true,
        sessionCount = 2,
        at = 0L,
    ),
    WorkspaceUi(
        peerId = "preview-host-self",
        agentKey = "dev-lead",
        agentId = "dev-lead",
        wsId = "ws-b",
        wsTitle = "Teahouse Backend",
        wsPath = "/srv/teahouse-backend",
        agentKind = "DSH",
        online = true,
        sessionCount = 0,
        at = 0L,
    ),
)

// ── 动态 A2UI Bot 卡片：手机帧 / 桌面帧 ──────────────────────────────────

@PreviewTest
@Preview(name = "a2ui-bot-card-phone", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun A2uiBotCardPhonePreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
            Box(Modifier.padding(12.dp)) {
                A2uiSurfaceRenderer(
                    envelopes = previewA2uiBotCardEnvelopes(),
                    fallbackText = "RSS 每日科技简报",
                    onAction = {},
                )
            }
        }
    }
}

@PreviewTest
@Preview(name = "desk-a2ui-bot-card", widthDp = 1280, heightDp = 800, showBackground = true, locale = "zh-rCN")
@Composable
private fun A2uiBotCardDeskPreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
            Box(Modifier.padding(16.dp)) {
                A2uiSurfaceRenderer(
                    envelopes = previewA2uiBotCardEnvelopes(),
                    fallbackText = "RSS 每日科技简报",
                    onAction = {},
                    modifier = Modifier.width(DeskCardWidth),
                )
            }
        }
    }
}

@PreviewTest
@Preview(name = "v2-banner-p18-plugin-offline", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun V2StateBannerPhonePreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AgentStateBannerRow(state = "accept", text = "插件已接单，正在处理请求")
                AgentStateBannerRow(state = "blocked", text = "缺少外部授权，暂未执行", onRequestGrant = {})
                AgentStateBannerRow(state = "completed", text = "任务已完成并同步结果")
                AgentStateBannerRow(state = "failed", text = "插件进程未启动，请在桌面端启用后重试", onRequestGrant = {})
            }
        }
    }
}

@PreviewTest
@Preview(name = "desk-v2-banner-p18-plugin-offline", widthDp = 1280, heightDp = 800, showBackground = true, locale = "zh-rCN")
@Composable
private fun V2StateBannerDeskPreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            Column(
                modifier = Modifier.padding(16.dp).width(DeskCardWidth),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AgentStateBannerRow(state = "accept", text = "插件已接单，正在处理请求")
                AgentStateBannerRow(state = "blocked", text = "缺少外部授权，暂未执行", onRequestGrant = {})
                AgentStateBannerRow(state = "completed", text = "任务已完成并同步结果")
                AgentStateBannerRow(state = "failed", text = "插件进程未启动，请在桌面端启用后重试", onRequestGrant = {})
            }
        }
    }
}

// ── 上下文唤起胶囊：手机帧 / 桌面帧 ──────────────────────────────────────

@PreviewTest
@Preview(name = "m3-context-capsule", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun ContextCapsulePhonePreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            Box(Modifier.padding(12.dp)) {
                AgentContextCapsule(
                    agent = previewCapsuleAgent(),
                    selection = CapsuleSelection("dev-lead", "teahouse-mobile", null, null),
                    onExpand = {},
                    onDismiss = {},
                )
            }
        }
    }
}

@PreviewTest
@Preview(name = "desk-m3-context-capsule", widthDp = 1280, heightDp = 800, showBackground = true, locale = "zh-rCN")
@Composable
private fun ContextCapsuleDeskPreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            Box(Modifier.padding(16.dp)) {
                AgentContextCapsule(
                    agent = previewCapsuleAgent(),
                    selection = CapsuleSelection("dev-lead", "teahouse-mobile", "sess-9", "修跨网重连"),
                    onExpand = {},
                    onDismiss = {},
                    modifier = Modifier.width(720.dp),
                )
            }
        }
    }
}

/** 目标选择 Bottom Sheet：按授权工作区分组、最近任务、发起新任务。 */
@PreviewTest
@Preview(name = "m3-capsule-picker", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun CapsulePickerPhonePreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            AgentTaskPickerSheet(
                agent = previewCapsuleAgent(),
                selection = CapsuleSelection("dev-lead", "teahouse-mobile", null, null),
                recentTasks = listOf(
                    CapsuleTaskOption("sess-9", "修跨网重连", "teahouse-mobile"),
                    CapsuleTaskOption("sess-7", "协议白名单对齐", "teahouse-mobile"),
                    CapsuleTaskOption("sess-4", "桌面托盘常驻", "teahouse-backend"),
                ),
                onPick = {},
                onDismiss = {},
            )
        }
    }
}

// ── 授权面板：手机帧 / 桌面帧（宿主可编辑 + 非宿主只读）─────────────────

@PreviewTest
@Preview(name = "m3-group-auth", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun GroupAuthPhonePreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            SetGroupAgentWorkspacesDialog(
                group = previewPanelGroup(),
                selfNodeId = "preview-host-self",
                localWorkspaces = previewPanelWorkspaces(),
                hostDirectoryPort = PreviewDirectoryPort(),
                declaredDirectoryTitle = null,
                onStation = { _, _ -> },
                onReparse = {},
                onRemove = {},
                onSetDirectory = {},
                onDismiss = {},
            )
        }
    }
}

@PreviewTest
@Preview(name = "desk-m3-group-auth", widthDp = 1280, heightDp = 800, showBackground = true, locale = "zh-rCN")
@Composable
private fun GroupAuthDeskPreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            SetGroupAgentWorkspacesDialog(
                group = previewPanelGroup(),
                selfNodeId = "preview-host-self",
                localWorkspaces = previewPanelWorkspaces(),
                hostDirectoryPort = PreviewDirectoryPort(),
                declaredDirectoryTitle = null,
                onStation = { _, _ -> },
                onReparse = {},
                onRemove = {},
                onSetDirectory = {},
                onDismiss = {},
            )
        }
    }
}

/** 非宿主只读帧：无动作按钮，顶部目录行只显示声明投影（路径不上屏）。 */
@PreviewTest
@Preview(name = "m3-group-auth-readonly", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun GroupAuthReadonlyPhonePreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            SetGroupAgentWorkspacesDialog(
                group = previewPanelGroup(),
                selfNodeId = "preview-host-foreign",
                localWorkspaces = emptyList(),
                hostDirectoryPort = null,
                declaredDirectoryTitle = "Teahouse Mobile",
                onStation = null,
                onReparse = null,
                onRemove = null,
                onSetDirectory = null,
                onDismiss = {},
            )
        }
    }
}

/** `m-createws`：关联工作区建群（手机档）。 */
@PreviewTest
@Preview(name = "m3-workspace-group-create", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun WorkspaceGroupCreatePhonePreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            WorkspaceGroupCreateDialog(
                workspaces = previewPanelWorkspaces(),
                onDismiss = {},
                onOpenChat = {},
                onShowQr = {},
                onQuickCreate = { _, _ -> },
                onCreateNew = { _, _, _ -> },
                allowNewDirectory = false,
            )
        }
    }
}

/** `d-createws`：关联工作区建群（桌面档）。 */
@PreviewTest
@Preview(name = "desk-m3-workspace-group-create", widthDp = 1280, heightDp = 800, showBackground = true, locale = "zh-rCN")
@Composable
private fun WorkspaceGroupCreateDeskPreview() {
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            WorkspaceGroupCreateDialog(
                workspaces = previewPanelWorkspaces(),
                onDismiss = {},
                onOpenChat = {},
                onShowQr = {},
                onQuickCreate = { _, _ -> },
                onCreateNew = { _, _, _ -> },
                allowNewDirectory = true,
            )
        }
    }
}

/** `d-grantqr`：工作区直通码（桌面档）。 */
@PreviewTest
@Preview(name = "desk-m3-workspace-qr", widthDp = 1280, heightDp = 800, showBackground = true, locale = "zh-rCN")
@Composable
private fun WorkspaceQrDeskPreview() {
    val ws = previewPanelWorkspaces().first()
    AppTheme(darkTheme = false) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            WorkspaceQrDialog(
                wsTitle = ws.wsTitle ?: ws.wsId,
                wsId = ws.wsId,
                wsPath = ws.wsPath,
                host = "192.168.1.10",
                port = 49213,
                onDismiss = {},
                tlsPin = "PREVIEW-TLS-PIN-43-BYTES-ABCD1234567890ABCDEF",
                nick = "预览主机",
            )
        }
    }
}

private fun previewPanelGroup() = GroupMeta(
    groupId = "preview-group",
    name = "协同群",
    members = listOf("preview-host-self"),
    rev = 1,
    updatedBy = "preview-host-self",
    updatedTs = 0L,
    virtualAgents = previewPanelAgents(),
)

private class PreviewDirectoryPort : HostDirectoryPort {
    private val snap = HostDirectorySnapshotUi(
        directories = listOf(
            HostDirectoryUi(dirId = "dir-a", path = "/srv/teahouse-mobile", displayName = "Teahouse Mobile", gitRemote = null),
        ),
        groupPointers = mapOf("preview-group" to "dir-a"),
        whitelist = listOf(WhitelistUi(dirId = "dir-a", readOnly = false)),
    )

    override fun snapshot(): HostDirectorySnapshotUi = snap
    override fun register(path: String, displayName: String?): HostDirectoryUi? = null
    override fun setGroupPointer(groupId: String, dirId: String?): Boolean = false
    override fun setWhitelist(dirId: String, readOnly: Boolean, allowed: Boolean): Boolean = false
}
