// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const GROUP_TEXT_MAX_BYTES = 32 * 1024;
const DM_TEXT_MAX_BYTES = 4096;

export interface StoredBotMessage {
  id: string;
  senderId: string;
  botId: string;
  conversationId: string;
  replyToMessageId: string | null;
  text: string;
  ts: number;
}

export interface MockHostOptions {
  hostNodeId?: string;
  pluginToken?: string;
  allowedBotIds: string[];
  pluginEventUrl: string;
  onMessage?: (msg: StoredBotMessage) => void;
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      if (over) return;
      total += c.length;
      if (total > maxBytes) {
        over = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!over) resolve(Buffer.concat(chunks).toString("utf8"));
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

export class MockTenonHost {
  private readonly hostNodeId: string;
  private readonly pluginToken: string;
  private readonly allowedBotIds: Set<string>;
  private readonly pluginEventUrl: string;
  private readonly onMessage?: (msg: StoredBotMessage) => void;
  private readonly seenIds = new Set<string>();
  public readonly messages: StoredBotMessage[] = [];
  public outboundEventsCount = 0;
  public readonly server: Server;

  constructor(options: MockHostOptions) {
    this.hostNodeId = options.hostNodeId ?? "mock-desktop-host";
    this.pluginToken = options.pluginToken ?? "";
    this.allowedBotIds = new Set(options.allowedBotIds);
    this.pluginEventUrl = options.pluginEventUrl;
    this.onMessage = options.onMessage;

    this.server = createServer(async (req, res) => {
      const url = req.url ?? "/";
      const method = req.method ?? "GET";

      if (url === "/healthz" && method === "GET") {
        writeJson(res, 200, { ok: true, hostNodeId: this.hostNodeId });
        return;
      }

      if (url === "/v1/bot/send" && method === "POST") {
        if (this.pluginToken) {
          const auth = req.headers.authorization ?? "";
          if (auth !== `Bearer ${this.pluginToken}`) {
            writeJson(res, 401, { ok: false, error: "unauthorized" });
            return;
          }
        }

        const raw = await readBody(req, 128 * 1024);
        if (raw === null) {
          writeJson(res, 413, { ok: false, error: "payload_too_large" });
          return;
        }

        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          writeJson(res, 400, { ok: false, error: "invalid_json" });
          return;
        }

        const botId = typeof body.botId === "string" ? body.botId.trim() : "";
        const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
        const text = typeof body.text === "string" ? body.text : "";
        const idem = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";

        if (!botId || !conversationId || !text.trim() || !idem) {
          writeJson(res, 400, { ok: false, error: "missing_required_fields" });
          return;
        }

        if (!this.allowedBotIds.has(botId)) {
          writeJson(res, 403, { ok: false, error: "bot_id_not_owned", botId });
          return;
        }

        const maxBytes = conversationId.startsWith("group:") ? GROUP_TEXT_MAX_BYTES : DM_TEXT_MAX_BYTES;
        const actualBytes = Buffer.byteLength(text, "utf8");
        if (actualBytes > maxBytes) {
          writeJson(res, 400, {
            ok: false,
            error: "frame_budget_exceeded",
            actualBytes,
            maxBytes,
          });
          return;
        }

        const msgId = `bot-msg-${idem}`;
        if (!this.seenIds.has(msgId)) {
          this.seenIds.add(msgId);
          const stored: StoredBotMessage = {
            id: msgId,
            senderId: `bot:${this.hostNodeId}:${botId}`,
            botId,
            conversationId,
            replyToMessageId: typeof body.replyToMessageId === "string" ? body.replyToMessageId : null,
            text,
            ts: Date.now(),
          };
          this.messages.push(stored);
          this.onMessage?.(stored);
          // Echo Guard: stored bot messages are never fed back into dispatchUserLine.
        }

        writeJson(res, 200, { ok: true, messageId: msgId });
        return;
      }

      writeJson(res, 404, { ok: false, error: "not_found" });
    });
  }

  async listen(port = 0, host = "127.0.0.1"): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(port, host, resolve));
    const addr = this.server.address();
    if (!addr || typeof addr === "string") throw new Error("failed to bind mock host");
    return addr.port;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  async dispatchUserInput(params: {
    conversationId: string;
    senderId: string;
    rawLine: string;
    defaultBotId?: string;
  }): Promise<number> {
    // Echo guard on inbound path too.
    if (params.senderId.startsWith("bot:")) {
      return 204;
    }
    const line = params.rawLine.trim();
    if (!line) return 204;

    let botId = params.defaultBotId ?? "chief";
    let type: "command" | "message" = "message";
    let command: string | null = null;
    let args: string[] | null = null;
    let text = line;

    const mentionMatch = line.match(/^@([a-z0-9-]+)\s+([\s\S]+)$/i);
    if (mentionMatch) {
      botId = mentionMatch[1].toLowerCase();
      text = mentionMatch[2].trim();
    }

    if (text.startsWith("/")) {
      type = "command";
      const parts = text.slice(1).trim().split(/\s+/);
      command = parts[0]?.toLowerCase() ?? "";
      args = parts.slice(1);
    }

    const payload = {
      schemaVersion: 1,
      eventId: `evt-${randomUUID().slice(0, 12)}`,
      type,
      botId,
      conversationId: params.conversationId,
      messageId: `user-msg-${randomUUID().slice(0, 12)}`,
      senderId: params.senderId,
      command,
      args,
      text,
      ts: Date.now(),
    };

    this.outboundEventsCount += 1;
    const response = await fetch(this.pluginEventUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return response.status;
  }
}

async function runRepl(): Promise<void> {
  const port = Number(process.env.MOCK_HOST_PORT ?? "41100");
  const pluginEventUrl = process.env.TEAM_BOT_EVENT_URL ?? "http://127.0.0.1:41301/bot/event";
  const pluginToken = process.env.TENON_PLUGIN_TOKEN ?? "";
  const conversationId = process.env.MOCK_CONV_ID ?? "group:local-dev";

  const host = new MockTenonHost({
    pluginToken,
    allowedBotIds: ["chief", "coder", "reviewer"],
    pluginEventUrl,
    onMessage: (msg) => {
      console.log(`\n[${msg.senderId}] (${msg.conversationId})\n${msg.text}\n`);
      process.stdout.write("> ");
    },
  });

  const bound = await host.listen(port);
  console.log(`[mock-tenon-host] listening on http://127.0.0.1:${bound}/v1/bot/send`);
  console.log(`[mock-tenon-host] forwarding to ${pluginEventUrl} (conv=${conversationId})`);
  console.log(`Try: /bots  |  /use /path/to/repo  |  @chief <task>  |  @coder <task>  |  /stop`);

  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
  rl.prompt();
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (trimmed === ".exit" || trimmed === "quit") {
      rl.close();
      return;
    }
    if (trimmed) {
      try {
        const status = await host.dispatchUserInput({
          conversationId,
          senderId: "phone-user-local",
          rawLine: trimmed,
        });
        if (status !== 202 && status !== 200) {
          console.log(`[mock-tenon-host] plugin returned HTTP ${status}`);
        }
      } catch (err) {
        console.error(`[mock-tenon-host] dispatch failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    rl.prompt();
  });
  rl.on("close", async () => {
    await host.close();
    process.exit(0);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--repl")) {
  void runRepl();
}
