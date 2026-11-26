// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import type { RunnerClient } from "./mcp-client.ts";
import { TeamPromptStore } from "./prompt-store.ts";
import type { TaskLane, TaskRunRecord, TeamStateStore } from "./state-store.ts";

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
  runId?: string;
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

export interface AgentOptionEntry {
  key: string; // "runner::provider" or "runner"
  runner: string;
  provider: string;
  label: string;
  models: Array<{
    value: string; // "provider::model" or "model"
    model: string;
    label: string;
    favorite: boolean;
  }>;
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

function summarizeTitle(raw: string): string {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  if (!oneLine) return "未命名任务";
  return oneLine.length > 48 ? `${oneLine.slice(0, 47)}…` : oneLine;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function isHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return raw.startsWith("http://") || raw.startsWith("https://");
}

function extractProviderAndModelLabels(target: DiscoveredRunnerTarget): {
  providerLabel: string;
  modelLabel: string;
  favorite: boolean;
} {
  const raw = target.label.trim();
  const favorite = raw.startsWith("★");
  const clean = favorite ? raw.slice(1).trim() : raw;
  const sepIdx = clean.indexOf("·");
  if (sepIdx > 0) {
    const provPart = clean.slice(0, sepIdx).trim();
    const modelPart = clean.slice(sepIdx + 1).trim();
    return {
      providerLabel: provPart || target.provider || "默认",
      modelLabel: `${favorite ? "★ " : ""}${modelPart || target.model}`,
      favorite,
    };
  }
  return {
    providerLabel: target.provider || "默认",
    modelLabel: `${favorite ? "★ " : ""}${clean || target.model}`,
    favorite,
  };
}

export class TeamOrchestrator {
  private readonly config: TeamConfig;
  private readonly baseDir: string;
  private readonly rolesFilePath?: string;
  private readonly promptStore: TeamPromptStore;
  private readonly runners: RunnerClient;
  private readonly store: TeamStateStore;
  private readonly sender: BotSender;
  private readonly chiefSchema: Record<string, unknown>;
  private readonly reviewSchema: Record<string, unknown>;
  private readonly defaultAgent: DefaultAgentEnv;
  private readonly activeJobs = new Map<string, ActiveJobRef[]>();
  private readonly cancelledConversations = new Set<string>();
  private readonly runnerTargetsCache = new Map<string, DiscoveredRunnerTarget[]>();
  private readonly runnerDefaultSelectionCache = new Map<string, { provider?: string; model?: string }>();
  private lastCatalogRefreshAt = 0;
  private lastUiNotice = "";

  constructor(params: {
    config: TeamConfig;
    baseDir: string;
    rolesFilePath?: string;
    promptsFilePath?: string;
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
    this.promptStore = new TeamPromptStore({
      baseDir: params.baseDir,
      storeFilePath: params.promptsFilePath,
    });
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
          if (res.defaultSelection && typeof res.defaultSelection === "object") {
            const ds = res.defaultSelection as Record<string, unknown>;
            const dp = typeof ds.provider === "string" ? ds.provider.trim() : "";
            const dm = typeof ds.model === "string" ? ds.model.trim() : "";
            if (dp || dm) {
              this.runnerDefaultSelectionCache.set(serverId, {
                provider: dp || undefined,
                model: dm || undefined,
              });
            }
          }
        } catch {
          // Preserve previous cache if a single runner is momentarily unreachable.
        }
      }),
    );
    this.lastCatalogRefreshAt = Date.now();
  }

  /**
   * Builds unified 2-level Agent -> Model catalog across all bound MCP runners.
   * Each Agent corresponds to one real provider (e.g. OpenCode, Antigravity, Codex)
   * or a providerless runner server (e.g. fast-llm).
   */
  getUnifiedAgentCatalog(): AgentOptionEntry[] {
    const runnerIds = this.runners.listServerIds();
    const multiRunner = runnerIds.length > 1;
    const byAgentKey = new Map<string, AgentOptionEntry>();

    for (const runnerId of runnerIds) {
      const targets = this.runnerTargetsCache.get(runnerId) ?? [];
      if (targets.length === 0) {
        byAgentKey.set(runnerId, {
          key: runnerId,
          runner: runnerId,
          provider: "",
          label: runnerId,
          models: [],
        });
        continue;
      }
      for (const t of targets) {
        const prov = t.provider.trim();
        const key = prov ? `${runnerId}::${prov}` : runnerId;
        const { providerLabel, modelLabel, favorite } = extractProviderAndModelLabels(t);
        let entry = byAgentKey.get(key);
        if (!entry) {
          const agentLabel = prov
            ? multiRunner
              ? `${providerLabel}（${runnerId}）`
              : providerLabel
            : runnerId;
          entry = {
            key,
            runner: runnerId,
            provider: prov,
            label: agentLabel,
            models: [],
          };
          byAgentKey.set(key, entry);
        }
        const value = prov ? `${prov}::${t.model}` : t.model;
        if (!entry.models.some((m) => m.value === value)) {
          entry.models.push({ value, model: t.model, label: modelLabel, favorite });
        }
      }
    }

    for (const entry of byAgentKey.values()) {
      entry.models.sort((a, b) => Number(b.favorite) - Number(a.favorite));
    }
    return [...byAgentKey.values()];
  }

  async getUiSurfaceAsync(pageId: string): Promise<unknown[]> {
    if (pageId === "settings" || pageId === "board") {
      await this.refreshRunnerCatalog(false);
    }
    return this.getUiSurface(pageId);
  }

  async getConsoleSnapshotAsync(): Promise<Record<string, unknown>> {
    await this.refreshRunnerCatalog(false);
    return this.getConsoleSnapshot();
  }

  private getEffectiveDefaultSummary(): string {
    const runnerIds = this.runners.listServerIds();
    const runner = this.defaultAgent.runner || runnerIds[0] || "t3code";
    const runnerDef = this.runnerDefaultSelectionCache.get(runner);
    const provider = this.defaultAgent.provider || runnerDef?.provider;
    const model = this.defaultAgent.model || runnerDef?.model;
    const catalog = this.getUnifiedAgentCatalog();
    const agentKey = provider ? `${runner}::${provider}` : runner;
    const matchedAgent = catalog.find((a) => a.key === agentKey);
    const agentName = matchedAgent?.label || provider || runner;
    const matchedModel = matchedAgent?.models.find(
      (m) => m.model === model || m.value === (provider ? `${provider}::${model}` : model),
    );
    const modelName = matchedModel?.label || model || "引擎默认模型";
    return `${agentName} · ${modelName}`;
  }

  private resolveRoleExecution(role: RoleDefinition): {
    runner: string;
    provider?: string;
    model?: string;
    isOverridden: boolean;
    displayLabel: string;
  } {
    const available = this.runners.listServerIds();
    const runner =
      role.runner?.trim() ||
      this.defaultAgent.runner ||
      available[0] ||
      "t3code";
    const runnerDef = this.runnerDefaultSelectionCache.get(runner);
    const explicitProvider = role.provider?.trim() || this.defaultAgent.provider || undefined;
    const explicitModel = role.model?.trim() || this.defaultAgent.model || undefined;
    const displayProvider = explicitProvider || runnerDef?.provider;
    const displayModel = explicitModel || runnerDef?.model;
    const isOverridden = Boolean(role.runner?.trim() || role.provider?.trim() || role.model?.trim());
    const catalog = this.getUnifiedAgentCatalog();
    const agentKey = displayProvider ? `${runner}::${displayProvider}` : runner;
    const matchedAgent = catalog.find((a) => a.key === agentKey);
    const agentName = matchedAgent?.label || displayProvider || runner;
    const matchedModel = matchedAgent?.models.find(
      (m) => m.model === displayModel || m.value === (displayProvider ? `${displayProvider}::${displayModel}` : displayModel),
    );
    const modelName = matchedModel?.label || displayModel || "引擎默认模型";
    return {
      runner,
      provider: explicitProvider,
      model: explicitModel,
      isOverridden,
      displayLabel: `${agentName} · ${modelName}`,
    };
  }

  /**
   * Builds a declarative A2UI v0.9 Page Surface for 'board', 'prompts', or 'settings'.
   */
  getUiSurface(pageId: string): unknown[] {
    if (pageId === "settings") {
      return this.buildSettingsSurface();
    }
    if (pageId === "prompts") {
      return this.buildPromptsSurface();
    }
    return this.buildBoardSurface();
  }

  /**
   * Handles interactive actions posted from Tenon's native A2UI renderer or /ui Web Console
   * and returns the refreshed A2UI surface.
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
        const nextAgent = data[`role_${roleId}_agent`];
        if (typeof nextAgent === "string") {
          const cleanAgent = nextAgent.trim();
          if (!cleanAgent) {
            role.runner = "";
            role.provider = undefined;
          } else if (cleanAgent.includes("::")) {
            const [srv, prov] = cleanAgent.split("::", 2);
            const cleanSrv = srv.trim();
            if (availableRunners.size === 0 || availableRunners.has(cleanSrv)) {
              role.runner = cleanSrv;
            }
            role.provider = prov.trim() || undefined;
          } else {
            if (availableRunners.size === 0 || availableRunners.has(cleanAgent)) {
              role.runner = cleanAgent;
            }
            role.provider = undefined;
          }
        } else {
          // Legacy backward-compatible runner + provider fields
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
        }

        const customModel = data[`role_${roleId}_model_custom`];
        const nextModel = data[`role_${roleId}_model`];
        if (typeof customModel === "string" && customModel.trim()) {
          const clean = customModel.trim();
          if (clean.includes("::")) {
            const [prov, slug] = clean.split("::", 2);
            role.provider = prov.trim() || role.provider;
            role.model = slug.trim() || undefined;
          } else {
            role.model = clean;
          }
        } else if (typeof nextModel === "string") {
          const clean = nextModel.trim();
          if (!clean) {
            role.model = undefined;
          } else if (clean.includes("::")) {
            const [prov, slug] = clean.split("::", 2);
            role.provider = prov.trim() || role.provider;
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
      this.lastUiNotice = "角色配置已保存，新任务立即生效";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildSettingsSurface() };
    }

    if (actionId === "save_prompts") {
      if (typeof data.autoReadRepoAgentsMd === "boolean") {
        this.promptStore.setAutoReadRepoAgentsMd(data.autoReadRepoAgentsMd);
      }
      const allSkills = this.promptStore.listAllSkills();
      for (const [roleId, role] of Object.entries(this.config.roles)) {
        const rawPrompt = data[`prompt_${roleId}`];
        if (typeof rawPrompt === "string") {
          const def = this.promptStore.getDefaultRolePrompt(role.skill);
          this.promptStore.updateRolePrompt(roleId, rawPrompt, def);
        }
        if (Array.isArray(data[`skills_${roleId}`])) {
          const ids = (data[`skills_${roleId}`] as unknown[]).filter(
            (x): x is string => typeof x === "string",
          );
          this.promptStore.setRoleSkills(roleId, ids);
        } else {
          // A2UI Switch per skill: skill_<roleId>_<skillId>
          const hasAnySwitch = allSkills.some(
            (s) => typeof data[`skill_${roleId}_${s.id}`] === "boolean",
          );
          if (hasAnySwitch) {
            const enabledIds = allSkills
              .filter((s) => data[`skill_${roleId}_${s.id}`] === true)
              .map((s) => s.id);
            this.promptStore.setRoleSkills(roleId, enabledIds);
          }
        }
      }
      this.lastUiNotice = "角色 Prompt 与 Skill 配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildPromptsSurface() };
    }

    if (actionId.startsWith("reset_prompt_")) {
      const roleId = actionId.slice("reset_prompt_".length).trim();
      if (this.config.roles[roleId]) {
        this.promptStore.resetRolePrompt(roleId);
        this.lastUiNotice = `已恢复 @${roleId} 默认 Prompt 与 Skill`;
      }
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildPromptsSurface() };
    }

    if (actionId === "add_custom_skill") {
      const name = typeof data.new_skill_name === "string" ? data.new_skill_name.trim() : "";
      const content = typeof data.new_skill_content === "string" ? data.new_skill_content.trim() : "";
      const attachRole = typeof data.new_skill_role === "string" ? data.new_skill_role.trim() : "";
      if (!name || !content) {
        this.lastUiNotice = "请填写自定义 Skill 名称与内容";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildPromptsSurface() };
      }
      const created = this.promptStore.addCustomSkill(
        name,
        content,
        attachRole && this.config.roles[attachRole] ? attachRole : undefined,
      );
      this.lastUiNotice = `已创建自定义 Skill「${created.name}」`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildPromptsSurface() };
    }

    if (actionId.startsWith("delete_custom_skill:")) {
      const skillId = actionId.slice("delete_custom_skill:".length).trim();
      const deleted = this.promptStore.deleteCustomSkill(skillId);
      this.lastUiNotice = deleted ? "已删除自定义 Skill" : "未找到对应自定义 Skill";
      return { ok: deleted, notice: this.lastUiNotice, a2ui: this.buildPromptsSurface() };
    }

    if (actionId === "create_task" || actionId === "create_and_dispatch_task") {
      const title = typeof data.new_task_title === "string" ? data.new_task_title.trim() : "";
      const prompt = typeof data.new_task_prompt === "string" ? data.new_task_prompt.trim() : "";
      const fullPrompt = prompt || title;
      if (!fullPrompt) {
        this.lastUiNotice = "请填写任务标题或需求说明";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
      }
      const rawRole = typeof data.new_task_role === "string" ? data.new_task_role.trim() : "";
      const roleId = this.config.roles[rawRole] ? rawRole : this.config.coordinatorBotId;
      const conversations = this.store.listConversationSettings();
      const rawConv = typeof data.new_task_conversation === "string" ? data.new_task_conversation.trim() : "";
      const conversationId =
        rawConv ||
        conversations.find((c) => Boolean(c.projectPath))?.conversationId ||
        conversations[0]?.conversationId ||
        "group:team-board";
      const resolved = this.resolveRoleExecution(this.config.roles[roleId]);
      const runId = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const autoDispatch = actionId === "create_and_dispatch_task" || data.autoStart === true;

      this.store.createTaskRun({
        runId,
        conversationId,
        title: title || summarizeTitle(fullPrompt),
        prompt: fullPrompt,
        roleId,
        lane: autoDispatch ? "developing" : "backlog",
        maxHops: this.config.maxHops,
        modelLabel: resolved.displayLabel,
        summary: autoDispatch
          ? `已从看板直接派单给 @${roleId}，正在启动…`
          : `已录入待规划队列，等待 @${roleId} 拆解派单。`,
      });

      if (autoDispatch) {
        void this.launchKanbanTask(runId);
        this.lastUiNotice = `已新建并派单：${title || summarizeTitle(fullPrompt)}`;
      } else {
        this.lastUiNotice = `已加入待规划队列：${title || summarizeTitle(fullPrompt)}`;
      }
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "dispatch_task" || actionId.startsWith("dispatch_task:")) {
      const runId = actionId.startsWith("dispatch_task:")
        ? actionId.slice("dispatch_task:".length).trim()
        : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) {
        this.lastUiNotice = "未找到对应任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
      }
      this.store.updateTaskRun(
        runId,
        { lane: "developing", verdict: null, finishedAt: null, summary: `已从看板派单给 @${task.roleId}，正在启动…` },
        { at: Date.now(), actor: "看板", summary: `派单给 @${task.roleId} 开始执行` },
      );
      void this.launchKanbanTask(runId);
      this.lastUiNotice = `已派单执行：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "retry_task" || actionId.startsWith("retry_task:")) {
      const runId = actionId.startsWith("retry_task:")
        ? actionId.slice("retry_task:".length).trim()
        : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) {
        this.lastUiNotice = "未找到对应任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
      }
      this.store.updateTaskRun(
        runId,
        {
          lane: "developing",
          verdict: null,
          hops: 0,
          finishedAt: null,
          summary: `已重新触发 @${task.roleId} 返工执行…`,
        },
        { at: Date.now(), actor: "看板", summary: "人工触发重试返工" },
      );
      void this.launchKanbanTask(runId);
      this.lastUiNotice = `已重新派单：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "approve_task" || actionId.startsWith("approve_task:")) {
      const runId = actionId.startsWith("approve_task:")
        ? actionId.slice("approve_task:".length).trim()
        : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) {
        this.lastUiNotice = "未找到对应任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
      }
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "APPROVED", finishedAt: Date.now(), summary: "人工确认通过并归档。" },
        { at: Date.now(), actor: "人工", summary: "确认通过并结束任务" },
      );
      this.lastUiNotice = `已确认通过：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "stop_task" || actionId.startsWith("stop_task:")) {
      const runId = actionId.startsWith("stop_task:")
        ? actionId.slice("stop_task:".length).trim()
        : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) {
        this.lastUiNotice = "未找到对应任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
      }
      this.cancelledConversations.add(task.conversationId);
      const jobs = [...(this.activeJobs.get(task.conversationId) ?? [])];
      for (const j of jobs) {
        await this.runners.callTool(j.runnerServerId, "runner_cancel_job", { jobId: j.jobId }, 5000).catch(() => {});
      }
      this.activeJobs.delete(task.conversationId);
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已在看板手动中止。" },
        { at: Date.now(), actor: "看板", summary: "手动中止任务并取消底层运行" },
      );
      this.lastUiNotice = `已中止任务：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "clear_done_tasks") {
      const cleared = this.store.clearDoneTaskRuns();
      this.lastUiNotice = cleared > 0 ? `已清理 ${cleared} 条已完成任务` : "没有可清理的已完成任务";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "stop_all_jobs") {
      for (const [convId, jobs] of this.activeJobs.entries()) {
        this.cancelledConversations.add(convId);
        for (const j of jobs) {
          await this.runners.callTool(j.runnerServerId, "runner_cancel_job", { jobId: j.jobId }, 5000).catch(() => {});
          if (j.runId) {
            this.store.updateTaskRun(
              j.runId,
              { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已触发全部停止。" },
              { at: Date.now(), actor: "看板", summary: "全部停止中止任务" },
            );
          }
        }
      }
      this.activeJobs.clear();
      this.lastUiNotice = "已停止全部运行中任务";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "refresh_models") {
      await this.refreshRunnerCatalog(true);
      const total = [...this.runnerTargetsCache.values()].reduce((acc, list) => acc + list.length, 0);
      this.lastUiNotice = `已同步 ${this.runners.listServerIds().length} 个引擎，共发现 ${total} 个真实可用模型`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildSettingsSurface() };
    }

    this.lastUiNotice = "";
    const page =
      payload.surfaceId === "team-bot-settings"
        ? "settings"
        : payload.surfaceId === "team-bot-prompts"
          ? "prompts"
          : "board";
    if (page === "settings" || page === "board") {
      await this.refreshRunnerCatalog(true);
    }
    return { ok: true, notice: "已刷新", a2ui: this.getUiSurface(page) };
  }

  private async launchKanbanTask(runId: string): Promise<void> {
    const task = this.store.getTaskRun(runId);
    if (!task) return;
    const syntheticEvent: BotInboundEvent = {
      schemaVersion: 1,
      eventId: `board-${runId}-${Date.now().toString(36)}`,
      type: "message",
      botId: task.roleId,
      conversationId: task.conversationId,
      messageId: `board-msg-${runId}`,
      senderId: "desktop-board",
      text: task.prompt,
      ts: Date.now(),
    };
    try {
      if (task.roleId === this.config.coordinatorBotId) {
        await this.runChiefFlow(syntheticEvent, task.prompt, runId);
      } else {
        await this.runSingleRoleFlow(syntheticEvent, task.roleId, task.prompt, runId);
      }
    } catch (err) {
      this.store.updateTaskRun(
        runId,
        {
          lane: "done",
          verdict: "FAILED",
          finishedAt: Date.now(),
          summary: `派单执行异常：${err instanceof Error ? err.message : String(err)}`,
        },
        { at: Date.now(), actor: "系统", summary: "执行异常终止" },
      );
    }
  }

  /** Returns structured JSON state for the local DSH-style /ui Web Console. */
  getConsoleSnapshot(): Record<string, unknown> {
    const runningJobs = [...this.activeJobs.entries()].flatMap(([convId, jobs]) =>
      jobs.map((j) => ({
        conversationId: convId,
        roleId: j.botId,
        serverId: j.runnerServerId,
        runId: j.runId ?? j.jobId,
        jobId: j.jobId,
        startedAt: j.startedAt,
      })),
    );
    const activeByRole = new Map<string, (typeof runningJobs)[number]>();
    for (const j of runningJobs) {
      activeByRole.set(j.roleId, j);
    }
    const tasks = this.store.listTaskRuns(40);
    const conversations = this.store.listConversationSettings();
    const agentCatalog = this.getUnifiedAgentCatalog();

    return {
      ok: true,
      pluginId: "team-bot",
      status: runningJobs.length > 0 ? "WORKING" : "IDLE",
      notice: this.lastUiNotice,
      maxHops: this.config.maxHops,
      defaultAgent: this.defaultAgent,
      effectiveDefaultSummary: this.getEffectiveDefaultSummary(),
      runners: this.runners.listServerIds(),
      targetsByRunner: Object.fromEntries(this.runnerTargetsCache.entries()),
      agentCatalog,
      activeJobs: runningJobs,
      conversations,
      tasks,
      autoReadRepoAgentsMd: this.promptStore.getAutoReadRepoAgentsMd(),
      skills: this.promptStore.listAllSkills(),
      roles: Object.entries(this.config.roles).map(([roleId, r]) => {
        const resolved = this.resolveRoleExecution(r);
        const promptView = this.promptStore.getRoleView(roleId, r.skill);
        const activeJob = activeByRole.get(roleId);
        const agentKey = r.runner
          ? r.provider
            ? `${r.runner}::${r.provider}`
            : r.runner
          : "";
        return {
          roleId,
          displayName: r.displayName,
          runner: r.runner,
          effectiveRunner: resolved.runner,
          provider: r.provider ?? "",
          effectiveProvider: resolved.provider ?? "",
          agentKey,
          model: r.model ?? "",
          effectiveModel: resolved.model ?? "",
          displayLabel: resolved.displayLabel,
          isOverridden: resolved.isOverridden,
          isolation: r.isolation ?? "none",
          activeJob: activeJob ?? null,
          prompt: promptView.effectivePrompt,
          defaultPrompt: promptView.defaultPrompt,
          promptCustomized: promptView.isCustomized,
          enabledSkills: promptView.enabledSkills,
        };
      }),
    };
  }

  private buildBoardSurface(): unknown[] {
    const runningJobs = [...this.activeJobs.values()].flat();
    const activeByRole = new Map<string, ActiveJobRef>();
    for (const j of runningJobs) activeByRole.set(j.botId, j);

    const roleIds = Object.keys(this.config.roles);
    const allTasks = this.store.listTaskRuns(24);
    const conversations = this.store.listConversationSettings();
    const byLane: Record<TaskLane, TaskRunRecord[]> = {
      backlog: [],
      developing: [],
      review: [],
      done: [],
    };
    for (const t of allTasks) {
      byLane[t.lane].push(t);
    }

    const components: Array<Record<string, unknown>> = [];
    const dataModel: Record<string, unknown> = {
      new_task_title: "",
      new_task_prompt: "",
      new_task_role: this.config.coordinatorBotId,
      new_task_conversation:
        conversations.find((c) => Boolean(c.projectPath))?.conversationId ||
        conversations[0]?.conversationId ||
        "group:team-board",
    };

    const rootChildren: string[] = [];
    if (this.lastUiNotice) {
      rootChildren.push("board_notice");
      components.push({
        id: "board_notice",
        component: "Callout",
        title: "状态提示",
        text: this.lastUiNotice,
        tone: "success",
      });
    }

    // 1. 3-column live role station strip (Grid columns=3)
    const stationCardIds: string[] = [];
    for (const roleId of roleIds) {
      const r = this.config.roles[roleId];
      const eff = this.resolveRoleExecution(r);
      const active = activeByRole.get(roleId);
      const cardId = `station_${roleId}`;
      const modelId = `station_model_${roleId}`;
      const srcId = `station_src_${roleId}`;
      const cardTone = active
        ? roleId === "reviewer"
          ? "warning"
          : "primary"
        : "default";
      const elapsedSec = active ? Math.max(1, Math.round((Date.now() - active.startedAt) / 1000)) : 0;
      const stateText = active
        ? roleId === "reviewer"
          ? `● 审查中 ${elapsedSec}s`
          : `● 工作中 ${elapsedSec}s`
        : "● 空闲";
      stationCardIds.push(cardId);
      components.push(
        {
          id: cardId,
          component: "Card",
          title: `@${roleId} · ${r.displayName}`,
          tone: cardTone,
          badge: stateText,
          badgeTone: active ? (roleId === "reviewer" ? "warning" : "primary") : "muted",
          children: [modelId, srcId],
        },
        {
          id: modelId,
          component: "Text",
          text: eff.displayLabel,
          style: "caption",
          tone: "muted",
        },
        {
          id: srcId,
          component: "Badge",
          label: eff.isOverridden ? "已覆盖" : "跟随默认",
          tone: eff.isOverridden ? "primary" : "muted",
        },
      );
    }

    rootChildren.push("stations_grid");
    components.push({
      id: "stations_grid",
      component: "Grid",
      columns: Math.min(3, Math.max(1, stationCardIds.length)),
      children: stationCardIds,
    });

    // 2. Collapsible "+ 新建任务" direct dispatch composer
    const convOptions = [
      ...conversations.map((c) => ({
        value: c.conversationId,
        label: c.projectPath ? `${c.conversationId}（${c.projectPath}）` : `${c.conversationId}（Scratch）`,
      })),
    ];
    if (convOptions.length === 0) {
      convOptions.push({ value: "group:team-board", label: "看板默认会话（Scratch）" });
    }
    const roleOptions = roleIds.map((id) => ({
      value: id,
      label:
        id === this.config.coordinatorBotId
          ? `@${id} · 统筹拆解与流水线（推荐）`
          : `@${id} · ${this.config.roles[id].displayName}`,
    }));

    rootChildren.push("new_task_drawer");
    components.push(
      {
        id: "new_task_drawer",
        component: "Collapsible",
        title: "+ 新建任务（直接派单并同步群聊）",
        defaultExpanded: false,
        children: [
          "new_task_title_inp",
          "new_task_prompt_inp",
          "new_task_meta_grid",
          "new_task_actions",
        ],
      },
      {
        id: "new_task_title_inp",
        component: "TextInput",
        label: "任务标题",
        bindingPath: "new_task_title",
        placeholder: "例如：新增导出 Markdown 报表功能并补齐单元测试",
        defaultValue: "",
      },
      {
        id: "new_task_prompt_inp",
        component: "TextInput",
        label: "任务详细要求",
        bindingPath: "new_task_prompt",
        placeholder: "描述目标文件、验收标准或约束条件…",
        defaultValue: "",
        multiline: true,
        minLines: 3,
      },
      {
        id: "new_task_meta_grid",
        component: "Grid",
        columns: 2,
        children: ["new_task_conv_sel", "new_task_role_sel"],
      },
      {
        id: "new_task_conv_sel",
        component: "Select",
        label: "目标会话 / 工作区",
        bindingPath: "new_task_conversation",
        options: convOptions,
        defaultValue: String(dataModel.new_task_conversation),
      },
      {
        id: "new_task_role_sel",
        component: "Select",
        label: "首棒负责人",
        bindingPath: "new_task_role",
        options: roleOptions,
        defaultValue: this.config.coordinatorBotId,
      },
      {
        id: "new_task_actions",
        component: "Row",
        children: ["btn_add_backlog", "btn_dispatch_now"],
      },
      { id: "btn_add_backlog", component: "Button", label: "加入待规划", actionId: "create_task", tone: "muted" },
      { id: "btn_dispatch_now", component: "Button", label: "立即派单执行", actionId: "create_and_dispatch_task", tone: "primary" },
    );

    // 3. 4-Stage Kanban Grid (2x2 on desktop, 1-col on phone)
    const laneSpecs: Array<{ lane: TaskLane; title: string; emptyText: string }> = [
      { lane: "backlog", title: "待规划 / 排队", emptyText: "暂无待规划任务，点上方「+ 新建任务」或在群里 @chief 录入" },
      { lane: "developing", title: "开发中", emptyText: "当前无进行中的开发任务" },
      { lane: "review", title: "审查 / 待确认", emptyText: "当前无待审查或待确认任务" },
      { lane: "done", title: "已完成 / 异常", emptyText: "尚无已完成记录" },
    ];

    const laneCardIds: string[] = [];
    for (const spec of laneSpecs) {
      const items = byLane[spec.lane].slice(0, 3); // Keep A2UI safely under 24 KiB budget
      const laneId = `lane_${spec.lane}`;
      laneCardIds.push(laneId);
      const laneChildren: string[] = [];

      if (items.length === 0) {
        const emptyId = `lane_empty_${spec.lane}`;
        laneChildren.push(emptyId);
        components.push({
          id: emptyId,
          component: "Text",
          text: spec.emptyText,
          style: "caption",
          tone: "muted",
        });
      } else {
        for (let idx = 0; idx < items.length; idx++) {
          const t = items[idx];
          const prefix = `t_${spec.lane}_${idx}`;
          const cardId = `${prefix}_card`;
          laneChildren.push(cardId);
          const cardChildren: string[] = [`${prefix}_meta`];

          const verdictTone =
            t.verdict === "PASS" || t.verdict === "APPROVED" || t.verdict === "DONE"
              ? "success"
              : t.verdict === "HALTED_MAX_HOPS" || t.verdict === "FAILED" || t.verdict === "CANCELLED"
                ? "danger"
                : spec.lane === "review"
                  ? "warning"
                  : spec.lane === "developing"
                    ? "primary"
                    : "muted";
          const pillLabel = t.verdict ? t.verdict : `@${t.roleId}`;

          components.push(
            {
              id: `${prefix}_meta`,
              component: "Row",
              children: [`${prefix}_badge`, `${prefix}_hops`],
            },
            {
              id: `${prefix}_badge`,
              component: "Badge",
              label: pillLabel,
              tone: verdictTone,
            },
            {
              id: `${prefix}_hops`,
              component: "Text",
              text: `${t.hops}/${t.maxHops} 棒${t.modelLabel ? ` · ${t.modelLabel}` : ""}`,
              style: "caption",
              tone: "muted",
            },
          );

          if (spec.lane === "developing" || spec.lane === "review") {
            const pct = Math.min(95, Math.max(20, Math.round(((t.hops || 1) / Math.max(1, t.maxHops)) * 100)));
            cardChildren.push(`${prefix}_prog`);
            components.push({
              id: `${prefix}_prog`,
              component: "Progress",
              value: pct,
            });
          }

          if (t.summary) {
            cardChildren.push(`${prefix}_sum`);
            components.push({
              id: `${prefix}_sum`,
              component: "Text",
              text: t.summary.length > 140 ? `${t.summary.slice(0, 139)}…` : t.summary,
              style: "caption",
              tone: "default",
            });
          }

          if (t.timeline.length > 0) {
            const tlId = `${prefix}_tl`;
            const tlLines = t.timeline
              .slice(-6)
              .map((step) => `${formatClock(step.at)} · ${step.actor} · ${step.summary}`)
              .join("\n");
            cardChildren.push(tlId);
            components.push(
              {
                id: tlId,
                component: "Collapsible",
                title: `交接时间线（${t.timeline.length} 步）`,
                defaultExpanded: false,
                children: [`${prefix}_tl_txt`],
              },
              {
                id: `${prefix}_tl_txt`,
                component: "Text",
                text: tlLines,
                style: "caption",
                tone: "muted",
              },
            );
          }

          if (isHttpUrl(t.externalRef)) {
            cardChildren.push(`${prefix}_link`);
            components.push({
              id: `${prefix}_link`,
              component: "Link",
              label: "查看 T3 线程",
              url: t.externalRef!,
              subtitle: t.branch || undefined,
            });
          } else if (t.branch) {
            cardChildren.push(`${prefix}_branch`);
            components.push({
              id: `${prefix}_branch`,
              component: "Text",
              text: `分支 / 工作区：${t.branch}`,
              style: "caption",
              tone: "muted",
            });
          }

          const cardActionIds: string[] = [];
          if (spec.lane === "backlog") {
            cardActionIds.push(`${prefix}_act_dispatch`);
            components.push({
              id: `${prefix}_act_dispatch`,
              component: "Button",
              label: "派单执行",
              actionId: `dispatch_task:${t.runId}`,
              tone: "primary",
            });
          } else if (spec.lane === "developing") {
            cardActionIds.push(`${prefix}_act_stop`);
            components.push({
              id: `${prefix}_act_stop`,
              component: "ConfirmAction",
              label: "中止",
              confirmPrompt: `确认中止任务「${t.title}」？`,
              actionId: `stop_task:${t.runId}`,
              tone: "danger",
            });
          } else if (spec.lane === "review") {
            cardActionIds.push(`${prefix}_act_approve`, `${prefix}_act_retry`);
            components.push(
              {
                id: `${prefix}_act_approve`,
                component: "Button",
                label: "确认通过",
                actionId: `approve_task:${t.runId}`,
                tone: "primary",
              },
              {
                id: `${prefix}_act_retry`,
                component: "Button",
                label: "退回重做",
                actionId: `retry_task:${t.runId}`,
                tone: "muted",
              },
            );
          } else if (t.verdict !== "PASS" && t.verdict !== "APPROVED" && t.verdict !== "DONE") {
            cardActionIds.push(`${prefix}_act_retry`);
            components.push({
              id: `${prefix}_act_retry`,
              component: "Button",
              label: "重试返工",
              actionId: `retry_task:${t.runId}`,
              tone: "primary",
            });
          }

          if (cardActionIds.length > 0) {
            cardChildren.push(`${prefix}_acts`);
            components.push({
              id: `${prefix}_acts`,
              component: "Row",
              children: cardActionIds,
            });
          }

          components.push({
            id: cardId,
            component: "Card",
            title: t.title,
            children: cardChildren,
          });
        }
      }

      components.push({
        id: laneId,
        component: "Card",
        title: `${spec.title}（${byLane[spec.lane].length}）`,
        tone: "muted",
        children: laneChildren,
      });
    }

    rootChildren.push("kanban_grid");
    components.push({
      id: "kanban_grid",
      component: "Grid",
      columns: 2,
      children: laneCardIds,
    });

    // 4. Bound workspaces footer + actions
    const boundList = conversations.filter((c) => Boolean(c.projectPath));
    rootChildren.push("workspaces_drawer", "actions_row");
    components.push(
      {
        id: "workspaces_drawer",
        component: "Collapsible",
        title: `已绑定工作区会话（${boundList.length} 个）· ${this.promptStore.getAutoReadRepoAgentsMd() ? "自动读取 AGENTS.md" : "未开启 AGENTS.md 自动读取"}`,
        defaultExpanded: false,
        children: boundList.length > 0 ? boundList.slice(0, 6).map((_, i) => `ws_kv_${i}`) : ["ws_empty"],
      },
      ...(boundList.length > 0
        ? boundList.slice(0, 6).map((c, i) => ({
            id: `ws_kv_${i}`,
            component: "KeyValue",
            label: `${c.conversationId}（${c.mode}）`,
            value: c.projectPath ?? "Scratch",
          }))
        : [
            {
              id: "ws_empty",
              component: "Text",
              text: "尚无绑定本地目录的会话。在群聊或私聊中发送 /use <项目路径> 即可绑定代码仓库。",
              style: "caption",
              tone: "muted",
            },
          ]),
      {
        id: "actions_row",
        component: "Row",
        children: [
          "btn_refresh",
          ...(byLane.done.length > 0 ? ["btn_clear_done"] : []),
          ...(runningJobs.length > 0 ? ["btn_stop_all"] : []),
        ],
      },
      { id: "btn_refresh", component: "Button", label: "刷新看板", actionId: "refresh_board", tone: "muted" },
      ...(byLane.done.length > 0
        ? [
            {
              id: "btn_clear_done",
              component: "ConfirmAction",
              label: "清理已完成",
              confirmPrompt: "确认清空「已完成 / 异常」泳道中的历史任务记录？",
              actionId: "clear_done_tasks",
              tone: "danger",
            },
          ]
        : []),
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
    );

    components.unshift({
      id: "root",
      component: "Column",
      children: rootChildren,
    });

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
          value: dataModel,
        },
      },
    ];
  }

  private buildPromptsSurface(): unknown[] {
    const roleIds = Object.keys(this.config.roles);
    const allSkills = this.promptStore.listAllSkills();
    const dataModel: Record<string, unknown> = {
      autoReadRepoAgentsMd: this.promptStore.getAutoReadRepoAgentsMd(),
      new_skill_name: "",
      new_skill_content: "",
      new_skill_role: roleIds[0] ?? "coder",
    };

    const roleTabs: Array<{ id: string; label: string; child: string }> = [];
    const roleNodes: Array<Record<string, unknown>> = [];

    for (const roleId of roleIds) {
      const role = this.config.roles[roleId];
      const view = this.promptStore.getRoleView(roleId, role.skill);
      dataModel[`prompt_${roleId}`] = view.effectivePrompt;
      for (const s of allSkills) {
        dataModel[`skill_${roleId}_${s.id}`] = view.enabledSkills.includes(s.id);
      }

      roleTabs.push({
        id: `ptab_${roleId}`,
        label: `@${roleId} · ${role.displayName}`,
        child: `ppanel_${roleId}`,
      });

      const skillSwitchIds = allSkills.map((s) => `sw_${roleId}_${s.id}`);
      roleNodes.push(
        {
          id: `ppanel_${roleId}`,
          component: "Column",
          children: [
            `pbadge_${roleId}`,
            `pinp_${roleId}`,
            `pskills_card_${roleId}`,
            `prole_acts_${roleId}`,
          ],
        },
        {
          id: `pbadge_${roleId}`,
          component: "Badge",
          label: view.isCustomized ? "已自定义 Prompt（保存在插件数据目录）" : "当前使用内置默认 Prompt",
          tone: view.isCustomized ? "primary" : "muted",
        },
        {
          id: `pinp_${roleId}`,
          component: "TextInput",
          label: `@${roleId} 系统提示词（System Prompt）`,
          bindingPath: `prompt_${roleId}`,
          placeholder: "输入角色职责与执行规则…",
          defaultValue: view.effectivePrompt,
          multiline: true,
          minLines: 6,
        },
        {
          id: `pskills_card_${roleId}`,
          component: "Card",
          title: "挂载 Skills（勾选后自动注入该角色上下文）",
          tone: "muted",
          children: skillSwitchIds,
        },
        ...allSkills.map((s) => ({
          id: `sw_${roleId}_${s.id}`,
          component: "Switch",
          label: s.builtin ? `${s.name}` : `${s.name}（自定义）`,
          bindingPath: `skill_${roleId}_${s.id}`,
          defaultChecked: view.enabledSkills.includes(s.id),
        })),
        {
          id: `prole_acts_${roleId}`,
          component: "Row",
          children: [`btn_reset_prompt_${roleId}`],
        },
        {
          id: `btn_reset_prompt_${roleId}`,
          component: "ConfirmAction",
          label: "恢复该角色默认",
          confirmPrompt: `确认将 @${roleId} 的 Prompt 与 Skill 重置为出厂默认值？`,
          actionId: `reset_prompt_${roleId}`,
          tone: "danger",
        },
      );
    }

    const customSkills = allSkills.filter((s) => !s.builtin);
    const customSkillNodes: Array<Record<string, unknown>> = [];
    if (customSkills.length > 0) {
      customSkillNodes.push(
        {
          id: "custom_skills_card",
          component: "Collapsible",
          title: `已创建的自定义 Skills（${customSkills.length} 个）`,
          defaultExpanded: false,
          children: customSkills.map((s) => `cskill_row_${s.id}`),
        },
        ...customSkills.flatMap((s) => [
          {
            id: `cskill_row_${s.id}`,
            component: "Row",
            children: [`cskill_txt_${s.id}`, `cskill_del_${s.id}`],
          },
          {
            id: `cskill_txt_${s.id}`,
            component: "Text",
            text: `${s.name}：${s.content.length > 60 ? `${s.content.slice(0, 59)}…` : s.content}`,
            style: "caption",
            tone: "muted",
          },
          {
            id: `cskill_del_${s.id}`,
            component: "ConfirmAction",
            label: "删除",
            confirmPrompt: `确认删除自定义 Skill「${s.name}」？`,
            actionId: `delete_custom_skill:${s.id}`,
            tone: "danger",
          },
        ]),
      );
    }

    const rootChildren = [
      ...(this.lastUiNotice ? ["prompts_notice"] : []),
      "repo_guide_card",
      "prompts_tabs_card",
      "add_skill_drawer",
      ...(customSkills.length > 0 ? ["custom_skills_card"] : []),
      "prompts_actions",
    ];

    const components: Array<Record<string, unknown>> = [
      { id: "root", component: "Column", children: rootChildren },
      ...(this.lastUiNotice
        ? [
            {
              id: "prompts_notice",
              component: "Callout",
              title: "操作结果",
              text: this.lastUiNotice,
              tone: "success",
            },
          ]
        : []),
      {
        id: "repo_guide_card",
        component: "Card",
        title: "仓库规范自动注入",
        children: ["sw_auto_agents_md"],
      },
      {
        id: "sw_auto_agents_md",
        component: "Switch",
        label: "绑定本地代码仓时自动读取根目录 AGENTS.md / CLAUDE.md",
        bindingPath: "autoReadRepoAgentsMd",
        defaultChecked: this.promptStore.getAutoReadRepoAgentsMd(),
      },
      {
        id: "prompts_tabs_card",
        component: "Card",
        title: "按角色编辑 Prompt 与 Skills",
        children: ["prompts_tabs"],
      },
      { id: "prompts_tabs", component: "Tabs", tabs: roleTabs },
      ...roleNodes,
      {
        id: "add_skill_drawer",
        component: "Collapsible",
        title: "+ 新建自定义 Skill（可复用到任意角色）",
        defaultExpanded: false,
        children: ["inp_skill_name", "inp_skill_content", "sel_skill_role", "add_skill_row"],
      },
      {
        id: "inp_skill_name",
        component: "TextInput",
        label: "Skill 名称",
        bindingPath: "new_skill_name",
        placeholder: "例如：禁止修改数据库表结构 / 严格按 Conventional Commits 提交",
        defaultValue: "",
      },
      {
        id: "inp_skill_content",
        component: "TextInput",
        label: "Skill 规则说明",
        bindingPath: "new_skill_content",
        placeholder: "写清该 Skill 要注入给智能体的具体约束…",
        defaultValue: "",
        multiline: true,
        minLines: 3,
      },
      {
        id: "sel_skill_role",
        component: "Select",
        label: "创建后默认挂载给",
        bindingPath: "new_skill_role",
        options: [
          { value: "", label: "仅加入 Skill 库，暂不挂载" },
          ...roleIds.map((id) => ({ value: id, label: `@${id} · ${this.config.roles[id].displayName}` })),
        ],
        defaultValue: roleIds[0] ?? "coder",
      },
      { id: "add_skill_row", component: "Row", children: ["btn_add_skill"] },
      { id: "btn_add_skill", component: "Button", label: "创建自定义 Skill", actionId: "add_custom_skill", tone: "primary" },
      ...customSkillNodes,
      { id: "prompts_actions", component: "Row", children: ["btn_save_prompts"] },
      { id: "btn_save_prompts", component: "Button", label: "保存 Prompt 与 Skill", actionId: "save_prompts", tone: "primary" },
    ];

    return [
      {
        createSurface: {
          surfaceId: "team-bot-prompts",
          catalogId: A2UI_CATALOG_ID,
          rootId: "root",
        },
      },
      {
        updateComponents: {
          surfaceId: "team-bot-prompts",
          components,
        },
      },
      {
        updateDataModel: {
          surfaceId: "team-bot-prompts",
          value: dataModel,
        },
      },
    ];
  }

  private buildSettingsSurface(): unknown[] {
    const agentCatalog = this.getUnifiedAgentCatalog();
    const defaultSummary = this.getEffectiveDefaultSummary();
    const defaultModelHint = defaultSummary.includes("·")
      ? defaultSummary.split("·").slice(1).join("·").trim()
      : defaultSummary;

    const agentOptions = [
      { value: "", label: `跟随全局/插件默认（当前：${defaultSummary}）` },
      ...agentCatalog.map((a) => ({ value: a.key, label: a.label })),
    ];

    const roleIds = Object.keys(this.config.roles);
    const dataModel: Record<string, unknown> = {
      maxHops: String(this.config.maxHops),
      notice:
        this.lastUiNotice ||
        `未单独指定智能体或模型时，角色自动继承全局/插件默认（${defaultSummary}）`,
    };

    const roleTabs: Array<{ id: string; label: string; child: string }> = [];
    const roleNodes: Array<Record<string, unknown>> = [];

    // Cap per-agent models in A2UI dropdowns so 3 roles always stay comfortably below 24 KiB
    const perAgentCap = agentCatalog.length > 4 ? 8 : 16;

    for (const roleId of roleIds) {
      const r = this.config.roles[roleId];
      const eff = this.resolveRoleExecution(r);
      const currentAgentKey = r.runner
        ? r.provider
          ? `${r.runner}::${r.provider}`
          : r.runner
        : "";
      const currentModelKey = r.model
        ? r.provider
          ? `${r.provider}::${r.model}`
          : r.model
        : "";

      const roleAgentOptions = [...agentOptions];
      if (currentAgentKey && !roleAgentOptions.some((o) => o.value === currentAgentKey)) {
        roleAgentOptions.push({ value: currentAgentKey, label: `当前已配置：${currentAgentKey}` });
      }

      const roleModelOptions: Array<{ value: string; label: string; group?: string }> = [
        { value: "", label: `跟随默认模型（${defaultModelHint}）` },
      ];
      const seenModels = new Set<string>([""]);
      for (const agent of agentCatalog) {
        let added = 0;
        for (const m of agent.models) {
          if (added >= perAgentCap) break;
          if (!m.value || seenModels.has(m.value)) continue;
          seenModels.add(m.value);
          roleModelOptions.push({ value: m.value, label: m.label, group: agent.key });
          added += 1;
        }
      }
      if (currentModelKey && !seenModels.has(currentModelKey)) {
        const display = r.provider ? `${r.provider} · ${r.model}` : (r.model ?? currentModelKey);
        roleModelOptions.push({
          value: currentModelKey,
          label: `当前已配置：${display}`,
          group: currentAgentKey || undefined,
        });
      }

      dataModel[`role_${roleId}_agent`] = currentAgentKey;
      dataModel[`role_${roleId}_model`] = currentModelKey;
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
            `cfg_src_badge_${roleId}`,
            `cfg_cascade_grid_${roleId}`,
            `cfg_adv_${roleId}`,
          ],
        },
        {
          id: `cfg_src_badge_${roleId}`,
          component: "Badge",
          label: eff.isOverridden ? `角色单独覆盖：${eff.displayLabel}` : `继承默认：${eff.displayLabel}`,
          tone: eff.isOverridden ? "primary" : "muted",
        },
        {
          id: `cfg_cascade_grid_${roleId}`,
          component: "Grid",
          columns: 2,
          children: [`cfg_agent_${roleId}`, `cfg_model_${roleId}`],
        },
        {
          id: `cfg_agent_${roleId}`,
          component: "Select",
          label: "智能体（Agent）",
          bindingPath: `role_${roleId}_agent`,
          options: roleAgentOptions,
          defaultValue: currentAgentKey,
        },
        {
          id: `cfg_model_${roleId}`,
          component: "Select",
          label: "模型（随上方智能体实时过滤，★ 常用置顶）",
          bindingPath: `role_${roleId}_model`,
          filterByPath: `role_${roleId}_agent`,
          options: roleModelOptions,
          defaultValue: currentModelKey,
        },
        {
          id: `cfg_adv_${roleId}`,
          component: "Collapsible",
          title: "高级选项（工作区隔离 / 自定义模型 ID）",
          defaultExpanded: false,
          children: [`cfg_iso_${roleId}`, `cfg_model_custom_${roleId}`],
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
        {
          id: `cfg_model_custom_${roleId}`,
          component: "TextInput",
          label: "自定义模型 ID（可选，填写后覆盖下拉）",
          bindingPath: `role_${roleId}_model_custom`,
          placeholder: "留空使用上方下拉模型",
          defaultValue: "",
        },
      );
    }

    const components: Array<Record<string, unknown>> = [
      {
        id: "root",
        component: "Column",
        children: ["status_callout", "roles_tabs_card", "global_adv_drawer", "actions_row"],
      },
      {
        id: "status_callout",
        component: "Callout",
        title: "默认继承策略",
        text: { path: "/notice" },
        tone: this.lastUiNotice ? "success" : "muted",
      },
      {
        id: "roles_tabs_card",
        component: "Card",
        title: "按角色配置智能体与模型",
        children: ["roles_tabs"],
      },
      {
        id: "roles_tabs",
        component: "Tabs",
        tabs: roleTabs,
      },
      ...roleNodes,
      {
        id: "global_adv_drawer",
        component: "Collapsible",
        title: `全局编排高级设置（当前上限 ${this.config.maxHops} 棒）`,
        defaultExpanded: false,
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
          const eff = this.resolveRoleExecution(role);
          const runnerState = healthMap.get(eff.runner) ?? "unconfigured";
          const sess = sessions.get(id) ?? "未启动";
          lines.push(
            `- \`@${id}\` (${role.displayName}) · runner=\`${eff.runner}\` [${runnerState}] · model=\`${eff.displayLabel}\` · isolation=\`${role.isolation ?? "none"}\` · session=\`${sess}\``,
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
            if (j.runId) {
              this.store.updateTaskRun(
                j.runId,
                { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已通过 /stop 中止。" },
                { at: Date.now(), actor: "群指令", summary: "/stop 中止运行" },
              );
            }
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

  private async runSingleRoleFlow(
    event: BotInboundEvent,
    roleId: string,
    prompt: string,
    existingRunId?: string,
  ): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    const project = this.store.getConversationSettings(event.conversationId).projectPath;
    const role = this.config.roles[roleId];
    const eff = role ? this.resolveRoleExecution(role) : null;
    const initialLane: TaskLane = roleId === "reviewer" ? "review" : "developing";

    const runId = existingRunId ?? `run-${event.eventId}`;
    if (!existingRunId) {
      this.store.createTaskRun({
        runId,
        conversationId: event.conversationId,
        title: summarizeTitle(prompt),
        prompt,
        roleId,
        lane: initialLane,
        maxHops: this.config.maxHops,
        modelLabel: eff?.displayLabel ?? null,
        summary: `@${roleId} 正在处理请求…`,
      });
    } else {
      this.store.updateTaskRun(
        runId,
        {
          roleId,
          lane: initialLane,
          hops: 1,
          modelLabel: eff?.displayLabel ?? null,
          summary: `@${roleId} 正在执行…`,
        },
        { at: Date.now(), actor: `@${roleId}`, summary: "开始执行单角色回合" },
      );
    }

    const outcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      roleId,
      project,
      runId,
      prompt: this.withSkill(roleId, prompt, project),
    });

    const nextLane: TaskLane = outcome.status === "waiting_human" ? "review" : "done";
    const verdict =
      outcome.status === "done"
        ? "DONE"
        : outcome.status === "waiting_human"
          ? "WAITING_HUMAN"
          : outcome.status.toUpperCase();
    this.store.updateTaskRun(
      runId,
      {
        lane: nextLane,
        hops: 1,
        verdict,
        branch: outcome.branch ?? outcome.worktreePath ?? null,
        externalRef: outcome.externalRef,
        summary:
          outcome.status === "failed"
            ? outcome.error || "执行失败"
            : outcome.status === "waiting_human"
              ? outcome.question || "等待人工响应"
              : (outcome.text || "执行完成").slice(0, 220),
        finishedAt: nextLane === "done" ? Date.now() : null,
      },
      { at: Date.now(), actor: `@${roleId}`, summary: `回合结束（${verdict}）` },
    );

    await this.reportOutcome(roleId, event.conversationId, event.messageId, `${event.eventId}:single`, outcome);
  }

  private async runChiefFlow(
    event: BotInboundEvent,
    userText: string,
    existingRunId?: string,
  ): Promise<void> {
    const chiefId = this.config.coordinatorBotId;
    this.cancelledConversations.delete(event.conversationId);

    const project = this.store.getConversationSettings(event.conversationId).projectPath;
    const chiefEff = this.resolveRoleExecution(this.config.roles[chiefId]);
    const runId = existingRunId ?? `run-${event.eventId}`;

    if (!existingRunId) {
      this.store.createTaskRun({
        runId,
        conversationId: event.conversationId,
        title: summarizeTitle(userText),
        prompt: userText,
        roleId: chiefId,
        lane: "backlog",
        maxHops: this.config.maxHops,
        modelLabel: chiefEff.displayLabel,
        summary: `@${chiefId} 正在分析需求并规划路由…`,
      });
    } else {
      this.store.updateTaskRun(
        runId,
        {
          roleId: chiefId,
          lane: "developing",
          modelLabel: chiefEff.displayLabel,
          summary: `@${chiefId} 正在拆解需求…`,
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: "开始拆解规划" },
      );
    }

    const availableRoles = Object.keys(this.config.roles).filter((r) => r !== chiefId);
    const chiefPrompt = [
      this.withSkill(chiefId, "", project),
      `Available specialist roles: ${availableRoles.join(", ")}`,
      `Bound project: ${project ?? "None (scratch / no directory bound)"}`,
      `User request:\n${userText}`,
      `IMPORTANT: Do NOT edit files or perform the coding task yourself. Return ONLY your routing decision matching the JSON schema.`,
    ].join("\n\n");

    const planOutcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      roleId: chiefId,
      project,
      runId,
      prompt: chiefPrompt,
      outputSchema: this.chiefSchema,
    });

    if (this.cancelledConversations.has(event.conversationId)) return;

    if (planOutcome.status !== "done") {
      this.store.updateTaskRun(
        runId,
        {
          lane: planOutcome.status === "waiting_human" ? "review" : "done",
          verdict: planOutcome.status.toUpperCase(),
          externalRef: planOutcome.externalRef,
          summary: planOutcome.error || planOutcome.question || "统筹规划失败",
          finishedAt: planOutcome.status === "waiting_human" ? null : Date.now(),
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: `规划中止（${planOutcome.status}）` },
      );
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
      this.store.updateTaskRun(
        runId,
        {
          lane: "done",
          verdict: "DONE",
          hops: 1,
          summary: chiefReply.slice(0, 220),
          finishedAt: Date.now(),
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: "直接回复完成" },
      );
      await this.emit(chiefId, event.conversationId, chiefReply, event.messageId, `${event.eventId}:direct`);
      return;
    }

    if (action === "ask_user") {
      const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : chiefReply;
      this.store.updateTaskRun(
        runId,
        {
          lane: "review",
          verdict: "WAITING_HUMAN",
          hops: 1,
          summary: `等待确认：${q.slice(0, 180)}`,
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: "等待人工补充确认" },
      );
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
        this.store.updateTaskRun(runId, { lane: "done", verdict: "DONE", finishedAt: Date.now(), summary: chiefReply });
        await this.emit(chiefId, event.conversationId, chiefReply, event.messageId, `${event.eventId}:no-worker`);
        return;
      }
      const targetEff = this.resolveRoleExecution(this.config.roles[targetRole]);
      this.store.updateTaskRun(
        runId,
        {
          roleId: targetRole,
          lane: targetRole === "reviewer" ? "review" : "developing",
          hops: 1,
          modelLabel: targetEff.displayLabel,
          summary: `${chiefReply} → 派单给 @${targetRole}`,
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: `派单给 @${targetRole}` },
      );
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
        runId,
        prompt: this.withSkill(targetRole, taskPrompt, project),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;
      const doneLane: TaskLane = workerOutcome.status === "waiting_human" ? "review" : "done";
      const verdict = workerOutcome.status === "done" ? "DONE" : workerOutcome.status.toUpperCase();
      this.store.updateTaskRun(
        runId,
        {
          lane: doneLane,
          verdict,
          branch: workerOutcome.branch ?? workerOutcome.worktreePath ?? null,
          externalRef: workerOutcome.externalRef,
          summary: (workerOutcome.error || workerOutcome.text || "执行完成").slice(0, 220),
          finishedAt: doneLane === "done" ? Date.now() : null,
        },
        { at: Date.now(), actor: `@${targetRole}`, summary: `执行完成（${verdict}）` },
      );
      await this.reportOutcome(targetRole, event.conversationId, event.messageId, `${event.eventId}:worker`, workerOutcome);
      return;
    }

    // Pipeline mode: coder -> reviewer loop bounded strictly by config.maxHops.
    const coderRole = this.config.roles.coder ? "coder" : availableRoles[0];
    const reviewerRole = this.config.roles.reviewer ? "reviewer" : null;
    if (!coderRole) {
      this.store.updateTaskRun(runId, { lane: "done", verdict: "DONE", finishedAt: Date.now(), summary: chiefReply });
      await this.emit(chiefId, event.conversationId, chiefReply, event.messageId, `${event.eventId}:no-coder`);
      return;
    }

    const coderEff = this.resolveRoleExecution(this.config.roles[coderRole]);
    this.store.updateTaskRun(
      runId,
      {
        roleId: coderRole,
        lane: "developing",
        hops: 1,
        modelLabel: coderEff.displayLabel,
        summary: `启动协作流水线：@${coderRole}${reviewerRole ? ` → @${reviewerRole}` : ""}`,
      },
      { at: Date.now(), actor: `@${chiefId}`, summary: `启动流水线 → 派单给 @${coderRole}` },
    );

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
    let lastExternalRef: string | null = null;
    let finalVerdict = "DONE";

    while (hops < this.config.maxHops) {
      if (this.cancelledConversations.has(event.conversationId)) return;

      hops += 1;
      this.store.updateTaskRun(runId, {
        roleId: coderRole,
        lane: "developing",
        hops,
        modelLabel: coderEff.displayLabel,
        summary: `@${coderRole} 第 ${hops}/${this.config.maxHops} 棒编码与自测中…`,
      });

      const coderOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        roleId: coderRole,
        project,
        runId,
        prompt: this.withSkill(coderRole, currentPrompt, project),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      lastExternalRef = coderOutcome.externalRef ?? lastExternalRef;
      await this.reportOutcome(
        coderRole,
        event.conversationId,
        event.messageId,
        `${event.eventId}:hop-${hops}-coder`,
        coderOutcome,
      );

      if (coderOutcome.status !== "done") {
        finalVerdict = `STOPPED (${coderOutcome.status})`;
        this.store.updateTaskRun(
          runId,
          {
            lane: coderOutcome.status === "waiting_human" ? "review" : "done",
            verdict: finalVerdict,
            branch: coderOutcome.branch ?? coderOutcome.worktreePath ?? lastWorktreePath,
            externalRef: lastExternalRef,
            summary: (coderOutcome.error || coderOutcome.question || "编码阶段中止").slice(0, 220),
            finishedAt: coderOutcome.status === "waiting_human" ? null : Date.now(),
          },
          { at: Date.now(), actor: `@${coderRole}`, summary: `编码中止（${coderOutcome.status}）` },
        );
        break;
      }

      lastCoderSummary = coderOutcome.text;
      lastWorktreePath = coderOutcome.worktreePath ?? lastWorktreePath;
      this.store.updateTaskRun(
        runId,
        {
          branch: coderOutcome.branch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          summary: lastCoderSummary.slice(0, 220),
        },
        { at: Date.now(), actor: `@${coderRole}`, summary: `第 ${hops} 棒编码完成` },
      );

      if (!reviewerRole || hops >= this.config.maxHops) {
        finalVerdict = reviewerRole ? "HALTED_MAX_HOPS" : "DONE";
        break;
      }

      hops += 1;
      const reviewerEff = this.resolveRoleExecution(this.config.roles[reviewerRole]);
      this.store.updateTaskRun(
        runId,
        {
          roleId: reviewerRole,
          lane: "review",
          hops,
          modelLabel: reviewerEff.displayLabel,
          summary: `@${reviewerRole} 第 ${hops}/${this.config.maxHops} 棒独立审查中…`,
        },
        { at: Date.now(), actor: `@${reviewerRole}`, summary: "接棒进入独立只读审查" },
      );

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
        runId,
        prompt: this.withSkill(reviewerRole, reviewPrompt, project),
        outputSchema: this.reviewSchema,
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      lastExternalRef = reviewOutcome.externalRef ?? lastExternalRef;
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
        this.store.updateTaskRun(
          runId,
          {
            lane: "done",
            verdict: "PASS",
            hops,
            externalRef: lastExternalRef,
            summary: summary.slice(0, 220),
            finishedAt: Date.now(),
          },
          { at: Date.now(), actor: `@${reviewerRole}`, summary: `审查 PASS · ${summary.slice(0, 80)}` },
        );
        break;
      }

      if (hops >= this.config.maxHops) {
        finalVerdict = "HALTED_MAX_HOPS";
        this.store.updateTaskRun(
          runId,
          {
            lane: "done",
            verdict: "HALTED_MAX_HOPS",
            hops,
            externalRef: lastExternalRef,
            summary: `达 ${this.config.maxHops} 棒上限自动熔断：${summary.slice(0, 160)}`,
            finishedAt: Date.now(),
          },
          { at: Date.now(), actor: `@${reviewerRole}`, summary: "REJECT 并达最大棒数熔断" },
        );
        break;
      }

      this.store.updateTaskRun(
        runId,
        {
          roleId: coderRole,
          lane: "developing",
          summary: `@${reviewerRole} 退回返工：${issues[0] || summary.slice(0, 120)}`,
        },
        { at: Date.now(), actor: `@${reviewerRole}`, summary: `REJECT，退回 @${coderRole} 返工` },
      );

      currentPrompt = [
        `Reviewer rejected the previous change. Please fix all reported issues and re-verify:`,
        ...issues.map((i) => `- ${i}`),
        summary ? `Reviewer summary: ${summary}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    }

    if (this.cancelledConversations.has(event.conversationId)) return;

    const existingTask = this.store.getTaskRun(runId);
    if (existingTask && existingTask.lane !== "done" && existingTask.verdict !== "WAITING_HUMAN") {
      this.store.updateTaskRun(
        runId,
        {
          lane: "done",
          verdict: finalVerdict,
          hops,
          branch: lastWorktreePath,
          externalRef: lastExternalRef,
          summary:
            finalVerdict === "HALTED_MAX_HOPS"
              ? `达 ${this.config.maxHops} 棒上限自动熔断`
              : `协作结束（${finalVerdict}）`,
          finishedAt: Date.now(),
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: `流水线结束（${finalVerdict}）` },
      );
    }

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
    runId?: string;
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
        runId: params.runId,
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

  private withSkill(roleId: string, body: string, projectPath?: string | null): string {
    return this.promptStore.composePrompt({
      roleId,
      skillRelPath: this.config.roles[roleId]?.skill,
      projectPath,
      body,
    });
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
