// SPDX-License-Identifier: GPL-3.0-only

import type { Server } from "node:http";
import {
  authorizeUiRequest,
  authorizeWebhookRequest,
  createSafeHttpServer,
  readBoundedBody,
  safeDecodeURIComponent,
  writeHtml,
  writeJson,
} from "../../../packages/plugin-core/src/index.ts";
import type {
  BotInboundEvent,
  BotOutboundMessage,
  BotSender,
  BotSyncSpec,
  HostGroupSummary,
  TeamOrchestrator,
} from "./orchestrator.ts";
import { MAX_AVATAR_BYTES } from "./team-store.ts";
import { renderTeamWebConsoleHtml } from "./web-console.ts";

const MAX_EVENT_BODY_BYTES = 256 * 1024;
const MAX_UPLOAD_BODY_BYTES = 900 * 1024;

export interface TeamBotHttpOptions {
  uiToken?: string;
  webhookSecret?: string;
}

export class HttpBotSender implements BotSender {
  private readonly hostBaseUrl: string;
  private readonly pluginToken: string;

  constructor(hostBaseUrl: string, pluginToken = "") {
    this.hostBaseUrl = hostBaseUrl.replace(/\/+$/, "");
    this.pluginToken = pluginToken;
  }

  async send(message: BotOutboundMessage): Promise<{ messageId?: string }> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.pluginToken) headers.Authorization = `Bearer ${this.pluginToken}`;
    const response = await fetch(`${this.hostBaseUrl}/v1/bot/send`, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/bot/send failed (${response.status}): ${detail || response.statusText}`);
    }
    try {
      const ack = (await response.json()) as { messageId?: string };
      return typeof ack.messageId === "string" && ack.messageId.trim()
        ? { messageId: ack.messageId.trim() }
        : {};
    } catch {
      return {};
    }
  }

  async syncBots(bots: BotSyncSpec[]): Promise<void> {
    if (!this.pluginToken) return;
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/bots/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.pluginToken}`,
      },
      body: JSON.stringify({ bots }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/plugin/bots/sync failed (${response.status}): ${detail || response.statusText}`);
    }
  }

  async listGroups(): Promise<HostGroupSummary[]> {
    if (!this.pluginToken) return [];
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/groups`, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.pluginToken}` },
    });
    if (!response.ok) return [];
    const data = (await response.json()) as { groups?: HostGroupSummary[] };
    return Array.isArray(data.groups) ? data.groups : [];
  }

  async seatBotsInGroup(groupId: string, botIds: string[], action: "add" | "remove" = "add"): Promise<{ ok: boolean; count: number }> {
    if (!this.pluginToken) return { ok: false, count: 0 };
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/groups/seat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.pluginToken}`,
      },
      body: JSON.stringify({ groupId, botIds, action }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/plugin/groups/seat failed (${response.status}): ${detail || response.statusText}`);
    }
    const data = (await response.json()) as { ok?: boolean; count?: number };
    return { ok: data.ok === true, count: Number(data.count ?? 0) };
  }

  async createGroupWithBots(name: string, description: string, botIds: string[]): Promise<HostGroupSummary | null> {
    if (!this.pluginToken) return null;
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/groups/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.pluginToken}`,
      },
      body: JSON.stringify({ name, description, botIds }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/plugin/groups/create failed (${response.status}): ${detail || response.statusText}`);
    }
    const data = (await response.json()) as { group?: HostGroupSummary };
    return data.group ?? null;
  }
}

export function createTeamBotServer(
  orchestrator: TeamOrchestrator,
  options: TeamBotHttpOptions = {},
): Server {
  const expectedUiToken = options.uiToken?.trim() || "";
  const expectedWebhookSecret = options.webhookSecret?.trim() || "";
  return createSafeHttpServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, pluginId: "team-bot" });
      return;
    }

    if ((url === "/ui" || url === "/ui/" || url.startsWith("/ui?")) && method === "GET") {
      const auth = authorizeUiRequest(req, res, expectedUiToken, true);
      if (!auth.ok) return;
      writeHtml(res, renderTeamWebConsoleHtml(), auth.setCookie ? expectedUiToken : undefined);
      return;
    }

    if (url === "/ui/api/state" && method === "GET") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
      writeJson(res, 200, await orchestrator.getConsoleSnapshotAsync());
      return;
    }

    if (url.startsWith("/avatars/") && method === "GET") {
      if (!authorizeUiRequest(req, res, expectedUiToken, true).ok) return;
      const parsedUrl = new URL(url, "http://127.0.0.1");
      const roleId = safeDecodeURIComponent(parsedUrl.pathname.slice("/avatars/".length));
      if (roleId === null) {
        writeJson(res, 400, { ok: false, error: "invalid_uri_encoding" });
        return;
      }
      const img = orchestrator.getRosterStore().readRoleAvatarImage(roleId);
      if (!img) {
        writeJson(res, 404, { ok: false, error: "avatar_not_found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": img.contentType,
        "Content-Length": img.bytes.length,
        "Cache-Control": "no-store",
      });
      res.end(img.bytes);
      return;
    }

    if (url.startsWith("/ui/api/roles/") && url.endsWith("/avatar") && method === "POST") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
      const roleId = safeDecodeURIComponent(url.slice("/ui/api/roles/".length, -"/avatar".length));
      if (roleId === null) {
        writeJson(res, 400, { ok: false, error: "invalid_uri_encoding" });
        return;
      }
      const raw = await readBoundedBody(req, MAX_UPLOAD_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      try {
        const parsed = JSON.parse(raw) as { dataUrl?: string };
        const dataUrl = typeof parsed.dataUrl === "string" ? parsed.dataUrl.trim() : "";
        const comma = dataUrl.indexOf(",");
        if (!dataUrl.startsWith("data:image/") || comma < 0) {
          writeJson(res, 400, { ok: false, notice: "仅支持 image/* base64 上传" });
          return;
        }
        const bytes = Buffer.from(dataUrl.slice(comma + 1), "base64");
        if (bytes.length > MAX_AVATAR_BYTES) {
          writeJson(res, 413, { ok: false, notice: "头像超过 512 KiB 上限" });
          return;
        }
        await orchestrator.uploadRoleAvatarBytes(roleId, bytes);
        writeJson(res, 200, { ok: true, notice: `已更新 @${roleId} 自定义头像并实时同步` });
      } catch (err) {
        writeJson(res, 400, { ok: false, notice: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
      const parsedUrl = new URL(url, "http://127.0.0.1");
      const page = parsedUrl.searchParams.get("page") ?? "board";
      const a2ui = await orchestrator.getUiSurfaceAsync(page);
      writeJson(res, 200, a2ui);
      return;
    }

    if (url === "/ui/action" && method === "POST") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
      const raw = await readBoundedBody(req, MAX_EVENT_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        writeJson(res, 400, { ok: false, error: "invalid_json" });
        return;
      }
      const outcome = await orchestrator.handleUiAction({
        surfaceId: typeof payload.surfaceId === "string" ? payload.surfaceId : undefined,
        actionId: typeof payload.actionId === "string" ? payload.actionId : undefined,
        dataModel:
          payload.dataModel && typeof payload.dataModel === "object"
            ? (payload.dataModel as Record<string, unknown>)
            : undefined,
      });
      writeJson(res, 200, outcome);
      return;
    }

    if (url === "/bot/event" && method === "POST") {
      if (!authorizeWebhookRequest(req, res, expectedWebhookSecret)) return;
      const raw = await readBoundedBody(req, MAX_EVENT_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      let event: BotInboundEvent;
      try {
        event = JSON.parse(raw) as BotInboundEvent;
      } catch {
        writeJson(res, 400, { ok: false, error: "invalid_json" });
        return;
      }
      if (!event.eventId || !event.conversationId || !event.botId || !event.type) {
        writeJson(res, 400, { ok: false, error: "missing_required_event_fields" });
        return;
      }
      writeJson(res, 202, { ok: true, accepted: true, eventId: event.eventId });
      void orchestrator.handleEvent(event).catch((err) => {
        console.error("[team-bot] unhandled error processing event", event.eventId, err);
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: "not_found" });
  });
}
