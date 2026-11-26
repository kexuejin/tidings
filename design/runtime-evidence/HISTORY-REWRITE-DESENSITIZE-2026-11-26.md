# 历史重写脱敏收尾（2026-11-26）

> 用户授权"现在就重写历史脱敏"，并指示"先不推送，但 commit 本地要清理"。按 AGENTS §7.4 执行。**未 push**。

## 1. 脱敏对象与范围
- 真机序列号（AGENTS §7 禁止入库的本机身份，本文不复述具体值；见脱敏前的 bundle 备份）。
- 核实：origin/main 干净、0 命中；所有含序列号的提交都在**未推送增量**里（最早 941dc223 / 2026-11-01），所以重写有意义（force-push 召不回已公开对象，但这里尚未公开）。
- 含序列号的 blob 在 10+ 个历史证据文件（2026-11-01 sdlc-acceptance、11-03 delegation/luciola、LOCAL-VERIFICATION 等）；commit message 0 命中（callback 仍加了 message 兜底）。

## 2. 执行步骤（严格按 §7.4）
1. **bundle 全量备份**：`/Volumes/Work/source/backup/teahouse-mobile-pre-desensitize-20261126-063354.bundle`（41M），含 `--all`。未用 branch 备份（filter-repo 会重写所有 ref）。
2. **callback 先在临时仓验证**（§7.4-1 教训）：`--blob-callback` 写成函数体（不是函数定义）、`--message-callback` 写 `return message.replace(...)`——临时仓实测 blob 与 message 都被替换、0 残留，才动真仓。
3. **旧 filter-repo 状态**：发现 11-14 隐私重写留下的 `.git/filter-repo/`（含 `already_ran`，导致本次被误判为"续跑"而 EOFError）。移到 `/Volumes/Work/source/backup/filter-repo-state-20261114-20261126-064842`（未删除）。
4. **执行重写**：`git filter-repo --force --blob-callback ... --message-callback ...` → "New history written / Repacking / Rewrote the stash / Completely finished"。
5. **重写结果**：HEAD `3d582283 → 5375cc2a`，commits 396→395（1 个空提交被清理），commit-map 1882 条、**387 个 SHA 真正变化**，remote 被删（已重新 add origin，未 fetch/push）。
6. **短 SHA 重映射**（§7.4-4）：文档中引用变化 SHA 的 **26 处 / 7 文件**按 commit-map 的 old→new 8 位前缀精确替换，残留 0。严格独立 hex 判据——sha256 文件指纹、原型 sha、tree hash、idempotencyKey 等非 commit 值**未动**（避免误替换，抽取样本核实过）。
7. **内容变化 ⇒ 重跑验证**（§7.4-3）：门禁 7 项 BUILD SUCCESSFUL；agentNode:test 736 tests / 1 failed / 1 skipped（AgyAuthProbe 本机装 agy 基线红，非重写回归）；app:jvmTest 同批跑。序列号全历史 `git log -S` 0 命中。
8. **不 push**（用户指示）：origin/main 远程跟踪 ref 不存在（filter-repo 删了，未 fetch），本地领先计数待 fetch 后确认；旧 bundle 保底。

## 3. 诚实边界
- 本次是**内容变化**的重写（脱敏 + SHA 重映射），树哈希必然全变，不能拿它当"内容零变化"的证明——已按 §7.4-3 真跑门禁与测试代替。
- 未做 force-push、未 fetch、未验证远端可达性；推送前需：fetch → 确认 origin/main 基线 → 逐条过 §7.0 四项自检 → `push --force-with-lease`（只推分支、不带 tags）。
- 历史证据文件里其它真机读数（IP/路径等）未在本次范围内，不在本批擅改。
