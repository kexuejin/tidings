# Plugin-First IM 愿景真实进度（round 25 核实）

> 纠正 objective 的过时叙述：objective 写"当前下一步 P0"、提交数 195、"P4 未做"——均已被后续轮次推进。
> 本文用磁盘真实状态固化基线，供下次 resume 使用。全部只读核实，未改代码。工作线 @ 22923933，198 提交。

## 各阶段真实状态

| 阶段 | objective 描述 | 真实状态（round 25 核实） | 证据 |
|---|---|---|---|
| P0 通用 bot 协议 | "当前下一步" | ✅ 已完成 | bot-contract-spec/types/gate/self-test + ping-bot 经 /v1/plugin/task 真跑闭环；上游查 klibs.io（vendeli/simbot）已记；提交 22923933 |
| P1 外部工具接入范本 | 待做 | ✅ 已完成 | 任意 CLI→插件零宿主改动模板 + 2 份工具配置 + pluginAdapterGate + 端到端真跑；零宿主改动判据实测生产源码 diff 为空；提交 22923933 |
| P2 orchestration 外移 | 需人工授权、不在无人值守范围 | ⛔ 未做（等授权） | 85 文件/22204 行仍在宿主；影子接管已备好但未真实切换 |
| P3 定时任务归属裁决 | 待做 | ✅ 已完成 | P3-SCHEDULER-OWNERSHIP-DECISION.md：cron 校验+存储留宿主、执行体随编排外移；提交 22923933 |
| P4 核心边界硬化 | "core/app 出现业务标记即红 + self-test" | ✅ 已达成（原本就有） | platformBoundaryGate scanRoots 已覆盖 core/src + app/src/commonMain + jvmSharedMain；deniedMarkers 三类业务标记；实跑"扫描 368 文件…OK"绿 |

## 结论：不需授权的阶段全部完成，只剩 P2 卡在授权

- 愿景判据"宿主出现编排/业务即红"已由 platformBoundaryGate 实时守着（P4 已达成，无新增工作）
- P0/P1 把"插件能力"（bot 泛化 + 外部工具零改动接入）做成可复制地基
- P3 划清定时归属
- **唯一剩下的愿景主体 P2（把 orchestration 搬成插件）需要人工授权动生产路径 + 灰度口径**——objective 明确写了这一点，无人值守不该做

## 交接给下次 resume 的准确基线

- 工作线：`refactor/im-agent-decouple` @ 22923933，198 提交；main 主干仍在基线 f1d8b248（成果未合并回主干）
- ra-orch 复用工作树已 rebase 同步
- 三处门禁清单已含 botContractGate/pluginAdapterGate（AGENTS/README/ci.yml）
- 下一步不是重做 P0 或 P4，而是：等用户对 P2 授权；或先做"合并工作线回 main"（让团队用上 P0/P1 地基）——两者都需用户拍板

## 诚实边界

- 全部门禁/测试结论来自本会话真跑或 Ralph 真跑后我核实，未跑真机
- P2 未动任何生产代码；影子接管默认关、fail-closed
- objective 文本本身有过时信息，自动轮次无权修改（工具政策），需直接 human turn 才能纠正
