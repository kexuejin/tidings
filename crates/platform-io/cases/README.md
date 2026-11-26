# 本机 Kotlin 对拍夹具 —— 手动工具，**不是门禁**

`kotlin-parity.json` 是 2026-11-20 在某台开发机上用 `jshell` 抓下的 Kotlin
`DesktopPlatformKt` 枚举结果（仓库只提交 sha256-12 短指纹，原始地址留在那台机器）。

## 为什么它不能当 cargo test 用例

`detector_matches_kotlin_capture_on_this_machine` 把那台机器的网卡指纹写成了
`cargo test` 的期望值：换一台机器（尤其是 CI runner）必然红，**同一台机器换了网络也会红**
（2026-11-21 在本机实跑：`v6_count` 期望 8、实测 3，当场就红了）。它验证的是
「这台机器还是不是当初那台机器」，不是产品行为，因此已从默认门禁中移除：

- 用例实现体在本目录的 `kotlin_parity_manual.rs`，以 `#[path]` 挂入测试构建，
  但标了 `#[ignore]`，普通 `cargo test -p tenon-platform-io` **不会运行**；
- 门禁侧的替代品在 `src/lib.rs` 的 `synthetic_algorithm_tests`：用合成的网卡地址
  与网卡对象验证 IPv4 在前 / IPv6 在后、同输入稳定、广播推导过滤与去重、
  `all.len() == v4.len() + v6.len()` 等跨平台恒真的算法不变量，
  **不读本机网卡、不读本夹具**，换任何机器结论一致。

夹具本身**保留未删**，供需要时手动复核本机与 Kotlin 的对拍结果。

## 手动运行（仅在需要复核的本机上）

```bash
cd crates && cargo test -p tenon-platform-io \
  detector_matches_kotlin_capture_on_this_machine -- --ignored --nocapture
```

或从任意目录直接跑 `crates/platform-io/cases/run-kotlin-parity.sh`。
默认 `cargo test` 无需任何 `--skip`：这一条是 `ignored`，不是被跳过的功能测试。

## 红了怎么办

红 = 本机网卡状态与 2026-11-20 抓夹具时不同，或 Kotlin 侧枚举规则变了。
先人工比对两边枚举是否真有差异；确认是「机器换了」而非「算法错了」时，
在本机按 `kotlin-parity.json` 的字段名刷新指纹并写清抓取日期与口径。
**不要为了让门禁变绿而改夹具** —— 它不是门禁。
