// SPDX-License-Identifier: GPL-3.0-only

//! Data model for the outbox ledger and the decision state.

use serde::{Deserialize, Serialize};

use crate::hash::canonical_bytes;

/// Opaque description of one effect to be committed. `payload_hash` is the
/// digest of the canonical payload; it is the payload_hash discipline that
/// makes "same idempotency key, different payload" a contract violation rather
/// than a silently swallowed duplicate (agent-sender rule).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EffectSpec {
    pub effect_id: String,
    pub idempotency_key: String,
    pub kind: String,
    pub payload_hash: String,
}

/// One durable outbox row. Status values: pending / done / failed / uncertain.
/// A success receipt is written only on explicit success; failure writes an
/// error; uncertain never writes success.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OutboxEntry {
    pub effect_id: String,
    pub idempotency_key: String,
    pub kind: String,
    pub payload_hash: String,
    pub status: String,
    pub receipt: Option<String>,
    pub error: Option<String>,
}

impl OutboxEntry {
    pub fn new(spec: &EffectSpec) -> Self {
        Self {
            effect_id: spec.effect_id.clone(),
            idempotency_key: spec.idempotency_key.clone(),
            kind: spec.kind.clone(),
            payload_hash: spec.payload_hash.clone(),
            status: "pending".to_string(),
            receipt: None,
            error: None,
        }
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        canonical_bytes(self)
    }

    /// None means missing or unreadable; the caller fail-closes on that.
    pub fn parse(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice(bytes).ok()
    }
}

/// Minimal decision state. The reducer's real aggregate is much larger; the
/// spike keeps only the two fields needed to observe "exactly once": the set
/// of processed event ids and a monotonic decision counter.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DecisionState {
    pub processed_events: Vec<String>,
    pub decision_count: i64,
}

impl DecisionState {
    pub fn to_bytes(&self) -> Vec<u8> {
        canonical_bytes(self)
    }

    pub fn parse(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice(bytes).ok()
    }
}
