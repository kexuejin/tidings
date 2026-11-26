# 桌面栈换回 desktopApp（2026-11-24）

> 用户裁决：撤销 2026-11"Tauri 唯一桌面栈"，桌面换回 desktopApp（KMP Compose Desktop），核心聚焦 IM 独立化 + 插件化。
> 本证据记录改了什么、为什么、本机验证到哪、诚实边界。

## 1. 为什么换回（基于真实代码）

- 原始 main（基线 `74227b4b`）本就是纯 KMP：桌面是 `desktopApp`，**没有 crates/、没有 Tauri**。212 提交期间新增了 135 Rust 文件 / 32042 行把桌面换成 Tauri 栈。
- 换回 desktopApp 让桌面与移动共用同一份 KMP 代码（`:core` / `:app` / `:composeApp` / `:agentNode`）——直接消除"同样逻辑 Kotlin/Rust 各写一份"，这正是用户最早的核心痛点。
- 避免在 Rust 侧重写有状态 IM 运行时（当初停止 Rust 迁移的原因：Kotlin 协程状态机对拍难、静默丢失高危区、与 bot 化方向冲突）。
- desktopApp 源码完整（103 文件 / 17339 行）、`:desktopApp:compileKotlin` BUILD SUCCESSFUL——不是从零重建。

## 2. 改了什么

1. **`.github/workflows/release.yml`**：桌面产物从 `build-tauri-{macos,windows,linux}` 改为 `build-desktop-*`，跑 `:desktopApp:packageDmg/packageMsi/packageDeb`；每个 runner 先 checkout 公开仓 `kexuejin/luciola` 的 `v0.11.0` tag、cargo build luciola-uniffi、设 `TENON_LUCIOLA_NATIVE`；publish 的 needs 与 cp 路径同步改对。build-android 段逐字未动。
2. **`settings.gradle.kts`**：`include(":desktopApp")` 上方注释从"Tauri 唯一栈 / desktopApp 退役"改为"desktopApp 为桌面栈、Tauri 待退役保留源码"。include 本身未动。
3. **`ARCHITECTURE.md`**：定位、核心原则、结构图、模块职责、Kotlin 侧清单、依赖约束、桌面视图库章节全部改为 desktopApp 主导；Tauri/crates 统一标注"待退役、源码保留、不再发版"。消除所有"唯一形态/已退役"矛盾表述。
4. **`README.md`**：badge、核心特性、目录树、构建桌面端段改为 desktopApp；Tauri 栈标历史。

## 3. 本机验证（真跑）

- `./gradlew :desktopApp:tasks --all`：packageDmg / packageMsi / packageDeb / createDistributable / copyLuciolaNative / verifyLuciolaNative 均存在，BUILD SUCCESSFUL。
- `./gradlew :desktopApp:compileKotlin`：BUILD SUCCESSFUL。
- `release.yml`：YAML 合法（5 jobs：build-android + build-desktop-{macos,windows,linux} + publish）、publish needs 全部指向存在的 job、cp 路径正确。
- `./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate`：BUILD SUCCESSFUL。
- 残留矛盾表述扫描：无。

## 4. 诚实边界

- **本机未真产出 DMG/MSI/DEB**：CI 打包前置（luciola 源码构建、Windows WiX、Linux fakeroot）依赖 runner 环境，本地不具备；以"打包任务存在 + YAML 正确 + compileKotlin 绿"为可判定证据，不假称"本机打包成功"。
- **luciola 同版前置**：CI 用公开 tag `v0.11.0`（`git ls-remote` 确认存在），与 luciola-jvm bindings 同版，沿用 ci.yml gate job 的既有模式。
- **Tauri 栈未删**：`desktop-native/` + `crates/*` 全部保留、标注待退役——删除不可逆，留待用户确认。
- **本轮不改代码逻辑**：只换发布栈与文档声明；判据层、有状态层、插件地基、生产 decider 一律未动。
- **IM 独立化 + 插件化是下一步**：插件双向桥（port-invoke / writeScope）底座已建但 core/app 生产侧 0 处 import，如何让产品消费它是后续核心工作，本轮不擅自推进。

## 5. 结论

桌面回到原始 KMP 架构（与移动共用一份代码），发布流程与文档声明一致。这一步的价值不在"做了新功能"，而在"去掉了桌面这份重复实现"，把后续投入集中到 IM 独立化与插件化。
