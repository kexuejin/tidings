# 插件 manifest schema 统一：消除「门禁绿、注册红」假绿

> bot 化（agent 是 IM 里的 bot、大脑归插件）的**第一步**。本步只做 manifest schema
> 一致性 + 反向守卫；没有动编排大脑、协议/Rust 迁移、QuickJS crates/plugins，
> 也**还没有真正的 LLM 插件**（见末尾「诚实边界」）。

工作树：`refactor/ra-orch`，HEAD `c97c9c79`。

## 1. 裁决：保留 `provider.driver`，对齐 Kotlin 运行时（不删）

**事实依据（以代码/文档为准，不靠倾向）：**

1. `docs/plans/2026-11-20-agent-plugin-form-spec.md`（在同源 `refactor/im-agent-decouple`
   工作树中）§5 明确裁决：「`provider.driver` 是引用，`driver-specs.json` 仍是驱动行为的
   唯一真源」；§6 把 `provider.driver ∈ driver-specs keys` 列为**新增注册校验**，
   错误码 `unknown-driver`；§2.1 明确要求「`PluginRegistration.KNOWN_TOP_LEVEL_KEYS`
   与 `PluginManifest` 字段集必须同步改」。
2. 本仓构建期门禁 `pluginManifestDriverRefGate`（`tools/plugin-manifest-gate.py`）已经
   把 `provider.driver` 当成正式字段在校验（引用必须落在真源 key 集、禁止在 manifest
   里夹带 argv/env/sandbox/probe 等第二份定义），它的自检 `pluginManifestSelfTest`
   逐条反向注入都要求报红。删掉 Kotlin 侧字段等于把这条门禁认可的东西在运行时拒收 ——
   正是要消灭的假绿本身，且直接违背 §5 的裁决。
3. 对齐的代价很低且**不产生第二份真相**：`agent-contract` 已有
   `CliDriverSpecs.keys`，它在运行期由 `DriverSpecRuntime` 读 `driver-specs.json` 派生；
   Python 门禁也读同一份 JSON 的 `drivers[].key`。Kotlin 校验直接引用这个投影即可，
   两边共用单一源。

**裁决：** Kotlin `PluginManifest` 增加 `provider: PluginProviderDef? = null`
（`driver/model/sandbox` 三个 nullable 字段，形状对齐 form spec §2 与 Python 门禁的
`PROVIDER_KEYS`），`KNOWN_TOP_LEVEL_KEYS` 同步加 `"provider"`，`PluginRegistration.validate`
增加两条 fail-closed 校验：`provider` 一旦出现，`driver` 必填非空（否则 `missing-driver`），
且必须落在 `CliDriverSpecs.keys`（否则 `unknown-driver`）。整个 `provider` 可省，
旧清单行为零变更。

**没有做的事：** 没有把 driver 的 argv/env/probe/sandbox 取值域搬进 Kotlin —— 它们仍只在
`driver-specs.json` 定义一次；`model`/`sandbox` 的值域也归 `drivers[driver]` 所有，
清单侧只保留「引用 + 可选覆盖」，不另立取值域。

## 2. 假绿复现（改之前的真实读数）

Python 构建期门禁在原始树上就是绿的：

```
$ python3 tools/plugin-manifest-gate.py --check --root .
扫描 2 份 manifest（1 份声明 provider），driver key 集：codex, claude, agy, opencode, dsh, codebuddy, zcode
OK — 所有 provider.driver 都是 driver-specs.json 的引用，manifest 无第二份驱动定义
exit=0
```

先写反向守卫测试（不改生产代码），`:agentNode:test` 真实变红：

```
PluginManifestFixtureGuardTest > gateApprovedValidFixturesAreAcceptedByKotlinRegistration FAILED
  被拒：unknown-field: manifest has unsupported keys: provider;
  this host version would silently ignore them — remove them or upgrade the host
5 tests completed, 4 failed
```

即同一份 `valid-bot/manifest.json`：Python 门禁放行，Kotlin 运行时拒收 —— 假绿确认。

## 3. 反向守卫（`PluginManifestFixtureGuardTest`）

新测试直接读**门禁扫描路径下的真实文件**，不是内存里手搓的等价对象：

- `tools/fixtures/plugin-manifest-gate/` 下所有 `valid-<name>/manifest.json` → 断言
  `PluginRegistration.parse` 得 `Accepted`；并断言其中至少一份带 `provider`，
  防止「全是旧清单」让 driver 路径假绿。
- `examples/plugins/**/manifest.json`（echo-team-plugin，无 `provider`）→ 断言
  `Accepted`，钉住向后兼容。
- 野 driver key → `unknown-driver`（且错误信息逐条列出真源 key）；
  `provider` 缺 `driver` → `missing-driver`。
- 源码守卫（剥注释后）断言 `PluginManifest.kt` 引用 `CliDriverSpecs.keys`，且不含
  硬编码 `setOf("codex"...)`，防止有人把单一源换成第二份字面量。
- 两个扫描根都断言非空集合：0 份夹具直接判红（AGENTS §2.7-3 的「缺输入 = 没验到」）。

**改完后的读数：**

```
PluginManifestFixtureGuardTest：5 tests completed, 0 failures
```

## 4. 反向验证（两次注入，都先红后恢复绿）

### 注入 A：Kotlin 侧撤销对 provider 的认可

把 `KNOWN_TOP_LEVEL_KEYS` 里的 `"provider"` 临时删掉（即回到原始假绿状态），
fixture 与 Python 门禁都不动：

```
Python 门禁：OK（保持绿）—— 这正是假绿的形状
PluginManifestFixtureGuardTest：5 tests completed, 3 failed
  RED gateApprovedValidFixturesAreAcceptedByKotlinRegistration
      → valid-bot 被拒 unknown-field: manifest has unsupported keys: provider
  RED providerDriverOutsideDriverSpecsIsRejectedAtRegistration
      → expected:<unknown-[driver]> but was:<unknown-[field]>
  RED providerDeclaredWithoutDriverIsRejectedAtRegistration
      → expected:<[missing-driver]> but was:<unknown-[field]>
```

恢复后 5/5 绿。

### 注入 B：给 fixture 加 Python 认可、Kotlin 不认的字段

在 `valid-bot/manifest.json` 临时加 `"events": ["message.at_bot"]`
（`events` 在 Python 门禁的 `KNOWN_MANIFEST_KEYS` 里，构建期**照常放行**）：

```
Python 门禁：OK（保持绿）
PluginManifestFixtureGuardTest：failures=1
  RED gateApprovedValidFixturesAreAcceptedByKotlinRegistration
      → valid-bot 被拒 unknown-field: manifest has unsupported keys: events
```

恢复 fixture 后 5/5 绿。这次注入同时证明守卫能抓住**尚未收口的那 4 个键**的漂移
（Python 允许 `events`/`slots`/`catalogs`/`permissions`，Kotlin 目前不认），
而不是只对 `provider` 这一个字段写死。

## 5. 兼容性

- 旧清单 `examples/plugins/echo-team-plugin/manifest.json`（无 `provider`）在原实现与本
  实现下都能 `Accepted`；守卫里有专门用例钉住。
- `provider` 是 nullable + 默认值，`PluginManifest` 的序列化形状对旧调用方零破坏；
  旧清单即使从磁盘读进来也照常注册。
- 一旦声明 `provider` 却写了野 driver，旧实现会在更前面的 `unknown-field` 拒掉，
  新实现给出 form spec §6 规定的 `unknown-driver`，错误码更准确，拒绝行为不变（fail-closed）。

## 6. 验证读数汇总

| 项 | 结果 |
|---|---|
| `python3 tools/plugin-manifest-gate.py --check --root .` | OK，扫 2 份 manifest（1 份带 provider），driver key 集 7 家 |
| `python3 tools/plugin-manifest-gate.py --self-test` | 11/11 条反向注入逐条报红，OK |
| `python3 tools/driver-spec-project.py --self-test` | 量具自检全过（含反向注入） |
| `python3 tools/unused-imports.py --check` | OK |
| `PluginManifestFixtureGuardTest` | 5/5 绿；两次反向注入都先红后恢复绿 |
| `:agentNode:test` 全集（把 `~/.local/bin` 从 PATH 摘掉后） | `BUILD SUCCESSFUL in 2m 7s`；XML 汇总 `tests=788 failures=0 skipped=1` |
| 门禁全集（AGENTS §1 清单，除 `:jlinkModulesGate`） | `BUILD SUCCESSFUL in 1m 26s`；38 tasks executed / 38 green，含 `pluginManifestDriverRefGate` + `pluginManifestSelfTest` + 各对拍门自检 |
| `cargo test --manifest-path crates/Cargo.toml` | `passed=165 failed=0`（`CARGO_TARGET_DIR=/tmp/tenon-cargo-target-ra-orch CARGO_INCREMENTAL=0`；未改任何 Rust 文件） |

**未跑的门禁：** `:jlinkModulesGate` 依赖 `:desktopApp:createDistributable`，本机缺
luciola native dylib（见 `2026-11-20-s8-driver-data-and-gates.md` §读数），在磁盘只剩
900Mi 的运行环境里重跑打包没有信息量且可能再次耗尽卷；本步没碰桌面打包/JDK 模块，
如实记为「未验到」，不冒充通过。

**cargo 环境记录：** 首次按任务提示用 `CARGO_TARGET_DIR=build/cargo-target` 跑
`cargo test` 时，卷从 ~868Mi 可用降到 100Mi，编译因 `No space left on device` 失败
（与本改动无关，未改 Rust）。随后删除了这次生成的可丢弃 cargo target 缓存
（已核对绝对路径、确认无符号链接、无 cargo 进程占用），卷恢复到 942Mi；改用 /tmp 卷
（51Gi 可用）作 target 后 cargo test 全绿。仓库里没有留下任何该 target 路径的引用。

**环境相关失败（与本改动无关，已定位根因）：** 本机 `PATH` 上有 `agy`
（`/Users/someone/.local/bin/agy`），既有测试
`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`
假设「没装 agy ⇒ start 失败 ⇒ UNKNOWN」，实测拿到 `AUTHENTICATED`，全集跑出
`788 tests completed, 1 failed, 1 skipped`。把 `~/.local/bin` 从 PATH 摘掉后单跑该用例
**BUILD SUCCESSFUL**，证明是机器状态依赖，不是本改动的回归。这个用例本身按 AGENTS
§2.7-6 属于环境依赖测试，本次不改它（不在本步范围内）。

## 7. 诚实边界

- 这只是 bot 化的**第一步**：把 schema 口径统一，并给「构建期认可 ⇔ 运行期接受」
  装一条可反向验证的守卫。**没有实现任何真实 LLM 插件**，也没有把插件接到真实驱动
  进程；`valid-bot` 仍是门禁自持的样例。
- Python 门禁的顶层允许键仍比 Kotlin 多 4 个（`events`/`slots`/`catalogs`/`permissions`）。
  本步没有把它们搬进 Kotlin —— 那需要各自的取值域单一源（`PluginEvents`/`PluginSlots`/
  `CardKinds`…）与相应校验，属于下一个增量。当前守卫会在**任何 fixture 用到这些键时**
  立刻变红（注入 B 已验证），不会静默假绿；现有批次里没有这样的清单。
- `provider.model` / `provider.sandbox` 目前只做形状解析（nullable String），不校验取值
  域 —— 值域归 `driver-specs.json` 的 `drivers[driver]`，在清单侧另写一份就是第 7 种
  「取值域多份定义」缺陷。
- 没有改 orchestration 大脑、协议/Rust 迁移或 QuickJS crates/plugins；本步的写入范围
  仅限 `agentNode` 的插件清单解析/校验、新增反向守卫测试、本证据文件。
