// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.a2ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kapp.tenon.core.fs.readFileBytes
import com.kapp.tenon.feature.chat.MarkdownMessage
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.a2ui_avatar_clear_image
import com.kapp.tenon.generated.resources.a2ui_avatar_custom_path_label
import com.kapp.tenon.generated.resources.a2ui_avatar_less
import com.kapp.tenon.generated.resources.a2ui_avatar_more
import com.kapp.tenon.generated.resources.a2ui_cancel_label
import com.kapp.tenon.generated.resources.a2ui_confirm_label
import com.kapp.tenon.generated.resources.a2ui_fallback_badge
import com.kapp.tenon.generated.resources.a2ui_unknown_component
import com.kapp.tenon.generated.resources.ic_chevd
import com.kapp.tenon.generated.resources.ic_external
import com.kapp.tenon.platform.decodeImageBytes
import com.kapp.tenon.platform.fetchRemoteImageBytes
import com.kapp.tenon.ui.components.AppButton
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppButtonTone
import com.kapp.tenon.ui.components.AppOutlinedButton
import com.kapp.tenon.ui.components.AppSwitch
import com.kapp.tenon.ui.components.AvatarPalette
import com.kapp.tenon.ui.components.PeerAvatar
import com.kapp.tenon.ui.components.PressableSurface
import com.kapp.tenon.ui.theme.ComponentSizes
import com.kapp.tenon.ui.theme.IconSizes
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.LocalCardShape
import com.kapp.tenon.ui.theme.RelayElevations
import com.kapp.tenon.ui.theme.ShapeRoles
import com.kapp.tenon.ui.theme.accents
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/**
 * Unified native Compose Multiplatform renderer for A2UI v0.9 surfaces (Desktop / Android / iOS).
 *
 * Serves both in-chat Message Surfaces (progress cards, approvals, summaries) and standalone
 * Plugin Page Surfaces (boards, settings forms) using only Tenon design-system tokens.
 * Invalid or oversized surfaces never render blank: they fail visibly with [fallbackText].
 */
@Composable
public fun A2uiSurfaceRenderer(
    envelopes: JsonArray,
    fallbackText: String,
    modifier: Modifier = Modifier,
    optimisticLockOnAction: Boolean = false,
    onAction: (A2uiActionEvent) -> Unit = {},
) {
    val parsed = remember(envelopes) { A2uiDocumentParser.parse(envelopes) }
    A2uiParsedSurfaceRenderer(
        result = parsed,
        fallbackText = fallbackText,
        modifier = modifier,
        optimisticLockOnAction = optimisticLockOnAction,
        onAction = onAction,
    )
}

@Composable
public fun A2uiSurfaceRenderer(
    rawJson: String,
    fallbackText: String,
    modifier: Modifier = Modifier,
    optimisticLockOnAction: Boolean = false,
    onAction: (A2uiActionEvent) -> Unit = {},
) {
    val parsed = remember(rawJson) { A2uiDocumentParser.parseRaw(rawJson) }
    A2uiParsedSurfaceRenderer(
        result = parsed,
        fallbackText = fallbackText,
        modifier = modifier,
        optimisticLockOnAction = optimisticLockOnAction,
        onAction = onAction,
    )
}

@Composable
public fun A2uiParsedSurfaceRenderer(
    result: A2uiParseResult,
    fallbackText: String,
    modifier: Modifier = Modifier,
    optimisticLockOnAction: Boolean = false,
    onAction: (A2uiActionEvent) -> Unit = {},
) {
    when (result) {
        is A2uiParseResult.Invalid -> A2uiFallbackCard(
            fallbackText = fallbackText,
            reasonCode = result.reasonCode,
            modifier = modifier,
        )
        is A2uiParseResult.Valid -> A2uiValidSurface(
            document = result.document,
            modifier = modifier,
            optimisticLockOnAction = optimisticLockOnAction,
            onAction = onAction,
        )
    }
}

@Composable
private fun A2uiFallbackCard(
    fallbackText: String,
    reasonCode: String,
    modifier: Modifier = Modifier,
) {
    val spacing = LocalAppSpacing.current
    val cardShape = LocalCardShape.current
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = cardShape,
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = RelayElevations.Card,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(spacing.md),
            verticalArrangement = Arrangement.spacedBy(spacing.xs),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.secondaryContainer,
                ) {
                    Text(
                        text = stringResource(Res.string.a2ui_fallback_badge),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                        modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xxs),
                    )
                }
                Text(
                    text = reasonCode,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (fallbackText.isNotBlank()) {
                Text(
                    text = fallbackText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

@Composable
private fun A2uiValidSurface(
    document: A2uiSurfaceDocument,
    modifier: Modifier = Modifier,
    optimisticLockOnAction: Boolean = false,
    onAction: (A2uiActionEvent) -> Unit,
) {
    val liveData = remember(document.surfaceId, document.dataModel) {
        mutableStateMapOf<String, JsonElement>().apply {
            putAll(document.dataModel)
        }
    }
    var pendingActions by remember(document) { mutableStateOf(emptySet<String>()) }

    fun emitAction(actionId: String) {
        if (optimisticLockOnAction) {
            if (actionId in pendingActions) return
            pendingActions = pendingActions + actionId
        }
        onAction(
            A2uiActionEvent(
                surfaceId = document.surfaceId,
                actionId = actionId,
                dataModel = JsonObject(liveData.toMap()),
            ),
        )
    }

    Column(modifier = modifier.fillMaxWidth()) {
        RenderNode(
            nodeId = document.rootId,
            document = document,
            liveData = liveData,
            pendingActions = pendingActions,
            onDataChange = { path, value -> liveData[path.trim().trim('/')] = value },
            onEmitAction = ::emitAction,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RenderNode(
    nodeId: String,
    document: A2uiSurfaceDocument,
    liveData: Map<String, JsonElement>,
    pendingActions: Set<String>,
    onDataChange: (String, JsonElement) -> Unit,
    onEmitAction: (String) -> Unit,
) {
    val node = document.components[nodeId] ?: return
    val spacing = LocalAppSpacing.current

    when (node) {
        is A2uiNode.Column -> {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.md),
            ) {
                for (childId in node.children) {
                    RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                }
            }
        }

        is A2uiNode.Row -> {
            val firstChild = node.children.getOrNull(0)?.let { document.components[it] }
            val secondChild = node.children.getOrNull(1)?.let { document.components[it] }
            val isInlineFieldAction = node.children.size == 2 &&
                (firstChild is A2uiNode.TextInput || firstChild is A2uiNode.Select) &&
                (secondChild is A2uiNode.Button || secondChild is A2uiNode.ConfirmAction)

            if (isInlineFieldAction) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    Box(modifier = Modifier.weight(1f)) {
                        RenderNode(node.children[0], document, liveData, pendingActions, onDataChange, onEmitAction)
                    }
                    RenderNode(node.children[1], document, liveData, pendingActions, onDataChange, onEmitAction)
                }
            } else if (node.align?.trim()?.lowercase() in setOf("between", "space-between")) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (childId in node.children) {
                        RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                    }
                }
            } else {
                val alignKey = node.align?.trim()?.lowercase()
                val alignment = when (alignKey) {
                    "end", "right" -> Arrangement.spacedBy(spacing.sm, Alignment.End)
                    "center" -> Arrangement.spacedBy(spacing.sm, Alignment.CenterHorizontally)
                    else -> Arrangement.spacedBy(spacing.sm)
                }
                val needsFullWidth = alignKey in setOf("end", "right", "center")
                FlowRow(
                    modifier = if (needsFullWidth) Modifier.fillMaxWidth() else Modifier,
                    horizontalArrangement = alignment,
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    for (childId in node.children) {
                        RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                    }
                }
            }
        }

        is A2uiNode.Grid -> {
            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val twoColMin = ComponentSizes.EmptyGlyphCircle * 8
                val threeColMin = ComponentSizes.EmptyGlyphCircle * 10
                val fourColMin = ComponentSizes.EmptyGlyphCircle * 14
                val effectiveCols = when {
                    node.columns <= 1 || maxWidth < twoColMin -> 1
                    node.columns == 2 -> 2
                    node.columns == 3 -> if (maxWidth >= threeColMin) 3 else 2
                    else -> when {
                        maxWidth >= fourColMin -> 4
                        maxWidth >= twoColMin -> 2
                        else -> 1
                    }
                }
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(spacing.md),
                ) {
                    if (effectiveCols <= 1) {
                        for (childId in node.children) {
                            RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                        }
                    } else {
                        for (rowItems in node.children.chunked(effectiveCols)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(spacing.md),
                                verticalAlignment = Alignment.Top,
                            ) {
                                for (childId in rowItems) {
                                    Box(modifier = Modifier.weight(1f)) {
                                        RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                                    }
                                }
                                repeat(effectiveCols - rowItems.size) {
                                    Box(modifier = Modifier.weight(1f))
                                }
                            }
                        }
                    }
                }
            }
        }

        is A2uiNode.Card -> {
            val cardShape = LocalCardShape.current
            val (cardBg, cardBorder, cardTitleColor) = when (node.tone) {
                A2uiTone.MUTED -> Triple(
                    MaterialTheme.colorScheme.surfaceContainerLow,
                    MaterialTheme.colorScheme.outlineVariant,
                    MaterialTheme.colorScheme.onSurfaceVariant,
                )
                A2uiTone.PRIMARY, A2uiTone.SUCCESS -> Triple(
                    MaterialTheme.colorScheme.surfaceContainerLowest,
                    MaterialTheme.colorScheme.primary.copy(alpha = 0.52f),
                    MaterialTheme.colorScheme.onSurface,
                )
                A2uiTone.WARNING -> Triple(
                    MaterialTheme.colorScheme.surface,
                    MaterialTheme.colorScheme.onSecondaryContainer.copy(alpha = 0.45f),
                    MaterialTheme.colorScheme.onSurface,
                )
                A2uiTone.DANGER -> Triple(
                    MaterialTheme.colorScheme.surface,
                    MaterialTheme.colorScheme.error.copy(alpha = 0.6f),
                    MaterialTheme.colorScheme.error,
                )
                A2uiTone.DEFAULT -> Triple(
                    MaterialTheme.colorScheme.surface,
                    MaterialTheme.colorScheme.outlineVariant,
                    MaterialTheme.colorScheme.onSurface,
                )
            }
            val clickAction = node.actionId?.takeIf { it.isNotBlank() }
            val isModal = node.maxWidth.equals("modal", ignoreCase = true)
            Box(
                modifier = Modifier.fillMaxWidth(),
                contentAlignment = if (isModal) Alignment.TopCenter else Alignment.TopStart,
            ) {
            Surface(
                modifier = Modifier
                    .then(
                        if (isModal) {
                            Modifier.widthIn(max = ComponentSizes.EmptyGlyphCircle * 10).fillMaxWidth()
                        } else {
                            Modifier.fillMaxWidth()
                        },
                    )
                    .then(
                        if (clickAction != null) {
                            Modifier.clickable { onEmitAction(clickAction) }
                        } else {
                            Modifier
                        },
                    ),
                shape = cardShape,
                color = cardBg,
                shadowElevation = if (node.tone == A2uiTone.MUTED || node.compact) RelayElevations.Card * 0f else RelayElevations.Card,
                border = BorderStroke(1.dp, cardBorder),
            ) {
                Column(
                    modifier = Modifier.padding(
                        horizontal = if (node.compact) spacing.md else spacing.lg,
                        vertical = if (node.compact) spacing.sm else spacing.md,
                    ),
                    verticalArrangement = Arrangement.spacedBy(if (node.compact) spacing.xs else spacing.sm),
                ) {
                    val cardBadgeText = node.badge?.let { A2uiDocumentParser.resolveString(it, liveData) }
                        ?.takeIf { it.isNotBlank() }
                    val cardAvatarImageSrc = node.avatarImage?.let { A2uiDocumentParser.resolveString(it, liveData) }
                        ?.trim()?.takeIf { it.isNotBlank() }
                    val hasCardAvatar = node.avatar != null || cardAvatarImageSrc != null
                    if (hasCardAvatar || !node.title.isNullOrBlank() || cardBadgeText != null) {
                        val avatarBytes by produceState<ByteArray?>(initialValue = null, key1 = cardAvatarImageSrc) {
                            value = loadA2uiAvatarBytes(cardAvatarImageSrc)
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (hasCardAvatar) {
                                PeerAvatar(
                                    name = node.title.orEmpty().ifBlank { "Bot" },
                                    isAgent = true,
                                    size = ComponentSizes.MessageAvatarPhone,
                                    avatar = node.avatar,
                                    avatarBytes = avatarBytes,
                                    shape = ShapeRoles.Avatar,
                                )
                            }
                            if (!node.title.isNullOrBlank()) {
                                Text(
                                    text = node.title,
                                    style = if (node.compact) MaterialTheme.typography.titleSmall else MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = cardTitleColor,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            if (cardBadgeText != null) {
                                val (bBg, bFg) = toneBadgeColors(node.badgeTone)
                                Surface(
                                    shape = CircleShape,
                                    color = bBg,
                                ) {
                                    Text(
                                        text = cardBadgeText,
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.Medium,
                                        color = bFg,
                                        modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xxs),
                                    )
                                }
                            }
                        }
                    }
                    for (childId in node.children) {
                        RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                    }
                }
            }
            }
        }

        is A2uiNode.ListContainer -> {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                for (childId in node.children) {
                    RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                }
            }
        }

        is A2uiNode.Tabs -> {
            if (node.tabs.isEmpty()) return
            var selectedIndex by remember(node.id) { mutableIntStateOf(0) }
            val clamped = selectedIndex.coerceIn(0, node.tabs.lastIndex)
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.sm),
            ) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    node.tabs.forEachIndexed { idx, tab ->
                        val selected = idx == clamped
                        PressableSurface(
                            onClick = { selectedIndex = idx },
                            shape = MaterialTheme.shapes.small,
                            color = if (selected) {
                                MaterialTheme.colorScheme.primaryContainer
                            } else {
                                MaterialTheme.colorScheme.surfaceVariant
                            },
                        ) {
                            Text(
                                text = tab.label,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                color = if (selected) {
                                    MaterialTheme.colorScheme.onPrimaryContainer
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant
                                },
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.xs),
                            )
                        }
                    }
                }
                RenderNode(node.tabs[clamped].childId, document, liveData, pendingActions, onDataChange, onEmitAction)
            }
        }

        is A2uiNode.Collapsible -> {
            var expanded by remember(node.id) { mutableStateOf(node.defaultExpanded) }
            val title = A2uiDocumentParser.resolveString(node.title, liveData)
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.background,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { expanded = !expanded }
                            .padding(horizontal = spacing.md10, vertical = spacing.sm),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = title,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(
                            painter = painterResource(Res.drawable.ic_chevd),
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier
                                .size(IconSizes.Inline)
                                .graphicsLayer { rotationZ = if (expanded) 180f else 0f },
                        )
                    }
                    if (expanded && node.children.isNotEmpty()) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = spacing.md10, vertical = spacing.sm),
                            verticalArrangement = Arrangement.spacedBy(spacing.xs),
                        ) {
                            for (childId in node.children) {
                                RenderNode(childId, document, liveData, pendingActions, onDataChange, onEmitAction)
                            }
                        }
                    }
                }
            }
        }

        is A2uiNode.Divider -> {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }

        is A2uiNode.Text -> {
            val resolved = A2uiDocumentParser.resolveString(node.text, liveData)
            val textStyle = when (node.style) {
                A2uiTextStyle.HEADLINE -> MaterialTheme.typography.titleLarge
                A2uiTextStyle.TITLE -> MaterialTheme.typography.titleSmall
                A2uiTextStyle.BODY -> MaterialTheme.typography.bodyMedium
                A2uiTextStyle.CAPTION -> MaterialTheme.typography.bodySmall
            }
            Text(
                text = resolved,
                style = textStyle,
                color = toneTextColor(node.tone),
            )
        }

        is A2uiNode.Markdown -> {
            val resolved = A2uiDocumentParser.resolveString(node.text, liveData)
            if (resolved.isNotBlank()) {
                CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
                    MarkdownMessage(text = resolved, modifier = Modifier.fillMaxWidth())
                }
            }
        }

        is A2uiNode.Callout -> {
            val title = node.title?.let { A2uiDocumentParser.resolveString(it, liveData) }
            val body = A2uiDocumentParser.resolveString(node.text, liveData)
            if (node.tone == A2uiTone.MUTED) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = spacing.md, vertical = spacing.sm),
                        verticalArrangement = Arrangement.spacedBy(spacing.xs),
                    ) {
                        if (!title.isNullOrBlank()) {
                            Text(
                                text = title,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                        if (body.isNotBlank()) {
                            Text(
                                text = body,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            } else {
                val (container, contentColor) = toneBadgeColors(node.tone)
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.small,
                    color = container,
                    contentColor = contentColor,
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().height(IntrinsicSize.Min),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxHeight()
                                .width(spacing.oxs3)
                                .background(contentColor),
                        )
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .padding(horizontal = spacing.md, vertical = spacing.sm),
                            verticalArrangement = Arrangement.spacedBy(spacing.xxs),
                        ) {
                            if (!title.isNullOrBlank()) {
                                Text(
                                    text = title,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = contentColor,
                                )
                            }
                            if (body.isNotBlank()) {
                                Text(
                                    text = body,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = contentColor,
                                )
                            }
                        }
                    }
                }
            }
        }

        is A2uiNode.Badge -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val (container, content) = toneBadgeColors(node.tone)
            Surface(
                shape = CircleShape,
                color = container,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = content,
                    modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xxs),
                )
            }
        }

        is A2uiNode.Progress -> {
            val fraction = A2uiDocumentParser.resolveProgress(node.value, liveData)
            val label = node.label?.let { A2uiDocumentParser.resolveString(it, liveData) }
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                if (!label.isNullOrBlank()) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (fraction != null) {
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        modifier = Modifier.fillMaxWidth().height(spacing.sm6),
                    ) {
                        Box(modifier = Modifier.fillMaxWidth()) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(fraction.coerceIn(0f, 1f))
                                    .height(spacing.sm6)
                                    .background(
                                        Brush.horizontalGradient(
                                            listOf(
                                                MaterialTheme.colorScheme.primary,
                                                MaterialTheme.accents.accentGradientEnd,
                                            ),
                                        ),
                                    ),
                            )
                        }
                    }
                } else {
                    LinearProgressIndicator(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(spacing.sm6)
                            .clip(CircleShape),
                        trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                    )
                }
            }
        }

        is A2uiNode.KeyValue -> {
            val k = A2uiDocumentParser.resolveString(node.label, liveData)
            val v = A2uiDocumentParser.resolveString(node.value, liveData)
            if (v.length > 24) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(spacing.xxs),
                ) {
                    Text(
                        text = k,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = v,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = k,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = v,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }

        is A2uiNode.CodeBlock -> {
            val code = A2uiDocumentParser.resolveString(node.code, liveData)
            val isDiff = node.language.equals("diff", ignoreCase = true) ||
                node.language.equals("patch", ignoreCase = true)
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
            ) {
                Column(
                    modifier = Modifier.padding(spacing.sm),
                    verticalArrangement = Arrangement.spacedBy(spacing.xxs),
                ) {
                    if (!node.language.isNullOrBlank()) {
                        Text(
                            text = node.language,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (isDiff) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                        ) {
                            for (line in code.lines()) {
                                val (lineBg, lineFg, weight) = when {
                                    line.startsWith("@@") -> Triple(
                                        Color.Transparent,
                                        MaterialTheme.colorScheme.primary,
                                        FontWeight.SemiBold,
                                    )
                                    line.startsWith("+") && !line.startsWith("+++") -> Triple(
                                        MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f),
                                        MaterialTheme.colorScheme.onPrimaryContainer,
                                        FontWeight.Normal,
                                    )
                                    line.startsWith("-") && !line.startsWith("---") -> Triple(
                                        MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f),
                                        MaterialTheme.colorScheme.onErrorContainer,
                                        FontWeight.Normal,
                                    )
                                    else -> Triple(
                                        Color.Transparent,
                                        MaterialTheme.colorScheme.onSurface,
                                        FontWeight.Normal,
                                    )
                                }
                                Text(
                                    text = line.ifEmpty { " " },
                                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                    fontWeight = weight,
                                    color = lineFg,
                                    softWrap = false,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(lineBg)
                                        .padding(horizontal = spacing.xs),
                                )
                            }
                        }
                    } else {
                        Text(
                            text = code,
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            color = MaterialTheme.colorScheme.onSurface,
                            softWrap = false,
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                        )
                    }
                }
            }
        }

        is A2uiNode.FileRef -> {
            val path = A2uiDocumentParser.resolveString(node.path, liveData)
            val display = if (node.line != null) "$path:${node.line}" else path
            Surface(
                shape = MaterialTheme.shapes.extraSmall,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
            ) {
                Text(
                    text = display,
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xs),
                )
            }
        }

        is A2uiNode.Link -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val url = A2uiDocumentParser.resolveString(node.url, liveData).trim()
            val subtitle = node.subtitle?.let { A2uiDocumentParser.resolveString(it, liveData) }
                ?.takeIf { it.isNotBlank() }
            val safe = A2uiDocumentParser.isSafeExternalUrl(url)
            val uriHandler = LocalUriHandler.current
            val hostPreview = if (safe) {
                url.substringAfter("://").substringBefore('/')
            } else {
                null
            }
            val subText = subtitle ?: hostPreview
            PressableSurface(
                onClick = {
                    if (safe) {
                        runCatching { uriHandler.openUri(url) }
                    }
                },
                enabled = safe,
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.background,
                modifier = Modifier
                    .fillMaxWidth()
                    .border(BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), MaterialTheme.shapes.small),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = spacing.md10, vertical = spacing.sm),
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(spacing.xxs),
                    ) {
                        Text(
                            text = label.ifBlank { url },
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                            color = if (safe) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (!subText.isNullOrBlank()) {
                            Text(
                                text = subText,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    if (safe) {
                        Icon(
                            painter = painterResource(Res.drawable.ic_external),
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(IconSizes.Inline),
                        )
                    }
                }
            }
        }

        is A2uiNode.Image -> {
            val src = A2uiDocumentParser.resolveString(node.src, liveData).trim()
            val alt = node.alt?.let { A2uiDocumentParser.resolveString(it, liveData) }.orEmpty()
            val caption = node.caption?.let { A2uiDocumentParser.resolveString(it, liveData) }.orEmpty()
            val bitmap by produceState<ImageBitmap?>(initialValue = null, key1 = src) {
                value = when {
                    src.startsWith("data:image/", ignoreCase = true) ->
                        A2uiDocumentParser.decodeDataImageUri(src)?.let { decodeImageBytes(it) }
                    A2uiDocumentParser.isSafeExternalUrl(src) ->
                        fetchRemoteImageBytes(src)?.let { decodeImageBytes(it) }
                    src.startsWith("/") ->
                        readFileBytes(src)?.let { decodeImageBytes(it) }
                    else -> null
                }
            }
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                val decoded = bitmap
                if (decoded != null) {
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Image(
                            bitmap = decoded,
                            contentDescription = alt.ifBlank { caption.ifBlank { null } },
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(max = ComponentSizes.MessageAvatarPhone * 7),
                        )
                    }
                } else {
                    val fallbackLabel = alt.ifBlank { caption }
                    if (fallbackLabel.isNotBlank()) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = MaterialTheme.colorScheme.surfaceContainerHigh,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = fallbackLabel,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.sm),
                            )
                        }
                    }
                }
                if (decoded != null && caption.isNotBlank()) {
                    Text(
                        text = caption,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        is A2uiNode.Button -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val enabled = !A2uiDocumentParser.resolveBooleanElement(node.disabled, liveData) &&
                node.actionId !in pendingActions
            when (node.tone) {
                A2uiTone.MUTED, A2uiTone.DEFAULT -> AppOutlinedButton(
                    text = label,
                    onClick = { onEmitAction(node.actionId) },
                    enabled = enabled,
                    size = AppButtonSize.Small,
                )
                A2uiTone.DANGER -> AppOutlinedButton(
                    text = label,
                    onClick = { onEmitAction(node.actionId) },
                    enabled = enabled,
                    size = AppButtonSize.Small,
                    tone = AppButtonTone.Danger,
                )
                else -> AppButton(
                    text = label,
                    onClick = { onEmitAction(node.actionId) },
                    enabled = enabled,
                    size = AppButtonSize.Small,
                    tone = AppButtonTone.Primary,
                )
            }
        }

        is A2uiNode.Switch -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val checked = A2uiDocumentParser.resolveBoolean(node.bindingPath, node.defaultChecked, liveData)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                AppSwitch(
                    checked = checked,
                    onCheckedChange = { onDataChange(node.bindingPath, JsonPrimitive(it)) },
                )
            }
        }

        is A2uiNode.Select -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val filterVal = node.filterByPath?.let { path ->
                A2uiDocumentParser.resolveStringPath(path, "", liveData).trim()
            }.orEmpty()
            val visibleOptions = remember(node.options, node.filterByPath, filterVal) {
                node.filteredOptions(filterVal)
            }
            val current = A2uiDocumentParser.resolveStringPath(node.bindingPath, node.defaultValue, liveData)
            LaunchedEffect(node.id, filterVal, visibleOptions) {
                if (
                    !node.filterByPath.isNullOrBlank() &&
                    current.isNotBlank() &&
                    visibleOptions.none { it.value == current }
                ) {
                    onDataChange(node.bindingPath, JsonPrimitive(visibleOptions.firstOrNull()?.value.orEmpty()))
                }
            }
            val selectedLabel = visibleOptions.firstOrNull { it.value == current }?.label
                ?: visibleOptions.firstOrNull()?.label
                ?: current
            var menuExpanded by remember(node.id) { mutableStateOf(false) }
            val borderColor = if (menuExpanded) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                if (label.isNotBlank()) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Box(modifier = Modifier.fillMaxWidth()) {
                    PressableSurface(
                        onClick = { if (visibleOptions.isNotEmpty()) menuExpanded = true },
                        enabled = visibleOptions.isNotEmpty(),
                        shape = ShapeRoles.Avatar,
                        color = MaterialTheme.colorScheme.surfaceContainerLowest,
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(BorderStroke(1.dp, borderColor), ShapeRoles.Avatar),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = spacing.md10, vertical = spacing.sm),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = selectedLabel,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Icon(
                                painter = painterResource(Res.drawable.ic_chevd),
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier
                                    .size(IconSizes.Inline)
                                    .graphicsLayer { rotationZ = if (menuExpanded) 180f else 0f },
                            )
                        }
                    }
                    DropdownMenu(
                        expanded = menuExpanded,
                        onDismissRequest = { menuExpanded = false },
                        containerColor = MaterialTheme.colorScheme.surface,
                    ) {
                        for (opt in visibleOptions) {
                            val selected = opt.value == current
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = opt.label,
                                        style = MaterialTheme.typography.bodySmall,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (selected) {
                                            MaterialTheme.colorScheme.primary
                                        } else {
                                            MaterialTheme.colorScheme.onSurface
                                        },
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                },
                                onClick = {
                                    menuExpanded = false
                                    onDataChange(node.bindingPath, JsonPrimitive(opt.value))
                                },
                            )
                        }
                    }
                }
            }
        }

        is A2uiNode.TextInput -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val current = A2uiDocumentParser.resolveStringPath(node.bindingPath, node.defaultValue, liveData)
            var focused by remember(node.id) { mutableStateOf(false) }
            val borderColor = if (focused) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                if (label.isNotBlank()) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = ShapeRoles.Avatar,
                    color = MaterialTheme.colorScheme.surfaceContainerLowest,
                    border = BorderStroke(1.dp, borderColor),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(
                                if (node.multiline) {
                                    Modifier.heightIn(min = spacing.xxxl + spacing.xl)
                                } else {
                                    Modifier
                                },
                            )
                            .padding(horizontal = spacing.md10, vertical = spacing.sm),
                        contentAlignment = if (node.multiline) Alignment.TopStart else Alignment.CenterStart,
                    ) {
                        if (current.isEmpty() && node.placeholder.isNotBlank()) {
                            Text(
                                text = node.placeholder,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = if (node.multiline) 2 else 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        BasicTextField(
                            value = current,
                            onValueChange = { onDataChange(node.bindingPath, JsonPrimitive(it)) },
                            singleLine = !node.multiline,
                            minLines = if (node.multiline) node.minLines else 1,
                            maxLines = if (node.multiline) (node.minLines * 2).coerceAtLeast(8) else 1,
                            textStyle = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurface),
                            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                            modifier = Modifier
                                .fillMaxWidth()
                                .onFocusChanged { focused = it.isFocused },
                        )
                    }
                }
            }
        }

        is A2uiNode.ConfirmAction -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val prompt = A2uiDocumentParser.resolveString(node.confirmPrompt, liveData)
            val enabled = !A2uiDocumentParser.resolveBooleanElement(node.disabled, liveData) &&
                node.actionId !in pendingActions
            var armed by remember(node.id) { mutableStateOf(false) }
            if (!armed) {
                if (node.tone == A2uiTone.DANGER) {
                    AppOutlinedButton(
                        text = label,
                        onClick = { armed = true },
                        enabled = enabled,
                        size = AppButtonSize.Small,
                        tone = AppButtonTone.Danger,
                    )
                } else {
                    AppButton(
                        text = label,
                        onClick = { armed = true },
                        enabled = enabled,
                        size = AppButtonSize.Small,
                        tone = AppButtonTone.Primary,
                    )
                }
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(MaterialTheme.colorScheme.errorContainer, MaterialTheme.shapes.small)
                        .padding(spacing.sm),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    Text(
                        text = prompt,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(spacing.sm)) {
                        AppButton(
                            text = stringResource(Res.string.a2ui_confirm_label),
                            onClick = {
                                armed = false
                                onEmitAction(node.actionId)
                            },
                            enabled = enabled,
                            size = AppButtonSize.Small,
                            tone = AppButtonTone.Danger,
                        )
                        AppOutlinedButton(
                            text = stringResource(Res.string.a2ui_cancel_label),
                            onClick = { armed = false },
                            size = AppButtonSize.Small,
                        )
                    }
                }
            }
        }

        is A2uiNode.AvatarPicker -> {
            val label = A2uiDocumentParser.resolveString(node.label, liveData)
            val previewName = node.previewName?.let { A2uiDocumentParser.resolveString(it, liveData) }
                ?.takeIf { it.isNotBlank() } ?: label.ifBlank { "Bot" }
            val currentAvatar = A2uiDocumentParser.resolveStringPath(
                node.bindingPath,
                node.defaultAvatar.toString(),
                liveData,
            ).toIntOrNull()?.coerceIn(0, 199) ?: node.defaultAvatar.coerceIn(0, 199)
            val currentColorIdx = AvatarPalette.colorIndex(currentAvatar, previewName)
            val currentAnimalIdx = AvatarPalette.animalIndex(currentAvatar)
            val currentImagePath = node.imageBindingPath?.let { path ->
                A2uiDocumentParser.resolveStringPath(path, node.defaultImagePath, liveData)
            }.orEmpty()
            val previewBytes by produceState<ByteArray?>(initialValue = null, key1 = currentImagePath) {
                value = loadA2uiAvatarBytes(currentImagePath.takeIf { it.isNotBlank() })
            }
            var popoverOpen by remember(node.id) { mutableStateOf(false) }

            val animalCount = AvatarPalette.ANIMAL_COUNT
            val prevAnimalIdx = (currentAnimalIdx - 1 + animalCount) % animalCount
            val nextAnimalIdx = (currentAnimalIdx + 1) % animalCount

            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.sm),
            ) {
                // Default compact row: 56dp clickable cartoon avatar with corner pencil + inline big Name input (Orca style!)
                val namePath = node.nameBindingPath
                val nameValue = namePath?.let {
                    A2uiDocumentParser.resolveStringPath(it, node.nameDefaultValue, liveData)
                }.orEmpty()
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier.clickable { popoverOpen = !popoverOpen },
                        contentAlignment = Alignment.BottomEnd,
                    ) {
                        Box(
                            modifier = Modifier
                                .clip(ShapeRoles.Avatar)
                                .border(
                                    width = if (popoverOpen) spacing.xxs else 1.dp,
                                    color = if (popoverOpen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                                    shape = ShapeRoles.Avatar,
                                ),
                        ) {
                            PeerAvatar(
                                name = previewName,
                                isAgent = true,
                                size = ComponentSizes.EmptyGlyphCircle,
                                avatar = currentAvatar,
                                avatarBytes = previewBytes,
                                shape = ShapeRoles.Avatar,
                            )
                        }
                        Surface(
                            shape = CircleShape,
                            color = MaterialTheme.colorScheme.surface,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.size(spacing.xl),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(
                                    text = "✎",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                        }
                    }
                    if (namePath != null) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .padding(vertical = spacing.xs),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            if (nameValue.isEmpty() && node.namePlaceholder.isNotBlank()) {
                                Text(
                                    text = node.namePlaceholder,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            BasicTextField(
                                value = nameValue,
                                onValueChange = { onDataChange(namePath, JsonPrimitive(it)) },
                                singleLine = true,
                                textStyle = MaterialTheme.typography.titleMedium.copy(
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.onSurface,
                                ),
                                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    } else {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(spacing.xxs),
                        ) {
                            if (label.isNotBlank()) {
                                Text(
                                    text = label,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.Medium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                            AppOutlinedButton(
                                text = stringResource(
                                    if (popoverOpen) Res.string.a2ui_avatar_less else Res.string.a2ui_avatar_more,
                                ),
                                onClick = { popoverOpen = !popoverOpen },
                                size = AppButtonSize.Small,
                            )
                        }
                    }
                }

                // Orca-inspired clean popover card: cartoon carousel + 10 color dots + custom image path
                if (popoverOpen) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = LocalCardShape.current,
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(spacing.md),
                            verticalArrangement = Arrangement.spacedBy(spacing.md),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            // Cartoon animal carousel (< prev | BIG CURRENT | next >)
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(spacing.md),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                AppOutlinedButton(
                                    text = "‹",
                                    onClick = {
                                        val encoded = AvatarPalette.encode(currentColorIdx, prevAnimalIdx)
                                        onDataChange(node.bindingPath, JsonPrimitive(encoded))
                                        node.imageBindingPath?.let { if (currentImagePath.isNotBlank()) onDataChange(it, JsonPrimitive("")) }
                                    },
                                    size = AppButtonSize.Small,
                                )
                                Box(
                                    modifier = Modifier
                                        .graphicsLayer { alpha = 0.48f }
                                        .clickable {
                                            val encoded = AvatarPalette.encode(currentColorIdx, prevAnimalIdx)
                                            onDataChange(node.bindingPath, JsonPrimitive(encoded))
                                            node.imageBindingPath?.let { if (currentImagePath.isNotBlank()) onDataChange(it, JsonPrimitive("")) }
                                        },
                                ) {
                                    PeerAvatar(
                                        name = previewName,
                                        isAgent = true,
                                        size = ComponentSizes.MessageAvatar,
                                        avatar = AvatarPalette.encode(currentColorIdx, prevAnimalIdx),
                                        avatarBytes = null,
                                        shape = ShapeRoles.Avatar,
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .clip(ShapeRoles.Avatar)
                                        .border(spacing.xxs, MaterialTheme.colorScheme.primary, ShapeRoles.Avatar)
                                        .padding(spacing.xxs),
                                ) {
                                    PeerAvatar(
                                        name = previewName,
                                        isAgent = true,
                                        size = ComponentSizes.EmptyGlyphCircle,
                                        avatar = currentAvatar,
                                        avatarBytes = previewBytes,
                                        shape = ShapeRoles.Avatar,
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .graphicsLayer { alpha = 0.48f }
                                        .clickable {
                                            val encoded = AvatarPalette.encode(currentColorIdx, nextAnimalIdx)
                                            onDataChange(node.bindingPath, JsonPrimitive(encoded))
                                            node.imageBindingPath?.let { if (currentImagePath.isNotBlank()) onDataChange(it, JsonPrimitive("")) }
                                        },
                                ) {
                                    PeerAvatar(
                                        name = previewName,
                                        isAgent = true,
                                        size = ComponentSizes.MessageAvatar,
                                        avatar = AvatarPalette.encode(currentColorIdx, nextAnimalIdx),
                                        avatarBytes = null,
                                        shape = ShapeRoles.Avatar,
                                    )
                                }
                                AppOutlinedButton(
                                    text = "›",
                                    onClick = {
                                        val encoded = AvatarPalette.encode(currentColorIdx, nextAnimalIdx)
                                        onDataChange(node.bindingPath, JsonPrimitive(encoded))
                                        node.imageBindingPath?.let { if (currentImagePath.isNotBlank()) onDataChange(it, JsonPrimitive("")) }
                                    },
                                    size = AppButtonSize.Small,
                                )
                            }

                            // 10 color dots row
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                                verticalArrangement = Arrangement.spacedBy(spacing.xs),
                            ) {
                                AvatarPalette.COLORS.forEachIndexed { cIdx, color ->
                                    val selected = cIdx == currentColorIdx
                                    Box(
                                        modifier = Modifier
                                            .size(spacing.xl)
                                            .clip(CircleShape)
                                            .background(color.bg)
                                            .border(
                                                width = spacing.xxs,
                                                color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                                                shape = CircleShape,
                                            )
                                            .clickable {
                                                val encoded = AvatarPalette.encode(cIdx, currentAnimalIdx)
                                                onDataChange(node.bindingPath, JsonPrimitive(encoded))
                                                node.imageBindingPath?.let { if (currentImagePath.isNotBlank()) onDataChange(it, JsonPrimitive("")) }
                                            },
                                    )
                                }
                            }

                            val imgPathBinding = node.imageBindingPath
                            if (imgPathBinding != null) {
                                Column(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                                ) {
                                    Text(
                                        text = stringResource(Res.string.a2ui_avatar_custom_path_label),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Surface(
                                            shape = MaterialTheme.shapes.small,
                                            color = MaterialTheme.colorScheme.surface,
                                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                            modifier = Modifier.weight(1f),
                                        ) {
                                            BasicTextField(
                                                value = currentImagePath,
                                                onValueChange = { onDataChange(imgPathBinding, JsonPrimitive(it)) },
                                                singleLine = true,
                                                textStyle = MaterialTheme.typography.bodySmall.copy(
                                                    color = MaterialTheme.colorScheme.onSurface,
                                                ),
                                                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .padding(horizontal = spacing.sm, vertical = spacing.sm),
                                            )
                                        }
                                        if (currentImagePath.isNotBlank()) {
                                            AppOutlinedButton(
                                                text = stringResource(Res.string.a2ui_avatar_clear_image),
                                                onClick = { onDataChange(imgPathBinding, JsonPrimitive("")) },
                                                size = AppButtonSize.Small,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        is A2uiNode.Unknown -> {
            Text(
                text = stringResource(Res.string.a2ui_unknown_component, node.rawType),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private suspend fun loadA2uiAvatarBytes(raw: String?): ByteArray? {
    val src = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return when {
        src.startsWith("data:image/", ignoreCase = true) ->
            A2uiDocumentParser.decodeDataImageUri(src, maxBytes = 512 * 1024)
        src.startsWith("http://127.0.0.1:", ignoreCase = true) ||
            src.startsWith("http://localhost:", ignoreCase = true) ||
            src.startsWith("https://", ignoreCase = true) ->
            runCatching { fetchRemoteImageBytes(src, maxBytes = 512 * 1024) }.getOrNull()
        src.startsWith("/") ->
            runCatching { readFileBytes(src)?.takeIf { it.size in 1..(512 * 1024) } }.getOrNull()
        else -> null
    }
}

@Composable
private fun toneTextColor(tone: A2uiTone): Color = when (tone) {
    A2uiTone.DEFAULT -> MaterialTheme.colorScheme.onSurface
    A2uiTone.PRIMARY -> MaterialTheme.colorScheme.primary
    A2uiTone.MUTED -> MaterialTheme.colorScheme.onSurfaceVariant
    A2uiTone.SUCCESS -> MaterialTheme.colorScheme.primary
    A2uiTone.WARNING -> MaterialTheme.colorScheme.onSecondaryContainer
    A2uiTone.DANGER -> MaterialTheme.colorScheme.error
}

@Composable
private fun toneBadgeColors(tone: A2uiTone): Pair<Color, Color> = when (tone) {
    A2uiTone.DEFAULT, A2uiTone.MUTED ->
        MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
    A2uiTone.PRIMARY, A2uiTone.SUCCESS ->
        MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.onPrimaryContainer
    A2uiTone.WARNING ->
        MaterialTheme.colorScheme.secondaryContainer to MaterialTheme.colorScheme.onSecondaryContainer
    A2uiTone.DANGER ->
        MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
}
