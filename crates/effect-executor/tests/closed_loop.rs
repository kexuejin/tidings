// SPDX-License-Identifier: GPL-3.0-only

//! Functional proof of the whole chain: a real reducer event produces effects,
//! the adapter maps them, the runner commits + executes + writes receipts, and
//! a real ui.db row appears exactly once. Reverse injections cover fail-closed
//! outcomes, contract violation and parallel ordering.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use effect_executor::adapter::adapt;
use effect_executor::handler::{DefaultHandler, ExecContext, ExecHandler, UiDataHandler};
use effect_executor::{ExecutionPolicy, EffectRunner, RunStatus};
use effect_store::{remove_tree_no_follow, CommitOutcome, EffectOutcome, EffectSpec, EffectStore};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tenon_ui_data::Store as UiStore;
use ticket_reducer::contract::{effect_identity, Decision, Effect, Event};

struct TestDir {
    path: PathBuf,
}

impl TestDir {
    fn new(tag: &str) -> Self {
        let id = std::process::id() as u64 * 1_000_003
            + TEST_SEQ.fetch_add(1, Ordering::Relaxed) as u64;
        let path = std::env::temp_dir().join(format!("effect-exec-{tag}-{id}"));
        std::fs::create_dir_all(&path).expect("create isolated test root");
        Self { path }
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        remove_tree_no_follow(&self.path);
    }
}

static TEST_SEQ: AtomicUsize = AtomicUsize::new(0);

fn event(kind: &str, event_id: &str, facts: Vec<(&str, Value)>, payload: Vec<(&str, Value)>) -> Event {
    Event {
        conv_id: "g-loop".to_string(),
        event_id: event_id.to_string(),
        facts: facts.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
        kind: kind.to_string(),
        now_ms: 1,
        payload: payload.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
    }
}

fn decide(ev: &Event) -> Decision {
    let event_json = serde_json::to_string(ev).expect("serialize event");
    let out = ticket_reducer::port_state::decide_state_json("null".to_string(), event_json)
        .expect("decide_state_json");
    serde_json::from_str(&out).expect("parse decision")
}

fn blocked_card_event(event_id: &str) -> Event {
    event(
        "worker_result",
        event_id,
        vec![("heal_verdict", json!("blocked")), ("card_title", json!("fix login now"))],
        vec![("ticket_id", json!("T-1"))],
    )
}

// --- independent reference canonicalizer for the parity guard ----------------

fn canonical(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => serde_json::to_string(s).expect("escape"),
        Value::Array(items) => {
            format!("[{}]", items.iter().map(canonical).collect::<Vec<_>>().join(","))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let body = keys
                .into_iter()
                .map(|k| format!("{}:{}", serde_json::to_string(k).expect("key"), canonical(&map[k])))
                .collect::<Vec<_>>()
                .join(",");
            format!("{{{body}}}")
        }
    }
}

fn ref_hash(value: &Value) -> String {
    let digest = Sha256::digest(canonical(value).as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn functional_loop_reducer_to_real_ui_db_to_receipt_to_replay() {
    let dir = TestDir::new("loop");
    let ui_db = dir.path.join("ui.db");
    let ledger_root = dir.path.join("ledger");
    let ev = blocked_card_event("evt-loop-1");

    // 1. Real reducer decision.
    let decision = decide(&ev);
    assert_eq!(decision.effects.len(), 1, "worker_result/blocked must emit one effect");
    let effect = &decision.effects[0];
    assert_eq!(effect.kind, "PublishCard");
    let key = effect.idempotency_key.clone();

    // 2. Adapt + run against a real ui.db (host passes the path, not a hardcode).
    {
        let handler = UiDataHandler::open(&ui_db).expect("open ui.db");
        let runner = EffectRunner::new(Arc::new(handler));
        let store = EffectStore::open(&ledger_root, "loop-ns");
        let records = runner
            .execute(&store, &decision, &ev, &ExecutionPolicy::Serial)
            .expect("execute");
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].status, RunStatus::Success, "{:?}", records[0]);
        let receipt = store.outbox_entry(&key).expect("outbox row");
        assert_eq!(receipt.status, "done");
        assert!(receipt.receipt.as_deref().unwrap().starts_with("card:"));
        assert!(receipt.error.is_none());
        eprintln!("LOOP first-run: status={} receipt={:?} outbox_rows={} decisions={}",
            receipt.status, receipt.receipt, store.list_outbox().len(), store.state().decision_count);
    }

    // 3. Read the real sqlite file: a card and its source message exist.
    {
        let ui = UiStore::open(&ui_db).expect("reopen ui.db");
        let cards = ui.task_cards(None).expect("cards");
        assert_eq!(cards.len(), 1, "exactly one real card in ui.db");
        assert_eq!(cards[0].title, "fix login now");
        assert_eq!(cards[0].status, "blocked", "task_action(escalate) applied");
        assert_eq!(cards[0].issue_key.as_deref(), Some(key.as_str()));
        assert_eq!(ui.messages("g-loop").expect("messages").len(), 1);
        eprintln!("LOOP ui.db: cards={} title={} status={} issue_key={:?} messages={}",
            cards.len(), cards[0].title, cards[0].status, cards[0].issue_key,
            ui.messages("g-loop").expect("messages").len());
    }

    // 4. Restart + replay: no second card, no second execution.
    {
        let handler = UiDataHandler::open(&ui_db).expect("reopen ui.db");
        let runner = EffectRunner::new(Arc::new(handler));
        let store = EffectStore::open(&ledger_root, "loop-ns");
        assert!(store.recover().clean(), "recovery must be clean");
        let replay = runner
            .execute(&store, &decision, &ev, &ExecutionPolicy::Serial)
            .expect("replay");
        assert_eq!(replay.len(), 1);
        assert_eq!(replay[0].status, RunStatus::Skipped, "no pending row on replay");
        assert_eq!(store.list_outbox().len(), 1);
        assert_eq!(store.state().decision_count, 1);
        let ui = UiStore::open(&ui_db).expect("reopen ui.db");
        assert_eq!(ui.task_cards(None).expect("cards").len(), 1, "no duplicate card");
        assert_eq!(ui.messages("g-loop").expect("messages").len(), 1, "no duplicate message");
        eprintln!("LOOP replay: status={:?} cards={} messages={} outbox={} decisions={}",
            replay[0].status, ui.task_cards(None).expect("cards").len(),
            ui.messages("g-loop").expect("messages").len(),
            store.list_outbox().len(), store.state().decision_count);
    }
}

#[test]
fn idem_key_parity_guard_against_drift() {
    let ev = blocked_card_event("evt-parity");
    let decision = decide(&ev);
    assert!(!decision.effects.is_empty());
    for effect in &decision.effects {
        let payload_value = Value::Object(effect.payload.clone().into_iter().collect());
        let digest = ref_hash(&payload_value);
        let (event_id, ordinal) = effect
            .effect_id
            .strip_prefix("fx:")
            .and_then(|s| s.rsplit_once(':'))
            .expect("parse effect id");
        let expected_key = format!("idem:{event_id}:{ordinal}:{}:{digest}", effect.kind);
        assert_eq!(effect.idempotency_key, expected_key, "reducer key drifted from reference");
        let spec = adapt(effect).expect("adapt");
        assert_eq!(spec.payload_hash, digest, "adapter digest drifted from reference");
        assert_eq!(spec.idempotency_key, expected_key);
    }

    let (id, key) = effect_identity("e7", 0, "PublishCard", &BTreeMap::new());
    assert_eq!(id, "fx:e7:0");
    assert!(key.starts_with("idem:e7:0:PublishCard:"), "unexpected key {key}");
}

#[test]
fn failure_writes_failed_receipt_and_never_success() {
    let dir = TestDir::new("failure");
    let ev = blocked_card_event("evt-fail");
    let decision = decide(&ev);
    let key = decision.effects[0].idempotency_key.clone();

    // DefaultHandler is fail-closed for PublishCard in this spike.
    let handler = Arc::new(DefaultHandler);
    let runner = EffectRunner::new(handler);
    let store = EffectStore::open(&dir.path, "fail-ns");
    let records = runner
        .execute(&store, &decision, &ev, &ExecutionPolicy::Serial)
        .expect("execute");
    assert_eq!(records[0].status, RunStatus::Failed);
    let row = store.outbox_entry(&key).expect("row");
    assert_eq!(row.status, "failed");
    assert!(row.error.as_deref().unwrap().contains("unsupported effect kind"));
    assert!(row.receipt.is_none(), "failed must not carry a success receipt");

    let replay = runner
        .execute(&store, &decision, &ev, &ExecutionPolicy::Serial)
        .expect("replay");
    assert_eq!(replay[0].status, RunStatus::Skipped, "failed row is never retried automatically");
}

struct UncertainHandler(Arc<AtomicUsize>);

impl ExecHandler for UncertainHandler {
    fn execute(&self, _e: &Effect, _s: &EffectSpec, _c: &ExecContext<'_>) -> EffectOutcome {
        self.0.fetch_add(1, Ordering::Relaxed);
        EffectOutcome::Uncertain
    }
}

#[test]
fn uncertain_is_recorded_but_never_replayed() {
    let dir = TestDir::new("uncertain");
    let ev = blocked_card_event("evt-uncertain");
    let decision = decide(&ev);
    let key = decision.effects[0].idempotency_key.clone();
    let calls = Arc::new(AtomicUsize::new(0));
    let runner = EffectRunner::new(Arc::new(UncertainHandler(calls.clone())));
    let store = EffectStore::open(&dir.path, "uncertain-ns");

    let first = runner.execute(&store, &decision, &ev, &ExecutionPolicy::Serial).expect("run");
    assert_eq!(first[0].status, RunStatus::Uncertain);
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    let row = store.outbox_entry(&key).expect("row");
    assert_eq!(row.status, "uncertain");
    assert!(row.receipt.is_none(), "uncertain must not write success");
    assert!(row.error.is_none());

    let replay = runner.execute(&store, &decision, &ev, &ExecutionPolicy::Serial).expect("replay");
    assert_eq!(replay[0].status, RunStatus::Skipped);
    assert_eq!(calls.load(Ordering::Relaxed), 1, "uncertain effect must not be re-sent");
}

#[test]
fn same_key_different_payload_is_contract_violation_at_both_layers() {
    let dir = TestDir::new("contract");
    let ev = blocked_card_event("evt-contract");
    let decision = decide(&ev);
    let effect = &decision.effects[0];
    let spec = adapt(effect).expect("adapt original");

    // Layer 1: adapter refuses a declared key whose payload drifted.
    let mut tampered = effect.clone();
    tampered.payload.insert("injected".to_string(), json!(1));
    assert!(
        adapt(&tampered).is_err(),
        "same key + different payload must be rejected by the adapter"
    );

    // Layer 2: durable ledger refuses a second spec with the same key but a
    // different digest, and leaves the original row untouched.
    let store = EffectStore::open(&dir.path, "contract-ns");
    assert_eq!(
        store.commit_atomic("c1", &spec, &ev.event_id),
        CommitOutcome::Applied
    );
    let conflicting = EffectSpec {
        effect_id: spec.effect_id.clone(),
        idempotency_key: spec.idempotency_key.clone(),
        kind: spec.kind.clone(),
        payload_hash: "b".repeat(64),
    };
    assert_eq!(
        store.commit_atomic("c2", &conflicting, "evt-other"),
        CommitOutcome::ContractViolation
    );
    assert_eq!(
        store.outbox_entry(&spec.idempotency_key).expect("row").payload_hash,
        spec.payload_hash
    );
    assert_eq!(store.state().decision_count, 1);
}

// --- ordering / parallel-safe seam ------------------------------------------

/// Stable overlap detector: concurrent handlers raise `max_seen` to the batch
/// size; a serial runner keeps it at 1. No wall-clock assertion on speed — the
/// condvar wait only bounds how long a lone handler waits for peers.
struct OverlapGuard {
    state: Mutex<usize>,
    cv: Condvar,
    expected: usize,
    max_seen: AtomicUsize,
}

impl OverlapGuard {
    fn new(expected: usize) -> Self {
        Self {
            state: Mutex::new(0),
            cv: Condvar::new(),
            expected,
            max_seen: AtomicUsize::new(0),
        }
    }

    fn enter_and_wait(&self) {
        let mut active = self.state.lock().expect("lock");
        *active += 1;
        self.max_seen.fetch_max(*active, Ordering::SeqCst);
        self.cv.notify_all();
        while *active < self.expected {
            let (guard, timeout) = self
                .cv
                .wait_timeout(active, Duration::from_millis(500))
                .expect("condvar");
            active = guard;
            if timeout.timed_out() {
                break;
            }
        }
        *active -= 1;
        self.cv.notify_all();
    }
}

struct OrderHandler {
    log: Arc<Mutex<Vec<String>>>,
    overlap: Arc<OverlapGuard>,
}

impl ExecHandler for OrderHandler {
    fn execute(&self, effect: &Effect, _s: &EffectSpec, _c: &ExecContext<'_>) -> EffectOutcome {
        self.log.lock().expect("lock").push(effect.kind.clone());
        self.overlap.enter_and_wait();
        EffectOutcome::Success(format!("ok:{}", effect.effect_id))
    }
}

fn manual_decision(event_id: &str, kinds: &[&str]) -> Decision {
    let effects: Vec<Effect> = kinds
        .iter()
        .enumerate()
        .map(|(ordinal, kind)| {
            let payload: BTreeMap<String, Value> = [("ticket_id".to_string(), json!("T-parallel"))]
                .into_iter()
                .collect();
            let (effect_id, idempotency_key) = effect_identity(event_id, ordinal, kind, &payload);
            Effect { effect_id, idempotency_key, kind: (*kind).to_string(), payload }
        })
        .collect();
    Decision { effects, new_state: ticket_reducer::contract::OrchestratorState::default() }
}

#[test]
fn ordering_sensitive_effects_stay_serial_and_in_decision_order() {
    let dir = TestDir::new("order");
    let ev = event("synthetic", "evt-order", vec![], vec![]);
    // Canonical host order: terminal first, then the card flip.
    let decision = manual_decision("evt-order", &["CompleteTicket", "FlipCard"]);
    let log = Arc::new(Mutex::new(Vec::new()));
    let overlap = Arc::new(OverlapGuard::new(2));
    let handler = OrderHandler { log: log.clone(), overlap: overlap.clone() };
    let runner = EffectRunner::new(Arc::new(handler));
    let store = EffectStore::open(&dir.path, "order-ns");
    let ids: BTreeSet<String> = decision.effects.iter().map(|e| e.effect_id.clone()).collect();
    let records = runner
        .execute(&store, &decision, &ev, &ExecutionPolicy::ParallelSafe(ids))
        .expect("execute");

    assert_eq!(records.len(), 2);
    assert!(records.iter().all(|r| r.status == RunStatus::Success));
    assert_eq!(log.lock().expect("lock").clone(), vec!["CompleteTicket", "FlipCard"]);
    assert_eq!(overlap.max_seen.load(Ordering::SeqCst), 1, "order-sensitive effects must not overlap");
    eprintln!("ORDER sensitive: log={:?} max_concurrent=1 receipts=done", log.lock().expect("lock").clone());
    for r in &records {
        assert_eq!(store.outbox_entry(&r.idempotency_key).expect("row").status, "done");
    }
}

#[test]
fn parallel_safe_independent_effects_really_overlap() {
    let dir = TestDir::new("parallel");
    let ev = event("synthetic", "evt-par", vec![], vec![]);
    let decision = manual_decision("evt-par", &["StartWorker", "StartWorker", "StartWorker"]);
    let log = Arc::new(Mutex::new(Vec::new()));
    let overlap = Arc::new(OverlapGuard::new(3));
    let handler = OrderHandler { log: log.clone(), overlap: overlap.clone() };
    let runner = EffectRunner::new(Arc::new(handler));
    let store = EffectStore::open(&dir.path, "parallel-ns");
    let ids: BTreeSet<String> = decision.effects.iter().map(|e| e.effect_id.clone()).collect();
    let records = runner
        .execute(&store, &decision, &ev, &ExecutionPolicy::ParallelSafe(ids))
        .expect("execute");

    assert_eq!(records.len(), 3);
    assert!(
        records.iter().all(|r| r.status == RunStatus::Success),
        "parallel-safe effects should all succeed: {records:?}"
    );
    assert_eq!(log.lock().expect("lock").len(), 3);
    assert_eq!(overlap.max_seen.load(Ordering::SeqCst), 3, "declared-safe effects must overlap");
    eprintln!("PARALLEL safe: max_concurrent={} success={}",
        overlap.max_seen.load(Ordering::SeqCst),
        records.iter().filter(|r| r.status == RunStatus::Success).count());
    for r in &records {
        assert_eq!(store.outbox_entry(&r.idempotency_key).expect("row").status, "done");
    }
}

#[test]
fn real_reducer_terminal_before_card_order_is_preserved_under_parallel_safe() {
    let dir = TestDir::new("realorder");
    let ev = event(
        "card_action",
        "evt-real-order",
        vec![],
        vec![
            ("action_id", json!("bootstrap-cancel")),
            ("ticket_id", json!("T-2")),
            ("card_id", json!("c-2")),
        ],
    );
    let decision = decide(&ev);
    let kinds: Vec<&str> = decision.effects.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(kinds, vec!["CompleteTicket", "FlipCard"], "reducer emits terminal before card");

    let log = Arc::new(Mutex::new(Vec::new()));
    let overlap = Arc::new(OverlapGuard::new(2));
    let runner = EffectRunner::new(Arc::new(OrderHandler { log: log.clone(), overlap: overlap.clone() }));
    let store = EffectStore::open(&dir.path, "realorder-ns");
    let ids: BTreeSet<String> = decision.effects.iter().map(|e| e.effect_id.clone()).collect();
    let records = runner
        .execute(&store, &decision, &ev, &ExecutionPolicy::ParallelSafe(ids))
        .expect("execute");
    assert_eq!(log.lock().expect("lock").clone(), kinds);
    assert_eq!(overlap.max_seen.load(Ordering::SeqCst), 1, "real terminal/card pair must stay serial");
    eprintln!("ORDER real-reducer: effects={:?} log={:?} max_concurrent=1",
        kinds, log.lock().expect("lock").clone());
    assert!(records.iter().all(|r| r.status == RunStatus::Success));
}

#[test]
fn default_policy_is_strictly_serial() {
    let dir = TestDir::new("serial");
    let ev = event("synthetic", "evt-serial", vec![], vec![]);
    let decision = manual_decision("evt-serial", &["StartWorker", "StartWorker", "StartWorker"]);
    let log = Arc::new(Mutex::new(Vec::new()));
    let overlap = Arc::new(OverlapGuard::new(3));
    let handler = OrderHandler { log: log.clone(), overlap: overlap.clone() };
    let runner = EffectRunner::new(Arc::new(handler));
    let store = EffectStore::open(&dir.path, "serial-ns");
    let records = runner
        .execute(&store, &decision, &ev, &ExecutionPolicy::Serial)
        .expect("execute");
    assert_eq!(records.len(), 3);
    assert_eq!(overlap.max_seen.load(Ordering::SeqCst), 1, "default policy never overlaps");
    let got = log.lock().expect("lock").clone();
    assert_eq!(got, vec!["StartWorker", "StartWorker", "StartWorker"]);
    let expected: Vec<String> = decision.effects.iter().map(|e| e.effect_id.clone()).collect();
    let actual: Vec<String> = records.iter().map(|r| r.effect_id.clone()).collect();
    assert_eq!(actual, expected, "serial runner must keep decision order");
}
