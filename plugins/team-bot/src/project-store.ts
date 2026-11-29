// SPDX-License-Identifier: GPL-3.0-only

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

export interface ProjectConfig {
  id: string;
  name: string;
  path: string;
  aliases: string[];
  baseBranch: string;
  instructions: string;
  autoReadAgentsMd: boolean;
  source: "t3" | "manual";
  updatedAt: number;
}

export interface DiscoveredProjectInput {
  id: string;
  title: string;
  path: string;
}

function detectGitDefaultBranch(repoPath: string): string {
  try {
    const out = execFileSync("git", ["-C", repoPath, "symbolic-ref", "--short", "HEAD"], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out) return out;
  } catch {
    // Non-git directory or detached HEAD; fall back to "main".
  }
  return "main";
}

function normalizeAliases(raw: string[] | string | undefined): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，、\s]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const clean = item.trim().replace(/^#/, "");
    const lower = clean.toLowerCase();
    if (!clean || seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

function makeProjectSlug(name: string, absPath: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (clean) return clean;
  return `proj-${Math.abs([...absPath].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)).toString(36)}`;
}

export class TeamProjectStore {
  private readonly storeFilePath?: string;
  private projects: ProjectConfig[];

  constructor(storeFilePath?: string) {
    this.storeFilePath = storeFilePath;
    this.projects = this.load();
  }

  private load(): ProjectConfig[] {
    if (!this.storeFilePath || !existsSync(this.storeFilePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.storeFilePath, "utf8")) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).projects)
          ? ((parsed as Record<string, unknown>).projects as unknown[])
          : [];
      const out: ProjectConfig[] = [];
      const seenPaths = new Set<string>();
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const rawPath = typeof rec.path === "string" ? rec.path.trim() : "";
        if (!rawPath) continue;
        const absPath = resolve(rawPath);
        if (seenPaths.has(absPath)) continue;
        seenPaths.add(absPath);
        const name = (typeof rec.name === "string" && rec.name.trim()) || basename(absPath) || "project";
        const id = (typeof rec.id === "string" && rec.id.trim()) || makeProjectSlug(name, absPath);
        out.push({
          id,
          name,
          path: absPath,
          aliases: normalizeAliases(Array.isArray(rec.aliases) ? (rec.aliases as string[]) : []),
          baseBranch: (typeof rec.baseBranch === "string" && rec.baseBranch.trim()) || "main",
          instructions: typeof rec.instructions === "string" ? rec.instructions.trim() : "",
          autoReadAgentsMd: typeof rec.autoReadAgentsMd === "boolean" ? rec.autoReadAgentsMd : true,
          source: rec.source === "t3" ? "t3" : "manual",
          updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private save(): void {
    if (!this.storeFilePath) return;
    mkdirSync(dirname(this.storeFilePath), { recursive: true });
    const tmp = `${this.storeFilePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify({ projects: this.projects }, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(tmp, this.storeFilePath);
  }

  /**
   * Merges discovered T3 Code projects into the local project catalog without clobbering
   * user-configured aliases, baseBranch, or instructions.
   */
  syncDiscoveredProjects(discovered: DiscoveredProjectInput[]): boolean {
    let changed = false;

    // 清理失效的 T3 项目：项目被移走/归档后注册表若仍留着死路径，自动化任务会
    // 反复派单到它并必然失败（真机：teahouse-mobile 归档后每 3 小时一条
    // `No T3 Code project matches`，面板还显示 dispatched）。只在**成功发现
    // 至少一批项目**时清理，避免 T3 暂时不可用时 discovered 为空误删全表；
    // 用户手工配置的项目（source != "t3"）一律不动。
    if (discovered.length > 0) {
      const livePaths = new Set(discovered.map((d) => resolve(d.path.trim())).filter(Boolean));
      const before = this.projects.length;
      this.projects = this.projects.filter(
        (p) => p.source !== "t3" || livePaths.has(resolve(p.path)),
      );
      if (this.projects.length !== before) changed = true;
    }

    // 清理可能删掉了条目，索引必须在清理之后重建（否则 byPath 仍指向已删项目）。
    const byPath = new Map(this.projects.map((p) => [resolve(p.path), p]));
    const usedIds = new Set(this.projects.map((p) => p.id));

    for (const d of discovered) {
      const rawPath = d.path?.trim();
      if (!rawPath) continue;
      const absPath = resolve(rawPath);
      const existing = byPath.get(absPath);
      if (existing) {
        continue;
      }
      const name = d.title?.trim() || basename(absPath) || "project";
      let id = makeProjectSlug(name, absPath);
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${makeProjectSlug(name, absPath)}-${suffix++}`;
      }
      usedIds.add(id);
      const entry: ProjectConfig = {
        id,
        name,
        path: absPath,
        aliases: [],
        baseBranch: detectGitDefaultBranch(absPath),
        instructions: "",
        autoReadAgentsMd: true,
        source: "t3",
        updatedAt: Date.now(),
      };
      this.projects.push(entry);
      byPath.set(absPath, entry);
      changed = true;
    }
    if (changed) {
      this.save();
    }
    return changed;
  }

  listProjects(): ProjectConfig[] {
    return this.projects.map((p) => ({ ...p, aliases: [...p.aliases] }));
  }

  getById(id: string): ProjectConfig | null {
    const clean = id.trim();
    if (!clean) return null;
    const found = this.projects.find((p) => p.id === clean);
    return found ? { ...found, aliases: [...found.aliases] } : null;
  }

  getByPath(pathStr: string): ProjectConfig | null {
    const clean = pathStr.trim();
    if (!clean) return null;
    const abs = resolve(clean);
    const found = this.projects.find((p) => resolve(p.path) === abs);
    return found ? { ...found, aliases: [...found.aliases] } : null;
  }

  /**
   * Matches a project by id, name, alias, basename, or absolute path (case-insensitive).
   */
  matchReference(ref: string | null | undefined): ProjectConfig | null {
    if (!ref) return null;
    const clean = ref.trim().replace(/^#/, "");
    if (!clean) return null;
    const lower = clean.toLowerCase();

    // 1. Exact id / name / alias / path match
    for (const p of this.projects) {
      if (
        p.id.toLowerCase() === lower ||
        p.name.toLowerCase() === lower ||
        resolve(p.path).toLowerCase() === lower ||
        basename(p.path).toLowerCase() === lower ||
        p.aliases.some((a) => a.toLowerCase() === lower)
      ) {
        return { ...p, aliases: [...p.aliases] };
      }
    }
    return null;
  }

  /**
   * Extracts an explicit `#project` or `#alias` tag from user chat text.
   */
  resolveFromHashTag(text: string): { project: ProjectConfig; cleanedText: string; tag: string } | null {
    const matches = [...text.matchAll(/(?:^|\s)#([^\s#,，。!?！？:：;；]+)/g)];
    for (const m of matches) {
      const token = m[1]?.trim();
      if (!token) continue;
      const found = this.matchReference(token);
      if (found) {
        const cleanedText = text.replace(m[0], " ").replace(/\s+/g, " ").trim();
        return { project: found, cleanedText: cleanedText || text.trim(), tag: `#${token}` };
      }
    }
    return null;
  }

  /**
   * Scans natural-language text for an unambiguous mention of a single known project name or alias.
   */
  inferUniqueMentionInText(text: string): ProjectConfig | null {
    const lower = text.toLowerCase();
    const hits: ProjectConfig[] = [];
    for (const p of this.projects) {
      const candidates = [p.name, p.id, ...p.aliases].filter((c) => c.trim().length >= 2);
      if (candidates.some((c) => lower.includes(c.toLowerCase()))) {
        hits.push(p);
      }
    }
    return hits.length === 1 ? { ...hits[0], aliases: [...hits[0].aliases] } : null;
  }

  addOrUpdateProject(input: {
    id?: string;
    name?: string;
    path: string;
    aliases?: string[] | string;
    baseBranch?: string;
    instructions?: string;
    autoReadAgentsMd?: boolean;
    source?: "t3" | "manual";
  }): ProjectConfig {
    const rawPath = input.path.trim();
    if (!rawPath) throw new Error("Project path is required");
    const absPath = resolve(rawPath);
    const existing =
      (input.id ? this.projects.find((p) => p.id === input.id) : undefined) ??
      this.projects.find((p) => resolve(p.path) === absPath);

    if (existing) {
      if (input.name && input.name.trim()) existing.name = input.name.trim();
      existing.path = absPath;
      if (input.aliases !== undefined) existing.aliases = normalizeAliases(input.aliases);
      if (input.baseBranch !== undefined && input.baseBranch.trim()) {
        existing.baseBranch = input.baseBranch.trim();
      }
      if (input.instructions !== undefined) existing.instructions = input.instructions.trim();
      if (typeof input.autoReadAgentsMd === "boolean") {
        existing.autoReadAgentsMd = input.autoReadAgentsMd;
      }
      existing.updatedAt = Date.now();
      this.save();
      return { ...existing, aliases: [...existing.aliases] };
    }

    const name = input.name?.trim() || basename(absPath) || "project";
    const usedIds = new Set(this.projects.map((p) => p.id));
    let id = input.id?.trim() || makeProjectSlug(name, absPath);
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${makeProjectSlug(name, absPath)}-${suffix++}`;
    }
    const created: ProjectConfig = {
      id,
      name,
      path: absPath,
      aliases: normalizeAliases(input.aliases),
      baseBranch: input.baseBranch?.trim() || detectGitDefaultBranch(absPath),
      instructions: input.instructions?.trim() || "",
      autoReadAgentsMd: typeof input.autoReadAgentsMd === "boolean" ? input.autoReadAgentsMd : true,
      source: input.source ?? "manual",
      updatedAt: Date.now(),
    };
    this.projects.push(created);
    this.save();
    return { ...created, aliases: [...created.aliases] };
  }

  removeProject(id: string): boolean {
    const before = this.projects.length;
    this.projects = this.projects.filter((p) => p.id !== id.trim());
    if (this.projects.length === before) return false;
    this.save();
    return true;
  }
}
