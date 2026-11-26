// SPDX-License-Identifier: GPL-3.0-only

//! Effect -> EffectSpec adapter. The idempotency-key formula has exactly one
//! source (`ticket_reducer::contract`); this module recomputes it from the
//! payload and refuses to adapt an effect whose declared identity drifted.

use effect_store::EffectSpec;
use ticket_reducer::contract::{canonical_payload_sha256, effect_identity, Effect};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AdapterError {
    /// `effect_id` is not `fx:<event_id>:<ordinal>`.
    BadEffectId(String),
    /// Declared id/key does not match the digest recomputed from the payload.
    ContractViolation {
        effect_id: String,
        declared_key: String,
        recomputed_key: String,
    },
    /// The digest is not a 64-char lowercase hex string or is not the key suffix.
    BadPayloadHash { key: String, hash: String },
}

/// Split `fx:<event_id>:<ordinal>` from the right so an event id containing
/// colons still parses. The ordinal is the ordinal the reducer used to salt
/// repeated kinds within one decision.
fn parse_effect_id(effect_id: &str) -> Result<(&str, usize), AdapterError> {
    let rest = effect_id.strip_prefix("fx:").ok_or_else(|| AdapterError::BadEffectId(effect_id.to_string()))?;
    let (event_id, ordinal) = rest.rsplit_once(':').ok_or_else(|| AdapterError::BadEffectId(effect_id.to_string()))?;
    let ordinal = ordinal
        .parse::<usize>()
        .map_err(|_| AdapterError::BadEffectId(effect_id.to_string()))?;
    Ok((event_id, ordinal))
}

/// Adapt one reducer effect. Every field of `EffectSpec` is derived from the
/// effect itself; the payload digest is recomputed through the reducer's own
/// canonicalizer, never copied from a string, so a same-key/different-payload
/// effect is rejected here instead of reaching the durable ledger.
pub fn adapt(effect: &Effect) -> Result<EffectSpec, AdapterError> {
    let (event_id, ordinal) = parse_effect_id(&effect.effect_id)?;
    let (expected_id, expected_key) = effect_identity(event_id, ordinal, &effect.kind, &effect.payload);
    if expected_id != effect.effect_id || expected_key != effect.idempotency_key {
        return Err(AdapterError::ContractViolation {
            effect_id: effect.effect_id.clone(),
            declared_key: effect.idempotency_key.clone(),
            recomputed_key: expected_key,
        });
    }

    let payload_hash = canonical_payload_sha256(&effect.payload);
    if payload_hash.len() != 64
        || !payload_hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || !expected_key.ends_with(&format!(":{payload_hash}"))
    {
        return Err(AdapterError::BadPayloadHash {
            key: expected_key,
            hash: payload_hash,
        });
    }

    Ok(EffectSpec {
        effect_id: effect.effect_id.clone(),
        idempotency_key: effect.idempotency_key.clone(),
        kind: effect.kind.clone(),
        payload_hash,
    })
}

/// Adapt a whole decision, preserving order; fail fast on the first drift.
pub fn adapt_effects(effects: &[Effect]) -> Result<Vec<EffectSpec>, AdapterError> {
    effects.iter().map(adapt).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use serde_json::Value;

    fn effect(event_id: &str, ordinal: usize, kind: &str, payload: BTreeMap<String, Value>) -> Effect {
        let (effect_id, idempotency_key) = effect_identity(event_id, ordinal, kind, &payload);
        Effect { effect_id, idempotency_key, kind: kind.to_string(), payload }
    }

    #[test]
    fn adapt_preserves_identity_and_digest() {
        let mut payload = BTreeMap::new();
        payload.insert("state".to_string(), Value::String("blocked".to_string()));
        let e = effect("evt-1", 0, "PublishCard", payload);
        let spec = adapt(&e).expect("adapt");
        assert_eq!(spec.effect_id, e.effect_id);
        assert_eq!(spec.idempotency_key, e.idempotency_key);
        assert_eq!(spec.kind, "PublishCard");
        assert!(spec.payload_hash.len() == 64);
    }

    #[test]
    fn same_key_different_payload_is_contract_violation() {
        let mut payload = BTreeMap::new();
        payload.insert("state".to_string(), Value::String("open".to_string()));
        let mut e = effect("evt-1", 0, "PublishCard", payload);
        // Tamper the declared key while keeping the original payload: the
        // recomputed key no longer matches.
        e.idempotency_key = "idem:evt-1:0:PublishCard:0000000000000000000000000000000000000000000000000000000000000000".to_string();
        assert!(matches!(adapt(&e), Err(AdapterError::ContractViolation { .. })));
    }

    #[test]
    fn bad_effect_id_is_rejected() {
        let e = Effect {
            effect_id: "not-an-effect-id".to_string(),
            idempotency_key: "idem:x".to_string(),
            kind: "PublishCard".to_string(),
            payload: BTreeMap::new(),
        };
        assert!(matches!(adapt(&e), Err(AdapterError::BadEffectId(_))));
    }
}
