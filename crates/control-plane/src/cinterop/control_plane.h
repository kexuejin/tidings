#ifndef TENON_CONTROL_PLANE_H
#define TENON_CONTROL_PLANE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * C ABI for the PURE RULE SUBSET of the authoritative desktop control-plane core.
 *
 * This crate also contains axum/tokio/reqwest and a stateful plugin runtime.
 * Only the flavor + route rules (identical source compiled into the desktop
 * `full` build) are exported here. The stateful / IO surface is NOT exported:
 *   - tauri_probe_value(): OnceLock<Mutex<Option<String>>> global state
 *   - build_router() / dispatch() / native::dispatch(): axum/tokio runtime
 * Exporting those would need a second wire shape with no parity oracle.
 *
 * Wire rules:
 *  - flavor is int32_t: 0 = release, 1 = debug. Any other value is an invalid
 *    shape -> NULL.
 *  - text args are UTF-8 (const char *, size_t). NULL with len > 0 is invalid
 *    -> NULL; NULL with len == 0 is business "absent" for check_request_flavor
 *    (Rust None) and an empty string for method/path. Invalid UTF-8 -> NULL.
 *  - every result is a caller-owned UTF-8 buffer; its byte length is written
 *    to *out_len. Release it with control_plane_free(ptr, len).
 *  - verdict strings need no Kotlin translation: "ok"/"err" (Result rules),
 *    "true"/"false" (boolean rules), JSON object/array (field & route tables).
 *    A real business "unknown flavor" is the ordinary string "null", NOT a
 *    NULL pointer. NULL is reserved for panic / invalid shape only.
 */

/* Flavor fields as JSON: id, controlPlanePort, udpPort, tcpPort,
 * mdnsServiceType, scheme, dataDirSuffix. NULL for an invalid flavor code. */
char *control_plane_flavor_fields(int32_t flavor, size_t *out_len);

/* Flavor id from an id string: "release" / "debug" / "null" (unknown id is a
 * normal verdict string). NULL for an invalid shape / non-UTF-8 / panic. */
char *control_plane_flavor_from_id(const char *id, size_t id_len, size_t *out_len);

/* check_flavor_binding verdict: "ok" / "err". NULL for an invalid flavor code. */
char *control_plane_check_binding(int32_t flavor, uint16_t port, size_t *out_len);

/* check_request_flavor verdict: "ok" / "err". declared == (NULL, 0) is None. */
char *control_plane_check_request_flavor(int32_t flavor,
                                         const char *declared, size_t declared_len,
                                         size_t *out_len);

/* known_route verdict: "true" / "false". */
char *control_plane_known_route(const char *method, size_t method_len,
                                const char *path, size_t path_len,
                                size_t *out_len);

/* is_native_route verdict: "true" / "false" (base routes, no /agent/ routes). */
char *control_plane_is_native_route(const char *method, size_t method_len,
                                    const char *path, size_t path_len,
                                    size_t *out_len);

/* Base (non-/agent/) route strings as a JSON array, e.g. ["GET /healthz", ...]. */
char *control_plane_base_routes(size_t *out_len);

/* The full ROUTES table as a JSON array of {"method":..,"path":..}. */
char *control_plane_all_routes(size_t *out_len);

/* Releases a buffer returned by any function above. NULL is a no-op. */
void control_plane_free(char *ptr, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* TENON_CONTROL_PLANE_H */
