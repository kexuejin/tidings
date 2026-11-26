#ifndef TENON_PROTOCOL_H
#define TENON_PROTOCOL_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * C ABI for the already-golden-proven core/protocol pure functions.
 *
 * Text arguments are UTF-8 bytes passed as (ptr, len). Every returned char* is
 * a caller-owned UTF-8 buffer whose byte length is written to out_len; it must
 * be released with protocol_free using the same length. A NULL return (with
 * out_len set to 0) means the call panicked or the input was not valid UTF-8.
 */

/* decode verdict: "ok:known" / "ok:unknown" / "reject:<reason>".
 * limit <= 0 uses the default 800-byte text budget. */
char *protocol_decode_verdict(const char *text, size_t text_len, int limit, size_t *out_len);

/* byte-identical re-encode of the wire text (empty string on bad JSON). */
char *protocol_reencode(const char *text, size_t text_len, size_t *out_len);

/* Releases a buffer returned by either function above. NULL is a no-op. */
void protocol_free(char *ptr, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* TENON_PROTOCOL_H */
