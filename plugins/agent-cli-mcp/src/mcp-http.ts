// SPDX-License-Identifier: GPL-3.0-only

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AGENT_CLI_MCP_TOOLS, type AgentCliRunnerService } from "./runner-service.ts";
import { renderAgentCliConfigHtml } from "./web-config.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_PROTOCOL_VERSION = "2025-03-26";
const UI_COOKIE_NAME = "tenon_ui_token";

export interface AgentCliHttpOptions {
  token?: string;
  uiToken?: string;
  serverName?: string;
  serverVersion?: string;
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

export function createAgentCliMcpServer(
  service: AgentCliRunnerService,
  options: AgentCliHttpOptions = {},
): Server {
  const expectedToken = options.token?.trim() || "";
  const expectedUiToken = options.uiToken?.trim() || "";
  const serverName = options.serverName ?? "agent-cli-mcp";
  const serverVersion = options.serverVersion ?? "0.1.0";

  return createServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, server: serverName, version: serverVersion, profile: "runner" });
      return;
    }

    if ((url === "/ui" || url === "/ui/" || url.startsWith("/ui?")) && method === "GET") {
      const auth = authorizeUiRequest(req, res, expectedUiToken, true);
      if (!auth.ok) return;
      writeHtml(res, renderAgentCliConfigHtml(), auth.setCookie ? expectedUiToken : undefined);
      return;
    }

    if (url === "/ui/api/state" && method === "GET") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
      writeJson(res, 200, await service.getConsoleState(false));
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
      await service.refreshCatalog(false);
      writeJson(res, 200, service.getSettingsSurface());
      return;
    }

    if (url === "/ui/action" && method === "POST") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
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
      if (!tokensMatch(auth, `Bearer ${expectedToken}`)) {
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
      writeJson(res, 200, { jsonrpc: "2.0", id, result: { tools: AGENT_CLI_MCP_TOOLS } });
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
          case "runner_switch_driver":
            result = service.switchDriver(toolArgs);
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
          },
        });
      } catch (err) {
        writeJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          },
        });
      }
      return;
    }

    writeJson(res, 200, {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${String(rpc.method)}` },
    });
  });
}
