# 自迭代真机端到端验收 —— Pixel 6 / Mac（2026-11-20）

> 结论：**PASS（带边界）**。真桌面宿主 + 真手机链路下，「发现 → 自动立项 → 定时 fire → 真 CLI 沙箱 → 门禁 → 低危判定 → 多轮独立审核 → 自动 ff 合流」整条链跑通，主仓 HEAD 真前进。
> 边界：手机只作为链路/群元数据对端，未收到助理支线卡（1:1 卡不随帧外发）；审核用已登录 dsh CLI，不是异厂商交叉审；任务完成后的后续 fire 会空跑（见 §5）。

## 1. 环境与配置

- 主机：macOS，`main @ f1d8b248`（含 `dsh` CLI 审核退路），Debug 桌面宿主 `./gradlew :desktopApp:run -Ptenon.flavor=debug`，`LUCIOLA_LOCAL=1`。
- 手机：Pixel 6（`com.kapp.tenon.debug`，nodeId `0f915cac…`），已配对，全程在线。
- 临时工作仓：`/Volumes/Work/tmp/selfiteration-e2e-ws`（独立 git 仓，初始提交 `5f69de2`，README.md 一份）。
- 注入的发现事实：`~/.tenon/blindspot/2026-11.jsonl` 同一簇 3 条 `kind=blocked` 记录。
- 授权策略（Debug `settings.json`）：`enabled=true`、`workspacePath=临时仓`、`cron=*/1 * * * *`、`gateCommand=test -f accepted.txt`、`assignedPersona=dsh`、`promptTemplate=创建 accepted.txt（内容 OK）`、`maxAutoTasks=1`、`autoMergeLowRisk=true`、`reviewRounds=2`。

## 2. 真机链路读数

- 宿主 `diag/link.json`：`linkConnected=true`、`linkCarrier=tls`、`closeCount=0`、`pinSource=pairing`、`lastError=null`。
- 手机 `files/relay/diag/link.json`：`linkConnected=true`、`linkCarrier=tls`、`closeCount=0`、`lastError=null`（残留 `closeReason=peer-closed` 与 `dialFailures` 计数按 AGENTS §5 以 `closeCount=0` 为链路判据，未据此判抖动）。
- 手机 `messages.log` 收到 3 条宿主下行群元数据帧（含 `op:info / group`），时间窗覆盖本次运行；**没有 assistant_quest 卡**：自动化任务的通知目标是 `ConvId.ASSISTANT`，1:1 卡不随帧外发，这是现行通道边界，不是本次丢帧。

## 3. 宿主关键日志（逐字摘录）

```
[RELAY-DISCOVERY] auto promoted 1 suggestion(s)
[RELAY-TRIGGER] trigger tasks synced: 1 cron, 0 webhook route(s)
[RELAY-QUEST] notice receipt lookup token=automation/5316bf59-…/1795124110430 target=NONE
[sandbox] harvest t-1-a29576a4: +1 -0 in 1 file(s), patch=136 B
[RELAY-QUEST] auto-merge decision: gate=true approved=true patch=true
```
第二轮 fire 同样得到 `harvest +1 -0 in 1 file(s)`、`gate=true approved=true patch=true`。审核两轮由已登录 dsh CLI 完成（直连 API 无 `DEEPSEEK_API_KEY`，走 `f1d8b248` 的退路）。

## 4. 落盘证据

- 宿主 `settings.json`：自动任务 `5316bf59-…` 带 `sourceFingerprint=blocked|e2eautomergefinal`、`cron=*/1 * * * *`、`gateCommand=test -f accepted.txt`；对应建议状态 `PROMOTED`。
- 宿主 `QuestLedger`：新任务行以 `e2e auto merge final` 为标题；先前几轮「直连 API 无 key」时同一链路如实停在 `WAITING_INPUT`（fail-closed 的反向读数）。
- 临时工作仓主分支：
  ```
  bf610f2 e2e auto merge final
  5f69de2 init
  accepted.txt = "OK"
  git status = clean
  ```
  ff 合流真的推进了主仓 HEAD，门禁先于合流执行且退出 0。

## 5. 如实记录的边界与后续

1. **审核不是异厂商交叉审**：本次是两次独立 dsh CLI 调用（不同 focus），不是不同 CLI 驱动互审；要异厂商需另接 `StageChain`。
2. **完成后重复 fire 会空跑**：任务没有「已交付」终态，后续 cron 再跑会 `harvest: nothing to harvest` 并记 `lastStatus=FAILED`；自动立项去重不受影响，但账本会脏。需要给自动任务加成功即自停/完成态。
3. **手机无卡**：1:1 助理卡不外发；若要手机上看自迭代进展，需把通知目标改到群会话并守帧预算。
4. 验收后已把 Debug 策略与自动任务置为 disabled，并停止宿主，避免继续空跑。

## 6. 判定

主机 + 真机链路、真 CLI、真 git、真门禁、真审核、真合流均成立；上面 4 条是明确边界，不把「链路 PASS」冒充「手机可见 + 异厂商审核 + 幂等完成态 PASS」。
