// SPDX-License-Identifier: GPL-3.0-only

import { DatabaseSync } from "node:sqlite";

export type GroupMode = "mention" | "chief";

export interface ConversationSettings {
  conversationId: string;
  projectPath: string | null;
  mode: GroupMode;
  updatedAt: number;
}

export interface RoleSessionBinding {
  conversationId: string;
  botId: string;
  runnerServerId: string;
  sessionId: string;
  updatedAt: number;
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
    `);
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
    // Changing or clearing bound project resets stale sessions so roles reopen in the right workspace/scratch context.
    this.db.prepare(`DELETE FROM role_sessions WHERE conversation_id = ?`).run(conversationId);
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

  getRoleSession(conversationId: string, botId: string): RoleSessionBinding | null {
    const row = this.db
      .prepare(`SELECT * FROM role_sessions WHERE conversation_id = ? AND bot_id = ?`)
      .get(conversationId, botId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      conversationId,
      botId,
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
  ): void {
    this.db
      .prepare(
        `INSERT INTO role_sessions (conversation_id, bot_id, runner_server_id, session_id, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, bot_id) DO UPDATE
         SET runner_server_id = excluded.runner_server_id,
             session_id = excluded.session_id,
             updated_at = excluded.updated_at`,
      )
      .run(conversationId, botId, runnerServerId, sessionId, Date.now());
  }

  clearRoleSession(conversationId: string, botId?: string): number {
    if (botId) {
      const info = this.db
        .prepare(`DELETE FROM role_sessions WHERE conversation_id = ? AND bot_id = ?`)
        .run(conversationId, botId);
      return Number(info.changes);
    }
    const info = this.db
      .prepare(`DELETE FROM role_sessions WHERE conversation_id = ?`)
      .run(conversationId);
    return Number(info.changes);
  }

  listRoleSessions(conversationId: string): RoleSessionBinding[] {
    const rows = this.db
      .prepare(`SELECT * FROM role_sessions WHERE conversation_id = ? ORDER BY bot_id ASC`)
      .all(conversationId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      conversationId,
      botId: String(row.bot_id),
      runnerServerId: String(row.runner_server_id),
      sessionId: String(row.session_id),
      updatedAt: Number(row.updated_at),
    }));
  }
}
