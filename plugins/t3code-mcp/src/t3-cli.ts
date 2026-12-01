// SPDX-License-Identifier: GPL-3.0-only

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function resolveT3Home(explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const envHome = process.env.T3CODE_HOME?.trim();
  if (envHome) return envHome;
  return join(homedir(), ".t3");
}

export function resolveT3ScratchProject(explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const envScratch = process.env.T3CODE_SCRATCH_PROJECT?.trim();
  if (envScratch) return envScratch;
  return join(resolveT3Home(), "scratch");
}

export interface DiscoveredT3Model {
  slug: string;
  name: string;
  favorite: boolean;
}

export interface DiscoveredT3Provider {
  instanceId: string;
  displayName: string;
  driver: string;
  status: string;
  models: DiscoveredT3Model[];
}

export interface LocalT3Catalog {
  defaultSelection: { provider: string; model: string } | null;
  providers: DiscoveredT3Provider[];
}

export interface DiscoveredT3Project {
  id: string;
  title: string;
  path: string;
}

/**
 * Reads active (non-deleted, non-archived) local T3 Code projects from `$T3CODE_HOME/userdata/statev2.sqlite`.
 * Excludes scratch folders and missing paths on disk; returns [] cleanly if statev2.sqlite is absent.
 */
export function discoverLocalT3Projects(t3Home?: string): DiscoveredT3Project[] {
  const home = resolveT3Home(t3Home);
  const dbPath = join(home, "userdata", "statev2.sqlite");
  if (!existsSync(dbPath)) return [];
  const scratchResolved = resolve(resolveT3ScratchProject());
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT project_id, title, workspace_root
         FROM projection_projects
         WHERE deleted_at IS NULL AND archived_at IS NULL
         ORDER BY updated_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    const out: DiscoveredT3Project[] = [];
    const seenPaths = new Set<string>();
    for (const row of rows) {
      const id = typeof row.project_id === "string" ? row.project_id.trim() : "";
      const title = typeof row.title === "string" ? row.title.trim() : "";
      const rawPath = typeof row.workspace_root === "string" ? row.workspace_root.trim() : "";
      if (!id || !rawPath) continue;
      if (title.toLowerCase() === "no project") continue;
      const absPath = resolve(rawPath);
      if (absPath === scratchResolved) continue;
      if (!existsSync(absPath)) continue;
      if (seenPaths.has(absPath)) continue;
      seenPaths.add(absPath);
      out.push({ id, title: title || absPath.split("/").pop() || id, path: absPath });
    }
    return out;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors on read-only inspection.
    }
  }
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Reads the real local T3 Code enabled providers, visible models (respecting hiddenModels),
 * favorites, and defaultModelSelection directly from `$T3CODE_HOME/{userdata,caches}`.
 * Returns an empty catalog if T3 Code userdata/caches are absent (never invents fake models).
 */
export function discoverLocalT3Catalog(t3Home?: string): LocalT3Catalog {
  const home = resolveT3Home(t3Home);
  const settings = readJsonFileSafe(join(home, "userdata", "settings.json"));
  const cachesDir = join(home, "caches");

  const defaultSelObj =
    settings?.defaultModelSelection && typeof settings.defaultModelSelection === "object"
      ? (settings.defaultModelSelection as Record<string, unknown>)
      : null;
  const defaultSelection =
    typeof defaultSelObj?.instanceId === "string" &&
    defaultSelObj.instanceId.trim() &&
    typeof defaultSelObj?.model === "string" &&
    defaultSelObj.model.trim()
      ? { provider: defaultSelObj.instanceId.trim(), model: defaultSelObj.model.trim() }
      : null;

  const favoriteSet = new Set<string>();
  const favoriteOrder = new Map<string, number>();
  if (Array.isArray(settings?.favorites)) {
    settings.favorites.forEach((entry, idx) => {
      if (entry && typeof entry === "object") {
        const rec = entry as Record<string, unknown>;
        const p = typeof rec.provider === "string" ? rec.provider.trim() : "";
        const m = typeof rec.model === "string" ? rec.model.trim() : "";
        if (p && m) {
          const key = `${p}::${m}`;
          favoriteSet.add(key);
          if (!favoriteOrder.has(key)) favoriteOrder.set(key, idx);
        }
      }
    });
  }

  const providerInstances =
    settings?.providerInstances && typeof settings.providerInstances === "object"
      ? (settings.providerInstances as Record<string, Record<string, unknown>>)
      : {};

  const prefsByProvider =
    settings?.providerModelPreferences && typeof settings.providerModelPreferences === "object"
      ? (settings.providerModelPreferences as Record<string, Record<string, unknown>>)
      : {};

  const providers: DiscoveredT3Provider[] = [];
  if (existsSync(cachesDir)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(cachesDir).filter((f) => f.endsWith(".json")).sort();
    } catch {
      entries = [];
    }

    for (const file of entries) {
      const data = readJsonFileSafe(join(cachesDir, file));
      if (!data) continue;
      const instanceId = typeof data.instanceId === "string" ? data.instanceId.trim() : "";
      if (!instanceId || !Array.isArray(data.models)) continue;

      const settingsInst = providerInstances[instanceId];
      const enabledInSettings = typeof settingsInst?.enabled === "boolean" ? settingsInst.enabled : undefined;
      const enabledInCache = typeof data.enabled === "boolean" ? data.enabled : true;
      const isEnabled = enabledInSettings !== undefined ? enabledInSettings : enabledInCache;
      if (!isEnabled) continue;

      const status = typeof data.status === "string" ? data.status : "unknown";
      const installed = typeof data.installed === "boolean" ? data.installed : true;
      if (!installed && status !== "ready") continue;

      const displayName =
        (typeof settingsInst?.displayName === "string" && settingsInst.displayName.trim()) ||
        (typeof data.displayName === "string" && data.displayName.trim()) ||
        instanceId;
      const driver =
        (typeof data.driver === "string" && data.driver.trim()) ||
        (typeof settingsInst?.driver === "string" && settingsInst.driver.trim()) ||
        instanceId;

      const pref = prefsByProvider[instanceId];
      const hidden = new Set<string>(
        Array.isArray(pref?.hiddenModels)
          ? pref.hiddenModels.filter((s): s is string => typeof s === "string")
          : [],
      );
      const customOrder = new Map<string, number>();
      if (Array.isArray(pref?.modelOrder)) {
        pref.modelOrder.forEach((s, idx) => {
          if (typeof s === "string" && !customOrder.has(s)) customOrder.set(s, idx);
        });
      }

      const rawModels: DiscoveredT3Model[] = [];
      const seenSlugs = new Set<string>();
      for (const item of data.models) {
        if (!item || typeof item !== "object") continue;
        const m = item as Record<string, unknown>;
        const slug =
          (typeof m.slug === "string" && m.slug.trim()) ||
          (typeof m.id === "string" && m.id.trim()) ||
          "";
        if (!slug || hidden.has(slug) || seenSlugs.has(slug)) continue;
        seenSlugs.add(slug);
        const name =
          (typeof m.name === "string" && m.name.trim()) ||
          (typeof m.label === "string" && m.label.trim()) ||
          slug;
        const fav = favoriteSet.has(`${instanceId}::${slug}`);
        rawModels.push({ slug, name, favorite: fav });
      }

      rawModels.sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
        const fa = favoriteOrder.get(`${instanceId}::${a.slug}`);
        const fb = favoriteOrder.get(`${instanceId}::${b.slug}`);
        if (fa !== undefined && fb !== undefined && fa !== fb) return fa - fb;
        const oa = customOrder.get(a.slug);
        const ob = customOrder.get(b.slug);
        if (oa !== undefined && ob !== undefined && oa !== ob) return oa - ob;
        return 0;
      });

      providers.push({
        instanceId,
        displayName,
        driver,
        status,
        models: rawModels,
      });
    }
  }

  // Sort default provider first, then providers with favorites, then alphabetically by displayName.
  providers.sort((a, b) => {
    const aDef = defaultSelection?.provider === a.instanceId ? 1 : 0;
    const bDef = defaultSelection?.provider === b.instanceId ? 1 : 0;
    if (aDef !== bDef) return bDef - aDef;
    const aFav = a.models.some((m) => m.favorite) ? 1 : 0;
    const bFav = b.models.some((m) => m.favorite) ? 1 : 0;
    if (aFav !== bFav) return bFav - aFav;
    return a.displayName.localeCompare(b.displayName);
  });

  return { defaultSelection, providers };
}

export interface T3TurnInput {
  project: string;
  scratch?: boolean;
  threadId?: string;
  prompt: string;
  title?: string;
  provider?: string;
  model?: string;
  options?: string[];
  worktree?: string;
  branch?: string;
  outputSchema?: Record<string, unknown>;
}

export interface T3TurnResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  threadId: string | null;
  runId: string | null;
  status: string | null;
  reply: string | null;
  output: unknown;
  error: string | null;
  stderr: string;
}

export interface T3ThreadDetails {
  threadId: string;
  status: string | null;
  link: string | null;
  worktreePath: string | null;
  branch: string | null;
  pendingRequestCount: number;
  providerInstanceId: string | null;
  model: string | null;
}

export interface RunningHandle {
  promise: Promise<T3TurnResult>;
  cancel: () => void;
}

export interface T3CliExecutor {
  probeHealth(projectPath?: string): Promise<{ healthy: boolean; detail: string }>;
  runTurn(input: T3TurnInput): RunningHandle;
  showThread(threadId: string): Promise<T3ThreadDetails | null>;
  ensureProject?(projectPath: string, title?: string): Promise<{ ok: boolean; detail: string }>;
}

export function resolveT3Binary(explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const envBin = process.env.T3_BIN?.trim();
  if (envBin) return envBin;
  const localBin = join(homedir(), ".local", "bin", "t3");
  if (existsSync(localBin)) return localBin;
  return "t3";
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export class RealT3CliExecutor implements T3CliExecutor {
  private readonly bin: string;

  constructor(bin?: string) {
    this.bin = resolveT3Binary(bin);
  }

  async probeHealth(projectPath?: string): Promise<{ healthy: boolean; detail: string }> {
    const targetProject = projectPath || resolveT3ScratchProject();
    const args = ["thread", "list", "--json", "--project", targetProject];
    const res = await this.execSimple(args, 8000);
    if (res.exitCode === 0) {
      return { healthy: true, detail: "t3 server reachable via thread list RPC" };
    }
    // Fallback to plain thread list if the scratch folder hasn't been registered yet.
    const fallback = await this.execSimple(["thread", "list", "--json"], 8000);
    if (fallback.exitCode === 0) {
      return { healthy: true, detail: "t3 server reachable via thread list RPC" };
    }
    const statusRes = await this.execSimple(["status"], 5000);
    if (statusRes.exitCode === 0 && !projectPath) {
      return {
        healthy: false,
        detail: `t3 CLI present but server RPC failed: ${(res.stderr || res.stdout).trim() || "unknown error"}`,
      };
    }
    return {
      healthy: false,
      detail: (res.stderr || res.stdout || "t3 CLI unavailable").trim(),
    };
  }

  runTurn(input: T3TurnInput): RunningHandle {
    let tempDir: string | null = null;
    let schemaPath: string | null = null;

    if (input.scratch && input.project && !existsSync(input.project)) {
      try {
        mkdirSync(input.project, { recursive: true });
      } catch {
        // Best-effort creation of local scratch folder.
      }
    }

    if (input.outputSchema) {
      tempDir = mkdtempSync(join(tmpdir(), "tenon-t3-schema-"));
      schemaPath = join(tempDir, "schema.json");
      writeFileSync(schemaPath, JSON.stringify(input.outputSchema), "utf8");
    }

    const args: string[] = input.threadId
      ? ["thread", "send", input.threadId, "-", "--wait", "--json"]
      : ["thread", "start", input.project, "-", "--wait", "--json"];

    if (!input.threadId) {
      if (input.title) args.push("--title", input.title);
      if (input.provider && input.model) {
        args.push("--provider", input.provider, "--model", input.model);
        for (const opt of input.options ?? []) {
          args.push("--option", opt);
        }
      } else if (input.model) {
        args.push("--model", input.model);
      }
      if (!input.scratch && input.worktree) args.push("--worktree", input.worktree);
      if (!input.scratch && input.branch) args.push("--branch", input.branch);
    }

    if (schemaPath) {
      args.push("--output-schema", schemaPath);
    }

    // Keep stdout and stderr strictly separated so human hints on stderr never corrupt JSON parsing.
    const child: ChildProcess = spawn(this.bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.stdin?.on("error", () => {
      // Ignore EPIPE when the child exits before consuming stdin.
    });
    child.stdin?.write(input.prompt, "utf8");
    child.stdin?.end();

    const cleanup = () => {
      if (tempDir) {
        try {
          rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of temp schema file.
        }
        tempDir = null;
      }
    };

    const promise = new Promise<T3TurnResult>((resolve) => {
      child.on("error", (err) => {
        cleanup();
        resolve({
          exitCode: -1,
          signal: null,
          threadId: input.threadId ?? null,
          runId: null,
          status: "failed",
          reply: null,
          output: null,
          error: `failed to spawn t3 CLI (${this.bin}): ${err.message}`,
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
        });
      });

      child.on("close", (exitCode, signal) => {
        cleanup();
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        const parsed = parseJsonSafe(stdout);

        resolve({
          exitCode,
          signal,
          threadId:
            typeof parsed?.threadId === "string"
              ? parsed.threadId
              : (input.threadId ?? null),
          runId: typeof parsed?.runId === "string" ? parsed.runId : null,
          status: typeof parsed?.status === "string" ? parsed.status : null,
          reply: typeof parsed?.reply === "string" ? parsed.reply : null,
          output: parsed && "output" in parsed ? parsed.output : null,
          error:
            typeof parsed?.error === "string"
              ? parsed.error
              : exitCode !== 0 && exitCode !== 2
                ? stderr.trim() || stdout.trim() || `t3 exited with code ${exitCode ?? signal}`
                : null,
          stderr: stderr.trim(),
        });
      });
    });

    const cancel = () => {
      if (!child.killed && child.exitCode === null) {
        child.kill("SIGTERM");
      }
    };

    return { promise, cancel };
  }

  async ensureProject(projectPath: string, title?: string): Promise<{ ok: boolean; detail: string }> {
    const abs = resolve(projectPath);
    if (!existsSync(abs)) {
      return { ok: false, detail: `directory does not exist: ${abs}` };
    }
    const existing = discoverLocalT3Projects();
    if (existing.some((p) => resolve(p.path) === abs)) {
      return { ok: true, detail: "already registered" };
    }
    const args = ["project", "add"];
    if (title && title.trim()) {
      args.push("--title", title.trim());
    }
    args.push(abs);
    const res = await this.execSimple(args, 10000);
    if (res.exitCode === 0) {
      return { ok: true, detail: res.stdout.trim() || "project registered" };
    }
    const detail = (res.stderr || res.stdout || `t3 project add failed (${res.exitCode})`).trim();
    if (/already|exists/i.test(detail)) {
      return { ok: true, detail };
    }
    return { ok: false, detail };
  }

  async showThread(threadId: string): Promise<T3ThreadDetails | null> {
    const res = await this.execSimple(["thread", "show", threadId, "--messages", "2", "--json"], 10000);
    if (res.exitCode !== 0) return null;
    const parsed = parseJsonSafe(res.stdout);
    const thread =
      parsed?.thread && typeof parsed.thread === "object"
        ? (parsed.thread as Record<string, unknown>)
        : null;
    if (!thread) return null;
    return {
      threadId: typeof thread.threadId === "string" ? thread.threadId : threadId,
      status: typeof thread.status === "string" ? thread.status : null,
      link: typeof thread.link === "string" ? thread.link : null,
      worktreePath: typeof thread.worktreePath === "string" ? thread.worktreePath : null,
      branch: typeof thread.branch === "string" ? thread.branch : null,
      pendingRequestCount:
        typeof thread.pendingRequestCount === "number" ? thread.pendingRequestCount : 0,
      providerInstanceId:
        typeof thread.providerInstanceId === "string" ? thread.providerInstanceId : null,
      model: typeof thread.model === "string" ? thread.model : null,
    };
  }

  private execSimple(
    args: string[],
    timeoutMs: number,
  ): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const child = spawn(this.bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on("data", (c: Buffer) => out.push(c));
      child.stderr.on("data", (c: Buffer) => err.push(c));

      let killTimer: ReturnType<typeof setTimeout> | null = null;
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore if already exited.
          }
        }, 2500);
        killTimer.unref?.();
      }, timeoutMs);
      timer.unref?.();

      const clearTimers = () => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
      };

      child.on("error", (e) => {
        clearTimers();
        resolve({ exitCode: -1, stdout: "", stderr: e.message });
      });

      child.on("close", (exitCode) => {
        clearTimers();
        resolve({
          exitCode,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      });
    });
  }
}
