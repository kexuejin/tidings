# S10：driver 适配层插件化（kind=driver）证据

> task-24，分支 `refactor/s10-driver-plugin`（基于主线 `edb28368`，含 S0–S6）。
> 设计依据：`FINAL-PLAN §1` 能力边界 / 总纲 §3 `kind=driver` /
> `2026-11-20-im-as-plugin-platform-architecture §5` / luciola-relay oar-agents /
> `plugin-capability-assessment §1.3`。用户裁决：CLI 适配层插件化，加一家 CLI 只写插件 manifest，
> 宿主零改动。

---

## 1. 做了什么（以及刻意没碰什么）

| 文件 | 性质 | 说明 |
|---|---|---|
| `crates/plugins/src/driver.rs` | **新增** | kind=driver 清单解析/校验（`DriverPluginManifest` / `DriverDeclaration` / `FieldMap`）、`DriverSeamHost`（进程/文件/env seam + 宿主注入 handler）、`run_driver_worker[_with_context]`（自带 driver seam 的 QuickJS worker，沿用 S5 沙箱纪律） |
| `crates/plugins/src/lib.rs` | 修改 **1 行** | `pub mod driver;`。这是 Rust 模块系统硬性要求——不加这一行 `driver.rs` 不会被编译。**未改 S5 任何已有逻辑文件**（manifest.rs / seams.rs / worker.rs / events.rs / slots.rs / package.rs 一字未动） |
| `crates/drivers/Cargo.toml`、`src/lib.rs`、`tests/shipped_plugins.rs` | **新增 crate** | 通用 driver 引擎：driver-specs.json 加载、插件目录装载、`declaration_for()` / `run()` / `available()` / `resolve()`、真进程 seam handler |
| `crates/Cargo.toml` / `Cargo.lock` | 机械变更 | 注册新 crate + 锁文件条目 |
| `driver-plugins/codex-cli/`、`new-vendor-cli/`、`README.md` | **新增目录** | 两个可复制的样板插件 + 加一家 CLI 的操作说明 |

`agent-contract/` **未改动**：契约字段只在 `driver.rs` 的 struct + `validate()` 定义一次
（共享机制），Kotlin 侧再写一份声明就会制造第二份真相——这正是 S8 花大力气消灭的东西。

---

## 2. 单一真源与可复制性（用户的一贯要求）

- **契约字段单一权威源**：`DriverPluginManifest` / `DriverDeclaration` / `FieldMap` 的字段与校验只在
  `crates/plugins/src/driver.rs` 定义一次；每个插件 manifest 只是一份配置。
- **共享机制 + 每产品一份配置**：`driver-plugins/README.md` 写明复制一个目录、改 id 与行为即可。
- **S8 driver-specs.json 仍是内置驱动声明的唯一真源**：`codex-cli` 的 manifest 只有
  `"specs_ref": "codex"`，argv/env/discovery 由引擎从 specs 读取。实测
  `declaration_for("codex").command.bin == "codex"`、`run_args` 含 `--json` 与 `${prompt}`
  （见 `specs_ref_resolves_declaration_from_single_source`）。manifest 里没有第二份 argv/env。
- **新 CLI 自声明**：`new-vendor-cli` 用 `declare`（与 specs 同形状，由共享 struct 定义字段），
  不需要改 specs、不需要改宿主代码。`specs_ref` 与 `declare` 在校验里是**互斥且必居其一**，
  防止既引用又重复定义。

---

## 3. 四条验收（逐条实测，不是声称）

测试在 `crates/drivers` 的单元测试与 `tests/shipped_plugins.rs` 集成测试里；后者直接装载
**真正入库的 `driver-plugins/` 目录**运行。

### ① 真进程 handler：真 spawn，不是假跑
`real_process_spawn_via_plugin` / `shipped_plugins_load_and_new_vendor_runs_with_real_spawn`：
宿主注入的 `process.run` handler 用 `std::process::Command::output()` 真起 `/bin/echo`，
断言 `exit_code == 0`、`stdout` 含预期文本、seam 调用日志有 `new-vendor-cli:process.run`。
结果：`stdout = "vendor:hi"`（worker.js 的厂商格式差异已生效），`events = ["VENDOR_OUTPUT"]`。

### ② fake handler：确定性反向验证（判据能区分对错）
`fake_handler_gives_deterministic_behavior_in_plugin`：宿主注入 fake handler 返回
`exit_code=42, stdout="quiet"`，断言插件 `field_map` 把 42 映射成 `RATE_LIMITED`、
`echoed` 事件**不命中**（quiet 不含该词）。`codex_uses_specs_declaration_and_plugin_field_map`
还断言 codex worker.js 里的登录提示解析 emit 了 `driver-probe` 事件——**行为差异在插件内表达**。

### ③ 加一家只写 manifest，零宿主代码改动
`add_vendor_by_manifest_only_zero_host_change` + 集成测试装载入库的 `new-vendor-cli`：
该插件只有 `manifest.json`（`declare` 声明 `/bin/echo` + `run_args`）和 `worker.js`，
引擎装配出 `args = ["-n","hi"]`、真跑得到输出、按插件 field_map 产出事件。
**没有修改任何 Rust/Kotlin 宿主文件、没有改 driver-specs.json**（新厂商不在 specs 里）。

### ④ 反向：删插件则该 driver 不可用
`removing_a_shipped_plugin_removes_its_driver`：复制入库的两个插件到临时目录 → 装载 2 个 →
删掉 `codex-cli` → 重扫只剩 1 个，`resolve("codex") == None`、`run()` 报 `NotFound`。
`missing_plugin_resolve_is_none` 另证：没装任何插件时 `resolve("codex")` 为 `None`，
宿主没有硬编码兜底。空插件目录 `load_dir()` 直接 error（空集不是通过）。

---

## 4. 五道闸自检

| 闸 | 落实 | 结果 |
|---|---|---|
| 闸1 量具自检 | `driver.rs` 6 条 + 引擎 6 条 + 集成 3 条测试，含野 kind、未知字段、缺单一源、`${prompt}` 校验、权限门、handler 注入 | ✅ 全过 |
| 闸2 输入完备 | specs 文件/插件目录缺失或空即 error；manifest 必须有 `specs_ref` 或 `declare` 且互斥 | ✅ |
| 闸3 过程审计 | 本证据 + 每插件 README + `SeamHost.call_log()` 逐调用轨迹 + 提交信息写为什么 | ✅ |
| 闸4 输出判据 | `cargo test --workspace` 全绿；8 条相关 Gradle 门禁全绿 | ✅ |
| 闸5 反向验证 | 假 handler 变红/绿可控、删插件 driver 消失、空目录报红 | ✅ |

---

## 5. 验证命令与结果

```bash
cd crates
# 必须用独立 target：~/.cargo/config.toml 把 target-dir 指到全仓共享的
# 由全局 cargo config 指定，并行 worktree 各自构建 tenon-plugins 会互相
# 覆盖 rlib，导致本 crate 间歇性报 `unresolved import tenon_plugins::driver`（陈旧产物，
# 不是代码缺陷）。用独立 target 从零构建一次全绿，才是可复现结论。
CARGO_TARGET_DIR=/tmp/tenon-s10-target cargo test --workspace
#   38 个测试全过（tenon-plugins 23+3、tenon-drivers 6+3、其余 crate 自带用例）

python3 tools/platform-boundary-gate.py --check --root .
#   扫描 341 个生产源码文件 … OK — 基础能力层无 orchestration 越界

LUCIOLA_LOCAL=1 ./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
  :driverSpecDrift :driverSpecSelfTest :pluginManifestDriverRefGate \
  :platformBoundaryGate :platformBoundaryGateSelfTest --continue
#   BUILD SUCCESSFUL in 11s (8 actionable tasks)
```

注意：用共享 target 目录时，若别的 worktree 也从自己的 `crates/plugins` 构建同名 crate，
会把共享 rlib 覆盖成没有 `driver` 模块的版本，于是本 crate 间歇性报
`unresolved import tenon_plugins::driver`。已用独立 `CARGO_TARGET_DIR` 从零构建验证全绿；
这是并行 worktree 的构建缓存问题，不是代码缺陷，也不是本任务要改的仓库配置。

---

## 6. 诚实边界（未验到 / 未做完）

- **没有把 ~20 个 Kotlin 适配类全量迁完**。本任务交付的是插件机制 + 2 个样板插件，
  满足 task-24 的四条 Exit criteria；其余 5 家内置驱动的插件化是后续批量迁移工作，
  不冒充已落地。Kotlin 侧现有 CLI 路径仍未切到新引擎（宿主接线属后续任务）。
- **worker.js 的解析能力是样板级**：只覆盖 exit→state、line→event、登录提示三类行为；
  真实 `model`/`auth` 探针脚本的复杂度尚未逐一复刻。
- **插件签名（.ffp）与热加载复用 S5 的包/装载机制，本任务没有新增自动化测试**；
  这里验证的是 manifest 契约 + 引擎装配 + Seam 行为，不是打包签名的全链路。
- **真机/跨端验证未做**：本次全是宿主进程级测试，没有在手机/桌面上跑插件。
- `codex-cli` 的 manifest 用 `specs_ref`，其真进程运行依赖本机是否安装 codex；
  确定性判据改用 fake handler（见 §3②），不依赖环境。
