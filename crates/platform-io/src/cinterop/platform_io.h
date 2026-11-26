#ifndef TENON_PLATFORM_IO_H
#define TENON_PLATFORM_IO_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * C ABI for the DETERMINISTIC RULE SUBSET of the desktop network-IO core.
 *
 * Exported (the same function bodies the desktop crate uses):
 *   - virtual/tunnel interface name classification (Kotlin authority:
 *     com.kapp.tenon.domain.isVirtualInterfaceName)
 *   - sha256-12 evidence fingerprint and its set form (Rust-only evidence
 *     helper; NO Kotlin counterpart, so no two-language parity baseline)
 *   - candidate ordering (the pure core of local address enumeration)
 *   - snapshot change detection (set-of-fingerprints, not order)
 *
 * NOT exported, deliberately:
 *   - local_candidates / ipv4_candidates / ipv6_candidates / subnet_broadcasts:
 *     they read LIVE NIC state through luciola; the machine-bound
 *     cases/kotlin-parity.json is explicitly a manual tool, not a gate, and
 *     exporting them would put a second platform enumerator on the phone.
 *   - virtual_addresses / derive_broadcasts: need live NetworkInterface values.
 *   - NetworkSnapshot::capture: IO. NetworkMonitor::run: tokio async loop.
 *
 * Wire rules:
 *  - text args are UTF-8 (const char *, size_t). NULL with len > 0 is an
 *    invalid shape; NULL with len == 0 is an empty string. Invalid UTF-8/JSON
 *    is an invalid shape.
 *  - every result is a caller-owned UTF-8 buffer; byte length in *out_len.
 *    Release it with platform_io_free(ptr, len).
 *  - results need no Kotlin translation: "true"/"false", 12-char lowercase
 *    hex, or a JSON array of strings. NULL is reserved for panic / invalid
 *    shape only and always writes 0 to *out_len.
 */

/* Virtual interface verdict: "true" / "false". */
char *platform_io_is_virtual_interface_name(const char *name, size_t name_len,
                                            size_t *out_len);

/* sha256-12 fingerprint of one address (lowercase hex). */
char *platform_io_fp(const char *address, size_t address_len, size_t *out_len);

/* JSON array of strings -> JSON array of sorted sha256-12 fingerprints. */
char *platform_io_fps(const char *addresses_json, size_t addresses_json_len,
                      size_t *out_len);

/* raw/excluded are JSON arrays of strings -> JSON array of ordered addresses. */
char *platform_io_order_candidates(const char *raw_json, size_t raw_json_len,
                                   const char *excluded_json, size_t excluded_json_len,
                                   size_t *out_len);

/* before/after are {"candidates":[...],"broadcasts":[...]} -> "true"/"false". */
char *platform_io_snapshot_changed(const char *before_json, size_t before_json_len,
                                   const char *after_json, size_t after_json_len,
                                   size_t *out_len);

/* Releases a buffer returned by any function above. NULL is a no-op. */
void platform_io_free(char *ptr, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* TENON_PLATFORM_IO_H */
