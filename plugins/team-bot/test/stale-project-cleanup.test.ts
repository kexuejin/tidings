// SPDX-License-Identifier: GPL-3.0-only

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { TeamProjectStore, type ProjectConfig } from "../src/project-store.ts";

/**
 * 失效 T3 项目清理。真机现场（2026-11-29）：teahouse-mobile 被归档后，项目注册表
 * 仍留着它的死路径，自动化每 3 小时派单到它并必然失败（No T3 Code project matches）。
 *
 * 三条判据：
 * 1. 成功发现一批项目时，不再存在的 T3 条目被清除；
 * 2. 用户手工配置的项目（source=manual）即使路径不存在也不动；
 * 3. discovered 为空（T3 暂时不可用）时不清理 —— 不能把"没发现"当成"都失效"。
 */
test("stale t3 projects are pruned only on a successful discovery", () => {
  const dir = mkdtempSync(join(tmpdir(), "tenon-project-cleanup-"));
  const file = join(dir, "projects.json");
  const stalePath = join(dir, "archived-project");
  const livePath = join(dir, "live-project");

  const store = new TeamProjectStore(file);
  // 预置：一个失效的 t3 项目 + 一个失效的手工项目 + 一个现存 t3 项目。
  (store as unknown as { projects: ProjectConfig[] }).projects = [
    {
      id: "archived", name: "archived", path: stalePath, aliases: [], baseBranch: "main",
      instructions: "", autoReadAgentsMd: true, source: "t3", updatedAt: 1,
    },
    {
      id: "manual-keep", name: "manual", path: stalePath, aliases: [], baseBranch: "main",
      instructions: "", autoReadAgentsMd: true, source: "manual", updatedAt: 1,
    },
    {
      id: "live", name: "live", path: livePath, aliases: [], baseBranch: "main",
      instructions: "", autoReadAgentsMd: true, source: "t3", updatedAt: 1,
    },
  ];

  // ① discovered 为空 ⇒ 什么都不删（T3 暂时不可用不是"全部失效"）。
  store.syncDiscoveredProjects([]);
  let ids = store.listProjects().map((p) => p.id).sort();
  assert.deepEqual(ids, ["archived", "live", "manual-keep"]);

  // ② 成功发现 live ⇒ archived 被清、manual 保留、live 保留。
  store.syncDiscoveredProjects([{ id: "live", title: "live", path: livePath }]);
  ids = store.listProjects().map((p) => p.id).sort();
  assert.deepEqual(ids, ["live", "manual-keep"]);

  rmSync(dir, { recursive: true, force: true });
});
