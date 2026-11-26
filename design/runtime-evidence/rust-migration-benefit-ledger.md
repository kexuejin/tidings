# Rust 迁移收益去留盘点（收口第一步）

> **归档注（3c-2 完整剥离）**：本文 §C 层列出的 native 库打包链
> （`build-android-jni.sh` / `buildTenonJniAndroid` / desktopApp copy/verify 任务 /
> `verify-*-native.py` / `rust-interop/`）已在 3c-1/3c-2 剥离中整体删除（其中打包链在第三批）。
> 本文作为**去留裁决的历史依据**保留，叙述的事实不改写；当前口径见
> `rust-strip-step3b-remaining-crates.md` §7。

> 用户 2026-11-24 裁决：停 Rust 迁移线，把非 Rust 的真实收益收口到主线。
> 本文用磁盘真实代码逐项核实，纠正了之前"抓出并修了 17 条 bug"的错误说法。
> 全部为只读核实，未改任何代码。主线 185 提交，工作树干净。

## 0. 最重要的纠正：17 条"bug 修复"的真相

之前多轮我说"Rust 对拍抓出并修复 17 条静默差异"——**这个表述是错的**。逐提交核对（`7a5a13b5`/`7a5a13b5`/`267855cb`/`7a5a13b5`/`7a5a13b5`/`7a5a13b5`/`7a5a13b5` 等）发现：

- **17/17 的修复落点都在 Rust `lib.rs`**；**Kotlin 生产源码（`core/src/commonMain`）改动 0/17**
- 正确的 Kotlin 判据**本来就存在**（引入于 11-06～11-21，早于 11-22 的"修复"提交 1–16 天）
- 那批提交是**让 Rust 端口追平已存在的 Kotlin 判据**（如 validateProfile 从 3 项扩到 17 项、补 agent-ack 键集校验、补 stream-chunk 上限常量），不是修 Kotlin 的 bug
- 唯一沾边的 Kotlin 改动 `2bd1e7af`（topic 白名单/校验）是独立的 P0 修复、早于审计基线，不该算进这 17 条

**结论**：
- 删 Rust 后，"纯赚的 Kotlin 修复" = **0 条**（没有这类东西）
- 但 Kotlin 生产行为**一条都不会回退**——正确判据一直在 Kotlin 里，从未被那些提交改动
- 那 17 条"修复"是 Rust 端口_align_ 的产物，随 Rust 一起消失，不影响产品

佐证：`docs/plans/PROTOCOL-VALIDATOR-FULL-AUDIT.md`（gitignored 工作材料）+ 各修复提交 `git diff-tree`。

## 1. 三层去留清单

### A 类 — 桌面栈本身，与"停 Rust 迁移"无关，不该删

这些是产品本身的桌面实现，停的是"把 Kotlin 判据迁 Rust"这条线，不是删桌面：

- 桌面 Tauri 壳：`desktop-native/`（唯一桌面栈，`:desktopApp` 已 DEPRECATED）
- `crates/control-plane`（axum 控制面）、`crates/platform-io`（平台网络）、`crates/transport`（桌面 TCP 传输，真 luciola 实现）、`crates/plugins`（插件运行时）、`crates/ui-data`（实体单一源）、`crates/effect-store`/`effect-executor`（effect 落库/执行）、`crates/drivers`/`migration-coverage`
- Kotlin 共享内核：`core/src/commonMain/**`、`app/**`、`orchestration/**` 的有状态执行体
- 上游 luciola 依赖（公开版 0.11.0，真实加密传输，不是本仓迁移产物）

> 注意：A 类 crate 里嵌的 C ABI 导出（如 control-plane/platform-io/transport 的 `#[cfg]` seam）是 B 类接线，剥离时只切 seam、不切 crate。

### B 类 — Rust 判据实现 + 接线，停 Rust 后可剥离

- **27 个判据/oracle/桥 crate**：17 个 rust-anything 端口 + tenon-core-api/front-door/jni/contract-rs/contract-cabi/protocol/persist/session/crypto-stdlib/transfer-speed/truncate-table-text + `rust/lan-address-rs` 样本
- **Kotlin 侧 Rust 接线**：`CryptoRustBridge`/`SessionNative`/`ProtocolNative`/`PersistNative` 的 `nativeOnly*`；`TenonNativeAutoLoader`/`MobileShadowInstaller`；三端 DecisionSwitch（默认采信 Rust）；commonMain 各 `*Shadow`/`*Support`；各平台 `*ShadowPlatform.*`；`RelayRustBridge`（23 external fun）
- **native 库打包**：`build-android-jni.sh`、`buildTenonJniAndroid`、desktopApp 的 copy/verify 任务、`verify-*-native.py`、`rust-interop/` 整个模块（27 def + 28 iosTest）
- **11 道对拍门禁**：protocol/crypto/qr/validation/session/persist/transport/table-text/speed/offer-retry/group-title/platform-io/tenon-contract 的 parity gate + native-shadow/bot-shadow —— 删 crate 后失效（缺 oracle=SKIP，CI 带 requireArtifact 的会 FAIL）
- **量具**：`NativeExecutionRatioGauge`、`native-shadow-dualrun.py`

### C 类 — 通用收益，必须留，别被"删 Rust"顺手带走

- **Kotlin 权威实现**（B 的 fallback）：`core/src/commonMain/**` + `app/**` + `orchestration/**`
- **录制语料/golden**：`crates/*/cases/*.jsonl`、`manifest.json` —— 这是从 Kotlin 真跑录下的行为契约，Kotlin 自己的 jvmTest 也在读（`tenon.crypto.golden` 等）。删 crate 目录前**必须先迁走语料**
- **协议/存储单一源与不变量**：`Limits.kt`/`AgentAckKinds`/`GROUP_TEXT_KEYS`、SQLDelight `.sq/.sqm`、FTS `docsize≡entity`（AGENTS §2.2/2.3/§3）
- **方法论 skill（9 个里 6 个通用/部分通用）**：
  - 完全通用：`self-iteration-loop-verification`（自迭代防假绿）、`design-intent-gate`（设计意图门禁）、`dual-impl-parity-gate`（对拍五层配方，语言无关）、`dsh-growth-product-onboarding`
  - 部分通用：`build-cache-governance`（有界缓存模式，cargo 专属细节除外）
  - Rust 专属（随停 Rust 退役）：`rust-anything-kmp-migration`
  - 外部通用：`a2ui`/`a2ui-migration`/`huashu-design`
- **认知文档**（停 Rust 后仍有决策价值）：
  - `bot-era-sqldelight-schema-trim.md`（16 表裁定 + 目标 schema，停 Rust 后直接可用的决策依据）
  - `three-platform-capability-matrix.md`（桌面 A轻量/B完整 的产品取舍，需剔除纯 Rust 措辞）
  - `bot-shadow-takeover.md`（影子接管/防假绿流程，剔除 native 在场段落）
- **三端合一原型稿** `prototype/relay.html`：活跃的设计事实源（工作树 clean，手机/平板/桌面三端，README 写 73 屏 / manifest 实际 117 帧——口径待对齐），被多份 design spec 与门禁引用，**必须保留**，是停 Rust 后 UI 工作的核心输入

## 2. 剥离 B 的前置条件（不是"删了就完"）

1. **4 个"Rust 唯一实现"的算法必须先在 Kotlin 补回来**：`nextTransferSpeed`、`truncateTableText`、`clampGroupTitle`、报价重试退避/预算——它们的 Kotlin 算法已被删（薄桥 + fail-fast），直接剥离 = 功能缺失，不是回退
2. **17 个编排判据**：Kotlin 原实现还在，但生产调用点已走 `RelayRustBridge` 的 external fun + 守卫测试，要改回 Kotlin 直调
3. **11 道门禁 + CI requireArtifact + AGENTS/README/CI 三处同源清单**要同步摘除，否则 CI 变红
4. **三端 native 链**整体作废（androidApp 启动钩子、app/androidApp 补库任务、desktopApp verify、rust-interop、verify-*-native.py、build-android-jni.sh）
5. **A 类 crate 内嵌 c_abi seam** 单独切，不切 crate 本体
6. **历史证据文档**（native-chain 系列、RUST-MIGRATION-CLOSEOUT）标注归档，不直接删

## 3. 去留结论（供下一步决策）

- **留**：A 类全部 + C 类全部 + 17 条"修复"对应的 Kotlin 存量判据
- **剥**：B 类（可整体剥离，但需按第 2 节 6 个前置逐项做）
- **关键判断**：剥 B 的净效果 = 去掉"两份都跑"的 Rust 双跑 + 全套 native 基建 + 11 门禁，回到"Kotlin 单一权威"（即 KMP 原方案）。这与用户"KMP 本就三端共用、Rust 去重价值有限"的判断一致
- **风险**：剥离是不可逆的代码删除（git 可回退但牵连广），且必须先恢复 4 个算法，否则移动端文件传输相关功能直接缺失

## 4. 诚实边界

- A/B/C 分层基于源码/build 文件静态核实，未跑编译验证"删 B 后仍能全绿"（磁盘 1.4Gi）
- 11 道门禁的失效方式是静态推断（读 gate 脚本对 oracle 的调用），未逐条实跑
- 17 条"修复"的归因基于 git 提交 diff + blame，未逐条运行对拍确认行为（Kotlin 判据早于修复提交的时间线是确凿的）
