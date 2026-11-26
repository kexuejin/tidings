# 提交历史整理（2026-11-26）
> 用户要求整理当前 commit：Rust 尝试很多、bug 修复与验证混在一起。选择**按主题拆分**，不揉成一个大 commit。
> 范围：公开基线 `bf0c4f3a` 之后的 361 个未推送提交 → 37 个主题里程碑；另 2 个文档提交（SHA 重映射 + 本证据）。**未推送。**

## 备份
- bundle：`teahouse-mobile-pre-organize-20261126-083137.bundle`（仓库外备份，`git bundle verify` 通过）
- 备份分支：`backup/pre-organize-20261126-083137`
- 整理前 HEAD：`060e48b25ecc242e81c616d7cf1643528c9d99a8`
- 整理前树：`f487b9d59a6701b9927e1ad76d62712e3a1cf1b7`
- 37 个主题阶段直接取旧历史阶段末态树；重建后、文档重映射前的最终树与整理前**完全一致**，且每个阶段 `name-status` 差异逐个与旧历史一致。

## 主题里程碑
| 原阶段末态 | 新提交 | 原提交数 | 主题 |
|---|---|---:|---|
| `6fb25574c70f` | `74227b4ba389` | 5 | feat(self-iteration): 盲区建议与授权后自动立项 |
| `3de9084e67b9` | `edb283689b4b` | 11 | feat(rust): 核心迁移 S0–S11 与 driver 插件地基 |
| `349df910f819` | `4f6986d3e0e3` | 6 | feat(rust): luciola 控制面、传输与平台 IO 接线 |
| `54b60398a44b` | `2bd1e7af6043` | 13 | feat(desktop): Tauri/Web UI 探索与移动导航原型 |
| `1ca8def7f68d` | `5976837f92fd` | 15 | fix: 早期迁移正确性与 UX/架构门禁修复 |
| `08abd89b642b` | `626e16502dd8` | 13 | spike(orchestrator): 进程外 Rust 编排引擎评估与回退 |
| `d7795ed1310a` | `2c8c91ce11c0` | 12 | feat(rust-interop): 编排纯函数迁移与 iOS cinterop |
| `7d40733fce0b` | `033f2b13e1ea` | 17 | feat(rust): reducer、认知流与编排批次迁移 |
| `b3b1bde3698f` | `28177bb2147d` | 15 | feat(ra-state): Rust 状态存储与切换脚手架 |
| `58e219b35d95` | `fdaa14ea77ab` | 9 | feat(parity): 协议/会话/持久化双跑与切换脚手架 |
| `a0833fe6eaeb` | `55450a9dc359` | 15 | feat(crypto): Rust 加密/QR/校验实现与逐字节证明 |
| `a55fd8d6f18c` | `f963cc56731a` | 11 | feat(native): JNI/cinterop 打包与生产权威切换 |
| `3e072af28b51` | `7a5a13b52786` | 9 | fix(protocol): validator 镜像与 fail-closed 拒收收敛 |
| `ab4b0e0099a2` | `6a97b43c4818` | 4 | feat(plugin): manifest 统一、LLM driver 与 brain 契约地基 |
| `abb2398c52a3` | `267855cbb820` | 9 | feat(parity): 随机差分与传输/QR 门禁收尾 |
| `1aa904954a2d` | `a3379e57ac6f` | 10 | feat(mobile): C ABI 桥与三端 Rust 权威开关 |
| `9067c30ea3f0` | `e5cc12d38e82` | 11 | refactor(core): bot 时代 schema 裁剪与 Rust 工具函数唯一实现 |
| `16e8f525a086` | `6d5d59b9afd4` | 14 | refactor(core): 回退废弃 Rust 执行路径到 Kotlin 权威 |
| `781904f7f4f3` | `d375a00a396a` | 15 | feat(plugin-host): Plugin-First 契约、port-invoke 与 writeScope |
| `aa617f0ed60d` | `f48c4acb3f2f` | 15 | refactor(im): 回归 Compose Desktop、移除非核心屏并接 bot 投影桥 |
| `e3ffbbb9a024` | `5ff847b09603` | 17 | fix(review): 第一轮深审 P0/P1 与组件复用修复 |
| `1aa84d7c7233` | `de17a5811fd7` | 2 | docs(arch): 大变更后架构遗留与 agentNode 定位核实 |
| `732d3ad09ff3` | `5833c23b66b9` | 10 | refactor(bot): 身份/会话键/路由硬切并清除大脑残留 |
| `fbe3106aa683` | `27261463f30f` | 10 | fix(review): 第二轮 6 个 P0 与 core/app/UI P1 |
| `1f7557aa3277` | `566a7ee0ce3f` | 8 | fix(architecture): CI、文档、孤儿类型与平台边界收尾 |
| `659e8a2c3d1b` | `1eb6e97172b5` | 8 | refactor(prototype): 原型 bot 化与覆盖对账 |
| `a4f71abd9d07` | `67e18f1c3496` | 6 | feat(automation): 用户定义定时任务与 bot 派单 |
| `7cd7cab54595` | `d2ea5b8282e1` | 2 | test(preview): 补插件管理预览并修跨域配对 |
| `22c580ba2a86` | `d02a8c6a6fa0` | 9 | refactor(team): 全清 team folder 协议、域层、UI 与原型 |
| `b879a184ee13` | `f39f1c69a191` | 19 | refactor(residue): 清 agent 时代投影、策略与控制面残骸 |
| `fba96e346bd8` | `e64bd226ee83` | 9 | fix(review): 第三轮 P0/P1 与看板 tab 删除 |
| `62a5fef5c5ba` | `41649ca2dda5` | 13 | fix(control-plane,automation): hook/port-invoke/schedule 加固 |
| `7a6fea896f04` | `6f12144718d1` | 9 | fix(residue): 撤空转开关、退员工档案链与跨栈收尾 |
| `4d304da4201f` | `5375cc2ade1f` | 3 | test(verification): 本地/Android 真机验证与 iOS 编译修复 |
| `d79478c0095e` | `8448cde9428b` | 2 | docs(privacy): 历史脱敏重写与短 SHA 重映射 |
| `14f6bc6b5a29` | `0100063a6a61` | 4 | refactor(plugin-host): 退役 brain 契约并落地 per-plugin 身份 |
| `060e48b25ecc` | `dc642661169e` | 1 | docs(automation): 自动触发灰度口径 |

## SHA 重映射
- 文档/注释中能唯一对应到旧提交的 **293 处**引用已映射到所属主题里程碑，覆盖 **167 文件**。
- 逐文件校验：每个改动文件等于“旧内容只替换提交 SHA token”，非 SHA 变化 0；JSON/基线/指纹文件未变。
- sha256、原型指纹、tree hash、idempotencyKey 等非提交值未动。
- 完整 361 条映射见 `commit-history-map-2026-11-26.tsv`。

## 验证
- 全量门禁：`BUILD SUCCESSFUL`（76 tasks；`orchestratorCutoverGate` 按设计诚实 SKIP）。
- 八模块串行测试：`core`、`cli`、`agent-contract`、`composeApp` 两套全绿；`app` 1139/1、`agentNode` 740/1、`desktopApp` 203/1，三条均为已登记基线红（OfflinePatchBundle/AgyAuthProbe/LuciolaNativeDirResolution），无新增失败。
- 文档二次 SHA 重映射后代码树未变；`git diff --check` 与关键文档门禁复核通过。
- 未做 force-push；公开远端仍指向 `bf0c4f3a`。
