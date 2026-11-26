// SPDX-License-Identifier: GPL-3.0-only

//! Injectable effect-execution seam. The runner owns commit/receipt bookkeeping;
//! a host-provided handler owns the real side effect. Only `PublishCard` has a
//! real handler in this spike; every other kind fails closed.

use std::path::Path;
use std::sync::Arc;

use effect_store::{EffectOutcome, EffectSpec};
use serde_json::Value;
use tenon_ui_data::Store as UiStore;
use ticket_reducer::contract::{Effect, Event};

/// Per-effect host context. The runner builds it from the event that produced
/// the decision; the reducer never sees it, so no host data leaks into state.
pub struct ExecContext<'a> {
    pub event: &'a Event,
}

/// Real execution seam. Implementations must be `Send + Sync`: parallel-safe
/// batches run handlers on scoped threads.
pub trait ExecHandler: Send + Sync {
    fn execute(&self, effect: &Effect, spec: &EffectSpec, ctx: &ExecContext<'_>) -> EffectOutcome;
}

/// Fail-closed default: no effect is silently claimed as done.
pub struct DefaultHandler;

impl ExecHandler for DefaultHandler {
    fn execute(&self, effect: &Effect, _spec: &EffectSpec, _ctx: &ExecContext<'_>) -> EffectOutcome {
        EffectOutcome::Failure(format!("unsupported effect kind: {}", effect.kind))
    }
}

/// The one real handler: `PublishCard` writes a TaskCard (and its source
/// message) into the host-supplied `ui.db` through `tenon-ui-data`.
///
/// Idempotence is anchored on `spec.idempotency_key` used as the card's
/// `issue_key`: before creating, an existing card with the same key is returned
/// as a success receipt without writing anything, so a replay cannot build a
/// second card even if the outbox row is re-claimed.
pub struct UiDataHandler {
    store: Arc<UiStore>,
}

impl UiDataHandler {
    /// `path` is supplied by the host (e.g. `<data dir>/ui.db`); no absolute
    /// path or home directory is resolved here.
    pub fn open(path: &Path) -> Result<Self, String> {
        Ok(Self { store: Arc::new(UiStore::open(path)?) })
    }

    pub fn from_store(store: Arc<UiStore>) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &Arc<UiStore> {
        &self.store
    }
}

fn as_str(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).unwrap_or("")
}

impl ExecHandler for UiDataHandler {
    fn execute(&self, effect: &Effect, spec: &EffectSpec, ctx: &ExecContext<'_>) -> EffectOutcome {
        if effect.kind != "PublishCard" {
            return EffectOutcome::Failure(format!("unsupported effect kind: {}", effect.kind));
        }

        let card_spec = match effect.payload.get("card_spec").and_then(Value::as_object) {
            Some(obj) => obj,
            None => return EffectOutcome::Failure("PublishCard missing card_spec".to_string()),
        };
        let state = as_str(card_spec.get("state"));
        let title = {
            let t = as_str(card_spec.get("title"));
            if t.is_empty() { ctx.event.payload_str("text") } else { t }
        };
        if title.is_empty() {
            return EffectOutcome::Failure("PublishCard has no title".to_string());
        }

        // Deterministic anchor: same effect key always maps to the same card.
        let issue_key = spec.idempotency_key.as_str();
        match self.store.task_cards(None) {
            Ok(cards) => {
                if let Some(existing) = cards.iter().find(|c| c.issue_key.as_deref() == Some(issue_key)) {
                    return EffectOutcome::Success(format!("card:{}:existing", existing.card_id));
                }
            }
            Err(e) => return EffectOutcome::Failure(format!("ui.db read failed: {e}")),
        }

        let conv_id = if ctx.event.conv_id.is_empty() { "effect-conv" } else { &ctx.event.conv_id };
        let assignee = {
            let a = ctx.event.payload_str("mentioned_agent_key");
            if a.is_empty() { "worker" } else { a }
        };
        let topic = {
            let t = ctx.event.payload_str("topic");
            if t.starts_with('#') { Some(t) } else { None }
        };
        let card = match self.store.create_task(
            conv_id,
            title,
            assignee,
            "group",
            "group",
            "task",
            topic,
            None,
            None,
            None,
            Some(issue_key),
        ) {
            Ok(card) => card,
            Err(e) => return EffectOutcome::Failure(format!("ui.db create_task failed: {e}")),
        };

        // A terminal card also advances the task through the single write action.
        // This is deliberately after creation; a failure here is recorded as a
        // failed receipt, never as a silent success.
        let action = match state {
            "done" => Some("done"),
            "blocked" | "aborted" => Some("escalate"),
            _ => None,
        };
        if let Some(action) = action {
            if let Err(e) = self.store.task_action(&card.card_id, action) {
                return EffectOutcome::Failure(format!("ui.db task_action failed: {e}"));
            }
        }

        EffectOutcome::Success(format!("card:{}:created", card.card_id))
    }
}
