// SPDX-License-Identifier: GPL-3.0-only

import { resolveCliBinary, runProbeCommand } from "../discovery.ts";
import type {
  AcpCommandBuildInput,
  AgentCliDriver,
  BuiltCommand,
  CommandBuildInput,
  DriverAvailability,
  DriverEvent,
  ModelDescriptor,
} from "../types.ts";

export class AgyDriver implements AgentCliDriver {
  readonly id = "agy" as const;
  readonly displayName = "Antigravity";
  readonly vendor = "google";
  readonly supportsResume = true;
  readonly supportsNativeSchema = true;
  readonly supportsAcp = true;

  async detect(env: Record<string, string | undefined> = process.env): Promise<DriverAvailability> {
    const cliPath = resolveCliBinary({
      binName: "agy",
      envVar: "TENON_AGY_CLI",
      env,
    });
    if (!cliPath) {
      return {
        driverId: this.id,
        displayName: this.displayName,
        vendor: this.vendor,
        installed: false,
        cliPath: null,
        authStatus: "unknown",
        authDetail: "agy CLI not found in PATH or ~/.local/bin",
        supportsResume: this.supportsResume,
        supportsNativeSchema: this.supportsNativeSchema,
        supportsAcp: this.supportsAcp,
        models: [],
      };
    }

    const res = await runProbeCommand(cliPath, ["models"], { timeoutMs: 8_000, env });
    const combined = `${res.stdout}\n${res.stderr}`;
    let authStatus: DriverAvailability["authStatus"] = "unknown";
    let authDetail = combined.trim().slice(0, 180) || `exit=${res.exitCode}`;
    const models: ModelDescriptor[] = [];

    if (/not logged into antigravity/i.test(combined)) {
      authStatus = "not_authenticated";
      authDetail = "Not logged into Antigravity";
    } else if (res.exitCode === 0) {
      authStatus = "authenticated";
      authDetail = "Antigravity authenticated · ACP v1 supported";
      const seen = new Set<string>();
      for (const rawLine of res.stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const parts = line.split(/\t+|\s{2,}/);
        const id = parts[0]?.trim() || "";
        const label = parts[1]?.trim() || id;
        if (!id || seen.has(id) || !/^[a-z0-9._:/-]+$/i.test(id)) continue;
        seen.add(id);
        models.push({ id, label, provider: "agy" });
      }
    }

    return {
      driverId: this.id,
      displayName: this.displayName,
      vendor: this.vendor,
      installed: true,
      cliPath,
      authStatus,
      authDetail,
      supportsResume: this.supportsResume,
      supportsNativeSchema: this.supportsNativeSchema,
      supportsAcp: this.supportsAcp,
      models,
    };
  }

  async listModels(cliPath: string, env: Record<string, string | undefined> = process.env): Promise<ModelDescriptor[]> {
    const avail = await this.detect({ ...env, TENON_AGY_CLI: cliPath });
    return avail.models;
  }

  buildAcpCommand(input: AcpCommandBuildInput): BuiltCommand {
    const args: string[] = ["acp"];
    if (input.permissionProfile !== "read-only") {
      args.push("--dangerously-skip-permissions");
    }
    if (input.gitCommonDir) {
      args.push("--add-dir", input.gitCommonDir);
    }
    if (input.extraArgs?.length) {
      args.push(...input.extraArgs);
    }
    return {
      command: input.cliPath,
      args,
      nativeSchemaHandled: false,
    };
  }

  buildCommand(input: CommandBuildInput): BuiltCommand {
    const args: string[] = ["-p", input.prompt, "--output-format", "stream-json"];
    if (input.permissionProfile !== "read-only") {
      args.push("--dangerously-skip-permissions");
    }
    if (input.gitCommonDir) {
      args.push("--add-dir", input.gitCommonDir);
    }
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.cliSessionId?.trim()) {
      args.push("--conversation", input.cliSessionId.trim());
    }
    let nativeSchemaHandled = false;
    if (input.outputSchema) {
      args.push("--json-schema", JSON.stringify(input.outputSchema));
      nativeSchemaHandled = true;
    }
    if (input.extraArgs?.length) {
      args.push(...input.extraArgs);
    }
    return {
      command: input.cliPath,
      args,
      nativeSchemaHandled,
    };
  }

  parseLine(line: string): DriverEvent[] {
    let obj: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
      obj = parsed as Record<string, unknown>;
    } catch {
      return [];
    }

    const out: DriverEvent[] = [];
    const stepUpdate =
      obj.step_update && typeof obj.step_update === "object"
        ? (obj.step_update as Record<string, unknown>)
        : null;
    const resultObj =
      obj.result && typeof obj.result === "object" ? (obj.result as Record<string, unknown>) : null;

    const sid =
      typeof obj.conversation_id === "string"
        ? obj.conversation_id
        : typeof resultObj?.conversation_id === "string"
          ? resultObj.conversation_id
          : typeof stepUpdate?.conversation_id === "string"
            ? stepUpdate.conversation_id
            : typeof obj.session_id === "string"
              ? obj.session_id
              : typeof obj.sessionId === "string"
                ? obj.sessionId
                : "";
    if (sid.trim()) out.push({ type: "session", sessionId: sid.trim() });

    // Real agy CLI stream-json format: { event: "init" | "step_update" | "result", ... }
    const event = String(obj.event ?? "");
    if (event === "step_update" && stepUpdate) {
      const stepType = String(stepUpdate.step_type ?? "");
      if (stepType === "agent_response" && typeof stepUpdate.text_delta === "string" && stepUpdate.text_delta) {
        out.push({ type: "text", text: stepUpdate.text_delta });
      } else if (stepType === "thinking" && typeof stepUpdate.text_delta === "string" && stepUpdate.text_delta) {
        out.push({ type: "thinking", text: stepUpdate.text_delta });
      } else if (stepType === "tool_call" || stepType === "tool_use") {
        const tool = typeof stepUpdate.tool_name === "string" ? stepUpdate.tool_name : stepType;
        out.push({ type: "tool_call", tool });
      }
      return out;
    }
    if (event === "result" && resultObj) {
      const status = String(resultObj.status ?? "").toUpperCase();
      if (status === "ERROR" || status === "FAILED" || resultObj.is_error === true) {
        const msg =
          typeof resultObj.error === "string"
            ? resultObj.error
            : typeof resultObj.response === "string"
              ? resultObj.response
              : "Antigravity error";
        out.push({ type: "error", message: msg });
      } else if (resultObj.structured_output && typeof resultObj.structured_output === "object") {
        out.push({ type: "text", text: JSON.stringify(resultObj.structured_output), final: true });
      } else if (typeof resultObj.response === "string" && resultObj.response.trim()) {
        out.push({ type: "text", text: resultObj.response, final: true });
      }
      return out;
    }

    // Legacy / alternate stream-json format: { type: "assistant" | "result" | "text" | "error", ... }
    const type = String(obj.type ?? "");
    if (type === "assistant") {
      const msg = obj.message && typeof obj.message === "object" ? (obj.message as Record<string, unknown>) : null;
      const content = Array.isArray(msg?.content) ? msg.content : [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string" && b.text) {
          out.push({ type: "text", text: b.text });
        } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking) {
          out.push({ type: "thinking", text: b.thinking });
        } else if (b.type === "tool_use" && typeof b.name === "string") {
          out.push({ type: "tool_call", tool: b.name, callId: typeof b.id === "string" ? b.id : undefined });
        }
      }
      return out;
    }
    if (type === "result") {
      if (obj.is_error === true) {
        out.push({ type: "error", message: typeof obj.result === "string" ? obj.result : "Antigravity error" });
      } else if (obj.structured_output && typeof obj.structured_output === "object") {
        out.push({ type: "text", text: JSON.stringify(obj.structured_output), final: true });
      } else if (typeof obj.result === "string" && obj.result.trim()) {
        out.push({ type: "text", text: obj.result, final: true });
      }
      return out;
    }
    if (type === "text" && typeof obj.text === "string" && obj.text) {
      out.push({ type: "text", text: obj.text });
    } else if (type === "error") {
      const msg = typeof obj.message === "string" ? obj.message : "Antigravity error";
      out.push({ type: "error", message: msg });
    }
    return out;
  }
}
