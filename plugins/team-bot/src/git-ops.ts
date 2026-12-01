// SPDX-License-Identifier: GPL-3.0-only

import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_DIFF_PREVIEW_CHARS = 3200;

export function registerProjectInT3BestEffortAsync(projectPath: string, title?: string): void {
  const candidates = [
    process.env.T3_CLI_BIN,
    join(homedir(), ".local", "bin", "t3"),
    "/usr/local/bin/t3",
    "/opt/homebrew/bin/t3",
    "t3",
  ].filter((v): v is string => Boolean(v && v.trim()));
  const bin = candidates.find((p) => p === "t3" || existsSync(p));
  if (!bin) return;
  const args = ["project", "add", projectPath];
  if (title && title.trim()) args.push("--title", title.trim());
  const child = execFile(bin, args, { timeout: 6000 }, () => {
    // Best-effort non-fatal registration; never blocks event loop.
  });
  child.unref?.();
}

export function execGitSafeAsync(cwd: string, args: string[], timeoutMs = 4000): Promise<string | null> {
  return new Promise((resolveGit) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveGit(val);
    };
    const child = execFile(
      "git",
      ["-C", cwd, ...args],
      { encoding: "utf8", maxBuffer: 512 * 1024, timeout: timeoutMs },
      (err, stdout) => {
        if (err) finish(null);
        else finish(typeof stdout === "string" ? stdout.trim() : null);
      },
    );
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(null);
    }, timeoutMs + 250);
    timer.unref?.();
  });
}

function execGitStrictAsync(cwd: string, args: string[], timeoutMs = 10_000): Promise<string> {
  return new Promise((resolveGit, rejectGit) => {
    let settled = false;
    const finish = (err: Error | null, out?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectGit(err);
      else resolveGit(out ?? "");
    };
    const child = execFile(
      "git",
      ["-C", cwd, ...args],
      { encoding: "utf8", maxBuffer: 512 * 1024, timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (typeof stderr === "string" && stderr.trim()) || err.message;
          finish(new Error(detail));
        } else {
          finish(null, typeof stdout === "string" ? stdout.trim() : "");
        }
      },
    );
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(new Error(`git ${args[0] ?? ""} timed out after ${timeoutMs}ms`));
    }, timeoutMs + 250);
    timer.unref?.();
  });
}

export async function computeGitDiffSummaryAsync(
  repoPath: string,
  baseBranch: string,
  branch: string,
  worktreePath?: string | null,
): Promise<string | null> {
  const roots = [worktreePath, repoPath].filter((p): p is string => Boolean(p && p.trim()));
  for (const root of roots) {
    let stat = await execGitSafeAsync(root, ["diff", "--stat", `${baseBranch}...${branch}`]);
    let patch = await execGitSafeAsync(root, ["diff", `${baseBranch}...${branch}`]);
    if (!stat && !patch && worktreePath && root === worktreePath) {
      stat = await execGitSafeAsync(root, ["diff", "--stat"]);
      patch = await execGitSafeAsync(root, ["diff"]);
    }
    if (stat || patch) {
      const combined = stat ? `${stat}\n\n${patch ?? ""}`.trim() : (patch ?? "");
      return combined.length > MAX_DIFF_PREVIEW_CHARS
        ? `${combined.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n…（diff 已截断）`
        : combined;
    }
  }
  return null;
}

export function computeGitDiffSummary(
  repoPath: string,
  baseBranch: string,
  branch: string,
  worktreePath?: string | null,
): string | null {
  try {
    let stat = execFileSync("git", ["-C", repoPath, "diff", "--stat", `${baseBranch}...${branch}`], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    let patch = execFileSync("git", ["-C", repoPath, "diff", `${baseBranch}...${branch}`], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (!stat && !patch && worktreePath && existsSync(worktreePath)) {
      stat = execFileSync("git", ["-C", worktreePath, "diff", "--stat"], {
        encoding: "utf8",
        timeout: 5000,
      }).trim();
      patch = execFileSync("git", ["-C", worktreePath, "diff"], {
        encoding: "utf8",
        timeout: 5000,
      }).trim();
    }
    if (!stat && !patch) return null;
    const combined = stat ? `${stat}\n\n${patch}` : patch;
    return combined.length > MAX_DIFF_PREVIEW_CHARS
      ? `${combined.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n…（diff 已截断）`
      : combined;
  } catch {
    return null;
  }
}

export async function mergeGitBranchIntoBaseAsync(
  repoPath: string,
  baseBranch: string,
  branch: string,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const dirty = await execGitStrictAsync(repoPath, ["status", "--porcelain"], 5000);
    if (dirty) {
      return { ok: false, detail: `主仓库工作区有未提交改动，请先清理后再合并：\n${dirty.slice(0, 200)}` };
    }
    const currentBranch = await execGitStrictAsync(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"], 5000);
    if (currentBranch !== baseBranch) {
      await execGitStrictAsync(repoPath, ["checkout", baseBranch], 5000);
    }
    await execGitStrictAsync(repoPath, ["merge", "--no-edit", branch], 15_000);
    const headShort = await execGitStrictAsync(repoPath, ["rev-parse", "--short", "HEAD"], 5000);
    return { ok: true, detail: `已成功将 \`${branch}\` 合并到 \`${baseBranch}\`（HEAD=${headShort}）` };
  } catch (err) {
    await execGitSafeAsync(repoPath, ["merge", "--abort"], 3000);
    return { ok: false, detail: `合并失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export function mergeGitBranchIntoBase(
  repoPath: string,
  baseBranch: string,
  branch: string,
): { ok: boolean; detail: string } {
  try {
    const dirty = execFileSync("git", ["-C", repoPath, "status", "--porcelain"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (dirty) {
      return { ok: false, detail: `主仓库工作区有未提交改动，请先清理后再合并：\n${dirty.slice(0, 200)}` };
    }
    const currentBranch = execFileSync("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (currentBranch !== baseBranch) {
      execFileSync("git", ["-C", repoPath, "checkout", baseBranch], { encoding: "utf8", timeout: 5000 });
    }
    execFileSync("git", ["-C", repoPath, "merge", "--no-edit", branch], { encoding: "utf8", timeout: 10000 });
    const headShort = execFileSync("git", ["-C", repoPath, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    return { ok: true, detail: `已成功将 \`${branch}\` 合并到 \`${baseBranch}\`（HEAD=${headShort}）` };
  } catch (err) {
    try {
      execFileSync("git", ["-C", repoPath, "merge", "--abort"], { timeout: 3000, stdio: "ignore" });
    } catch {
      // ignore
    }
    return { ok: false, detail: `合并失败：${err instanceof Error ? err.message : String(err)}` };
  }
}
