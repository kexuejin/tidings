//! The Rust port of `src/main/kotlin/com/kapp/tenon/orchestration/`.
//!
//! Ported from `TicketReducer.kt` `decideJson` — the phase-A pure reducer spike extended
//! in phase B with the blocked-wakeup / cognitive-discuss branches (five total).
//! `decideJson` takes two JSON strings and returns one JSON string; the string-in/string-out
//! shape is bridge-friendly (same as the existing `decodeVerdict` seam). Every byte of the
//! returned string must match what the recorded Kotlin reference produced, including key
//! order (alphabetical) and escaping.
//!
//! The blocked handler and cognitive classify predicates are computed by the Kotlin host
//! and passed in as event fields (`has_follow_up_handler`, `cognitive_intent`,
//! `explicit_mention`), keeping this crate pure and free of a cognitive-flow dependency.

#![forbid(unsafe_code)]

use serde_json::{Map, Value};

const BAD_JSON: &str = "{\"error\":\"bad-json\"}";
const ABORT_KEYWORDS: [&str; 6] = [
    "stop",
    "abort",
    "cancel",
    "/stop",
    "\u{505c}",
    "\u{53d6}\u{6d88}",
];

/// Java `Character.isWhitespace` (what Kotlin `String.trim()` uses). It deliberately
/// excludes U+00A0, U+2007 and U+202F, which Rust's `char::is_whitespace()` includes.
fn java_is_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{001C}'
            | '\u{001D}'
            | '\u{001E}'
            | '\u{001F}'
            | '\u{0020}'
            | '\u{1680}'
            | '\u{2000}'
            | '\u{2001}'
            | '\u{2002}'
            | '\u{2003}'
            | '\u{2004}'
            | '\u{2005}'
            | '\u{2006}'
            | '\u{2008}'
            | '\u{2009}'
            | '\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{205F}'
            | '\u{3000}'
    )
}

fn java_trim(s: &str) -> &str {
    s.trim_matches(java_is_whitespace)
}

/// Port of `AbortSignals.stripMentions`.
fn strip_mentions(text: &str) -> String {
    let mut rest = java_trim(text);
    while rest.starts_with('@') {
        match rest.find([' ', '\n', '\t', '\u{3000}']) {
            Some(cut) => rest = java_trim(&rest[cut..]),
            None => return String::new(),
        }
    }
    rest.to_string()
}

/// Port of `AbortSignals.matches`.
fn is_abort_signal(text: &str) -> bool {
    let trimmed = strip_mentions(text).to_lowercase();
    if trimmed.is_empty() {
        return false;
    }
    ABORT_KEYWORDS
        .iter()
        .any(|keyword| trimmed == *keyword || trimmed.starts_with(keyword))
}

#[derive(Clone)]
struct State {
    ticket_id: String,
    conv_id: String,
    stage: String,
    rev: i64,
    agent_key: String,
    repo_path: String,
    title: String,
    group_id: Option<String>,
    ws_id: Option<String>,
    role: String,
    assignee_name: Option<String>,
    model: Option<String>,
    dev_prompt: Option<String>,
    user_constraints: Option<String>,
    steering_used: bool,
    session_id: Option<String>,
    attempt: i64,
    issue_key: Option<String>,
    created_at: i64,
}

// `kind` and `reply_to_id` are part of the Event shape but not read by the five
// branches; keeping them makes the recorded input contract explicit.
#[allow(dead_code)]
struct Event {
    kind: String,
    conv_id: String,
    text: String,
    now_ms: i64,
    ws_id: Option<String>,
    mentioned_agent_key: Option<String>,
    reply_to_id: Option<String>,
    /// Host-computed `active.onFollowUp != null`.
    has_follow_up_handler: bool,
    /// Host-computed cognitive verdict: 0 = Discuss, 1 = Deliver (default for legacy calls).
    cognitive_intent: i64,
    /// Host-computed `groupId != null && mentionedAgentKey != null`.
    explicit_mention: bool,
}

fn str_field(obj: &Map<String, Value>, key: &str) -> String {
    obj.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn opt_str_field(obj: &Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key).and_then(Value::as_str).map(str::to_string)
}

fn i64_field(obj: &Map<String, Value>, key: &str, default: i64) -> i64 {
    match obj.get(key) {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f as i64))
            .unwrap_or(default),
        _ => default,
    }
}

fn bool_field(obj: &Map<String, Value>, key: &str) -> bool {
    obj.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn parse_state(json: &str) -> Result<Option<State>, ()> {
    match serde_json::from_str::<Value>(json).map_err(|_| ())? {
        Value::Null => Ok(None),
        Value::Object(o) => Ok(Some(State {
            ticket_id: str_field(&o, "ticket_id"),
            conv_id: str_field(&o, "conv_id"),
            stage: str_field(&o, "stage"),
            rev: i64_field(&o, "rev", 0),
            agent_key: str_field(&o, "agent_key"),
            repo_path: str_field(&o, "repo_path"),
            title: str_field(&o, "title"),
            group_id: opt_str_field(&o, "group_id"),
            ws_id: opt_str_field(&o, "ws_id"),
            role: {
                let role = str_field(&o, "role");
                if role.is_empty() {
                    "worker".to_string()
                } else {
                    role
                }
            },
            assignee_name: opt_str_field(&o, "assignee_name"),
            model: opt_str_field(&o, "model"),
            dev_prompt: opt_str_field(&o, "dev_prompt"),
            user_constraints: opt_str_field(&o, "user_constraints"),
            steering_used: bool_field(&o, "steering_used"),
            session_id: opt_str_field(&o, "session_id"),
            attempt: i64_field(&o, "attempt", 1),
            issue_key: opt_str_field(&o, "issue_key"),
            created_at: i64_field(&o, "created_at", 0),
        })),
        _ => Err(()),
    }
}

fn parse_event(json: &str) -> Result<Event, ()> {
    match serde_json::from_str::<Value>(json).map_err(|_| ())? {
        Value::Object(o) => Ok(Event {
            kind: str_field(&o, "kind"),
            conv_id: str_field(&o, "conv_id"),
            text: str_field(&o, "text"),
            now_ms: i64_field(&o, "now_ms", 0),
            ws_id: opt_str_field(&o, "ws_id"),
            mentioned_agent_key: opt_str_field(&o, "mentioned_agent_key"),
            reply_to_id: opt_str_field(&o, "reply_to_id"),
            has_follow_up_handler: bool_field(&o, "has_follow_up_handler"),
            cognitive_intent: i64_field(&o, "cognitive_intent", 1),
            explicit_mention: bool_field(&o, "explicit_mention"),
        }),
        _ => Err(()),
    }
}

/// Keys are inserted in alphabetical order; with `preserve_order` the resulting compact
/// JSON is byte-for-byte the same as the Kotlin reference's hand-rolled writer.
fn state_to_map(s: &State) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("agent_key".into(), Value::String(s.agent_key.clone()));
    out.insert("assignee_name".into(), opt_value(&s.assignee_name));
    out.insert("attempt".into(), Value::from(s.attempt));
    out.insert("conv_id".into(), Value::String(s.conv_id.clone()));
    out.insert("created_at".into(), Value::from(s.created_at));
    out.insert("dev_prompt".into(), opt_value(&s.dev_prompt));
    out.insert("group_id".into(), opt_value(&s.group_id));
    out.insert("issue_key".into(), opt_value(&s.issue_key));
    out.insert("model".into(), opt_value(&s.model));
    out.insert("repo_path".into(), Value::String(s.repo_path.clone()));
    out.insert("rev".into(), Value::from(s.rev));
    out.insert("role".into(), Value::String(s.role.clone()));
    out.insert("session_id".into(), opt_value(&s.session_id));
    out.insert("stage".into(), Value::String(s.stage.clone()));
    out.insert("steering_used".into(), Value::Bool(s.steering_used));
    out.insert("ticket_id".into(), Value::String(s.ticket_id.clone()));
    out.insert("title".into(), Value::String(s.title.clone()));
    out.insert("user_constraints".into(), opt_value(&s.user_constraints));
    out.insert("ws_id".into(), opt_value(&s.ws_id));
    out
}

fn opt_value(value: &Option<String>) -> Value {
    match value {
        Some(v) => Value::String(v.clone()),
        None => Value::Null,
    }
}

fn abort_worker(ticket_id: &str, rev: i64, reason: &str) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("reason".into(), Value::String(reason.to_string()));
    out.insert("rev".into(), Value::from(rev));
    out.insert("ticket_id".into(), Value::String(ticket_id.to_string()));
    out.insert("type".into(), Value::String("AbortWorker".into()));
    out
}

fn terminal(ticket_id: &str, verdict: &str, evidence: &str) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("evidence".into(), Value::String(evidence.to_string()));
    out.insert("ticket_id".into(), Value::String(ticket_id.to_string()));
    out.insert("type".into(), Value::String("Terminal".into()));
    out.insert("verdict".into(), Value::String(verdict.to_string()));
    out
}

fn steer_worker(ticket_id: &str, rev: i64, text: &str) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("rev".into(), Value::from(rev));
    out.insert("text".into(), Value::String(text.to_string()));
    out.insert("ticket_id".into(), Value::String(ticket_id.to_string()));
    out.insert("type".into(), Value::String("SteerWorker".into()));
    out
}

fn start_worker(
    ticket_id: &str,
    agent_key: &str,
    prompt: &str,
    ws_id: &Option<String>,
    rev: i64,
) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("agent_key".into(), Value::String(agent_key.to_string()));
    out.insert("prompt".into(), Value::String(prompt.to_string()));
    out.insert("repo_path".into(), Value::String(String::new()));
    out.insert("rev".into(), Value::from(rev));
    out.insert("ticket_id".into(), Value::String(ticket_id.to_string()));
    out.insert("type".into(), Value::String("StartWorker".into()));
    out.insert("ws_id".into(), opt_value(ws_id));
    out
}

/// Phase-B branch: resume a blocked ticket when its follow-up handler exists.
/// Keys alphabetical; `text` is the raw prompt (the Kotlin handler receives the raw prompt,
/// unlike the steer branch which strips leading mentions).
fn resume_blocked_worker(ticket_id: &str, rev: i64, text: &str) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("rev".into(), Value::from(rev));
    out.insert("text".into(), Value::String(text.to_string()));
    out.insert("ticket_id".into(), Value::String(ticket_id.to_string()));
    out.insert("type".into(), Value::String("ResumeBlockedWorker".into()));
    out
}

/// Phase-B branch: cognitive discussion triage — no ticket, no state transition.
fn start_discussion(conv_id: &str, text: &str) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("conv_id".into(), Value::String(conv_id.to_string()));
    out.insert("text".into(), Value::String(text.to_string()));
    out.insert("type".into(), Value::String("StartDiscussion".into()));
    out
}

/// The fall-through of every non-matching branch: cognitive triage first (it must also
/// see `stage == "working"` with a blank-after-mentions prompt, because Kotlin's steer
/// block only returns when the trimmed text is non-blank), then new intake.
fn discuss_or_intake(event: &Event) -> (Option<State>, Vec<Map<String, Value>>) {
    if !event.explicit_mention && event.cognitive_intent == 0 {
        (None, vec![start_discussion(&event.conv_id, &event.text)])
    } else {
        new_intake(event)
    }
}

/// Port of `decideTicket` + `decideJson` for the five branches.
pub fn decide_json(state_json: String, event_json: String) -> Result<String, String> {
    let state = match parse_state(&state_json) {
        Ok(value) => value,
        Err(()) => return Ok(BAD_JSON.to_string()),
    };
    let event = match parse_event(&event_json) {
        Ok(value) => value,
        Err(()) => return Ok(BAD_JSON.to_string()),
    };

    let (new_state, effects): (Option<State>, Vec<Map<String, Value>>) =
        if let Some(ref current) = state {
            if is_abort_signal(&event.text) {
                let next_rev = current.rev + 1;
                let mut next = current.clone();
                next.stage = "aborted".to_string();
                next.rev = next_rev;
                (
                    Some(next),
                    vec![
                        abort_worker(&current.ticket_id, next_rev, "user abort"),
                        terminal(&current.ticket_id, "aborted", "user abort"),
                    ],
                )
            } else if current.stage == "blocked" && event.has_follow_up_handler {
                let next_rev = current.rev + 1;
                let mut next = current.clone();
                next.stage = "working".to_string();
                next.rev = next_rev;
                (
                    Some(next),
                    vec![resume_blocked_worker(
                        &current.ticket_id,
                        next_rev,
                        &event.text,
                    )],
                )
            } else if current.stage == "working" {
                let trimmed = strip_mentions(&event.text);
                if !trimmed.trim_matches(java_is_whitespace).is_empty() {
                    let next_rev = current.rev + 1;
                    let mut next = current.clone();
                    next.rev = next_rev;
                    next.steering_used = true;
                    (
                        Some(next),
                        vec![steer_worker(&current.ticket_id, next_rev, &trimmed)],
                    )
                } else {
                    discuss_or_intake(&event)
                }
            } else {
                discuss_or_intake(&event)
            }
        } else {
            discuss_or_intake(&event)
        };

    let mut out = Map::new();
    out.insert(
        "effects".into(),
        Value::Array(effects.into_iter().map(Value::Object).collect()),
    );
    out.insert(
        "new_state".into(),
        match new_state {
            Some(value) => Value::Object(state_to_map(&value)),
            None => Value::Null,
        },
    );
    let rendered = serde_json::to_string(&Value::Object(out)).map_err(|e| e.to_string())?;
    Ok(rendered)
}

/// Typed aggregate entry. Reuses the five-branch table above through
/// `port_state`, so the legacy `decideJson` and this entry share one judgement
/// source. The legacy entry and its 58 recorded cases stay byte-for-byte intact.
#[allow(non_snake_case)]
pub fn decideStateJson(state_json: String, event_json: String) -> Result<String, String> {
    crate::port_state::decide_state_json(state_json, event_json)
}

fn new_intake(event: &Event) -> (Option<State>, Vec<Map<String, Value>>) {
    let ticket_id = format!("ticket-{}-{}", event.conv_id, event.now_ms);
    let agent_key = event
        .mentioned_agent_key
        .clone()
        .unwrap_or_else(|| "agent".to_string());
    let state = State {
        ticket_id: ticket_id.clone(),
        conv_id: event.conv_id.clone(),
        stage: "proposed".to_string(),
        rev: 1,
        agent_key: agent_key.clone(),
        repo_path: String::new(),
        title: strip_mentions(&event.text),
        group_id: None,
        ws_id: event.ws_id.clone(),
        role: "worker".to_string(),
        assignee_name: None,
        model: None,
        dev_prompt: None,
        user_constraints: None,
        steering_used: false,
        session_id: None,
        attempt: 1,
        issue_key: None,
        created_at: event.now_ms,
    };
    (
        Some(state),
        vec![start_worker(
            &ticket_id,
            &agent_key,
            &event.text,
            &event.ws_id,
            1,
        )],
    )
}
