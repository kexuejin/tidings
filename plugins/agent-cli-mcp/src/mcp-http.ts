// SPDX-License-Identifier: GPL-3.0-only

import type { Server } from "node:http";
import {
  authorizeUiRequest,
  createSafeHttpServer,
  handleMcpHttpRequest,
  readBoundedBody,
  writeHtml,
  writeJson,
} from "../../../packages/plugin-core/src/index.ts";
import { AGENT_CLI_MCP_TOOLS, type AgentCliRunnerService } from "./runner-service.ts";
import { renderAgentCliConfigHtml } from "./web-config.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface AgentCliHttpOptions {
  token?: string;
  uiToken?: string;
  serverName?: string;
  serverVersion?: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function createAgentCliMcpServer(
  service: AgentCliRunnerService,
  options: AgentCliHttpOptions = {},
): Server {
  const expectedToken = options.token?.trim() || "";
  const expectedUiToken = options.uiToken?.trim() || "";
  const serverName = options.serverName ?? "agent-cli-mcp";
  const serverVersion = options.serverVersion ?? "0.1.0";

  return createSafeHttpServer(async (req, res) => {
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

    await handleMcpHttpRequest(req, res, {
      serverName,
      serverVersion,
      token: expectedToken,
      maxBodyBytes: MAX_BODY_BYTES,
      tools: AGENT_CLI_MCP_TOOLS,
      callTool: async (name, toolArgs) => {
        switch (name) {
          case "runner_list_targets":
            return service.listTargets();
          case "runner_open_session":
            return service.openSession(toolArgs);
          case "runner_start_turn":
            return service.startTurn(toolArgs);
          case "runner_poll_job":
            return service.pollJob(toolArgs);
          case "runner_cancel_job":
            return service.cancelJob(toolArgs);
          case "runner_switch_driver":
            return service.switchDriver(toolArgs);
          default:
            throw new Error(`Unknown tool: ${name}`);
        }
      },
    });
  });
}
