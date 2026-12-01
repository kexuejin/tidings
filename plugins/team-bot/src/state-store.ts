// SPDX-License-Identifier: GPL-3.0-only

import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  clampNeedTitle,
  formatNeedCardKey,
  MAX_NEED_AFTER,
  type NeedRecord,
} from "./needs.ts";
import type { TicketStage } from "./watchdog.ts";

export type GroupMode = "mention" | "chief";

export type TaskLane = "backlog" | "developing" | "review" | "done";

export type TicketReportMode = "direct" | "leader";

export interface TicketRecord {
  ticketId: string;
  runId: string;
  conversationId: string;
  replyToMessageId: string | null;
  requesterBotId: string;
  workerBotId: string;
  teamId: string | null;
  projectId: string | null;
  projectName: string | null;
  projectPath: string | null;
  baseBranch: string;
  title: string;
  prompt: string;
  stage: TicketStage;
  reportTo: TicketReportMode;
  batchId: string | null;
  surfaceId: string | null;
  surfaceRev: number;
  sessionScope: string;
  worktreePath: string | null;
  branch: string | null;
  externalRef: string | null;
  retries: number;
  lastEventAt: number;
  lastHumanAt: number | null;
  nudgedAt: number | null;
  stalledAt: number | null;
  summary: string;
  lastError: string | null;
  createdAt: number;
  startedAt: number | null;
  updatedAt: number;
  endedAt: number | null;
}

export interface MessageAnchorRecord {
  messageId: string;
  conversationId: string;
  botId: string;
  ticketId: string | null;
  runId: string | null;
  createdAt: number;
}

export interface TaskTimelineEntry {
  at: number;
  actor: string;
  summary: string;
}

export interface TaskRunRecord {
  runId: string;
  ticketCode: string | null;
  needCode: string | null;
  conversationId: string;
  title: string;
  prompt: string;
  roleId: string;
  lane: TaskLane;
  verdict: string | null;
  hops: number;
  maxHops: number;
  modelLabel: string | null;
  teamId: string | null;
  teamName: string | null;
  projectId: string | null;
  projectName: string | null;
  projectPath: string | null;
  worktreePath: string | null;
  branch: string | null;
  externalRef: string | null;
  diffSummary: string | null;
  summary: string;
  timeline: TaskTimelineEntry[];
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface ConversationSettings {
  conversationId: string;
  projectPath: string | null;
  mode: GroupMode;
  updatedAt: number;
}

export interface RoleSessionBinding {
  conversationId: string;
  botId: string;
  projectKey: string;
  runnerServerId: string;
  sessionId: string;
  updatedAt: number;
}

export interface ConversationTurnRecord {
  id: number;
  conversationId: string;
  messageId: string | null;
  sender: string;
  text: string;
  projectId: string | null;
  projectName: string | null;
  projectPath: string | null;
  taskRunId: string | null;
  at: number;
}

export const SCRATCH_PROJECT_KEY = "__scratch__";

export function normalizeProjectKey(projectPath: string | null | undefined): string {
  const clean = projectPath?.trim();
  if (!clean) return SCRATCH_PROJECT_KEY;
  return resolve(clean);
}

export class TeamStateStore {
  private readonly db: DatabaseSync;
  private anchorWriteCount = 0;

  constructor(dbPath = ":memory:") {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_settings (
        conversation_id TEXT PRIMARY KEY,
        project_path TEXT,
        mode TEXT NOT NULL DEFAULT 'mention',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS role_sessions (
        conversation_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        runner_server_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, bot_id)
      );

      CREATE TABLE IF NOT EXISTS role_project_sessions (
        conversation_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        project_key TEXT NOT NULL,
        runner_server_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, bot_id, project_key)
      );

      CREATE TABLE IF NOT EXISTS conversation_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        message_id TEXT,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        project_id TEXT,
        project_name TEXT,
        project_path TEXT,
        task_run_id TEXT,
        at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conv_turns_conv_at ON conversation_turns(conversation_id, at DESC);
      CREATE INDEX IF NOT EXISTS idx_conv_turns_msg_id ON conversation_turns(message_id);

      CREATE TABLE IF NOT EXISTS task_runs (
        run_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        role_id TEXT NOT NULL,
        lane TEXT NOT NULL DEFAULT 'backlog',
        verdict TEXT,
        hops INTEGER NOT NULL DEFAULT 0,
        max_hops INTEGER NOT NULL DEFAULT 4,
        model_label TEXT,
        team_id TEXT,
        team_name TEXT,
        project_id TEXT,
        project_name TEXT,
        project_path TEXT,
        worktree_path TEXT,
        branch TEXT,
        external_ref TEXT,
        diff_summary TEXT,
        summary TEXT NOT NULL DEFAULT '',
        timeline_json TEXT NOT NULL DEFAULT '[]',
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        finished_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_task_runs_updated ON task_runs(updated_at DESC);

      CREATE TABLE IF NOT EXISTS ticket_seq (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        next_num INTEGER NOT NULL DEFAULT 1
      );
      INSERT OR IGNORE INTO ticket_seq (id, next_num) VALUES (1, 1);

      CREATE TABLE IF NOT EXISTS tickets (
        ticket_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        reply_to_message_id TEXT,
        requester_bot_id TEXT NOT NULL,
        worker_bot_id TEXT NOT NULL,
        team_id TEXT,
        project_id TEXT,
        project_name TEXT,
        project_path TEXT,
        base_branch TEXT NOT NULL DEFAULT 'main',
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        stage TEXT NOT NULL DEFAULT 'queued',
        report_to TEXT NOT NULL DEFAULT 'direct',
        batch_id TEXT,
        surface_id TEXT,
        surface_rev INTEGER NOT NULL DEFAULT 0,
        session_scope TEXT NOT NULL,
        worktree_path TEXT,
        branch TEXT,
        external_ref TEXT,
        retries INTEGER NOT NULL DEFAULT 0,
        last_event_at INTEGER NOT NULL,
        last_human_at INTEGER,
        nudged_at INTEGER,
        stalled_at INTEGER,
        summary TEXT NOT NULL DEFAULT '',
        last_error TEXT,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        updated_at INTEGER NOT NULL,
        ended_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_tickets_conv_updated ON tickets(conversation_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_tickets_run ON tickets(run_id);
      CREATE INDEX IF NOT EXISTS idx_tickets_stage ON tickets(stage);

      CREATE TABLE IF NOT EXISTS message_anchors (
        message_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        ticket_id TEXT,
        run_id TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_message_anchors_created ON message_anchors(created_at DESC);

      CREATE TABLE IF NOT EXISTS need_seq (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        next_num INTEGER NOT NULL DEFAULT 1
      );
      INSERT OR IGNORE INTO need_seq (id, next_num) VALUES (1, 1);

      CREATE TABLE IF NOT EXISTS needs (
        need_id TEXT PRIMARY KEY,
        card_key TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        team_id TEXT,
        project_id TEXT,
        project_name TEXT,
        project_path TEXT,
        start_with_role_id TEXT NOT NULL,
        after_json TEXT NOT NULL DEFAULT '[]',
        tickets_json TEXT NOT NULL DEFAULT '[]',
        runs_json TEXT NOT NULL DEFAULT '[]',
        auto_start INTEGER NOT NULL DEFAULT 1,
        closed_outcome TEXT,
        archived_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_needs_conv_updated ON needs(conversation_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_needs_card_key ON needs(card_key);

      CREATE TABLE IF NOT EXISTS runtime_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Idempotent upgrade for existing SQLite databases created before Project-first / Ticket / Need columns.
    const cols = new Set(
      (this.db.prepare(`PRAGMA table_info(task_runs)`).all() as Array<Record<string, unknown>>).map((c) =>
        String(c.name),
      ),
    );
    for (const [col, def] of [
      ["ticket_code", "TEXT"],
      ["need_code", "TEXT"],
      ["team_id", "TEXT"],
      ["team_name", "TEXT"],
      ["project_id", "TEXT"],
      ["project_name", "TEXT"],
      ["project_path", "TEXT"],
      ["worktree_path", "TEXT"],
      ["diff_summary", "TEXT"],
    ]) {
      if (!cols.has(col)) {
        this.db.exec(`ALTER TABLE task_runs ADD COLUMN ${col} ${def}`);
      }
    }
  }

  close(): void {
    this.db.close();
  }

  getConversationSettings(conversationId: string): ConversationSettings {
    const row = this.db
      .prepare(`SELECT * FROM conversation_settings WHERE conversation_id = ?`)
      .get(conversationId) as Record<string, unknown> | undefined;
    if (!row) {
      return { conversationId, projectPath: null, mode: "mention", updatedAt: 0 };
    }
    return {
      conversationId,
      projectPath: typeof row.project_path === "string" ? row.project_path : null,
      mode: row.mode === "chief" ? "chief" : "mention",
      updatedAt: Number(row.updated_at),
    };
  }

  setProjectPath(conversationId: string, projectPath: string | null): void {
    const current = this.getConversationSettings(conversationId);
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO conversation_settings (conversation_id, project_path, mode, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET project_path = excluded.project_path, updated_at = excluded.updated_at`,
      )
      .run(conversationId, projectPath, current.mode, now);
    this.db.prepare(`DELETE FROM role_sessions WHERE conversation_id = ?`).run(conversationId);
    this.db.prepare(`DELETE FROM role_project_sessions WHERE conversation_id = ?`).run(conversationId);
  }

  setMode(conversationId: string, mode: GroupMode): void {
    const current = this.getConversationSettings(conversationId);
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO conversation_settings (conversation_id, project_path, mode, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      )
      .run(conversationId, current.projectPath, mode, now);
  }

  getRoleSession(
    conversationId: string,
    botId: string,
    projectPath?: string | null,
  ): RoleSessionBinding | null {
    const projectKey = normalizeProjectKey(projectPath);
    const row = this.db
      .prepare(
        `SELECT * FROM role_project_sessions WHERE conversation_id = ? AND bot_id = ? AND project_key = ?`,
      )
      .get(conversationId, botId, projectKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      conversationId,
      botId,
      projectKey,
      runnerServerId: String(row.runner_server_id),
      sessionId: String(row.session_id),
      updatedAt: Number(row.updated_at),
    };
  }

  saveRoleSession(
    conversationId: string,
    botId: string,
    runnerServerId: string,
    sessionId: string,
    projectPath?: string | null,
  ): void {
    const projectKey = normalizeProjectKey(projectPath);
    this.db
      .prepare(
        `INSERT INTO role_project_sessions (conversation_id, bot_id, project_key, runner_server_id, session_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, bot_id, project_key) DO UPDATE
         SET runner_server_id = excluded.runner_server_id,
             session_id = excluded.session_id,
             updated_at = excluded.updated_at`,
      )
      .run(conversationId, botId, projectKey, runnerServerId, sessionId, Date.now());
  }

  clearRoleSession(conversationId: string, botId?: string, projectPath?: string | null): number {
    if (botId && projectPath !== undefined) {
      const info = this.db
        .prepare(
          `DELETE FROM role_project_sessions WHERE conversation_id = ? AND bot_id = ? AND project_key = ?`,
        )
        .run(conversationId, botId, normalizeProjectKey(projectPath));
      return Number(info.changes);
    }
    if (botId) {
      const info = this.db
        .prepare(`DELETE FROM role_project_sessions WHERE conversation_id = ? AND bot_id = ?`)
        .run(conversationId, botId);
      return Number(info.changes);
    }
    const info = this.db
      .prepare(`DELETE FROM role_project_sessions WHERE conversation_id = ?`)
      .run(conversationId);
    return Number(info.changes);
  }

  listRoleSessions(conversationId: string): RoleSessionBinding[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM role_project_sessions WHERE conversation_id = ? ORDER BY updated_at DESC`,
      )
      .all(conversationId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      conversationId,
      botId: String(row.bot_id),
      projectKey: String(row.project_key),
      runnerServerId: String(row.runner_server_id),
      sessionId: String(row.session_id),
      updatedAt: Number(row.updated_at),
    }));
  }

  recordConversationTurn(input: {
    conversationId: string;
    messageId?: string | null;
    sender: string;
    text: string;
    projectId?: string | null;
    projectName?: string | null;
    projectPath?: string | null;
    taskRunId?: string | null;
  }): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO conversation_turns (
           conversation_id, message_id, sender, text, project_id, project_name, project_path, task_run_id, at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.conversationId,
        input.messageId ?? null,
        input.sender,
        input.text.slice(0, 500),
        input.projectId ?? null,
        input.projectName ?? null,
        input.projectPath ?? null,
        input.taskRunId ?? null,
        now,
      );
    // Keep ring buffer bounded to latest 30 turns per conversation.
    this.db
      .prepare(
        `DELETE FROM conversation_turns
         WHERE conversation_id = ?
           AND id NOT IN (
             SELECT id FROM conversation_turns WHERE conversation_id = ? ORDER BY at DESC, id DESC LIMIT 30
           )`,
      )
      .run(input.conversationId, input.conversationId);
  }

  listRecentTurns(conversationId: string, limit = 8): ConversationTurnRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM conversation_turns WHERE conversation_id = ? ORDER BY at DESC, id DESC LIMIT ?`,
      )
      .all(conversationId, limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((row) => ({
      id: Number(row.id),
      conversationId: String(row.conversation_id),
      messageId: typeof row.message_id === "string" ? row.message_id : null,
      sender: String(row.sender),
      text: String(row.text),
      projectId: typeof row.project_id === "string" ? row.project_id : null,
      projectName: typeof row.project_name === "string" ? row.project_name : null,
      projectPath: typeof row.project_path === "string" ? row.project_path : null,
      taskRunId: typeof row.task_run_id === "string" ? row.task_run_id : null,
      at: Number(row.at),
    }));
  }

  findTurnByMessageId(messageId: string): ConversationTurnRecord | null {
    const clean = messageId.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(`SELECT * FROM conversation_turns WHERE message_id = ? ORDER BY id DESC LIMIT 1`)
      .get(clean) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      conversationId: String(row.conversation_id),
      messageId: typeof row.message_id === "string" ? row.message_id : null,
      sender: String(row.sender),
      text: String(row.text),
      projectId: typeof row.project_id === "string" ? row.project_id : null,
      projectName: typeof row.project_name === "string" ? row.project_name : null,
      projectPath: typeof row.project_path === "string" ? row.project_path : null,
      taskRunId: typeof row.task_run_id === "string" ? row.task_run_id : null,
      at: Number(row.at),
    };
  }

  listConversationSettings(): ConversationSettings[] {
    const rows = this.db
      .prepare(`SELECT * FROM conversation_settings ORDER BY updated_at DESC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      conversationId: String(row.conversation_id),
      projectPath: typeof row.project_path === "string" ? row.project_path : null,
      mode: row.mode === "chief" ? "chief" : "mention",
      updatedAt: Number(row.updated_at),
    }));
  }

  listKnownConversationIds(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const table of ["task_runs", "conversation_turns", "conversation_settings"]) {
      const rows = this.db
        .prepare(`SELECT DISTINCT conversation_id FROM ${table}`)
        .all() as Array<Record<string, unknown>>;
      for (const r of rows) {
        const id = typeof r.conversation_id === "string" ? r.conversation_id.trim() : "";
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    return out;
  }

  private mapTaskRow(row: Record<string, unknown>): TaskRunRecord {
    const rawLane = String(row.lane ?? "backlog");
    const lane: TaskLane =
      rawLane === "developing" || rawLane === "review" || rawLane === "done"
        ? rawLane
        : "backlog";
    let timeline: TaskTimelineEntry[] = [];
    if (typeof row.timeline_json === "string" && row.timeline_json.trim()) {
      try {
        const parsed = JSON.parse(row.timeline_json);
        if (Array.isArray(parsed)) {
          timeline = parsed
            .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === "object"))
            .map((e) => ({
              at: typeof e.at === "number" ? e.at : 0,
              actor: typeof e.actor === "string" ? e.actor : "system",
              summary: typeof e.summary === "string" ? e.summary : "",
            }));
        }
      } catch {
        timeline = [];
      }
    }
    return {
      runId: String(row.run_id),
      ticketCode: typeof row.ticket_code === "string" ? row.ticket_code : null,
      needCode: typeof row.need_code === "string" ? row.need_code : null,
      conversationId: String(row.conversation_id),
      title: String(row.title),
      prompt: String(row.prompt),
      roleId: String(row.role_id),
      lane,
      verdict: typeof row.verdict === "string" ? row.verdict : null,
      hops: Number(row.hops ?? 0),
      maxHops: Number(row.max_hops ?? 4),
      modelLabel: typeof row.model_label === "string" ? row.model_label : null,
      teamId: typeof row.team_id === "string" ? row.team_id : null,
      teamName: typeof row.team_name === "string" ? row.team_name : null,
      projectId: typeof row.project_id === "string" ? row.project_id : null,
      projectName: typeof row.project_name === "string" ? row.project_name : null,
      projectPath: typeof row.project_path === "string" ? row.project_path : null,
      worktreePath: typeof row.worktree_path === "string" ? row.worktree_path : null,
      branch: typeof row.branch === "string" ? row.branch : null,
      externalRef: typeof row.external_ref === "string" ? row.external_ref : null,
      diffSummary: typeof row.diff_summary === "string" ? row.diff_summary : null,
      summary: String(row.summary ?? ""),
      timeline,
      startedAt: Number(row.started_at ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
      finishedAt: typeof row.finished_at === "number" ? row.finished_at : null,
    };
  }

  createTaskRun(input: {
    runId: string;
    ticketCode?: string | null;
    needCode?: string | null;
    conversationId: string;
    title: string;
    prompt: string;
    roleId: string;
    lane: TaskLane;
    maxHops: number;
    modelLabel?: string | null;
    teamId?: string | null;
    teamName?: string | null;
    projectId?: string | null;
    projectName?: string | null;
    projectPath?: string | null;
    summary?: string;
    initialTimeline?: TaskTimelineEntry[];
  }): TaskRunRecord {
    const now = Date.now();
    const timeline = input.initialTimeline ?? [
      { at: now, actor: `@${input.roleId}`, summary: input.summary || "任务已创建" },
    ];
    this.db
      .prepare(
        `INSERT INTO task_runs (
           run_id, ticket_code, need_code, conversation_id, title, prompt, role_id, lane, verdict, hops, max_hops,
           model_label, team_id, team_name, project_id, project_name, project_path, worktree_path,
           branch, external_ref, diff_summary, summary, timeline_json, started_at, updated_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
      )
      .run(
        input.runId,
        input.ticketCode ?? null,
        input.needCode ?? null,
        input.conversationId,
        input.title,
        input.prompt,
        input.roleId,
        input.lane,
        input.maxHops,
        input.modelLabel ?? null,
        input.teamId ?? null,
        input.teamName ?? null,
        input.projectId ?? null,
        input.projectName ?? null,
        input.projectPath ?? null,
        input.summary ?? "",
        JSON.stringify(timeline),
        now,
        now,
      );
    return this.getTaskRun(input.runId)!;
  }

  getTaskRun(runId: string): TaskRunRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM task_runs WHERE run_id = ?`)
      .get(runId) as Record<string, unknown> | undefined;
    return row ? this.mapTaskRow(row) : null;
  }

  updateTaskRun(
    runId: string,
    patch: {
      ticketCode?: string | null;
      needCode?: string | null;
      roleId?: string;
      lane?: TaskLane;
      verdict?: string | null;
      hops?: number;
      modelLabel?: string | null;
      teamId?: string | null;
      teamName?: string | null;
      projectId?: string | null;
      projectName?: string | null;
      projectPath?: string | null;
      worktreePath?: string | null;
      branch?: string | null;
      externalRef?: string | null;
      diffSummary?: string | null;
      summary?: string;
      finishedAt?: number | null;
    },
    appendTimeline?: TaskTimelineEntry,
  ): TaskRunRecord | null {
    const existing = this.getTaskRun(runId);
    if (!existing) return null;
    const now = Date.now();
    const nextTimeline = appendTimeline
      ? [...existing.timeline, appendTimeline].slice(-24)
      : existing.timeline;
    this.db
      .prepare(
        `UPDATE task_runs
         SET ticket_code = ?, need_code = ?, role_id = ?, lane = ?, verdict = ?, hops = ?, model_label = ?,
             team_id = ?, team_name = ?,
             project_id = ?, project_name = ?, project_path = ?, worktree_path = ?,
             branch = ?, external_ref = ?, diff_summary = ?, summary = ?, timeline_json = ?,
             updated_at = ?, finished_at = ?
         WHERE run_id = ?`,
      )
      .run(
        patch.ticketCode !== undefined ? patch.ticketCode : existing.ticketCode,
        patch.needCode !== undefined ? patch.needCode : existing.needCode,
        patch.roleId ?? existing.roleId,
        patch.lane ?? existing.lane,
        patch.verdict !== undefined ? patch.verdict : existing.verdict,
        patch.hops !== undefined ? patch.hops : existing.hops,
        patch.modelLabel !== undefined ? patch.modelLabel : existing.modelLabel,
        patch.teamId !== undefined ? patch.teamId : existing.teamId,
        patch.teamName !== undefined ? patch.teamName : existing.teamName,
        patch.projectId !== undefined ? patch.projectId : existing.projectId,
        patch.projectName !== undefined ? patch.projectName : existing.projectName,
        patch.projectPath !== undefined ? patch.projectPath : existing.projectPath,
        patch.worktreePath !== undefined ? patch.worktreePath : existing.worktreePath,
        patch.branch !== undefined ? patch.branch : existing.branch,
        patch.externalRef !== undefined ? patch.externalRef : existing.externalRef,
        patch.diffSummary !== undefined ? patch.diffSummary : existing.diffSummary,
        patch.summary !== undefined ? patch.summary : existing.summary,
        JSON.stringify(nextTimeline),
        now,
        patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt,
        runId,
      );
    return this.getTaskRun(runId);
  }

  listTaskRuns(limit = 50, projectId?: string | null): TaskRunRecord[] {
    let rows: Array<Record<string, unknown>>;
    if (projectId === "__scratch__") {
      rows = this.db
        .prepare(`SELECT * FROM task_runs WHERE project_id IS NULL ORDER BY updated_at DESC LIMIT ?`)
        .all(limit) as Array<Record<string, unknown>>;
    } else if (projectId && projectId.trim()) {
      rows = this.db
        .prepare(`SELECT * FROM task_runs WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?`)
        .all(projectId.trim(), limit) as Array<Record<string, unknown>>;
    } else {
      rows = this.db
        .prepare(`SELECT * FROM task_runs ORDER BY updated_at DESC LIMIT ?`)
        .all(limit) as Array<Record<string, unknown>>;
    }
    return rows.map((row) => this.mapTaskRow(row));
  }

  clearDoneTaskRuns(): number {
    const info = this.db.prepare(`DELETE FROM task_runs WHERE lane = 'done'`).run();
    return Number(info.changes);
  }

  // ---------------------------------------------------------------------------
  // Async Ticket Store + Message-to-Ticket Anchors (P0 / P1 / P2)
  // ---------------------------------------------------------------------------

  nextTicketId(): string {
    const row = this.db.prepare(`SELECT next_num FROM ticket_seq WHERE id = 1`).get() as
      | Record<string, unknown>
      | undefined;
    const current = Math.max(1, Number(row?.next_num ?? 1));
    this.db.prepare(`UPDATE ticket_seq SET next_num = ? WHERE id = 1`).run(current + 1);
    return `T-${current}`;
  }

  private mapTicketRow(row: Record<string, unknown>): TicketRecord {
    const rawStage = String(row.stage ?? "queued");
    const stage: TicketStage =
      rawStage === "queued" ||
      rawStage === "working" ||
      rawStage === "question" ||
      rawStage === "stalled" ||
      rawStage === "done" ||
      rawStage === "failed" ||
      rawStage === "stopped"
        ? rawStage
        : "queued";
    return {
      ticketId: String(row.ticket_id),
      runId: String(row.run_id),
      conversationId: String(row.conversation_id),
      replyToMessageId: typeof row.reply_to_message_id === "string" ? row.reply_to_message_id : null,
      requesterBotId: String(row.requester_bot_id),
      workerBotId: String(row.worker_bot_id),
      teamId: typeof row.team_id === "string" ? row.team_id : null,
      projectId: typeof row.project_id === "string" ? row.project_id : null,
      projectName: typeof row.project_name === "string" ? row.project_name : null,
      projectPath: typeof row.project_path === "string" ? row.project_path : null,
      baseBranch: typeof row.base_branch === "string" && row.base_branch ? row.base_branch : "main",
      title: String(row.title ?? ""),
      prompt: String(row.prompt ?? ""),
      stage,
      reportTo: row.report_to === "leader" ? "leader" : "direct",
      batchId: typeof row.batch_id === "string" ? row.batch_id : null,
      surfaceId: typeof row.surface_id === "string" ? row.surface_id : null,
      surfaceRev: Number(row.surface_rev ?? 0),
      sessionScope: String(row.session_scope),
      worktreePath: typeof row.worktree_path === "string" ? row.worktree_path : null,
      branch: typeof row.branch === "string" ? row.branch : null,
      externalRef: typeof row.external_ref === "string" ? row.external_ref : null,
      retries: Number(row.retries ?? 0),
      lastEventAt: Number(row.last_event_at ?? 0),
      lastHumanAt: typeof row.last_human_at === "number" ? row.last_human_at : null,
      nudgedAt: typeof row.nudged_at === "number" ? row.nudged_at : null,
      stalledAt: typeof row.stalled_at === "number" ? row.stalled_at : null,
      summary: String(row.summary ?? ""),
      lastError: typeof row.last_error === "string" ? row.last_error : null,
      createdAt: Number(row.created_at ?? 0),
      startedAt: typeof row.started_at === "number" ? row.started_at : null,
      updatedAt: Number(row.updated_at ?? 0),
      endedAt: typeof row.ended_at === "number" ? row.ended_at : null,
    };
  }

  createTicket(input: {
    ticketId?: string;
    runId: string;
    conversationId: string;
    replyToMessageId?: string | null;
    requesterBotId: string;
    workerBotId: string;
    teamId?: string | null;
    projectId?: string | null;
    projectName?: string | null;
    projectPath?: string | null;
    baseBranch?: string;
    title: string;
    prompt: string;
    stage?: TicketStage;
    reportTo?: TicketReportMode;
    batchId?: string | null;
    surfaceId?: string | null;
    surfaceRev?: number;
    sessionScope?: string;
    summary?: string;
  }): TicketRecord {
    const ticketId = input.ticketId ?? this.nextTicketId();
    const now = Date.now();
    const stage: TicketStage = input.stage ?? "queued";
    const sessionScope = input.sessionScope ?? `${input.conversationId}::ticket:${ticketId}`;
    this.db
      .prepare(
        `INSERT INTO tickets (
           ticket_id, run_id, conversation_id, reply_to_message_id, requester_bot_id, worker_bot_id,
           team_id, project_id, project_name, project_path, base_branch, title, prompt, stage,
           report_to, batch_id, surface_id, surface_rev, session_scope, worktree_path, branch,
           external_ref, retries, last_event_at, last_human_at, nudged_at, stalled_at, summary,
           last_error, created_at, started_at, updated_at, ended_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?, NULL, NULL, NULL, ?, NULL, ?, ?, ?, NULL)`,
      )
      .run(
        ticketId,
        input.runId,
        input.conversationId,
        input.replyToMessageId ?? null,
        input.requesterBotId,
        input.workerBotId,
        input.teamId ?? null,
        input.projectId ?? null,
        input.projectName ?? null,
        input.projectPath ?? null,
        input.baseBranch || "main",
        input.title,
        input.prompt,
        stage,
        input.reportTo ?? "direct",
        input.batchId ?? null,
        input.surfaceId ?? null,
        input.surfaceRev ?? 0,
        sessionScope,
        now,
        input.summary ?? "",
        now,
        stage === "working" ? now : null,
        now,
      );
    this.updateTaskRun(input.runId, { ticketCode: ticketId });
    return this.getTicket(ticketId)!;
  }

  getTicket(ticketId: string): TicketRecord | null {
    const clean = ticketId.trim().toUpperCase();
    if (!clean) return null;
    const row = this.db
      .prepare(`SELECT * FROM tickets WHERE UPPER(ticket_id) = ?`)
      .get(clean) as Record<string, unknown> | undefined;
    return row ? this.mapTicketRow(row) : null;
  }

  findTicketByRunId(runId: string): TicketRecord | null {
    const clean = runId.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(`SELECT * FROM tickets WHERE run_id = ? ORDER BY updated_at DESC LIMIT 1`)
      .get(clean) as Record<string, unknown> | undefined;
    return row ? this.mapTicketRow(row) : null;
  }

  updateTicket(
    ticketId: string,
    patch: Partial<{
      workerBotId: string;
      projectId: string | null;
      projectName: string | null;
      projectPath: string | null;
      baseBranch: string;
      stage: TicketStage;
      surfaceId: string | null;
      surfaceRev: number;
      worktreePath: string | null;
      branch: string | null;
      externalRef: string | null;
      retries: number;
      lastEventAt: number;
      lastHumanAt: number | null;
      nudgedAt: number | null;
      stalledAt: number | null;
      summary: string;
      lastError: string | null;
      startedAt: number | null;
      endedAt: number | null;
    }>,
  ): TicketRecord | null {
    const existing = this.getTicket(ticketId);
    if (!existing) return null;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE tickets
         SET worker_bot_id = ?, project_id = ?, project_name = ?, project_path = ?, base_branch = ?,
             stage = ?, surface_id = ?, surface_rev = ?, worktree_path = ?, branch = ?, external_ref = ?,
             retries = ?, last_event_at = ?, last_human_at = ?, nudged_at = ?, stalled_at = ?,
             summary = ?, last_error = ?, started_at = ?, updated_at = ?, ended_at = ?
         WHERE ticket_id = ?`,
      )
      .run(
        patch.workerBotId ?? existing.workerBotId,
        patch.projectId !== undefined ? patch.projectId : existing.projectId,
        patch.projectName !== undefined ? patch.projectName : existing.projectName,
        patch.projectPath !== undefined ? patch.projectPath : existing.projectPath,
        patch.baseBranch ?? existing.baseBranch,
        patch.stage ?? existing.stage,
        patch.surfaceId !== undefined ? patch.surfaceId : existing.surfaceId,
        patch.surfaceRev !== undefined ? patch.surfaceRev : existing.surfaceRev,
        patch.worktreePath !== undefined ? patch.worktreePath : existing.worktreePath,
        patch.branch !== undefined ? patch.branch : existing.branch,
        patch.externalRef !== undefined ? patch.externalRef : existing.externalRef,
        patch.retries !== undefined ? patch.retries : existing.retries,
        patch.lastEventAt !== undefined ? patch.lastEventAt : existing.lastEventAt,
        patch.lastHumanAt !== undefined ? patch.lastHumanAt : existing.lastHumanAt,
        patch.nudgedAt !== undefined ? patch.nudgedAt : existing.nudgedAt,
        patch.stalledAt !== undefined ? patch.stalledAt : existing.stalledAt,
        patch.summary !== undefined ? patch.summary : existing.summary,
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
        patch.startedAt !== undefined ? patch.startedAt : existing.startedAt,
        now,
        patch.endedAt !== undefined ? patch.endedAt : existing.endedAt,
        existing.ticketId,
      );
    return this.getTicket(existing.ticketId);
  }

  listTickets(options: {
    conversationId?: string;
    stages?: readonly TicketStage[];
    limit?: number;
  } = {}): TicketRecord[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (options.conversationId) {
      where.push(`conversation_id = ?`);
      params.push(options.conversationId);
    }
    if (options.stages && options.stages.length > 0) {
      where.push(`stage IN (${options.stages.map(() => "?").join(", ")})`);
      params.push(...options.stages);
    }
    const sql = `SELECT * FROM tickets${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC LIMIT ?`;
    params.push(limit);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTicketRow(r));
  }

  saveMessageAnchor(input: {
    messageId: string;
    conversationId: string;
    botId: string;
    ticketId?: string | null;
    runId?: string | null;
  }): void {
    const clean = input.messageId.trim();
    if (!clean) return;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO message_anchors (message_id, conversation_id, bot_id, ticket_id, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET
           ticket_id = COALESCE(excluded.ticket_id, message_anchors.ticket_id),
           run_id = COALESCE(excluded.run_id, message_anchors.run_id),
           created_at = excluded.created_at`,
      )
      .run(
        clean,
        input.conversationId,
        input.botId,
        input.ticketId ?? null,
        input.runId ?? null,
        now,
      );
    // Amortize anchor table pruning: batch-prune every 100 writes to keep most recent 4000 messages.
    if (++this.anchorWriteCount % 100 === 0) {
      this.db
        .prepare(
          `DELETE FROM message_anchors
           WHERE message_id NOT IN (
             SELECT message_id FROM message_anchors ORDER BY created_at DESC LIMIT 4000
           )`,
        )
        .run();
    }
  }

  findAnchorByMessageId(messageId: string): MessageAnchorRecord | null {
    const clean = messageId.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(`SELECT * FROM message_anchors WHERE message_id = ? LIMIT 1`)
      .get(clean) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      messageId: String(row.message_id),
      conversationId: String(row.conversation_id),
      botId: String(row.bot_id),
      ticketId: typeof row.ticket_id === "string" ? row.ticket_id : null,
      runId: typeof row.run_id === "string" ? row.run_id : null,
      createdAt: Number(row.created_at ?? 0),
    };
  }

  // ---------------------------------------------------------------------------
  // Need Layer + Predecessor (`after`) Dependency Persistence (P4)
  // ---------------------------------------------------------------------------

  private nextNeedNum(): number {
    const row = this.db.prepare(`SELECT next_num FROM need_seq WHERE id = 1`).get() as
      | Record<string, unknown>
      | undefined;
    const current = Math.max(1, Number(row?.next_num ?? 1));
    this.db.prepare(`UPDATE need_seq SET next_num = ? WHERE id = 1`).run(current + 1);
    return current;
  }

  private parseStringArray(raw: unknown): string[] {
    if (typeof raw !== "string" || !raw.trim()) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
    } catch {
      return [];
    }
  }

  private mapNeedRow(row: Record<string, unknown>): NeedRecord {
    const closed =
      row.closed_outcome === "done" || row.closed_outcome === "dropped"
        ? row.closed_outcome
        : null;
    return {
      needId: String(row.need_id),
      cardKey: String(row.card_key || row.need_id),
      conversationId: String(row.conversation_id),
      title: String(row.title ?? ""),
      description: String(row.description ?? ""),
      teamId: typeof row.team_id === "string" ? row.team_id : null,
      projectId: typeof row.project_id === "string" ? row.project_id : null,
      projectName: typeof row.project_name === "string" ? row.project_name : null,
      projectPath: typeof row.project_path === "string" ? row.project_path : null,
      startWithRoleId: String(row.start_with_role_id ?? ""),
      afterNeedIds: this.parseStringArray(row.after_json),
      ticketIds: this.parseStringArray(row.tickets_json),
      runIds: this.parseStringArray(row.runs_json),
      autoStart: Number(row.auto_start ?? 1) !== 0,
      closedOutcome: closed,
      archivedAt: typeof row.archived_at === "number" ? row.archived_at : null,
      createdAt: Number(row.created_at ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
    };
  }

  createNeed(input: {
    conversationId: string;
    title: string;
    description?: string;
    teamId?: string | null;
    projectId?: string | null;
    projectName?: string | null;
    projectPath?: string | null;
    startWithRoleId: string;
    afterNeedIds?: string[];
    ticketIds?: string[];
    runIds?: string[];
    autoStart?: boolean;
  }): NeedRecord {
    const seq = this.nextNeedNum();
    const needId = `N-${seq}`;
    const cardKey = formatNeedCardKey(seq, input.projectName);
    const now = Date.now();
    const after = [...new Set((input.afterNeedIds ?? []).map((id) => id.trim().toUpperCase()).filter((id) => id && id !== needId))].slice(0, MAX_NEED_AFTER);
    const tickets = [...new Set((input.ticketIds ?? []).map((t) => t.trim().toUpperCase()).filter(Boolean))];
    const runs = [...new Set((input.runIds ?? []).map((r) => r.trim()).filter(Boolean))];
    this.db
      .prepare(
        `INSERT INTO needs (
           need_id, card_key, conversation_id, title, description, team_id,
           project_id, project_name, project_path, start_with_role_id,
           after_json, tickets_json, runs_json, auto_start, closed_outcome,
           archived_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      )
      .run(
        needId,
        cardKey,
        input.conversationId,
        clampNeedTitle(input.title),
        (input.description ?? input.title).trim().slice(0, 8000),
        input.teamId ?? null,
        input.projectId ?? null,
        input.projectName ?? null,
        input.projectPath ?? null,
        input.startWithRoleId,
        JSON.stringify(after),
        JSON.stringify(tickets),
        JSON.stringify(runs),
        input.autoStart === false ? 0 : 1,
        now,
        now,
      );
    for (const runId of runs) {
      this.updateTaskRun(runId, { needCode: cardKey });
    }
    return this.getNeed(needId)!;
  }

  /** Looks up a Need by either its `needId` (`N-1`) or project `cardKey` (`DEMO-1`), case-insensitive. */
  getNeed(ref: string): NeedRecord | null {
    const clean = ref.trim().replace(/^#/, "").toUpperCase();
    if (!clean) return null;
    const row = this.db
      .prepare(`SELECT * FROM needs WHERE UPPER(need_id) = ? OR UPPER(card_key) = ? LIMIT 1`)
      .get(clean, clean) as Record<string, unknown> | undefined;
    return row ? this.mapNeedRow(row) : null;
  }

  findNeedByTicketId(ticketId: string): NeedRecord | null {
    const clean = ticketId.trim().toUpperCase();
    if (!clean) return null;
    const row = this.db
      .prepare(
        `SELECT n.* FROM needs n, json_each(n.tickets_json) j
         WHERE j.value = ?
         ORDER BY n.updated_at DESC
         LIMIT 1`,
      )
      .get(clean) as Record<string, unknown> | undefined;
    return row ? this.mapNeedRow(row) : null;
  }

  findNeedByRunId(runId: string): NeedRecord | null {
    const clean = runId.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(
        `SELECT n.* FROM needs n, json_each(n.runs_json) j
         WHERE j.value = ?
         ORDER BY n.updated_at DESC
         LIMIT 1`,
      )
      .get(clean) as Record<string, unknown> | undefined;
    return row ? this.mapNeedRow(row) : null;
  }

  attachTicketToNeed(needId: string, ticketId: string, runId?: string | null): NeedRecord | null {
    const existing = this.getNeed(needId);
    if (!existing) return null;
    const nextTickets = [...new Set([...existing.ticketIds, ticketId.trim().toUpperCase()])];
    const nextRuns = runId ? [...new Set([...existing.runIds, runId.trim()])] : existing.runIds;
    const updated = this.updateNeed(existing.needId, { ticketIds: nextTickets, runIds: nextRuns });
    if (runId) {
      this.updateTaskRun(runId, { needCode: existing.cardKey });
    }
    return updated;
  }

  updateNeed(
    needRef: string,
    patch: Partial<{
      title: string;
      description: string;
      startWithRoleId: string;
      afterNeedIds: string[];
      ticketIds: string[];
      runIds: string[];
      autoStart: boolean;
      closedOutcome: "done" | "dropped" | null;
      archivedAt: number | null;
    }>,
  ): NeedRecord | null {
    const existing = this.getNeed(needRef);
    if (!existing) return null;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE needs
         SET title = ?, description = ?, start_with_role_id = ?, after_json = ?,
             tickets_json = ?, runs_json = ?, auto_start = ?, closed_outcome = ?,
             archived_at = ?, updated_at = ?
         WHERE need_id = ?`,
      )
      .run(
        patch.title !== undefined ? clampNeedTitle(patch.title) : existing.title,
        patch.description !== undefined ? patch.description.trim().slice(0, 8000) : existing.description,
        patch.startWithRoleId ?? existing.startWithRoleId,
        JSON.stringify(patch.afterNeedIds ?? existing.afterNeedIds),
        JSON.stringify(patch.ticketIds ?? existing.ticketIds),
        JSON.stringify(patch.runIds ?? existing.runIds),
        (patch.autoStart !== undefined ? patch.autoStart : existing.autoStart) ? 1 : 0,
        patch.closedOutcome !== undefined ? patch.closedOutcome : existing.closedOutcome,
        patch.archivedAt !== undefined ? patch.archivedAt : existing.archivedAt,
        now,
        existing.needId,
      );
    return this.getNeed(existing.needId);
  }

  listNeeds(options: {
    conversationId?: string;
    includeArchived?: boolean;
    limit?: number;
  } = {}): NeedRecord[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 80));
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (options.conversationId) {
      where.push(`conversation_id = ?`);
      params.push(options.conversationId);
    }
    if (!options.includeArchived) {
      where.push(`archived_at IS NULL`);
    }
    const sql = `SELECT * FROM needs${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC LIMIT ?`;
    params.push(limit);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapNeedRow(r));
  }

  getRuntimeSetting(key: string): string | null {
    const clean = key.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(`SELECT value FROM runtime_settings WHERE key = ?`)
      .get(clean) as { value?: unknown } | undefined;
    return typeof row?.value === "string" ? row.value : null;
  }

  setRuntimeSetting(key: string, value: string): void {
    const clean = key.trim();
    if (!clean) return;
    this.db
      .prepare(
        `INSERT INTO runtime_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(clean, value, Date.now());
  }
}
