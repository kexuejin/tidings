// SPDX-License-Identifier: GPL-3.0-only

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { BotInboundEvent, BotOutboundMessage, BotSender, TeamOrchestrator } from "./orchestrator.ts";

const MAX_EVENT_BODY_BYTES = 256 * 1024;

export class HttpBotSender implements BotSender {
  private readonly hostBaseUrl: string;
  private readonly pluginToken: string;

  constructor(hostBaseUrl: string, pluginToken = "") {
    this.hostBaseUrl = hostBaseUrl.replace(/\/+$/, "");
    this.pluginToken = pluginToken;
  }

  async send(message: BotOutboundMessage): Promise<void> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.pluginToken) {
      headers.Authorization = `Bearer ${this.pluginToken}`;
    }
    const response = await fetch(`${this.hostBaseUrl}/v1/bot/send`, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/bot/send failed (${response.status}): ${detail || response.statusText}`);
    }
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

export function createTeamBotServer(orchestrator: TeamOrchestrator): Server {
  return createServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, pluginId: "team-bot" });
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      const parsedUrl = new URL(url, "http://127.0.0.1");
      const page = parsedUrl.searchParams.get("page") ?? "board";
      const a2ui = orchestrator.getUiSurface(page);
      writeJson(res, 200, a2ui);
      return;
    }

    if (url === "/ui/action" && method === "POST") {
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

      // Fast ACK: never hold Tenon's HTTP connection open for multi-minute agent runs.
      writeJson(res, 202, { ok: true, accepted: true, eventId: event.eventId });
      void orchestrator.handleEvent(event).catch((err) => {
        console.error("[team-bot] unhandled error processing event", event.eventId, err);
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: "not_found" });
  });
}
