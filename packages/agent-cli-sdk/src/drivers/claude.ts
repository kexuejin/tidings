// SPDX-License-Identifier: GPL-3.0-only

import { resolveCliBinary, runProbeCommand } from "../discovery.ts";
import type {
  AgentCliDriver,
  BuiltCommand,
  CommandBuildInput,
  DriverAvailability,
  DriverEvent,
  ModelDescriptor,
} from "../types.ts";

const DEFAULT_CLAUDE_MODELS: ModelDescriptor[] = [
  { id: "sonnet", label: "Claude Sonnet (alias)", provider: "claude", favorite: true },
  { id: "opus", label: "Claude Opus (alias)", provider: "claude" },
  { id: "haiku", label: "Claude Haiku (alias)", provider: "claude" },
];

export class ClaudeDriver implements AgentCliDriver {
  readonly id = "claude" as const;
  readonly displayName = "Claude Code";
  readonly vendor = "anthropic";
  readonly supportsResume = true;
  readonly supportsNativeSchema = true;
  readonly supportsAcp = false;

  async detect(env: Record<string, string | undefined> = process.env): Promise<DriverAvailability> {
    const cliPath = resolveCliBinary({
      binName: "claude",
      envVar: "TENON_CLAUDE_CLI",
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
        authDetail: "claude CLI not found in PATH",
        supportsResume: this.supportsResume,
        supportsNativeSchema: this.supportsNativeSchema,
        supportsAcp: this.supportsAcp,
        models: [],
      };
    }

    const probe = await runProbeCommand(cliPath, ["auth", "status"], { timeoutMs: 8_000, env });
    const combined = `${probe.stdout}\n${probe.stderr}`;
    let authStatus: DriverAvailability["authStatus"] = "unknown";
    let authDetail = combined.trim().slice(0, 180) || `exit=${probe.exitCode}`;
    if (/"loggedIn"\s*:\s*true/.test(combined)) {
      authStatus = "authenticated";
      authDetail = "Claude Code authenticated";
    } else if (/"loggedIn"\s*:\s*false/.test(combined)) {
      authStatus = "not_authenticated";
      authDetail = "Not logged in — run `claude auth login`";
    } else if (env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim()) {
      authStatus = "hint";
      authDetail = "ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN present in env";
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
      models: await this.listModels(cliPath, env),
    };
  }

  async listModels(): Promise<ModelDescriptor[]> {
    return [...DEFAULT_CLAUDE_MODELS];
  }

  buildCommand(input: CommandBuildInput): BuiltCommand {
    const args: string[] = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
    ];
    if (input.permissionProfile === "read-only") {
      args.push("--permission-mode", "plan");
    } else if (input.permissionProfile === "workspace-write" || input.permissionProfile === "full-auto") {
      args.push("--permission-mode", "bypassPermissions");
    }
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.cliSessionId?.trim()) {
      args.push("--resume", input.cliSessionId.trim());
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
    if (typeof obj.session_id === "string" && obj.session_id.trim()) {
      out.push({ type: "session", sessionId: obj.session_id.trim() });
    }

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
          out.push({
            type: "tool_call",
            tool: b.name,
            callId: typeof b.id === "string" ? b.id : undefined,
            inputSummary: b.input ? JSON.stringify(b.input).slice(0, 120) : undefined,
          });
        }
      }
      return out;
    }

    if (type === "result") {
      if (obj.is_error === true) {
        const msg = typeof obj.result === "string" ? obj.result : "Claude Code returned error";
        out.push({ type: "error", message: msg });
        return out;
      }
      if (obj.structured_output && typeof obj.structured_output === "object") {
        out.push({ type: "text", text: JSON.stringify(obj.structured_output), final: true });
      } else if (typeof obj.result === "string" && obj.result.trim()) {
        out.push({ type: "text", text: obj.result, final: true });
      }
      return out;
    }

    if (type === "error") {
      const msg = typeof obj.message === "string" ? obj.message : JSON.stringify(obj.error ?? "error");
      out.push({ type: "error", message: msg });
    }
    return out;
  }
}
