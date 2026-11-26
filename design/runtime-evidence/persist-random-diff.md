# persist 随机差分证据（未录制输入：Kotlin 纯函数权威 vs Rust oracle）

## 目的与范围

固定 golden（`crates/persist/cases/fields.jsonl` 428 / `tag.jsonl` 225 / `wire.jsonl` 357，共
1010 条）只覆盖**录制过的输入**。persist 的裁决切换已经做完（一致时采信 Rust）；随机差分是
**打开权威开关的安全前提**——验证未录制输入上 Kotlin 权威与 Rust 端口会不会分歧。本轮把随机
差分从 crypto/protocol/session 扩到**第四个、也是最后一个判据层子系统 persist**，收尾后四个
子系统（crypto / protocol / session / persist）的随机差分门禁全齐。

严格按已沉淀并三次验证的 skill `dual-impl-parity-gate` 五层配方做：① 固定 golden ② 随机差分
③ 单一源常量守卫 ④ 反向自检 ⑤ 缺输入 fail-closed。只做 `tools/persist-random-diff.py` + oracle
+ 门禁，**零生产逻辑改动**。

零生产 Kotlin/Rust 逻辑改动：没有改 `escapeFieldRaw` / `unescapeFieldRaw` /
`PeerTagRouter.resolveKotlin` / `encodeHeaderKotlin` / Rust `escape_field` / `unescape_field` /
`resolve_tag` / `encode_header` / `decode_header` / 权威开关 / 已修 validator 的函数体；没有碰
bot 化产物 / orchestration。唯一新增的编译入口是测试用 oracle bin
`crates/persist/src/bin/persist-random-oracle.rs`（`serde_json` 本就在 `Cargo.toml` 的
`[dependencies]`，无需移动）。`core/build.gradle.kts` 增加 `tenon.persist.random.out`
系统属性转发（录制器输出目录，仓库相对约定，不写死个人路径）。

## 真跑读数（seed / N / 差异）

- **seed = `20261122`，N = `600`**（在任务要求的 400–600 区间）。单一源 manifest：
  `crates/persist/cases/persist-random-manifest.json`（seed / count / case_format / 分布）；
  `--check` / `--self-test` / `--rerecord` 一律从它读，不硬编码第二份。
- 输入 `crates/persist/cases/persist-random-inputs.jsonl`：600 行 / 210,487 字节，sha256
  `5a32d9c17a917c11626659d39c029e3213ecbd9f228cfa9ccd4aebe9de7697e4`。固定 seed 可逐字节
  复现（`verify_reproducible()` 每次 `--check` 都重新生成比对；`--self-test` 复现与换 seed
  必变两条都实测通过）。
- Kotlin 权威：`PersistRandomDiffOracleTest` 真调**迁移前的纯 Kotlin 权威函数**：
  - `escapeFieldRaw` / `unescapeFieldRaw`（FileStores.kt），并逐条断言生产入口
    `escapeField` / `unescapeField` 在 native 强制缺席（`PersistRustBridge.forceUnavailableForTest()`）
    且裁决开关清除时返回的就是该纯 Kotlin 值；
  - `PeerTagRouter.resolveKotlin`（用 `ChannelTags.isWellFormed` 单一源谓词），并断言生产入口
    `PeerTagRouter.resolve` 逐条相等；online 数组先按 candidates 取齐再喂给纯函数（与 Rust
    `online.get(i).unwrap_or(false)` 同口径，避免 `zip` 截断造成假分歧）；
  - `encodeHeaderKotlin`（i64 输入先截 i32，与录制 357 条 wire 夹具同一口径）；
  - decodeHeader 权威串语义（Kotlin 真算：`ok:u8,u16,u32` / `err:...`，与
    `PersistCutoverTest.decodeHeaderOracle` 录制 wire 夹具的口径一致，见「诚实边界」）。
  expected 由 Kotlin 真跑导出，**不经 Rust**，与 oracle 不同源。导出 golden：
  `crates/persist/cases/persist-random-golden.jsonl`，600 行 / 344,268 字节，sha256
  `548c295a5e4a20f87d2ad5f650c882a5d597ec05f02dfa44f18ff5d87411d282`。
- Rust oracle：`crates/persist/src/bin/persist-random-oracle.rs` 调 `tenon-persist` 的五个纯函数
  重放同一批输入；`cargo build --offline --release --bin persist-random-oracle --target-dir
  /tmp/tenon-persist-random-diff-target`（**主盘临时目录**，不在数据卷 `crates/persist` 下建
  target——该卷只剩 4.3 GiB）。
- **逐条比对：600/600 verdict 一致，差异 0 项。**（`python3 tools/persist-random-diff.py --check`
  实跑读数；Gradle `:persistRandomDiffGate -PpersistRandomDiff.requireArtifact=true` 同结果。）

Kotlin verdict 分布（真实落盘统计，非预期值）：

| 类型 | 条数 | 说明 |
|---|---|---|
| 字符串 | 515 | escape/unescape 结果 + encode 的 hex + decode 的 `ok:` 前缀串 |
| 其中 `ok:` 前缀 | 90 | decode 成功（含 60 条 roundtrip 配对里的 decode 侧） |
| 其中 `err:` 前缀 | 30 | decode 非 7 长度（`IllegalArgumentException: truncated header`） |
| null | 55 | `resolveTag` 域外标签 / 无合法候选 |

函数分布：`escapeField` 120 / `unescapeField` 120 / `resolveTag` 120 / `encodeHeader` 120 /
`decodeHeader` 120。

## 覆盖的输入形态（43 种 shape）

每条 case 形如
`{"id":"pd-0001","fn":"escapeField","args":["..."],"shape":"esc-empty","category":"random"}`，
`pair` 字段只在 roundtrip 配对上出现。生成器把「关键形态齐全」作为自检判据（缺任一即红）：

| 族 | shape（条数） |
|---|---|
| escapeField | empty 11 / plain 11 / backslash 11 / tab 11 / newline 11 / cr 11 / unicode 11 / long 11 / control 11 / double 11 / trailing 10 |
| unescapeField | empty 12 / plain 12 / backslash 12 / t 12 / n 12 / r 12 / unknown 12 / unicode 12 / long 12 / trailing 12 |
| resolveTag | wellformed 11 / model 11 / empty 11 / toolong 11 / badchar 11 / upper 11 / nocand 11 / online-mismatch 11 / online-mixed 11 / tie 11 / unicode 10 |
| encodeHeader | zero 12 / neg 12 / i32-boundary 12 / i64-boundary 12 / rand 12 / roundtrip 60 |
| decodeHeader | valid 15 / short 15 / long 15 / byte-boundary 15 / roundtrip 60 |

要点：
- **转义**：四个转义字符逐个覆盖，还有双反斜杠、末尾孤立反斜杠、控制字符（含 `\x00\x01\x1f`）、
  Unicode、极长（数千字符）与空串。
- **标签**：合法/空/超长/冒号斜杠空格等域外字符/大写/`model:` 前缀/无候选，以及 online 数组
  **比 candidates 短**（缺项当离线）、**比 candidates 长**（多余项忽略）、全离线平局按 nodeId
  字典序钉死；真值由 Kotlin 单一源谓词算，不在 Python 侧写期望。
- **整数与 header**：i32 边界（MAX/MIN）、i64 边界（MAX/MIN）、2^32-1、负数、随机大数；decode
  覆盖 7 字节合法、0–6 短、8–12 长、字节取值边界（0/255/256/-1/-255/65535/i64 极值，验证
  `as u8` 取低 8 位）。
- **roundtrip**：60 对 `hdr-roundtrip` / `dec-roundtrip` 用 `pair` 字段钉在一起；生成器的 decode
  字节由 encode 输入的 7 字节大端布局构造（**只是输入数据**，不是期望值）。`roundtrip_ok()` 用
  **Kotlin golden 的 encode hex**（而非 Python 自己的字节算术）解出字节，校验 Kotlin decode 结论
  必须闭合回 `ok:u8,u16,u32`，且重放字节与之一致——这是独立于逐条权威对拍的 roundtrip 性质校验。
- 生成器钉单行体积上限（200 KB）与 `CARGO_TARGET_DIR` 纪律，防止把 limit 误当正文长度写爆数据卷。

## 反向注入（逐条红，恢复绿）

`--self-test` 与 `--check` 共用同一个 `compare()`，不另设宽松判据。实跑读数：

| 注入 | 结果 |
|---|---|
| 改一条 Kotlin 期望值 | `exit=1`（FAIL，期望红） |
| 少录一条 golden | `exit=1` |
| 改一条 Rust 重放输入（escape raw） | `exit=1` |
| 改一条标签重放输入（resolveTag） | `exit=1` |
| 改一条解码重放输入（decodeHeader 长度） | `exit=1` |
| manifest `tag_limit` 漂移 | 常量守卫红 |
| manifest `model_prefix` 漂移 | 常量守卫红 |
| Rust tag 长度 `32→31` | 常量守卫红 |
| Kotlin `AGENT_CHANNEL_TAG` `32→31` | 常量守卫红 |
| Kotlin 转义字母表缺 `\r` **产出臂** | 常量守卫红 |
| Rust header 宽度 `>>24 → >>16` | 常量守卫红 |
| 固定 seed 复现输入逐字节一致 | `OK` |
| 换 seed 输入字节改变 | `OK`（`20261122` vs `20261123`） |
| 43 种形态齐全 / 60 对 roundtrip 配对齐全 | `OK` |
| 未注入的随机差分 | `exit=0`（PASS） |

**假绿钉子**：转义字母表守卫最初只 `find` 字符常量，删掉 `sb.append("\\r")` 产出臂后仍因守卫
谓词 `it == '\r'` 里的字符而绿——已改成必须匹配 `append/push_str` 的产出臂，注入后必红。这条
是本轮实测抓到并修掉的量具缺口（对应 SKILL.md「源码级守卫要只看活代码、断言要能区分对错」）。

**缺产物 fail-closed**：缺 oracle 时 `--check` 返回 `exit=2` 并打印「这不是通过，尚未证明两侧一致」；
加 `--require-artifact` 返回 `exit=1`（CI 配置）。三条退出码实测：`正常 check=0 / 缺 oracle=2 /
缺 oracle+require-artifact=1`。

**门禁三处同源**：`:persistRandomDiffGate` + `:persistRandomDiffGateSelfTest` 同步写入
`AGENTS.md` §1 清单 + §2.1 表格、`README.md` 质量门禁段、`.github/workflows/ci.yml`，CI 加
`-PpersistRandomDiff.requireArtifact=true`。`CONTRIBUTING.md` 没有第四份清单。`build.gradle.kts`
以 `apply(from = "tools/persist-random-diff-gate.gradle.kts")` 注册；可选
`:persistRandomDiffRerecordGate` 依赖 Gradle/jvmTest，不进必跑清单。

## 可复制性收尾（按 skill 配方）

本轮刻意复刻 session 的做法，验证 `dual-impl-parity-gate` 配方对第四个子系统同样可复制：
`tools/persist-random-diff.py` 的五个模式（`--generate` / `--check` / `--rerecord` / `--self-test`
/ `--oracle-bin` + `--require-artifact`）、manifest 单一源、Kotlin 真跑导出 golden、独立 oracle
bin（target 指系统临时盘）、反向自检共用 `compare()`、门禁三处同源——四层子系统（crypto /
protocol / session / persist）现在是同一套量具的四个实例。AGENTS.md 里 protocol 行原先写的
「persist 未扩（留后续）」已同步改为「四层全齐」，避免文档自相矛盾。

## 五层门禁落点与不回退证据

| 层 | 本轮落点 | 读数 |
|---|---|---|
| 1 固定 golden | 既有 fields 428 / tag 225 / wire 357 夹具，`cargo test --manifest-path crates/persist/Cargo.toml` 三条 replay 测试 | `fields: replayed 428 recorded cases`，5 passed / 0 failed（含 tag 225、wire 357 的 `assert_eq!`） |
| 2 随机差分 | seed 20261122 / N 600 未录制输入，Kotlin 真跑 expected vs Rust oracle | 600/600，差异 0 |
| 3 单一源常量守卫 | manifest 的 tag_limit / model_prefix / escape_alphabet / header_widths 与 Kotlin `Limits.kt`/`CodecChannel.kt`/`FileStores.kt`/`RecoveryBundle.kt`、Rust `lib.rs` 剥注释后逐项对拍 | `tag_limit=32 prefix='model:' escape_arms=4 header_widths=[8,16,32]` |
| 4 反向自检 | 见上表 17 条注入 + 形态/roundtrip/seed 验证 | 全部按预期红，未注入 PASS |
| 5 缺输入 fail-closed | 缺 oracle → `SKIP`/exit 2 打印「这不是通过」；`--require-artifact` → `FAIL`/exit 1 | 三条退出码实测 0 / 2 / 1 |

- **门禁全集**：AGENTS.md §1 的 90 个 task `--continue` 实跑 `BUILD SUCCESSFUL`（55 executed /
  35 up-to-date），含既有 crypto/protocol/session 三套随机差分与新增 persist 两套。
- **cargo test 不回退**：`cargo test --offline --manifest-path crates/persist/Cargo.toml
  --target-dir /tmp/tenon-persist-random-diff-target`：5 passed / 0 failed，5 个测试全在
  （含 FTS 不变量与 Kotlin SQL 源码守卫）。
- **core:jvmTest 不回退**：`TENON_LUCIOLA_NATIVE=desktopApp/resources/common/native ./gradlew
  :core:jvmTest --max-workers=1` `BUILD SUCCESSFUL`，1189 tests / 0 failures；新增
  `PersistRandomDiffOracleTest` 1/1，既有 `PersistCutoverTest` 4/4。不配 native env 时有 10 条
  security 测试因 `UnsatisfiedLinkError` 红（本机缺 luciola dylib，与本次改动无关，配好后全绿）。
- 两条仓库自带 Python 检查 `unused-imports.py --check` / `check-design-palette.py --css-vars`
  均 `exit=0`。

## 诚实边界

- **随机差分不是穷尽证明。** 600 条固定 seed 输入覆盖了关键形态，但不覆盖整个输入空间；
  「600/600 一致」只说明这批未录制输入上没有差异。
- **真机未验。** 本轮是离线双跑（Kotlin jvmTest 真跑 + Rust oracle 重放），没有在手机/桌面上做
  真机验证；persist 的 FTS 不变量与落库行为另有 1010 条固定 golden 与真机证据覆盖，但那不属于
  本随机差分门禁。
- **切权威仍需双跑期。** 全绿不等于可以打开权威开关——真正切换还要真实流量双跑、divergences
  清零，加真机验证，那是人工步骤。本门禁只提供「打开前的安全前提」。
- **decode 的权威口径**：`decode_header` 这个 wire 原语没有独立的 Kotlin 生产入口（返回串只用于
  对拍）。本轮用的是 `PersistCutoverTest.decodeHeaderOracle` 同一份 Kotlin 串语义——它正是录制
  357 条 wire 夹具时使用的权威口径，属于不同源真算，不是手写期望；若将来给它补独立生产
  入口，录制测试应改为调该入口并同步重建 golden。
- encodeHeader 的 i64 输入按录制夹具口径先截 i32（与 Kotlin `Int` 参数对齐）；超出该范围的
  任意精度整数不在本门禁覆盖内。
- roundtrip 配对的 decode 字节由生成器的布局算术构造（输入数据），期望仍全部来自 Kotlin 权威
  真跑；这里不存在「生成器自产期望」的同源假绿。
