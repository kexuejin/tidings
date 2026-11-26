// SPDX-License-Identifier: GPL-3.0-only
//! C ABI export of the **pure rule subset** of the authoritative control-plane core.
//!
//! Every function here calls the very same `crate::{Flavor, check_flavor_binding,
//! check_request_flavor, known_route, is_native_route, base_route_strings, ROUTES}`
//! definitions the desktop `full` build uses. There is no second copy of a rule.
//!
//! Deliberately NOT exported (stateful / IO / framework, not pure rules):
//! - `tauri_probe_value` — `OnceLock<Mutex<Option<String>>>` global state;
//! - `build_router` / `dispatch` / `native::dispatch` — axum/tokio/reqwest runtime.
//! Exposing those would need a second wire shape and would not be parity-checkable.
//!
//! Wire rules (fixed, documented in `cinterop/control_plane.h`):
//! - flavor is `int32_t`: `0 = release`, `1 = debug`, any other value is an
//!   invalid shape → NULL (fail-closed);
//! - text is UTF-8 `(const char *ptr, size_t len)`; `ptr == NULL && len > 0` is
//!   an invalid shape → NULL; `ptr == NULL && len == 0` is a business "absent"
//!   value for `check_request_flavor` (equivalent to Rust `None`) and an empty
//!   string for method/path; invalid UTF-8 → NULL;
//! - every result is a caller-owned UTF-8 buffer, byte length written to
//!   `size_t *out_len`; release it with `control_plane_free(ptr, len)`;
//! - verdict strings are stable and need no Kotlin-side translation:
//!   `ok` / `err` (Result rules), `true` / `false` (boolean rules),
//!   JSON object (flavor fields), JSON array (route tables). A real business
//!   "unknown" (`Flavor::from_id`) is the ordinary string `null`, NOT a NULL
//!   pointer — NULL is reserved for panic / invalid shape only.

use crate::{
    base_route_strings, check_flavor_binding, check_request_flavor, is_native_route, known_route,
    Flavor, ROUTES,
};
use std::ffi::c_char;
use std::panic::catch_unwind;
use std::slice;

/// `0 = release`, `1 = debug`; anything else is invalid (fail-closed).
fn flavor_from_code(code: i32) -> Option<Flavor> {
    match code {
        0 => Some(Flavor::Release),
        1 => Some(Flavor::Debug),
        _ => None,
    }
}

/// Reads a UTF-8 `(ptr, len)` into an owned `String`.
/// `null + 0` is a legitimate empty string; `null + len>0` and invalid UTF-8
/// are invalid shapes (outer `None`).
fn input_text(ptr: *const c_char, len: usize) -> Option<String> {
    if ptr.is_null() {
        if len == 0 { Some(String::new()) } else { None }
    } else {
        let bytes = unsafe { slice::from_raw_parts(ptr as *const u8, len) };
        String::from_utf8(bytes.to_vec()).ok()
    }
}

/// Like `input_text`, but distinguishes business "absent" (null + 0 → `None`)
/// from an empty-but-present string (non-null + 0 → `Some("")`).
fn input_opt_text(ptr: *const c_char, len: usize) -> Option<Option<String>> {
    if ptr.is_null() {
        if len == 0 { Some(None) } else { None }
    } else {
        input_text(ptr, len).map(Some)
    }
}

/// Returns a caller-owned buffer for `value`, or NULL (and `*out_len = 0`).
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

fn ok_err(result: Result<(), String>) -> Option<String> {
    Some(if result.is_ok() { "ok" } else { "err" }.to_owned())
}

fn bool_verdict(value: bool) -> Option<String> {
    Some(if value { "true" } else { "false" }.to_owned())
}

/// All flavor-derived values in one JSON object, so a caller can parity-check
/// every field with a single call (no per-port wire shape).
fn flavor_fields(flavor: Flavor) -> Option<String> {
    serde_json::json!({
        "id": flavor.id(),
        "controlPlanePort": flavor.control_plane_port(),
        "udpPort": flavor.udp_port(),
        "tcpPort": flavor.tcp_port(),
        "mdnsServiceType": flavor.mdns_service_type(),
        "scheme": flavor.scheme(),
        "dataDirSuffix": flavor.data_dir_suffix(),
    })
    .to_string()
    .into()
}

/// Flavor fields as JSON. Invalid flavor code → NULL (fail-closed).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_flavor_fields(
    flavor: i32,
    out_len: *mut usize,
) -> *mut c_char {
    // No raw pointer is captured by the closure: copy to an owned value first.
    let owned = flavor_from_code(flavor);
    let wire = catch_unwind(|| owned.and_then(flavor_fields));
    ret(wire.ok().flatten(), out_len)
}

/// `Flavor::from_id` verdict: `"release"` / `"debug"` for known ids,
/// the ordinary string `"null"` for an unknown id (business absence),
/// NULL for an invalid shape / panic.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_flavor_from_id(
    id: *const c_char,
    id_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let Some(owned) = input_text(id, id_len) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(move || {
        Some(
            Flavor::from_id(&owned)
                .map(|f| f.id().to_owned())
                .unwrap_or_else(|| "null".to_owned()),
        )
    });
    ret(wire.ok().flatten(), out_len)
}

/// `check_flavor_binding` verdict: `"ok"` / `"err"`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_check_binding(
    flavor: i32,
    port: u16,
    out_len: *mut usize,
) -> *mut c_char {
    let owned = flavor_from_code(flavor);
    let wire = catch_unwind(|| owned.and_then(|f| ok_err(check_flavor_binding(f, port))));
    ret(wire.ok().flatten(), out_len)
}

/// `check_request_flavor` verdict: `"ok"` / `"err"`.
/// `declared == (NULL, 0)` is Rust `None` (allowed); invalid UTF-8 → NULL.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_check_request_flavor(
    flavor: i32,
    declared: *const c_char,
    declared_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let owned_flavor = flavor_from_code(flavor);
    let Some(owned_declared) = input_opt_text(declared, declared_len) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(move || {
        owned_flavor.and_then(|f| {
            ok_err(check_request_flavor(
                f,
                owned_declared.as_deref(),
            ))
        })
    });
    ret(wire.ok().flatten(), out_len)
}

/// `known_route` verdict: `"true"` / `"false"`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_known_route(
    method: *const c_char,
    method_len: usize,
    path: *const c_char,
    path_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let (Some(method), Some(path)) = (
        input_text(method, method_len),
        input_text(path, path_len),
    ) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(move || bool_verdict(known_route(&method, &path)));
    ret(wire.ok().flatten(), out_len)
}

/// `is_native_route` verdict: `"true"` / `"false"` (base routes only).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_is_native_route(
    method: *const c_char,
    method_len: usize,
    path: *const c_char,
    path_len: usize,
    out_len: *mut usize,
) -> *mut c_char {
    let (Some(method), Some(path)) = (
        input_text(method, method_len),
        input_text(path, path_len),
    ) else {
        return ret(None, out_len);
    };
    let wire = catch_unwind(move || bool_verdict(is_native_route(&method, &path)));
    ret(wire.ok().flatten(), out_len)
}

/// Base (non-plugin) route strings as a JSON array, e.g. `["GET /healthz", ...]`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_base_routes(out_len: *mut usize) -> *mut c_char {
    let wire = catch_unwind(|| serde_json::to_string(&base_route_strings()).ok());
    ret(wire.ok().flatten(), out_len)
}

/// The full `ROUTES` table as a JSON array of `{"method":..,"path":..}`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_all_routes(out_len: *mut usize) -> *mut c_char {
    let wire = catch_unwind(|| {
        let rows: Vec<serde_json::Value> = ROUTES
            .iter()
            .map(|(m, p)| serde_json::json!({"method": m, "path": p}))
            .collect();
        serde_json::to_string(&rows).ok()
    });
    ret(wire.ok().flatten(), out_len)
}

/// Releases a buffer returned by any function above. NULL is a no-op.
///
/// # Safety
/// `ptr` must come from one of the functions above, with the same `len`, and
/// must not already have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_plane_free(ptr: *mut c_char, len: usize) {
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
        unsafe { control_plane_free(ptr, len) };
        s
    }

    unsafe fn call_out(call: impl FnOnce(*mut usize) -> *mut c_char) -> Option<String> {
        let mut len = 0usize;
        take(call(&mut len), len)
    }

    #[test]
    fn flavor_fields_match_authoritative_values() {
        let rel = unsafe { call_out(|out| control_plane_flavor_fields(0, out)) };
        let v: serde_json::Value = serde_json::from_str(&rel.unwrap()).unwrap();
        assert_eq!(v["id"], "release");
        assert_eq!(v["controlPlanePort"], 8788);
        assert_eq!(v["udpPort"], 17878);
        assert_eq!(v["tcpPort"], 17879);
        assert_eq!(v["mdnsServiceType"], "_relay._udp");
        assert_eq!(v["scheme"], "relay");
        assert_eq!(v["dataDirSuffix"], "");

        let dbg = unsafe { call_out(|out| control_plane_flavor_fields(1, out)) };
        let v: serde_json::Value = serde_json::from_str(&dbg.unwrap()).unwrap();
        assert_eq!(v["id"], "debug");
        assert_eq!(v["controlPlanePort"], 18788);
        assert_eq!(v["udpPort"], 27878);
        assert_eq!(v["tcpPort"], 27879);
        assert_eq!(v["mdnsServiceType"], "_relay-debug._udp");
        assert_eq!(v["scheme"], "relay-debug");
        assert_eq!(v["dataDirSuffix"], " Debug");
    }

    #[test]
    fn flavor_from_id_business_null_is_a_string_not_a_null_pointer() {
        let release = unsafe { call_out(|out| control_plane_flavor_from_id(b"RELEASE\0".as_ptr() as *const c_char, 7, out)) };
        assert_eq!(release.as_deref(), Some("release"));
        let debug = unsafe { call_out(|out| control_plane_flavor_from_id(b" Debug ".as_ptr() as *const c_char, 7, out)) };
        assert_eq!(debug.as_deref(), Some("debug"));
        let unknown = unsafe { call_out(|out| control_plane_flavor_from_id(b"staging\0".as_ptr() as *const c_char, 7, out)) };
        assert_eq!(unknown.as_deref(), Some("null"), "business unknown must be a normal string");
    }

    #[test]
    fn binding_and_request_verdicts_are_fail_closed() {
        assert_eq!(unsafe { call_out(|out| control_plane_check_binding(0, 8788, out)) }.as_deref(), Some("ok"));
        assert_eq!(unsafe { call_out(|out| control_plane_check_binding(0, 18788, out)) }.as_deref(), Some("err"));
        assert_eq!(unsafe { call_out(|out| control_plane_check_binding(1, 18788, out)) }.as_deref(), Some("ok"));
        assert_eq!(unsafe { call_out(|out| control_plane_check_binding(2, 8788, out)) }, None, "invalid flavor code");
        // null + 0 == Rust None → allowed; non-null empty string → unknown declaration.
        assert_eq!(unsafe { call_out(|out| control_plane_check_request_flavor(0, std::ptr::null(), 0, out)) }.as_deref(), Some("ok"));
        assert_eq!(unsafe { call_out(|out| control_plane_check_request_flavor(0, b"debug\0".as_ptr() as *const c_char, 5, out)) }.as_deref(), Some("err"));
        assert_eq!(unsafe { call_out(|out| control_plane_check_request_flavor(0, b"release\0".as_ptr() as *const c_char, 7, out)) }.as_deref(), Some("ok"));
    }

    #[test]
    fn route_verdicts_and_tables_match_authoritative_rules() {
        assert_eq!(unsafe { call_out(|out| control_plane_known_route(b"GET\0".as_ptr() as *const c_char, 3, b"/healthz\0".as_ptr() as *const c_char, 8, out)) }.as_deref(), Some("true"));
        assert_eq!(unsafe { call_out(|out| control_plane_known_route(b"DELETE\0".as_ptr() as *const c_char, 6, b"/healthz\0".as_ptr() as *const c_char, 8, out)) }.as_deref(), Some("false"));
        // a /bot/ route is known but NOT a native (base) route; plugin
        // routes ARE native (they are handled by the Rust runtime, not proxy).
        assert_eq!(unsafe { call_out(|out| control_plane_known_route(b"POST\0".as_ptr() as *const c_char, 4, b"/v1/bot/session\0".as_ptr() as *const c_char, 15, out)) }.as_deref(), Some("true"));
        assert_eq!(unsafe { call_out(|out| control_plane_is_native_route(b"POST\0".as_ptr() as *const c_char, 4, b"/v1/bot/session\0".as_ptr() as *const c_char, 15, out)) }.as_deref(), Some("false"));
        assert_eq!(unsafe { call_out(|out| control_plane_is_native_route(b"POST\0".as_ptr() as *const c_char, 4, b"/v1/plugin/register\0".as_ptr() as *const c_char, 19, out)) }.as_deref(), Some("true"));

        let base = unsafe { call_out(|out| control_plane_base_routes(out)) }.unwrap();
        let base: Vec<String> = serde_json::from_str(&base).unwrap();
        assert_eq!(base, base_route_strings());
        let all = unsafe { call_out(|out| control_plane_all_routes(out)) }.unwrap();
        let all: Vec<serde_json::Value> = serde_json::from_str(&all).unwrap();
        assert_eq!(all.len(), ROUTES.len());
    }

    #[test]
    fn null_pointer_with_nonzero_len_is_fail_closed_for_every_text_entry() {
        let mut len = 123usize;
        assert!(unsafe { control_plane_flavor_from_id(std::ptr::null(), 1, &mut len) }.is_null());
        assert_eq!(len, 0);
        assert!(unsafe { control_plane_check_request_flavor(0, std::ptr::null(), 1, &mut len) }.is_null());
        assert!(unsafe { control_plane_known_route(std::ptr::null(), 1, std::ptr::null(), 1, &mut len) }.is_null());
        assert!(unsafe { control_plane_is_native_route(std::ptr::null(), 1, std::ptr::null(), 1, &mut len) }.is_null());
        assert!(unsafe { control_plane_flavor_fields(9, &mut len) }.is_null(), "invalid flavor code");
    }
}
