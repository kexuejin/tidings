// SPDX-License-Identifier: GPL-3.0-only

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PermissionProfile, TransportMode } from "../../../packages/agent-cli-sdk/src/index.ts";

export interface DriverUserConfig {
  enabled: boolean;
  cliPathOverride: string;
  defaultModel: string;
}

export interface AgentCliPluginConfig {
  schemaVersion: 1;
  defaultDriverId: string;
  defaultPermissionProfile: PermissionProfile;
  preferredTransport: TransportMode;
  defaultTimeoutSeconds: number;
  autoWorktree: boolean;
  drivers: Record<string, DriverUserConfig>;
}

const DEFAULT_CONFIG: AgentCliPluginConfig = {
  schemaVersion: 1,
  defaultDriverId: "dsh",
  defaultPermissionProfile: "workspace-write",
  preferredTransport: "auto",
  defaultTimeoutSeconds: 600,
  autoWorktree: true,
  drivers: {},
};

export class AgentCliConfigStore {
  private readonly filePath?: string;
  private config: AgentCliPluginConfig;

  constructor(filePath?: string) {
    this.filePath = filePath;
    this.config = this.load();
  }

  get(): AgentCliPluginConfig {
    return {
      ...this.config,
      drivers: Object.fromEntries(
        Object.entries(this.config.drivers).map(([k, v]) => [k, { ...v }]),
      ),
    };
  }

  getDriverConfig(driverId: string): DriverUserConfig {
    const cur = this.config.drivers[driverId.toLowerCase()];
    return cur
      ? { ...cur }
      : { enabled: true, cliPathOverride: "", defaultModel: "" };
  }

  updateGlobal(patch: {
    defaultDriverId?: string;
    defaultPermissionProfile?: PermissionProfile;
    preferredTransport?: TransportMode;
    defaultTimeoutSeconds?: number;
    autoWorktree?: boolean;
  }): AgentCliPluginConfig {
    if (typeof patch.defaultDriverId === "string" && patch.defaultDriverId.trim()) {
      this.config.defaultDriverId = patch.defaultDriverId.trim().toLowerCase();
    }
    if (
      patch.defaultPermissionProfile &&
      ["default", "workspace-write", "read-only", "full-auto"].includes(patch.defaultPermissionProfile)
    ) {
      this.config.defaultPermissionProfile = patch.defaultPermissionProfile;
    }
    if (patch.preferredTransport && ["auto", "acp", "cli"].includes(patch.preferredTransport)) {
      this.config.preferredTransport = patch.preferredTransport;
    }
    if (typeof patch.defaultTimeoutSeconds === "number" && Number.isFinite(patch.defaultTimeoutSeconds)) {
      this.config.defaultTimeoutSeconds = Math.max(30, Math.min(3600, Math.trunc(patch.defaultTimeoutSeconds)));
    }
    if (typeof patch.autoWorktree === "boolean") {
      this.config.autoWorktree = patch.autoWorktree;
    }
    this.save();
    return this.get();
  }

  updateDriver(driverId: string, patch: Partial<DriverUserConfig>): DriverUserConfig {
    const key = driverId.trim().toLowerCase();
    const cur = this.getDriverConfig(key);
    const next: DriverUserConfig = {
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : cur.enabled,
      cliPathOverride:
        typeof patch.cliPathOverride === "string" ? patch.cliPathOverride.trim() : cur.cliPathOverride,
      defaultModel:
        typeof patch.defaultModel === "string" ? patch.defaultModel.trim() : cur.defaultModel,
    };
    this.config.drivers[key] = next;
    this.save();
    return { ...next };
  }

  private load(): AgentCliPluginConfig {
    if (!this.filePath || !existsSync(this.filePath)) {
      return { ...DEFAULT_CONFIG, drivers: {} };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<AgentCliPluginConfig>;
      return {
        schemaVersion: 1,
        defaultDriverId: typeof parsed.defaultDriverId === "string" && parsed.defaultDriverId.trim()
          ? parsed.defaultDriverId.trim().toLowerCase()
          : DEFAULT_CONFIG.defaultDriverId,
        defaultPermissionProfile:
          parsed.defaultPermissionProfile &&
          ["default", "workspace-write", "read-only", "full-auto"].includes(parsed.defaultPermissionProfile)
            ? parsed.defaultPermissionProfile
            : DEFAULT_CONFIG.defaultPermissionProfile,
        preferredTransport:
          parsed.preferredTransport && ["auto", "acp", "cli"].includes(parsed.preferredTransport)
            ? parsed.preferredTransport
            : DEFAULT_CONFIG.preferredTransport,
        defaultTimeoutSeconds:
          typeof parsed.defaultTimeoutSeconds === "number" && Number.isFinite(parsed.defaultTimeoutSeconds)
            ? Math.max(30, Math.min(3600, Math.trunc(parsed.defaultTimeoutSeconds)))
            : DEFAULT_CONFIG.defaultTimeoutSeconds,
        autoWorktree: typeof parsed.autoWorktree === "boolean" ? parsed.autoWorktree : DEFAULT_CONFIG.autoWorktree,
        drivers: parsed.drivers && typeof parsed.drivers === "object" ? parsed.drivers : {},
      };
    } catch {
      return { ...DEFAULT_CONFIG, drivers: {} };
    }
  }

  private save(): void {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.config, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // non-POSIX fallback
    }
    renameSync(tmp, this.filePath);
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // non-POSIX fallback
    }
  }
}
