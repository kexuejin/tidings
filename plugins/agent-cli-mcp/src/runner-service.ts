// SPDX-License-Identifier: GPL-3.0-only

import {
  AgentCliClient,
  createAgentCliClient,
  type DriverAvailability,
  type ModelDescriptor,
  type PermissionProfile,
  type SendMode,
  type TransportMode,
} from "../../../packages/agent-cli-sdk/src/index.ts";
import { AgentCliConfigStore, type DriverUserConfig } from "./config-store.ts";

function splitQuotedArgs(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (escaping) current += "\\";
  if (current.length > 0) args.push(current);
  return args;
}

const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";

const DRIVER_HOME_ENV_META: Record<string, { envKey: string; label: string; placeholder: string; description: string }> = {
  codex: {
    envKey: "CODEX_HOME",
    label: "CODEX_HOME 路径",
    placeholder: "~/.codex",
    description: "自定义 Codex 主目录和配置目录。",
  },
  claude: {
    envKey: "CLAUDE_CONFIG_DIR",
    label: "CLAUDE_CONFIG_DIR 路径",
    placeholder: "~/.claude",
    description: "自定义 Claude 配置与登录状态目录（可用于多账号隔离）。",
  },
  opencode: {
    envKey: "OPENCODE_CONFIG_DIR",
    label: "OPENCODE_CONFIG_DIR 路径",
    placeholder: "~/.config/opencode",
    description: "自定义 OpenCode 配置与认证目录。",
  },
  agy: {
    envKey: "AGY_APP_DATA_DIR",
    label: "AGY_APP_DATA_DIR 路径",
    placeholder: "~/.antigravity",
    description: "自定义 Antigravity 数据与配置目录。",
  },
  dsh: {
    envKey: "DSH_HOME",
    label: "DSH_HOME 路径",
    placeholder: "~/.dsh",
    description: "自定义 DSH 配置与凭据根目录。",
  },
  gemini: {
    envKey: "GEMINI_CLI_HOME",
    label: "GEMINI_CLI_HOME 路径",
    placeholder: "~/.gemini",
    description: "自定义 Gemini CLI 配置目录。",
  },
};

export interface MergedModelView {
  id: string;
  label: string;
  shortId: string;
  group?: string;
  enabled: boolean;
  favorite: boolean;
  custom: boolean;
}

function deriveShortModelId(rawId: string): string {
  const clean = rawId.trim();
  if (clean.startsWith("[")) {
    try {
      const parsed = JSON.parse(clean);
      if (Array.isArray(parsed) && parsed.length >= 2 && typeof parsed[1] === "string") {
        return parsed[1];
      }
    } catch {
      // fall through
    }
  }
  return clean;
}

function mergeDriverModels(discovered: ModelDescriptor[], dc: DriverUserConfig): MergedModelView[] {
  const disabledSet = new Set(dc.disabledModels);
  const favSet = new Set(dc.favoriteModels);
  const customMap = new Map(dc.customModels.map((m) => [m.id, m]));
  const byId = new Map<string, MergedModelView>();

  for (const m of dc.customModels) {
    byId.set(m.id, {
      id: m.id,
      label: m.label,
      shortId: deriveShortModelId(m.id),
      enabled: !disabledSet.has(m.id),
      favorite: favSet.has(m.id),
      custom: true,
    });
  }
  for (const m of discovered) {
    if (byId.has(m.id)) continue;
    const cleanLabel = m.group && m.label.startsWith(`${m.group} · `)
      ? m.label.slice(`${m.group} · `.length)
      : m.label;
    byId.set(m.id, {
      id: m.id,
      label: cleanLabel || m.id,
      shortId: deriveShortModelId(m.id),
      group: m.group,
      enabled: !disabledSet.has(m.id),
      favorite: favSet.has(m.id) || Boolean(m.favorite),
      custom: customMap.has(m.id),
    });
  }

  const ordered: MergedModelView[] = [];
  const seen = new Set<string>();
  for (const id of dc.modelOrder) {
    const item = byId.get(id);
    if (item && !seen.has(id)) {
      seen.add(id);
      ordered.push(item);
    }
  }
  for (const [id, item] of byId.entries()) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(item);
    }
  }
  return ordered;
}

export interface AgentCliRunnerServiceOptions {
  dbPath?: string;
  configPath?: string;
  worktreeRoot?: string;
  client?: AgentCliClient;
}

/**
 * Thin Tenon Runner MCP service wrapping `@tenon/agent-cli-sdk`.
 * Exposes standard Runner MCP tools, Stale-While-Revalidate CLI discovery,
 * login flows, and master-detail provider configuration persistence.
 */
export class AgentCliRunnerService {
  readonly client: AgentCliClient;
  readonly configStore: AgentCliConfigStore;
  private cachedCatalog: DriverAvailability[] = [];
  private lastProbeAt = 0;
  private inFlightDiscover: Promise<DriverAvailability[]> | null = null;
  private lastUiNotice = "已就绪";

  constructor(options: AgentCliRunnerServiceOptions = {}) {
    this.configStore = new AgentCliConfigStore(options.configPath);
    const cfg = this.configStore.get();
    const overrides: Record<string, string> = {};
    const driverEnvOverrides: Record<string, Record<string, string>> = {};
    for (const [id, d] of Object.entries(cfg.drivers)) {
      if (d.cliPathOverride) overrides[id] = d.cliPathOverride;
      if (d.envOverrides && Object.keys(d.envOverrides).length > 0) {
        driverEnvOverrides[id] = { ...d.envOverrides };
      }
    }
    this.client =
      options.client ??
      createAgentCliClient({
        dbPath: options.dbPath,
        worktreeRoot: options.worktreeRoot,
        defaultDriverId: cfg.defaultDriverId,
        defaultPermissionProfile: cfg.defaultPermissionProfile,
        defaultTransport: cfg.preferredTransport,
        defaultTimeoutMs: cfg.defaultTimeoutSeconds * 1_000,
        cliPathOverrides: overrides,
        driverEnvOverrides,
      });
  }

  close(): void {
    this.client.close();
  }

  private runSingleFlightDiscover(): Promise<DriverAvailability[]> {
    if (this.inFlightDiscover) return this.inFlightDiscover;
    this.inFlightDiscover = this.client
      .discoverDrivers()
      .then((list) => {
        this.cachedCatalog = list;
        this.lastProbeAt = Date.now();
        return list;
      })
      .finally(() => {
        this.inFlightDiscover = null;
      });
    return this.inFlightDiscover;
  }

  async refreshCatalog(force = false): Promise<DriverAvailability[]> {
    const now = Date.now();
    if (!force && this.cachedCatalog.length > 0) {
      if (now - this.lastProbeAt >= 5 * 60_000) {
        void this.runSingleFlightDiscover();
      }
      return this.cachedCatalog;
    }
    return this.runSingleFlightDiscover();
  }

  async listTargets(): Promise<Record<string, unknown>> {
    const availList = await this.refreshCatalog(false);
    const cfg = this.configStore.get();
    const enabledInstalled = availList.filter((d) => {
      const dc = this.configStore.getDriverConfig(d.driverId);
      return d.installed && dc.enabled;
    });

    const targets: Array<{ id: string; label: string; provider: string; model: string }> = [];
    const seen = new Set<string>();
    for (const d of enabledInstalled) {
      const dc = this.configStore.getDriverConfig(d.driverId);
      const displayName = dc.displayNameOverride || d.displayName;
      const merged = mergeDriverModels(d.models, dc).filter((m) => m.enabled);
      const effectiveList =
        merged.length > 0
          ? merged
          : [{ id: dc.defaultModel || "default", label: dc.defaultModel || "默认模型", shortId: "default", enabled: true, favorite: false, custom: false }];

      // Favorites float to the top while preserving explicit user ordering within groups
      const sorted = [...effectiveList].sort((a, b) => Number(b.favorite) - Number(a.favorite));
      for (const m of sorted) {
        const key = `${d.driverId}::${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const star = m.favorite ? "★ " : "";
        const groupPrefix = m.group ? `${m.group} · ` : "";
        targets.push({
          id: key,
          label: `${star}${displayName} · ${groupPrefix}${m.label}`,
          provider: d.driverId,
          model: m.id,
        });
      }
    }

    const defaultDriverCfg = this.configStore.getDriverConfig(cfg.defaultDriverId);
    return {
      healthy: enabledInstalled.length > 0,
      detail:
        enabledInstalled.length > 0
          ? `${enabledInstalled.length}/${availList.length} CLI providers ready (${enabledInstalled.map((d) => d.driverId).join(", ")})`
          : "No enabled local agent provider detected",
      profile: "runner",
      backend: "agent-cli-sdk",
      defaultSelection: {
        provider: cfg.defaultDriverId,
        model: defaultDriverCfg.defaultModel || undefined,
      },
      providers: availList.map((d) => {
        const dc = this.configStore.getDriverConfig(d.driverId);
        const merged = mergeDriverModels(d.models, dc);
        return {
          instanceId: d.driverId,
          displayName: dc.displayNameOverride || d.displayName,
          driver: d.driverId,
          supportsAcp: d.supportsAcp,
          status: !dc.enabled ? "disabled" : d.installed ? d.authStatus : "not_installed",
          modelCount: merged.filter((m) => m.enabled).length,
        };
      }),
      targets,
    };
  }

  openSession(args: Record<string, unknown>): Record<string, unknown> {
    const cfg = this.configStore.get();
    const rawProvider = typeof args.provider === "string" ? args.provider.trim().toLowerCase() : "";
    const rawTarget = typeof args.target === "string" ? args.target.trim() : "";
    let driverId = rawProvider;
    let model = typeof args.model === "string" ? args.model.trim() : "";

    if (!driverId && rawTarget.includes("::")) {
      const idx = rawTarget.indexOf("::");
      driverId = rawTarget.slice(0, idx).trim().toLowerCase();
      if (!model) model = rawTarget.slice(idx + 2).trim();
    }
    if (!driverId || !this.client.registry.get(driverId)) {
      driverId = cfg.defaultDriverId;
    }
    const dc = this.configStore.getDriverConfig(driverId);
    if (!model) {
      model = dc.defaultModel;
    }
    if (model === "default") model = "";

    const projectPath = typeof args.project === "string" && args.project.trim() ? args.project.trim() : null;
    const isolationObj =
      args.isolation && typeof args.isolation === "object" ? (args.isolation as Record<string, unknown>) : null;
    const isolationMode: "none" | "worktree" =
      projectPath && (isolationObj?.mode === "worktree" || (isolationObj === null && cfg.autoWorktree))
        ? "worktree"
        : "none";

    const callerOptions = Array.isArray(args.options)
      ? args.options.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    const mergedExtraArgs = [...dc.extraArgs, ...callerOptions];

    const session = this.client.openSession({
      driverId,
      projectPath,
      model: model || null,
      title: typeof args.title === "string" ? args.title.trim() : null,
      permissionProfile: cfg.defaultPermissionProfile,
      transport: cfg.preferredTransport,
      isolation: {
        mode: isolationMode,
        baseRef: typeof isolationObj?.baseRef === "string" ? isolationObj.baseRef : undefined,
        branch: typeof isolationObj?.branch === "string" ? isolationObj.branch : undefined,
      },
      extraArgs: mergedExtraArgs.length > 0 ? mergedExtraArgs : undefined,
    });

    return {
      sessionId: session.sessionId,
      meta: {
        driverId: session.driverId,
        project: session.projectPath,
        model: session.model,
        worktreePath: session.worktreePath,
        branch: session.branch,
        title: session.title,
      },
    };
  }

  startTurn(args: Record<string, unknown>): Record<string, unknown> {
    const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
    const prompt = typeof args.prompt === "string" ? args.prompt : "";
    if (!sessionId) throw new Error("runner_start_turn requires 'sessionId'");
    if (!prompt.trim()) throw new Error("runner_start_turn requires non-empty 'prompt'");

    const cfg = this.configStore.get();
    const mode: SendMode =
      args.mode === "steer" || args.mode === "restart" || args.mode === "queue" ? args.mode : "queue";
    const outputSchema =
      args.outputSchema && typeof args.outputSchema === "object" && !Array.isArray(args.outputSchema)
        ? (args.outputSchema as Record<string, unknown>)
        : undefined;

    const handle = this.client.sendMessage(sessionId, prompt, {
      mode,
      driverId: typeof args.provider === "string" && args.provider.trim() ? args.provider.trim() : undefined,
      model: typeof args.model === "string" ? args.model.trim() : undefined,
      outputSchema,
      timeoutMs: cfg.defaultTimeoutSeconds * 1_000,
    });

    return {
      jobId: handle.jobId,
      sessionId: handle.sessionId,
      status: "running",
    };
  }

  pollJob(args: Record<string, unknown>): Record<string, unknown> {
    const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!jobId) throw new Error("runner_poll_job requires 'jobId'");
    const job = this.client.getJob(jobId);
    if (!job) throw new Error(`unknown jobId: ${jobId}`);
    return {
      jobId: job.jobId,
      sessionId: job.sessionId,
      status: job.status,
      text: job.text,
      structuredOutput: job.structuredOutput,
      progress: job.progress,
      lastTool: job.lastTool,
      question: null,
      externalRef: null,
      worktreePath: job.worktreePath,
      branch: job.branch,
      error: job.error,
    };
  }

  cancelJob(args: Record<string, unknown>): Record<string, unknown> {
    const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!jobId) throw new Error("runner_cancel_job requires 'jobId'");
    const cancelled = this.client.cancelJob(jobId);
    return {
      jobId,
      cancelled,
      backendStopGuaranteed: true,
    };
  }

  switchDriver(args: Record<string, unknown>): Record<string, unknown> {
    const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
    const driverId = typeof args.driverId === "string" ? args.driverId.trim() : "";
    if (!sessionId || !driverId) throw new Error("runner_switch_driver requires 'sessionId' and 'driverId'");
    const updated = this.client.switchDriver(sessionId, {
      driverId,
      model: typeof args.model === "string" ? args.model.trim() : undefined,
    });
    return { ok: true, session: updated };
  }

  async getConsoleState(forceProbe = false): Promise<Record<string, unknown>> {
    const avail = await this.refreshCatalog(forceProbe);
    const safeCfg = this.configStore.getPublicSafe();
    return {
      ok: true,
      pluginId: "agent-cli-mcp",
      notice: this.lastUiNotice,
      lastCheckedAt: this.lastProbeAt || Date.now(),
      config: safeCfg,
      drivers: avail.map((d) => {
        const dc = this.configStore.getDriverConfig(d.driverId);
        const homeMeta = DRIVER_HOME_ENV_META[d.driverId] ?? null;
        const homeDirValue = homeMeta ? (dc.envOverrides?.[homeMeta.envKey] ?? "") : "";
        const mergedModels = mergeDriverModels(d.models, dc);
        return {
          ...d,
          displayName: dc.displayNameOverride || d.displayName,
          baseDisplayName: d.displayName,
          displayNameOverride: dc.displayNameOverride,
          enabled: dc.enabled,
          cliPathOverride: dc.cliPathOverride,
          defaultModel: dc.defaultModel || mergedModels.find((m) => m.enabled)?.id || "",
          extraArgs: dc.extraArgs,
          extraArgsText: dc.extraArgs.join(" "),
          homeDirMeta: homeMeta,
          homeDirValue,
          models: mergedModels,
          envEntries: this.configStore.listMaskedDriverEnv(d.driverId),
        };
      }),
    };
  }

  private async refreshSingleDriver(driverId: string): Promise<DriverAvailability> {
    const avail = await this.client.probeDriver(driverId);
    const idx = this.cachedCatalog.findIndex((x) => x.driverId === avail.driverId);
    if (idx >= 0) this.cachedCatalog[idx] = avail;
    else this.cachedCatalog.push(avail);
    this.lastProbeAt = Date.now();
    return avail;
  }

  async handleUiAction(payload: {
    actionId?: string;
    dataModel?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const actionId = (payload.actionId ?? "").trim();
    const data = payload.dataModel ?? {};

    if (actionId === "rescan_drivers") {
      const list = await this.refreshCatalog(true);
      const installed = list.filter((d) => d.installed).length;
      this.lastUiNotice = `已完成提供方检查，发现 ${installed}/${list.length} 项可用`;
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId === "save_global") {
      const updated = this.configStore.updateGlobal({
        defaultDriverId: typeof data.defaultDriverId === "string" ? data.defaultDriverId : undefined,
        defaultPermissionProfile:
          typeof data.defaultPermissionProfile === "string"
            ? (data.defaultPermissionProfile as PermissionProfile)
            : undefined,
        preferredTransport:
          typeof data.preferredTransport === "string"
            ? (data.preferredTransport as TransportMode)
            : undefined,
        defaultTimeoutSeconds:
          typeof data.defaultTimeoutSeconds === "number"
            ? data.defaultTimeoutSeconds
            : typeof data.defaultTimeoutSeconds === "string"
              ? Number(data.defaultTimeoutSeconds)
              : undefined,
        autoWorktree: typeof data.autoWorktree === "boolean" ? data.autoWorktree : undefined,
      });
      this.client.setDefaultTransport(updated.preferredTransport);
      this.lastUiNotice = "全局运行配置已保存";
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("toggle_driver:")) {
      const driverId = actionId.slice("toggle_driver:".length).trim();
      const nextEnabled =
        typeof data.enabled === "boolean" ? data.enabled : !this.configStore.getDriverConfig(driverId).enabled;
      this.configStore.updateDriver(driverId, { enabled: nextEnabled });
      this.lastUiNotice = `${driverId} 已${nextEnabled ? "启用" : "停用"}`;
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("save_driver:")) {
      const driverId = actionId.slice("save_driver:".length).trim();
      const prev = this.configStore.getDriverConfig(driverId);
      const cliPathOverride =
        typeof data.cliPathOverride === "string" ? data.cliPathOverride.trim() : prev.cliPathOverride;
      const defaultModel = typeof data.defaultModel === "string" ? data.defaultModel.trim() : prev.defaultModel;
      const displayNameOverride =
        typeof data.displayNameOverride === "string" ? data.displayNameOverride.trim() : prev.displayNameOverride;
      const extraArgs =
        typeof data.extraArgsText === "string"
          ? splitQuotedArgs(data.extraArgsText)
          : Array.isArray(data.extraArgs)
            ? data.extraArgs.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            : prev.extraArgs;

      this.configStore.updateDriver(driverId, {
        displayNameOverride,
        cliPathOverride,
        defaultModel,
        extraArgs,
      });

      const homeMeta = DRIVER_HOME_ENV_META[driverId];
      if (homeMeta && typeof data.homeDirValue === "string") {
        const nextEnv = this.configStore.setDriverEnvVar(driverId, homeMeta.envKey, data.homeDirValue.trim());
        this.client.setDriverEnvOverrides(driverId, nextEnv);
      }

      if (cliPathOverride !== prev.cliPathOverride) {
        this.client.setCliPathOverride(driverId, cliPathOverride || null);
        await this.refreshSingleDriver(driverId);
      }
      this.lastUiNotice = "已保存提供方配置";
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("toggle_model:")) {
      const driverId = actionId.slice("toggle_model:".length).trim();
      const modelId = typeof data.modelId === "string" ? data.modelId : "";
      const enabled = Boolean(data.enabled);
      if (modelId) this.configStore.toggleModel(driverId, modelId, enabled);
      return { ok: true, notice: enabled ? "模型已启用" : "模型已停用", state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("toggle_all_models:")) {
      const driverId = actionId.slice("toggle_all_models:".length).trim();
      const enabled = Boolean(data.enabled);
      const modelIds = Array.isArray(data.modelIds)
        ? data.modelIds.filter((x): x is string => typeof x === "string")
        : [];
      this.configStore.setAllModelsEnabled(driverId, modelIds, enabled);
      return { ok: true, notice: enabled ? "已启用全部模型" : "已停用全部模型", state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("toggle_favorite_model:")) {
      const driverId = actionId.slice("toggle_favorite_model:".length).trim();
      const modelId = typeof data.modelId === "string" ? data.modelId : "";
      if (modelId) this.configStore.toggleFavoriteModel(driverId, modelId);
      return { ok: true, notice: "已更新收藏状态", state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("reorder_model:")) {
      const driverId = actionId.slice("reorder_model:".length).trim();
      const modelIds = Array.isArray(data.modelIds)
        ? data.modelIds.filter((x): x is string => typeof x === "string")
        : [];
      if (modelIds.length > 0) this.configStore.setModelOrder(driverId, modelIds);
      return { ok: true, notice: "模型排序已更新", state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("add_custom_model:")) {
      const driverId = actionId.slice("add_custom_model:".length).trim();
      const id = typeof data.id === "string" ? data.id.trim() : "";
      const label = typeof data.label === "string" ? data.label.trim() : "";
      try {
        this.configStore.addCustomModel(driverId, id, label);
        this.lastUiNotice = `已添加自定义模型 ${label || id}`;
        return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
      } catch (err) {
        return { ok: false, notice: err instanceof Error ? err.message : String(err) };
      }
    }

    if (actionId.startsWith("remove_custom_model:")) {
      const driverId = actionId.slice("remove_custom_model:".length).trim();
      const id = typeof data.id === "string" ? data.id.trim() : "";
      if (id) this.configStore.removeCustomModel(driverId, id);
      this.lastUiNotice = "已移除自定义模型";
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("probe_driver:")) {
      const driverId = actionId.slice("probe_driver:".length).trim();
      const started = Date.now();
      const avail = await this.refreshSingleDriver(driverId);
      const elapsed = Date.now() - started;
      const probeText = avail.installed
        ? `✓ ${avail.displayName} (${avail.cliPath})\n  传输: ${avail.supportsAcp ? "ACP v1 + CLI" : "CLI"} · 状态: ${avail.authStatus}\n  详情: ${avail.authDetail}\n  发现模型: ${avail.models.length} · 耗时: ${elapsed}ms`
        : `✗ 未检测到 ${avail.displayName} 可执行文件 (${avail.authDetail})`;
      this.lastUiNotice = avail.installed ? `${avail.displayName} 检查完成 (${elapsed}ms)` : `未找到 ${avail.displayName}`;
      return { ok: avail.installed, notice: this.lastUiNotice, probeText, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("start_login:")) {
      const driverId = actionId.slice("start_login:".length).trim();
      const methodId = typeof data.methodId === "string" ? data.methodId.trim() : undefined;
      const apiKey = typeof data.apiKey === "string" ? data.apiKey : undefined;
      try {
        const loginSession = await this.client.startLogin(
          driverId,
          { methodId, apiKey },
          (dId, envName, val) => {
            const nextEnv = this.configStore.setDriverEnvVar(dId, envName, val);
            this.client.setDriverEnvOverrides(dId, nextEnv);
          },
        );
        if (loginSession.status === "succeeded") {
          await this.refreshSingleDriver(driverId);
          this.lastUiNotice = `${driverId} 登录配置已更新`;
        } else {
          this.lastUiNotice = `${driverId} 登录流程已启动，请按指引完成授权`;
        }
        return {
          ok: true,
          notice: this.lastUiNotice,
          loginSession,
          state: await this.getConsoleState(false),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: msg, state: await this.getConsoleState(false) };
      }
    }

    if (actionId.startsWith("poll_login:")) {
      const loginId = actionId.slice("poll_login:".length).trim();
      const loginSession = this.client.getLoginSession(loginId);
      if (!loginSession) {
        return { ok: false, notice: `未找到登录会话 ${loginId}` };
      }
      if (loginSession.status === "succeeded") {
        await this.refreshSingleDriver(loginSession.driverId);
        this.lastUiNotice = `${loginSession.driverId} 登录成功并已刷新状态`;
        return {
          ok: true,
          notice: this.lastUiNotice,
          loginSession,
          state: await this.getConsoleState(false),
        };
      }
      return { ok: loginSession.status !== "failed", loginSession };
    }

    if (actionId.startsWith("cancel_login:")) {
      const loginId = actionId.slice("cancel_login:".length).trim();
      this.client.cancelLogin(loginId);
      this.lastUiNotice = "已取消登录流程";
      return { ok: true, notice: this.lastUiNotice };
    }

    if (actionId.startsWith("logout_driver:")) {
      const driverId = actionId.slice("logout_driver:".length).trim();
      const res = await this.client.logoutDriver(driverId);
      await this.refreshSingleDriver(driverId);
      this.lastUiNotice = res.ok ? `${driverId} 已退出登录` : `退出登录失败：${res.detail}`;
      return { ok: res.ok, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("set_driver_env:")) {
      const driverId = actionId.slice("set_driver_env:".length).trim();
      const key = typeof data.key === "string" ? data.key.trim() : "";
      const value = typeof data.value === "string" ? data.value : "";
      try {
        const nextEnv = this.configStore.setDriverEnvVar(driverId, key, value);
        this.client.setDriverEnvOverrides(driverId, nextEnv);
        await this.refreshSingleDriver(driverId);
        this.lastUiNotice = `已更新环境变量 ${key}`;
        return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
      } catch (err) {
        return { ok: false, notice: err instanceof Error ? err.message : String(err) };
      }
    }

    if (actionId.startsWith("delete_driver_env:")) {
      const driverId = actionId.slice("delete_driver_env:".length).trim();
      const key = typeof data.key === "string" ? data.key.trim() : "";
      const nextEnv = this.configStore.deleteDriverEnvVar(driverId, key);
      this.client.setDriverEnvOverrides(driverId, nextEnv);
      await this.refreshSingleDriver(driverId);
      this.lastUiNotice = `已移除环境变量 ${key}`;
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    return { ok: true, notice: "已刷新", state: await this.getConsoleState(false) };
  }

  /** Lightweight A2UI v0.9 fallback card for non-WebView hosts. */
  getSettingsSurface(): unknown[] {
    const cfg = this.configStore.get();
    const installed = this.cachedCatalog.filter((d) => d.installed);
    const totalCount = this.cachedCatalog.length;
    return [
      {
        version: "v0.9",
        createSurface: { surfaceId: "agent-cli-mcp-settings", catalogId: A2UI_CATALOG_ID, rootId: "root" },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "agent-cli-mcp-settings",
          components: [
            { id: "root", component: "Column", children: ["title", "sub", "btn-scan"] },
            { id: "title", component: "Text", text: "智能体提供方", variant: "h3" },
            {
              id: "sub",
              component: "Text",
              text: `默认提供方：${cfg.defaultDriverId} · 权限：${cfg.defaultPermissionProfile} · 已探测 ${installed.length}/${totalCount} 项`,
              variant: "caption",
            },
            {
              id: "btn-scan",
              component: "Button",
              label: "重新检查提供方",
              actionId: "rescan_drivers",
            },
          ],
        },
      },
      {
        version: "v0.9",
        updateDataModel: { surfaceId: "agent-cli-mcp-settings", value: {} },
      },
    ];
  }
}

export const AGENT_CLI_MCP_TOOLS = [
  {
    name: "runner_list_targets",
    description: "Check local provider availability and list enabled provider/model targets.",
    inputSchema: { type: "object", properties: { project: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "runner_open_session",
    description: "Open a persistent logical CLI session with optional Git worktree isolation.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        target: { type: "string" },
        provider: { type: "string" },
        model: { type: "string" },
        options: { type: "array", items: { type: "string" } },
        title: { type: "string" },
        isolation: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["none", "worktree"] },
            baseRef: { type: "string" },
            branch: { type: "string" },
          },
        },
      },
    },
  },
  {
    name: "runner_start_turn",
    description: "Start or queue an asynchronous turn in an existing session (supports queue/steer/restart and inline driver switch).",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        prompt: { type: "string" },
        mode: { type: "string", enum: ["queue", "steer", "restart"] },
        provider: { type: "string" },
        model: { type: "string" },
        outputSchema: { type: "object" },
      },
      required: ["sessionId", "prompt"],
    },
  },
  {
    name: "runner_poll_job",
    description: "Poll the status, live tool progress, structured output, and worktree info of a job.",
    inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
  },
  {
    name: "runner_cancel_job",
    description: "Terminate the running CLI process group immediately and cancel the job.",
    inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
  },
  {
    name: "runner_switch_driver",
    description: "Switch a live session to another provider/model while preserving worktree and bridging transcript.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        driverId: { type: "string" },
        model: { type: "string" },
      },
      required: ["sessionId", "driverId"],
    },
  },
] as const;
