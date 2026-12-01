// SPDX-License-Identifier: GPL-3.0-only

import type { Server } from "node:http";
import {
  authorizeUiRequest,
  createSafeHttpServer,
  handleMcpHttpRequest,
  readBoundedBody,
  writeJson,
} from "../../../packages/plugin-core/src/index.ts";
import { LLM_RUNNER_MCP_TOOLS, type LlmRunnerService } from "./llm-runner.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface LlmHttpServerOptions {
  token?: string;
  uiToken?: string;
  serverName?: string;
  serverVersion?: string;
}

export function createLlmMcpServer(service: LlmRunnerService, options: LlmHttpServerOptions = {}): Server {
  const expectedToken = options.token?.trim() || "";
  const expectedUiToken = options.uiToken?.trim() || "";
  const serverName = options.serverName ?? "llm-api-mcp";
  const serverVersion = options.serverVersion ?? "0.1.0";

  return createSafeHttpServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, server: serverName, version: serverVersion, profile: "runner" });
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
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

    await handleMcpHttpRequest(req, res, {
      serverName,
      serverVersion,
      token: expectedToken,
      maxBodyBytes: MAX_BODY_BYTES,
      tools: LLM_RUNNER_MCP_TOOLS,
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
          default:
            throw new Error(`Unknown tool: ${name}`);
        }
      },
    });
  });
}
