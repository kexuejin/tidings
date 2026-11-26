// SPDX-License-Identifier: GPL-3.0-only

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { LLM_RUNNER_MCP_TOOLS, type LlmRunnerService } from "./llm-runner.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_PROTOCOL_VERSION = "2025-03-26";

export interface LlmHttpServerOptions {
  token?: string;
  serverName?: string;
  serverVersion?: string;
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

export function createLlmMcpServer(service: LlmRunnerService, options: LlmHttpServerOptions = {}): Server {
  const expectedToken = options.token?.trim() || "";
  const serverName = options.serverName ?? "llm-api-mcp";
  const serverVersion = options.serverVersion ?? "0.1.0";

  return createServer(async (req, res) => {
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
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        writeJson(res, 400, { ok: false, error: "invalid_json" });
        return;
      }
      const outcome = await service.handleUiAction({
        actionId: typeof body.actionId === "string" ? body.actionId : undefined,
        dataModel:
          body.dataModel && typeof body.dataModel === "object"
            ? (body.dataModel as Record<string, unknown>)
            : undefined,
      });
      writeJson(res, 200, outcome);
      return;
    }

    if (url !== "/mcp" || method !== "POST") {
      writeJson(res, 404, { error: "not_found" });
      return;
    }

    if (expectedToken) {
      const auth = req.headers.authorization ?? "";
      if (auth !== `Bearer ${expectedToken}`) {
        writeJson(res, 401, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "Unauthorized" },
        });
        return;
      }
    }

    const raw = await readBoundedBody(req, MAX_BODY_BYTES);
    if (raw === null) {
      writeJson(res, 413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Body too large" } });
      return;
    }

    let rpc: { id?: string | number | null; method?: string; params?: Record<string, unknown> };
    try {
      rpc = JSON.parse(raw) as { id?: string | number | null; method?: string; params?: Record<string, unknown> };
    } catch {
      writeJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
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
    if (rpc.method === "tools/list") {
      writeJson(res, 200, { jsonrpc: "2.0", id, result: { tools: LLM_RUNNER_MCP_TOOLS } });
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
            result = await service.listTargets();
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
            writeJson(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } });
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
        writeJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) }],
            isError: true,
          },
        });
      }
      return;
    }
    writeJson(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${rpc.method}` } });
  });
}
