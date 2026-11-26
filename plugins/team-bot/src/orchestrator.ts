// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RunnerClient } from "./mcp-client.ts";
import type { TeamStateStore } from "./state-store.ts";

const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";

export interface BotInboundEvent {
  schemaVersion: number;
  eventId: string;
  type: "command" | "message" | "callback";
  botId: string;
  conversationId: string;
  messageId: string;
  senderId: string;
  command?: string | null;
  args?: string[] | null;
  text?: string | null;
  replyToMessageId?: string | null;
  callbackId?: string | null;
  callbackData?: string | null;
  surfaceId?: string | null;
  actionId?: string | null;
  dataModel?: Record<string, unknown> | null;
  ts: number;
}

export interface BotOutboundMessage {
  schemaVersion: 1;
  botId: string;
  conversationId: string;
  replyToMessageId?: string | null;
  text: string;
  a2ui?: unknown[];
  surfaceUpdate?: { surfaceId: string; rev: number };
  inlineControls?: Array<{ kind: "button"; label: string; callbackData: string }>;
  idempotencyKey: string;
}

export interface UiActionPayload {
  surfaceId?: string;
  actionId?: string;
  dataModel?: Record<string, unknown>;
}

export interface BotSender {
  send(message: BotOutboundMessage): Promise<void>;
}

export interface RoleDefinition {
  displayName: string;
  runner: string;
  target?: string;
  provider?: string;
  model?: string;
  options?: string[];
  isolation?: "none" | "worktree";
  baseRef?: string;
  skill?: string;
}

export interface TeamConfig {
  maxHops: number;
  pollIntervalMs: number;
  turnTimeoutMs: number;
  coordinatorBotId: string;
  roles: Record<string, RoleDefinition>;
}

interface ActiveJobRef {
  conversationId: string;
  botId: string;
  runnerServerId: string;
  jobId: string;
  startedAt: number;
}

interface TurnOutcome {
  status: "done" | "waiting_human" | "failed" | "cancelled";
  text: string;
  structuredOutput: unknown;
  question: string | null;
  externalRef: string | null;
  worktreePath: string | null;
  branch: string | null;
  error: string | null;
}

// Keep outbound text strictly below Tenon's 32 KiB group / 4 KiB DM wire budgets.
const GROUP_CHUNK_BYTES = 28_000;
const DM_CHUNK_BYTES = 3_500;

export function chunkTextByBytes(text: string, maxBytes: number): string[] {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return [text];
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (currentBytes + chBytes > maxBytes && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export interface DefaultAgentEnv {
  runner?: string;
  provider?: string;
  model?: string;
}

export interface DiscoveredRunnerTarget {
  id: string;
  label: string;
  provider: string;
  model: string;
}

export class TeamOrchestrator {
  private readonly config: TeamConfig;
  private readonly baseDir: string;
  private readonly rolesFilePath?: string;
  private readonly runners: RunnerClient;
  private readonly store: TeamStateStore;
  private readonly sender: BotSender;
  private readonly chiefSchema: Record<string, unknown>;
  private readonly reviewSchema: Record<string, unknown>;
  private readonly defaultAgent: DefaultAgentEnv;
  private readonly activeJobs = new Map<string, ActiveJobRef[]>();
  private readonly cancelledConversations = new Set<string>();
  private readonly runnerTargetsCache = new Map<string, DiscoveredRunnerTarget[]>();
  private lastCatalogRefreshAt = 0;
  private lastUiNotice = "";

  constructor(params: {
    config: TeamConfig;
    baseDir: string;
    rolesFilePath?: string;
    runners: RunnerClient;
    store: TeamStateStore;
    sender: BotSender;
    chiefSchema: Record<string, unknown>;
    reviewSchema: Record<string, unknown>;
    defaultAgent?: DefaultAgentEnv;
  }) {
    this.config = params.config;
    this.baseDir = params.baseDir;
    this.rolesFilePath = params.rolesFilePath;
    this.runners = params.runners;
    this.store = params.store;
    this.sender = params.sender;
    this.chiefSchema = params.chiefSchema;
    this.reviewSchema = params.reviewSchema;
    this.defaultAgent = {
      runner: params.defaultAgent?.runner?.trim() || process.env.TENON_DEFAULT_RUNNER?.trim() || undefined,
      provider: params.defaultAgent?.provider?.trim() || process.env.TENON_DEFAULT_PROVIDER?.trim() || undefined,
      model: params.defaultAgent?.model?.trim() || process.env.TENON_DEFAULT_MODEL?.trim() || undefined,
    };
  }

  /**
   * Queries `runner_list_targets` on every bound MCP runner so settings & Web Console dropdowns
   * always display real enabled models from T3 Code / LLM API (zero hardcoded fake models).
   */
  async refreshRunnerCatalog(force = false): Promise<void> {
    const now = Date.now();
    if (!force && this.lastCatalogRefreshAt > 0 && now - this.lastCatalogRefreshAt < 15_000) {
      return;
    }
    const serverIds = this.runners.listServerIds();
    await Promise.all(
      serverIds.map(async (serverId) => {
        try {
          const res = await this.runners.callTool(serverId, "runner_list_targets", {}, 4000);
          const rawTargets = Array.isArray(res.targets) ? res.targets : [];
          const parsed: DiscoveredRunnerTarget[] = [];
          for (const item of rawTargets) {
            if (!item || typeof item !== "object") continue;
            const t = item as Record<string, unknown>;
            const model = typeof t.model === "string" ? t.model.trim() : "";
            const provider = typeof t.provider === "string" ? t.provider.trim() : "";
            const id = typeof t.id === "string" ? t.id.trim() : model;
            const label = typeof t.label === "string" && t.label.trim() ? t.label.trim() : model || id;
            if (!model) continue;
            parsed.push({ id: id || model, label, provider, model });
          }
          this.runnerTargetsCache.set(serverId, parsed);
        } catch {
          // Preserve previous cache if a single runner is momentarily unreachable.
        }
      }),
    );
    this.lastCatalogRefreshAt = Date.now();
  }

  async getUiSurfaceAsync(pageId: string): Promise<unknown[]> {
    if (pageId === "settings") {
      await this.refreshRunnerCatalog(false);
    }
    return this.getUiSurface(pageId);
  }

  async getConsoleSnapshotAsync(): Promise<Record<string, unknown>> {
    await this.refreshRunnerCatalog(false);
    return this.getConsoleSnapshot();
  }

  private resolveRoleExecution(role: RoleDefinition): {
    runner: string;
    provider?: string;
    model?: string;
  } {
    const available = this.runners.listServerIds();
    const runner =
      role.runner?.trim() ||
      this.defaultAgent.runner ||
      available[0] ||
      "t3code";
    const provider = role.provider?.trim() || this.defaultAgent.provider || undefined;
    const model = role.model?.trim() || this.defaultAgent.model || undefined;
    return { runner, provider, model };
  }

  /**
   * Builds a declarative A2UI v0.9 Page Surface for either 'board' or 'settings'.
   */
  getUiSurface(pageId: string): unknown[] {
    if (pageId === "settings") {
      return this.buildSettingsSurface();
    }
    return this.buildBoardSurface();
  }

  /**
   * Handles interactive actions posted from Tenon's native A2UI renderer (e.g. saving role
   * runner/model/maxHops config or refreshing/stopping board jobs) and returns refreshed A2UI.
   */
  async handleUiAction(payload: UiActionPayload): Promise<{ ok: boolean; notice: string; a2ui: unknown[] }> {
    const actionId = typeof payload.actionId === "string" ? payload.actionId.trim() : "";
    const data = payload.dataModel && typeof payload.dataModel === "object" ? payload.dataModel : {};

    if (actionId === "save_settings") {
      const rawMaxHops = Number(data.maxHops);
      if (Number.isInteger(rawMaxHops) && rawMaxHops >= 1 && rawMaxHops <= 12) {
        this.config.maxHops = rawMaxHops;
      }
      const availableRunners = new Set(this.runners.listServerIds());
      for (const [roleId, role] of Object.entries(this.config.roles)) {
        const nextRunner = data[`role_${roleId}_runner`];
        if (typeof nextRunner === "string") {
          const cleanRunner = nextRunner.trim();
          if (cleanRunner === "") {
            role.runner = "";
          } else if (availableRunners.size === 0 || availableRunners.has(cleanRunner)) {
            role.runner = cleanRunner;
          }
        }
        const nextProvider = data[`role_${roleId}_provider`];
        if (typeof nextProvider === "string") {
          role.provider = nextProvider.trim() || undefined;
        }
        const customModel = data[`role_${roleId}_model_custom`];
        const nextModel = data[`role_${roleId}_model`];
        if (typeof customModel === "string" && customModel.trim()) {
          const clean = customModel.trim();
          if (clean.includes("::")) {
            const [prov, slug] = clean.split("::", 2);
            role.provider = prov.trim() || undefined;
            role.model = slug.trim() || undefined;
          } else {
            role.model = clean;
          }
        } else if (typeof nextModel === "string") {
          const clean = nextModel.trim();
          if (!clean) {
            role.model = undefined;
            if (!(typeof nextProvider === "string" && nextProvider.trim())) {
              role.provider = undefined;
            }
          } else if (clean.includes("::")) {
            const [prov, slug] = clean.split("::", 2);
            role.provider = prov.trim() || undefined;
            role.model = slug.trim() || undefined;
          } else {
            role.model = clean;
          }
        }
        const nextIso = data[`role_${roleId}_isolation`];
        if (nextIso === "none" || nextIso === "worktree") {
          role.isolation = nextIso;
        }
      }
      if (this.rolesFilePath) {
        writeFileSync(this.rolesFilePath, JSON.stringify(this.config, null, 2) + "\n", "utf8");
      }
      this.lastUiNotice = "配置已保存，新任务立即生效";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildSettingsSurface() };
    }

    if (actionId === "stop_all_jobs") {
      for (const [convId, jobs] of this.activeJobs.entries()) {
        this.cancelledConversations.add(convId);
        for (const j of jobs) {
          await this.runners.callTool(j.runnerServerId, "runner_cancel_job", { jobId: j.jobId }, 5000).catch(() => {});
        }
      }
      this.activeJobs.clear();
      this.lastUiNotice = "Stopped all running jobs";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "refresh_models") {
      await this.refreshRunnerCatalog(true);
      const total = [...this.runnerTargetsCache.values()].reduce((acc, list) => acc + list.length, 0);
      this.lastUiNotice = `已同步 ${this.runners.listServerIds().length} 个引擎，共发现 ${total} 个真实可用模型`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildSettingsSurface() };
    }

    this.lastUiNotice = "";
    const page = payload.surfaceId === "team-bot-settings" ? "settings" : "board";
    if (page === "settings") {
      await this.refreshRunnerCatalog(true);
    }
    return { ok: true, notice: "已刷新", a2ui: this.getUiSurface(page) };
  }

  /** Returns structured JSON state for the local DSH-style /ui Web Console. */
  getConsoleSnapshot(): Record<string, unknown> {
    const runningJobs = [...this.activeJobs.entries()].flatMap(([convId, jobs]) =>
      jobs.map((j) => ({
        conversationId: convId,
        roleId: j.botId,
        serverId: j.runnerServerId,
        runId: j.jobId,
        startedAt: j.startedAt,
      })),
    );
    return {
      ok: true,
      pluginId: "team-bot",
      status: runningJobs.length > 0 ? "WORKING" : "IDLE",
      notice: this.lastUiNotice,
      maxHops: this.config.maxHops,
      defaultAgent: this.defaultAgent,
      runners: this.runners.listServerIds(),
      targetsByRunner: Object.fromEntries(this.runnerTargetsCache.entries()),
      activeJobs: runningJobs,
      roles: Object.entries(this.config.roles).map(([roleId, r]) => {
        const resolved = this.resolveRoleExecution(r);
        return {
          roleId,
          displayName: r.displayName,
          runner: r.runner,
          effectiveRunner: resolved.runner,
          provider: r.provider ?? "",
          model: r.model ?? "",
          effectiveModel: resolved.model ?? "",
          isolation: r.isolation ?? "none",
        };
      }),
    };
  }

  private buildBoardSurface(): unknown[] {
    const runningJobs = [...this.activeJobs.values()].flat();
    const runnerIds = this.runners.listServerIds();
    const roleIds = Object.keys(this.config.roles);

    const components: Array<Record<string, unknown>> = [
      {
        id: "root",
        component: "Column",
        children: ["summary_card", "roles_card", "actions_row"],
      },
      {
        id: "summary_card",
        component: "Card",
        title: "团队实时看板",
        children: ["state_badge", "kv_running", "kv_runners", "kv_max_hops"],
      },
      {
        id: "state_badge",
        component: "Badge",
        label: { path: "/boardState" },
        tone: runningJobs.length > 0 ? "warning" : "success",
      },
      { id: "kv_running", component: "KeyValue", label: "活跃任务数", value: { path: "/activeJobCount" } },
      { id: "kv_runners", component: "KeyValue", label: "已挂载 Runner", value: { path: "/runners" } },
      { id: "kv_max_hops", component: "KeyValue", label: "最大交接轮数", value: { path: "/maxHops" } },
      {
        id: "roles_card",
        component: "Card",
        title: "团队成员与运行槽位",
        children: roleIds.map((id) => `role_kv_${id}`),
      },
      ...roleIds.map((id) => {
        const r = this.config.roles[id];
        const eff = this.resolveRoleExecution(r);
        const runnerTag = r.runner ? eff.runner : `${eff.runner}（跟随默认）`;
        const modelTag = eff.model ? ` / ${eff.model}` : " / 默认模型";
        return {
          id: `role_kv_${id}`,
          component: "KeyValue",
          label: `@${id}（${r.displayName}）`,
          value: `${runnerTag}${modelTag} · ${r.isolation === "worktree" ? "Worktree 隔离" : "共享工作区"}`,
        };
      }),
      {
        id: "actions_row",
        component: "Row",
        children: runningJobs.length > 0 ? ["btn_refresh", "btn_stop_all"] : ["btn_refresh"],
      },
      { id: "btn_refresh", component: "Button", label: "刷新看板", actionId: "refresh_board", tone: "muted" },
      ...(runningJobs.length > 0
        ? [
            {
              id: "btn_stop_all",
              component: "ConfirmAction",
              label: "停止全部任务",
              confirmPrompt: "确认取消所有运行中任务并中止流水线交接？",
              actionId: "stop_all_jobs",
              tone: "danger",
            },
          ]
        : []),
    ];

    return [
      {
        createSurface: {
          surfaceId: "team-bot-board",
          catalogId: A2UI_CATALOG_ID,
          rootId: "root",
        },
      },
      {
        updateComponents: {
          surfaceId: "team-bot-board",
          components,
        },
      },
      {
        updateDataModel: {
          surfaceId: "team-bot-board",
          value: {
            boardState: this.lastUiNotice || (runningJobs.length > 0 ? "执行中" : "空闲待命"),
            activeJobCount: String(runningJobs.length),
            runners: runnerIds.join(", ") || "未挂载",
            maxHops: String(this.config.maxHops),
          },
        },
      },
    ];
  }

  private buildSettingsSurface(): unknown[] {
    const runnerIds = this.runners.listServerIds();
    const defaultRunnerHint = this.defaultAgent.runner || runnerIds[0] || "自动";
    const defaultModelHint = this.defaultAgent.model || "引擎默认";
    const runnerOptions = [
      { value: "", label: `跟随插件默认（当前：${defaultRunnerHint}）` },
      ...(runnerIds.length > 0 ? runnerIds : ["t3code"]).map((id) => ({
        value: id,
        label: id,
      })),
    ];
    const roleIds = Object.keys(this.config.roles);

    const dataModel: Record<string, unknown> = {
      maxHops: String(this.config.maxHops),
      notice:
        this.lastUiNotice ||
        `未单独指定引擎或模型时，自动继承插件默认设置（引擎：${defaultRunnerHint} · 模型：${defaultModelHint}）`,
    };

    const roleTabs: Array<{ id: string; label: string; child: string }> = [];
    const roleNodes: Array<Record<string, unknown>> = [];
    for (const roleId of roleIds) {
      const r = this.config.roles[roleId];
      const eff = this.resolveRoleExecution(r);
      const currentSelectionKey = r.model
        ? r.provider
          ? `${r.provider}::${r.model}`
          : r.model
        : "";
      const roleModelOptions: Array<{ value: string; label: string; group?: string }> = [
        { value: "", label: `跟随默认模型（${defaultModelHint}）` },
      ];
      const seenValues = new Set<string>([""]);
      // Keep per-role A2UI dropdown compact so multi-role surfaces stay safely within the 24 KiB A2UI wire budget
      // (favorites always come first; full unfiltered catalog is always available in the /ui Web Console).
      const runnersForRole = runnerIds.length > 0 ? runnerIds : [eff.runner];
      const perRunnerCap = runnersForRole.length > 1 ? 14 : 28;
      for (const srvId of runnersForRole) {
        const targets = this.runnerTargetsCache.get(srvId) ?? [];
        let addedForRunner = 0;
        for (const t of targets) {
          if (addedForRunner >= perRunnerCap) break;
          const val = t.provider ? `${t.provider}::${t.model}` : t.model;
          if (!val || seenValues.has(val)) continue;
          seenValues.add(val);
          roleModelOptions.push({ value: val, label: t.label, group: srvId });
          addedForRunner += 1;
        }
      }
      if (currentSelectionKey && !seenValues.has(currentSelectionKey)) {
        const display = r.provider ? `${r.provider} · ${r.model}` : (r.model ?? currentSelectionKey);
        roleModelOptions.push({ value: currentSelectionKey, label: `当前已配置：${display}`, group: eff.runner });
      }
      dataModel[`role_${roleId}_runner`] = r.runner ?? "";
      dataModel[`role_${roleId}_provider`] = r.provider ?? "";
      dataModel[`role_${roleId}_model`] = currentSelectionKey;
      dataModel[`role_${roleId}_model_custom`] = "";
      dataModel[`role_${roleId}_isolation`] = r.isolation ?? "none";

      roleTabs.push({
        id: `tab_${roleId}`,
        label: `@${roleId} · ${r.displayName}`,
        child: `cfg_panel_${roleId}`,
      });
      roleNodes.push(
        {
          id: `cfg_panel_${roleId}`,
          component: "Column",
          children: [
            `cfg_runner_${roleId}`,
            `cfg_model_${roleId}`,
            `cfg_model_custom_${roleId}`,
            `cfg_iso_${roleId}`,
          ],
        },
        {
          id: `cfg_runner_${roleId}`,
          component: "Select",
          label: "执行引擎（Runner MCP）",
          bindingPath: `role_${roleId}_runner`,
          options: runnerOptions,
          defaultValue: r.runner ?? "",
        },
        {
          id: `cfg_model_${roleId}`,
          component: "Select",
          label: "智能体与模型（随上方执行引擎实时过滤，不选即跟随默认）",
          bindingPath: `role_${roleId}_model`,
          filterByPath: `role_${roleId}_runner`,
          options: roleModelOptions,
          defaultValue: currentSelectionKey,
        },
        {
          id: `cfg_model_custom_${roleId}`,
          component: "TextInput",
          label: "自定义模型 ID（可选，填写后覆盖上方下拉）",
          bindingPath: `role_${roleId}_model_custom`,
          placeholder: "留空使用上方下拉模型",
          defaultValue: "",
        },
        {
          id: `cfg_iso_${roleId}`,
          component: "Select",
          label: "工作区隔离模式",
          bindingPath: `role_${roleId}_isolation`,
          options: [
            { value: "none", label: "共享工作区（None）" },
            { value: "worktree", label: "独立 Git Worktree" },
          ],
          defaultValue: r.isolation ?? "none",
        },
      );
    }

    const components: Array<Record<string, unknown>> = [
      {
        id: "root",
        component: "Column",
        children: ["status_callout", "header_card", "roles_tabs_card", "actions_row"],
      },
      {
        id: "status_callout",
        component: "Callout",
        title: "默认继承策略",
        text: { path: "/notice" },
        tone: this.lastUiNotice ? "success" : "muted",
      },
      {
        id: "header_card",
        component: "Card",
        title: "全局编排策略",
        children: ["cfg_max_hops"],
      },
      {
        id: "cfg_max_hops",
        component: "Select",
        label: "单次流水线最大交接轮数",
        bindingPath: "maxHops",
        options: [
          { value: "2", label: "2 轮（轻量单次审查）" },
          { value: "4", label: "4 轮（标准开发 + 审查，推荐）" },
          { value: "6", label: "6 轮（复杂需求多轮返工）" },
          { value: "8", label: "8 轮（深度迭代）" },
          { value: "12", label: "12 轮（上限）" },
        ],
        defaultValue: String(this.config.maxHops),
      },
      {
        id: "roles_tabs_card",
        component: "Card",
        title: "按角色配置引擎与模型",
        children: ["roles_tabs"],
      },
      {
        id: "roles_tabs",
        component: "Tabs",
        tabs: roleTabs,
      },
      ...roleNodes,
      { id: "actions_row", component: "Row", children: ["btn_refresh_models", "btn_save"] },
      { id: "btn_refresh_models", component: "Button", label: "同步真实模型", actionId: "refresh_models", tone: "muted" },
      { id: "btn_save", component: "Button", label: "保存角色配置", actionId: "save_settings", tone: "primary" },
    ];

    return [
      {
        createSurface: {
          surfaceId: "team-bot-settings",
          catalogId: A2UI_CATALOG_ID,
          rootId: "root",
        },
      },
      {
        updateComponents: {
          surfaceId: "team-bot-settings",
          components,
        },
      },
      {
        updateDataModel: {
          surfaceId: "team-bot-settings",
          value: dataModel,
        },
      },
    ];
  }

  private buildPipelineProgressA2ui(params: {
    surfaceId: string;
    phase: string;
    progress: number;
    tone: "primary" | "warning" | "success" | "danger";
    summary: string;
    branch?: string | null;
    running?: boolean;
  }): unknown[] {
    const isRunning = params.running === true;
    const rootChildren = ["badge", "prog", "callout"];
    if (params.branch) rootChildren.push("branch_kv");
    if (isRunning) rootChildren.push("actions_row");

    return [
      {
        createSurface: {
          surfaceId: params.surfaceId,
          catalogId: A2UI_CATALOG_ID,
          rootId: "root",
        },
      },
      {
        updateComponents: {
          surfaceId: params.surfaceId,
          components: [
            {
              id: "root",
              component: "Card",
              title: "Team Pipeline",
              children: rootChildren,
            },
            { id: "badge", component: "Badge", label: { path: "/phase" }, tone: params.tone },
            { id: "prog", component: "Progress", value: { path: "/progress" }, label: { path: "/phase" } },
            {
              id: "callout",
              component: "Callout",
              title: { path: "/phase" },
              text: { path: "/summary" },
              tone: params.tone,
            },
            ...(params.branch
              ? [{ id: "branch_kv", component: "KeyValue", label: "Branch", value: { path: "/branch" } }]
              : []),
            ...(isRunning
              ? [
                  { id: "actions_row", component: "Row", children: ["btn_stop_pipe"] },
                  {
                    id: "btn_stop_pipe",
                    component: "ConfirmAction",
                    label: "停止流水线",
                    confirmPrompt: "确认中止当前协作流水线并取消运行中的任务？",
                    actionId: "stop_pipeline",
                    tone: "danger",
                  },
                ]
              : []),
          ],
        },
      },
      {
        updateDataModel: {
          surfaceId: params.surfaceId,
          value: {
            phase: params.phase,
            progress: params.progress,
            summary: params.summary,
            ...(params.branch ? { branch: params.branch } : {}),
          },
        },
      },
    ];
  }

  async handleEvent(event: BotInboundEvent): Promise<void> {
    // Defense-in-depth echo guard: never react to bot-authored messages even if misrouted.
    if (event.senderId.startsWith("bot:")) {
      return;
    }

    if (event.type === "command") {
      await this.handleCommand(event);
      return;
    }

    if (event.type === "callback") {
      const action = (event.actionId ?? event.callbackData ?? "").trim();
      if (action === "stop_pipeline") {
        await this.handleCommand({
          ...event,
          type: "command",
          command: "stop",
          args: [],
        });
        return;
      }
      await this.emit(
        event.botId,
        event.conversationId,
        `已收到回调操作: \`${action}\``,
        event.messageId,
        `${event.eventId}:cb`,
      );
      return;
    }

    const text = (event.text ?? "").trim();
    if (!text) return;

    // Allow slash commands delivered inside plain message text as well.
    if (text.startsWith("/")) {
      const parts = text.slice(1).trim().split(/\s+/);
      const command = parts[0]?.toLowerCase() ?? "";
      const args = parts.slice(1);
      await this.handleCommand({ ...event, type: "command", command, args });
      return;
    }

    const roleId = this.resolveTargetBotId(event.botId);
    if (!roleId) {
      await this.emit(
        this.config.coordinatorBotId,
        event.conversationId,
        `未知角色 \`${event.botId}\`。使用 \`/bots\` 查看可用角色。`,
        event.messageId,
        `${event.eventId}:unknown`,
      );
      return;
    }

    if (roleId === this.config.coordinatorBotId) {
      await this.runChiefFlow(event, text);
    } else {
      await this.runSingleRoleFlow(event, roleId, text);
    }
  }

  private resolveTargetBotId(botId: string): string | null {
    if (this.config.roles[botId]) return botId;
    return null;
  }

  private async handleCommand(event: BotInboundEvent): Promise<void> {
    const cmd = (event.command ?? "").trim().toLowerCase();
    const args = event.args ?? [];
    const replyBot = this.resolveTargetBotId(event.botId) ?? this.config.coordinatorBotId;

    switch (cmd) {
      case "bots": {
        const healthEntries = await Promise.all(
          this.runners.listServerIds().map(async (serverId) => {
            try {
              const res = await this.runners.callTool(serverId, "runner_list_targets", {}, 8000);
              return [serverId, res.healthy === true ? "online" : `degraded (${String(res.detail ?? "")})`] as const;
            } catch (err) {
              return [serverId, `offline (${err instanceof Error ? err.message : String(err)})`] as const;
            }
          }),
        );
        const healthMap = new Map(healthEntries);
        const sessions = new Map(
          this.store.listRoleSessions(event.conversationId).map((s) => [s.botId, s.sessionId]),
        );
        const lines = ["**团队角色清单**"];
        for (const [id, role] of Object.entries(this.config.roles)) {
          const runnerState = healthMap.get(role.runner) ?? "unconfigured";
          const sess = sessions.get(id) ?? "未启动";
          lines.push(
            `- \`@${id}\` (${role.displayName}) · runner=\`${role.runner}\` [${runnerState}] · isolation=\`${role.isolation ?? "none"}\` · session=\`${sess}\``,
          );
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:bots`);
        return;
      }

      case "use": {
        const project = args.join(" ").trim();
        if (!project) {
          const cur = this.store.getConversationSettings(event.conversationId).projectPath;
          const desc = cur ? `当前已绑定目录：\`${cur}\`` : "当前为无目录模式（默认 Scratch，无需绑定目录即可直接对话）";
          await this.emit(
            replyBot,
            event.conversationId,
            `${desc}\n用法：\`/use <项目路径或 T3 Project ID>\` 绑定目录，或 \`/use off\` 切回无目录模式。`,
            event.messageId,
            `${event.eventId}:use-help`,
          );
          return;
        }
        const lowered = project.toLowerCase();
        if (lowered === "off" || lowered === "none" || lowered === "clear") {
          this.store.setProjectPath(event.conversationId, null);
          await this.emit(
            replyBot,
            event.conversationId,
            "已解除目录绑定，恢复无目录（Scratch）模式（已重置旧角色会话）。",
            event.messageId,
            `${event.eventId}:use-clear`,
          );
          return;
        }
        this.store.setProjectPath(event.conversationId, project);
        await this.emit(
          replyBot,
          event.conversationId,
          `已将当前会话绑定到项目：\`${project}\`（已重置旧角色会话）。`,
          event.messageId,
          `${event.eventId}:use-ok`,
        );
        return;
      }

      case "unuse": {
        this.store.setProjectPath(event.conversationId, null);
        await this.emit(
          replyBot,
          event.conversationId,
          "已解除目录绑定，恢复无目录（Scratch）模式（已重置旧角色会话）。",
          event.messageId,
          `${event.eventId}:unuse-ok`,
        );
        return;
      }

      case "new": {
        const target = args[0]?.replace(/^@/, "").trim();
        if (target && !this.config.roles[target]) {
          await this.emit(
            replyBot,
            event.conversationId,
            `未知角色 \`${target}\`。`,
            event.messageId,
            `${event.eventId}:new-err`,
          );
          return;
        }
        const cleared = this.store.clearRoleSession(event.conversationId, target || undefined);
        const scope = target ? `角色 \`@${target}\`` : "全部角色";
        await this.emit(
          replyBot,
          event.conversationId,
          `已重置${scope}会话（清理 ${cleared} 条旧绑定），下次发言将开启新线程。`,
          event.messageId,
          `${event.eventId}:new-ok`,
        );
        return;
      }

      case "mode": {
        const next = args[0]?.trim().toLowerCase();
        if (next !== "mention" && next !== "chief") {
          const cur = this.store.getConversationSettings(event.conversationId).mode;
          await this.emit(
            replyBot,
            event.conversationId,
            `当前模式：\`${cur}\`。可用：\`/mode mention\` 或 \`/mode chief\``,
            event.messageId,
            `${event.eventId}:mode-help`,
          );
          return;
        }
        this.store.setMode(event.conversationId, next);
        await this.emit(
          replyBot,
          event.conversationId,
          `已切换群触发模式为：\`${next}\``,
          event.messageId,
          `${event.eventId}:mode-ok`,
        );
        return;
      }

      case "status": {
        const settings = this.store.getConversationSettings(event.conversationId);
        const jobs = this.activeJobs.get(event.conversationId) ?? [];
        const lines = [
          `**当前会话状态**`,
          `- 工作目录：${settings.projectPath ? `\`${settings.projectPath}\`` : "无（默认 Scratch 模式；仅需操作代码仓时用 `/use <路径>`）"}`,
          `- 触发模式：\`${settings.mode}\``,
          `- 运行中任务：${jobs.length}`,
        ];
        for (const j of jobs) {
          lines.push(`  - \`@${j.botId}\` · runner=\`${j.runnerServerId}\` · job=\`${j.jobId}\``);
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:status`);
        return;
      }

      case "stop": {
        this.cancelledConversations.add(event.conversationId);
        const jobs = [...(this.activeJobs.get(event.conversationId) ?? [])];
        if (jobs.length === 0) {
          await this.emit(
            replyBot,
            event.conversationId,
            "当前没有运行中的任务（已置停机标志）。",
            event.messageId,
            `${event.eventId}:stop-empty`,
          );
          return;
        }
        const notes: string[] = [];
        for (const j of jobs) {
          try {
            const res = await this.runners.callTool(j.runnerServerId, "runner_cancel_job", { jobId: j.jobId }, 8000);
            const ref = typeof res.externalRef === "string" ? ` (${res.externalRef})` : "";
            const honest = res.backendStopGuaranteed === false ? "，注：已熔断后续交棒，底层远端回合可能仍在收尾" : "";
            notes.push(`- 已中止 \`@${j.botId}\` job=\`${j.jobId}\`${honest}${ref}`);
          } catch (err) {
            notes.push(`- 中止 \`@${j.botId}\` 失败：${err instanceof Error ? err.message : String(err)}`);
          }
        }
        this.activeJobs.delete(event.conversationId);
        await this.emit(
          replyBot,
          event.conversationId,
          `已触发熔断停止：\n${notes.join("\n")}`,
          event.messageId,
          `${event.eventId}:stop-ok`,
        );
        return;
      }

      default:
        await this.emit(
          replyBot,
          event.conversationId,
          `未知命令 \`/${cmd}\`。支持：\`/bots\` \`/use\` \`/unuse\` \`/new\` \`/status\` \`/stop\` \`/mode\``,
          event.messageId,
          `${event.eventId}:cmd-unknown`,
        );
    }
  }

  private async runSingleRoleFlow(event: BotInboundEvent, roleId: string, prompt: string): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    const project = this.store.getConversationSettings(event.conversationId).projectPath;

    const outcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      roleId,
      project,
      prompt: this.withSkill(roleId, prompt),
    });
    await this.reportOutcome(roleId, event.conversationId, event.messageId, `${event.eventId}:single`, outcome);
  }

  private async runChiefFlow(event: BotInboundEvent, userText: string): Promise<void> {
    const chiefId = this.config.coordinatorBotId;
    this.cancelledConversations.delete(event.conversationId);

    const project = this.store.getConversationSettings(event.conversationId).projectPath;

    const availableRoles = Object.keys(this.config.roles).filter((r) => r !== chiefId);
    const chiefPrompt = [
      this.withSkill(chiefId, ""),
      `Available specialist roles: ${availableRoles.join(", ")}`,
      `Bound project: ${project ?? "None (scratch / no directory bound)"}`,
      `User request:\n${userText}`,
      `IMPORTANT: Do NOT edit files or perform the coding task yourself. Return ONLY your routing decision matching the JSON schema.`,
    ].join("\n\n");

    const planOutcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      roleId: chiefId,
      project,
      prompt: chiefPrompt,
      outputSchema: this.chiefSchema,
    });

    if (this.cancelledConversations.has(event.conversationId)) return;

    if (planOutcome.status !== "done") {
      await this.reportOutcome(chiefId, event.conversationId, event.messageId, `${event.eventId}:plan-err`, planOutcome);
      return;
    }

    const plan =
      planOutcome.structuredOutput && typeof planOutcome.structuredOutput === "object"
        ? (planOutcome.structuredOutput as Record<string, unknown>)
        : null;

    const action = typeof plan?.action === "string" ? plan.action : "direct_reply";
    const chiefReply = typeof plan?.reply === "string" && plan.reply.trim() ? plan.reply.trim() : planOutcome.text;

    if (action === "direct_reply") {
      await this.emit(chiefId, event.conversationId, chiefReply, event.messageId, `${event.eventId}:direct`);
      return;
    }

    if (action === "ask_user") {
      const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : chiefReply;
      await this.emit(chiefId, event.conversationId, `需要你确认：\n${q}`, event.messageId, `${event.eventId}:ask`);
      return;
    }

    const taskPrompt =
      typeof plan?.task_prompt === "string" && plan.task_prompt.trim()
        ? plan.task_prompt.trim()
        : userText;

    if (action === "dispatch") {
      const targetRole =
        typeof plan?.target_role === "string" && this.config.roles[plan.target_role]
          ? plan.target_role
          : availableRoles[0];
      if (!targetRole) {
        await this.emit(chiefId, event.conversationId, chiefReply, event.messageId, `${event.eventId}:no-worker`);
        return;
      }
      await this.emit(
        chiefId,
        event.conversationId,
        `${chiefReply}\n→ 派单给 \`@${targetRole}\` 执行中…`,
        event.messageId,
        `${event.eventId}:dispatch-ack`,
      );
      const workerOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        roleId: targetRole,
        project,
        prompt: this.withSkill(targetRole, taskPrompt),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;
      await this.reportOutcome(targetRole, event.conversationId, event.messageId, `${event.eventId}:worker`, workerOutcome);
      return;
    }

    // Pipeline mode: coder -> reviewer loop bounded strictly by config.maxHops.
    const coderRole = this.config.roles.coder ? "coder" : availableRoles[0];
    const reviewerRole = this.config.roles.reviewer ? "reviewer" : null;
    if (!coderRole) {
      await this.emit(chiefId, event.conversationId, chiefReply, event.messageId, `${event.eventId}:no-coder`);
      return;
    }

    const pipelineSurfaceId = `pipe-${event.eventId}`;
    let pipelineRev = 1;
    await this.emit(
      chiefId,
      event.conversationId,
      `${chiefReply}\n→ 启动协作流水线：\`@${coderRole}\`${reviewerRole ? ` → \`@${reviewerRole}\`` : ""}（上限 ${this.config.maxHops} 棒）`,
      event.messageId,
      `${event.eventId}:pipe-ack`,
      {
        a2ui: this.buildPipelineProgressA2ui({
          surfaceId: pipelineSurfaceId,
          phase: `Running @${coderRole}`,
          progress: 25,
          tone: "primary",
          summary: chiefReply,
          running: true,
        }),
        surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
      },
    );

    let hops = 0;
    let currentPrompt = taskPrompt;
    let lastCoderSummary = "";
    let lastWorktreePath: string | null = null;
    let finalVerdict = "DONE";

    while (hops < this.config.maxHops) {
      if (this.cancelledConversations.has(event.conversationId)) return;

      hops += 1;
      const coderOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        roleId: coderRole,
        project,
        prompt: this.withSkill(coderRole, currentPrompt),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      await this.reportOutcome(
        coderRole,
        event.conversationId,
        event.messageId,
        `${event.eventId}:hop-${hops}-coder`,
        coderOutcome,
      );

      if (coderOutcome.status !== "done") {
        finalVerdict = `STOPPED (${coderOutcome.status})`;
        break;
      }

      lastCoderSummary = coderOutcome.text;
      lastWorktreePath = coderOutcome.worktreePath ?? lastWorktreePath;

      if (!reviewerRole || hops >= this.config.maxHops) {
        finalVerdict = reviewerRole ? "HALTED_MAX_HOPS" : "DONE";
        break;
      }

      hops += 1;
      const reviewPrompt = [
        `Original user task:\n${userText}`,
        `Coder summary:\n${lastCoderSummary}`,
        lastWorktreePath
          ? `Worktree path to inspect: ${lastWorktreePath}`
          : project
            ? `Project path: ${project}`
            : `Workspace: None (scratch mode)`,
        `Inspect the actual changes and return structured PASS/REJECT verdict.`,
      ].join("\n\n");

      const reviewOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        roleId: reviewerRole,
        project,
        prompt: this.withSkill(reviewerRole, reviewPrompt),
        outputSchema: this.reviewSchema,
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      if (reviewOutcome.status !== "done") {
        await this.reportOutcome(
          reviewerRole,
          event.conversationId,
          event.messageId,
          `${event.eventId}:hop-${hops}-rev-err`,
          reviewOutcome,
        );
        finalVerdict = `REVIEW_ERROR (${reviewOutcome.status})`;
        break;
      }

      const verdictObj =
        reviewOutcome.structuredOutput && typeof reviewOutcome.structuredOutput === "object"
          ? (reviewOutcome.structuredOutput as Record<string, unknown>)
          : null;
      const verdict = verdictObj?.verdict === "PASS" ? "PASS" : "REJECT";
      const summary =
        typeof verdictObj?.summary === "string" && verdictObj.summary.trim()
          ? verdictObj.summary.trim()
          : reviewOutcome.text;
      const issues = Array.isArray(verdictObj?.issues)
        ? verdictObj.issues.filter((i): i is string => typeof i === "string")
        : [];

      const reviewMsg = [
        `**审查结论：${verdict}**`,
        summary,
        ...(issues.length > 0 ? ["问题清单：", ...issues.map((i) => `- ${i}`)] : []),
      ].join("\n");
      await this.emit(
        reviewerRole,
        event.conversationId,
        reviewMsg,
        event.messageId,
        `${event.eventId}:hop-${hops}-rev`,
      );

      if (verdict === "PASS") {
        finalVerdict = "PASS";
        break;
      }

      if (hops >= this.config.maxHops) {
        finalVerdict = "HALTED_MAX_HOPS";
        break;
      }

      currentPrompt = [
        `Reviewer rejected the previous change. Please fix all reported issues and re-verify:`,
        ...issues.map((i) => `- ${i}`),
        summary ? `Reviewer summary: ${summary}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    }

    if (this.cancelledConversations.has(event.conversationId)) return;

    const closing =
      finalVerdict === "HALTED_MAX_HOPS"
        ? `协作已达最大交棒上限（${this.config.maxHops} 棒）自动熔断。请人工核查${lastWorktreePath ? ` \`${lastWorktreePath}\`` : ""} 后决定下一步。`
        : `协作结束（状态：\`${finalVerdict}\`，共 ${hops} 棒）。${lastWorktreePath ? `\n工作区：\`${lastWorktreePath}\`` : ""}`;

    pipelineRev += 1;
    await this.emit(
      chiefId,
      event.conversationId,
      closing,
      event.messageId,
      `${event.eventId}:pipe-close`,
      {
        a2ui: this.buildPipelineProgressA2ui({
          surfaceId: pipelineSurfaceId,
          phase: finalVerdict,
          progress: 100,
          tone: finalVerdict === "PASS" || finalVerdict === "DONE" ? "success" : "warning",
          summary: closing,
          branch: lastWorktreePath,
        }),
        surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
      },
    );
  }

  private async executeRoleTurn(params: {
    conversationId: string;
    roleId: string;
    project: string | null;
    prompt: string;
    outputSchema?: Record<string, unknown>;
  }): Promise<TurnOutcome> {
    const role = this.config.roles[params.roleId];
    if (!role) {
      return {
        status: "failed",
        text: "",
        structuredOutput: null,
        question: null,
        externalRef: null,
        worktreePath: null,
        branch: null,
        error: `role "${params.roleId}" not found`,
      };
    }

    const resolved = this.resolveRoleExecution(role);
    let binding = this.store.getRoleSession(params.conversationId, params.roleId);
    // Hot-swap support: if roles.json or host default switched this role to another runner server, open a fresh session.
    if (binding && binding.runnerServerId !== resolved.runner) {
      binding = null;
    }

    try {
      if (!binding) {
        const useWorktree = Boolean(params.project) && role.isolation === "worktree";
        const opened = await this.runners.callTool(resolved.runner, "runner_open_session", {
          ...(params.project ? { project: params.project } : {}),
          target: role.target,
          provider: resolved.provider,
          model: resolved.model,
          options: role.options,
          title: `${params.roleId} · ${params.conversationId}`,
          isolation: useWorktree
            ? { mode: "worktree", baseRef: role.baseRef ?? "main" }
            : { mode: "none" },
        });
        const sessionId = String(opened.sessionId ?? "");
        if (!sessionId) throw new Error(`runner "${resolved.runner}" returned empty sessionId`);
        this.store.saveRoleSession(params.conversationId, params.roleId, resolved.runner, sessionId);
        binding = this.store.getRoleSession(params.conversationId, params.roleId)!;
      }

      const started = await this.runners.callTool(resolved.runner, "runner_start_turn", {
        sessionId: binding.sessionId,
        prompt: params.prompt,
        ...(params.outputSchema ? { outputSchema: params.outputSchema } : {}),
      });
      const jobId = String(started.jobId ?? "");
      if (!jobId) throw new Error(`runner "${resolved.runner}" returned empty jobId`);

      const jobRef: ActiveJobRef = {
        conversationId: params.conversationId,
        botId: params.roleId,
        runnerServerId: resolved.runner,
        jobId,
        startedAt: Date.now(),
      };
      this.trackActiveJob(jobRef);

      const deadline = Date.now() + this.config.turnTimeoutMs;
      try {
        while (Date.now() < deadline) {
          if (this.cancelledConversations.has(params.conversationId)) {
            return {
              status: "cancelled",
              text: "",
              structuredOutput: null,
              question: null,
              externalRef: null,
              worktreePath: null,
              branch: null,
              error: null,
            };
          }
          const polled = await this.runners.callTool(resolved.runner, "runner_poll_job", { jobId });
          const status = String(polled.status ?? "failed");
          if (status !== "running") {
            return {
              status:
                status === "done" || status === "waiting_human" || status === "cancelled"
                  ? status
                  : "failed",
              text: typeof polled.text === "string" ? polled.text : "",
              structuredOutput: polled.structuredOutput ?? null,
              question: typeof polled.question === "string" ? polled.question : null,
              externalRef: typeof polled.externalRef === "string" ? polled.externalRef : null,
              worktreePath: typeof polled.worktreePath === "string" ? polled.worktreePath : null,
              branch: typeof polled.branch === "string" ? polled.branch : null,
              error: typeof polled.error === "string" ? polled.error : null,
            };
          }
          await new Promise((r) => setTimeout(r, this.config.pollIntervalMs));
        }

        await this.runners.callTool(resolved.runner, "runner_cancel_job", { jobId }).catch(() => {});
        return {
          status: "failed",
          text: "",
          structuredOutput: null,
          question: null,
          externalRef: null,
          worktreePath: null,
          branch: null,
          error: `turn timed out after ${this.config.turnTimeoutMs}ms`,
        };
      } finally {
        this.untrackActiveJob(jobRef);
      }
    } catch (err) {
      return {
        status: "failed",
        text: "",
        structuredOutput: null,
        question: null,
        externalRef: null,
        worktreePath: null,
        branch: null,
        error: `runner "${resolved.runner}" error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private async reportOutcome(
    botId: string,
    conversationId: string,
    replyToMessageId: string,
    keyBase: string,
    outcome: TurnOutcome,
  ): Promise<void> {
    if (outcome.status === "cancelled") return;
    if (outcome.status === "waiting_human") {
      const linkLine = outcome.externalRef ? `\n线程链接：${outcome.externalRef}` : "";
      await this.emit(
        botId,
        conversationId,
        `任务正在等待人工响应：${outcome.question ?? ""}${linkLine}`,
        replyToMessageId,
        `${keyBase}:wait`,
      );
      return;
    }
    if (outcome.status === "failed") {
      await this.emit(
        botId,
        conversationId,
        `执行失败：${outcome.error ?? "unknown error"}`,
        replyToMessageId,
        `${keyBase}:fail`,
      );
      return;
    }
    const suffixParts: string[] = [];
    if (outcome.branch) suffixParts.push(`branch: \`${outcome.branch}\``);
    if (outcome.externalRef) suffixParts.push(`thread: ${outcome.externalRef}`);
    const body =
      suffixParts.length > 0
        ? `${outcome.text}\n\n_${suffixParts.join(" · ")}_`
        : outcome.text || "（完成，无文本输出）";
    await this.emit(botId, conversationId, body, replyToMessageId, `${keyBase}:ok`);
  }

  private async emit(
    botId: string,
    conversationId: string,
    text: string,
    replyToMessageId: string | null,
    keySeed: string,
    extras?: {
      a2ui?: unknown[];
      surfaceUpdate?: { surfaceId: string; rev: number };
      inlineControls?: Array<{ kind: "button"; label: string; callbackData: string }>;
    },
  ): Promise<void> {
    const budget = conversationId.startsWith("group:") ? GROUP_CHUNK_BYTES : DM_CHUNK_BYTES;
    const chunks = chunkTextByBytes(text, budget);
    for (let i = 0; i < chunks.length; i++) {
      const partText = chunks.length > 1 ? `[${i + 1}/${chunks.length}]\n${chunks[i]}` : chunks[i];
      const idempotencyKey = createHash("sha256")
        .update(`${keySeed}|${botId}|${conversationId}|${i}`)
        .digest("hex")
        .slice(0, 32);
      await this.sender.send({
        schemaVersion: 1,
        botId,
        conversationId,
        replyToMessageId: i === 0 ? replyToMessageId : null,
        text: partText,
        ...(i === 0 && extras?.a2ui ? { a2ui: extras.a2ui } : {}),
        ...(i === 0 && extras?.surfaceUpdate ? { surfaceUpdate: extras.surfaceUpdate } : {}),
        ...(i === 0 && extras?.inlineControls ? { inlineControls: extras.inlineControls } : {}),
        idempotencyKey,
      });
    }
  }

  private withSkill(roleId: string, body: string): string {
    const skillPath = this.config.roles[roleId]?.skill;
    if (!skillPath) return body;
    const full = resolve(this.baseDir, skillPath);
    if (!existsSync(full)) return body;
    const skillText = readFileSync(full, "utf8").trim();
    return body ? `${skillText}\n\n---\n\n${body}` : skillText;
  }

  private trackActiveJob(ref: ActiveJobRef): void {
    const list = this.activeJobs.get(ref.conversationId) ?? [];
    list.push(ref);
    this.activeJobs.set(ref.conversationId, list);
  }

  private untrackActiveJob(ref: ActiveJobRef): void {
    const list = this.activeJobs.get(ref.conversationId);
    if (!list) return;
    const next = list.filter((item) => item.jobId !== ref.jobId);
    if (next.length === 0) {
      this.activeJobs.delete(ref.conversationId);
    } else {
      this.activeJobs.set(ref.conversationId, next);
    }
  }
}
