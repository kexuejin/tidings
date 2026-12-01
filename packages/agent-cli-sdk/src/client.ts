// SPDX-License-Identifier: GPL-3.0-only

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { spawnAcpTurn } from "./acp.ts";
import { AuthSessionManager, getBuiltinAuthMethods } from "./auth.ts";
import { AgentDriverRegistry } from "./drivers/index.ts";
import { spawnDriverCommand, type SpawnedDriverRun } from "./process.ts";
import { appendSchemaPromptInstruction, extractJsonFromText, validateAgainstSchema } from "./schema.ts";
import type {
  AgentCliDriver,
  AgentSessionRecord,
  AuthLoginSession,
  DriverAvailability,
  DriverEvent,
  DriverId,
  LogoutResult,
  OpenSessionOptions,
  PermissionProfile,
  RunningTurnHandle,
  StartLoginOptions,
  StartTurnOptions,
  TransportMode,
  TurnJobSnapshot,
} from "./types.ts";
import { createIsolatedWorktree, isGitRepository, resolveGitCommonDir } from "./worktree.ts";

export type SendMode = "queue" | "steer" | "restart";

export interface TranscriptEntry {
  turnIndex: number;
  role: "user" | "assistant";
  driverId: DriverId;
  model: string | null;
  text: string;
  createdAt: number;
}

export interface QueuedTurnItem {
  queueId: string;
  sessionId: string;
  prompt: string;
  driverId?: DriverId;
  model?: string | null;
  outputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  enqueuedAt: number;
}

export interface SendMessageOptions {
  mode?: SendMode;
  driverId?: DriverId;
  model?: string | null;
  outputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  onEvent?: (event: DriverEvent) => void;
}

export interface AgentCliClientConfig {
  dbPath?: string;
  worktreeRoot?: string;
  scratchDir?: string;
  defaultDriverId?: DriverId;
  defaultPermissionProfile?: PermissionProfile;
  defaultTransport?: TransportMode;
  defaultTimeoutMs?: number;
  cliPathOverrides?: Record<string, string>;
  driverEnvOverrides?: Record<string, Record<string, string>>;
  registry?: AgentDriverRegistry;
  env?: Record<string, string | undefined>;
}

interface InternalQueuedEntry extends QueuedTurnItem {
  onEvent?: (event: DriverEvent) => void;
  resolveHandle: (snapshot: TurnJobSnapshot) => void;
  jobId: string;
}

const MAX_HANDOFF_TURNS = 10;
const MAX_HANDOFF_ENTRY_CHARS = 1_200;

function readGitStatusShort(dirPath: string | null): string {
  if (!dirPath || !existsSync(dirPath)) return "";
  try {
    return execFileSync("git", ["-C", dirPath, "status", "--short"], {
      encoding: "utf8",
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\r?\n/)
      .slice(0, 20)
      .join("\n");
  } catch {
    return "";
  }
}

/**
 * Standalone, zero-Tenon-dependency Agent CLI SDK client.
 *
 * Features:
 * - Unified multi-CLI orchestration: 6 hand-written drivers (`dsh`, `claude`, `codex`,
 *   `opencode`, `agy`, `gemini`) plus every spec-declared vendor in `specs/drivers.json`
 *   (codebuddy, zcode, copilot, cursor, qwen, kimi, iflow) and any custom driver
 * - Decoupled logical sessions vs per-driver native resume IDs
 * - Canonical transcript + automatic cross-agent handoff bridge (`switchDriver`) while keeping the same git worktree
 * - Multi-turn message delivery modes (`queue` | `steer` | `restart`) + `forkSession`
 * - True POSIX process-group cancellation (`kill(-pid)`) & structured JSON Schema fallback
 */
export class AgentCliClient {
  readonly registry: AgentDriverRegistry;
  private readonly db: DatabaseSync;
  private readonly worktreeRoot?: string;
  private readonly scratchDir: string;
  private readonly defaultPermissionProfile: PermissionProfile;
  private defaultTransport: TransportMode;
  private readonly defaultTimeoutMs: number;
  private readonly cliPathOverrides: Map<string, string>;
  private readonly driverEnvOverrides: Map<string, Record<string, string>>;
  private readonly env: Record<string, string | undefined>;
  private readonly authManager = new AuthSessionManager();

  private readonly jobs = new Map<string, TurnJobSnapshot>();
  private readonly activeRuns = new Map<string, { jobId: string; run: SpawnedDriverRun | null }>();
  private readonly sessionQueues = new Map<string, InternalQueuedEntry[]>();
  private readonly resolvedPathCache = new Map<string, string | null>();
  private closed = false;

  constructor(config: AgentCliClientConfig = {}) {
    this.registry = config.registry ?? new AgentDriverRegistry();
    this.worktreeRoot = config.worktreeRoot;
    this.scratchDir = config.scratchDir ?? join(tmpdir(), "agent-cli-sdk-scratch");
    mkdirSync(this.scratchDir, { recursive: true });
    this.defaultPermissionProfile = config.defaultPermissionProfile ?? "workspace-write";
    this.defaultTransport = config.defaultTransport ?? "auto";
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 600_000;
    this.env = config.env ?? process.env;
    this.cliPathOverrides = new Map();
    for (const [k, v] of Object.entries(config.cliPathOverrides ?? {})) {
      if (v && v.trim()) this.cliPathOverrides.set(k.trim().toLowerCase(), v.trim());
    }
    this.driverEnvOverrides = new Map();
    for (const [k, envObj] of Object.entries(config.driverEnvOverrides ?? {})) {
      if (envObj && typeof envObj === "object") {
        this.driverEnvOverrides.set(k.trim().toLowerCase(), { ...envObj });
      }
    }

    const dbPath = config.dbPath ?? ":memory:";
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sdk_sessions (
        session_id TEXT PRIMARY KEY,
        driver_id TEXT NOT NULL,
        project_path TEXT,
        model TEXT,
        title TEXT,
        permission_profile TEXT NOT NULL,
        transport TEXT NOT NULL DEFAULT 'auto',
        isolation_mode TEXT NOT NULL,
        base_ref TEXT,
        branch TEXT,
        worktree_path TEXT,
        git_common_dir TEXT,
        extra_args_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sdk_provider_sessions (
        session_id TEXT NOT NULL,
        driver_id TEXT NOT NULL,
        provider_session_id TEXT NOT NULL,
        synced_through_turn INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, driver_id)
      );

      CREATE TABLE IF NOT EXISTS sdk_transcript (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        role TEXT NOT NULL,
        driver_id TEXT NOT NULL,
        model TEXT,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sdk_transcript_sess ON sdk_transcript (session_id, turn_index, id);
    `);

    // Backfill `transport` column for databases created before ACP support
    const cols = this.db.prepare(`PRAGMA table_info(sdk_sessions)`).all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === "transport")) {
      this.db.exec(`ALTER TABLE sdk_sessions ADD COLUMN transport TEXT NOT NULL DEFAULT 'auto'`);
    }
  }

  setDefaultTransport(mode: TransportMode): void {
    this.defaultTransport = mode;
  }

  setCliPathOverride(driverId: DriverId, cliPath: string | null): void {
    const key = driverId.trim().toLowerCase();
    if (cliPath && cliPath.trim()) {
      this.cliPathOverrides.set(key, cliPath.trim());
      this.resolvedPathCache.set(key, cliPath.trim());
    } else {
      this.cliPathOverrides.delete(key);
      this.resolvedPathCache.delete(key);
    }
  }

  setDriverEnvOverrides(driverId: DriverId, overrides: Record<string, string>): void {
    const key = driverId.trim().toLowerCase();
    const cleaned: Record<string, string> = {};
    for (const [ek, ev] of Object.entries(overrides)) {
      const k = ek.trim();
      const v = typeof ev === "string" ? ev.trim() : "";
      if (k && v) cleaned[k] = v;
    }
    this.driverEnvOverrides.set(key, cleaned);
  }

  private buildDriverEnv(driverId: DriverId): Record<string, string | undefined> {
    const key = driverId.trim().toLowerCase();
    const customEnv = this.driverEnvOverrides.get(key) ?? {};
    const pathOverride = this.cliPathOverrides.get(key);
    return {
      ...this.env,
      ...customEnv,
      ...(pathOverride ? { [`TENON_${driverId.toUpperCase()}_CLI`]: pathOverride } : {}),
    };
  }

  async discoverDrivers(driverIds?: DriverId[]): Promise<DriverAvailability[]> {
    const drivers = driverIds?.length
      ? driverIds.map((id) => this.registry.get(id)).filter((d): d is AgentCliDriver => Boolean(d))
      : this.registry.list();
    return Promise.all(
      drivers.map(async (driver) => {
        const envForDetect = this.buildDriverEnv(driver.id);
        const avail = await driver.detect(envForDetect);
        this.resolvedPathCache.set(driver.id.toLowerCase(), avail.cliPath);
        const builtinAuth = getBuiltinAuthMethods(driver.id);
        return {
          ...avail,
          authMethods: avail.authMethods?.length
            ? avail.authMethods
            : driver.authMethods?.length
              ? driver.authMethods
              : builtinAuth.authMethods,
          supportsLogout: avail.supportsLogout ?? driver.supportsLogout ?? builtinAuth.supportsLogout,
        };
      }),
    );
  }

  async probeDriver(driverId: DriverId): Promise<DriverAvailability> {
    const [avail] = await this.discoverDrivers([driverId]);
    if (!avail) throw new Error(`Unknown driverId: ${driverId}`);
    return avail;
  }

  async startLogin(
    driverId: DriverId,
    options: StartLoginOptions = {},
    onPersistEnvVar?: (driverId: DriverId, envVarName: string, value: string) => void,
  ): Promise<AuthLoginSession> {
    const driver = this.registry.get(driverId);
    if (!driver) throw new Error(`Unknown driverId: ${driverId}`);
    const cliPath = await this.resolveCliPath(driver);
    const driverEnv = this.buildDriverEnv(driver.id);
    return this.authManager.startLogin({
      driver,
      cliPath,
      options,
      env: driverEnv,
      onPersistEnvVar: (dId, envName, val) => {
        const key = dId.toLowerCase();
        const cur = { ...(this.driverEnvOverrides.get(key) ?? {}), [envName]: val };
        this.driverEnvOverrides.set(key, cur);
        onPersistEnvVar?.(dId, envName, val);
      },
    });
  }

  getLoginSession(loginId: string): AuthLoginSession | null {
    return this.authManager.get(loginId);
  }

  cancelLogin(loginId: string): boolean {
    return this.authManager.cancel(loginId);
  }

  async logoutDriver(driverId: DriverId): Promise<LogoutResult> {
    const driver = this.registry.get(driverId);
    if (!driver) throw new Error(`Unknown driverId: ${driverId}`);
    const cliPath = await this.resolveCliPath(driver);
    return this.authManager.logout(driver, cliPath, this.buildDriverEnv(driver.id));
  }

  openSession(options: OpenSessionOptions): AgentSessionRecord {
    const driver = this.registry.get(options.driverId);
    if (!driver) {
      throw new Error(`Unknown driverId: ${options.driverId}`);
    }
    const projectPath = options.projectPath?.trim() ? resolve(options.projectPath.trim()) : null;
    const isolationMode = projectPath && options.isolation?.mode === "worktree" ? "worktree" : "none";
    const permissionProfile = options.permissionProfile ?? this.defaultPermissionProfile;

    let worktreePath: string | null = null;
    let branch: string | null = options.isolation?.branch?.trim() || null;
    let baseRef: string | null = options.isolation?.baseRef?.trim() || null;
    let gitCommonDir: string | null = null;

    if (isolationMode === "worktree" && projectPath && isGitRepository(projectPath)) {
      const prepared = createIsolatedWorktree({
        repoPath: projectPath,
        baseRef: baseRef ?? undefined,
        branch: branch ?? undefined,
        worktreeRoot: this.worktreeRoot,
      });
      worktreePath = prepared.worktreePath;
      branch = prepared.branch;
      baseRef = prepared.baseRef;
      gitCommonDir = prepared.gitCommonDir;
    } else if (projectPath && isGitRepository(projectPath)) {
      gitCommonDir = resolveGitCommonDir(projectPath);
    }

    const now = Date.now();
    const sessionId = `clisess_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const extraArgs = options.extraArgs ?? [];
    const transport: TransportMode = options.transport ?? this.defaultTransport;

    this.db
      .prepare(
        `INSERT INTO sdk_sessions
         (session_id, driver_id, project_path, model, title, permission_profile, transport, isolation_mode,
          base_ref, branch, worktree_path, git_common_dir, extra_args_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        driver.id,
        projectPath,
        options.model?.trim() || null,
        options.title?.trim() || null,
        permissionProfile,
        transport,
        isolationMode,
        baseRef,
        branch,
        worktreePath,
        gitCommonDir,
        JSON.stringify(extraArgs),
        now,
        now,
      );

    return this.getSession(sessionId)!;
  }

  getSession(sessionId: string): AgentSessionRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM sdk_sessions WHERE session_id = ?`)
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const driverId = String(row.driver_id);
    const providerRow = this.getProviderSession(sessionId, driverId);
    const rawTransport = String(row.transport ?? "auto");
    const transport: TransportMode =
      rawTransport === "acp" || rawTransport === "cli" || rawTransport === "auto" ? rawTransport : "auto";
    return {
      sessionId: String(row.session_id),
      driverId,
      projectPath: typeof row.project_path === "string" && row.project_path ? row.project_path : null,
      model: typeof row.model === "string" && row.model ? row.model : null,
      title: typeof row.title === "string" && row.title ? row.title : null,
      permissionProfile: String(row.permission_profile) as PermissionProfile,
      transport,
      isolationMode: row.isolation_mode === "worktree" ? "worktree" : "none",
      baseRef: typeof row.base_ref === "string" && row.base_ref ? row.base_ref : null,
      branch: typeof row.branch === "string" && row.branch ? row.branch : null,
      worktreePath: typeof row.worktree_path === "string" && row.worktree_path ? row.worktree_path : null,
      cliSessionId: providerRow?.providerSessionId ?? null,
      extraArgs: JSON.parse(String(row.extra_args_json || "[]")) as string[],
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * Switches a live logical session to another driver/model while preserving the exact
   * same workspace/worktree and automatically bridging unsynced Canonical Transcript history
   * on the next turn.
   */
  switchDriver(
    sessionId: string,
    target: { driverId: DriverId; model?: string | null; permissionProfile?: PermissionProfile },
  ): AgentSessionRecord {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Unknown sessionId: ${sessionId}`);
    const driver = this.registry.get(target.driverId);
    if (!driver) throw new Error(`Unknown driverId: ${target.driverId}`);

    const driverChanged = driver.id !== session.driverId;
    const nextModel =
      target.model !== undefined
        ? target.model?.trim() || null
        : driverChanged
          ? null
          : session.model;
    const nextPerm = target.permissionProfile ?? session.permissionProfile;
    this.db
      .prepare(
        `UPDATE sdk_sessions
         SET driver_id = ?, model = ?, permission_profile = ?, updated_at = ?
         WHERE session_id = ?`,
      )
      .run(driver.id, nextModel, nextPerm, Date.now(), sessionId);

    return this.getSession(sessionId)!;
  }

  /**
   * Forks an existing logical session into a new session with a full copy of its
   * Canonical Transcript (so you can branch off with the same or a different agent).
   */
  forkSession(
    sourceSessionId: string,
    overrides: Partial<Pick<OpenSessionOptions, "driverId" | "model" | "title" | "isolation">> = {},
  ): AgentSessionRecord {
    const source = this.getSession(sourceSessionId);
    if (!source) throw new Error(`Unknown sessionId: ${sourceSessionId}`);
    const forked = this.openSession({
      driverId: overrides.driverId ?? source.driverId,
      projectPath: source.projectPath,
      model: overrides.model !== undefined ? overrides.model : source.model,
      title: overrides.title ?? (source.title ? `${source.title} (fork)` : "Forked session"),
      permissionProfile: source.permissionProfile,
      isolation: overrides.isolation ?? {
        mode: source.isolationMode,
        baseRef: source.branch ?? source.baseRef ?? undefined,
      },
      extraArgs: source.extraArgs,
    });
    const history = this.getTranscript(sourceSessionId);
    const insert = this.db.prepare(
      `INSERT INTO sdk_transcript (session_id, turn_index, role, driver_id, model, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of history) {
      insert.run(forked.sessionId, item.turnIndex, item.role, item.driverId, item.model, item.text, item.createdAt);
    }
    return forked;
  }

  getTranscript(sessionId: string): TranscriptEntry[] {
    const rows = this.db
      .prepare(
        `SELECT turn_index, role, driver_id, model, text, created_at
         FROM sdk_transcript
         WHERE session_id = ?
         ORDER BY turn_index ASC, id ASC`,
      )
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      turnIndex: Number(r.turn_index),
      role: r.role === "assistant" ? "assistant" : "user",
      driverId: String(r.driver_id),
      model: typeof r.model === "string" && r.model ? r.model : null,
      text: String(r.text ?? ""),
      createdAt: Number(r.created_at),
    }));
  }

  getQueue(sessionId: string): QueuedTurnItem[] {
    return (this.sessionQueues.get(sessionId) ?? []).map((q) => ({
      queueId: q.queueId,
      sessionId: q.sessionId,
      prompt: q.prompt,
      driverId: q.driverId,
      model: q.model,
      outputSchema: q.outputSchema,
      timeoutMs: q.timeoutMs,
      enqueuedAt: q.enqueuedAt,
    }));
  }

  cancelQueueItem(sessionId: string, queueId: string): boolean {
    const queue = this.sessionQueues.get(sessionId);
    if (!queue) return false;
    const idx = queue.findIndex((x) => x.queueId === queueId);
    if (idx < 0) return false;
    const [removed] = queue.splice(idx, 1);
    const job = this.jobs.get(removed.jobId);
    if (job) {
      job.status = "cancelled";
      job.finishedAt = Date.now();
      removed.resolveHandle({ ...job });
    }
    return true;
  }

  /**
   * High-level continuous conversation entry point supporting `queue`, `steer`, and `restart`,
   * plus inline driver/model switching!
   */
  sendMessage(sessionId: string, prompt: string, options: SendMessageOptions = {}): RunningTurnHandle {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Unknown sessionId: ${sessionId}`);
    if (!prompt.trim()) throw new Error("Prompt must be non-empty");

    const mode: SendMode = options.mode ?? "queue";
    const active = this.activeRuns.get(sessionId);

    if (active && (mode === "steer" || mode === "restart")) {
      this.cancelJob(active.jobId);
    }

    if (options.driverId || options.model !== undefined) {
      this.switchDriver(sessionId, {
        driverId: options.driverId ?? session.driverId,
        model: options.model,
      });
    }

    const updatedSession = this.getSession(sessionId)!;
    const jobId = `clijob_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const snapshot: TurnJobSnapshot = {
      jobId,
      sessionId,
      driverId: updatedSession.driverId,
      status: "running",
      text: null,
      structuredOutput: null,
      progress: active && mode === "queue" ? "Queued behind active turn" : "Starting turn",
      lastTool: null,
      cliSessionId: updatedSession.cliSessionId,
      worktreePath: updatedSession.worktreePath,
      branch: updatedSession.branch,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.jobs.set(jobId, snapshot);

    if (active && mode === "queue") {
      const queueId = `q_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
      let resolveHandle!: (s: TurnJobSnapshot) => void;
      const promise = new Promise<TurnJobSnapshot>((r) => {
        resolveHandle = r;
      });
      const list = this.sessionQueues.get(sessionId) ?? [];
      list.push({
        queueId,
        jobId,
        sessionId,
        prompt,
        driverId: updatedSession.driverId,
        model: updatedSession.model,
        outputSchema: options.outputSchema,
        timeoutMs: options.timeoutMs,
        enqueuedAt: Date.now(),
        onEvent: options.onEvent,
        resolveHandle,
      });
      this.sessionQueues.set(sessionId, list);
      return {
        jobId,
        sessionId,
        cancel: () => this.cancelJob(jobId),
        promise,
      };
    }

    // Synchronously claim the active slot before any await so back-to-back sendMessage() calls queue deterministically.
    this.activeRuns.set(sessionId, { jobId, run: null });
    const promise = this.executeJobNow({
      jobId,
      sessionId,
      prompt,
      outputSchema: options.outputSchema,
      timeoutMs: options.timeoutMs,
      onEvent: options.onEvent,
    });

    return {
      jobId,
      sessionId,
      cancel: () => this.cancelJob(jobId),
      promise,
    };
  }

  startTurn(options: StartTurnOptions): RunningTurnHandle {
    return this.sendMessage(options.sessionId, options.prompt, {
      mode: "queue",
      outputSchema: options.outputSchema,
      timeoutMs: options.timeoutMs,
      onEvent: options.onEvent,
    });
  }

  async runTurn(options: StartTurnOptions): Promise<TurnJobSnapshot> {
    return this.startTurn(options).promise;
  }

  getJob(jobId: string): TurnJobSnapshot | null {
    const job = this.jobs.get(jobId);
    return job ? { ...job } : null;
  }

  cancelJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;

    // 1. Check if queued
    const queue = this.sessionQueues.get(job.sessionId);
    if (queue) {
      const idx = queue.findIndex((q) => q.jobId === jobId);
      if (idx >= 0) {
        const [removed] = queue.splice(idx, 1);
        job.status = "cancelled";
        job.finishedAt = Date.now();
        removed.resolveHandle({ ...job });
        return true;
      }
    }

    // 2. Check if active process
    const active = this.activeRuns.get(job.sessionId);
    if (active && active.jobId === jobId) {
      job.status = "cancelled";
      job.finishedAt = Date.now();
      active.run?.cancel();
      this.activeRuns.delete(job.sessionId);
      return true;
    }
    return false;
  }

  close(): void {
    this.closed = true;
    this.authManager.cancelAll();
    for (const active of this.activeRuns.values()) {
      active.run?.cancel();
    }
    this.activeRuns.clear();
    for (const queue of this.sessionQueues.values()) {
      for (const item of queue) {
        const job = this.jobs.get(item.jobId);
        if (job) {
          job.status = "cancelled";
          job.finishedAt = Date.now();
          item.resolveHandle({ ...job });
        }
      }
    }
    this.sessionQueues.clear();
    this.db.close();
  }

  private async executeJobNow(params: {
    jobId: string;
    sessionId: string;
    prompt: string;
    outputSchema?: Record<string, unknown>;
    timeoutMs?: number;
    onEvent?: (event: DriverEvent) => void;
  }): Promise<TurnJobSnapshot> {
    const job = this.jobs.get(params.jobId)!;
    const session = this.getSession(params.sessionId);
    if (!session) {
      job.status = "failed";
      job.error = `Unknown sessionId: ${params.sessionId}`;
      job.finishedAt = Date.now();
      return { ...job };
    }
    const driver = this.registry.get(session.driverId);
    if (!driver) {
      job.status = "failed";
      job.error = `Unknown driverId: ${session.driverId}`;
      job.finishedAt = Date.now();
      return { ...job };
    }

    const cliPath = await this.resolveCliPath(driver);
    if (this.closed || job.status === "cancelled") {
      if (this.activeRuns.get(params.sessionId)?.jobId === params.jobId) {
        this.activeRuns.delete(params.sessionId);
      }
      job.status = "cancelled";
      job.finishedAt = Date.now();
      this.drainNextQueued(params.sessionId);
      return { ...job };
    }
    if (!cliPath) {
      if (this.activeRuns.get(params.sessionId)?.jobId === params.jobId) {
        this.activeRuns.delete(params.sessionId);
      }
      job.status = "failed";
      job.error = `${driver.displayName} CLI ("${driver.id}") not found on this machine`;
      job.finishedAt = Date.now();
      this.drainNextQueued(params.sessionId);
      return { ...job };
    }

    const cwd = session.worktreePath ?? session.projectPath ?? this.scratchDir;
    const gitCommonDir = this.getSessionGitCommonDir(params.sessionId);
    const providerRec = this.getProviderSession(params.sessionId, driver.id);
    const history = this.getTranscript(params.sessionId);
    const latestTurnIdx = history.reduce((m, e) => Math.max(m, e.turnIndex), 0);
    const nextTurnIdx = latestTurnIdx + 1;

    // Cross-agent or fork handoff bridge: inject any transcript turns this driver hasn't seen yet!
    const effectiveUserPrompt = this.buildPromptWithHandoff({
      prompt: params.prompt,
      history,
      syncedThroughTurn: providerRec?.syncedThroughTurn ?? 0,
      cwd,
      branch: session.branch,
      hasNativeSession: Boolean(providerRec?.providerSessionId),
    });

    const transport = session.transport ?? this.defaultTransport;
    const canUseAcp = Boolean(driver.supportsAcp && driver.buildAcpCommand);
    if (transport === "acp" && !canUseAcp) {
      if (this.activeRuns.get(params.sessionId)?.jobId === params.jobId) {
        this.activeRuns.delete(params.sessionId);
      }
      job.status = "failed";
      job.error = `${driver.displayName} ("${driver.id}") does not support ACP transport`;
      job.finishedAt = Date.now();
      this.drainNextQueued(params.sessionId);
      return { ...job };
    }

    const useAcp =
      transport === "acp"
        ? true
        : transport === "auto"
          ? canUseAcp && !(params.outputSchema && driver.supportsNativeSchema)
          : false;

    const handleDriverEvent = (ev: DriverEvent) => {
      if (ev.type === "session" && ev.sessionId) {
        job.cliSessionId = ev.sessionId;
        this.saveProviderSession(params.sessionId, driver.id, ev.sessionId, providerRec?.syncedThroughTurn ?? 0);
      } else if (ev.type === "tool_call") {
        job.lastTool = ev.tool;
        job.progress = ev.inputSummary ? `${ev.tool}: ${ev.inputSummary}` : `Running ${ev.tool}`;
      } else if (ev.type === "status") {
        job.progress = ev.message;
      }
      params.onEvent?.(ev);
    };

    const driverEnv = this.buildDriverEnv(driver.id);

    let run: SpawnedDriverRun;
    if (useAcp && driver.buildAcpCommand) {
      const acpBuilt = driver.buildAcpCommand({
        cliPath,
        cwd,
        permissionProfile: session.permissionProfile,
        gitCommonDir,
        extraArgs: session.extraArgs,
        env: driverEnv,
      });
      const promptForAcp = params.outputSchema
        ? appendSchemaPromptInstruction(effectiveUserPrompt, params.outputSchema)
        : effectiveUserPrompt;
      run = spawnAcpTurn({
        built: acpBuilt,
        provider: driver.id,
        cwd,
        prompt: promptForAcp,
        model: session.model,
        cliSessionId: providerRec?.providerSessionId ?? null,
        permissionProfile: session.permissionProfile,
        env: driverEnv,
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
        onEvent: handleDriverEvent,
      });
    } else {
      const builtInitial = driver.buildCommand({
        cliPath,
        prompt: effectiveUserPrompt,
        cwd,
        model: session.model,
        cliSessionId: providerRec?.providerSessionId ?? null,
        permissionProfile: session.permissionProfile,
        outputSchema: params.outputSchema,
        gitCommonDir,
        extraArgs: session.extraArgs,
        env: driverEnv,
      });

      const built =
        params.outputSchema && !builtInitial.nativeSchemaHandled
          ? driver.buildCommand({
              cliPath,
              prompt: appendSchemaPromptInstruction(effectiveUserPrompt, params.outputSchema),
              cwd,
              model: session.model,
              cliSessionId: providerRec?.providerSessionId ?? null,
              permissionProfile: session.permissionProfile,
              outputSchema: undefined,
              gitCommonDir,
              extraArgs: session.extraArgs,
              env: driverEnv,
            })
          : builtInitial;

      run = spawnDriverCommand({
        built,
        cwd,
        env: driverEnv,
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
        parseLine: (line) => driver.parseLine(line),
        onEvent: handleDriverEvent,
      });
    }

    this.activeRuns.set(params.sessionId, { jobId: params.jobId, run });
    const res = await run.promise;
    if (this.activeRuns.get(params.sessionId)?.jobId === params.jobId) {
      this.activeRuns.delete(params.sessionId);
    }

    if (this.closed) {
      job.status = "cancelled";
      job.finishedAt = Date.now();
      return { ...job };
    }

    if (job.status === "cancelled" || res.cancelled) {
      if (res.cliSessionId) {
        this.saveProviderSession(params.sessionId, driver.id, res.cliSessionId, providerRec?.syncedThroughTurn ?? 0);
      }
      job.status = "cancelled";
      job.finishedAt = Date.now();
      this.drainNextQueued(params.sessionId);
      return { ...job };
    }

    const effectiveProviderSid = res.cliSessionId ?? providerRec?.providerSessionId ?? null;
    job.cliSessionId = effectiveProviderSid;
    job.lastTool = res.lastTool ?? job.lastTool;
    job.progress = res.lastProgress ?? job.progress;

    if (res.timedOut) {
      job.status = "failed";
      job.error = `Turn timed out after ${params.timeoutMs ?? this.defaultTimeoutMs}ms`;
      job.finishedAt = Date.now();
      this.drainNextQueued(params.sessionId);
      return { ...job };
    }

    if (res.exitCode !== 0 || (res.lastError && !res.finalText)) {
      job.status = "failed";
      job.error = res.lastError || res.stderrTail || `${driver.displayName} exited with code ${res.exitCode}`;
      job.finishedAt = Date.now();
      this.drainNextQueued(params.sessionId);
      return { ...job };
    }

    let finalText = res.finalText;
    let structuredOutput: unknown = null;

    if (params.outputSchema) {
      structuredOutput = extractJsonFromText(finalText);
      const errs = structuredOutput !== null ? validateAgainstSchema(structuredOutput, params.outputSchema) : ["No valid JSON found"];
      if (errs.length > 0 && effectiveProviderSid && driver.supportsResume) {
        // Automatic 1-shot schema repair turn reusing the active provider session
        const repairPrompt = [
          `Your previous response did not match the required JSON Schema (${errs.join("; ")}).`,
          "Return ONLY a single valid JSON object matching this schema with no extra text:",
          JSON.stringify(params.outputSchema),
        ].join("\n");
        const repairRun =
          useAcp && driver.buildAcpCommand
            ? spawnAcpTurn({
                built: driver.buildAcpCommand({
                  cliPath,
                  cwd,
                  permissionProfile: "read-only",
                  gitCommonDir,
                  env: driverEnv,
                }),
                provider: driver.id,
                cwd,
                prompt: repairPrompt,
                model: session.model,
                cliSessionId: effectiveProviderSid,
                permissionProfile: "read-only",
                env: driverEnv,
                timeoutMs: Math.min(60_000, params.timeoutMs ?? this.defaultTimeoutMs),
              })
            : spawnDriverCommand({
                built: driver.buildCommand({
                  cliPath,
                  prompt: repairPrompt,
                  cwd,
                  model: session.model,
                  cliSessionId: effectiveProviderSid,
                  permissionProfile: "read-only",
                  outputSchema: driver.supportsNativeSchema ? params.outputSchema : undefined,
                  gitCommonDir,
                  env: driverEnv,
                }),
                cwd,
                env: driverEnv,
                timeoutMs: Math.min(60_000, params.timeoutMs ?? this.defaultTimeoutMs),
                parseLine: (line) => driver.parseLine(line),
              });
        const repairRes = await repairRun.promise;
        if (repairRes.exitCode === 0 && repairRes.finalText) {
          const repaired = extractJsonFromText(repairRes.finalText);
          if (repaired !== null && validateAgainstSchema(repaired, params.outputSchema).length === 0) {
            structuredOutput = repaired;
            finalText = repairRes.finalText;
          }
        }
      }
    }

    // Persist canonical transcript & mark this driver synced through nextTurnIdx
    this.appendTranscript(params.sessionId, nextTurnIdx, "user", driver.id, session.model, params.prompt);
    this.appendTranscript(params.sessionId, nextTurnIdx, "assistant", driver.id, session.model, finalText);
    if (effectiveProviderSid) {
      this.saveProviderSession(params.sessionId, driver.id, effectiveProviderSid, nextTurnIdx);
    }

    job.status = "done";
    job.text = finalText;
    job.structuredOutput = structuredOutput;
    job.progress = "Completed";
    job.finishedAt = Date.now();

    this.drainNextQueued(params.sessionId);
    return { ...job };
  }

  private drainNextQueued(sessionId: string): void {
    if (this.closed || this.activeRuns.has(sessionId)) return;
    const queue = this.sessionQueues.get(sessionId);
    if (!queue || queue.length === 0) return;
    const next = queue.shift()!;
    if (next.driverId || next.model !== undefined) {
      const cur = this.getSession(sessionId);
      if (cur) {
        this.switchDriver(sessionId, {
          driverId: next.driverId ?? cur.driverId,
          model: next.model,
        });
      }
    }
    this.activeRuns.set(sessionId, { jobId: next.jobId, run: null });
    void this.executeJobNow({
      jobId: next.jobId,
      sessionId,
      prompt: next.prompt,
      outputSchema: next.outputSchema,
      timeoutMs: next.timeoutMs,
      onEvent: next.onEvent,
    }).then((snap) => next.resolveHandle(snap));
  }

  private buildPromptWithHandoff(params: {
    prompt: string;
    history: TranscriptEntry[];
    syncedThroughTurn: number;
    cwd: string;
    branch: string | null;
    hasNativeSession: boolean;
  }): string {
    const unsynced = params.history.filter((e) => e.turnIndex > params.syncedThroughTurn);
    if (unsynced.length === 0) return params.prompt;

    const recent = unsynced.slice(-MAX_HANDOFF_TURNS * 2);
    const lines = recent.map((e) => {
      const speaker = e.role === "user" ? "User" : `Assistant (${e.driverId}${e.model ? `/${e.model}` : ""})`;
      const clipped =
        e.text.length > MAX_HANDOFF_ENTRY_CHARS
          ? `${e.text.slice(0, MAX_HANDOFF_ENTRY_CHARS)}…(truncated)`
          : e.text;
      return `[Turn ${e.turnIndex} · ${speaker}]: ${clipped}`;
    });
    const gitStatus = readGitStatusShort(params.cwd);
    const sections = [
      "<conversation_handoff>",
      params.hasNativeSession
        ? "Incremental context from other agent(s) since your last turn in this shared workspace:"
        : "Prior conversation history from this logical session (you are taking over seamlessly in the same workspace):",
      lines.join("\n"),
      params.branch ? `Active git branch: ${params.branch}` : "",
      gitStatus ? `Current workspace git status:\n${gitStatus}` : "",
      "</conversation_handoff>",
      "",
      params.prompt,
    ].filter(Boolean);
    return sections.join("\n");
  }

  private async resolveCliPath(driver: AgentCliDriver): Promise<string | null> {
    const key = driver.id.toLowerCase();
    const override = this.cliPathOverrides.get(key);
    if (override) return override;
    if (this.resolvedPathCache.has(key)) {
      return this.resolvedPathCache.get(key) ?? null;
    }
    const avail = await driver.detect(this.env);
    this.resolvedPathCache.set(key, avail.cliPath);
    return avail.cliPath;
  }

  private getSessionGitCommonDir(sessionId: string): string | null {
    const row = this.db
      .prepare(`SELECT git_common_dir FROM sdk_sessions WHERE session_id = ?`)
      .get(sessionId) as { git_common_dir?: string | null } | undefined;
    return typeof row?.git_common_dir === "string" && row.git_common_dir ? row.git_common_dir : null;
  }

  private getProviderSession(
    sessionId: string,
    driverId: string,
  ): { providerSessionId: string; syncedThroughTurn: number } | null {
    const row = this.db
      .prepare(
        `SELECT provider_session_id, synced_through_turn
         FROM sdk_provider_sessions
         WHERE session_id = ? AND driver_id = ?`,
      )
      .get(sessionId, driverId) as { provider_session_id?: string; synced_through_turn?: number } | undefined;
    if (!row?.provider_session_id) return null;
    return {
      providerSessionId: row.provider_session_id,
      syncedThroughTurn: Number(row.synced_through_turn ?? 0),
    };
  }

  private saveProviderSession(
    sessionId: string,
    driverId: string,
    providerSessionId: string,
    syncedThroughTurn: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO sdk_provider_sessions (session_id, driver_id, provider_session_id, synced_through_turn, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id, driver_id) DO UPDATE SET
           provider_session_id = excluded.provider_session_id,
           synced_through_turn = MAX(sdk_provider_sessions.synced_through_turn, excluded.synced_through_turn),
           updated_at = excluded.updated_at`,
      )
      .run(sessionId, driverId, providerSessionId, syncedThroughTurn, Date.now());
  }

  private appendTranscript(
    sessionId: string,
    turnIndex: number,
    role: "user" | "assistant",
    driverId: string,
    model: string | null,
    text: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO sdk_transcript (session_id, turn_index, role, driver_id, model, text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(sessionId, turnIndex, role, driverId, model, text, Date.now());
  }
}

export function createAgentCliClient(config: AgentCliClientConfig = {}): AgentCliClient {
  return new AgentCliClient(config);
}
