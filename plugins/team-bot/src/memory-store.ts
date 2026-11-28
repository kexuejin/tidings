// SPDX-License-Identifier: GPL-3.0-only

import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Three-tier structured long-term memory + post-task reflection journal for Team Bot.
 *
 * Scopes:
 * - `bot`: role-specific lessons, tool quirks, personal preferences (cap 150 / role)
 * - `team`: shared team conventions, user preferences, cross-role facts (cap 100 / team)
 * - `project`: repository-specific build/test commands, architecture facts (cap 60 / project)
 *
 * Security & Hygiene:
 * - `looksSecret()` blocks API keys, tokens, PEM blocks, JWTs, and password assignments.
 * - `until` (YYYY-MM-DD) auto-expires dated notes on read and prunes on write.
 * - `pinned` protects critical notes from cap eviction and automated deletion.
 * - Atomic temp+rename writes with `0o600` permissions.
 */

export type MemoryScope = "bot" | "team" | "project";

export type MemoryKind =
  | "fact"
  | "preference"
  | "person"
  | "project"
  | "procedure"
  | "lesson";

export const MEMORY_KINDS: ReadonlySet<MemoryKind> = new Set([
  "fact",
  "preference",
  "person",
  "project",
  "procedure",
  "lesson",
]);

export const MEMORY_CAPS: Readonly<Record<MemoryScope, number>> = Object.freeze({
  bot: 150,
  team: 100,
  project: 60,
});

export const PROMPT_MEMORY_BUDGET = Object.freeze({
  bot: 25,
  team: 20,
  project: 15,
  journal: 6,
});

export const MAX_NOTE_CHARS = 240;
export const MAX_JOURNAL_ENTRIES = 2000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface MemoryNote {
  id: string;
  text: string;
  kind: MemoryKind;
  pinned: boolean;
  until: string | null;
  source: "manual" | "reflection" | "merge";
  createdAt: number;
  updatedAt: number;
}

export interface JournalEntry {
  id: string;
  at: number;
  botId: string;
  teamId: string | null;
  projectId: string | null;
  ticketId: string | null;
  runId: string | null;
  title: string;
  summary: string;
  outcome: string;
}

export interface MemoryDigest {
  date: string;
  summary: string;
  taskCount: number;
  prunedExpired: number;
  mergedDuplicates: number;
  createdAt: number;
}

export interface DreamConsolidationReport {
  date: string;
  ran: boolean;
  prunedExpired: number;
  mergedDuplicates: number;
  digest: MemoryDigest | null;
}

interface PersistedDigestsState {
  version: 1;
  lastDreamDate: string | null;
  digests: MemoryDigest[];
}

export type MemoryEditOp =
  | { op: "add"; text: string; kind?: MemoryKind; until?: string | null; pinned?: boolean }
  | { op: "update"; id: string; text: string; kind?: MemoryKind; until?: string | null }
  | { op: "remove"; id: string }
  | { op: "merge"; ids: string[]; text: string; kind?: MemoryKind; until?: string | null }
  | { op: "pin"; id: string; pinned: boolean };

export interface MemoryApplyResult {
  added: number;
  updated: number;
  removed: number;
  merged: number;
  skippedSecrets: number;
  skippedDuplicates: number;
}

interface PersistedMemoryState {
  version: 1;
  bots: Record<string, MemoryNote[]>;
  teams: Record<string, MemoryNote[]>;
  projects: Record<string, MemoryNote[]>;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{15,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(?:pk|rk)_live_[A-Za-z0-9]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*\b/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:password|passwd|pwd|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9._~/+=-]{8,}["']?/i,
];

/** Returns true when `text` appears to contain an API key, token, JWT, PEM key, or password. */
export function looksSecret(text: string): boolean {
  const s = String(text ?? "");
  if (!s.trim()) return false;
  return SECRET_PATTERNS.some((re) => re.test(s));
}

/** Replaces any secret-looking fragments with `[REDACTED]` (used for journal summaries). */
export function scrubSecrets(text: string): string {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) {
    const globalRe = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    out = out.replace(globalRe, "[REDACTED]");
  }
  return out;
}

export function todayIsoDate(now = Date.now()): string {
  const d = new Date(now);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function normalizeUntilDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const s = String(raw).trim();
  if (!DATE_RE.test(s)) return null;
  const parsed = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(parsed) ? s : null;
}

export function isNoteExpired(note: Pick<MemoryNote, "until">, today = todayIsoDate()): boolean {
  if (!note.until) return false;
  return note.until < today;
}

function cleanNoteText(raw: string): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NOTE_CHARS);
}

function normalizeForDedup(text: string): string {
  return cleanNoteText(text).toLowerCase();
}

function normalizeKind(raw: unknown): MemoryKind {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return MEMORY_KINDS.has(s as MemoryKind) ? (s as MemoryKind) : "fact";
}

function newNoteId(): string {
  return `m_${randomBytes(4).toString("hex")}`;
}

function newJournalId(): string {
  return `j_${randomBytes(4).toString("hex")}`;
}

function sanitizeNote(raw: unknown): MemoryNote | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id.trim() ? r.id.trim() : newNoteId();
  const text = cleanNoteText(typeof r.text === "string" ? r.text : "");
  if (!text || looksSecret(text)) return null;
  const createdAt = typeof r.createdAt === "number" && r.createdAt > 0 ? r.createdAt : Date.now();
  const updatedAt = typeof r.updatedAt === "number" && r.updatedAt > 0 ? r.updatedAt : createdAt;
  const source = r.source === "reflection" || r.source === "merge" ? r.source : "manual";
  return {
    id,
    text,
    kind: normalizeKind(r.kind),
    pinned: r.pinned === true,
    until: normalizeUntilDate(r.until),
    source,
    createdAt,
    updatedAt,
  };
}

/**
 * Extracts optional inline reflection memory hints from agent replies, e.g.:
 *   [MEMORY:project] Run `./gradlew :app:jvmTest` before committing domain changes
 *   [MEMORY:team:preference] Always report test commands in concise Chinese
 *   [MEMORY:bot:lesson] Check worktree branch before diffing
 */
export function extractInlineMemoryHints(
  text: string,
): Array<{ scope: MemoryScope; kind: MemoryKind; text: string; until: string | null }> {
  const out: Array<{ scope: MemoryScope; kind: MemoryKind; text: string; until: string | null }> = [];
  const lineRe = /^\s*\[MEMORY:(bot|team|project)(?::([a-z]+))?(?:\s+until=(\d{4}-\d{2}-\d{2}))?\]\s*(.+)$/gim;
  let match: RegExpExecArray | null;
  while ((match = lineRe.exec(text)) !== null) {
    const scope = match[1].toLowerCase() as MemoryScope;
    const kind = normalizeKind(match[2] ?? "lesson");
    const until = normalizeUntilDate(match[3] ?? null);
    const cleaned = cleanNoteText(match[4]);
    if (cleaned && !looksSecret(cleaned)) {
      out.push({ scope, kind, text: cleaned, until });
    }
    if (out.length >= 6) break;
  }
  return out;
}

export class TeamMemoryStore {
  private readonly notesFile?: string;
  private readonly journalFile?: string;
  private readonly digestsFile?: string;
  private state: PersistedMemoryState;
  private journalCache: JournalEntry[];
  private digestsState: PersistedDigestsState;

  constructor(options: { dir?: string; notesFilePath?: string; journalFilePath?: string; digestsFilePath?: string } = {}) {
    this.notesFile = options.notesFilePath ?? (options.dir ? join(options.dir, "memory-notes.json") : undefined);
    this.journalFile = options.journalFilePath ?? (options.dir ? join(options.dir, "memory-journal.jsonl") : undefined);
    this.digestsFile = options.digestsFilePath ?? (options.dir ? join(options.dir, "memory-digests.json") : undefined);
    this.state = this.loadState();
    this.journalCache = this.loadJournal();
    this.digestsState = this.loadDigests();
  }

  private loadDigests(): PersistedDigestsState {
    const empty: PersistedDigestsState = { version: 1, lastDreamDate: null, digests: [] };
    if (!this.digestsFile || !existsSync(this.digestsFile)) return empty;
    try {
      const parsed = JSON.parse(readFileSync(this.digestsFile, "utf8")) as Record<string, unknown>;
      const lastDreamDate = typeof parsed.lastDreamDate === "string" ? parsed.lastDreamDate : null;
      const digests: MemoryDigest[] = Array.isArray(parsed.digests)
        ? parsed.digests
            .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
            .map((d) => ({
              date: typeof d.date === "string" ? d.date : "",
              summary: typeof d.summary === "string" ? d.summary : "",
              taskCount: Number(d.taskCount ?? 0),
              prunedExpired: Number(d.prunedExpired ?? 0),
              mergedDuplicates: Number(d.mergedDuplicates ?? 0),
              createdAt: Number(d.createdAt ?? 0),
            }))
            .filter((d) => Boolean(d.date && d.summary))
            .slice(-60)
        : [];
      return { version: 1, lastDreamDate, digests };
    } catch {
      return empty;
    }
  }

  private saveDigests(): void {
    if (!this.digestsFile) return;
    mkdirSync(dirname(this.digestsFile), { recursive: true });
    const tmp = `${this.digestsFile}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(this.digestsState, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.digestsFile);
  }

  private loadState(): PersistedMemoryState {
    const empty: PersistedMemoryState = { version: 1, bots: {}, teams: {}, projects: {} };
    if (!this.notesFile || !existsSync(this.notesFile)) return empty;
    try {
      const parsed = JSON.parse(readFileSync(this.notesFile, "utf8")) as Record<string, unknown>;
      const loadMap = (raw: unknown): Record<string, MemoryNote[]> => {
        const out: Record<string, MemoryNote[]> = {};
        if (!raw || typeof raw !== "object") return out;
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          if (!Array.isArray(v)) continue;
          const clean = v.map(sanitizeNote).filter((n): n is MemoryNote => n !== null);
          if (clean.length > 0) out[k] = clean;
        }
        return out;
      };
      return {
        version: 1,
        bots: loadMap(parsed.bots),
        teams: loadMap(parsed.teams),
        projects: loadMap(parsed.projects),
      };
    } catch {
      return empty;
    }
  }

  private saveState(): void {
    if (!this.notesFile) return;
    mkdirSync(dirname(this.notesFile), { recursive: true });
    const tmp = `${this.notesFile}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.notesFile);
  }

  private loadJournal(): JournalEntry[] {
    if (!this.journalFile || !existsSync(this.journalFile)) return [];
    const out: JournalEntry[] = [];
    try {
      for (const line of readFileSync(this.journalFile, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line) as Record<string, unknown>;
          if (!r || typeof r !== "object" || typeof r.botId !== "string") continue;
          out.push({
            id: typeof r.id === "string" ? r.id : newJournalId(),
            at: typeof r.at === "number" ? r.at : 0,
            botId: r.botId,
            teamId: typeof r.teamId === "string" ? r.teamId : null,
            projectId: typeof r.projectId === "string" ? r.projectId : null,
            ticketId: typeof r.ticketId === "string" ? r.ticketId : null,
            runId: typeof r.runId === "string" ? r.runId : null,
            title: typeof r.title === "string" ? r.title : "",
            summary: typeof r.summary === "string" ? r.summary : "",
            outcome: typeof r.outcome === "string" ? r.outcome : "done",
          });
        } catch {
          // Ignore malformed JSONL line
        }
      }
    } catch {
      return [];
    }
    return out.slice(-MAX_JOURNAL_ENTRIES);
  }

  private bucketMap(scope: MemoryScope): Record<string, MemoryNote[]> {
    if (scope === "bot") return this.state.bots;
    if (scope === "team") return this.state.teams;
    return this.state.projects;
  }

  private pruneBucket(notes: MemoryNote[], scope: MemoryScope, today: string): MemoryNote[] {
    const cap = MEMORY_CAPS[scope];
    // 1. Drop expired notes first (even if pinned? No: respect explicit `until` expiry, keep non-expired).
    const active = notes.filter((n) => !isNoteExpired(n, today));
    if (active.length <= cap) return active;

    // 2. Evict oldest unpinned notes while preserving all pinned notes.
    const pinned = active.filter((n) => n.pinned);
    const unpinned = active
      .filter((n) => !n.pinned)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const keepUnpinned = Math.max(0, cap - pinned.length);
    return [...pinned, ...unpinned.slice(0, keepUnpinned)].sort((a, b) => a.createdAt - b.createdAt);
  }

  listNotes(
    scope: MemoryScope,
    scopeKey: string,
    options: { includeExpired?: boolean; today?: string } = {},
  ): MemoryNote[] {
    const key = scopeKey.trim();
    if (!key) return [];
    const today = options.today ?? todayIsoDate();
    const list = this.bucketMap(scope)[key] ?? [];
    return list
      .filter((n) => options.includeExpired || !isNoteExpired(n, today))
      .map((n) => ({ ...n }));
  }

  addNote(
    scope: MemoryScope,
    scopeKey: string,
    input: {
      text: string;
      kind?: MemoryKind;
      until?: string | null;
      pinned?: boolean;
      source?: "manual" | "reflection" | "merge";
      now?: number;
    },
  ): { ok: true; note: MemoryNote } | { ok: false; reason: "empty" | "secret_detected" | "duplicate" | "invalid_scope" } {
    const key = scopeKey.trim();
    if (!key) return { ok: false, reason: "invalid_scope" };
    const text = cleanNoteText(input.text);
    if (!text) return { ok: false, reason: "empty" };
    if (looksSecret(text)) return { ok: false, reason: "secret_detected" };

    const now = input.now ?? Date.now();
    const today = todayIsoDate(now);
    const map = this.bucketMap(scope);
    const current = this.pruneBucket(map[key] ?? [], scope, today);

    const norm = normalizeForDedup(text);
    if (current.some((n) => normalizeForDedup(n.text) === norm)) {
      return { ok: false, reason: "duplicate" };
    }

    const note: MemoryNote = {
      id: newNoteId(),
      text,
      kind: normalizeKind(input.kind),
      pinned: input.pinned === true,
      until: normalizeUntilDate(input.until),
      source: input.source ?? "manual",
      createdAt: now,
      updatedAt: now,
    };
    map[key] = this.pruneBucket([...current, note], scope, today);
    this.saveState();
    return { ok: true, note: { ...note } };
  }

  setPinned(noteId: string, pinned: boolean, now = Date.now()): MemoryNote | null {
    const cleanId = noteId.trim();
    for (const scope of ["bot", "team", "project"] as const) {
      const map = this.bucketMap(scope);
      for (const list of Object.values(map)) {
        const hit = list.find((n) => n.id === cleanId);
        if (hit) {
          hit.pinned = pinned;
          hit.updatedAt = now;
          this.saveState();
          return { ...hit };
        }
      }
    }
    return null;
  }

  removeNoteById(noteId: string, options: { force?: boolean } = {}): { ok: boolean; reason?: "not_found" | "pinned" } {
    const cleanId = noteId.trim();
    for (const scope of ["bot", "team", "project"] as const) {
      const map = this.bucketMap(scope);
      for (const [key, list] of Object.entries(map)) {
        const idx = list.findIndex((n) => n.id === cleanId);
        if (idx >= 0) {
          if (list[idx].pinned && !options.force) {
            return { ok: false, reason: "pinned" };
          }
          list.splice(idx, 1);
          if (list.length === 0) delete map[key];
          this.saveState();
          return { ok: true };
        }
      }
    }
    return { ok: false, reason: "not_found" };
  }

  applyOps(
    scope: MemoryScope,
    scopeKey: string,
    ops: readonly MemoryEditOp[],
    options: { source?: "manual" | "reflection"; force?: boolean; now?: number } = {},
  ): MemoryApplyResult {
    const res: MemoryApplyResult = {
      added: 0,
      updated: 0,
      removed: 0,
      merged: 0,
      skippedSecrets: 0,
      skippedDuplicates: 0,
    };
    const key = scopeKey.trim();
    if (!key || ops.length === 0) return res;

    const now = options.now ?? Date.now();
    const today = todayIsoDate(now);
    const map = this.bucketMap(scope);
    let list = this.pruneBucket(map[key] ?? [], scope, today);

    for (const op of ops) {
      if (op.op === "add") {
        const text = cleanNoteText(op.text);
        if (!text) continue;
        if (looksSecret(text)) {
          res.skippedSecrets += 1;
          continue;
        }
        const norm = normalizeForDedup(text);
        if (list.some((n) => normalizeForDedup(n.text) === norm)) {
          res.skippedDuplicates += 1;
          continue;
        }
        list.push({
          id: newNoteId(),
          text,
          kind: normalizeKind(op.kind),
          pinned: op.pinned === true,
          until: normalizeUntilDate(op.until),
          source: options.source ?? "reflection",
          createdAt: now,
          updatedAt: now,
        });
        res.added += 1;
      } else if (op.op === "update") {
        const hit = list.find((n) => n.id === op.id);
        if (!hit) continue;
        const text = cleanNoteText(op.text);
        if (!text) continue;
        if (looksSecret(text)) {
          res.skippedSecrets += 1;
          continue;
        }
        hit.text = text;
        if (op.kind) hit.kind = normalizeKind(op.kind);
        if (op.until !== undefined) hit.until = normalizeUntilDate(op.until);
        hit.updatedAt = now;
        res.updated += 1;
      } else if (op.op === "remove") {
        const idx = list.findIndex((n) => n.id === op.id);
        if (idx < 0) continue;
        if (list[idx].pinned && !options.force) continue;
        list.splice(idx, 1);
        res.removed += 1;
      } else if (op.op === "merge") {
        const text = cleanNoteText(op.text);
        if (!text) continue;
        if (looksSecret(text)) {
          res.skippedSecrets += 1;
          continue;
        }
        const targets = list.filter((n) => op.ids.includes(n.id));
        if (targets.length === 0) continue;
        const keepPinned = targets.some((t) => t.pinned);
        const removableIds = new Set(targets.map((t) => t.id));
        list = list.filter((n) => !removableIds.has(n.id));
        list.push({
          id: newNoteId(),
          text,
          kind: normalizeKind(op.kind ?? targets[0].kind),
          pinned: keepPinned,
          until: op.until !== undefined ? normalizeUntilDate(op.until) : targets[0].until,
          source: "merge",
          createdAt: Math.min(...targets.map((t) => t.createdAt)),
          updatedAt: now,
        });
        res.merged += 1;
      } else if (op.op === "pin") {
        const hit = list.find((n) => n.id === op.id);
        if (hit) {
          hit.pinned = op.pinned;
          hit.updatedAt = now;
          res.updated += 1;
        }
      }
    }

    list = this.pruneBucket(list, scope, today);
    if (list.length === 0) delete map[key];
    else map[key] = list;
    this.saveState();
    return res;
  }

  /** Appends a secret-scrubbed 1-line reflection entry to `journal.jsonl`. */
  appendJournal(input: {
    botId: string;
    teamId?: string | null;
    projectId?: string | null;
    ticketId?: string | null;
    runId?: string | null;
    title: string;
    summary: string;
    outcome: string;
    at?: number;
  }): JournalEntry {
    const entry: JournalEntry = {
      id: newJournalId(),
      at: input.at ?? Date.now(),
      botId: input.botId.trim(),
      teamId: input.teamId ?? null,
      projectId: input.projectId ?? null,
      ticketId: input.ticketId ?? null,
      runId: input.runId ?? null,
      title: scrubSecrets(cleanNoteText(input.title)).slice(0, 100),
      summary: scrubSecrets(cleanNoteText(input.summary)).slice(0, 240),
      outcome: input.outcome.trim() || "done",
    };
    this.journalCache.push(entry);
    if (this.journalFile) {
      mkdirSync(dirname(this.journalFile), { recursive: true });
      if (this.journalCache.length > MAX_JOURNAL_ENTRIES + 200) {
        this.journalCache = this.journalCache.slice(-MAX_JOURNAL_ENTRIES);
        const tmp = `${this.journalFile}.tmp.${process.pid}.${Date.now()}`;
        writeFileSync(
          tmp,
          this.journalCache.map((e) => JSON.stringify(e)).join("\n") + "\n",
          { encoding: "utf8", mode: 0o600 },
        );
        renameSync(tmp, this.journalFile);
      } else {
        appendFileSync(this.journalFile, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
      }
    } else if (this.journalCache.length > MAX_JOURNAL_ENTRIES) {
      this.journalCache = this.journalCache.slice(-MAX_JOURNAL_ENTRIES);
    }
    return { ...entry };
  }

  listJournal(options: {
    botId?: string;
    teamId?: string | null;
    projectId?: string | null;
    limit?: number;
  } = {}): JournalEntry[] {
    const limit = Math.max(1, Math.min(100, options.limit ?? 20));
    const filtered = this.journalCache.filter((j) => {
      if (options.botId && j.botId !== options.botId) return false;
      if (options.teamId && j.teamId !== options.teamId) return false;
      if (options.projectId && j.projectId !== options.projectId) return false;
      return true;
    });
    return filtered.slice(-limit).map((j) => ({ ...j }));
  }

  search(
    query: string,
    options: { today?: string; limit?: number } = {},
  ): {
    notes: Array<{ scope: MemoryScope; scopeKey: string; note: MemoryNote }>;
    journal: JournalEntry[];
  } {
    const words = String(query ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) return { notes: [], journal: [] };
    const today = options.today ?? todayIsoDate();
    const limit = Math.max(1, Math.min(50, options.limit ?? 15));
    const matchesAll = (text: string) => {
      const lower = text.toLowerCase();
      return words.every((w) => lower.includes(w));
    };

    const notes: Array<{ scope: MemoryScope; scopeKey: string; note: MemoryNote }> = [];
    for (const scope of ["bot", "team", "project"] as const) {
      for (const [scopeKey, list] of Object.entries(this.bucketMap(scope))) {
        for (const n of list) {
          if (isNoteExpired(n, today)) continue;
          if (matchesAll(`${n.text} ${n.kind} ${scopeKey}`)) {
            notes.push({ scope, scopeKey, note: { ...n } });
          }
        }
      }
    }
    notes.sort((a, b) => Number(b.note.pinned) - Number(a.note.pinned) || b.note.updatedAt - a.note.updatedAt);

    const journal = [...this.journalCache]
      .reverse()
      .filter((j) => matchesAll(`${j.title} ${j.summary} ${j.botId} ${j.outcome}`))
      .slice(0, limit)
      .map((j) => ({ ...j }));

    return { notes: notes.slice(0, limit), journal };
  }

  getSummaryCounts(today = todayIsoDate()): {
    botNotes: number;
    teamNotes: number;
    projectNotes: number;
    journalEntries: number;
  } {
    const countMap = (m: Record<string, MemoryNote[]>) =>
      Object.values(m).reduce((acc, list) => acc + list.filter((n) => !isNoteExpired(n, today)).length, 0);
    return {
      botNotes: countMap(this.state.bots),
      teamNotes: countMap(this.state.teams),
      projectNotes: countMap(this.state.projects),
      journalEntries: this.journalCache.length,
    };
  }

  /**
   * Builds a strictly budgeted Markdown long-term memory block for prompt injection.
   * Returns `""` when all 3 tiers + recent journal are empty (zero prompt overhead on fresh setups).
   */
  buildPromptMemorySection(params: {
    botId: string;
    teamId?: string | null;
    teamName?: string | null;
    projectId?: string | null;
    projectName?: string | null;
    today?: string;
  }): string {
    const today = params.today ?? todayIsoDate();
    const formatTier = (notes: MemoryNote[], max: number): string[] => {
      const sorted = [...notes].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
      );
      return sorted.slice(0, max).map((n) => {
        const tags = [n.kind];
        if (n.pinned) tags.push("pinned");
        if (n.until) tags.push(`until:${n.until}`);
        return `- [${tags.join(" · ")}] ${n.text}`;
      });
    };

    const botNotes = this.listNotes("bot", params.botId, { today });
    const teamKey = params.teamId?.trim() || "global";
    const teamNotes = this.listNotes("team", teamKey, { today });
    const globalTeamNotes = teamKey !== "global" ? this.listNotes("team", "global", { today }) : [];
    const combinedTeamNotes = [...globalTeamNotes, ...teamNotes];
    const projectNotes = params.projectId ? this.listNotes("project", params.projectId, { today }) : [];
    const recentJournal = this.listJournal({
      botId: params.botId,
      projectId: params.projectId ?? undefined,
      limit: PROMPT_MEMORY_BUDGET.journal,
    });

    const latestDigest = this.getLatestDigest();

    if (
      botNotes.length === 0 &&
      combinedTeamNotes.length === 0 &&
      projectNotes.length === 0 &&
      recentJournal.length === 0 &&
      !latestDigest
    ) {
      return "";
    }

    const lines: string[] = ["=== LONG-TERM MEMORY (Read-Only Context) ==="];
    if (botNotes.length > 0) {
      lines.push(`### Personal notes (@${params.botId})`, ...formatTier(botNotes, PROMPT_MEMORY_BUDGET.bot));
    }
    if (combinedTeamNotes.length > 0) {
      const label = params.teamName ? `Team shared notes (${params.teamName})` : "Team shared notes";
      lines.push(`### ${label}`, ...formatTier(combinedTeamNotes, PROMPT_MEMORY_BUDGET.team));
    }
    if (projectNotes.length > 0) {
      const label = params.projectName ? `Project notes (${params.projectName})` : `Project notes (${params.projectId})`;
      lines.push(`### ${label}`, ...formatTier(projectNotes, PROMPT_MEMORY_BUDGET.project));
    }
    if (recentJournal.length > 0) {
      lines.push(
        "### Recent task journal",
        ...recentJournal.map((j) => {
          const day = todayIsoDate(j.at);
          const tk = j.ticketId ? `#${j.ticketId} ` : "";
          return `- ${day} ${tk}[${j.outcome}] ${j.title}: ${j.summary}`;
        }),
      );
    }
    if (latestDigest) {
      lines.push(`### Latest team digest (${latestDigest.date})`, latestDigest.summary.slice(0, 900));
    }
    return lines.join("\n");
  }

  getLatestDigest(): MemoryDigest | null {
    const last = this.digestsState.digests.at(-1);
    return last ? { ...last } : null;
  }

  getLastDreamDate(): string | null {
    return this.digestsState.lastDreamDate;
  }

  shouldRunDailyDream(now = Date.now()): boolean {
    const today = todayIsoDate(now);
    if (this.digestsState.lastDreamDate === today) return false;
    const counts = this.getSummaryCounts(today);
    return counts.botNotes + counts.teamNotes + counts.projectNotes + counts.journalEntries > 0;
  }

  /**
   * Daily memory consolidation ("Dreaming"):
   * - Prunes expired notes (`until < today`) across all 3 tiers.
   * - Deduplicates near-identical / subsumed unpinned notes inside each scope bucket
   *   (normalized lowercase + punctuation-stripped matching; preserves `pinned` and richer phrasing).
   * - Generates and persists a daily team digest from recent `journal.jsonl` entries (or accepts
   *   an optional LLM-synthesized `customDigestText`, scrubbed for secrets).
   */
  consolidateDaily(options: { now?: number; customDigestText?: string; force?: boolean } = {}): DreamConsolidationReport {
    const now = options.now ?? Date.now();
    const today = todayIsoDate(now);
    if (!options.force && this.digestsState.lastDreamDate === today) {
      return {
        date: today,
        ran: false,
        prunedExpired: 0,
        mergedDuplicates: 0,
        digest: this.getLatestDigest(),
      };
    }

    const fuzzyKey = (text: string): string =>
      cleanNoteText(text)
        .toLowerCase()
        .replace(/[\s`'".,，。!！?？:：;；\-_/\\()（）[\]【】]+/g, "");

    let prunedExpired = 0;
    let mergedDuplicates = 0;

    for (const scope of ["bot", "team", "project"] as const) {
      const map = this.bucketMap(scope);
      for (const [key, rawList] of Object.entries(map)) {
        // 1. Remove expired notes
        const active: MemoryNote[] = [];
        for (const n of rawList) {
          if (isNoteExpired(n, today)) prunedExpired += 1;
          else active.push({ ...n });
        }

        // 2. Deduplicate exact fuzzy matches & subsumed shorter unpinned notes (longest/pinned wins)
        active.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.text.length - a.text.length || b.updatedAt - a.updatedAt);
        const kept: MemoryNote[] = [];
        const keptKeys: string[] = [];
        for (const cand of active) {
          const ck = fuzzyKey(cand.text);
          if (!ck) continue;
          const subsumedIdx = keptKeys.findIndex(
            (existing) => existing === ck || (!cand.pinned && ck.length >= 6 && existing.includes(ck)),
          );
          if (subsumedIdx >= 0) {
            // Merge pin / latest updatedAt onto surviving richer note
            if (cand.pinned) kept[subsumedIdx].pinned = true;
            kept[subsumedIdx].updatedAt = Math.max(kept[subsumedIdx].updatedAt, cand.updatedAt);
            kept[subsumedIdx].source = "merge";
            mergedDuplicates += 1;
          } else {
            kept.push(cand);
            keptKeys.push(ck);
          }
        }

        const pruned = this.pruneBucket(kept, scope, today);
        if (pruned.length === 0) delete map[key];
        else map[key] = pruned;
      }
    }

    // 3. Build daily digest from today's journal (or recent 10 entries if none today)
    const todayEntries = this.journalCache.filter((j) => todayIsoDate(j.at) === today);
    const basis = todayEntries.length > 0 ? todayEntries : this.journalCache.slice(-10);
    let digest: MemoryDigest | null = null;
    if (options.customDigestText && options.customDigestText.trim()) {
      digest = {
        date: today,
        summary: scrubSecrets(options.customDigestText.trim()).slice(0, 900),
        taskCount: basis.length,
        prunedExpired,
        mergedDuplicates,
        createdAt: now,
      };
    } else if (basis.length > 0 || prunedExpired > 0 || mergedDuplicates > 0) {
      const byOutcome = new Map<string, number>();
      const highlights: string[] = [];
      for (const j of basis.slice(-6)) {
        byOutcome.set(j.outcome, (byOutcome.get(j.outcome) ?? 0) + 1);
        highlights.push(`- @${j.botId} ${j.ticketId ? `#${j.ticketId} ` : ""}[${j.outcome}] ${j.title}：${j.summary.slice(0, 90)}`);
      }
      const outcomeSummary = [...byOutcome.entries()].map(([k, v]) => `${k}×${v}`).join(" · ");
      const header =
        basis.length > 0
          ? `共整理 ${basis.length} 条任务记录（${outcomeSummary}），清理过期 ${prunedExpired} 条、合并重复 ${mergedDuplicates} 条。`
          : `完成每日记忆整理：清理过期 ${prunedExpired} 条、合并重复 ${mergedDuplicates} 条。`;
      digest = {
        date: today,
        summary: scrubSecrets([header, ...highlights].join("\n")).slice(0, 900),
        taskCount: basis.length,
        prunedExpired,
        mergedDuplicates,
        createdAt: now,
      };
    }

    this.digestsState.lastDreamDate = today;
    if (digest) {
      const existingIdx = this.digestsState.digests.findIndex((d) => d.date === today);
      if (existingIdx >= 0) this.digestsState.digests[existingIdx] = digest;
      else this.digestsState.digests.push(digest);
      if (this.digestsState.digests.length > 60) {
        this.digestsState.digests = this.digestsState.digests.slice(-60);
      }
    }

    this.saveState();
    this.saveDigests();
    return {
      date: today,
      ran: true,
      prunedExpired,
      mergedDuplicates,
      digest,
    };
  }

  /** Full snapshot for the Web Console "长期记忆" management tab. */
  getFullSnapshot(today = todayIsoDate()): {
    counts: { botNotes: number; teamNotes: number; projectNotes: number; journalEntries: number };
    bots: Record<string, MemoryNote[]>;
    teams: Record<string, MemoryNote[]>;
    projects: Record<string, MemoryNote[]>;
    journal: JournalEntry[];
    latestDigest: MemoryDigest | null;
    lastDreamDate: string | null;
  } {
    const filterMap = (m: Record<string, MemoryNote[]>): Record<string, MemoryNote[]> => {
      const out: Record<string, MemoryNote[]> = {};
      for (const [k, list] of Object.entries(m)) {
        const active = list
          .filter((n) => !isNoteExpired(n, today))
          .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
          .map((n) => ({ ...n }));
        if (active.length > 0) out[k] = active;
      }
      return out;
    };
    return {
      counts: this.getSummaryCounts(today),
      bots: filterMap(this.state.bots),
      teams: filterMap(this.state.teams),
      projects: filterMap(this.state.projects),
      journal: this.listJournal({ limit: 30 }).reverse(),
      latestDigest: this.getLatestDigest(),
      lastDreamDate: this.digestsState.lastDreamDate,
    };
  }
}
