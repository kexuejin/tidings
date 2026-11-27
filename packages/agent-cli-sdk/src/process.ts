// SPDX-License-Identifier: GPL-3.0-only

import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { delimiter } from "node:path";
import { buildSearchPathDirs } from "./discovery.ts";
import type { BuiltCommand, DriverEvent } from "./types.ts";

export interface ProcessRunResult {
  exitCode: number;
  cancelled: boolean;
  timedOut: boolean;
  stdoutText: string;
  finalText: string;
  stderrTail: string;
  cliSessionId: string | null;
  lastError: string | null;
  lastTool: string | null;
  lastProgress: string | null;
}

export interface SpawnedDriverRun {
  cancel: () => boolean;
  promise: Promise<ProcessRunResult>;
}

const MAX_STDERR_CHARS = 8_000;

function terminateProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    // Negative PID signals the entire detached process group on POSIX (macOS/Linux)
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
  const killTimer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 2_500);
  killTimer.unref();
}

/**
 * Spawns a CLI driver in its own detached process group with true group cancellation,
 * bounded stderr capture, line-by-line NDJSON event streaming, and automatic temp-file cleanup.
 */
export function spawnDriverCommand(params: {
  built: BuiltCommand;
  cwd: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  parseLine: (line: string) => DriverEvent[];
  onEvent?: (event: DriverEvent) => void;
}): SpawnedDriverRun {
  const searchDirs = buildSearchPathDirs(params.env ?? process.env, [".opencode/bin"]);
  const childEnv: NodeJS.ProcessEnv = {
    ...(params.env ?? process.env),
    ...(params.built.envOverrides ?? {}),
    PATH: searchDirs.join(delimiter),
    NO_COLOR: "1",
    CI: "1",
  };

  let cancelled = false;
  let timedOut = false;
  let cliSessionId: string | null = null;
  let lastError: string | null = null;
  let lastTool: string | null = null;
  let lastProgress: string | null = null;
  const deltaChunks: string[] = [];
  let explicitFinalText: string | null = null;
  const plainStdoutLines: string[] = [];
  let stderrBuf = "";
  let lineBuffer = "";

  const child = spawn(params.built.command, params.built.args, {
    cwd: params.cwd,
    env: childEnv,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });

  if (params.built.stdin !== undefined) {
    child.stdin.write(params.built.stdin, "utf8");
  }
  child.stdin.end();

  const handleParsedLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    const events = params.parseLine(line);
    if (events.length === 0) {
      if (!line.startsWith("{")) {
        plainStdoutLines.push(line);
      }
      return;
    }
    for (const ev of events) {
      params.onEvent?.(ev);
      switch (ev.type) {
        case "session":
          if (ev.sessionId) cliSessionId = ev.sessionId;
          break;
        case "text":
          if (ev.final) {
            explicitFinalText = ev.text;
          } else if (ev.text) {
            deltaChunks.push(ev.text);
          }
          break;
        case "tool_call":
          lastTool = ev.tool;
          lastProgress = ev.inputSummary ? `${ev.tool}: ${ev.inputSummary}` : `Running ${ev.tool}`;
          break;
        case "status":
          if (ev.message) lastProgress = ev.message;
          break;
        case "error":
          if (ev.message) lastError = ev.message;
          break;
        default:
          break;
      }
    }
  };

  child.stdout.on("data", (chunk: Buffer) => {
    lineBuffer += chunk.toString("utf8");
    let nl = lineBuffer.indexOf("\n");
    while (nl >= 0) {
      const line = lineBuffer.slice(0, nl);
      lineBuffer = lineBuffer.slice(nl + 1);
      handleParsedLine(line);
      nl = lineBuffer.indexOf("\n");
    }
  });

  child.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
    if (stderrBuf.length > MAX_STDERR_CHARS) {
      stderrBuf = stderrBuf.slice(-MAX_STDERR_CHARS);
    }
  });

  const timeoutMs = params.timeoutMs ?? 600_000;
  const timeoutTimer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          terminateProcessGroup(child);
        }, timeoutMs)
      : null;
  timeoutTimer?.unref();

  const cleanup = () => {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    for (const file of params.built.cleanupFiles ?? []) {
      try {
        rmSync(file, { force: true });
      } catch {
        // ignore
      }
    }
  };

  const promise = new Promise<ProcessRunResult>((resolveRun) => {
    child.on("error", (err) => {
      cleanup();
      resolveRun({
        exitCode: -1,
        cancelled,
        timedOut,
        stdoutText: plainStdoutLines.join("\n"),
        finalText: "",
        stderrTail: (stderrBuf || err.message).trim(),
        cliSessionId,
        lastError: err.message,
        lastTool,
        lastProgress,
      });
    });

    child.on("close", (code) => {
      if (lineBuffer.trim()) {
        handleParsedLine(lineBuffer);
        lineBuffer = "";
      }
      cleanup();
      const combinedDelta = deltaChunks.join("");
      const plain = plainStdoutLines.join("\n").trim();
      const finalText = (explicitFinalText ?? (combinedDelta || plain)).trim();
      resolveRun({
        exitCode: typeof code === "number" ? code : -1,
        cancelled,
        timedOut,
        stdoutText: combinedDelta || plain,
        finalText,
        stderrTail: stderrBuf.trim(),
        cliSessionId,
        lastError,
        lastTool,
        lastProgress,
      });
    });
  });

  return {
    cancel: () => {
      if (cancelled) return false;
      cancelled = true;
      terminateProcessGroup(child);
      return true;
    },
    promise,
  };
}
