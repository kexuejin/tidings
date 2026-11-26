// SPDX-License-Identifier: GPL-3.0-only

//! Serial-by-default effect runner. It commits the whole decision through the
//! durable four-phase journal first, then executes rows in the reducer's own
//! order — `outbox` key order is lexicographic and must never be used as a
//! substitute (design §3.2: terminal-before-card, register-before-card).

use std::collections::BTreeSet;
use std::sync::Arc;

use effect_store::{CommitOutcome, CrashPoint, EffectStore, StoreHandle};
use ticket_reducer::contract::{Decision, Effect, Event};

use crate::adapter::{adapt_effects, AdapterError};
use crate::handler::{ExecContext, ExecHandler};

/// Default is strict serial execution. A host may declare effect ids that are
/// provably independent (different ticket/target) as `ParallelSafe`; the runner
/// still keeps every order-sensitive effect as a serial barrier.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum ExecutionPolicy {
    #[default]
    Serial,
    ParallelSafe(BTreeSet<String>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RunStatus {
    Success,
    Failed,
    Uncertain,
    /// Row was already claimed/done by an earlier run; never re-executed.
    Skipped,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EffectRunRecord {
    pub effect_id: String,
    pub idempotency_key: String,
    pub kind: String,
    pub status: RunStatus,
    /// Success receipt or failure error; `None` for uncertain/skipped.
    pub detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RunnerError {
    Adapter(AdapterError),
    Commit(CommitOutcome),
}

/// Effects whose relative order encodes a host-visible timing invariant. Two
/// such effects are never placed in the same parallel batch, even if the host
/// marks them parallel-safe.
pub fn is_ordering_sensitive(kind: &str) -> bool {
    matches!(kind, "Terminal" | "CompleteTicket" | "AbortWorker" | "PublishCard" | "FlipCard")
}

pub struct EffectRunner<H: ExecHandler> {
    handler: Arc<H>,
}

impl<H: ExecHandler> EffectRunner<H> {
    pub fn new(handler: Arc<H>) -> Self {
        Self { handler }
    }

    /// Commit then execute one decision. Replaying the same event is a no-op at
    /// the ledger level (`AlreadyCommitted`) and a no-op at the effect level
    /// (no pending row left), so the whole pipeline is exactly-once observable.
    pub fn execute<S: StoreHandle + Sync>(
        &self,
        store: &EffectStore<S>,
        decision: &Decision,
        event: &Event,
        policy: &ExecutionPolicy,
    ) -> Result<Vec<EffectRunRecord>, RunnerError> {
        if decision.effects.is_empty() {
            return Ok(Vec::new());
        }

        let specs = adapt_effects(&decision.effects).map_err(RunnerError::Adapter)?;
        let commit = store.commit_batch_seam(
            &format!("commit:{}", event.event_id),
            &specs,
            &event.event_id,
            CrashPoint::None,
            None,
        );
        match commit {
            CommitOutcome::Applied | CommitOutcome::AlreadyCommitted => {}
            other => return Err(RunnerError::Commit(other)),
        }

        let mut records = Vec::with_capacity(specs.len());
        let mut parallel_batch: Vec<(&Effect, &effect_store::EffectSpec)> = Vec::new();
        for (effect, spec) in decision.effects.iter().zip(specs.iter()) {
            let declared_safe = match policy {
                ExecutionPolicy::Serial => false,
                ExecutionPolicy::ParallelSafe(ids) => ids.contains(&spec.effect_id),
            };
            if !declared_safe || is_ordering_sensitive(&effect.kind) {
                if !parallel_batch.is_empty() {
                    records.extend(self.run_batch(store, &parallel_batch, event));
                    parallel_batch.clear();
                }
                records.push(self.run_one(store, effect, spec, event));
            } else {
                parallel_batch.push((effect, spec));
            }
        }
        if !parallel_batch.is_empty() {
            records.extend(self.run_batch(store, &parallel_batch, event));
        }
        Ok(records)
    }

    fn run_one<S: StoreHandle>(
        &self,
        store: &EffectStore<S>,
        effect: &Effect,
        spec: &effect_store::EffectSpec,
        event: &Event,
    ) -> EffectRunRecord {
        let mut record = EffectRunRecord {
            effect_id: effect.effect_id.clone(),
            idempotency_key: spec.idempotency_key.clone(),
            kind: effect.kind.clone(),
            status: RunStatus::Skipped,
            detail: Some("not-pending".to_string()),
        };
        // A missing pending row means the effect was already claimed, done or
        // failed. Uncertain rows are deliberately never retried.
        if store.claim_pending_key(&spec.idempotency_key).is_none() {
            return record;
        }

        let ctx = ExecContext { event };
        let outcome = self.handler.execute(effect, spec, &ctx);
        let status = match &outcome {
            effect_store::EffectOutcome::Success(_) => RunStatus::Success,
            effect_store::EffectOutcome::Failure(_) => RunStatus::Failed,
            effect_store::EffectOutcome::Uncertain => RunStatus::Uncertain,
        };
        record.detail = match &outcome {
            effect_store::EffectOutcome::Success(r) => Some(r.clone()),
            effect_store::EffectOutcome::Failure(e) => Some(e.clone()),
            effect_store::EffectOutcome::Uncertain => None,
        };
        record.status = status;

        if let Err(e) = store.record_receipt(&spec.idempotency_key, outcome) {
            record.status = RunStatus::Failed;
            record.detail = Some(format!("receipt write failed: {e:?}"));
        }
        record
    }

    fn run_batch<S: StoreHandle + Sync>(
        &self,
        store: &EffectStore<S>,
        items: &[(&Effect, &effect_store::EffectSpec)],
        event: &Event,
    ) -> Vec<EffectRunRecord> {
        if items.len() == 1 {
            let (effect, spec) = items[0];
            return vec![self.run_one(store, effect, spec, event)];
        }
        std::thread::scope(|scope| {
            let handles: Vec<_> = items
                .iter()
                .map(|(effect, spec)| scope.spawn(|| self.run_one(store, effect, spec, event)))
                .collect();
            handles
                .into_iter()
                .zip(items.iter())
                .map(|(handle, (effect, spec))| {
                    handle.join().unwrap_or_else(|_| EffectRunRecord {
                        effect_id: effect.effect_id.clone(),
                        idempotency_key: spec.idempotency_key.clone(),
                        kind: effect.kind.clone(),
                        status: RunStatus::Failed,
                        detail: Some("parallel worker panicked".to_string()),
                    })
                })
                .collect()
        })
    }
}
