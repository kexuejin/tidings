// SPDX-License-Identifier: GPL-3.0-only

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface LoadedJsonResult<T> {
  data: T;
  corruptBackupPath: string | null;
  warning: string | null;
}

export function atomicWriteJson0600(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const uniqueSuffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${filePath}.tmp.${uniqueSuffix}`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX chmod support.
  }
  renameSync(tmpPath, filePath);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX chmod support.
  }
}

export function loadJsonWithCorruptBackup<T>(
  filePath: string,
  fallback: () => T,
): LoadedJsonResult<T> {
  if (!existsSync(filePath)) {
    return { data: fallback(), corruptBackupPath: null, warning: null };
  }
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      data: fallback(),
      corruptBackupPath: null,
      warning: `Failed to read config '${filePath}': ${msg}`,
    };
  }
  try {
    const parsed = JSON.parse(raw) as T;
    if (parsed === null || typeof parsed !== "object") {
      throw new Error("Root JSON value is not an object");
    }
    return { data: parsed, corruptBackupPath: null, warning: null };
  } catch (err) {
    const backupPath = `${filePath}.corrupt.${Date.now()}`;
    try {
      renameSync(filePath, backupPath);
    } catch {
      // If rename fails, still avoid silently overwriting the original file.
      return {
        data: fallback(),
        corruptBackupPath: null,
        warning: `Config '${filePath}' is corrupted (${err instanceof Error ? err.message : String(err)}); backup rename failed`,
      };
    }
    return {
      data: fallback(),
      corruptBackupPath: backupPath,
      warning: `Config '${filePath}' was corrupted and moved to '${backupPath}'; loaded safe defaults without overwriting original`,
    };
  }
}
