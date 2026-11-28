// SPDX-License-Identifier: GPL-3.0-only

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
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
const UI_COOKIE_NAME = "tenon_ui_token";

export interface TeamBotHttpOptions {
  uiToken?: string;
}

function tokensMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function readCookie(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return "";
}

function isLoopbackOriginAllowed(req: IncomingMessage): boolean {
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite.toLowerCase() === "cross-site") {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return false;
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost" && parsed.hostname !== "[::1]") {
      return false;
    }
    const hostHeader = req.headers.host?.trim();
    if (hostHeader && parsed.host !== hostHeader) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function authorizeUiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  expectedUiToken: string,
  allowQueryToken: boolean,
): { ok: boolean; setCookie: boolean } {
  if (!isLoopbackOriginAllowed(req)) {
    writeJson(res, 403, { ok: false, error: "forbidden_origin", message: "Cross-origin loopback access is forbidden" });
    return { ok: false, setCookie: false };
  }
  if (!expectedUiToken) {
    return { ok: true, setCookie: false };
  }
  const headerVal = req.headers["x-tenon-ui-token"];
  const headerToken = typeof headerVal === "string" ? headerVal.trim() : "";
  if (headerToken && tokensMatch(headerToken, expectedUiToken)) {
    return { ok: true, setCookie: false };
  }
  const cookieToken = readCookie(req.headers.cookie, UI_COOKIE_NAME);
  if (cookieToken && tokensMatch(cookieToken, expectedUiToken)) {
    return { ok: true, setCookie: false };
  }
  if (allowQueryToken) {
    try {
      const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
      const queryToken = parsed.searchParams.get("uiToken")?.trim() ?? "";
      if (queryToken && tokensMatch(queryToken, expectedUiToken)) {
        return { ok: true, setCookie: true };
      }
    } catch {
      // ignore malformed URL
    }
  }
  writeJson(res, 401, { ok: false, error: "unauthorized", message: "Missing or invalid UI token" });
  return { ok: false, setCookie: false };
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

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let exceeded = false;
    req.on("data", (c: Buffer) => {
      if (exceeded) return;
      total += c.length;
      if (total > maxBytes) {
        exceeded = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!exceeded) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function writeHtml(res: ServerResponse, html: string, setUiCookieToken?: string): void {
  const headers: Record<string, string | number> = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
  };
  if (setUiCookieToken) {
    headers["Set-Cookie"] = `${UI_COOKIE_NAME}=${encodeURIComponent(setUiCookieToken)}; HttpOnly; SameSite=Strict; Path=/`;
  }
  res.writeHead(200, headers);
  res.end(html);
}

export function createTeamBotServer(
  orchestrator: TeamOrchestrator,
  options: TeamBotHttpOptions = {},
): Server {
  const expectedUiToken = options.uiToken?.trim() || "";
  return createServer(async (req, res) => {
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
      const roleId = decodeURIComponent(parsedUrl.pathname.slice("/avatars/".length));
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
      const roleId = decodeURIComponent(url.slice("/ui/api/roles/".length, -"/avatar".length));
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
