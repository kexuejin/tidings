// SPDX-License-Identifier: GPL-3.0-only

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCliBinary, runProbeCommand } from "../discovery.ts";
import type {
  AgentCliDriver,
  BuiltCommand,
  CommandBuildInput,
  DriverAvailability,
  DriverEvent,
  ModelDescriptor,
} from "../types.ts";

export class CodexDriver implements AgentCliDriver {
  readonly id = "codex" as const;
  readonly displayName = "Codex CLI";
  readonly vendor = "openai";
  readonly supportsResume = true;
  readonly supportsNativeSchema = true;
  readonly supportsAcp = false;

  async detect(env: Record<string, string | undefined> = process.env): Promise<DriverAvailability> {
    const cliPath = resolveCliBinary({
      binName: "codex",
      envVar: "TENON_CODEX_CLI",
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
        authDetail: "codex CLI not found in PATH",
        supportsResume: this.supportsResume,
        supportsNativeSchema: this.supportsNativeSchema,
        supportsAcp: this.supportsAcp,
        models: [],
      };
    }

    const probe = await runProbeCommand(cliPath, ["login", "status"], { timeoutMs: 8_000, env });
    const combined = `${probe.stdout}\n${probe.stderr}`;
    let authStatus: DriverAvailability["authStatus"] = "unknown";
    if (/not\s+logged\s+in/i.test(combined)) {
      authStatus = "not_authenticated";
    } else if (/logged\s+in/i.test(combined)) {
      authStatus = "authenticated";
    }

    const models = await this.listModels(cliPath, env);
    return {
      driverId: this.id,
      displayName: this.displayName,
      vendor: this.vendor,
      installed: true,
      cliPath,
      authStatus,
      authDetail: combined.trim().slice(0, 180) || `exit=${probe.exitCode}`,
      supportsResume: this.supportsResume,
      supportsNativeSchema: this.supportsNativeSchema,
      supportsAcp: this.supportsAcp,
      models,
    };
  }

  async listModels(cliPath: string, env: Record<string, string | undefined> = process.env): Promise<ModelDescriptor[]> {
    const out: ModelDescriptor[] = [];
    const seen = new Set<string>();
    const push = (id: string, label?: string, favorite = false) => {
      const clean = id.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push({ id: clean, label: label || clean, provider: "codex", favorite });
    };

    const res = await runProbeCommand(cliPath, ["debug", "models"], { timeoutMs: 8_000, env });
    if (res.exitCode === 0 && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout) as unknown;
        const arr = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown[] }).models)
            ? (parsed as { models: unknown[] }).models
            : [];
        for (const item of arr) {
          if (typeof item === "string") push(item);
          else if (item && typeof item === "object") {
            const rec = item as Record<string, unknown>;
            const slug = String(rec.slug ?? rec.id ?? rec.model ?? "").trim();
            const label = String(rec.display_name ?? rec.name ?? slug).trim();
            if (slug) push(slug, label);
          }
        }
      } catch {
        for (const line of res.stdout.split(/\r?\n/)) {
          const clean = line.trim().split(/\s+/)[0];
          if (clean && /^[a-z0-9._:/-]+$/i.test(clean)) push(clean);
        }
      }
    }
    if (out.length === 0) {
      push("gpt-5.3-codex", "GPT-5.3 Codex", true);
      push("o3", "o3");
    }
    return out;
  }

  buildCommand(input: CommandBuildInput): BuiltCommand {
    const cleanupFiles: string[] = [];
    const args: string[] = ["exec"];
    let nativeSchemaHandled = false;

    if (input.cliSessionId?.trim()) {
      args.push("resume", input.cliSessionId.trim(), "--json");
      if (input.model?.trim()) {
        args.push("--model", input.model.trim());
      }
      if (input.extraArgs?.length) args.push(...input.extraArgs);
      args.push(input.prompt);
      return { command: input.cliPath, args, nativeSchemaHandled: false };
    }

    args.push("--json", "--skip-git-repo-check");
    if (input.permissionProfile === "read-only") {
      args.push("--sandbox", "read-only");
    } else if (input.permissionProfile === "full-auto") {
      args.push("--dangerously-bypass-approvals-and-sandbox");
    } else {
      args.push("--sandbox", "workspace-write");
    }
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.outputSchema) {
      const dir = join(tmpdir(), "agent-cli-sdk-schemas");
      mkdirSync(dir, { recursive: true });
      const schemaPath = join(dir, `codex-${randomBytes(6).toString("hex")}.json`);
      writeFileSync(schemaPath, JSON.stringify(input.outputSchema, null, 2), "utf8");
      args.push("--output-schema", schemaPath);
      cleanupFiles.push(schemaPath);
      nativeSchemaHandled = true;
    }
    if (input.extraArgs?.length) {
      args.push(...input.extraArgs);
    }
    args.push(input.prompt);

    return {
      command: input.cliPath,
      args,
      cleanupFiles,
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
    const type = String(obj.type ?? "");
    if (type === "thread.started" && typeof obj.thread_id === "string" && obj.thread_id.trim()) {
      out.push({ type: "session", sessionId: obj.thread_id.trim() });
      return out;
    }

    if (type === "item.started" || type === "item.completed") {
      const item = obj.item && typeof obj.item === "object" ? (obj.item as Record<string, unknown>) : null;
      const itemType = String(item?.type ?? "");
      if (type === "item.completed" && (itemType === "agent_message" || itemType === "message")) {
        const text = typeof item?.text === "string" ? item.text : "";
        if (text) out.push({ type: "text", text, final: true });
      } else if (itemType === "reasoning" && typeof item?.text === "string" && item.text) {
        out.push({ type: "thinking", text: item.text });
      } else if (itemType === "command_execution" || itemType === "mcp_tool_call" || itemType === "file_change") {
        const summary = typeof item?.command === "string" ? item.command.slice(0, 120) : itemType;
        out.push({ type: "tool_call", tool: itemType, inputSummary: summary });
      }
      return out;
    }

    if (type === "turn.failed" || type === "error") {
      const errObj = obj.error && typeof obj.error === "object" ? (obj.error as Record<string, unknown>) : null;
      const msg =
        typeof errObj?.message === "string"
          ? errObj.message
          : typeof obj.message === "string"
            ? obj.message
            : "Codex execution failed";
      out.push({ type: "error", message: msg });
    }
    return out;
  }
}
