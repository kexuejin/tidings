// SPDX-License-Identifier: GPL-3.0-only

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export function resolveT3ScratchProject(explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const envScratch = process.env.T3CODE_SCRATCH_PROJECT?.trim();
  if (envScratch) return envScratch;
  const homeBase = process.env.T3CODE_HOME?.trim() || join(homedir(), ".t3");
  return join(homeBase, "scratch");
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

      const timer = setTimeout(() => {
        child.kill("SIGTERM");
      }, timeoutMs);

      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ exitCode: -1, stdout: "", stderr: e.message });
      });

      child.on("close", (exitCode) => {
        clearTimeout(timer);
        resolve({
          exitCode,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      });
    });
  }
}
