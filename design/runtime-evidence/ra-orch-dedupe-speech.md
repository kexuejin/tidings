# rust-anything 迁移 orchestration 第 2 单元：dedupeRepeatedSpeech（2026-11-21）

> 承接上一单元 `sessionTitleFor`（见 `ra-orch-session-title.md`），同一套
> analyze → bridge → record → port.rs → build → diff → gate 流程。本文只记真实读数与边界，
> 不把过程叙述写进产品文档。

## 1. 单元与录制

- 生产源：`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/PatchlessAnswer.kt:80`
  的 `dedupeRepeatedSpeech(raw: String): String`（**原函数本次未改，仍在库里**）。
- 副本仓：`/private/tmp/ra-dedupe-speech`。裸 kotlinc 没有 Gradle 的 kotlinx 依赖，
  按 skill 用最小干净副本仓，只放目标纯函数（副本文件名 `DedupeSpeech.kt` 仅为 bridge 识别）。
- 流程读数：analyze → bridge → record → **223 cases**（含工具自动补的 Regex traps），
  `recorded-from.json` fingerprint `f730d7d18d7ed75b`。

## 2. 修复前的 3 条红（反向验证）

首次 `rust-anything diff` = **220/223**，三条红逐字（引号内为实际码点，表中用转义标出）：

| # | 输入 | Kotlin 期望 | Rust 旧输出 |
|---|---|---|---|
| 1 | `a\u00A0b` | `a\u00A0b` | `a b` |
| 2 | `a\u00A0b\u2009c\u3000d` | `a\u00A0b\u2009c\u3000d` | `a b c d` |
| 3 | `one\r\ntwo\u2028three\u0085four` | `one two\u2028three\u0085four` | `one two three four` |

旧判据 `ch.is_whitespace()` 下这三条必红，换成 ASCII `\s` 判据后同样 223 条全绿 ——
这就是反向验证：三条用例确实钉住了 `collapse_whitespace` 的折叠集合，不是假绿。
**没有删用例、没有放宽 diff 判据、没有改 cases.jsonl。**

## 3. 根因与修法

- Kotlin `Regex("\\s+")` 默认不带 `UNICODE_CHARACTER_CLASS`，在这个 JDK（kotlinc 2.4.21 /
  JDK 21）上 `\s` 只认 ASCII `[ \t\n\r\x0B\f]`。实测：
  `"a\u00A0b".replace(Regex("\\s+"), " ")` = `a\u00A0b`（NBSP 原样），
  `\u2009` / `\u3000` / `\u2028` / `\u0085` 同样原样。
- Rust `char::is_whitespace()` 取 Unicode White_Space（含 NBSP、thin space、全角空格、
  行分隔符、NEL），范围更大，把 Kotlin 本该保留的字符也折成了空格。
- 修法只落一处：`collapse_whitespace` 的判据换成
  `matches!(ch, ' ' | '\t' | '\n' | '\r' | '\u{000B}' | '\u{000C}')`；
  同处注释改成「Java `Pattern` 默认 `\s` 的 ASCII 集合」，说明为什么不能用 `is_whitespace()`。
- 随后 `cargo fmt` → `rust-anything build <绝对路径>` → diff → gate。
  本机上 `rust-anything build .` 会报 `manifest path ./Cargo.toml does not exist`，
  传绝对路径即正常（macOS `/tmp` 软链的路径解析差异，不是 crate 的问题）。

## 4. 修复后真实读数

临时工作副本 `/private/tmp/ra-dedupe-speech/rust/dedupe-speech/`：

```
rust-anything diff  → 223/223 cases match
rust-anything gate  → pass fmt / clippy / cargo test / unsafe (7, each with SAFETY) /
                      lockfile / ported / size (54 lines Rust / 16 Kotlin, 3.4x) /
                      error cases / panics / build (libdedupe_speech.dylib) /
                      api (exports dedupeRepeatedSpeech) / behavior (223/223)
                      Gate passed.
```

落位到 worktree `crates/dedupe-speech/`（排除 `target/`、`.rust-anything/`），
`Cargo.toml` 的 `version` / `edition` 改为 `.workspace = true`，加入 `crates/Cargo.toml` 的
members，`crates/Cargo.lock` 自动补 `dedupe-speech` 条目。新位置重跑：

```
cargo fmt               → ok
rust-anything build     → Built .../crates/dedupe-speech/target/release/libdedupe_speech.dylib
rust-anything diff      → 223/223 cases match
rust-anything gate      → 同样全 pass，Gate passed.
```

> 计数口径说明：`rust-anything 2.1.0` 的 `gate --json` 实发 **12** 个 check，全部
> `"passed": true`；skill 文本与上一单元证据写的「13/13」是把结尾 `Gate passed.` 摘要行
> 也计了一项（差一）。这里贴工具原始输出，不改写数字来对齐旧文档。

## 5. 诚实边界

- **Kotlin 原函数暂保留**：本单元交付的是可判定证据（crate + 223 条录制用例 + 门禁），
  调用侧仍未切到 Rust；crate 目前没有 host 调用者，也没有改 `PatchlessAnswer.kt`。
- **cases.jsonl 是行为真源**：223 条随 crate 入库，任何人可重跑 diff 复现「Rust == Kotlin」。
- **`\s` 差异已消除，`trim` 差异仍在（录制未覆盖）**：Rust `str::trim()` 取 Unicode
  White_Space，Kotlin `String.trim()` 取 `Char.isWhitespace()`。kotlinc 2.4.21 实测两套集合：
  - Kotlin 多裁 `U+001C`–`U+001F`（Rust 保留）；
  - Rust 多裁 `U+0085` NEL（Kotlin 保留）；
  - 其余（`U+0009`–`U+000D`、`U+0020`、`U+00A0`、`U+1680`、`U+2000`–`U+200A`、
    `U+2028`、`U+2029`、`U+202F`、`U+205F`、`U+3000`）两侧一致。
  录制的 223 条里 `\u0085` 只出现在串中间，不触发 trim 分歧；因此 **223/223 不证明**
  首尾含 `U+0085` 或 `U+001C`–`U+001F` 的输入等价。这是录制覆盖的边界，不是判据放宽。
- `rust-anything.json` 的 `root` 保留 `/private/tmp/ra-dedupe-speech`，是录制来源的溯源记录，
  不是构建输入；新位置没有搬入该目录下的 `target/` / `.rust-anything/`，diff/gate 仍全绿。
- 入库合规：crate `.gitignore` 屏蔽 `target/`、`.rust-anything/`、`ruby/*.so`、`ruby/*.bundle`；
  没有提交任何构建产物或临时目录。
