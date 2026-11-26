// SPDX-License-Identifier: GPL-3.0-only

//! Functional loop: commit a decision, execute its effect, write the receipt,
//! restart, replay the same decision. The effect must be observed once, and a
//! replay must not execute it a second time.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};

use common::{spec, TestDir, H1};
use effect_store::{CommitOutcome, EffectOutcome, EffectStore};

#[test]
fn decision_effect_receipt_replay_is_exactly_once() {
    let dir = TestDir::new("functional");
    let effect = spec("tick-1", H1);
    let key = effect.idempotency_key.clone();

    // 1. Commit one decision; it produces exactly one pending outbox row.
    {
        let store = EffectStore::open(&dir.path, "functional-ns");
        assert_eq!(
            store.commit_atomic("commit-1", &effect, "tick-1"),
            CommitOutcome::Applied
        );
        assert_eq!(store.state().decision_count, 1);
        assert_eq!(store.state().processed_events, vec!["tick-1".to_string()]);
        assert_eq!(store.outbox_entry(&key).unwrap().status, "pending");
    }

    // 2. Execute it through the injected effect runner and write the receipt.
    let executions = AtomicUsize::new(0);
    {
        let store = EffectStore::open(&dir.path, "functional-ns");
        let runs = store.run_effects(|e| {
            executions.fetch_add(1, Ordering::Relaxed);
            assert_eq!(e.effect_id, "fx:fixed:0");
            EffectOutcome::Success(format!("receipt:{}", e.effect_id))
        });
        assert_eq!(runs.len(), 1);
        assert_eq!(executions.load(Ordering::Relaxed), 1);
        let row = store.outbox_entry(&key).unwrap();
        assert_eq!(row.status, "done");
        assert_eq!(row.receipt.as_deref(), Some("receipt:fx:fixed:0"));
    }

    // 3. Restart, recover, replay the same decision. No second effect runs.
    {
        let store = EffectStore::open(&dir.path, "functional-ns");
        let report = store.recover();
        assert!(report.clean(), "recovery must not report broken rows: {report:?}");
        assert_eq!(
            store.commit_atomic("commit-1", &effect, "tick-1"),
            CommitOutcome::AlreadyCommitted,
            "replay must be a no-op"
        );
        let runs = store.run_effects(|_| {
            executions.fetch_add(1, Ordering::Relaxed);
            EffectOutcome::Success("should-not-happen".to_string())
        });
        assert!(runs.is_empty(), "no pending effect may remain after replay");
        assert_eq!(executions.load(Ordering::Relaxed), 1, "effect must not run twice");
        assert_eq!(store.state().decision_count, 1);
        assert_eq!(store.list_outbox().len(), 1);
    }
}

#[test]
fn file_permissions_are_0600() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TestDir::new("perm");
    let store = EffectStore::open(&dir.path, "perm-ns");
    let effect = spec("perm-1", H1);
    assert_eq!(
        store.commit_atomic("c1", &effect, "perm-1"),
        CommitOutcome::Applied
    );
    let files = std::fs::read_dir(store.store().root()).expect("read store root");
    let mut checked = 0;
    for entry in files.flatten() {
        let mode = entry.metadata().unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "every store file must be mode 0600");
        checked += 1;
    }
    assert!(checked >= 3, "expected data + version + journal files, saw {checked}");
}
