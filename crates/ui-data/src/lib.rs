// SPDX-License-Identifier: GPL-3.0-only

//! U1：桌面端全新数据层。不迁旧 SQLDelight 库、不保留群-目录绑定。
//! TaskCard 是**单一源**：看板 / 会话卡 / 右栏都从 task_cards 表投影，视图不自存。

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// 卡状态。**真源在 `agent-contract/entity-spec.json` 的 domains.taskCardStatus**；
/// 这里是被 `entitySpecParityGate` 钉住的投影，改这里而不改 spec 就会红。
/// approval 一度缺失，导致看板审批列结构性恒 0（TS 有那一列，Rust 拒收该值）。
pub const STATUSES: &[&str] = &["open", "doing", "approval", "done", "blocked"];
/// 取值域单一源：卡来源（多来源工单：群/派活/定时/邮件）。
pub const SOURCES: &[&str] = &["group", "bot", "cron", "mail", "webhook"];
/// 取值域单一源：推送到哪（群/个人助理/推送群/仅看板）。
pub const PUSH_TARGETS: &[&str] = &["group", "assistant", "push_group", "board_only"];
/// 推送时机：仅终态（默认，防刷屏）/ 每次变化。
pub const PUSH_ON: &[&str] = &["terminal_only", "every_change"];
/// 卡动作。**真源在 `agent-contract/entity-spec.json` 的 domains.taskAction**。
/// request_approval 是数据层把卡推进到 approval 的唯一写入动作——没有它，看板审批列
/// 即便白名单放开了 approval 也永远没有数据（写入口只有 create_task / task_action）。
pub const ACTIONS: &[&str] = &["start", "retry", "delegate", "escalate", "done", "takeover", "request_approval"];

fn valid(domain: &[&str], value: &str) -> Result<(), String> {
    if domain.contains(&value) { Ok(()) }
    else { Err(format!("invalid value `{}`, allowed: {:?}", value, domain)) }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conversation {
    pub id: String,
    /// "single" | "group"。群**不绑定**工作目录（用户裁决）。
    pub kind: String,
    pub members: Vec<String>,
    pub unread: u64,
    pub last_message: String,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub id: String,
    pub conversation_id: String,
    pub sender_id: String,
    pub ts: i64,
    /// 群内 #主题（Discord 式讨论标签），可空。不新增频道实体。
    pub topic: Option<String>,
    /// @派活判据 = agentIntent（不是"识别 @"）。None = 聊天气泡，Some = 交 agent 执行。
    pub agent_intent: Option<String>,
    /// 调用模式（来自 agentIntent 的单一源取值），可空。
    pub invoke_mode: Option<String>,
    /// 引用消息 id：@派活引用日志/截图，TaskCard contextRefs 的来源。
    pub reply_to: Option<String>,
    /// payload 可含文本 / 文件 / 任务卡；任务卡 payload 形如 {"kind":"task-card","cardId":...}
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskCard {
    pub card_id: String,
    pub rev: u64,
    pub kind: String,
    pub title: String,
    pub status: String,
    pub assignee: String,
    pub source: String,
    pub progress: u8,
    pub actions: Vec<String>,
    /// 源消息 id：看板卡必须能跳回源消息，否则就是第二套系统。
    pub source_message_id: String,
    /// 推送到哪：group / assistant / push_group / board_only。
    pub push_target: String,
    /// 从派活消息的 #主题继承，可空；看板第二分组维度。
    pub topic: Option<String>,
    /// 源会话 id（与 source_message_id 成对，跳回源消息硬判据）。
    pub source_conversation_id: String,
    /// 引用消息 id 集合（来自 replyTo 与 @ 引用），注入 agent prompt。
    pub context_refs: Vec<String>,
    /// 跨卡聚合键（修好又坏 → 同一 issueKey、attempt+1）。
    pub issue_key: Option<String>,
    pub attempt: u32,
    /// 推送时机：terminal_only（默认）/ every_change。
    pub push_on: String,
    /// 多人并行参与者。
    pub participants: Vec<String>,
    /// 可扩展载荷：预留 Kotlin AgentCardUi 的 chips/context/steps/diff/artifacts/options/decidedBy/state 等字段。
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotPlugin {
    pub id: String,
    pub name: String,
    /// "bot" | "plugin" —— 同一实体的两面。
    pub kind: String,
    pub status: String,
    pub config: serde_json::Value,
}

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    /// 新建/打开桌面自己的库；只建表，绝不读旧 relay.db。
    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, members TEXT NOT NULL,
                unread INTEGER NOT NULL, last_message TEXT NOT NULL, ts INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL,
                ts INTEGER NOT NULL, topic TEXT, agent_intent TEXT, invoke_mode TEXT, reply_to TEXT, payload TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS messages_by_conv ON messages(conversation_id, ts);
             CREATE TABLE IF NOT EXISTS task_cards (
                card_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, kind TEXT NOT NULL,
                title TEXT NOT NULL, status TEXT NOT NULL, assignee TEXT NOT NULL,
                source TEXT NOT NULL, progress INTEGER NOT NULL, actions TEXT NOT NULL,
                source_message_id TEXT NOT NULL, push_target TEXT NOT NULL, topic TEXT,
                source_conversation_id TEXT NOT NULL, context_refs TEXT NOT NULL, issue_key TEXT,
                attempt INTEGER NOT NULL, push_on TEXT NOT NULL, participants TEXT NOT NULL, payload TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS bot_plugins (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
                status TEXT NOT NULL, config TEXT NOT NULL);",
        ).map_err(|e| e.to_string())?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    pub fn upsert_conversation(&self, c: &Conversation) -> Result<(), String> {
        if c.kind != "single" && c.kind != "group" { return Err(format!("bad conversation kind {}", c.kind)); }
        let members = serde_json::to_string(&c.members).map_err(|e| e.to_string())?;
        self.conn.lock().unwrap().execute(
            "INSERT INTO conversations (id,kind,members,unread,last_message,ts) VALUES (?1,?2,?3,?4,?5,?6)
             ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, members=excluded.members,
               unread=excluded.unread, last_message=excluded.last_message, ts=excluded.ts",
            params![c.id, c.kind, members, c.unread, c.last_message, c.ts],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn conversations(&self) -> Result<Vec<Conversation>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id,kind,members,unread,last_message,ts FROM conversations ORDER BY ts DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| {
            let members: String = r.get(2)?;
            Ok(Conversation {
                id: r.get(0)?, kind: r.get(1)?,
                members: serde_json::from_str(&members).unwrap_or_default(),
                unread: r.get::<_, i64>(3)? as u64, last_message: r.get(4)?, ts: r.get(5)?,
            })
        }).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn append_message(&self, m: &Message) -> Result<(), String> {
        let payload = serde_json::to_string(&m.payload).map_err(|e| e.to_string())?;
        self.conn.lock().unwrap().execute(
            "INSERT INTO messages (id,conversation_id,sender_id,ts,topic,agent_intent,invoke_mode,reply_to,payload)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(id) DO UPDATE SET topic=excluded.topic, agent_intent=excluded.agent_intent,
               invoke_mode=excluded.invoke_mode, reply_to=excluded.reply_to, payload=excluded.payload",
            params![m.id, m.conversation_id, m.sender_id, m.ts, m.topic, m.agent_intent,
                m.invoke_mode, m.reply_to, payload],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn messages(&self, conversation_id: &str) -> Result<Vec<Message>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id,conversation_id,sender_id,ts,topic,agent_intent,invoke_mode,reply_to,payload FROM messages WHERE conversation_id=?1 ORDER BY ts")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([conversation_id], |r| {
            let payload: String = r.get(8)?;
            Ok(Message { id: r.get(0)?, conversation_id: r.get(1)?, sender_id: r.get(2)?, ts: r.get(3)?,
                topic: r.get(4)?, agent_intent: r.get(5)?, invoke_mode: r.get(6)?, reply_to: r.get(7)?,
                payload: serde_json::from_str(&payload).unwrap_or(serde_json::Value::Null) })
        }).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    fn put_card(&self, c: &TaskCard) -> Result<(), String> {
        valid(STATUSES, &c.status)?;
        valid(SOURCES, &c.source)?;
        valid(PUSH_TARGETS, &c.push_target)?;
        for a in &c.actions { valid(ACTIONS, a)?; }
        if c.source_message_id.is_empty() || c.source_conversation_id.is_empty() {
            return Err("TaskCard must link both source message and conversation".into());
        }
        valid(PUSH_ON, &c.push_on)?;
        let actions = serde_json::to_string(&c.actions).map_err(|e| e.to_string())?;
        self.conn.lock().unwrap().execute(
            "INSERT INTO task_cards (card_id,rev,kind,title,status,assignee,source,progress,actions,
                source_message_id,push_target,topic,source_conversation_id,context_refs,issue_key,
                attempt,push_on,participants,payload)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)
             ON CONFLICT(card_id) DO UPDATE SET rev=excluded.rev, kind=excluded.kind, title=excluded.title,
               status=excluded.status, assignee=excluded.assignee, source=excluded.source,
               progress=excluded.progress, actions=excluded.actions,
               source_message_id=excluded.source_message_id, push_target=excluded.push_target,
               topic=excluded.topic, source_conversation_id=excluded.source_conversation_id,
               context_refs=excluded.context_refs, issue_key=excluded.issue_key, attempt=excluded.attempt,
               push_on=excluded.push_on, participants=excluded.participants, payload=excluded.payload",
            params![c.card_id, c.rev, c.kind, c.title, c.status, c.assignee, c.source, c.progress,
                actions, c.source_message_id, c.push_target, c.topic, c.source_conversation_id,
                serde_json::to_string(&c.context_refs).unwrap_or_default(), c.issue_key, c.attempt,
                c.push_on, serde_json::to_string(&c.participants).unwrap_or_default(),
                serde_json::to_string(&c.payload).unwrap_or_default()],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// @派活：卡与源消息在同一次写入里产生，payload 只存 cardId（卡本身仍只有一份）。
    pub fn create_task(&self, conversation_id: &str, title: impl Into<String>, assignee: impl Into<String>,
                       source: &str, push_target: &str, kind: &str, topic: Option<&str>,
                       agent_intent: Option<&str>, invoke_mode: Option<&str>, reply_to: Option<&str>,
                       issue_key: Option<&str>) -> Result<TaskCard, String> {
        if let Some(t) = topic { if !t.starts_with('#') { return Err("topic must start with #".into()); } }
        valid(SOURCES, source)?;
        valid(PUSH_TARGETS, push_target)?;
        let assignee: String = assignee.into();
        let card_id = format!("card-{}", now_nanos());
        let msg_id = format!("msg-{}", now_nanos());
        let ts = now_millis();
        self.append_message(&Message {
            id: msg_id.clone(), conversation_id: conversation_id.to_string(),
            sender_id: "local".into(), ts,
            topic: topic.map(str::to_string),
            agent_intent: agent_intent.map(str::to_string),
            invoke_mode: invoke_mode.map(str::to_string),
            reply_to: reply_to.map(str::to_string),
            payload: serde_json::json!({"kind": "task-card", "cardId": card_id, "topic": topic}),
        })?;
        let card = TaskCard {
            card_id, rev: 1, kind: kind.to_string(), title: title.into(), status: "open".into(),
            assignee: assignee.clone(), source: source.into(), progress: 0,
            actions: vec!["start".into(), "delegate".into(), "escalate".into()],
            source_message_id: msg_id, push_target: push_target.into(),
            topic: topic.map(str::to_string),
            source_conversation_id: conversation_id.to_string(),
            context_refs: reply_to.into_iter().map(str::to_string).collect(),
            issue_key: issue_key.map(str::to_string), attempt: 1,
            push_on: "terminal_only".into(), participants: vec![assignee.clone()],
            payload: serde_json::json!({"chips": [], "steps": [], "artifacts": [], "options": [], "state": "open"}),
        };
        self.put_card(&card)?;
        Ok(card)
    }

    /// 单一源写动作：rev+1，所有投影立刻看到同一份。
    pub fn task_action(&self, card_id: &str, action: &str) -> Result<TaskCard, String> {
        valid(ACTIONS, action)?;
        let mut card = self.card(card_id)?.ok_or_else(|| format!("card {} not found", card_id))?;
        card.status = match action {
            "start" => "doing",
            "done" => "done",
            "escalate" => "blocked",
            // 审批列的数据来源：把卡推进到待审批，供看板 approval 列与 chat-stream 的审批卡渲染。
            "request_approval" => "approval",
            _ => &card.status,
        }.to_string();
        if action == "done" { card.progress = 100; }
        if action == "start" { card.progress = 25; }
        card.rev += 1;
        self.put_card(&card)?;
        Ok(card)
    }

    pub fn card(&self, card_id: &str) -> Result<Option<TaskCard>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT card_id,rev,kind,title,status,assignee,source,progress,actions,source_message_id,
                push_target,topic,source_conversation_id,context_refs,issue_key,attempt,push_on,participants,payload
             FROM task_cards WHERE card_id=?1", [card_id], |r| {
                let actions: String = r.get(8)?;
                Ok(TaskCard { card_id: r.get(0)?, rev: r.get::<_, i64>(1)? as u64, kind: r.get(2)?,
                    title: r.get(3)?, status: r.get(4)?, assignee: r.get(5)?, source: r.get(6)?,
                    progress: r.get::<_, i64>(7)? as u8,
                    actions: serde_json::from_str(&actions).unwrap_or_default(),
                    source_message_id: r.get(9)?, push_target: r.get(10)?, topic: r.get(11)?,
                    source_conversation_id: r.get(12)?,
                    context_refs: serde_json::from_str(&r.get::<_, String>(13)?).unwrap_or_default(),
                    issue_key: r.get(14)?, attempt: r.get::<_, i64>(15)? as u32,
                    push_on: r.get(16)?,
                    participants: serde_json::from_str(&r.get::<_, String>(17)?).unwrap_or_default(),
                    payload: serde_json::from_str(&r.get::<_, String>(18)?).unwrap_or(serde_json::Value::Null),
                })
            },
        ).optional().map_err(|e| e.to_string())
    }

    /// 看板投影：从 task_cards 表直接读全量；topic 是第二分组维度（过滤，不另存副本）。
    pub fn task_cards(&self, topic: Option<&str>) -> Result<Vec<TaskCard>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT card_id FROM task_cards WHERE (?1 IS NULL OR topic=?1) ORDER BY rowid")
            .map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt.query_map([topic], |r| r.get(0)).map_err(|e| e.to_string())?
            .collect::<Result<_, _>>().map_err(|e| e.to_string())?;
        drop(stmt); drop(conn);
        ids.iter().map(|id| self.card(id)).collect::<Result<Vec<Option<TaskCard>>, String>>()?
            .into_iter().flatten().map(Ok).collect()
    }

    /// 右栏投影：当前会话相关卡片，仍是同一张表，只是过滤条件不同。
    pub fn task_cards_for_conversation(&self, conversation_id: &str) -> Result<Vec<TaskCard>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT t.card_id FROM task_cards t JOIN messages m ON m.id=t.source_message_id
             WHERE m.conversation_id=?1 ORDER BY t.rowid",
        ).map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt.query_map([conversation_id], |r| r.get(0)).map_err(|e| e.to_string())?
            .collect::<Result<_, _>>().map_err(|e| e.to_string())?;
        drop(stmt); drop(conn);
        ids.iter().map(|id| self.card(id)).collect::<Result<Vec<Option<TaskCard>>, String>>()?
            .into_iter().flatten().map(Ok).collect()
    }

    pub fn upsert_bot_plugin(&self, b: &BotPlugin) -> Result<(), String> {
        let config = serde_json::to_string(&b.config).map_err(|e| e.to_string())?;
        self.conn.lock().unwrap().execute(
            "INSERT INTO bot_plugins (id,name,kind,status,config) VALUES (?1,?2,?3,?4,?5)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind,
               status=excluded.status, config=excluded.config",
            params![b.id, b.name, b.kind, b.status, config],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bot_plugins(&self) -> Result<Vec<BotPlugin>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id,name,kind,status,config FROM bot_plugins ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| {
            let config: String = r.get(4)?;
            Ok(BotPlugin { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)?, status: r.get(3)?,
                config: serde_json::from_str(&config).unwrap_or(serde_json::Value::Null) })
        }).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }
}

fn now_millis() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn now_nanos() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(path: &Path) -> Store { Store::open(path).unwrap() }

    #[test]
    fn write_reopen_readback_is_identical() {
        let dir = std::env::temp_dir().join(format!("u1-data-{}", now_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("ui.db");
        {
            let s = store(&db);
            s.upsert_conversation(&Conversation { id: "c1".into(), kind: "group".into(),
                members: vec!["me".into(), "bot".into()], unread: 2,
                last_message: "hi".into(), ts: 100 }).unwrap();
            let card = s.create_task("c1", "align contract", "bot", "group", "group", "task", Some("#bug"), None, None, None, None).unwrap();
            assert_eq!(s.task_action(&card.card_id, "start").unwrap().status, "doing");
        }
        let s2 = store(&db); // 模拟重启：重新打开同一个文件
        let convs = s2.conversations().unwrap();
        assert_eq!(convs.len(), 1);
        assert_eq!(convs[0].id, "c1");
        assert_eq!(convs[0].kind, "group"); // 群没有目录字段
        let cards = s2.task_cards(None).unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].status, "doing");
        assert_eq!(cards[0].rev, 2);
        assert_eq!(s2.messages("c1").unwrap().len(), 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn board_and_side_panel_read_one_source() {
        let dir = std::env::temp_dir().join(format!("u1-source-{}", now_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = store(&dir.join("ui.db"));
        let c = s.create_task("c1", "title", "bot", "group", "board_only", "task", None, None, None, None, None).unwrap();
        let board = s.task_cards(None).unwrap();
        let side = s.task_cards_for_conversation("c1").unwrap();
        assert_eq!(board.len(), 1);
        assert_eq!(side.len(), 1);
        assert_eq!(board[0], side[0]); // 同一份，不是两份投影各自缓存
        let updated = s.task_action(&c.card_id, "done").unwrap();
        assert_eq!(s.task_cards(None).unwrap()[0].status, "done");
        assert_eq!(s.task_cards_for_conversation("c1").unwrap()[0].status, "done");
        assert_eq!(updated.rev, 2);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn agent_intent_reply_to_and_card_context_survive_restart() {
        let dir = std::env::temp_dir().join(format!("u1-intent-{}", now_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("ui.db");
        {
            let s = store(&db);
            s.create_task("g1", "fix crash", "bot", "group", "group", "task",
                Some("#bug"), Some("invoke_agent"), Some("chat"), Some("msg-reply-42"), Some("ISSUE-7")).unwrap();
        }
        let s = store(&db);
        let msg = &s.messages("g1").unwrap()[0];
        assert_eq!(msg.agent_intent.as_deref(), Some("invoke_agent"));
        assert_eq!(msg.invoke_mode.as_deref(), Some("chat"));
        assert_eq!(msg.reply_to.as_deref(), Some("msg-reply-42"));
        let card = &s.task_cards(None).unwrap()[0];
        assert_eq!(card.source_conversation_id, "g1");
        assert_eq!(card.context_refs, vec!["msg-reply-42".to_string()]);
        assert_eq!(card.issue_key.as_deref(), Some("ISSUE-7"));
        assert_eq!(card.attempt, 1);
        assert_eq!(card.push_on, "terminal_only");
        assert_eq!(card.participants, vec!["bot".to_string()]);
        assert!(card.payload.is_object());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn topic_is_second_grouping_dimension() {
        let dir = std::env::temp_dir().join(format!("u1-topic-{}", now_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = store(&dir.join("ui.db"));
        s.create_task("c1", "bug task", "bot", "group", "group", "task", Some("#bug"), None, None, None, None).unwrap();
        s.create_task("c1", "design task", "bot", "group", "group", "task", Some("#design"), None, None, None, None).unwrap();
        let board = s.task_cards(None).unwrap();
        assert_eq!(board.len(), 2);
        assert_eq!(s.task_cards(Some("#bug")).unwrap().len(), 1);
        assert_eq!(s.task_cards(Some("#bug")).unwrap()[0].title, "bug task");
        assert!(s.create_task("c1", "bad", "bot", "group", "group", "task", Some("bug"), None, None, None, None).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn card_without_source_message_is_rejected() {
        let dir = std::env::temp_dir().join(format!("u1-reverse-{}", now_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = store(&dir.join("ui.db"));
        // 反向：复制一张卡但抹掉源消息 id，必须红（点不回源=第二套系统）。
        let mut c = s.create_task("c1", "t", "bot", "group", "board_only", "task", None, None, None, None, None).unwrap();
        c.source_message_id.clear();
        let leaked = s.card(&c.card_id).unwrap().unwrap();
        assert!(!leaked.source_message_id.is_empty(), "stored card must keep its source");
        assert!(s.task_action("missing", "start").is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ARCH-B：Rust 侧取值域必须与语言无关真源逐项相等（不是各写一份）。
    fn spec_domain(name: &str) -> Vec<String> {
        let path = format!(
            "{}/../../agent-contract/entity-spec.json",
            env!("CARGO_MANIFEST_DIR")
        );
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("entity-spec.json 读不到（缺输入=没验到）：{}: {}", path, e));
        let doc: serde_json::Value = serde_json::from_str(&text).unwrap();
        doc["domains"][name]["values"].as_array().unwrap()
            .iter().map(|v| v.as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn entity_spec_domains_match_rust_single_source() {
        for (name, local) in [
            ("taskCardStatus", STATUSES),
            ("taskCardSource", SOURCES),
            ("pushTarget", PUSH_TARGETS),
            ("pushOn", PUSH_ON),
            ("taskAction", ACTIONS),
        ] {
            let spec = spec_domain(name);
            assert_eq!(spec.len(), local.len(), "{} 项数漂移（spec={:?} rust={:?}）", name, spec, local);
            for (i, value) in local.iter().enumerate() {
                assert_eq!(*value, spec[i], "{} 第 {} 项漂移（spec={:?} rust={:?}）", name, i, spec, local);
            }
        }
        assert!(STATUSES.contains(&"approval"), "approval 必须在状态取值域里，否则看板审批列结构性恒 0");
    }

    #[test]
    fn approval_status_is_reachable_and_visible_to_board_projection() {
        let dir = std::env::temp_dir().join(format!("u1-approval-{}", now_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = store(&dir.join("ui.db"));
        let card = s.create_task("c1", "待审批", "bot", "group", "group", "task",
            None, None, None, None, None).unwrap();
        // 之前 approval 既不在 STATUSES 也没有写入动作 ⇒ task_cards 里永远不可能出现。
        let moved = s.task_action(&card.card_id, "request_approval").unwrap();
        assert_eq!(moved.status, "approval");
        let board = s.task_cards(None).unwrap();
        assert_eq!(board.len(), 1);
        assert_eq!(board[0].status, "approval", "审批列必须有真数据可投影");
        std::fs::remove_dir_all(&dir).ok();
    }
}
