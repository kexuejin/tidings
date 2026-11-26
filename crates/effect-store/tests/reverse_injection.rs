// SPDX-License-Identifier: GPL-3.0-only

//! Reverse verification. Every bad input must be judged red; the green path is
//! checked separately. A test that stays green under injection proves nothing.

mod common;

use common::{spec, spec_with_key, TestDir, H1, H2};
use effect_store::{CommitOutcome, CrashPoint, EffectStore, JournalEntry, ReceiptError, StoreHandle};

#[test]
fn positive_normal_commit_then_replay_is_green() {
    let dir = TestDir::new("positive");
    let store = EffectStore::open(&dir.path, "ns");
    let s = spec("e1", H1);
    assert_eq!(store.commit_atomic("c1", &s, "e1"), CommitOutcome::Applied);
    assert_eq!(
        store.commit_atomic("c1", &s, "e1"),
        CommitOutcome::AlreadyCommitted
    );
    assert_eq!(store.list_outbox().len(), 1);
    assert_eq!(store.state().decision_count, 1);
}

#[test]
fn stale_state_cas_is_rejected_and_leaves_no_effect() {
    let dir = TestDir::new("stale-cas");
    let store = EffectStore::open(&dir.path, "ns");
    assert_eq!(
        store.commit_atomic("c0", &spec("e0", H1), "e0"),
        CommitOutcome::Applied
    );
    // The real state version is now 1; inject the stale version 0.
    let outcome = store.commit_atomic_seam(
        "c1",
        &spec("e1", H1),
        "e1",
        CrashPoint::None,
        Some(0),
    );
    assert_eq!(outcome, CommitOutcome::CasFailed, "stale CAS must be red");
    assert!(
        store.outbox_entry(&format!("idem:e1:0:PublishCard:{H1}")).is_none(),
        "a rejected CAS must not leave an outbox row"
    );
    assert_eq!(store.state().decision_count, 1, "state must not advance");
}

#[test]
fn tampered_post_hash_is_reported_broken_and_never_writes_success() {
    let dir = TestDir::new("tamper-hash");
    let store = EffectStore::open(&dir.path, "ns");
    assert_eq!(
        store.commit_atomic_seam(
            "c1",
            &spec("e1", H1),
            "e1",
            CrashPoint::AfterWrites,
            None,
        ),
        CommitOutcome::Crashed(effect_store::CommitStage::WritesWritten)
    );

    let jkey = "journal/state";
    let mut journal = JournalEntry::parse(store.store().get(jkey).as_deref())
        .expect("journal exists")
        .expect("journal intact");
    journal.payload.post_hash = "0".repeat(64);
    // Deliberately do not recompute the integrity hash: tampering must be seen.
    store.store().put(jkey, &journal.to_bytes());

    let report = store.recover();
    assert!(!report.clean(), "tampered post-hash must be reported broken");
    assert_eq!(report.broken.len(), 1);
    assert_eq!(report.rolled_forward, 0, "must not roll forward on a broken journal");
    assert_eq!(report.rolled_back, 0, "must not guess rollback on a broken journal");
    let row = store
        .outbox_entry(&format!("idem:e1:0:PublishCard:{H1}"))
        .expect("outbox row survived the crash");
    assert_eq!(row.status, "pending", "no success may be written when recovery is uncertain");
}

#[test]
fn corrupted_journal_is_reported_broken() {
    let dir = TestDir::new("corrupt-journal");
    let store = EffectStore::open(&dir.path, "ns");
    store.store().put("journal/state", b"not-json-at-all");
    let report = store.recover();
    assert!(!report.clean(), "corrupt journal must be red");
    assert_eq!(report.broken, vec!["journal/state".to_string()]);
}

#[test]
fn same_key_different_payload_is_contract_violation() {
    let dir = TestDir::new("contract-violation");
    let store = EffectStore::open(&dir.path, "ns");
    let first = spec_with_key("idem:fixed", H1);
    let second = spec_with_key("idem:fixed", H2);
    assert_eq!(store.commit_atomic("c1", &first, "e1"), CommitOutcome::Applied);
    let outcome = store.commit_atomic("c2", &second, "e2");
    assert_eq!(outcome, CommitOutcome::ContractViolation, "same key + different payload must be red");
    let row = store.outbox_entry("idem:fixed").expect("original row survives");
    assert_eq!(row.payload_hash, H1, "original payload hash must not change");
    assert_eq!(store.state().decision_count, 1, "no second decision may land");
}

#[test]
fn receipt_semantics_uncertain_never_writes_success() {
    let dir = TestDir::new("receipt");
    let store = EffectStore::open(&dir.path, "ns");
    assert_eq!(
        store.commit_atomic("c1", &spec("e1", H1), "e1"),
        CommitOutcome::Applied
    );
    let key = format!("idem:e1:0:PublishCard:{H1}");

    store
        .record_receipt(&key, effect_store::EffectOutcome::Uncertain)
        .expect("record uncertain");
    let row = store.outbox_entry(&key).unwrap();
    assert_eq!(row.status, "uncertain");
    assert_eq!(row.receipt, None, "uncertain must not write success");

    store
        .record_receipt(&key, effect_store::EffectOutcome::Failure("boom".into()))
        .expect("record failure");
    let row = store.outbox_entry(&key).unwrap();
    assert_eq!(row.status, "failed");
    assert_eq!(row.error.as_deref(), Some("boom"));
    assert_eq!(row.receipt, None);

    store
        .record_receipt(&key, effect_store::EffectOutcome::Success("r1".into()))
        .expect("record success");
    let row = store.outbox_entry(&key).unwrap();
    assert_eq!(row.status, "done");
    assert_eq!(row.receipt.as_deref(), Some("r1"));

    assert_eq!(
        store.record_receipt("idem:absent", effect_store::EffectOutcome::Success("x".into())),
        Err(ReceiptError::MissingEntry),
        "missing input must not be treated as verified"
    );
}
