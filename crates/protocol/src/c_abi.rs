// SPDX-License-Identifier: GPL-3.0-only
//! C ABI for Kotlin/Native cinterop on iOS.
//!
//! The JNI dispatcher in the `tenon-jni` crate is JVM/Android-only. This module
//! exposes the same already-golden-proven pure functions (`decode_verdict`,
//! `reencode`) through a plain C interface so `tenon-protocol` can be linked as
//! a `staticlib` into a Kotlin/Native binary and really called on the simulator.
//! Nothing here depends on JNI, and the JNI path is left untouched.
//!
//! Wire rules mirror the JNI seam exactly, so the same 46 golden + 459 ack
//! vectors apply:
//! - `decode_verdict` returns `ok:known` / `ok:unknown` / `reject:<reason>`;
//! - `reencode` returns the byte-identical wire text (empty on bad JSON, just
//!   like the Rust function it wraps — an empty buffer is still a valid result);
//! - text is UTF-8 bytes passed as (ptr, len); a returned `char *` is a
//!   caller-owned UTF-8 buffer whose byte length is written to `out_len`; the
//!   caller must release it with `protocol_free` using the same length;
//! - a panic or any invalid shape returns null (and writes 0 to `out_len`)
//!   instead of unwinding across the C boundary — fail-closed, never a crash.

use std::ffi::c_char;
use std::panic::catch_unwind;
use std::slice;

/// Reads a (ptr, len) UTF-8 text slice. A null pointer is only valid when
/// len == 0 (an empty text). The returned slice borrows the caller's memory.
unsafe fn input_text<'a>(ptr: *const c_char, len: usize) -> Option<&'a [u8]> {
    if ptr.is_null() {
        if len == 0 { Some(&[]) } else { None }
    } else {
        Some(unsafe { slice::from_raw_parts(ptr as *const u8, len) })
    }
}

fn utf8(ptr: *const c_char, len: usize) -> Option<String> {
    let bytes = unsafe { input_text(ptr, len) }?;
    std::str::from_utf8(bytes).ok().map(|s| s.to_owned())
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

/// `decode_verdict(text, limit)` verdict wire. `limit <= 0` falls back to 800,
/// matching the JNI seam. Null means a panic / invalid UTF-8 (fail-closed).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn protocol_decode_verdict(
    text: *const c_char,
    text_len: usize,
    limit: i32,
    out_len: *mut usize,
) -> *mut c_char {
    let text = match utf8(text, text_len) {
        Some(v) => v,
        None => return ret(None, out_len),
    };
    let limit = if limit > 0 { limit as usize } else { 800 };
    let wire = catch_unwind(|| crate::decode_verdict(&text, limit));
    ret(wire.ok(), out_len)
}

/// `reencode(text)` — byte-identical wire text, or empty string on bad JSON
/// (the Rust function's own contract). Null only on panic / invalid UTF-8.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn protocol_reencode(
    text: *const c_char,
    text_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let text = match utf8(text, text_len) {
        Some(v) => v,
        None => return ret(None, out_len),
    };
    let wire = catch_unwind(|| crate::reencode(&text));
    ret(wire.ok(), out_len)
}

/// Releases a buffer returned by either function above. A null pointer is a no-op.
///
/// # Safety
/// `ptr` must come from one of the functions above, with the same `len`, and
/// must not already have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn protocol_free(ptr: *mut c_char, len: usize) {
    if !ptr.is_null() {
        unsafe { drop(Box::from_raw(slice::from_raw_parts_mut(ptr as *mut u8, len))) };
    }
}
