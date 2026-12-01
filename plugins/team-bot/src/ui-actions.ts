// SPDX-License-Identifier: GPL-3.0-only

import { existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { atomicWriteJson0600 } from "../../../packages/plugin-core/src/index.ts";
import { registerProjectInT3BestEffortAsync } from "./git-ops.ts";
import { parseAfterRefs, wouldCreateNeedCycle } from "./needs.ts";
import type { TaskLane } from "./state-store.ts";
import {
  AVATAR_ANIMALS,
  AVATAR_COLORS,
  getTemplatePreview,
  GUIDE_BOT_ID,
  MAX_AVATAR_BYTES,
  normalizeAvatar,
  ROLE_TEMPLATES,
  sanitizeRoleId,
  STARTER_TEAM_BRIEFS,
  type RoleProfile,
  type TeamProfile,
} from "./team-store.ts";
import {
  buildHeuristicRoleDraft,
  buildHeuristicTeamDraft,
  normalizeProposedRole,
  normalizeProposedTeam,
} from "./ai-builder.ts";
import { summarizeTitle, type UiActionPayload } from "./orchestrator.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OrchestratorInternal = any;

export async function handleTeamUiAction(orch: OrchestratorInternal, payload: UiActionPayload): Promise<{ ok: boolean; notice: string; a2ui: unknown[] }> {
  const actionId = typeof payload.actionId === "string" ? payload.actionId.trim() : "";
  const data = payload.dataModel && typeof payload.dataModel === "object" ? payload.dataModel : {};
  const surfacePage =
    payload.surfaceId === "team-bot-projects"
      ? "projects"
      : payload.surfaceId === "team-bot-studio" || payload.surfaceId === "team-bot-settings" || payload.surfaceId === "team-bot-prompts"
        ? "studio"
        : "board";

  // --- Single-Focus View Navigation & Instant Create / Template Library ---
  if (actionId === "open_studio_home") {
    orch.studioView = "home";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface(surfacePage) };
  }
  if (actionId === "open_create_role") {
    orch.studioView = "create";
    orch.createKind = "role";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface(surfacePage) };
  }
  if (actionId === "open_create_team") {
    orch.studioView = "create";
    orch.createKind = "team";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface(surfacePage) };
  }
  if (actionId === "open_templates") {
    orch.studioView = "templates";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface(surfacePage) };
  }
  if (actionId.startsWith("open_edit_role:")) {
    orch.studioSelectedRoleId = actionId.slice("open_edit_role:".length).trim() || GUIDE_BOT_ID;
    orch.studioView = "edit_role";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface("studio") };
  }
  if (actionId.startsWith("open_edit_team:")) {
    orch.studioSelectedTeamId = actionId.slice("open_edit_team:".length).trim();
    orch.studioView = "edit_team";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface("studio") };
  }
  if (actionId.startsWith("set_template_category:")) {
    const cat = actionId.slice("set_template_category:".length).trim() as "all" | TemplateCategory;
    orch.templateCategory = TEMPLATE_CATEGORIES.some((c) => c.id === cat) ? cat : "all";
    orch.studioView = "templates";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface(surfacePage) };
  }
  if (actionId === "search_templates") {
    orch.templateSearch = String(data.tplSearch ?? "").trim();
    orch.studioView = "templates";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface(surfacePage) };
  }
  if (actionId.startsWith("select_template:")) {
    orch.selectedTemplateId = actionId.slice("select_template:".length).trim();
    orch.studioView = "templates";
    orch.lastUiNotice = "";
    return { ok: true, notice: "", a2ui: orch.getUiSurface(surfacePage) };
  }

  if (actionId === "quick_create_instant") {
    const kind = data.createKind === "team" ? "team" : data.createKind === "role" ? "role" : orch.createKind;
    const customName = String(data.quickName ?? "").trim();
    const brief = String(data.quickBrief ?? "").trim();
    if (!customName && !brief) {
      orch.lastUiNotice = "请先填写名称或用一句话描述它负责做什么";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    const chosenAvatar = normalizeAvatar(data.quickAvatar, kind === "team" ? 6 : 24);
    const customImgPath = typeof data.quickAvatarImage === "string" ? data.quickAvatarImage.trim() : "";
    const customImgDataUrl = typeof data.quickAvatarDataUrl === "string" ? data.quickAvatarDataUrl.trim() : "";
    const applyUploadedAvatar = async (roleId: string) => {
      if (customImgDataUrl.startsWith("data:image/")) {
        const comma = customImgDataUrl.indexOf(",");
        if (comma > 0) {
          try {
            const bytes = Buffer.from(customImgDataUrl.slice(comma + 1), "base64");
            if (bytes.length > 0 && bytes.length <= MAX_AVATAR_BYTES) {
              await orch.uploadRoleAvatarBytes(roleId, bytes);
              return;
            }
          } catch {
            // Keep cartoon avatar on invalid upload
          }
        }
      }
      if (customImgPath) {
        try {
          orch.rosterStore.saveRoleAvatarFromPath(roleId, customImgPath);
        } catch {
          // Keep cartoon avatar on invalid image path
        }
      }
    };
    const chosenModel = orch.decodeUnifiedModelKey(String(data.quickModelKey ?? ""));
    const extraPrompt = String(data.quickPrompt ?? "").trim();
    const existingIds = new Set(orch.rosterStore.listAllRoles(true).map((r) => r.roleId));

    if (kind === "team") {
      const draft = buildHeuristicTeamDraft(brief || customName, existingIds);
      if (customName) draft.name = customName;
      draft.avatar = chosenAvatar;
      draft.leader.avatar = chosenAvatar;
      if (extraPrompt) {
        draft.leader.basePrompt = `${draft.leader.basePrompt}\n\n${extraPrompt}`.trim();
      }
      const applied = orch.rosterStore.applyTeamDraft(draft);
      if (chosenModel.runner || chosenModel.provider || chosenModel.model) {
        for (const createdRole of applied.createdRoles) {
          orch.rosterStore.upsertRole({
            roleId: createdRole.roleId,
            runner: chosenModel.runner,
            provider: chosenModel.provider,
            model: chosenModel.model,
          });
        }
      }
      await applyUploadedAvatar(applied.team.leaderRoleId);
      orch.studioSelectedTeamId = applied.team.teamId;
      orch.studioSelectedRoleId = applied.team.leaderRoleId;
      orch.studioView = "home";
      await orch.syncBotsToHost();

      let groupNote = "";
      if (data.quickAutoGroup !== false && orch.sender.createGroupWithBots) {
        try {
          const botIds = [applied.team.leaderRoleId, ...applied.team.memberRoleIds];
          const grp = await orch.sender.createGroupWithBots(
            applied.team.name,
            applied.team.description || `由 @${applied.team.leaderRoleId} 闭环自治管理的专属群`,
            botIds,
          );
          if (grp) {
            await orch.refreshRunnerCatalog(true);
            groupNote = `，并已建好专属群「${grp.name}」`;
          }
        } catch {
          // Non-fatal
        }
      }
      const mentions = applied.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
      orch.lastUiNotice = `团队「${applied.team.name}」已上线（${mentions}）${groupNote}`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }

    const targetTeamId = typeof data.quickTargetTeamId === "string" && data.quickTargetTeamId.trim() ? data.quickTargetTeamId.trim() : null;
    const draft = buildHeuristicRoleDraft(brief || customName, existingIds, targetTeamId);
    const forcedRoleId = sanitizeRoleId(String(data.quickRoleId ?? ""));
    const finalRoleId = forcedRoleId && !existingIds.has(forcedRoleId) ? forcedRoleId : draft.roleId;
    const saved = orch.rosterStore.upsertRole({
      roleId: finalRoleId,
      displayName: customName || draft.displayName,
      title: draft.title,
      description: brief || draft.description,
      avatar: chosenAvatar,
      isolation:
        data.quickIsolation === "worktree" || data.quickWorktree === true
          ? "worktree"
          : data.quickIsolation === "shared"
            ? "shared"
            : draft.isolation,
      reviewGate:
        typeof data.quickReviewGate === "boolean" ? data.quickReviewGate : Boolean(draft.reviewGate),
      runner: chosenModel.runner,
      provider: chosenModel.provider,
      model: chosenModel.model,
      basePrompt: extraPrompt || draft.basePrompt,
      enabledSkills: draft.enabledSkills,
    });
    await applyUploadedAvatar(saved.roleId);
    if (targetTeamId) {
      const targetTeam = orch.rosterStore.getTeam(targetTeamId);
      if (targetTeam && targetTeam.leaderRoleId !== saved.roleId && !targetTeam.memberRoleIds.includes(saved.roleId)) {
        orch.rosterStore.upsertTeam({
          ...targetTeam,
          memberRoleIds: [...targetTeam.memberRoleIds, saved.roleId],
          pipelineOrder: [...targetTeam.pipelineOrder, saved.roleId],
        });
      }
    }
    orch.studioSelectedRoleId = saved.roleId;
    orch.studioView = "home";
    await orch.syncBotsToHost();
    orch.lastUiNotice = `已创建并上线 @${saved.roleId}（${saved.displayName}），现在可以在任意聊天中 @ 它`;
    return { ok: true, notice: orch.lastUiNotice, createdRoleId: saved.roleId, a2ui: orch.getUiSurface(surfacePage) };
  }

  if (actionId.startsWith("apply_role_template:")) {
    const tplId = actionId.slice("apply_role_template:".length).trim();
    try {
      const created = orch.rosterStore.applyRoleTemplate(tplId);
      const chosenModel = orch.decodeUnifiedModelKey(String(data.quickModelKey ?? ""));
      if (chosenModel.runner || chosenModel.provider || chosenModel.model) {
        orch.rosterStore.upsertRole({
          roleId: created.roleId,
          runner: chosenModel.runner,
          provider: chosenModel.provider,
          model: chosenModel.model,
        });
      }
      orch.studioSelectedRoleId = created.roleId;
      orch.studioView = "home";
      await orch.syncBotsToHost();
      orch.lastUiNotice = `已启用角色 @${created.roleId}（${created.displayName}），现在可以在聊天中直接 @ 它`;
      return { ok: true, notice: orch.lastUiNotice, createdRoleId: created.roleId, a2ui: orch.getUiSurface(surfacePage) };
    } catch (err) {
      orch.lastUiNotice = err instanceof Error ? err.message : String(err);
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
  }

  // --- Templates & Zero-role onboarding ---
  if (actionId.startsWith("apply_template:")) {
    const tplId = actionId.slice("apply_template:".length).trim();
    try {
      const applied = orch.rosterStore.applyTemplate(tplId);
      orch.studioSelectedTeamId = applied.team.teamId;
      orch.studioSelectedRoleId = applied.team.leaderRoleId;
      orch.studioView = "home";
      await orch.syncBotsToHost();
      const mentions = applied.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
      orch.lastUiNotice = `已启用「${applied.team.name}」（${mentions} 已同步上线）`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    } catch (err) {
      orch.lastUiNotice = err instanceof Error ? err.message : String(err);
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
  }

  if (actionId === "reset_to_zero_roles") {
    orch.rosterStore.resetToZeroRoleMode();
    orch.boardTeamFilter = "";
    orch.studioSelectedTeamId = "";
    orch.studioSelectedRoleId = GUIDE_BOT_ID;
    await orch.syncBotsToHost();
    orch.lastUiNotice = "已清空自定义角色并回到零角色引导态（保留 @guide）";
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
  }

  // --- AI Smart Role / Team Generation ---
  if (actionId.startsWith("ai_starter_team:")) {
    const presetId = actionId.slice("ai_starter_team:".length).trim();
    const preset = STARTER_TEAM_BRIEFS.find((p) => p.id === presetId);
    if (!preset) {
      orch.lastUiNotice = `未知示例模板：${presetId}`;
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    const proposal = await orch.aiGenerateTeamDraft(preset.brief);
    orch.lastUiNotice = `已根据「${preset.label}」生成草案：${proposal.summary}，请点击「确认组建团队并上线」生效`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
  }

  if (actionId === "ai_generate_role" || actionId === "ai_generate_team") {
    const brief = String(data.aiBrief ?? data.aiTeamBrief ?? "").trim();
    if (!brief) {
      orch.lastUiNotice = "请先用一句话描述你想生成的角色或团队";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    const targetTeamId = typeof data.aiTargetTeamId === "string" && data.aiTargetTeamId.trim() ? data.aiTargetTeamId.trim() : null;
    const proposal =
      actionId === "ai_generate_team"
        ? await orch.aiGenerateTeamDraft(brief)
        : await orch.aiGenerateRoleDraft(brief, targetTeamId);
    orch.lastUiNotice = `已生成草案：${proposal.summary}，请点击「确认创建并上线」生效`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
  }

  if (actionId.startsWith("confirm_proposal:")) {
    const proposalId = actionId.slice("confirm_proposal:".length).trim();
    try {
      const confirmed = orch.rosterStore.confirmProposal(proposalId);
      if (confirmed.team) orch.studioSelectedTeamId = confirmed.team.teamId;
      if (confirmed.createdRoles[0]) orch.studioSelectedRoleId = confirmed.createdRoles[0].roleId;
      await orch.syncBotsToHost();
      const mentions = confirmed.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
      orch.lastUiNotice = confirmed.team
        ? `团队「${confirmed.team.name}」已正式上线！现在可以在聊天里直接 ${mentions}`
        : `角色 ${mentions} 已正式上线！现在可以在聊天里直接 ${mentions}`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    } catch (err) {
      orch.lastUiNotice = err instanceof Error ? err.message : String(err);
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
  }

  if (actionId.startsWith("dismiss_proposal:")) {
    const proposalId = actionId.slice("dismiss_proposal:".length).trim();
    const ok = orch.rosterStore.dismissProposal(proposalId);
    orch.lastUiNotice = ok ? "已放弃该草案" : "草案已处理或不存在";
    return { ok, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
  }

  // --- Studio Role & Team Management ---
  if (actionId.startsWith("select_studio_role:")) {
    orch.studioSelectedRoleId = actionId.slice("select_studio_role:".length).trim();
    orch.lastUiNotice = "";
    return { ok: true, notice: "已切换角色", a2ui: orch.getUiSurface("studio") };
  }

  if (actionId.startsWith("select_studio_team:")) {
    orch.studioSelectedTeamId = actionId.slice("select_studio_team:".length).trim();
    orch.lastUiNotice = "";
    return { ok: true, notice: "已切换团队", a2ui: orch.getUiSurface("studio") };
  }

  if (actionId === "create_manual_role") {
    const roleId = sanitizeRoleId(String(data.newRoleId ?? ""));
    const displayName = String(data.newRoleName ?? "").trim();
    if (!roleId || !displayName) {
      orch.lastUiNotice = "请填写合法的英文角色 ID 与显示名称";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
    const created = orch.rosterStore.upsertRole({
      roleId,
      displayName,
      title: String(data.newRoleTitle ?? "").trim() || displayName,
      description: String(data.newRoleDesc ?? "").trim() || `${displayName} 专项角色`,
      avatar: normalizeAvatar(data.newRoleAvatar, 24),
      isolation: data.newRoleWorktree === true ? "worktree" : "none",
      basePrompt: `你是 ${displayName}（@${roleId}）。请结合上下文给出高质量执行结果。`,
      enabledSkills: data.newRoleWorktree === true
        ? ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"]
        : ["cn-concise", "no-blocking-ask"],
    });
    orch.studioSelectedRoleId = created.roleId;
    await orch.syncBotsToHost();
    orch.lastUiNotice = `角色 @${created.roleId}（${created.displayName}）已创建并同步上线`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  if (actionId.startsWith("save_role_profile:")) {
    const roleId = actionId.slice("save_role_profile:".length).trim();
    const existing = orch.rosterStore.getRole(roleId);
    if (!existing) {
      orch.lastUiNotice = `角色不存在：${roleId}`;
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
    const agentKey = typeof data.roleAgentKey === "string" ? data.roleAgentKey.trim() : "";
    let nextRunner = existing.runner;
    let nextProvider = existing.provider;
    let nextModel = existing.model;
    if (typeof data.roleUnifiedModel === "string") {
      const decoded = orch.decodeUnifiedModelKey(data.roleUnifiedModel);
      nextRunner = decoded.runner;
      nextProvider = decoded.provider;
      nextModel = decoded.model;
    } else if (typeof data.roleAgentKey === "string") {
      if (!agentKey) {
        nextRunner = "";
        nextProvider = undefined;
      } else if (agentKey.includes("::")) {
        const [srv, prov] = agentKey.split("::", 2);
        nextRunner = srv.trim();
        nextProvider = prov.trim() || undefined;
      } else {
        nextRunner = agentKey;
        nextProvider = undefined;
      }
    }
    if (typeof data.roleModelKey === "string") {
      const mk = data.roleModelKey.trim();
      if (!mk) {
        nextModel = undefined;
      } else if (mk.includes("::")) {
        const [prov, mod] = mk.split("::", 2);
        nextProvider = prov.trim() || nextProvider;
        nextModel = mod.trim() || undefined;
      } else {
        nextModel = mk;
      }
    }

    const allSkills = orch.promptStore.listAllSkills();
    let enabledSkills = existing.enabledSkills;
    if (Array.isArray(data.enabledSkills)) {
      enabledSkills = (data.enabledSkills as unknown[]).filter((s): s is string => typeof s === "string");
    } else if (allSkills.some((sk) => typeof data[`sk_${sk.id}`] === "boolean")) {
      enabledSkills = allSkills.filter((sk) => data[`sk_${sk.id}`] === true).map((sk) => sk.id);
    }

    try {
      const nextIsolation: "none" | "worktree" =
        typeof data.roleIsolation === "boolean"
          ? data.roleIsolation
            ? "worktree"
            : "none"
          : typeof data.roleIsolation === "string"
            ? data.roleIsolation.trim().toLowerCase() === "worktree"
              ? "worktree"
              : "none"
            : existing.isolation;
      orch.rosterStore.upsertRole({
        roleId: existing.roleId,
        displayName: typeof data.roleDisplayName === "string" && data.roleDisplayName.trim() ? data.roleDisplayName.trim() : existing.displayName,
        title: typeof data.roleTitle === "string" ? data.roleTitle.trim() : existing.title,
        description: typeof data.roleDesc === "string" ? data.roleDesc.trim() : existing.description,
        avatar: normalizeAvatar(data.roleAvatar, existing.avatar),
        ...(data.clearAvatarImage === true ? { avatarFilePath: null } : {}),
        isolation: nextIsolation,
        reviewGate: typeof data.roleReviewGate === "boolean" ? data.roleReviewGate : existing.reviewGate,
        runner: nextRunner,
        provider: nextProvider,
        model: nextModel,
        basePrompt: typeof data.rolePrompt === "string" ? data.rolePrompt.trim() : existing.basePrompt,
        enabledSkills,
      });
      if (data.clearAvatarImage !== true && typeof data.roleAvatarImage === "string") {
        const imgPath = data.roleAvatarImage.trim();
        if (imgPath !== (existing.avatarFilePath ?? "")) {
          orch.rosterStore.saveRoleAvatarFromPath(existing.roleId, imgPath);
        }
      }
      await orch.syncBotsToHost();
      orch.studioView = "home";
      const savedDisplay = orch.rosterStore.getRole(existing.roleId)?.displayName || existing.displayName;
      orch.lastUiNotice = `已保存「${savedDisplay}」档案并同步头像与 Bot 目录`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    } catch (err) {
      orch.lastUiNotice = err instanceof Error ? err.message : String(err);
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
  }

  if (actionId.startsWith("delete_role:")) {
    const roleId = actionId.slice("delete_role:".length).trim();
    const ok = orch.rosterStore.deleteRole(roleId);
    if (ok) {
      orch.studioSelectedRoleId = orch.rosterStore.listCustomRoles()[0]?.roleId ?? GUIDE_BOT_ID;
      orch.studioView = "home";
      await orch.syncBotsToHost();
    }
    orch.lastUiNotice = ok ? `已删除角色 @${roleId} 并同步下线` : "无法删除该角色";
    return { ok, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  if (actionId === "create_team") {
    const name = String(data.newTeamName ?? "").trim();
    const leaderId = sanitizeRoleId(String(data.newTeamLeaderId ?? ""));
    const members = String(data.newTeamMembersCsv ?? "")
      .split(/[,，\s]+/)
      .map((s) => sanitizeRoleId(s))
      .filter(Boolean);
    if (!name || !leaderId) {
      orch.lastUiNotice = "请填写团队名称并选择 Leader";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
    try {
      const team = orch.rosterStore.upsertTeam({
        name,
        description: String(data.newTeamDesc ?? "").trim(),
        leaderRoleId: leaderId,
        memberRoleIds: members,
        workflowMode: data.newTeamWorkflow === "pipeline" ? "pipeline" : "leader_auto",
      });
      orch.studioSelectedTeamId = team.teamId;
      await orch.syncBotsToHost();
      orch.lastUiNotice = `已组建团队「${team.name}」（Leader: @${team.leaderRoleId}）`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    } catch (err) {
      orch.lastUiNotice = err instanceof Error ? err.message : String(err);
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
  }

  if (actionId.startsWith("save_team:")) {
    const teamId = actionId.slice("save_team:".length).trim();
    const existing = orch.rosterStore.getTeam(teamId);
    if (!existing) {
      orch.lastUiNotice = "未找到该团队";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
    const members = Array.isArray(data.editTeamMemberIds)
      ? (data.editTeamMemberIds as unknown[])
          .map((s) => (typeof s === "string" ? sanitizeRoleId(s) : ""))
          .filter(Boolean)
      : String(data.editTeamMembersCsv ?? existing.memberRoleIds.join(","))
          .split(/[,，\s]+/)
          .map((s) => sanitizeRoleId(s))
          .filter(Boolean);
    const parsedSteps = Number(data.editTeamMaxSteps);
    const parsedRework = Number(data.editTeamMaxRework);
    try {
      const updated = orch.rosterStore.upsertTeam({
        teamId,
        name: String(data.editTeamName ?? existing.name).trim() || existing.name,
        description: String(data.editTeamDesc ?? existing.description).trim(),
        avatar: normalizeAvatar(data.editTeamAvatar, existing.avatar),
        leaderRoleId: sanitizeRoleId(String(data.editTeamLeaderId ?? existing.leaderRoleId)) || existing.leaderRoleId,
        memberRoleIds: members,
        workflowMode: data.editTeamWorkflow === "pipeline" ? "pipeline" : existing.workflowMode,
        maxSteps: Number.isFinite(parsedSteps) && parsedSteps >= 2 ? parsedSteps : existing.maxSteps,
        maxRework: Number.isFinite(parsedRework) && parsedRework >= 0 ? parsedRework : existing.maxRework,
      });
      await orch.syncBotsToHost();
      orch.lastUiNotice = `已更新团队「${updated.name}」（自治上限 ${updated.maxSteps} 步 · 返工上限 ${updated.maxRework} 轮）`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    } catch (err) {
      orch.lastUiNotice = err instanceof Error ? err.message : String(err);
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
  }

  if (actionId.startsWith("create_team_group:")) {
    const teamId = actionId.slice("create_team_group:".length).trim();
    const team = orch.rosterStore.getTeam(teamId);
    if (!team) {
      orch.lastUiNotice = "未找到该团队";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    if (!orch.sender.createGroupWithBots) {
      orch.lastUiNotice = "当前宿主未启用一键建群桥接";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    try {
      await orch.syncBotsToHost();
      const botIds = Array.from(new Set([team.leaderRoleId, ...team.memberRoleIds]));
      const created = await orch.sender.createGroupWithBots(
        team.name,
        team.description || `由 @${team.leaderRoleId} 统筹协作的团队专属群`,
        botIds,
      );
      if (!created) {
        orch.lastUiNotice = "创建团队专属群失败";
        return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
      }
      await orch.refreshRunnerCatalog(true);
      orch.lastUiNotice = `已创建专属群「${created.name}」，并拉入整队 ${botIds.map((id) => `@${id}`).join(" / ")}！请到左侧「会话」中直接开聊。`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    } catch (err) {
      orch.lastUiNotice = `建群失败：${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
  }

  if (actionId.startsWith("seat_team_in_group:")) {
    const teamId = actionId.slice("seat_team_in_group:".length).trim();
    const team = orch.rosterStore.getTeam(teamId);
    const groupId = String(data.editTeamTargetGroupId ?? data.targetGroupId ?? "").trim();
    if (!team) {
      orch.lastUiNotice = "未找到该团队";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    if (!groupId) {
      orch.lastUiNotice = "请先选择一个目标群聊";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    if (!orch.sender.seatBotsInGroup) {
      orch.lastUiNotice = "当前宿主未启用一键入群桥接";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
    try {
      await orch.syncBotsToHost();
      const botIds = Array.from(new Set([team.leaderRoleId, ...team.memberRoleIds]));
      await orch.sender.seatBotsInGroup(groupId, botIds, "add");
      await orch.refreshRunnerCatalog(true);
      const grpName = orch.hostGroupsCache.find((g) => g.groupId === groupId)?.name ?? groupId;
      orch.lastUiNotice = `已将「${team.name}」整队（${botIds.map((id) => `@${id}`).join(" / ")}）拉入群聊「${grpName}」`;
      return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    } catch (err) {
      orch.lastUiNotice = `拉群失败：${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface(surfacePage) };
    }
  }

  if (actionId.startsWith("delete_team:")) {
    const teamId = actionId.slice("delete_team:".length).trim();
    const ok = orch.rosterStore.deleteTeam(teamId);
    if (orch.boardTeamFilter === teamId) orch.boardTeamFilter = "";
    orch.studioSelectedTeamId = orch.rosterStore.listTeams()[0]?.teamId ?? "";
    orch.lastUiNotice = ok ? "已解散该团队（成员角色已保留）" : "未找到对应团队";
    return { ok, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  if (actionId === "update_runtime_settings") {
    const rawMinutes = Number(data.turnTimeoutMinutes);
    const rawMs = Number(data.turnTimeoutMs);
    let nextMs: number | null = null;
    if (Number.isFinite(rawMinutes) && rawMinutes >= 1 && rawMinutes <= 120) {
      nextMs = Math.round(rawMinutes) * 60_000;
    } else if (Number.isFinite(rawMs) && rawMs >= 60_000 && rawMs <= 7_200_000) {
      nextMs = Math.round(rawMs);
    }
    if (nextMs === null) {
      orch.lastUiNotice = "单轮超时范围需在 1 ~ 120 分钟之间";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
    orch.config.turnTimeoutMs = nextMs;
    orch.store.setRuntimeSetting("turnTimeoutMs", String(nextMs));
    const mins = Math.round(nextMs / 60_000);
    orch.lastUiNotice = `单轮执行超时已更新为 ${mins} 分钟`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  // --- Legacy save_settings / save_prompts / custom skills compatibility ---
  if (actionId === "save_settings") {
    const rawMaxHops = Number(data.maxHops);
    if (Number.isInteger(rawMaxHops) && rawMaxHops >= 1 && rawMaxHops <= 12) {
      orch.config.maxHops = rawMaxHops;
    }
    const rawTimeoutMin = Number(data.turnTimeoutMinutes);
    const rawTimeoutMs = Number(data.turnTimeoutMs);
    if (Number.isFinite(rawTimeoutMin) && rawTimeoutMin >= 1 && rawTimeoutMin <= 120) {
      orch.config.turnTimeoutMs = Math.round(rawTimeoutMin) * 60_000;
      orch.store.setRuntimeSetting("turnTimeoutMs", String(orch.config.turnTimeoutMs));
    } else if (Number.isFinite(rawTimeoutMs) && rawTimeoutMs >= 60_000 && rawTimeoutMs <= 7_200_000) {
      orch.config.turnTimeoutMs = Math.round(rawTimeoutMs);
      orch.store.setRuntimeSetting("turnTimeoutMs", String(orch.config.turnTimeoutMs));
    }
    for (const role of orch.rosterStore.listCustomRoles()) {
      const nextAgent = data[`role_${role.roleId}_agent`];
      const nextRunner = data[`role_${role.roleId}_runner`];
      const nextProvider = data[`role_${role.roleId}_provider`];
      const nextModel = data[`role_${role.roleId}_model`];
      const nextIso = data[`role_${role.roleId}_isolation`];
      let runner = role.runner;
      let provider = role.provider;
      let model = role.model;
      let isolation = role.isolation;
      if (typeof nextAgent === "string") {
        const clean = nextAgent.trim();
        if (!clean) {
          runner = "";
          provider = undefined;
        } else if (clean.includes("::")) {
          const [s, p] = clean.split("::", 2);
          runner = s.trim();
          provider = p.trim() || undefined;
        } else {
          runner = clean;
          provider = undefined;
        }
      } else {
        if (typeof nextRunner === "string") runner = nextRunner.trim();
        if (typeof nextProvider === "string") provider = nextProvider.trim() || undefined;
      }
      if (typeof nextModel === "string") {
        const clean = nextModel.trim();
        if (!clean) model = undefined;
        else if (clean.includes("::")) {
          const [p, m] = clean.split("::", 2);
          provider = p.trim() || provider;
          model = m.trim() || undefined;
        } else model = clean;
      }
      if (nextIso === "none" || nextIso === "worktree") isolation = nextIso;
      orch.rosterStore.upsertRole({ roleId: role.roleId, runner, provider, model, isolation });
      if (orch.config.roles[role.roleId]) {
        orch.config.roles[role.roleId].runner = runner;
        orch.config.roles[role.roleId].provider = provider;
        orch.config.roles[role.roleId].model = model;
        orch.config.roles[role.roleId].isolation = isolation;
      }
    }
    if (orch.rolesFilePath) {
      atomicWriteJson0600(orch.rolesFilePath, orch.config);
    }
    orch.lastUiNotice = "配置已保存";
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  if (actionId === "save_prompts") {
    if (typeof data.autoReadRepoAgentsMd === "boolean") {
      orch.promptStore.setAutoReadRepoAgentsMd(data.autoReadRepoAgentsMd);
    }
    const allSkills = orch.promptStore.listAllSkills();
    for (const role of orch.rosterStore.listAllRoles(true)) {
      const rawPrompt = data[`prompt_${role.roleId}`];
      let nextPrompt = role.basePrompt;
      if (typeof rawPrompt === "string") {
        nextPrompt = rawPrompt.trim();
        const def = orch.promptStore.getDefaultRolePrompt(role.skill);
        orch.promptStore.updateRolePrompt(role.roleId, rawPrompt, def);
      }
      let nextSkills = role.enabledSkills;
      if (Array.isArray(data[`skills_${role.roleId}`])) {
        nextSkills = (data[`skills_${role.roleId}`] as unknown[]).filter((x): x is string => typeof x === "string");
        orch.promptStore.setRoleSkills(role.roleId, nextSkills);
      } else if (allSkills.some((s) => typeof data[`skill_${role.roleId}_${s.id}`] === "boolean")) {
        nextSkills = allSkills.filter((s) => data[`skill_${role.roleId}_${s.id}`] === true).map((s) => s.id);
        orch.promptStore.setRoleSkills(role.roleId, nextSkills);
      }
      orch.rosterStore.upsertRole({ roleId: role.roleId, basePrompt: nextPrompt, enabledSkills: nextSkills });
    }
    orch.lastUiNotice = "角色 Prompt 与 Skill 配置已保存";
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  if (actionId === "add_custom_skill") {
    const name = String(data.new_skill_name ?? data.newSkillName ?? "").trim();
    const content = String(data.new_skill_content ?? data.newSkillContent ?? "").trim();
    const attachRole = String(data.new_skill_role ?? "").trim();
    if (!name || !content) {
      orch.lastUiNotice = "请填写自定义 Skill 名称与内容";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
    }
    const created = orch.promptStore.addCustomSkill(name, content, attachRole || undefined);
    if (attachRole) {
      const targetRole = orch.rosterStore.getRole(attachRole);
      if (targetRole) {
        orch.rosterStore.upsertRole({
          roleId: targetRole.roleId,
          enabledSkills: Array.from(new Set([...targetRole.enabledSkills, created.id])),
        });
      }
    }
    orch.lastUiNotice = `已创建自定义 Skill「${created.name}」`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  if (actionId.startsWith("delete_custom_skill:")) {
    const skillId = actionId.slice("delete_custom_skill:".length).trim();
    const deleted = orch.promptStore.deleteCustomSkill(skillId);
    orch.lastUiNotice = deleted ? "已删除自定义 Skill" : "未找到对应自定义 Skill";
    return { ok: deleted, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("studio") };
  }

  // --- Projects ---
  if (actionId === "add_project") {
    const pathStr = typeof data.new_project_path === "string" ? data.new_project_path.trim() : "";
    if (!pathStr) {
      orch.lastUiNotice = "请填写本地项目路径";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("projects") };
    }
    if (!existsSync(resolve(pathStr))) {
      orch.lastUiNotice = `目录不存在：${pathStr}`;
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("projects") };
    }
    const created = orch.projectStore.addOrUpdateProject({
      name: typeof data.new_project_name === "string" ? data.new_project_name.trim() || undefined : undefined,
      path: pathStr,
      aliases: typeof data.new_project_aliases === "string" ? data.new_project_aliases : "",
      baseBranch: typeof data.new_project_branch === "string" ? data.new_project_branch.trim() || undefined : undefined,
      instructions: typeof data.new_project_instructions === "string" ? data.new_project_instructions.trim() : "",
      autoReadAgentsMd: typeof data.new_project_agents_md === "boolean" ? data.new_project_agents_md : true,
      source: "manual",
    });
    registerProjectInT3BestEffortAsync(created.path, created.name);
    orch.lastUiNotice = `已添加项目「${created.name}」（可用 #${created.id} 在任意会话指派）`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("projects") };
  }

  if (actionId === "save_projects" || actionId.startsWith("save_project:")) {
    const targetId = actionId.startsWith("save_project:") ? actionId.slice("save_project:".length).trim() : null;
    const list = targetId
      ? [orch.projectStore.getById(targetId)].filter((x): x is ProjectConfig => Boolean(x))
      : orch.projectStore.listProjects();
    for (const p of list) {
      orch.projectStore.addOrUpdateProject({
        id: p.id,
        path: p.path,
        name: typeof data[`proj_${p.id}_name`] === "string" ? String(data[`proj_${p.id}_name`]) : p.name,
        aliases: typeof data[`proj_${p.id}_aliases`] === "string" || Array.isArray(data[`proj_${p.id}_aliases`])
          ? (data[`proj_${p.id}_aliases`] as string | string[])
          : p.aliases,
        baseBranch: typeof data[`proj_${p.id}_branch`] === "string" ? String(data[`proj_${p.id}_branch`]) : p.baseBranch,
        instructions: typeof data[`proj_${p.id}_instructions`] === "string" ? String(data[`proj_${p.id}_instructions`]) : p.instructions,
        autoReadAgentsMd: typeof data[`proj_${p.id}_agents_md`] === "boolean" ? Boolean(data[`proj_${p.id}_agents_md`]) : p.autoReadAgentsMd,
      });
    }
    orch.lastUiNotice = "项目配置已保存";
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("projects") };
  }

  if (actionId.startsWith("delete_project:")) {
    const id = actionId.slice("delete_project:".length).trim();
    const ok = orch.projectStore.removeProject(id);
    if (orch.boardProjectFilter === id) orch.boardProjectFilter = "";
    orch.lastUiNotice = ok ? "已从项目列表移除（不删除磁盘文件）" : "未找到对应项目";
    return { ok, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("projects") };
  }

  if (actionId === "sync_projects") {
    await orch.refreshRunnerCatalog(true);
    orch.lastUiNotice = `已同步本机 T3 Code 项目，共 ${orch.projectStore.listProjects().length} 个`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("projects") };
  }

  // --- Board filters & tasks ---
  if (actionId.startsWith("filter_team:")) {
    const next = actionId.slice("filter_team:".length).trim();
    orch.boardTeamFilter = next === "all" ? "" : next;
    orch.lastUiNotice = "";
    return { ok: true, notice: "已切换团队视图", a2ui: orch.getUiSurface("board") };
  }

  if (actionId.startsWith("filter_project:")) {
    const next = actionId.slice("filter_project:".length).trim();
    orch.boardProjectFilter = next === "all" ? "" : next;
    orch.lastUiNotice = "";
    return { ok: true, notice: "已切换项目视图", a2ui: orch.getUiSurface("board") };
  }

  if (
    actionId === "create_task" ||
    actionId === "create_and_dispatch_task" ||
    actionId === "create_and_run_task" ||
    actionId === "create_backlog_task"
  ) {
    const title = String(data.newTitle ?? data.new_task_title ?? "").trim();
    const prompt = String(data.newPrompt ?? data.new_task_prompt ?? "").trim();
    const fullPrompt = prompt || title;
    if (!fullPrompt) {
      orch.lastUiNotice = "请填写任务标题或需求说明";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
    }
    const rawTeamId = String(data.newTeamId ?? data.new_task_team ?? "").trim();
    const team = rawTeamId ? orch.rosterStore.getTeam(rawTeamId) : orch.rosterStore.listTeams()[0] ?? null;
    const rawRole = String(data.new_task_role ?? "").trim();
    const targetRole =
      (rawRole && orch.rosterStore.getRole(rawRole)?.roleId) ||
      team?.leaderRoleId ||
      orch.rosterStore.listCustomRoles()[0]?.roleId ||
      GUIDE_BOT_ID;
    const roleProfile = orch.rosterStore.getRole(targetRole) ?? orch.rosterStore.getGuideRole();
    const knownConvs = orch.store.listKnownConversationIds();
    const conversationId = String(data.new_task_conversation ?? "").trim() || knownConvs[0] || "group:team-board";
    const rawProjId = String(data.newProjectId ?? data.new_task_project ?? "").trim();
    const chosenProject = rawProjId ? orch.projectStore.matchReference(rawProjId) : null;
    const rawAfter = String(data.newAfterNeeds ?? data.afterNeeds ?? "").trim();
    const afterResolved = orch.resolveAfterNeedRefs(parseAfterRefs(rawAfter));
    if (!afterResolved.ok) {
      orch.lastUiNotice = afterResolved.error;
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
    }

    const resolved = orch.resolveRoleExecution(roleProfile);
    const runId = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const autoDispatch = actionId === "create_and_dispatch_task" || actionId === "create_and_run_task" || data.autoStart === true;

    const need = orch.store.createNeed({
      conversationId,
      title: title || summarizeTitle(fullPrompt),
      description: fullPrompt,
      teamId: team?.teamId ?? null,
      projectId: chosenProject?.id ?? null,
      projectName: chosenProject?.name ?? null,
      projectPath: chosenProject?.path ?? null,
      startWithRoleId: roleProfile.roleId,
      afterNeedIds: afterResolved.needIds,
      runIds: [runId],
      autoStart: autoDispatch || afterResolved.needIds.length > 0,
    });
    const derived = orch.deriveSingleNeedStatus(need);
    const isBlockedByDeps = derived.status === "blocked";

    orch.store.createTaskRun({
      runId,
      needCode: need.cardKey,
      conversationId,
      title: title || summarizeTitle(fullPrompt),
      prompt: fullPrompt,
      roleId: roleProfile.roleId,
      lane: autoDispatch && !isBlockedByDeps ? "developing" : "backlog",
      maxHops: orch.config.maxHops,
      modelLabel: resolved.displayLabel,
      teamId: team?.teamId ?? null,
      teamName: team?.name ?? null,
      projectId: chosenProject?.id ?? null,
      projectName: chosenProject?.name ?? null,
      projectPath: chosenProject?.path ?? null,
      summary: isBlockedByDeps
        ? `等待前置需求 ${derived.waitingOnNeedIds.map((id) => `#${id}`).join(", ")} 完成后自动启动。`
        : autoDispatch
          ? `已从看板派单给 @${roleProfile.roleId}${chosenProject ? `（项目：${chosenProject.name}）` : ""}，正在启动…`
          : `已录入待规划队列，等待 @${roleProfile.roleId} 拆解派单。`,
    });
    if (isBlockedByDeps) {
      orch.store.updateTaskRun(runId, { verdict: "WAITING_DEP" });
    }

    if (isBlockedByDeps) {
      orch.lastUiNotice = `已创建依赖需求 #${need.cardKey}，等待 ${derived.waitingOnNeedIds.map((id) => `#${id}`).join(", ")} 完成后自动启动`;
    } else if (autoDispatch) {
      void orch.launchKanbanTask(runId);
      orch.lastUiNotice = `已新建并派单（#${need.cardKey}）：${title || summarizeTitle(fullPrompt)}`;
    } else {
      orch.lastUiNotice = `已加入待规划队列（#${need.cardKey}）：${title || summarizeTitle(fullPrompt)}`;
    }
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId === "dispatch_task" || actionId.startsWith("dispatch_task:")) {
    const runId = actionId.includes(":") ? actionId.slice("dispatch_task:".length).trim() : String(data.runId ?? "").trim();
    const task = orch.store.getTaskRun(runId);
    if (!task) return { ok: false, notice: "未找到对应任务", a2ui: orch.getUiSurface("board") };
    orch.store.updateTaskRun(
      runId,
      { lane: "developing", verdict: null, finishedAt: null, summary: `已从看板派单给 @${task.roleId}，正在启动…` },
      { at: Date.now(), actor: "看板", summary: `派单给 @${task.roleId} 开始执行` },
    );
    void orch.launchKanbanTask(runId);
    orch.lastUiNotice = `已派单执行：${task.title}`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId === "merge_task" || actionId.startsWith("merge_task:")) {
    const runId = actionId.includes(":") ? actionId.slice("merge_task:".length).trim() : String(data.runId ?? "").trim();
    const res = await orch.performHumanMerge(runId);
    orch.lastUiNotice = res.notice;
    return { ok: res.ok, notice: res.notice, a2ui: orch.getUiSurface("board") };
  }

  if (
    actionId === "archive_task" ||
    actionId.startsWith("archive_task:") ||
    actionId === "approve_task" ||
    actionId.startsWith("approve_task:")
  ) {
    const runId = actionId.includes(":") ? actionId.split(":").slice(1).join(":").trim() : String(data.runId ?? "").trim();
    const task = orch.store.getTaskRun(runId);
    if (!task) return { ok: false, notice: "未找到对应任务", a2ui: orch.getUiSurface("board") };
    orch.store.updateTaskRun(
      runId,
      { lane: "done", verdict: "APPROVED", finishedAt: Date.now(), summary: "人工确认并归档（未自动合并主分支）。" },
      { at: Date.now(), actor: "人工", summary: "确认通过并归档" },
    );
    const linkedNeed = orch.store.findNeedByRunId(runId);
    if (linkedNeed && !linkedNeed.closedOutcome) {
      orch.store.updateNeed(linkedNeed.needId, { closedOutcome: "done" });
    }
    await orch.triggerUnblockedDependentNeeds();
    orch.lastUiNotice = `已确认归档：${task.title}`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId === "retry_task" || actionId.startsWith("retry_task:")) {
    const runId = actionId.includes(":") ? actionId.slice("retry_task:".length).trim() : String(data.runId ?? "").trim();
    const feedback = String(data[`feedback_${runId}`] ?? data.feedback ?? "").trim();
    const task = orch.store.getTaskRun(runId);
    if (!task) return { ok: false, notice: "未找到对应任务", a2ui: orch.getUiSurface("board") };
    const nextPrompt = feedback ? `${task.prompt}\n\n人工返工意见：\n${feedback}` : task.prompt;
    orch.store.updateTaskRun(
      runId,
      {
        lane: "developing",
        verdict: null,
        hops: 0,
        finishedAt: null,
        summary: feedback ? `人工打回返工：${feedback.slice(0, 120)}` : `已重新触发 @${task.roleId} 返工执行…`,
      },
      { at: Date.now(), actor: "人工", summary: feedback ? `退回返工：${feedback.slice(0, 80)}` : "触发重试返工" },
    );
    void orch.launchKanbanTask(runId, nextPrompt);
    orch.lastUiNotice = `已退回返工：${task.title}`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId === "stop_task" || actionId.startsWith("stop_task:")) {
    const runId = actionId.includes(":") ? actionId.slice("stop_task:".length).trim() : String(data.runId ?? "").trim();
    const task = orch.store.getTaskRun(runId);
    if (!task) return { ok: false, notice: "未找到对应任务", a2ui: orch.getUiSurface("board") };
    const ticket = orch.store.findTicketByRunId(runId);
    if (ticket) {
      orch.cancelledTickets.add(ticket.ticketId);
      orch.scheduler.cancelQueued(ticket.ticketId);
      orch.store.updateTicket(ticket.ticketId, {
        stage: "stopped",
        endedAt: Date.now(),
        summary: "已在看板手动中止。",
      });
    }
    const convJobs = orch.activeJobs.get(task.conversationId) ?? [];
    const matching = convJobs.filter(
      (j) => j.runId === runId || (ticket && j.ticketId === ticket.ticketId),
    );
    for (const j of matching) {
      await orch.runners.callTool(j.runnerServerId, "runner_cancel_job", { jobId: j.jobId }, 5000).catch(() => {});
    }
    const remaining = convJobs.filter((j) => !matching.includes(j));
    if (remaining.length === 0) orch.activeJobs.delete(task.conversationId);
    else orch.activeJobs.set(task.conversationId, remaining);

    orch.store.updateTaskRun(
      runId,
      { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已在看板手动中止。" },
      { at: Date.now(), actor: "看板", summary: "手动中止任务并取消底层运行" },
    );
    orch.lastUiNotice = `已中止任务：${task.title}`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId === "clear_done_tasks") {
    const cleared = orch.store.clearDoneTaskRuns();
    orch.lastUiNotice = cleared > 0 ? `已清理 ${cleared} 条已完成任务` : "没有可清理的已完成任务";
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  // --- P3 Visual Memory Tab UI Actions ---
  if (actionId === "memory_add") {
    const rawScope = String(data.memScope ?? "team").trim().toLowerCase();
    const scope: MemoryScope =
      rawScope === "bot" || rawScope === "project" ? rawScope : "team";
    const scopeKey = String(data.memScopeKey ?? "").trim() ||
      (scope === "bot"
        ? orch.rosterStore.listCustomRoles()[0]?.roleId || GUIDE_BOT_ID
        : scope === "team"
          ? orch.rosterStore.listTeams()[0]?.teamId || "global"
          : orch.projectStore.listProjects()[0]?.id || "");
    const text = String(data.memText ?? "").trim();
    const kind = String(data.memKind ?? "fact").trim() as MemoryKind;
    const until = String(data.memUntil ?? "").trim() || null;
    const pinned = data.memPinned === true;
    if (!scopeKey) {
      orch.lastUiNotice = "请先选择记忆所属对象（角色 / 团队 / 项目）";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
    }
    const added = orch.memoryStore.addNote(scope, scopeKey, {
      text,
      kind,
      until,
      pinned,
      source: "manual",
    });
    if (!added.ok) {
      orch.lastUiNotice =
        added.reason === "secret_detected"
          ? "已拦截：检测到疑似密钥/Token/密码，长期记忆禁止保存敏感凭据"
          : added.reason === "duplicate"
            ? "该条记忆已存在，无需重复保存"
            : "记忆内容不能为空";
      return { ok: false, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
    }
    orch.lastUiNotice = `已写入 ${scope} 记忆（${added.note.id}）`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId.startsWith("memory_pin:") || actionId.startsWith("memory_unpin:")) {
    const isPin = actionId.startsWith("memory_pin:");
    const noteId = actionId.slice(isPin ? "memory_pin:".length : "memory_unpin:".length).trim();
    const updated = orch.memoryStore.setPinned(noteId, isPin);
    orch.lastUiNotice = updated
      ? (isPin ? `已置顶保护记忆 ${noteId}` : `已取消置顶记忆 ${noteId}`)
      : `未找到记忆 ${noteId}`;
    return { ok: Boolean(updated), notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId.startsWith("memory_del:")) {
    const noteId = actionId.slice("memory_del:".length).trim();
    const removed = orch.memoryStore.removeNoteById(noteId, { force: true });
    orch.lastUiNotice = removed.ok ? `已删除记忆 ${noteId}` : `未找到记忆 ${noteId}`;
    return { ok: removed.ok, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  if (actionId === "memory_dream") {
    const report = orch.memoryStore.consolidateDaily({ force: true });
    orch.lastUiNotice = `记忆整理完成（${report.date}）：清理过期 ${report.prunedExpired} 条 · 合并重复 ${report.mergedDuplicates} 条`;
    return { ok: true, notice: orch.lastUiNotice, a2ui: orch.getUiSurface("board") };
  }

  orch.lastUiNotice = "";
  await orch.refreshRunnerCatalog(true);
  return { ok: true, notice: "已刷新", a2ui: orch.getUiSurface(surfacePage) };
}
