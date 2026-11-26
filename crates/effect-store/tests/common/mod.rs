// SPDX-License-Identifier: GPL-3.0-only

//! Shared test helpers: isolated on-disk roots and deterministic effect specs.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use effect_store::{remove_tree_no_follow, EffectSpec};

#[allow(dead_code)]
pub const H1: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
#[allow(dead_code)]
pub const H2: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

static SEQ: AtomicU64 = AtomicU64::new(0);

pub struct TestDir {
    pub path: PathBuf,
}

impl TestDir {
    pub fn new(tag: &str) -> Self {
        let id = std::process::id() as u64 * 1_000_003 + SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("effect-store-{tag}-{id}"));
        std::fs::create_dir_all(&path).expect("create isolated test root");
        Self { path }
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        remove_tree_no_follow(&self.path);
    }
}

pub fn spec(event_id: &str, payload_hash: &str) -> EffectSpec {
    spec_with_key(
        &format!("idem:{event_id}:0:PublishCard:{payload_hash}"),
        payload_hash,
    )
}

pub fn spec_with_key(idempotency_key: &str, payload_hash: &str) -> EffectSpec {
    EffectSpec {
        effect_id: "fx:fixed:0".to_string(),
        idempotency_key: idempotency_key.to_string(),
        kind: "PublishCard".to_string(),
        payload_hash: payload_hash.to_string(),
    }
}
