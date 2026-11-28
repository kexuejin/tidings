// SPDX-License-Identifier: GPL-3.0-only

/**
 * Pure deterministic Watchdog rules for async Team Bot tickets.
 * Zero LLM calls: decides transient retry eligibility, silent-worker nudging/stalling,
 * and restart recovery classification strictly from persisted ticket facts.
 */

export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([15_000, 30_000, 60_000]);
export const DEFAULT_STALL_MINUTES = 20;
export const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60_000;

export type TicketStage =
  | "queued"
  | "working"
  | "question"
  | "stalled"
  | "done"
  | "failed"
  | "stopped";

export const SETTLED_TICKET_STAGES: ReadonlySet<TicketStage> = new Set([
  "done",
  "failed",
  "stopped",
  "stalled",
]);

export interface WatchdogTicketSnapshot {
  ticketId: string;
  stage: TicketStage;
  hasLiveJob: boolean;
  createdAt: number;
  startedAt: number | null;
  lastEventAt: number;
  lastHumanAt: number | null;
  nudgedAt: number | null;
  stalledAt: number | null;
  endedAt: number | null;
}

export interface WatchdogAction {
  kind: "nudge" | "stall";
  ticketId: string;
  quietMinutes: number;
}

export interface BootRecoveryPlan {
  requeueIds: string[];
  interruptedIds: string[];
}

const TRANSIENT_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENETDOWN",
  "ENETUNREACH",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "ERR_STREAM_PREMATURE_CLOSE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const STATUS_IN_TEXT = [
  /\b(?:status(?:\s+code)?|http(?:\/\d(?:\.\d)?)?|error|code)\s*[:=]?\s*(\d{3})\b/i,
  /^\s*(?:[A-Za-z]*Error:\s*)?(\d{3})\b/,
];

const TRANSIENT_TEXT =
  /\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|EPIPE|EAI_AGAIN|ENETDOWN|ENETUNREACH|EHOSTUNREACH|UND_ERR_[A-Z_]+)\b|connection (?:was )?(?:refused|reset|closed|aborted|timed out)|socket hang up|\btimed out\b|\btimeout\b|rate.?limit|too many requests|overloaded|service unavailable|bad gateway|gateway time-?out|internal server error|temporarily unavailable|fetch failed|network error|premature close/i;

/** Billing/quota/auth errors are never transient (even if a provider sends HTTP 429). */
const NOT_TRANSIENT_TEXT =
  /insufficient[_ ](?:quota|balance|funds)|billing|invalid[_ ]api[_ ]key|authentication[_ ]failed|unauthorized|permission[_ ]denied/i;

function isTransientStatus(code: number): boolean {
  return code === 408 || code === 429 || (code >= 500 && code <= 599);
}

function verdictFromText(text: string): boolean | undefined {
  if (NOT_TRANSIENT_TEXT.test(text)) return false;
  for (const re of STATUS_IN_TEXT) {
    const match = re.exec(text);
    if (match) {
      const status = Number(match[1]);
      if (status >= 100 && status <= 599) return isTransientStatus(status);
    }
  }
  return TRANSIENT_TEXT.test(text) ? true : undefined;
}

function evaluateTransient(error: unknown, depth: number): boolean | undefined {
  if (error === null || error === undefined || depth > 4) return undefined;
  if (typeof error === "string") return verdictFromText(error);
  if (typeof error === "number") return isTransientStatus(error);
  if (typeof error !== "object") return undefined;

  const rec = error as Record<string, unknown>;
  if (rec.name === "AbortError") return false;

  for (const field of [rec.code, rec.type, rec.message]) {
    if (typeof field === "string" && NOT_TRANSIENT_TEXT.test(field)) return false;
  }

  const response = rec.response && typeof rec.response === "object"
    ? (rec.response as Record<string, unknown>)
    : null;
  const rawStatus = rec.status ?? rec.statusCode ?? response?.status;
  if (rawStatus !== undefined && rawStatus !== null && rawStatus !== "") {
    const status = Number(rawStatus);
    if (Number.isInteger(status) && status >= 100 && status <= 599) {
      return isTransientStatus(status);
    }
  }

  if (typeof rec.code === "number" && rec.code >= 100 && rec.code <= 599) {
    return isTransientStatus(rec.code);
  }
  if (typeof rec.code === "string" && TRANSIENT_CODES.has(rec.code.toUpperCase())) {
    return true;
  }
  if (rec.name === "TimeoutError") return true;

  const fromMessage = typeof rec.message === "string" ? verdictFromText(rec.message) : undefined;
  if (fromMessage === false) return false;

  for (const nested of [rec.cause, rec.error]) {
    const nestedVerdict = evaluateTransient(nested, depth + 1);
    if (nestedVerdict !== undefined) return nestedVerdict;
  }

  if (fromMessage !== undefined) return fromMessage;
  if (typeof rec.code === "string") return verdictFromText(rec.code);
  return undefined;
}

/** Returns true when an execution failure is transient and worth retrying with backoff. */
export function isTransientError(error: unknown): boolean {
  return evaluateTransient(error, 0) === true;
}

/** Returns the backoff delay (ms) for retry attempt `retries` (0-based), or undefined when exhausted. */
export function retryDelayMs(
  retries: number,
  delays: readonly number[] = DEFAULT_RETRY_DELAYS_MS,
): number | undefined {
  const idx = Math.max(0, Math.floor(Number(retries) || 0));
  return idx < delays.length ? delays[idx] : undefined;
}

function latestTimestamp(...values: Array<number | null | undefined>): number {
  let max = Number.NaN;
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      if (Number.isNaN(max) || v > max) max = v;
    }
  }
  return max;
}

/**
 * Deterministic stall sweep across active tickets:
 * - Only inspects tickets in `working` with no live runner job currently ticking.
 * - Quiet >= stallMinutes and not yet nudged -> `nudge`.
 * - Already nudged and still quiet >= stallMinutes since nudge (with no newer event/human msg) -> `stall`.
 */
export function checkTicketsForWatchdog(
  items: readonly WatchdogTicketSnapshot[],
  rules: { stallMinutes?: number } = {},
  now = Date.now(),
): WatchdogAction[] {
  const stallMs = Math.max(1, Number(rules.stallMinutes) || DEFAULT_STALL_MINUTES) * 60_000;
  const actions: WatchdogAction[] = [];

  for (const item of items) {
    if (!item.ticketId || item.stage !== "working" || item.endedAt) continue;
    if (item.hasLiveJob) continue;

    const nudgedAt = item.nudgedAt ?? Number.NaN;
    const activityAt = latestTimestamp(item.lastEventAt, item.lastHumanAt);
    const answeredNudge =
      Number.isFinite(nudgedAt) && Number.isFinite(activityAt) && activityAt > nudgedAt;

    if (Number.isFinite(nudgedAt) && !answeredNudge) {
      if (now - nudgedAt >= stallMs) {
        actions.push({
          kind: "stall",
          ticketId: item.ticketId,
          quietMinutes: Math.floor((now - nudgedAt) / 60_000),
        });
      }
      continue;
    }

    const lastActivity = latestTimestamp(
      item.lastEventAt,
      item.lastHumanAt,
      item.startedAt,
      item.createdAt,
    );
    if (Number.isFinite(lastActivity) && now - lastActivity >= stallMs) {
      actions.push({
        kind: "nudge",
        ticketId: item.ticketId,
        quietMinutes: Math.floor((now - lastActivity) / 60_000),
      });
    }
  }

  return actions;
}

/**
 * Classifies unfinished tickets left on disk when the process boots after a restart/crash:
 * - `queued`: never started before shutdown -> safe to re-enqueue immediately.
 * - `working`: was in-flight when process exited -> mark interrupted & notify / allow recovery.
 */
export function classifyBootTickets(
  tickets: ReadonlyArray<{ ticketId: string; stage: TicketStage; endedAt: number | null }>,
): BootRecoveryPlan {
  const requeueIds: string[] = [];
  const interruptedIds: string[] = [];
  for (const t of tickets) {
    if (t.endedAt) continue;
    if (t.stage === "queued") requeueIds.push(t.ticketId);
    else if (t.stage === "working") interruptedIds.push(t.ticketId);
  }
  return { requeueIds, interruptedIds };
}
