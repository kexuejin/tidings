// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { atomicWriteJson0600 } from "../../../packages/plugin-core/src/index.ts";
import {
  computeGitDiffSummary,
  computeGitDiffSummaryAsync,
  mergeGitBranchIntoBase,
  mergeGitBranchIntoBaseAsync,
  registerProjectInT3BestEffortAsync,
} from "./git-ops.ts";
export { computeGitDiffSummary, computeGitDiffSummaryAsync, mergeGitBranchIntoBase, mergeGitBranchIntoBaseAsync };
import { handleTeamCommand, handleTeamMemoryCommand, handleTeamNeedCommand } from "./commands.ts";
import { runUnifiedStagePipelineImpl, type UnifiedStagePipelineParams } from "./pipeline.ts";
import { runSupervisorTicketBackgroundImpl, type SupervisorTicketParams } from "./supervisor.ts";
import { handleTeamUiAction } from "./ui-actions.ts";
import {
  buildBoardPageSurface,
  buildPipelineProgressA2ui,
  buildProjectsPageSurface,
  buildProposalConfirmationA2ui,
  buildStudioPageSurface,
  type A2uiAgentOption,
  type A2uiResolvedExec,
  type StudioViewMode,
} from "./a2ui-pages.ts";
import {
  buildAiRoleGenerationPrompt,
  buildAiTeamGenerationPrompt,
  buildHeuristicRoleDraft,
  buildHeuristicTeamDraft,
  normalizeProposedRole,
  normalizeProposedTeam,
} from "./ai-builder.ts";
import type { RunnerClient } from "./mcp-client.ts";
import {
  extractInlineMemoryHints,
  TeamMemoryStore,
  type MemoryKind,
  type MemoryScope,
} from "./memory-store.ts";
import {
  deriveNeedStatus,
  findReadyDependentNeeds,
  parseAfterRefs,
  wouldCreateNeedCycle,
  type DerivedNeedState,
  type NeedRecord,
} from "./needs.ts";
import { TeamProjectStore, type ProjectConfig } from "./project-store.ts";
import { TeamPromptStore } from "./prompt-store.ts";
import type { TaskLane, TeamStateStore, TicketRecord } from "./state-store.ts";
import { extractTicketPrefix, SlotScheduler, type SlotSchedulerStats } from "./ticket-queue.ts";
import {
  checkTicketsForWatchdog,
  classifyBootTickets,
  DEFAULT_STALL_MINUTES,
  DEFAULT_SWEEP_INTERVAL_MS,
  isTransientError,
  retryDelayMs,
  type WatchdogAction,
} from "./watchdog.ts";
import {
  AVATAR_ANIMALS,
  AVATAR_COLORS,
  decodeAvatar,
  getTemplatePreview,
  GUIDE_BOT_ID,
  MAX_AVATAR_BYTES,
  normalizeAvatar,
  ROLE_TEMPLATES,
  sanitizeRoleId,
  STARTER_TEAM_BRIEFS,
  TEAM_TEMPLATES,
  TEMPLATE_CATEGORIES,
  TeamRosterStore,
  type PendingProposal,
  type RoleProfile,
  type TeamProfile,
  type TemplateCategory,
} from "./team-store.ts";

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
  /** Authoritatively stamped by the host BotDeliveryBus from BotGrantPolicy.isTrustedOwner. */
  senderIsOwner?: boolean;
  /** Authoritatively stamped by the host BotDeliveryBus from BotRegistry.hostNodeId. */
  hostNodeId?: string | null;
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

export interface BotSyncSpec {
  botId: string;
  displayName: string;
  avatar: number;
  avatarFilePath?: string | null;
  privacyMode?: "MENTION_ONLY" | "ALL_GROUP_MESSAGES";
  commands: Array<{ name: string; description: string }>;
}

export interface HostGroupSummary {
  groupId: string;
  name: string;
  seatedBotIds: string[];
}

export interface UiActionPayload {
  surfaceId?: string;
  actionId?: string;
  dataModel?: Record<string, unknown>;
}

export interface BotSender {
  send(message: BotOutboundMessage): Promise<{ messageId?: string } | void>;
  syncBots?(bots: BotSyncSpec[]): Promise<void>;
  listGroups?(): Promise<HostGroupSummary[]>;
  seatBotsInGroup?(groupId: string, botIds: string[], action?: "add" | "remove"): Promise<{ ok: boolean; count: number }>;
  createGroupWithBots?(name: string, description: string, botIds: string[]): Promise<HostGroupSummary | null>;
}

interface SupervisorLedgerEntry {
  step: number;
  roleId: string;
  displayName: string;
  taskBrief: string;
  status: "done" | "waiting_human" | "failed" | "cancelled";
  verdict?: "PASS" | "REJECT" | null;
  issues?: string[];
  summary: string;
  branch?: string | null;
  worktreePath?: string | null;
  externalRef?: string | null;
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
  avatar?: number;
  avatarFilePath?: string | null;
  title?: string;
  description?: string;
}

export interface TeamConfig {
  maxHops: number;
  pollIntervalMs: number;
  turnTimeoutMs: number;
  coordinatorBotId: string;
  roles: Record<string, RoleDefinition>;
  asyncDispatch?: boolean;
  maxConcurrentTickets?: number;
}

export interface WatchdogOptions {
  retryDelaysMs?: readonly number[];
  stallMinutes?: number;
  sweepIntervalMs?: number;
}

interface ActiveJobRef {
  conversationId: string;
  botId: string;
  runnerServerId: string;
  jobId: string;
  runId?: string;
  ticketId?: string;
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

export type AgentOptionEntry = A2uiAgentOption;

interface ResolvedProjectTarget {
  id: string | null;
  name: string | null;
  path: string | null;
  baseBranch: string;
  instructions: string | null;
  autoReadAgentsMd?: boolean;
}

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

export function summarizeTitle(raw: string): string {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  if (!oneLine) return "未命名任务";
  return oneLine.length > 48 ? `${oneLine.slice(0, 47)}…` : oneLine;
}

function extractProviderAndModelLabels(target: DiscoveredRunnerTarget): {
  providerLabel: string;
  modelLabel: string;
  favorite: boolean;
} {
  const rawLabel = target.label.trim();
  const favorite = rawLabel.includes("★");
  const sep = rawLabel.indexOf("·");
  if (sep > 0) {
    const prov = rawLabel.slice(0, sep).trim();
    const mod = rawLabel.slice(sep + 1).trim();
    return {
      providerLabel: prov || target.provider || "Default",
      modelLabel: mod || target.model || target.id,
      favorite,
    };
  }
  const provMap: Record<string, string> = {
    codex: "Codex",
    claudeAgent: "Claude",
    opencode: "OpenCode",
    gemini: "Gemini",
    openai: "OpenAI",
  };
  return {
    providerLabel: provMap[target.provider] ?? (target.provider || "Default"),
    modelLabel: rawLabel || target.model || target.id,
    favorite,
  };
}

// Git & T3 project registration helpers live in ./git-ops.ts (async execFile, non-blocking).

export class TeamOrchestrator {
  private readonly config: TeamConfig;
  private readonly baseDir: string;
  private readonly rolesFilePath?: string;
  private readonly rosterStore: TeamRosterStore;
  private readonly promptStore: TeamPromptStore;
  private readonly projectStore: TeamProjectStore;
  private readonly memoryStore: TeamMemoryStore;
  private readonly runners: RunnerClient;
  private readonly store: TeamStateStore;
  private readonly sender: BotSender;
  private readonly chiefSchema: Record<string, unknown>;
  private readonly reviewSchema: Record<string, unknown>;
  private readonly generateRoleSchema?: Record<string, unknown>;
  private readonly generateTeamSchema?: Record<string, unknown>;
  private readonly defaultAgent: DefaultAgentEnv;
  private readonly asyncDispatch: boolean;
  private readonly scheduler: SlotScheduler;
  private readonly ticketRetryDelaysMs: readonly number[];
  private readonly stallMinutes: number;
  private readonly sweepIntervalMs: number;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private readonly activeJobs = new Map<string, ActiveJobRef[]>();
  private readonly cancelledConversations = new Set<string>();
  private readonly cancelledTickets = new Set<string>();
  private readonly runnerTargetsCache = new Map<string, DiscoveredRunnerTarget[]>();
  private readonly runnerDefaultSelectionCache = new Map<string, { provider?: string; model?: string }>();
  private hostGroupsCache: HostGroupSummary[] = [];
  private lastCatalogRefreshAt = 0;
  private lastUiNotice = "";
  private boardTeamFilter = "";
  private boardProjectFilter = "";
  private studioView: StudioViewMode = "home";
  private createKind: "role" | "team" = "role";
  private templateCategory: "all" | TemplateCategory = "all";
  private templateSearch = "";
  private selectedTemplateId: string = TEAM_TEMPLATES[0].templateId;
  private studioSelectedRoleId = GUIDE_BOT_ID;
  private studioSelectedTeamId = "";

  constructor(params: {
    config: TeamConfig;
    baseDir: string;
    rolesFilePath?: string;
    rosterFilePath?: string;
    avatarsDir?: string;
    startEmptyIfMissing?: boolean;
    promptsFilePath?: string;
    projectsFilePath?: string;
    memoryDir?: string;
    runners: RunnerClient;
    store: TeamStateStore;
    sender: BotSender;
    chiefSchema: Record<string, unknown>;
    reviewSchema: Record<string, unknown>;
    generateRoleSchema?: Record<string, unknown>;
    generateTeamSchema?: Record<string, unknown>;
    defaultAgent?: DefaultAgentEnv;
    asyncDispatch?: boolean;
    maxConcurrentTickets?: number;
    watchdog?: WatchdogOptions;
  }) {
    this.config = params.config;
    this.baseDir = params.baseDir;
    this.rolesFilePath = params.rolesFilePath;
    this.rosterStore = new TeamRosterStore({
      baseDir: params.baseDir,
      storeFilePath: params.rosterFilePath,
      avatarsDir: params.avatarsDir,
      seedRoles: params.config.roles,
      seedCoordinatorId: params.config.coordinatorBotId,
      startEmptyIfMissing: params.startEmptyIfMissing ?? false,
    });
    this.promptStore = new TeamPromptStore({
      baseDir: params.baseDir,
      storeFilePath: params.promptsFilePath,
    });
    this.projectStore = new TeamProjectStore(params.projectsFilePath);
    this.memoryStore = new TeamMemoryStore(params.memoryDir ? { dir: params.memoryDir } : {});
    this.runners = params.runners;
    this.store = params.store;
    this.sender = params.sender;
    const persistedTurnTimeoutMs = Number(this.store.getRuntimeSetting("turnTimeoutMs"));
    if (
      Number.isFinite(persistedTurnTimeoutMs) &&
      persistedTurnTimeoutMs >= 60_000 &&
      persistedTurnTimeoutMs <= 7_200_000
    ) {
      this.config.turnTimeoutMs = Math.round(persistedTurnTimeoutMs);
    }
    this.chiefSchema = params.chiefSchema;
    this.reviewSchema = params.reviewSchema;
    this.generateRoleSchema = params.generateRoleSchema;
    this.generateTeamSchema = params.generateTeamSchema;
    this.defaultAgent = {
      runner: params.defaultAgent?.runner?.trim() || process.env.TENON_DEFAULT_RUNNER?.trim() || undefined,
      provider: params.defaultAgent?.provider?.trim() || process.env.TENON_DEFAULT_PROVIDER?.trim() || undefined,
      model: params.defaultAgent?.model?.trim() || process.env.TENON_DEFAULT_MODEL?.trim() || undefined,
    };
    this.asyncDispatch = params.asyncDispatch ?? params.config.asyncDispatch ?? false;
    this.scheduler = new SlotScheduler({
      maxConcurrent: params.maxConcurrentTickets ?? params.config.maxConcurrentTickets ?? 4,
    });
    this.ticketRetryDelaysMs = params.watchdog?.retryDelaysMs ?? [];
    this.stallMinutes = params.watchdog?.stallMinutes ?? DEFAULT_STALL_MINUTES;
    this.sweepIntervalMs = params.watchdog?.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
    const firstRole = this.rosterStore.listCustomRoles()[0];
    if (firstRole) this.studioSelectedRoleId = firstRole.roleId;
    const firstTeam = this.rosterStore.listTeams()[0];
    if (firstTeam) this.studioSelectedTeamId = firstTeam.teamId;
  }

  /** Wait until all scheduled background tickets have finished (useful for graceful shutdown and tests). */
  async waitForIdle(): Promise<void> {
    await this.scheduler.waitForIdle();
  }

  getSchedulerStats(): SlotSchedulerStats {
    return this.scheduler.getStats();
  }

  startWatchdog(): void {
    if (this.watchdogTimer) return;
    const interval = Math.max(1_000, this.sweepIntervalMs);
    this.watchdogTimer = setInterval(() => {
      void this.runWatchdogSweep().catch((err) => {
        console.error("[team-bot] watchdog sweep error:", err instanceof Error ? err.message : String(err));
      });
    }, interval);
    this.watchdogTimer.unref?.();
  }

  stopWatchdog(): void {
    if (!this.watchdogTimer) return;
    clearInterval(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  /** Deterministic watchdog sweep: nudges quiet working tickets once, marks stalled on second quiet window. */
  async runWatchdogSweep(now = Date.now()): Promise<WatchdogAction[]> {
    const working = this.store.listTickets({ stages: ["working"], limit: 100 });
    const liveTicketIds = new Set<string>();
    for (const jobs of this.activeJobs.values()) {
      for (const j of jobs) {
        if (j.ticketId) liveTicketIds.add(j.ticketId);
      }
    }
    const actions = checkTicketsForWatchdog(
      working.map((t) => ({
        ticketId: t.ticketId,
        stage: t.stage,
        hasLiveJob: liveTicketIds.has(t.ticketId),
        createdAt: t.createdAt,
        startedAt: t.startedAt,
        lastEventAt: t.lastEventAt,
        lastHumanAt: t.lastHumanAt,
        nudgedAt: t.nudgedAt,
        stalledAt: t.stalledAt,
        endedAt: t.endedAt,
      })),
      { stallMinutes: this.stallMinutes },
      now,
    );

    for (const action of actions) {
      const ticket = this.store.getTicket(action.ticketId);
      if (!ticket) continue;
      if (action.kind === "nudge") {
        this.store.updateTicket(ticket.ticketId, { nudgedAt: now });
        this.store.updateTaskRun(
          ticket.runId,
          { summary: `#${ticket.ticketId} 已静默 ${action.quietMinutes} 分钟，看门狗已标记催办。` },
          { at: now, actor: "watchdog", summary: `静默 ${action.quietMinutes} 分钟，触发催办提醒` },
        );
        await this.emit(
          ticket.requesterBotId === "user" ? ticket.workerBotId : ticket.requesterBotId,
          ticket.conversationId,
          `⏰ 任务 \`#${ticket.ticketId}\`（\`@${ticket.workerBotId}\` · ${ticket.title}）已静默 ${action.quietMinutes} 分钟。可引用此消息或发送 \`${ticket.ticketId} 继续\` 追问，或发送 \`/stop ${ticket.ticketId}\` 中止。`,
          ticket.replyToMessageId,
          `watchdog-nudge:${ticket.ticketId}:${now}`,
          { ticketId: ticket.ticketId, runId: ticket.runId },
        );
      } else if (action.kind === "stall") {
        this.store.updateTicket(ticket.ticketId, {
          stage: "stalled",
          stalledAt: now,
          summary: `静默超时（${action.quietMinutes} 分钟未响应），已标记为停滞。`,
        });
        this.store.updateTaskRun(
          ticket.runId,
          {
            lane: "review",
            verdict: "STALLED",
            summary: `#${ticket.ticketId} 静默超时，已标记停滞，等待人工处理。`,
          },
          { at: now, actor: "watchdog", summary: `催办后仍静默 ${action.quietMinutes} 分钟，标记 STALLED` },
        );
        await this.emit(
          ticket.requesterBotId === "user" ? ticket.workerBotId : ticket.requesterBotId,
          ticket.conversationId,
          `⚠️ 任务 \`#${ticket.ticketId}\`（\`@${ticket.workerBotId}\` · ${ticket.title}）催办后仍超过 ${action.quietMinutes} 分钟无响应，已标记为 **STALLED**。回复 \`${ticket.ticketId} 继续\` 可直接恢复，或发送 \`/stop ${ticket.ticketId}\` 关闭。`,
          ticket.replyToMessageId,
          `watchdog-stall:${ticket.ticketId}:${now}`,
          { ticketId: ticket.ticketId, runId: ticket.runId },
        );
      }
    }
    if (this.memoryStore.shouldRunDailyDream(now)) {
      this.memoryStore.consolidateDaily({ now });
    }
    return actions;
  }

  /**
   * Startup crash/restart recovery:
   * - Tickets still in `queued` are re-enqueued into the SlotScheduler automatically.
   * - Tickets left in `working` before restart are marked `stalled` (INTERRUPTED) with a
   *   clear recovery prompt so users can reply `#T-N 继续` to resume in the same session.
   */
  async recoverOnStartup(): Promise<{ requeued: string[]; interrupted: string[] }> {
    const open = this.store.listTickets({ stages: ["queued", "working"], limit: 100 });
    const plan = classifyBootTickets(open);
    const now = Date.now();

    for (const tid of plan.interruptedIds) {
      const ticket = this.store.getTicket(tid);
      if (!ticket) continue;
      this.store.updateTicket(tid, {
        stage: "stalled",
        stalledAt: now,
        summary: "服务重启时任务正在执行中，已暂停并保留上下文。",
      });
      this.store.updateTaskRun(
        ticket.runId,
        {
          lane: "review",
          verdict: "INTERRUPTED",
          summary: `#${tid} 因服务重启中断，回复 \`${tid} 继续\` 可恢复执行。`,
        },
        { at: now, actor: "watchdog", summary: "服务重启恢复：标记中断并保留会话上下文" },
      );
      await this.emit(
        ticket.requesterBotId === "user" ? ticket.workerBotId : ticket.requesterBotId,
        ticket.conversationId,
        `🔄 检测到服务重启前有在途任务 \`#${tid}\`（\`@${ticket.workerBotId}\` · ${ticket.title}）已暂停。回复 \`${tid} 继续\` 可在原会话/分支上接着执行，或 \`/stop ${tid}\` 关闭。`,
        ticket.replyToMessageId,
        `boot-recover:${tid}:${now}`,
        { ticketId: tid, runId: ticket.runId },
      ).catch(() => {});
    }

    for (const tid of plan.requeueIds) {
      const ticket = this.store.getTicket(tid);
      if (!ticket) continue;
      const worker = this.rosterStore.getRole(ticket.workerBotId);
      if (!worker) {
        this.store.updateTicket(tid, {
          stage: "failed",
          endedAt: now,
          lastError: `Role @${ticket.workerBotId} no longer exists after restart`,
        });
        continue;
      }
      const proj = ticket.projectId
        ? this.projectStore.getById(ticket.projectId)
        : ticket.projectPath
          ? this.projectStore.getByPath(ticket.projectPath)
          : null;
      const target = this.toProjectTarget(proj, ticket.projectPath);
      this.store.updateTaskRun(
        ticket.runId,
        { lane: "developing", summary: `#${tid} 重启后自动重新排队执行…` },
        { at: now, actor: "watchdog", summary: "服务重启恢复：自动重新入队执行" },
      );
      void this.scheduler.schedule(
        tid,
        async () => {
          await this.runDirectTicketExecution({
            ticket,
            worker,
            target,
            promptText: ticket.prompt,
            replyToMessageId: ticket.replyToMessageId,
            keySeed: `boot-requeue:${tid}`,
          });
        },
        "normal",
      );
    }

    return { requeued: plan.requeueIds, interrupted: plan.interruptedIds };
  }

  getRosterStore(): TeamRosterStore {
    return this.rosterStore;
  }

  getProjectStore(): TeamProjectStore {
    return this.projectStore;
  }

  getMemoryStore(): TeamMemoryStore {
    return this.memoryStore;
  }

  /** Pushes current live bot roster (@guide + all custom roles with avatars) to Tenon BotGateway. */
  async syncBotsToHost(): Promise<void> {
    if (!this.sender.syncBots) return;
    const guide = this.rosterStore.getGuideRole();
    const customRoles = this.rosterStore.listCustomRoles();
    const leaderCommands = [
      { name: "teams", description: "查看团队与角色名册" },
      { name: "bots", description: "查看角色与模型状态" },
      { name: "projects", description: "查看可用项目与别名" },
      { name: "status", description: "查看运行中任务" },
      { name: "need", description: "管理需求卡与前置依赖" },
      { name: "memory", description: "查看或管理 3 层长期记忆" },
      { name: "new", description: "重置当前会话线程" },
      { name: "stop", description: "中断当前运行任务" },
    ];
    const specs: BotSyncSpec[] = [
      {
        botId: guide.roleId,
        displayName: guide.displayName,
        avatar: guide.avatar,
        avatarFilePath: guide.avatarFilePath,
        privacyMode: "MENTION_ONLY",
        commands: leaderCommands,
      },
      ...customRoles.map((r) => ({
        botId: r.roleId,
        displayName: r.displayName,
        avatar: r.avatar,
        avatarFilePath: r.avatarFilePath,
        privacyMode: "MENTION_ONLY" as const,
        commands: r.isLeader ? leaderCommands : [{ name: "new", description: "重置本角色会话" }],
      })),
    ];
    try {
      await this.sender.syncBots(specs);
    } catch (err) {
      console.error("[team-bot] syncBotsToHost failed:", err instanceof Error ? err.message : String(err));
    }
  }

  async uploadRoleAvatarBytes(roleId: string, bytes: Buffer): Promise<RoleProfile> {
    const updated = this.rosterStore.saveRoleAvatarBytes(roleId, bytes);
    await this.syncBotsToHost();
    return updated;
  }

  private inFlightCatalogRefresh: Promise<void> | null = null;

  /**
   * Runner 探活预算。T3 的 probeHealth 是 8s + 8s + 5s = 21s 的最坏路径，
   * 客户端原先只等 4s 就 abort：冷启动期必然误判 offline，而服务端探针还在后台跑，
   * 于是群流里连续出现 `runner "t3code" error: fetch failed`。这里对齐到 25s。
   */
  private static readonly RUNNER_PROBE_TIMEOUT_MS = 25_000;

  async refreshRunnerCatalog(force = false): Promise<void> {
    const now = Date.now();
    if (!force && this.lastCatalogRefreshAt > 0 && now - this.lastCatalogRefreshAt < 15_000) return;
    if (this.inFlightCatalogRefresh) {
      return force ? this.inFlightCatalogRefresh : undefined;
    }
    const run = (async () => {
      const serverIds = this.runners.listServerIds();
      await Promise.all(
        serverIds.map(async (serverId) => {
          try {
            const res = await this.runners.callTool(
              serverId, "runner_list_targets", {}, TeamOrchestrator.RUNNER_PROBE_TIMEOUT_MS,
            );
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
                this.runnerDefaultSelectionCache.set(serverId, { provider: dp || undefined, model: dm || undefined });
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
              if (discovered.length > 0) this.projectStore.syncDiscoveredProjects(discovered);
            }
          } catch {
            // Preserve cache
          }
        }),
      );
      if (this.sender.listGroups) {
        try {
          this.hostGroupsCache = await this.sender.listGroups();
        } catch {
          // Preserve group cache
        }
      }
      this.lastCatalogRefreshAt = Date.now();
    })().finally(() => {
      this.inFlightCatalogRefresh = null;
    });
    this.inFlightCatalogRefresh = run;
    await run;
  }

  getUnifiedAgentCatalog(): AgentOptionEntry[] {
    const groups = new Map<string, AgentOptionEntry>();
    for (const serverId of this.runners.listServerIds()) {
      const targets = this.runnerTargetsCache.get(serverId) ?? [];
      if (targets.length === 0) {
        const key = serverId;
        if (!groups.has(key)) {
          groups.set(key, { key, runner: serverId, provider: "", label: serverId, models: [] });
        }
        continue;
      }
      for (const t of targets) {
        const { providerLabel, modelLabel, favorite } = extractProviderAndModelLabels(t);
        const key = t.provider ? `${serverId}::${t.provider}` : serverId;
        let entry = groups.get(key);
        if (!entry) {
          entry = {
            key,
            runner: serverId,
            provider: t.provider,
            label: t.provider ? `${providerLabel} (${serverId})` : serverId,
            models: [],
          };
          groups.set(key, entry);
        }
        const value = t.provider ? `${t.provider}::${t.model}` : t.model;
        if (!entry.models.some((m) => m.value === value)) {
          entry.models.push({ value, model: t.model, label: modelLabel, favorite });
        }
      }
    }
    const list = [...groups.values()];
    for (const item of list) {
      item.models.sort((a, b) => Number(b.favorite) - Number(a.favorite));
    }
    return list;
  }

  private getEffectiveDefaultSummary(): string {
    const fallbackRunner = this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    const liveDefault = fallbackRunner ? this.runnerDefaultSelectionCache.get(fallbackRunner) : undefined;
    const provider = this.defaultAgent.provider || liveDefault?.provider;
    const model = this.defaultAgent.model || liveDefault?.model;
    const targets = fallbackRunner ? this.runnerTargetsCache.get(fallbackRunner) ?? [] : [];
    const matchedTarget = targets.find((t) => (!provider || t.provider === provider) && (!model || t.model === model));
    if (matchedTarget) {
      const { providerLabel, modelLabel } = extractProviderAndModelLabels(matchedTarget);
      return `${providerLabel} · ${modelLabel}`;
    }
    return [provider || fallbackRunner || "自动引擎", model || "引擎默认模型"].join(" · ");
  }

  private resolveRoleExecution(role: RoleProfile | RoleDefinition): A2uiResolvedExec {
    const runner = role.runner?.trim() || this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    const liveDefault = runner ? this.runnerDefaultSelectionCache.get(runner) : undefined;
    const provider = role.provider?.trim() || this.defaultAgent.provider || liveDefault?.provider;
    const model = role.model?.trim() || this.defaultAgent.model || liveDefault?.model;
    const inherited = !role.runner?.trim() && !role.provider?.trim() && !role.model?.trim();
    const targets = runner ? this.runnerTargetsCache.get(runner) ?? [] : [];
    const matched = targets.find((t) => (!provider || t.provider === provider) && (!model || t.model === model));
    let displayLabel: string;
    if (matched) {
      const { providerLabel, modelLabel } = extractProviderAndModelLabels(matched);
      displayLabel = `${providerLabel} · ${modelLabel}`;
    } else {
      displayLabel = [provider || runner || "未绑定引擎", model || "默认模型"].join(" · ");
    }
    return { runner, provider, model, displayLabel, inherited };
  }

  private toProjectTarget(project: ProjectConfig | null, fallbackPath?: string | null): ResolvedProjectTarget {
    if (project) {
      return {
        id: project.id,
        name: project.name,
        path: project.path,
        baseBranch: project.baseBranch || "main",
        instructions: project.instructions || null,
        autoReadAgentsMd: project.autoReadAgentsMd,
      };
    }
    if (fallbackPath && fallbackPath.trim()) {
      const clean = resolve(fallbackPath.trim());
      const registered = this.projectStore.getByPath(clean);
      if (registered) return this.toProjectTarget(registered);
      return { id: null, name: basename(clean), path: clean, baseBranch: "main", instructions: null };
    }
    return { id: null, name: null, path: null, baseBranch: "main", instructions: null };
  }

  async getUiSurfaceAsync(pageId: string): Promise<unknown[]> {
    await this.refreshRunnerCatalog(false);
    return this.getUiSurface(pageId);
  }

  private decodeUnifiedModelKey(raw: string): { runner: string; provider?: string; model?: string } {
    const clean = raw.trim();
    if (!clean) return { runner: "", provider: undefined, model: undefined };
    const parts = clean.split("::");
    if (parts.length >= 3) {
      return {
        runner: parts[0].trim(),
        provider: parts[1].trim() || undefined,
        model: parts.slice(2).join("::").trim() || undefined,
      };
    }
    if (parts.length === 2) {
      return {
        runner: parts[0].trim(),
        provider: undefined,
        model: parts[1].trim() || undefined,
      };
    }
    return { runner: clean, provider: undefined, model: undefined };
  }

  getUiSurface(pageId: string): unknown[] {
    if (pageId === "projects") {
      return buildProjectsPageSurface({
        projects: this.projectStore.listProjects(),
        notice: this.lastUiNotice,
      });
    }
    if (pageId === "studio" || pageId === "prompts" || pageId === "settings") {
      const effectiveView: StudioViewMode =
        pageId === "settings" || pageId === "prompts" ? "edit_role" : this.studioView;
      return buildStudioPageSurface({
        guide: this.rosterStore.getGuideRole(),
        roles: this.rosterStore.listCustomRoles(),
        teams: this.rosterStore.listTeams(),
        groups: this.hostGroupsCache,
        pendingProposals: this.rosterStore.listPendingProposals(),
        studioView: effectiveView,
        createKind: this.createKind,
        templateCategory: this.templateCategory,
        templateSearch: this.templateSearch,
        selectedTemplateId: this.selectedTemplateId,
        selectedRoleId: this.studioSelectedRoleId,
        selectedTeamId: this.studioSelectedTeamId,
        allSkills: this.promptStore.listAllSkills(),
        agentCatalog: this.getUnifiedAgentCatalog(),
        globalDefaultLabel: this.getEffectiveDefaultSummary(),
        autoReadRepoAgentsMd: this.promptStore.getAutoReadRepoAgentsMd(),
        notice: this.lastUiNotice,
        resolveExec: (r) => this.resolveRoleExecution(r),
      });
    }
    const activeBots = new Set<string>();
    for (const jobs of this.activeJobs.values()) {
      for (const j of jobs) activeBots.add(j.botId);
    }
    return buildBoardPageSurface({
      guide: this.rosterStore.getGuideRole(),
      roles: this.rosterStore.listCustomRoles(),
      teams: this.rosterStore.listTeams(),
      projects: this.projectStore.listProjects(),
      tasks: this.store.listTaskRuns(40),
      pendingProposals: this.rosterStore.listPendingProposals(),
      activeJobsByBot: activeBots,
      teamFilter: this.boardTeamFilter,
      projectFilter: this.boardProjectFilter,
      notice: this.lastUiNotice,
      studioView: this.studioView,
      createKind: this.createKind,
      templateCategory: this.templateCategory,
      templateSearch: this.templateSearch,
      selectedTemplateId: this.selectedTemplateId,
      agentCatalog: this.getUnifiedAgentCatalog(),
      globalDefaultLabel: this.getEffectiveDefaultSummary(),
      resolveExec: (r) => this.resolveRoleExecution(r),
    });
  }

  async getConsoleSnapshotAsync(): Promise<Record<string, unknown>> {
    // Stale-While-Revalidate: return immediately once warmed so opening the Team tab never blocks on slow runners.
    if (this.lastCatalogRefreshAt > 0) {
      if (Date.now() - this.lastCatalogRefreshAt >= 30_000) {
        void this.refreshRunnerCatalog(false);
      }
      return this.getConsoleSnapshot();
    }
    // Cold start: cap initial wait at 600ms so the page still renders immediately even if a runner is slow.
    await Promise.race([
      this.refreshRunnerCatalog(false),
      new Promise<void>((r) => setTimeout(r, 600)),
    ]);
    return this.getConsoleSnapshot();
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

    const allRoles = this.rosterStore.listAllRoles(true);
    return {
      ok: true,
      pluginId: "team-bot",
      status: runningJobs.length > 0 ? "WORKING" : "IDLE",
      notice: this.lastUiNotice,
      isZeroRoleMode: this.rosterStore.isZeroRoleMode(),
      maxHops: this.config.maxHops,
      turnTimeoutMs: this.config.turnTimeoutMs,
      turnTimeoutMinutes: Math.max(1, Math.round(this.config.turnTimeoutMs / 60_000)),
      defaultAgent: this.defaultAgent,
      effectiveDefaultSummary: this.getEffectiveDefaultSummary(),
      runners: this.runners.listServerIds(),
      agentCatalog: this.getUnifiedAgentCatalog(),
      activeJobs: runningJobs,
      scheduler: this.scheduler.getStats(),
      tickets: this.store.listTickets({ limit: 40 }),
      needs: this.listNeedsWithStatus(),
      memory: this.memoryStore.getSummaryCounts(),
      memoryDetail: this.memoryStore.getFullSnapshot(),
      avatarAnimals: AVATAR_ANIMALS,
      avatarColors: AVATAR_COLORS,
      templates: TEAM_TEMPLATES.map((t) => ({
        templateId: t.templateId,
        kind: "team",
        category: t.category,
        name: t.name,
        tagline: t.tagline,
        avatar: t.avatar,
        roleCount: 1 + t.team.members.length,
        preview: getTemplatePreview(t),
      })),
      roleTemplates: ROLE_TEMPLATES.map((t) => ({
        templateId: t.templateId,
        kind: "role",
        category: t.category,
        name: t.name,
        tagline: t.tagline,
        avatar: t.avatar,
        roleId: t.role.roleId,
        preview: getTemplatePreview(t),
      })),
      templateCategories: TEMPLATE_CATEGORIES,
      starterBriefs: STARTER_TEAM_BRIEFS,
      teams: this.rosterStore.listTeams(),
      groups: this.hostGroupsCache,
      pendingProposals: this.rosterStore.listPendingProposals(),
      projects: this.projectStore.listProjects(),
      conversations: this.store.listKnownConversationIds(),
      tasks: this.store.listTaskRuns(40),
      autoReadRepoAgentsMd: this.promptStore.getAutoReadRepoAgentsMd(),
      skills: this.promptStore.listAllSkills(),
      roles: allRoles.map((r) => {
        const resolved = this.resolveRoleExecution(r);
        const av = decodeAvatar(r.avatar);
        const agentKey = r.runner ? (r.provider ? `${r.runner}::${r.provider}` : r.runner) : "";
        return {
          roleId: r.roleId,
          displayName: r.displayName,
          title: r.title,
          description: r.description,
          avatar: r.avatar,
          avatarEmoji: av.emoji,
          avatarColor: av.colorHex,
          avatarFilePath: r.avatarFilePath,
          avatarUrl: (() => {
            if (!r.avatarFilePath) return null;
            let ver = r.createdAt;
            try {
              ver = Math.trunc(statSync(r.avatarFilePath).mtimeMs) || ver;
            } catch {
              // ignore
            }
            return `/avatars/${encodeURIComponent(r.roleId)}?v=${ver}`;
          })(),
          isLeader: r.isLeader,
          reviewGate: Boolean(r.reviewGate),
          isBuiltinGuide: Boolean(r.isBuiltinGuide),
          runner: r.runner,
          effectiveRunner: resolved.runner,
          provider: r.provider ?? "",
          effectiveProvider: resolved.provider ?? "",
          agentKey,
          model: r.model ?? "",
          effectiveModel: resolved.model ?? "",
          displayLabel: resolved.displayLabel,
          isOverridden: !resolved.inherited,
          isolation: r.isolation,
          activeJob: activeByRole.get(r.roleId) ?? null,
          prompt: r.basePrompt,
          enabledSkills: r.enabledSkills,
        };
      }),
    };
  }

  /** Uses live Runner MCP (with structured output schema) or deterministic fallback to draft a role. */
  async aiGenerateRoleDraft(
    brief: string,
    targetTeamId?: string | null,
    conversationId?: string | null,
    sourceBotId = GUIDE_BOT_ID,
  ): Promise<PendingProposal> {
    const existingIds = new Set(this.rosterStore.listAllRoles(true).map((r) => r.roleId));
    const existingTeams = this.rosterStore.listTeams().map((t) => t.teamId);
    let draft = null;

    const runner = this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    if (runner && this.generateRoleSchema) {
      const guideExec = this.resolveRoleExecution(this.rosterStore.getGuideRole());
      try {
        const opened = await this.runners.callTool(runner, "runner_open_session", {
          provider: guideExec.provider,
          model: guideExec.model,
          title: `ai-role-gen`,
          isolation: { mode: "none" },
        });
        const sessionId = String(opened.sessionId ?? "");
        if (sessionId) {
          const started = await this.runners.callTool(runner, "runner_start_turn", {
            sessionId,
            prompt: buildAiRoleGenerationPrompt(brief, [...existingIds], existingTeams),
            outputSchema: this.generateRoleSchema,
          });
          const jobId = String(started.jobId ?? "");
          if (jobId) {
            const deadline = Date.now() + 45_000;
            while (Date.now() < deadline) {
              const polled = await this.runners.callTool(runner, "runner_poll_job", { jobId });
              if (String(polled.status) !== "running") {
                if (polled.status === "done" && polled.structuredOutput && typeof polled.structuredOutput === "object") {
                  draft = normalizeProposedRole(
                    polled.structuredOutput as Record<string, unknown>,
                    existingIds,
                    brief,
                    targetTeamId,
                  );
                }
                break;
              }
              await new Promise((r) => setTimeout(r, Math.min(this.config.pollIntervalMs, 400)));
            }
          }
        }
      } catch {
        // Gracefully fall back to heuristic builder below.
      }
    }

    if (!draft) {
      draft = buildHeuristicRoleDraft(brief, existingIds, targetTeamId);
    }

    const av = decodeAvatar(draft.avatar);
    return this.rosterStore.addProposal({
      kind: "role",
      conversationId: conversationId ?? null,
      surfaceId: null,
      sourceBotId,
      summary: `${av.emoji} @${draft.roleId}（${draft.displayName} · ${draft.title}）：${draft.description}`,
      roleDraft: draft,
    });
  }

  /** Uses live Runner MCP (with structured output schema) or deterministic fallback to draft a full team. */
  async aiGenerateTeamDraft(
    brief: string,
    conversationId?: string | null,
    sourceBotId = GUIDE_BOT_ID,
  ): Promise<PendingProposal> {
    const existingIds = new Set(this.rosterStore.listAllRoles(true).map((r) => r.roleId));
    let draft = null;

    const runner = this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    if (runner && this.generateTeamSchema) {
      const guideExec = this.resolveRoleExecution(this.rosterStore.getGuideRole());
      try {
        const opened = await this.runners.callTool(runner, "runner_open_session", {
          provider: guideExec.provider,
          model: guideExec.model,
          title: `ai-team-gen`,
          isolation: { mode: "none" },
        });
        const sessionId = String(opened.sessionId ?? "");
        if (sessionId) {
          const started = await this.runners.callTool(runner, "runner_start_turn", {
            sessionId,
            prompt: buildAiTeamGenerationPrompt(brief, [...existingIds]),
            outputSchema: this.generateTeamSchema,
          });
          const jobId = String(started.jobId ?? "");
          if (jobId) {
            const deadline = Date.now() + 60_000;
            while (Date.now() < deadline) {
              const polled = await this.runners.callTool(runner, "runner_poll_job", { jobId });
              if (String(polled.status) !== "running") {
                if (polled.status === "done" && polled.structuredOutput && typeof polled.structuredOutput === "object") {
                  draft = normalizeProposedTeam(
                    polled.structuredOutput as Record<string, unknown>,
                    existingIds,
                    brief,
                  );
                }
                break;
              }
              await new Promise((r) => setTimeout(r, Math.min(this.config.pollIntervalMs, 400)));
            }
          }
        }
      } catch {
        // Fall back smoothly.
      }
    }

    if (!draft) {
      draft = buildHeuristicTeamDraft(brief, existingIds);
    }

    const rosterLine = [draft.leader, ...draft.members]
      .map((m) => `${decodeAvatar(m.avatar).emoji}@${m.roleId}(${m.displayName})`)
      .join(" + ");
    return this.rosterStore.addProposal({
      kind: "team",
      conversationId: conversationId ?? null,
      surfaceId: null,
      sourceBotId,
      summary: `团队「${draft.name}」：${rosterLine} · ${draft.description}`,
      teamDraft: draft,
    });
  }

  async handleUiAction(payload: UiActionPayload): Promise<{ ok: boolean; notice: string; a2ui: unknown[] }> {
    return handleTeamUiAction(this, payload);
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
    const merged = await mergeGitBranchIntoBaseAsync(repoPath, baseBranch, branch);
    if (!merged.ok) {
      this.store.updateTaskRun(runId, { summary: merged.detail }, { at: Date.now(), actor: "人工", summary: `尝试合并失败：${merged.detail}` });
      return { ok: false, notice: merged.detail };
    }
    this.store.updateTaskRun(
      runId,
      { lane: "done", verdict: "MERGED", finishedAt: Date.now(), summary: merged.detail },
      { at: Date.now(), actor: "人工", summary: merged.detail },
    );
    const speaker = task.teamId ? (this.rosterStore.getTeam(task.teamId)?.leaderRoleId ?? GUIDE_BOT_ID) : this.defaultSpeakerId();
    this.recordPostTaskReflection({
      botId: speaker,
      teamId: task.teamId,
      projectId: task.projectId,
      ticketId: task.ticketCode,
      runId,
      title: task.title,
      summary: merged.detail,
      outcome: "MERGED",
    });
    await this.emit(speaker, task.conversationId, `人工验收通过，${merged.detail}（任务：${task.title}）。`, null, `merge:${runId}:${Date.now()}`).catch(() => {});
    const linkedNeed = this.store.findNeedByRunId(runId);
    if (linkedNeed && !linkedNeed.closedOutcome) {
      this.store.updateNeed(linkedNeed.needId, { closedOutcome: "done" });
    }
    await this.triggerUnblockedDependentNeeds();
    return { ok: true, notice: merged.detail };
  }

  private defaultSpeakerId(): string {
    return this.rosterStore.listTeams()[0]?.leaderRoleId ?? this.rosterStore.listCustomRoles()[0]?.roleId ?? GUIDE_BOT_ID;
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
    const role = this.rosterStore.getRole(task.roleId);
    const team = task.teamId ? this.rosterStore.getTeam(task.teamId) : role ? this.rosterStore.findTeamByLeader(role.roleId) : null;
    try {
      if (role && (role.isBuiltinGuide || team?.leaderRoleId === role.roleId)) {
        await this.runLeaderOrGuideFlow(syntheticEvent, role, team, prompt, runId, explicitProject);
      } else if (role) {
        await this.runSingleRoleFlow(syntheticEvent, role, prompt, runId, explicitProject, team);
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

  private isOwnerEvent(event: BotInboundEvent): boolean {
    return event.senderIsOwner !== false;
  }

  private formatHostTag(event: BotInboundEvent): string {
    const id = event.hostNodeId?.trim();
    return id ? `（宿主 \`${id.slice(0, 8)}\`）` : "";
  }

  async handleEvent(event: BotInboundEvent): Promise<void> {
    if (event.senderId.startsWith("bot:")) return;
    await this.refreshRunnerCatalog(false);

    if (event.type === "command") {
      await this.handleCommand(event);
      return;
    }

    if (event.type === "callback") {
      await this.handleCallback(event);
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

    const role = this.rosterStore.getRole(event.botId);
    if (!role) {
      await this.emit(
        this.defaultSpeakerId(),
        event.conversationId,
        `未知角色 \`@${event.botId}\`。使用 \`/bots\` 查看当前在线角色，或直接 \`@${GUIDE_BOT_ID}\` 帮你创建新角色。`,
        event.messageId,
        `${event.eventId}:unknown`,
      );
      return;
    }

    const hashHit = this.projectStore.resolveFromHashTag(text);
    let explicitProject: ProjectConfig | null = hashHit?.project ?? null;
    const effectiveText = hashHit ? hashHit.cleanedText : text;

    // P1: Direct Ticket routing — check explicit leading "#T-12 ..." / "T-12 ..." or quoted message anchor.
    const ticketPrefix = extractTicketPrefix(effectiveText);
    let anchoredTicket: TicketRecord | null = null;
    let followUpText = effectiveText;
    if (ticketPrefix) {
      const candidate = this.store.getTicket(ticketPrefix.ticketId);
      if (candidate && candidate.conversationId === event.conversationId) {
        anchoredTicket = candidate;
        followUpText = ticketPrefix.rest || effectiveText;
      }
    }
    if (!anchoredTicket && event.replyToMessageId) {
      const anchor = this.store.findAnchorByMessageId(event.replyToMessageId);
      if (anchor?.ticketId && anchor.conversationId === event.conversationId) {
        anchoredTicket = this.store.getTicket(anchor.ticketId);
      } else if (anchor?.runId && anchor.conversationId === event.conversationId) {
        anchoredTicket = this.store.findTicketByRunId(anchor.runId);
      }
    }

    if (!explicitProject && event.replyToMessageId) {
      const replied = this.store.findTurnByMessageId(event.replyToMessageId);
      if (replied?.projectId) explicitProject = this.projectStore.getById(replied.projectId);
      else if (replied?.projectPath) explicitProject = this.projectStore.getByPath(replied.projectPath);
      if (!anchoredTicket && replied?.taskRunId) {
        const byRun = this.store.findTicketByRunId(replied.taskRunId);
        if (byRun && byRun.conversationId === event.conversationId) anchoredTicket = byRun;
      }
    }

    this.store.recordConversationTurn({
      conversationId: event.conversationId,
      messageId: event.messageId,
      sender: "user",
      text,
      projectId: explicitProject?.id ?? anchoredTicket?.projectId ?? null,
      projectName: explicitProject?.name ?? anchoredTicket?.projectName ?? null,
      projectPath: explicitProject?.path ?? anchoredTicket?.projectPath ?? null,
      taskRunId: anchoredTicket?.runId ?? null,
    });

    const ledTeam = this.rosterStore.findTeamByLeader(role.roleId);
    if (role.isBuiltinGuide) {
      if (!this.isOwnerEvent(event)) {
        await this.emit(
          role.roleId,
          event.conversationId,
          `仅当前宿主设备拥有者（及已信任的自有设备）可使用 \`@${GUIDE_BOT_ID}\` 创建或管理智能体角色。`,
          event.messageId,
          `${event.eventId}:guide-owner-only`,
        );
        return;
      }
      if (event.conversationId.startsWith("group:")) {
        await this.emit(
          role.roleId,
          event.conversationId,
          `为避免多设备群聊中归属混淆，\`@${GUIDE_BOT_ID}\` 仅支持在 **1:1 私聊** 中创建或管理角色与团队。请直接私聊对应宿主上的 \`@${GUIDE_BOT_ID}\`，或在桌面端「团队与角色」工作台创建后再拉入群聊。`,
          event.messageId,
          `${event.eventId}:guide-dm-only`,
        );
        return;
      }
    }

    // Route follow-up replies directly into the referenced Ticket's isolated worker session (bypasses Leader).
    const canRouteToAnchoredTicket =
      anchoredTicket !== null &&
      !role.isBuiltinGuide &&
      (Boolean(ticketPrefix) ||
        role.roleId === anchoredTicket.workerBotId ||
        role.roleId === anchoredTicket.requesterBotId);
    if (canRouteToAnchoredTicket && anchoredTicket) {
      await this.handleTicketFollowUp(event, anchoredTicket, followUpText, explicitProject);
      return;
    }

    if (role.isBuiltinGuide || ledTeam) {
      await this.runLeaderOrGuideFlow(event, role, ledTeam, effectiveText, undefined, explicitProject);
    } else {
      const fallbackProject = explicitProject ?? this.projectStore.inferUniqueMentionInText(effectiveText);
      const memberTeam = this.rosterStore.findTeamsContainingRole(role.roleId)[0] ?? null;
      await this.runSingleRoleFlow(event, role, effectiveText, undefined, fallbackProject, memberTeam);
    }
  }

  private async handleCallback(event: BotInboundEvent): Promise<void> {
    const action = (event.actionId ?? event.callbackData ?? "").trim();
    const replyBot = this.rosterStore.getRole(event.botId)?.roleId ?? this.defaultSpeakerId();

    if (action === "stop_pipeline") {
      await this.handleCommand({ ...event, type: "command", command: "stop", args: [] });
      return;
    }
    if (action.startsWith("confirm_proposal:")) {
      if (!this.isOwnerEvent(event)) {
        await this.emit(
          replyBot,
          event.conversationId,
          "仅当前宿主设备拥有者（及已信任的自有设备）可确认上线新角色或团队。",
          event.messageId,
          `${event.eventId}:prop-owner-only`,
        );
        return;
      }
      const proposalId = action.slice("confirm_proposal:".length).trim();
      const existing = this.rosterStore.getProposal(proposalId);
      try {
        const confirmed = this.rosterStore.confirmProposal(proposalId);
        await this.syncBotsToHost();
        let autoSeatedNote = "";
        if (event.conversationId.startsWith("group:") && this.sender.seatBotsInGroup) {
          try {
            const newIds = confirmed.createdRoles.map((r) => r.roleId);
            await this.sender.seatBotsInGroup(event.conversationId, newIds, "add");
            autoSeatedNote = "已自动拉入当前群聊，";
          } catch {
            // Non-fatal: bots are still synced globally.
          }
        }
        const mentions = confirmed.createdRoles
          .map((r) => `${decodeAvatar(r.avatar).emoji} \`@${r.roleId}\`（${r.displayName}）`)
          .join("、");
        const hostTag = this.formatHostTag(event);
        const note = confirmed.team
          ? `团队「${confirmed.team.name}」${hostTag}已正式上线！成员：${mentions}。${autoSeatedNote}现在可直接在聊天中 @ 它们协作。`
          : `新角色${hostTag}已上线：${mentions}。${autoSeatedNote}现在可直接在聊天中 @ 它协作。`;
        const surfId = event.surfaceId ?? existing?.surfaceId ?? `prop-${proposalId}`;
        await this.emit(replyBot, event.conversationId, note, event.messageId, `${event.eventId}:prop-ok`, {
          a2ui: buildProposalConfirmationA2ui({
            surfaceId: surfId,
            proposal: confirmed.proposal,
            stateOverride: "confirmed",
            resultNote: note,
          }),
          surfaceUpdate: { surfaceId: surfId, rev: 2 },
        });
      } catch (err) {
        await this.emit(replyBot, event.conversationId, `确认上线失败：${err instanceof Error ? err.message : String(err)}`, event.messageId, `${event.eventId}:prop-err`);
      }
      return;
    }
    if (action.startsWith("dismiss_proposal:")) {
      if (!this.isOwnerEvent(event)) {
        await this.emit(
          replyBot,
          event.conversationId,
          "仅当前宿主设备拥有者（及已信任的自有设备）可放弃或修改角色/团队草案。",
          event.messageId,
          `${event.eventId}:prop-dismiss-owner-only`,
        );
        return;
      }
      const proposalId = action.slice("dismiss_proposal:".length).trim();
      const existing = this.rosterStore.getProposal(proposalId);
      this.rosterStore.dismissProposal(proposalId);
      const note = "已放弃本次角色/团队草案。如需调整，请继续告诉我你的想法。";
      const surfId = event.surfaceId ?? existing?.surfaceId ?? `prop-${proposalId}`;
      await this.emit(
        replyBot,
        event.conversationId,
        note,
        event.messageId,
        `${event.eventId}:prop-no`,
        existing
          ? {
              a2ui: buildProposalConfirmationA2ui({
                surfaceId: surfId,
                proposal: existing,
                stateOverride: "dismissed",
                resultNote: note,
              }),
              surfaceUpdate: { surfaceId: surfId, rev: 2 },
            }
          : undefined,
      );
      return;
    }
    if (action.startsWith("merge_task:")) {
      if (!this.isOwnerEvent(event)) {
        await this.emit(
          replyBot,
          event.conversationId,
          "仅当前宿主设备拥有者（及已信任的自有设备）可执行代码分支合并操作。",
          event.messageId,
          `${event.eventId}:merge-owner-only`,
        );
        return;
      }
      const runId = action.slice("merge_task:".length).trim();
      const res = await this.performHumanMerge(runId);
      if (!res.ok) {
        await this.emit(replyBot, event.conversationId, res.notice, event.messageId, `${event.eventId}:merge-err`);
      }
      return;
    }
    if (action.startsWith("archive_task:") || action.startsWith("approve_task:")) {
      const out = await this.handleUiAction({ surfaceId: "team-bot-board", actionId: action });
      await this.emit(replyBot, event.conversationId, out.notice, event.messageId, `${event.eventId}:arch`);
      return;
    }
    if (action.startsWith("retry_task:")) {
      const out = await this.handleUiAction({ surfaceId: "team-bot-board", actionId: action });
      await this.emit(replyBot, event.conversationId, out.notice, event.messageId, `${event.eventId}:retry`);
      return;
    }
    await this.emit(replyBot, event.conversationId, `已收到操作: \`${action}\``, event.messageId, `${event.eventId}:cb`);
  }

  private async handleCommand(event: BotInboundEvent): Promise<void> {
    return handleTeamCommand(this, event);
  }

  private isCancelled(conversationId: string, ticketId?: string): boolean {
    if (this.cancelledConversations.has(conversationId)) return true;
    if (ticketId && this.cancelledTickets.has(ticketId)) return true;
    return false;
  }

  /**
   * P1: Direct human follow-up routed straight to an existing Ticket's worker session
   * (triggered by quoting any message anchored to the ticket, or starting a message with `#T-N ...`).
   * Scheduled with `priority: "human"` so it uses the +1 reserved human slot and never starves
   * behind background queued tickets.
   */
  private async handleTicketFollowUp(
    event: BotInboundEvent,
    ticket: TicketRecord,
    userText: string,
    explicitProject?: ProjectConfig | null,
  ): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    this.cancelledTickets.delete(ticket.ticketId);
    const worker =
      this.rosterStore.getRole(ticket.workerBotId) ??
      this.rosterStore.getRole(event.botId);
    if (!worker) {
      await this.emit(
        this.defaultSpeakerId(),
        event.conversationId,
        `工单 \`#${ticket.ticketId}\` 对应的角色 \`@${ticket.workerBotId}\` 已不存在。`,
        event.messageId,
        `${event.eventId}:ticket-missing-role`,
        { ticketId: ticket.ticketId, runId: ticket.runId },
      );
      return;
    }

    const proj =
      explicitProject ??
      (ticket.projectId ? this.projectStore.getById(ticket.projectId) : null) ??
      (ticket.projectPath ? this.projectStore.getByPath(ticket.projectPath) : null);
    const target = this.toProjectTarget(proj, ticket.projectPath);
    const now = Date.now();
    this.store.saveMessageAnchor({
      messageId: event.messageId,
      conversationId: event.conversationId,
      botId: worker.roleId,
      ticketId: ticket.ticketId,
      runId: ticket.runId,
    });
    const currentlyRunning = this.scheduler.isTicketActive(ticket.ticketId);
    this.store.updateTicket(ticket.ticketId, {
      stage: currentlyRunning ? "working" : "queued",
      lastHumanAt: now,
      lastEventAt: now,
      nudgedAt: null,
      stalledAt: null,
      endedAt: null,
      summary: currentlyRunning
        ? `已收到人工追问，当前步骤完成后立即优先处理…`
        : `收到人工追问，正直达 @${worker.roleId} 处理…`,
    });
    if (currentlyRunning && this.asyncDispatch) {
      await this.emit(
        worker.roleId,
        event.conversationId,
        `[\`#${ticket.ticketId}\`] 已收到补充，当前步骤完成后立即优先处理。`,
        event.messageId,
        `${event.eventId}:ticket-followup-queued`,
        { ticketId: ticket.ticketId, runId: ticket.runId },
      );
    }
    this.store.updateTaskRun(
      ticket.runId,
      {
        roleId: worker.roleId,
        lane: "developing",
        verdict: null,
        finishedAt: null,
        summary: `#${ticket.ticketId} 收到追问：${userText.slice(0, 140)}`,
      },
      { at: now, actor: "人工", summary: `直达 #${ticket.ticketId} 追问 @${worker.roleId}` },
    );

    const followUpPrompt = [
      `Follow-up from user on ticket #${ticket.ticketId} ("${ticket.title}"):`,
      userText,
      ticket.worktreePath
        ? `Continue in active worktree: ${ticket.worktreePath}${ticket.branch ? ` (branch: ${ticket.branch})` : ""}`
        : "",
      ticket.summary ? `Prior ticket status summary: ${ticket.summary}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const runPromise = this.scheduler.schedule(
      ticket.ticketId,
      async () => {
        await this.runDirectTicketExecution({
          ticket: this.store.getTicket(ticket.ticketId) ?? ticket,
          worker,
          target,
          promptText: followUpPrompt,
          replyToMessageId: event.messageId,
          keySeed: `${event.eventId}:ticket-followup`,
        });
      },
      "human",
    );

    if (!this.asyncDispatch) {
      await runPromise;
    }
  }

  private async runDirectTicketExecution(params: {
    ticket: TicketRecord;
    worker: RoleProfile;
    target: ResolvedProjectTarget;
    promptText: string;
    replyToMessageId: string | null;
    keySeed: string;
  }): Promise<void> {
    const { ticket, worker, target, promptText, replyToMessageId, keySeed } = params;
    if (this.isCancelled(ticket.conversationId, ticket.ticketId)) return;

    const startedAt = Date.now();
    this.store.updateTicket(ticket.ticketId, {
      stage: "working",
      startedAt: ticket.startedAt ?? startedAt,
      lastEventAt: startedAt,
      nudgedAt: null,
      stalledAt: null,
    });

    const outcome = await this.executeRoleTurn({
      conversationId: ticket.conversationId,
      sessionScope: ticket.sessionScope,
      role: worker,
      project: target,
      runId: ticket.runId,
      ticketId: ticket.ticketId,
      prompt: await this.composeRolePromptAsync(worker, promptText, target),
    });
    if (this.isCancelled(ticket.conversationId, ticket.ticketId)) return;

    const now = Date.now();
    const resolvedBranch = outcome.branch ?? ticket.branch ?? outcome.worktreePath ?? null;
    const resolvedWorktree = outcome.worktreePath ?? ticket.worktreePath ?? null;
    let readyToMerge = false;
    let diffSummary: string | null = null;
    if (outcome.status === "done" && target.path && resolvedBranch && resolvedBranch !== target.baseBranch) {
      diffSummary = await computeGitDiffSummaryAsync(target.path, target.baseBranch, resolvedBranch, resolvedWorktree);
      if (diffSummary !== null) readyToMerge = true;
    }

    const nextStage =
      outcome.status === "waiting_human"
        ? "question"
        : outcome.status === "done"
          ? "done"
          : outcome.status === "cancelled"
            ? "stopped"
            : "failed";
    const nextLane: TaskLane =
      outcome.status === "waiting_human" || readyToMerge ? "review" : "done";
    const verdict = readyToMerge
      ? "READY_TO_MERGE"
      : outcome.status === "done"
        ? "DONE"
        : outcome.status.toUpperCase();
    const summaryText =
      outcome.error || outcome.question || (outcome.text || "执行完成").slice(0, 220);

    this.store.updateTicket(ticket.ticketId, {
      stage: nextStage,
      worktreePath: resolvedWorktree,
      branch: resolvedBranch,
      externalRef: outcome.externalRef ?? ticket.externalRef,
      lastEventAt: now,
      summary: summaryText,
      lastError: outcome.status === "failed" ? (outcome.error ?? "unknown error") : null,
      endedAt: nextStage === "question" ? null : now,
    });

    this.store.updateTaskRun(
      ticket.runId,
      {
        lane: nextLane,
        verdict,
        hops: Math.max(1, (this.store.getTaskRun(ticket.runId)?.hops ?? 0) + 1),
        worktreePath: resolvedWorktree,
        branch: resolvedBranch,
        externalRef: outcome.externalRef ?? ticket.externalRef,
        diffSummary: diffSummary ?? undefined,
        summary: summaryText,
        finishedAt: nextLane === "done" ? now : null,
      },
      { at: now, actor: `@${worker.roleId}`, summary: `#${ticket.ticketId} 回合结束（${verdict}）` },
    );

    this.recordPostTaskReflection({
      botId: worker.roleId,
      teamId: ticket.teamId,
      projectId: target.id,
      ticketId: ticket.ticketId,
      runId: ticket.runId,
      title: ticket.title,
      summary: summaryText,
      outcome: verdict,
      rawText: outcome.text,
    });

    if (readyToMerge) {
      const surfId = ticket.surfaceId ?? `tk-merge-${ticket.ticketId}`;
      const rev = ticket.surfaceRev + 1;
      this.store.updateTicket(ticket.ticketId, { surfaceId: surfId, surfaceRev: rev });
      await this.emit(
        worker.roleId,
        ticket.conversationId,
        `[\`#${ticket.ticketId}\`] ${outcome.text}\n\n改动位于分支 \`${resolvedBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`,
        replyToMessageId,
        `${keySeed}:merge-gate`,
        {
          ticketId: ticket.ticketId,
          runId: ticket.runId,
          a2ui: buildPipelineProgressA2ui({
            surfaceId: surfId,
            phase: "等待人工验收合并",
            progress: 90,
            tone: "warning",
            summary: outcome.text.slice(0, 420),
            projectName: target.name,
            branch: resolvedBranch,
            diffSummary,
            readyToMergeRunId: ticket.runId,
            baseBranch: target.baseBranch,
          }),
          surfaceUpdate: { surfaceId: surfId, rev },
        },
      );
      if (nextStage === "done") await this.triggerUnblockedDependentNeeds();
      return;
    }

    await this.reportOutcome(
      worker.roleId,
      ticket.conversationId,
      replyToMessageId,
      keySeed,
      outcome,
      target,
      { ticketId: ticket.ticketId, runId: ticket.runId },
    );
    if (nextStage === "done") await this.triggerUnblockedDependentNeeds();
  }

  private async runSingleRoleFlow(
    event: BotInboundEvent,
    role: RoleProfile,
    userText: string,
    existingRunId?: string,
    explicitProject?: ProjectConfig | null,
    team?: TeamProfile | null,
  ): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    const legacyPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const target = this.toProjectTarget(explicitProject ?? null, explicitProject ? null : legacyPath);
    const eff = this.resolveRoleExecution(role);
    const runId = existingRunId ?? `run-${event.eventId}`;

    if (!existingRunId) {
      this.store.createTaskRun({
        runId,
        conversationId: event.conversationId,
        title: summarizeTitle(userText),
        prompt: userText,
        roleId: role.roleId,
        lane: "developing",
        maxHops: 1,
        modelLabel: eff.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: target.id,
        projectName: target.name,
        projectPath: target.path,
        summary: `@${role.roleId} 正在执行…`,
      });
    }

    const ticket = this.store.createTicket({
      runId,
      conversationId: event.conversationId,
      replyToMessageId: event.messageId,
      requesterBotId: "user",
      workerBotId: role.roleId,
      teamId: team?.teamId ?? null,
      projectId: target.id,
      projectName: target.name,
      projectPath: target.path,
      baseBranch: target.baseBranch,
      title: summarizeTitle(userText),
      prompt: userText,
      stage: "queued",
      reportTo: "direct",
      // Direct @role chat preserves per-conversation+project continuity across turns.
      sessionScope: event.conversationId,
      summary: `@${role.roleId} 已受理…`,
    });
    this.ensureNeedForTicket(ticket, runId);
    this.store.saveMessageAnchor({
      messageId: event.messageId,
      conversationId: event.conversationId,
      botId: role.roleId,
      ticketId: ticket.ticketId,
      runId,
    });

    const runPromise = this.scheduler.schedule(
      ticket.ticketId,
      async () => {
        await this.runDirectTicketExecution({
          ticket,
          worker: role,
          target,
          promptText: userText,
          replyToMessageId: event.messageId,
          keySeed: `${event.eventId}:single`,
        });
      },
      "normal",
    );

    if (!this.asyncDispatch) {
      await runPromise;
    }
  }

  private buildSupervisorProtocolBlock(params: {
    leader: RoleProfile;
    team: TeamProfile | null;
    members: RoleProfile[];
    step: number;
    maxSteps: number;
    reworkCount: number;
    maxRework: number;
  }): string {
    const { leader, team, members, step, maxSteps, reworkCount, maxRework } = params;
    if (leader.isBuiltinGuide && !team) {
      return [
        "=== RUNTIME SUPERVISOR PROTOCOL (Guide Mode) ===",
        "You are running inside Tenon's structured runtime. Return ONLY valid JSON matching the schema.",
        "- Use `propose_team` or `propose_role` when the user wants to create a team/role (human confirms card before activation).",
        "- Use `direct_reply` for greetings, questions, or guidance.",
      ].join("\n");
    }
    return [
      "=== RUNTIME AUTONOMOUS SUPERVISOR PROTOCOL ===",
      `You are the closed-loop Supervisor for team "${team?.name ?? leader.displayName}" (step ${step}/${maxSteps}, internal rework ${reworkCount}/${maxRework}).`,
      "Your persona defines your domain style; this runtime protocol governs autonomous execution:",
      "1. L1 FULL AUTONOMY (NEVER ask the user): researching, reading code, planning, coding in worktree, running tests, independent code review, and dispatching internal rework when a reviewer returns REJECT.",
      "2. L2 ASSUME & PROCEED (inform via `assumption`, NEVER block): if minor details are unspecified, pick the safest reasonable default and continue immediately.",
      "3. L3 HARD HUMAN GATES ONLY: call `ask_user` ONLY when missing external secrets/credentials or facing a mutually exclusive business decision that cannot be inferred from repo/context. Do NOT ask permission to merge Git branches — the runtime automatically presents the Diff & Merge approval card once you call `finish`.",
      "4. CLOSED-LOOP ACTIONS:",
      "   - `delegate`: assign ONE crisp, context-isolated `task_prompt` to `target_role`. Their structured output will return to YOU in the next step so you can inspect, dispatch the next specialist (e.g. reviewer), request rework, or synthesize. ALWAYS prefer `delegate` step-by-step when the request requires audit-first branching (e.g. inspect via reviewer first -> if real issue confirmed, delegate fix to coder -> delegate review back to reviewer -> loop coder/reviewer until PASS -> finish).",
      "   - `parallel_delegate`: run 2~4 independent subtasks simultaneously via `parallel_tasks: [{ role, task_prompt }]`; all outputs return to YOU for synthesis or next step.",
      "   - `finish`: once the Step Ledger satisfies the user's goal, synthesize all deliverables clearly in `reply`.",
      "   - `direct_reply`: answer directly on step 1 when no team member is needed.",
      "   - `pipeline`: optional shortcut for a fixed multi-stage sequence (`pipeline_roles`). Do NOT use `pipeline` when initial conditional diagnosis/audit must happen before coding.",
      "   - `propose_role` / `propose_team`: only when the user asks to add a new role or create a new team.",
      `Available team members: ${members.map((m) => `@${m.roleId}`).join(", ") || "(none)"}`,
    ].join("\n");
  }

  private async buildIsolatedWorkerPromptAsync(params: {
    worker: RoleProfile;
    taskBrief: string;
    originalGoal: string;
    target: ResolvedProjectTarget;
    ledger: SupervisorLedgerEntry[];
    lastWorktreePath: string | null;
    lastBranch: string | null;
  }): Promise<string> {
    const { worker, taskBrief, originalGoal, target, ledger, lastWorktreePath, lastBranch } = params;
    const recentArtifacts = ledger.slice(-4).map((e) => {
      const tag = e.verdict ? `[${e.verdict}]` : `[${e.status}]`;
      const branchNote = e.branch ? ` branch=${e.branch}` : "";
      const issuesNote = e.issues && e.issues.length > 0 ? ` issues=${e.issues.join("; ")}` : "";
      return `- Step ${e.step} @${e.roleId}(${e.displayName}) ${tag}${branchNote}: ${e.summary.slice(0, 320)}${issuesNote}`;
    });
    const sections = [
      `Original user goal:\n${originalGoal}`,
      `Assigned task from your Team Leader:\n${taskBrief}`,
      recentArtifacts.length > 0 ? `Prior completed team deliverables (context-isolated):\n${recentArtifacts.join("\n")}` : "",
      lastWorktreePath
        ? `Active worktree path: ${lastWorktreePath}${lastBranch ? ` (branch: ${lastBranch})` : ""}`
        : target.path
          ? `Target project path: ${target.path} (baseBranch: ${target.baseBranch})`
          : "",
      worker.reviewGate
        ? "Review gate mode: inspect actual deliverables/changes read-only and return structured PASS/REJECT verdict with concrete issues."
        : "Worker autonomy rule: execute directly using reasonable engineering defaults. Do NOT ask the end user follow-up questions; if genuinely blocked by missing credentials or contradicting constraints, state `BLOCKED: <reason>` clearly for your Leader.",
    ].filter(Boolean);
    return this.composeRolePromptAsync(worker, sections.join("\n\n"), target);
  }

  private async executeAndRecordWorker(params: {
    event: BotInboundEvent;
    worker: RoleProfile;
    step: number;
    keySuffix: string;
    taskBrief: string;
    originalGoal: string;
    target: ResolvedProjectTarget;
    runId: string;
    ticketId?: string;
    ledger: SupervisorLedgerEntry[];
    lastWorktreePath: string | null;
    lastBranch: string | null;
    sessionScope?: string;
  }): Promise<SupervisorLedgerEntry> {
    const { event, worker, step, keySuffix, taskBrief, originalGoal, target, runId, ticketId, ledger, lastWorktreePath, lastBranch, sessionScope } = params;
    const prompt = await this.buildIsolatedWorkerPromptAsync({
      worker,
      taskBrief,
      originalGoal,
      target,
      ledger,
      lastWorktreePath,
      lastBranch,
    });
    const outcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      sessionScope,
      role: worker,
      project: target,
      runId,
      ticketId,
      prompt,
      ...(worker.reviewGate ? { outputSchema: this.reviewSchema } : {}),
    });

    if (this.isCancelled(event.conversationId, ticketId) || outcome.status === "cancelled") {
      return {
        step,
        roleId: worker.roleId,
        displayName: worker.displayName,
        taskBrief,
        status: "cancelled",
        summary: "已中断",
      };
    }

    if (worker.reviewGate && outcome.status === "done") {
      const verdictObj =
        outcome.structuredOutput && typeof outcome.structuredOutput === "object"
          ? (outcome.structuredOutput as Record<string, unknown>)
          : null;
      const verdict: "PASS" | "REJECT" = verdictObj?.verdict === "PASS" ? "PASS" : "REJECT";
      const summary =
        typeof verdictObj?.summary === "string" && verdictObj.summary.trim()
          ? verdictObj.summary.trim()
          : outcome.text;
      const issues = Array.isArray(verdictObj?.issues)
        ? verdictObj.issues.filter((i): i is string => typeof i === "string")
        : [];
      await this.emit(
        worker.roleId,
        event.conversationId,
        [`**审查结论：${verdict}**`, summary, ...(issues.length > 0 ? ["问题清单：", ...issues.map((i) => `- ${i}`)] : [])].join("\n"),
        event.messageId,
        `${event.eventId}:${keySuffix}`,
        { ticketId, runId },
      );
      return {
        step,
        roleId: worker.roleId,
        displayName: worker.displayName,
        taskBrief,
        status: "done",
        verdict,
        issues,
        summary,
        branch: outcome.branch,
        worktreePath: outcome.worktreePath,
        externalRef: outcome.externalRef,
      };
    }

    await this.reportOutcome(
      worker.roleId,
      event.conversationId,
      event.messageId,
      `${event.eventId}:${keySuffix}`,
      outcome,
      target,
      { ticketId, runId },
    );
    return {
      step,
      roleId: worker.roleId,
      displayName: worker.displayName,
      taskBrief,
      status: outcome.status,
      summary: outcome.error || outcome.question || outcome.text || "（完成，无文本输出）",
      branch: outcome.branch,
      worktreePath: outcome.worktreePath,
      externalRef: outcome.externalRef,
    };
  }

  private async finalizeSupervisorRun(params: {
    event: BotInboundEvent;
    leader: RoleProfile;
    team: TeamProfile | null;
    runId: string;
    ticketId?: string;
    target: ResolvedProjectTarget;
    ledger: SupervisorLedgerEntry[];
    finalReply: string;
    surfaceId: string;
    surfaceOpened: boolean;
    surfaceRev: number;
    exhaustedBudget?: boolean;
  }): Promise<void> {
    const { event, leader, team, runId, ticketId, target, ledger, finalReply, surfaceId, surfaceOpened, exhaustedBudget } = params;
    let { surfaceRev } = params;
    const hops = Math.max(1, ledger.length);
    const lastWorktreeEntry = [...ledger]
      .reverse()
      .find((e) => Boolean(e.worktreePath) && Boolean(e.branch) && e.branch !== target.baseBranch);
    const lastBranch =
      lastWorktreeEntry?.branch ??
      [...ledger].reverse().find((e) => Boolean(e.branch) && e.branch !== target.baseBranch)?.branch ??
      null;
    const lastWorktreePath =
      lastWorktreeEntry?.worktreePath ??
      [...ledger].reverse().find((e) => Boolean(e.worktreePath))?.worktreePath ??
      null;
    const lastExternalRef = [...ledger].reverse().find((e) => e.externalRef)?.externalRef ?? null;
    const lastReview = [...ledger].reverse().find((e) => e.verdict != null) ?? null;

    let readyToMerge = false;
    let diffSummary: string | null = null;
    if (target.path && lastBranch && lastReview?.verdict !== "REJECT") {
      diffSummary = await computeGitDiffSummaryAsync(target.path, target.baseBranch, lastBranch, lastWorktreePath);
      if (diffSummary !== null || lastReview?.verdict === "PASS") {
        readyToMerge = true;
      }
    }

    const finalVerdict = readyToMerge
      ? "READY_TO_MERGE"
      : exhaustedBudget
        ? "BUDGET_REACHED"
        : lastReview?.verdict === "PASS"
          ? "PASS"
          : "DONE";

    const ticketTag = ticketId && this.asyncDispatch ? `[\`#${ticketId}\`] ` : "";
    const closingText = readyToMerge
      ? `${ticketTag}${finalReply}\n\n改动位于分支 \`${lastBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`
      : exhaustedBudget
        ? `${ticketTag}已达自治调度步数上限（${ledger.length} 步），自动收口汇报当前进展：\n${finalReply}`
        : `${ticketTag}${finalReply}`;

    const now = Date.now();
    if (ticketId) {
      this.store.updateTicket(ticketId, {
        stage: "done",
        worktreePath: lastWorktreePath,
        branch: lastBranch ?? lastWorktreePath,
        externalRef: lastExternalRef,
        lastEventAt: now,
        summary: closingText.slice(0, 220),
        endedAt: now,
      });
    }

    this.store.updateTaskRun(
      runId,
      {
        roleId: leader.roleId,
        lane: readyToMerge ? "review" : "done",
        verdict: finalVerdict,
        hops,
        worktreePath: lastWorktreePath,
        branch: lastBranch ?? lastWorktreePath,
        externalRef: lastExternalRef,
        diffSummary,
        summary: closingText.slice(0, 220),
        finishedAt: readyToMerge ? null : now,
      },
      {
        at: now,
        actor: `@${leader.roleId}`,
        summary: readyToMerge
          ? `闭环完成 · 待人工确认合并到 ${target.baseBranch}`
          : exhaustedBudget
            ? `达到自治步数上限自动收口`
            : `自治闭环完成（${ledger.length} 步）`,
      },
    );

    this.recordPostTaskReflection({
      botId: leader.roleId,
      teamId: team?.teamId ?? null,
      projectId: target.id,
      ticketId: ticketId ?? null,
      runId,
      title: this.store.getTaskRun(runId)?.title ?? summarizeTitle(finalReply),
      summary: closingText.slice(0, 220),
      outcome: finalVerdict,
      rawText: [finalReply, ...ledger.map((e) => e.summary)].join("\n"),
    });

    if (surfaceOpened || readyToMerge) {
      surfaceRev += 1;
      await this.emit(leader.roleId, event.conversationId, closingText, event.messageId, `${event.eventId}:sup-close`, {
        ticketId,
        runId,
        a2ui: buildPipelineProgressA2ui({
          surfaceId,
          phase: readyToMerge ? "等待人工验收合并" : exhaustedBudget ? "已达步数上限自动收口" : "已完成",
          progress: readyToMerge ? 90 : 100,
          tone: readyToMerge ? "warning" : exhaustedBudget ? "warning" : "success",
          summary: closingText.slice(0, 420),
          teamName: team?.name,
          projectName: target.name,
          branch: lastBranch ?? lastWorktreePath,
          diffSummary,
          readyToMergeRunId: readyToMerge ? runId : null,
          baseBranch: target.baseBranch,
        }),
        surfaceUpdate: { surfaceId, rev: surfaceRev },
      });
    } else {
      await this.emit(leader.roleId, event.conversationId, closingText, event.messageId, `${event.eventId}:direct`, {
        ticketId,
        runId,
      });
    }
    if (ticketId) {
      await this.triggerUnblockedDependentNeeds();
    }
  }

  private async runLeaderOrGuideFlow(
    event: BotInboundEvent,
    leader: RoleProfile,
    team: TeamProfile | null,
    userText: string,
    existingRunId?: string,
    explicitProject?: ProjectConfig | null,
  ): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    const legacyPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const projects = this.projectStore.listProjects();
    const recentTurns = this.store.listRecentTurns(event.conversationId, 6);
    const leaderEff = this.resolveRoleExecution(leader);
    const runId = existingRunId ?? `run-${event.eventId}`;
    const initialTarget = this.toProjectTarget(explicitProject ?? null, explicitProject ? null : legacyPath);
    const maxRework = team?.maxRework ?? 2;
    const maxSteps = Math.max(team?.maxSteps ?? 8, maxRework * 2 + 4);
    const sessionScope = event.eventId.startsWith("auto-") ? `${event.conversationId}::${runId}` : event.conversationId;

    if (!existingRunId) {
      this.store.createTaskRun({
        runId,
        conversationId: event.conversationId,
        title: summarizeTitle(userText),
        prompt: userText,
        roleId: leader.roleId,
        lane: "backlog",
        maxHops: Math.max(this.config.maxHops, maxSteps),
        modelLabel: leaderEff.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: initialTarget.id,
        projectName: initialTarget.name,
        projectPath: initialTarget.path,
        summary: `@${leader.roleId} 正在分析需求…`,
      });
    }

    const memberProfiles: RoleProfile[] = team
      ? team.memberRoleIds.map((id) => this.rosterStore.getRole(id)).filter((r): r is RoleProfile => Boolean(r))
      : [];
    const rosterLines =
      memberProfiles.length > 0
        ? memberProfiles
            .map(
              (m) =>
                `- @${m.roleId} (${m.displayName} · ${m.title}): ${m.description} [isolation=${m.isolation}${m.reviewGate ? ", reviewGate=true" : ""}]`,
            )
            .join("\n")
        : "(no subordinate members yet; you may use propose_role / propose_team to help the user create them)";
    const existingAllIds = this.rosterStore.listAllRoles(true).map((r) => r.roleId);
    const projectsListBlock =
      projects.length > 0
        ? projects
            .map((p) => `- id="${p.id}" name="${p.name}"${p.aliases.length ? ` aliases=[${p.aliases.join(", ")}]` : ""} baseBranch="${p.baseBranch}" path="${p.path}"`)
            .join("\n")
        : "(none registered)";
    const recentContextBlock =
      recentTurns.length > 0
        ? recentTurns
            .map((t) => `[${t.sender}${t.projectName ? ` | project=${t.projectName}` : ""}]: ${t.text.replace(/\s+/g, " ").slice(0, 140)}`)
            .join("\n")
        : "(no prior turns)";

    const surfaceId = `pipe-${event.eventId}`;
    let surfaceOpened = false;
    let surfaceRev = 0;
    let target = initialTarget;
    const ledger: SupervisorLedgerEntry[] = [];
    let reworkCount = 0;
    let lastLeaderReply = "";

    for (let step = 1; step <= maxSteps; step += 1) {
      if (this.cancelledConversations.has(event.conversationId)) return;

      const ledgerBlock =
        ledger.length > 0
          ? ledger
              .map((e) => {
                const vTag = e.verdict ? ` verdict=${e.verdict}` : "";
                const bTag = e.branch ? ` branch=${e.branch}` : "";
                const iTag = e.issues && e.issues.length > 0 ? ` issues=[${e.issues.join("; ")}]` : "";
                return `- Step ${e.step} @${e.roleId}(${e.displayName}) status=${e.status}${vTag}${bTag}: ${e.summary.slice(0, 360)}${iTag}`;
              })
              .join("\n")
          : "(none yet — decide the first step)";

      const routingPrompt = [
        await this.composeRolePromptAsync(leader, "", target),
        this.buildSupervisorProtocolBlock({
          leader,
          team,
          members: memberProfiles,
          step,
          maxSteps,
          reworkCount,
          maxRework,
        }),
        team ? `Current Team: "${team.name}" (teamId="${team.teamId}", default pipeline=[${team.pipelineOrder.join(" -> ")}])` : `Mode: Built-in Onboarding Guide (@${GUIDE_BOT_ID})`,
        `Available specialist roles: ${memberProfiles.map((m) => m.roleId).join(", ") || "(none)"}\n${rosterLines}`,
        `Already occupied role IDs (do not reuse when proposing new roles): ${existingAllIds.join(", ")}`,
        `Available projects:\n${projectsListBlock}`,
        step === 1
          ? explicitProject
            ? `Explicitly selected project: id="${explicitProject.id}" name="${explicitProject.name}" path="${explicitProject.path}"`
            : legacyPath
              ? `Conversation fallback project path: ${legacyPath}`
              : `Explicitly selected project: None (infer from message/context; null for non-code tasks)`
          : target.path
            ? `Active project for this run: id="${target.id ?? "ad-hoc"}" name="${target.name}" baseBranch="${target.baseBranch}" path="${target.path}"`
            : `Active project for this run: None (non-code scratch conversation)`,
        step === 1 ? `Recent conversation context:\n${recentContextBlock}` : "",
        `Completed Step Ledger (${ledger.length} entries):\n${ledgerBlock}`,
        `User request:\n${userText}`,
        `IMPORTANT: Return ONLY your next Supervisor decision matching the JSON schema.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const planOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        sessionScope,
        role: leader,
        project: target.path ? target : this.toProjectTarget(null),
        runId,
        prompt: routingPrompt,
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
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `第 ${step} 步决策中止（${planOutcome.status}）` },
        );
        await this.reportOutcome(leader.roleId, event.conversationId, event.messageId, `${event.eventId}:plan-err-${step}`, planOutcome, target);
        return;
      }

      const plan =
        planOutcome.structuredOutput && typeof planOutcome.structuredOutput === "object"
          ? (planOutcome.structuredOutput as Record<string, unknown>)
          : null;
      const action = typeof plan?.action === "string" ? plan.action : ledger.length > 0 ? "finish" : "direct_reply";
      const leaderReply = typeof plan?.reply === "string" && plan.reply.trim() ? plan.reply.trim() : planOutcome.text;
      const assumption = typeof plan?.assumption === "string" && plan.assumption.trim() ? plan.assumption.trim() : "";
      lastLeaderReply = leaderReply;

      // --- L3 Gate: Chat-native Role / Team Creation Proposals ---
      if (action === "propose_role") {
        const existingIds = new Set(existingAllIds);
        const rawRole = plan?.proposed_role && typeof plan.proposed_role === "object"
          ? (plan.proposed_role as Record<string, unknown>)
          : null;
        const roleDraft = rawRole
          ? normalizeProposedRole(rawRole, existingIds, userText, team?.teamId ?? null)
          : buildHeuristicRoleDraft(userText, existingIds, team?.teamId ?? null);
        const propSurfaceId = `prop-role-${event.eventId}`;
        const av = decodeAvatar(roleDraft.avatar);
        const proposal = this.rosterStore.addProposal({
          kind: "role",
          conversationId: event.conversationId,
          surfaceId: propSurfaceId,
          sourceBotId: leader.roleId,
          summary: `${av.emoji} @${roleDraft.roleId}（${roleDraft.displayName} · ${roleDraft.title}）：${roleDraft.description}`,
          roleDraft,
        });
        this.store.updateTaskRun(
          runId,
          { lane: "review", verdict: "PROPOSAL_PENDING", hops: step, summary: `已生成角色草案 @${roleDraft.roleId}，等待确认上线` },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `发出角色确认卡 @${roleDraft.roleId}` },
        );
        await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:prop-role`, {
          a2ui: buildProposalConfirmationA2ui({ surfaceId: propSurfaceId, proposal }),
          surfaceUpdate: { surfaceId: propSurfaceId, rev: 1 },
        });
        return;
      }

      if (action === "propose_team") {
        const existingIds = new Set(existingAllIds);
        const rawTeam = plan?.proposed_team && typeof plan.proposed_team === "object"
          ? (plan.proposed_team as Record<string, unknown>)
          : null;
        const teamDraft = rawTeam
          ? normalizeProposedTeam(rawTeam, existingIds, userText)
          : buildHeuristicTeamDraft(userText, existingIds);
        const propSurfaceId = `prop-team-${event.eventId}`;
        const rosterSummary = [teamDraft.leader, ...teamDraft.members]
          .map((m) => `${decodeAvatar(m.avatar).emoji}@${m.roleId}(${m.displayName})`)
          .join(" + ");
        const proposal = this.rosterStore.addProposal({
          kind: "team",
          conversationId: event.conversationId,
          surfaceId: propSurfaceId,
          sourceBotId: leader.roleId,
          summary: `团队「${teamDraft.name}」：${rosterSummary}`,
          teamDraft,
        });
        this.store.updateTaskRun(
          runId,
          { lane: "review", verdict: "PROPOSAL_PENDING", hops: step, summary: `已生成团队草案「${teamDraft.name}」，等待确认上线` },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `发出团队确认卡「${teamDraft.name}」` },
        );
        await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:prop-team`, {
          a2ui: buildProposalConfirmationA2ui({ surfaceId: propSurfaceId, proposal }),
          surfaceUpdate: { surfaceId: propSurfaceId, rev: 1 },
        });
        return;
      }

      // Resolve target project on first step
      if (step === 1) {
        let resolvedProjConfig: ProjectConfig | null = explicitProject ?? null;
        if (!resolvedProjConfig && typeof plan?.project === "string" && plan.project.trim()) {
          resolvedProjConfig = this.projectStore.matchReference(plan.project);
        }
        if (!resolvedProjConfig && plan?.project !== null) {
          resolvedProjConfig = this.projectStore.inferUniqueMentionInText(userText);
        }
        target = this.toProjectTarget(resolvedProjConfig, !resolvedProjConfig && plan?.project !== null ? legacyPath : null);
        this.store.updateTaskRun(runId, { projectId: target.id, projectName: target.name, projectPath: target.path });
        if (target.path) {
          this.store.recordConversationTurn({
            conversationId: event.conversationId,
            messageId: `${event.messageId}:leader-plan`,
            sender: `@${leader.roleId}`,
            text: `${leaderReply} (project=${target.name ?? target.path})`,
            projectId: target.id,
            projectName: target.name,
            projectPath: target.path,
            taskRunId: runId,
          });
        }
      }

      // --- Terminal Replies (`direct_reply` / `finish`) ---
      if (action === "direct_reply" || action === "finish") {
        await this.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          target,
          ledger,
          finalReply: leaderReply,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
        return;
      }

      // --- L3 Gate: Genuine Blocker Question ---
      if (action === "ask_user") {
        const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : leaderReply;
        const ticket = this.store.createTicket({
          runId,
          conversationId: event.conversationId,
          replyToMessageId: event.messageId,
          requesterBotId: leader.roleId,
          workerBotId: leader.roleId,
          teamId: team?.teamId ?? null,
          projectId: target.id,
          projectName: target.name,
          projectPath: target.path,
          baseBranch: target.baseBranch,
          title: summarizeTitle(userText),
          prompt: userText,
          stage: "question",
          reportTo: "direct",
          sessionScope: this.asyncDispatch ? undefined : sessionScope,
          summary: `等待确认：${q.slice(0, 180)}`,
        });
        this.store.saveMessageAnchor({
          messageId: event.messageId,
          conversationId: event.conversationId,
          botId: leader.roleId,
          ticketId: ticket.ticketId,
          runId,
        });
        this.store.updateTaskRun(
          runId,
          { lane: "review", verdict: "WAITING_HUMAN", hops: Math.max(1, ledger.length), summary: `等待确认：${q.slice(0, 180)}` },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: "触发 L3 门禁：等待人工补充确认" },
        );
        await this.emit(leader.roleId, event.conversationId, `[\`#${ticket.ticketId}\`] 需要你确认：\n${q}`, event.messageId, `${event.eventId}:ask-${step}`, {
          ticketId: ticket.ticketId,
          runId,
        });
        return;
      }

      // P0 Non-Blocking Router handoff on Step 1:
      // Leader finished planning in 1 fast turn -> create a persisted Ticket (#T-N), emit immediate
      // ack with #T-N when asyncDispatch=true, and hand off all worker execution to SlotScheduler.
      const taskPrompt = typeof plan?.task_prompt === "string" && plan.task_prompt.trim() ? plan.task_prompt.trim() : userText;
      const primaryWorkerId = (() => {
        if (action === "pipeline") {
          const req = Array.isArray(plan?.pipeline_roles)
            ? (plan!.pipeline_roles as unknown[]).map((x) => (typeof x === "string" ? sanitizeRoleId(x) : "")).find((id) => Boolean(id && id !== leader.roleId && this.rosterStore.getRole(id)))
            : undefined;
          return req ?? team?.pipelineOrder.find((id) => id !== leader.roleId) ?? memberProfiles[0]?.roleId ?? leader.roleId;
        }
        if (action === "parallel_delegate") {
          const raw = Array.isArray(plan?.parallel_tasks) ? (plan!.parallel_tasks as Array<Record<string, unknown>>) : [];
          const firstRid = raw.map((r) => (typeof r?.role === "string" ? sanitizeRoleId(r.role) : "")).find((id) => Boolean(id && id !== leader.roleId && this.rosterStore.getRole(id)));
          return firstRid ?? memberProfiles[0]?.roleId ?? leader.roleId;
        }
        const reqRole = typeof plan?.target_role === "string" ? sanitizeRoleId(plan.target_role) : "";
        return (
          memberProfiles.find((m) => m.roleId === reqRole)?.roleId ??
          (reqRole && this.rosterStore.getRole(reqRole)?.roleId) ??
          memberProfiles[0]?.roleId ??
          leader.roleId
        );
      })();

      const ticket = this.store.createTicket({
        runId,
        conversationId: event.conversationId,
        replyToMessageId: event.messageId,
        requesterBotId: leader.roleId,
        workerBotId: primaryWorkerId,
        teamId: team?.teamId ?? null,
        projectId: target.id,
        projectName: target.name,
        projectPath: target.path,
        baseBranch: target.baseBranch,
        title: summarizeTitle(userText),
        prompt: taskPrompt,
        stage: "queued",
        reportTo: action === "dispatch" ? "direct" : "leader",
        surfaceId,
        sessionScope: this.asyncDispatch ? undefined : sessionScope,
        summary: `已派单给 @${primaryWorkerId}，等待后台槽位执行…`,
      });
      this.ensureNeedForTicket(ticket, runId);
      this.store.saveMessageAnchor({
        messageId: event.messageId,
        conversationId: event.conversationId,
        botId: leader.roleId,
        ticketId: ticket.ticketId,
        runId,
      });

      const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";
      const assumptionNote = assumption ? `\n（默认假设：${assumption}）` : "";
      let asyncAckSent = false;
      if (this.asyncDispatch) {
        surfaceRev += 1;
        surfaceOpened = true;
        asyncAckSent = true;
        await this.emit(
          leader.roleId,
          event.conversationId,
          `${leaderReply}${assumptionNote}\n→ \`#${ticket.ticketId}\` · ${projectEcho} · 已派单给 \`@${primaryWorkerId}\` 后台执行（可继续发新需求，引用本消息或发送 \`${ticket.ticketId} ...\` 可直接追问）`,
          event.messageId,
          `${event.eventId}:async-ack`,
          {
            ticketId: ticket.ticketId,
            runId,
            a2ui: buildPipelineProgressA2ui({
              surfaceId,
              phase: `#${ticket.ticketId} 后台执行中 @${primaryWorkerId}`,
              progress: 15,
              tone: "primary",
              summary: `${leaderReply}${assumptionNote}`,
              teamName: team?.name,
              projectName: target.name,
              running: true,
            }),
            surfaceUpdate: { surfaceId, rev: surfaceRev },
          },
        );
        this.store.updateTicket(ticket.ticketId, { surfaceId, surfaceRev });
      }

      const bgPromise = this.scheduler.schedule(
        ticket.ticketId,
        async () => {
          await this.runSupervisorTicketBackground({
            event,
            leader,
            team,
            memberProfiles,
            existingAllIds,
            projectsListBlock,
            recentContextBlock,
            rosterLines,
            userText,
            runId,
            ticket,
            target,
            maxSteps,
            maxRework,
            initialPlan: plan,
            initialAction: action,
            initialLeaderReply: leaderReply,
            initialAssumption: assumption,
            surfaceId,
            surfaceOpened,
            surfaceRev,
            ackAlreadySent: asyncAckSent,
          });
        },
        "normal",
      );

      if (!this.asyncDispatch) {
        await bgPromise;
      }
      return;
    }
  }

  private async runSupervisorTicketBackground(params: SupervisorTicketParams): Promise<void> {
    return runSupervisorTicketBackgroundImpl(this, params);
  }

  private async runUnifiedStagePipeline(params: UnifiedStagePipelineParams): Promise<void> {
    return runUnifiedStagePipelineImpl(this, params);
  }

  private async executeRoleTurn(params: {
    conversationId: string;
    sessionScope?: string;
    role: RoleProfile;
    project: ResolvedProjectTarget;
    runId?: string;
    ticketId?: string;
    prompt: string;
    outputSchema?: Record<string, unknown>;
  }): Promise<TurnOutcome> {
    const resolved = this.resolveRoleExecution(params.role);
    const projectPath = params.project.path;
    const scopeKey = params.sessionScope ?? params.conversationId;

    const runAttempt = async (): Promise<TurnOutcome> => {
      let binding = this.store.getRoleSession(scopeKey, params.role.roleId, projectPath);
      if (binding && binding.runnerServerId !== resolved.runner) binding = null;

      try {
        if (!binding) {
          const useWorktree = Boolean(projectPath) && params.role.isolation === "worktree";
          const opened = await this.runners.callTool(resolved.runner, "runner_open_session", {
            ...(projectPath ? { project: projectPath } : {}),
            target: params.role.target,
            provider: resolved.provider,
            model: resolved.model,
            options: params.role.options,
            title: `${params.role.roleId}${params.project.name ? ` · ${params.project.name}` : ""} · ${params.conversationId}`,
            isolation: useWorktree
              ? { mode: "worktree", baseRef: params.project.baseBranch || params.role.baseRef || "main" }
              : { mode: "none" },
          });
          const sessionId = String(opened.sessionId ?? "");
          if (!sessionId) throw new Error(`runner "${resolved.runner}" returned empty sessionId`);
          this.store.saveRoleSession(scopeKey, params.role.roleId, resolved.runner, sessionId, projectPath);
          binding = this.store.getRoleSession(scopeKey, params.role.roleId, projectPath)!;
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
          botId: params.role.roleId,
          runnerServerId: resolved.runner,
          jobId,
          runId: params.runId,
          ticketId: params.ticketId,
          startedAt: Date.now(),
        };
        this.trackActiveJob(jobRef);

        const deadline = Date.now() + this.config.turnTimeoutMs;
        let lastHeartbeat = Date.now();
        try {
          while (Date.now() < deadline) {
            if (this.isCancelled(params.conversationId, params.ticketId)) {
              await this.runners.callTool(resolved.runner, "runner_cancel_job", { jobId }).catch(() => {});
              return { status: "cancelled", text: "", structuredOutput: null, question: null, externalRef: null, worktreePath: null, branch: null, error: null };
            }
            const polled = await this.runners.callTool(resolved.runner, "runner_poll_job", { jobId });
            const status = String(polled.status ?? "failed");
            if (params.ticketId && Date.now() - lastHeartbeat >= 10_000) {
              lastHeartbeat = Date.now();
              this.store.updateTicket(params.ticketId, { lastEventAt: lastHeartbeat });
            }
            if (status !== "running") {
              if (params.ticketId) {
                this.store.updateTicket(params.ticketId, { lastEventAt: Date.now() });
              }
              return {
                status: status === "done" || status === "waiting_human" || status === "cancelled" ? status : "failed",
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
          return { status: "failed", text: "", structuredOutput: null, question: null, externalRef: null, worktreePath: null, branch: null, error: `turn timed out after ${this.config.turnTimeoutMs}ms` };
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
    };

    // Deterministic Watchdog transient retry with bounded backoff (15s -> 30s -> 60s in production).
    let attempt = 0;
    while (true) {
      const outcome = await runAttempt();
      if (outcome.status !== "failed" || this.isCancelled(params.conversationId, params.ticketId)) {
        return outcome;
      }
      if (!isTransientError(outcome.error)) {
        return outcome;
      }
      const delay = retryDelayMs(attempt, this.ticketRetryDelaysMs);
      if (delay === undefined) {
        return outcome;
      }
      attempt += 1;
      if (params.ticketId) {
        this.store.updateTicket(params.ticketId, {
          retries: attempt,
          lastEventAt: Date.now(),
          lastError: outcome.error,
          summary: `检测到临时错误，${Math.round(delay / 1000)}s 后自动第 ${attempt} 次重试…`,
        });
      }
      if (params.runId) {
        this.store.updateTaskRun(
          params.runId,
          { summary: `遇到临时网络/限流错误，自动第 ${attempt} 次退避重试…` },
          { at: Date.now(), actor: "watchdog", summary: `瞬态错误自动第 ${attempt} 次重试（等待 ${delay}ms）` },
        );
      }
      await new Promise((r) => setTimeout(r, delay));
      if (this.isCancelled(params.conversationId, params.ticketId)) {
        return { status: "cancelled", text: "", structuredOutput: null, question: null, externalRef: null, worktreePath: null, branch: null, error: null };
      }
    }
  }

  private async reportOutcome(
    botId: string,
    conversationId: string,
    replyToMessageId: string | null,
    keyBase: string,
    outcome: TurnOutcome,
    project?: ResolvedProjectTarget,
    anchor?: { ticketId?: string | null; runId?: string | null; showTicketTag?: boolean },
  ): Promise<void> {
    if (outcome.status === "cancelled") return;
    const tag = anchor?.ticketId && (this.asyncDispatch || anchor.showTicketTag) ? `[\`#${anchor.ticketId}\`] ` : "";
    if (outcome.status === "waiting_human") {
      const linkLine = outcome.externalRef ? `\n线程链接：${outcome.externalRef}` : "";
      await this.emit(
        botId,
        conversationId,
        `${tag}任务正在等待人工响应：${outcome.question ?? ""}${linkLine}`,
        replyToMessageId,
        `${keyBase}:wait`,
        anchor,
      );
      return;
    }
    if (outcome.status === "failed") {
      await this.emit(
        botId,
        conversationId,
        `${tag}执行失败：${outcome.error ?? "unknown error"}`,
        replyToMessageId,
        `${keyBase}:fail`,
        anchor,
      );
      return;
    }
    const suffixParts: string[] = [];
    if (project?.name) suffixParts.push(`project: \`${project.name}\``);
    if (outcome.branch) suffixParts.push(`branch: \`${outcome.branch}\``);
    if (outcome.externalRef) suffixParts.push(`thread: ${outcome.externalRef}`);
    const body =
      suffixParts.length > 0
        ? `${tag}${outcome.text}\n\n_${suffixParts.join(" · ")}_`
        : `${tag}${outcome.text || "（完成，无文本输出）"}`;
    await this.emit(botId, conversationId, body, replyToMessageId, `${keyBase}:ok`, anchor);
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
      ticketId?: string | null;
      runId?: string | null;
    },
  ): Promise<string | null> {
    const budget = conversationId.startsWith("group:") ? GROUP_CHUNK_BYTES : DM_CHUNK_BYTES;
    const chunks = chunkTextByBytes(text, budget);
    let firstMessageId: string | null = null;
    for (let i = 0; i < chunks.length; i++) {
      const partText = chunks.length > 1 ? `[${i + 1}/${chunks.length}]\n${chunks[i]}` : chunks[i];
      const idempotencyKey = createHash("sha256")
        .update(`${keySeed}|${botId}|${conversationId}|${i}`)
        .digest("hex")
        .slice(0, 32);
      const ack = await this.sender.send({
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
      const sentMsgId = ack && typeof ack === "object" && typeof ack.messageId === "string" ? ack.messageId : null;
      if (i === 0) firstMessageId = sentMsgId;
      if (sentMsgId && (extras?.ticketId || extras?.runId)) {
        this.store.saveMessageAnchor({
          messageId: sentMsgId,
          conversationId,
          botId,
          ticketId: extras.ticketId ?? null,
          runId: extras.runId ?? null,
        });
      }
    }
    return firstMessageId;
  }

  // ---------------------------------------------------------------------------
  // P4: Need/Ticket Layer + Predecessor (`after`) Dependency Trigger Engine
  // ---------------------------------------------------------------------------

  private buildNeedMaps(): {
    allNeeds: NeedRecord[];
    needsById: Map<string, NeedRecord>;
    ticketsById: Map<string, TicketRecord>;
  } {
    const allNeeds = this.store.listNeeds({ includeArchived: true, limit: 200 });
    const needsById = new Map<string, NeedRecord>(allNeeds.map((n) => [n.needId, n]));
    const tickets = this.store.listTickets({ limit: 200 });
    const ticketsById = new Map<string, TicketRecord>(tickets.map((t) => [t.ticketId, t]));
    return { allNeeds, needsById, ticketsById };
  }

  private deriveSingleNeedStatus(need: NeedRecord): DerivedNeedState {
    const { needsById, ticketsById } = this.buildNeedMaps();
    needsById.set(need.needId, need);
    return deriveNeedStatus(need, ticketsById, needsById);
  }

  listNeedsWithStatus(conversationId?: string): Array<NeedRecord & { derived: DerivedNeedState }> {
    const { needsById, ticketsById } = this.buildNeedMaps();
    const list = this.store.listNeeds({ conversationId, includeArchived: false, limit: 80 });
    return list.map((n) => ({
      ...n,
      derived: deriveNeedStatus(n, ticketsById, needsById),
    }));
  }

  private resolveAfterNeedRefs(
    rawRefs: string[],
    candidateNeedId?: string,
  ): { ok: true; needIds: string[] } | { ok: false; error: string } {
    if (rawRefs.length === 0) return { ok: true, needIds: [] };
    const resolvedIds: string[] = [];
    for (const ref of rawRefs) {
      const hit = this.store.getNeed(ref);
      if (!hit) {
        return { ok: false, error: `未找到前置需求 \`#${ref}\`，请先用 \`/need\` 查看已有需求编号。` };
      }
      if (!resolvedIds.includes(hit.needId)) resolvedIds.push(hit.needId);
    }
    if (candidateNeedId) {
      const { needsById } = this.buildNeedMaps();
      if (wouldCreateNeedCycle(needsById, candidateNeedId, resolvedIds)) {
        return { ok: false, error: `依赖关系存在循环（${candidateNeedId} -> ${resolvedIds.join(", ")}），已拒绝。` };
      }
    }
    return { ok: true, needIds: resolvedIds };
  }

  private ensureNeedForTicket(ticket: TicketRecord, runId: string): NeedRecord {
    const existingByRun = this.store.findNeedByRunId(runId);
    if (existingByRun) {
      return this.store.attachTicketToNeed(existingByRun.needId, ticket.ticketId, runId) ?? existingByRun;
    }
    const existingByTicket = this.store.findNeedByTicketId(ticket.ticketId);
    if (existingByTicket) return existingByTicket;
    return this.store.createNeed({
      conversationId: ticket.conversationId,
      title: ticket.title,
      description: ticket.prompt,
      teamId: ticket.teamId,
      projectId: ticket.projectId,
      projectName: ticket.projectName,
      projectPath: ticket.projectPath,
      startWithRoleId: ticket.requesterBotId === "user" ? ticket.workerBotId : ticket.requesterBotId,
      ticketIds: [ticket.ticketId],
      runIds: [runId],
      autoStart: true,
    });
  }

  private readonly launchingNeedIds = new Set<string>();

  /**
   * Scans all unstarted Needs with `afterNeedIds` and automatically launches any Need
   * whose predecessors are now 100% `done`.
   */
  async triggerUnblockedDependentNeeds(): Promise<string[]> {
    const { allNeeds, ticketsById } = this.buildNeedMaps();
    const ready = findReadyDependentNeeds(allNeeds, ticketsById);
    const launched: string[] = [];

    for (const need of ready) {
      if (this.launchingNeedIds.has(need.needId)) continue;
      this.launchingNeedIds.add(need.needId);
      try {
        await this.launchNeed(need, { autoTriggered: true });
        launched.push(need.needId);
      } finally {
        this.launchingNeedIds.delete(need.needId);
      }
    }
    return launched;
  }

  private async launchNeed(
    need: NeedRecord,
    options: { autoTriggered?: boolean } = {},
  ): Promise<void> {
    const role =
      this.rosterStore.getRole(need.startWithRoleId) ??
      this.rosterStore.getRole(this.defaultSpeakerId()) ??
      this.rosterStore.getGuideRole();
    const team = need.teamId
      ? this.rosterStore.getTeam(need.teamId)
      : this.rosterStore.findTeamByLeader(role.roleId) ??
        this.rosterStore.findTeamsContainingRole(role.roleId)[0] ??
        null;
    const explicitProject = need.projectId
      ? this.projectStore.getById(need.projectId)
      : need.projectPath
        ? this.projectStore.getByPath(need.projectPath)
        : null;

    // Collect concise deliverables from completed predecessor Needs so the downstream Need has context.
    const depNotes: string[] = [];
    for (const depId of need.afterNeedIds) {
      const dep = this.store.getNeed(depId);
      if (!dep) continue;
      const latestTicket = dep.ticketIds.length > 0 ? this.store.getTicket(dep.ticketIds[dep.ticketIds.length - 1]) : null;
      depNotes.push(
        `- #${dep.cardKey} (${dep.title})${latestTicket?.summary ? `: ${latestTicket.summary.slice(0, 160)}` : " [done]"}`,
      );
    }

    const enrichedPrompt =
      depNotes.length > 0
        ? `${need.description}\n\nCompleted prerequisite needs:\n${depNotes.join("\n")}`
        : need.description;

    const existingRunId = need.runIds[0];
    const runId = existingRunId ?? `need-run-${need.needId.toLowerCase()}-${Date.now().toString(36)}`;
    if (existingRunId && this.store.getTaskRun(existingRunId)) {
      this.store.updateTaskRun(
        existingRunId,
        {
          lane: "developing",
          verdict: null,
          finishedAt: null,
          summary: options.autoTriggered
            ? `前置需求已全部完成，自动启动 #${need.cardKey} → @${role.roleId}…`
            : `已手动启动 #${need.cardKey} → @${role.roleId}…`,
        },
        {
          at: Date.now(),
          actor: options.autoTriggered ? "need-dag" : "人工",
          summary: options.autoTriggered ? "前置依赖已满足，自动解锁启动" : "手动启动需求",
        },
      );
    } else {
      const eff = this.resolveRoleExecution(role);
      this.store.createTaskRun({
        runId,
        needCode: need.cardKey,
        conversationId: need.conversationId,
        title: need.title,
        prompt: need.description,
        roleId: role.roleId,
        lane: "developing",
        maxHops: this.config.maxHops,
        modelLabel: eff.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: explicitProject?.id ?? need.projectId,
        projectName: explicitProject?.name ?? need.projectName,
        projectPath: explicitProject?.path ?? need.projectPath,
        summary: options.autoTriggered
          ? `前置需求已全部完成，自动启动 #${need.cardKey} → @${role.roleId}…`
          : `已启动 #${need.cardKey} → @${role.roleId}…`,
      });
      this.store.updateNeed(need.needId, { runIds: [...new Set([...need.runIds, runId])] });
    }

    if (options.autoTriggered) {
      const depList = need.afterNeedIds.map((id) => `\`#${id}\``).join(" + ");
      await this.emit(
        role.roleId,
        need.conversationId,
        `🔗 前置需求 ${depList} 已全部完成，自动解锁并启动 \`#${need.cardKey}\`（${need.title}）→ \`@${role.roleId}\`…`,
        null,
        `need-auto-start:${need.needId}:${Date.now()}`,
        { runId },
      );
    }

    const syntheticEvent: BotInboundEvent = {
      schemaVersion: 1,
      eventId: `need-${need.needId.toLowerCase()}-${Date.now().toString(36)}`,
      type: "message",
      botId: role.roleId,
      conversationId: need.conversationId,
      messageId: `need-msg-${need.needId.toLowerCase()}`,
      senderId: "need-scheduler",
      senderIsOwner: true,
      text: enrichedPrompt,
      ts: Date.now(),
    };

    const ledTeam = this.rosterStore.findTeamByLeader(role.roleId);
    if (role.isBuiltinGuide || ledTeam) {
      await this.runLeaderOrGuideFlow(syntheticEvent, role, ledTeam, enrichedPrompt, runId, explicitProject);
    } else {
      await this.runSingleRoleFlow(syntheticEvent, role, enrichedPrompt, runId, explicitProject, team);
    }
  }

  private async handleNeedCommand(
    event: BotInboundEvent,
    replyBot: string,
    args: string[],
  ): Promise<void> {
    return handleTeamNeedCommand(this, event, replyBot, args);
  }

  private recordPostTaskReflection(params: {
    botId: string;
    teamId?: string | null;
    projectId?: string | null;
    ticketId?: string | null;
    runId?: string | null;
    title: string;
    summary: string;
    outcome: string;
    rawText?: string;
  }): void {
    this.memoryStore.appendJournal({
      botId: params.botId,
      teamId: params.teamId ?? null,
      projectId: params.projectId ?? null,
      ticketId: params.ticketId ?? null,
      runId: params.runId ?? null,
      title: params.title,
      summary: params.summary,
      outcome: params.outcome,
    });

    if (params.rawText) {
      const hints = extractInlineMemoryHints(params.rawText);
      for (const h of hints) {
        const scopeKey =
          h.scope === "bot"
            ? params.botId
            : h.scope === "team"
              ? params.teamId?.trim() || "global"
              : params.projectId?.trim() || "";
        if (!scopeKey) continue;
        this.memoryStore.addNote(h.scope, scopeKey, {
          text: h.text,
          kind: h.kind,
          until: h.until,
          source: "reflection",
        });
      }
    }
  }

  private async handleMemoryCommand(
    event: BotInboundEvent,
    replyBot: string,
    args: string[],
  ): Promise<void> {
    return handleTeamMemoryCommand(this, event, replyBot, args);
  }

  private async composeRolePromptAsync(role: RoleProfile, body: string, target?: ResolvedProjectTarget): Promise<string> {
    const team =
      this.rosterStore.findTeamByLeader(role.roleId) ??
      this.rosterStore.findTeamsContainingRole(role.roleId)[0] ??
      null;
    const memoryBlock = this.memoryStore.buildPromptMemorySection({
      botId: role.roleId,
      teamId: team?.teamId ?? null,
      teamName: team?.name ?? null,
      projectId: target?.id ?? null,
      projectName: target?.name ?? null,
    });
    const effectiveBody = memoryBlock ? `${memoryBlock}\n\n${body}` : body;
    const base = role.basePrompt.trim() || this.promptStore.getDefaultRolePrompt(role.skill);
    const composed = await this.promptStore.composePromptAsync({
      roleId: role.roleId,
      skillRelPath: role.skill,
      projectPath: target?.path ?? null,
      projectInstructions: target?.instructions ?? null,
      autoReadAgentsMdOverride: target?.autoReadAgentsMd,
      body: effectiveBody,
    });
    if (base && !composed.includes(base)) {
      return `${base}\n\n${composed}`;
    }
    return composed;
  }

  private composeRolePrompt(role: RoleProfile, body: string, target?: ResolvedProjectTarget): string {
    const team =
      this.rosterStore.findTeamByLeader(role.roleId) ??
      this.rosterStore.findTeamsContainingRole(role.roleId)[0] ??
      null;
    const memoryBlock = this.memoryStore.buildPromptMemorySection({
      botId: role.roleId,
      teamId: team?.teamId ?? null,
      teamName: team?.name ?? null,
      projectId: target?.id ?? null,
      projectName: target?.name ?? null,
    });
    const effectiveBody = memoryBlock ? `${memoryBlock}\n\n${body}` : body;
    const base = role.basePrompt.trim() || this.promptStore.getDefaultRolePrompt(role.skill);
    // Sync role's effective prompt & skills into promptStore composition so AGENTS.md / CLAUDE.md
    // auto-reading and custom skill injection stay 100% unified.
    const composed = this.promptStore.composePrompt({
      roleId: role.roleId,
      skillRelPath: role.skill,
      projectPath: target?.path ?? null,
      projectInstructions: target?.instructions ?? null,
      autoReadAgentsMdOverride: target?.autoReadAgentsMd,
      body: effectiveBody,
    });
    if (base && !composed.includes(base)) {
      return `${base}\n\n${composed}`;
    }
    return composed;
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
    if (next.length === 0) this.activeJobs.delete(ref.conversationId);
    else this.activeJobs.set(ref.conversationId, next);
  }
}
