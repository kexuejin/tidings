// SPDX-License-Identifier: GPL-3.0-only

import type { IncomingMessage, ServerResponse } from "node:http";
import { readBoundedBody, tokensMatch, writeJson } from "./http-guard.ts";

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_MCP_PROTOCOL_VERSION = "2025-03-26";

export interface McpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpRouterOptions {
  serverName: string;
  serverVersion: string;
  protocolVersion?: string;
  token?: string;
  maxBodyBytes?: number;
  tools: McpToolSpec[];
  callTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function handleMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: McpRouterOptions,
): Promise<void> {
  const expectedToken = options.token?.trim() || "";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const protocolVersion = options.protocolVersion ?? DEFAULT_MCP_PROTOCOL_VERSION;

  if (expectedToken) {
    const auth = req.headers.authorization ?? "";
    const prefix = "Bearer ";
    if (!auth.startsWith(prefix) || !tokensMatch(auth.slice(prefix.length), expectedToken)) {
      writeJson(res, 401, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32001, message: "Unauthorized: invalid or missing Bearer token" },
      });
      return;
    }
  }

  const raw = await readBoundedBody(req, maxBodyBytes);
  if (raw === null) {
    writeJson(res, 413, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: `Request body exceeds ${maxBodyBytes} bytes` },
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
  const rpcMethod = rpc.method;

  if (rpcMethod === "notifications/initialized") {
    res.writeHead(202);
    res.end();
    return;
  }

  if (rpcMethod === "initialize") {
    writeJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: options.serverName, version: options.serverVersion },
      },
    });
    return;
  }

  if (rpcMethod === "ping") {
    writeJson(res, 200, { jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (rpcMethod === "tools/list") {
    writeJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: { tools: options.tools },
    });
    return;
  }

  if (rpcMethod === "tools/call") {
    const params = rpc.params ?? {};
    const name = typeof params.name === "string" ? params.name : "";
    const toolArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const result = await options.callTool(name, toolArgs);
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
    error: { code: -32601, message: `Method not found: ${String(rpcMethod ?? "")}` },
  });
}
