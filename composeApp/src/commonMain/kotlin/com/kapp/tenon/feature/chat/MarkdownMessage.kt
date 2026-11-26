// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.kapp.tenon.core.protocol.AGENT_SENDER_PREFIX
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.chat_copy
import com.kapp.tenon.generated.resources.ic_copy
import com.kapp.tenon.generated.resources.settings_copy_done
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppTextButton
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.RelayShapes
import com.kapp.tenon.ui.theme.SurfaceTiers
import com.kapp.tenon.ui.theme.TextWeights
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownCodeBlock
import com.mikepenz.markdown.compose.elements.MarkdownCodeFence
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/**
 * agent 消息正文的 Markdown 渲染。
 *
 * **只给 agent 的消息用，不给人发的消息用**（判据见 [shouldRenderMarkdown]）：agent 的回复
 * 天然是 Markdown（标题、列表、代码块、表格、链接、提示块），纯文本渲染会让用户看到
 * `**加粗**` 与 `- 列表` 的字面量；人发的消息反过来是「打到什么就是什么」，
 * 把 `*星号*` 当强调渲染会让用户以为自己打错了。
 *
 * 颜色一律从主题取，不写字面色：
 * - 正文跟气泡的 content color 走（[LocalContentColor]）—— 自己的气泡是
 *   `primaryContainer`、别人的是 `surfaceVariant`，两者的 content color 不同，
 *   写死 `onSurface` 会在自己的气泡上偏低对比度。
 * - 分隔线用 `outlineVariant`：本仓把这一槽定义为发丝线（对应原型的 `--hair`），
 *   与 Markdown 的水平线 / 表格边框是同一件事。
 * - 代码块与行内代码的底色不覆盖：库的默认值本来就是从 `MaterialTheme.colorScheme`
 *   读的，覆盖成别的槽等于在气泡里另发明一套「第几级容器」。
 *
 * 字号也跟气泡对齐：正文基准与纯文本气泡同档（现 bodyLarge 16sp），标题收成 title 档
 * 而不是库默认的 display 档 —— 聊天气泡里一行 36sp 的标题会把整屏吃掉。
 */
@Composable
internal fun MarkdownMessage(
    text: String,
    modifier: Modifier = Modifier,
) {
    val type = MaterialTheme.typography
    // 基准与纯文本气泡同档（bodyLarge 16sp，见 ChatBubbles 的偏差登记）；
    // 标题档不改，相对层级不变。
    val body = type.bodyLarge
    val colors = markdownColor(
        text = LocalContentColor.current,
        dividerColor = MaterialTheme.colorScheme.outlineVariant,
        inlineCodeBackground = MaterialTheme.colorScheme.surfaceContainerHigh,
    )
    val typography = markdownTypography(
        text = body,
        paragraph = body,
        ordered = body,
        bullet = body,
        list = body,
        quote = body,
        code = type.bodySmall.copy(fontFamily = FontFamily.Monospace),
        inlineCode = type.bodySmall.copy(fontFamily = FontFamily.Monospace),
        // 标题在聊天气泡里要有层级，但不能用库默认的 display 档（一行 36sp 会吃掉整屏）。
        // 每级都加粗：只靠字号差 1sp 的 titleSmall 在气泡里根本看不出来。
        h1 = type.titleLarge.copy(fontWeight = TextWeights.Emphasis),
        h2 = type.titleMedium.copy(fontWeight = TextWeights.Emphasis),
        h3 = type.titleSmall.copy(fontWeight = TextWeights.Emphasis),
        h4 = body.copy(fontWeight = TextWeights.Emphasis),
        h5 = body.copy(fontWeight = TextWeights.Emphasis),
        h6 = body.copy(fontWeight = TextWeights.Emphasis),
        table = type.bodySmall,
    )
    val components = remember {
        markdownComponents(
            codeFence = { model ->
                MarkdownCodeFence(
                    content = model.content,
                    node = model.node,
                    style = model.typography.code,
                    block = { code, language, style ->
                        CustomCodeBlock(code = code, language = language, style = style)
                    },
                )
            },
            codeBlock = { model ->
                MarkdownCodeBlock(
                    content = model.content,
                    node = model.node,
                    style = model.typography.code,
                    block = { code, language, style ->
                        CustomCodeBlock(code = code, language = language, style = style)
                    },
                )
            },
        )
    }
    Markdown(
        remember(text) { withChatLineBreaks(text) },
        colors = colors,
        typography = typography,
        components = components,
        modifier = modifier,
    )
}

@Composable
private fun CustomCodeBlock(
    code: String,
    language: String?,
    style: TextStyle,
    modifier: Modifier = Modifier,
) {
    val sp = LocalAppSpacing.current
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Surface(
        shape = RelayShapes.medium,
        color = SurfaceTiers.Raised,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = sp.xs),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = sp.md, end = sp.xs, top = sp.xxs, bottom = sp.xxs),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = (language?.takeIf { it.isNotBlank() } ?: "code").lowercase(),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                AppTextButton(
                    text = stringResource(if (copied) Res.string.settings_copy_done else Res.string.chat_copy),
                    leadingIcon = Res.drawable.ic_copy,
                    onClick = {
                        clipboard.setText(AnnotatedString(code))
                        copied = true
                        scope.launch {
                            delay(2000L)
                            copied = false
                        }
                    },
                    size = AppButtonSize.Compact,
                )
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = sp.md, vertical = sp.sm),
            ) {
                Text(
                    text = code.trimEnd('\n'),
                    style = style.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

/**
 * 这条正文该不该按 Markdown 渲染。
 *
 * 判据只有一条：**agent 说的算 Markdown，人说的不算**。
 * - 自己的消息恒为 false：自己打出去的原文就是自己看到的，来回对照才不会以为发错了。
 * - 群聊里 agent 只是成员之一，所以要按**发送者**判，而不是按会话。
 *
 * ## 为什么还需要 [senderId]
 *
 * 只看「解析出来的发送者是不是 bot」在群里**判不出来**：群消息的 bot 发送者形如
 * `bot:<hostNodeId>:<agentId>`（[AGENT_SENDER_PREFIX]，写侧由 [BotSenderId] 统一产出），
 * 而界面的对端表是按 nodeId 建索引的 —— 拿 `bot:` 开头的 id 去查必然查不到，于是
 * `senderIsAgent` 恒为 false，agent 的回复在群里永远按纯文本显示（用户看到
 * `**加粗**` 的字面量，这就是「富文本没生效」的真正原因）。私聊里对端本身就是那个
 * agent，所以那条路一直是好的。
 *
 * 所以判据是**两个来源取或**：解析结果（对端表认得它时最准）**或**发送者 id 的协议前缀
 * （对端表认不出时仍然成立）。调用点要同时把 [senderId] 递进来 —— 只传解析结果，
 * 群里的 agent 消息就又会退回纯文本。
 *
 * 前缀不是安全边界：它只决定「这段文字按 Markdown 排版还是原样显示」，不影响是谁发的、
 * 有没有权限。对端伪造这个前缀最多让自己的消息被渲染成排版文本，与它直接发 Markdown
 * 源码没有区别。
 */
internal fun shouldRenderMarkdown(
    mine: Boolean,
    senderIsAgent: Boolean,
    senderId: String? = null,
): Boolean = !mine && (senderIsAgent || isBotSenderId(senderId))

/** [senderId] 是不是协议里的 bot 发送者（`bot:` 前缀）。null/空串一律 false。 */
internal fun isBotSenderId(senderId: String?): Boolean =
    senderId != null && senderId.startsWith(AGENT_SENDER_PREFIX)

/**
 * 把这些换行变成**硬换行**（行尾两个空格），只动「普通段落里的续行」。
 *
 * 为什么要做这件事：CommonMark 里单换行是 soft break，渲染出来是**空格**。
 * 在文档里这是对的（一段话就该接着排），在聊天气泡里是错的 —— agent 常这样回：
 *
 * ```
 * 先跑一遍全量向量
 * 再把日志贴我
 * ```
 *
 * 折成一行之后用户读到的是「先跑一遍全量向量 再把日志贴我」，两件事挤成一件。
 * 而人发的消息是纯文本、换行天然保留 —— 不处理的话，同一屏里两种换行行为。
 *
 * 边界刻意收得很窄，**只碰两端都是普通段落行的那条缝**：
 * - 代码围栏里面一个字都不改（行尾加空格会改代码本身）；
 * - 空行（段落分隔）不动；
 * - 任何一端是块级起始（标题 / 列表 / 引用 / 表格 / 围栏）就不动 ——
 *   那些块的语法已经在表达「这一行结束了」，再加硬换行只会和它们的解析打架。
 */
internal fun withChatLineBreaks(text: String): String {
    if (!text.contains('\n')) return text
    val lines = text.split('\n')
    val out = StringBuilder(text.length + lines.size)
    var inFence = false
    for (index in lines.indices) {
        val line = lines[index]
        val fence = line.trimStart()
        val isFenceLine = fence.startsWith("```") || fence.startsWith("~~~")
        if (isFenceLine) inFence = !inFence
        out.append(line)
        if (index == lines.lastIndex) break
        val next = lines[index + 1]
        val keepBreak = !inFence &&
            !isFenceLine &&
            line.isNotBlank() &&
            next.isNotBlank() &&
            !startsBlock(line) &&
            !startsBlock(next)
        if (keepBreak) out.append("  ")
        out.append('\n')
    }
    return out.toString()
}

/** 这一行是不是块级结构的开头（这些块自己就表示换行了，不要再加硬换行）。 */
private fun startsBlock(line: String): Boolean {
    val t = line.trimStart()
    if (t.isEmpty()) return true
    if (t.startsWith("#") || t.startsWith(">") || t.startsWith("|")) return true
    if (t.startsWith("- ") || t.startsWith("* ") || t.startsWith("+ ")) return true
    if (t.startsWith("- [") || t.startsWith("* [")) return true
    val dot = t.indexOf('.')
    if (dot in 1..9 && t.take(dot).all { it.isDigit() }) return true
    return false
}
