// SPDX-License-Identifier: GPL-3.0-only

import {
  AgentCliClient,
  createAgentCliClient,
  type DriverAvailability,
  type PermissionProfile,
  type SendMode,
  type TransportMode,
} from "../../../packages/agent-cli-sdk/src/index.ts";
import { AgentCliConfigStore } from "./config-store.ts";

const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";

export interface AgentCliRunnerServiceOptions {
  dbPath?: string;
  configPath?: string;
  worktreeRoot?: string;
  client?: AgentCliClient;
}

/**
 * Thin Tenon Runner MCP service wrapping the standalone `@tenon/agent-cli-sdk`.
 * Exposes the standard 5 Runner MCP tools (plus driver switching & transcript access),
 * live CLI discovery/probing, and configuration persistence.
 */
export class AgentCliRunnerService {
  readonly client: AgentCliClient;
  readonly configStore: AgentCliConfigStore;
  private cachedCatalog: DriverAvailability[] = [];
  private lastProbeAt = 0;
  private inFlightDiscover: Promise<DriverAvailability[]> | null = null;
  private lastUiNotice = "已自动探测本机 CLI，可直接配置登录状态、协议与默认模型";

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

  /**
   * Stale-While-Revalidate catalog access:
   * - When cache is populated and `force` is false, returns cached drivers immediately (<1ms)
   *   and refreshes asynchronously in the background if older than 5 minutes.
   * - Prevents `runner_list_targets` and Web UI state loads from blocking on slow CLI probes.
   */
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
      const isDefaultDriver = d.driverId === cfg.defaultDriverId;
      const models = d.models.length > 0 ? d.models : [{ id: dc.defaultModel || "default", label: dc.defaultModel || "默认模型" }];
      for (const m of models) {
        const key = `${d.driverId}::${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const star = isDefaultDriver && (m.id === dc.defaultModel || m.favorite) ? "★ " : "";
        targets.push({
          id: key,
          label: `${star}${d.displayName} · ${m.label}`,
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
          ? `${enabledInstalled.length}/${availList.length} CLI drivers ready (${enabledInstalled.map((d) => d.driverId).join(", ")})`
          : "No enabled local agent CLI detected",
      profile: "runner",
      backend: "agent-cli-sdk",
      defaultSelection: {
        provider: cfg.defaultDriverId,
        model: defaultDriverCfg.defaultModel || undefined,
      },
      providers: availList.map((d) => ({
        instanceId: d.driverId,
        displayName: d.displayName,
        driver: d.driverId,
        supportsAcp: d.supportsAcp,
        status: d.installed ? d.authStatus : "not_installed",
        modelCount: d.models.length,
      })),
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
    if (!model) {
      model = this.configStore.getDriverConfig(driverId).defaultModel;
    }
    if (model === "default") model = "";

    const projectPath = typeof args.project === "string" && args.project.trim() ? args.project.trim() : null;
    const isolationObj =
      args.isolation && typeof args.isolation === "object" ? (args.isolation as Record<string, unknown>) : null;
    const isolationMode: "none" | "worktree" =
      projectPath && (isolationObj?.mode === "worktree" || (isolationObj === null && cfg.autoWorktree))
        ? "worktree"
        : "none";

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
      extraArgs: Array.isArray(args.options)
        ? args.options.filter((x): x is string => typeof x === "string")
        : undefined,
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
      config: safeCfg,
      drivers: avail.map((d) => {
        const dc = this.configStore.getDriverConfig(d.driverId);
        return {
          ...d,
          enabled: dc.enabled,
          cliPathOverride: dc.cliPathOverride,
          defaultModel: dc.defaultModel || d.models[0]?.id || "",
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
      this.lastUiNotice = `已完成本机 ${list.length} 家 CLI 探测，共发现 ${installed} 家已安装`;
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
      this.lastUiNotice = "全局配置已保存（0600 原子落盘）";
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("toggle_driver:")) {
      const driverId = actionId.slice("toggle_driver:".length).trim();
      const nextEnabled = typeof data.enabled === "boolean" ? data.enabled : !this.configStore.getDriverConfig(driverId).enabled;
      this.configStore.updateDriver(driverId, { enabled: nextEnabled });
      this.lastUiNotice = `${driverId} 已${nextEnabled ? "启用" : "停用"}`;
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("save_driver:")) {
      const driverId = actionId.slice("save_driver:".length).trim();
      const cliPathOverride = typeof data.cliPathOverride === "string" ? data.cliPathOverride.trim() : "";
      const defaultModel = typeof data.defaultModel === "string" ? data.defaultModel.trim() : "";
      this.configStore.updateDriver(driverId, { cliPathOverride, defaultModel });
      this.client.setCliPathOverride(driverId, cliPathOverride || null);
      await this.refreshCatalog(true);
      this.lastUiNotice = `已保存 ${driverId} 配置并刷新模型目录`;
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    if (actionId.startsWith("probe_driver:")) {
      const driverId = actionId.slice("probe_driver:".length).trim();
      const started = Date.now();
      const avail = await this.refreshSingleDriver(driverId);
      const elapsed = Date.now() - started;
      const probeText = avail.installed
        ? `✓ ${avail.displayName} (${avail.cliPath})\n  传输: ${avail.supportsAcp ? "ACP v1 + Headless CLI" : "Headless CLI"} · 状态: ${avail.authStatus}\n  详情: ${avail.authDetail}\n  模型数: ${avail.models.length} · 耗时: ${elapsed}ms`
        : `✗ 未检测到 ${avail.displayName} 可执行文件 (${avail.authDetail})`;
      this.lastUiNotice = avail.installed ? `${avail.displayName} 探测完成 (${elapsed}ms)` : `未找到 ${avail.displayName}`;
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
        this.lastUiNotice = `已更新 ${driverId} 环境变量 ${key}（0600 落盘）`;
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
      this.lastUiNotice = `已移除 ${driverId} 环境变量 ${key}`;
      return { ok: true, notice: this.lastUiNotice, state: await this.getConsoleState(false) };
    }

    return { ok: true, notice: "已刷新", state: await this.getConsoleState(false) };
  }

  /** Lightweight A2UI v0.9 fallback card for hosts that render settings in A2UI mode. */
  getSettingsSurface(): unknown[] {
    const cfg = this.configStore.get();
    const installed = this.cachedCatalog.filter((d) => d.installed);
    return [
      {
        version: "v0.9",
        createSurface: { surfaceId: "agent-cli-mcp-settings", catalogId: A2UI_CATALOG_ID },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "agent-cli-mcp-settings",
          components: [
            { id: "root", component: "Column", children: ["title", "sub", "btn-scan"] },
            { id: "title", component: "Text", text: "本地 CLI 引擎", variant: "h3" },
            {
              id: "sub",
              component: "Text",
              text: `默认驱动：${cfg.defaultDriverId} · 权限：${cfg.defaultPermissionProfile} · 已探测 ${installed.length}/${this.cachedCatalog.length || 6} 家 CLI`,
              variant: "caption",
            },
            {
              id: "btn-scan",
              component: "Button",
              label: "重新探测本机 CLI",
              action: { name: "rescan_drivers" },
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
    description: "Check local CLI driver availability and list enabled driver/model targets.",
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
    description: "Switch a live session to another CLI driver/model while preserving worktree and bridging transcript.",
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
