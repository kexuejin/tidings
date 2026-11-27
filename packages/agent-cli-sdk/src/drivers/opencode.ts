// SPDX-License-Identifier: GPL-3.0-only

import { probeAcpCapabilities } from "../acp.ts";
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

export class OpenCodeDriver implements AgentCliDriver {
  readonly id = "opencode" as const;
  readonly displayName = "OpenCode";
  readonly vendor = "opencode";
  readonly supportsResume = true;
  readonly supportsNativeSchema = false;
  readonly supportsAcp = true;

  async detect(env: Record<string, string | undefined> = process.env): Promise<DriverAvailability> {
    const cliPath = resolveCliBinary({
      binName: "opencode",
      envVar: "TENON_OPENCODE_CLI",
      extraHomeRelativeDirs: [".opencode/bin"],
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
        authDetail: "opencode CLI not found in PATH or ~/.opencode/bin",
        supportsResume: this.supportsResume,
        supportsNativeSchema: this.supportsNativeSchema,
        supportsAcp: this.supportsAcp,
        models: [],
      };
    }

    const auth = await runProbeCommand(cliPath, ["auth", "list"], { timeoutMs: 8_000, env });
    const combined = `${auth.stdout}\n${auth.stderr}`.trim();
    let authStatus: DriverAvailability["authStatus"] = "unknown";
    if (/stored/i.test(combined)) {
      authStatus = "hint";
    } else if (!combined && auth.exitCode === 0) {
      authStatus = "not_authenticated";
    }
    const models = await this.listModels(cliPath, env);
    return {
      driverId: this.id,
      displayName: this.displayName,
      vendor: this.vendor,
      installed: true,
      cliPath,
      authStatus,
      authDetail: combined.slice(0, 180) || (authStatus === "not_authenticated" ? "No stored credentials" : "Ready (ACP v1)"),
      supportsResume: this.supportsResume,
      supportsNativeSchema: this.supportsNativeSchema,
      supportsAcp: this.supportsAcp,
      models,
    };
  }

  async listModels(cliPath: string, env: Record<string, string | undefined> = process.env): Promise<ModelDescriptor[]> {
    const acpProbe = await probeAcpCapabilities({
      command: cliPath,
      args: ["acp"],
      provider: this.id,
      env,
      timeoutMs: 8_000,
    });
    if (acpProbe.ok && acpProbe.models.length > 0) {
      return acpProbe.models;
    }

    const out: ModelDescriptor[] = [];
    const seen = new Set<string>();
    const res = await runProbeCommand(cliPath, ["models"], { timeoutMs: 10_000, env });
    if (res.exitCode === 0 && res.stdout) {
      for (const rawLine of res.stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const parts = line.split(/\t+|\s{2,}/);
        const id = parts[0]?.trim() || "";
        const label = parts[1]?.trim() || id;
        if (!id || seen.has(id) || !/^[a-z0-9._:/-]+$/i.test(id)) continue;
        seen.add(id);
        out.push({ id, label, provider: "opencode" });
      }
    }
    return out;
  }

  buildAcpCommand(input: AcpCommandBuildInput): BuiltCommand {
    return {
      command: input.cliPath,
      args: ["acp", ...(input.extraArgs ?? [])],
      nativeSchemaHandled: false,
    };
  }

  buildCommand(input: CommandBuildInput): BuiltCommand {
    const args: string[] = ["run", "--standalone", "--auto", "--format", "json"];
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.cliSessionId?.trim()) {
      args.push("--session", input.cliSessionId.trim());
    }
    if (input.extraArgs?.length) {
      args.push(...input.extraArgs);
    }
    args.push(input.prompt);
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
    const sid =
      typeof obj.sessionID === "string"
        ? obj.sessionID
        : typeof obj.sessionId === "string"
          ? obj.sessionId
          : typeof obj.session_id === "string"
            ? obj.session_id
            : "";
    if (sid.trim()) out.push({ type: "session", sessionId: sid.trim() });

    const type = String(obj.type ?? "");
    const part = obj.part && typeof obj.part === "object" ? (obj.part as Record<string, unknown>) : null;
    if (type === "text") {
      const text = typeof part?.text === "string" ? part.text : typeof obj.text === "string" ? obj.text : "";
      if (text) out.push({ type: "text", text });
      return out;
    }
    if (type === "tool_use" || type === "tool_call") {
      const tool = typeof part?.tool === "string" ? part.tool : typeof obj.tool === "string" ? obj.tool : "tool";
      out.push({ type: "tool_call", tool });
      return out;
    }
    if (type === "error") {
      const errObj = obj.error && typeof obj.error === "object" ? (obj.error as Record<string, unknown>) : null;
      const msg =
        typeof errObj?.message === "string"
          ? errObj.message
          : typeof obj.message === "string"
            ? obj.message
            : "OpenCode error";
      out.push({ type: "error", message: msg });
    }
    return out;
  }
}
