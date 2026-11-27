// SPDX-License-Identifier: GPL-3.0-only

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

const DEFAULT_GEMINI_MODELS: ModelDescriptor[] = [
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", provider: "gemini", favorite: true },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", provider: "gemini" },
];

export class GeminiDriver implements AgentCliDriver {
  readonly id = "gemini" as const;
  readonly displayName = "Gemini CLI";
  readonly vendor = "google";
  readonly supportsResume = true;
  readonly supportsNativeSchema = false;
  readonly supportsAcp = true;

  async detect(env: Record<string, string | undefined> = process.env): Promise<DriverAvailability> {
    const cliPath = resolveCliBinary({
      binName: "gemini",
      envVar: "TENON_GEMINI_CLI",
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
        authDetail: "gemini CLI not found in PATH",
        supportsResume: this.supportsResume,
        supportsNativeSchema: this.supportsNativeSchema,
        supportsAcp: this.supportsAcp,
        models: [],
      };
    }

    const home = env.HOME?.trim() || homedir();
    const hasCredHint =
      Boolean(env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim()) ||
      existsSync(join(home, ".gemini", "oauth_creds.json")) ||
      existsSync(join(home, ".gemini", "settings.json"));
    const ver = await runProbeCommand(cliPath, ["--version"], { timeoutMs: 5_000, env });
    const verClean = ver.stdout.trim().match(/\d+\.\d+[\w.-]*/)?.[0] ?? null;
    return {
      driverId: this.id,
      displayName: this.displayName,
      vendor: this.vendor,
      installed: true,
      cliPath,
      version: verClean ? `v${verClean}` : null,
      authStatus: hasCredHint ? "hint" : "unknown",
      authDetail: hasCredHint
        ? `Gemini CLI ${ver.stdout.trim() || "ready"} (credentials hint present · ACP supported)`
        : `Gemini CLI ${ver.stdout.trim() || "installed"} — sign in via terminal if needed`,
      supportsResume: this.supportsResume,
      supportsNativeSchema: this.supportsNativeSchema,
      supportsAcp: this.supportsAcp,
      models: await this.listModels(),
    };
  }

  async listModels(): Promise<ModelDescriptor[]> {
    return [...DEFAULT_GEMINI_MODELS];
  }

  buildAcpCommand(input: AcpCommandBuildInput): BuiltCommand {
    return {
      command: input.cliPath,
      args: ["--experimental-acp", ...(input.extraArgs ?? [])],
      nativeSchemaHandled: false,
    };
  }

  buildCommand(input: CommandBuildInput): BuiltCommand {
    const args: string[] = ["-p", input.prompt, "-o", "stream-json"];
    if (input.permissionProfile === "read-only") {
      args.push("--approval-mode", "plan");
    } else if (input.permissionProfile === "full-auto") {
      args.push("--approval-mode", "yolo");
    } else {
      args.push("--approval-mode", "auto_edit");
    }
    if (input.model?.trim()) {
      args.push("-m", input.model.trim());
    }
    if (input.cliSessionId?.trim()) {
      args.push("-r", input.cliSessionId.trim());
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
    if (typeof obj.session_id === "string" && obj.session_id.trim()) {
      out.push({ type: "session", sessionId: obj.session_id.trim() });
    }
    const type = String(obj.type ?? "");
    if (type === "message" && obj.role === "assistant") {
      const content = typeof obj.content === "string" ? obj.content : "";
      if (content) out.push({ type: "text", text: content });
      return out;
    }
    if (type === "tool_use") {
      const tool = typeof obj.tool_name === "string" ? obj.tool_name : typeof obj.name === "string" ? obj.name : "tool";
      out.push({ type: "tool_call", tool, callId: typeof obj.tool_id === "string" ? obj.tool_id : undefined });
      return out;
    }
    if (type === "result") {
      if (obj.status === "error") {
        const errMsg = typeof obj.error === "string" ? obj.error : "Gemini CLI failed";
        out.push({ type: "error", message: errMsg });
      } else if (typeof obj.response === "string" && obj.response.trim()) {
        out.push({ type: "text", text: obj.response, final: true });
      }
      return out;
    }
    if (type === "error") {
      const msg = typeof obj.message === "string" ? obj.message : "Gemini CLI error";
      out.push({ type: "error", message: msg });
    }
    return out;
  }
}
