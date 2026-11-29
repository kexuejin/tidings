# QR 编码随机差分测试（未录制输入上 Kotlin 生产 QrEncoder vs Rust oracle 逐字节一致）

> 工作树：`refactor/ra-orch`，基线 `af238e4d`。依据：AGENTS §1 三处同源 / §2.7-3（缺输入=
> 没验到）/ §4（反向验证）/ `dual-impl-parity-gate` skill 五层门禁配方。
> 证据口径：文字入库、截图不入库。本条只加取证工具与门禁，**未改生产代码、未动权威开关默认值、
> 未接 bridge、未刷基线、未改既有门禁数字**。这是 IM 核心编解码最后一块未录制输入覆盖
> （crypto 800 / protocol 500 / session 500 / persist 600 / transport 500 之后收尾 QR）。

## 0. 结论

`qr-parity-gate` 的 61 条固定 golden 只覆盖**录制过的输入**。本轮把「未录制 QR 输入会不会
分歧」变成可重复运行的门禁：固定 seed `20261122` 生成 **N=500** 条未录制输入，Kotlin 生产
`QrEncoder.kt` 经既有 `RecordQrGolden.kt` 录制器真跑导出矩阵 hex + version/size/mask，复用
既有 `qr-parity-oracle` 重放同一批，**逐条比对差异 0（500/500 PASS）**；反向注入 20 项全部
报红，Kotlin 真跑重录与入库 golden 逐字节一致。随机差分**增加信心，不等于穷尽**——边界见 §5。

## 1. 真实读数（本轮实跑）

| 项 | 读数 |
|---|---|
| 固定 seed | `20261122`（记在 `crates/crypto-stdlib/cases/qr-random-manifest.json`，生成器版本 1） |
| N | **500**（manifest 单一源；`caseFormat` = `id,text_hex,mask,version,size,chosen_mask,matrix_hex`） |
| 形态计数 | empty 46 / ascii 46 / version-cap 46 / version-over 46 / cjk 46 / emoji 45 / mixed-unicode 45 / binary-utf8 45 / forced-mask 45 / pair-url 45 / long-max 45（11 种全齐） |
| Kotlin 真跑 | `kotlinc-jvm 2.4.21 (JRE 21.0.8)` / `openjdk 21.0.8`；`record-qr-random-golden.sh` 只编译 `QrEncoder.kt` + 既有 `RecordQrGolden.kt`（裸 kotlinc 无 Gradle 依赖），500 条取证完成，id 逐条对齐 |
| Rust 重放 | `cargo 1.100.0`；复用既有 `qr-parity-oracle`（`qrcode` 成熟库 + Kotlin 罚分移植），`CARGO_TARGET_DIR` 指向主盘 `/tmp/tenon-qr-random-target`，不占数据卷 |
| 差异统计 | **500/500 条矩阵 hex 与 version/size/mask 全部一致，差异 0** |
| 版本覆盖 | v1=85 / v2=40 / v3=54 / v4=39 / v5=38 / v6=42 / v7=21 / v8=44 / v9=48 / v10=89（1–10 全覆盖） |
| 掩码覆盖 | 自动 `null`=455；强制 0–7 = 6/6/6/6/6/5/5/5（8 个掩码全覆盖） |
| 复现性 | `verify_reproducible()` 按 manifest seed/N 重算与入库输入逐字节一致；换 seed `20261123` 输入 sha256 必变（见 §3） |
| Kotlin 重录对账 | `--rerecord` 在暂存目录真跑重录 500 条，与入库 golden **逐字节一致**（无 drift） |

入库夹具 sha256（`shasum -a 256`）：

```
3a533be0689c4c591b1678f9663db8864d5287f652aee5dd82da633508cdef49  qr-random-manifest.json
146c78c09d48cb15ba414f456d4866acbb0d5d48da77b4d250ecd1a30ca9a643  qr-random-inputs.jsonl
da767411c26c023f037c0f9a4990ffc0ac844039afe04b252493356074f1262d  qr-random-golden.jsonl
```

## 2. 覆盖的输入形态（生成器反向自检钉住，不是「全随机碰运气」）

每条输入带 `shape` 元数据；`--self-test` 要求 **11 种形态全部出现**，缺一种即红。

- `empty`：空文本（版本 1，矩阵非零）。
- `ascii`：随机长度随机 ASCII（1/2/7/13/14/26/42/60/100/150/213 字节梯）。
- `version-cap`：恰好等于版本 1–10 在等级 M 下的字节容量（14/26/42/62/84/106/122/152/180/213）。
- `version-over`：恰好超上一版容量 1 字节（版本 1–9），验证版本选择落下一版。
- `cjk` / `emoji` / `mixed-unicode`：中文 / emoji / 混合多字节字符，验证按 UTF-8 **字节**而非字符计数。
- `binary-utf8`：合法 UTF-8 字节流（池含 1/2/3/4 字节码点），覆盖数据码字里的非 ASCII 字节。
- `forced-mask`：强制掩码 0–7 各 5–6 条，验证掩码分支与格式信息。
- `pair-url`：真实配对串形态 `relay://<文档保留网段>:<端口>`（可选 `?pin=sha256:<64 hex>`）。
- `long-max`：213 字节（版本 10 在等级 M 下的最大可编码长度）。

纠错**等级**不是本子系统的可变入参：`QrEncoder.encode(text, mask)` 只暴露文本与掩码，等级
固定为 M（Kotlin `EC_LEVEL_M_BITS = 0b00`，Rust `EcLevel::M`）。按 skill 的「单一源常量守卫」
层处理——manifest 记 `ecLevel: "M"` / `versions: [1,10]`，Kotlin/Rust 源码常量对拍，任一处
漂移即红（自检四种注入见 §3），**不伪造一个并不存在的等级入参**。

## 3. 反向验证（`--self-test` 全 OK，真实输出）

```
[OK] 固定 seed 复现输入逐字节一致 — OK
[OK] 换 seed 输入字节改变 — seed=20261122 vs 20261123
[OK] 生成器覆盖 11 种关键形态（空/极长/ASCII/中文/emoji/混合/二进制/版本边界/掩码/配对串） — OK
[OK] Kotlin golden 覆盖版本 1–10 — versions=[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
[OK] Kotlin golden 覆盖强制掩码 0–7 — masks=[0, 1, 2, 3, 4, 5, 6, 7, None]
[OK] 常量守卫未注入时一致 — OK
[OK] 改 Kotlin EC 等级位必红 — OK（判红）
[OK] 改 Rust 纠错等级必红 — OK（判红）
[OK] 改 manifest ecLevel 必红 — OK（判红）
[OK] 改 manifest 版本区间必红 — OK（判红）
[OK] 缺 oracle 必 SKIP — exit=2
[OK] 缺 oracle + --require-artifact 必 FAIL — exit=1
[OK] 未注入的随机差分应 PASS — exit=0
[OK] 反向注入必红：改一条 Kotlin 期望矩阵 — exit=1（期望 FAIL）
[OK] 反向注入必红：改一条 Rust 重放输入（text_hex） — exit=1（期望 FAIL）
[OK] 反向注入必红：改一条强制掩码输入 — exit=1（期望 FAIL）
[OK] 反向注入必红：改 version 元数据必红 — exit=1（期望 FAIL）
[OK] 反向注入必红：改 size 元数据必红 — exit=1（期望 FAIL）
[OK] 反向注入必红：改 chosen_mask 元数据必红 — exit=1（期望 FAIL）
[OK] 反向注入必红：少录一条 golden — exit=1（期望 FAIL）
[qr-random-diff --self-test] PASS：全部注入判红、生成器形态齐全、seed 可复现且换 seed 必变、未注入为 PASS
```

实现细节：注入目标挑的是 `text_hex` 非空的那条（首条是空文本，翻 hex 无意义）；每次注入都
经**同一个 `compare()`** 判定，`--check` 与自检不存在两套口径。换 seed 的 CLI 往返也实跑过：
`--generate --seed 7 --count 60` 的 inputs sha256 与默认 seed 不同，裸 `--generate` 复现后
sha256 回到 `146c78c0…`（裸 generate 恒用规范 seed/N，不被上一次 `--seed` 带偏）。

## 4. 门禁与缺工具链口径

- `tools/qr-random-diff.py`：`--generate` / `--record` / `--check` / `--self-test` / `--rerecord`
  五模式；seed/N/case 格式单一源在 manifest；`--require-artifact` 把 SKIP 升为 FAIL。
- Gradle：`:qrRandomDiffGate` + `:qrRandomDiffGateSelfTest`（`tools/qr-random-diff-gate.gradle.kts`，
  根 `build.gradle.kts` 引入）。三处同源已同步 **AGENTS §1 + §2.1 / README 质量门禁 /
  `.github/workflows/ci.yml`**，CI 传 `-PqrRandomDiff.requireArtifact=true`。
  可选 `:qrRandomDiffRerecordGate` 依赖 `kotlinc`，不进必跑清单。
- 缺工具链实测：`--check --oracle-bin /nonexistent/qr-parity-oracle` → 退出码 **2 = SKIP**
  并打印「没验到，这不是通过」；加 `--require-artifact` → 退出码 **1 = FAIL**。
- Kotlin 录制器复用既有 `crates/crypto-stdlib/tools/RecordQrGolden.kt`；新增的
  `record-qr-random-golden.sh` 只做「编译生产文件 + 喂随机输入 + 校验 id 对齐」，不写任何期望值。

## 5. 不回退（真跑）

```
python3 tools/qr-parity-gate.py --check
  [PASS] 61/61 条矩阵逐字节一致（Kotlin 真跑 golden vs Rust qrcode 成熟库）
  [golden 覆盖] v1=6 / v2=5 / v3=14 / v4=5 / v5=4 / v6=7 / v7=3 / v8=11 / v9=3 / v10=3 / 自动掩码=35 强制掩码=26 / 共 61 条

cargo test --offline --manifest-path crates/Cargo.toml -p tenon-crypto-stdlib
  qr::tests::all_kotlin_qr_golden_match_byte_for_byte ... ok
  qr::tests::qr_over_capacity_is_rejected ... ok
  qr::tests::qr_reverse_injections_are_detected ... ok
  test result: ok. 10 passed; 0 failed

./gradlew :qrRandomDiffGate :qrRandomDiffGateSelfTest --console=plain
  BUILD SUCCESSFUL in 19s — 2 actionable tasks: 2 executed
```

全量门禁清单（AGENTS §1，含原有 5 套随机差分 + 新增 QR）实跑 `--continue`：
`BUILD SUCCESSFUL in 1m 42s — 96 actionable tasks: 61 executed, 35 up-to-date`。

## 6. 诚实边界

1. **随机差分增加信心，不等于穷尽。** 500 条远小于输入空间；固定 seed 意味着每次跑的是
   **同一批** 500 条。发现新形态要显式改 `--seed/--count` 重新取证，不能把「一直绿」当成
   「实现永远一致」。
2. **真机未验。** 本条只在 JVM/Kotlin 与 Rust 之间对拍矩阵，未在 Android / iOS 设备上扫描
   这些二维码；三端一致仍由 commonMain 单源与平台测试承担。
3. **超容量输入不在这批随机重放里。** Kotlin `QrEncoder.encode` 对 >213 字节抛
   `IllegalArgumentException`（绝不截断），Rust `qr_encode` 返回 `Err`，`qr-parity-oracle`
   遇 `Err` 会 panic——因此随机 golden 只收**可编码**输入（最长 213 字节）。超容量 fail-closed
   由 `qr.rs` 的 `qr_over_capacity_is_rejected` 与 `qr-parity-gate` 固定集承担，本条不硬凑。
4. **「二进制字节」限于合法 UTF-8。** Kotlin 的入参是 `String`，任意非法 UTF-8 字节序列
   （如裸 0xFF）无法表示；本条用含 1–4 字节码点的合法 UTF-8 字节流覆盖非 ASCII 数据码字，
   不假称测了任意字节。
5. **纠错等级不是随机维度。** 等级 M 在 Kotlin/Rust 两边都是固定常量，由常量守卫 + 反向注入
   钉住（§3），不是靠随机输入覆盖——如实标注，不伪造等级入参。
6. **golden 是冻结的 Kotlin 录制结论。** `:qrRandomDiffGate` 只证明「Rust == 录制时的 Kotlin」；
   若生产 `QrEncoder.kt` 被改动，必须重跑 `:qrRandomDiffRerecordGate`，人工评审差异后再更新
   入库 golden，不许为了让门禁变绿直接刷。
7. **未切权威、未接 bridge。** 权威开关默认值未动；全绿只说明这 500 条上无分歧，切权威仍需
   真实流量双跑 divergences 清零与真机验证（人工）。

## 7. 复现命令（仓库根）

```bash
python3 tools/qr-random-diff.py --generate        # seed 20261122，N=500，固定字节
bash crates/crypto-stdlib/tools/record-qr-random-golden.sh  # Kotlin 真跑重录（需 kotlinc）
python3 tools/qr-random-diff.py --check           # Rust 重放，差异必须为 0
python3 tools/qr-random-diff.py --self-test       # 20 项反向注入，必须全红
python3 tools/qr-random-diff.py --rerecord        # Kotlin 重录 vs 入库 golden 逐字节
./gradlew :qrRandomDiffGate :qrRandomDiffGateSelfTest --continue
```
