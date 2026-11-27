// SPDX-License-Identifier: GPL-3.0-only

import { spawn, type ChildProcess } from "node:child_process";
import { delimiter } from "node:path";
import { tmpdir } from "node:os";
import { buildSearchPathDirs, resolveCliBinary } from "./discovery.ts";
import type { ProcessRunResult, SpawnedDriverRun } from "./process.ts";
import type {
  AgentCliDriver,
  BuiltCommand,
  DriverAvailability,
  DriverEvent,
  DriverId,
  ModelDescriptor,
  PermissionProfile,
} from "./types.ts";

export interface AcpProbeResult {
  ok: boolean;
  protocolVersion?: number;
  agentName?: string;
  agentVersion?: string;
  supportsResume: boolean;
  supportsLoadSession: boolean;
  models: ModelDescriptor[];
  error?: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
  method?: string;
  params?: Record<string, unknown>;
}

const MAX_STDERR_CHARS = 8_000;

function terminateProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
  const killTimer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 1_500);
  killTimer.unref();
}

function extractTextFromAcpContent(content: unknown): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(extractTextFromAcpContent).filter(Boolean).join("");
  }
  if (typeof content === "object") {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (obj.content !== undefined) return extractTextFromAcpContent(obj.content);
  }
  return "";
}

/**
 * Parses model descriptors from an ACP `session/new` or `session/resume` response.
 * Supports both grouped `configOptions` (e.g. DeepSeek Harness multi-provider groups),
 * flat `configOptions` (e.g. OpenCode), and legacy `models.availableModels` (e.g. Antigravity).
 */
export function parseAcpModelsFromSessionResult(
  result: Record<string, unknown> | undefined,
  provider: string,
): { models: ModelDescriptor[]; modelConfigId: string | null; currentValue: string | null } {
  const out: ModelDescriptor[] = [];
  const seen = new Set<string>();
  let modelConfigId: string | null = null;
  let currentValue: string | null = null;

  const push = (id: string, label: string, group?: string, favorite = false) => {
    const clean = id.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push({
      id: clean,
      label: label.trim() || clean,
      provider,
      ...(group ? { group } : {}),
      ...(favorite ? { favorite: true } : {}),
    });
  };

  if (!result || typeof result !== "object") {
    return { models: out, modelConfigId, currentValue };
  }

  const configOptions = Array.isArray(result.configOptions) ? result.configOptions : [];
  const modelOpt = configOptions.find((item) => {
    if (!item || typeof item !== "object") return false;
    const rec = item as Record<string, unknown>;
    return rec.category === "model" || rec.id === "model";
  }) as Record<string, unknown> | undefined;

  if (modelOpt) {
    modelConfigId = typeof modelOpt.id === "string" ? modelOpt.id : "model";
    currentValue = typeof modelOpt.currentValue === "string" ? modelOpt.currentValue : null;
    const rawOptions = Array.isArray(modelOpt.options) ? modelOpt.options : [];
    for (const entry of rawOptions) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      if (Array.isArray(rec.options)) {
        const groupName = typeof rec.name === "string" ? rec.name.trim() : typeof rec.group === "string" ? rec.group.trim() : "";
        for (const sub of rec.options) {
          if (!sub || typeof sub !== "object") continue;
          const s = sub as Record<string, unknown>;
          const val = typeof s.value === "string" ? s.value : "";
          const name = typeof s.name === "string" ? s.name.trim() : val;
          if (!val) continue;
          const label = groupName ? `${groupName} · ${name}` : name;
          push(val, label, groupName || undefined, val === currentValue);
        }
      } else if (typeof rec.value === "string") {
        const val = rec.value;
        const name = typeof rec.name === "string" ? rec.name.trim() : val;
        push(val, name, undefined, val === currentValue);
      }
    }
  }

  const modelsObj =
    result.models && typeof result.models === "object" ? (result.models as Record<string, unknown>) : null;
  if (modelsObj) {
    const curModelId = typeof modelsObj.currentModelId === "string" ? modelsObj.currentModelId : null;
    if (!currentValue && curModelId) currentValue = curModelId;
    const avail = Array.isArray(modelsObj.availableModels) ? modelsObj.availableModels : [];
    for (const entry of avail) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const id = typeof rec.modelId === "string" ? rec.modelId : typeof rec.id === "string" ? rec.id : "";
      const name = typeof rec.name === "string" ? rec.name.trim() : id;
      if (id) push(id, name, undefined, id === curModelId);
    }
  }

  return { models: out, modelConfigId, currentValue };
}

/**
 * Resolves a user-provided model string (which may be a bare model ID like `deepseek-v4.1-flash`,
 * a display name, or an exact ACP option value like `["dsh-opencode-go","deepseek-v4.1-flash"]`)
 * against the options announced by the ACP server.
 */
export function resolveAcpModelValue(
  requestedModel: string,
  models: ModelDescriptor[],
): string {
  const req = requestedModel.trim();
  if (!req || models.length === 0) return req;

  // 1. Exact ID match
  const exact = models.find((m) => m.id === req);
  if (exact) return exact.id;

  // 2. JSON-tuple second element match (e.g. ["dsh-opencode-go","deepseek-v4.1-flash"])
  for (const m of models) {
    if (m.id.startsWith("[")) {
      try {
        const tuple = JSON.parse(m.id);
        if (Array.isArray(tuple) && tuple.length >= 2 && String(tuple[1]) === req) {
          return m.id;
        }
      } catch {
        // ignore non-JSON
      }
    }
  }

  // 3. Suffix match after '/' (e.g. provider/model)
  const suffixMatch = models.find((m) => m.id.endsWith(`/${req}`));
  if (suffixMatch) return suffixMatch.id;

  // 4. Case-insensitive label match
  const lower = req.toLowerCase();
  const labelMatch = models.find((m) => m.label.toLowerCase() === lower || m.id.toLowerCase() === lower);
  if (labelMatch) return labelMatch.id;

  return req;
}

function pickPermissionOptionId(
  options: Array<Record<string, unknown>>,
  permissionProfile: PermissionProfile,
  toolCall: Record<string, unknown> | null,
): string | null {
  if (!options.length) return null;
  const byKind = (kind: string) =>
    options.find((o) => String(o.kind ?? "").toLowerCase() === kind);
  const optionIdOf = (o: Record<string, unknown> | undefined) =>
    o && typeof o.optionId === "string" ? o.optionId : null;

  if (permissionProfile === "read-only") {
    const toolKind = String(toolCall?.kind ?? "").toLowerCase();
    const isReadOnlyTool = toolKind === "read" || toolKind === "search" || toolKind === "fetch" || toolKind === "think";
    if (!isReadOnlyTool) {
      return (
        optionIdOf(byKind("reject_once")) ??
        optionIdOf(byKind("reject_always")) ??
        optionIdOf(options.find((o) => /reject|deny|cancel/i.test(String(o.optionId ?? o.name ?? "")))) ??
        optionIdOf(options[0])
      );
    }
  }

  if (permissionProfile === "full-auto" || permissionProfile === "workspace-write") {
    return (
      optionIdOf(byKind("allow_always")) ??
      optionIdOf(byKind("allow_once")) ??
      optionIdOf(options.find((o) => /allow|approve/i.test(String(o.optionId ?? o.name ?? "")))) ??
      optionIdOf(options[0])
    );
  }

  return (
    optionIdOf(byKind("allow_once")) ??
    optionIdOf(byKind("allow_always")) ??
    optionIdOf(options[0])
  );
}

class AcpRpcConnection {
  private readonly child: ChildProcess;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  private lineBuffer = "";
  private stderrBuf = "";
  private closed = false;
  private readonly onNotification?: (method: string, params: Record<string, unknown>) => void;
  private readonly onServerRequest?: (id: number | string, method: string, params: Record<string, unknown>) => void;

  constructor(params: {
    command: string;
    args: string[];
    cwd: string;
    env?: Record<string, string | undefined>;
    envOverrides?: Record<string, string>;
    onNotification?: (method: string, params: Record<string, unknown>) => void;
    onServerRequest?: (id: number | string, method: string, params: Record<string, unknown>) => void;
  }) {
    this.onNotification = params.onNotification;
    this.onServerRequest = params.onServerRequest;

    const searchDirs = buildSearchPathDirs(params.env ?? process.env, [".opencode/bin"]);
    const childEnv: NodeJS.ProcessEnv = {
      ...(params.env ?? process.env),
      ...(params.envOverrides ?? {}),
      PATH: searchDirs.join(delimiter),
      NO_COLOR: "1",
      CI: "1",
    };

    this.child = spawn(params.command, params.args, {
      cwd: params.cwd,
      env: childEnv,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.child.stdout?.on("data", (chunk: Buffer) => {
      this.lineBuffer += chunk.toString("utf8");
      let nl = this.lineBuffer.indexOf("\n");
      while (nl >= 0) {
        const line = this.lineBuffer.slice(0, nl).trim();
        this.lineBuffer = this.lineBuffer.slice(nl + 1);
        if (line) this.handleLine(line);
        nl = this.lineBuffer.indexOf("\n");
      }
    });

    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrBuf += chunk.toString("utf8");
      if (this.stderrBuf.length > MAX_STDERR_CHARS) {
        this.stderrBuf = this.stderrBuf.slice(-MAX_STDERR_CHARS);
      }
    });

    this.child.on("error", (err) => {
      this.rejectAllPending(err);
    });

    this.child.on("close", (code) => {
      this.closed = true;
      if (this.lineBuffer.trim()) {
        this.handleLine(this.lineBuffer.trim());
        this.lineBuffer = "";
      }
      const tail = this.stderrBuf.trim();
      const msg = tail ? `ACP process exited (${code}): ${tail.slice(-300)}` : `ACP process exited with code ${code}`;
      this.rejectAllPending(new Error(msg));
    });
  }

  get stderrTail(): string {
    return this.stderrBuf.trim();
  }

  private rejectAllPending(err: Error): void {
    for (const { reject } of this.pending.values()) {
      reject(err);
    }
    this.pending.clear();
  }

  private handleLine(line: string): void {
    let msg: JsonRpcResponse;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      msg = parsed as JsonRpcResponse;
    } catch {
      return;
    }

    // Response to our request
    if (msg.id !== undefined && !msg.method) {
      const numericId = typeof msg.id === "number" ? msg.id : Number(msg.id);
      const entry = this.pending.get(numericId);
      if (!entry) return;
      this.pending.delete(numericId);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || `ACP error ${msg.error.code ?? ""}`));
      } else {
        entry.resolve((msg.result ?? {}) as Record<string, unknown>);
      }
      return;
    }

    // Server -> Client request (has both id and method)
    if (msg.id !== undefined && msg.method) {
      if (this.onServerRequest) {
        this.onServerRequest(msg.id, msg.method, (msg.params ?? {}) as Record<string, unknown>);
      } else {
        this.sendError(msg.id, -32601, `Method not supported: ${msg.method}`);
      }
      return;
    }

    // Server -> Client notification (method without id)
    if (msg.method) {
      this.onNotification?.(msg.method, (msg.params ?? {}) as Record<string, unknown>);
    }
  }

  request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new Error(`ACP connection already closed before ${method}`));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.child.stdin?.write(payload, "utf8");
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n", "utf8");
    } catch {
      // ignore closed pipe
    }
  }

  sendResult(id: number | string, result: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n", "utf8");
    } catch {
      // ignore closed pipe
    }
  }

  sendError(id: number | string, code: number, message: string): void {
    if (this.closed) return;
    try {
      this.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n", "utf8");
    } catch {
      // ignore closed pipe
    }
  }

  dispose(): void {
    if (!this.closed) {
      try {
        this.child.stdin?.end();
      } catch {
        // ignore
      }
    }
    terminateProcessGroup(this.child);
  }
}

/**
 * Probes an ACP v1 stdio agent (`initialize` + `session/new`) to discover its protocol capabilities
 * and authoritative live model catalog, then cleanly terminates the probe process.
 */
export async function probeAcpCapabilities(params: {
  command: string;
  args: string[];
  provider: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
  envOverrides?: Record<string, string>;
  timeoutMs?: number;
}): Promise<AcpProbeResult> {
  const timeoutMs = params.timeoutMs ?? 8_000;
  const conn = new AcpRpcConnection({
    command: params.command,
    args: params.args,
    cwd: params.cwd ?? tmpdir(),
    env: params.env,
    envOverrides: params.envOverrides,
  });

  let timer: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      conn.dispose();
      reject(new Error(`ACP probe timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();
  });

  try {
    const result = await Promise.race([
      (async () => {
        const init = await conn.request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "agent-cli-sdk", version: "0.1.0" },
        });
        const caps =
          init.agentCapabilities && typeof init.agentCapabilities === "object"
            ? (init.agentCapabilities as Record<string, unknown>)
            : {};
        const sessCaps =
          caps.sessionCapabilities && typeof caps.sessionCapabilities === "object"
            ? (caps.sessionCapabilities as Record<string, unknown>)
            : {};
        const agentInfo =
          init.agentInfo && typeof init.agentInfo === "object"
            ? (init.agentInfo as Record<string, unknown>)
            : {};

        const sessionRes = await conn.request("session/new", {
          cwd: params.cwd ?? tmpdir(),
          mcpServers: [],
        });
        const { models } = parseAcpModelsFromSessionResult(sessionRes, params.provider);

        return {
          ok: true,
          protocolVersion: typeof init.protocolVersion === "number" ? init.protocolVersion : 1,
          agentName: typeof agentInfo.name === "string" ? agentInfo.name : undefined,
          agentVersion: typeof agentInfo.version === "string" ? agentInfo.version : undefined,
          supportsResume: Boolean(sessCaps.resume),
          supportsLoadSession: Boolean(caps.loadSession),
          models,
        } satisfies AcpProbeResult;
      })(),
      timeoutPromise,
    ]);
    return result;
  } catch (err) {
    return {
      ok: false,
      supportsResume: false,
      supportsLoadSession: false,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer) clearTimeout(timer);
    conn.dispose();
  }
}

/**
 * Executes a single turn over ACP v1 JSON-RPC 2.0 stdio:
 * `initialize` -> `session/resume` (or `session/load` / `session/new`) ->
 * optional `session/set_config_option` (model) -> `session/prompt`
 * with live streaming `session/update` events, automatic `session/request_permission` handling,
 * and true `session/cancel` + POSIX process-group cancellation.
 */
export function spawnAcpTurn(params: {
  built: BuiltCommand;
  provider: string;
  cwd: string;
  prompt: string;
  model?: string | null;
  cliSessionId?: string | null;
  permissionProfile: PermissionProfile;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  onEvent?: (event: DriverEvent) => void;
}): SpawnedDriverRun {
  let cancelled = false;
  let timedOut = false;
  let activeSessionId: string | null = null;
  let lastError: string | null = null;
  let lastTool: string | null = null;
  let lastProgress: string | null = null;
  const deltaChunks: string[] = [];

  const emit = (ev: DriverEvent) => {
    params.onEvent?.(ev);
    if (ev.type === "session" && ev.sessionId) activeSessionId = ev.sessionId;
    else if (ev.type === "tool_call") {
      lastTool = ev.tool;
      lastProgress = ev.inputSummary ? `${ev.tool}: ${ev.inputSummary}` : `Running ${ev.tool}`;
    } else if (ev.type === "status") {
      lastProgress = ev.message;
    } else if (ev.type === "error") {
      lastError = ev.message;
    }
  };

  const conn = new AcpRpcConnection({
    command: params.built.command,
    args: params.built.args,
    cwd: params.cwd,
    env: params.env,
    envOverrides: params.built.envOverrides,
    onNotification: (method, nParams) => {
      if (method !== "session/update") return;
      const update =
        nParams.update && typeof nParams.update === "object"
          ? (nParams.update as Record<string, unknown>)
          : null;
      if (!update) return;
      const kind = String(update.sessionUpdate ?? "");

      if (kind === "agent_message_chunk") {
        const text = extractTextFromAcpContent(update.content);
        if (text) {
          deltaChunks.push(text);
          emit({ type: "text", text });
        }
      } else if (kind === "agent_thought_chunk") {
        const text = extractTextFromAcpContent(update.content);
        if (text) {
          emit({ type: "thinking", text });
        }
      } else if (kind === "tool_call" || kind === "tool_call_update") {
        const toolName =
          typeof update.title === "string" && update.title.trim()
            ? update.title.trim()
            : typeof update.kind === "string" && update.kind.trim()
              ? update.kind.trim()
              : "tool";
        const callId = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
        const status = typeof update.status === "string" ? update.status : undefined;
        const rawInput =
          update.rawInput && typeof update.rawInput === "object"
            ? JSON.stringify(update.rawInput).slice(0, 120)
            : status;
        emit({ type: "tool_call", tool: toolName, callId, inputSummary: rawInput });
      }
    },
    onServerRequest: (id, method, rParams) => {
      if (method === "session/request_permission") {
        const options = Array.isArray(rParams.options)
          ? (rParams.options.filter((o) => o && typeof o === "object") as Array<Record<string, unknown>>)
          : [];
        const toolCall =
          rParams.toolCall && typeof rParams.toolCall === "object"
            ? (rParams.toolCall as Record<string, unknown>)
            : null;
        const chosenId = pickPermissionOptionId(options, params.permissionProfile, toolCall);
        if (chosenId) {
          conn.sendResult(id, { outcome: { outcome: "selected", optionId: chosenId } });
        } else {
          conn.sendResult(id, { outcome: { outcome: "cancelled" } });
        }
        return;
      }
      conn.sendError(id, -32601, `Client method not implemented: ${method}`);
    },
  });

  const timeoutMs = params.timeoutMs ?? 600_000;
  const timeoutTimer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          if (activeSessionId) {
            conn.notify("session/cancel", { sessionId: activeSessionId });
          }
          conn.dispose();
        }, timeoutMs)
      : null;
  timeoutTimer?.unref();

  const promise = (async (): Promise<ProcessRunResult> => {
    try {
      emit({ type: "status", message: "ACP handshake" });
      const init = await conn.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "agent-cli-sdk", version: "0.1.0" },
      });

      const caps =
        init.agentCapabilities && typeof init.agentCapabilities === "object"
          ? (init.agentCapabilities as Record<string, unknown>)
          : {};
      const sessCaps =
        caps.sessionCapabilities && typeof caps.sessionCapabilities === "object"
          ? (caps.sessionCapabilities as Record<string, unknown>)
          : {};

      let sessionRes: Record<string, unknown> | null = null;
      if (params.cliSessionId?.trim()) {
        const requestedSid = params.cliSessionId.trim();
        if (sessCaps.resume) {
          try {
            sessionRes = await conn.request("session/resume", {
              sessionId: requestedSid,
              cwd: params.cwd,
              mcpServers: [],
            });
            if (!sessionRes.sessionId) sessionRes.sessionId = requestedSid;
          } catch {
            sessionRes = null;
          }
        } else if (caps.loadSession) {
          try {
            sessionRes = await conn.request("session/load", {
              sessionId: requestedSid,
              cwd: params.cwd,
              mcpServers: [],
            });
            if (!sessionRes.sessionId) sessionRes.sessionId = requestedSid;
          } catch {
            sessionRes = null;
          }
        }
      }

      if (!sessionRes) {
        sessionRes = await conn.request("session/new", {
          cwd: params.cwd,
          mcpServers: [],
        });
      }

      const sid = typeof sessionRes.sessionId === "string" ? sessionRes.sessionId.trim() : "";
      if (sid) {
        emit({ type: "session", sessionId: sid });
      }
      if (!activeSessionId) {
        throw new Error("ACP server did not return a sessionId");
      }

      if (params.model?.trim()) {
        const { models, modelConfigId, currentValue } = parseAcpModelsFromSessionResult(
          sessionRes,
          params.provider,
        );
        const resolvedModel = resolveAcpModelValue(params.model.trim(), models);
        if (resolvedModel && resolvedModel !== currentValue) {
          if (modelConfigId) {
            await conn.request("session/set_config_option", {
              sessionId: activeSessionId,
              configId: modelConfigId,
              value: resolvedModel,
            });
          } else if (sessionRes.models) {
            await conn.request("session/set_model", {
              sessionId: activeSessionId,
              modelId: resolvedModel,
            });
          }
        }
      }

      emit({ type: "status", message: "ACP turn running" });
      await conn.request("session/prompt", {
        sessionId: activeSessionId,
        prompt: [{ type: "text", text: params.prompt }],
      });

      const finalText = deltaChunks.join("").trim();
      return {
        exitCode: 0,
        cancelled,
        timedOut,
        stdoutText: finalText,
        finalText,
        stderrTail: conn.stderrTail,
        cliSessionId: activeSessionId,
        lastError,
        lastTool,
        lastProgress,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!cancelled && !timedOut) {
        lastError = msg;
        emit({ type: "error", message: msg });
      }
      const finalText = deltaChunks.join("").trim();
      return {
        exitCode: cancelled ? 130 : 1,
        cancelled,
        timedOut,
        stdoutText: finalText,
        finalText,
        stderrTail: conn.stderrTail || msg,
        cliSessionId: activeSessionId,
        lastError: lastError ?? msg,
        lastTool,
        lastProgress,
      };
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      conn.dispose();
    }
  })();

  return {
    cancel: () => {
      if (cancelled) return false;
      cancelled = true;
      if (activeSessionId) {
        conn.notify("session/cancel", { sessionId: activeSessionId });
      }
      conn.dispose();
      return true;
    },
    promise,
  };
}

/**
 * Convenience factory allowing external SDK consumers to register ANY third-party
 * ACP v1 stdio agent in a few lines of code.
 */
export function createAcpDriver(options: {
  id: DriverId;
  displayName: string;
  vendor: string;
  binName: string;
  acpArgs: string[];
  envVar?: string;
  extraHomeRelativeDirs?: string[];
}): AgentCliDriver {
  return {
    id: options.id,
    displayName: options.displayName,
    vendor: options.vendor,
    supportsResume: true,
    supportsNativeSchema: false,
    supportsAcp: true,
    async detect(env = process.env): Promise<DriverAvailability> {
      const cliPath = resolveCliBinary({
        binName: options.binName,
        envVar: options.envVar,
        extraHomeRelativeDirs: options.extraHomeRelativeDirs,
        env,
      });
      if (!cliPath) {
        return {
          driverId: options.id,
          displayName: options.displayName,
          vendor: options.vendor,
          installed: false,
          cliPath: null,
          authStatus: "unknown",
          authDetail: `${options.binName} CLI not found in PATH`,
          supportsResume: true,
          supportsNativeSchema: false,
          supportsAcp: true,
          models: [],
        };
      }
      const probe = await probeAcpCapabilities({
        command: cliPath,
        args: options.acpArgs,
        provider: options.id,
        env,
      });
      return {
        driverId: options.id,
        displayName: options.displayName,
        vendor: options.vendor,
        installed: true,
        cliPath,
        authStatus: probe.ok ? "authenticated" : "unknown",
        authDetail: probe.ok
          ? `ACP v${probe.protocolVersion ?? 1} (${probe.agentName ?? options.id}) · ${probe.models.length} models`
          : probe.error || "ACP probe failed",
        supportsResume: probe.supportsResume || probe.supportsLoadSession,
        supportsNativeSchema: false,
        supportsAcp: true,
        models: probe.models,
      };
    },
    async listModels(cliPath, env = process.env): Promise<ModelDescriptor[]> {
      const probe = await probeAcpCapabilities({
        command: cliPath,
        args: options.acpArgs,
        provider: options.id,
        env,
      });
      return probe.models;
    },
    buildAcpCommand(input) {
      return {
        command: input.cliPath,
        args: [...options.acpArgs, ...(input.extraArgs ?? [])],
        nativeSchemaHandled: false,
      };
    },
    buildCommand(input) {
      return {
        command: input.cliPath,
        args: [...options.acpArgs, ...(input.extraArgs ?? [])],
        nativeSchemaHandled: false,
      };
    },
    parseLine() {
      return [];
    },
  };
}
