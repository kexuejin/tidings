# session 随机差分证据（未录制输入：Kotlin 纯函数权威 vs Rust oracle）

## 目的与范围

固定 golden（`crates/session/cases/clamp.jsonl`，627 条）只覆盖**录制过的输入**。session 的
权威切换已经做完（一致时采信 Rust verdict）；随机差分是**打开权威开关的安全前提**——验证
未录制输入上 Kotlin 权威与 Rust 端口会不会分歧。本轮把随机差分从 crypto/protocol 扩到
**第三个子系统 session**，并借此验证新沉淀的 skill `dual-impl-parity-gate` 的配方对第三个
子系统可复制。

零生产 Kotlin/Rust 逻辑改动：没有改 `clampUtf8Kotlin` / `canTransitionAgentRun` / session
裁决开关 / Rust `clamp_utf8` 等函数体；只新增录制测试、oracle bin、工具、门禁、固定 seed
数据与本证据。唯一的基础设施改动是 `crates/session/Cargo.toml` 把 `serde_json` 从
dev-dependencies 移到 dependencies（Cargo 不把 dev-dependencies 暴露给 bin target，oracle
解析 jsonl 需要它），`core/build.gradle.kts` 比照 protocol 增加 `tenon.session.random.out`
系统属性转发（录制器输出目录，仓库相对约定，不写死个人路径）。

## 真跑读数（seed / N / 差异）

- **seed = `20261122`，N = `500`**。单一源 manifest：
  `crates/session/cases/session-random-manifest.json`（seed / count / case_format / 分布）；
  `--check` / `--self-test` / `--rerecord` 一律从它读，不硬编码第二份。
- 输入 `crates/session/cases/session-random-inputs.jsonl`：500 行 / 2,687,164 字节，固定 seed
  可逐字节复现（`verify_reproducible()` 每次 `--check` 都重新生成比对）。
- Kotlin 权威：`SessionRandomDiffOracleTest` 真调**迁移前的纯 Kotlin 权威**
  `clampUtf8Kotlin(text, limit)` 与 `AgentRunStates` 的纯谓词，并逐条断言生产入口
  `clampUtf8` / `clampGroupText` / `clampDirectText` / `canTransitionAgentRun` 在灰度开关
  默认关闭下返回的就是该权威值（开关在 `@BeforeTest` 显式清除）。expected 由 Kotlin 导出，
  **不经 Rust**，与 oracle 不同源。导出 golden：`session-random-golden.jsonl`，
  500 行 / 5,164,663 字节。
- Rust oracle：`crates/session/src/bin/session-random-oracle.rs` 调 `tenon-session` 的
  `clamp_utf8` / `clamp_group_text` / `clamp_direct_text` / `can_transition`，重放同一批输入；
  `cargo build --bin session-random-oracle --target-dir /tmp/tenon-session-random-diff-target`
  （**主盘**，不在数据卷 `crates/session` 下建 target，该卷只剩个位数 GiB）。
- **逐条比对：500/500 verdict 一致，差异 0 项。**（`python3 tools/session-random-diff.py --check`
  实跑读数；Gradle `:sessionRandomDiffGate` 同结果。）

Kotlin verdict 分布（真实落盘统计，非预期值）：

| 类型 | 条数 | 说明 |
|---|---|---|
| 字符串 | 407 | clamp 三条路径的结果；其中空串 56 |
| 布尔 | 62 | `true` 9 / `false` 53 |
| null | 31 | `clampUtf8(null, limit)` |

函数分布：`clampUtf8` 314 / `clampGroupText` 62 / `clampDirectText` 62 / `canTransition` 62。

## 覆盖的输入形态（16 种 shape）

每条 case 形如
`{"id","fn","args","shape","category"}`，golden 行尾由 Kotlin 追加 `expected`。覆盖：

- **clampUtf8（314）**：`empty` 32 / `null` 31 / `ascii` 63（含 `\x00\x01\x1f\n\t` 控制字符）/
  `unicode` 63（CJK、emoji 代理对、组合音标、RTL、全角、İstanbul）/
  `boundary` 63（0、1、2、3、4、±1..5、4095/4096、32767/32768、`Int.MIN_VALUE`、
  `Int.MAX_VALUE`，字节数落在省略号预算两侧）/ `long` 62（4050–4200 字节 ASCII 与
  8200+ 个 4 字节 emoji，触发 4096/32768 钳制）。
- **clampGroupText（62）**：`group-empty` 16 / `group-boundary` 16（正文 32764–32770 字节，
  跨 32 KiB 边界）/ `group-unicode` 15 / `group-over` 15（40000+ 字节必截断）。
- **clampDirectText（62）**：`direct-empty` 16 / `direct-boundary` 16（4092–4098 字节，跨
  4096 边界）/ `direct-unicode` 15 / `direct-over` 15（5000+ 字节必截断）。
- **canTransition（62）**：`transition-all` 58 覆盖 `ALL_RUN_STATES` 的**全部 16 个有序状态对**
  （自检断言 16/16），`transition-out` 4 覆盖 `unknown` / `RUNNING` / 空串 / 带空格 / 带换行 /
  中文等域外值。

子形态用 builder 自己的调用序号（`i // len(BUILDERS)`）轮换，避免早期「`i % 8` 固定 builder、
`i % 4` 又恰好同余」导致子形态永远不出现的假覆盖。生成器还钉了**单行 < 200 KB** 的保险：
早期曾把 `Int.MAX_VALUE` 的 limit 误当正文长度，一次生成写出 2 GiB 单行把数据卷写满，
现已从源头禁止。

## 五层门禁对照（skill 配方逐层落地）

| 层 | 本轮落点 | 读数 |
|---|---|---|
| 1 固定 golden | 既有 `crates/session/cases/clamp.jsonl` 627 条，`cargo test ... clamp_recorded_cases_replay -- --nocapture` 实测 `clamp.jsonl: replayed 627 recorded cases` | 627/627 不回退 |
| 2 随机差分 | seed 20261122 / N 500 未录制输入，Kotlin 真跑 expected vs Rust oracle | 500/500，差异 0 |
| 3 单一源常量守卫 | manifest 的 `group_limit`/`direct_limit`/`run_states` 与 Kotlin `Limits.kt`、`AgentStateWords.kt`、Rust `lib.rs` 剥注释后逐项对拍 | `group=32768 direct=4096 states=[cancelled, failed, running, succeeded]` |
| 4 反向自检 | 见下表 8 条注入 + 形态/状态对/seed 验证 | 全部按预期红 |
| 5 缺输入 fail-closed | 缺 oracle → `SKIP`/exit 2 打印「这不是通过」；`--require-artifact` → `FAIL`/exit 1 | 两条实测见下 |

## 反向注入逐条验证（`python3 tools/session-random-diff.py --self-test`）

全部 `[OK]`，退出码 0：

| 注入 | 期望 | 实测 |
|---|---|---|
| 改一条 Kotlin 期望值 | FAIL | exit 1 |
| 少录一条 golden | FAIL | exit 1 |
| 改一条 Rust 重放输入（`args`） | FAIL | exit 1 |
| 改一条状态转移重放输入（from/to 翻转） | FAIL | exit 1 |
| manifest `group_limit` 漂移 | FAIL | 守卫判红 |
| manifest `direct_limit` 漂移 | FAIL | 守卫判红 |
| Rust `TEXT_TCP_LIMIT` 改 2048 | FAIL | 守卫判红 |
| Kotlin 状态词表缺一态 | FAIL | 守卫判红 |
| 固定 seed 复现输入 | 逐字节相同 | OK |
| 换 seed（+1） | 输入字节改变 | OK |
| 关键形态齐全 / 16 状态对 | 缺任一即红 | 16/16 shape、16/16 pair |
| 缺 oracle | SKIP 不是 PASS | exit 2 |

缺 oracle 升级验证（显式指一个不存在的 `--oracle-bin`）：不带 `--require-artifact` → exit 2
并打印 `[SKIP] 没验到：Rust oracle 不可用 —— 这不是通过`；带 `--require-artifact` →
追加 `[FAIL] --require-artifact：缺工具链判红，不放行`，exit 1。self-test 同样从 SKIP 升 FAIL。

`--rerecord`（真跑 Kotlin 重录到暂存目录并与入库 golden 逐字节比）实测：
`[PASS] 500 条 Kotlin 重录与入库 golden 逐字节一致`。

## 不回退证据

- `cargo test --offline --manifest-path crates/session/Cargo.toml --target-dir /tmp/...`：
  5 passed / 0 failed，含 `clamp_recorded_cases_replay`（627 条录制 case 全部重放通过）。
- `TENON_LUCIOLA_NATIVE=<仓库内 native 目录> ./gradlew :core:jvmTest --max-workers=1`：
  **BUILD SUCCESSFUL**（1188 tests，0 failed）——新增录制测试并入常规测试，不改生产结果。
  不带该 env 的首次运行有 11 条红，全部集中在 transport 包，原因是本机没配
  `libluciola_uniffi.dylib`（`UnsatisfiedLinkError` / `NoClassDefFoundError: UniffiLib`），
  与本轮改动无关；配上仓库内的 native 库后全绿。所有 session 测试类（含新增的
  `SessionRandomDiffOracleTest`）在两次运行里都是 0 failures。
- 门禁全集（AGENTS.md §1 清单 + 两条新门）`--continue --max-workers=1`：**BUILD SUCCESSFUL**
  （1m28s），`:sessionRandomDiffGate` / `:sessionRandomDiffGateSelfTest` 均绿；
  `:cryptoRandomDiffGate` / `:protocolRandomDiffGate` 及两条 SelfTest 未回退。
- 门禁三处同源已同步：`AGENTS.md` §1 命令清单 + §2.1 表格（两条新门）、`README.md` 质量门禁段、
  `.github/workflows/ci.yml`（任务名 + `-PsessionRandomDiff.requireArtifact=true`）。
  没有加第四处副本；既有门禁数字一个未改。

## 技能可复制性记录（`dual-impl-parity-gate` 对第三个子系统）

**顺套用的步骤**：

1. 五层门禁的骨架完全照搬：固定 golden → 固定 seed 随机差分 → 单一源常量守卫 → 反向注入 →
   缺输入 SKIP/FAIL。
2. 工具五个模式（`--generate` / `--check` / `--self-test` / `--rerecord` / `--oracle-bin`）与
   `compare()` 共用口径、`--require-artifact` 升级路径，直接沿用 protocol 工具的形状。
3. 「权威真跑导出 expected、生成器只产输入、oracle 只重放」的分离，以及「manifest 单一源 seed/N/
   case 格式」「target 指向系统临时盘」「三处同源不写个人路径」全部照做。
4. 反向注入四项（改期望 / 少录 / 改重放输入 / 缺 oracle SKIP）+ 换 seed + 形态覆盖自检照做。

**需要针对 session 定制的步骤**：

1. **case 格式不同**：session 没有协议信封，case 是 `fn + args`（纯函数签名），不是
   `json + path + limit`。expected 因此是字符串 / 布尔 / null 三种 JSON 值，oracle 输出用
   JSON 字面量编码到 TSV 第二列（clamp 结果可能含 Unicode / 换行 / 控制字符，裸写会破列），
   Python 侧 `json.loads` 还原；protocol 的 verdict 是纯 ASCII 安全串，可直接拼。
2. **oracle 形态不同**：crypto 用仓库 bin、protocol 在 `build/` 下生成独立 Cargo 工程；session
   按任务要求新增**仓库真实 bin** `crates/session/src/bin/session-random-oracle.rs`，因此多了一处
   `Cargo.toml` 依赖段调整（serde_json 从 dev 移到 dependencies）。构建仍用 `--target-dir` 指主盘。
3. **Kotlin 权威不同**：protocol 真调生产 `Codec.decode` / `decodeTcp`；session 的
   `clampUtf8` / `canTransitionAgentRun` 已是「切裁决入口」（一致分支可能采信 Rust），
   直接用它产 golden 会有同源污染风险。改成调迁移前的纯 Kotlin `clampUtf8Kotlin` 与
   `AgentRunStates` 谓词产 expected，**同时**逐条断言生产入口在开关关闭下等于该值——
   既保住不同源，又证明 golden 反映的是生产口径。
4. **常量守卫对象不同**：protocol 对拍帧预算/白名单；session 对拍 `GROUP_TEXT_TCP_LIMIT` /
   `TEXT_TCP_LIMIT` 与 `AgentRunStates` 全集，并反注四种漂移。状态对全覆盖（16 对）是
   session 特有的形态断言。
5. **生成器子形态轮换**要按 builder 自己的序号取模，直接沿用 protocol 的 `i % k` 写法会因
   builder 取模与子形态取模同余而漏形态（自检会抓到，但值得先写对）。

结论：配方对第三个子系统**可复制**，但「权威入口是否已被切裁决污染」「case value 是否需要
JSON 编码」「常量守卫对拍哪一组事实」这三处必须按子系统判断，不能机械照抄。

## 诚实边界

- 随机差分证明的是「在这 500 条录制外输入上一致」，**不是穷尽证明**，也不是真机证明。
- **真机未验**；persist 子系统未扩（仍只在 protocol 证据里标为未覆盖）。
- 全绿**不等于可以切权威**：切权威仍需真实流量双跑（divergences 清零）+ 真机验证，那是人工。
- 已知分歧带：无。所有 500 条都在同一口径下比对，没有「都拒但 reason 不同」或
  「一端收一端丢」的窗口被跳过。
- oracle 构建依赖本机有 `cargo` 且 crate 依赖能离线解析；CI 用 `-PsessionRandomDiff.requireArtifact=true`
  把缺工具链判红，本地默认 SKIP 只表示「没验到」，不是通过。

## 本轮文件

- 新增：`tools/session-random-diff.py`、`tools/session-random-diff-gate.gradle.kts`、
  `crates/session/src/bin/session-random-oracle.rs`、
  `core/src/jvmTest/.../SessionRandomDiffOracleTest.kt`、
  `crates/session/cases/session-random-{manifest.json,inputs.jsonl,golden.jsonl}`、本证据。
- 修改：`crates/session/Cargo.toml`、`core/build.gradle.kts`、`build.gradle.kts`、
  `AGENTS.md`、`README.md`、`.github/workflows/ci.yml`（均只加不改既有判据或数字）。
