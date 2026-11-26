//! C ABI for Kotlin/Native cinterop on iOS.
//!
//! The JNI dispatcher in `lib.rs` is JVM-only. This module exposes the same pure
//! port function through a plain C interface so the crate can be linked as a
//! `staticlib` into a Kotlin/Native test binary. Nothing here depends on JNI.

use crate::port;
use std::ffi::{CStr, c_char};

/// Runs `decide_json` over two NUL-terminated UTF-8 JSON strings.
///
/// Returns an owned byte buffer plus its length through `out_len`; the caller
/// must release it with [`ticket_reducer_free`]. NULL / zero length means a
/// broken call (null argument, invalid UTF-8 or panic), never a valid verdict.
///
/// # Safety
/// `state_json` and `event_json` must be live NUL-terminated C strings, and
/// `out_len` must point to writable memory, for the duration of the call.
// SAFETY: this is the stable C ABI name declared in ticket_reducer.h; nothing else defines it.
#[unsafe(no_mangle)]
// SAFETY: the caller guarantees both strings are live NUL-terminated C strings and out_len is
// writable, exactly as declared in ticket_reducer.h.
pub unsafe extern "C" fn ticket_reducer_decide_json_c(
    state_json: *const c_char,
    event_json: *const c_char,
    out_len: *mut usize,
) -> *mut u8 {
    // SAFETY: caller guarantees out_len is writable for this call (see Safety above).
    unsafe { *out_len = 0 };
    if state_json.is_null() || event_json.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    // SAFETY: caller guarantees both pointers are live NUL-terminated C strings.
    let (state, event) = unsafe { (CStr::from_ptr(state_json), CStr::from_ptr(event_json)) };
    let (Ok(state), Ok(event)) = (state.to_str(), event.to_str()) else {
        return std::ptr::null_mut();
    };
    let (state, event) = (state.to_owned(), event.to_owned());
    // A panic must never unwind across the C ABI boundary.
    match std::panic::catch_unwind(|| port::decide_json(state, event)) {
        Ok(Ok(json)) if !json.is_empty() => {
            let mut bytes = json.into_bytes().into_boxed_slice();
            let len = bytes.len();
            let ptr = bytes.as_mut_ptr();
            std::mem::forget(bytes);
            // SAFETY: caller guarantees out_len is writable for this call.
            unsafe { *out_len = len };
            ptr
        }
        _ => std::ptr::null_mut(),
    }
}

/// Releases a buffer returned by [`ticket_reducer_decide_json_c`].
///
/// # Safety
/// `ptr` must come from that function with exactly the same `len`; it must not
/// be used after this call.
// SAFETY: this is the stable C ABI name declared in ticket_reducer.h; nothing else defines it.
#[unsafe(no_mangle)]
// SAFETY: the caller passes back exactly the pointer and length this crate returned.
pub unsafe extern "C" fn ticket_reducer_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        // SAFETY: ptr/len are the owned boxed slice returned by the decide call.
        unsafe { drop(Vec::from_raw_parts(ptr, len, len)) };
    }
}
