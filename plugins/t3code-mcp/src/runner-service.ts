// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  discoverLocalT3Catalog,
  discoverLocalT3Projects,
  resolveT3ScratchProject,
  type LocalT3Catalog,
  type RunningHandle,
  type T3CliExecutor,
} from "./t3-cli.ts";

const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";

export interface RunnerSessionRecord {
  sessionId: string;
  project: string | null;
  provider: string | null;
  model: string | null;
  options: string[];
  worktree: string | null;
  branch: string | null;
  title: string | null;
  t3ThreadId: string | null;
  worktreePath: string | null;
  externalRef: string | null;
  createdAt: number;
  updatedAt: number;
}

export type JobStatus = "running" | "done" | "waiting_human" | "failed" | "cancelled";

export interface RunnerJobRecord {
  jobId: string;
  sessionId: string;
  status: JobStatus;
  text: string | null;
  structuredOutput: unknown;
  question: string | null;
  externalRef: string | null;
  worktreePath: string | null;
  branch: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface TargetConfig {
  id: string;
  label: string;
  provider?: string;
  model?: string;
  options?: string[];
}

export interface RunnerServiceConfig {
  dbPath?: string;
  configPath?: string;
  defaultProject?: string;
  scratchProject?: string;
  t3Home?: string;
  targets?: TargetConfig[];
}

export class RunnerService {
  private readonly executor: T3CliExecutor;
  private readonly db: DatabaseSync;
  private readonly configPath?: string;
  private readonly t3Home?: string;
  private defaultProject?: string;
  private scratchProject: string;
  private defaultProvider?: string;
  private defaultModel?: string;
  private readonly explicitTargets?: TargetConfig[];
  private readonly jobs = new Map<string, RunnerJobRecord>();
  private readonly activeHandles = new Map<string, RunningHandle>();
  private lastUiNotice = "已自动读取本机 T3 Code 启用的智能体与可见模型；留空则跟随 T3 Code 默认设置";
  private lastUiTone: "muted" | "success" | "danger" = "muted";
  private closed = false;

  constructor(executor: T3CliExecutor, config: RunnerServiceConfig = {}) {
    this.executor = executor;
    this.configPath = config.configPath;
    this.t3Home = config.t3Home;
    this.defaultProject = config.defaultProject?.trim() || undefined;
    this.scratchProject = resolveT3ScratchProject(config.scratchProject);
    this.loadPersistedSettings();
    this.explicitTargets = config.targets;
    this.db = new DatabaseSync(config.dbPath ?? ":memory:");
    this.initSchema();
  }

  private getCatalog(): LocalT3Catalog {
    return discoverLocalT3Catalog(this.t3Home);
  }

  private buildResolvedTargets(): TargetConfig[] {
    if (this.explicitTargets) return this.explicitTargets;
    const catalog = this.getCatalog();
    const out: TargetConfig[] = [];
    const seen = new Set<string>();

    // Put T3 favorites first, then all visible models from enabled providers.
    for (const p of catalog.providers) {
      for (const m of p.models) {
        if (!m.favorite) continue;
        const key = `${p.instanceId}::${m.slug}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          id: key,
          label: `★ ${p.displayName} · ${m.name}`,
          provider: p.instanceId,
          model: m.slug,
        });
      }
    }
    for (const p of catalog.providers) {
      for (const m of p.models) {
        const key = `${p.instanceId}::${m.slug}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          id: key,
          label: `${p.displayName} · ${m.name}`,
          provider: p.instanceId,
          model: m.slug,
        });
      }
    }
    if (out.length === 0) {
      out.push({ id: "default", label: "跟随 T3 项目默认" });
    }
    return out;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runner_sessions (
        session_id TEXT PRIMARY KEY,
        project TEXT,
        provider TEXT,
        model TEXT,
        options_json TEXT NOT NULL,
        worktree TEXT,
        branch TEXT,
        title TEXT,
        t3_thread_id TEXT,
        worktree_path TEXT,
        external_ref TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.closed = true;
    for (const handle of this.activeHandles.values()) {
      handle.cancel();
    }
    this.activeHandles.clear();
    this.db.close();
  }

  async listTargets(args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const probeProject =
      typeof args.project === "string" && args.project.trim().length > 0
        ? args.project.trim()
        : this.defaultProject;
    const health = await this.executor.probeHealth(probeProject);
    const catalog = this.getCatalog();
    const projects = discoverLocalT3Projects(this.t3Home);
    const resolvedTargets = this.buildResolvedTargets();
    return {
      healthy: health.healthy,
      detail: health.detail,
      profile: "runner",
      backend: "t3code-cli",
      defaultSelection: catalog.defaultSelection,
      projects,
      providers: catalog.providers.map((p) => ({
        instanceId: p.instanceId,
        displayName: p.displayName,
        driver: p.driver,
        status: p.status,
        modelCount: p.models.length,
      })),
      targets: resolvedTargets.map((t) => ({
        id: t.id,
        label: t.label,
        provider: t.provider ?? null,
        model: t.model ?? null,
      })),
    };
  }

  openSession(args: Record<string, unknown>): Record<string, unknown> {
    const project =
      typeof args.project === "string" && args.project.trim().length > 0
        ? args.project.trim()
        : (this.defaultProject ?? null);
    const isScratch = project === null;

    const targetId = typeof args.target === "string" ? args.target.trim() : "";
    const resolvedTargets = this.buildResolvedTargets();
    const matchedTarget = targetId ? resolvedTargets.find((t) => t.id === targetId) : undefined;

    const provider =
      typeof args.provider === "string" && args.provider.trim().length > 0
        ? args.provider.trim()
        : (matchedTarget?.provider ?? this.defaultProvider ?? null);
    const model =
      typeof args.model === "string" && args.model.trim().length > 0
        ? args.model.trim()
        : (matchedTarget?.model ?? this.defaultModel ?? null);
    const options = Array.isArray(args.options)
      ? args.options.filter((v): v is string => typeof v === "string")
      : (matchedTarget?.options ?? []);

    const isolation =
      args.isolation && typeof args.isolation === "object"
        ? (args.isolation as Record<string, unknown>)
        : null;
    // Scratch (no-project) threads are not backed by a Git repository, so never request a worktree.
    const worktree = isScratch
      ? null
      : isolation?.mode === "worktree"
        ? typeof isolation.baseRef === "string" && isolation.baseRef.trim().length > 0
          ? isolation.baseRef.trim()
          : "main"
        : typeof args.worktree === "string" && args.worktree.trim().length > 0
          ? args.worktree.trim()
          : null;
    const branch = isScratch
      ? null
      : typeof isolation?.branch === "string" && isolation.branch.trim().length > 0
        ? isolation.branch.trim()
        : typeof args.branch === "string" && args.branch.trim().length > 0
          ? args.branch.trim()
          : null;
    const title =
      typeof args.title === "string" && args.title.trim().length > 0
        ? args.title.trim()
        : null;

    const now = Date.now();
    const sessionId = `sess_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

    this.db
      .prepare(
        `INSERT INTO runner_sessions
         (session_id, project, provider, model, options_json, worktree, branch, title,
          t3_thread_id, worktree_path, external_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        sessionId,
        project,
        provider,
        model,
        JSON.stringify(options),
        worktree,
        branch,
        title,
        now,
        now,
      );

    return {
      sessionId,
      meta: {
        project,
        scratch: isScratch,
        provider,
        model,
        worktree,
        branch,
        title,
      },
    };
  }

  startTurn(args: Record<string, unknown>): Record<string, unknown> {
    const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
    const prompt = typeof args.prompt === "string" ? args.prompt : "";
    if (!sessionId) throw new Error("runner_start_turn requires 'sessionId'");
    if (!prompt.trim()) throw new Error("runner_start_turn requires non-empty 'prompt'");

    const session = this.loadSession(sessionId);
    if (!session) {
      throw new Error(`unknown sessionId: ${sessionId}`);
    }

    const outputSchema =
      args.outputSchema && typeof args.outputSchema === "object" && !Array.isArray(args.outputSchema)
        ? (args.outputSchema as Record<string, unknown>)
        : undefined;

    const jobId = `job_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const job: RunnerJobRecord = {
      jobId,
      sessionId,
      status: "running",
      text: null,
      structuredOutput: null,
      question: null,
      externalRef: session.externalRef,
      worktreePath: session.worktreePath,
      branch: session.branch,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.jobs.set(jobId, job);

    const isScratch = session.project === null;
    const launchTurn = () => {
      if (this.closed || job.status !== "running") return;
      const handle = this.executor.runTurn({
        project: session.project ?? this.scratchProject,
        scratch: isScratch,
        threadId: session.t3ThreadId ?? undefined,
        prompt,
        title: session.title ?? undefined,
        provider: session.provider ?? undefined,
        model: session.model ?? undefined,
        options: session.options,
        worktree: session.t3ThreadId || isScratch ? undefined : (session.worktree ?? undefined),
        branch: session.t3ThreadId || isScratch ? undefined : (session.branch ?? undefined),
        outputSchema,
      });
      this.activeHandles.set(jobId, handle);

      void handle.promise.then(async (res) => {
        this.activeHandles.delete(jobId);
        if (this.closed) return;

        // Preserve explicit cancellation triggered while waiting.
        if (job.status === "cancelled") {
          if (res.threadId && !session.t3ThreadId && !this.closed) {
            this.updateSessionThread(sessionId, res.threadId, null, null, null);
          }
          return;
        }

        const resolvedThreadId = res.threadId ?? session.t3ThreadId;
        let link = session.externalRef;
        let worktreePath = session.worktreePath;
        let branch = session.branch;

        if (resolvedThreadId) {
          const details = await this.executor.showThread(resolvedThreadId);
          if (this.closed) return;
          if (details) {
            link = details.link ?? link;
            worktreePath = details.worktreePath ?? worktreePath;
            branch = details.branch ?? branch;
          }
          this.updateSessionThread(sessionId, resolvedThreadId, worktreePath, link, branch);
        }

        job.externalRef = link;
        job.worktreePath = worktreePath;
        job.branch = branch;
        job.finishedAt = Date.now();

        if (res.exitCode === 0) {
          job.status = "done";
          job.text = res.reply ?? "";
          job.structuredOutput = res.output ?? null;
        } else if (res.exitCode === 2 || res.status === "waiting") {
          job.status = "waiting_human";
          job.question =
            res.stderr ||
            "The T3 Code thread is waiting for a human response. Open the thread link in T3 Code to answer.";
        } else {
          job.status = "failed";
          job.error = res.error || res.stderr || `t3 turn failed (exit=${res.exitCode})`;
        }
      }).catch((err) => {
        this.activeHandles.delete(jobId);
        if (this.closed) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[t3code-mcp] job ${jobId} post-processing failed: ${message}`);
        if (job.status === "running") {
          job.status = "failed";
          job.error = message;
          job.finishedAt = Date.now();
        }
      });
    };

    if (!isScratch && !session.t3ThreadId && session.project && this.executor.ensureProject) {
      void this.executor
        .ensureProject(session.project)
        .catch(() => ({ ok: false, detail: "auto-register skipped" }))
        .then(() => launchTurn());
    } else {
      launchTurn();
    }

    return {
      jobId,
      sessionId,
      status: "running",
    };
  }

  pollJob(args: Record<string, unknown>): Record<string, unknown> {
    const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!jobId) throw new Error("runner_poll_job requires 'jobId'");
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`unknown jobId: ${jobId}`);
    }
    return {
      jobId: job.jobId,
      sessionId: job.sessionId,
      status: job.status,
      text: job.text,
      structuredOutput: job.structuredOutput,
      question: job.question,
      externalRef: job.externalRef,
      worktreePath: job.worktreePath,
      branch: job.branch,
      error: job.error,
    };
  }

  cancelJob(args: Record<string, unknown>): Record<string, unknown> {
    const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!jobId) throw new Error("runner_cancel_job requires 'jobId'");
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`unknown jobId: ${jobId}`);
    }

    const wasRunning = job.status === "running";
    const handle = this.activeHandles.get(jobId);
    if (handle) {
      handle.cancel();
      this.activeHandles.delete(jobId);
    }
    if (wasRunning) {
      job.status = "cancelled";
      job.finishedAt = Date.now();
    }

    const session = this.loadSession(job.sessionId);
    const externalRef = job.externalRef ?? session?.externalRef ?? null;

    return {
      jobId,
      cancelled: true,
      wasRunning,
      backendStopGuaranteed: false,
      externalRef,
      note: "Stopped local waiter and prevented downstream handoffs; T3 CLI has no server interrupt subcommand so the remote turn may finish in background.",
    };
  }

  getSession(sessionId: string): RunnerSessionRecord | null {
    return this.loadSession(sessionId);
  }

  getSettingsSurface(): unknown[] {
    const catalog = this.getCatalog();
    const currentProvider = this.defaultProvider ?? "";
    const currentModel = this.defaultModel ?? "";
    const currentSelectionKey =
      currentProvider && currentModel ? `${currentProvider}::${currentModel}` : currentModel;

    const defaultProviderName =
      catalog.providers.find((p) => p.instanceId === catalog.defaultSelection?.provider)?.displayName ??
      catalog.defaultSelection?.provider ??
      "T3 项目默认";
    const defaultModelName = (() => {
      const def = catalog.defaultSelection;
      if (!def) return "T3 项目默认";
      const p = catalog.providers.find((x) => x.instanceId === def.provider);
      const m = p?.models.find((x) => x.slug === def.model);
      return `${p?.displayName ?? def.provider} · ${m?.name ?? def.model}`;
    })();

    const providerOptions = [
      { value: "", label: `跟随 T3 默认（${defaultProviderName}）` },
      ...catalog.providers.map((p) => ({
        value: p.instanceId,
        label: `${p.displayName}（${p.models.length} 个可见模型）`,
      })),
      ...(currentProvider && !catalog.providers.some((p) => p.instanceId === currentProvider)
        ? [{ value: currentProvider, label: `当前已配置：${currentProvider}` }]
        : []),
    ];

    // Always send all enabled providers' models tagged with `group: instanceId` so the native A2UI
    // Select filters immediately in real-time via `filterByPath: "defaultProvider"` without a round-trip.
    const modelOptions: Array<{ value: string; label: string; group?: string }> = [
      { value: "", label: `跟随智能体默认（${defaultModelName}）` },
    ];
    const seenModelValues = new Set<string>([""]);
    for (const favPass of [true, false]) {
      for (const p of catalog.providers) {
        for (const m of p.models) {
          if (m.favorite !== favPass) continue;
          const val = `${p.instanceId}::${m.slug}`;
          if (seenModelValues.has(val)) continue;
          seenModelValues.add(val);
          const prefix = m.favorite ? "★ " : "";
          modelOptions.push({
            value: val,
            label: `${prefix}${p.displayName} · ${m.name}`,
            group: p.instanceId,
          });
        }
      }
    }
    if (currentSelectionKey && !seenModelValues.has(currentSelectionKey)) {
      modelOptions.push({
        value: currentSelectionKey,
        label: `当前已配置：${currentModel}`,
        ...(currentProvider ? { group: currentProvider } : {}),
      });
    }

    const enabledProvidersSummary =
      catalog.providers.length > 0
        ? catalog.providers.map((p) => p.displayName).join(" / ")
        : "未发现本机 T3 缓存（请先启动 T3 Code）";

    const discoveredProjects = discoverLocalT3Projects(this.t3Home);
    const projectsSummary =
      discoveredProjects.length > 0
        ? `${discoveredProjects.length} 个（${discoveredProjects.slice(0, 4).map((p) => p.title).join(" / ")}${discoveredProjects.length > 4 ? "…" : ""}）`
        : "0 个（在团队项目页或 T3 Code 中添加本地仓库后自动同步）";

    return [
      {
        createSurface: {
          surfaceId: "t3code-mcp-settings",
          catalogId: A2UI_CATALOG_ID,
          rootId: "root",
        },
      },
      {
        updateComponents: {
          surfaceId: "t3code-mcp-settings",
          components: [
            {
              id: "root",
              component: "Column",
              children: ["status_callout", "model_card", "workspace_card", "actions"],
            },
            {
              id: "status_callout",
              component: "Callout",
              title: "T3 Code 执行引擎状态",
              text: { path: "/notice" },
              tone: this.lastUiTone,
            },
            {
              id: "model_card",
              component: "Card",
              title: "默认智能体与模型（同步自本机 T3 Code）",
              children: ["kv_providers", "sel_provider", "sel_model", "inp_custom_model"],
            },
            { id: "kv_providers", component: "KeyValue", label: "T3 已启用智能体", value: { path: "/enabledProviders" } },
            {
              id: "sel_provider",
              component: "Select",
              label: "默认智能体（Provider）",
              bindingPath: "defaultProvider",
              options: providerOptions,
              defaultValue: currentProvider,
            },
            {
              id: "sel_model",
              component: "Select",
              label: "默认模型（自动按上方默认智能体实时过滤，★ 为收藏）",
              bindingPath: "defaultModel",
              filterByPath: "defaultProvider",
              options: modelOptions,
              defaultValue: currentSelectionKey,
            },
            {
              id: "inp_custom_model",
              component: "TextInput",
              label: "自定义模型 ID（可选，填写后优先于上方下拉）",
              bindingPath: "customModel",
              placeholder: "留空使用上方 T3 模型下拉",
              defaultValue: "",
            },
            {
              id: "workspace_card",
              component: "Card",
              title: "项目与无目录空间（引擎不绑定固定目录，按任务动态指派项目）",
              children: ["kv_projects", "inp_scratch"],
            },
            { id: "kv_projects", component: "KeyValue", label: "已发现本机 T3 项目", value: { path: "/projectsSummary" } },
            {
              id: "inp_scratch",
              component: "TextInput",
              label: "无项目对话空间（Scratch 目录）",
              bindingPath: "scratchProject",
              defaultValue: this.scratchProject,
            },
            {
              id: "actions",
              component: "Row",
              children: ["btn_probe", "btn_save"],
            },
            { id: "btn_probe", component: "Button", label: "检测 T3 服务", actionId: "probe_t3", tone: "muted" },
            { id: "btn_save", component: "Button", label: "保存配置", actionId: "save_settings", tone: "primary" },
          ],
        },
      },
      {
        updateDataModel: {
          surfaceId: "t3code-mcp-settings",
          value: {
            notice: this.lastUiNotice,
            enabledProviders: enabledProvidersSummary,
            projectsSummary,
            defaultProvider: currentProvider,
            defaultModel: currentSelectionKey,
            customModel: "",
            scratchProject: this.scratchProject,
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
      if (typeof data.scratchProject === "string" && data.scratchProject.trim()) {
        this.scratchProject = data.scratchProject.trim();
      }
      if (typeof data.defaultProject === "string") {
        this.defaultProject = data.defaultProject.trim() || undefined;
      }
      if (typeof data.defaultProvider === "string") {
        this.defaultProvider = data.defaultProvider.trim() || undefined;
      }
      const customModel = typeof data.customModel === "string" ? data.customModel.trim() : "";
      const selectedModel = typeof data.defaultModel === "string" ? data.defaultModel.trim() : "";
      if (customModel) {
        this.defaultModel = customModel;
      } else if ("defaultModel" in data) {
        if (selectedModel.includes("::")) {
          const [prov, slug] = selectedModel.split("::", 2);
          this.defaultProvider = prov.trim() || this.defaultProvider;
          this.defaultModel = slug.trim() || undefined;
        } else {
          this.defaultModel = selectedModel || undefined;
        }
      }
      this.persistSettings();
      this.lastUiNotice = "配置已保存（0600 权限），新会话立即生效";
      this.lastUiTone = "success";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getSettingsSurface() };
    }

    if (actionId === "probe_t3") {
      const probe = await this.executor.probeHealth(this.defaultProject ?? this.scratchProject);
      this.lastUiNotice = probe.healthy ? `T3 服务在线 (online)：${probe.detail}` : `T3 服务离线：${probe.detail}`;
      this.lastUiTone = probe.healthy ? "success" : "danger";
      return { ok: probe.healthy, notice: this.lastUiNotice, a2ui: this.getSettingsSurface() };
    }

    return { ok: true, notice: "已刷新", a2ui: this.getSettingsSurface() };
  }

  private loadPersistedSettings(): void {
    if (!this.configPath || !existsSync(this.configPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.configPath, "utf8")) as {
        scratchProject?: string;
        defaultProject?: string;
        defaultProvider?: string;
        defaultModel?: string;
      };
      if (typeof parsed.scratchProject === "string" && parsed.scratchProject.trim()) {
        this.scratchProject = parsed.scratchProject.trim();
      }
      if (typeof parsed.defaultProject === "string") {
        this.defaultProject = parsed.defaultProject.trim() || undefined;
      }
      if (typeof parsed.defaultProvider === "string") {
        this.defaultProvider = parsed.defaultProvider.trim() || undefined;
      }
      if (typeof parsed.defaultModel === "string") {
        this.defaultModel = parsed.defaultModel.trim() || undefined;
      }
    } catch {
      // Ignore corrupt local settings file.
    }
  }

  private persistSettings(): void {
    if (!this.configPath) return;
    mkdirSync(dirname(this.configPath), { recursive: true });
    const tmp = `${this.configPath}.tmp`;
    const body =
      JSON.stringify(
        {
          scratchProject: this.scratchProject,
          defaultProject: this.defaultProject ?? "",
          defaultProvider: this.defaultProvider ?? "",
          defaultModel: this.defaultModel ?? "",
        },
        null,
        2,
      ) + "\n";
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Non-POSIX fallback.
    }
    renameSync(tmp, this.configPath);
    try {
      chmodSync(this.configPath, 0o600);
    } catch {
      // Non-POSIX fallback.
    }
  }

  private loadSession(sessionId: string): RunnerSessionRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM runner_sessions WHERE session_id = ?`)
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      sessionId: String(row.session_id),
      project: typeof row.project === "string" && row.project.length > 0 ? row.project : null,
      provider: typeof row.provider === "string" ? row.provider : null,
      model: typeof row.model === "string" ? row.model : null,
      options: JSON.parse(String(row.options_json)) as string[],
      worktree: typeof row.worktree === "string" ? row.worktree : null,
      branch: typeof row.branch === "string" ? row.branch : null,
      title: typeof row.title === "string" ? row.title : null,
      t3ThreadId: typeof row.t3_thread_id === "string" ? row.t3_thread_id : null,
      worktreePath: typeof row.worktree_path === "string" ? row.worktree_path : null,
      externalRef: typeof row.external_ref === "string" ? row.external_ref : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private updateSessionThread(
    sessionId: string,
    t3ThreadId: string,
    worktreePath: string | null,
    externalRef: string | null,
    branch: string | null,
  ): void {
    this.db
      .prepare(
        `UPDATE runner_sessions
         SET t3_thread_id = ?,
             worktree_path = COALESCE(?, worktree_path),
             external_ref = COALESCE(?, external_ref),
             branch = COALESCE(?, branch),
             updated_at = ?
         WHERE session_id = ?`,
      )
      .run(t3ThreadId, worktreePath, externalRef, branch, Date.now(), sessionId);
  }
}

export const RUNNER_MCP_TOOLS = [
  {
    name: "runner_list_targets",
    description: "Check backend liveness and list available execution targets.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Optional project path or id for health probing." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "runner_open_session",
    description:
      "Create a persistent execution session. Omit 'project' for scratch (no-directory) conversations; pass 'project' only when working on a specific repository.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        target: { type: "string" },
        provider: { type: "string" },
        model: { type: "string" },
        options: { type: "array", items: { type: "string" } },
        title: { type: "string" },
        isolation: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["none", "worktree"] },
            baseRef: { type: "string" },
            branch: { type: "string" },
          },
        },
      },
    },
  },
  {
    name: "runner_start_turn",
    description: "Start an asynchronous execution turn in an existing session and return a jobId immediately.",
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
    description: "Poll the status and output of a previously started job.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
      },
      required: ["jobId"],
    },
  },
  {
    name: "runner_cancel_job",
    description: "Cancel waiting on a running job and halt further orchestration handoffs.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
      },
      required: ["jobId"],
    },
  },
] as const;
