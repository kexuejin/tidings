// SPDX-License-Identifier: GPL-3.0-only

import { execFile } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const DEFAULT_EXTRA_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

function isExecutableFile(filePath: string): boolean {
  try {
    if (!existsSync(filePath)) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds a GUI-safe search path list combining process PATH with standard macOS/Linux
 * CLI locations (~/.local/bin, /opt/homebrew/bin, ~/.opencode/bin, etc.).
 */
export function buildSearchPathDirs(
  env: Record<string, string | undefined> = process.env,
  extraHomeRelativeDirs: string[] = [],
): string[] {
  const home = env.HOME?.trim() || homedir();
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (dir: string | undefined) => {
    const clean = dir?.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  for (const part of (env.PATH ?? "").split(delimiter)) {
    push(part);
  }
  push(join(home, ".local", "bin"));
  for (const rel of extraHomeRelativeDirs) {
    push(join(home, rel));
  }
  for (const dir of DEFAULT_EXTRA_BIN_DIRS) {
    push(dir);
  }
  return out;
}

export function resolveCliBinary(params: {
  binName: string;
  envVar?: string;
  extraHomeRelativeDirs?: string[];
  extraAbsoluteCandidates?: string[];
  env?: Record<string, string | undefined>;
}): string | null {
  const env = params.env ?? process.env;
  if (params.envVar) {
    const override = env[params.envVar]?.trim();
    if (override) {
      return isExecutableFile(override) ? override : null;
    }
  }
  for (const dir of buildSearchPathDirs(env, params.extraHomeRelativeDirs ?? [])) {
    const candidate = join(dir, params.binName);
    if (isExecutableFile(candidate)) return candidate;
  }
  for (const abs of params.extraAbsoluteCandidates ?? []) {
    if (isExecutableFile(abs)) return abs;
  }
  return null;
}

export interface ExecProbeResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Runs a bounded read-only probe command (e.g. `auth status`, `models`) without blocking the event loop.
 */
export function runProbeCommand(
  command: string,
  args: string[],
  options: {
    timeoutMs?: number;
    env?: Record<string, string | undefined>;
    cwd?: string;
  } = {},
): Promise<ExecProbeResult> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const searchDirs = buildSearchPathDirs(options.env ?? process.env, [".opencode/bin"]);
  const mergedEnv: NodeJS.ProcessEnv = {
    ...(options.env ?? process.env),
    PATH: searchDirs.join(delimiter),
  };

  return new Promise((resolveProbe) => {
    let settled = false;
    const finish = (res: ExecProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveProbe(res);
    };

    const child = execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: mergedEnv,
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
        timeout: timeoutMs,
      },
      (err, stdout, stderr) => {
        const outStr = typeof stdout === "string" ? stdout : "";
        const errStr = typeof stderr === "string" ? stderr : "";
        if (!err) {
          finish({ exitCode: 0, stdout: outStr, stderr: errStr, timedOut: false });
          return;
        }
        const code = typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === "number"
          ? Number((err as { code?: number }).code)
          : 1;
        const timedOut = Boolean((err as { killed?: boolean }).killed);
        finish({ exitCode: code, stdout: outStr, stderr: errStr || err.message, timedOut });
      },
    );

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({ exitCode: -1, stdout: "", stderr: `probe timed out after ${timeoutMs}ms`, timedOut: true });
    }, timeoutMs + 300);
  });
}
