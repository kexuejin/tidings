#ifndef TICKET_REDUCER_H
#define TICKET_REDUCER_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Runs the pure five-branch reducer on two NUL-terminated UTF-8 JSON strings.
 *
 * Returns a freshly allocated UTF-8 JSON buffer and writes its byte length to
 * `out_len`. The caller owns the buffer and must release it with
 * ticket_reducer_free. Returns NULL with *out_len = 0 on null arguments,
 * invalid UTF-8, or a panic, so a broken call cannot look like a verdict.
 */
uint8_t *ticket_reducer_decide_json_c(
    const char *state_json,
    const char *event_json,
    size_t *out_len);

/* Releases a buffer returned by ticket_reducer_decide_json_c. */
void ticket_reducer_free(uint8_t *ptr, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* TICKET_REDUCER_H */
