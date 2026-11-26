// SPDX-License-Identifier: GPL-3.0-only
//! C ABI for Kotlin/Native cinterop on iOS.
//!
//! The pure functions in `crate` are already golden-proven by the
//! `transportParityGate` / `transportRandomDiffGate` oracle. This module exposes
//! the same logic over a plain C interface so `tenon-transport` can be linked as
//! a `staticlib` into a Kotlin/Native binary and really called on the simulator.
//! Nothing here depends on JNI, tokio sockets or the network layer — the
//! network functions in `crate` stay untouched.
//!
//! Wire rules (identical to the parity oracle's verdict encoding, so the very
//! same golden files apply without translation):
//! - byte arrays are passed as `(ptr, len)` of `int64_t`, matching the JNI seam
//!   where each byte travels as an `i64`; a null ptr with len 0 is an empty
//!   array, a null ptr with len > 0 is an invalid shape;
//! - text is UTF-8 bytes passed as `(const char *, len)`;
//! - every returned `char *` is a caller-owned UTF-8 buffer whose byte length
//!   is written to `out_len`; release it with `transport_free` using that len;
//! - verdict strings are exactly the oracle's JSON: encode success is
//!   `"ok:<hex>"`, encode rejection is `"err"`, decode is JSON `null` or the
//!   parts array, fingerprint / key_to_hex are lower-case hex;
//! - a panic or any invalid shape returns NULL (and writes 0 to `out_len`)
//!   instead of unwinding across the C boundary — fail-closed, never a crash.

use crate::{decode_ack, decode_chunk, encode_ack, encode_chunk, fingerprint, key_to_hex};
use serde_json::Value;
use std::ffi::c_char;
use std::panic::catch_unwind;
use std::slice;

/// Reads an `(ptr, len)` byte array and copies it into owned `i64`s. A null
/// pointer is only valid when len == 0 (an empty array).
fn input_i64(ptr: *const i64, len: usize) -> Option<Vec<i64>> {
    if ptr.is_null() {
        if len == 0 {
            Some(Vec::new())
        } else {
            None
        }
    } else {
        Some(unsafe { slice::from_raw_parts(ptr, len) }.to_vec())
    }
}

/// Returns a caller-owned buffer for `value`, or null (writing 0 to out_len).
fn ret(value: Option<String>, out_len: *mut usize) -> *mut c_char {
    if !out_len.is_null() {
        unsafe { *out_len = 0 };
    }
    let text = match value {
        Some(v) => v,
        None => return std::ptr::null_mut(),
    };
    let boxed = text.into_bytes().into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut c_char;
    if !out_len.is_null() {
        unsafe { *out_len = len };
    }
    ptr
}

/// Maps `Result<String, String>` from an encoder to the oracle's verdict.
fn encode_verdict(result: Result<String, String>) -> Option<String> {
    Some(match result {
        Ok(hex) => format!("ok:{hex}"),
        Err(_) => "err".to_owned(),
    })
}

/// Maps `Result<Option<Vec<String>>, String>` from a decoder to the oracle's
/// JSON verdict. `Ok(None)` is the real "not our frame" conclusion and is
/// serialized as the literal `"null"` — a NULL *pointer* is reserved for an
/// invalid shape / panic so the two can never be confused.
fn decode_verdict(result: Result<Option<Vec<String>>, String>) -> Option<String> {
    Some(match result {
        Ok(None) => "null".to_owned(),
        Ok(Some(parts)) => serde_json::to_string(&Value::from(parts)).ok()?,
        Err(_) => "err".to_owned(),
    })
}

/// Lower-case hex of a byte key, or null on an invalid shape / panic.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn transport_key_to_hex(
    key: *const u8,
    key_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let owned = if key.is_null() {
        if key_len == 0 {
            Vec::new()
        } else {
            return ret(None, out_len);
        }
    } else {
        unsafe { slice::from_raw_parts(key, key_len) }.to_vec()
    };
    ret(catch_unwind(|| key_to_hex(&owned)).ok(), out_len)
}

/// File chunk frame encode. `tid` / `payload` are `(ptr, len)` arrays of
/// `int64_t` byte values (the JNI wire shape); `offset` is an `int64_t`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn transport_encode_chunk(
    tid: *const i64,
    tid_len: usize,
    offset: i64,
    payload: *const i64,
    payload_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let (Some(tid), Some(payload)) = (
        input_i64(tid, tid_len),
        input_i64(payload, payload_len),
    ) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(|| encode_verdict(encode_chunk(tid, offset, payload)));
    ret(wire.ok().flatten(), out_len)
}

/// File chunk frame decode. Verdict is JSON `null`, `["tid","offset","hex"]`
/// or `"err"`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn transport_decode_chunk(
    bytes: *const i64,
    bytes_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let Some(bytes) = input_i64(bytes, bytes_len) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(|| decode_verdict(decode_chunk(bytes)));
    ret(wire.ok().flatten(), out_len)
}

/// File chunk ACK encode. `tid` is a `(ptr, len)` array of `int64_t` byte
/// values; `up_to` is an `int64_t`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn transport_encode_ack(
    tid: *const i64,
    tid_len: usize,
    up_to: i64,
    out_len: *mut usize,
) -> *mut c_char {
    let Some(tid) = input_i64(tid, tid_len) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(|| encode_verdict(encode_ack(tid, up_to)));
    ret(wire.ok().flatten(), out_len)
}

/// File chunk ACK decode. Verdict is JSON `null`, `["tid","upTo"]` or `"err"`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn transport_decode_ack(
    bytes: *const i64,
    bytes_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let Some(bytes) = input_i64(bytes, bytes_len) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(|| decode_verdict(decode_ack(bytes)));
    ret(wire.ok().flatten(), out_len)
}

/// SHA-256 public-key fingerprint, lower-case hex, or null on an invalid
/// shape / panic.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn transport_fingerprint(
    key: *const u8,
    key_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let owned = if key.is_null() {
        if key_len == 0 {
            Vec::new()
        } else {
            return ret(None, out_len);
        }
    } else {
        unsafe { slice::from_raw_parts(key, key_len) }.to_vec()
    };
    ret(catch_unwind(|| fingerprint(&owned)).ok(), out_len)
}

/// Releases a buffer returned by any function above. A null pointer is a no-op.
///
/// # Safety
/// `ptr` must come from one of the functions above, with the same `len`, and
/// must not already have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn transport_free(ptr: *mut c_char, len: usize) {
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
        unsafe { transport_free(ptr, len) };
        s
    }

    unsafe fn call_out(call: impl FnOnce(*mut usize) -> *mut c_char) -> Option<String> {
        let mut len = 0usize;
        take(call(&mut len), len)
    }

    fn as_i64(bytes: &[u8]) -> Vec<i64> {
        bytes.iter().map(|b| *b as i64).collect()
    }

    #[test]
    fn key_to_hex_and_fingerprint_are_lower_case_hex() {
        let key = b"hello";
        let hex = unsafe { call_out(|out| transport_key_to_hex(key.as_ptr(), key.len(), out)) };
        assert_eq!(hex.as_deref(), Some("68656c6c6f"));
        let fp = unsafe { call_out(|out| transport_fingerprint(key.as_ptr(), key.len(), out)) };
        assert_eq!(
            fp.as_deref(),
            Some("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824")
        );
    }

    #[test]
    fn encode_decode_verdicts_match_oracle_shape() {
        let tid = as_i64(b"abc");
        let payload = as_i64(&[0xde, 0xad, 0xbe, 0xef]);
        let enc = unsafe {
            call_out(|out| transport_encode_chunk(tid.as_ptr(), tid.len(), 7, payload.as_ptr(), payload.len(), out))
        };
        let hex = enc.unwrap().strip_prefix("ok:").unwrap().to_owned();
        let raw: Vec<i64> = hex
            .as_bytes()
            .chunks(2)
            .map(|c| u8::from_str_radix(std::str::from_utf8(c).unwrap(), 16).unwrap() as i64)
            .collect();
        let dec = unsafe { call_out(|out| transport_decode_chunk(raw.as_ptr(), raw.len(), out)) };
        assert_eq!(dec.as_deref(), Some("[\"abc\",\"7\",\"deadbeef\"]"));

        let bad = unsafe { call_out(|out| transport_decode_chunk(std::ptr::null(), 3, out)) };
        assert_eq!(bad, None, "invalid shape must be null, never a panic");
    }

    #[test]
    fn ack_and_empty_decode_match_oracle_shape() {
        let tid = as_i64(b"abc");
        let enc = unsafe { call_out(|out| transport_encode_ack(tid.as_ptr(), tid.len(), 9, out)) };
        let hex = enc.unwrap().strip_prefix("ok:").unwrap().to_owned();
        let raw: Vec<i64> = hex
            .as_bytes()
            .chunks(2)
            .map(|c| u8::from_str_radix(std::str::from_utf8(c).unwrap(), 16).unwrap() as i64)
            .collect();
        let dec = unsafe { call_out(|out| transport_decode_ack(raw.as_ptr(), raw.len(), out)) };
        assert_eq!(dec.as_deref(), Some("[\"abc\",\"9\"]"));

        let empty = unsafe { call_out(|out| transport_decode_chunk(std::ptr::null(), 0, out)) };
        assert_eq!(empty.as_deref(), Some("null"), "empty frame is 'null' verdict, not NULL pointer");
    }

    #[test]
    fn null_pointer_with_nonzero_len_is_fail_closed_for_every_entry() {
        let mut len = 123usize;
        assert!(unsafe { transport_key_to_hex(std::ptr::null(), 1, &mut len) }.is_null());
        assert_eq!(len, 0);
        assert!(unsafe { transport_fingerprint(std::ptr::null(), 1, &mut len) }.is_null());
        assert!(unsafe { transport_encode_chunk(std::ptr::null(), 1, 0, std::ptr::null(), 1, &mut len) }.is_null());
        assert!(unsafe { transport_decode_chunk(std::ptr::null(), 1, &mut len) }.is_null());
        assert!(unsafe { transport_encode_ack(std::ptr::null(), 1, 0, &mut len) }.is_null());
        assert!(unsafe { transport_decode_ack(std::ptr::null(), 1, &mut len) }.is_null());
    }

}
