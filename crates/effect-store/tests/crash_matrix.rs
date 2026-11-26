// SPDX-License-Identifier: GPL-3.0-only

//! Crash-point matrix. At each durable boundary we stop the commit, drop the
//! store (simulating process death), reopen it, recover, replay the same
//! decision, then drive the outbox. The effect must land exactly once — not
//! zero, not twice. This is the "send succeeded, receiver got nothing" line
//! of defense for the Rust execution floor.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};

use common::{spec, TestDir, H1};
use effect_store::{CommitOutcome, CrashPoint, EffectOutcome, EffectStore};

#[test]
fn crash_matrix_effect_applied_exactly_once_at_every_boundary() {
    let points = [
        "after-journal",
        "after-writes",
        "after-state-cas",
        "before-committed",
        "after-committed",
    ];
    for name in points {
        let dir = TestDir::new(name);
        // Phase 1: the process commits and dies at the named boundary.
        {
            let store = EffectStore::open(&dir.path, "crash-ns");
            let outcome = store.commit_atomic_seam(
                "c1",
                &spec("e1", H1),
                "e1",
                crash_point(name),
                None,
            );
            assert!(
                matches!(outcome, CommitOutcome::Crashed(_)),
                "{name}: expected a simulated crash, got {outcome:?}"
            );
        }

        // Phase 2: restart from disk only, recover, then the host retries the
        // same decision exactly as it would after a real crash.
        let store = EffectStore::open(&dir.path, "crash-ns");
        let report = store.recover();
        assert!(report.clean(), "{name}: recovery reported broken rows: {report:?}");

        let replay = store.commit_atomic("c1", &spec("e1", H1), "e1");
        assert!(
            replay == CommitOutcome::Applied || replay == CommitOutcome::AlreadyCommitted,
            "{name}: replay must apply or be a no-op, got {replay:?}"
        );

        let calls = AtomicUsize::new(0);
        let runs = store.run_effects(|_| {
            calls.fetch_add(1, Ordering::Relaxed);
            EffectOutcome::Success("receipt-1".to_string())
        });

        assert_eq!(calls.load(Ordering::Relaxed), 1, "{name}: effect must run exactly once");
        assert_eq!(runs.len(), 1, "{name}: exactly one effect run row");
        assert_eq!(store.list_outbox().len(), 1, "{name}: exactly one outbox row");
        assert_eq!(store.state().decision_count, 1, "{name}: state advanced exactly once");
        let row = store
            .outbox_entry(&format!("idem:e1:0:PublishCard:{H1}"))
            .unwrap();
        assert_eq!(row.status, "done", "{name}: receipt written back as success");
        assert_eq!(row.receipt.as_deref(), Some("receipt-1"));
        println!(
            "CRASH-MATRIX {name}: recover=({},{},{},broken={}) replay={replay:?} effects=1 state=1 outbox=1",
            report.rolled_forward, report.rolled_back, report.already_committed, report.broken.len()
        );
    }
}

#[test]
fn multi_key_batch_is_all_or_nothing_across_crash() {
    for point in [
        effect_store::CrashPoint::AfterJournal,
        effect_store::CrashPoint::AfterWrites,
        effect_store::CrashPoint::AfterStateCas,
    ] {
        let dir = TestDir::new("batch");
        let effects = [spec("b1", H1), spec("b2", H1)];
        {
            let store = EffectStore::open(&dir.path, "batch-ns");
            let outcome =
                store.commit_batch_seam("cb", &effects, "batch-e1", point, None);
            assert!(matches!(outcome, CommitOutcome::Crashed(_)));
        }
        let store = EffectStore::open(&dir.path, "batch-ns");
        let report = store.recover();
        assert!(report.clean(), "batch recovery must not report broken rows: {report:?}");
        let replay = store.commit_batch_seam("cb", &effects, "batch-e1", CrashPoint::None, None);
        assert!(
            replay == CommitOutcome::Applied || replay == CommitOutcome::AlreadyCommitted,
            "batch replay must apply or be a no-op, got {replay:?}"
        );
        let calls = AtomicUsize::new(0);
        let runs = store.run_effects(|_| {
            calls.fetch_add(1, Ordering::Relaxed);
            EffectOutcome::Success("r".to_string())
        });
        assert_eq!(calls.load(Ordering::Relaxed), 2, "both effects must run exactly once");
        assert_eq!(runs.len(), 2);
        assert_eq!(store.list_outbox().len(), 2, "no half-committed batch may survive");
        assert_eq!(store.state().decision_count, 1);
        println!(
            "BATCH-MATRIX {point:?}: replay={replay:?} effects=2 outbox=2 state=1"
        );
    }
}

fn crash_point(name: &str) -> effect_store::CrashPoint {
    match name {
        "after-journal" => effect_store::CrashPoint::AfterJournal,
        "after-writes" => effect_store::CrashPoint::AfterWrites,
        "after-state-cas" => effect_store::CrashPoint::AfterStateCas,
        "before-committed" => effect_store::CrashPoint::BeforeCommitted,
        "after-committed" => effect_store::CrashPoint::AfterCommitted,
        _ => panic!("unknown crash point"),
    }
}
