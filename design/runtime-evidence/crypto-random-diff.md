# crypto 大规模随机差分测试（未录制输入上 Kotlin 权威 vs Rust 逐字节一致）

> 工作树：`refactor/ra-orch`，基线 `01a2b572`。依据：AGENTS §1 三处同源 / §2.7-3（缺输入=
> 没验到）/ §4（反向验证）/ rust-anything skill「It can only catch what the recording covers」。
> 证据口径：文字入库、截图不入库。本条只加门禁与取证工具，**未改权威切换代码或开关默认值**。

## 0. 结论

固定 62 条 golden 只覆盖**录制过的输入**；打开权威开关（默认 false → 灰度启用）的核心顾虑是
「未录制输入会不会分歧」。本轮把这件事变成可重复运行的门禁：固定 seed `20261122` 生成
**N=800** 条未录制随机输入，Kotlin 生产实现真跑导出权威结论，Rust 成熟库 oracle 重放同一批，
**逐条比对差异 0（800/800 PASS）**；反向注入 4 种全部报红；Kotlin 真跑重录与入库 golden
逐字节一致。随机差分**增加信心，但不等于穷尽**——边界见 §5。

## 1. 真实读数（本轮实跑）

| 项 | 读数 |
|---|---|
| 固定 seed | `20261122`（记在 `crates/crypto-stdlib/cases/random-manifest.json`，生成器版本 1） |
| N | **800** = crypto 600 + validation 200 |
| crypto 按 alg | sha256 150 / hmac_sha256 120 / pbkdf2_hmac_sha256 100 / aes256_gcm_seal 180 / aes256_gcm_open 50 |
| validation 按 alg | is_sha256_hex 100 / tls_pin_parse 100 |
| Kotlin 真跑 | `kotlinc-jvm 2.4.21 (JRE 21.0.8)`，`record-random-golden.sh` 一次编译两个录制器，600 + 200 条取证完成，条数/id 逐条对齐 |
| Rust 重放 | `rustc 1.100.0` / `cargo 1.100.0`；`cargo run -p tenon-crypto-stdlib --bin crypto-parity-oracle / validation-parity-oracle` |
| 差异统计 | crypto 600/600 一致、validation 200/200 一致，**总差异 0**；golden `expected` hex 长度 0–8224（含空明文 open 与 4096B 明文 seal+tag） |
| 复现性 | 同 seed 连跑两次 `--generate`，三份文件逐字节相同；`--self-test` 里再次从 manifest 重算输入与入库字节比对，通过 |
| Kotlin 重录对账 | `--rerecord` 在暂存目录真跑 Kotlin 重录 800 条，与入库 golden **逐字节一致**（没有 drift） |

入库夹具 sha256（`shasum -a 256`）：

```
f1caa3e2c5c8d410facbd1b3ad9928fe463eaf3d20386f712ab0841acd4e0cc1  random-manifest.json
48cd82df1ed71731f9cf9ac1a68a9b8fb22d8060118135a5036152321d7fa0aa  random-inputs.jsonl
8d740e7070782766e872d3e0acfb34429f342dab977b6c686deeb842d815ed83  random-golden.jsonl
a00d2e96815053fc71e08e0bddd8d066a3a0d8cb2bfb78f30fae6d09d817ab04  random-validation-inputs.jsonl
9baa27499a9a23d08d0c0f7decf1744b160f2c1244610fa6519adb8ff9a0f8b5  random-validation-golden.jsonl
```

## 2. 覆盖的输入形态（生成器反向自检钉住，不是「全随机碰运气」）

每条输入带 `shape` 元数据；`--self-test` 要求七种形态**全部出现**，缺一种即红。

- `empty`（空输入）、`allzero`（全 0x00）、`allff`（全 0xff）、`seq256`（0..255 循环，含
  起始偏移）、`unicode`（CJK / emoji / 组合字符 / RTL / 全角，按 UTF-8 字节进 hex）、
  `block-boundary`（SHA-256 的 55/56/63/64/65 字节与 AES-GCM 的 15/16/17/31/32/33 字节）、
  `random`（随机长度 + 随机字节）。
- SHA 长度梯：0/1/2/3/15/16/31/32/55/56/63/64/65/127/128/129/255/256/512/1000。
- HMAC key 长度梯：0/1/16/20/31/32/63/64/65/127/128（跨 64 字节块边界，覆盖长 key 哈希分支）。
- PBKDF2：password 0/1/8/16/32/64、salt 0/1/8/16/32、iterations 1/2/3/7/16/100/1000/2048、
  dk_len 1/16/20/32/64。
- AES-256-GCM seal：key 固定 32B（模式不同）、nonce 12B（全零/全 ff/序列/随机）、
  plaintext 0/1/15/16/17/31/32/33/64/255/256/1000/4096、aad 0/1/15/16/20/31/32/255/1000。
- AES-256-GCM open：50 条各自配一条同批 seal 伴随用例，`sealed_ref` 指向它；
  `RecordRandomGolden` 先算 seal，把 **Kotlin 真跑密文**填进 open 行后录 open 结论——
  Rust 重放的是 Kotlin 自己产出的密文，不是测试里编的常量。
- 薄校验：`is_sha256_hex` 12 种模板（合法 64 位 / 大写 / 63 / 65 / 空 / null / Unicode /
  坏字符 / 前后空格 / 带 `sha256:` 前缀）；`tls_pin_parse` 10 种模板（合法 pin / 大写前缀 /
  大写 hex / 空格 / NULL / 空 / 缺值 / 错长度 / Unicode / sha1 前缀）。

生成器反向验证（`--self-test` 全 OK）：

```
[OK] 固定 seed 复现输入逐字节一致 — OK
[OK] 生成器覆盖边界形态（空/全0/全ff/序列/Unicode/块边界/随机） — OK
[OK] 换 seed 输入字节改变 — seed=20261122 vs 20261123
[OK] 未注入的随机差分应 PASS — exit=0
[OK] 反向注入必红：改一条 Kotlin 期望值 — exit=1（期望 FAIL）
[OK] 反向注入必红：少录一条 golden — exit=1（期望 FAIL）
[OK] 反向注入必红：改一条 Rust 重放输入（sha256.input_hex） — exit=1（期望 FAIL）
[OK] 反向注入必红：改一条 Rust 重放输入（is_sha256_hex.value_hex → 合法 hex） — exit=1（期望 FAIL）
[crypto-random-diff --self-test] PASS：全部注入判红、生成器具边界形态、未注入为 PASS
```

第一次跑自检时「翻转 `value_hex` 最后一个 nibble」那条**没有变红**（翻转后仍是合法 hex，
`isSha256Hex` 判定不变）——这不是量具钝，而是注入没改变判据；已改成「把一条 expected=false
的输入换成合法 64 位小写 hex」，必然翻转判定后重跑，逐条全红。过程如实记录，避免把
「注入无效」误当成「门禁太松」。

## 3. 门禁与缺工具链口径

- `tools/crypto-random-diff.py`：`--generate` / `--check` / `--self-test` / `--rerecord` 四模式；
  `--check` 与反向注入共用同一个 `compare_suite()`，防止量具两套口径；`--require-artifact`
  把 SKIP 升为 FAIL。
- Gradle：`:cryptoRandomDiffGate` + `:cryptoRandomDiffGateSelfTest`（三处同源已同步
  AGENTS §1 / README 质量门禁 / CI，CI 传 `-PcryptoRandomDiff.requireArtifact=true`）。
- 可选 `:cryptoRandomDiffRerecordGate`（Kotlin 真跑重录对账）**不进必跑清单**：它依赖
  `kotlinc`，CI 不保证装了它；需要验证 Kotlin 实现是否漂移时显式跑它。
- 缺工具链实测：`--check --oracle-bin /definitely/not/here` → 退出码 **2 = SKIP** 并打印
  「没验到，这不是通过」；加 `--require-artifact` → 退出码 **1 = FAIL**。没有把缺工具链
  冒充绿。
- Kotlin 录制器刻意**不编译** `ArtifactVerification.kt`：它引用 authority switch 的
  `CryptoShadowSupport`（依赖 Gradle 的 atomicfu），而本批只收录两个纯函数
  `is_sha256Hex` / `TlsPin.parse`，不需要那条依赖。其余薄校验仍在固定 73 条门禁覆盖内。

## 4. 不回退（真跑）

```
python3 tools/crypto-parity-gate.py --check
  [PASS] 62/62 条逐字节一致（Kotlin 真跑 golden vs Rust 成熟库）

cargo test --offline --manifest-path crates/Cargo.toml -p tenon-crypto-stdlib
  test result: ok（全部包 / bin / doc-test 0 failed）

./gradlew ... :cryptoParityGate :qrParityGate :validationParityGate \
              :cryptoRandomDiffGate :cryptoRandomDiffGateSelfTest --continue
  BUILD SUCCESSFUL in 1m 18s — 80 actionable tasks: 45 executed, 35 up-to-date（门禁全集绿）

python3 tools/unused-imports.py --check        → OK：没有未使用的 import
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate → BUILD SUCCESSFUL
```

## 5. 诚实边界

1. **随机差分增加信心，不等于穷尽。** 800 条远小于输入空间；固定 seed 保证可复现，
   也意味着每次跑的是**同一批** 800 条——发现新形态要显式改 `--seed/--count` 重新取证，
   不能把「一直绿」当成「实现永远一致」。
2. **真机未验。** 本条只在 JVM/Kotlin 与 Rust 之间对拍，未在 Android / iOS 设备上跑同一批
   输入；三端逐字节一致仍由既有的 commonMain 单源与平台测试承担。
3. **开开关仍需双跑期。** 权威开关 `nativeDecideEnabled()` 默认仍是 `false`，本条没有改它。
   灰度打开后仍须保留 `CryptoShadowSupport` 的双跑差异台账与 fail-closed 回退，观察一段时间
   再决定是否完全采信——对拍绿只说明这 800 条上无分歧，不等于线上所有输入无分歧。
4. **golden 是冻结的 Kotlin 录制结论。** `:cryptoRandomDiffGate` 只证明「Rust == 录制时的
   Kotlin」；若生产 Kotlin crypto 实现被改动，必须重跑 `:cryptoRandomDiffRerecordGate`，
   人工评审差异后再更新入库 golden，不许为了让门禁变绿直接刷。
5. **薄校验范围有界。** 本批随机只覆盖 `is_sha256_hex` 与 `tls_pin_parse`；
   `tls_pin_of_spki` / `tls_pin_matches` / `artifact_verify` 仍在固定 73 条门禁内。
   PBKDF2 iterations 上限 2048（不是压力测试超大迭代次数）；AES open 的密文来自同批
   Kotlin seal（不是外部历史密文，历史密文路径刻意不走权威开关）。

## 6. 复现命令（仓库根）

```bash
python3 tools/crypto-random-diff.py --generate        # seed 20261122，N=800，固定字节
bash crates/crypto-stdlib/tools/record-random-golden.sh  # Kotlin 真跑重录（需 kotlinc）
python3 tools/crypto-random-diff.py --check           # Rust 重放，差异必须为 0
python3 tools/crypto-random-diff.py --self-test       # 反向注入，必须全红
python3 tools/crypto-random-diff.py --rerecord        # Kotlin 重录 vs 入库 golden 逐字节
```
