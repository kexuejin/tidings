// SPDX-License-Identifier: GPL-3.0-only
//! C ABI for Kotlin/Native cinterop on iOS.
//!
//! Exposes only the deterministic, platform-independent rules of `crate`:
//! virtual-interface classification, the sha256-12 evidence fingerprint and
//! set form, candidate ordering, and snapshot change detection. These are the
//! same functions the desktop core uses; nothing is reimplemented here.
//!
//! NOT exported (deliberately): `local_candidates` / `ipv4_candidates` /
//! `ipv6_candidates` / `subnet_broadcasts` read the *live* NIC state through
//! luciola and have no deterministic golden (the machine-bound
//! `cases/kotlin-parity.json` is explicitly not a gate); `virtual_addresses`
//! and `derive_broadcasts` take live `NetworkInterface` values;
//! `NetworkSnapshot::capture` is IO and `NetworkMonitor::run` is a tokio loop.
//! Mobile keeps its own platform enumeration and feeds those addresses into
//! the exported pure ordering/classification rules instead.
//!
//! Wire rules (same as the other c_abi modules in this workspace):
//! - text is UTF-8 `(const char *, size_t)`; a null pointer is only valid with
//!   len == 0 (empty text), null with len > 0 is an invalid shape;
//! - every result is a caller-owned UTF-8 buffer; its byte length is written to
//!   `*out_len`, release it with `platform_io_free(ptr, len)`;
//! - verdict strings need no Kotlin translation: `"true"/"false"` (booleans),
//!   a 12-char lower-case hex string (`fp`), or a JSON array (`fps`, ordering);
//! - panic, invalid shape, invalid UTF-8 or invalid JSON returns NULL and writes
//!   0 to `*out_len` — fail-closed, never unwind across the C boundary.

use std::collections::BTreeSet;
use std::ffi::c_char;
use std::panic::catch_unwind;
use std::slice;

use crate::{
    fp, fps, is_virtual_interface_name, order_candidates, NetworkSnapshot,
};

/// Copies a `(ptr, len)` UTF-8 argument into an owned `String`. A null pointer
/// with len > 0, invalid UTF-8, or a panic/overflow is an invalid shape.
fn input_text(ptr: *const c_char, len: usize) -> Option<String> {
    let bytes = if ptr.is_null() {
        if len == 0 {
            return Some(String::new());
        }
        return None;
    } else {
        unsafe { slice::from_raw_parts(ptr as *const u8, len) }
    };
    std::str::from_utf8(bytes).ok().map(str::to_owned)
}

/// Parses a JSON array of strings (the `fps` / ordering wire shape).
fn input_strings(ptr: *const c_char, len: usize) -> Option<Vec<String>> {
    let text = input_text(ptr, len)?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let arr = value.as_array()?;
    arr.iter()
        .map(|v| v.as_str().map(str::to_owned))
        .collect::<Option<Vec<String>>>()
}

/// Parses a `NetworkSnapshot` wire object: {"candidates":[...],"broadcasts":[...]}.
fn input_snapshot(ptr: *const c_char, len: usize) -> Option<NetworkSnapshot> {
    let text = input_text(ptr, len)?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let field = |key: &str| -> Option<Vec<String>> {
        value.get(key)?.as_array()?.iter()
            .map(|v| v.as_str().map(str::to_owned))
            .collect::<Option<Vec<String>>>()
    };
    Some(NetworkSnapshot {
        candidates: field("candidates")?,
        broadcasts: field("broadcasts")?,
    })
}

/// Returns a caller-owned buffer for `value`, or null (writing 0 to out_len).
fn ret(value: Option<String>, out_len: *mut usize) -> *mut c_char {
    if !out_len.is_null() {
        unsafe { *out_len = 0 };
    }
    let Some(text) = value else {
        return std::ptr::null_mut();
    };
    let boxed = text.into_bytes().into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut c_char;
    if !out_len.is_null() {
        unsafe { *out_len = len };
    }
    ptr
}

fn bool_verdict(value: bool) -> Option<String> {
    Some(if value { "true" } else { "false" }.to_owned())
}

/// Virtual/tunnel interface name classifier (Kotlin authority:
/// `com.kapp.tenon.domain.isVirtualInterfaceName`). Verdict `"true"/"false"`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn platform_io_is_virtual_interface_name(
    name: *const c_char,
    name_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let Some(owned) = input_text(name, name_len) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(|| bool_verdict(is_virtual_interface_name(&owned)));
    ret(wire.ok().flatten(), out_len)
}

/// sha256-12 evidence fingerprint of one address. Kotlin has no counterpart;
/// this is a Rust-only evidence helper exported for deterministic self-checks.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn platform_io_fp(
    address: *const c_char,
    address_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let Some(owned) = input_text(address, address_len) else {
        return ret(None, out_len);
    };
    ret(catch_unwind(|| Some(fp(&owned))).ok().flatten(), out_len)
}

/// Set of sha256-12 fingerprints. Input is a JSON array of strings, output a
/// JSON array (sorted, as `BTreeSet` in the desktop core).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn platform_io_fps(
    addresses_json: *const c_char,
    addresses_json_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let Some(owned) = input_strings(addresses_json, addresses_json_len) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(|| serde_json::to_string(&fps(&owned)).ok());
    ret(wire.ok().flatten(), out_len)
}

/// The deterministic core of local candidate enumeration: IPv4 first (stable
/// order), IPv6 reversed, excluded addresses dropped. Both arguments are JSON
/// arrays of strings; the result is a JSON array of strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn platform_io_order_candidates(
    raw_json: *const c_char,
    raw_json_len: usize,
    excluded_json: *const c_char,
    excluded_json_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let (Some(raw), Some(excluded)) = (
        input_strings(raw_json, raw_json_len),
        input_strings(excluded_json, excluded_json_len),
    ) else {
        return ret(None, out_len);
    };
    let excluded: BTreeSet<String> = excluded.into_iter().collect();
    let wire = catch_unwind(|| serde_json::to_string(&order_candidates(raw, &excluded)).ok());
    ret(wire.ok().flatten(), out_len)
}

/// Pure snapshot change detection (set-of-fingerprints, not order-sensitive).
/// Both arguments are `{"candidates":[...],"broadcasts":[...]}` JSON objects.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn platform_io_snapshot_changed(
    before_json: *const c_char,
    before_json_len: usize,
    after_json: *const c_char,
    after_json_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let (Some(before), Some(after)) = (
        input_snapshot(before_json, before_json_len),
        input_snapshot(after_json, after_json_len),
    ) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(|| bool_verdict(NetworkSnapshot::changed(&before, &after)));
    ret(wire.ok().flatten(), out_len)
}

/// Releases a buffer returned by any function above. A null pointer is a no-op.
///
/// # Safety
/// `ptr` must come from one of the functions above, with the same `len`, and
/// must not already have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn platform_io_free(ptr: *mut c_char, len: usize) {
    if !ptr.is_null() {
        unsafe { drop(Box::from_raw(slice::from_raw_parts_mut(ptr as *mut u8, len))) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    unsafe fn take(ptr: *mut c_char, len: usize) -> Option<String> {
        if ptr.is_null() {
            return None;
        }
        let s = String::from_utf8(unsafe { slice::from_raw_parts(ptr as *const u8, len) }.to_vec())
            .ok();
        unsafe { platform_io_free(ptr, len) };
        s
    }

    unsafe fn call_out(call: impl FnOnce(*mut usize) -> *mut c_char) -> Option<String> {
        let mut len = 0usize;
        take(call(&mut len), len)
    }

    fn call_text(
        text: &str,
        f: unsafe extern "C" fn(*const c_char, usize, *mut usize) -> *mut c_char,
    ) -> Option<String> {
        unsafe { call_out(|out| f(text.as_ptr() as *const c_char, text.len(), out)) }
    }

    #[test]
    fn virtual_interface_verdicts_match_kotlin_authority_shape() {
        for (name, want) in [
            ("utun5", "true"), ("feth2730", "true"), ("tailscale0", "true"),
            ("tun0", "true"), ("UTUN5", "true"), ("  Tun9 ", "true"),
            ("en1", "false"), ("wlan0", "false"), ("eth0", "false"), ("", "false"),
        ] {
            assert_eq!(call_text(name, platform_io_is_virtual_interface_name).as_deref(), Some(want), "{name}");
        }
    }

    #[test]
    fn fp_is_a_sha256_12_known_answer_and_fps_is_a_json_set() {
        // Standard SHA-256 known answers, not a hand-made expectation.
        assert_eq!(call_text("", platform_io_fp).as_deref(), Some("e3b0c44298fc"));
        assert_eq!(call_text("hello", platform_io_fp).as_deref(), Some("2cf24dba5fb0"));
        let out = call_text(r#"["","hello",""]"#, platform_io_fps).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&out).unwrap();
        let arr = parsed.as_array().unwrap();
        assert_eq!(arr.len(), 2, "fps is a set");
        assert_eq!(arr[0].as_str(), Some("2cf24dba5fb0"));
        assert_eq!(arr[1].as_str(), Some("e3b0c44298fc"));
    }

    #[test]
    fn ordering_and_snapshot_rules_match_synthetic_invariants() {
        let raw = r#"["192.168.1.10","2001:db8::1","10.0.0.5","fe80::1%en0","172.16.0.9"]"#;
        let excluded = r#"["10.0.0.5"]"#;
        let got = unsafe { call_out(|out| platform_io_order_candidates(
            raw.as_ptr() as *const c_char, raw.len(),
            excluded.as_ptr() as *const c_char, excluded.len(), out,
        )) }.unwrap();
        assert_eq!(got, r#"["192.168.1.10","172.16.0.9","fe80::1%en0","2001:db8::1"]"#);

        let a = r#"{"candidates":["10.0.0.1"],"broadcasts":["10.0.0.255"]}"#;
        let reordered = r#"{"candidates":["10.0.0.1"],"broadcasts":["10.0.0.255"]}"#;
        let changed = r#"{"candidates":["10.0.0.1","10.0.0.2"],"broadcasts":["10.0.0.255"]}"#;
        let verdict = |x: &str, y: &str| unsafe { call_out(|out| platform_io_snapshot_changed(
            x.as_ptr() as *const c_char, x.len(), y.as_ptr() as *const c_char, y.len(), out,
        )) };
        assert_eq!(verdict(a, reordered).as_deref(), Some("false"));
        assert_eq!(verdict(a, changed).as_deref(), Some("true"));
    }

    /// Replays the committed golden file through the real C ABI. The gate
    /// (`tools/platform-io-parity.py`) parses the `CASE` lines and cross-checks
    /// them with the Kotlin production authority's prefix list; the expected
    /// values here are never used by the Rust logic itself.
    #[test]
    fn cabi_golden_replay() {
        let path = format!("{}/cases/cabi-golden.jsonl", env!("CARGO_MANIFEST_DIR"));
        let content = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("golden missing (missing input = not verified): {path}: {e}"));
        let mut n = 0usize;
        for line in content.lines() {
            if line.trim().is_empty() {
                continue;
            }
            let case: serde_json::Value = serde_json::from_str(line).unwrap();
            let name = case["name"].as_str().unwrap();
            let expected = case["expected"].as_str().unwrap();
            let actual = call_text(name, platform_io_is_virtual_interface_name)
                .unwrap_or_else(|| panic!("{name}: C ABI returned NULL"));
            // JSON-quote the name so empty names and names with spaces stay a
            // single token for the gate's line parser.
            println!("CASE {} {expected} {actual}", serde_json::to_string(name).unwrap());
            assert_eq!(expected, actual, "golden case diverged: {line}");
            n += 1;
        }
        assert!(n >= 17, "expected the full committed golden set, got {n}");
    }

    #[test]
    fn invalid_shape_is_fail_closed_for_every_entry() {
        let mut len = 123usize;
        assert!(unsafe { platform_io_is_virtual_interface_name(std::ptr::null(), 1, &mut len) }.is_null());
        assert_eq!(len, 0);
        len = 123;
        assert!(unsafe { platform_io_fp(std::ptr::null(), 1, &mut len) }.is_null());
        assert_eq!(len, 0);
        len = 123;
        assert!(unsafe { platform_io_fps(std::ptr::null(), 1, &mut len) }.is_null());
        assert_eq!(len, 0);
        len = 123;
        assert!(unsafe { platform_io_order_candidates(std::ptr::null(), 1, std::ptr::null(), 0, &mut len) }.is_null());
        assert_eq!(len, 0);
        len = 123;
        assert!(unsafe { platform_io_snapshot_changed(std::ptr::null(), 0, std::ptr::null(), 1, &mut len) }.is_null());
        assert_eq!(len, 0);
        // Invalid JSON and invalid UTF-8 are also fail-closed.
        assert!(call_text("not-json", platform_io_fps).is_none());
        let bad = [0xffu8, 0xfe];
        assert!(unsafe { call_out(|out| platform_io_fp(bad.as_ptr() as *const c_char, bad.len(), out)) }.is_none());
    }
}
