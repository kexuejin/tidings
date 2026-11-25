// SPDX-License-Identifier: GPL-3.0-only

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

export class HttpMcpClient implements RunnerClient {
  private readonly servers: Record<string, McpServerConfig>;
  private rpcId = 1;

  constructor(config: McpConfigFile) {
    this.servers = { ...config.mcpServers };
  }

  listServerIds(): string[] {
    return Object.keys(this.servers);
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30000,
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
