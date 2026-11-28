// SPDX-License-Identifier: GPL-3.0-only

import type { TicketRecord } from "./state-store.ts";

/**
 * Pure Need/Ticket two-layer abstraction & card predecessor (`after`) dependency DAG rules.
 *
 * - A **Need** represents what the user asked for (e.g. `N-1` / `DEMO-1`), which may own 0..N
 *   execution Tickets (`#T-1`, `#T-2`, ...) and may wait on predecessor Needs (`afterNeedIds`).
 * - A Need's board status is deterministically derived from its closure state, its `after`
 *   dependencies, and the stages of its attached Tickets.
 * - Cycle detection guarantees the `after` graph is always a DAG.
 */

export type NeedStatus =
  | "blocked"
  | "todo"
  | "waiting"
  | "working"
  | "done"
  | "failed"
  | "stopped";

export const MAX_NEED_TITLE = 80;
export const MAX_NEED_AFTER = 10;

export interface NeedRecord {
  needId: string;
  cardKey: string;
  conversationId: string;
  title: string;
  description: string;
  teamId: string | null;
  projectId: string | null;
  projectName: string | null;
  projectPath: string | null;
  startWithRoleId: string;
  afterNeedIds: string[];
  ticketIds: string[];
  runIds: string[];
  autoStart: boolean;
  closedOutcome: "done" | "dropped" | null;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface DerivedNeedState {
  status: NeedStatus;
  totalTickets: number;
  doneTickets: number;
  failedTickets: number;
  stalledTickets: number;
  waitingTicketIds: string[];
  waitingOnNeedIds: string[];
}

export function clampNeedTitle(raw: string): string {
  const clean = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "未命名需求";
  return clean.length <= MAX_NEED_TITLE ? clean : `${clean.slice(0, MAX_NEED_TITLE - 1).trimEnd()}…`;
}

/** Builds a compact project-prefixed card key such as `DEMO-3` or falls back to `N-3`. */
export function formatNeedCardKey(seqNum: number, projectName?: string | null): string {
  const clean = (projectName ?? "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, 6);
  return clean.length >= 2 ? `${clean}-${seqNum}` : `N-${seqNum}`;
}

/** Parses a comma/space-separated list of Need references like `N-1, #N-2, DEMO-3`. */
export function parseAfterRefs(raw: string): string[] {
  const tokens = String(raw ?? "")
    .split(/[\s,，;；]+/)
    .map((s) => s.trim().replace(/^#/, "").toUpperCase())
    .filter((s) => /^[A-Z][A-Z0-9]{0,7}-\d+$/.test(s));
  return [...new Set(tokens)].slice(0, MAX_NEED_AFTER);
}

/**
 * Returns true if setting `candidateNeedId`'s `afterNeedIds` to `proposedAfterIds`
 * would introduce a self-loop or cycle in the dependency graph.
 */
export function wouldCreateNeedCycle(
  needsById: ReadonlyMap<string, Pick<NeedRecord, "needId" | "afterNeedIds">>,
  candidateNeedId: string,
  proposedAfterIds: readonly string[],
): boolean {
  const target = candidateNeedId.trim().toUpperCase();
  const queue = proposedAfterIds.map((id) => id.trim().toUpperCase());
  const visited = new Set<string>();

  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (!curr) continue;
    if (curr === target) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const node = needsById.get(curr);
    if (node) {
      for (const dep of node.afterNeedIds) {
        queue.push(dep.trim().toUpperCase());
      }
    }
  }
  return false;
}

function deriveTicketOnlyStatus(
  need: NeedRecord,
  ticketsById: ReadonlyMap<string, TicketRecord>,
): Omit<DerivedNeedState, "waitingOnNeedIds"> {
  if (need.closedOutcome === "done") {
    return {
      status: "done",
      totalTickets: need.ticketIds.length,
      doneTickets: need.ticketIds.length,
      failedTickets: 0,
      stalledTickets: 0,
      waitingTicketIds: [],
    };
  }
  if (need.closedOutcome === "dropped") {
    return {
      status: "stopped",
      totalTickets: need.ticketIds.length,
      doneTickets: 0,
      failedTickets: 0,
      stalledTickets: 0,
      waitingTicketIds: [],
    };
  }

  const attached = need.ticketIds
    .map((id) => ticketsById.get(id))
    .filter((t): t is TicketRecord => Boolean(t));

  if (attached.length === 0) {
    return {
      status: "todo",
      totalTickets: 0,
      doneTickets: 0,
      failedTickets: 0,
      stalledTickets: 0,
      waitingTicketIds: [],
    };
  }

  const done = attached.filter((t) => t.stage === "done").length;
  const failed = attached.filter((t) => t.stage === "failed").length;
  const stalled = attached.filter((t) => t.stage === "stalled").length;
  const waiting = attached.filter((t) => t.stage === "question" || t.stage === "stalled");
  const open = attached.filter((t) => t.stage === "queued" || t.stage === "working");

  let status: NeedStatus;
  if (waiting.length > 0) status = "waiting";
  else if (open.length > 0) status = "working";
  else if (done > 0) status = "done";
  else if (failed > 0) status = "failed";
  else status = "stopped";

  return {
    status,
    totalTickets: attached.length,
    doneTickets: done,
    failedTickets: failed,
    stalledTickets: stalled,
    waitingTicketIds: waiting.map((t) => t.ticketId),
  };
}

/**
 * Derives a Need's live board status from its closure state, its `after` predecessors,
 * and its attached Tickets.
 */
export function deriveNeedStatus(
  need: NeedRecord,
  ticketsById: ReadonlyMap<string, TicketRecord>,
  allNeedsById: ReadonlyMap<string, NeedRecord>,
  visiting = new Set<string>(),
): DerivedNeedState {
  const base = deriveTicketOnlyStatus(need, ticketsById);
  if (base.status !== "todo" || need.afterNeedIds.length === 0) {
    return { ...base, waitingOnNeedIds: [] };
  }

  if (visiting.has(need.needId)) {
    return { ...base, status: "blocked", waitingOnNeedIds: [...need.afterNeedIds] };
  }
  const nextVisiting = new Set(visiting);
  nextVisiting.add(need.needId);

  const waitingOn: string[] = [];
  for (const depId of need.afterNeedIds) {
    const dep = allNeedsById.get(depId);
    if (!dep) continue;
    const depState = deriveNeedStatus(dep, ticketsById, allNeedsById, nextVisiting);
    if (depState.status !== "done") {
      waitingOn.push(depId);
    }
  }

  return {
    ...base,
    status: waitingOn.length > 0 ? "blocked" : "todo",
    waitingOnNeedIds: waitingOn,
  };
}

/**
 * Finds all unarchived, unstarted Needs whose `afterNeedIds` are now 100% `done`
 * and have `autoStart === true`, ready to be launched automatically!
 */
export function findReadyDependentNeeds(
  allNeeds: readonly NeedRecord[],
  ticketsById: ReadonlyMap<string, TicketRecord>,
): NeedRecord[] {
  const byId = new Map<string, NeedRecord>(allNeeds.map((n) => [n.needId, n]));
  const ready: NeedRecord[] = [];

  for (const need of allNeeds) {
    if (need.archivedAt || need.closedOutcome) continue;
    if (!need.autoStart) continue;
    if (need.ticketIds.length > 0) continue;
    if (need.afterNeedIds.length === 0) continue;

    const derived = deriveNeedStatus(need, ticketsById, byId);
    if (derived.status === "todo" && derived.waitingOnNeedIds.length === 0) {
      ready.push(need);
    }
  }

  return ready.sort((a, b) => a.createdAt - b.createdAt);
}
