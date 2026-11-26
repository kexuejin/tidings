// SPDX-License-Identifier: GPL-3.0-only

//! Deterministic hashing helpers. Byte-identical shape to the ticket-reducer
//! contract: lowercase hex SHA-256 over a fixed-field serialization.

use serde::Serialize;
use sha2::{Digest, Sha256};

/// Serialize with stable field order. Only structs with a fixed declaration
/// order are passed here, so `to_vec` is canonical for our inputs.
pub(crate) fn canonical_bytes<T: Serialize>(value: &T) -> Vec<u8> {
    serde_json::to_vec(value).expect("serialize value")
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest.iter() {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub(crate) fn is_hash64(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
