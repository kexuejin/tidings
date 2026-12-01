// SPDX-License-Identifier: GPL-3.0-only

import { existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseAfterRefs, wouldCreateNeedCycle } from "./needs.ts";
import { decodeAvatar, GUIDE_BOT_ID, type TeamProfile } from "./team-store.ts";
import type { MemoryKind, MemoryScope } from "./memory-store.ts";
import { summarizeTitle, type BotInboundEvent } from "./orchestrator.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OrchestratorInternal = any;

export async function handleTeamCommand(orch: OrchestratorInternal, event: BotInboundEvent): Promise<void> {
  const cmd = (event.command ?? "").trim().toLowerCase();
  const args = event.args ?? [];
  const replyBot = orch.rosterStore.getRole(event.botId)?.roleId ?? orch.defaultSpeakerId();

  switch (cmd) {
    case "teams": {
      const teams = orch.rosterStore.listTeams();
      if (teams.length === 0) {
        await orch.emit(
          replyBot,
          event.conversationId,
          `当前尚未组建团队（处于零角色引导态）。直接跟 \`@${GUIDE_BOT_ID}\` 描述你想组建的团队，或在侧边栏「看板 / 团队与角色」一键创建。`,
          event.messageId,
          `${event.eventId}:teams-empty`,
        );
        return;
      }
      const lines = ["**已组建团队清单**"];
      for (const t of teams) {
        const tav = decodeAvatar(t.avatar);
        const leader = orch.rosterStore.getRole(t.leaderRoleId);
        const members = t.memberRoleIds
          .map((id) => {
            const r = orch.rosterStore.getRole(id);
            return r ? `${decodeAvatar(r.avatar).emoji}@${r.roleId}(${r.displayName})` : `@${id}`;
          })
          .join(" · ");
        lines.push(
          `- ${tav.emoji} **${t.name}** · Leader: \`@${t.leaderRoleId}\`(${leader?.displayName ?? t.leaderRoleId}) · 成员：${members || "暂无"}`,
        );
      }
      await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:teams`);
      return;
    }

    case "projects": {
      await orch.refreshRunnerCatalog(true);
      const projects = orch.projectStore.listProjects();
      if (projects.length === 0) {
        await orch.emit(replyBot, event.conversationId, "当前尚未关联任何项目。请在插件「项目」页添加本地仓库或同步 T3 Code 项目。", event.messageId, `${event.eventId}:projects-empty`);
        return;
      }
      const lines = ["**可用项目清单**（聊天中可用 `#项目名` 或提及别名指派）"];
      for (const p of projects) {
        const aliasText = p.aliases.length > 0 ? ` · 别名：${p.aliases.join(" / ")}` : "";
        lines.push(`- \`#${p.id}\` **${p.name}**${aliasText} · 基线 \`${p.baseBranch}\` · \`${p.path}\``);
      }
      await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:projects`);
      return;
    }

    case "bots": {
      const healthEntries = await Promise.all(
        orch.runners.listServerIds().map(async (serverId) => {
          try {
            const res = await orch.runners.callTool(
              serverId, "runner_list_targets", {}, orch.constructor.RUNNER_PROBE_TIMEOUT_MS ?? 8000,
            );
            return [serverId, res.healthy === true ? "online" : `degraded (${String(res.detail ?? "")})`] as const;
          } catch (err) {
            return [serverId, `offline (${err instanceof Error ? err.message : String(err)})`] as const;
          }
        }),
      );
      const healthMap = new Map(healthEntries);
      const allRoles = orch.rosterStore.listAllRoles(true);
      const sessions = orch.store.listRoleSessions(event.conversationId);
      const lines = ["**当前在线角色清单**"];
      for (const r of allRoles) {
        const eff = orch.resolveRoleExecution(r);
        const runnerState = healthMap.get(eff.runner) ?? "unconfigured";
        const av = decodeAvatar(r.avatar);
        const cnt = sessions.filter((s) => s.botId === r.roleId).length;
        lines.push(
          `- ${av.emoji} \`@${r.roleId}\` (${r.displayName} · ${r.title}) · runner=\`${eff.runner}\` [${runnerState}] · model=\`${eff.displayLabel}\` · isolation=\`${r.isolation}\` · ${cnt > 0 ? `${cnt} 隔离线程` : "未启动"}`,
        );
      }
      await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:bots`);
      return;
    }

    case "use": {
      const rawPath = args.join(" ").trim();
      if (!rawPath) {
        const current = orch.store.getConversationSettings(event.conversationId).projectPath;
        await orch.emit(replyBot, event.conversationId, current ? `当前会话兼容目录：\`${current}\`` : "当前会话未绑定目录（支持在消息里用 `#项目名` 随时指定项目）。", event.messageId, `${event.eventId}:use-show`);
        return;
      }
      if (!orch.isOwnerEvent(event)) {
        await orch.emit(
          replyBot,
          event.conversationId,
          "仅当前宿主设备拥有者（及已信任的自有设备）可修改宿主机工作目录绑定。",
          event.messageId,
          `${event.eventId}:use-owner-only`,
        );
        return;
      }
      if (rawPath.toLowerCase() === "off" || rawPath.toLowerCase() === "clear" || rawPath.toLowerCase() === "none") {
        orch.store.setProjectPath(event.conversationId, null);
        await orch.emit(replyBot, event.conversationId, "已解除会话默认目录绑定（回到无项目 Scratch 模式）。", event.messageId, `${event.eventId}:use-off`);
        return;
      }
      const abs = resolve(rawPath);
      orch.store.setProjectPath(event.conversationId, abs);
      if (existsSync(abs)) {
        orch.projectStore.addOrUpdateProject({ path: abs, source: "manual" });
      }
      await orch.emit(replyBot, event.conversationId, `已关联项目目录：\`${abs}\``, event.messageId, `${event.eventId}:use-set`);
      return;
    }

    case "new": {
      const target = args[0]?.trim().replace(/^@/, "");
      const cleared = orch.store.clearRoleSession(event.conversationId, target || undefined);
      await orch.emit(replyBot, event.conversationId, target ? `已重置 \`@${target}\` 的会话线程（清除 ${cleared} 条）。` : `已重置本会话全部角色线程（清除 ${cleared} 条）。`, event.messageId, `${event.eventId}:new`);
      return;
    }

    case "status": {
      const active = orch.activeJobs.get(event.conversationId) ?? [];
      const stats = orch.scheduler.getStats();
      const openTickets = orch.store.listTickets({
        conversationId: event.conversationId,
        stages: ["queued", "working", "question", "stalled"],
        limit: 10,
      });
      const lines = [
        `**Team Bot 状态**`,
        `- 团队数：${orch.rosterStore.listTeams().length} · 自定义角色数：${orch.rosterStore.listCustomRoles().length}`,
        // 读数各自成行：窄气泡里一整行长串会把 `0/1` 孤零零折到下一行，
        // 数字和它的标签分离（真机 760px 窗实测）。拆行后每行都短，不会在数字处断。
        `- 普通槽位：${stats.activeNormal}/${stats.maxConcurrent}（排队 ${stats.queuedNormal}）`,
        `- 追问专槽：${stats.activeHuman}/1（排队 ${stats.queuedHuman}）`,
        `- 运行中任务：${active.length > 0 ? active.map((j) => `${j.ticketId ? `#${j.ticketId} ` : ""}@${j.botId}(${j.jobId})`).join(", ") : "无"}`,
        ...(openTickets.length > 0
          ? [
              `- 进行中工单：`,
              ...openTickets.map(
                (t) => `  - \`#${t.ticketId}\` [${t.stage}] \`@${t.workerBotId}\` · ${t.title}`,
              ),
            ]
          : []),
      ];
      await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:status`);
      return;
    }

    case "stop": {
      const targetTicketArg = args[0]?.trim().replace(/^#/, "").toUpperCase() ?? "";
      if (/^T-\d+$/.test(targetTicketArg)) {
        const targetTicket = orch.store.getTicket(targetTicketArg);
        if (!targetTicket || targetTicket.conversationId !== event.conversationId) {
          await orch.emit(replyBot, event.conversationId, `未找到本会话的工单 \`#${targetTicketArg}\`。`, event.messageId, `${event.eventId}:stop-missing`);
          return;
        }
        orch.cancelledTickets.add(targetTicket.ticketId);
        orch.scheduler.cancelQueued(targetTicket.ticketId);
        const convJobs = orch.activeJobs.get(event.conversationId) ?? [];
        const matching = convJobs.filter((j) => j.ticketId === targetTicket.ticketId || j.runId === targetTicket.runId);
        for (const job of matching) {
          await orch.runners.callTool(job.runnerServerId, "runner_cancel_job", { jobId: job.jobId }, 5000).catch(() => {});
        }
        const remaining = convJobs.filter((j) => !matching.includes(j));
        if (remaining.length === 0) orch.activeJobs.delete(event.conversationId);
        else orch.activeJobs.set(event.conversationId, remaining);

        orch.store.updateTicket(targetTicket.ticketId, {
          stage: "stopped",
          endedAt: Date.now(),
          summary: "已通过 /stop 定向中止。",
        });
        orch.store.updateTaskRun(
          targetTicket.runId,
          { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: `#${targetTicket.ticketId} 已定向中止。` },
          { at: Date.now(), actor: "人工", summary: `/stop ${targetTicket.ticketId} 中止工单` },
        );
        await orch.emit(replyBot, event.conversationId, `已中止工单 \`#${targetTicket.ticketId}\`（不影响其他并发工单）。`, event.messageId, `${event.eventId}:stop-one`, {
          ticketId: targetTicket.ticketId,
          runId: targetTicket.runId,
        });
        return;
      }

      orch.cancelledConversations.add(event.conversationId);
      const openTickets = orch.store.listTickets({
        conversationId: event.conversationId,
        stages: ["queued", "working", "question", "stalled"],
        limit: 50,
      });
      for (const t of openTickets) {
        orch.cancelledTickets.add(t.ticketId);
        orch.scheduler.cancelQueued(t.ticketId);
        orch.store.updateTicket(t.ticketId, {
          stage: "stopped",
          endedAt: Date.now(),
          summary: "已在聊天中断。",
        });
      }
      const active = [...(orch.activeJobs.get(event.conversationId) ?? [])];
      for (const job of active) {
        await orch.runners.callTool(job.runnerServerId, "runner_cancel_job", { jobId: job.jobId }, 5000).catch(() => {});
        if (job.runId) {
          orch.store.updateTaskRun(job.runId, { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已在聊天中断。" }, { at: Date.now(), actor: "人工", summary: "/stop 中断任务" });
        }
      }
      orch.activeJobs.delete(event.conversationId);
      const totalStopped = Math.max(active.length, openTickets.length);
      await orch.emit(replyBot, event.conversationId, totalStopped > 0 ? `已中断 ${totalStopped} 个运行中任务。` : "当前没有运行中任务。", event.messageId, `${event.eventId}:stop`);
      return;
    }

    case "need": {
      await orch.handleNeedCommand(event, replyBot, args);
      return;
    }

    case "memory": {
      await orch.handleMemoryCommand(event, replyBot, args);
      return;
    }

    default:
      await orch.emit(replyBot, event.conversationId, `未知命令 \`/${cmd}\`。可用命令：\`/teams\` \`/bots\` \`/projects\` \`/status\` \`/need\` \`/memory\` \`/new\` \`/stop\``, event.messageId, `${event.eventId}:cmd-unknown`);
  }
}

export async function handleTeamNeedCommand(orch: OrchestratorInternal, event: BotInboundEvent, replyBot: string, args: string[]): Promise<void> {
  const sub = (args[0] ?? "list").trim().toLowerCase();
  const convPath = orch.store.getConversationSettings(event.conversationId).projectPath;
  const convProject = convPath ? orch.projectStore.getByPath(convPath) : null;

  if (sub === "add") {
    let rawAfter = "";
    let roleArg = "";
    let todoOnly = false;
    let explicitProject: ProjectConfig | null = convProject;
    const textParts: string[] = [];

    for (let i = 1; i < args.length; i += 1) {
      const tok = args[i];
      if (tok === "--after" && args[i + 1]) {
        rawAfter = args[i + 1];
        i += 1;
      } else if (tok === "--with" && args[i + 1]) {
        roleArg = args[i + 1].replace(/^@/, "").trim();
        i += 1;
      } else if (tok === "--todo") {
        todoOnly = true;
      } else if (tok.startsWith("#") && !explicitProject) {
        const hit = orch.projectStore.matchReference(tok.slice(1));
        if (hit) explicitProject = hit;
        else textParts.push(tok);
      } else {
        textParts.push(tok);
      }
    }

    const description = textParts.join(" ").trim();
    if (!description) {
      await orch.emit(
        replyBot,
        event.conversationId,
        "用法：`/need add [--after N-1,N-2] [--with @角色] [--todo] <需求描述>`",
        event.messageId,
        `${event.eventId}:need-add-usage`,
      );
      return;
    }

    const afterResolved = orch.resolveAfterNeedRefs(parseAfterRefs(rawAfter));
    if (!afterResolved.ok) {
      await orch.emit(replyBot, event.conversationId, afterResolved.error, event.messageId, `${event.eventId}:need-after-err`);
      return;
    }

    const chosenRole =
      (roleArg ? orch.rosterStore.getRole(roleArg) : null) ??
      orch.rosterStore.getRole(replyBot) ??
      orch.rosterStore.getRole(orch.defaultSpeakerId()) ??
      orch.rosterStore.getGuideRole();
    const team =
      orch.rosterStore.findTeamByLeader(chosenRole.roleId) ??
      orch.rosterStore.findTeamsContainingRole(chosenRole.roleId)[0] ??
      null;

    const need = orch.store.createNeed({
      conversationId: event.conversationId,
      title: summarizeTitle(description),
      description,
      teamId: team?.teamId ?? null,
      projectId: explicitProject?.id ?? null,
      projectName: explicitProject?.name ?? null,
      projectPath: explicitProject?.path ?? null,
      startWithRoleId: chosenRole.roleId,
      afterNeedIds: afterResolved.needIds,
      autoStart: !todoOnly,
    });

    const derived = orch.deriveSingleNeedStatus(need);
    if (derived.status === "blocked") {
      const eff = orch.resolveRoleExecution(chosenRole);
      const runId = `need-run-${need.needId.toLowerCase()}`;
      orch.store.createTaskRun({
        runId,
        needCode: need.cardKey,
        conversationId: event.conversationId,
        title: need.title,
        prompt: need.description,
        roleId: chosenRole.roleId,
        lane: "backlog",
        maxHops: orch.config.maxHops,
        modelLabel: eff.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: explicitProject?.id ?? null,
        projectName: explicitProject?.name ?? null,
        projectPath: explicitProject?.path ?? null,
        summary: `等待前置需求 ${derived.waitingOnNeedIds.map((id) => `#${id}`).join(", ")} 完成后自动启动。`,
      });
      orch.store.updateTaskRun(runId, { verdict: "WAITING_DEP" });
      orch.store.updateNeed(need.needId, { runIds: [runId] });
      await orch.emit(
        replyBot,
        event.conversationId,
        `已创建依赖需求 \`#${need.cardKey}\`（${need.title}），当前状态：**blocked**（等待 ${derived.waitingOnNeedIds.map((id) => `\`#${id}\``).join(" + ")} 完成后自动交由 \`@${chosenRole.roleId}\` 启动）。`,
        event.messageId,
        `${event.eventId}:need-blocked`,
      );
      return;
    }

    if (todoOnly) {
      await orch.emit(
        replyBot,
        event.conversationId,
        `已录入待办需求 \`#${need.cardKey}\`（${need.title} · 负责 \`@${chosenRole.roleId}\`）。发送 \`/need start ${need.needId}\` 可随时启动。`,
        event.messageId,
        `${event.eventId}:need-todo`,
      );
      return;
    }

    await orch.emit(
      replyBot,
      event.conversationId,
      `已创建需求 \`#${need.cardKey}\`（${need.title}），立即交由 \`@${chosenRole.roleId}\` 启动…`,
      event.messageId,
      `${event.eventId}:need-start-ack`,
    );
    await orch.launchNeed(need);
    return;
  }

  if (sub === "start") {
    const ref = (args[1] ?? "").trim();
    const force = args.includes("--force");
    const need = ref ? orch.store.getNeed(ref) : null;
    if (!need) {
      await orch.emit(replyBot, event.conversationId, `未找到需求 \`${ref || "(空)"}\`。`, event.messageId, `${event.eventId}:need-start-miss`);
      return;
    }
    const derived = orch.deriveSingleNeedStatus(need);
    if (derived.status === "blocked" && !force) {
      await orch.emit(
        replyBot,
        event.conversationId,
        `需求 \`#${need.cardKey}\` 仍在等待前置需求 ${derived.waitingOnNeedIds.map((id) => `\`#${id}\``).join(" + ")} 完成（加 \`--force\` 可强制提前启动）。`,
        event.messageId,
        `${event.eventId}:need-start-blocked`,
      );
      return;
    }
    await orch.launchNeed(need);
    return;
  }

  if (sub === "done" || sub === "drop" || sub === "archive") {
    const ref = (args[1] ?? "").trim();
    const need = ref ? orch.store.getNeed(ref) : null;
    if (!need) {
      await orch.emit(replyBot, event.conversationId, `未找到需求 \`${ref || "(空)"}\`。`, event.messageId, `${event.eventId}:need-close-miss`);
      return;
    }
    if (sub === "archive") {
      orch.store.updateNeed(need.needId, { archivedAt: Date.now() });
      await orch.emit(replyBot, event.conversationId, `已归档需求 \`#${need.cardKey}\`。`, event.messageId, `${event.eventId}:need-archived`);
      return;
    }
    orch.store.updateNeed(need.needId, { closedOutcome: sub === "done" ? "done" : "dropped" });
    await orch.emit(
      replyBot,
      event.conversationId,
      sub === "done" ? `已标记需求 \`#${need.cardKey}\` 为完成。` : `已放弃需求 \`#${need.cardKey}\`。`,
      event.messageId,
      `${event.eventId}:need-closed`,
    );
    if (sub === "done") {
      await orch.triggerUnblockedDependentNeeds();
    }
    return;
  }

  if (sub === "after") {
    const ref = (args[1] ?? "").trim();
    const rawDeps = args.slice(2).join(" ");
    const need = ref ? orch.store.getNeed(ref) : null;
    if (!need) {
      await orch.emit(replyBot, event.conversationId, "用法：`/need after <N-id> <前置N-id,...>`", event.messageId, `${event.eventId}:need-after-usage`);
      return;
    }
    const resolved = orch.resolveAfterNeedRefs(parseAfterRefs(rawDeps), need.needId);
    if (!resolved.ok) {
      await orch.emit(replyBot, event.conversationId, resolved.error, event.messageId, `${event.eventId}:need-cycle`);
      return;
    }
    orch.store.updateNeed(need.needId, { afterNeedIds: resolved.needIds, autoStart: true });
    await orch.emit(
      replyBot,
      event.conversationId,
      resolved.needIds.length > 0
        ? `已更新 \`#${need.cardKey}\` 的前置依赖：${resolved.needIds.map((id) => `\`#${id}\``).join(" + ")}`
        : `已清空 \`#${need.cardKey}\` 的前置依赖。`,
      event.messageId,
      `${event.eventId}:need-after-ok`,
    );
    await orch.triggerUnblockedDependentNeeds();
    return;
  }

  // Default: `/need` or `/need list`
  const items = orch.listNeedsWithStatus(event.conversationId);
  if (items.length === 0) {
    await orch.emit(
      replyBot,
      event.conversationId,
      "当前会话暂无需求卡。用法：`/need add [--after N-1] [--with @角色] <需求描述>`",
      event.messageId,
      `${event.eventId}:need-empty`,
    );
    return;
  }
  const lines = ["**需求卡列表（Need / Ticket 分层）**"];
  for (const n of items.slice(0, 15)) {
    const depTag = n.afterNeedIds.length > 0 ? ` · after: ${n.afterNeedIds.map((id) => `#${id}`).join(",")}` : "";
    const tkTag = n.ticketIds.length > 0 ? ` · 工单: ${n.ticketIds.map((t) => `#${t}`).join(",")}` : "";
    lines.push(`- \`#${n.cardKey}\` (${n.needId}) [${n.derived.status}] **${n.title}** · \`@${n.startWithRoleId}\`${depTag}${tkTag}`);
  }
  lines.push("操作：`/need add [--after N-1] <描述>` · `/need start <N-id>` · `/need done <N-id>`");
  await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:need-list`);
}

export async function handleTeamMemoryCommand(orch: OrchestratorInternal, event: BotInboundEvent, replyBot: string, args: string[]): Promise<void> {
  const sub = (args[0] ?? "list").trim().toLowerCase();
  const role = orch.rosterStore.getRole(replyBot);
  const team = role
    ? orch.rosterStore.findTeamByLeader(role.roleId) ??
      orch.rosterStore.findTeamsContainingRole(role.roleId)[0] ??
      null
    : null;
  const convPath = orch.store.getConversationSettings(event.conversationId).projectPath;
  const convProject = convPath ? orch.projectStore.getByPath(convPath) : null;

  if (sub === "add") {
    if (!orch.isOwnerEvent(event)) {
      await orch.emit(
        replyBot,
        event.conversationId,
        "仅当前宿主设备拥有者（及已信任的自有设备）可写入长期记忆。",
        event.messageId,
        `${event.eventId}:mem-owner`,
      );
      return;
    }
    const rawScope = (args[1] ?? "").trim().toLowerCase();
    const scope: MemoryScope | null =
      rawScope === "bot" || rawScope === "team" || rawScope === "project" ? rawScope : null;
    if (!scope) {
      await orch.emit(
        replyBot,
        event.conversationId,
        "用法：`/memory add <bot|team|project> [--pin] [--until YYYY-MM-DD] [--kind fact|preference|procedure|lesson] <记忆内容>`",
        event.messageId,
        `${event.eventId}:mem-add-usage`,
      );
      return;
    }
    let pinned = false;
    let until: string | null = null;
    let kind: MemoryKind = "fact";
    let projectTarget: ProjectConfig | null = convProject;
    const textParts: string[] = [];
    for (let i = 2; i < args.length; i += 1) {
      const tok = args[i];
      if (tok === "--pin") {
        pinned = true;
      } else if (tok === "--until" && args[i + 1]) {
        until = args[i + 1];
        i += 1;
      } else if (tok === "--kind" && args[i + 1]) {
        kind = args[i + 1] as MemoryKind;
        i += 1;
      } else if (scope === "project" && tok.startsWith("#") && !projectTarget) {
        projectTarget = orch.projectStore.matchReference(tok.slice(1));
        if (!projectTarget) textParts.push(tok);
      } else {
        textParts.push(tok);
      }
    }
    const content = textParts.join(" ").trim();
    const scopeKey =
      scope === "bot"
        ? replyBot
        : scope === "team"
          ? team?.teamId || "global"
          : projectTarget?.id || orch.projectStore.listProjects()[0]?.id || "";
    if (!scopeKey) {
      await orch.emit(
        replyBot,
        event.conversationId,
        "写入 `project` 记忆需要先关联项目（`/use <目录>` 或在内容前带 `#项目名`）。",
        event.messageId,
        `${event.eventId}:mem-no-proj`,
      );
      return;
    }
    const added = orch.memoryStore.addNote(scope, scopeKey, {
      text: content,
      kind,
      until,
      pinned,
      source: "manual",
    });
    if (!added.ok) {
      const reasonText =
        added.reason === "secret_detected"
          ? "已拦截：检测到疑似密钥/Token/密码，长期记忆禁止保存敏感凭据。"
          : added.reason === "duplicate"
            ? "该条记忆已存在，无需重复保存。"
            : "记忆内容不能为空。";
      await orch.emit(replyBot, event.conversationId, reasonText, event.messageId, `${event.eventId}:mem-add-err`);
      return;
    }
    await orch.emit(
      replyBot,
      event.conversationId,
      `已写入 \`${scope}\` 记忆 \`${added.note.id}\`${added.note.pinned ? " [pinned]" : ""}${added.note.until ? ` (有效期至 ${added.note.until})` : ""}：${added.note.text}`,
      event.messageId,
      `${event.eventId}:mem-add-ok`,
    );
    return;
  }

  if (sub === "pin" || sub === "unpin") {
    if (!orch.isOwnerEvent(event)) {
      await orch.emit(replyBot, event.conversationId, "仅当前宿主设备拥有者可修改记忆置顶状态。", event.messageId, `${event.eventId}:mem-pin-owner`);
      return;
    }
    const id = (args[1] ?? "").trim();
    const updated = id ? orch.memoryStore.setPinned(id, sub === "pin") : null;
    await orch.emit(
      replyBot,
      event.conversationId,
      updated
        ? `已${sub === "pin" ? "置顶保护" : "取消置顶"}记忆 \`${updated.id}\`：${updated.text}`
        : `未找到记忆 ID \`${id || "(空)"}\`。`,
      event.messageId,
      `${event.eventId}:mem-pin`,
    );
    return;
  }

  if (sub === "del" || sub === "rm" || sub === "remove") {
    if (!orch.isOwnerEvent(event)) {
      await orch.emit(replyBot, event.conversationId, "仅当前宿主设备拥有者可删除长期记忆。", event.messageId, `${event.eventId}:mem-del-owner`);
      return;
    }
    const id = (args[1] ?? "").trim();
    const removed = id ? orch.memoryStore.removeNoteById(id, { force: true }) : { ok: false, reason: "not_found" as const };
    await orch.emit(
      replyBot,
      event.conversationId,
      removed.ok ? `已删除记忆 \`${id}\`。` : `未找到记忆 ID \`${id || "(空)"}\`。`,
      event.messageId,
      `${event.eventId}:mem-del`,
    );
    return;
  }

  if (sub === "dream" || sub === "consolidate") {
    if (!orch.isOwnerEvent(event)) {
      await orch.emit(replyBot, event.conversationId, "仅当前宿主设备拥有者可执行记忆整理。", event.messageId, `${event.eventId}:mem-dream-owner`);
      return;
    }
    const report = orch.memoryStore.consolidateDaily({ force: true });
    const lines = [
      `**每日记忆整理完成（${report.date}）**`,
      `- 清理过期：${report.prunedExpired} 条 · 合并重复：${report.mergedDuplicates} 条`,
      ...(report.digest ? ["", report.digest.summary] : []),
    ];
    await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:mem-dream`);
    return;
  }

  if (sub === "search") {
    const query = args.slice(1).join(" ").trim();
    if (!query) {
      await orch.emit(replyBot, event.conversationId, "用法：`/memory search <关键词>`", event.messageId, `${event.eventId}:mem-search-usage`);
      return;
    }
    const found = orch.memoryStore.search(query);
    if (found.notes.length === 0 && found.journal.length === 0) {
      await orch.emit(replyBot, event.conversationId, `未检索到包含「${query}」的长期记忆或复盘日志。`, event.messageId, `${event.eventId}:mem-search-empty`);
      return;
    }
    const lines = [`**长期记忆检索：${query}**`];
    for (const hit of found.notes) {
      lines.push(`- \`${hit.note.id}\` [${hit.scope}:${hit.scopeKey}${hit.note.pinned ? " · pinned" : ""}] ${hit.note.text}`);
    }
    for (const j of found.journal.slice(0, 5)) {
      lines.push(`- [journal @${j.botId} · ${j.outcome}] ${j.title}：${j.summary}`);
    }
    await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:mem-search`);
    return;
  }

  // Default: `/memory` or `/memory list [bot|team|project]`
  const filterScope = (sub === "list" ? args[1] : sub)?.trim().toLowerCase();
  const botNotes = orch.memoryStore.listNotes("bot", replyBot);
  const teamKey = team?.teamId || "global";
  const teamNotes = [
    ...(teamKey !== "global" ? orch.memoryStore.listNotes("team", "global") : []),
    ...orch.memoryStore.listNotes("team", teamKey),
  ];
  const projectNotes = convProject ? orch.memoryStore.listNotes("project", convProject.id) : [];
  const journal = orch.memoryStore.listJournal({ botId: replyBot, limit: 5 });

  const lines = [`**3 层长期记忆（@${replyBot}）**`];
  const fmt = (n: { id: string; kind: string; pinned: boolean; until: string | null; text: string }) =>
    `  - \`${n.id}\` [${n.kind}${n.pinned ? " · pinned" : ""}${n.until ? ` · until:${n.until}` : ""}] ${n.text}`;

  if (!filterScope || filterScope === "list" || filterScope === "bot") {
    lines.push(`- **角色个人记忆**（${botNotes.length}）`);
    if (botNotes.length === 0) lines.push("  - （暂无）");
    else lines.push(...botNotes.slice(-10).map(fmt));
  }
  if (!filterScope || filterScope === "list" || filterScope === "team") {
    lines.push(`- **团队共享记忆**（${teamNotes.length}）`);
    if (teamNotes.length === 0) lines.push("  - （暂无）");
    else lines.push(...teamNotes.slice(-10).map(fmt));
  }
  if (!filterScope || filterScope === "list" || filterScope === "project") {
    lines.push(`- **项目记忆${convProject ? ` · ${convProject.name}` : ""}**（${projectNotes.length}）`);
    if (projectNotes.length === 0) lines.push("  - （暂无）");
    else lines.push(...projectNotes.slice(-10).map(fmt));
  }
  if (journal.length > 0 && (!filterScope || filterScope === "list")) {
    lines.push(`- **近期复盘日志**（最近 ${journal.length} 条）`);
    for (const j of journal) {
      lines.push(`  - ${j.ticketId ? `#${j.ticketId} ` : ""}[${j.outcome}] ${j.title}：${j.summary.slice(0, 100)}`);
    }
  }
  lines.push("用法：`/memory add <bot|team|project> [--pin] [--until YYYY-MM-DD] <内容>` · `/memory search <词>` · `/memory del <id>`");
  await orch.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:mem-list`);
}
