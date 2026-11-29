// SPDX-License-Identifier: GPL-3.0-only

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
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

function summarizeTitle(raw: string): string {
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

function registerProjectInT3BestEffort(projectPath: string, title?: string): void {
  const candidates = [
    process.env.T3_CLI_BIN,
    join(homedir(), ".local", "bin", "t3"),
    "/usr/local/bin/t3",
    "/opt/homebrew/bin/t3",
    "t3",
  ].filter((v): v is string => Boolean(v && v.trim()));
  const bin = candidates.find((p) => p === "t3" || existsSync(p));
  if (!bin) return;
  const args = ["project", "add", projectPath];
  if (title && title.trim()) args.push("--title", title.trim());
  try {
    execFileSync(bin, args, { timeout: 6000, stdio: "ignore" });
  } catch {
    // Non-fatal
  }
}

function execGitSafeAsync(cwd: string, args: string[], timeoutMs = 4000): Promise<string | null> {
  return new Promise((resolveGit) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveGit(val);
    };
    const child = execFile(
      "git",
      ["-C", cwd, ...args],
      { encoding: "utf8", maxBuffer: 512 * 1024, timeout: timeoutMs },
      (err, stdout) => {
        if (err) finish(null);
        else finish(typeof stdout === "string" ? stdout.trim() : null);
      },
    );
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(null);
    }, timeoutMs + 250);
  });
}

export async function computeGitDiffSummaryAsync(
  repoPath: string,
  baseBranch: string,
  branch: string,
  worktreePath?: string | null,
): Promise<string | null> {
  const roots = [worktreePath, repoPath].filter((p): p is string => Boolean(p && p.trim()));
  for (const root of roots) {
    let stat = await execGitSafeAsync(root, ["diff", "--stat", `${baseBranch}...${branch}`]);
    let patch = await execGitSafeAsync(root, ["diff", `${baseBranch}...${branch}`]);
    if (!stat && !patch && worktreePath && root === worktreePath) {
      stat = await execGitSafeAsync(root, ["diff", "--stat"]);
      patch = await execGitSafeAsync(root, ["diff"]);
    }
    if (stat || patch) {
      const combined = stat ? `${stat}\n\n${patch ?? ""}`.trim() : (patch ?? "");
      return combined.length > MAX_DIFF_PREVIEW_CHARS
        ? `${combined.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n…（diff 已截断）`
        : combined;
    }
  }
  return null;
}

export function computeGitDiffSummary(
  repoPath: string,
  baseBranch: string,
  branch: string,
  worktreePath?: string | null,
): string | null {
  try {
    let stat = execFileSync("git", ["-C", repoPath, "diff", "--stat", `${baseBranch}...${branch}`], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    let patch = execFileSync("git", ["-C", repoPath, "diff", `${baseBranch}...${branch}`], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (!stat && !patch && worktreePath && existsSync(worktreePath)) {
      stat = execFileSync("git", ["-C", worktreePath, "diff", "--stat"], {
        encoding: "utf8",
        timeout: 5000,
      }).trim();
      patch = execFileSync("git", ["-C", worktreePath, "diff"], {
        encoding: "utf8",
        timeout: 5000,
      }).trim();
    }
    if (!stat && !patch) return null;
    const combined = stat ? `${stat}\n\n${patch}` : patch;
    return combined.length > MAX_DIFF_PREVIEW_CHARS
      ? `${combined.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n…（diff 已截断）`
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
  try {
    const dirty = execFileSync("git", ["-C", repoPath, "status", "--porcelain"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (dirty) {
      return { ok: false, detail: `主仓库工作区有未提交改动，请先清理后再合并：\n${dirty.slice(0, 200)}` };
    }
    const currentBranch = execFileSync("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (currentBranch !== baseBranch) {
      execFileSync("git", ["-C", repoPath, "checkout", baseBranch], { encoding: "utf8", timeout: 5000 });
    }
    execFileSync("git", ["-C", repoPath, "merge", "--no-edit", branch], { encoding: "utf8", timeout: 10000 });
    const headShort = execFileSync("git", ["-C", repoPath, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    return { ok: true, detail: `已成功将 \`${branch}\` 合并到 \`${baseBranch}\`（HEAD=${headShort}）` };
  } catch (err) {
    try {
      execFileSync("git", ["-C", repoPath, "merge", "--abort"], { timeout: 3000, stdio: "ignore" });
    } catch {
      // ignore
    }
    return { ok: false, detail: `合并失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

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
    const actionId = typeof payload.actionId === "string" ? payload.actionId.trim() : "";
    const data = payload.dataModel && typeof payload.dataModel === "object" ? payload.dataModel : {};
    const surfacePage =
      payload.surfaceId === "team-bot-projects"
        ? "projects"
        : payload.surfaceId === "team-bot-studio" || payload.surfaceId === "team-bot-settings" || payload.surfaceId === "team-bot-prompts"
          ? "studio"
          : "board";

    // --- Single-Focus View Navigation & Instant Create / Template Library ---
    if (actionId === "open_studio_home") {
      this.studioView = "home";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "open_create_role") {
      this.studioView = "create";
      this.createKind = "role";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "open_create_team") {
      this.studioView = "create";
      this.createKind = "team";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "open_templates") {
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId.startsWith("open_edit_role:")) {
      this.studioSelectedRoleId = actionId.slice("open_edit_role:".length).trim() || GUIDE_BOT_ID;
      this.studioView = "edit_role";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface("studio") };
    }
    if (actionId.startsWith("open_edit_team:")) {
      this.studioSelectedTeamId = actionId.slice("open_edit_team:".length).trim();
      this.studioView = "edit_team";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface("studio") };
    }
    if (actionId.startsWith("set_template_category:")) {
      const cat = actionId.slice("set_template_category:".length).trim() as "all" | TemplateCategory;
      this.templateCategory = TEMPLATE_CATEGORIES.some((c) => c.id === cat) ? cat : "all";
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "search_templates") {
      this.templateSearch = String(data.tplSearch ?? "").trim();
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId.startsWith("select_template:")) {
      this.selectedTemplateId = actionId.slice("select_template:".length).trim();
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId === "quick_create_instant") {
      const kind = data.createKind === "team" ? "team" : data.createKind === "role" ? "role" : this.createKind;
      const customName = String(data.quickName ?? "").trim();
      const brief = String(data.quickBrief ?? "").trim();
      if (!customName && !brief) {
        this.lastUiNotice = "请先填写名称或用一句话描述它负责做什么";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const chosenAvatar = normalizeAvatar(data.quickAvatar, kind === "team" ? 6 : 24);
      const customImgPath = typeof data.quickAvatarImage === "string" ? data.quickAvatarImage.trim() : "";
      const customImgDataUrl = typeof data.quickAvatarDataUrl === "string" ? data.quickAvatarDataUrl.trim() : "";
      const applyUploadedAvatar = async (roleId: string) => {
        if (customImgDataUrl.startsWith("data:image/")) {
          const comma = customImgDataUrl.indexOf(",");
          if (comma > 0) {
            try {
              const bytes = Buffer.from(customImgDataUrl.slice(comma + 1), "base64");
              if (bytes.length > 0 && bytes.length <= MAX_AVATAR_BYTES) {
                await this.uploadRoleAvatarBytes(roleId, bytes);
                return;
              }
            } catch {
              // Keep cartoon avatar on invalid upload
            }
          }
        }
        if (customImgPath) {
          try {
            this.rosterStore.saveRoleAvatarFromPath(roleId, customImgPath);
          } catch {
            // Keep cartoon avatar on invalid image path
          }
        }
      };
      const chosenModel = this.decodeUnifiedModelKey(String(data.quickModelKey ?? ""));
      const extraPrompt = String(data.quickPrompt ?? "").trim();
      const existingIds = new Set(this.rosterStore.listAllRoles(true).map((r) => r.roleId));

      if (kind === "team") {
        const draft = buildHeuristicTeamDraft(brief || customName, existingIds);
        if (customName) draft.name = customName;
        draft.avatar = chosenAvatar;
        draft.leader.avatar = chosenAvatar;
        if (extraPrompt) {
          draft.leader.basePrompt = `${draft.leader.basePrompt}\n\n${extraPrompt}`.trim();
        }
        const applied = this.rosterStore.applyTeamDraft(draft);
        if (chosenModel.runner || chosenModel.provider || chosenModel.model) {
          for (const createdRole of applied.createdRoles) {
            this.rosterStore.upsertRole({
              roleId: createdRole.roleId,
              runner: chosenModel.runner,
              provider: chosenModel.provider,
              model: chosenModel.model,
            });
          }
        }
        await applyUploadedAvatar(applied.team.leaderRoleId);
        this.studioSelectedTeamId = applied.team.teamId;
        this.studioSelectedRoleId = applied.team.leaderRoleId;
        this.studioView = "home";
        await this.syncBotsToHost();

        let groupNote = "";
        if (data.quickAutoGroup !== false && this.sender.createGroupWithBots) {
          try {
            const botIds = [applied.team.leaderRoleId, ...applied.team.memberRoleIds];
            const grp = await this.sender.createGroupWithBots(
              applied.team.name,
              applied.team.description || `由 @${applied.team.leaderRoleId} 闭环自治管理的专属群`,
              botIds,
            );
            if (grp) {
              await this.refreshRunnerCatalog(true);
              groupNote = `，并已建好专属群「${grp.name}」`;
            }
          } catch {
            // Non-fatal
          }
        }
        const mentions = applied.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
        this.lastUiNotice = `团队「${applied.team.name}」已上线（${mentions}）${groupNote}`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }

      const targetTeamId = typeof data.quickTargetTeamId === "string" && data.quickTargetTeamId.trim() ? data.quickTargetTeamId.trim() : null;
      const draft = buildHeuristicRoleDraft(brief || customName, existingIds, targetTeamId);
      const forcedRoleId = sanitizeRoleId(String(data.quickRoleId ?? ""));
      const finalRoleId = forcedRoleId && !existingIds.has(forcedRoleId) ? forcedRoleId : draft.roleId;
      const saved = this.rosterStore.upsertRole({
        roleId: finalRoleId,
        displayName: customName || draft.displayName,
        title: draft.title,
        description: brief || draft.description,
        avatar: chosenAvatar,
        isolation:
          data.quickIsolation === "worktree" || data.quickWorktree === true
            ? "worktree"
            : data.quickIsolation === "shared"
              ? "shared"
              : draft.isolation,
        reviewGate:
          typeof data.quickReviewGate === "boolean" ? data.quickReviewGate : Boolean(draft.reviewGate),
        runner: chosenModel.runner,
        provider: chosenModel.provider,
        model: chosenModel.model,
        basePrompt: extraPrompt || draft.basePrompt,
        enabledSkills: draft.enabledSkills,
      });
      await applyUploadedAvatar(saved.roleId);
      if (targetTeamId) {
        const targetTeam = this.rosterStore.getTeam(targetTeamId);
        if (targetTeam && targetTeam.leaderRoleId !== saved.roleId && !targetTeam.memberRoleIds.includes(saved.roleId)) {
          this.rosterStore.upsertTeam({
            ...targetTeam,
            memberRoleIds: [...targetTeam.memberRoleIds, saved.roleId],
            pipelineOrder: [...targetTeam.pipelineOrder, saved.roleId],
          });
        }
      }
      this.studioSelectedRoleId = saved.roleId;
      this.studioView = "home";
      await this.syncBotsToHost();
      this.lastUiNotice = `已创建并上线 @${saved.roleId}（${saved.displayName}），现在可以在任意聊天中 @ 它`;
      return { ok: true, notice: this.lastUiNotice, createdRoleId: saved.roleId, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId.startsWith("apply_role_template:")) {
      const tplId = actionId.slice("apply_role_template:".length).trim();
      try {
        const created = this.rosterStore.applyRoleTemplate(tplId);
        const chosenModel = this.decodeUnifiedModelKey(String(data.quickModelKey ?? ""));
        if (chosenModel.runner || chosenModel.provider || chosenModel.model) {
          this.rosterStore.upsertRole({
            roleId: created.roleId,
            runner: chosenModel.runner,
            provider: chosenModel.provider,
            model: chosenModel.model,
          });
        }
        this.studioSelectedRoleId = created.roleId;
        this.studioView = "home";
        await this.syncBotsToHost();
        this.lastUiNotice = `已启用角色 @${created.roleId}（${created.displayName}），现在可以在聊天中直接 @ 它`;
        return { ok: true, notice: this.lastUiNotice, createdRoleId: created.roleId, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    // --- Templates & Zero-role onboarding ---
    if (actionId.startsWith("apply_template:")) {
      const tplId = actionId.slice("apply_template:".length).trim();
      try {
        const applied = this.rosterStore.applyTemplate(tplId);
        this.studioSelectedTeamId = applied.team.teamId;
        this.studioSelectedRoleId = applied.team.leaderRoleId;
        this.studioView = "home";
        await this.syncBotsToHost();
        const mentions = applied.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
        this.lastUiNotice = `已启用「${applied.team.name}」（${mentions} 已同步上线）`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId === "reset_to_zero_roles") {
      this.rosterStore.resetToZeroRoleMode();
      this.boardTeamFilter = "";
      this.studioSelectedTeamId = "";
      this.studioSelectedRoleId = GUIDE_BOT_ID;
      await this.syncBotsToHost();
      this.lastUiNotice = "已清空自定义角色并回到零角色引导态（保留 @guide）";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    // --- AI Smart Role / Team Generation ---
    if (actionId.startsWith("ai_starter_team:")) {
      const presetId = actionId.slice("ai_starter_team:".length).trim();
      const preset = STARTER_TEAM_BRIEFS.find((p) => p.id === presetId);
      if (!preset) {
        this.lastUiNotice = `未知示例模板：${presetId}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const proposal = await this.aiGenerateTeamDraft(preset.brief);
      this.lastUiNotice = `已根据「${preset.label}」生成草案：${proposal.summary}，请点击「确认组建团队并上线」生效`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId === "ai_generate_role" || actionId === "ai_generate_team") {
      const brief = String(data.aiBrief ?? data.aiTeamBrief ?? "").trim();
      if (!brief) {
        this.lastUiNotice = "请先用一句话描述你想生成的角色或团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const targetTeamId = typeof data.aiTargetTeamId === "string" && data.aiTargetTeamId.trim() ? data.aiTargetTeamId.trim() : null;
      const proposal =
        actionId === "ai_generate_team"
          ? await this.aiGenerateTeamDraft(brief)
          : await this.aiGenerateRoleDraft(brief, targetTeamId);
      this.lastUiNotice = `已生成草案：${proposal.summary}，请点击「确认创建并上线」生效`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId.startsWith("confirm_proposal:")) {
      const proposalId = actionId.slice("confirm_proposal:".length).trim();
      try {
        const confirmed = this.rosterStore.confirmProposal(proposalId);
        if (confirmed.team) this.studioSelectedTeamId = confirmed.team.teamId;
        if (confirmed.createdRoles[0]) this.studioSelectedRoleId = confirmed.createdRoles[0].roleId;
        await this.syncBotsToHost();
        const mentions = confirmed.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
        this.lastUiNotice = confirmed.team
          ? `团队「${confirmed.team.name}」已正式上线！现在可以在聊天里直接 ${mentions}`
          : `角色 ${mentions} 已正式上线！现在可以在聊天里直接 ${mentions}`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId.startsWith("dismiss_proposal:")) {
      const proposalId = actionId.slice("dismiss_proposal:".length).trim();
      const ok = this.rosterStore.dismissProposal(proposalId);
      this.lastUiNotice = ok ? "已放弃该草案" : "草案已处理或不存在";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    // --- Studio Role & Team Management ---
    if (actionId.startsWith("select_studio_role:")) {
      this.studioSelectedRoleId = actionId.slice("select_studio_role:".length).trim();
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换角色", a2ui: this.getUiSurface("studio") };
    }

    if (actionId.startsWith("select_studio_team:")) {
      this.studioSelectedTeamId = actionId.slice("select_studio_team:".length).trim();
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换团队", a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "create_manual_role") {
      const roleId = sanitizeRoleId(String(data.newRoleId ?? ""));
      const displayName = String(data.newRoleName ?? "").trim();
      if (!roleId || !displayName) {
        this.lastUiNotice = "请填写合法的英文角色 ID 与显示名称";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const created = this.rosterStore.upsertRole({
        roleId,
        displayName,
        title: String(data.newRoleTitle ?? "").trim() || displayName,
        description: String(data.newRoleDesc ?? "").trim() || `${displayName} 专项角色`,
        avatar: normalizeAvatar(data.newRoleAvatar, 24),
        isolation: data.newRoleWorktree === true ? "worktree" : "none",
        basePrompt: `你是 ${displayName}（@${roleId}）。请结合上下文给出高质量执行结果。`,
        enabledSkills: data.newRoleWorktree === true
          ? ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"]
          : ["cn-concise", "no-blocking-ask"],
      });
      this.studioSelectedRoleId = created.roleId;
      await this.syncBotsToHost();
      this.lastUiNotice = `角色 @${created.roleId}（${created.displayName}）已创建并同步上线`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId.startsWith("save_role_profile:")) {
      const roleId = actionId.slice("save_role_profile:".length).trim();
      const existing = this.rosterStore.getRole(roleId);
      if (!existing) {
        this.lastUiNotice = `角色不存在：${roleId}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const agentKey = typeof data.roleAgentKey === "string" ? data.roleAgentKey.trim() : "";
      let nextRunner = existing.runner;
      let nextProvider = existing.provider;
      let nextModel = existing.model;
      if (typeof data.roleUnifiedModel === "string") {
        const decoded = this.decodeUnifiedModelKey(data.roleUnifiedModel);
        nextRunner = decoded.runner;
        nextProvider = decoded.provider;
        nextModel = decoded.model;
      } else if (typeof data.roleAgentKey === "string") {
        if (!agentKey) {
          nextRunner = "";
          nextProvider = undefined;
        } else if (agentKey.includes("::")) {
          const [srv, prov] = agentKey.split("::", 2);
          nextRunner = srv.trim();
          nextProvider = prov.trim() || undefined;
        } else {
          nextRunner = agentKey;
          nextProvider = undefined;
        }
      }
      if (typeof data.roleModelKey === "string") {
        const mk = data.roleModelKey.trim();
        if (!mk) {
          nextModel = undefined;
        } else if (mk.includes("::")) {
          const [prov, mod] = mk.split("::", 2);
          nextProvider = prov.trim() || nextProvider;
          nextModel = mod.trim() || undefined;
        } else {
          nextModel = mk;
        }
      }

      const allSkills = this.promptStore.listAllSkills();
      let enabledSkills = existing.enabledSkills;
      if (Array.isArray(data.enabledSkills)) {
        enabledSkills = (data.enabledSkills as unknown[]).filter((s): s is string => typeof s === "string");
      } else if (allSkills.some((sk) => typeof data[`sk_${sk.id}`] === "boolean")) {
        enabledSkills = allSkills.filter((sk) => data[`sk_${sk.id}`] === true).map((sk) => sk.id);
      }

      try {
        const nextIsolation: "none" | "worktree" =
          typeof data.roleIsolation === "boolean"
            ? data.roleIsolation
              ? "worktree"
              : "none"
            : typeof data.roleIsolation === "string"
              ? data.roleIsolation.trim().toLowerCase() === "worktree"
                ? "worktree"
                : "none"
              : existing.isolation;
        this.rosterStore.upsertRole({
          roleId: existing.roleId,
          displayName: typeof data.roleDisplayName === "string" && data.roleDisplayName.trim() ? data.roleDisplayName.trim() : existing.displayName,
          title: typeof data.roleTitle === "string" ? data.roleTitle.trim() : existing.title,
          description: typeof data.roleDesc === "string" ? data.roleDesc.trim() : existing.description,
          avatar: normalizeAvatar(data.roleAvatar, existing.avatar),
          ...(data.clearAvatarImage === true ? { avatarFilePath: null } : {}),
          isolation: nextIsolation,
          reviewGate: typeof data.roleReviewGate === "boolean" ? data.roleReviewGate : existing.reviewGate,
          runner: nextRunner,
          provider: nextProvider,
          model: nextModel,
          basePrompt: typeof data.rolePrompt === "string" ? data.rolePrompt.trim() : existing.basePrompt,
          enabledSkills,
        });
        if (data.clearAvatarImage !== true && typeof data.roleAvatarImage === "string") {
          const imgPath = data.roleAvatarImage.trim();
          if (imgPath !== (existing.avatarFilePath ?? "")) {
            this.rosterStore.saveRoleAvatarFromPath(existing.roleId, imgPath);
          }
        }
        await this.syncBotsToHost();
        this.studioView = "home";
        const savedDisplay = this.rosterStore.getRole(existing.roleId)?.displayName || existing.displayName;
        this.lastUiNotice = `已保存「${savedDisplay}」档案并同步头像与 Bot 目录`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
    }

    if (actionId.startsWith("delete_role:")) {
      const roleId = actionId.slice("delete_role:".length).trim();
      const ok = this.rosterStore.deleteRole(roleId);
      if (ok) {
        this.studioSelectedRoleId = this.rosterStore.listCustomRoles()[0]?.roleId ?? GUIDE_BOT_ID;
        this.studioView = "home";
        await this.syncBotsToHost();
      }
      this.lastUiNotice = ok ? `已删除角色 @${roleId} 并同步下线` : "无法删除该角色";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "create_team") {
      const name = String(data.newTeamName ?? "").trim();
      const leaderId = sanitizeRoleId(String(data.newTeamLeaderId ?? ""));
      const members = String(data.newTeamMembersCsv ?? "")
        .split(/[,，\s]+/)
        .map((s) => sanitizeRoleId(s))
        .filter(Boolean);
      if (!name || !leaderId) {
        this.lastUiNotice = "请填写团队名称并选择 Leader";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      try {
        const team = this.rosterStore.upsertTeam({
          name,
          description: String(data.newTeamDesc ?? "").trim(),
          leaderRoleId: leaderId,
          memberRoleIds: members,
          workflowMode: data.newTeamWorkflow === "pipeline" ? "pipeline" : "leader_auto",
        });
        this.studioSelectedTeamId = team.teamId;
        await this.syncBotsToHost();
        this.lastUiNotice = `已组建团队「${team.name}」（Leader: @${team.leaderRoleId}）`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
    }

    if (actionId.startsWith("save_team:")) {
      const teamId = actionId.slice("save_team:".length).trim();
      const existing = this.rosterStore.getTeam(teamId);
      if (!existing) {
        this.lastUiNotice = "未找到该团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const members = Array.isArray(data.editTeamMemberIds)
        ? (data.editTeamMemberIds as unknown[])
            .map((s) => (typeof s === "string" ? sanitizeRoleId(s) : ""))
            .filter(Boolean)
        : String(data.editTeamMembersCsv ?? existing.memberRoleIds.join(","))
            .split(/[,，\s]+/)
            .map((s) => sanitizeRoleId(s))
            .filter(Boolean);
      const parsedSteps = Number(data.editTeamMaxSteps);
      const parsedRework = Number(data.editTeamMaxRework);
      try {
        const updated = this.rosterStore.upsertTeam({
          teamId,
          name: String(data.editTeamName ?? existing.name).trim() || existing.name,
          description: String(data.editTeamDesc ?? existing.description).trim(),
          avatar: normalizeAvatar(data.editTeamAvatar, existing.avatar),
          leaderRoleId: sanitizeRoleId(String(data.editTeamLeaderId ?? existing.leaderRoleId)) || existing.leaderRoleId,
          memberRoleIds: members,
          workflowMode: data.editTeamWorkflow === "pipeline" ? "pipeline" : existing.workflowMode,
          maxSteps: Number.isFinite(parsedSteps) && parsedSteps >= 2 ? parsedSteps : existing.maxSteps,
          maxRework: Number.isFinite(parsedRework) && parsedRework >= 0 ? parsedRework : existing.maxRework,
        });
        await this.syncBotsToHost();
        this.lastUiNotice = `已更新团队「${updated.name}」（自治上限 ${updated.maxSteps} 步 · 返工上限 ${updated.maxRework} 轮）`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
    }

    if (actionId.startsWith("create_team_group:")) {
      const teamId = actionId.slice("create_team_group:".length).trim();
      const team = this.rosterStore.getTeam(teamId);
      if (!team) {
        this.lastUiNotice = "未找到该团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      if (!this.sender.createGroupWithBots) {
        this.lastUiNotice = "当前宿主未启用一键建群桥接";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      try {
        await this.syncBotsToHost();
        const botIds = Array.from(new Set([team.leaderRoleId, ...team.memberRoleIds]));
        const created = await this.sender.createGroupWithBots(
          team.name,
          team.description || `由 @${team.leaderRoleId} 统筹协作的团队专属群`,
          botIds,
        );
        if (!created) {
          this.lastUiNotice = "创建团队专属群失败";
          return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
        }
        await this.refreshRunnerCatalog(true);
        this.lastUiNotice = `已创建专属群「${created.name}」，并拉入整队 ${botIds.map((id) => `@${id}`).join(" / ")}！请到左侧「会话」中直接开聊。`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = `建群失败：${err instanceof Error ? err.message : String(err)}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId.startsWith("seat_team_in_group:")) {
      const teamId = actionId.slice("seat_team_in_group:".length).trim();
      const team = this.rosterStore.getTeam(teamId);
      const groupId = String(data.editTeamTargetGroupId ?? data.targetGroupId ?? "").trim();
      if (!team) {
        this.lastUiNotice = "未找到该团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      if (!groupId) {
        this.lastUiNotice = "请先选择一个目标群聊";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      if (!this.sender.seatBotsInGroup) {
        this.lastUiNotice = "当前宿主未启用一键入群桥接";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      try {
        await this.syncBotsToHost();
        const botIds = Array.from(new Set([team.leaderRoleId, ...team.memberRoleIds]));
        await this.sender.seatBotsInGroup(groupId, botIds, "add");
        await this.refreshRunnerCatalog(true);
        const grpName = this.hostGroupsCache.find((g) => g.groupId === groupId)?.name ?? groupId;
        this.lastUiNotice = `已将「${team.name}」整队（${botIds.map((id) => `@${id}`).join(" / ")}）拉入群聊「${grpName}」`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = `拉群失败：${err instanceof Error ? err.message : String(err)}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId.startsWith("delete_team:")) {
      const teamId = actionId.slice("delete_team:".length).trim();
      const ok = this.rosterStore.deleteTeam(teamId);
      if (this.boardTeamFilter === teamId) this.boardTeamFilter = "";
      this.studioSelectedTeamId = this.rosterStore.listTeams()[0]?.teamId ?? "";
      this.lastUiNotice = ok ? "已解散该团队（成员角色已保留）" : "未找到对应团队";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "update_runtime_settings") {
      const rawMinutes = Number(data.turnTimeoutMinutes);
      const rawMs = Number(data.turnTimeoutMs);
      let nextMs: number | null = null;
      if (Number.isFinite(rawMinutes) && rawMinutes >= 1 && rawMinutes <= 120) {
        nextMs = Math.round(rawMinutes) * 60_000;
      } else if (Number.isFinite(rawMs) && rawMs >= 60_000 && rawMs <= 7_200_000) {
        nextMs = Math.round(rawMs);
      }
      if (nextMs === null) {
        this.lastUiNotice = "单轮超时范围需在 1 ~ 120 分钟之间";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      this.config.turnTimeoutMs = nextMs;
      this.store.setRuntimeSetting("turnTimeoutMs", String(nextMs));
      const mins = Math.round(nextMs / 60_000);
      this.lastUiNotice = `单轮执行超时已更新为 ${mins} 分钟`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    // --- Legacy save_settings / save_prompts / custom skills compatibility ---
    if (actionId === "save_settings") {
      const rawMaxHops = Number(data.maxHops);
      if (Number.isInteger(rawMaxHops) && rawMaxHops >= 1 && rawMaxHops <= 12) {
        this.config.maxHops = rawMaxHops;
      }
      const rawTimeoutMin = Number(data.turnTimeoutMinutes);
      const rawTimeoutMs = Number(data.turnTimeoutMs);
      if (Number.isFinite(rawTimeoutMin) && rawTimeoutMin >= 1 && rawTimeoutMin <= 120) {
        this.config.turnTimeoutMs = Math.round(rawTimeoutMin) * 60_000;
        this.store.setRuntimeSetting("turnTimeoutMs", String(this.config.turnTimeoutMs));
      } else if (Number.isFinite(rawTimeoutMs) && rawTimeoutMs >= 60_000 && rawTimeoutMs <= 7_200_000) {
        this.config.turnTimeoutMs = Math.round(rawTimeoutMs);
        this.store.setRuntimeSetting("turnTimeoutMs", String(this.config.turnTimeoutMs));
      }
      for (const role of this.rosterStore.listCustomRoles()) {
        const nextAgent = data[`role_${role.roleId}_agent`];
        const nextRunner = data[`role_${role.roleId}_runner`];
        const nextProvider = data[`role_${role.roleId}_provider`];
        const nextModel = data[`role_${role.roleId}_model`];
        const nextIso = data[`role_${role.roleId}_isolation`];
        let runner = role.runner;
        let provider = role.provider;
        let model = role.model;
        let isolation = role.isolation;
        if (typeof nextAgent === "string") {
          const clean = nextAgent.trim();
          if (!clean) {
            runner = "";
            provider = undefined;
          } else if (clean.includes("::")) {
            const [s, p] = clean.split("::", 2);
            runner = s.trim();
            provider = p.trim() || undefined;
          } else {
            runner = clean;
            provider = undefined;
          }
        } else {
          if (typeof nextRunner === "string") runner = nextRunner.trim();
          if (typeof nextProvider === "string") provider = nextProvider.trim() || undefined;
        }
        if (typeof nextModel === "string") {
          const clean = nextModel.trim();
          if (!clean) model = undefined;
          else if (clean.includes("::")) {
            const [p, m] = clean.split("::", 2);
            provider = p.trim() || provider;
            model = m.trim() || undefined;
          } else model = clean;
        }
        if (nextIso === "none" || nextIso === "worktree") isolation = nextIso;
        this.rosterStore.upsertRole({ roleId: role.roleId, runner, provider, model, isolation });
        if (this.config.roles[role.roleId]) {
          this.config.roles[role.roleId].runner = runner;
          this.config.roles[role.roleId].provider = provider;
          this.config.roles[role.roleId].model = model;
          this.config.roles[role.roleId].isolation = isolation;
        }
      }
      if (this.rolesFilePath) {
        writeFileSync(this.rolesFilePath, JSON.stringify(this.config, null, 2) + "\n", "utf8");
      }
      this.lastUiNotice = "配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "save_prompts") {
      if (typeof data.autoReadRepoAgentsMd === "boolean") {
        this.promptStore.setAutoReadRepoAgentsMd(data.autoReadRepoAgentsMd);
      }
      const allSkills = this.promptStore.listAllSkills();
      for (const role of this.rosterStore.listAllRoles(true)) {
        const rawPrompt = data[`prompt_${role.roleId}`];
        let nextPrompt = role.basePrompt;
        if (typeof rawPrompt === "string") {
          nextPrompt = rawPrompt.trim();
          const def = this.promptStore.getDefaultRolePrompt(role.skill);
          this.promptStore.updateRolePrompt(role.roleId, rawPrompt, def);
        }
        let nextSkills = role.enabledSkills;
        if (Array.isArray(data[`skills_${role.roleId}`])) {
          nextSkills = (data[`skills_${role.roleId}`] as unknown[]).filter((x): x is string => typeof x === "string");
          this.promptStore.setRoleSkills(role.roleId, nextSkills);
        } else if (allSkills.some((s) => typeof data[`skill_${role.roleId}_${s.id}`] === "boolean")) {
          nextSkills = allSkills.filter((s) => data[`skill_${role.roleId}_${s.id}`] === true).map((s) => s.id);
          this.promptStore.setRoleSkills(role.roleId, nextSkills);
        }
        this.rosterStore.upsertRole({ roleId: role.roleId, basePrompt: nextPrompt, enabledSkills: nextSkills });
      }
      this.lastUiNotice = "角色 Prompt 与 Skill 配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "add_custom_skill") {
      const name = String(data.new_skill_name ?? data.newSkillName ?? "").trim();
      const content = String(data.new_skill_content ?? data.newSkillContent ?? "").trim();
      const attachRole = String(data.new_skill_role ?? "").trim();
      if (!name || !content) {
        this.lastUiNotice = "请填写自定义 Skill 名称与内容";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const created = this.promptStore.addCustomSkill(name, content, attachRole || undefined);
      if (attachRole) {
        const targetRole = this.rosterStore.getRole(attachRole);
        if (targetRole) {
          this.rosterStore.upsertRole({
            roleId: targetRole.roleId,
            enabledSkills: Array.from(new Set([...targetRole.enabledSkills, created.id])),
          });
        }
      }
      this.lastUiNotice = `已创建自定义 Skill「${created.name}」`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId.startsWith("delete_custom_skill:")) {
      const skillId = actionId.slice("delete_custom_skill:".length).trim();
      const deleted = this.promptStore.deleteCustomSkill(skillId);
      this.lastUiNotice = deleted ? "已删除自定义 Skill" : "未找到对应自定义 Skill";
      return { ok: deleted, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    // --- Projects ---
    if (actionId === "add_project") {
      const pathStr = typeof data.new_project_path === "string" ? data.new_project_path.trim() : "";
      if (!pathStr) {
        this.lastUiNotice = "请填写本地项目路径";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
      }
      if (!existsSync(resolve(pathStr))) {
        this.lastUiNotice = `目录不存在：${pathStr}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
      }
      const created = this.projectStore.addOrUpdateProject({
        name: typeof data.new_project_name === "string" ? data.new_project_name.trim() || undefined : undefined,
        path: pathStr,
        aliases: typeof data.new_project_aliases === "string" ? data.new_project_aliases : "",
        baseBranch: typeof data.new_project_branch === "string" ? data.new_project_branch.trim() || undefined : undefined,
        instructions: typeof data.new_project_instructions === "string" ? data.new_project_instructions.trim() : "",
        autoReadAgentsMd: typeof data.new_project_agents_md === "boolean" ? data.new_project_agents_md : true,
        source: "manual",
      });
      registerProjectInT3BestEffort(created.path, created.name);
      this.lastUiNotice = `已添加项目「${created.name}」（可用 #${created.id} 在任意会话指派）`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    if (actionId === "save_projects" || actionId.startsWith("save_project:")) {
      const targetId = actionId.startsWith("save_project:") ? actionId.slice("save_project:".length).trim() : null;
      const list = targetId
        ? [this.projectStore.getById(targetId)].filter((x): x is ProjectConfig => Boolean(x))
        : this.projectStore.listProjects();
      for (const p of list) {
        this.projectStore.addOrUpdateProject({
          id: p.id,
          path: p.path,
          name: typeof data[`proj_${p.id}_name`] === "string" ? String(data[`proj_${p.id}_name`]) : p.name,
          aliases: typeof data[`proj_${p.id}_aliases`] === "string" || Array.isArray(data[`proj_${p.id}_aliases`])
            ? (data[`proj_${p.id}_aliases`] as string | string[])
            : p.aliases,
          baseBranch: typeof data[`proj_${p.id}_branch`] === "string" ? String(data[`proj_${p.id}_branch`]) : p.baseBranch,
          instructions: typeof data[`proj_${p.id}_instructions`] === "string" ? String(data[`proj_${p.id}_instructions`]) : p.instructions,
          autoReadAgentsMd: typeof data[`proj_${p.id}_agents_md`] === "boolean" ? Boolean(data[`proj_${p.id}_agents_md`]) : p.autoReadAgentsMd,
        });
      }
      this.lastUiNotice = "项目配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    if (actionId.startsWith("delete_project:")) {
      const id = actionId.slice("delete_project:".length).trim();
      const ok = this.projectStore.removeProject(id);
      if (this.boardProjectFilter === id) this.boardProjectFilter = "";
      this.lastUiNotice = ok ? "已从项目列表移除（不删除磁盘文件）" : "未找到对应项目";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    if (actionId === "sync_projects") {
      await this.refreshRunnerCatalog(true);
      this.lastUiNotice = `已同步本机 T3 Code 项目，共 ${this.projectStore.listProjects().length} 个`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    // --- Board filters & tasks ---
    if (actionId.startsWith("filter_team:")) {
      const next = actionId.slice("filter_team:".length).trim();
      this.boardTeamFilter = next === "all" ? "" : next;
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换团队视图", a2ui: this.getUiSurface("board") };
    }

    if (actionId.startsWith("filter_project:")) {
      const next = actionId.slice("filter_project:".length).trim();
      this.boardProjectFilter = next === "all" ? "" : next;
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换项目视图", a2ui: this.getUiSurface("board") };
    }

    if (
      actionId === "create_task" ||
      actionId === "create_and_dispatch_task" ||
      actionId === "create_and_run_task" ||
      actionId === "create_backlog_task"
    ) {
      const title = String(data.newTitle ?? data.new_task_title ?? "").trim();
      const prompt = String(data.newPrompt ?? data.new_task_prompt ?? "").trim();
      const fullPrompt = prompt || title;
      if (!fullPrompt) {
        this.lastUiNotice = "请填写任务标题或需求说明";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
      }
      const rawTeamId = String(data.newTeamId ?? data.new_task_team ?? "").trim();
      const team = rawTeamId ? this.rosterStore.getTeam(rawTeamId) : this.rosterStore.listTeams()[0] ?? null;
      const rawRole = String(data.new_task_role ?? "").trim();
      const targetRole =
        (rawRole && this.rosterStore.getRole(rawRole)?.roleId) ||
        team?.leaderRoleId ||
        this.rosterStore.listCustomRoles()[0]?.roleId ||
        GUIDE_BOT_ID;
      const roleProfile = this.rosterStore.getRole(targetRole) ?? this.rosterStore.getGuideRole();
      const knownConvs = this.store.listKnownConversationIds();
      const conversationId = String(data.new_task_conversation ?? "").trim() || knownConvs[0] || "group:team-board";
      const rawProjId = String(data.newProjectId ?? data.new_task_project ?? "").trim();
      const chosenProject = rawProjId ? this.projectStore.matchReference(rawProjId) : null;
      const rawAfter = String(data.newAfterNeeds ?? data.afterNeeds ?? "").trim();
      const afterResolved = this.resolveAfterNeedRefs(parseAfterRefs(rawAfter));
      if (!afterResolved.ok) {
        this.lastUiNotice = afterResolved.error;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
      }

      const resolved = this.resolveRoleExecution(roleProfile);
      const runId = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const autoDispatch = actionId === "create_and_dispatch_task" || actionId === "create_and_run_task" || data.autoStart === true;

      const need = this.store.createNeed({
        conversationId,
        title: title || summarizeTitle(fullPrompt),
        description: fullPrompt,
        teamId: team?.teamId ?? null,
        projectId: chosenProject?.id ?? null,
        projectName: chosenProject?.name ?? null,
        projectPath: chosenProject?.path ?? null,
        startWithRoleId: roleProfile.roleId,
        afterNeedIds: afterResolved.needIds,
        runIds: [runId],
        autoStart: autoDispatch || afterResolved.needIds.length > 0,
      });
      const derived = this.deriveSingleNeedStatus(need);
      const isBlockedByDeps = derived.status === "blocked";

      this.store.createTaskRun({
        runId,
        needCode: need.cardKey,
        conversationId,
        title: title || summarizeTitle(fullPrompt),
        prompt: fullPrompt,
        roleId: roleProfile.roleId,
        lane: autoDispatch && !isBlockedByDeps ? "developing" : "backlog",
        maxHops: this.config.maxHops,
        modelLabel: resolved.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: chosenProject?.id ?? null,
        projectName: chosenProject?.name ?? null,
        projectPath: chosenProject?.path ?? null,
        summary: isBlockedByDeps
          ? `等待前置需求 ${derived.waitingOnNeedIds.map((id) => `#${id}`).join(", ")} 完成后自动启动。`
          : autoDispatch
            ? `已从看板派单给 @${roleProfile.roleId}${chosenProject ? `（项目：${chosenProject.name}）` : ""}，正在启动…`
            : `已录入待规划队列，等待 @${roleProfile.roleId} 拆解派单。`,
      });
      if (isBlockedByDeps) {
        this.store.updateTaskRun(runId, { verdict: "WAITING_DEP" });
      }

      if (isBlockedByDeps) {
        this.lastUiNotice = `已创建依赖需求 #${need.cardKey}，等待 ${derived.waitingOnNeedIds.map((id) => `#${id}`).join(", ")} 完成后自动启动`;
      } else if (autoDispatch) {
        void this.launchKanbanTask(runId);
        this.lastUiNotice = `已新建并派单（#${need.cardKey}）：${title || summarizeTitle(fullPrompt)}`;
      } else {
        this.lastUiNotice = `已加入待规划队列（#${need.cardKey}）：${title || summarizeTitle(fullPrompt)}`;
      }
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "dispatch_task" || actionId.startsWith("dispatch_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("dispatch_task:".length).trim() : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      this.store.updateTaskRun(
        runId,
        { lane: "developing", verdict: null, finishedAt: null, summary: `已从看板派单给 @${task.roleId}，正在启动…` },
        { at: Date.now(), actor: "看板", summary: `派单给 @${task.roleId} 开始执行` },
      );
      void this.launchKanbanTask(runId);
      this.lastUiNotice = `已派单执行：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "merge_task" || actionId.startsWith("merge_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("merge_task:".length).trim() : String(data.runId ?? "").trim();
      const res = await this.performHumanMerge(runId);
      this.lastUiNotice = res.notice;
      return { ok: res.ok, notice: res.notice, a2ui: this.getUiSurface("board") };
    }

    if (
      actionId === "archive_task" ||
      actionId.startsWith("archive_task:") ||
      actionId === "approve_task" ||
      actionId.startsWith("approve_task:")
    ) {
      const runId = actionId.includes(":") ? actionId.split(":").slice(1).join(":").trim() : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "APPROVED", finishedAt: Date.now(), summary: "人工确认并归档（未自动合并主分支）。" },
        { at: Date.now(), actor: "人工", summary: "确认通过并归档" },
      );
      const linkedNeed = this.store.findNeedByRunId(runId);
      if (linkedNeed && !linkedNeed.closedOutcome) {
        this.store.updateNeed(linkedNeed.needId, { closedOutcome: "done" });
      }
      await this.triggerUnblockedDependentNeeds();
      this.lastUiNotice = `已确认归档：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "retry_task" || actionId.startsWith("retry_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("retry_task:".length).trim() : String(data.runId ?? "").trim();
      const feedback = String(data[`feedback_${runId}`] ?? data.feedback ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      const nextPrompt = feedback ? `${task.prompt}\n\n人工返工意见：\n${feedback}` : task.prompt;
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
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "stop_task" || actionId.startsWith("stop_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("stop_task:".length).trim() : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      const ticket = this.store.findTicketByRunId(runId);
      if (ticket) {
        this.cancelledTickets.add(ticket.ticketId);
        this.scheduler.cancelQueued(ticket.ticketId);
        this.store.updateTicket(ticket.ticketId, {
          stage: "stopped",
          endedAt: Date.now(),
          summary: "已在看板手动中止。",
        });
      }
      const convJobs = this.activeJobs.get(task.conversationId) ?? [];
      const matching = convJobs.filter(
        (j) => j.runId === runId || (ticket && j.ticketId === ticket.ticketId),
      );
      for (const j of matching) {
        await this.runners.callTool(j.runnerServerId, "runner_cancel_job", { jobId: j.jobId }, 5000).catch(() => {});
      }
      const remaining = convJobs.filter((j) => !matching.includes(j));
      if (remaining.length === 0) this.activeJobs.delete(task.conversationId);
      else this.activeJobs.set(task.conversationId, remaining);

      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已在看板手动中止。" },
        { at: Date.now(), actor: "看板", summary: "手动中止任务并取消底层运行" },
      );
      this.lastUiNotice = `已中止任务：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "clear_done_tasks") {
      const cleared = this.store.clearDoneTaskRuns();
      this.lastUiNotice = cleared > 0 ? `已清理 ${cleared} 条已完成任务` : "没有可清理的已完成任务";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    // --- P3 Visual Memory Tab UI Actions ---
    if (actionId === "memory_add") {
      const rawScope = String(data.memScope ?? "team").trim().toLowerCase();
      const scope: MemoryScope =
        rawScope === "bot" || rawScope === "project" ? rawScope : "team";
      const scopeKey = String(data.memScopeKey ?? "").trim() ||
        (scope === "bot"
          ? this.rosterStore.listCustomRoles()[0]?.roleId || GUIDE_BOT_ID
          : scope === "team"
            ? this.rosterStore.listTeams()[0]?.teamId || "global"
            : this.projectStore.listProjects()[0]?.id || "");
      const text = String(data.memText ?? "").trim();
      const kind = String(data.memKind ?? "fact").trim() as MemoryKind;
      const until = String(data.memUntil ?? "").trim() || null;
      const pinned = data.memPinned === true;
      if (!scopeKey) {
        this.lastUiNotice = "请先选择记忆所属对象（角色 / 团队 / 项目）";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
      }
      const added = this.memoryStore.addNote(scope, scopeKey, {
        text,
        kind,
        until,
        pinned,
        source: "manual",
      });
      if (!added.ok) {
        this.lastUiNotice =
          added.reason === "secret_detected"
            ? "已拦截：检测到疑似密钥/Token/密码，长期记忆禁止保存敏感凭据"
            : added.reason === "duplicate"
              ? "该条记忆已存在，无需重复保存"
              : "记忆内容不能为空";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
      }
      this.lastUiNotice = `已写入 ${scope} 记忆（${added.note.id}）`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId.startsWith("memory_pin:") || actionId.startsWith("memory_unpin:")) {
      const isPin = actionId.startsWith("memory_pin:");
      const noteId = actionId.slice(isPin ? "memory_pin:".length : "memory_unpin:".length).trim();
      const updated = this.memoryStore.setPinned(noteId, isPin);
      this.lastUiNotice = updated
        ? (isPin ? `已置顶保护记忆 ${noteId}` : `已取消置顶记忆 ${noteId}`)
        : `未找到记忆 ${noteId}`;
      return { ok: Boolean(updated), notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId.startsWith("memory_del:")) {
      const noteId = actionId.slice("memory_del:".length).trim();
      const removed = this.memoryStore.removeNoteById(noteId, { force: true });
      this.lastUiNotice = removed.ok ? `已删除记忆 ${noteId}` : `未找到记忆 ${noteId}`;
      return { ok: removed.ok, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "memory_dream") {
      const report = this.memoryStore.consolidateDaily({ force: true });
      this.lastUiNotice = `记忆整理完成（${report.date}）：清理过期 ${report.prunedExpired} 条 · 合并重复 ${report.mergedDuplicates} 条`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    this.lastUiNotice = "";
    await this.refreshRunnerCatalog(true);
    return { ok: true, notice: "已刷新", a2ui: this.getUiSurface(surfacePage) };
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
    const cmd = (event.command ?? "").trim().toLowerCase();
    const args = event.args ?? [];
    const replyBot = this.rosterStore.getRole(event.botId)?.roleId ?? this.defaultSpeakerId();

    switch (cmd) {
      case "teams": {
        const teams = this.rosterStore.listTeams();
        if (teams.length === 0) {
          await this.emit(
            replyBot,
            event.conversationId,
            `当前尚未组建团队（处于零角色引导态）。直接跟 \`@${GUIDE_BOT_ID}\` 描述你想组建的团队，或在侧边栏「看板 / 团队与角色」一键创建。`,
            event.messageId,
            `${event.eventId}:teams-empty`,
          );
          return;
        }
        const lines = ["**已组建团队清单**"];
        for (const t of teams) {
          const tav = decodeAvatar(t.avatar);
          const leader = this.rosterStore.getRole(t.leaderRoleId);
          const members = t.memberRoleIds
            .map((id) => {
              const r = this.rosterStore.getRole(id);
              return r ? `${decodeAvatar(r.avatar).emoji}@${r.roleId}(${r.displayName})` : `@${id}`;
            })
            .join(" · ");
          lines.push(
            `- ${tav.emoji} **${t.name}** · Leader: \`@${t.leaderRoleId}\`(${leader?.displayName ?? t.leaderRoleId}) · 成员：${members || "暂无"}`,
          );
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:teams`);
        return;
      }

      case "projects": {
        await this.refreshRunnerCatalog(true);
        const projects = this.projectStore.listProjects();
        if (projects.length === 0) {
          await this.emit(replyBot, event.conversationId, "当前尚未关联任何项目。请在插件「项目」页添加本地仓库或同步 T3 Code 项目。", event.messageId, `${event.eventId}:projects-empty`);
          return;
        }
        const lines = ["**可用项目清单**（聊天中可用 `#项目名` 或提及别名指派）"];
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
              const res = await this.runners.callTool(
                serverId, "runner_list_targets", {}, TeamOrchestrator.RUNNER_PROBE_TIMEOUT_MS,
              );
              return [serverId, res.healthy === true ? "online" : `degraded (${String(res.detail ?? "")})`] as const;
            } catch (err) {
              return [serverId, `offline (${err instanceof Error ? err.message : String(err)})`] as const;
            }
          }),
        );
        const healthMap = new Map(healthEntries);
        const allRoles = this.rosterStore.listAllRoles(true);
        const sessions = this.store.listRoleSessions(event.conversationId);
        const lines = ["**当前在线角色清单**"];
        for (const r of allRoles) {
          const eff = this.resolveRoleExecution(r);
          const runnerState = healthMap.get(eff.runner) ?? "unconfigured";
          const av = decodeAvatar(r.avatar);
          const cnt = sessions.filter((s) => s.botId === r.roleId).length;
          lines.push(
            `- ${av.emoji} \`@${r.roleId}\` (${r.displayName} · ${r.title}) · runner=\`${eff.runner}\` [${runnerState}] · model=\`${eff.displayLabel}\` · isolation=\`${r.isolation}\` · ${cnt > 0 ? `${cnt} 隔离线程` : "未启动"}`,
          );
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:bots`);
        return;
      }

      case "use": {
        const rawPath = args.join(" ").trim();
        if (!rawPath) {
          const current = this.store.getConversationSettings(event.conversationId).projectPath;
          await this.emit(replyBot, event.conversationId, current ? `当前会话兼容目录：\`${current}\`` : "当前会话未绑定目录（支持在消息里用 `#项目名` 随时指定项目）。", event.messageId, `${event.eventId}:use-show`);
          return;
        }
        if (!this.isOwnerEvent(event)) {
          await this.emit(
            replyBot,
            event.conversationId,
            "仅当前宿主设备拥有者（及已信任的自有设备）可修改宿主机工作目录绑定。",
            event.messageId,
            `${event.eventId}:use-owner-only`,
          );
          return;
        }
        if (rawPath.toLowerCase() === "off" || rawPath.toLowerCase() === "clear" || rawPath.toLowerCase() === "none") {
          this.store.setProjectPath(event.conversationId, null);
          await this.emit(replyBot, event.conversationId, "已解除会话默认目录绑定（回到无项目 Scratch 模式）。", event.messageId, `${event.eventId}:use-off`);
          return;
        }
        const abs = resolve(rawPath);
        this.store.setProjectPath(event.conversationId, abs);
        if (existsSync(abs)) {
          this.projectStore.addOrUpdateProject({ path: abs, source: "manual" });
        }
        await this.emit(replyBot, event.conversationId, `已关联项目目录：\`${abs}\``, event.messageId, `${event.eventId}:use-set`);
        return;
      }

      case "new": {
        const target = args[0]?.trim().replace(/^@/, "");
        const cleared = this.store.clearRoleSession(event.conversationId, target || undefined);
        await this.emit(replyBot, event.conversationId, target ? `已重置 \`@${target}\` 的会话线程（清除 ${cleared} 条）。` : `已重置本会话全部角色线程（清除 ${cleared} 条）。`, event.messageId, `${event.eventId}:new`);
        return;
      }

      case "status": {
        const active = this.activeJobs.get(event.conversationId) ?? [];
        const stats = this.scheduler.getStats();
        const openTickets = this.store.listTickets({
          conversationId: event.conversationId,
          stages: ["queued", "working", "question", "stalled"],
          limit: 10,
        });
        const lines = [
          `**Team Bot 状态**`,
          `- 团队数：${this.rosterStore.listTeams().length} · 自定义角色数：${this.rosterStore.listCustomRoles().length}`,
          // 读数各自成行：窄气泡里一整行长串会把 `0/1` 孤零零折到下一行，
          // 数字和它的标签分离（真机 760px 窗实测）。拆行后每行都短，不会在数字处断。
          `- 普通槽位：${stats.activeNormal}/${stats.maxConcurrent}（排队 ${stats.queuedNormal}）`,
          `- 追问专槽：${stats.activeHuman}/1（排队 ${stats.queuedHuman}）`,
          `- 运行中任务：${active.length > 0 ? active.map((j) => `${j.ticketId ? `#${j.ticketId} ` : ""}@${j.botId}(${j.jobId})`).join(", ") : "无"}`,
          ...(openTickets.length > 0
            ? [
                `- 进行中工单：`,
                ...openTickets.map(
                  (t) => `  - \`#${t.ticketId}\` [${t.stage}] \`@${t.workerBotId}\` · ${t.title}`,
                ),
              ]
            : []),
        ];
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:status`);
        return;
      }

      case "stop": {
        const targetTicketArg = args[0]?.trim().replace(/^#/, "").toUpperCase() ?? "";
        if (/^T-\d+$/.test(targetTicketArg)) {
          const targetTicket = this.store.getTicket(targetTicketArg);
          if (!targetTicket || targetTicket.conversationId !== event.conversationId) {
            await this.emit(replyBot, event.conversationId, `未找到本会话的工单 \`#${targetTicketArg}\`。`, event.messageId, `${event.eventId}:stop-missing`);
            return;
          }
          this.cancelledTickets.add(targetTicket.ticketId);
          this.scheduler.cancelQueued(targetTicket.ticketId);
          const convJobs = this.activeJobs.get(event.conversationId) ?? [];
          const matching = convJobs.filter((j) => j.ticketId === targetTicket.ticketId || j.runId === targetTicket.runId);
          for (const job of matching) {
            await this.runners.callTool(job.runnerServerId, "runner_cancel_job", { jobId: job.jobId }, 5000).catch(() => {});
          }
          const remaining = convJobs.filter((j) => !matching.includes(j));
          if (remaining.length === 0) this.activeJobs.delete(event.conversationId);
          else this.activeJobs.set(event.conversationId, remaining);

          this.store.updateTicket(targetTicket.ticketId, {
            stage: "stopped",
            endedAt: Date.now(),
            summary: "已通过 /stop 定向中止。",
          });
          this.store.updateTaskRun(
            targetTicket.runId,
            { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: `#${targetTicket.ticketId} 已定向中止。` },
            { at: Date.now(), actor: "人工", summary: `/stop ${targetTicket.ticketId} 中止工单` },
          );
          await this.emit(replyBot, event.conversationId, `已中止工单 \`#${targetTicket.ticketId}\`（不影响其他并发工单）。`, event.messageId, `${event.eventId}:stop-one`, {
            ticketId: targetTicket.ticketId,
            runId: targetTicket.runId,
          });
          return;
        }

        this.cancelledConversations.add(event.conversationId);
        const openTickets = this.store.listTickets({
          conversationId: event.conversationId,
          stages: ["queued", "working", "question", "stalled"],
          limit: 50,
        });
        for (const t of openTickets) {
          this.cancelledTickets.add(t.ticketId);
          this.scheduler.cancelQueued(t.ticketId);
          this.store.updateTicket(t.ticketId, {
            stage: "stopped",
            endedAt: Date.now(),
            summary: "已在聊天中断。",
          });
        }
        const active = [...(this.activeJobs.get(event.conversationId) ?? [])];
        for (const job of active) {
          await this.runners.callTool(job.runnerServerId, "runner_cancel_job", { jobId: job.jobId }, 5000).catch(() => {});
          if (job.runId) {
            this.store.updateTaskRun(job.runId, { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已在聊天中断。" }, { at: Date.now(), actor: "人工", summary: "/stop 中断任务" });
          }
        }
        this.activeJobs.delete(event.conversationId);
        const totalStopped = Math.max(active.length, openTickets.length);
        await this.emit(replyBot, event.conversationId, totalStopped > 0 ? `已中断 ${totalStopped} 个运行中任务。` : "当前没有运行中任务。", event.messageId, `${event.eventId}:stop`);
        return;
      }

      case "need": {
        await this.handleNeedCommand(event, replyBot, args);
        return;
      }

      case "memory": {
        await this.handleMemoryCommand(event, replyBot, args);
        return;
      }

      default:
        await this.emit(replyBot, event.conversationId, `未知命令 \`/${cmd}\`。可用命令：\`/teams\` \`/bots\` \`/projects\` \`/status\` \`/need\` \`/memory\` \`/new\` \`/stop\``, event.messageId, `${event.eventId}:cmd-unknown`);
    }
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

  private async runSupervisorTicketBackground(params: {
    event: BotInboundEvent;
    leader: RoleProfile;
    team: TeamProfile | null;
    memberProfiles: RoleProfile[];
    existingAllIds: string[];
    projectsListBlock: string;
    recentContextBlock: string;
    rosterLines: string;
    userText: string;
    runId: string;
    ticket: TicketRecord;
    target: ResolvedProjectTarget;
    maxSteps: number;
    maxRework: number;
    initialPlan: Record<string, unknown> | null;
    initialAction: string;
    initialLeaderReply: string;
    initialAssumption: string;
    surfaceId: string;
    surfaceOpened: boolean;
    surfaceRev: number;
    ackAlreadySent: boolean;
  }): Promise<void> {
    const {
      event,
      leader,
      team,
      memberProfiles,
      existingAllIds,
      projectsListBlock,
      rosterLines,
      userText,
      runId,
      ticket,
      target,
      maxSteps,
      maxRework,
      surfaceId,
    } = params;
    let { surfaceOpened, surfaceRev } = params;
    const sessionScope = ticket.sessionScope;
    const ledger: SupervisorLedgerEntry[] = [];
    let reworkCount = 0;
    let lastLeaderReply = params.initialLeaderReply;

    if (this.isCancelled(event.conversationId, ticket.ticketId)) return;
    const startedAt = Date.now();
    this.store.updateTicket(ticket.ticketId, {
      stage: "working",
      startedAt,
      lastEventAt: startedAt,
      nudgedAt: null,
      stalledAt: null,
    });

    for (let step = 1; step <= maxSteps; step += 1) {
      if (this.isCancelled(event.conversationId, ticket.ticketId)) return;

      let plan = step === 1 ? params.initialPlan : null;
      let action = step === 1 ? params.initialAction : "finish";
      let leaderReply = step === 1 ? params.initialLeaderReply : "";
      let assumption = step === 1 ? params.initialAssumption : "";

      if (step > 1) {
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
            : "(none yet)";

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
          target.path
            ? `Active project for this run: id="${target.id ?? "ad-hoc"}" name="${target.name}" baseBranch="${target.baseBranch}" path="${target.path}"`
            : `Active project for this run: None (non-code scratch conversation)`,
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
          ticketId: ticket.ticketId,
          prompt: routingPrompt,
          outputSchema: this.chiefSchema,
        });
        if (this.isCancelled(event.conversationId, ticket.ticketId)) return;

        if (planOutcome.status !== "done") {
          const now = Date.now();
          this.store.updateTicket(ticket.ticketId, {
            stage: planOutcome.status === "waiting_human" ? "question" : "failed",
            lastEventAt: now,
            lastError: planOutcome.error,
            summary: planOutcome.error || planOutcome.question || "统筹规划失败",
            endedAt: planOutcome.status === "waiting_human" ? null : now,
          });
          this.store.updateTaskRun(
            runId,
            {
              lane: planOutcome.status === "waiting_human" ? "review" : "done",
              verdict: planOutcome.status.toUpperCase(),
              externalRef: planOutcome.externalRef,
              summary: planOutcome.error || planOutcome.question || "统筹规划失败",
              finishedAt: planOutcome.status === "waiting_human" ? null : now,
            },
            { at: now, actor: `@${leader.roleId}`, summary: `第 ${step} 步决策中止（${planOutcome.status}）` },
          );
          await this.reportOutcome(leader.roleId, event.conversationId, event.messageId, `${event.eventId}:plan-err-${step}`, planOutcome, target, {
            ticketId: ticket.ticketId,
            runId,
          });
          return;
        }

        plan =
          planOutcome.structuredOutput && typeof planOutcome.structuredOutput === "object"
            ? (planOutcome.structuredOutput as Record<string, unknown>)
            : null;
        action = typeof plan?.action === "string" ? plan.action : "finish";
        leaderReply = typeof plan?.reply === "string" && plan.reply.trim() ? plan.reply.trim() : planOutcome.text;
        assumption = typeof plan?.assumption === "string" && plan.assumption.trim() ? plan.assumption.trim() : "";
        lastLeaderReply = leaderReply;

        if (action === "direct_reply" || action === "finish") {
          await this.finalizeSupervisorRun({
            event,
            leader,
            team,
            runId,
            ticketId: ticket.ticketId,
            target,
            ledger,
            finalReply: leaderReply,
            surfaceId,
            surfaceOpened,
            surfaceRev,
          });
          return;
        }

        if (action === "ask_user") {
          const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : leaderReply;
          const now = Date.now();
          this.store.updateTicket(ticket.ticketId, {
            stage: "question",
            lastEventAt: now,
            summary: `等待确认：${q.slice(0, 180)}`,
            endedAt: null,
          });
          this.store.updateTaskRun(
            runId,
            { lane: "review", verdict: "WAITING_HUMAN", hops: Math.max(1, ledger.length), summary: `等待确认：${q.slice(0, 180)}` },
            { at: now, actor: `@${leader.roleId}`, summary: "触发 L3 门禁：等待人工补充确认" },
          );
          await this.emit(leader.roleId, event.conversationId, `[\`#${ticket.ticketId}\`] 需要你确认：\n${q}`, event.messageId, `${event.eventId}:ask-${step}`, {
            ticketId: ticket.ticketId,
            runId,
          });
          return;
        }
      }

      const taskPrompt = typeof plan?.task_prompt === "string" && plan.task_prompt.trim() ? plan.task_prompt.trim() : userText;
      const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";

      // --- Shortcut: Explicit Multi-Stage Pipeline (arbitrary length + review-gate rework + auto Diff merge gate) ---
      if (action === "pipeline") {
        const requestedPipeline = Array.isArray(plan?.pipeline_roles)
          ? (plan!.pipeline_roles as unknown[])
              .map((x) => (typeof x === "string" ? sanitizeRoleId(x) : ""))
              .map((id) => this.rosterStore.getRole(id))
              .filter((r): r is RoleProfile => Boolean(r && r.roleId !== leader.roleId))
          : [];
        const defaultPipeline = (team?.pipelineOrder ?? memberProfiles.map((m) => m.roleId))
          .map((id) => this.rosterStore.getRole(id))
          .filter((r): r is RoleProfile => Boolean(r && r.roleId !== leader.roleId));
        const stages = requestedPipeline.length > 0 ? requestedPipeline : defaultPipeline;

        if (stages.length === 0) {
          await this.finalizeSupervisorRun({
            event,
            leader,
            team,
            runId,
            ticketId: ticket.ticketId,
            target,
            ledger,
            finalReply: leaderReply,
            surfaceId,
            surfaceOpened,
            surfaceRev,
          });
          return;
        }
        await this.runUnifiedStagePipeline({
          event,
          leader,
          team,
          stages,
          runId,
          ticketId: ticket.ticketId,
          sessionScope,
          target,
          userText,
          taskPrompt,
          leaderReply,
          skipInitialAck: step === 1 && params.ackAlreadySent,
          initialSurfaceRev: surfaceRev,
        });
        return;
      }

      // --- Parallel Fan-Out (`parallel_delegate`) ---
      if (action === "parallel_delegate") {
        const rawTasks = Array.isArray(plan?.parallel_tasks) ? plan!.parallel_tasks : [];
        const resolvedTasks: Array<{ worker: RoleProfile; brief: string }> = [];
        const seenRole = new Set<string>();
        for (const item of rawTasks.slice(0, 4)) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const rid = typeof rec.role === "string" ? sanitizeRoleId(rec.role) : "";
          const brief = typeof rec.task_prompt === "string" && rec.task_prompt.trim() ? rec.task_prompt.trim() : taskPrompt;
          const worker =
            memberProfiles.find((m) => m.roleId === rid) ??
            (rid ? this.rosterStore.getRole(rid) : null);
          if (worker && worker.roleId !== leader.roleId && !seenRole.has(worker.roleId)) {
            seenRole.add(worker.roleId);
            resolvedTasks.push({ worker, brief });
          }
        }
        if (resolvedTasks.length === 0) {
          await this.finalizeSupervisorRun({
            event,
            leader,
            team,
            runId,
            ticketId: ticket.ticketId,
            target,
            ledger,
            finalReply: leaderReply,
            surfaceId,
            surfaceOpened,
            surfaceRev,
          });
          return;
        }

        const parallelLabels = resolvedTasks.map((t) => `@${t.worker.roleId}`).join(" + ");
        const progressPct = Math.min(85, Math.round((step / maxSteps) * 80) + 10);
        const assumptionNote = assumption ? `\n（默认假设：${assumption}）` : "";
        this.store.updateTicket(ticket.ticketId, {
          workerBotId: resolvedTasks[0].worker.roleId,
          lastEventAt: Date.now(),
          summary: `第 ${step} 步并行调度：${parallelLabels}…`,
        });
        this.store.updateTaskRun(
          runId,
          {
            roleId: resolvedTasks[0].worker.roleId,
            lane: "developing",
            hops: ledger.length + resolvedTasks.length,
            summary: `第 ${step} 步并行调度：${parallelLabels}…`,
          },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `并行派单 ${parallelLabels}` },
        );
        if (!(step === 1 && params.ackAlreadySent)) {
          surfaceRev += 1;
          surfaceOpened = true;
          await this.emit(
            leader.roleId,
            event.conversationId,
            `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 并行调度 ${resolvedTasks.map((t) => `\`@${t.worker.roleId}\``).join(" + ")}…`,
            event.messageId,
            `${event.eventId}:par-${step}`,
            {
              ticketId: ticket.ticketId,
              runId,
              a2ui: buildPipelineProgressA2ui({
                surfaceId,
                phase: `并行执行 ${parallelLabels}`,
                progress: progressPct,
                tone: "primary",
                summary: `${leaderReply}${assumptionNote}`,
                teamName: team?.name,
                projectName: target.name,
                running: true,
              }),
              surfaceUpdate: { surfaceId, rev: surfaceRev },
            },
          );
        }

        const prevWorktree = [...ledger].reverse().find((e) => e.worktreePath)?.worktreePath ?? null;
        const prevBranch = [...ledger].reverse().find((e) => e.branch)?.branch ?? null;
        const outcomes = await Promise.all(
          resolvedTasks.map((item, idx) =>
            this.executeAndRecordWorker({
              event,
              worker: item.worker,
              step,
              keySuffix: `par-${step}-${idx}-${item.worker.roleId}`,
              taskBrief: item.brief,
              originalGoal: userText,
              target,
              runId,
              ticketId: ticket.ticketId,
              ledger,
              lastWorktreePath: prevWorktree,
              lastBranch: prevBranch,
              sessionScope,
            }),
          ),
        );
        if (this.isCancelled(event.conversationId, ticket.ticketId)) return;
        const hadProducerBeforePar = ledger.some((e) => e.verdict == null && e.status === "done");
        ledger.push(...outcomes);
        for (const entry of outcomes) {
          if (entry.verdict === "REJECT" && hadProducerBeforePar) reworkCount += 1;
          this.store.updateTicket(ticket.ticketId, {
            worktreePath: entry.worktreePath ?? undefined,
            branch: entry.branch ?? undefined,
            externalRef: entry.externalRef ?? undefined,
            lastEventAt: Date.now(),
            summary: `@${entry.roleId} 完成：${entry.summary.slice(0, 140)}`,
          });
          this.store.updateTaskRun(
            runId,
            {
              worktreePath: entry.worktreePath ?? undefined,
              branch: entry.branch ?? undefined,
              externalRef: entry.externalRef ?? undefined,
              summary: `@${entry.roleId} 完成：${entry.summary.slice(0, 140)}`,
            },
            { at: Date.now(), actor: `@${entry.roleId}`, summary: `并行子任务完成（${entry.verdict ?? entry.status}）` },
          );
        }
        continue;
      }

      // --- Closed-Loop `delegate` (returns to Leader) or Legacy 1-Hop `dispatch` ---
      const requestedRoleId = typeof plan?.target_role === "string" ? sanitizeRoleId(plan.target_role) : "";
      const worker =
        memberProfiles.find((m) => m.roleId === requestedRoleId) ??
        (requestedRoleId ? this.rosterStore.getRole(requestedRoleId) : null) ??
        memberProfiles[0];
      if (!worker || worker.roleId === leader.roleId) {
        await this.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          ticketId: ticket.ticketId,
          target,
          ledger,
          finalReply: leaderReply,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
        return;
      }

      const workerEff = this.resolveRoleExecution(worker);
      const progressPct = Math.min(85, Math.round((step / maxSteps) * 80) + 10);
      const assumptionNote = assumption ? `\n（默认假设：${assumption}）` : "";
      const nextLane: TaskLane = worker.reviewGate ? "review" : "developing";
      this.store.updateTicket(ticket.ticketId, {
        workerBotId: worker.roleId,
        lastEventAt: Date.now(),
        summary: `第 ${step} 步 · @${worker.roleId}（${worker.displayName}）执行中…`,
      });
      this.store.updateTaskRun(
        runId,
        {
          roleId: worker.roleId,
          lane: nextLane,
          hops: ledger.length + 1,
          modelLabel: workerEff.displayLabel,
          summary: `第 ${step} 步 · @${worker.roleId}（${worker.displayName}）执行中…`,
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `第 ${step} 步派单给 @${worker.roleId}（${projectEcho}）` },
      );

      if (!(step === 1 && params.ackAlreadySent)) {
        if (action === "delegate") {
          surfaceRev += 1;
          surfaceOpened = true;
          await this.emit(
            leader.roleId,
            event.conversationId,
            `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 交由 \`@${worker.roleId}\`（${worker.displayName}）执行…`,
            event.messageId,
            `${event.eventId}:del-${step}`,
            {
              ticketId: ticket.ticketId,
              runId,
              a2ui: buildPipelineProgressA2ui({
                surfaceId,
                phase: `第 ${step} 步 · @${worker.roleId}`,
                progress: progressPct,
                tone: "primary",
                summary: `${leaderReply}${assumptionNote}`,
                teamName: team?.name,
                projectName: target.name,
                branch: [...ledger].reverse().find((e) => e.branch)?.branch ?? null,
                running: true,
              }),
              surfaceUpdate: { surfaceId, rev: surfaceRev },
            },
          );
        } else {
          await this.emit(
            leader.roleId,
            event.conversationId,
            `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 派单给 \`@${worker.roleId}\`（${worker.displayName}）执行中…`,
            event.messageId,
            `${event.eventId}:dispatch-ack-${step}`,
            { ticketId: ticket.ticketId, runId },
          );
        }
      }

      const prevWorktree = [...ledger].reverse().find((e) => Boolean(e.worktreePath))?.worktreePath ?? null;
      const prevBranch =
        [...ledger].reverse().find((e) => Boolean(e.worktreePath) && Boolean(e.branch) && e.branch !== target.baseBranch)?.branch ??
        [...ledger].reverse().find((e) => Boolean(e.branch) && e.branch !== target.baseBranch)?.branch ??
        null;
      const entry = await this.executeAndRecordWorker({
        event,
        worker,
        step,
        keySuffix: `step-${step}-${worker.roleId}`,
        taskBrief: taskPrompt,
        originalGoal: userText,
        target,
        runId,
        ticketId: ticket.ticketId,
        ledger,
        lastWorktreePath: prevWorktree,
        lastBranch: prevBranch,
        sessionScope,
      });
      if (this.isCancelled(event.conversationId, ticket.ticketId)) return;

      const hadProducerBefore = ledger.some((e) => e.verdict == null && e.status === "done");
      ledger.push(entry);
      if (entry.verdict === "REJECT" && hadProducerBefore) reworkCount += 1;
      const resolvedEntryBranch =
        entry.branch && entry.branch !== target.baseBranch ? entry.branch : prevBranch;
      this.store.updateTicket(ticket.ticketId, {
        worktreePath: entry.worktreePath ?? prevWorktree,
        branch: resolvedEntryBranch,
        externalRef: entry.externalRef ?? undefined,
        lastEventAt: Date.now(),
        summary: `@${worker.roleId}：${entry.summary.slice(0, 180)}`,
      });
      this.store.updateTaskRun(
        runId,
        {
          worktreePath: entry.worktreePath ?? prevWorktree,
          branch: resolvedEntryBranch,
          externalRef: entry.externalRef ?? undefined,
          summary: `@${worker.roleId}：${entry.summary.slice(0, 180)}`,
        },
        { at: Date.now(), actor: `@${worker.roleId}`, summary: `第 ${step} 步完成（${entry.verdict ?? entry.status}）` },
      );

      // Direct 1-hop `dispatch` finishes immediately without waking Leader again (direct worker-to-user delivery!)
      if (action === "dispatch" && step === 1) {
        if (entry.status === "waiting_human") {
          this.store.updateTicket(ticket.ticketId, { stage: "question", endedAt: null, summary: entry.summary.slice(0, 220) });
          this.store.updateTaskRun(runId, { lane: "review", verdict: "WAITING_HUMAN", finishedAt: null });
          return;
        }
        if (target.path && entry.branch && existsSync(target.path)) {
          await this.finalizeSupervisorRun({
            event,
            leader,
            team,
            runId,
            ticketId: ticket.ticketId,
            target,
            ledger,
            finalReply: `@${worker.roleId} 已完成任务。`,
            surfaceId,
            surfaceOpened,
            surfaceRev,
          });
        } else {
          const now = Date.now();
          const verdict = entry.status === "done" ? "DONE" : entry.status.toUpperCase();
          this.store.updateTicket(ticket.ticketId, {
            stage: entry.status === "done" ? "done" : "failed",
            endedAt: now,
            summary: entry.summary.slice(0, 220),
          });
          this.store.updateTaskRun(runId, {
            lane: "done",
            verdict,
            finishedAt: now,
            summary: entry.summary.slice(0, 220),
          });
          if (entry.status === "done") {
            await this.triggerUnblockedDependentNeeds();
          }
        }
        return;
      }

      // Rework safety fuse inside closed loop
      if (entry.verdict === "REJECT" && reworkCount > maxRework) {
        await this.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          ticketId: ticket.ticketId,
          target,
          ledger,
          finalReply: `内部审查返工已达上限（${maxRework} 轮），最后一次审查意见：${entry.summary}`,
          surfaceId,
          surfaceOpened,
          surfaceRev,
          exhaustedBudget: true,
        });
        return;
      }

      // Loop continues back to Leader to observe `ledger` and autonomously decide the next step!
    }

    // Step budget exhausted: gracefully summarize and surface any diff merge gate.
    const fallbackSummary =
      ledger.length > 0
        ? ledger.map((e) => `- @${e.roleId}：${e.summary.slice(0, 120)}`).join("\n")
        : lastLeaderReply || "任务已结束。";
    await this.finalizeSupervisorRun({
      event,
      leader,
      team,
      runId,
      ticketId: ticket.ticketId,
      target,
      ledger,
      finalReply: fallbackSummary,
      surfaceId,
      surfaceOpened,
      surfaceRev,
      exhaustedBudget: true,
    });
  }

  /**
   * Unified arbitrary-length stage pipeline (e.g. coder->reviewer, researcher->coder->reviewer, researcher->designer):
   * - Supports any number of stages (not limited to 2).
   * - Any stage with `reviewGate=true` runs structured PASS/REJECT review and automatically bounces back to its
   *   preceding producing stage on REJECT, bounded by `config.maxHops`.
   * - Whenever ANY stage produces a real Git worktree branch diff on `target.path`, finishes cleanly at `READY_TO_MERGE`.
   */
  private async runUnifiedStagePipeline(params: {
    event: BotInboundEvent;
    leader: RoleProfile;
    team: TeamProfile | null;
    stages: RoleProfile[];
    runId: string;
    ticketId?: string;
    sessionScope?: string;
    target: ResolvedProjectTarget;
    userText: string;
    taskPrompt: string;
    leaderReply: string;
    skipInitialAck?: boolean;
    initialSurfaceRev?: number;
  }): Promise<void> {
    const { event, leader, team, stages, runId, ticketId, sessionScope, target, userText, taskPrompt, leaderReply } = params;
    const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";
    const routeChain = stages.map((s) => `\`@${s.roleId}\``).join(" → ");
    const firstEff = this.resolveRoleExecution(stages[0]);
    this.store.updateTaskRun(
      runId,
      {
        roleId: stages[0].roleId,
        lane: "developing",
        hops: 1,
        modelLabel: firstEff.displayLabel,
        summary: `${projectEcho} · 启动流水线：${stages.map((s) => `@${s.roleId}`).join(" → ")}`,
      },
      { at: Date.now(), actor: `@${leader.roleId}`, summary: `启动流水线（${projectEcho}）→ @${stages[0].roleId}` },
    );

    const pipelineSurfaceId = `pipe-${event.eventId}`;
    let pipelineRev = params.initialSurfaceRev ?? 0;
    if (!params.skipInitialAck) {
      pipelineRev += 1;
      await this.emit(
        leader.roleId,
        event.conversationId,
        `${leaderReply}\n→ ${projectEcho} · 启动协作流水线：${routeChain}（上限 ${this.config.maxHops} 棒）`,
        event.messageId,
        `${event.eventId}:pipe-ack`,
        {
          ticketId,
          runId,
          a2ui: buildPipelineProgressA2ui({
            surfaceId: pipelineSurfaceId,
            phase: `执行中 @${stages[0].roleId}`,
            progress: 20,
            tone: "primary",
            summary: leaderReply,
            teamName: team?.name,
            projectName: target.name,
            running: true,
          }),
          surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
        },
      );
    }

    let hops = 0;
    let stageIdx = 0;
    let carryInput = taskPrompt;
    let lastProducerSummary = "";
    let lastWorktreePath: string | null = null;
    let lastBranch: string | null = null;
    let lastExternalRef: string | null = null;
    let finalVerdict = "DONE";
    let readyToMerge = false;
    let diffSummary: string | null = null;

    while (stageIdx < stages.length && hops < this.config.maxHops) {
      if (this.isCancelled(event.conversationId, ticketId)) return;
      const stage = stages[stageIdx];
      hops += 1;
      const eff = this.resolveRoleExecution(stage);
      const isReviewer = Boolean(stage.reviewGate);

      if (ticketId) {
        this.store.updateTicket(ticketId, {
          workerBotId: stage.roleId,
          lastEventAt: Date.now(),
          summary: `@${stage.roleId}（${stage.displayName}）第 ${hops}/${this.config.maxHops} 棒执行中…`,
        });
      }
      this.store.updateTaskRun(
        runId,
        {
          roleId: stage.roleId,
          lane: isReviewer ? "review" : "developing",
          hops,
          modelLabel: eff.displayLabel,
          summary: `@${stage.roleId}（${stage.displayName}）第 ${hops}/${this.config.maxHops} 棒执行中…`,
        },
        { at: Date.now(), actor: `@${stage.roleId}`, summary: isReviewer ? "接棒进入独立只读审查" : `接棒执行第 ${stageIdx + 1}/${stages.length} 阶段` },
      );

      if (isReviewer) {
        const reviewPrompt = [
          `Original user task:\n${userText}`,
          `Previous stage summary:\n${lastProducerSummary || carryInput}`,
          lastWorktreePath ? `Worktree path to inspect: ${lastWorktreePath}` : target.path ? `Project path: ${target.path}` : `Workspace: None`,
          `Inspect the actual changes and return structured PASS/REJECT verdict.`,
        ].join("\n\n");
        const reviewOutcome = await this.executeRoleTurn({
          conversationId: event.conversationId,
          sessionScope,
          role: stage,
          project: target,
          runId,
          ticketId,
          prompt: await this.composeRolePromptAsync(stage, reviewPrompt, target),
          outputSchema: this.reviewSchema,
        });
        if (this.isCancelled(event.conversationId, ticketId)) return;

        lastExternalRef = reviewOutcome.externalRef ?? lastExternalRef;
        if (reviewOutcome.status !== "done") {
          await this.reportOutcome(stage.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-rev-err`, reviewOutcome, target, {
            ticketId,
            runId,
          });
          finalVerdict = `REVIEW_ERROR (${reviewOutcome.status})`;
          break;
        }

        const verdictObj =
          reviewOutcome.structuredOutput && typeof reviewOutcome.structuredOutput === "object"
            ? (reviewOutcome.structuredOutput as Record<string, unknown>)
            : null;
        const verdict = verdictObj?.verdict === "PASS" ? "PASS" : "REJECT";
        const summary = typeof verdictObj?.summary === "string" && verdictObj.summary.trim() ? verdictObj.summary.trim() : reviewOutcome.text;
        const issues = Array.isArray(verdictObj?.issues) ? verdictObj.issues.filter((i): i is string => typeof i === "string") : [];

        await this.emit(
          stage.roleId,
          event.conversationId,
          [`**审查结论：${verdict}**`, summary, ...(issues.length > 0 ? ["问题清单：", ...issues.map((i) => `- ${i}`)] : [])].join("\n"),
          event.messageId,
          `${event.eventId}:hop-${hops}-rev`,
          { ticketId, runId },
        );

        if (verdict === "PASS") {
          finalVerdict = "PASS";
          lastProducerSummary = summary;
          carryInput = `原始需求：\n${taskPrompt}\n\n上一棒 @${stage.roleId} 审查 PASS：\n${summary}`;
          stageIdx += 1;
          continue;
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
            { at: Date.now(), actor: `@${stage.roleId}`, summary: "REJECT 并达最大棒数熔断" },
          );
          break;
        }

        // Bounce back to preceding producing stage for rework
        const prevIdx = Math.max(0, stageIdx - 1);
        const prevStage = stages[prevIdx];
        this.store.updateTaskRun(
          runId,
          { roleId: prevStage.roleId, lane: "developing", summary: `@${stage.roleId} 退回返工：${issues[0] || summary.slice(0, 120)}` },
          { at: Date.now(), actor: `@${stage.roleId}`, summary: `REJECT，退回 @${prevStage.roleId} 返工` },
        );
        carryInput = [
          `Reviewer (@${stage.roleId}) rejected the previous change. Please fix all reported issues and re-verify:`,
          ...issues.map((i) => `- ${i}`),
          summary ? `Reviewer summary: ${summary}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        stageIdx = prevIdx;
        continue;
      }

      // Normal producing stage
      const outcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        sessionScope,
        role: stage,
        project: target,
        runId,
        ticketId,
        prompt: await this.composeRolePromptAsync(stage, carryInput, target),
      });
      if (this.isCancelled(event.conversationId, ticketId)) return;

      lastExternalRef = outcome.externalRef ?? lastExternalRef;
      lastWorktreePath = outcome.worktreePath ?? lastWorktreePath;
      lastBranch = outcome.branch ?? lastBranch;
      await this.reportOutcome(stage.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-${stage.roleId}`, outcome, target, {
        ticketId,
        runId,
      });

      if (outcome.status !== "done") {
        finalVerdict = `STOPPED (${outcome.status})`;
        if (ticketId) {
          this.store.updateTicket(ticketId, {
            stage: outcome.status === "waiting_human" ? "question" : "failed",
            worktreePath: lastWorktreePath,
            branch: lastBranch ?? lastWorktreePath,
            externalRef: lastExternalRef,
            lastEventAt: Date.now(),
            endedAt: outcome.status === "waiting_human" ? null : Date.now(),
            summary: (outcome.error || outcome.question || "阶段执行中止").slice(0, 220),
          });
        }
        this.store.updateTaskRun(
          runId,
          {
            lane: outcome.status === "waiting_human" ? "review" : "done",
            verdict: finalVerdict,
            hops,
            worktreePath: lastWorktreePath,
            branch: lastBranch ?? lastWorktreePath,
            externalRef: lastExternalRef,
            summary: (outcome.error || outcome.question || "阶段执行中止").slice(0, 220),
            finishedAt: outcome.status === "waiting_human" ? null : Date.now(),
          },
          { at: Date.now(), actor: `@${stage.roleId}`, summary: `执行中止（${outcome.status}）` },
        );
        break;
      }

      lastProducerSummary = outcome.text;
      if (ticketId) {
        this.store.updateTicket(ticketId, {
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          lastEventAt: Date.now(),
          summary: lastProducerSummary.slice(0, 220),
        });
      }
      this.store.updateTaskRun(
        runId,
        {
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          summary: lastProducerSummary.slice(0, 220),
        },
        { at: Date.now(), actor: `@${stage.roleId}`, summary: `第 ${hops} 棒完成` },
      );
      carryInput = `原始需求：\n${taskPrompt}\n\n上一棒 @${stage.roleId}（${stage.displayName}）的产出：\n${lastProducerSummary}\n\n请基于以上内容完成你这一棒的工作。`;
      stageIdx += 1;

      if (stageIdx < stages.length && hops >= this.config.maxHops) {
        finalVerdict = "HALTED_MAX_HOPS";
        break;
      }
    }

    if (this.isCancelled(event.conversationId, ticketId)) return;

    // General Git Diff-to-Merge gate: applies to ANY pipeline length that produced a real branch change!
    if ((finalVerdict === "PASS" || finalVerdict === "DONE") && target.path && lastBranch) {
      diffSummary = await computeGitDiffSummaryAsync(target.path, target.baseBranch, lastBranch, lastWorktreePath);
      if (diffSummary !== null || finalVerdict === "PASS") {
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
            summary: `协作完成 · 等待人工确认合并到 ${target.baseBranch}。${lastProducerSummary.slice(0, 140)}`,
            finishedAt: null,
          },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `待人工合并到 ${target.baseBranch}` },
        );
      }
    }

    const existingTask = this.store.getTaskRun(runId);
    if (existingTask && existingTask.lane !== "done" && existingTask.verdict !== "WAITING_HUMAN" && existingTask.verdict !== "READY_TO_MERGE") {
      this.store.updateTaskRun(
        runId,
        {
          lane: "done",
          verdict: finalVerdict,
          hops,
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          summary: lastProducerSummary.slice(0, 220) || `协作结束（${finalVerdict}）`,
          finishedAt: Date.now(),
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `流水线结束（${finalVerdict}）` },
      );
    }

    if (ticketId) {
      const currentTk = this.store.getTicket(ticketId);
      if (currentTk && currentTk.stage !== "question" && currentTk.stage !== "stopped") {
        const now = Date.now();
        this.store.updateTicket(ticketId, {
          stage: finalVerdict.startsWith("REVIEW_ERROR") || finalVerdict.startsWith("STOPPED") ? "failed" : "done",
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          lastEventAt: now,
          endedAt: now,
          summary: lastProducerSummary.slice(0, 220) || `协作结束（${finalVerdict}）`,
        });
      }
    }

    this.recordPostTaskReflection({
      botId: leader.roleId,
      teamId: team?.teamId ?? null,
      projectId: target.id,
      ticketId: ticketId ?? null,
      runId,
      title: summarizeTitle(userText),
      summary: lastProducerSummary.slice(0, 220) || `协作结束（${finalVerdict}）`,
      outcome: finalVerdict,
      rawText: lastProducerSummary,
    });

    const ticketTag = ticketId && this.asyncDispatch ? `[\`#${ticketId}\`] ` : "";
    const closing = readyToMerge
      ? `${ticketTag}协作已通过（共 ${hops} 棒），改动位于分支 \`${lastBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`
      : finalVerdict === "HALTED_MAX_HOPS"
        ? `${ticketTag}协作已达最大交棒上限（${this.config.maxHops} 棒）自动熔断。`
        : `${ticketTag}协作结束（状态：\`${finalVerdict}\`，共 ${hops} 棒）。`;

    pipelineRev += 1;
    await this.emit(leader.roleId, event.conversationId, closing, event.messageId, `${event.eventId}:pipe-close`, {
      ticketId,
      runId,
      a2ui: buildPipelineProgressA2ui({
        surfaceId: pipelineSurfaceId,
        phase: readyToMerge ? "等待人工验收合并" : finalVerdict,
        progress: readyToMerge ? 90 : 100,
        tone: readyToMerge ? "warning" : finalVerdict === "PASS" || finalVerdict === "DONE" ? "success" : "warning",
        summary: closing,
        teamName: team?.name,
        projectName: target.name,
        branch: lastBranch ?? lastWorktreePath,
        diffSummary,
        readyToMergeRunId: readyToMerge ? runId : null,
        baseBranch: target.baseBranch,
      }),
      surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
    });
    if (ticketId && (finalVerdict === "PASS" || finalVerdict === "DONE")) {
      await this.triggerUnblockedDependentNeeds();
    }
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
    const sub = (args[0] ?? "list").trim().toLowerCase();
    const convPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const convProject = convPath ? this.projectStore.getByPath(convPath) : null;

    if (sub === "add") {
      let rawAfter = "";
      let roleArg = "";
      let todoOnly = false;
      let explicitProject: ProjectConfig | null = convProject;
      const textParts: string[] = [];

      for (let i = 1; i < args.length; i += 1) {
        const tok = args[i];
        if (tok === "--after" && args[i + 1]) {
          rawAfter = args[i + 1];
          i += 1;
        } else if (tok === "--with" && args[i + 1]) {
          roleArg = args[i + 1].replace(/^@/, "").trim();
          i += 1;
        } else if (tok === "--todo") {
          todoOnly = true;
        } else if (tok.startsWith("#") && !explicitProject) {
          const hit = this.projectStore.matchReference(tok.slice(1));
          if (hit) explicitProject = hit;
          else textParts.push(tok);
        } else {
          textParts.push(tok);
        }
      }

      const description = textParts.join(" ").trim();
      if (!description) {
        await this.emit(
          replyBot,
          event.conversationId,
          "用法：`/need add [--after N-1,N-2] [--with @角色] [--todo] <需求描述>`",
          event.messageId,
          `${event.eventId}:need-add-usage`,
        );
        return;
      }

      const afterResolved = this.resolveAfterNeedRefs(parseAfterRefs(rawAfter));
      if (!afterResolved.ok) {
        await this.emit(replyBot, event.conversationId, afterResolved.error, event.messageId, `${event.eventId}:need-after-err`);
        return;
      }

      const chosenRole =
        (roleArg ? this.rosterStore.getRole(roleArg) : null) ??
        this.rosterStore.getRole(replyBot) ??
        this.rosterStore.getRole(this.defaultSpeakerId()) ??
        this.rosterStore.getGuideRole();
      const team =
        this.rosterStore.findTeamByLeader(chosenRole.roleId) ??
        this.rosterStore.findTeamsContainingRole(chosenRole.roleId)[0] ??
        null;

      const need = this.store.createNeed({
        conversationId: event.conversationId,
        title: summarizeTitle(description),
        description,
        teamId: team?.teamId ?? null,
        projectId: explicitProject?.id ?? null,
        projectName: explicitProject?.name ?? null,
        projectPath: explicitProject?.path ?? null,
        startWithRoleId: chosenRole.roleId,
        afterNeedIds: afterResolved.needIds,
        autoStart: !todoOnly,
      });

      const derived = this.deriveSingleNeedStatus(need);
      if (derived.status === "blocked") {
        const eff = this.resolveRoleExecution(chosenRole);
        const runId = `need-run-${need.needId.toLowerCase()}`;
        this.store.createTaskRun({
          runId,
          needCode: need.cardKey,
          conversationId: event.conversationId,
          title: need.title,
          prompt: need.description,
          roleId: chosenRole.roleId,
          lane: "backlog",
          maxHops: this.config.maxHops,
          modelLabel: eff.displayLabel,
          teamId: team?.teamId ?? null,
          teamName: team?.name ?? null,
          projectId: explicitProject?.id ?? null,
          projectName: explicitProject?.name ?? null,
          projectPath: explicitProject?.path ?? null,
          summary: `等待前置需求 ${derived.waitingOnNeedIds.map((id) => `#${id}`).join(", ")} 完成后自动启动。`,
        });
        this.store.updateTaskRun(runId, { verdict: "WAITING_DEP" });
        this.store.updateNeed(need.needId, { runIds: [runId] });
        await this.emit(
          replyBot,
          event.conversationId,
          `已创建依赖需求 \`#${need.cardKey}\`（${need.title}），当前状态：**blocked**（等待 ${derived.waitingOnNeedIds.map((id) => `\`#${id}\``).join(" + ")} 完成后自动交由 \`@${chosenRole.roleId}\` 启动）。`,
          event.messageId,
          `${event.eventId}:need-blocked`,
        );
        return;
      }

      if (todoOnly) {
        await this.emit(
          replyBot,
          event.conversationId,
          `已录入待办需求 \`#${need.cardKey}\`（${need.title} · 负责 \`@${chosenRole.roleId}\`）。发送 \`/need start ${need.needId}\` 可随时启动。`,
          event.messageId,
          `${event.eventId}:need-todo`,
        );
        return;
      }

      await this.emit(
        replyBot,
        event.conversationId,
        `已创建需求 \`#${need.cardKey}\`（${need.title}），立即交由 \`@${chosenRole.roleId}\` 启动…`,
        event.messageId,
        `${event.eventId}:need-start-ack`,
      );
      await this.launchNeed(need);
      return;
    }

    if (sub === "start") {
      const ref = (args[1] ?? "").trim();
      const force = args.includes("--force");
      const need = ref ? this.store.getNeed(ref) : null;
      if (!need) {
        await this.emit(replyBot, event.conversationId, `未找到需求 \`${ref || "(空)"}\`。`, event.messageId, `${event.eventId}:need-start-miss`);
        return;
      }
      const derived = this.deriveSingleNeedStatus(need);
      if (derived.status === "blocked" && !force) {
        await this.emit(
          replyBot,
          event.conversationId,
          `需求 \`#${need.cardKey}\` 仍在等待前置需求 ${derived.waitingOnNeedIds.map((id) => `\`#${id}\``).join(" + ")} 完成（加 \`--force\` 可强制提前启动）。`,
          event.messageId,
          `${event.eventId}:need-start-blocked`,
        );
        return;
      }
      await this.launchNeed(need);
      return;
    }

    if (sub === "done" || sub === "drop" || sub === "archive") {
      const ref = (args[1] ?? "").trim();
      const need = ref ? this.store.getNeed(ref) : null;
      if (!need) {
        await this.emit(replyBot, event.conversationId, `未找到需求 \`${ref || "(空)"}\`。`, event.messageId, `${event.eventId}:need-close-miss`);
        return;
      }
      if (sub === "archive") {
        this.store.updateNeed(need.needId, { archivedAt: Date.now() });
        await this.emit(replyBot, event.conversationId, `已归档需求 \`#${need.cardKey}\`。`, event.messageId, `${event.eventId}:need-archived`);
        return;
      }
      this.store.updateNeed(need.needId, { closedOutcome: sub === "done" ? "done" : "dropped" });
      await this.emit(
        replyBot,
        event.conversationId,
        sub === "done" ? `已标记需求 \`#${need.cardKey}\` 为完成。` : `已放弃需求 \`#${need.cardKey}\`。`,
        event.messageId,
        `${event.eventId}:need-closed`,
      );
      if (sub === "done") {
        await this.triggerUnblockedDependentNeeds();
      }
      return;
    }

    if (sub === "after") {
      const ref = (args[1] ?? "").trim();
      const rawDeps = args.slice(2).join(" ");
      const need = ref ? this.store.getNeed(ref) : null;
      if (!need) {
        await this.emit(replyBot, event.conversationId, "用法：`/need after <N-id> <前置N-id,...>`", event.messageId, `${event.eventId}:need-after-usage`);
        return;
      }
      const resolved = this.resolveAfterNeedRefs(parseAfterRefs(rawDeps), need.needId);
      if (!resolved.ok) {
        await this.emit(replyBot, event.conversationId, resolved.error, event.messageId, `${event.eventId}:need-cycle`);
        return;
      }
      this.store.updateNeed(need.needId, { afterNeedIds: resolved.needIds, autoStart: true });
      await this.emit(
        replyBot,
        event.conversationId,
        resolved.needIds.length > 0
          ? `已更新 \`#${need.cardKey}\` 的前置依赖：${resolved.needIds.map((id) => `\`#${id}\``).join(" + ")}`
          : `已清空 \`#${need.cardKey}\` 的前置依赖。`,
        event.messageId,
        `${event.eventId}:need-after-ok`,
      );
      await this.triggerUnblockedDependentNeeds();
      return;
    }

    // Default: `/need` or `/need list`
    const items = this.listNeedsWithStatus(event.conversationId);
    if (items.length === 0) {
      await this.emit(
        replyBot,
        event.conversationId,
        "当前会话暂无需求卡。用法：`/need add [--after N-1] [--with @角色] <需求描述>`",
        event.messageId,
        `${event.eventId}:need-empty`,
      );
      return;
    }
    const lines = ["**需求卡列表（Need / Ticket 分层）**"];
    for (const n of items.slice(0, 15)) {
      const depTag = n.afterNeedIds.length > 0 ? ` · after: ${n.afterNeedIds.map((id) => `#${id}`).join(",")}` : "";
      const tkTag = n.ticketIds.length > 0 ? ` · 工单: ${n.ticketIds.map((t) => `#${t}`).join(",")}` : "";
      lines.push(`- \`#${n.cardKey}\` (${n.needId}) [${n.derived.status}] **${n.title}** · \`@${n.startWithRoleId}\`${depTag}${tkTag}`);
    }
    lines.push("操作：`/need add [--after N-1] <描述>` · `/need start <N-id>` · `/need done <N-id>`");
    await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:need-list`);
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
    const sub = (args[0] ?? "list").trim().toLowerCase();
    const role = this.rosterStore.getRole(replyBot);
    const team = role
      ? this.rosterStore.findTeamByLeader(role.roleId) ??
        this.rosterStore.findTeamsContainingRole(role.roleId)[0] ??
        null
      : null;
    const convPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const convProject = convPath ? this.projectStore.getByPath(convPath) : null;

    if (sub === "add") {
      if (!this.isOwnerEvent(event)) {
        await this.emit(
          replyBot,
          event.conversationId,
          "仅当前宿主设备拥有者（及已信任的自有设备）可写入长期记忆。",
          event.messageId,
          `${event.eventId}:mem-owner`,
        );
        return;
      }
      const rawScope = (args[1] ?? "").trim().toLowerCase();
      const scope: MemoryScope | null =
        rawScope === "bot" || rawScope === "team" || rawScope === "project" ? rawScope : null;
      if (!scope) {
        await this.emit(
          replyBot,
          event.conversationId,
          "用法：`/memory add <bot|team|project> [--pin] [--until YYYY-MM-DD] [--kind fact|preference|procedure|lesson] <记忆内容>`",
          event.messageId,
          `${event.eventId}:mem-add-usage`,
        );
        return;
      }
      let pinned = false;
      let until: string | null = null;
      let kind: MemoryKind = "fact";
      let projectTarget: ProjectConfig | null = convProject;
      const textParts: string[] = [];
      for (let i = 2; i < args.length; i += 1) {
        const tok = args[i];
        if (tok === "--pin") {
          pinned = true;
        } else if (tok === "--until" && args[i + 1]) {
          until = args[i + 1];
          i += 1;
        } else if (tok === "--kind" && args[i + 1]) {
          kind = args[i + 1] as MemoryKind;
          i += 1;
        } else if (scope === "project" && tok.startsWith("#") && !projectTarget) {
          projectTarget = this.projectStore.matchReference(tok.slice(1));
          if (!projectTarget) textParts.push(tok);
        } else {
          textParts.push(tok);
        }
      }
      const content = textParts.join(" ").trim();
      const scopeKey =
        scope === "bot"
          ? replyBot
          : scope === "team"
            ? team?.teamId || "global"
            : projectTarget?.id || this.projectStore.listProjects()[0]?.id || "";
      if (!scopeKey) {
        await this.emit(
          replyBot,
          event.conversationId,
          "写入 `project` 记忆需要先关联项目（`/use <目录>` 或在内容前带 `#项目名`）。",
          event.messageId,
          `${event.eventId}:mem-no-proj`,
        );
        return;
      }
      const added = this.memoryStore.addNote(scope, scopeKey, {
        text: content,
        kind,
        until,
        pinned,
        source: "manual",
      });
      if (!added.ok) {
        const reasonText =
          added.reason === "secret_detected"
            ? "已拦截：检测到疑似密钥/Token/密码，长期记忆禁止保存敏感凭据。"
            : added.reason === "duplicate"
              ? "该条记忆已存在，无需重复保存。"
              : "记忆内容不能为空。";
        await this.emit(replyBot, event.conversationId, reasonText, event.messageId, `${event.eventId}:mem-add-err`);
        return;
      }
      await this.emit(
        replyBot,
        event.conversationId,
        `已写入 \`${scope}\` 记忆 \`${added.note.id}\`${added.note.pinned ? " [pinned]" : ""}${added.note.until ? ` (有效期至 ${added.note.until})` : ""}：${added.note.text}`,
        event.messageId,
        `${event.eventId}:mem-add-ok`,
      );
      return;
    }

    if (sub === "pin" || sub === "unpin") {
      if (!this.isOwnerEvent(event)) {
        await this.emit(replyBot, event.conversationId, "仅当前宿主设备拥有者可修改记忆置顶状态。", event.messageId, `${event.eventId}:mem-pin-owner`);
        return;
      }
      const id = (args[1] ?? "").trim();
      const updated = id ? this.memoryStore.setPinned(id, sub === "pin") : null;
      await this.emit(
        replyBot,
        event.conversationId,
        updated
          ? `已${sub === "pin" ? "置顶保护" : "取消置顶"}记忆 \`${updated.id}\`：${updated.text}`
          : `未找到记忆 ID \`${id || "(空)"}\`。`,
        event.messageId,
        `${event.eventId}:mem-pin`,
      );
      return;
    }

    if (sub === "del" || sub === "rm" || sub === "remove") {
      if (!this.isOwnerEvent(event)) {
        await this.emit(replyBot, event.conversationId, "仅当前宿主设备拥有者可删除长期记忆。", event.messageId, `${event.eventId}:mem-del-owner`);
        return;
      }
      const id = (args[1] ?? "").trim();
      const removed = id ? this.memoryStore.removeNoteById(id, { force: true }) : { ok: false, reason: "not_found" as const };
      await this.emit(
        replyBot,
        event.conversationId,
        removed.ok ? `已删除记忆 \`${id}\`。` : `未找到记忆 ID \`${id || "(空)"}\`。`,
        event.messageId,
        `${event.eventId}:mem-del`,
      );
      return;
    }

    if (sub === "dream" || sub === "consolidate") {
      if (!this.isOwnerEvent(event)) {
        await this.emit(replyBot, event.conversationId, "仅当前宿主设备拥有者可执行记忆整理。", event.messageId, `${event.eventId}:mem-dream-owner`);
        return;
      }
      const report = this.memoryStore.consolidateDaily({ force: true });
      const lines = [
        `**每日记忆整理完成（${report.date}）**`,
        `- 清理过期：${report.prunedExpired} 条 · 合并重复：${report.mergedDuplicates} 条`,
        ...(report.digest ? ["", report.digest.summary] : []),
      ];
      await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:mem-dream`);
      return;
    }

    if (sub === "search") {
      const query = args.slice(1).join(" ").trim();
      if (!query) {
        await this.emit(replyBot, event.conversationId, "用法：`/memory search <关键词>`", event.messageId, `${event.eventId}:mem-search-usage`);
        return;
      }
      const found = this.memoryStore.search(query);
      if (found.notes.length === 0 && found.journal.length === 0) {
        await this.emit(replyBot, event.conversationId, `未检索到包含「${query}」的长期记忆或复盘日志。`, event.messageId, `${event.eventId}:mem-search-empty`);
        return;
      }
      const lines = [`**长期记忆检索：${query}**`];
      for (const hit of found.notes) {
        lines.push(`- \`${hit.note.id}\` [${hit.scope}:${hit.scopeKey}${hit.note.pinned ? " · pinned" : ""}] ${hit.note.text}`);
      }
      for (const j of found.journal.slice(0, 5)) {
        lines.push(`- [journal @${j.botId} · ${j.outcome}] ${j.title}：${j.summary}`);
      }
      await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:mem-search`);
      return;
    }

    // Default: `/memory` or `/memory list [bot|team|project]`
    const filterScope = (sub === "list" ? args[1] : sub)?.trim().toLowerCase();
    const botNotes = this.memoryStore.listNotes("bot", replyBot);
    const teamKey = team?.teamId || "global";
    const teamNotes = [
      ...(teamKey !== "global" ? this.memoryStore.listNotes("team", "global") : []),
      ...this.memoryStore.listNotes("team", teamKey),
    ];
    const projectNotes = convProject ? this.memoryStore.listNotes("project", convProject.id) : [];
    const journal = this.memoryStore.listJournal({ botId: replyBot, limit: 5 });

    const lines = [`**3 层长期记忆（@${replyBot}）**`];
    const fmt = (n: { id: string; kind: string; pinned: boolean; until: string | null; text: string }) =>
      `  - \`${n.id}\` [${n.kind}${n.pinned ? " · pinned" : ""}${n.until ? ` · until:${n.until}` : ""}] ${n.text}`;

    if (!filterScope || filterScope === "list" || filterScope === "bot") {
      lines.push(`- **角色个人记忆**（${botNotes.length}）`);
      if (botNotes.length === 0) lines.push("  - （暂无）");
      else lines.push(...botNotes.slice(-10).map(fmt));
    }
    if (!filterScope || filterScope === "list" || filterScope === "team") {
      lines.push(`- **团队共享记忆**（${teamNotes.length}）`);
      if (teamNotes.length === 0) lines.push("  - （暂无）");
      else lines.push(...teamNotes.slice(-10).map(fmt));
    }
    if (!filterScope || filterScope === "list" || filterScope === "project") {
      lines.push(`- **项目记忆${convProject ? ` · ${convProject.name}` : ""}**（${projectNotes.length}）`);
      if (projectNotes.length === 0) lines.push("  - （暂无）");
      else lines.push(...projectNotes.slice(-10).map(fmt));
    }
    if (journal.length > 0 && (!filterScope || filterScope === "list")) {
      lines.push(`- **近期复盘日志**（最近 ${journal.length} 条）`);
      for (const j of journal) {
        lines.push(`  - ${j.ticketId ? `#${j.ticketId} ` : ""}[${j.outcome}] ${j.title}：${j.summary.slice(0, 100)}`);
      }
    }
    lines.push("用法：`/memory add <bot|team|project> [--pin] [--until YYYY-MM-DD] <内容>` · `/memory search <词>` · `/memory del <id>`");
    await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:mem-list`);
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
