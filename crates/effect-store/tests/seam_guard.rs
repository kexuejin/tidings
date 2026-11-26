// SPDX-License-Identifier: GPL-3.0-only

//! Source guard for the storage seam, with a reverse self-test. The crate may
//! only see a host-supplied root plus namespace + opaque key + bytes: no baked
//! absolute path, no home lookup, no platform temporary directory, no child
//! process. The scanner looks at comment-stripped live code so a comment that
//! discusses a forbidden token is not a false positive.

use std::fs;
use std::path::Path;

const FORBIDDEN: &[(&str, &str)] = &[
    ("absolute path", "\"/Users/"),
    ("absolute path", "\"/Volumes/"),
    ("absolute path", "\"/private/"),
    ("absolute path", "\"/tmp/"),
    ("absolute path", "\"/home/"),
    ("absolute path", "\"/var/"),
    ("absolute path", "\"/opt/"),
    ("absolute path", "\"/Applications/"),
    ("windows path", "\"C:\\"),
    ("home env", "std::env::var(\"HOME\")"),
    ("home dir", "home_dir()"),
    ("tmpdir", "java.io.tmpdir"),
    ("process", "Command::new"),
    ("process", "ProcessBuilder"),
    ("java file", "java.io.File"),
    ("java file", "java::io::File"),
];

fn scan(live: &str) -> Vec<&'static str> {
    FORBIDDEN
        .iter()
        .filter(|(_, needle)| live.contains(needle))
        .map(|(name, _)| *name)
        .collect()
}

/// Strip // and /* */ comments while preserving string contents. A guard that
/// reads its own explanatory comments would be a false green.
fn strip_comments(src: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    let mut in_string = false;
    while i < bytes.len() {
        let c = bytes[i];
        if in_string {
            out.push(c as char);
            if c == b'\\' && i + 1 < bytes.len() {
                out.push(bytes[i + 1] as char);
                i += 2;
                continue;
            }
            if c == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if c == b'"' {
            in_string = true;
            out.push(c as char);
            i += 1;
            continue;
        }
        if c == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            let mut depth = 1usize;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                    continue;
                }
                i += 1;
            }
            continue;
        }
        out.push(c as char);
        i += 1;
    }
    out
}

fn collect_rs(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect_rs(&path, out);
            } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }
}

#[test]
fn production_source_has_no_host_io_or_baked_paths() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect_rs(&src, &mut files);
    assert!(!files.is_empty(), "the guard scanned no source files (false green)");

    let mut offenders: Vec<(String, Vec<&'static str>)> = Vec::new();
    for file in files {
        let text = fs::read_to_string(&file).expect("read source");
        let hits = scan(&strip_comments(&text));
        if !hits.is_empty() {
            offenders.push((file.display().to_string(), hits));
        }
    }
    assert!(offenders.is_empty(), "storage seam leaked host IO: {offenders:?}");
}

#[test]
fn reverse_injections_are_all_detected() {
    let injections = [
        ("absolute path", "const P: &str = \"/tmp/leak\";"),
        ("home env", "let h = std::env::var(\"HOME\");"),
        ("process", "let c = Command::new(\"git\");"),
        ("java file", "let p = java.io.File(\"x\");"),
        ("tmpdir", "const D: &str = \"java.io.tmpdir\";"),
    ];
    for (name, source) in injections {
        let hits = scan(&strip_comments(source));
        assert!(!hits.is_empty(), "reverse injection {name} was not caught — guard is false green");
    }
}

#[test]
fn comments_and_opaque_keys_do_not_trip_the_guard() {
    let clean = [
        "// java.io.File and /tmp/path are discussed here, not used",
        "/* Command::new was the old approach */",
        "let key = \"idem:e1:0:PublishCard:hash\";",
        "let hash: &str = \"aaaa\";",
    ]
    .join("\n");
    assert!(
        scan(&strip_comments(&clean)).is_empty(),
        "the guard mistook comments or opaque keys for host IO"
    );
}
