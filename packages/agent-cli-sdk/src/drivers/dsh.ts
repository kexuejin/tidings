// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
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

/**
 * Resolves DEEPSEEK_API_KEY from environment first, then ~/.dsh/.credentials.yaml.
 * Value is only ever injected into child process env and never echoed into logs or prompts.
 */
export function resolveDshApiKey(env: Record<string, string | undefined> = process.env): string | null {
  const fromEnv = env.DEEPSEEK_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const home = env.HOME?.trim() || homedir();
  const credFile = join(home, ".dsh", ".credentials.yaml");
  if (!existsSync(credFile)) return null;
  try {
    const raw = readFileSync(credFile, "utf8");
    const m = raw.match(/^\s*DEEPSEEK_API_KEY\s*:\s*["']?([^\s"'\r\n#]+)["']?/m);
    return m?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

export function parseDshModelSpec(
  model: string,
  defaultProvider = "dsh-opencode-go",
): { provider: string; model: string } {
  const clean = model.trim();
  if (clean.startsWith("[")) {
    try {
      const parsed = JSON.parse(clean);
      if (Array.isArray(parsed) && parsed.length >= 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
        return {
          provider: parsed[0].trim() || defaultProvider,
          model: parsed[1].trim(),
        };
      }
    } catch {
      // fall through
    }
  }
  return { provider: defaultProvider, model: clean };
}

export function writeDshModelPatchFile(model: string, provider = "dsh-opencode-go"): string {
  const spec = parseDshModelSpec(model, provider);
  const dir = join(tmpdir(), "agent-cli-sdk-dsh-patches");
  mkdirSync(dir, { recursive: true });
  const key = `${spec.provider}::${spec.model}`;
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 16);
  const filePath = join(dir, `model-${digest}.yml`);
  const content = [
    "- id: agent-default-model",
    "  config:",
    `    provider: ${spec.provider}`,
    `    model: ${spec.model}`,
    "    reasoningEffort: high",
    "",
  ].join("\n");
  if (!existsSync(filePath) || readFileSync(filePath, "utf8") !== content) {
    writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
  }
  return filePath;
}

export class DshDriver implements AgentCliDriver {
  readonly id = "dsh" as const;
  readonly displayName = "DeepSeek Harness";
  readonly vendor = "deepseek";
  readonly supportsResume = true;
  readonly supportsNativeSchema = false;
  readonly supportsAcp = true;

  private buildEnvOverrides(env: Record<string, string | undefined>): Record<string, string> {
    const envOverrides: Record<string, string> = {};
    const apiKey = resolveDshApiKey(env);
    if (apiKey && !env.DEEPSEEK_API_KEY) {
      envOverrides.DEEPSEEK_API_KEY = apiKey;
    }
    return envOverrides;
  }

  async detect(env: Record<string, string | undefined> = process.env): Promise<DriverAvailability> {
    const cliPath = resolveCliBinary({
      binName: "dsh",
      envVar: "TENON_DSH_CLI",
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
        authDetail: "dsh CLI not found in PATH or ~/.local/bin",
        supportsResume: this.supportsResume,
        supportsNativeSchema: this.supportsNativeSchema,
        supportsAcp: this.supportsAcp,
        models: [],
      };
    }

    const key = resolveDshApiKey(env);
    const home = env.HOME?.trim() || homedir();
    const credFileExists = existsSync(join(home, ".dsh", ".credentials.yaml"));
    const hasAnyCredHint = Boolean(key || env.OPENCODE_API_KEY?.trim() || credFileExists);
    const acpProbe = await probeAcpCapabilities({
      command: cliPath,
      args: ["--profile", "acp"],
      provider: this.id,
      env,
      envOverrides: this.buildEnvOverrides(env),
      timeoutMs: 8_000,
    });
    const models = acpProbe.ok && acpProbe.models.length > 0 ? acpProbe.models : await this.listModels(cliPath, env);
    const acpNote = acpProbe.ok ? ` · ACP v${acpProbe.protocolVersion ?? 1} (${models.length} models)` : "";

    return {
      driverId: this.id,
      displayName: this.displayName,
      vendor: this.vendor,
      installed: true,
      cliPath,
      version: acpProbe.agentVersion ? `v${acpProbe.agentVersion.replace(/^v/i, "")}` : null,
      authStatus: hasAnyCredHint ? "hint" : "not_authenticated",
      authDetail: key
        ? `DEEPSEEK_API_KEY resolved${acpNote}`
        : credFileExists
          ? `~/.dsh/.credentials.yaml present (DSH multi-provider)${acpNote}`
          : `No credentials found in env or ~/.dsh/.credentials.yaml${acpNote}`,
      supportsResume: this.supportsResume,
      supportsNativeSchema: this.supportsNativeSchema,
      supportsAcp: this.supportsAcp,
      models,
    };
  }

  async listModels(cliPath: string, env: Record<string, string | undefined> = process.env): Promise<ModelDescriptor[]> {
    // Primary authoritative source: ACP `session/new` returns all configured providers & models (e.g. 30+ models)
    const acpProbe = await probeAcpCapabilities({
      command: cliPath,
      args: ["--profile", "acp"],
      provider: this.id,
      env,
      envOverrides: this.buildEnvOverrides(env),
      timeoutMs: 8_000,
    });
    if (acpProbe.ok && acpProbe.models.length > 0) {
      return acpProbe.models;
    }

    // Fallback: parse default model from headless config dump
    const out: ModelDescriptor[] = [];
    const seen = new Set<string>();
    const push = (id: string, label?: string, favorite = false) => {
      const clean = id.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push({ id: clean, label: label || clean, provider: "dsh", favorite });
    };

    const dump = await runProbeCommand(cliPath, ["--profile", "headless", "--dump-config"], {
      timeoutMs: 8_000,
      env,
    });
    if (dump.exitCode === 0 && dump.stdout) {
      const block = dump.stdout.match(/id:\s*agent-default-model[\s\S]{0,400}/);
      const modelMatch = block?.[0].match(/^\s*model:\s*['"]?([^\s'"\r\n]+)['"]?/m);
      if (modelMatch?.[1]) {
        push(modelMatch[1], `${modelMatch[1]} (默认)`, true);
      }
    }
    push("deepseek-chat", "DeepSeek Chat");
    push("deepseek-reasoner", "DeepSeek Reasoner");
    return out;
  }

  buildAcpCommand(input: AcpCommandBuildInput): BuiltCommand {
    return {
      command: input.cliPath,
      args: ["--profile", "acp", ...(input.extraArgs ?? [])],
      envOverrides: this.buildEnvOverrides(input.env),
      nativeSchemaHandled: false,
    };
  }

  buildCommand(input: CommandBuildInput): BuiltCommand {
    const args: string[] = [];
    // `--patch` MUST precede `--profile headless` (launcher-level flag)
    if (input.model?.trim()) {
      const patchFile = writeDshModelPatchFile(input.model.trim());
      args.push("--patch", patchFile);
    }
    args.push("--profile", "headless", "--json");
    if (input.permissionProfile === "read-only") {
      args.push("--permission-mode", "read-only", "--approval-policy", "never");
    } else if (input.permissionProfile === "workspace-write" || input.permissionProfile === "full-auto") {
      args.push("--permission-mode", "workspace-write", "--approval-policy", "never");
    }
    if (input.gitCommonDir) {
      args.push("--add-dir", input.gitCommonDir);
    }
    if (input.cliSessionId?.trim()) {
      args.push("--session-id", input.cliSessionId.trim());
    }
    if (input.extraArgs?.length) {
      args.push(...input.extraArgs);
    }
    args.push(input.prompt);

    const envOverrides: Record<string, string> = {};
    const apiKey = resolveDshApiKey(input.env);
    if (apiKey && !input.env.DEEPSEEK_API_KEY) {
      envOverrides.DEEPSEEK_API_KEY = apiKey;
    }

    return {
      command: input.cliPath,
      args,
      envOverrides,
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

    const type = String(obj.type ?? "");
    const out: DriverEvent[] = [];

    if (type === "session" && typeof obj.sessionId === "string" && obj.sessionId.trim()) {
      out.push({ type: "session", sessionId: obj.sessionId.trim() });
      return out;
    }
    if (typeof obj.sessionId === "string" && obj.sessionId.trim()) {
      out.push({ type: "session", sessionId: obj.sessionId.trim() });
    }

    if (type === "thinking") {
      const text = typeof obj.text === "string" ? obj.text : "";
      if (text) out.push({ type: "thinking", text });
      return out;
    }

    if (type === "text" || type === "final") {
      const text = typeof obj.text === "string" ? obj.text : "";
      if (text) out.push({ type: "text", text, final: type === "final" });
      return out;
    }

    if (type === "tool_call") {
      const tool = typeof obj.tool === "string" ? obj.tool : "tool";
      const callId = typeof obj.callId === "string" ? obj.callId : undefined;
      const inputSummary =
        obj.input && typeof obj.input === "object" ? JSON.stringify(obj.input).slice(0, 120) : undefined;
      out.push({ type: "tool_call", tool, callId, inputSummary });
      return out;
    }

    if (type === "status" && obj.phase === "turn_end") {
      const reason = obj.reason && typeof obj.reason === "object" ? (obj.reason as Record<string, unknown>) : null;
      if (reason?.kind === "error") {
        const errObj = reason.error && typeof reason.error === "object" ? (reason.error as Record<string, unknown>) : null;
        const msg =
          typeof errObj?.message === "string" && errObj.message.trim()
            ? errObj.message.trim()
            : "dsh turn ended with error";
        out.push({ type: "error", message: msg });
      }
      return out;
    }

    if (type === "error") {
      const msg = typeof obj.message === "string" ? obj.message : typeof obj.error === "string" ? obj.error : "";
      if (msg) out.push({ type: "error", message: msg });
    }
    return out;
  }
}
