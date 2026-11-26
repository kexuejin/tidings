# truncate-table-text：判据 3 落地——Rust 唯一实现 + 缺库 fail-fast

> 上一轮（`truncate-table-text-ios-cinterop.md`）只铺桥：两端都能真调 Rust，但
> `TransferTableTextSupport.decide(text, fallback)` 每次仍先算 Kotlin fallback 再算 Rust verdict，
> 两份算法都执行，缺库时静默回 Kotlin。本轮删掉 Kotlin 第二实现，收口为薄桥 + fail-fast，
> 并重建本机预置的 `libtenon_jni.dylib` 补上 JNI 符号。

## 1. 工作树与构建纪律

| 项 | 读数 |
|---|---|
| 工作树 | `refactor/ra-orch` @ `e5cc12d3`（复用，未新建 worktree） |
| cargo target | `CARGO_TARGET_DIR=/private/tmp/tenon-jni-target-tt`（源码盘 2.7 GiB 空闲，未新建任何 `crates/**/target`） |
| iOS 验证 | 复用 `/private/tmp/tt-cabi-target` 已有的 `aarch64-apple-ios-sim/release/libtruncate_table_text.a`，**未重编 iOS target** |
| 产物 | 新 dylib 3219536 B，sha256 `650c687f745c524ab197840cefb33fe04539e02511e9f0ff9a26d98d13baa529`；只放回本机预置目录与 `desktopApp/resources/common/native`（该目录 `.gitignore` 排除），**不入仓** |

## 2. 改动

- `TransferManager.truncateTableText`：整段 UTF-8 截断算法删除，只剩
  `= TransferTableTextSupport.decideTruncate(text)`；生产调用点回到 `truncateTableText(tableText)`。
- `TransferTableTextSupport`（仍在 `TransferTableTextShadow.kt`）：`decideTruncate(text)` 无
  fallback 参数；hook 缺席 / 抛错 / 非法 verdict 一律抛 `IllegalStateException`，文案带
  `TENON_RUST_LIB` / `-Dtenon.rust.lib` / iOS staticlib 的补库提示。`install()` 保留为对拍
  注入口，stats 改为 `nativeCalls` / `nativeDecisions` / `nativeErrors`。
- 两端 hook 零行为改动：JVM 走 `CryptoRustBridge.nativeOnlyTruncateTableText`（JNI），
  iOS 走 `TransferTableTextIosNative.verdict`（cinterop），都把同一个 `N | 0<text> | 1<text>`
  wire 翻译成 verdict。
- `transport-table-text-parity` 门禁升级：源码守卫（剥注释后看活代码）钉住「薄桥单行转发、
  TM 里无 `encodeToByteArray` / `decodeToString` / `0xC0` / 零算法痕迹、两端 hook 真调 Rust、
  Support 无 fallback / 双跑、缺库必抛 fail-fast」；反向注入新增 4 条（把 UTF-8 算法写回
  Kotlin、退回旧双跑接线、Support 重新引入 fallback、JVM hook 绕开 JNI）。
- 测试：删掉直接测 Kotlin 算法的用例；JVM 增「生产薄桥 235/235 经 JNI 一致」与
  「缺库 / hook 缺席 fail-fast」；iOS 增「生产薄桥真调 cinterop」与「强制缺席 fail-fast」；
  `TransferOfferTableTextTest` 改为注入 Rust golden verdict，只测接线上帧与键集合。

### 2.1 唯一的最小退让：null 无操作路径

`decideTruncate(null)` 直接返回 `null to null`，不触发 native。理由：没有文字视图就没有
可截断的内容（与 Rust wire 的 `"N"` 同义），若连 null 都要求 native 在场，仓库里所有
不带 `tableText` 的普通文件报价测试（`TransferDirectTest` / `TransferLifecycleTest` /
`TransferOfferGroupRefTest` / `TransferPeerCancelTest` 等）都会因缺库红——那是与表格文字
无关的普遍失败。非空文本一律走 Rust verdict、缺库 fail-fast，测试钉住这一点。

## 3. 验证（真跑）

| 判据 | 命令 / 读数 |
|---|---|
| 干净 HEAD 复现门红 | `python3 tools/verify-tenon-jni-native.py --lib <旧 dylib> --require-artifact` → FAIL：缺 `Java_com_kapp_tenon_core_crypto_CryptoNative_truncateTableText`（11/12） |
| 重建 dylib | `CARGO_TARGET_DIR=/private/tmp/tenon-jni-target-tt cargo build --release -p tenon-jni` → 新 dylib `nm -gU` 12/12，含 `..._truncateTableText` |
| 门转绿 | 同一工具对新库 → `符号校验 12/12 命中（nm -gU）—— PASS`；全量门禁含 `:desktopApp:verifyTenonJniNative` 全绿 |
| 判据 3 源码守卫 | `:transportTableTextParityGate` → `PASS 235/235`；`:transportTableTextParityGateSelfTest` → 正向 1 绿 + 反向 10 红 + 缺 oracle SKIP |
| JVM 走 Rust | `:core:jvmTest --tests '*TransferTableTextBridgeTest*' -Dtenon.rust.lib=<新库> --no-daemon` → `[TABLE-TEXT-BRIDGE-NATIVE] 235/235 一致`、`[TABLE-TEXT-BRIDGE-PRODUCTION] 235/235 经生产薄桥一致` |
| 缺库 fail-fast | 同套件 `missingNativeFailsFast` / `absentHookFailsFast` 绿；强制缺席时 `nativeErrors=1` 且异常文案含补库方法，不返回未截断帧 |
| iOS 走 Rust | `:core:iosSimulatorArm64Test --tests '*TransferTableTextIosNativeChainTest*'` → `[IOS-TABLE-TEXT-GOLDEN] {nativeCalls=11, nativeDecisions=11, nativeErrors=0}`（12 条中 1 条 null 走无操作路径） |
| iOS 缺库 fail-fast | `[IOS-TABLE-TEXT-FAILFAST] {nativeCalls=0, nativeDecisions=0, nativeErrors=1}` |
| 全集 | `:core:jvmTest` 1237/1237；`cargo test --workspace` 全绿；AGENTS §1 全量门禁 + `unused-imports --check` 全绿；`cjkLiteralGate` 90=基线、`constructionTraceGate` / `staleCommentRefGate` 0 新增 |

## 4. 兼容与诚实边界

- IM 路由不受影响：`wireTableText` / `tableTruncated` 的取值与 Kotlin 录制 golden 235/235
  等价，`tableTextTruncated` 仍只在实际截过时上键（老端严格 key 集合比对不变）。
- 没有放宽断言、没有刷基线、没有删Golden；失败的两条旧测试（Kotlin 算法直测、fail-closed
  回退）是被本判据明确替换，不是删掉掩盖。
- 只改 fail-closed → fail-fast，没有打开任何「权威开关」；各 shadow 双跑机制未动。
- iOS 只在模拟器真调；`aarch64-apple-ios` device target 未重编、未在真机运行。
- 本机环境坑（与本改动无关）：`:core:jvmTest` 需 `TENON_LUCIOLA_NATIVE` 指向含
  `libluciola_uniffi.dylib` 的目录；Gradle daemon 复用会串掉 `-Dtenon.rust.lib`，
  证明 JNI 真跑时用 `--no-daemon` 重跑；并发多个 Gradle 命令会共享 build 目录互相踩踏，
  全量验证必须串行。
