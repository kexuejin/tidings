// SPDX-License-Identifier: GPL-3.0-only

//! EffectExecutor foundation spike (state-coordination phase 2).
//!
//! This crate is the durable floor for "decisions all in Rust": an outbox
//! ledger, a four-phase commit journal that keeps state and outbox all-or-
//! nothing across crashes, idempotency with a payload-hash discipline, receipt
//! write-back, and a 0600 atomic file adapter whose root is host-supplied.
//!
//! It is deliberately NOT a full executor: effects are not really executed,
//! there is no HostAPI wiring and no desktop routing. Correctness is proven by
//! a crash-point matrix and reverse injections, not by a Kotlin-to-Rust diff
//! (there is no diff source for this new capability).

mod hash;
mod journal;
mod model;
mod store;

pub use journal::{recover_journal, JournalEntry, RecoveryReport, JOURNAL_PREFIX};
pub use model::{DecisionState, EffectSpec, OutboxEntry};
pub use store::{remove_tree_no_follow, FileStore, StoreHandle};

const STATE_KEY: &str = "state";
const OUTBOX_PREFIX: &str = "outbox/";

fn outbox_key(idempotency_key: &str) -> String {
    format!("{OUTBOX_PREFIX}{idempotency_key}")
}

/// Boundaries at which a simulated crash stops the commit. `AfterStateCas` and
/// `BeforeCommitted` are the same durable boundary: no write happens between
/// the state CAS and the COMMITTED mark.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommitStage {
    JournalWritten,
    WritesWritten,
    StateCassed,
    Committed,
}

/// Test seam for crash injection. Production callers use `CrashPoint::None`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CrashPoint {
    #[default]
    None,
    AfterJournal,
    AfterWrites,
    AfterStateCas,
    BeforeCommitted,
    AfterCommitted,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CommitOutcome {
    Applied,
    AlreadyCommitted,
    ContractViolation,
    Conflict,
    CasFailed,
    Crashed(CommitStage),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EffectOutcome {
    Success(String),
    Failure(String),
    Uncertain,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReceiptError {
    MissingEntry,
    CorruptEntry,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EffectRun {
    pub idempotency_key: String,
    pub outcome_tag: &'static str,
    pub recorded: bool,
}

/// The outbox + commit + receipt engine, generic over the storage seam so a
/// crash test can reopen the same on-disk store after a simulated restart.
pub struct EffectStore<S: StoreHandle> {
    store: S,
}

impl EffectStore<FileStore> {
    /// `root` and `namespace` both come from parameters; the crate never
    /// resolves a path on its own.
    pub fn open(root: impl AsRef<std::path::Path>, namespace: &str) -> Self {
        Self::new(FileStore::open(root, namespace))
    }
}

impl<S: StoreHandle> EffectStore<S> {
    pub fn new(store: S) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &S {
        &self.store
    }

    /// Resolve every unfinished journal on restart. Broken entries are listed,
    /// never guessed at.
    pub fn recover(&self) -> RecoveryReport {
        recover_journal(&self.store)
    }

    pub fn state(&self) -> DecisionState {
        self.store
            .get(STATE_KEY)
            .and_then(|b| DecisionState::parse(&b))
            .unwrap_or_default()
    }

    pub fn outbox_entry(&self, idempotency_key: &str) -> Option<OutboxEntry> {
        self.store
            .get(&outbox_key(idempotency_key))
            .and_then(|b| OutboxEntry::parse(&b))
    }

    pub fn list_outbox(&self) -> Vec<OutboxEntry> {
        self.store
            .list(OUTBOX_PREFIX)
            .into_iter()
            .filter_map(|key| self.store.get(&key))
            .filter_map(|bytes| OutboxEntry::parse(&bytes))
            .collect()
    }

    /// Production entry point. One effect, one durable decision.
    pub fn commit_atomic(
        &self,
        commit_id: &str,
        effect: &EffectSpec,
        event_id: &str,
    ) -> CommitOutcome {
        self.commit_atomic_seam(commit_id, effect, event_id, CrashPoint::None, None)
    }

    /// Test seam: `crash_point` stops at a phase boundary; `expected_version`
    /// injects a stale state version to check CAS rejection.
    pub fn commit_atomic_seam(
        &self,
        commit_id: &str,
        effect: &EffectSpec,
        event_id: &str,
        crash_point: CrashPoint,
        expected_version: Option<i64>,
    ) -> CommitOutcome {
        self.commit_batch_seam(
            commit_id,
            std::slice::from_ref(effect),
            event_id,
            crash_point,
            expected_version,
        )
    }

    /// Multi-key commit: journal COMMITTING -> all outbox rows -> state CAS ->
    /// COMMITTED. The journal names every write key, so recovery can roll the
    /// whole batch forward or back. A partial duplicate set is a conflict, not
    /// a chance to fabricate the missing half.
    pub fn commit_batch_seam(
        &self,
        commit_id: &str,
        effects: &[EffectSpec],
        event_id: &str,
        crash_point: CrashPoint,
        expected_version: Option<i64>,
    ) -> CommitOutcome {
        assert!(!effects.is_empty(), "a commit must carry at least one effect");
        let jkey = journal::journal_key(STATE_KEY);
        let keys: Vec<String> = effects
            .iter()
            .map(|e| outbox_key(&e.idempotency_key))
            .collect();

        let mut duplicates = 0usize;
        for (effect, key) in effects.iter().zip(keys.iter()) {
            if let Some(bytes) = self.store.get(key) {
                match OutboxEntry::parse(&bytes) {
                    Some(existing) if existing.payload_hash == effect.payload_hash => {
                        duplicates += 1;
                    }
                    Some(_) => return CommitOutcome::ContractViolation,
                    None => return CommitOutcome::Conflict,
                }
            }
        }
        if duplicates == effects.len() {
            return CommitOutcome::AlreadyCommitted;
        }
        if duplicates > 0 {
            return CommitOutcome::Conflict;
        }

        match JournalEntry::parse(self.store.get(&jkey).as_deref()) {
            Some(Ok(entry)) if entry.payload.status == "COMMITTING" => {
                return CommitOutcome::Conflict
            }
            Some(Err(_)) => return CommitOutcome::Conflict,
            _ => {}
        }

        let state = self.state();
        if state.processed_events.iter().any(|e| e == event_id) {
            // State says this event was applied but the outbox row is gone.
            // Never fabricate a second effect on an inconsistent store.
            return CommitOutcome::Conflict;
        }
        let mut next_state = state;
        next_state.processed_events.push(event_id.to_string());
        next_state.decision_count += 1;
        let state_bytes = next_state.to_bytes();
        let post_hash = hash::sha256_hex(&state_bytes);
        let rows: Vec<Vec<u8>> = effects.iter().map(OutboxEntry::new).map(|e| e.to_bytes()).collect();
        let expected = expected_version.unwrap_or_else(|| self.store.version(STATE_KEY));

        let committing = JournalEntry::new(commit_id, STATE_KEY, expected, &post_hash, &keys);
        if !self
            .store
            .cas(&jkey, self.store.version(&jkey), &committing.to_bytes())
        {
            return CommitOutcome::Conflict;
        }
        if crash_point == CrashPoint::AfterJournal {
            return CommitOutcome::Crashed(CommitStage::JournalWritten);
        }

        for (key, row) in keys.iter().zip(rows.iter()) {
            self.store.put(key, row);
        }
        if crash_point == CrashPoint::AfterWrites {
            return CommitOutcome::Crashed(CommitStage::WritesWritten);
        }

        if !self.store.cas(STATE_KEY, expected, &state_bytes) {
            for key in &keys {
                self.store.delete(key);
            }
            self.store.delete(&jkey);
            return CommitOutcome::CasFailed;
        }
        if crash_point == CrashPoint::AfterStateCas
            || crash_point == CrashPoint::BeforeCommitted
        {
            return CommitOutcome::Crashed(CommitStage::StateCassed);
        }

        let committed = committing.to_committed();
        let _ = self
            .store
            .cas(&jkey, self.store.version(&jkey), &committed.to_bytes());
        if crash_point == CrashPoint::AfterCommitted {
            return CommitOutcome::Crashed(CommitStage::Committed);
        }

        CommitOutcome::Applied
    }

    /// Rewrite an outbox row with the effect result. Success writes a receipt;
    /// failure writes an error; uncertain never writes success.
    pub fn record_receipt(
        &self,
        idempotency_key: &str,
        outcome: EffectOutcome,
    ) -> Result<(), ReceiptError> {
        let key = outbox_key(idempotency_key);
        let bytes = self.store.get(&key).ok_or(ReceiptError::MissingEntry)?;
        let mut entry = OutboxEntry::parse(&bytes).ok_or(ReceiptError::CorruptEntry)?;
        match outcome {
            EffectOutcome::Success(receipt) => {
                entry.status = "done".to_string();
                entry.receipt = Some(receipt);
                entry.error = None;
            }
            EffectOutcome::Failure(error) => {
                entry.status = "failed".to_string();
                entry.error = Some(error);
            }
            EffectOutcome::Uncertain => {
                entry.status = "uncertain".to_string();
            }
        }
        self.store.put(&key, &entry.to_bytes());
        Ok(())
    }

    /// Move pending rows to uncertain via CAS before invoking the effect. A
    /// crash after this claim leaves the row uncertain, never re-executed.
    pub fn claim_pending(&self) -> Vec<OutboxEntry> {
        let mut claimed = Vec::new();
        for key in self.store.list(OUTBOX_PREFIX) {
            let Some(bytes) = self.store.get(&key) else {
                continue;
            };
            let Some(entry) = OutboxEntry::parse(&bytes) else {
                continue;
            };
            if entry.status != "pending" {
                continue;
            }
            let mut in_flight = entry.clone();
            in_flight.status = "uncertain".to_string();
            let version = self.store.version(&key);
            if self.store.cas(&key, version, &in_flight.to_bytes()) {
                claimed.push(entry);
            }
        }
        claimed
    }

    /// Claim one specific pending row (decision order matters: `claim_pending`
    /// walks keys in lexicographic order, not the reducer's effect order). A
    /// CAS moves `pending -> uncertain`; a second caller sees `None` and never
    /// runs the effect twice. Missing or corrupt rows fail closed.
    pub fn claim_pending_key(&self, idempotency_key: &str) -> Option<OutboxEntry> {
        let key = outbox_key(idempotency_key);
        let bytes = self.store.get(&key)?;
        let entry = OutboxEntry::parse(&bytes)?;
        if entry.status != "pending" {
            return None;
        }
        let mut in_flight = entry.clone();
        in_flight.status = "uncertain".to_string();
        let version = self.store.version(&key);
        if self.store.cas(&key, version, &in_flight.to_bytes()) {
            Some(entry)
        } else {
            None
        }
    }

    /// Drive pending rows through an injected effect runner and write receipts.
    pub fn run_effects<F>(&self, runner: F) -> Vec<EffectRun>
    where
        F: Fn(&OutboxEntry) -> EffectOutcome,
    {
        let mut runs = Vec::new();
        for entry in self.claim_pending() {
            let idempotency_key = entry.idempotency_key.clone();
            let outcome = runner(&entry);
            let outcome_tag = match &outcome {
                EffectOutcome::Success(_) => "success",
                EffectOutcome::Failure(_) => "failure",
                EffectOutcome::Uncertain => "uncertain",
            };
            let recorded = self.record_receipt(&idempotency_key, outcome).is_ok();
            runs.push(EffectRun {
                idempotency_key,
                outcome_tag,
                recorded,
            });
        }
        runs
    }
}
