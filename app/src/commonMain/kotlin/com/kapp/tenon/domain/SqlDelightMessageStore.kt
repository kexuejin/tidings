// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import app.cash.sqldelight.db.SqlDriver
import com.kapp.tenon.core.nowMillis
import com.kapp.tenon.db.RelayDatabase
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.kapp.tenon.domain.model.DeliveryState
import com.kapp.tenon.domain.model.FileCardUi
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.domain.model.NoticeKind
import com.kapp.tenon.domain.model.NoticeDetail
import com.kapp.tenon.domain.model.hasVisibleText
import com.kapp.tenon.domain.model.parseThinkingContent

/**
 * 基于 SQLDelight + SQLite FTS5 (Trigram) 的消息持久化与全文检索存储。
 *
 * 核心特性：
 * 1. 结构化索引：基于 `conv_id + timestamp` 建立 B-Tree 索引，毫秒级快速加载；
 * 2. 全文检索：**有 fts5 的机器**上走 FTS5 `tokenize='trigram'`，支持高精度的中文连续字串与子串搜索，
 *    并提取高亮上下文片段；**没有 fts5 的机器**（Android 的框架 SQLite 就没有）自动退到 LIKE 子串匹配
 *    —— 语义一致，只是慢（见 [fts5] 与 `com.kapp.tenon.db.FtsTolerantSchema`）；
 * 3. 平滑迁移：首次使用若 SQLite 为空，自动从 [legacyStore]（旧版 JSON）拉取存量数据导入并清理旧文件，确保用户历史消息零丢失。
 */
class SqlDelightMessageStore(
    private val database: RelayDatabase,
    private val legacyStore: MessageStore? = null,
) : MessageStore {

    constructor(driver: SqlDriver, legacyStore: MessageStore? = null) : this(
        database = RelayDatabase(driver),
        legacyStore = legacyStore,
    )

    private val queries = database.relayDatabaseQueries

    /**
     * 本机 SQLite 有没有那个可用的 `MessageFts`（即有没有 fts5）。
     *
     * Android 的框架 SQLite 没编译 fts5：`com.kapp.tenon.db.FtsTolerantSchema` 会把
     * `MessageFts` 那几条 DDL 跳过，于是这张虚拟表根本不存在，FTS 那几条查询会抛
     * `no such table`。功能上不受影响 —— 到处都有 `runCatching` 退到 LIKE 的兜底 ——
     * 但用户每敲一个字就白抛一次异常，所以探一次记住结论。
     *
     * 用 `limit = 0` 探：查询只要能**准备出来**就说明表在，不需要取回任何行。
     * 探针串写成带引号的短语，保证在真有 fts5 的机器上也是一句合法 FTS 查询。
     */
    private val fts5: Boolean by lazy {
        runCatching {
            queries.searchMessages(query = "\"$FTS_PROBE\"", limit = 0L).executeAsList()
        }.isSuccess
    }

    override fun load(): Map<String, List<MessageUi>> = loadInternal(null)

    override fun loadRecent(limitPerConversation: Int): Map<String, List<MessageUi>> =
        loadInternal(limitPerConversation)

    override fun loadOlder(convId: String, beforeSeq: Long, limit: Int): List<MessageUi> =
        queries.selectMessagesBefore(convId, beforeSeq, limit.toLong()).executeAsList()
            // 与 loadRecent 同一种排序，调用方可以直接插到窗口头部。
            .map { it.toUi() }
            .sortedBy { it.at }

    override fun loadSummaries(): List<ConversationSummaryRow> =
        queries.selectAllConversationSummaries().executeAsList().mapNotNull { row ->
            // **自愈：预览为 null 的行重算一次。**
            //
            // 老库里 agent 事件流的零正文帧占住了"最新一条"，摘要于是写成 preview=null
            // ——会话列表把它画成「还没聊过，打个招呼」，哪怕上面有上百条真消息。
            // 只对 null 行重算（正常行零代价），重算后若整个会话没有可见消息，
            // refreshSummary 会把这行删掉（返回 null 即从列表里消失）。
            if (row.last_text_preview != null) {
                row.toSummaryRow()
            } else {
                refreshSummary(row.conv_id)
                queries.selectConversationSummary(row.conv_id).executeAsOneOrNull()?.toSummaryRow()
            }
        }

    /** 看板卡 rev 台账（root cause #3）：与消息窗口无关，直接读 BoardCardRev 表。 */
    override fun loadBoardCardRev(cardId: String): Int? =
        queries.selectBoardCardRev(cardId).executeAsOneOrNull()?.toInt()

    /** 台账写侧：INSERT OR REPLACE 无 FTS 触发器牵连（该表不在 docsize 恒等不变量内）。 */
    override fun saveBoardCardRev(cardId: String, rev: Int) {
        queries.upsertBoardCardRev(cardId, rev.toLong(), nowMillis())
    }

    override fun updateCardContent(
        questId: String,
        newJsonContent: String,
        status: String,
        expectedRev: Long
    ): Boolean {
        var changed = false
        queries.transaction {
            queries.updateCardPayloadByQuestId(
                cardPayload = newJsonContent,
                rev = expectedRev,
                status = status,
                questId = questId
            )
            val changes = queries.selectChanges().executeAsOne()
            changed = changes > 0
        }
        return changed
    }

    override fun bindPendingNoteToQuest(
        clientToken: String,
        questId: String,
        newJsonContent: String,
        status: String,
        rev: Long
    ): Boolean {
        var changed = false
        queries.transaction {
            queries.bindClientTokenToQuest(
                questId = questId,
                rev = rev,
                cardPayload = newJsonContent,
                status = status,
                clientToken = clientToken
            )
            val changes = queries.selectChanges().executeAsOne()
            changed = changes > 0
        }
        return changed
    }

    /** quest 卡片行读侧（走 index_message_quest_id 索引；rev 最高的现役行）。 */
    override fun questCardRow(questId: String): QuestCardRow? =
        queries.selectQuestCardByQuestId(questId).executeAsOneOrNull()?.let { row ->
            QuestCardRow(
                convId = row.conv_id,
                senderId = row.sender_id,
                questRev = row.quest_rev ?: 0L,
                agentState = row.agent_state,
                // schema 注释的既定契约：card_payload NULL（老消息 / 未刷新）时消费方
                // 回退读 card_json。宿主侧的 quest 卡正是这个形态——派单侧建卡走通用
                // 持久化（card_json），quest 专属列只有翻面路径才写。不回退 = 对账
                // 响应把宿主自己的卡全部判成「没有快照」，派单端永远收不到终态
                // （真机实测：candidates=0 → page 空 → 手机卡停在进行中）。
                cardPayload = row.card_payload ?: row.card_json,
            )
        }

    /** 本机全部 quest 档位（rev 降序全取，调用方按 questId 去重 —— 见 SQL 侧注释）。 */
    override fun questRows(): List<QuestRowLite> {
        val best = LinkedHashMap<String, QuestRowLite>()
        for (row in queries.selectQuestRows().executeAsList()) {
            val questId = row.quest_id ?: continue
            if (best.containsKey(questId)) continue
            best[questId] = QuestRowLite(
                questId = questId,
                rev = row.quest_rev ?: 0L,
                senderId = row.sender_id,
            )
        }
        return best.values.toList()
    }

    /**
     * 按库里的真实状态重算一个会话的摘要。
     *
     * 为什么是「重算」而不是「增量维护 last_message_id」：增量维护要在每条写入路径上
     * 都记得更新（包括删除、清会话、剪枝），漏一处就是「预览停在旧消息」——
     * 而那类缺陷只在真机上、只在某个特定操作后才出现。重算走 (conv_id, seq) 索引，
     * 一个会话一次查询，代价可以忽略，换来「永远不会不同步」。
     */
    private fun refreshSummary(convId: String) {
        // 最新一条**看得见**的消息。多取 20 行是为了跳过 agent 事件流留下的零正文行
        // （判据只有 `hasRenderableContent` 一份，row 侧的映射见 [hasRenderableContent]）。
        val latest = queries.selectLatestMessageOfConv(convId).executeAsList()
            .firstOrNull { it.hasRenderableContent() }
        if (latest == null) {
            // 这个会话已经没有消息了：摘要也得跟着消失，否则列表里会留下一个空行。
            queries.deleteConversationSummary(convId)
            return
        }
        queries.upsertConversationSummary(
            conv_id = convId,
            last_message_id = latest.id,
            // 预览与内存路径共用**同一份**派生（[conversationPreviewOf]）：库里的 text
            // 带 `<think>` 推理包装（见 toRowValues），不清洗就会在重启后把推理原文
            // 漏进列表预览；文件消息的正文是空串，不读 file_json 就会落成 null，
            // 界面画成「还没聊过，打个招呼」—— 重启前明明显示的是文件名；工单卡片
            // 优先解析最新卡片载荷（card_payload ?: card_json）生成人读摘要。
            last_text_preview = conversationPreviewOf(
                text = latest.text,
                fileName = decodeFileCard(latest.file_json)?.name,
                cardJson = latest.card_payload ?: latest.card_json,
            ),
            last_message_at = latest.timestamp,
            last_message_is_mine = if (latest.mine == 1L) 1L else 0L,
        )
    }

    /**
     * [limitPerConversation] 为 null 时读全部（[load]），否则每个会话只读最近 N 条。
     *
     * 为什么按会话逐个查、而不是一条窗口函数查全表：Android 的框架 SQLite 在旧版本
     * 上没有 `row_number()`，而分页路径一旦抛异常，用户看到的是「历史全没了」。
     * 会话是几十的量级，逐个查（各走 `message_conv_seq` 索引）代价可以忽略。
     */
    private fun loadInternal(limitPerConversation: Int?): Map<String, List<MessageUi>> {
        val convIds = queries.selectDistinctConvIds().executeAsList()
        if (convIds.isNotEmpty()) {
            // SQLite 已经是事实源：旧版 JSON 镜像的历史使命结束，退役（删文件 + 停写）。
            retireLegacyMirror()
            val result = LinkedHashMap<String, List<MessageUi>>(convIds.size)
            for (convId in convIds) {
                val rows = if (limitPerConversation == null) {
                    queries.selectMessagesByConv(convId).executeAsList()
                } else {
                    // ORDER BY seq DESC LIMIT N —— 取的是**最近**的 N 条（新消息永远进窗口）。
                    queries.selectRecentMessages(convId, limitPerConversation.toLong()).executeAsList()
                }
                if (rows.isEmpty()) continue
                // 与 load() 的老行为一致：组内按时间升序（UI 直接按这个顺序画）。
                //
                // **这里不过滤"画不出东西的消息"**：存储层的契约是"忠实记录发生过什么"
                // （见 FileMessageStoreTest 对排队/失败空正文的断言）。空帧的拦截在
                // 写入侧（`handleAppendMessage` 的 `hasRenderableContent`），历史空行
                // 由界面自己的空气泡防线挡掉；摘要另有判据（`selectLatestMessageOfConv`）。
                result[convId] = rows.map { it.toUi() }.sortedBy { it.at }
            }
            return result
        }

        // SQLite 为空：尝试从旧版快照平滑迁移
        val legacy = legacyStore?.load().orEmpty()
        if (legacy.isNotEmpty()) {
            save(legacy)
            runCatching { legacyStore?.clear() }
            // 迁移完成：镜像退役。不退役的话 save() 会立刻把刚 clear 掉的文件再写回去，
            // 然后每个会话每次写入都全量重写 4 MB —— 纯写放大。
            retireLegacyMirror()
            return legacy
        }

        return emptyMap()
    }

    /**
     * 旧版 JSON 镜像（messages.json）的**退役开关**。
     *
     * 镜像唯一的用途是 SQLite 为空时的一次性迁移（[loadInternal] 的 legacy 分支）；
     * SQLite 一旦有数据，它就是纯写放大（真机 6656 条 / 4 MB，每次 save 整份重编码 +
     * 落盘，比 SQLite 那几行贵一个数量级）。所以：
     *
     * - 首次观察到 SQLite 非空（含迁移成功）即退役：删镜像文件、停写；
     * - 退役后 [save] 不再维护镜像 —— SQLite 是唯一事实源。
     *
     * 为什么保留「删除也标脏」的历史注释不删：退役前的窗口里它仍然成立（镜像留在盘上
     * 的那段时间不许撒谎）。
     */
    private var mirrorRetired = false

    private fun retireLegacyMirror() {
        if (mirrorRetired) return
        mirrorRetired = true
        mirrorDirty = false
        runCatching { legacyStore?.clear() }
    }

    /**
     * 旧版 JSON 镜像需要重写。
     *
     * 为什么用一个脏标记而不是"每次 save 都写"：那份镜像有 4 MB（真机 6656 条），
     * 每次 save 都整份重编码 + 落盘，比 SQLite 那几行贵一个数量级。
     *
     * 为什么删除也要把它标脏：删除走的是显式 deleteMessage，**不经过** save ——
     * 只按"有没有 upsert"判断的话，镜像会永远留着已删消息，变成一份撒谎的导出
     * （而 SQLite 为空时 load() 会拿它做一次性迁移，等于把删掉的消息复活）。
     */
    private var mirrorDirty = false

    override fun save(threads: Map<String, List<MessageUi>>) {
        var changed = false
        // 事务前库里有没有行 —— 出了事务块还要用（镜像退役判据，见 save 尾部）。
        var dbHadRows = false
        // 这一趟动过哪些会话 —— 只重算这些的摘要（会话数几十，全量重算也不贵，
        // 但按 touched 来更诚实：没动的会话没有任何理由被重写）。
        val touched = HashSet<String>()
        queries.transaction {
            // **这里不再按"快照里没有"反推删除。**
            //
            // 旧实现在这里扫全表、把"内存里没有的 id"整条 DELETE 掉。它当时是对的
            // （内存就是全部历史），但一旦内存只保留一个**窗口**，这条反推就会把
            // 窗口之外的历史整批删掉 —— 那不是性能问题，是数据丢失。
            //
            // 所以删除改成**调用方显式说出来**（deleteMessage / deleteConversation /
            // clear），save() 只做 upsert。这也顺带把「删了还在」那类缺陷的
            // 责任放回唯一的删除入口，而不是靠一次全表比对去猜。
            //
            // 这次查询仍然要留：它给出"库里现在长什么样"，用来判断每条消息有没有变。
            val existing = queries.selectAllMessages().executeAsList().associateBy { it.id }
            dbHadRows = existing.isNotEmpty()
            for ((peerId, list) in threads) {
                for (message in list) {
                    // 这一条相对库里那一行有没有变化。没变就整条跳过：
                    // 不删索引、不重写行、不改 FTS、不取号。
                    //
                    // 判据与写入**共用同一份 values**（见 toRowValues），所以两者
                    // 不可能各说各话 —— 若比对用的是另一套表达式，改了一个字段而
                    // 漏改另一个，症状会是"某些改动永远存不进去"，而且只在真机上。
                    val values = message.toRowValues(peerId)
                    val row = existing[message.id]
                    // seq 也要求非空：迁移后理论上都有值，但万一有遗留的 NULL，
                    // 跳过它就等于让它永远从分页里消失，所以这里宁可重写一次。
                    if (row != null && row.seq != null && row.matches(values)) continue
                    val storable = message.toStorable()
                    // 同 id 重写时，`INSERT OR REPLACE` 的**隐式删除不触发 DELETE 触发器**，
                    // 旧 FTS 条目会留下来 —— 真机上这条把索引写到 4,554,999 行、库长到 21 GB
                    // （见 RelayDatabase.sq 里那三条触发器的 KDoc）。所以先显式删掉旧索引条目，
                    // 再写新行；两句在同一个事务里，中途崩不会留下半套。
                    //
                    // 必须包 runCatching：**没有 fts5 的机器上这张表根本不存在**（Android 框架
                    // SQLite，见 FtsTolerantSchema），那时这一句会抛 no such table。吞掉它是
                    // 正确的 —— 那种机器本来就没有索引要维护，而写消息本身不能被它带崩。
                    runCatching { queries.insertMessageDropStaleIndex(storable.id) }
                    // seq：会话内游标。**不能省成 NULL**（NULL 会让这条消息在所有
                    // `seq < ?` / `seq > ?` 的分页查询里都消失），也不能靠 INSERT 自己算：
                    // INSERT OR REPLACE 是 DELETE + INSERT，旧行的 seq 会被一起删掉。
                    //
                    // 取号规则「该会话当前 MAX(seq)+1」对**新消息**是对的；对**重写同一 id**
                    // 却会把它挪到队尾 —— 一条 10:00 的消息改了交付状态就跳到 23:00 的位置，
                    // 聊天记录会自己乱序。所以已存在的 id 必须**沿用原 seq**。
                    //
                    // 原 seq 直接从上面那次 selectAllMessages 的索引里取（row?.seq），
                    // 不再每行单发一条 selectSeqById：6656 行就是 6656 次查询，
                    // 而那份数据整份已经在内存里了。
                    val seq: Long = row?.seq ?: queries.nextSeqForConv(storable.peerId).executeAsOne()
                    queries.insertMessage(
                        id = storable.id,
                        conv_id = values.convId,
                        peer_id = values.peerId,
                        sender_id = values.senderId,
                        mine = values.mine,
                        text = values.text,
                        timestamp = values.timestamp,
                        delivery = values.delivery,
                        notice = values.notice,
                        notice_detail = values.noticeDetail,
                        file_json = values.fileJson,
                        screen_json = values.screenJson,
                        agent_session_id = values.agentSessionId,
                        agent_session_title = values.agentSessionTitle,
                        seq = seq,
                        card_json = values.cardJson,
                        agent_state = values.agentState,
                        card_payload = values.cardPayload,
                        quest_id = values.questId,
                        quest_rev = values.questRev,
                        client_token = values.clientToken,
                    )
                    changed = true
                    touched += values.convId
                }
            }
            // 摘要按库里的真实状态重算（不是增量维护 last_message_id）：
            // 增量维护要在每条写入/删除路径上都记得更新，漏一处就是「预览停在旧消息」。
            for (convId in touched) refreshSummary(convId)
        }
        // 镜像的生死判据是**库的事实**，不是"load 有没有被调过"：
        // - 库里已有数据 ⇒ SQLite 已是事实源，镜像退役（删文件 + 停写）—— 那是纯写放大
        //   （真机 6656 条 / 4 MB，每次 save 整份重编码 + 落盘）；
        // - 库还是空的（升级用户的首笔写入）⇒ 保持旧行为写镜像：load 的迁移分支
        //   （SQLite 为空时）此刻还没跑，此刻删文件会把还没迁的历史一起删掉。
        // 退役由 retireLegacyMirror 的幂等保证只做一次。
        if (dbHadRows) {
            retireLegacyMirror()
        } else if (changed || mirrorDirty) {
            mirrorDirty = false
            runCatching { legacyStore?.save(threads) }
        }
    }

    override fun deleteMessage(id: String) {
        queries.transaction {
            // 先拿到它属于哪个会话：删掉之后就查不到了，而摘要必须跟着重算。
            val convId = queries.selectConvIdOfMessage(id).executeAsList().firstOrNull()
            // 一条真正的 DELETE：会激活 message_after_delete，由它按 FTS5 的 delete 命令
            // 把索引条目一并移除。**不要**再手写一次索引清理 —— 那是第二条真相来源，
            // 两次删除会让虚拟表与实际内容不一致（实测抛 SQLITE_CORRUPT_VTAB）。
            queries.deleteMessage(id)
            // 删掉的可能正是最后一条 ⇒ 预览要退回上一条；删空了 ⇒ 摘要行自己消失。
            if (convId != null) refreshSummary(convId)
        }
        mirrorDirty = true
    }

    override fun deleteConversation(convId: String) {
        queries.transaction {
            queries.clearConv(convId)
            // 会话已经空了，refreshSummary 会把摘要行删掉（否则列表里留一个空行）。
            refreshSummary(convId)
        }
        mirrorDirty = true
    }

    override fun clear() {
        queries.clearAll()
        runCatching { legacyStore?.clear() }
    }

    override fun search(query: String, limit: Long): List<MessageSearchResult> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()

        // 两条不走 FTS5 的理由：
        // 1. SQLite FTS5 trigram 索引以 3 字符为最小 token，1~2 个字符的词（如单个汉字）匹配不到；
        // 2. 这台机器的 SQLite 干脆没有 fts5（Android 框架 SQLite 就是），`MessageFts` 不存在。
        // 两种都退到 LIKE 子串匹配 —— 慢，但语义与 trigram 的子串匹配一致。
        if (trimmed.length < 3 || !fts5) {
            val pattern = "%$trimmed%"
            return runCatching {
                queries.searchMessagesLike(pattern = pattern, limit = limit).executeAsList().map { row ->
                    row.toSearchResult()
                }
            }.getOrDefault(emptyList())
        }

        // 转义双引号以防语法注入
        val sanitized = trimmed.replace("\"", "\"\"")
        val ftsQuery = "\"$sanitized\""

        return runCatching {
            queries.searchMessages(query = ftsQuery, limit = limit).executeAsList().map { row ->
                row.toSearchResult()
            }
        }.getOrElse {
            // 兜底降级：若 FTS 语法解析异常，降级回退到 LIKE 模糊匹配
            val pattern = "%$trimmed%"
            runCatching {
                queries.searchMessagesLike(pattern = pattern, limit = limit).executeAsList().map { row ->
                    row.toSearchResult()
                }
            }.getOrDefault(emptyList())
        }
    }

    override fun searchInConversation(
        convId: String,
        query: String,
        filter: HistorySearchFilter,
        limit: Long,
    ): List<MessageSearchResult> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()

        // 「只看带附件的」这一档：图片与文件两档都要附件，只有「全部」不要。
        // 把它落成一个整数参数交给 SQL，而不是取回来在 Kotlin 里按 kind 过滤 ——
        // 后者会让 LIMIT 先作用在未筛的结果上（见 MessageStore.searchInConversation 的注释）。
        val hasFile = if (filter.kind == HistorySearchKind.All) 0L else 1L

        val fromAt = filter.fromAt
        val toAt = filter.toAt
        val pattern = "%$trimmed%"

        val rawResults = if (trimmed.length < 3 || !fts5) {
            runCatching {
                queries.searchMessagesInConvLike(
                    convId = convId,
                    pattern = pattern,
                    fromAt = fromAt,
                    toAt = toAt,
                    hasFile = hasFile,
                    limit = limit,
                ).executeAsList().map { it.toSearchResult() }
            }.getOrDefault(emptyList())
        } else {
            val sanitized = trimmed.replace("\"", "\"\"")
            val ftsQuery = "\"$sanitized\""

            val textHits = runCatching {
                queries.searchMessagesInConv(
                    query = ftsQuery,
                    convId = convId,
                    fromAt = fromAt,
                    toAt = toAt,
                    hasFile = hasFile,
                    limit = limit,
                ).executeAsList().map { it.toSearchResult() }
            }.getOrElse {
                runCatching {
                    queries.searchMessagesInConvLike(
                        convId = convId,
                        pattern = pattern,
                        fromAt = fromAt,
                        toAt = toAt,
                        hasFile = hasFile,
                        limit = limit,
                    ).executeAsList().map { it.toSearchResult() }
                }.getOrDefault(emptyList())
            }

            // 文件消息的 text 通常为空串，FTS5 未建立其分词索引；补充按文件名 LIKE 检索的结果
            val fileHits = runCatching {
                queries.searchMessagesInConvLike(
                    convId = convId,
                    pattern = pattern,
                    fromAt = fromAt,
                    toAt = toAt,
                    hasFile = 1L,
                    limit = limit,
                ).executeAsList().map { it.toSearchResult() }
            }.getOrDefault(emptyList())

            (textHits + fileHits)
                .distinctBy { it.id }
                .sortedByDescending { it.timestamp }
                .take(limit.toInt())
        }

        return rawResults.filter { result ->
            when (filter.kind) {
                HistorySearchKind.All -> true
                HistorySearchKind.Image -> result.isImage
                HistorySearchKind.File -> result.fileName != null && !result.isImage
            }
        }
    }

    override fun searchGrouped(query: String, limit: Long): List<ConversationSearchGroup> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()

        if (trimmed.length < 3 || !fts5) {
            val pattern = "%$trimmed%"
            return runCatching {
                queries.searchMessagesGroupedLike(pattern = pattern, limit = limit).executeAsList()
                    .map { it.toGroup() }
            }.getOrDefault(emptyList())
        }

        val sanitized = trimmed.replace("\"", "\"\"")
        val ftsQuery = "\"$sanitized\""

        return runCatching {
            queries.searchMessagesGrouped(query = ftsQuery, limit = limit).executeAsList()
                .map { it.toGroup() }
        }.getOrElse {
            val pattern = "%$trimmed%"
            runCatching {
                queries.searchMessagesGroupedLike(pattern = pattern, limit = limit).executeAsList()
                    .map { it.toGroup() }
            }.getOrDefault(emptyList())
        }
    }

    override fun searchFiles(query: String, limit: Long): List<MessageSearchResult> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()
        val pattern = "%$trimmed%"
        return runCatching {
            queries.searchFileMessages(pattern = pattern, limit = limit).executeAsList().map { row ->
                // 这一段的命中判据是**文件名**，而 `file_json` 整块都进了 LIKE
                // （见 .sq 里 searchFileMessages 的注释），所以这里必须再核一遍名字：
                // 不核的话，一个路径里带关键词的文件也会命中，而用户看到的
                // 是一个文件名跟关键词毫无关系的文件。
                val card = row.file_json
                    .let { runCatching { MessageStore.json.decodeFromString<FileCardUi>(it) }.getOrNull() }
                    ?: return@map null
                if (!card.name.contains(trimmed, ignoreCase = true)) return@map null
                MessageSearchResult(
                    id = row.id,
                    convId = row.conv_id,
                    peerId = row.conv_id,
                    senderId = null,
                    mine = false,
                    timestamp = row.timestamp,
                    snippetText = card.name,
                    fileName = card.name,
                    isImage = mediaKindOf(card) == MediaKind.Image,
                )
            }.filterNotNull()
        }.getOrDefault(emptyList())
    }

    private companion object {
        /**
         * 只为探"`MessageFts` 在不在"用的一句合法 FTS 短语，永远匹配不到东西（见 [fts5]）。
         */
        const val FTS_PROBE = "__relay_fts5_probe__"
    }
}

private fun com.kapp.tenon.db.MessageEntity.toUi(): MessageUi {
    val (parsedReasoning, cleanedText) = parseThinkingContent(text)
    return MessageUi(
        id = id,
        peerId = conv_id,
        mine = mine == 1L,
        text = cleanedText,
        at = timestamp,
        // seq 带进内存：向上翻页靠它当游标（时间戳在同毫秒下会重复/漏）。
        seq = seq,
        delivery = delivery?.let { runCatching { DeliveryState.valueOf(it) }.getOrNull() },
        senderId = sender_id,
        notice = notice?.let { runCatching { NoticeKind.valueOf(it) }.getOrNull() },
        // 解不出来就当没有细节：渲染端会退回中性文案，不会因为一条坏数据画不出通知。
        noticeDetail = notice_detail?.let {
            runCatching { MessageStore.json.decodeFromString(NoticeDetail.serializer(), it) }.getOrNull()
        },
        file = null,
        // 屏幕协助记录**是**读回来的（与 `file` 相反）：它是本地历史，重启之后卡片还得在。
        // 解析失败当"不是屏幕协助记录"（`parseScreenRecordUi` 返回 null），不抛 —— 与
        // `decodeFileCard` 同一条规矩：老记录里可能有新版本不认识的形状，
        // 整条消息因此读不出来比少一张卡糟得多。
        screen = screen_json?.let { parseScreenRecordUi(it) },
        reasoning = parsedReasoning,
        // **会话归属读回来**：聊天流的分段线靠它判（`sessionIdOf`）。
        //
        // 缺这一行，重启后所有分段线都会消失（字段是分段线的唯一来源，id 前缀回退已随债#1 删除）
        // 手机端连那条回退都没有（转发进群的消息 id 是信封 UUID）。
        // 老库这一列是 NULL（迁移补列、不回填）：那确实不知道，与「这条不属于任何会话」
        // 是同一档，`sessionIdOf` 会继续退回 id 前缀那条旧判据。
        agentSessionId = agent_session_id,
        agentSessionTitle = agent_session_title,
        // 卡片与执行状态**读回来**：原位刷新的折叠键（cardId/rev）与状态徽标跨重启存活。
        // 解析失败当「这条没有卡片」（runCatching），不让一条坏 JSON 拖死整条消息 ——
        // 与 screen / noticeDetail 同一条规矩。
        // T-2d 读侧（D-021 两列分工）：card = card_json（首帧原文，永不被刷新覆盖）；
        // cardPayload = card_payload（最新 rev 载荷，NULL = 从未刷新）。渲染层统一走
        // MessageUi.renderCard（= cardPayload ?: card），不直读两字段。
        card = card_json?.let {
            runCatching { MessageStore.json.parseToJsonElement(it) as? kotlinx.serialization.json.JsonObject }.getOrNull()
        },
        cardPayload = card_payload?.let {
            runCatching { MessageStore.json.parseToJsonElement(it) as? kotlinx.serialization.json.JsonObject }.getOrNull()
        },
        agentState = agent_state,
        questId = quest_id,
        questRev = quest_rev,
        clientToken = client_token,
    )
}

/**
 * `ConversationSummary` 表的一行 → 域模型。两处读（全量 / 单条自愈后重读）共用一份映射，
 * 免得"自愈那条"和其它行形状不同（列名漂了只有一处会红）。
 */
private fun com.kapp.tenon.db.ConversationSummary.toSummaryRow(): ConversationSummaryRow =
    ConversationSummaryRow(
        convId = conv_id,
        lastMessageId = last_message_id,
        lastTextPreview = last_text_preview,
        lastMessageAt = last_message_at,
        lastMessageIsMine = last_message_is_mine == 1L,
    )

/**
 * `selectLatestMessageOfConv` 的一行在会话流里**画得出东西**吗？
 *
 * 与 `MessageUi.hasRenderableContent` 是同一条判据的 row 侧版本：正文可见（零宽字符不算）
 * 或带着文件卡 / 通知 / 屏幕卡 / 声明卡。agent 事件流的零正文帧两条都不满足 ⇒ 摘要
 * 跳过它们，继续往更早找 —— 否则最新一帧是空的时候，会话列表会写「还没聊过，打个招呼」。
 */
private fun com.kapp.tenon.db.SelectLatestMessageOfConv.hasRenderableContent(): Boolean =
    hasVisibleText(text) || file_json != null || notice != null ||
        screen_json != null || card_json != null || card_payload != null

/**
 * 把「最后一条消息」折算成**会话列表预览**的那一句话 —— 摘要派生的**唯一**入口。
 *
 * 为什么必须是同一个函数：会话列表的预览有两个互为备份的来源 ——
 * 落库时的 [SqlDelightMessageStore.refreshSummary]（重启后列表靠它）与内存路径
 * （`RelayStateWriter.commit` / `RelayUiState.conversations` 的兜底，新消息刚到、
 * 落盘还没完成时靠它）。两边各写一遍就已经分叉过一次：库里那份取的是**原始 text**，
 * 而 `[P0]` 两个真身都出在「库里那份」上 ——
 * ① 带 reasoning 的消息落库时是 `"<think>\n…\n</think>\n" + 正文`（见 [MessageRowValues.text]
 * 的写法），直接取原始 text 就把推理原文漏进列表预览；
 * ② 文件消息的正文是空串，文件名在 `file_json` 列里，不取它就落成 null，
 * 界面画成「还没聊过，打个招呼」—— 重启前明明显示的是文件名；
 * ③ 工单卡片消息的 text 往往是调试日志（如 `任务 [task-89] rev3 · working`），
 * 直接取 raw text 会暴露机器日志；解析 card_payload / card_json 提取标题与状态人读文案。
 * 三条调用点都走这里，「摘要怎么生成」就没有第二份写法可以漂移。
 *
 * 规则：
 * 1. 优先解析卡片载荷（card / cardJson），生成 `[工单] $title · $stateLabel` 人话摘要；
 * 2. 正文先剥 `<think>` 推理包装（与读回路径 [parseThinkingContent] 是同一把刀）——
 *    推理是聊天流里折叠展示的，不是给列表预览的；
 * 3. 剥完为空（文件消息 / 纯推理 / 空串）退回文件名；连文件名都没有才是 null
 *    （null = 界面画「还没聊过」。这一格必须能区分「没聊过」与「聊了但没正文」，
 *    所以空串不能折成某句文案 —— 文案归 UI 层）。
 */
internal fun conversationPreviewOf(
    text: String,
    fileName: String?,
    cardJson: String? = null,
): String? {
    val cardPreview = extractCardPreview(cardJson)
    if (cardPreview != null) return cardPreview
    val (_, cleaned) = parseThinkingContent(text)
    return cleaned.takeIf { it.isNotBlank() } ?: fileName?.takeIf { it.isNotBlank() }
}

internal fun conversationPreviewOf(
    text: String,
    fileName: String?,
    card: JsonObject?,
): String? {
    val cardPreview = extractCardPreview(card)
    if (cardPreview != null) return cardPreview
    val (_, cleaned) = parseThinkingContent(text)
    return cleaned.takeIf { it.isNotBlank() } ?: fileName?.takeIf { it.isNotBlank() }
}

internal fun extractCardPreview(cardJson: String?): String? {
    if (cardJson.isNullOrBlank()) return null
    val json = runCatching {
        MessageStore.json.parseToJsonElement(cardJson) as? JsonObject
    }.getOrNull() ?: return null
    return extractCardPreview(json)
}

internal fun extractCardPreview(card: JsonObject?): String? {
    if (card == null || card.isEmpty()) return null
    val title = (card["title"] as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
        ?: (card["taskTitle"] as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
    val state = (card["state"] as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
        ?: (card["status"] as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
    val cardId = (card["cardId"] as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }

    return when {
        title != null && state != null -> "[Card] $title · $state"
        title != null -> "[Card] $title"
        cardId != null && state != null -> "[Card] $cardId · $state"
        state != null -> "[Card] $state"
        cardId != null -> "[Card] $cardId"
        else -> null
    }
}

/**
 * 把 `file_json` 解回 [FileCardUi]。
 *
 * 解不出来当没有附件，而不是抛：这一列是**跨版本**留下来的，老记录里可能有
 * 新版本不认识的形状，整条搜索因此失败比少一个附件名糟得多。
 * 与 `toUi()` 对同一列的处理保持一致。
 */
private fun decodeFileCard(fileJson: String?): FileCardUi? =
    fileJson?.let { runCatching { MessageStore.json.decodeFromString<FileCardUi>(it) }.getOrNull() }

/**
 * FTS 路径与 LIKE 路径的列名不同（前者是 `MessageEntity.xxx` 的限定名，后者是裸名），
 * 但两者选出的**列集合完全一样**，所以这里收两个重载而不是四份复制粘贴。
 *
 * 附件那两个派生字段（[MessageSearchResult.fileName] / [MessageSearchResult.isImage]）
 * 从这里一处算出来：会话内与全局两条路径对"这条命中长什么样"必须同源，
 * 各算一遍的结果是同一个文件在会话内搜索里有图标、在全局搜索里没有。
 */
private fun com.kapp.tenon.db.SearchMessages.toSearchResult(): MessageSearchResult =
    toSearchResult(id, conv_id, peer_id, sender_id, mine, timestamp, snippetText, file_json)

private fun com.kapp.tenon.db.SearchMessagesLike.toSearchResult(): MessageSearchResult =
    toSearchResult(id, conv_id, peer_id, sender_id, mine, timestamp, snippetText, file_json)

private fun com.kapp.tenon.db.SearchMessagesInConv.toSearchResult(): MessageSearchResult =
    toSearchResult(id, conv_id, peer_id, sender_id, mine, timestamp, snippetText, file_json)

private fun com.kapp.tenon.db.SearchMessagesInConvLike.toSearchResult(): MessageSearchResult =
    toSearchResult(id, conv_id, peer_id, sender_id, mine, timestamp, snippetText, file_json)

private fun toSearchResult(
    id: String,
    convId: String,
    peerId: String,
    senderId: String?,
    mine: Long,
    timestamp: Long,
    snippetText: String?,
    fileJson: String?,
): MessageSearchResult {
    val card = decodeFileCard(fileJson)
    return MessageSearchResult(
        id = id,
        convId = convId,
        peerId = peerId,
        senderId = senderId,
        mine = mine == 1L,
        timestamp = timestamp,
        // 文件消息的 text 是空串，所以 FTS 的 snippet() 对它也是空的 ——
        // 退回文件名，否则会话内搜到一个文件会显示成一行空白（原型 HITS 里
        // 那两行文件命中的 t1 正是文件名）。
        snippetText = snippetText?.takeIf { it.isNotBlank() } ?: card?.name.orEmpty(),
        fileName = card?.name,
        isImage = card != null && mediaKindOf(card) == MediaKind.Image,
    )
}

private fun com.kapp.tenon.db.SearchMessagesGrouped.toGroup(): ConversationSearchGroup =
    // `latestAt` 在生成的类型里是 `Long?`，因为 SQLite 的 `MAX()` 在**空分组**上返回 NULL。
    // 这里 `GROUP BY conv_id` 保证了每个分组至少有一行，所以它实际不会为空 ——
    // 但类型上不能假装，兜 0 而不是 `!!`：真出现空分组时按"很久以前"排到末尾，
    // 比让整个搜索抛异常好。
    ConversationSearchGroup(
        convId = conv_id,
        matchCount = matchCount.toInt(),
        latestAt = latestAt ?: 0L,
        latestText = latestText.orEmpty(),
    )

private fun com.kapp.tenon.db.SearchMessagesGroupedLike.toGroup(): ConversationSearchGroup =
    ConversationSearchGroup(
        convId = conv_id,
        matchCount = matchCount.toInt(),
        latestAt = latestAt ?: 0L,
        latestText = latestText.orEmpty(),
    )

/**
 * 一条消息**将要**写进 MessageEntity 的那一组列值（不含 seq —— 它是身份，不是内容）。
 *
 * 存在的唯一理由：**比对与写入必须是同一份逻辑**。
 * save() 要靠「这一行有没有变」决定跳不跳过；若比对另写一套表达式，两套判据迟早漂移 ——
 * 那时要么永远不跳过（白干），要么把一条**真的变了**的消息判成没变（丢更新，
 * 而且只在真机上、只在改动某个特定字段时才会出现）。所以两边共用 [toRowValues]。
 */
private data class MessageRowValues(
    val convId: String,
    val peerId: String,
    val senderId: String?,
    val mine: Long,
    val text: String,
    val timestamp: Long,
    val delivery: String?,
    val notice: String?,
    val noticeDetail: String?,
    val fileJson: String?,
    val screenJson: String?,
    val agentSessionId: String?,
    val agentSessionTitle: String?,
    val cardJson: String?,
    val cardPayload: String?,
    val agentState: String?,
    val questId: String?,
    val questRev: Long,
    val clientToken: String?,
)

/**
 * 把消息落成列值。[peerId] 是**会话键**（`threads` 的键），不是消息自带的那个。
 *
 * 两个来源刻意不合并：`conv_id` 取消息自报的 `peerId`，`peer_id` 取调用方传进来的
 * 会话键 —— 这是 save() 一直以来的写法，改掉会让群聊/私聊的归属在某些边界上错位。
 *
 * `text` 里那条 `<think>` 包装也是既有行为：reasoning 与正文同列落库，
 * 读回来时由 `parseThinkingContent` 拆开。
 */
private fun MessageUi.toRowValues(peerId: String): MessageRowValues {
    val storable = toStorable()
    return MessageRowValues(
        convId = storable.peerId,
        peerId = peerId,
        senderId = storable.senderId,
        mine = if (storable.mine) 1L else 0L,
        text = if (!storable.reasoning.isNullOrBlank()) {
            "<think>\n" + storable.reasoning + "\n</think>\n" + storable.text
        } else {
            storable.text
        },
        timestamp = storable.at,
        delivery = storable.delivery?.name,
        notice = storable.notice?.name,
        noticeDetail = storable.noticeDetail
            ?.takeIf { !it.isEmpty }
            ?.let { runCatching { MessageStore.json.encodeToString(NoticeDetail.serializer(), it) }.getOrNull() },
        fileJson = file?.let { runCatching { MessageStore.json.encodeToString(it) }.getOrNull() },
        screenJson = screen?.let { runCatching { MessageStore.json.encodeToString(it) }.getOrNull() },
        agentSessionId = agentSessionId,
        agentSessionTitle = agentSessionTitle,
        cardJson = card?.let { runCatching { MessageStore.json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(), it) }.getOrNull() },
        cardPayload = cardPayload?.let { runCatching { MessageStore.json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(), it) }.getOrNull() },
        agentState = agentState,
        questId = questId,
        questRev = questRev,
        clientToken = clientToken,
    )
}

/**
 * 库里那一行与 [values] 是否一个字段都不差。
 *
 * 不比 `id`（它是索引键，两边必然相同）与 `seq`（排序身份，不参与内容判定）。
 * 少比任何**会被写入**的列，都会让那条列的更新永远存不进去 —— 这正是
 * 本函数必须与 [toRowValues] 的字段表逐一对应的原因。
 */
private fun com.kapp.tenon.db.MessageEntity.matches(values: MessageRowValues): Boolean =
    conv_id == values.convId &&
        peer_id == values.peerId &&
        sender_id == values.senderId &&
        mine == values.mine &&
        text == values.text &&
        timestamp == values.timestamp &&
        delivery == values.delivery &&
        notice == values.notice &&
        notice_detail == values.noticeDetail &&
        file_json == values.fileJson &&
        screen_json == values.screenJson &&
        agent_session_id == values.agentSessionId &&
        agent_session_title == values.agentSessionTitle &&
        card_json == values.cardJson &&
        card_payload == values.cardPayload &&
        agent_state == values.agentState &&
        quest_id == values.questId &&
        quest_rev == values.questRev &&
        client_token == values.clientToken

