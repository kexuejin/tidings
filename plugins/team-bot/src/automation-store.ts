// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type AutomationScheduleType = "interval" | "daily" | "weekdays" | "cron";
export type AutomationTargetKind = "team" | "role";
export type AutomationMode = "analyze" | "implement";
export type AutomationRunStatus = "idle" | "running" | "ok" | "error";

export interface AutomationRule {
  id: string;
  name: string;
  enabled: boolean;
  scheduleType: AutomationScheduleType;
  intervalMinutes: number;
  timeOfDay: string;
  cron: string;
  targetKind: AutomationTargetKind;
  targetId: string;
  projectId: string;
  conversationId: string;
  mode: AutomationMode;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastStatus: AutomationRunStatus;
  lastSummary: string;
  runCount: number;
}

export interface AutomationPreset {
  presetId: string;
  icon: string;
  name: string;
  tagline: string;
  mode: AutomationMode;
  scheduleType: AutomationScheduleType;
  intervalMinutes: number;
  timeOfDay: string;
  cron: string;
  preferredTeamIds: string[];
  preferredRoleIds: string[];
  prompt: string;
}

export const AUTOMATION_PRESETS: AutomationPreset[] = [
  {
    presetId: "bug-auto-triage-fix",
    icon: "🐛",
    name: "Bug / 报错自动排查与修复",
    tagline: "巡检报错日志、失败测试与高优 Bug，在独立 Worktree 复现定位并产出带测试的修复 Diff",
    mode: "implement",
    scheduleType: "interval",
    intervalMinutes: 60,
    timeOfDay: "09:30",
    cron: "0 * * * *",
    preferredTeamIds: ["dev-delivery", "bug-triage"],
    preferredRoleIds: ["chief", "triage", "coder", "dev"],
    prompt: [
      "请执行一轮项目 Bug / 报错自动排查与修复：",
      "1. 检查仓库最近提交、失败测试或待处理问题清单（优先定位可复现的真实缺陷）；",
      "2. 先给出根因分析（精确到文件与符号），并在独立 Worktree 中做最小化修复；",
      "3. 补齐回归单测并运行验证，通过内部审查后产出清晰的修复摘要与 Diff 审批卡供人工确认合并；",
      "4. 若当前一切健康、无待修缺陷，请简短汇报检查结论后直接结束。",
    ].join("\n"),
  },
  {
    presetId: "req-backlog-analysis",
    icon: "📋",
    name: "需求池自动分析与拆解",
    tagline: "工作日定时梳理新增需求与 TODO，输出受影响模块、技术方案、工作量与风险清单",
    mode: "analyze",
    scheduleType: "weekdays",
    intervalMinutes: 1440,
    timeOfDay: "09:30",
    cron: "30 9 * * 1-5",
    preferredTeamIds: ["product-design", "dev-delivery"],
    preferredRoleIds: ["pm", "chief", "dev"],
    prompt: [
      "请执行一轮项目需求自动分析与拆解（只读分析，不直接改动生产代码）：",
      "1. 扫描仓库 docs/、需求文档、README 与未完成 TODO/FIXME 及近期变更；",
      "2. 梳理出最高优先级的 1~3 项需求或技术债；",
      "3. 逐项输出：业务背景、涉及模块/文件、推荐技术方案、拆分后的可执行子任务清单与潜在风险；",
      "4. 用简洁清晰的 Markdown 汇报到群里，便于直接选定后派发给研发团队执行。",
    ].join("\n"),
  },
  {
    presetId: "ci-failure-investigate",
    icon: "🚨",
    name: "构建 / 测试失败根因调查",
    tagline: "定时验证构建与测试健康度，标红时自动定位引入变更、复现并准备修复补丁",
    mode: "implement",
    scheduleType: "interval",
    intervalMinutes: 30,
    timeOfDay: "10:00",
    cron: "*/30 * * * *",
    preferredTeamIds: ["bug-triage", "dev-delivery"],
    preferredRoleIds: ["triage", "qa", "chief", "coder"],
    prompt: [
      "请检查当前项目的核心单测与质量门禁健康状态：",
      "1. 运行项目最小关键测试集，识别任何编译错误、单测失败或门禁标红；",
      "2. 若全部通过，直接简洁回复「构建与测试全绿」即可；",
      "3. 若发现失败：立刻定位根因与相关提交，在独立 Worktree 做出最小修复并重跑验证，完成后将复现路径与修复 Diff 提交审批。",
    ].join("\n"),
  },
  {
    presetId: "daily-security-review",
    icon: "🛡️",
    name: "每日代码安全与异味巡检",
    tagline: "每天早上巡检近 24 小时新提交，排查硬编码密钥、越界改动与缺失测试风险",
    mode: "analyze",
    scheduleType: "daily",
    intervalMinutes: 1440,
    timeOfDay: "09:00",
    cron: "0 9 * * *",
    preferredTeamIds: ["dev-delivery"],
    preferredRoleIds: ["reviewer", "ops", "chief"],
    prompt: [
      "请对近 24 小时的代码提交做一次只读安全与质量巡检：",
      "1. 检查 git log 近期变更，排查敏感密钥/Token 泄露、未校验外部输入、并发竞态与吞异常等隐患；",
      "2. 核对关键逻辑改动是否缺少对应回归测试；",
      "3. 按「严重 / 中等 / 建议」分级列出具体文件与修复建议并汇报到群里（若无新增提交或无风险请如实说明）。",
    ].join("\n"),
  },
];

function parseCronField(expr: string, min: number, max: number): Set<number> | null {
  const result = new Set<number>();
  const parts = expr.trim().split(",");
  if (parts.length === 0) return null;
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) return null;
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start = min;
    let end = max;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [aStr, bStr] = rangePart.split("-");
      const a = Number(aStr);
      const b = Number(bStr);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
      start = a;
      end = b;
    } else {
      const n = Number(rangePart);
      if (!Number.isInteger(n) || n < min || n > max) return null;
      start = n;
      end = stepPart !== undefined ? max : n;
    }
    for (let v = start; v <= end; v += step) {
      result.add(v);
    }
  }
  return result.size > 0 ? result : null;
}

export function validateCronExpression(cron: string): string | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return "Cron 必须包含 5 段（分 时 日 月 周），例如 0 9 * * 1-5";
  const mins = parseCronField(fields[0], 0, 59);
  const hours = parseCronField(fields[1], 0, 23);
  const doms = parseCronField(fields[2], 1, 31);
  const months = parseCronField(fields[3], 1, 12);
  const dows = parseCronField(fields[4], 0, 7);
  if (!mins || !hours || !doms || !months || !dows) {
    return "Cron 字段取值非法（分 0-59、时 0-23、日 1-31、月 1-12、周 0-6）";
  }
  return null;
}

export function parseTimeOfDay(raw: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function computeNextRunAt(
  rule: Pick<AutomationRule, "enabled" | "scheduleType" | "intervalMinutes" | "timeOfDay" | "cron">,
  fromMs: number = Date.now(),
): number | null {
  if (!rule.enabled) return null;
  if (rule.scheduleType === "interval") {
    const mins = Math.max(5, Math.min(10080, Math.round(Number(rule.intervalMinutes) || 60)));
    return fromMs + mins * 60_000;
  }
  if (rule.scheduleType === "daily" || rule.scheduleType === "weekdays") {
    const parsed = parseTimeOfDay(rule.timeOfDay || "09:00") ?? { hour: 9, minute: 0 };
    const probe = new Date(fromMs);
    probe.setSeconds(0, 0);
    probe.setHours(parsed.hour, parsed.minute, 0, 0);
    if (probe.getTime() <= fromMs) {
      probe.setDate(probe.getDate() + 1);
    }
    for (let guard = 0; guard < 10; guard += 1) {
      const dow = probe.getDay();
      if (rule.scheduleType === "daily" || (dow >= 1 && dow <= 5)) {
        return probe.getTime();
      }
      probe.setDate(probe.getDate() + 1);
    }
    return probe.getTime();
  }
  // 5-field cron scan (minute-by-minute up to 35 days ahead)
  const fields = (rule.cron || "").trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const mins = parseCronField(fields[0], 0, 59);
  const hours = parseCronField(fields[1], 0, 23);
  const doms = parseCronField(fields[2], 1, 31);
  const months = parseCronField(fields[3], 1, 12);
  const rawDows = parseCronField(fields[4], 0, 7);
  if (!mins || !hours || !doms || !months || !rawDows) return null;
  const dows = new Set<number>([...rawDows].map((d) => (d === 7 ? 0 : d)));

  const start = new Date(fromMs + 60_000);
  start.setSeconds(0, 0);
  const maxIterations = 35 * 24 * 60;
  for (let i = 0; i < maxIterations; i += 1) {
    const t = start.getTime() + i * 60_000;
    const d = new Date(t);
    if (
      months.has(d.getMonth() + 1) &&
      doms.has(d.getDate()) &&
      dows.has(d.getDay()) &&
      hours.has(d.getHours()) &&
      mins.has(d.getMinutes())
    ) {
      return t;
    }
  }
  return null;
}

export function describeSchedule(rule: Pick<AutomationRule, "scheduleType" | "intervalMinutes" | "timeOfDay" | "cron">): string {
  switch (rule.scheduleType) {
    case "interval":
      return `每隔 ${Math.max(5, Math.round(rule.intervalMinutes || 60))} 分钟`;
    case "daily":
      return `每天 ${rule.timeOfDay || "09:00"}`;
    case "weekdays":
      return `工作日 ${rule.timeOfDay || "09:30"}`;
    case "cron":
      return `Cron (${rule.cron || "0 9 * * *"})`;
  }
}

interface AutomationStoreFile {
  schemaVersion: number;
  rules: AutomationRule[];
}

export class TeamAutomationStore {
  private readonly filePath?: string;
  private rules: AutomationRule[] = [];

  constructor(filePath?: string) {
    this.filePath = filePath;
    this.load();
  }

  private load(): void {
    if (!this.filePath || !existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<AutomationStoreFile>;
      if (Array.isArray(raw.rules)) {
        const now = Date.now();
        this.rules = raw.rules
          .filter((r): r is AutomationRule => Boolean(r && typeof r.id === "string" && typeof r.name === "string"))
          .map((r) => ({
            ...r,
            lastStatus: r.lastStatus === "running" ? "idle" : r.lastStatus ?? "idle",
            nextRunAt: r.enabled ? r.nextRunAt ?? computeNextRunAt(r, now) : null,
          }));
      }
    } catch {
      this.rules = [];
    }
  }

  private save(): void {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    const payload: AutomationStoreFile = {
      schemaVersion: 1,
      rules: this.rules,
    };
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.filePath);
  }

  listRules(): AutomationRule[] {
    return this.rules.map((r) => ({ ...r }));
  }

  getRule(id: string): AutomationRule | undefined {
    const found = this.rules.find((r) => r.id === id);
    return found ? { ...found } : undefined;
  }

  upsertRule(input: {
    id?: string;
    name: string;
    enabled: boolean;
    scheduleType: AutomationScheduleType;
    intervalMinutes?: number;
    timeOfDay?: string;
    cron?: string;
    targetKind: AutomationTargetKind;
    targetId: string;
    projectId?: string;
    conversationId?: string;
    mode: AutomationMode;
    prompt: string;
  }, now: number = Date.now()): AutomationRule {
    const name = input.name.trim();
    if (!name) throw new Error("请填写自动化任务名称");
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("请填写任务执行指令");
    const targetId = input.targetId.trim();
    if (!targetId) throw new Error("请选择要委派的团队或角色");

    const scheduleType: AutomationScheduleType =
      input.scheduleType === "daily" || input.scheduleType === "weekdays" || input.scheduleType === "cron"
        ? input.scheduleType
        : "interval";
    const intervalMinutes = Math.max(5, Math.min(10080, Math.round(Number(input.intervalMinutes) || 60)));
    const timeOfDay = (input.timeOfDay || "09:30").trim();
    if ((scheduleType === "daily" || scheduleType === "weekdays") && !parseTimeOfDay(timeOfDay)) {
      throw new Error("时间格式须为 HH:MM（例如 09:30）");
    }
    const cron = (input.cron || "0 9 * * 1-5").trim();
    if (scheduleType === "cron") {
      const cronErr = validateCronExpression(cron);
      if (cronErr) throw new Error(cronErr);
    }

    const existingIdx = input.id ? this.rules.findIndex((r) => r.id === input.id) : -1;
    const existing = existingIdx >= 0 ? this.rules[existingIdx] : undefined;
    const nextRunAt = computeNextRunAt(
      { enabled: input.enabled, scheduleType, intervalMinutes, timeOfDay, cron },
      now,
    );
    const saved: AutomationRule = {
      id: existing?.id ?? `auto-${randomUUID().slice(0, 8)}`,
      name,
      enabled: input.enabled,
      scheduleType,
      intervalMinutes,
      timeOfDay,
      cron,
      targetKind: input.targetKind === "role" ? "role" : "team",
      targetId,
      projectId: (input.projectId ?? "").trim(),
      conversationId: (input.conversationId ?? "").trim(),
      mode: input.mode === "analyze" ? "analyze" : "implement",
      prompt,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastRunAt: existing?.lastRunAt ?? null,
      nextRunAt,
      lastStatus: existing?.lastStatus ?? "idle",
      lastSummary: existing?.lastSummary ?? "",
      runCount: existing?.runCount ?? 0,
    };

    if (existingIdx >= 0) {
      this.rules[existingIdx] = saved;
    } else {
      this.rules.unshift(saved);
    }
    this.save();
    return { ...saved };
  }

  setEnabled(id: string, enabled: boolean, now: number = Date.now()): AutomationRule | null {
    const idx = this.rules.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const cur = this.rules[idx];
    const updated: AutomationRule = {
      ...cur,
      enabled,
      updatedAt: now,
      nextRunAt: enabled ? computeNextRunAt({ ...cur, enabled: true }, now) : null,
    };
    this.rules[idx] = updated;
    this.save();
    return { ...updated };
  }

  markRunStarted(id: string, now: number = Date.now()): AutomationRule | null {
    const idx = this.rules.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const cur = this.rules[idx];
    const updated: AutomationRule = {
      ...cur,
      lastRunAt: now,
      lastStatus: "running",
      lastSummary: "执行中…",
      nextRunAt: cur.enabled ? computeNextRunAt(cur, now) : null,
      updatedAt: now,
    };
    this.rules[idx] = updated;
    this.save();
    return { ...updated };
  }

  markRunFinished(
    id: string,
    status: "ok" | "error",
    summary: string,
    now: number = Date.now(),
  ): AutomationRule | null {
    const idx = this.rules.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const cur = this.rules[idx];
    const updated: AutomationRule = {
      ...cur,
      lastStatus: status,
      lastSummary: summary.trim().slice(0, 260),
      runCount: cur.runCount + 1,
      nextRunAt: cur.enabled ? computeNextRunAt(cur, now) : null,
      updatedAt: now,
    };
    this.rules[idx] = updated;
    this.save();
    return { ...updated };
  }

  deleteRule(id: string): boolean {
    const before = this.rules.length;
    this.rules = this.rules.filter((r) => r.id !== id);
    if (this.rules.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  listDueRules(now: number = Date.now()): AutomationRule[] {
    return this.rules
      .filter((r) => r.enabled && r.lastStatus !== "running" && r.nextRunAt !== null && r.nextRunAt <= now)
      .map((r) => ({ ...r }));
  }
}
