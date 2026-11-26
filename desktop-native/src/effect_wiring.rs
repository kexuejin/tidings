// SPDX-License-Identifier: GPL-3.0-only

//! 桌面最小接通：把一条 UI 消息变成一张**本地确定性**的 agent 卡。
//!
//! 这不是 LLM 回复。命令行链路在这里只做一件事：宿主算出确定性的标题与事实，
//! ticket-reducer 的 `local_deterministic_ack` 分支产出单个 `PublishCard`，
//! effect-executor 经 adapter → 四阶段提交 → UiDataHandler 把卡片落进 ui.db。
//! 其余 agent 路由（控制面 /agent/...）依旧不在这里，仍是 502，不得据此宣称接通。
//!
//! 路径全部由宿主传入：ui.db 复用 AppState 已有的 Store，effect store 根目录
//! 来自宿主参数。本模块不解析绝对路径、不读 home、不启进程。

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use effect_executor::{EffectRunner, ExecHandler, ExecutionPolicy, RunStatus, UiDataHandler};
use effect_store::{EffectStore, FileStore};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tenon_ui_data::Store as UiStore;
use ticket_reducer::contract::{Decision, Event};

/// 每张本地回复卡都必须带这个标识，防止用户误以为是真 LLM agent 回复。
pub const REPLY_KIND: &str = "local-deterministic-not-llm";
/// 标题前缀同样进 ui.db 的 title 列：看板/右栏读到的就是它，无需改 UI。
pub const TITLE_MARKER: &str = "[local deterministic / NOT an LLM reply] ";

const ACK_FACT: &str = "local_deterministic_ack";
const TITLE_FACT: &str = "card_title";
const BANNER_FACT: &str = "card_banner";

/// AppState 持有的执行层状态。两个组件都只从宿主给的路径构造。
pub struct EffectWiring {
    pub runner: EffectRunner<UiDataHandler>,
    pub ledger: EffectStore<FileStore>,
}

impl EffectWiring {
    /// `ui_store` 是 AppState 已有的同一个 ui.db Store（唯一视图写入口）；
    /// `ledger_root` 由宿主按 flavor 数据目录给出，这里不拼绝对路径。
    pub fn open(ui_store: Arc<UiStore>, ledger_root: &Path) -> Self {
        let handler = UiDataHandler::from_store(ui_store);
        Self {
            runner: EffectRunner::new(Arc::new(handler)),
            ledger: EffectStore::open(ledger_root, "desktop-local-ack"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AckReceipt {
    pub effect_id: String,
    pub idempotency_key: String,
    pub kind: String,
    /// success / failed / uncertain / skipped（runner 原样透传，不美化）
    pub status: String,
    pub detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalAckOutcome {
    /// 恒为 REPLY_KIND：这条回复是什么，必须和结果一起返回给 UI。
    pub reply_kind: String,
    /// delivered / replay / failed / uncertain —— 失败绝不写成 success。
    pub status: String,
    pub event_id: String,
    pub cards_created: usize,
    pub receipts: Vec<AckReceipt>,
    pub error: Option<String>,
}

impl LocalAckOutcome {
    fn new(event_id: String) -> Self {
        Self {
            reply_kind: REPLY_KIND.to_string(),
            status: "failed".to_string(),
            event_id,
            cards_created: 0,
            receipts: Vec::new(),
            error: None,
        }
    }

    fn failed(mut self, error: impl Into<String>) -> Self {
        self.status = "failed".to_string();
        self.error = Some(error.into());
        self
    }
}

/// 与 sessionTitleFor 同形状的确定性投影：首个非空行、剥行首 @token、截 80 字符。
/// 纯函数、无 IO，宿主算好再放进 facts，reducer 不碰文本处理。
fn local_title(prompt: &str) -> String {
    let line = match prompt.lines().find(|l| !l.trim().is_empty()) {
        Some(l) => l.trim(),
        None => return String::new(),
    };
    let bare = strip_leading_at_tokens(line).trim();
    let title = if bare.is_empty() { line } else { bare };
    title.chars().take(80).collect()
}

fn strip_leading_at_tokens(input: &str) -> &str {
    let mut rest = input;
    loop {
        let bytes = rest.as_bytes();
        if bytes.first() != Some(&b'@') {
            break;
        }
        let mut i = 1;
        while i < bytes.len() {
            let ch = rest[i..].chars().next().unwrap();
            if ch.is_whitespace() {
                break;
            }
            i += ch.len_utf8();
        }
        if i == 1 {
            break;
        }
        let mut j = i;
        while j < bytes.len() {
            let ch = rest[j..].chars().next().unwrap();
            if !ch.is_whitespace() {
                break;
            }
            j += ch.len_utf8();
        }
        if j == i {
            break;
        }
        rest = &rest[j..];
    }
    rest
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// event_id 来自 (会话, 正文) 的确定性摘要：同一条消息重放得到同一个 idempotency key，
/// effect-store 判 AlreadyCommitted、UiDataHandler 再按 issue_key 挡一层，绝不重复建卡。
/// 摘要取 24 hex（96 bit）：effect-store 把 outbox key 再 hex 编码成文件名，
/// 更长的 event_id 会让 macOS 的文件名超过 255 字节上限而写不进去。
fn local_ack_event(conv_id: &str, text: &str, now_ms: i64) -> Event {
    let digest = hex(&Sha256::digest(format!("{conv_id}\u{1f}{text}").as_bytes()));
    let event_id = format!("la-{}", &digest[..24]);
    let title = format!("{TITLE_MARKER}{}", local_title(text));
    let mut facts = BTreeMap::new();
    facts.insert(ACK_FACT.to_string(), json!(true));
    facts.insert(TITLE_FACT.to_string(), json!(title));
    facts.insert(BANNER_FACT.to_string(), json!(TITLE_MARKER.trim()));
    facts.insert("facts_version".to_string(), json!("local-ack-v1"));
    let mut payload = BTreeMap::new();
    payload.insert("text".to_string(), json!(text));
    Event {
        conv_id: conv_id.to_string(),
        event_id,
        facts,
        kind: "prompt".to_string(),
        now_ms,
        payload,
    }
}

/// 真正跑一遍 decision → effect → ui.db。泛型 handler 是为了反向注入失败处理器：
/// 失败时仍返回 Ok(outcome)，但 status=failed + error，且绝不产生 cards_created。
pub fn drive_local_ack<H: ExecHandler>(
    runner: &EffectRunner<H>,
    ledger: &EffectStore<FileStore>,
    conv_id: &str,
    text: &str,
    now_ms: i64,
) -> Result<LocalAckOutcome, String> {
    let event = local_ack_event(conv_id, text, now_ms);
    let mut outcome = LocalAckOutcome::new(event.event_id.clone());
    if local_title(text).is_empty() {
        return Ok(outcome.failed("empty prompt: no local ack card"));
    }

    let event_json = serde_json::to_string(&event).map_err(|e| e.to_string())?;
    let decision_json =
        ticket_reducer::port_state::decide_state_json("null".to_string(), event_json)?;
    if decision_json.contains("bad-json")
        || decision_json.contains("bad-schema")
        || decision_json.contains("\"error\"")
    {
        return Ok(outcome.failed(format!("reducer error: {decision_json}")));
    }
    let decision: Decision =
        serde_json::from_str(&decision_json).map_err(|e| format!("bad decision: {e}"))?;
    if decision.effects.is_empty() {
        return Ok(outcome.failed("reducer emitted no effects: no reply claimed"));
    }

    let records = match runner.execute(ledger, &decision, &event, &ExecutionPolicy::Serial) {
        Ok(records) => records,
        Err(e) => return Ok(outcome.failed(format!("effect runner error: {e:?}"))),
    };

    let mut failed = None;
    let mut uncertain = false;
    let mut delivered = false;
    for record in records {
        match record.status {
            RunStatus::Success => {
                if record.detail.as_deref().is_some_and(|d| d.contains(":created")) {
                    outcome.cards_created += 1;
                }
                delivered = true;
            }
            RunStatus::Failed => {
                if failed.is_none() {
                    failed = record.detail.clone();
                }
            }
            RunStatus::Uncertain => uncertain = true,
            RunStatus::Skipped => {}
        }
        outcome.receipts.push(AckReceipt {
            effect_id: record.effect_id,
            idempotency_key: record.idempotency_key,
            kind: record.kind,
            status: match record.status {
                RunStatus::Success => "success".to_string(),
                RunStatus::Failed => "failed".to_string(),
                RunStatus::Uncertain => "uncertain".to_string(),
                RunStatus::Skipped => "skipped".to_string(),
            },
            detail: record.detail,
        });
    }

    if let Some(error) = failed {
        return Ok(outcome.failed(error));
    }
    if uncertain {
        outcome.status = "uncertain".to_string();
        outcome.error = Some("effect outcome uncertain; no success claimed".to_string());
    } else if delivered {
        outcome.status = "delivered".to_string();
    } else {
        outcome.status = "replay".to_string();
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use effect_executor::DefaultHandler;
    use effect_store::{EffectOutcome, EffectSpec};
    use tenon_ui_data::Conversation;
    use ticket_reducer::contract::Effect;

    struct TestDir(std::path::PathBuf);

    impl TestDir {
        fn new(tag: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!("desk-wiring-{tag}-{nanos}"));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            effect_store::remove_tree_no_follow(&self.0);
        }
    }

    struct BrokenHandler;

    impl ExecHandler for BrokenHandler {
        fn execute(&self, _e: &Effect, _s: &EffectSpec, _c: &effect_executor::ExecContext<'_>) -> EffectOutcome {
            EffectOutcome::Failure("injected failure: ui.db unavailable".to_string())
        }
    }

    fn raw_card_count(db: &std::path::Path) -> usize {
        let conn = rusqlite::Connection::open(db).unwrap();
        conn.query_row("SELECT COUNT(*) FROM task_cards", [], |r| r.get::<_, i64>(0))
            .unwrap() as usize
    }

    #[test]
    fn prompt_to_card_replay_and_fail_closed() {
        let dir = TestDir::new("ok");
        let db = dir.0.join("ui.db");
        let store = Arc::new(UiStore::open(&db).unwrap());
        store
            .upsert_conversation(&Conversation {
                id: "c-wiring".into(),
                kind: "single".into(),
                members: vec![],
                unread: 0,
                last_message: String::new(),
                ts: 1,
            })
            .unwrap();
        let wiring = EffectWiring::open(store.clone(), &dir.0.join("ledger"));

        let first = drive_local_ack(&wiring.runner, &wiring.ledger, "c-wiring", "fix login now", 123)
            .unwrap();
        assert_eq!(first.status, "delivered", "{:?}", first);
        assert_eq!(first.reply_kind, REPLY_KIND);
        assert_eq!(first.cards_created, 1);
        assert_eq!(raw_card_count(&db), 1, "sqlite 直接读回必须有一张真卡");
        let cards = store.task_cards(None).unwrap();
        assert_eq!(cards.len(), 1);
        assert!(cards[0].title.starts_with(TITLE_MARKER));
        assert!(cards[0].title.contains("fix login now"));
        assert_eq!(cards[0].issue_key.as_deref(), Some(first.receipts[0].idempotency_key.as_str()));
        assert_eq!(store.task_cards_for_conversation("c-wiring").unwrap().len(), 1);

        // 重放同一条：不重复建卡，状态如实标为 replay。
        let replay = drive_local_ack(&wiring.runner, &wiring.ledger, "c-wiring", "fix login now", 456)
            .unwrap();
        assert_eq!(replay.status, "replay", "{:?}", replay);
        assert_eq!(replay.cards_created, 0);
        assert_eq!(replay.receipts[0].status, "skipped");
        assert_eq!(raw_card_count(&db), 1);
        assert_eq!(store.task_cards(None).unwrap().len(), 1);
        assert_eq!(wiring.ledger.state().decision_count, 1);

        // 反向注入：执行层失败 → failed + error，不写卡、不写 success。
        let fail_dir = TestDir::new("fail");
        let fail_ledger = EffectStore::open(fail_dir.0.join("ledger"), "desktop-local-ack");
        let broken = EffectRunner::new(Arc::new(BrokenHandler));
        let bad = drive_local_ack(&broken, &fail_ledger, "c-wiring", "fix login now", 789).unwrap();
        assert_eq!(bad.status, "failed", "{:?}", bad);
        assert!(bad.error.as_deref().unwrap().contains("injected failure"));
        assert_eq!(bad.cards_created, 0);
        assert!(bad.receipts.iter().all(|r| r.status == "failed"));
        let fail_row = fail_ledger.outbox_entry(&bad.receipts[0].idempotency_key).unwrap();
        eprintln!("WIRE fail-closed: status={} error={:?} receipt={:?} outbox_status={} sqlite_cards={}",
            bad.status, bad.error, bad.receipts[0].detail, fail_row.status, raw_card_count(&db));
        assert_eq!(fail_row.status, "failed");
        assert_eq!(raw_card_count(&db), 1, "失败执行不得假成功落卡");

        // 空正文也 fail-closed。
        let empty = drive_local_ack(&wiring.runner, &wiring.ledger, "c-wiring", "   ", 1).unwrap();
        assert_eq!(empty.status, "failed");
        assert_eq!(empty.cards_created, 0);
    }

    #[test]
    fn deterministic_title_and_event_id_are_stable() {
        let a = local_ack_event("g", "@bot  fix login\nsecond line", 1);
        let b = local_ack_event("g", "@bot  fix login\nsecond line", 999);
        assert_eq!(a.event_id, b.event_id, "now_ms 不得参与幂等键");
        assert_eq!(a.facts[TITLE_FACT], json!(format!("{TITLE_MARKER}fix login")));
        assert_eq!(local_title("\n  @a @b  hello  "), "hello");
        assert_ne!(local_ack_event("g", "other", 1).event_id, a.event_id);
        // fail-closed default handler 仍可用（编译期确认 ExecHandler 注入口没坏）。
        let _ = EffectRunner::new(Arc::new(DefaultHandler));
    }
}
