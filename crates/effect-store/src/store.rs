// SPDX-License-Identifier: GPL-3.0-only

//! Storage seam. The reducer side only knows `namespace + opaque key + bytes`;
//! this file adapter owns path resolution. The root directory is supplied by
//! the host as a parameter — no baked-in absolute path, no home directory, no
//! platform temporary directory, no child process (hostStoreSeamGate rule).

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Per-key storage contract, mirroring the Kotlin `StoreHandle`. Versions are
/// per-key; an absent key has version 0. `cas` is the only compare-and-set.
pub trait StoreHandle {
    fn get(&self, key: &str) -> Option<Vec<u8>>;
    fn put(&self, key: &str, bytes: &[u8]);
    fn delete(&self, key: &str);
    fn list(&self, prefix: &str) -> Vec<String>;
    fn cas(&self, key: &str, expected_version: i64, bytes: &[u8]) -> bool;
    fn version(&self, key: &str) -> i64;
}

/// File adapter: one directory per namespace, flat hex-encoded filenames, a
/// sidecar version file per key. Writes are mode(0o600) temp + fsync + atomic
/// rename + directory fsync; deletes name individual files only.
pub struct FileStore {
    root: PathBuf,
    temp_seq: AtomicU64,
}

impl FileStore {
    /// `namespace` is an opaque identifier. It is validated against traversal
    /// and flattened into one directory name, so a key can never escape the
    /// host-provided root and no nested symlink can be followed.
    pub fn open(root: impl AsRef<Path>, namespace: &str) -> Self {
        assert!(
            !namespace.is_empty() && !namespace.contains("..") && !namespace.starts_with('/'),
            "illegal namespace"
        );
        let root = root.as_ref().join(namespace.replace('/', "_"));
        if let Ok(meta) = fs::symlink_metadata(&root) {
            assert!(!meta.file_type().is_symlink(), "store root must not be a symlink");
        }
        fs::create_dir_all(&root).expect("create store root");
        Self {
            root,
            temp_seq: AtomicU64::new(0),
        }
    }

    fn data_file(&self, key: &str) -> PathBuf {
        self.root.join(format!("k_{}.bin", hex(key.as_bytes())))
    }

    fn version_file(&self, key: &str) -> PathBuf {
        self.root.join(format!("k_{}.ver", hex(key.as_bytes())))
    }

    fn read_version(&self, key: &str) -> i64 {
        match fs::read(self.version_file(key)) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).parse::<i64>().unwrap_or(0),
            Err(_) => 0,
        }
    }

    fn next_temp_name(&self, target: &Path) -> String {
        let seq = self.temp_seq.fetch_add(1, Ordering::Relaxed);
        format!(
            "{}.tmp-{}",
            target.file_name().expect("target filename").to_string_lossy(),
            seq
        )
    }

    /// 0600 temp + fsync + atomic rename. Never follows a symlink at `target`.
    fn write_target(&self, target: &Path, bytes: &[u8]) {
        let tmp = self.root.join(self.next_temp_name(target));
        {
            let mut file = File::create(&tmp).expect("create temp file");
            file.write_all(bytes).expect("write temp file");
            file.sync_all().expect("fsync temp file");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))
                .expect("set temp file mode 0600");
        }
        fs::rename(&tmp, target).expect("atomic rename");
        self.fsync_dir();
    }

    /// Best-effort directory fsync; some filesystems refuse it, which is not a
    /// data error.
    fn fsync_dir(&self) {
        let _ = OpenOptions::new().read(true).open(&self.root).and_then(|f| f.sync_all());
    }

    /// Report the root so tests can tamper with raw journal bytes. Production
    /// code never uses this to build paths from literals.
    pub fn root(&self) -> &Path {
        &self.root
    }
}

impl StoreHandle for FileStore {
    fn get(&self, key: &str) -> Option<Vec<u8>> {
        fs::read(self.data_file(key)).ok()
    }

    fn put(&self, key: &str, bytes: &[u8]) {
        let next = self.read_version(key) + 1;
        self.write_target(&self.data_file(key), bytes);
        let version = next.to_string();
        self.write_target(&self.version_file(key), version.as_bytes());
    }

    fn delete(&self, key: &str) {
        for path in [self.data_file(key), self.version_file(key)] {
            if path.exists() {
                fs::remove_file(&path).expect("delete named file");
            }
        }
        self.fsync_dir();
    }

    fn list(&self, prefix: &str) -> Vec<String> {
        let mut keys = Vec::new();
        if let Ok(entries) = fs::read_dir(&self.root) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if let Some(hex_part) = name.strip_prefix("k_").and_then(|s| s.strip_suffix(".bin")) {
                    if let Some(key) = unhex(hex_part) {
                        if key.starts_with(prefix) {
                            keys.push(key);
                        }
                    }
                }
            }
        }
        keys.sort();
        keys.dedup();
        keys
    }

    fn cas(&self, key: &str, expected_version: i64, bytes: &[u8]) -> bool {
        if self.read_version(key) != expected_version {
            return false;
        }
        self.put(key, bytes);
        true
    }

    fn version(&self, key: &str) -> i64 {
        self.read_version(key)
    }
}

fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn unhex(text: &str) -> Option<String> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    String::from_utf8(out).ok()
}

/// Drop a stray temp file without following links; used only by test teardown.
pub fn remove_tree_no_follow(path: &Path) {
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() && !p.is_symlink() {
                remove_tree_no_follow(&p);
            } else {
                let _ = fs::remove_file(&p);
            }
        }
    }
    let _ = fs::remove_dir(path);
}
