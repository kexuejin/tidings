//! .ffp 签名：ed25519 + 指纹 pin + TOFU。移植自 luciola-relay plugins/package.rs。
//! 安全前提：签名验证失败即拒；pin 文件不可读时 fail-closed（不得冒充首次使用）。

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileHash {
    pub name: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignatureDoc {
    pub algorithm: String,
    /// base64 of raw 32-byte ed25519 public key.
    pub public_key: String,
    /// base64 of raw 64-byte signature.
    pub signature: String,
    pub files: Vec<FileHash>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PackageError {
    Invalid(String),
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

pub fn fingerprint_of(public_key: &[u8]) -> String { sha256_hex(public_key) }

/// 规范化摘要：每个文件一行 `name \n sha256hex \n`，顺序按 files 入参。
fn digest(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = String::new();
    for (name, bytes) in files {
        out.push_str(name);
        out.push('\n');
        out.push_str(&sha256_hex(bytes));
        out.push('\n');
    }
    out.into_bytes()
}

pub fn sign_files(files: &[(&str, &[u8])], key: &SigningKey) -> SignatureDoc {
    let sig = key.sign(&digest(files));
    SignatureDoc {
        algorithm: "ed25519".into(),
        public_key: base64::engine::general_purpose::STANDARD.encode(key.verifying_key().to_bytes()),
        signature: base64::engine::general_purpose::STANDARD.encode(sig.to_bytes()),
        files: files.iter().map(|(n, b)| FileHash { name: (*n).into(), sha256: sha256_hex(b) }).collect(),
    }
}

pub fn verify_files(files: &[(&str, &[u8])], doc: &SignatureDoc) -> Result<String, PackageError> {
    if doc.algorithm != "ed25519" { return Err(PackageError::Invalid("algorithm must be ed25519".into())); }
    let pub_bytes = base64::engine::general_purpose::STANDARD.decode(&doc.public_key).map_err(|e| PackageError::Invalid(format!("bad public key: {}", e)))?;
    let sig_bytes = base64::engine::general_purpose::STANDARD.decode(&doc.signature).map_err(|e| PackageError::Invalid(format!("bad signature: {}", e)))?;
    let key_bytes: [u8; 32] = pub_bytes.try_into().map_err(|_| PackageError::Invalid("public key length".into()))?;
    let sig_bytes: [u8; 64] = sig_bytes.try_into().map_err(|_| PackageError::Invalid("signature length".into()))?;
    let key = VerifyingKey::from_bytes(&key_bytes).map_err(|e| PackageError::Invalid(format!("bad key: {}", e)))?;
    key.verify(&digest(files), &Signature::from_bytes(&sig_bytes))
        .map_err(|_| PackageError::Invalid("ed25519 verification failed".into()))?;

    // 签名覆盖的文件清单必须与实际文件逐项一致（防增删文件）。
    let actual: Vec<FileHash> = files.iter().map(|(n, b)| FileHash { name: (*n).into(), sha256: sha256_hex(b) }).collect();
    if actual != doc.files { return Err(PackageError::Invalid("file list mismatch".into())); }
    Ok(fingerprint_of(&key_bytes))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrustVerdict {
    FirstUse,
    Pinned,
    KeyChanged { pinned: String },
    Unknown { reason: String },
}

#[derive(Debug, Default, Clone)]
pub struct TrustStore {
    pins: std::collections::BTreeMap<String, String>,
    unreadable: Option<String>,
}

impl TrustStore {
    pub fn with_unreadable(reason: &str) -> Self {
        Self { pins: Default::default(), unreadable: Some(reason.into()) }
    }

    pub fn verdict(&self, plugin_id: &str, fingerprint: &str) -> TrustVerdict {
        if let Some(reason) = &self.unreadable {
            return TrustVerdict::Unknown { reason: reason.clone() };
        }
        match self.pins.get(plugin_id) {
            None => TrustVerdict::FirstUse,
            Some(p) if p == fingerprint => TrustVerdict::Pinned,
            Some(p) => TrustVerdict::KeyChanged { pinned: p.clone() },
        }
    }

    pub fn pin(&mut self, plugin_id: &str, fingerprint: &str) {
        self.pins.insert(plugin_id.into(), fingerprint.into());
    }

    pub fn allow(&self, plugin_id: &str, fingerprint: &str) -> bool {
        matches!(self.verdict(plugin_id, fingerprint), TrustVerdict::Pinned)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keypair() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    #[test]
    fn signature_roundtrip_and_tamper_detection() {
        let key = keypair();
        let files: Vec<(&str, &[u8])> = vec![("manifest.json", b"{\"id\":\"p\"}"), ("worker.js", b"console.log(1)")];
        let doc = sign_files(&files, &key);
        assert!(verify_files(&files, &doc).is_ok());

        let mut tampered = files.clone();
        tampered[1] = ("worker.js", b"console.log(2)");
        assert!(verify_files(&tampered, &doc).is_err(), "篡改文件必须验签失败");
    }

    #[test]
    fn tofu_pin_and_key_changed() {
        let key1 = keypair();
        let key2 = SigningKey::from_bytes(&[9u8; 32]);
        let files: Vec<(&str, &[u8])> = vec![("manifest.json", b"{}")];
        let fp1 = verify_files(&files, &sign_files(&files, &key1)).unwrap();
        let fp2 = verify_files(&files, &sign_files(&files, &key2)).unwrap();
        let mut store = TrustStore::default();
        assert_eq!(store.verdict("p", &fp1), TrustVerdict::FirstUse);
        store.pin("p", &fp1);
        assert_eq!(store.verdict("p", &fp1), TrustVerdict::Pinned);
        assert!(matches!(store.verdict("p", &fp2), TrustVerdict::KeyChanged { .. }));
        assert!(!store.allow("p", &fp2));
    }

    #[test]
    fn unreadable_pin_file_fails_closed() {
        let store = TrustStore::with_unreadable("corrupt pin file");
        assert!(matches!(store.verdict("p", "any"), TrustVerdict::Unknown { .. }));
        assert!(!store.allow("p", "any"));
    }
}
