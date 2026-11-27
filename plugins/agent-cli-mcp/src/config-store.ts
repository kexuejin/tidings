// SPDX-License-Identifier: GPL-3.0-only

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PermissionProfile, TransportMode } from "../../../packages/agent-cli-sdk/src/index.ts";

export interface CustomModelEntry {
  id: string;
  label: string;
}

export interface DriverUserConfig {
  enabled: boolean;
  displayNameOverride: string;
  cliPathOverride: string;
  defaultModel: string;
  extraArgs: string[];
  disabledModels: string[];
  favoriteModels: string[];
  modelOrder: string[];
  customModels: CustomModelEntry[];
  envOverrides?: Record<string, string>;
}

export interface MaskedEnvEntry {
  key: string;
  valuePreview: string;
  isSecret: boolean;
}

const SECRET_ENV_RE = /(?:KEY|TOKEN|SECRET|PASS|AUTH|CRED)/i;

export function maskEnvValue(key: string, value: string): MaskedEnvEntry {
  const isSecret = SECRET_ENV_RE.test(key);
  if (!isSecret) {
    return { key, valuePreview: value, isSecret: false };
  }
  const preview = value.length > 6 ? `••••${value.slice(-4)}` : "••••";
  return { key, valuePreview: preview, isSecret: true };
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

function normalizeDriverConfig(raw?: Partial<DriverUserConfig>): DriverUserConfig {
  return {
    enabled: typeof raw?.enabled === "boolean" ? raw.enabled : true,
    displayNameOverride: typeof raw?.displayNameOverride === "string" ? raw.displayNameOverride.trim() : "",
    cliPathOverride: typeof raw?.cliPathOverride === "string" ? raw.cliPathOverride.trim() : "",
    defaultModel: typeof raw?.defaultModel === "string" ? raw.defaultModel.trim() : "",
    extraArgs: Array.isArray(raw?.extraArgs)
      ? raw.extraArgs.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
      : [],
    disabledModels: Array.isArray(raw?.disabledModels)
      ? [...new Set(raw.disabledModels.filter((x): x is string => typeof x === "string" && x.trim().length > 0))]
      : [],
    favoriteModels: Array.isArray(raw?.favoriteModels)
      ? [...new Set(raw.favoriteModels.filter((x): x is string => typeof x === "string" && x.trim().length > 0))]
      : [],
    modelOrder: Array.isArray(raw?.modelOrder)
      ? [...new Set(raw.modelOrder.filter((x): x is string => typeof x === "string" && x.trim().length > 0))]
      : [],
    customModels: Array.isArray(raw?.customModels)
      ? raw.customModels
          .filter((m): m is CustomModelEntry => Boolean(m && typeof m === "object" && typeof m.id === "string" && m.id.trim()))
          .map((m) => ({ id: m.id.trim(), label: typeof m.label === "string" && m.label.trim() ? m.label.trim() : m.id.trim() }))
      : [],
    envOverrides: raw?.envOverrides && typeof raw.envOverrides === "object" ? { ...raw.envOverrides } : {},
  };
}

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
        Object.entries(this.config.drivers).map(([k, v]) => [k, normalizeDriverConfig(v)]),
      ),
    };
  }

  /** Safe copy for Web UI responses — omits raw envOverrides values so secrets never leak to browser. */
  getPublicSafe(): Omit<AgentCliPluginConfig, "drivers"> & {
    drivers: Record<string, Omit<DriverUserConfig, "envOverrides">>;
  } {
    return {
      schemaVersion: this.config.schemaVersion,
      defaultDriverId: this.config.defaultDriverId,
      defaultPermissionProfile: this.config.defaultPermissionProfile,
      preferredTransport: this.config.preferredTransport,
      defaultTimeoutSeconds: this.config.defaultTimeoutSeconds,
      autoWorktree: this.config.autoWorktree,
      drivers: Object.fromEntries(
        Object.entries(this.config.drivers).map(([k, v]) => {
          const norm = normalizeDriverConfig(v);
          const { envOverrides: _omitted, ...pub } = norm;
          return [k, pub];
        }),
      ),
    };
  }

  getDriverConfig(driverId: string): DriverUserConfig {
    return normalizeDriverConfig(this.config.drivers[driverId.toLowerCase()]);
  }

  listMaskedDriverEnv(driverId: string): MaskedEnvEntry[] {
    const envMap = this.getDriverConfig(driverId).envOverrides ?? {};
    return Object.entries(envMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => maskEnvValue(k, v));
  }

  setDriverEnvVar(driverId: string, envKey: string, envValue: string): Record<string, string> {
    const key = driverId.trim().toLowerCase();
    const k = envKey.trim();
    const v = envValue.trim();
    if (!k || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
      throw new Error(`Invalid environment variable name: ${envKey}`);
    }
    const cur = this.getDriverConfig(key);
    const envOverrides = { ...(cur.envOverrides ?? {}) };
    if (v) envOverrides[k] = v;
    else delete envOverrides[k];
    this.config.drivers[key] = { ...cur, envOverrides };
    this.save();
    return { ...envOverrides };
  }

  deleteDriverEnvVar(driverId: string, envKey: string): Record<string, string> {
    const key = driverId.trim().toLowerCase();
    const cur = this.getDriverConfig(key);
    const envOverrides = { ...(cur.envOverrides ?? {}) };
    delete envOverrides[envKey.trim()];
    this.config.drivers[key] = { ...cur, envOverrides };
    this.save();
    return { ...envOverrides };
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
    const next = normalizeDriverConfig({
      ...cur,
      ...patch,
      envOverrides: patch.envOverrides ? { ...patch.envOverrides } : { ...(cur.envOverrides ?? {}) },
    });
    this.config.drivers[key] = next;
    this.save();
    return normalizeDriverConfig(next);
  }

  toggleModel(driverId: string, modelId: string, enabled: boolean): DriverUserConfig {
    const cur = this.getDriverConfig(driverId);
    const disabled = new Set(cur.disabledModels);
    if (enabled) disabled.delete(modelId);
    else disabled.add(modelId);
    return this.updateDriver(driverId, { disabledModels: [...disabled] });
  }

  setAllModelsEnabled(driverId: string, modelIds: string[], enabled: boolean): DriverUserConfig {
    const cur = this.getDriverConfig(driverId);
    const disabled = new Set(cur.disabledModels);
    for (const id of modelIds) {
      if (enabled) disabled.delete(id);
      else disabled.add(id);
    }
    return this.updateDriver(driverId, { disabledModels: [...disabled] });
  }

  toggleFavoriteModel(driverId: string, modelId: string): DriverUserConfig {
    const cur = this.getDriverConfig(driverId);
    const favs = new Set(cur.favoriteModels);
    if (favs.has(modelId)) favs.delete(modelId);
    else favs.add(modelId);
    return this.updateDriver(driverId, { favoriteModels: [...favs] });
  }

  setModelOrder(driverId: string, modelOrder: string[]): DriverUserConfig {
    return this.updateDriver(driverId, { modelOrder });
  }

  addCustomModel(driverId: string, id: string, label?: string): DriverUserConfig {
    const cleanId = id.trim();
    if (!cleanId) throw new Error("模型 ID 不能为空");
    const cleanLabel = label?.trim() || cleanId;
    const cur = this.getDriverConfig(driverId);
    const nextCustom = cur.customModels.filter((m) => m.id !== cleanId);
    nextCustom.unshift({ id: cleanId, label: cleanLabel });
    const nextDisabled = cur.disabledModels.filter((x) => x !== cleanId);
    return this.updateDriver(driverId, { customModels: nextCustom, disabledModels: nextDisabled });
  }

  removeCustomModel(driverId: string, id: string): DriverUserConfig {
    const cur = this.getDriverConfig(driverId);
    return this.updateDriver(driverId, {
      customModels: cur.customModels.filter((m) => m.id !== id),
      disabledModels: cur.disabledModels.filter((x) => x !== id),
      favoriteModels: cur.favoriteModels.filter((x) => x !== id),
      modelOrder: cur.modelOrder.filter((x) => x !== id),
    });
  }

  private load(): AgentCliPluginConfig {
    if (!this.filePath || !existsSync(this.filePath)) {
      return { ...DEFAULT_CONFIG, drivers: {} };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<AgentCliPluginConfig>;
      const rawDrivers = parsed.drivers && typeof parsed.drivers === "object" ? parsed.drivers : {};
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
        drivers: Object.fromEntries(
          Object.entries(rawDrivers).map(([k, v]) => [k, normalizeDriverConfig(v)]),
        ),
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
