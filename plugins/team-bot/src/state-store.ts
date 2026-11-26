// SPDX-License-Identifier: GPL-3.0-only

import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type GroupMode = "mention" | "chief";

export type TaskLane = "backlog" | "developing" | "review" | "done";

export interface TaskTimelineEntry {
  at: number;
  actor: string;
  summary: string;
}

export interface TaskRunRecord {
  runId: string;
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
    `);

    // Idempotent upgrade for existing SQLite databases created before Project-first columns.
    const cols = new Set(
      (this.db.prepare(`PRAGMA table_info(task_runs)`).all() as Array<Record<string, unknown>>).map((c) =>
        String(c.name),
      ),
    );
    for (const [col, def] of [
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
           run_id, conversation_id, title, prompt, role_id, lane, verdict, hops, max_hops,
           model_label, team_id, team_name, project_id, project_name, project_path, worktree_path,
           branch, external_ref, diff_summary, summary, timeline_json, started_at, updated_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
      )
      .run(
        input.runId,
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
         SET role_id = ?, lane = ?, verdict = ?, hops = ?, model_label = ?,
             team_id = ?, team_name = ?,
             project_id = ?, project_name = ?, project_path = ?, worktree_path = ?,
             branch = ?, external_ref = ?, diff_summary = ?, summary = ?, timeline_json = ?,
             updated_at = ?, finished_at = ?
         WHERE run_id = ?`,
      )
      .run(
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
}
