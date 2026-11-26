# clampGroupTitle：Rust 唯一实现 + Kotlin 薄桥（真跑证据）

## 结论

`NodeOutbound.clampGroupTitle`（两个调用点 `agentSessionTitle`，原 `NodeOutbound.kt:79`）的裁字算法
已从 Kotlin 删除，唯一实现在 `tenon_session::clamp_group_title`。Kotlin 生产函数只剩一行转发
`SessionGroupTitleSupport.decideTitle(raw)`；JVM 经 JNI、iOS 经 cinterop 真调同一份 Rust，
native 缺席一律 fail-fast，没有 Kotlin fallback。

## 1. 语义核对：为什么不复用 `clamp_utf8`（关键陷阱）

session crate 已有的 `clamp_utf8`（`crates/session/src/lib.rs`）**不是**同一个规则：

| | `clampUtf8` / `clampGroupText` | `clampGroupTitle`（本次） |
|---|---|---|
| 超限处理 | 保留前缀 + 追加省略号 `…` | **只截断，不加任何省略号** |
| 预算 | `limit - 3`（给省略号留位） | 就是 `limit`（`Limits.GROUP_NAME = 32`） |
| 空结果 | 返回带省略号的字符串 / 默认串 | 空 → `null` |

`group-title-parity.py` 的 `semantic_guard` 把「`clamp_group_title` 函数体内出现 `clamp_utf8(` /
`…` / `wrapping_sub`」判红；反向注入「假复用 clamp_utf8（省略号语义）」实测 FAIL（红）。
所以这是**独立实现 + 独立对拍**，不是把上游函数换皮。

Kotlin 原文语义（用 kotlinc 2.4.21 真跑核对）：

```
t = raw?.trim().orEmpty()
t 空 → null
utf8ByteLength(t) <= 32 → 原样返回 t
否则反复 dropLast(1) 直到 <= 32 字节
结果空 → null
```

Rust 实现：`text?.trim().to_owned()` → 空返回 `None` → `t.len() as i64 <= limit` 原样返回
（`String::len()` 就是 UTF-8 字节数）→ 否则 `pop()` 逐字符退到 <= limit → 空返回 `None`。

## 2. rust-anything 迁移验证（最小干净副本仓）

```
analyze  rust-anything analyze . --lang kotlin --json   → unit readiness 96
record   rust-anything record ... --count 150 --inputs gtitle-inputs-clean.jsonl
         → "Recorded 181 cases (0 threw)"；含 20 条自定义边界
diff     rust-anything diff ...   → "181/181 cases match"
gate     rust-anything gate ...   → 13/13 pass（fmt/clippy/cargo test/unsafe/lockfile/
                                   ported/size/errors/panics/build/api/behavior）
```

副本仓在 `/private/tmp/gtitle-probe2`，cargo target 在 `/private/tmp/tenon-rust-target`（源码盘仅剩
2.5 GiB，不在仓内建 target）。仓库内 golden 为
`crates/session/cases/group-title.jsonl`（180 条：150 工具生成 + 20 自定义，另剔除 1 条工具生成的
零参伪 case），与 `group-title-manifest.json` 的 `caseCount` 同源。

自定义边界覆盖：`null`／空／纯空格／Unicode 空白（NBSP U+00A0、EM SPACE U+2003）／ASCII
31/32/33 字节／CJK 30/33 字节与超长／emoji 2/8/9 个／emoji 前缀 + 尾随 ASCII／trim 后 emoji／
组合字符（e + U+0301）／ZWJ emoji 序列／混合 CJK+emoji+ASCII／零宽空格（**不**被 trim）。

## 3. 对拍门禁（`:groupTitleParityGate`）

```
python3 tools/group-title-parity.py --check
  → PASS 180/180 条 Kotlin 录制 golden 与 Rust oracle 逐条一致（String? 无 carrier）
python3 tools/group-title-parity.py --self-test
  → 正向 1 绿 + 反向 12 红 + 缺库 SKIP
```

12 条反向注入逐条实测 FAIL（红）：翻转 golden 期望／少录一条／manifest 常量漂移／Rust 常量漂移／
把 Kotlin 算法写回生产／薄桥退回 Kotlin 内联／Support 重新引入 fallback／JVM hook 绕开 JNI／
iOS hook 绕开 cinterop／删除 JNI native 导出／删除 C ABI native 导出／假复用 clamp_utf8。
缺 oracle 判 SKIP 并打印「这不是通过」，`--require-artifact` 可升 FAIL。

门禁登记三处同源：`AGENTS.md` §1 清单 + §2.1 表格、`README.md` 质量门禁清单、
`.github/workflows/ci.yml`。

## 4. 双端真调（本机读数）

- **JVM**（`-Dtenon.rust.lib=<libtenon_jni.dylib>`）：
  `[GROUPTITLE-BRIDGE-NATIVE] 180/180 逐条一致`、
  `[GROUPTITLE-BRIDGE-PRODUCTION] 180/180 经生产薄桥一致`；
  `GroupTitleBridgeTest` 5/5、`GroupTextSessionTitleTest` 6/6 通过；
  缺库 / hook 缺席两种 fail-fast 用例绿。
- **iOS sim**：`:rust-interop:iosSimulatorArm64Test`
  `[IOS-GROUPTITLE-GOLDEN] 180/180 经 cinterop 真调一致`；
  `:core:iosSimulatorArm64Test` 生产薄桥边界子集 16/16（nativeCalls=16, nativeErrors=0），
  强制 native 缺席时 fail-fast 绿。只跑 sim，未跑真机。
- **JNI 预置库**：重建 `libtenon_jni.dylib`（cargo target 在 `/private/tmp`，只把产物拷回
  `desktopApp/resources/common/native/`，不入 git）。新符号
  `Java_com_kapp_tenon_core_session_SessionNative_clampGroupTitleWire` 已 grep 到；
  SessionNative 符号 4 → 5。`verifyTenonJniNative` 18/18 命中（CryptoNative 13 + SessionNative 5），
  sha256 `5aec2233e38023157961db5c0186b41affb8e662e2d8a6db8a42c31c08cbaaaf`，
  大小 3,259,984 B。校验器同时投影两份 Kotlin bindings 的 `@JvmName`，缺新符号不放行。
- **既有测试**：`cargo test -p tenon-session` 7/7（含 180 条 golden replay + wire 判据）；
  iOS sim 静态库 `libtenon_session.a` / `libtransfer_speed.a` 重建后 cinterop 编译绿。

## 5. 诚实边界

1. **Kotlin `dropLast(1)` 的悬空代理项**：Kotlin String 是 UTF-16；emoji 是代理对。当标题在某个
   ASCII 前缀 + 尾随 emoji 的边界上超限时，`dropLast(1)` 可能只删掉低代理项就降到 <= 32 字节，
   留下一个**孤立高代理项**。kotlinc 实测：`"a" + 😀×8`（33 字节）的 Kotlin 结果为
   `61 f09f9880×7 3f`（30 字节，末尾 `0x3F` 是孤立代理项 `encodeToByteArray()` 的产物）。
   - 该输出无法被 serde_json 回放（`\ud83d` 转义解析失败，rust-anything `record` 直接 exit 2），
     也无法经 JNI `NewStringUTF` / C ABI UTF-8 无损承载。
   - Rust 在这些输入上产出**干净的 UTF-8 字符边界截断**（上例为 29 字节、无尾随 `?`）。
     两种结果都在接收侧 `<= 32` 字节而通过校验，但字节不完全相同。这些输入**没有**进入
     180 条 golden，也未伪装成对拍通过；这是明确的已知边界，不硬凑、不假绿。
2. **只覆盖录到的 180 条输入 + 自定义边界**，不是穷尽证明；随机差分与真机流量双跑不在本次范围。
3. fail-fast 改变「缺库静默回退」的旧语义，仅在「全新项目 + 双端 native 就位」前提下成立。
4. `decideTitle(null)` 是「无输入即无输出」的退化路径：与 `TransferTableTextSupport.decideTruncate`
   同口径，不触发 native，直接返回 null。否则所有不带标题的普通群消息都会依赖库是否在场，
   把「没装 native」变成与标题无关的普遍失败；非空标题一律 fail-fast，补库提示不变。
5. 只跑 iOS 模拟器与本机 dylib；Android `.so` 真机加载、iOS 真机 cinterop 未验。
6. `GroupTextSessionTitleTest` 里的测试替身只喂 Support 一个确定 wire，验证薄桥「转发 + 采纳」
   契约；真正的裁字语义由 Rust 独占并由上面 4 条真调证据证明。测试源码不进生产门禁扫描范围。
