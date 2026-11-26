// SPDX-License-Identifier: GPL-3.0-only

//! Multi-key commit journal: the four-phase COMMITTING -> writes -> state CAS
//! -> COMMITTED protocol from the Kotlin `CommitJournal`, with an added
//! integrity hash so a tampered post-hash or a corrupt journal is reported as
//! broken instead of being silently treated as either outcome.

use serde::{Deserialize, Serialize};

use crate::hash::{canonical_bytes, is_hash64, sha256_hex};
use crate::store::StoreHandle;

pub const JOURNAL_PREFIX: &str = "journal/";

pub fn journal_key(state_key: &str) -> String {
    format!("{JOURNAL_PREFIX}{state_key}")
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct JournalPayload {
    pub status: String,
    pub commit_id: String,
    pub state_key: String,
    pub expected_version: i64,
    pub post_hash: String,
    pub write_keys: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct JournalEntry {
    pub payload: JournalPayload,
    pub integrity_hash: String,
}

impl JournalEntry {
    pub fn new(
        commit_id: &str,
        state_key: &str,
        expected_version: i64,
        post_hash: &str,
        write_keys: &[String],
    ) -> Self {
        let payload = JournalPayload {
            status: "COMMITTING".to_string(),
            commit_id: commit_id.to_string(),
            state_key: state_key.to_string(),
            expected_version,
            post_hash: post_hash.to_string(),
            write_keys: write_keys.to_vec(),
        };
        let integrity_hash = sha256_hex(&canonical_bytes(&payload));
        Self {
            payload,
            integrity_hash,
        }
    }

    pub fn to_committed(&self) -> Self {
        let mut payload = self.payload.clone();
        payload.status = "COMMITTED".to_string();
        let integrity_hash = sha256_hex(&canonical_bytes(&payload));
        Self {
            payload,
            integrity_hash,
        }
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        canonical_bytes(self)
    }

    /// None = missing/unreadable bytes. Some(Err) = integrity or value check
    /// failed (corrupt or tampered). Some(Ok) = trustworthy entry.
    pub fn parse(bytes: Option<&[u8]>) -> Option<Result<Self, ()>> {
        let bytes = bytes?;
        let entry: Self = serde_json::from_slice(bytes).ok()?;
        let p = &entry.payload;
        if p.status != "COMMITTING" && p.status != "COMMITTED" {
            return Some(Err(()));
        }
        if !is_hash64(&p.post_hash) || p.state_key.is_empty() {
            return Some(Err(()));
        }
        if sha256_hex(&canonical_bytes(p)) != entry.integrity_hash {
            return Some(Err(()));
        }
        Some(Ok(entry))
    }
}

/// Read every journal on restart and decide roll-forward vs rollback per
/// entry. A broken entry is listed, never resolved by guessing.
pub fn recover_journal<S: StoreHandle>(store: &S) -> RecoveryReport {
    let mut report = RecoveryReport::default();
    for key in store.list(JOURNAL_PREFIX) {
        let bytes = store.get(&key);
        let entry = match JournalEntry::parse(bytes.as_deref()) {
            Some(Ok(entry)) => entry,
            Some(Err(_)) | None => {
                report.broken.push(key);
                continue;
            }
        };
        if entry.payload.status == "COMMITTED" {
            report.already_committed += 1;
            continue;
        }
        let state_hash = store.get(&entry.payload.state_key).map(|b| sha256_hex(&b));
        if state_hash.as_deref() == Some(entry.payload.post_hash.as_str()) {
            // State landed first, so every named write landed too. Rolling
            // forward is only the COMMITTED mark; no write is repeated.
            let current = store.version(&key);
            store.cas(&key, current, &entry.to_committed().to_bytes());
            report.rolled_forward += 1;
        } else {
            for write_key in &entry.payload.write_keys {
                store.delete(write_key);
            }
            store.delete(&key);
            report.rolled_back += 1;
        }
    }
    report
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecoveryReport {
    pub rolled_forward: i64,
    pub rolled_back: i64,
    pub already_committed: i64,
    pub broken: Vec<String>,
}

impl RecoveryReport {
    pub fn clean(&self) -> bool {
        self.broken.is_empty()
    }
}
