// SPDX-License-Identifier: GPL-3.0-only

import { buildPipelineProgressA2ui } from "./a2ui-pages.ts";
import { computeGitDiffSummaryAsync } from "./git-ops.ts";
import type { ProjectConfig } from "./project-store.ts";
import type { RoleProfile, TeamProfile } from "./team-store.ts";
import { summarizeTitle, type BotInboundEvent, type ResolvedProjectTarget } from "./orchestrator.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OrchestratorInternal = any;

export interface UnifiedStagePipelineParams {
  event: BotInboundEvent;
  leader: RoleProfile;
  team: TeamProfile | null;
  stages: RoleProfile[];
  runId: string;
  ticketId?: string;
  sessionScope?: string;
  target: ResolvedProjectTarget;
  userText: string;
  taskPrompt: string;
  leaderReply: string;
  skipInitialAck?: boolean;
  initialSurfaceRev?: number;
}

export async function runUnifiedStagePipelineImpl(
  orch: OrchestratorInternal,
  params: UnifiedStagePipelineParams,
): Promise<void> {
  const { event, leader, team, stages, runId, ticketId, sessionScope, target, userText, taskPrompt, leaderReply } = params;
  const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";
  const routeChain = stages.map((s) => `\`@${s.roleId}\``).join(" → ");
  const firstEff = orch.resolveRoleExecution(stages[0]);
  orch.store.updateTaskRun(
    runId,
    {
      roleId: stages[0].roleId,
      lane: "developing",
      hops: 1,
      modelLabel: firstEff.displayLabel,
      summary: `${projectEcho} · 启动流水线：${stages.map((s) => `@${s.roleId}`).join(" → ")}`,
    },
    { at: Date.now(), actor: `@${leader.roleId}`, summary: `启动流水线（${projectEcho}）→ @${stages[0].roleId}` },
  );

  const pipelineSurfaceId = `pipe-${event.eventId}`;
  let pipelineRev = params.initialSurfaceRev ?? 0;
  if (!params.skipInitialAck) {
    pipelineRev += 1;
    await orch.emit(
      leader.roleId,
      event.conversationId,
      `${leaderReply}\n→ ${projectEcho} · 启动协作流水线：${routeChain}（上限 ${orch.config.maxHops} 棒）`,
      event.messageId,
      `${event.eventId}:pipe-ack`,
      {
        ticketId,
        runId,
        a2ui: buildPipelineProgressA2ui({
          surfaceId: pipelineSurfaceId,
          phase: `执行中 @${stages[0].roleId}`,
          progress: 20,
          tone: "primary",
          summary: leaderReply,
          teamName: team?.name,
          projectName: target.name,
          running: true,
        }),
        surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
      },
    );
  }

  let hops = 0;
  let stageIdx = 0;
  let carryInput = taskPrompt;
  let lastProducerSummary = "";
  let lastWorktreePath: string | null = null;
  let lastBranch: string | null = null;
  let lastExternalRef: string | null = null;
  let finalVerdict = "DONE";
  let readyToMerge = false;
  let diffSummary: string | null = null;

  while (stageIdx < stages.length && hops < orch.config.maxHops) {
    if (orch.isCancelled(event.conversationId, ticketId)) return;
    const stage = stages[stageIdx];
    hops += 1;
    const eff = orch.resolveRoleExecution(stage);
    const isReviewer = Boolean(stage.reviewGate);

    if (ticketId) {
      orch.store.updateTicket(ticketId, {
        workerBotId: stage.roleId,
        lastEventAt: Date.now(),
        summary: `@${stage.roleId}（${stage.displayName}）第 ${hops}/${orch.config.maxHops} 棒执行中…`,
      });
    }
    orch.store.updateTaskRun(
      runId,
      {
        roleId: stage.roleId,
        lane: isReviewer ? "review" : "developing",
        hops,
        modelLabel: eff.displayLabel,
        summary: `@${stage.roleId}（${stage.displayName}）第 ${hops}/${orch.config.maxHops} 棒执行中…`,
      },
      { at: Date.now(), actor: `@${stage.roleId}`, summary: isReviewer ? "接棒进入独立只读审查" : `接棒执行第 ${stageIdx + 1}/${stages.length} 阶段` },
    );

    if (isReviewer) {
      const reviewPrompt = [
        `Original user task:\n${userText}`,
        `Previous stage summary:\n${lastProducerSummary || carryInput}`,
        lastWorktreePath ? `Worktree path to inspect: ${lastWorktreePath}` : target.path ? `Project path: ${target.path}` : `Workspace: None`,
        `Inspect the actual changes and return structured PASS/REJECT verdict.`,
      ].join("\n\n");
      const reviewOutcome = await orch.executeRoleTurn({
        conversationId: event.conversationId,
        sessionScope,
        role: stage,
        project: target,
        runId,
        ticketId,
        prompt: await orch.composeRolePromptAsync(stage, reviewPrompt, target),
        outputSchema: orch.reviewSchema,
      });
      if (orch.isCancelled(event.conversationId, ticketId)) return;

      lastExternalRef = reviewOutcome.externalRef ?? lastExternalRef;
      if (reviewOutcome.status !== "done") {
        await orch.reportOutcome(stage.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-rev-err`, reviewOutcome, target, {
          ticketId,
          runId,
        });
        finalVerdict = `REVIEW_ERROR (${reviewOutcome.status})`;
        break;
      }

      const verdictObj =
        reviewOutcome.structuredOutput && typeof reviewOutcome.structuredOutput === "object"
          ? (reviewOutcome.structuredOutput as Record<string, unknown>)
          : null;
      const verdict = verdictObj?.verdict === "PASS" ? "PASS" : "REJECT";
      const summary = typeof verdictObj?.summary === "string" && verdictObj.summary.trim() ? verdictObj.summary.trim() : reviewOutcome.text;
      const issues = Array.isArray(verdictObj?.issues) ? verdictObj.issues.filter((i): i is string => typeof i === "string") : [];

      await orch.emit(
        stage.roleId,
        event.conversationId,
        [`**审查结论：${verdict}**`, summary, ...(issues.length > 0 ? ["问题清单：", ...issues.map((i) => `- ${i}`)] : [])].join("\n"),
        event.messageId,
        `${event.eventId}:hop-${hops}-rev`,
        { ticketId, runId },
      );

      if (verdict === "PASS") {
        finalVerdict = "PASS";
        lastProducerSummary = summary;
        carryInput = `原始需求：\n${taskPrompt}\n\n上一棒 @${stage.roleId} 审查 PASS：\n${summary}`;
        stageIdx += 1;
        continue;
      }

      if (hops >= orch.config.maxHops) {
        finalVerdict = "HALTED_MAX_HOPS";
        orch.store.updateTaskRun(
          runId,
          {
            lane: "done",
            verdict: "HALTED_MAX_HOPS",
            hops,
            worktreePath: lastWorktreePath,
            branch: lastBranch ?? lastWorktreePath,
            externalRef: lastExternalRef,
            summary: `达 ${orch.config.maxHops} 棒上限自动熔断：${summary.slice(0, 160)}`,
            finishedAt: Date.now(),
          },
          { at: Date.now(), actor: `@${stage.roleId}`, summary: "REJECT 并达最大棒数熔断" },
        );
        break;
      }

      // Bounce back to preceding producing stage for rework
      const prevIdx = Math.max(0, stageIdx - 1);
      const prevStage = stages[prevIdx];
      orch.store.updateTaskRun(
        runId,
        { roleId: prevStage.roleId, lane: "developing", summary: `@${stage.roleId} 退回返工：${issues[0] || summary.slice(0, 120)}` },
        { at: Date.now(), actor: `@${stage.roleId}`, summary: `REJECT，退回 @${prevStage.roleId} 返工` },
      );
      carryInput = [
        `Reviewer (@${stage.roleId}) rejected the previous change. Please fix all reported issues and re-verify:`,
        ...issues.map((i) => `- ${i}`),
        summary ? `Reviewer summary: ${summary}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      stageIdx = prevIdx;
      continue;
    }

    // Normal producing stage
    const outcome = await orch.executeRoleTurn({
      conversationId: event.conversationId,
      sessionScope,
      role: stage,
      project: target,
      runId,
      ticketId,
      prompt: await orch.composeRolePromptAsync(stage, carryInput, target),
    });
    if (orch.isCancelled(event.conversationId, ticketId)) return;

    lastExternalRef = outcome.externalRef ?? lastExternalRef;
    lastWorktreePath = outcome.worktreePath ?? lastWorktreePath;
    lastBranch = outcome.branch ?? lastBranch;
    await orch.reportOutcome(stage.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-${stage.roleId}`, outcome, target, {
      ticketId,
      runId,
    });

    if (outcome.status !== "done") {
      finalVerdict = `STOPPED (${outcome.status})`;
      if (ticketId) {
        orch.store.updateTicket(ticketId, {
          stage: outcome.status === "waiting_human" ? "question" : "failed",
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          lastEventAt: Date.now(),
          endedAt: outcome.status === "waiting_human" ? null : Date.now(),
          summary: (outcome.error || outcome.question || "阶段执行中止").slice(0, 220),
        });
      }
      orch.store.updateTaskRun(
        runId,
        {
          lane: outcome.status === "waiting_human" ? "review" : "done",
          verdict: finalVerdict,
          hops,
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          summary: (outcome.error || outcome.question || "阶段执行中止").slice(0, 220),
          finishedAt: outcome.status === "waiting_human" ? null : Date.now(),
        },
        { at: Date.now(), actor: `@${stage.roleId}`, summary: `执行中止（${outcome.status}）` },
      );
      break;
    }

    lastProducerSummary = outcome.text;
    if (ticketId) {
      orch.store.updateTicket(ticketId, {
        worktreePath: lastWorktreePath,
        branch: lastBranch ?? lastWorktreePath,
        externalRef: lastExternalRef,
        lastEventAt: Date.now(),
        summary: lastProducerSummary.slice(0, 220),
      });
    }
    orch.store.updateTaskRun(
      runId,
      {
        worktreePath: lastWorktreePath,
        branch: lastBranch ?? lastWorktreePath,
        externalRef: lastExternalRef,
        summary: lastProducerSummary.slice(0, 220),
      },
      { at: Date.now(), actor: `@${stage.roleId}`, summary: `第 ${hops} 棒完成` },
    );
    carryInput = `原始需求：\n${taskPrompt}\n\n上一棒 @${stage.roleId}（${stage.displayName}）的产出：\n${lastProducerSummary}\n\n请基于以上内容完成你这一棒的工作。`;
    stageIdx += 1;

    if (stageIdx < stages.length && hops >= orch.config.maxHops) {
      finalVerdict = "HALTED_MAX_HOPS";
      break;
    }
  }

  if (orch.isCancelled(event.conversationId, ticketId)) return;

  // General Git Diff-to-Merge gate: applies to ANY pipeline length that produced a real branch change!
  if ((finalVerdict === "PASS" || finalVerdict === "DONE") && target.path && lastBranch) {
    diffSummary = await computeGitDiffSummaryAsync(target.path, target.baseBranch, lastBranch, lastWorktreePath);
    if (diffSummary !== null || finalVerdict === "PASS") {
      readyToMerge = true;
      orch.store.updateTaskRun(
        runId,
        {
          lane: "review",
          verdict: "READY_TO_MERGE",
          hops,
          worktreePath: lastWorktreePath,
          branch: lastBranch,
          externalRef: lastExternalRef,
          diffSummary,
          summary: `协作完成 · 等待人工确认合并到 ${target.baseBranch}。${lastProducerSummary.slice(0, 140)}`,
          finishedAt: null,
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `待人工合并到 ${target.baseBranch}` },
      );
    }
  }

  const existingTask = orch.store.getTaskRun(runId);
  if (existingTask && existingTask.lane !== "done" && existingTask.verdict !== "WAITING_HUMAN" && existingTask.verdict !== "READY_TO_MERGE") {
    orch.store.updateTaskRun(
      runId,
      {
        lane: "done",
        verdict: finalVerdict,
        hops,
        worktreePath: lastWorktreePath,
        branch: lastBranch ?? lastWorktreePath,
        externalRef: lastExternalRef,
        summary: lastProducerSummary.slice(0, 220) || `协作结束（${finalVerdict}）`,
        finishedAt: Date.now(),
      },
      { at: Date.now(), actor: `@${leader.roleId}`, summary: `流水线结束（${finalVerdict}）` },
    );
  }

  if (ticketId) {
    const currentTk = orch.store.getTicket(ticketId);
    if (currentTk && currentTk.stage !== "question" && currentTk.stage !== "stopped") {
      const now = Date.now();
      orch.store.updateTicket(ticketId, {
        stage: finalVerdict.startsWith("REVIEW_ERROR") || finalVerdict.startsWith("STOPPED") ? "failed" : "done",
        worktreePath: lastWorktreePath,
        branch: lastBranch ?? lastWorktreePath,
        externalRef: lastExternalRef,
        lastEventAt: now,
        endedAt: now,
        summary: lastProducerSummary.slice(0, 220) || `协作结束（${finalVerdict}）`,
      });
    }
  }

  orch.recordPostTaskReflection({
    botId: leader.roleId,
    teamId: team?.teamId ?? null,
    projectId: target.id,
    ticketId: ticketId ?? null,
    runId,
    title: summarizeTitle(userText),
    summary: lastProducerSummary.slice(0, 220) || `协作结束（${finalVerdict}）`,
    outcome: finalVerdict,
    rawText: lastProducerSummary,
  });

  const ticketTag = ticketId && orch.asyncDispatch ? `[\`#${ticketId}\`] ` : "";
  const closing = readyToMerge
    ? `${ticketTag}协作已通过（共 ${hops} 棒），改动位于分支 \`${lastBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`
    : finalVerdict === "HALTED_MAX_HOPS"
      ? `${ticketTag}协作已达最大交棒上限（${orch.config.maxHops} 棒）自动熔断。`
      : `${ticketTag}协作结束（状态：\`${finalVerdict}\`，共 ${hops} 棒）。`;

  pipelineRev += 1;
  await orch.emit(leader.roleId, event.conversationId, closing, event.messageId, `${event.eventId}:pipe-close`, {
    ticketId,
    runId,
    a2ui: buildPipelineProgressA2ui({
      surfaceId: pipelineSurfaceId,
      phase: readyToMerge ? "等待人工验收合并" : finalVerdict,
      progress: readyToMerge ? 90 : 100,
      tone: readyToMerge ? "warning" : finalVerdict === "PASS" || finalVerdict === "DONE" ? "success" : "warning",
      summary: closing,
      teamName: team?.name,
      projectName: target.name,
      branch: lastBranch ?? lastWorktreePath,
      diffSummary,
      readyToMergeRunId: readyToMerge ? runId : null,
      baseBranch: target.baseBranch,
    }),
    surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
  });
  if (ticketId && (finalVerdict === "PASS" || finalVerdict === "DONE")) {
    await orch.triggerUnblockedDependentNeeds();
  }
}
