// SPDX-License-Identifier: GPL-3.0-only

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface SkillDefinition {
  id: string;
  name: string;
  content: string;
  builtin: boolean;
}

export interface CustomSkill {
  id: string;
  name: string;
  content: string;
  createdAt: number;
}

export interface RolePromptConfig {
  promptOverride: string | null;
  enabledSkills: string[];
}

export interface PromptStoreSnapshot {
  autoReadRepoAgentsMd: boolean;
  roles: Record<string, RolePromptConfig>;
  customSkills: CustomSkill[];
}

export const BUILTIN_SKILLS: readonly SkillDefinition[] = [
  {
    id: "minimal-diff",
    name: "最小改动原则",
    content: "仅修改与当前任务直接相关的代码，不顺手重构无关文件，保持变更最小且易于审查。",
    builtin: true,
  },
  {
    id: "run-tests",
    name: "交付前必跑单测",
    content: "完成改动后必须执行相关单元测试或编译校验，并在汇报中附上实际执行的命令与结果。",
    builtin: true,
  },
  {
    id: "cn-concise",
    name: "中文简洁汇报",
    content: "面向用户的阶段汇报与总结默认使用简洁中文：先给结论与关键结果，再列改动文件与校验状态。",
    builtin: true,
  },
  {
    id: "readonly-review",
    name: "严格只读审查",
    content: "审查阶段严禁修改任何业务源码，仅读取变更 diff 与执行只读校验，并给出具体可操作的问题清单。",
    builtin: true,
  },
  {
    id: "no-blocking-ask",
    name: "禁止阻塞追问",
    content: "严禁在执行回合中调用阻塞式交互追问工具；若信息不足或受阻，请在最终回复中直接写明阻塞点并结束回合。",
    builtin: true,
  },
];

const DEFAULT_ROLE_SKILLS: Record<string, string[]> = {
  chief: ["cn-concise", "no-blocking-ask"],
  coder: ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"],
  reviewer: ["readonly-review", "cn-concise", "no-blocking-ask"],
};

const MAX_REPO_GUIDE_CHARS = 4000;

export class TeamPromptStore {
  private readonly baseDir: string;
  private readonly storeFilePath?: string;
  private state: PromptStoreSnapshot;

  constructor(params: { baseDir: string; storeFilePath?: string }) {
    this.baseDir = params.baseDir;
    this.storeFilePath = params.storeFilePath;
    this.state = this.load();
  }

  private load(): PromptStoreSnapshot {
    const empty: PromptStoreSnapshot = {
      autoReadRepoAgentsMd: true,
      roles: {},
      customSkills: [],
    };
    if (!this.storeFilePath || !existsSync(this.storeFilePath)) {
      return empty;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.storeFilePath, "utf8")) as Record<string, unknown>;
      const autoReadRepoAgentsMd =
        typeof parsed.autoReadRepoAgentsMd === "boolean" ? parsed.autoReadRepoAgentsMd : true;
      const customSkills: CustomSkill[] = Array.isArray(parsed.customSkills)
        ? parsed.customSkills
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
            .map((item) => ({
              id: typeof item.id === "string" ? item.id.trim() : "",
              name: typeof item.name === "string" ? item.name.trim() : "",
              content: typeof item.content === "string" ? item.content.trim() : "",
              createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
            }))
            .filter((item) => Boolean(item.id && item.name && item.content))
        : [];
      const roles: Record<string, RolePromptConfig> = {};
      if (parsed.roles && typeof parsed.roles === "object") {
        for (const [roleId, rawCfg] of Object.entries(parsed.roles as Record<string, unknown>)) {
          if (!rawCfg || typeof rawCfg !== "object") continue;
          const obj = rawCfg as Record<string, unknown>;
          const promptOverride =
            typeof obj.promptOverride === "string" && obj.promptOverride.trim().length > 0
              ? obj.promptOverride
              : null;
          const enabledSkills = Array.isArray(obj.enabledSkills)
            ? obj.enabledSkills.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
            : [...(DEFAULT_ROLE_SKILLS[roleId] ?? [])];
          roles[roleId] = { promptOverride, enabledSkills };
        }
      }
      return { autoReadRepoAgentsMd, roles, customSkills };
    } catch {
      return empty;
    }
  }

  private save(): void {
    if (!this.storeFilePath) return;
    mkdirSync(dirname(this.storeFilePath), { recursive: true });
    const tmp = `${this.storeFilePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.storeFilePath);
  }

  getAutoReadRepoAgentsMd(): boolean {
    return this.state.autoReadRepoAgentsMd;
  }

  setAutoReadRepoAgentsMd(enabled: boolean): void {
    this.state.autoReadRepoAgentsMd = Boolean(enabled);
    this.save();
  }

  listAllSkills(): SkillDefinition[] {
    return [
      ...BUILTIN_SKILLS,
      ...this.state.customSkills.map((s) => ({
        id: s.id,
        name: s.name,
        content: s.content,
        builtin: false,
      })),
    ];
  }

  getDefaultRolePrompt(skillRelPath?: string): string {
    if (!skillRelPath) return "";
    const full = resolve(this.baseDir, skillRelPath);
    if (!existsSync(full)) return "";
    return readFileSync(full, "utf8").trim();
  }

  getRoleConfig(roleId: string): RolePromptConfig {
    const existing = this.state.roles[roleId];
    if (existing) {
      return {
        promptOverride: existing.promptOverride,
        enabledSkills: [...existing.enabledSkills],
      };
    }
    return {
      promptOverride: null,
      enabledSkills: [...(DEFAULT_ROLE_SKILLS[roleId] ?? [])],
    };
  }

  getRoleView(roleId: string, skillRelPath?: string): {
    roleId: string;
    defaultPrompt: string;
    effectivePrompt: string;
    isCustomized: boolean;
    enabledSkills: string[];
  } {
    const defaultPrompt = this.getDefaultRolePrompt(skillRelPath);
    const cfg = this.getRoleConfig(roleId);
    const isCustomized = Boolean(cfg.promptOverride && cfg.promptOverride.trim().length > 0);
    return {
      roleId,
      defaultPrompt,
      effectivePrompt: isCustomized ? cfg.promptOverride!.trim() : defaultPrompt,
      isCustomized,
      enabledSkills: cfg.enabledSkills,
    };
  }

  updateRolePrompt(roleId: string, prompt: string | null, defaultPrompt: string): void {
    const cur = this.getRoleConfig(roleId);
    const clean = typeof prompt === "string" ? prompt.trim() : "";
    cur.promptOverride = !clean || clean === defaultPrompt.trim() ? null : clean;
    this.state.roles[roleId] = cur;
    this.save();
  }

  resetRolePrompt(roleId: string): void {
    const cur = this.getRoleConfig(roleId);
    cur.promptOverride = null;
    cur.enabledSkills = [...(DEFAULT_ROLE_SKILLS[roleId] ?? [])];
    this.state.roles[roleId] = cur;
    this.save();
  }

  setRoleSkills(roleId: string, skillIds: string[]): void {
    const validIds = new Set(this.listAllSkills().map((s) => s.id));
    const unique = Array.from(new Set(skillIds.map((s) => s.trim()).filter((s) => validIds.has(s))));
    const cur = this.getRoleConfig(roleId);
    cur.enabledSkills = unique;
    this.state.roles[roleId] = cur;
    this.save();
  }

  toggleRoleSkill(roleId: string, skillId: string, enabled?: boolean): boolean {
    const validIds = new Set(this.listAllSkills().map((s) => s.id));
    if (!validIds.has(skillId)) return false;
    const cur = this.getRoleConfig(roleId);
    const has = cur.enabledSkills.includes(skillId);
    const nextEnabled = typeof enabled === "boolean" ? enabled : !has;
    cur.enabledSkills = nextEnabled
      ? Array.from(new Set([...cur.enabledSkills, skillId]))
      : cur.enabledSkills.filter((id) => id !== skillId);
    this.state.roles[roleId] = cur;
    this.save();
    return nextEnabled;
  }

  addCustomSkill(name: string, content: string, attachToRoleId?: string): CustomSkill {
    const cleanName = name.trim();
    const cleanContent = content.trim();
    if (!cleanName || !cleanContent) {
      throw new Error("Skill name and content are required");
    }
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24);
    const id = `custom-${slug || "skill"}-${Date.now().toString(36).slice(-4)}`;
    const skill: CustomSkill = {
      id,
      name: cleanName,
      content: cleanContent,
      createdAt: Date.now(),
    };
    this.state.customSkills.push(skill);
    if (attachToRoleId) {
      const cur = this.getRoleConfig(attachToRoleId);
      cur.enabledSkills = Array.from(new Set([...cur.enabledSkills, id]));
      this.state.roles[attachToRoleId] = cur;
    }
    this.save();
    return skill;
  }

  deleteCustomSkill(skillId: string): boolean {
    const before = this.state.customSkills.length;
    this.state.customSkills = this.state.customSkills.filter((s) => s.id !== skillId);
    if (this.state.customSkills.length === before) return false;
    for (const cfg of Object.values(this.state.roles)) {
      cfg.enabledSkills = cfg.enabledSkills.filter((id) => id !== skillId);
    }
    this.save();
    return true;
  }

  /**
   * Composes the full runtime system prompt injected ahead of a role's task prompt:
   * 1) Effective role prompt (custom override or built-in skills/<role>.md)
   * 2) Active built-in & custom skills attached to this role
   * 3) Optional repository AGENTS.md / CLAUDE.md guidelines when bound to a local directory
   */
  composePrompt(params: {
    roleId: string;
    skillRelPath?: string;
    projectPath?: string | null;
    projectInstructions?: string | null;
    autoReadAgentsMdOverride?: boolean;
    body: string;
  }): string {
    const view = this.getRoleView(params.roleId, params.skillRelPath);
    const sections: string[] = [];

    if (view.effectivePrompt) {
      sections.push(view.effectivePrompt);
    }

    const skillMap = new Map(this.listAllSkills().map((s) => [s.id, s]));
    const activeSkills = view.enabledSkills
      .map((id) => skillMap.get(id))
      .filter((s): s is SkillDefinition => Boolean(s));
    if (activeSkills.length > 0) {
      sections.push(
        "## Enabled Skills\n" +
          activeSkills.map((s) => `- **${s.name}**：${s.content}`).join("\n"),
      );
    }

    if (params.projectInstructions && params.projectInstructions.trim()) {
      sections.push(`## Project Instructions\n${params.projectInstructions.trim()}`);
    }

    const shouldReadRepoGuide =
      typeof params.autoReadAgentsMdOverride === "boolean"
        ? params.autoReadAgentsMdOverride
        : this.state.autoReadRepoAgentsMd;

    if (shouldReadRepoGuide && params.projectPath) {
      const repoGuide = this.readRepoGuide(params.projectPath);
      if (repoGuide) {
        sections.push(`## Repository Guidelines (${repoGuide.fileName})\n${repoGuide.text}`);
      }
    }

    const header = sections.join("\n\n").trim();
    if (!header) return params.body;
    return params.body ? `${header}\n\n---\n\n${params.body}` : header;
  }

  /**
   * Async TCC-safe variant of [composePrompt]: reads repo AGENTS.md / CLAUDE.md in a bounded
   * subprocess so macOS Removable-Volume / TCC permission prompts on external drives never
   * freeze the Node.js event loop.
   */
  async composePromptAsync(params: {
    roleId: string;
    skillRelPath?: string;
    projectPath?: string | null;
    projectInstructions?: string | null;
    autoReadAgentsMdOverride?: boolean;
    body: string;
  }): Promise<string> {
    const view = this.getRoleView(params.roleId, params.skillRelPath);
    const sections: string[] = [];

    if (view.effectivePrompt) {
      sections.push(view.effectivePrompt);
    }

    const skillMap = new Map(this.listAllSkills().map((s) => [s.id, s]));
    const activeSkills = view.enabledSkills
      .map((id) => skillMap.get(id))
      .filter((s): s is SkillDefinition => Boolean(s));
    if (activeSkills.length > 0) {
      sections.push(
        "## Enabled Skills\n" +
          activeSkills.map((s) => `- **${s.name}**：${s.content}`).join("\n"),
      );
    }

    if (params.projectInstructions && params.projectInstructions.trim()) {
      sections.push(`## Project Instructions\n${params.projectInstructions.trim()}`);
    }

    const shouldReadRepoGuide =
      typeof params.autoReadAgentsMdOverride === "boolean"
        ? params.autoReadAgentsMdOverride
        : this.state.autoReadRepoAgentsMd;

    if (shouldReadRepoGuide && params.projectPath) {
      const repoGuide = await this.readRepoGuideSafeAsync(params.projectPath, 1500);
      if (repoGuide) {
        sections.push(`## Repository Guidelines (${repoGuide.fileName})\n${repoGuide.text}`);
      }
    }

    const header = sections.join("\n\n").trim();
    if (!header) return params.body;
    return params.body ? `${header}\n\n---\n\n${params.body}` : header;
  }

  private async readRepoGuideSafeAsync(
    projectPath: string,
    timeoutMs = 1500,
  ): Promise<{ fileName: string; text: string } | null> {
    for (const candidate of ["AGENTS.md", "CLAUDE.md"]) {
      const full = join(projectPath, candidate);
      const raw = await new Promise<string | null>((resolveRead) => {
        let settled = false;
        const finish = (val: string | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveRead(val);
        };
        const child = execFile(
          "/bin/cat",
          [full],
          { encoding: "utf8", maxBuffer: 256 * 1024, timeout: timeoutMs },
          (err, stdout) => {
            if (err) finish(null);
            else finish(typeof stdout === "string" ? stdout.trim() : null);
          },
        );
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          finish(null);
        }, timeoutMs + 200);
      });
      if (!raw) continue;
      const text =
        raw.length > MAX_REPO_GUIDE_CHARS
          ? `${raw.slice(0, MAX_REPO_GUIDE_CHARS)}\n...(truncated)`
          : raw;
      return { fileName: candidate, text };
    }
    return null;
  }

  private readRepoGuide(projectPath: string): { fileName: string; text: string } | null {
    for (const candidate of ["AGENTS.md", "CLAUDE.md"]) {
      const full = join(projectPath, candidate);
      if (!existsSync(full)) continue;
      try {
        const raw = readFileSync(full, "utf8").trim();
        if (!raw) continue;
        const text =
          raw.length > MAX_REPO_GUIDE_CHARS
            ? `${raw.slice(0, MAX_REPO_GUIDE_CHARS)}\n...(truncated)`
            : raw;
        return { fileName: candidate, text };
      } catch {
        // Ignore unreadable repo guide and continue gracefully.
      }
    }
    return null;
  }
}
