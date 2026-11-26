//! Typed contract for the orchestrator state coordinator (design §2).
//!
//! Everything crossing the FFI boundary is a JSON string; inside the crate the
//! shapes are owned by these serde types. All maps are `BTreeMap` so keys are
//! emitted in alphabetical order byte-for-byte, the same discipline the legacy
//! `port.rs` writer follows with `preserve_order`.
//!
//! Purity rule: this module contains no IO, no clock, no randomness and no
//! coroutines. The host injects `now_ms` and every host-computed judgement via
//! `Event.facts`; the reducer only reads them.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const SCHEMA_VERSION: u32 = 1;
pub const BAD_JSON: &str = "{\"error\":\"bad-json\"}";
pub const BAD_SCHEMA: &str = "{\"error\":\"bad-schema\"}";

/// Serializable half of a ticket. The other half (`Job`, `CompletableDeferred`,
/// follow-up lambdas) is a host runtime handle and never enters this struct.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TicketState {
    pub agent_key: String,
    pub assignee_name: Option<String>,
    pub attempt: i64,
    pub conv_id: String,
    pub created_at: i64,
    pub dev_prompt: Option<String>,
    pub group_id: Option<String>,
    pub issue_key: Option<String>,
    pub model: Option<String>,
    pub plan_decision_json: Option<String>,
    pub repo_path: String,
    pub rev: i64,
    pub review_by_json: Option<String>,
    pub role: String,
    pub session_id: Option<String>,
    pub stage: String,
    pub steering_used: bool,
    pub ticket_id: String,
    pub title: String,
    pub user_constraints: Option<String>,
    pub ws_id: Option<String>,
}

impl Default for TicketState {
    fn default() -> Self {
        Self {
            agent_key: String::new(),
            assignee_name: None,
            attempt: 1,
            conv_id: String::new(),
            created_at: 0,
            dev_prompt: None,
            group_id: None,
            issue_key: None,
            model: None,
            plan_decision_json: None,
            repo_path: String::new(),
            review_by_json: None,
            rev: 0,
            role: "worker".to_string(),
            session_id: None,
            stage: String::new(),
            steering_used: false,
            ticket_id: String::new(),
            title: String::new(),
            user_constraints: None,
            ws_id: None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CardIndex {
    pub group_by_card: BTreeMap<String, String>,
    pub patch_by_card: BTreeMap<String, PatchRef>,
    pub session_ids: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchRef {
    pub card_id: String,
    pub patch_path: String,
    pub ticket_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PendingState {
    pub bootstraps: BTreeMap<String, BootstrapSpec>,
    pub proposals: BTreeMap<String, Value>,
    pub prototype_inputs: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct BootstrapSpec {
    pub repo_path: String,
    pub ticket_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PendingInvocation {
    pub correlation_id: String,
    pub purpose: String,
    pub round: i64,
    pub ticket_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct EffectReceipt {
    pub effect_id: String,
    pub idempotency_key: String,
    pub status: String,
}

/// Global immutable aggregate. `decide` always returns a brand-new value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OrchestratorState {
    pub card_index: CardIndex,
    pub facts_version: String,
    pub invocations: BTreeMap<String, PendingInvocation>,
    pub outbox: Vec<EffectReceipt>,
    pub pending: PendingState,
    pub reviewable: BTreeMap<String, TicketState>,
    pub schema_version: u32,
    pub tickets: BTreeMap<String, TicketState>,
}

impl Default for OrchestratorState {
    fn default() -> Self {
        Self {
            card_index: CardIndex::default(),
            facts_version: "empty".to_string(),
            invocations: BTreeMap::new(),
            outbox: Vec::new(),
            pending: PendingState::default(),
            reviewable: BTreeMap::new(),
            schema_version: SCHEMA_VERSION,
            tickets: BTreeMap::new(),
        }
    }
}

/// Host-to-reducer input. `event_id` and `now_ms` are injected by the host so
/// the reducer never generates an id or reads a clock on its own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub conv_id: String,
    pub event_id: String,
    /// Host-computed judgements: abort/authorization/exec-profile/timing.
    /// One fact has one source; `facts_version` is mirrored into the new state.
    pub facts: BTreeMap<String, Value>,
    pub kind: String,
    pub now_ms: i64,
    /// Flat payload (text, ticket_id, card_id, ...). Complex domain objects
    /// arrive as opaque JSON strings, never as typed domain dependencies.
    pub payload: BTreeMap<String, Value>,
}

impl Event {
    pub fn fact_str(&self, key: &str) -> &str {
        self.facts.get(key).and_then(Value::as_str).unwrap_or("")
    }

    pub fn fact_i64(&self, key: &str, default: i64) -> i64 {
        match self.facts.get(key) {
            Some(Value::Number(n)) => n.as_i64().unwrap_or(default),
            _ => default,
        }
    }

    pub fn fact_bool(&self, key: &str) -> bool {
        self.facts
            .get(key)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }

    pub fn payload_str(&self, key: &str) -> &str {
        self.payload.get(key).and_then(Value::as_str).unwrap_or("")
    }

    pub fn payload_i64(&self, key: &str, default: i64) -> i64 {
        match self.payload.get(key) {
            Some(Value::Number(n)) => n.as_i64().unwrap_or(default),
            _ => default,
        }
    }
}

/// Reducer-to-host output. `card_json` is deliberately absent: the host builds
/// card JSON from `CardSpec` so frame budgets keep a single owner (design §2.4 b).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CardSpec {
    pub artifacts: Vec<String>,
    pub banner: Option<String>,
    pub percent: Option<i64>,
    pub rev: i64,
    pub state: String,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Effect {
    pub effect_id: String,
    pub idempotency_key: String,
    pub kind: String,
    pub payload: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Decision {
    pub effects: Vec<Effect>,
    pub new_state: OrchestratorState,
}

/// Canonical JSON string of a serde value: object keys sorted at EVERY level,
/// no whitespace, strings JSON-escaped. This is byte-identical to the Kotlin
/// `StateJsonCodec.stringify` used when recording the reference vectors.
/// `serde_json::to_string` alone is not enough here: with `preserve_order` a
/// nested object keeps insertion order, which can differ from the Kotlin mirror.
fn canonical_value(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => serde_json::to_string(s).expect("string escape"),
        Value::Array(items) => {
            let body = items.iter().map(canonical_value).collect::<Vec<_>>().join(",");
            format!("[{body}]")
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let body = keys
                .into_iter()
                .map(|key| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(key).expect("key escape"),
                        canonical_value(&map[key]),
                    )
                })
                .collect::<Vec<_>>()
                .join(",");
            format!("{{{body}}}")
        }
    }
}

/// Lowercase hex SHA-256, padded to 64 chars exactly like the Kotlin mirror.
fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest.iter() {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// Canonical-payload SHA-256, the single source of the digest embedded in every
/// effect idempotency key. Exposed so the effect-store adapter can recompute the
/// same digest from a reducer `Effect.payload` without copying the canonicalizer.
/// Keep this byte-identical to `StateJsonCodec.stringify` on the Kotlin mirror.
pub fn canonical_payload_sha256(payload: &BTreeMap<String, Value>) -> String {
    let payload_value = Value::Object(payload.clone().into_iter().collect());
    sha256_hex(canonical_value(&payload_value).as_bytes())
}

/// A deterministic effect id / idempotency key. Reducer has no clock and no
/// random source, so both are derived from the host-supplied `event_id`, the
/// effect's ordinal, its kind and a SHA-256 of its canonical payload. The
/// ordinal salts two effects of the same kind inside one decision (design §3.5
/// item 2); the payload digest stops a fact drift (same event/ordinal/kind,
/// different payload) from being swallowed as a duplicate effect (phase-2 ruling).
pub fn effect_identity(
    event_id: &str,
    ordinal: usize,
    kind: &str,
    payload: &BTreeMap<String, Value>,
) -> (String, String) {
    let prefix = format!("{event_id}:{ordinal}");
    let hash = canonical_payload_sha256(payload);
    (
        format!("fx:{prefix}"),
        format!("idem:{prefix}:{kind}:{hash}"),
    )
}

pub(crate) fn parse_state(json: &str) -> Result<OrchestratorState, ()> {
    if json.trim() == "null" {
        return Ok(OrchestratorState::default());
    }
    let state: OrchestratorState = serde_json::from_str(json).map_err(|_| ())?;
    if state.schema_version != SCHEMA_VERSION {
        return Err(());
    }
    Ok(state)
}

pub(crate) fn parse_event(json: &str) -> Result<Event, ()> {
    serde_json::from_str(json).map_err(|_| ())
}

pub fn render<T: Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_state_roundtrips_with_alphabetical_keys() {
        let state = OrchestratorState::default();
        let json = render(&state).expect("render");
        assert!(json.starts_with("{\"card_index\":"));
        assert!(json.contains("\"facts_version\":\"empty\""));
        assert!(json.ends_with("\"tickets\":{}}"));
        let back = parse_state(&json).expect("parse");
        assert_eq!(state, back);
    }

    #[test]
    fn rejects_wrong_schema_version() {
        let mut json = render(&OrchestratorState::default()).expect("render");
        json = json.replacen("\"schema_version\":1", "\"schema_version\":9", 1);
        assert_eq!(parse_state(&json), Err(()));
    }

    #[test]
    fn effect_identity_is_deterministic_and_ordinal_salted() {
        let payload = BTreeMap::new();
        assert_eq!(
            effect_identity("e7", 0, "PublishCard", &payload),
            (
                "fx:e7:0".to_string(),
                "idem:e7:0:PublishCard:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
                    .to_string()
            )
        );
        assert_ne!(
            effect_identity("e7", 0, "PublishCard", &payload).1,
            effect_identity("e7", 1, "PublishCard", &payload).1
        );
    }

    #[test]
    fn canonical_payload_hash_matches_kotlin_reference_constants() {
        // Fixed constants shared with IdempotencyKeyParityTest on the Kotlin
        // side. Either canonicalization drifting makes one of these fail.
        let mut nested = BTreeMap::new();
        let mut card = BTreeMap::new();
        card.insert("state".to_string(), Value::String("done".to_string()));
        card.insert("rev".to_string(), Value::from(2));
        nested.insert("card".to_string(), Value::Object(card.into_iter().collect()));
        nested.insert("rev".to_string(), Value::from(5));
        assert_eq!(
            effect_identity("e1", 0, "FlipCard", &nested).1,
            "idem:e1:0:FlipCard:4fbf5bf9cdca90e861c48528861d31c4a79b3a31470005acb7734d66219c4681",
        );
    }

    #[test]
    fn canonical_payload_sha256_is_the_key_suffix_single_source() {
        let mut payload = BTreeMap::new();
        payload.insert("state".to_string(), Value::String("done".to_string()));
        payload.insert("rev".to_string(), Value::from(2));
        let digest = canonical_payload_sha256(&payload);
        let (_, key) = effect_identity("e9", 0, "FlipCard", &payload);
        assert!(key.ends_with(&format!(":{digest}")), "key={key} digest={digest}");
        assert_eq!(digest.len(), 64);
    }

    #[test]
    fn same_key_different_payload_yields_different_idem_key() {
        let mut a = BTreeMap::new();
        a.insert("state".to_string(), Value::String("working".to_string()));
        let mut b = BTreeMap::new();
        b.insert("state".to_string(), Value::String("done".to_string()));
        assert_ne!(
            effect_identity("e7", 0, "FlipCard", &a).1,
            effect_identity("e7", 0, "FlipCard", &b).1,
        );
        // Byte-identical payloads (even with different insertion order) agree.
        let mut a2 = BTreeMap::new();
        a2.insert("state".to_string(), Value::String("working".to_string()));
        assert_eq!(
            effect_identity("e7", 0, "FlipCard", &a).1,
            effect_identity("e7", 0, "FlipCard", &a2).1,
        );
    }
}
