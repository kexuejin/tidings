// SPDX-License-Identifier: GPL-3.0-only

import { readFileSync, statSync } from "node:fs";

export interface McpServerConfig {
  transport: "streamable-http";
  url: string;
  headers?: Record<string, string>;
  profile?: string;
}

export interface McpConfigFile {
  mcpServers: Record<string, McpServerConfig>;
}

export interface RunnerClient {
  listServerIds(): string[];
  callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>>;
}

function isRetryableMcpTransportError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = `${err.message} ${String((err as { cause?: unknown }).cause ?? "")}`.toLowerCase();
  return msg.includes("econnrefused") || msg.includes("fetch failed") || msg.includes("socket hang up");
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

export class HttpMcpClient implements RunnerClient {
  private servers: Record<string, McpServerConfig>;
  private readonly configPath?: string;
  private lastMtimeMs = -1;
  private rpcId = 1;

  constructor(config: McpConfigFile, configPath?: string) {
    this.servers = { ...config.mcpServers };
    this.configPath = configPath;
    if (configPath) {
      try {
        this.lastMtimeMs = statSync(configPath).mtimeMs;
      } catch {
        // Ignore if configPath is not yet on disk.
      }
    }
  }

  private reloadIfChanged(force = false): boolean {
    if (!this.configPath) return false;
    try {
      const mtimeMs = statSync(this.configPath).mtimeMs;
      if (!force && mtimeMs === this.lastMtimeMs) return false;
      const parsed = JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<McpConfigFile>;
      if (parsed && parsed.mcpServers && typeof parsed.mcpServers === "object") {
        this.servers = { ...parsed.mcpServers };
        this.lastMtimeMs = mtimeMs;
        return true;
      }
    } catch {
      // Keep last known good config if file is mid-update or unreadable.
    }
    return false;
  }

  listServerIds(): string[] {
    this.reloadIfChanged(false);
    return Object.keys(this.servers);
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30000,
  ): Promise<Record<string, unknown>> {
    this.reloadIfChanged(false);
    try {
      return await this.callToolOnce(serverId, toolName, args, timeoutMs);
    } catch (err) {
      const isAuthFailure = err instanceof Error && err.message.includes("HTTP 401");
      if (!this.configPath || (!isAuthFailure && !isRetryableMcpTransportError(err))) {
        throw err;
      }
      await sleepMs(200);
      this.reloadIfChanged(true);
      return await this.callToolOnce(serverId, toolName, args, timeoutMs);
    }
  }

  private async callToolOnce(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const server = this.servers[serverId];
    if (!server) {
      throw new Error(`MCP server "${serverId}" is not configured`);
    }

    const id = this.rpcId++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(server.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(server.headers ?? {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: {
            name: toolName,
            arguments: args,
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(`MCP server "${serverId}" HTTP ${response.status}: ${errText || response.statusText}`);
      }

      const body = (await response.json()) as {
        error?: { code?: number; message?: string };
        result?: {
          isError?: boolean;
          structuredContent?: Record<string, unknown>;
          content?: Array<{ type?: string; text?: string }>;
        };
      };

      if (body.error) {
        throw new Error(`MCP RPC error (${body.error.code ?? "unknown"}): ${body.error.message ?? "failed"}`);
      }

      const result = body.result;
      if (!result) {
        throw new Error(`MCP server "${serverId}" returned empty result for ${toolName}`);
      }

      if (result.isError) {
        const detail = result.content?.[0]?.text ?? "tool returned isError=true";
        throw new Error(`MCP tool ${serverId}/${toolName} error: ${detail}`);
      }

      if (result.structuredContent && typeof result.structuredContent === "object") {
        return result.structuredContent;
      }

      const textPayload = result.content?.find((c) => typeof c.text === "string")?.text;
      if (textPayload) {
        const parsed = JSON.parse(textPayload) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      }

      throw new Error(`MCP tool ${serverId}/${toolName} returned non-object payload`);
    } finally {
      clearTimeout(timer);
    }
  }
}
