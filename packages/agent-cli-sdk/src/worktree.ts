// SPDX-License-Identifier: GPL-3.0-only

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

export interface PreparedWorktree {
  worktreePath: string;
  branch: string;
  baseRef: string;
  gitCommonDir: string | null;
}

function runGit(cwd: string, args: string[], timeoutMs = 15_000): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function isGitRepository(dirPath: string): boolean {
  if (!existsSync(dirPath)) return false;
  try {
    return runGit(dirPath, ["rev-parse", "--is-inside-work-tree"], 5_000) === "true";
  } catch {
    return false;
  }
}

export function resolveGitCommonDir(dirPath: string): string | null {
  try {
    const raw = runGit(dirPath, ["rev-parse", "--git-common-dir"], 5_000);
    if (!raw) return null;
    return resolve(dirPath, raw);
  } catch {
    return null;
  }
}

export function resolveDefaultBranch(repoPath: string): string {
  try {
    const current = runGit(repoPath, ["symbolic-ref", "--short", "HEAD"], 5_000);
    if (current) return current;
  } catch {
    // detached HEAD fallback
  }
  for (const candidate of ["main", "master"]) {
    try {
      runGit(repoPath, ["rev-parse", "--verify", candidate], 5_000);
      return candidate;
    } catch {
      // continue
    }
  }
  return "HEAD";
}

function sanitizeBranchSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-/]+|[-/]+$/g, "")
    .slice(0, 48);
}

/**
 * Creates a deterministic, isolated Git worktree for a session so coding agents never
 * mutate the user's active checkout and branch names stay 100% predictable for diff & merge.
 */
export function createIsolatedWorktree(params: {
  repoPath: string;
  baseRef?: string;
  branch?: string;
  worktreeRoot?: string;
}): PreparedWorktree {
  const repoAbs = resolve(params.repoPath);
  if (!isGitRepository(repoAbs)) {
    throw new Error(`Not a Git repository: ${repoAbs}`);
  }
  const baseRef = params.baseRef?.trim() || resolveDefaultBranch(repoAbs);
  const suffix = randomBytes(4).toString("hex");
  const branch =
    params.branch && sanitizeBranchSlug(params.branch)
      ? sanitizeBranchSlug(params.branch)
      : `agent/${suffix}`;
  const repoName = sanitizeBranchSlug(basename(repoAbs)) || "repo";
  const rootDir = params.worktreeRoot ?? join(homedir(), ".agent-cli-sdk", "worktrees", repoName);
  mkdirSync(rootDir, { recursive: true });
  // 路径必须是规范化的：macOS 的 tmpdir 是 /var/...，而子进程 cwd 与 git 报出来的是
  // /private/var/...。不归一化的话 session 里存一条、实际进程跑在另一条，做「同 worktree」
  // 判断和取消清理时会指向两个路径（SDK 测试里就因此红过）。
  const canonicalRoot = realpathSync(rootDir);
  const folderName = `${branch.replace(/\//g, "-")}-${suffix}`;
  const worktreePath = join(canonicalRoot, folderName);

  // Verify baseRef exists; fall back to HEAD if requested baseRef isn't found
  let effectiveBase = baseRef;
  try {
    runGit(repoAbs, ["rev-parse", "--verify", effectiveBase], 5_000);
  } catch {
    effectiveBase = "HEAD";
  }

  runGit(repoAbs, ["worktree", "add", "-b", branch, worktreePath, effectiveBase], 30_000);
  const gitCommonDir = resolveGitCommonDir(worktreePath);
  return {
    worktreePath,
    branch,
    baseRef: effectiveBase,
    gitCommonDir,
  };
}

export function removeIsolatedWorktree(repoPath: string, worktreePath: string): boolean {
  try {
    runGit(resolve(repoPath), ["worktree", "remove", "--force", resolve(worktreePath)], 15_000);
    return true;
  } catch {
    return false;
  }
}
