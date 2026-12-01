// SPDX-License-Identifier: GPL-3.0-only

import { existsSync } from "node:fs";
import { buildPipelineProgressA2ui } from "./a2ui-pages.ts";
import { computeGitDiffSummaryAsync } from "./git-ops.ts";
import type { ProjectConfig } from "./project-store.ts";
import type { TicketRecord } from "./state-store.ts";
import { isTransientError, retryDelayMs } from "./watchdog.ts";
import { GUIDE_BOT_ID, sanitizeRoleId, type RoleProfile, type TeamProfile } from "./team-store.ts";
import type { BotInboundEvent, ResolvedProjectTarget, SupervisorLedgerEntry } from "./orchestrator.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OrchestratorInternal = any;

export interface SupervisorTicketParams {
  event: BotInboundEvent;
  leader: RoleProfile;
  team: TeamProfile | null;
  memberProfiles: RoleProfile[];
  existingAllIds: string[];
  projectsListBlock: string;
  recentContextBlock: string;
  rosterLines: string;
  userText: string;
  runId: string;
  ticket: TicketRecord;
  target: ResolvedProjectTarget;
  maxSteps: number;
  maxRework: number;
  initialPlan: Record<string, unknown> | null;
  initialAction: string;
  initialLeaderReply: string;
  initialAssumption: string;
  surfaceId: string;
  surfaceOpened: boolean;
  surfaceRev: number;
  ackAlreadySent: boolean;
}

export async function runSupervisorTicketBackgroundImpl(
  orch: OrchestratorInternal,
  params: SupervisorTicketParams,
): Promise<void> {
  const {
    event,
    leader,
    team,
    memberProfiles,
    existingAllIds,
    projectsListBlock,
    rosterLines,
    userText,
    runId,
    ticket,
    target,
    maxSteps,
    maxRework,
    surfaceId,
  } = params;
  let { surfaceOpened, surfaceRev } = params;
  const sessionScope = ticket.sessionScope;
  const ledger: SupervisorLedgerEntry[] = [];
  let reworkCount = 0;
  let lastLeaderReply = params.initialLeaderReply;

  if (orch.isCancelled(event.conversationId, ticket.ticketId)) return;
  const startedAt = Date.now();
  orch.store.updateTicket(ticket.ticketId, {
    stage: "working",
    startedAt,
    lastEventAt: startedAt,
    nudgedAt: null,
    stalledAt: null,
  });

  for (let step = 1; step <= maxSteps; step += 1) {
    if (orch.isCancelled(event.conversationId, ticket.ticketId)) return;

    let plan = step === 1 ? params.initialPlan : null;
    let action = step === 1 ? params.initialAction : "finish";
    let leaderReply = step === 1 ? params.initialLeaderReply : "";
    let assumption = step === 1 ? params.initialAssumption : "";

    if (step > 1) {
      const ledgerBlock =
        ledger.length > 0
          ? ledger
              .map((e) => {
                const vTag = e.verdict ? ` verdict=${e.verdict}` : "";
                const bTag = e.branch ? ` branch=${e.branch}` : "";
                const iTag = e.issues && e.issues.length > 0 ? ` issues=[${e.issues.join("; ")}]` : "";
                return `- Step ${e.step} @${e.roleId}(${e.displayName}) status=${e.status}${vTag}${bTag}: ${e.summary.slice(0, 360)}${iTag}`;
              })
              .join("\n")
          : "(none yet)";

      const routingPrompt = [
        await orch.composeRolePromptAsync(leader, "", target),
        orch.buildSupervisorProtocolBlock({
          leader,
          team,
          members: memberProfiles,
          step,
          maxSteps,
          reworkCount,
          maxRework,
        }),
        team ? `Current Team: "${team.name}" (teamId="${team.teamId}", default pipeline=[${team.pipelineOrder.join(" -> ")}])` : `Mode: Built-in Onboarding Guide (@${GUIDE_BOT_ID})`,
        `Available specialist roles: ${memberProfiles.map((m) => m.roleId).join(", ") || "(none)"}\n${rosterLines}`,
        `Already occupied role IDs (do not reuse when proposing new roles): ${existingAllIds.join(", ")}`,
        `Available projects:\n${projectsListBlock}`,
        target.path
          ? `Active project for this run: id="${target.id ?? "ad-hoc"}" name="${target.name}" baseBranch="${target.baseBranch}" path="${target.path}"`
          : `Active project for this run: None (non-code scratch conversation)`,
        `Completed Step Ledger (${ledger.length} entries):\n${ledgerBlock}`,
        `User request:\n${userText}`,
        `IMPORTANT: Return ONLY your next Supervisor decision matching the JSON schema.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const planOutcome = await orch.executeRoleTurn({
        conversationId: event.conversationId,
        sessionScope,
        role: leader,
        project: target.path ? target : orch.toProjectTarget(null),
        runId,
        ticketId: ticket.ticketId,
        prompt: routingPrompt,
        outputSchema: orch.chiefSchema,
      });
      if (orch.isCancelled(event.conversationId, ticket.ticketId)) return;

      if (planOutcome.status !== "done") {
        const now = Date.now();
        orch.store.updateTicket(ticket.ticketId, {
          stage: planOutcome.status === "waiting_human" ? "question" : "failed",
          lastEventAt: now,
          lastError: planOutcome.error,
          summary: planOutcome.error || planOutcome.question || "统筹规划失败",
          endedAt: planOutcome.status === "waiting_human" ? null : now,
        });
        orch.store.updateTaskRun(
          runId,
          {
            lane: planOutcome.status === "waiting_human" ? "review" : "done",
            verdict: planOutcome.status.toUpperCase(),
            externalRef: planOutcome.externalRef,
            summary: planOutcome.error || planOutcome.question || "统筹规划失败",
            finishedAt: planOutcome.status === "waiting_human" ? null : now,
          },
          { at: now, actor: `@${leader.roleId}`, summary: `第 ${step} 步决策中止（${planOutcome.status}）` },
        );
        await orch.reportOutcome(leader.roleId, event.conversationId, event.messageId, `${event.eventId}:plan-err-${step}`, planOutcome, target, {
          ticketId: ticket.ticketId,
          runId,
        });
        return;
      }

      plan =
        planOutcome.structuredOutput && typeof planOutcome.structuredOutput === "object"
          ? (planOutcome.structuredOutput as Record<string, unknown>)
          : null;
      action = typeof plan?.action === "string" ? plan.action : "finish";
      leaderReply = typeof plan?.reply === "string" && plan.reply.trim() ? plan.reply.trim() : planOutcome.text;
      assumption = typeof plan?.assumption === "string" && plan.assumption.trim() ? plan.assumption.trim() : "";
      lastLeaderReply = leaderReply;

      if (action === "direct_reply" || action === "finish") {
        await orch.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          ticketId: ticket.ticketId,
          target,
          ledger,
          finalReply: leaderReply,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
        return;
      }

      if (action === "ask_user") {
        const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : leaderReply;
        const now = Date.now();
        orch.store.updateTicket(ticket.ticketId, {
          stage: "question",
          lastEventAt: now,
          summary: `等待确认：${q.slice(0, 180)}`,
          endedAt: null,
        });
        orch.store.updateTaskRun(
          runId,
          { lane: "review", verdict: "WAITING_HUMAN", hops: Math.max(1, ledger.length), summary: `等待确认：${q.slice(0, 180)}` },
          { at: now, actor: `@${leader.roleId}`, summary: "触发 L3 门禁：等待人工补充确认" },
        );
        await orch.emit(leader.roleId, event.conversationId, `[\`#${ticket.ticketId}\`] 需要你确认：\n${q}`, event.messageId, `${event.eventId}:ask-${step}`, {
          ticketId: ticket.ticketId,
          runId,
        });
        return;
      }
    }

    const taskPrompt = typeof plan?.task_prompt === "string" && plan.task_prompt.trim() ? plan.task_prompt.trim() : userText;
    const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";

    // --- Shortcut: Explicit Multi-Stage Pipeline (arbitrary length + review-gate rework + auto Diff merge gate) ---
    if (action === "pipeline") {
      const requestedPipeline = Array.isArray(plan?.pipeline_roles)
        ? (plan!.pipeline_roles as unknown[])
            .map((x) => (typeof x === "string" ? sanitizeRoleId(x) : ""))
            .map((id) => orch.rosterStore.getRole(id))
            .filter((r): r is RoleProfile => Boolean(r && r.roleId !== leader.roleId))
        : [];
      const defaultPipeline = (team?.pipelineOrder ?? memberProfiles.map((m) => m.roleId))
        .map((id) => orch.rosterStore.getRole(id))
        .filter((r): r is RoleProfile => Boolean(r && r.roleId !== leader.roleId));
      const stages = requestedPipeline.length > 0 ? requestedPipeline : defaultPipeline;

      if (stages.length === 0) {
        await orch.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          ticketId: ticket.ticketId,
          target,
          ledger,
          finalReply: leaderReply,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
        return;
      }
      await orch.runUnifiedStagePipeline({
        event,
        leader,
        team,
        stages,
        runId,
        ticketId: ticket.ticketId,
        sessionScope,
        target,
        userText,
        taskPrompt,
        leaderReply,
        skipInitialAck: step === 1 && params.ackAlreadySent,
        initialSurfaceRev: surfaceRev,
      });
      return;
    }

    // --- Parallel Fan-Out (`parallel_delegate`) ---
    if (action === "parallel_delegate") {
      const rawTasks = Array.isArray(plan?.parallel_tasks) ? plan!.parallel_tasks : [];
      const resolvedTasks: Array<{ worker: RoleProfile; brief: string }> = [];
      const seenRole = new Set<string>();
      for (const item of rawTasks.slice(0, 4)) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const rid = typeof rec.role === "string" ? sanitizeRoleId(rec.role) : "";
        const brief = typeof rec.task_prompt === "string" && rec.task_prompt.trim() ? rec.task_prompt.trim() : taskPrompt;
        const worker =
          memberProfiles.find((m) => m.roleId === rid) ??
          (rid ? orch.rosterStore.getRole(rid) : null);
        if (worker && worker.roleId !== leader.roleId && !seenRole.has(worker.roleId)) {
          seenRole.add(worker.roleId);
          resolvedTasks.push({ worker, brief });
        }
      }
      if (resolvedTasks.length === 0) {
        await orch.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          ticketId: ticket.ticketId,
          target,
          ledger,
          finalReply: leaderReply,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
        return;
      }

      const parallelLabels = resolvedTasks.map((t) => `@${t.worker.roleId}`).join(" + ");
      const progressPct = Math.min(85, Math.round((step / maxSteps) * 80) + 10);
      const assumptionNote = assumption ? `\n（默认假设：${assumption}）` : "";
      orch.store.updateTicket(ticket.ticketId, {
        workerBotId: resolvedTasks[0].worker.roleId,
        lastEventAt: Date.now(),
        summary: `第 ${step} 步并行调度：${parallelLabels}…`,
      });
      orch.store.updateTaskRun(
        runId,
        {
          roleId: resolvedTasks[0].worker.roleId,
          lane: "developing",
          hops: ledger.length + resolvedTasks.length,
          summary: `第 ${step} 步并行调度：${parallelLabels}…`,
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `并行派单 ${parallelLabels}` },
      );
      if (!(step === 1 && params.ackAlreadySent)) {
        surfaceRev += 1;
        surfaceOpened = true;
        await orch.emit(
          leader.roleId,
          event.conversationId,
          `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 并行调度 ${resolvedTasks.map((t) => `\`@${t.worker.roleId}\``).join(" + ")}…`,
          event.messageId,
          `${event.eventId}:par-${step}`,
          {
            ticketId: ticket.ticketId,
            runId,
            a2ui: buildPipelineProgressA2ui({
              surfaceId,
              phase: `并行执行 ${parallelLabels}`,
              progress: progressPct,
              tone: "primary",
              summary: `${leaderReply}${assumptionNote}`,
              teamName: team?.name,
              projectName: target.name,
              running: true,
            }),
            surfaceUpdate: { surfaceId, rev: surfaceRev },
          },
        );
      }

      const prevWorktree = [...ledger].reverse().find((e) => e.worktreePath)?.worktreePath ?? null;
      const prevBranch = [...ledger].reverse().find((e) => e.branch)?.branch ?? null;
      const outcomes = await Promise.all(
        resolvedTasks.map((item, idx) =>
          orch.executeAndRecordWorker({
            event,
            worker: item.worker,
            step,
            keySuffix: `par-${step}-${idx}-${item.worker.roleId}`,
            taskBrief: item.brief,
            originalGoal: userText,
            target,
            runId,
            ticketId: ticket.ticketId,
            ledger,
            lastWorktreePath: prevWorktree,
            lastBranch: prevBranch,
            sessionScope,
          }),
        ),
      );
      if (orch.isCancelled(event.conversationId, ticket.ticketId)) return;
      const hadProducerBeforePar = ledger.some((e) => e.verdict == null && e.status === "done");
      ledger.push(...outcomes);
      for (const entry of outcomes) {
        if (entry.verdict === "REJECT" && hadProducerBeforePar) reworkCount += 1;
        orch.store.updateTicket(ticket.ticketId, {
          worktreePath: entry.worktreePath ?? undefined,
          branch: entry.branch ?? undefined,
          externalRef: entry.externalRef ?? undefined,
          lastEventAt: Date.now(),
          summary: `@${entry.roleId} 完成：${entry.summary.slice(0, 140)}`,
        });
        orch.store.updateTaskRun(
          runId,
          {
            worktreePath: entry.worktreePath ?? undefined,
            branch: entry.branch ?? undefined,
            externalRef: entry.externalRef ?? undefined,
            summary: `@${entry.roleId} 完成：${entry.summary.slice(0, 140)}`,
          },
          { at: Date.now(), actor: `@${entry.roleId}`, summary: `并行子任务完成（${entry.verdict ?? entry.status}）` },
        );
      }
      continue;
    }

    // --- Closed-Loop `delegate` (returns to Leader) or Legacy 1-Hop `dispatch` ---
    const requestedRoleId = typeof plan?.target_role === "string" ? sanitizeRoleId(plan.target_role) : "";
    const worker =
      memberProfiles.find((m) => m.roleId === requestedRoleId) ??
      (requestedRoleId ? orch.rosterStore.getRole(requestedRoleId) : null) ??
      memberProfiles[0];
    if (!worker || worker.roleId === leader.roleId) {
      await orch.finalizeSupervisorRun({
        event,
        leader,
        team,
        runId,
        ticketId: ticket.ticketId,
        target,
        ledger,
        finalReply: leaderReply,
        surfaceId,
        surfaceOpened,
        surfaceRev,
      });
      return;
    }

    const workerEff = orch.resolveRoleExecution(worker);
    const progressPct = Math.min(85, Math.round((step / maxSteps) * 80) + 10);
    const assumptionNote = assumption ? `\n（默认假设：${assumption}）` : "";
    const nextLane: TaskLane = worker.reviewGate ? "review" : "developing";
    orch.store.updateTicket(ticket.ticketId, {
      workerBotId: worker.roleId,
      lastEventAt: Date.now(),
      summary: `第 ${step} 步 · @${worker.roleId}（${worker.displayName}）执行中…`,
    });
    orch.store.updateTaskRun(
      runId,
      {
        roleId: worker.roleId,
        lane: nextLane,
        hops: ledger.length + 1,
        modelLabel: workerEff.displayLabel,
        summary: `第 ${step} 步 · @${worker.roleId}（${worker.displayName}）执行中…`,
      },
      { at: Date.now(), actor: `@${leader.roleId}`, summary: `第 ${step} 步派单给 @${worker.roleId}（${projectEcho}）` },
    );

    if (!(step === 1 && params.ackAlreadySent)) {
      if (action === "delegate") {
        surfaceRev += 1;
        surfaceOpened = true;
        await orch.emit(
          leader.roleId,
          event.conversationId,
          `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 交由 \`@${worker.roleId}\`（${worker.displayName}）执行…`,
          event.messageId,
          `${event.eventId}:del-${step}`,
          {
            ticketId: ticket.ticketId,
            runId,
            a2ui: buildPipelineProgressA2ui({
              surfaceId,
              phase: `第 ${step} 步 · @${worker.roleId}`,
              progress: progressPct,
              tone: "primary",
              summary: `${leaderReply}${assumptionNote}`,
              teamName: team?.name,
              projectName: target.name,
              branch: [...ledger].reverse().find((e) => e.branch)?.branch ?? null,
              running: true,
            }),
            surfaceUpdate: { surfaceId, rev: surfaceRev },
          },
        );
      } else {
        await orch.emit(
          leader.roleId,
          event.conversationId,
          `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 派单给 \`@${worker.roleId}\`（${worker.displayName}）执行中…`,
          event.messageId,
          `${event.eventId}:dispatch-ack-${step}`,
          { ticketId: ticket.ticketId, runId },
        );
      }
    }

    const prevWorktree = [...ledger].reverse().find((e) => Boolean(e.worktreePath))?.worktreePath ?? null;
    const prevBranch =
      [...ledger].reverse().find((e) => Boolean(e.worktreePath) && Boolean(e.branch) && e.branch !== target.baseBranch)?.branch ??
      [...ledger].reverse().find((e) => Boolean(e.branch) && e.branch !== target.baseBranch)?.branch ??
      null;
    const entry = await orch.executeAndRecordWorker({
      event,
      worker,
      step,
      keySuffix: `step-${step}-${worker.roleId}`,
      taskBrief: taskPrompt,
      originalGoal: userText,
      target,
      runId,
      ticketId: ticket.ticketId,
      ledger,
      lastWorktreePath: prevWorktree,
      lastBranch: prevBranch,
      sessionScope,
    });
    if (orch.isCancelled(event.conversationId, ticket.ticketId)) return;

    const hadProducerBefore = ledger.some((e) => e.verdict == null && e.status === "done");
    ledger.push(entry);
    if (entry.verdict === "REJECT" && hadProducerBefore) reworkCount += 1;
    const resolvedEntryBranch =
      entry.branch && entry.branch !== target.baseBranch ? entry.branch : prevBranch;
    orch.store.updateTicket(ticket.ticketId, {
      worktreePath: entry.worktreePath ?? prevWorktree,
      branch: resolvedEntryBranch,
      externalRef: entry.externalRef ?? undefined,
      lastEventAt: Date.now(),
      summary: `@${worker.roleId}：${entry.summary.slice(0, 180)}`,
    });
    orch.store.updateTaskRun(
      runId,
      {
        worktreePath: entry.worktreePath ?? prevWorktree,
        branch: resolvedEntryBranch,
        externalRef: entry.externalRef ?? undefined,
        summary: `@${worker.roleId}：${entry.summary.slice(0, 180)}`,
      },
      { at: Date.now(), actor: `@${worker.roleId}`, summary: `第 ${step} 步完成（${entry.verdict ?? entry.status}）` },
    );

    // Direct 1-hop `dispatch` finishes immediately without waking Leader again (direct worker-to-user delivery!)
    if (action === "dispatch" && step === 1) {
      if (entry.status === "waiting_human") {
        orch.store.updateTicket(ticket.ticketId, { stage: "question", endedAt: null, summary: entry.summary.slice(0, 220) });
        orch.store.updateTaskRun(runId, { lane: "review", verdict: "WAITING_HUMAN", finishedAt: null });
        return;
      }
      if (target.path && entry.branch && existsSync(target.path)) {
        await orch.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          ticketId: ticket.ticketId,
          target,
          ledger,
          finalReply: `@${worker.roleId} 已完成任务。`,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
      } else {
        const now = Date.now();
        const verdict = entry.status === "done" ? "DONE" : entry.status.toUpperCase();
        orch.store.updateTicket(ticket.ticketId, {
          stage: entry.status === "done" ? "done" : "failed",
          endedAt: now,
          summary: entry.summary.slice(0, 220),
        });
        orch.store.updateTaskRun(runId, {
          lane: "done",
          verdict,
          finishedAt: now,
          summary: entry.summary.slice(0, 220),
        });
        if (entry.status === "done") {
          await orch.triggerUnblockedDependentNeeds();
        }
      }
      return;
    }

    // Rework safety fuse inside closed loop
    if (entry.verdict === "REJECT" && reworkCount > maxRework) {
      await orch.finalizeSupervisorRun({
        event,
        leader,
        team,
        runId,
        ticketId: ticket.ticketId,
        target,
        ledger,
        finalReply: `内部审查返工已达上限（${maxRework} 轮），最后一次审查意见：${entry.summary}`,
        surfaceId,
        surfaceOpened,
        surfaceRev,
        exhaustedBudget: true,
      });
      return;
    }

    // Loop continues back to Leader to observe `ledger` and autonomously decide the next step!
  }

  // Step budget exhausted: gracefully summarize and surface any diff merge gate.
  const fallbackSummary =
    ledger.length > 0
      ? ledger.map((e) => `- @${e.roleId}：${e.summary.slice(0, 120)}`).join("\n")
      : lastLeaderReply || "任务已结束。";
  await orch.finalizeSupervisorRun({
    event,
    leader,
    team,
    runId,
    ticketId: ticket.ticketId,
    target,
    ledger,
    finalReply: fallbackSummary,
    surfaceId,
    surfaceOpened,
    surfaceRev,
    exhaustedBudget: true,
  });
}
