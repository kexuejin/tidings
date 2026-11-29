// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.ui.components

import com.kapp.tenon.domain.model.ChatRowKinds

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.EmojiEmotions
import androidx.compose.material.icons.filled.Close
import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.draw.clip
import com.kapp.tenon.core.transport.LocalFile
import com.kapp.tenon.feature.chat.AttachmentStagingRow
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import com.kapp.tenon.generated.resources.chat_more_actions
import com.kapp.tenon.generated.resources.chat_reply_cancel
import com.kapp.tenon.generated.resources.chat_reply_preview_prefix
import com.kapp.tenon.generated.resources.ic_plus
import com.kapp.tenon.ui.theme.IconSizes
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.Protocol
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.chat_byte_hint
import com.kapp.tenon.generated.resources.chat_byte_over
import com.kapp.tenon.generated.resources.chat_composer_hint
import com.kapp.tenon.generated.resources.chat_emoji
import com.kapp.tenon.generated.resources.chat_route_tcp
import com.kapp.tenon.generated.resources.chat_send
import com.kapp.tenon.generated.resources.ic_bot
import com.kapp.tenon.generated.resources.ic_groups
import com.kapp.tenon.generated.resources.ic_send
import com.kapp.tenon.generated.resources.ic_user
import com.kapp.tenon.generated.resources.chat_mention_all
import com.kapp.tenon.generated.resources.chat_mention_host_offline
import com.kapp.tenon.generated.resources.chat_mention_needs_grant
import com.kapp.tenon.generated.resources.common_unknown_member
import org.jetbrains.compose.resources.DrawableResource
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.RelayShapes
import com.kapp.tenon.domain.model.MessageUi

/**
 * 输入栏能发起的一项能力（发文件、拍照、语音、位置…）。
 *
 * 列表由调用方按**真实实现**给：没有实现的能力根本不进列表，也就不会画出来。
 * 这条规矩和仓里其它「能力缺失」的处理一致 —— 一个按下去没反应的图标比没有图标更糟，
 * 用户会以为功能在，只是自己没按对。
 *
 * [id] 只用于测试与日志，不参与渲染；[label] 既是可见文案也是无障碍朗读文本。
 */
public data class ComposerCapability(
    val id: String,
    val label: StringResource,
    val icon: DrawableResource,
    val onPick: () -> Unit,
)

/**
 * 一条草稿按字节数落在哪一档。三档而不是桌面那个两态 `ComposeByteMode`：
 * 桌面的 `Tcp.overLimit == true` 把"换条路"和"发不出去"混成了同一个标志位，
 * 手机上这两件事必须分开说 —— 前者是提示，后者是报错。
 */
internal enum class ComposerByteState { Udp, Tcp, Over }

/**
 * 分档口径：UDP 上限**含**（`<=` 就走单播），TCP 上限也含（正好 4096 字节发得出去）。
 * 边界来自协议常量，不是随手取的数，所以拉出来单测，不埋在 composable 里。
 */
internal fun composerByteState(
    bytes: Int,
    tcpLimit: Int = Protocol.TEXT_TCP_LIMIT,
): ComposerByteState = when {
    bytes > tcpLimit -> ComposerByteState.Over
    bytes <= Protocol.TEXT_UDP_LIMIT -> ComposerByteState.Udp
    else -> ComposerByteState.Tcp
}

/**
 * 在光标处（有选区则在选区处）插入一个表情，返回新文本与插入后的光标位置。
 *
 * 抽成纯函数是为了能单测：截图门禁能录到"面板开着"的样子，但录不到"点下去插在哪"，
 * 而插错位置（一律追加到末尾、或选区没被替换掉）是用户一眼就能看见的错。
 *
 * 光标用 `emoji.length` 前进，不是 `+1`：表情在 UTF-16 里多是代理对（长度 2），
 * 而 `TextRange` 数的就是 UTF-16 码元。写 `+1` 会让光标落在代理对中间。
 *
 * 下标先夹进合法范围再切：`selection` 与文本在极端情况下会短暂不同步
 * （比如调用方从外面清了草稿），`substring` 越界是直接抛异常。
 */
internal fun insertEmoji(text: String, start: Int, end: Int, emoji: String): Pair<String, Int> {
    val from = start.coerceIn(0, text.length)
    val to = end.coerceIn(from, text.length)
    return text.substring(0, from) + emoji + text.substring(to) to (from + emoji.length)
}

/**
 * 一个 @ 候选。
 *
 * [token] 由**身份解析器**给（agent = `@KIND`，真人 = `@显示名`），输入栏**不自己拼**：
 * 触发判据认的就是 kind，任何在这里另拼一次的写法都会造出「@ 了却叫不醒」。
 * [note] 是候选行的副文案（目前只有「未获取到资料」），null = 不画。
 *
 * [isHostOffline] 只由身份解析器明确报出的「离线」推出来；资料里在线态未知（null）
 * 时**不标**。休眠、断网、关机在节点表里是同一档事实，界面只说「休眠/离线」，
 * 不替对端断言它为什么不在（UX 规范 §2.4 的如实收窄）。默认 false —— 漏传的
 * 调用点不会凭空给全体候选标红。
 */
public data class MentionTarget(
    val token: String,
    val label: String,
    val note: String? = null,
    val isAgent: Boolean = false,
    val isHostOffline: Boolean = false,
    /** Source host display name for multi-device bot disambiguation (e.g. "Mac Studio"). */
    val hostLabel: String? = null,
    /** True when mentioning this remote bot may require explicit owner grant on its host. */
    val requiresHostGrant: Boolean = false,
    /** Optional structured wire identifier (`bot:<hostNodeId>:<botId>`) for unambiguous routing. */
    val structuredId: String? = null,
)

/**
 * 一条 @ 候选的**纯展示投影**：把候选数据翻译成「画不画、用哪一档颜色」的事实。
 *
 * 抽成纯函数是为了让「宿主离线时置灰 + 前置『休眠/离线』徽标」这条用户可见判据能被
 * jvmTest 断言 —— Composable 里的 `if` 单测够不到，本仓也没有 Compose UI 测试基建。
 * 共享渲染只认这份投影；手机与桌面外壳都不许自己按 [MentionTarget] 再判一次，
 * 否则离线位会在某一侧被静默丢掉（真实发生过的漂移）。
 */
internal data class MentionItemVisual(
    val titleMuted: Boolean,
    val offlineBadge: Boolean,
    val note: String?,
    val botBadge: Boolean,
    val requiresGrantBadge: Boolean = false,
)

internal fun mentionItemVisual(target: MentionTarget): MentionItemVisual {
    val mergedNote = listOfNotNull(
        target.hostLabel?.trim()?.takeIf { it.isNotEmpty() },
        target.note?.trim()?.takeIf { it.isNotEmpty() },
    ).joinToString(" · ").takeIf { it.isNotEmpty() }
    return MentionItemVisual(
        titleMuted = target.isHostOffline,
        offlineBadge = target.isHostOffline,
        note = mergedNote,
        botBadge = target.isAgent,
        requiresGrantBadge = target.isAgent && target.requiresHostGrant && !target.isHostOffline,
    )
}

/**
 * 在光标处（有选区则在选区处）插入一个 @ mention，返回新文本与插入后的光标位置。
 *
 * 抽成纯函数是为了两个**必须一致**的入口共用：输入栏里敲 `@` 弹出的候选列表，以及
 * 群成员/气泡头像长按「直接 @」。两处各写一遍 token 拼装，迟早一处多一个空格、
 * 一处少一个词边界，症状就是「@ 了没反应」。
 *
 * 已经敲出的那截 `@query` 会被**替换**，不是在它后面追加：候选列表本身就是按那段
 * 前缀过滤出来的，点中之后它该消失。从前这里只往光标处插入，于是「打 `@c`、点候选」
 * 得到的是 `@c@codex-e2e`，用户还得回头把 `@c` 删掉才能发。
 */
internal fun insertMention(text: String, start: Int, end: Int, token: String): Pair<String, Int> {
    val from = start.coerceIn(0, text.length)
    val to = end.coerceIn(from, text.length)
    val name = token.trim().removePrefix("@")
    // 替换段的起点：光标前那段还没打完的 `@xxx`（没有就退化成「在光标处插入」）。
    val mentionStart = partialMentionStart(text, from)
    val tail = text.substring(to)
    // 后面已经跟着空白就不再补空格，否则「@panda」连点两次会得到两个空格。
    val sep = if (tail.startsWith(" ")) "" else " "
    val insertion = "@" + name + sep
    return text.substring(0, mentionStart) + insertion + tail to (mentionStart + insertion.length)
}

/**
 * 光标前那段「还没打完的 @ 输入」的起点（`@` 所在下标）；不是 @ 输入则返回 [from]。
 *
 * 判据与 [mentionQueryBeforeCursor] 同一套：从光标往回找，遇到空白就说明这段已经结束。
 */
private fun partialMentionStart(text: String, from: Int): Int {
    var i = from - 1
    while (i >= 0) {
        val ch = text[i]
        if (ch.isWhitespace()) return from
        if (ch == '@') return i
        i--
    }
    return from
}

/**
 * 光标前正在进行的那段「@ 输入」：离光标最近的一个 `@` 到光标之间的文字。
 *
 * ## 它回答两个问题
 *
 * 1. **候选该不该开**：返回 null = 光标前没有进行中的 @ 输入（还没打 @、@ 与光标之间
 *    隔了空白/换行、或 @ 已被删掉）—— 候选列表该收起。此前候选只在「敲入 @」那一刻打开，
 *    之后**不过滤也不收起**：候选挂在那儿盖住正文，删除 @ 后还赖着不走。
 * 2. **过滤词是什么**：返回非 null = 用户正在 @ 后面打的字 —— 候选按它的前缀过滤，
 *    而不是不管打到哪儿都把全体成员摊出来。
 *
 * 抽成纯函数是为了让「删除 @ 收起」「按前缀过滤」这两条判据能被 jvmTest 钉住 ——
 * 候选开合错了没有任何编译期信号，只有边打字边看才知道。
 *
 * @param cursor 光标的 UTF-16 偏移（`TextFieldValue.selection.end`）。
 * @return @ 后面到光标为止的片段（可能为空串 = 刚敲完 @）；null = 没有进行中的 @ 输入。
 */
internal fun mentionQueryBeforeCursor(text: String, cursor: Int): String? {
    val c = cursor.coerceIn(0, text.length)
    var i = c - 1
    while (i >= 0) {
        val ch = text[i]
        // 空白/换行 = 这一段输入已经结束：@ 到光标之间不再连贯。
        if (ch.isWhitespace()) return null
        if (ch == '@') return text.substring(i + 1, c)
        i--
    }
    return null
}

/**
 * 按光标前的 token 前缀过滤 @ 候选。
 *
 * [query] 是 [mentionQueryBeforeCursor] 的产物：空串 = 刚敲完 @，全体候选都给；
 * 非空 = 只留 token（去掉前导 @）以它开头的候选（大小写不敏感 —— 用户打 `@dsh`
 * 也该叫得出 `@DSH`，与身份解析器「名字只有一份」的纪律一致）。
 */
internal fun filterMentionTargets(targets: List<MentionTarget>, query: String): List<MentionTarget> =
    if (query.isEmpty()) {
        targets
    } else {
        targets.filter { it.token.removePrefix("@").startsWith(query, ignoreCase = true) }
    }

/**
 * 正文里有没有 **@ 到了宿主离线的席位**，有就返回那个 token。
 *
 * 判据是「整词相等」而不是 `body.contains(token)`：候选里同时有 `@coder` 与
 * `@coder2` 时，前者会命中后者的正文，给一条根本没派给离线宿主的提示。
 * 去掉行尾常见标点后按空白切词，与 [insertMention] 插入时补的那个空格同一口径。
 *
 * 抽成纯函数是为了「提示什么时候该出」不埋在组合体的发送出口里 —— 那一处
 * 同时管草稿复位、引用清空、意图消费，再加一截正则只会没人敢碰。
 */
internal fun offlineMentionTokenIn(body: String, offlineTokens: Set<String>): String? {
    if (body.isBlank() || offlineTokens.isEmpty()) return null
    val words = body.split(Regex("""\s+"""))
        .mapTo(HashSet()) { it.trim().trimEnd(',', '.', ';', ':', '!', '?') }
    return offlineTokens.firstOrNull { it in words }
}

/**
 * `@` 联想候选菜单项（手机与桌面**共用同一份内容**）。
 *
 * 候选行是内容：图标、token、置灰、离线徽标、副文、BOT 徽标只有这一处定义。
 * 手机与桌面各自保留外壳（DropdownMenu 宿主、光标/焦点、TextFieldValue 状态），
 * 只通过 [onSelectMention] 把「选中后插进草稿的 token」交还调用方 ——
 * 两侧在自己的回调里改各自的 `TextFieldValue`，共享组件不碰输入状态。
 */
@Composable
internal fun MentionDropdownItems(
    visibleTargets: List<MentionTarget>,
    showMentionAll: Boolean,
    mentionAllToken: String,
    onSelectMention: (token: String) -> Unit,
) {
    val sp = LocalAppSpacing.current
    if (showMentionAll) {
        DropdownMenuItem(
            leadingIcon = {
                Icon(
                    painter = painterResource(Res.drawable.ic_groups),
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(IconSizes.Label),
                )
            },
            text = { Text(mentionAllToken) },
            onClick = { onSelectMention(mentionAllToken) },
        )
    }
    visibleTargets.forEach { target ->
        val visual = mentionItemVisual(target)
        DropdownMenuItem(
            leadingIcon = {
                Icon(
                    painter = painterResource(if (target.isAgent) Res.drawable.ic_bot else Res.drawable.ic_user),
                    contentDescription = null,
                    tint = if (target.isAgent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(IconSizes.Label),
                )
            },
            text = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(sp.xs),
                ) {
                    Column(modifier = Modifier.weight(1f, fill = false)) {
                        Text(
                            text = target.token,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (target.isAgent) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (visual.titleMuted) {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            } else {
                                MaterialTheme.colorScheme.onSurface
                            },
                        )
                        visual.note?.let { note ->
                            Text(
                                text = note,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    // 宿主离线时把「这条派单不会立刻开始」前置到选人这一步：等发出去
                    // 再让用户从沉默里猜，就是规范里那条「幽灵假死」。徽标与 BOT 徽标
                    // 同槽、同一套 Surface 形状，不新造一档圆角或尺寸。
                    // 判据来自共享纯投影，手机与桌面都拿同一份结果，不再各自读字段。
                    if (visual.offlineBadge) {
                        Surface(
                            shape = RelayShapes.extraSmall,
                            color = MaterialTheme.colorScheme.errorContainer,
                        ) {
                            Text(
                                text = stringResource(Res.string.chat_mention_host_offline),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.padding(horizontal = sp.xs, vertical = sp.xxs),
                            )
                        }
                    }
                    if (visual.requiresGrantBadge) {
                        Surface(
                            shape = RelayShapes.extraSmall,
                            color = MaterialTheme.colorScheme.secondaryContainer,
                        ) {
                            Text(
                                text = stringResource(Res.string.chat_mention_needs_grant),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSecondaryContainer,
                                modifier = Modifier.padding(horizontal = sp.xs, vertical = sp.xxs),
                            )
                        }
                    }
                    if (visual.botBadge) {
                        Surface(
                            shape = RelayShapes.extraSmall,
                            color = MaterialTheme.colorScheme.primaryContainer,
                        ) {
                            Text(
                                text = "BOT",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = sp.xs, vertical = sp.xxs),
                            )
                        }
                    }
                }
            },
            onClick = { onSelectMention(target.token) },
        )
    }
}

/**
 * 移动端输入栏：一条药丸装输入框，右侧一颗圆形发送键，能力入口排在药丸里。
 *
 * 专为触控移动端适配的紧凑药丸输入区，与桌面端按需浮起的面板形成形态互补（桌面要拖拽改高、要键盘快捷键、
 * 要并排的工具栏，手机上没有这些余地）。三处刻意与旧版不同：
 *
 * 1. **无边框药丸**：旧的 `OutlinedTextField` + 带文字的 `Button` 在一行里挤了三种视觉重量
 *    （描边框、图标、实心按钮），窄屏上发送键还要吃掉近百 dp。现在输入框没有自己的边框，
 *    它连同内置表情一起住在药丸里，发送键与「+」号是药丸外两颗独立图标圆钮。
 * 2. **能力入口收敛至「+」号更多面板**：扩展能力（发文件、发图片、PK、窗口震动、语音、历史搜索）
 *    统一收纳在右侧「+」号展开的 [ComposerMorePanel] 网格卡片中，不在输入框上方平铺拥挤的工具栏。
 * 3. **表情是内置能力，不进 [capabilities]**：它不依赖对端、不依赖平台，永远可用，
 *    内置在输入药丸尾部，随手可得。
 * 4. **三态互斥管理**：软键盘、表情面板与更多面板三者互斥。点表情或「+」号先 `clearFocus()` 收起键盘，
 *    点击输入框则键盘升起、面板收起（`onFocusChanged`）。
 * 5. **状态行只在有话说时才画**：说明单条上限与走哪条路（UDP / TCP）。
 *
 * 回车键发消息（[ImeAction.Send]）：旧实现在手机上回车只换行，与 IM 的习惯相反；
 * 需要换行时用 `maxLines` 内的软换行，桌面那套 Shift+Enter 在软键盘上没有对应键。
 *
 * **不要在这里加 `imePadding()`**：根层 `WindowInsets.safeDrawing` 已经含 IME，
 * 两处都加会把输入栏向上推两次。
 */
@Composable
public fun MessageComposer(
    draft: String,
    onDraftChange: (String) -> Unit,
    /**
     * 这个会话是不是群。字节上限由它决定：群文本 32 KiB、单聊 4 KiB。
     * 文本上限不是 UI 自己能猜的语义，必须由知道会话类型的调用方给。
     */
    isGroup: Boolean = false,
    /**
     * 输入框上方那句"现在发出去会怎样"的提示；`null` = 不显示。
     *
     * 以前这里是 `peerOnline: Boolean`，由本组件自己决定说不说那句
     * 「对方离线，消息会排队」。群会话一来这条就不成立了：群里"对方"是好几个人，
     * 头部那行明明写着 `1/3 人在线`，底下再说"对方离线"是自相矛盾 ——
     * 而群消息的排队规则也与 1:1 不同（逐成员入队，见 `NodeRuntime.sendGroupText`）。
     * 说法由**调用方**给：只有它知道这是群还是一个人。
     */
    offlineHint: String?,
    capabilities: List<ComposerCapability>,
    onSend: () -> Unit,
    modifier: Modifier = Modifier,
    focusRequester: FocusRequester? = null,
    /**
     * 可供 @ 提及的候选（为空表示非群聊或没有可提及的人，不触发 @ 选单）。
     *
     * 候选由**身份解析器**产出（[MentionTarget.token] 已经带 `@`），输入栏只负责插入，
     * 不判断谁是 agent、更不自己把 agent kind 拼成名字。
     */
    mentionTargets: List<MentionTarget> = emptyList(),
    /**
     * 当前正在引用的消息，为 null 时不显示引用预览条。
     */
    replyingTo: MessageUi? = null,
    /**
     * [replyingTo] 的发送者显示名（调用方用身份解析器算好）。
     *
     * 为什么由调用方给而不是在这里解析：身份规则全在 `SenderIdentityContext` 那一层，
     * 输入栏不该知道。null = 资料没到 —— 预览条如实说「未知成员」，
     * **不把 senderId 前 8 位的裸 hex 当人名印**（那是一个事实的两个说法里最糟的那个）。
     */
    replySenderName: String? = null,
    /**
     * 取消引用回调。
     */
    onCancelReply: (() -> Unit)? = null,
    /**
     * 只读态：这个会话现在**发不出去**（最典型：你已被移出这个群）。
     *
     * 真身：被移出群后输入栏仍然完全可用，用户打完字点发送、只得到一条红色的
     * 「发送失败」—— 反复试，因为界面从没告诉过他原因。
     * 非 null = 用这句话**替换整个输入区**（不画输入框、不画发送键）。
     */
    readOnlyReason: String? = null,
    /**
     * 只给截图预览用的接缝：面板开合是屏内状态，单帧截图抓不到"打开着"的样子。
     * 生产调用方一律用默认值（关着）。与 `DesktopShell` 的 `initialView` 同一路数。
     */
    initialEmojiOpen: Boolean = false,
    /**
     * 更多功能面板的初始开合状态，主要用于测试或截图预览接缝。
     */
    initialMoreOpen: Boolean = false,
    /**
     * 工具条**右端**的入口（原型那一排最右边的历史搜索）。
     *
     * 为什么和 [capabilities] 分开：原型把这一排分成两段 —— 左边是"发出去什么"
     * （表情 / PK / 窗口震动 / 截图 / 图片 / 文件 / 文件夹），右端隔着一段空白是
     * "看看之前说过什么"（历史搜索）。两者语义不同，所以是两组数据、一次布局：
     * `Spacer(weight(1f))` 就是原型那个 `.tsep{flex:1}`。
     *
     * 原型 `toolsRow(group, histTo)`（`prototype/relay.html:3094-3118`）左右两段共用
     * 同一份清单，所以这里也是同一个类型 [ComposerCapability]。
     */
    toolsTrailing: List<ComposerCapability> = emptyList(),
    /**
     * §9.3 快捷指令芯片行（画在输入框上方；空 = 不画）。清单由调用方给
     * （[com.kapp.tenon.feature.chat.ChatScreen] 只在群会话给），组件不判断场景 ——
     * 与 [capabilities] 同一形状（[ComposerCapability]），不新建第二排工具条。
     * 桌面传空 = 显式关（§9.3 的「桌面可显式关闭」）。
     */
    quickActions: List<ComposerCapability> = emptyList(),
    /**
     * 计数行右端那句话的覆盖值；`null` = 默认按草稿字节数说"走 UDP 单播 / 改走 TCP"。
     *
     * 发文件夹时原型写的是「一次最多 2,000 个文件」（`m-sendfolder`），它替换掉的正是
     * 那条路由文案 —— 同一行、同一位置，说的是这一屏真正需要用户注意的另一条上限。
     */
    hintTrailing: String? = null,
    /**
     * 工具条左段末尾的一句提示（原型群聊那排的「仅在线群成员可接收图片/文件」）。
     *
     * 位置是**图标之后、空白之前**（原型 `.tools .shint` 紧跟最后一颗图标，再才是
     * `.tsep`）—— 它说的是左边那几颗能不能用，不是右端那颗搜索的注脚。
     */
    toolsHint: String? = null,
    stagedFiles: List<LocalFile> = emptyList(),
    onRemoveStagedFile: (LocalFile) -> Unit = {},
) {
    // 字节口径与桌面端同一个算法（见 ui/desktop/DesktopLayout.kt 的 draftByteCount）：
    // 中文一行 3 字节，按字符数算会把"看着没超"的草稿发失败。
    val bytes = draft.encodeToByteArray().size
    // 群文本的真实上限是 32 KiB（Limits.GROUP_TEXT_TCP_LIMIT），不是单聊的 4096。
    // 上限由调用方按会话类型注入，输入栏只消费、不自己猜会话语义。
    val tcpLimit = if (isGroup) Limits.GROUP_TEXT_TCP_LIMIT else Protocol.TEXT_TCP_LIMIT
    val byteState = composerByteState(bytes, tcpLimit = tcpLimit)
    val overLimit = byteState == ComposerByteState.Over
    val canSend = (draft.isNotBlank() || stagedFiles.isNotEmpty()) && !overLimit
    val onUdp = byteState == ComposerByteState.Udp
    val haptics = LocalHapticFeedback.current

    // 草稿仍然归调用方所有（`draft` 是唯一事实来源），这里多存一份 `TextFieldValue`
    // 只是为了知道**光标在哪** —— 表情要插在光标处，而不是一律追加到末尾。
    var fieldValue by remember { mutableStateOf(TextFieldValue(draft, TextRange(draft.length))) }
    LaunchedEffect(draft) {
        if (fieldValue.text != draft) {
            fieldValue = fieldValue.copy(text = draft, selection = TextRange(draft.length))
        }
    }
    var emojiOpen by remember { mutableStateOf(initialEmojiOpen) }
    var moreOpen by remember { mutableStateOf(initialMoreOpen) }
    val focusManager = LocalFocusManager.current
    val allCapabilities = remember(capabilities, toolsTrailing) { capabilities + toolsTrailing }

    Surface(color = MaterialTheme.colorScheme.surface) {
        Column(
            modifier = modifier
                .fillMaxWidth()
                .padding(horizontal = LocalAppSpacing.current.md, vertical = LocalAppSpacing.current.sm),
        ) {
            // 只读态**整块替换**输入区：不画输入框、不画发送键、不显示引用条。
            // 留着输入框等于让用户白打一遍字再吃一条「发送失败」。
            if (readOnlyReason != null) {
                Text(
                    text = readOnlyReason,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = LocalAppSpacing.current.sm, vertical = LocalAppSpacing.current.md10),
                )
                return@Column
            }
            if (replyingTo != null) {
                Surface(
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth().padding(bottom = LocalAppSpacing.current.sm6),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = LocalAppSpacing.current.md10, vertical = LocalAppSpacing.current.sm6),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        // 不做 take(40) 预截断：那按 UTF-16 码元切，emoji/组合字符会被劈开
                        // （预览末尾出现半个字符）。交给 maxLines=1 + Ellipsis 按字素收尾。
                        val replyText = ChatRowKinds.previewTextOf(replyingTo)
                        // 发送者名走身份解析（调用方算好传进来）；资料没到就如实说
                        // 「未知成员」，不再印 8 位 hex。
                        val senderLabel = replySenderName
                            ?: stringResource(Res.string.common_unknown_member)
                        Text(
                            text = stringResource(
                                Res.string.chat_reply_preview_prefix,
                                senderLabel,
                                replyText,
                            ),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (onCancelReply != null) {
                            // 触达 48dp（视觉仍是那颗 16dp 的小叉）：24dp 的按钮拇指按不中，
                            // 反而容易点到下面的输入框。
                            IconButton(onClick = onCancelReply, modifier = Modifier.size(48.dp)) {
                                Icon(
                                    imageVector = Icons.Default.Close,
                                    contentDescription = stringResource(Res.string.chat_reply_cancel),
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                        }
                    }
                }
            }
            AttachmentStagingRow(
                files = stagedFiles,
                onRemove = onRemoveStagedFile,
                modifier = Modifier.padding(bottom = LocalAppSpacing.current.xs),
            )
            if (offlineHint != null) {
                Text(
                    text = offlineHint,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(start = LocalAppSpacing.current.sm6, bottom = LocalAppSpacing.current.sm6),
                )
            }
            if (quickActions.isNotEmpty()) {
                // §9.3 快捷指令芯片行：清单由调用方给（群会话才有），组件不判断场景。
                // 点一下 = 把命令字面量填进草稿（用户过目再发）；不自动发送 —— 免误触
                // 把 /stop 当 /status 发出去。取值与原型 .qrow 逐值对齐（28/12/12/10/8/4）。
                Row(
                    horizontalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.sm),
                    // 窄屏放不下四颗时**横向滚动**（原型 .qrow 的 flex 同为不换行）；
                    // 竖向换行会把「紧急停止」折成两行 —— 真机 1080w 抓到的形状。
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(bottom = LocalAppSpacing.current.sm6),
                ) {
                    quickActions.forEach { qa ->
                        Surface(
                            onClick = qa.onPick,
                            shape = MaterialTheme.shapes.medium,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            color = MaterialTheme.colorScheme.surface,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .heightIn(min = 28.dp)
                                    .padding(horizontal = LocalAppSpacing.current.md10),
                            ) {
                                Icon(
                                    painter = painterResource(qa.icon),
                                    contentDescription = null,
                                    modifier = Modifier.size(IconSizes.Inline),
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Spacer(Modifier.width(LocalAppSpacing.current.xs))
                                Text(
                                    text = stringResource(qa.label),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.xs),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Surface(
                    shape = RoundedCornerShape(22.dp),
                    // 用 surfaceVariant 而不是 M3 的 surfaceContainerHigh：后者在浅色下是
                    // 紫调容器色（主题只覆盖了 surface/surfaceVariant 这一层），
                    // 跟绿色主色和米白背景摆在一起像从别的应用里抠来的。
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.weight(1f),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(start = LocalAppSpacing.current.sm, end = LocalAppSpacing.current.xxs),
                    ) {
                        var mentionMenuOpen by remember { mutableStateOf(false) }
                        // 光标前正在打的那段 @ 输入（mentionQueryBeforeCursor 的产物）：
                        // 候选开着时它决定**过滤**；变成 null（@ 被删掉 / 跨过空白）就收起。
                        var mentionQuery by remember { mutableStateOf<String?>(null) }
                        val canMention = mentionTargets.isNotEmpty()

                        val field = Modifier
                            .weight(1f)
                            .padding(vertical = LocalAppSpacing.current.sm)
                            // 手指落回输入框 = 想打字了，表情与更多功能面板让位给键盘。
                            .onFocusChanged {
                                if (it.isFocused) {
                                    emojiOpen = false
                                    moreOpen = false
                                }
                            }
                        Box(modifier = field) {
                            BasicTextField(
                                value = fieldValue,
                                onValueChange = { next ->
                                    val previousText = fieldValue.text
                                    fieldValue = next
                                    onDraftChange(next.text)
                                    if (canMention) {
                                        // 刚敲入 '@'：开候选（与桌面端同一条判据）。
                                        if (next.text.length > previousText.length) {
                                            val cursor = next.selection.end
                                            if (cursor > 0 && next.text.getOrNull(cursor - 1) == '@') {
                                                mentionMenuOpen = true
                                            }
                                        }
                                        // 每次输入都重读光标前的 @ 片段：删掉 '@'（或跨过空白）
                                        // 后它变 null，候选**收起** —— 从前候选只开不收，
                                        // 删了 @ 也一直挂着盖住正文。
                                        val query = mentionQueryBeforeCursor(next.text, next.selection.end)
                                        if (mentionMenuOpen && query == null) {
                                            mentionMenuOpen = false
                                        }
                                        mentionQuery = if (mentionMenuOpen) query else null
                                    }
                                },
                                textStyle = MaterialTheme.typography.bodyLarge.copy(
                                    color = MaterialTheme.colorScheme.onSurface,
                                ),
                                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                                maxLines = 5,
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                                keyboardActions = KeyboardActions(onSend = {
                                    if (canSend) {
                                        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                        onSend()
                                    }
                                }),
                                modifier = if (focusRequester != null) Modifier.fillMaxWidth().focusRequester(focusRequester) else Modifier.fillMaxWidth(),
                                decorationBox = { inner ->
                                    Box {
                                        if (fieldValue.text.isEmpty()) {
                                            Text(
                                                text = stringResource(Res.string.chat_composer_hint),
                                                style = MaterialTheme.typography.bodyLarge,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        inner()
                                    }
                                },
                            )

                            if (canMention) {
                                // @所有人 的 token 也参与同一个插入函数（同一份拼装规则）。
                                val mentionAllToken = "@" + stringResource(Res.string.chat_mention_all)
                                // 按**光标前的前缀**过滤候选（[filterMentionTargets]）：
                                // 刚敲完 @ 给全体；@ 后打了字就只留匹配的 —— 不再不管打到
                                // 哪儿都把全部成员摊出来。
                                val query = mentionQuery.orEmpty()
                                val showMentionAll = mentionAllToken.removePrefix("@")
                                    .startsWith(query, ignoreCase = true)
                                val visibleTargets = filterMentionTargets(mentionTargets, query)
                                DropdownMenu(
                                    expanded = mentionMenuOpen,
                                    onDismissRequest = {
                                        mentionMenuOpen = false
                                        mentionQuery = null
                                    },
                                    modifier = Modifier.heightIn(max = 240.dp),
                                ) {
                                    MentionDropdownItems(
                                        visibleTargets = visibleTargets,
                                        showMentionAll = showMentionAll,
                                        mentionAllToken = mentionAllToken,
                                        onSelectMention = { token ->
                                            mentionMenuOpen = false
                                            mentionQuery = null
                                            val (nextText, nextCursor) = insertMention(
                                                text = fieldValue.text,
                                                start = fieldValue.selection.min,
                                                end = fieldValue.selection.max,
                                                token = token,
                                            )
                                            fieldValue = TextFieldValue(nextText, TextRange(nextCursor))
                                            onDraftChange(nextText)
                                        },
                                    )
                                }
                            }
                        }

                        // 表情排在输入框右侧内部：内置能力，随时插表情且不挤占外部按钮位置
                        AppIconButton(
                            iconVector = Icons.Outlined.EmojiEmotions,
                            contentDescription = stringResource(Res.string.chat_emoji),
                            onClick = {
                                if (emojiOpen) {
                                    emojiOpen = false
                                    focusRequester?.requestFocus()
                                } else {
                                    emojiOpen = true
                                    moreOpen = false
                                    focusManager.clearFocus()
                                }
                            },
                            // 不再显式压小：AppIconButton 的"档"就是触控目标（48dp，
                            // AppButtons.kt 的 KDoc）。表情/更多/发送是输入栏的三个高频
                            // 动作，36/44 的显式 size 把命中区压回了无障碍下限之下。
                            tone = if (emojiOpen) AppButtonTone.Primary else AppButtonTone.Neutral,
                        )
                    }
                }

                if (allCapabilities.isNotEmpty()) {
                    // 「+」号更多面板入口
                    AppIconButton(
                        icon = Res.drawable.ic_plus,
                        contentDescription = stringResource(Res.string.chat_more_actions),
                        onClick = {
                            if (moreOpen) {
                                moreOpen = false
                                focusRequester?.requestFocus()
                            } else {
                                moreOpen = true
                                emojiOpen = false
                                focusManager.clearFocus()
                            }
                        },
                        tone = if (moreOpen) AppButtonTone.Primary else AppButtonTone.Neutral,
                    )
                }

                AppIconButton(
                    icon = Res.drawable.ic_send,
                    contentDescription = stringResource(Res.string.chat_send),
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        onSend()
                    },
                    enabled = canSend,
                    // 全应用最高频动作：命中区不压回（默认 48dp 档）。
                    tone = AppButtonTone.Primary,
                    filled = true,
                )
            }
            // 产品级语汇裁决（ADR-022）：常态不提示，异常才说话。
            // - 计数「N / M 字符」过半才出现（上限规则在用户接近时才相关；超限红字永远出现）；
            // - 路由提示只在**例外路径**（改走 TCP）出现 —— 局域网直连是常态，
            //   常态路线不再常驻主界面（chat_route_udp 键随之退场）。
            // 外部传入的 [hintTrailing]（群聊媒体提示等功能性文案）不受此裁决影响。
            val byteLimit = if (onUdp) Protocol.TEXT_UDP_LIMIT else tcpLimit
            val showCounter = overLimit || bytes * 2 >= byteLimit
            val showTrailing = !overLimit && (hintTrailing != null || !onUdp)
            if (showCounter || showTrailing) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = LocalAppSpacing.current.sm6, end = LocalAppSpacing.current.xxs, top = LocalAppSpacing.current.xs),
                ) {
                    if (showCounter) {
                        Text(
                            text = if (overLimit) {
                                stringResource(Res.string.chat_byte_over, tcpLimit)
                            } else {
                                stringResource(Res.string.chat_byte_hint, bytes, byteLimit)
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = if (overLimit) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                    if (showTrailing) {
                        Spacer(Modifier.weight(1f))
                        if (showCounter) {
                            Spacer(Modifier.width(LocalAppSpacing.current.sm))
                        }
                        Text(
                            text = hintTrailing ?: stringResource(Res.string.chat_route_tcp),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            if (moreOpen && allCapabilities.isNotEmpty()) {
                ComposerMorePanel(
                    items = allCapabilities,
                    hint = toolsHint,
                    onPick = { item ->
                        item.onPick()
                        moreOpen = false
                    },
                    modifier = Modifier.padding(top = LocalAppSpacing.current.sm),
                )
            } else if (emojiOpen) {
                EmojiPalettePanel(
                    onPick = { emoji ->
                        val (text, caret) = insertEmoji(
                            text = fieldValue.text,
                            start = fieldValue.selection.min,
                            end = fieldValue.selection.max,
                            emoji = emoji,
                        )
                        // 光标停在表情后面，连着点几个表情是依次追加，不是每次都从头来。
                        fieldValue = TextFieldValue(text, TextRange(caret))
                        onDraftChange(text)
                    },
                    modifier = Modifier.padding(top = LocalAppSpacing.current.sm),
                )
            }
        }
    }
}

/**
 * 更多功能面板：点击输入栏「+」号后在下方展开。
 *
 * 采用 4 列网格展示所有可用能力（发文件、图片、PK、窗口震动、语音、历史搜索等）。
 * 每项由一个大图标卡片和单行标签组成，点击触发后自动收起面板。
 */
/** 更多面板的固定高（原型 `.composer .more-panel{--more-h:170px}`，relay.html:1359）。 */
private val ComposerPanelHeight = 170.dp

@Composable
internal fun ComposerMorePanel(
    items: List<ComposerCapability>,
    hint: String?,
    onPick: (ComposerCapability) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (items.isEmpty()) return
    Surface(
        shape = MaterialTheme.shapes.extraLarge,
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = modifier
            .fillMaxWidth()
            // 固定高 = 原型 `.composer .more-panel{--more-h:170px;height:var(--more-h)}`
            // （relay.html:1359，注释：2 行槽位；条目与提示语都不许撑高它）。
            // 此前随内容塌缩——只有 3 项时面板矮半截，与表情面板（托盘不塌缩）
            // 切换时整个输入区跳变（真机用户标注）。
            .height(ComposerPanelHeight),
    ) {
        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = LocalAppSpacing.current.sm, vertical = LocalAppSpacing.current.md),
        ) {
            if (hint != null) {
                Text(
                    text = hint,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = LocalAppSpacing.current.sm6, start = LocalAppSpacing.current.xs),
                )
            }
            val columns = 4
            items.chunked(columns).forEachIndexed { index, row ->
                if (index > 0) {
                    Spacer(Modifier.height(LocalAppSpacing.current.md))
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.xs),
                ) {
                    row.forEach { item ->
                        ComposerMoreItem(
                            item = item,
                            onClick = { onPick(item) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    repeat(columns - row.size) {
                        Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun ComposerMoreItem(
    item: ComposerCapability,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .clip(MaterialTheme.shapes.medium)
            .clickable(onClick = onClick)
            .padding(vertical = LocalAppSpacing.current.xs),
    ) {
        Surface(
            shape = MaterialTheme.shapes.large,
            color = MaterialTheme.colorScheme.surface,
            modifier = Modifier.size(54.dp),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    painter = painterResource(item.icon),
                    contentDescription = stringResource(item.label),
                    tint = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.size(IconSizes.Title),
                )
            }
        }
        Spacer(Modifier.height(LocalAppSpacing.current.xs))
        Text(
            text = stringResource(item.label),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
    }
}
