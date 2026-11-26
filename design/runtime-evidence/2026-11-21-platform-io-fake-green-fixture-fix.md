# 2026-11-21 修复 platform-io「假绿量具」：把本机网卡指纹从 cargo test 门禁里摘掉

任务板 task-58 · 分支 `refactor/fix-platformio-fixture`（基于 5976837f）· 只改 `crates/platform-io/`。

## 1. 根因

`crates/platform-io/src/lib.rs::detector_matches_kotlin_capture_on_this_machine` 把某台开发机
2026-11-20 用 jshell 抓的 Kotlin 枚举结果（`cases/kotlin-parity.json`，`source` 字段自己写着
"captured via jshell on this machine, 2026-11-20"）固化成了 `cargo test` 的期望值：

- 断言 `v4_count` / `v6_count` / `all_count` / `broadcast_count` 四个计数；
- 断言 `v4_fp` / `v6_fp` / `broadcast_fp` 三组 sha256-12 网卡指纹集合。

它验证的命题是「**这台机器还是当初那台机器**」，不是任何产品行为。换机器（尤其 CI runner）
必然红；而且同一台机器网络状态一变也会红——**在本机改前的基线跑就当场红了**：

```
test kotlin_parity_tests::detector_matches_kotlin_capture_on_this_machine ... FAILED
assertion `left == right` failed
  left: 3
 right: 8                      # v6_count：夹具期望 8，本机实测 3
test result: FAILED. 2 passed; 1 failed; 0 ignored; ...
```

s8-builder 此前只能在 CI 给 `cargo test` 加 `--skip` 权宜，等于把这条「门禁」整体放行。

## 2. 修法（行为不变，只把可测性抽出来）

1. **纯函数抽取（算法语义逐字不变）**：`local_candidates()` 里的分段排序抽成
   `order_candidates(raw, excluded)`；`subnet_broadcasts()` 里的广播筛选抽成
   `derive_broadcasts(interfaces)`。两个生产函数仍调用这两个助手，过滤/反转/去重/
   回退逻辑一字未改——只是把「读真实网卡」留在调用方。顺带删掉两处编译期就报 unused 的
   `use network_interface::NetworkInterfaceConfig;`（`NetworkDetector::get_interfaces()` 是固有方法）。
2. **新增合成输入用例** `synthetic_algorithm_tests`（3 条），全部构造地址与网卡对象，
   不读本机网卡、不读夹具：
   - 分段与确定性：v4 保序在前、v6 反转在后；同输入两次调用完全一致；
     `all.len() == v4.len() + v6.len()`；按分隔符分段断言两侧集合。
   - 排除语义：被排除地址不出现在结果里，计数、分段关系仍成立；空输入产出空结果。
   - 广播推导：正常口与虚拟口保留；回环口、`255.255.255.255`、broadcast==自身 IP 的
     点对点口、`198.18.0.0/15` TUN 基准段全部过滤；IPv6 口不产出 IPv4 广播；去重保序；
     全坏输入产出空集（供调用方回退上游口径）。
   不变量强度与旧夹具用例相当（精确期望向量 + 计数 + 分段 + 集合关系），只是不再绑机器。
3. **真实对拍移出门禁、夹具保留**：用例实现体移到 `crates/platform-io/cases/kotlin_parity_manual.rs`，
   由 `src/lib.rs` 以 `#[cfg(test)] #[path = "../cases/kotlin_parity_manual.rs"]` 挂入，
   但标 `#[ignore = "本机网卡对拍工具，不是门禁；见 cases/README.md"]`。
   夹具 `cases/kotlin-parity.json` **未删未改**。新增 `cases/README.md`（写明它不是门禁、
   红了的判据、刷新方式）与 `cases/run-kotlin-parity.sh`（手动运行脚本）。
   手动对拍命令：`cd crates && cargo test -p tenon-platform-io detector_matches_kotlin_capture_on_this_machine -- --ignored --nocapture`（`--ignored` 是 libtest 参数，必须放在 `--` 之后；不带 `--exact`，用子串匹配模块限定名）。
   已实跑确认工具仍可用：`bash crates/platform-io/cases/run-kotlin-parity.sh` → `running 1 test`、
   `left: 3 / right: 8`、`test result: FAILED. 0 passed; 1 failed`，退出码 101 —— 夹具确实还能手动跑，
   红是因为本机网卡状态已变（与基线读数一致），不是因为工具被删或编译坏。

## 3. 最终读数（无 `--skip`，不依赖本机网卡指纹）

```
$ cd crates && cargo test -p tenon-platform-io
   Compiling tenon-platform-io v0.1.0
    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.77s
running 6 tests
test kotlin_parity_manual::detector_matches_kotlin_capture_on_this_machine ... ignored, 本机网卡对拍工具，不是门禁；见 cases/README.md
test synthetic_algorithm_tests::order_candidates_segments_ipv4_first_ipv6_second_and_is_stable ... ok
test synthetic_algorithm_tests::order_candidates_drops_excluded_and_keeps_partition_on_empty_input ... ok
test synthetic_algorithm_tests::derive_broadcasts_filters_bad_shapes_and_dedups ... ok
test tests::monitor_detects_change_from_injected_snapshots ... ok
test tests::real_detector_returns_stable_snapshot_shape ... ok

test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s
```

`ignored` 的是手动对拍工具，不是被 `--skip` 跳过的功能测试；默认跑出的 5 条全部与机器无关。
编译无 warning。

## 4. 反向验证（注入坏行为 → 必须红；恢复 → 绿）

备份修复后的 `lib.rs`（sha256 `31adf1d0c1073244e34e4e7c1d57284f6ee622c6dbdd83704903fa185f60eb41`），
逐次注入后用 `cargo test -p tenon-platform-io synthetic_algorithm_tests` 实跑，
每次跑完从备份恢复并核对 sha256 一致。

| # | 注入的坏行为 | 实测读数 | 变红的用例 |
|---|---|---|---|
| 1 | 反过来分段：`v6.extend(v4); v6`（IPv6 在前） | `left: ["fe80::1%en0", "2001:db8::1", "192.168.1.10", "10.0.0.5", "172.16.0.9"]` / `right: ["192.168.1.10", "10.0.0.5", "172.16.0.9", "fe80::1%en0", "2001:db8::1"]`；`test result: FAILED. 1 passed; 2 failed` | 分段稳定性 + 排除/分段两条 |
| 2 | 去掉广播的 `198.18.` 过滤 | `left: ["192.168.1.255", "10.10.10.255", "198.18.0.255"]` / `right: ["192.168.1.255", "10.10.10.255"]`；`2 passed; 1 failed` | 广播推导 |
| 3 | 去掉 `if excluded.contains(&a) { continue; }` | `assertion failed: !out.contains(&"10.0.0.5".to_string())`；`2 passed; 1 failed` | 排除语义 |
| 4 | 去掉 `v6.reverse()` | `left: [..., "2001:db8::1", "fe80::1%en0"]` / `right: [..., "fe80::1%en0", "2001:db8::1"]`；`2 passed; 1 failed` | 分段稳定性（钉住旧夹具 `v6_ordered_fp` 的行为） |

四次注入全部变红，且红的正是对应不变量那条用例——没有一条是「改了算法却照样绿」。
恢复备份后重跑：`ok. 5 passed; 0 failed; 1 ignored`（见 §3），sha256 与备份一致。

## 5. `envDependentTestGate` 是否覆盖 Rust：**不覆盖**（门禁缺口，如实记录，未擅自扩大）

实测与源码核对：

- `tools/env-test-scan.py:182`：`if not f.endswith(".kt"): continue` —— **只扫 `.kt`**；
  `is_test_file()` 还进一步要求文件名 `Test.kt` / `Tests.kt` 且路径含 `/src/`。
- 对 `tools/env-test-scan.py` 全文 grep `.rs|rust|cargo` → 无任何命中；
  `tools/env-test-allowlist.txt` 也没有 Rust 路径条目。
- `python3 tools/env-test-scan.py` → `扫描 848 个测试文件；A/B 类（会让测试说谎）0 个。`
  （`--json` 的 `total` = 848，全是 Kotlin 测试文件。）
- `tools/env-dependent-test-gate.gradle.kts` 只是包装这个脚本，没有额外扫描 Rust。

**结论**：`envDependentTestGate` 对 `crates/**/*.rs` 完全没有覆盖。这正是
`detector_matches_kotlin_capture_on_this_machine` 能长期以「门禁用例」身份存在的原因——
它是 Rust 用例里读 `NetworkSnapshot::capture()` 并以机器指纹为期望值，而门禁的 A 类规则
（断言附近出现 `NetworkInterface` / `getNetworkInterfaces` 等）从未扫到它。

按任务要求与 lead 裁决，**本次不扩大该门禁范围**：没有改 `env-test-scan.py` 的扫描根、
没有给 allowlist 加 Rust 条目、没有动 CI。缺口在此登记，是否补 Rust 覆盖由 lead 决定。
本次修法用「合成输入 + 纯函数」把这条 Rust 用例的机器依赖从根上消掉，因此即使门禁不扫 Rust，
默认 `cargo test` 的结论也不再随机器变化。
