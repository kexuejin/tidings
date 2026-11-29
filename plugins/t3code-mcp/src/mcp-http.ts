// SPDX-License-Identifier: GPL-3.0-only

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { RUNNER_MCP_TOOLS, type RunnerService } from "./runner-service.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_PROTOCOL_VERSION = "2025-03-26";

export interface McpHttpServerOptions {
  host?: string;
  port?: number;
  token?: string;
  serverName?: string;
  serverVersion?: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let exceeded = false;
    req.on("data", (chunk: Buffer) => {
      if (exceeded) return;
      total += chunk.length;
      if (total > maxBytes) {
        exceeded = true;
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!exceeded) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

export function createMcpHttpServer(
  service: RunnerService,
  options: McpHttpServerOptions = {},
): Server {
  const expectedToken = options.token?.trim() || "";
  const serverName = options.serverName ?? "t3code-mcp";
  const serverVersion = options.serverVersion ?? "0.1.0";

  return createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
      console.error(`[t3code-mcp] unhandled HTTP error: ${message}`);
      if (!res.headersSent) {
        try {
          writeJson(res, 500, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32603, message: "Internal server error" },
          });
        } catch {
          // Ignore write failures on already-closed sockets.
        }
      } else if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          // Ignore end failures on already-closed sockets.
        }
      }
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, server: serverName, version: serverVersion, profile: "runner" });
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      writeJson(res, 200, service.getSettingsSurface());
      return;
    }

    if (url === "/ui/action" && method === "POST") {
      const raw = await readBoundedBody(req, MAX_BODY_BYTES);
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
      const outcome = await service.handleUiAction({
        actionId: typeof payload.actionId === "string" ? payload.actionId : undefined,
        dataModel:
          payload.dataModel && typeof payload.dataModel === "object"
            ? (payload.dataModel as Record<string, unknown>)
            : undefined,
      });
      writeJson(res, 200, outcome);
      return;
    }

    if (url !== "/mcp" || method !== "POST") {
      writeJson(res, 404, { error: "not_found", message: `Unsupported route ${method} ${url}` });
      return;
    }

    if (expectedToken) {
      const auth = req.headers.authorization ?? "";
      if (auth !== `Bearer ${expectedToken}`) {
        writeJson(res, 401, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "Unauthorized: invalid or missing Bearer token" },
        });
        return;
      }
    }

    const raw = await readBoundedBody(req, MAX_BODY_BYTES);
    if (raw === null) {
      writeJson(res, 413, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: `Request body exceeds ${MAX_BODY_BYTES} bytes` },
      });
      return;
    }

    let rpc: JsonRpcRequest;
    try {
      rpc = JSON.parse(raw) as JsonRpcRequest;
    } catch {
      writeJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      });
      return;
    }

    const id = rpc.id ?? null;

    if (rpc.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }

    if (rpc.method === "initialize") {
      writeJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version: serverVersion },
        },
      });
      return;
    }

    if (rpc.method === "ping") {
      writeJson(res, 200, { jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (rpc.method === "tools/list") {
      writeJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: { tools: RUNNER_MCP_TOOLS },
      });
      return;
    }

    if (rpc.method === "tools/call") {
      const params = rpc.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const toolArgs =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};

      try {
        let result: Record<string, unknown>;
        switch (name) {
          case "runner_list_targets":
            result = await service.listTargets(toolArgs);
            break;
          case "runner_open_session":
            result = service.openSession(toolArgs);
            break;
          case "runner_start_turn":
            result = service.startTurn(toolArgs);
            break;
          case "runner_poll_job":
            result = service.pollJob(toolArgs);
            break;
          case "runner_cancel_job":
            result = service.cancelJob(toolArgs);
            break;
          default:
            writeJson(res, 200, {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Unknown tool: ${name}` },
            });
            return;
        }

        writeJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result,
            isError: false,
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ error: message }) }],
            isError: true,
          },
        });
      }
      return;
    }

    writeJson(res, 200, {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${rpc.method ?? "<missing>"}` },
    });
  }
}
