#ifndef TENON_TRANSPORT_H
#define TENON_TRANSPORT_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * C ABI for the already-golden-proven tenon-transport pure functions.
 *
 * Byte arrays are (ptr, len) pairs of int64_t byte values (the JNI seam wire);
 * a NULL ptr is only valid with len == 0 (an empty array). Key bytes use
 * unsigned char so cinterop exposes them as raw pointers. Every returned char*
 * is a caller-owned UTF-8 buffer whose byte length is written to out_len; it
 * must be released with transport_free using the same length. A NULL return
 * (with out_len set to 0) means the call panicked or the input was an invalid
 * shape — fail-closed, never a crash.
 *
 * Verdict strings match the transport-parity oracle byte for byte:
 *   encode -> "ok:<hex>" | "err"
 *   decode -> "null" | ["tid","offset","payloadHex"] | ["tid","upTo"] | "err"
 *   key_to_hex / fingerprint -> lower-case hex
 * Note: JSON "null" is a real "not our frame" verdict returned as a normal
 * buffer; it is distinct from a NULL pointer (invalid shape / panic).
 */

/* Lower-case hex of a byte key. */
char *transport_key_to_hex(const unsigned char *key, size_t key_len, size_t *out_len);

/* File chunk frame encode: tid/byte payload arrays, offset may be negative (err). */
char *transport_encode_chunk(const int64_t *tid, size_t tid_len, int64_t offset,
                             const int64_t *payload, size_t payload_len,
                             size_t *out_len);

/* File chunk frame decode: JSON verdict described above. */
char *transport_decode_chunk(const int64_t *bytes, size_t bytes_len, size_t *out_len);

/* File chunk ACK encode: tid byte array, upTo may be negative (err). */
char *transport_encode_ack(const int64_t *tid, size_t tid_len, int64_t up_to,
                           size_t *out_len);

/* File chunk ACK decode: JSON verdict described above. */
char *transport_decode_ack(const int64_t *bytes, size_t bytes_len, size_t *out_len);

/* SHA-256 public-key fingerprint, lower-case hex. */
char *transport_fingerprint(const unsigned char *key, size_t key_len, size_t *out_len);

/* Releases a buffer returned by any function above. NULL is a no-op. */
void transport_free(char *ptr, size_t len);

/* key_from_hex is intentionally NOT exported: its Result<Vec<u8>, String>
 * output has no Kotlin production counterpart (no oracle), so exposing it
 * would invent a second wire shape with nothing to compare against. */

#ifdef __cplusplus
}
#endif

#endif /* TENON_TRANSPORT_H */
