// SPDX-License-Identifier: GPL-3.0-only

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { RunnerClient } from "./mcp-client.ts";
import { TeamProjectStore, type ProjectConfig } from "./project-store.ts";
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
  key: string;
  runner: string;
  provider: string;
  label: string;
  models: Array<{
    value: string;
    model: string;
    label: string;
    favorite: boolean;
  }>;
}

interface ResolvedProjectTarget {
  id: string | null;
  name: string | null;
  path: string | null;
  baseBranch: string;
  instructions: string | null;
  autoReadAgentsMd?: boolean;
}

// Keep outbound text strictly below Tenon's 32 KiB group / 4 KiB DM wire budgets.
const GROUP_CHUNK_BYTES = 28_000;
const DM_CHUNK_BYTES = 3_500;
const MAX_DIFF_PREVIEW_CHARS = 1_500;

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

function resolveT3BinBestEffort(): string {
  const envBin = process.env.T3_BIN?.trim();
  if (envBin) return envBin;
  const localBin = join(homedir(), ".local", "bin", "t3");
  if (existsSync(localBin)) return localBin;
  return "t3";
}

function registerProjectInT3BestEffort(repoPath: string, title?: string): void {
  try {
    const bin = resolveT3BinBestEffort();
    const args = ["project", "add"];
    if (title?.trim()) args.push("--title", title.trim());
    args.push(resolve(repoPath));
    execFileSync(bin, args, { timeout: 6000, stdio: "ignore" });
  } catch {
    // Best-effort only; t3code-mcp will also auto-register on first turn.
  }
}

export function computeGitDiffSummary(
  repoPath: string,
  baseBranch: string,
  branch: string,
): string | null {
  if (!repoPath || !branch || !existsSync(repoPath)) return null;
  try {
    const stat = execFileSync("git", ["-C", repoPath, "diff", "--stat", `${baseBranch}...${branch}`], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const patch = execFileSync(
      "git",
      ["-C", repoPath, "diff", "--no-color", "-U2", `${baseBranch}...${branch}`],
      {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    const combined = [stat, patch].filter(Boolean).join("\n\n");
    if (!combined) return null;
    return combined.length > MAX_DIFF_PREVIEW_CHARS
      ? `${combined.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n...(diff truncated)`
      : combined;
  } catch {
    return null;
  }
}

export function mergeGitBranchIntoBase(
  repoPath: string,
  baseBranch: string,
  branch: string,
): { ok: boolean; detail: string } {
  if (!repoPath || !branch) {
    return { ok: false, detail: "缺少仓库路径或目标分支信息" };
  }
  if (!existsSync(repoPath)) {
    return { ok: false, detail: `仓库目录不存在：${repoPath}` };
  }
  try {
    const dirty = execFileSync("git", ["-C", repoPath, "status", "--porcelain"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (dirty) {
      return { ok: false, detail: "主工作区存在未提交改动，请先提交或清理后再合并。" };
    }
    const currentHead = execFileSync("git", ["-C", repoPath, "symbolic-ref", "--short", "HEAD"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (currentHead !== baseBranch) {
      execFileSync("git", ["-C", repoPath, "checkout", baseBranch], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    execFileSync("git", ["-C", repoPath, "merge", "--no-edit", branch], {
      encoding: "utf8",
      timeout: 10000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const sha = execFileSync("git", ["-C", repoPath, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { ok: true, detail: `已将分支 ${branch} 合并到 ${baseBranch}（${sha}）` };
  } catch (err) {
    try {
      execFileSync("git", ["-C", repoPath, "merge", "--abort"], { timeout: 3000, stdio: "ignore" });
    } catch {
      // Ignore if not in merge state.
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: `合并失败（已自动中止，未污染主分支）：${msg.slice(0, 180)}` };
  }
}

export class TeamOrchestrator {
  private readonly config: TeamConfig;
  private readonly baseDir: string;
  private readonly rolesFilePath?: string;
  private readonly promptStore: TeamPromptStore;
  private readonly projectStore: TeamProjectStore;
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
  private boardProjectFilter = ""; // "" = all, "__scratch__" = no project, else projectId

  constructor(params: {
    config: TeamConfig;
    baseDir: string;
    rolesFilePath?: string;
    promptsFilePath?: string;
    projectsFilePath?: string;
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
    this.projectStore = new TeamProjectStore(params.projectsFilePath);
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
   * Queries `runner_list_targets` on every bound MCP runner so dropdowns & project catalog
   * always display real enabled models and real local T3 Code projects (zero fake data).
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
          if (Array.isArray(res.projects)) {
            const discovered = res.projects
              .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
              .map((p) => ({
                id: typeof p.id === "string" ? p.id : "",
                title: typeof p.title === "string" ? p.title : "",
                path: typeof p.path === "string" ? p.path : "",
              }))
              .filter((p) => Boolean(p.path));
            if (discovered.length > 0) {
              this.projectStore.syncDiscoveredProjects(discovered);
            }
          }
        } catch {
          // Preserve previous cache if a single runner is momentarily unreachable.
        }
      }),
    );
    this.lastCatalogRefreshAt = Date.now();
  }

  getProjectStore(): TeamProjectStore {
    return this.projectStore;
  }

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
    if (pageId === "settings" || pageId === "board" || pageId === "projects") {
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
      (m) =>
        m.model === displayModel ||
        m.value === (displayProvider ? `${displayProvider}::${displayModel}` : displayModel),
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

  private toProjectTarget(proj: ProjectConfig | null, fallbackPath?: string | null): ResolvedProjectTarget {
    if (proj) {
      return {
        id: proj.id,
        name: proj.name,
        path: proj.path,
        baseBranch: proj.baseBranch || "main",
        instructions: proj.instructions || null,
        autoReadAgentsMd: proj.autoReadAgentsMd,
      };
    }
    if (fallbackPath && fallbackPath.trim()) {
      const matched = this.projectStore.getByPath(fallbackPath);
      if (matched) return this.toProjectTarget(matched);
      return {
        id: null,
        name: basename(fallbackPath.trim()) || fallbackPath.trim(),
        path: fallbackPath.trim(),
        baseBranch: "main",
        instructions: null,
      };
    }
    return { id: null, name: null, path: null, baseBranch: "main", instructions: null };
  }

  /**
   * Builds a declarative A2UI v0.9 Page Surface for 'board', 'projects', 'prompts', or 'settings'.
   */
  getUiSurface(pageId: string): unknown[] {
    if (pageId === "settings") return this.buildSettingsSurface();
    if (pageId === "prompts") return this.buildPromptsSurface();
    if (pageId === "projects") return this.buildProjectsSurface();
    return this.buildBoardSurface();
  }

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

    if (actionId === "add_project") {
      const pathStr = typeof data.new_project_path === "string" ? data.new_project_path.trim() : "";
      const name = typeof data.new_project_name === "string" ? data.new_project_name.trim() : "";
      const aliases = typeof data.new_project_aliases === "string" ? data.new_project_aliases : "";
      const baseBranch = typeof data.new_project_branch === "string" ? data.new_project_branch.trim() : "";
      const instructions =
        typeof data.new_project_instructions === "string" ? data.new_project_instructions.trim() : "";
      const autoReadAgentsMd =
        typeof data.new_project_agents_md === "boolean" ? data.new_project_agents_md : true;

      if (!pathStr) {
        this.lastUiNotice = "请填写本地项目路径";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildProjectsSurface() };
      }
      if (!existsSync(resolve(pathStr))) {
        this.lastUiNotice = `目录不存在：${pathStr}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildProjectsSurface() };
      }
      const created = this.projectStore.addOrUpdateProject({
        name: name || undefined,
        path: pathStr,
        aliases,
        baseBranch: baseBranch || undefined,
        instructions,
        autoReadAgentsMd,
        source: "manual",
      });
      registerProjectInT3BestEffort(created.path, created.name);
      this.lastUiNotice = `已添加项目「${created.name}」（可用 #${created.id} 在任意会话指派）`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildProjectsSurface() };
    }

    if (actionId === "save_projects" || actionId.startsWith("save_project:")) {
      const targetId = actionId.startsWith("save_project:")
        ? actionId.slice("save_project:".length).trim()
        : null;
      const list = targetId
        ? [this.projectStore.getById(targetId)].filter((x): x is ProjectConfig => Boolean(x))
        : this.projectStore.listProjects();
      for (const p of list) {
        const name = data[`proj_${p.id}_name`];
        const aliases = data[`proj_${p.id}_aliases`];
        const branch = data[`proj_${p.id}_branch`];
        const instructions = data[`proj_${p.id}_instructions`];
        const agentsMd = data[`proj_${p.id}_agents_md`];
        this.projectStore.addOrUpdateProject({
          id: p.id,
          path: p.path,
          name: typeof name === "string" ? name : p.name,
          aliases: typeof aliases === "string" || Array.isArray(aliases) ? (aliases as string | string[]) : p.aliases,
          baseBranch: typeof branch === "string" ? branch : p.baseBranch,
          instructions: typeof instructions === "string" ? instructions : p.instructions,
          autoReadAgentsMd: typeof agentsMd === "boolean" ? agentsMd : p.autoReadAgentsMd,
        });
      }
      this.lastUiNotice = "项目配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildProjectsSurface() };
    }

    if (actionId.startsWith("delete_project:")) {
      const id = actionId.slice("delete_project:".length).trim();
      const ok = this.projectStore.removeProject(id);
      if (this.boardProjectFilter === id) this.boardProjectFilter = "";
      this.lastUiNotice = ok ? "已从项目列表移除（不删除磁盘文件）" : "未找到对应项目";
      return { ok, notice: this.lastUiNotice, a2ui: this.buildProjectsSurface() };
    }

    if (actionId === "sync_projects") {
      await this.refreshRunnerCatalog(true);
      this.lastUiNotice = `已同步本机 T3 Code 项目，共 ${this.projectStore.listProjects().length} 个`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildProjectsSurface() };
    }

    if (actionId.startsWith("filter_project:")) {
      const next = actionId.slice("filter_project:".length).trim();
      this.boardProjectFilter = next === "all" ? "" : next;
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换项目视图", a2ui: this.buildBoardSurface() };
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
      const knownConvs = this.store.listKnownConversationIds();
      const rawConv = typeof data.new_task_conversation === "string" ? data.new_task_conversation.trim() : "";
      const conversationId = rawConv || knownConvs[0] || "group:team-board";

      const rawProjId = typeof data.new_task_project === "string" ? data.new_task_project.trim() : "";
      const chosenProject = rawProjId ? this.projectStore.matchReference(rawProjId) : null;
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
        projectId: chosenProject?.id ?? null,
        projectName: chosenProject?.name ?? null,
        projectPath: chosenProject?.path ?? null,
        summary: autoDispatch
          ? `已从看板派单给 @${roleId}${chosenProject ? `（项目：${chosenProject.name}）` : ""}，正在启动…`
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

    if (actionId === "merge_task" || actionId.startsWith("merge_task:")) {
      const runId = actionId.startsWith("merge_task:")
        ? actionId.slice("merge_task:".length).trim()
        : String(data.runId ?? "").trim();
      const res = await this.performHumanMerge(runId);
      this.lastUiNotice = res.notice;
      return { ok: res.ok, notice: res.notice, a2ui: this.buildBoardSurface() };
    }

    if (
      actionId === "archive_task" ||
      actionId.startsWith("archive_task:") ||
      actionId === "approve_task" ||
      actionId.startsWith("approve_task:")
    ) {
      const runId = actionId.includes(":")
        ? actionId.split(":").slice(1).join(":").trim()
        : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) {
        this.lastUiNotice = "未找到对应任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
      }
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "APPROVED", finishedAt: Date.now(), summary: "人工确认并归档（未自动合并主分支）。" },
        { at: Date.now(), actor: "人工", summary: "确认通过并归档" },
      );
      this.lastUiNotice = `已确认归档：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
    }

    if (actionId === "retry_task" || actionId.startsWith("retry_task:")) {
      const runId = actionId.startsWith("retry_task:")
        ? actionId.slice("retry_task:".length).trim()
        : String(data.runId ?? "").trim();
      const feedback =
        typeof data[`feedback_${runId}`] === "string"
          ? String(data[`feedback_${runId}`]).trim()
          : typeof data.feedback === "string"
            ? data.feedback.trim()
            : "";
      const task = this.store.getTaskRun(runId);
      if (!task) {
        this.lastUiNotice = "未找到对应任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.buildBoardSurface() };
      }
      const nextPrompt = feedback
        ? `${task.prompt}\n\n人工返工意见：\n${feedback}`
        : task.prompt;
      this.store.updateTaskRun(
        runId,
        {
          lane: "developing",
          verdict: null,
          hops: 0,
          finishedAt: null,
          summary: feedback ? `人工打回返工：${feedback.slice(0, 120)}` : `已重新触发 @${task.roleId} 返工执行…`,
        },
        { at: Date.now(), actor: "人工", summary: feedback ? `退回返工：${feedback.slice(0, 80)}` : "触发重试返工" },
      );
      void this.launchKanbanTask(runId, nextPrompt);
      this.lastUiNotice = `已退回返工：${task.title}`;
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
          : payload.surfaceId === "team-bot-projects"
            ? "projects"
            : "board";
    if (page === "settings" || page === "board" || page === "projects") {
      await this.refreshRunnerCatalog(true);
    }
    return { ok: true, notice: "已刷新", a2ui: this.getUiSurface(page) };
  }

  private async performHumanMerge(runId: string): Promise<{ ok: boolean; notice: string }> {
    const task = this.store.getTaskRun(runId);
    if (!task) return { ok: false, notice: "未找到对应任务" };
    const project = task.projectId
      ? this.projectStore.getById(task.projectId)
      : task.projectPath
        ? this.projectStore.getByPath(task.projectPath)
        : null;
    const repoPath = project?.path ?? task.projectPath;
    const baseBranch = project?.baseBranch ?? "main";
    const branch = task.branch;
    if (!repoPath || !branch) {
      return { ok: false, notice: "该任务缺少仓库路径或独立分支，无法执行自动合并。" };
    }
    const merged = mergeGitBranchIntoBase(repoPath, baseBranch, branch);
    if (!merged.ok) {
      this.store.updateTaskRun(
        runId,
        { summary: merged.detail },
        { at: Date.now(), actor: "人工", summary: `尝试合并失败：${merged.detail}` },
      );
      return { ok: false, notice: merged.detail };
    }
    this.store.updateTaskRun(
      runId,
      {
        lane: "done",
        verdict: "MERGED",
        finishedAt: Date.now(),
        summary: merged.detail,
      },
      { at: Date.now(), actor: "人工", summary: merged.detail },
    );
    await this.emit(
      this.config.coordinatorBotId,
      task.conversationId,
      `人工验收通过，${merged.detail}（任务：${task.title}）。`,
      null,
      `merge:${runId}:${Date.now()}`,
    ).catch(() => {});
    return { ok: true, notice: merged.detail };
  }

  private async launchKanbanTask(runId: string, overridePrompt?: string): Promise<void> {
    const task = this.store.getTaskRun(runId);
    if (!task) return;
    const prompt = overridePrompt ?? task.prompt;
    const explicitProject = task.projectId
      ? this.projectStore.getById(task.projectId)
      : task.projectPath
        ? this.projectStore.getByPath(task.projectPath)
        : null;
    const syntheticEvent: BotInboundEvent = {
      schemaVersion: 1,
      eventId: `board-${runId}-${Date.now().toString(36)}`,
      type: "message",
      botId: task.roleId,
      conversationId: task.conversationId,
      messageId: `board-msg-${runId}`,
      senderId: "desktop-board",
      text: prompt,
      ts: Date.now(),
    };
    try {
      if (task.roleId === this.config.coordinatorBotId) {
        await this.runChiefFlow(syntheticEvent, prompt, runId, explicitProject);
      } else {
        await this.runSingleRoleFlow(syntheticEvent, task.roleId, prompt, runId, explicitProject);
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
    for (const j of runningJobs) activeByRole.set(j.roleId, j);

    const tasks = this.store.listTaskRuns(40);
    const projects = this.projectStore.listProjects();
    const conversations = this.store.listKnownConversationIds();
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
      projects,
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
    const projects = this.projectStore.listProjects();
    const allTasks = this.store.listTaskRuns(24, this.boardProjectFilter || undefined);
    const knownConvs = this.store.listKnownConversationIds();

    const byLane: Record<TaskLane, TaskRunRecord[]> = {
      backlog: [],
      developing: [],
      review: [],
      done: [],
    };
    for (const t of allTasks) byLane[t.lane].push(t);

    const components: Array<Record<string, unknown>> = [];
    const dataModel: Record<string, unknown> = {
      new_task_title: "",
      new_task_prompt: "",
      new_task_project:
        this.boardProjectFilter && this.boardProjectFilter !== "__scratch__" ? this.boardProjectFilter : "",
      new_task_role: this.config.coordinatorBotId,
      new_task_conversation: knownConvs[0] || "group:team-board",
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

    // 1. 3-column live role station strip
    const stationCardIds: string[] = [];
    for (const roleId of roleIds) {
      const r = this.config.roles[roleId];
      const eff = this.resolveRoleExecution(r);
      const active = activeByRole.get(roleId);
      const cardId = `station_${roleId}`;
      const modelId = `station_model_${roleId}`;
      const srcId = `station_src_${roleId}`;
      const cardTone = active ? (roleId === "reviewer" ? "warning" : "primary") : "default";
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
        { id: modelId, component: "Text", text: eff.displayLabel, style: "caption", tone: "muted" },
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

    // 2. Project filter strip (first-class projects!)
    if (projects.length > 0) {
      const filterBtnIds: string[] = ["flt_all", "flt_scratch"];
      components.push(
        {
          id: "flt_all",
          component: "Button",
          label: "全部项目",
          actionId: "filter_project:all",
          tone: this.boardProjectFilter === "" ? "primary" : "muted",
        },
        {
          id: "flt_scratch",
          component: "Button",
          label: "无项目",
          actionId: "filter_project:__scratch__",
          tone: this.boardProjectFilter === "__scratch__" ? "primary" : "muted",
        },
      );
      for (const p of projects.slice(0, 5)) {
        const bid = `flt_p_${p.id}`;
        filterBtnIds.push(bid);
        components.push({
          id: bid,
          component: "Button",
          label: p.name,
          actionId: `filter_project:${p.id}`,
          tone: this.boardProjectFilter === p.id ? "primary" : "muted",
        });
      }
      rootChildren.push("project_filter_row");
      components.push({ id: "project_filter_row", component: "Row", children: filterBtnIds });
    }

    // 3. Collapsible "+ 新建任务" composer (project is a first-class dropdown, NOT bound to conversation)
    const projectOptions = [
      { value: "", label: "不指定（无项目 / 由 @chief 根据内容识别）" },
      ...projects.map((p) => ({
        value: p.id,
        label: p.aliases.length > 0 ? `${p.name}（${p.aliases.join(" / ")}）` : p.name,
      })),
    ];
    const convOptions = (knownConvs.length > 0 ? knownConvs : ["group:team-board"]).map((id) => ({
      value: id,
      label: id,
    }));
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
        title: "+ 新建任务（可选项目，直接派单并同步群聊）",
        defaultExpanded: false,
        children: [
          "new_task_title_inp",
          "new_task_prompt_inp",
          "new_task_meta_grid",
          "new_task_conv_sel",
          "new_task_actions",
        ],
      },
      {
        id: "new_task_title_inp",
        component: "TextInput",
        label: "任务标题",
        bindingPath: "new_task_title",
        placeholder: "例如：新增 formatJson 格式化输出与单元测试",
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
        children: ["new_task_proj_sel", "new_task_role_sel"],
      },
      {
        id: "new_task_proj_sel",
        component: "Select",
        label: "所属项目（可选）",
        bindingPath: "new_task_project",
        options: projectOptions,
        defaultValue: String(dataModel.new_task_project),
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
        id: "new_task_conv_sel",
        component: "Select",
        label: "同步通知会话",
        bindingPath: "new_task_conversation",
        options: convOptions,
        defaultValue: String(dataModel.new_task_conversation),
      },
      { id: "new_task_actions", component: "Row", children: ["btn_add_backlog", "btn_dispatch_now"] },
      { id: "btn_add_backlog", component: "Button", label: "加入待规划", actionId: "create_task", tone: "muted" },
      {
        id: "btn_dispatch_now",
        component: "Button",
        label: "立即派单执行",
        actionId: "create_and_dispatch_task",
        tone: "primary",
      },
    );

    // 4. 4-Stage Kanban Grid (2x2 on desktop, 1-col on phone)
    const laneSpecs: Array<{ lane: TaskLane; title: string; emptyText: string }> = [
      { lane: "backlog", title: "待规划 / 排队", emptyText: "暂无待规划任务，点上方「+ 新建任务」或在聊天里 @chief" },
      { lane: "developing", title: "开发中", emptyText: "当前无进行中的开发任务" },
      { lane: "review", title: "审查 / 待确认", emptyText: "当前无待审查或待人工合并的任务" },
      { lane: "done", title: "已完成 / 异常", emptyText: "尚无已完成记录" },
    ];

    const laneCardIds: string[] = [];
    for (const spec of laneSpecs) {
      const items = byLane[spec.lane].slice(0, 3);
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
            t.verdict === "MERGED" || t.verdict === "PASS" || t.verdict === "APPROVED" || t.verdict === "DONE"
              ? "success"
              : t.verdict === "READY_TO_MERGE"
                ? "warning"
                : t.verdict === "HALTED_MAX_HOPS" || t.verdict === "FAILED" || t.verdict === "CANCELLED"
                  ? "danger"
                  : spec.lane === "review"
                    ? "warning"
                    : spec.lane === "developing"
                      ? "primary"
                      : "muted";
          const pillLabel =
            t.verdict === "READY_TO_MERGE"
              ? "待人工合并"
              : t.verdict === "MERGED"
                ? "已合并"
                : t.verdict
                  ? t.verdict
                  : `@${t.roleId}`;

          const metaChildren = [`${prefix}_badge`];
          if (t.projectName) {
            metaChildren.push(`${prefix}_proj`);
            components.push({
              id: `${prefix}_proj`,
              component: "Badge",
              label: t.projectName,
              tone: "muted",
            });
          }
          metaChildren.push(`${prefix}_hops`);
          components.push(
            { id: `${prefix}_meta`, component: "Row", children: metaChildren },
            { id: `${prefix}_badge`, component: "Badge", label: pillLabel, tone: verdictTone },
            {
              id: `${prefix}_hops`,
              component: "Text",
              text: `${t.hops}/${t.maxHops} 棒${t.modelLabel ? ` · ${t.modelLabel}` : ""}`,
              style: "caption",
              tone: "muted",
            },
          );

          if (spec.lane === "developing" || (spec.lane === "review" && t.verdict !== "READY_TO_MERGE")) {
            const pct = Math.min(95, Math.max(20, Math.round(((t.hops || 1) / Math.max(1, t.maxHops)) * 100)));
            cardChildren.push(`${prefix}_prog`);
            components.push({ id: `${prefix}_prog`, component: "Progress", value: pct });
          }

          if (t.summary) {
            cardChildren.push(`${prefix}_sum`);
            components.push({
              id: `${prefix}_sum`,
              component: "Text",
              text: t.summary.length > 150 ? `${t.summary.slice(0, 149)}…` : t.summary,
              style: "caption",
              tone: "default",
            });
          }

          if (t.diffSummary) {
            cardChildren.push(`${prefix}_diff`);
            components.push(
              {
                id: `${prefix}_diff`,
                component: "Collapsible",
                title: `查看改动与 Diff（${t.branch ?? "worktree"}）`,
                defaultExpanded: false,
                children: [`${prefix}_diff_code`],
              },
              {
                id: `${prefix}_diff_code`,
                component: "CodeBlock",
                language: "diff",
                code: t.diffSummary,
              },
            );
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
              { id: `${prefix}_tl_txt`, component: "Text", text: tlLines, style: "caption", tone: "muted" },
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
              text: `分支：${t.branch}`,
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
            if (t.verdict === "READY_TO_MERGE" && t.branch && t.projectPath) {
              const proj = t.projectId ? this.projectStore.getById(t.projectId) : null;
              const base = proj?.baseBranch ?? "main";
              cardActionIds.push(`${prefix}_act_merge`, `${prefix}_act_archive`, `${prefix}_act_retry`);
              components.push(
                {
                  id: `${prefix}_act_merge`,
                  component: "Button",
                  label: `合并到 ${base}`,
                  actionId: `merge_task:${t.runId}`,
                  tone: "primary",
                },
                {
                  id: `${prefix}_act_archive`,
                  component: "Button",
                  label: "仅归档",
                  actionId: `archive_task:${t.runId}`,
                  tone: "muted",
                },
                {
                  id: `${prefix}_act_retry`,
                  component: "Button",
                  label: "退回返工",
                  actionId: `retry_task:${t.runId}`,
                  tone: "muted",
                },
              );
            } else {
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
                  label: "退回返工",
                  actionId: `retry_task:${t.runId}`,
                  tone: "muted",
                },
              );
            }
          } else if (
            t.verdict !== "MERGED" &&
            t.verdict !== "PASS" &&
            t.verdict !== "APPROVED" &&
            t.verdict !== "DONE"
          ) {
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
            components.push({ id: `${prefix}_acts`, component: "Row", children: cardActionIds });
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

    rootChildren.push("kanban_grid", "actions_row");
    components.push(
      { id: "kanban_grid", component: "Grid", columns: 2, children: laneCardIds },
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

    components.unshift({ id: "root", component: "Column", children: rootChildren });

    return [
      { createSurface: { surfaceId: "team-bot-board", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId: "team-bot-board", components } },
      { updateDataModel: { surfaceId: "team-bot-board", value: dataModel } },
    ];
  }

  private buildProjectsSurface(): unknown[] {
    const projects = this.projectStore.listProjects();
    const dataModel: Record<string, unknown> = {
      new_project_path: "",
      new_project_name: "",
      new_project_aliases: "",
      new_project_branch: "main",
      new_project_instructions: "",
      new_project_agents_md: true,
    };

    const components: Array<Record<string, unknown>> = [];
    const rootChildren: string[] = [];

    if (this.lastUiNotice) {
      rootChildren.push("proj_notice");
      components.push({
        id: "proj_notice",
        component: "Callout",
        title: "状态提示",
        text: this.lastUiNotice,
        tone: "success",
      });
    } else {
      rootChildren.push("proj_hint");
      components.push({
        id: "proj_hint",
        component: "Callout",
        title: "项目一等公民（不绑死角色与群聊）",
        text: "在任意 1:1 或群聊里使用 #项目名 / #别名 或自然语言提及项目，@chief 会自动识别并按项目隔离线程；不提项目时默认无目录纯对话。",
        tone: "muted",
      });
    }

    if (projects.length > 0) {
      const projTabs: Array<{ id: string; label: string; child: string }> = [];
      for (const p of projects.slice(0, 8)) {
        dataModel[`proj_${p.id}_name`] = p.name;
        dataModel[`proj_${p.id}_aliases`] = p.aliases.join(", ");
        dataModel[`proj_${p.id}_branch`] = p.baseBranch;
        dataModel[`proj_${p.id}_instructions`] = p.instructions;
        dataModel[`proj_${p.id}_agents_md`] = p.autoReadAgentsMd;

        projTabs.push({ id: `prtab_${p.id}`, label: p.name, child: `prpanel_${p.id}` });
        components.push(
          {
            id: `prpanel_${p.id}`,
            component: "Column",
            children: [
              `pr_path_${p.id}`,
              `pr_grid_${p.id}`,
              `pr_aliases_${p.id}`,
              `pr_agents_${p.id}`,
              `pr_inst_${p.id}`,
              `pr_acts_${p.id}`,
            ],
          },
          { id: `pr_path_${p.id}`, component: "KeyValue", label: "本地目录", value: p.path },
          {
            id: `pr_grid_${p.id}`,
            component: "Grid",
            columns: 2,
            children: [`pr_name_${p.id}`, `pr_branch_${p.id}`],
          },
          {
            id: `pr_name_${p.id}`,
            component: "TextInput",
            label: "项目名称",
            bindingPath: `proj_${p.id}_name`,
            defaultValue: p.name,
          },
          {
            id: `pr_branch_${p.id}`,
            component: "TextInput",
            label: "默认基线分支（合并目标）",
            bindingPath: `proj_${p.id}_branch`,
            defaultValue: p.baseBranch,
          },
          {
            id: `pr_aliases_${p.id}`,
            component: "TextInput",
            label: "聊天别名（逗号分隔，用于 #别名 或自然语言识别）",
            bindingPath: `proj_${p.id}_aliases`,
            placeholder: "例如：榫卯, tenon, 移动端",
            defaultValue: p.aliases.join(", "),
          },
          {
            id: `pr_agents_${p.id}`,
            component: "Switch",
            label: "执行时自动读取仓库根目录 AGENTS.md / CLAUDE.md",
            bindingPath: `proj_${p.id}_agents_md`,
            defaultChecked: p.autoReadAgentsMd,
          },
          {
            id: `pr_inst_${p.id}`,
            component: "TextInput",
            label: "项目专属规则 / 补充说明（可选）",
            bindingPath: `proj_${p.id}_instructions`,
            placeholder: "例如：运行 pnpm test 验收，禁止改动 migrations/",
            defaultValue: p.instructions,
            multiline: true,
            minLines: 3,
          },
          {
            id: `pr_acts_${p.id}`,
            component: "Row",
            children: [`pr_del_${p.id}`, `pr_save_${p.id}`],
          },
          {
            id: `pr_del_${p.id}`,
            component: "ConfirmAction",
            label: "移出列表",
            confirmPrompt: `仅从项目列表移出「${p.name}」（不删除本地文件），确认？`,
            actionId: `delete_project:${p.id}`,
            tone: "danger",
          },
          {
            id: `pr_save_${p.id}`,
            component: "Button",
            label: "保存项目配置",
            actionId: `save_project:${p.id}`,
            tone: "primary",
          },
        );
      }
      rootChildren.push("projects_card");
      components.push(
        {
          id: "projects_card",
          component: "Card",
          title: `已关联项目（${projects.length}）`,
          children: ["projects_tabs"],
        },
        { id: "projects_tabs", component: "Tabs", tabs: projTabs },
      );
    }

    rootChildren.push("add_project_drawer", "proj_footer_acts");
    components.push(
      {
        id: "add_project_drawer",
        component: "Collapsible",
        title: "+ 添加本地仓库项目（自动注册到 T3 Code）",
        defaultExpanded: projects.length === 0,
        children: [
          "inp_new_proj_path",
          "new_proj_grid",
          "inp_new_proj_aliases",
          "sw_new_proj_agents",
          "inp_new_proj_inst",
          "new_proj_acts",
        ],
      },
      {
        id: "inp_new_proj_path",
        component: "TextInput",
        label: "本地仓库绝对路径",
        bindingPath: "new_project_path",
        placeholder: "/Users/yourname/code/my-project",
        defaultValue: "",
      },
      {
        id: "new_proj_grid",
        component: "Grid",
        columns: 2,
        children: ["inp_new_proj_name", "inp_new_proj_branch"],
      },
      {
        id: "inp_new_proj_name",
        component: "TextInput",
        label: "项目名称（留空自动取目录名）",
        bindingPath: "new_project_name",
        placeholder: "my-project",
        defaultValue: "",
      },
      {
        id: "inp_new_proj_branch",
        component: "TextInput",
        label: "默认基线分支",
        bindingPath: "new_project_branch",
        defaultValue: "main",
      },
      {
        id: "inp_new_proj_aliases",
        component: "TextInput",
        label: "聊天别名（逗号分隔，可选）",
        bindingPath: "new_project_aliases",
        placeholder: "例如：主仓, 客户端",
        defaultValue: "",
      },
      {
        id: "sw_new_proj_agents",
        component: "Switch",
        label: "自动读取仓库 AGENTS.md / CLAUDE.md",
        bindingPath: "new_project_agents_md",
        defaultChecked: true,
      },
      {
        id: "inp_new_proj_inst",
        component: "TextInput",
        label: "项目专属规则（可选）",
        bindingPath: "new_project_instructions",
        placeholder: "测试命令、代码规范等…",
        defaultValue: "",
        multiline: true,
        minLines: 2,
      },
      { id: "new_proj_acts", component: "Row", children: ["btn_add_proj"] },
      { id: "btn_add_proj", component: "Button", label: "添加项目", actionId: "add_project", tone: "primary" },
      { id: "proj_footer_acts", component: "Row", children: ["btn_sync_proj"] },
      { id: "btn_sync_proj", component: "Button", label: "同步 T3 Code 项目", actionId: "sync_projects", tone: "muted" },
    );

    components.unshift({ id: "root", component: "Column", children: rootChildren });

    return [
      { createSurface: { surfaceId: "team-bot-projects", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId: "team-bot-projects", components } },
      { updateDataModel: { surfaceId: "team-bot-projects", value: dataModel } },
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
          children: [`pbadge_${roleId}`, `pinp_${roleId}`, `pskills_card_${roleId}`, `prole_acts_${roleId}`],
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
        { id: `prole_acts_${roleId}`, component: "Row", children: [`btn_reset_prompt_${roleId}`] },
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
      { id: "repo_guide_card", component: "Card", title: "仓库规范自动注入", children: ["sw_auto_agents_md"] },
      {
        id: "sw_auto_agents_md",
        component: "Switch",
        label: "任务关联项目时默认读取根目录 AGENTS.md / CLAUDE.md",
        bindingPath: "autoReadRepoAgentsMd",
        defaultChecked: this.promptStore.getAutoReadRepoAgentsMd(),
      },
      { id: "prompts_tabs_card", component: "Card", title: "按角色编辑 Prompt 与 Skills", children: ["prompts_tabs"] },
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
      { createSurface: { surfaceId: "team-bot-prompts", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId: "team-bot-prompts", components } },
      { updateDataModel: { surfaceId: "team-bot-prompts", value: dataModel } },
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

      roleTabs.push({ id: `tab_${roleId}`, label: `@${roleId} · ${r.displayName}`, child: `cfg_panel_${roleId}` });
      roleNodes.push(
        {
          id: `cfg_panel_${roleId}`,
          component: "Column",
          children: [`cfg_src_badge_${roleId}`, `cfg_cascade_grid_${roleId}`, `cfg_adv_${roleId}`],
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
      { id: "root", component: "Column", children: ["status_callout", "roles_tabs_card", "global_adv_drawer", "actions_row"] },
      {
        id: "status_callout",
        component: "Callout",
        title: "默认继承策略",
        text: { path: "/notice" },
        tone: this.lastUiNotice ? "success" : "muted",
      },
      { id: "roles_tabs_card", component: "Card", title: "按角色配置智能体与模型", children: ["roles_tabs"] },
      { id: "roles_tabs", component: "Tabs", tabs: roleTabs },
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
      { createSurface: { surfaceId: "team-bot-settings", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId: "team-bot-settings", components } },
      { updateDataModel: { surfaceId: "team-bot-settings", value: dataModel } },
    ];
  }

  private buildPipelineProgressA2ui(params: {
    surfaceId: string;
    phase: string;
    progress: number;
    tone: "primary" | "warning" | "success" | "danger";
    summary: string;
    projectName?: string | null;
    branch?: string | null;
    diffSummary?: string | null;
    running?: boolean;
    readyToMergeRunId?: string | null;
    baseBranch?: string | null;
  }): unknown[] {
    const isRunning = params.running === true;
    const isReadyToMerge = Boolean(params.readyToMergeRunId);
    const rootChildren = ["badge", "prog", "callout"];
    if (params.projectName) rootChildren.push("proj_kv");
    if (params.branch) rootChildren.push("branch_kv");
    if (params.diffSummary) rootChildren.push("diff_drawer");
    if (isRunning || isReadyToMerge) rootChildren.push("actions_row");

    return [
      { createSurface: { surfaceId: params.surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      {
        updateComponents: {
          surfaceId: params.surfaceId,
          components: [
            { id: "root", component: "Card", title: "Team Pipeline", children: rootChildren },
            { id: "badge", component: "Badge", label: { path: "/phase" }, tone: params.tone },
            { id: "prog", component: "Progress", value: { path: "/progress" }, label: { path: "/phase" } },
            { id: "callout", component: "Callout", title: { path: "/phase" }, text: { path: "/summary" }, tone: params.tone },
            ...(params.projectName
              ? [{ id: "proj_kv", component: "KeyValue", label: "项目", value: { path: "/projectName" } }]
              : []),
            ...(params.branch
              ? [{ id: "branch_kv", component: "KeyValue", label: "分支", value: { path: "/branch" } }]
              : []),
            ...(params.diffSummary
              ? [
                  {
                    id: "diff_drawer",
                    component: "Collapsible",
                    title: "查看改动与 Diff",
                    defaultExpanded: false,
                    children: ["diff_code"],
                  },
                  { id: "diff_code", component: "CodeBlock", language: "diff", code: params.diffSummary },
                ]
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
              : isReadyToMerge
                ? [
                    { id: "actions_row", component: "Row", children: ["btn_merge_pipe", "btn_arch_pipe", "btn_retry_pipe"] },
                    {
                      id: "btn_merge_pipe",
                      component: "Button",
                      label: `合并到 ${params.baseBranch ?? "main"}`,
                      actionId: `merge_task:${params.readyToMergeRunId}`,
                      tone: "primary",
                    },
                    {
                      id: "btn_arch_pipe",
                      component: "Button",
                      label: "仅归档",
                      actionId: `archive_task:${params.readyToMergeRunId}`,
                      tone: "muted",
                    },
                    {
                      id: "btn_retry_pipe",
                      component: "Button",
                      label: "退回返工",
                      actionId: `retry_task:${params.readyToMergeRunId}`,
                      tone: "muted",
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
            ...(params.projectName ? { projectName: params.projectName } : {}),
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

    await this.refreshRunnerCatalog(false);

    if (event.type === "command") {
      await this.handleCommand(event);
      return;
    }

    if (event.type === "callback") {
      const action = (event.actionId ?? event.callbackData ?? "").trim();
      if (action === "stop_pipeline") {
        await this.handleCommand({ ...event, type: "command", command: "stop", args: [] });
        return;
      }
      if (action.startsWith("merge_task:")) {
        const runId = action.slice("merge_task:".length).trim();
        const res = await this.performHumanMerge(runId);
        if (!res.ok) {
          await this.emit(
            this.config.coordinatorBotId,
            event.conversationId,
            res.notice,
            event.messageId,
            `${event.eventId}:merge-err`,
          );
        }
        return;
      }
      if (action.startsWith("archive_task:") || action.startsWith("approve_task:")) {
        const runId = action.split(":").slice(1).join(":").trim();
        const out = await this.handleUiAction({ surfaceId: "team-bot-board", actionId: action, dataModel: { runId } });
        await this.emit(
          this.config.coordinatorBotId,
          event.conversationId,
          out.notice,
          event.messageId,
          `${event.eventId}:arch`,
        );
        return;
      }
      if (action.startsWith("retry_task:")) {
        const runId = action.slice("retry_task:".length).trim();
        const out = await this.handleUiAction({ surfaceId: "team-bot-board", actionId: action, dataModel: { runId } });
        await this.emit(
          this.config.coordinatorBotId,
          event.conversationId,
          out.notice,
          event.messageId,
          `${event.eventId}:retry`,
        );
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

    // Extract explicit #project tag or reply-to-message inherited project before dispatch.
    const hashHit = this.projectStore.resolveFromHashTag(text);
    let explicitProject: ProjectConfig | null = hashHit?.project ?? null;
    const effectiveText = hashHit ? hashHit.cleanedText : text;

    if (!explicitProject && event.replyToMessageId) {
      const replied = this.store.findTurnByMessageId(event.replyToMessageId);
      if (replied?.projectId) {
        explicitProject = this.projectStore.getById(replied.projectId);
      } else if (replied?.projectPath) {
        explicitProject = this.projectStore.getByPath(replied.projectPath);
      }
    }

    this.store.recordConversationTurn({
      conversationId: event.conversationId,
      messageId: event.messageId,
      sender: `user`,
      text,
      projectId: explicitProject?.id ?? null,
      projectName: explicitProject?.name ?? null,
      projectPath: explicitProject?.path ?? null,
    });

    if (roleId === this.config.coordinatorBotId) {
      await this.runChiefFlow(event, effectiveText, undefined, explicitProject);
    } else {
      const fallbackProject = explicitProject ?? this.projectStore.inferUniqueMentionInText(effectiveText);
      await this.runSingleRoleFlow(event, roleId, effectiveText, undefined, fallbackProject);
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
      case "projects": {
        await this.refreshRunnerCatalog(true);
        const projects = this.projectStore.listProjects();
        if (projects.length === 0) {
          await this.emit(
            replyBot,
            event.conversationId,
            "当前尚未关联任何项目。请在桌面插件「项目」页添加本地代码仓库，或在 T3 Code 中打开项目后自动同步。",
            event.messageId,
            `${event.eventId}:projects-empty`,
          );
          return;
        }
        const lines = ["**可用项目清单**（聊天中可用 `#项目名` 或直接提及名称/别名指派）"];
        for (const p of projects) {
          const aliasText = p.aliases.length > 0 ? ` · 别名：${p.aliases.join(" / ")}` : "";
          lines.push(`- \`#${p.id}\` **${p.name}**${aliasText} · 基线 \`${p.baseBranch}\` · \`${p.path}\``);
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:projects`);
        return;
      }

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
        const sessions = this.store.listRoleSessions(event.conversationId);
        const lines = ["**团队角色清单**"];
        for (const [id, role] of Object.entries(this.config.roles)) {
          const eff = this.resolveRoleExecution(role);
          const runnerState = healthMap.get(eff.runner) ?? "unconfigured";
          const roleSessions = sessions.filter((s) => s.botId === id);
          const sess = roleSessions.length > 0 ? `${roleSessions.length} 个隔离线程` : "未启动";
          lines.push(
            `- \`@${id}\` (${role.displayName}) · runner=\`${eff.runner}\` [${runnerState}] · model=\`${eff.displayLabel}\` · isolation=\`${role.isolation ?? "none"}\` · session=\`${sess}\``,
          );
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:bots`);
        return;
      }

      // Kept strictly for backward compatibility with existing callers/tests; UI no longer requires /use.
      case "use": {
        const project = args.join(" ").trim();
        if (!project) {
          const cur = this.store.getConversationSettings(event.conversationId).projectPath;
          const desc = cur
            ? `当前临时目录：\`${cur}\``
            : "当前未固定目录（推荐直接在消息里提项目名或用 `#项目名`，使用 `/projects` 查看项目列表）";
          await this.emit(replyBot, event.conversationId, desc, event.messageId, `${event.eventId}:use-help`);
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
        const matched = this.projectStore.matchReference(project);
        const targetPath = matched?.path ?? project;
        this.store.setProjectPath(event.conversationId, targetPath);
        await this.emit(
          replyBot,
          event.conversationId,
          `已将当前会话绑定到项目：\`${targetPath}\`（已重置旧角色会话）。`,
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
        const projects = this.projectStore.listProjects();
        const lines = [
          `**当前会话状态**`,
          `- 可用项目：${projects.length > 0 ? projects.map((p) => `\`${p.name}\``).join("、") : "暂无（发 `/projects` 或在插件「项目」页添加）"}`,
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
          `未知命令 \`/${cmd}\`。支持：\`/projects\` \`/bots\` \`/new\` \`/status\` \`/stop\` \`/mode\``,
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
    explicitProject?: ProjectConfig | null,
  ): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    const legacyPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const target = this.toProjectTarget(explicitProject ?? null, explicitProject ? null : legacyPath);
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
        projectId: target.id,
        projectName: target.name,
        projectPath: target.path,
        summary: `@${roleId} 正在处理${target.name ? `（项目：${target.name}）` : ""}…`,
      });
    } else {
      this.store.updateTaskRun(
        runId,
        {
          roleId,
          lane: initialLane,
          hops: 1,
          modelLabel: eff?.displayLabel ?? null,
          projectId: target.id,
          projectName: target.name,
          projectPath: target.path,
          summary: `@${roleId} 正在执行…`,
        },
        { at: Date.now(), actor: `@${roleId}`, summary: "开始执行单角色回合" },
      );
    }

    const outcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      roleId,
      project: target,
      runId,
      prompt: this.withSkill(roleId, prompt, target),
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
        worktreePath: outcome.worktreePath,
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

    await this.reportOutcome(roleId, event.conversationId, event.messageId, `${event.eventId}:single`, outcome, target);
  }

  private async runChiefFlow(
    event: BotInboundEvent,
    userText: string,
    existingRunId?: string,
    explicitProject?: ProjectConfig | null,
  ): Promise<void> {
    const chiefId = this.config.coordinatorBotId;
    this.cancelledConversations.delete(event.conversationId);

    const legacyPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const projects = this.projectStore.listProjects();
    const recentTurns = this.store.listRecentTurns(event.conversationId, 6);
    const chiefEff = this.resolveRoleExecution(this.config.roles[chiefId]);
    const runId = existingRunId ?? `run-${event.eventId}`;

    const initialTarget = this.toProjectTarget(explicitProject ?? null, explicitProject ? null : legacyPath);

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
        projectId: initialTarget.id,
        projectName: initialTarget.name,
        projectPath: initialTarget.path,
        summary: `@${chiefId} 正在结合上下文分析需求与目标项目…`,
      });
    } else {
      this.store.updateTaskRun(
        runId,
        {
          roleId: chiefId,
          lane: "developing",
          modelLabel: chiefEff.displayLabel,
          projectId: initialTarget.id,
          projectName: initialTarget.name,
          projectPath: initialTarget.path,
          summary: `@${chiefId} 正在拆解需求…`,
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: "开始拆解规划" },
      );
    }

    const availableRoles = Object.keys(this.config.roles).filter((r) => r !== chiefId);
    const projectsListBlock =
      projects.length > 0
        ? projects
            .map((p) => {
              const aliasStr = p.aliases.length > 0 ? ` aliases=[${p.aliases.join(", ")}]` : "";
              return `- id="${p.id}" name="${p.name}"${aliasStr} baseBranch="${p.baseBranch}" path="${p.path}"`;
            })
            .join("\n")
        : "(none registered)";

    const recentContextBlock =
      recentTurns.length > 0
        ? recentTurns
            .map(
              (t) =>
                `[${t.sender}${t.projectName ? ` | project=${t.projectName}` : ""}]: ${t.text.replace(/\s+/g, " ").slice(0, 140)}`,
            )
            .join("\n")
        : "(no prior turns)";

    const chiefPrompt = [
      this.withSkill(chiefId, "", initialTarget),
      `Available specialist roles: ${availableRoles.join(", ")}`,
      `Available projects:\n${projectsListBlock}`,
      explicitProject
        ? `Explicitly selected project: id="${explicitProject.id}" name="${explicitProject.name}" path="${explicitProject.path}"`
        : legacyPath
          ? `Conversation fallback project path: ${legacyPath}`
          : `Explicitly selected project: None (infer from user message or recent context; use null for pure Q&A / Scratch)`,
      `Recent conversation context:\n${recentContextBlock}`,
      `User request:\n${userText}`,
      `IMPORTANT: Do NOT edit files or perform the coding task yourself. Return ONLY your routing decision matching the JSON schema.`,
    ].join("\n\n");

    const planOutcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      roleId: chiefId,
      project: initialTarget.path ? initialTarget : this.toProjectTarget(null),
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
      await this.reportOutcome(chiefId, event.conversationId, event.messageId, `${event.eventId}:plan-err`, planOutcome, initialTarget);
      return;
    }

    const plan =
      planOutcome.structuredOutput && typeof planOutcome.structuredOutput === "object"
        ? (planOutcome.structuredOutput as Record<string, unknown>)
        : null;

    const action = typeof plan?.action === "string" ? plan.action : "direct_reply";
    const chiefReply = typeof plan?.reply === "string" && plan.reply.trim() ? plan.reply.trim() : planOutcome.text;

    // Resolve final target project: explicit > @chief plan.project > unique text mention > legacy /use > Scratch
    let resolvedProjConfig: ProjectConfig | null = explicitProject ?? null;
    if (!resolvedProjConfig && typeof plan?.project === "string" && plan.project.trim()) {
      resolvedProjConfig = this.projectStore.matchReference(plan.project);
    }
    if (!resolvedProjConfig && plan?.project !== null) {
      resolvedProjConfig = this.projectStore.inferUniqueMentionInText(userText);
    }
    const target = this.toProjectTarget(
      resolvedProjConfig,
      !resolvedProjConfig && plan?.project !== null ? legacyPath : null,
    );

    this.store.updateTaskRun(runId, {
      projectId: target.id,
      projectName: target.name,
      projectPath: target.path,
    });
    if (target.path) {
      this.store.recordConversationTurn({
        conversationId: event.conversationId,
        messageId: `${event.messageId}:chief-plan`,
        sender: `@${chiefId}`,
        text: `${chiefReply} (project=${target.name ?? target.path})`,
        projectId: target.id,
        projectName: target.name,
        projectPath: target.path,
        taskRunId: runId,
      });
    }

    if (action === "direct_reply") {
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "DONE", hops: 1, summary: chiefReply.slice(0, 220), finishedAt: Date.now() },
        { at: Date.now(), actor: `@${chiefId}`, summary: "直接回复完成" },
      );
      await this.emit(chiefId, event.conversationId, chiefReply, event.messageId, `${event.eventId}:direct`);
      return;
    }

    if (action === "ask_user") {
      const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : chiefReply;
      this.store.updateTaskRun(
        runId,
        { lane: "review", verdict: "WAITING_HUMAN", hops: 1, summary: `等待确认：${q.slice(0, 180)}` },
        { at: Date.now(), actor: `@${chiefId}`, summary: "等待人工补充确认" },
      );
      await this.emit(chiefId, event.conversationId, `需要你确认：\n${q}`, event.messageId, `${event.eventId}:ask`);
      return;
    }

    const taskPrompt =
      typeof plan?.task_prompt === "string" && plan.task_prompt.trim()
        ? plan.task_prompt.trim()
        : userText;
    const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（Scratch）";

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
          summary: `${projectEcho} · ${chiefReply} → 派单给 @${targetRole}`,
        },
        { at: Date.now(), actor: `@${chiefId}`, summary: `派单给 @${targetRole}（${projectEcho}）` },
      );
      await this.emit(
        chiefId,
        event.conversationId,
        `${chiefReply}\n→ ${projectEcho} · 派单给 \`@${targetRole}\` 执行中…`,
        event.messageId,
        `${event.eventId}:dispatch-ack`,
      );
      const workerOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        roleId: targetRole,
        project: target,
        runId,
        prompt: this.withSkill(targetRole, taskPrompt, target),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;
      const doneLane: TaskLane = workerOutcome.status === "waiting_human" ? "review" : "done";
      const verdict = workerOutcome.status === "done" ? "DONE" : workerOutcome.status.toUpperCase();
      this.store.updateTaskRun(
        runId,
        {
          lane: doneLane,
          verdict,
          worktreePath: workerOutcome.worktreePath,
          branch: workerOutcome.branch ?? workerOutcome.worktreePath ?? null,
          externalRef: workerOutcome.externalRef,
          summary: (workerOutcome.error || workerOutcome.text || "执行完成").slice(0, 220),
          finishedAt: doneLane === "done" ? Date.now() : null,
        },
        { at: Date.now(), actor: `@${targetRole}`, summary: `执行完成（${verdict}）` },
      );
      await this.reportOutcome(targetRole, event.conversationId, event.messageId, `${event.eventId}:worker`, workerOutcome, target);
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
        summary: `${projectEcho} · 启动协作流水线：@${coderRole}${reviewerRole ? ` → @${reviewerRole}` : ""}`,
      },
      { at: Date.now(), actor: `@${chiefId}`, summary: `启动流水线（${projectEcho}）→ @${coderRole}` },
    );

    const pipelineSurfaceId = `pipe-${event.eventId}`;
    let pipelineRev = 1;
    await this.emit(
      chiefId,
      event.conversationId,
      `${chiefReply}\n→ ${projectEcho} · 启动协作流水线：\`@${coderRole}\`${reviewerRole ? ` → \`@${reviewerRole}\`` : ""}（上限 ${this.config.maxHops} 棒）`,
      event.messageId,
      `${event.eventId}:pipe-ack`,
      {
        a2ui: this.buildPipelineProgressA2ui({
          surfaceId: pipelineSurfaceId,
          phase: `Running @${coderRole}`,
          progress: 25,
          tone: "primary",
          summary: chiefReply,
          projectName: target.name,
          running: true,
        }),
        surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
      },
    );

    let hops = 0;
    let currentPrompt = taskPrompt;
    let lastCoderSummary = "";
    let lastWorktreePath: string | null = null;
    let lastBranch: string | null = null;
    let lastExternalRef: string | null = null;
    let finalVerdict = "DONE";
    let readyToMerge = false;
    let diffSummary: string | null = null;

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
        project: target,
        runId,
        prompt: this.withSkill(coderRole, currentPrompt, target),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      lastExternalRef = coderOutcome.externalRef ?? lastExternalRef;
      lastWorktreePath = coderOutcome.worktreePath ?? lastWorktreePath;
      lastBranch = coderOutcome.branch ?? lastBranch;

      await this.reportOutcome(
        coderRole,
        event.conversationId,
        event.messageId,
        `${event.eventId}:hop-${hops}-coder`,
        coderOutcome,
        target,
      );

      if (coderOutcome.status !== "done") {
        finalVerdict = `STOPPED (${coderOutcome.status})`;
        this.store.updateTaskRun(
          runId,
          {
            lane: coderOutcome.status === "waiting_human" ? "review" : "done",
            verdict: finalVerdict,
            worktreePath: lastWorktreePath,
            branch: lastBranch ?? lastWorktreePath,
            externalRef: lastExternalRef,
            summary: (coderOutcome.error || coderOutcome.question || "编码阶段中止").slice(0, 220),
            finishedAt: coderOutcome.status === "waiting_human" ? null : Date.now(),
          },
          { at: Date.now(), actor: `@${coderRole}`, summary: `编码中止（${coderOutcome.status}）` },
        );
        break;
      }

      lastCoderSummary = coderOutcome.text;
      this.store.updateTaskRun(
        runId,
        {
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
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
          : target.path
            ? `Project path: ${target.path}`
            : `Workspace: None (scratch mode)`,
        `Inspect the actual changes and return structured PASS/REJECT verdict.`,
      ].join("\n\n");

      const reviewOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        roleId: reviewerRole,
        project: target,
        runId,
        prompt: this.withSkill(reviewerRole, reviewPrompt, target),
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
          target,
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
        if (target.path && lastBranch && existsSync(target.path)) {
          diffSummary = computeGitDiffSummary(target.path, target.baseBranch, lastBranch);
          readyToMerge = true;
          this.store.updateTaskRun(
            runId,
            {
              lane: "review",
              verdict: "READY_TO_MERGE",
              hops,
              worktreePath: lastWorktreePath,
              branch: lastBranch,
              externalRef: lastExternalRef,
              diffSummary,
              summary: `审查 PASS · 等待人工确认合并到 ${target.baseBranch}。${summary.slice(0, 140)}`,
              finishedAt: null,
            },
            { at: Date.now(), actor: `@${reviewerRole}`, summary: `审查 PASS · 待人工合并到 ${target.baseBranch}` },
          );
        } else {
          this.store.updateTaskRun(
            runId,
            {
              lane: "done",
              verdict: "PASS",
              hops,
              worktreePath: lastWorktreePath,
              branch: lastBranch ?? lastWorktreePath,
              externalRef: lastExternalRef,
              summary: summary.slice(0, 220),
              finishedAt: Date.now(),
            },
            { at: Date.now(), actor: `@${reviewerRole}`, summary: `审查 PASS · ${summary.slice(0, 80)}` },
          );
        }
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
            worktreePath: lastWorktreePath,
            branch: lastBranch ?? lastWorktreePath,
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
    if (
      existingTask &&
      existingTask.lane !== "done" &&
      existingTask.verdict !== "WAITING_HUMAN" &&
      existingTask.verdict !== "READY_TO_MERGE"
    ) {
      this.store.updateTaskRun(
        runId,
        {
          lane: "done",
          verdict: finalVerdict,
          hops,
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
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

    const closing = readyToMerge
      ? `审查已 PASS（共 ${hops} 棒），改动位于分支 \`${lastBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`
      : finalVerdict === "HALTED_MAX_HOPS"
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
          phase: readyToMerge ? "等待人工验收合并" : finalVerdict,
          progress: readyToMerge ? 90 : 100,
          tone: readyToMerge ? "warning" : finalVerdict === "PASS" || finalVerdict === "DONE" ? "success" : "warning",
          summary: closing,
          projectName: target.name,
          branch: lastBranch ?? lastWorktreePath,
          diffSummary,
          readyToMergeRunId: readyToMerge ? runId : null,
          baseBranch: target.baseBranch,
        }),
        surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
      },
    );
  }

  private async executeRoleTurn(params: {
    conversationId: string;
    roleId: string;
    project: ResolvedProjectTarget;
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
    const projectPath = params.project.path;
    let binding = this.store.getRoleSession(params.conversationId, params.roleId, projectPath);
    if (binding && binding.runnerServerId !== resolved.runner) {
      binding = null;
    }

    try {
      if (!binding) {
        const useWorktree = Boolean(projectPath) && role.isolation === "worktree";
        const opened = await this.runners.callTool(resolved.runner, "runner_open_session", {
          ...(projectPath ? { project: projectPath } : {}),
          target: role.target,
          provider: resolved.provider,
          model: resolved.model,
          options: role.options,
          title: `${params.roleId}${params.project.name ? ` · ${params.project.name}` : ""} · ${params.conversationId}`,
          isolation: useWorktree
            ? { mode: "worktree", baseRef: params.project.baseBranch || role.baseRef || "main" }
            : { mode: "none" },
        });
        const sessionId = String(opened.sessionId ?? "");
        if (!sessionId) throw new Error(`runner "${resolved.runner}" returned empty sessionId`);
        this.store.saveRoleSession(params.conversationId, params.roleId, resolved.runner, sessionId, projectPath);
        binding = this.store.getRoleSession(params.conversationId, params.roleId, projectPath)!;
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
    project?: ResolvedProjectTarget,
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
    if (project?.name) suffixParts.push(`project: \`${project.name}\``);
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

  private withSkill(roleId: string, body: string, target?: ResolvedProjectTarget): string {
    return this.promptStore.composePrompt({
      roleId,
      skillRelPath: this.config.roles[roleId]?.skill,
      projectPath: target?.path ?? null,
      projectInstructions: target?.instructions ?? null,
      autoReadAgentsMdOverride: target?.autoReadAgentsMd,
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
