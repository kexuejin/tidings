//! Pure `decide_state_json` entry (design §2.5 / §6 phase 0-1).
//!
//! The legacy `decideJson` entry and its five-branch table in `port.rs` are
//! deliberately left byte-for-byte unchanged: 58 recorded cases plus the 528
//! JVM equivalence matrix are the regression net. This module reuses that
//! table by projecting the typed aggregate into the legacy wire shape, then
//! re-wraps its verdict as a typed `Decision`. New branches are added here,
//! selected by `Event.entry` / `Event.kind`, so the two prompt entry points
//! share one judgement table rather than growing a second implementation.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use crate::contract::{
    BAD_JSON, Decision, Effect, EffectReceipt, Event, OrchestratorState, TicketState,
    effect_identity, parse_event, parse_state, render,
};
use crate::port;

const BAD_SCHEMA: &str = "{\"error\":\"bad-schema\"}";

/// Bridge-shaped entry: two JSON strings in, one JSON string out.
/// A schema mismatch is reported, not silently coerced to an older shape.
pub fn decide_state_json(state_json: String, event_json: String) -> Result<String, String> {
    // Distinguish malformed JSON from a well-formed state of an unsupported
    // version; both sides of the bridge must report the same code.
    if serde_json::from_str::<Value>(&state_json).is_err() {
        return Ok(BAD_JSON.to_string());
    }
    let state = match parse_state(&state_json) {
        Ok(value) => value,
        Err(()) => return Ok(BAD_SCHEMA.to_string()),
    };
    let event = match parse_event(&event_json) {
        Ok(value) => value,
        Err(()) => return Ok(BAD_JSON.to_string()),
    };
    render(&decide(&state, &event))
}

/// Pure transition. No IO, no clock, no randomness: every judgement comes
/// from `event.facts`, every timestamp from `event.now_ms`.
pub fn decide(state: &OrchestratorState, event: &Event) -> Decision {
    let entry = if event.kind.is_empty() {
        event.fact_str("entry")
    } else {
        event.kind.as_str()
    };
    if entry == "prompt" || entry == "invoke_prompt" {
        // One judgement table for both entry points: the legacy five branches
        // win first, then the shared fact-driven tail overrides the fall-through.
        let legacy = decide_prompt(state, event);
        return crate::branches::prompt_tail_with_legacy(state, event, &legacy);
    }
    match crate::branches::extended(state, event) {
        Some(decision) => decision,
        // Unknown events are acknowledged without a transition.
        None => Decision {
            effects: Vec::new(),
            new_state: state.clone(),
        },
    }
}

fn decide_prompt(state: &OrchestratorState, event: &Event) -> Decision {
    let ticket_id = event.payload_str("ticket_id");
    let current = if ticket_id.is_empty() {
        if state.tickets.len() == 1 {
            state.tickets.values().next()
        } else {
            None
        }
    } else {
        state.tickets.get(ticket_id)
    };

    let legacy_state = match current {
        Some(ticket) => serde_json::to_string(&Value::Object(ticket_to_legacy(ticket)))
            .unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    };
    let legacy_event = legacy_event_json(event).to_string();
    let legacy_out = match port::decide_json(legacy_state, legacy_event) {
        Ok(value) => value,
        Err(message) => {
            return Decision {
                effects: Vec::new(),
                new_state: state.clone(),
            }
            .with_error(message);
        }
    };
    legacy_decision_to_typed(state, event, &legacy_out)
}

/// An error effect is data, never a thrown exception into the host loop.
trait WithError {
    fn with_error(self, message: String) -> Self;
}

impl WithError for Decision {
    fn with_error(mut self, message: String) -> Self {
        let mut payload = BTreeMap::new();
        payload.insert("message".to_string(), Value::String(message));
        let (effect_id, idempotency_key) = effect_identity("error", 0, "DecisionError", &payload);
        self.effects.push(Effect {
            effect_id,
            idempotency_key,
            kind: "DecisionError".to_string(),
            payload,
        });
        self
    }
}

fn legacy_event_json(event: &Event) -> Value {
    let mut out = Map::new();
    out.insert("conv_id".into(), Value::String(event.conv_id.clone()));
    out.insert(
        "cognitive_intent".into(),
        Value::from(event.fact_i64("cognitive_intent", 1)),
    );
    out.insert(
        "explicit_mention".into(),
        Value::Bool(event.fact_bool("explicit_mention")),
    );
    out.insert(
        "has_follow_up_handler".into(),
        Value::Bool(event.fact_bool("has_follow_up_handler")),
    );
    out.insert("kind".into(), Value::String(event.kind.clone()));
    out.insert("now_ms".into(), Value::from(event.now_ms));
    out.insert(
        "mentioned_agent_key".into(),
        string_or_null(event.payload.get("mentioned_agent_key")),
    );
    out.insert(
        "reply_to_id".into(),
        string_or_null(event.payload.get("reply_to_id")),
    );
    out.insert(
        "text".into(),
        Value::String(event.payload_str("text").to_string()),
    );
    out.insert("ws_id".into(), string_or_null(event.payload.get("ws_id")));
    Value::Object(out)
}

fn string_or_null(value: Option<&Value>) -> Value {
    match value.and_then(Value::as_str) {
        Some(text) => Value::String(text.to_string()),
        None => Value::Null,
    }
}

fn ticket_to_legacy(ticket: &TicketState) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("agent_key".into(), Value::String(ticket.agent_key.clone()));
    out.insert(
        "assignee_name".into(),
        string_or_null_opt(&ticket.assignee_name),
    );
    out.insert("attempt".into(), Value::from(ticket.attempt));
    out.insert("conv_id".into(), Value::String(ticket.conv_id.clone()));
    out.insert("created_at".into(), Value::from(ticket.created_at));
    out.insert("dev_prompt".into(), string_or_null_opt(&ticket.dev_prompt));
    out.insert("group_id".into(), string_or_null_opt(&ticket.group_id));
    out.insert("issue_key".into(), string_or_null_opt(&ticket.issue_key));
    out.insert("model".into(), string_or_null_opt(&ticket.model));
    out.insert("repo_path".into(), Value::String(ticket.repo_path.clone()));
    out.insert("rev".into(), Value::from(ticket.rev));
    out.insert("role".into(), Value::String(ticket.role.clone()));
    out.insert("session_id".into(), string_or_null_opt(&ticket.session_id));
    out.insert("stage".into(), Value::String(ticket.stage.clone()));
    out.insert("steering_used".into(), Value::Bool(ticket.steering_used));
    out.insert("ticket_id".into(), Value::String(ticket.ticket_id.clone()));
    out.insert("title".into(), Value::String(ticket.title.clone()));
    out.insert(
        "user_constraints".into(),
        string_or_null_opt(&ticket.user_constraints),
    );
    out.insert("ws_id".into(), string_or_null_opt(&ticket.ws_id));
    out
}

fn string_or_null_opt(value: &Option<String>) -> Value {
    match value {
        Some(text) => Value::String(text.clone()),
        None => Value::Null,
    }
}

fn map_string(map: &Map<String, Value>, key: &str) -> Option<String> {
    map.get(key).and_then(Value::as_str).map(str::to_string)
}

fn map_i64(map: &Map<String, Value>, key: &str, default: i64) -> i64 {
    match map.get(key) {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(default),
        _ => default,
    }
}

fn map_bool(map: &Map<String, Value>, key: &str) -> bool {
    map.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn ticket_from_legacy(map: &Map<String, Value>) -> TicketState {
    TicketState {
        agent_key: map_string(map, "agent_key").unwrap_or_default(),
        assignee_name: map_string(map, "assignee_name"),
        attempt: map_i64(map, "attempt", 1),
        conv_id: map_string(map, "conv_id").unwrap_or_default(),
        created_at: map_i64(map, "created_at", 0),
        dev_prompt: map_string(map, "dev_prompt"),
        group_id: map_string(map, "group_id"),
        issue_key: map_string(map, "issue_key"),
        model: map_string(map, "model"),
        repo_path: map_string(map, "repo_path").unwrap_or_default(),
        rev: map_i64(map, "rev", 0),
        role: map_string(map, "role").unwrap_or_else(|| "worker".to_string()),
        session_id: map_string(map, "session_id"),
        stage: map_string(map, "stage").unwrap_or_default(),
        steering_used: map_bool(map, "steering_used"),
        ticket_id: map_string(map, "ticket_id").unwrap_or_default(),
        title: map_string(map, "title").unwrap_or_default(),
        user_constraints: map_string(map, "user_constraints"),
        ws_id: map_string(map, "ws_id"),
        ..TicketState::default()
    }
}

fn legacy_decision_to_typed(state: &OrchestratorState, event: &Event, legacy: &str) -> Decision {
    let value: Value = match serde_json::from_str(legacy) {
        Ok(value) => value,
        Err(_) => {
            return Decision {
                effects: Vec::new(),
                new_state: state.clone(),
            };
        }
    };
    let obj = match value.as_object() {
        Some(obj) => obj,
        None => {
            return Decision {
                effects: Vec::new(),
                new_state: state.clone(),
            };
        }
    };
    let mut next = state.clone();
    if let Some(new_ticket) = obj.get("new_state").and_then(Value::as_object) {
        let mut ticket = ticket_from_legacy(new_ticket);
        // Fields the legacy five-branch table does not carry must survive the
        // projection; otherwise a plan decision would be silently dropped.
        if let Some(old) = state.tickets.get(&ticket.ticket_id) {
            ticket.plan_decision_json = old.plan_decision_json.clone();
            ticket.review_by_json = old.review_by_json.clone();
        }
        next.tickets
            .insert(ticket.ticket_id.clone(), ticket.clone());
        next.reviewable.remove(&ticket.ticket_id);
        if let Some(session_id) = ticket.session_id.as_ref() {
            next.card_index
                .session_ids
                .insert(ticket.ticket_id.clone(), session_id.clone());
        }
    }
    if event.facts.contains_key("facts_version") {
        next.facts_version = event.fact_str("facts_version").to_string();
    }
    let mut effects = Vec::new();
    if let Some(items) = obj.get("effects").and_then(Value::as_array) {
        for (ordinal, item) in items.iter().enumerate() {
            let Some(effect_obj) = item.as_object() else {
                continue;
            };
            let kind = map_string(effect_obj, "type").unwrap_or_default();
            let mut payload = BTreeMap::new();
            for (key, value) in effect_obj {
                if key == "type" {
                    continue;
                }
                payload.insert(key.clone(), value.clone());
            }
            let (effect_id, idempotency_key) =
                effect_identity(&event.event_id, ordinal, &kind, &payload);
            effects.push(Effect {
                effect_id: effect_id.clone(),
                idempotency_key: idempotency_key.clone(),
                kind: kind.clone(),
                payload,
            });
            next.outbox.push(EffectReceipt {
                effect_id,
                idempotency_key,
                status: "pending".to_string(),
            });
        }
    }
    Decision {
        effects,
        new_state: next,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::SCHEMA_VERSION;

    fn base_state() -> OrchestratorState {
        OrchestratorState {
            schema_version: SCHEMA_VERSION,
            ..OrchestratorState::default()
        }
    }

    fn event(kind: &str, text: &str) -> Event {
        let mut payload = BTreeMap::new();
        payload.insert("text".into(), Value::String(text.to_string()));
        Event {
            conv_id: "g1".into(),
            event_id: "e1".into(),
            facts: BTreeMap::new(),
            kind: kind.to_string(),
            now_ms: 100,
            payload,
        }
    }

    #[test]
    fn blank_state_prompt_mints_ticket_and_typed_effect() {
        let mut event = event("prompt", "fix login");
        event
            .facts
            .insert("group_present".into(), Value::Bool(true));
        let decision = decide(&base_state(), &event);
        assert_eq!(decision.effects.len(), 1);
        assert_eq!(decision.effects[0].kind, "StartWorker");
        let key = &decision.effects[0].idempotency_key;
        assert!(key.starts_with("idem:e1:0:StartWorker:"), "unexpected key {key}");
        let digest = &key["idem:e1:0:StartWorker:".len()..];
        assert_eq!(digest.len(), 64, "payload digest must be 64 hex chars: {key}");
        assert!(digest.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
        assert_eq!(decision.new_state.tickets.len(), 1);
        assert_eq!(decision.new_state.outbox.len(), 1);
    }

    #[test]
    fn abort_bumps_rev_and_keeps_effect_order() {
        let mut state = base_state();
        let ticket = TicketState {
            ticket_id: "t1".into(),
            stage: "working".into(),
            rev: 4,
            ..TicketState::default()
        };
        state.tickets.insert("t1".into(), ticket);
        let decision = decide(&state, &event("prompt", "stop"));
        assert_eq!(decision.effects[0].kind, "AbortWorker");
        assert_eq!(decision.effects[1].kind, "Terminal");
        assert_eq!(decision.new_state.tickets["t1"].rev, 5);
        assert_eq!(decision.new_state.tickets["t1"].stage, "aborted");
    }

    #[test]
    fn local_ack_fact_emits_one_card_and_no_worker() {
        let mut event = event("prompt", "fix login");
        event.facts.insert("local_deterministic_ack".into(), Value::Bool(true));
        event.facts.insert("card_title".into(), Value::String("local ack title".into()));
        let decision = decide(&base_state(), &event);
        assert_eq!(decision.effects.len(), 1);
        assert_eq!(decision.effects[0].kind, "PublishCard");
        let spec = decision.effects[0].payload["card_spec"].as_object().unwrap();
        assert_eq!(spec["title"], Value::String("local ack title".into()));
        assert_eq!(spec["state"], Value::String("open".into()));
        assert!(decision.new_state.tickets.is_empty(), "a local ack must not mint a ticket");
    }

    #[test]
    fn local_ack_fact_absent_keeps_existing_prompt_behaviour() {
        // Reverse injection: without the host fact the new branch is inert.
        let event = event("prompt", "fix login");
        let decision = decide(&base_state(), &event);
        assert!(decision.effects.is_empty(), "plain prompt stays a no-op in this harness");
    }

    #[test]
    fn schema_mismatch_is_reported_not_coerced() {
        let out = decide_state_json("{\"schema_version\":9}".to_string(), "{}".to_string())
            .expect("entry");
        assert!(out.contains("bad-schema"));
    }

    #[test]
    fn facts_version_is_copied_from_event() {
        let mut event = event("prompt", "hello");
        event
            .facts
            .insert("facts_version".into(), Value::String("v7".into()));
        let decision = decide(&base_state(), &event);
        assert_eq!(decision.new_state.facts_version, "v7");
    }
}
