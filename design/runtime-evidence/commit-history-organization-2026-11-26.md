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
| `e9d60986ad1f` | `f1d8b248ae83` | 5 | feat(self-iteration): 盲区建议与授权后自动立项 |
| `dad172256fc3` | `00757822c1e0` | 11 | feat(rust): 核心迁移 S0–S11 与 driver 插件地基 |
| `c9530e91ee9f` | `98bf4de47893` | 6 | feat(rust): luciola 控制面、传输与平台 IO 接线 |
| `1b228fe08259` | `953750a73708` | 13 | feat(desktop): Tauri/Web UI 探索与移动导航原型 |
| `012467d20ce6` | `24c1e1cc9483` | 15 | fix: 早期迁移正确性与 UX/架构门禁修复 |
| `710063705ba7` | `7cc54588a955` | 13 | spike(orchestrator): 进程外 Rust 编排引擎评估与回退 |
| `8f61e691b0d1` | `8f42f7e87784` | 12 | feat(rust-interop): 编排纯函数迁移与 iOS cinterop |
| `9cf68ae503d9` | `b7991e38d20d` | 17 | feat(rust): reducer、认知流与编排批次迁移 |
| `28ce656e3c53` | `049130ca04fa` | 15 | feat(ra-state): Rust 状态存储与切换脚手架 |
| `4b23bc5ea013` | `529174a565a0` | 9 | feat(parity): 协议/会话/持久化双跑与切换脚手架 |
| `2a0fadb011a6` | `fbc021cb6909` | 15 | feat(crypto): Rust 加密/QR/校验实现与逐字节证明 |
| `b8fee1cd5aa3` | `01a2b572469f` | 11 | feat(native): JNI/cinterop 打包与生产权威切换 |
| `d9d5bd216bfc` | `c97c9c7903c6` | 9 | fix(protocol): validator 镜像与 fail-closed 拒收收敛 |
| `6bcb24bc54dc` | `f47b641a8c58` | 4 | feat(plugin): manifest 统一、LLM driver 与 brain 契约地基 |
| `b3a6574db835` | `af238e4d735d` | 9 | feat(parity): 随机差分与传输/QR 门禁收尾 |
| `3b1d51122351` | `094aa60d0f1e` | 10 | feat(mobile): C ABI 桥与三端 Rust 权威开关 |
| `18175484b405` | `4564f69f2925` | 11 | refactor(core): bot 时代 schema 裁剪与 Rust 工具函数唯一实现 |
| `dde93726fc7f` | `7af34c9a2ef5` | 14 | refactor(core): 回退废弃 Rust 执行路径到 Kotlin 权威 |
| `c66c19fb5c41` | `229239338cc9` | 15 | feat(plugin-host): Plugin-First 契约、port-invoke 与 writeScope |
| `d34b67b0c95e` | `1b6a27856494` | 15 | refactor(im): 回归 Compose Desktop、移除非核心屏并接 bot 投影桥 |
| `c28c998b7853` | `9e5d9a5dc058` | 17 | fix(review): 第一轮深审 P0/P1 与组件复用修复 |
| `5f235182773e` | `47ed16c21705` | 2 | docs(arch): 大变更后架构遗留与 agentNode 定位核实 |
| `c7646e0e85b6` | `e9610a8b19a4` | 10 | refactor(bot): 身份/会话键/路由硬切并清除大脑残留 |
| `6f9df8cc8f49` | `8269897e71a5` | 10 | fix(review): 第二轮 6 个 P0 与 core/app/UI P1 |
| `59599f269b2c` | `06969d838fcd` | 8 | fix(architecture): CI、文档、孤儿类型与平台边界收尾 |
| `3d405aca8da5` | `dc96def8949c` | 8 | refactor(prototype): 原型 bot 化与覆盖对账 |
| `b5b8ce877965` | `c8da51f50109` | 6 | feat(automation): 用户定义定时任务与 bot 派单 |
| `7d290d8b55ca` | `4a481d29d674` | 2 | test(preview): 补插件管理预览并修跨域配对 |
| `151fca5b5e2b` | `e416f4535ace` | 9 | refactor(team): 全清 team folder 协议、域层、UI 与原型 |
| `6530bd59ff5f` | `86dc9324d2c8` | 19 | refactor(residue): 清 agent 时代投影、策略与控制面残骸 |
| `916df4880c3d` | `46dd59790109` | 9 | fix(review): 第三轮 P0/P1 与看板 tab 删除 |
| `5d24379d7a61` | `d25cc725834e` | 13 | fix(control-plane,automation): hook/port-invoke/schedule 加固 |
| `ddaf1b9168ec` | `1f0bf8e1354d` | 9 | fix(residue): 撤空转开关、退员工档案链与跨栈收尾 |
| `85724ea29bc8` | `4179c2338854` | 3 | test(verification): 本地/Android 真机验证与 iOS 编译修复 |
| `2026356a7b8e` | `a93f94a5d5f9` | 2 | docs(privacy): 历史脱敏重写与短 SHA 重映射 |
| `f8266e129cdf` | `7f213f15447d` | 4 | refactor(plugin-host): 退役 brain 契约并落地 per-plugin 身份 |
| `7cf7e13c5761` | `e52f4808e9df` | 1 | docs(automation): 自动触发灰度口径 |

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
