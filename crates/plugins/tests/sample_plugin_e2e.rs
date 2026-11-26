// SPDX-License-Identifier: GPL-3.0-only

//! S5 端到端：一个非智能体样板插件 加载 → 事件 → A2UI card → 停用。

use tenon_plugins::manifest::PluginManifest;
use tenon_plugins::package::{sign_files, verify_files, TrustStore, TrustVerdict};
use tenon_plugins::seams::MessageOutcome;
use tenon_plugins::worker::Limits;
use tenon_plugins::PluginHost;

const MANIFEST: &str = r#"{
  "id":"note-card","name":"Note Card","version":"1.0.0",
  "permissions":["ui:render","message:card"],
  "events":["content:text"],"slots":["quick-card"]
}"#;

const WORKER_JS: &str = r#"
  host.emit(JSON.stringify({topic:"content:text", text:"hello from plugin"}));
  host.seam("message.card", JSON.stringify({to:"peer-1", card:JSON.stringify({type:"note", title:"Hello"})}));
"#;

#[test]
fn sample_plugin_load_event_card_disable() {
    let host = PluginHost::default();
    let id = host.load(MANIFEST, WORKER_JS).unwrap();
    assert_eq!(id, "note-card");
    assert_eq!(host.loaded_ids(), vec!["note-card"]);

    // 事件总线只投给声明了 content:text 的插件。
    let targets = host.bus.publish("content:text", serde_json::json!({"text": "hi"}));
    assert_eq!(targets, vec!["note-card"]);
    assert_eq!(host.bus.delivered().len(), 1);

    // worker 真跑：guest 侧 emit + MessageSeam 产出 A2UI card。
    let outcomes = host.run_worker("note-card", Limits::default()).unwrap();
    assert_eq!(outcomes, vec![MessageOutcome::Card {
        to: "peer-1".into(),
        card: r#"{"type":"note","title":"Hello"}"#.into(),
    }]);

    // 停用：原因可查、slot 释放（逆序幂等）。
    host.disable("note-card").unwrap();
    assert!(matches!(host.exit_reason("note-card"), Some(tenon_plugins::ExitReason::Disabled)));
    assert_eq!(host.slots.disposer.pending(), 0);
    assert_eq!(host.slots.disposer.dispose(), 0, "二次 dispose 幂等");
}

#[test]
fn bad_manifest_never_enters_runtime() {
    let host = PluginHost::default();
    let bad = r#"{"id":"p","name":"P","version":"1","permissions":["nope:cap"]}"#;
    assert!(host.load(bad, WORKER_JS).is_err());
    assert!(host.loaded_ids().is_empty());
}

#[test]
fn package_signature_and_tofu_are_enforced() {
    let key = ed25519_dalek::SigningKey::from_bytes(&[3u8; 32]);
    let files: Vec<(&str, &[u8])> = vec![("manifest.json", MANIFEST.as_bytes()), ("worker.js", WORKER_JS.as_bytes())];
    let doc = sign_files(&files, &key);
    let fp = verify_files(&files, &doc).unwrap();

    let mut trust = TrustStore::default();
    assert_eq!(trust.verdict("note-card", &fp), TrustVerdict::FirstUse);
    trust.pin("note-card", &fp);
    assert!(trust.allow("note-card", &fp));

    // key changed：已有 pin 的插件换签名者必须拒（TOFU 不是"永远信第一次之后的任意值"）。
    let other = ed25519_dalek::SigningKey::from_bytes(&[4u8; 32]);
    let doc2 = sign_files(&files, &other);
    let fp2 = verify_files(&files, &doc2).unwrap();
    assert!(!trust.allow("note-card", &fp2));
    assert!(matches!(trust.verdict("note-card", &fp2), TrustVerdict::KeyChanged { .. }));
}
