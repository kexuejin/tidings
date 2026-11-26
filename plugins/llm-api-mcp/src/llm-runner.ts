// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { LlmConfigStore, maskApiKey, type LlmProviderPreset } from "./config-store.ts";

const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type JobStatus = "running" | "done" | "waiting_human" | "failed" | "cancelled";

interface LlmSessionRow {
  sessionId: string;
  model: string | null;
  systemPrompt: string | null;
  createdAt: number;
  updatedAt: number;
}

interface LlmJobRecord {
  jobId: string;
  sessionId: string;
  status: JobStatus;
  text: string | null;
  structuredOutput: unknown;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export const LLM_RUNNER_MCP_TOOLS = [
  {
    name: "runner_list_targets",
    description: "Check LLM API endpoint liveness and list configured model target.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "runner_open_session",
    description: "Create a persistent conversational session (no directory required).",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        target: { type: "string" },
        provider: { type: "string" },
        model: { type: "string" },
        title: { type: "string" },
        systemPrompt: { type: "string" },
      },
    },
  },
  {
    name: "runner_start_turn",
    description: "Start an asynchronous LLM completion turn in an existing session.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        prompt: { type: "string" },
        outputSchema: { type: "object" },
      },
      required: ["sessionId", "prompt"],
    },
  },
  {
    name: "runner_poll_job",
    description: "Poll the status and output of a previously started LLM job.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"],
    },
  },
  {
    name: "runner_cancel_job",
    description: "Abort an in-flight LLM HTTP request and cancel the job.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"],
    },
  },
] as const;

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        // Fall through.
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export class LlmRunnerService {
  private readonly configStore: LlmConfigStore;
  private readonly db: DatabaseSync;
  private readonly jobs = new Map<string, LlmJobRecord>();
  private readonly controllers = new Map<string, AbortController>();
  private lastUiStatus = "Configure any OpenAI-compatible API or local Ollama endpoint";
  private lastUiTone: "muted" | "success" | "danger" = "muted";
  private closed = false;

  constructor(configStore: LlmConfigStore, dbPath = ":memory:") {
    this.configStore = configStore;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS llm_sessions (
        session_id TEXT PRIMARY KEY,
        model TEXT,
        system_prompt TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS llm_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        ts INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.closed = true;
    for (const ac of this.controllers.values()) {
      ac.abort();
    }
    this.controllers.clear();
    this.db.close();
  }

  async listTargets(): Promise<Record<string, unknown>> {
    const cfg = this.configStore.get();
    const probe = await this.probeEndpoint();
    return {
      healthy: probe.ok,
      detail: probe.detail,
      profile: "runner",
      backend: "llm-api",
      targets: [
        {
          id: "default",
          label: `${cfg.provider}: ${cfg.model}`,
          provider: cfg.provider,
          model: cfg.model,
        },
      ],
    };
  }

  openSession(args: Record<string, unknown>): Record<string, unknown> {
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : null;
    const systemPrompt =
      typeof args.systemPrompt === "string" && args.systemPrompt.trim() ? args.systemPrompt.trim() : null;
    const sessionId = `llm_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO llm_sessions (session_id, model, system_prompt, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(sessionId, model, systemPrompt, now, now);

    const cfg = this.configStore.get();
    return {
      sessionId,
      meta: {
        scratch: true,
        provider: cfg.provider,
        model: model ?? cfg.model,
        baseUrl: cfg.baseUrl,
      },
    };
  }

  startTurn(args: Record<string, unknown>): Record<string, unknown> {
    const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
    const prompt = typeof args.prompt === "string" ? args.prompt : "";
    if (!sessionId) throw new Error("runner_start_turn requires 'sessionId'");
    if (!prompt.trim()) throw new Error("runner_start_turn requires non-empty 'prompt'");

    const session = this.loadSession(sessionId);
    if (!session) throw new Error(`unknown sessionId: ${sessionId}`);

    const outputSchema =
      args.outputSchema && typeof args.outputSchema === "object" && !Array.isArray(args.outputSchema)
        ? (args.outputSchema as Record<string, unknown>)
        : undefined;

    const jobId = `llmjob_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const job: LlmJobRecord = {
      jobId,
      sessionId,
      status: "running",
      text: null,
      structuredOutput: null,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.jobs.set(jobId, job);

    const ac = new AbortController();
    this.controllers.set(jobId, ac);

    void this.executeCompletion(job, session, prompt, outputSchema, ac);

    return { jobId, sessionId, status: "running" };
  }

  pollJob(args: Record<string, unknown>): Record<string, unknown> {
    const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!jobId) throw new Error("runner_poll_job requires 'jobId'");
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`unknown jobId: ${jobId}`);
    return {
      jobId: job.jobId,
      sessionId: job.sessionId,
      status: job.status,
      text: job.text,
      structuredOutput: job.structuredOutput,
      question: null,
      externalRef: null,
      worktreePath: null,
      branch: null,
      error: job.error,
    };
  }

  cancelJob(args: Record<string, unknown>): Record<string, unknown> {
    const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!jobId) throw new Error("runner_cancel_job requires 'jobId'");
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`unknown jobId: ${jobId}`);
    const wasRunning = job.status === "running";
    const ac = this.controllers.get(jobId);
    if (ac) {
      ac.abort();
      this.controllers.delete(jobId);
    }
    if (wasRunning) {
      job.status = "cancelled";
      job.finishedAt = Date.now();
    }
    return {
      jobId,
      cancelled: true,
      wasRunning,
      backendStopGuaranteed: true,
      externalRef: null,
    };
  }

  getSettingsSurface(): unknown[] {
    const cfg = this.configStore.get();
    return [
      {
        createSurface: {
          surfaceId: "llm-api-settings",
          catalogId: A2UI_CATALOG_ID,
          rootId: "root",
        },
      },
      {
        updateComponents: {
          surfaceId: "llm-api-settings",
          components: [
            {
              id: "root",
              component: "Column",
              children: ["status_card", "endpoint_card", "model_card", "actions_row"],
            },
            {
              id: "status_card",
              component: "Card",
              title: "LLM API Runner",
              children: ["status_text", "key_kv"],
            },
            { id: "status_text", component: "Text", text: { path: "/status" }, style: "caption", tone: this.lastUiTone },
            { id: "key_kv", component: "KeyValue", label: "API Key Status", value: { path: "/apiKeyStatus" } },
            {
              id: "endpoint_card",
              component: "Card",
              title: "Endpoint & Credentials",
              children: ["sel_provider", "inp_base_url", "inp_api_key"],
            },
            {
              id: "sel_provider",
              component: "Select",
              label: "Provider Preset",
              bindingPath: "provider",
              options: [
                { value: "openai", label: "OpenAI Compatible" },
                { value: "ollama", label: "Local Ollama" },
                { value: "custom", label: "Custom" },
              ],
              defaultValue: cfg.provider,
            },
            {
              id: "inp_base_url",
              component: "TextInput",
              label: "Base URL",
              bindingPath: "baseUrl",
              placeholder: "https://api.openai.com/v1 or http://127.0.0.1:11434/v1",
              defaultValue: cfg.baseUrl,
            },
            {
              id: "inp_api_key",
              component: "TextInput",
              label: "API Key (leave blank to keep, enter CLEAR to remove)",
              bindingPath: "apiKeyInput",
              placeholder: "sk-... (stored 0600, never echoed back)",
              defaultValue: "",
            },
            {
              id: "model_card",
              component: "Card",
              title: "Model & Generation",
              children: ["inp_model", "inp_temp", "inp_sys"],
            },
            {
              id: "inp_model",
              component: "TextInput",
              label: "Model ID",
              bindingPath: "model",
              placeholder: "gpt-4.1-mini / deepseek-chat / qwen2.5:14b",
              defaultValue: cfg.model,
            },
            {
              id: "inp_temp",
              component: "TextInput",
              label: "Temperature (0.0 - 2.0)",
              bindingPath: "temperature",
              defaultValue: String(cfg.temperature),
            },
            {
              id: "inp_sys",
              component: "TextInput",
              label: "Default System Prompt (optional)",
              bindingPath: "systemPrompt",
              defaultValue: cfg.systemPrompt,
            },
            {
              id: "actions_row",
              component: "Row",
              children: ["btn_save", "btn_test"],
            },
            { id: "btn_save", component: "Button", label: "Save Settings", actionId: "save_settings", tone: "primary" },
            { id: "btn_test", component: "Button", label: "Test Connection", actionId: "test_connection", tone: "muted" },
          ],
        },
      },
      {
        updateDataModel: {
          surfaceId: "llm-api-settings",
          value: {
            status: this.lastUiStatus,
            apiKeyStatus: maskApiKey(cfg.apiKey),
            provider: cfg.provider,
            baseUrl: cfg.baseUrl,
            apiKeyInput: "",
            model: cfg.model,
            temperature: String(cfg.temperature),
            systemPrompt: cfg.systemPrompt,
          },
        },
      },
    ];
  }

  async handleUiAction(payload: {
    actionId?: string;
    dataModel?: Record<string, unknown>;
  }): Promise<{ ok: boolean; notice: string; a2ui: unknown[] }> {
    const actionId = typeof payload.actionId === "string" ? payload.actionId.trim() : "";
    const data = payload.dataModel && typeof payload.dataModel === "object" ? payload.dataModel : {};

    if (actionId === "save_settings") {
      try {
        const providerRaw = typeof data.provider === "string" ? data.provider.trim() : undefined;
        const provider: LlmProviderPreset | undefined =
          providerRaw === "openai" || providerRaw === "ollama" || providerRaw === "custom" ? providerRaw : undefined;
        const apiKeyInput = typeof data.apiKeyInput === "string" ? data.apiKeyInput.trim() : "";
        const apiKeyPatch =
          apiKeyInput === "CLEAR" ? { apiKey: "" } : apiKeyInput.length > 0 ? { apiKey: apiKeyInput } : {};
        const tempNum = typeof data.temperature === "string" || typeof data.temperature === "number"
          ? Number(data.temperature)
          : undefined;

        this.configStore.update({
          ...(provider ? { provider } : {}),
          ...(typeof data.baseUrl === "string" ? { baseUrl: data.baseUrl } : {}),
          ...(typeof data.model === "string" ? { model: data.model } : {}),
          ...(tempNum !== undefined && Number.isFinite(tempNum) ? { temperature: tempNum } : {}),
          ...(typeof data.systemPrompt === "string" ? { systemPrompt: data.systemPrompt } : {}),
          ...apiKeyPatch,
        });
        this.lastUiStatus = "Settings saved (0600)";
        this.lastUiTone = "success";
      } catch (err) {
        this.lastUiStatus = `Invalid settings: ${err instanceof Error ? err.message : String(err)}`;
        this.lastUiTone = "danger";
      }
      return { ok: this.lastUiTone === "success", notice: this.lastUiStatus, a2ui: this.getSettingsSurface() };
    }

    if (actionId === "test_connection") {
      const probe = await this.probeEndpoint();
      this.lastUiStatus = probe.ok ? `Connected: ${probe.detail}` : `Connection failed: ${probe.detail}`;
      this.lastUiTone = probe.ok ? "success" : "danger";
      return { ok: probe.ok, notice: this.lastUiStatus, a2ui: this.getSettingsSurface() };
    }

    return { ok: true, notice: "Refreshed", a2ui: this.getSettingsSurface() };
  }

  private async probeEndpoint(): Promise<{ ok: boolean; detail: string }> {
    const cfg = this.configStore.get();
    const headers: Record<string, string> = {};
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    try {
      const res = await fetch(`${cfg.baseUrl}/models`, { method: "GET", headers, signal: ac.signal });
      if (!res.ok) {
        return { ok: false, detail: `HTTP ${res.status} from ${cfg.baseUrl}/models` };
      }
      const parsed = (await res.json().catch(() => null)) as { data?: unknown[] } | null;
      const count = Array.isArray(parsed?.data) ? parsed.data.length : 0;
      return { ok: true, detail: `${cfg.baseUrl} reachable (${count} models listed)` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  private async executeCompletion(
    job: LlmJobRecord,
    session: LlmSessionRow,
    prompt: string,
    outputSchema: Record<string, unknown> | undefined,
    ac: AbortController,
  ): Promise<void> {
    const cfg = this.configStore.get();
    const model = session.model ?? cfg.model;
    const history = this.loadHistory(session.sessionId, cfg.maxHistoryMessages);
    const messages: ChatMessage[] = [];
    const sys = session.systemPrompt || cfg.systemPrompt;
    if (sys) messages.push({ role: "system", content: sys });
    if (outputSchema) {
      messages.push({
        role: "system",
        content: `Respond ONLY with valid JSON matching this JSON Schema:\n${JSON.stringify(outputSchema)}`,
      });
    }
    messages.push(...history, { role: "user", content: prompt });

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

    const body: Record<string, unknown> = {
      model,
      temperature: cfg.temperature,
      messages,
    };
    if (outputSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: { name: "structured_output", schema: outputSchema },
      };
    }

    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      this.controllers.delete(job.jobId);
      if (this.closed || job.status === "cancelled") return;

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        job.status = "failed";
        job.error = `LLM API HTTP ${res.status}: ${errText || res.statusText}`;
        job.finishedAt = Date.now();
        return;
      }

      const payload = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const reply = payload.choices?.[0]?.message?.content ?? "";
      this.appendMessage(session.sessionId, "user", prompt);
      this.appendMessage(session.sessionId, "assistant", reply);

      job.status = "done";
      job.text = reply;
      job.structuredOutput = outputSchema ? extractJsonObject(reply) : null;
      job.finishedAt = Date.now();
    } catch (err) {
      this.controllers.delete(job.jobId);
      if (this.closed || job.status === "cancelled") return;
      job.status = "failed";
      job.error = err instanceof Error ? err.message : String(err);
      job.finishedAt = Date.now();
    }
  }

  private loadSession(sessionId: string): LlmSessionRow | null {
    const row = this.db
      .prepare(`SELECT * FROM llm_sessions WHERE session_id = ?`)
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      sessionId: String(row.session_id),
      model: typeof row.model === "string" ? row.model : null,
      systemPrompt: typeof row.system_prompt === "string" ? row.system_prompt : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private loadHistory(sessionId: string, limit: number): ChatMessage[] {
    const rows = this.db
      .prepare(
        `SELECT role, content FROM (
           SELECT id, role, content FROM llm_messages WHERE session_id = ? ORDER BY id DESC LIMIT ?
         ) ORDER BY id ASC`,
      )
      .all(sessionId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      role: r.role === "assistant" ? "assistant" : "user",
      content: String(r.content),
    }));
  }

  private appendMessage(sessionId: string, role: "user" | "assistant", content: string): void {
    const now = Date.now();
    this.db
      .prepare(`INSERT INTO llm_messages (session_id, role, content, ts) VALUES (?, ?, ?, ?)`)
      .run(sessionId, role, content, now);
    this.db.prepare(`UPDATE llm_sessions SET updated_at = ? WHERE session_id = ?`).run(now, sessionId);
  }
}
