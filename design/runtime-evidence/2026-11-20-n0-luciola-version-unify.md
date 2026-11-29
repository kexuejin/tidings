# N0 · luciola 版本统一（公开 0.11.0）+ 构建可复现性修复 · 2026-11-20

> 分支 `refactor/n0-version-unify`，基于主线 `98bf4de4`。task-28 rev2。
> 依据 `DESKTOP-NATIVE-PLAN.md §3`（审查证伪 v1：local.3 与公开 0.11.0 是同一份源码，
> N0 是零成本前提，不是阻塞）。证据口径：文字入库、截图不入库。

## 0. 结论

- **Maven Central 事实实测**：`luciola-jvm 0.11.0` → **HTTP 200**；`0.11.0-local.3` → **HTTP 404**。
- jar sha256 对拍：从公共仓下载的 `luciola-jvm-0.11.0.jar` 与本机 mavenLocal 的
  `0.11.0-local.3.jar` **同为 `67c426c22e798cd8c52feb6241adeafb110327156c76f0e4b646ea37e5dd255e`**——
  证实"同一份源码、唯一差异是版本号字符串"。
- 三处同源已同步：`gradle/libs.versions.toml`、`settings.gradle.kts`、
  `AGENTS.md §1` / `README.md` / `.github/workflows/ci.yml`。
- **干净环境不带任何 env 能解析**：全新 `GRADLE_USER_HOME=/private/tmp/n0-gradle-home`
  解析 `:core:jvmCompileClasspath` → `io.github.kexuejin:luciola-jvm:0.11.0`、`BUILD SUCCESSFUL in 49s`。
- **native checksum 绿**：用公开源码 v0.11.0 构建的同版 dylib
  （sha256 `5b307a66e2c2e3ce60ef81e02aa4aad6437f56c4ac6ba4344cc8480279432e41`，6,739,168 B）
  对公开 bindings jar：`85 checked, 0 mismatch`，contract version 29，`VERDICT=MATCH`。
- 门禁 24 项全绿（含 platformBoundaryGate）；八模块测试读数见 §5。

## 1. 改动清单（为什么）

| 文件 | 改动 | 原因 |
|---|---|---|
| `gradle/libs.versions.toml` | `luciola = "0.11.0-local.3"` → `"0.11.0"`；头部说明改为公开版 + 历史能力说明保留 | 公开仓 200、local 仓 404；修复 AGENTS §2.7-1「别人 clone 编不过」 |
| `settings.gradle.kts` | 删除 `-local` 版本守卫与 `LUCIOLA_LOCAL`→`mavenLocal()` 优先块 | 默认走公共仓；不再有环境依赖与"没配 env 就报奇怪错" |
| `AGENTS.md §1` | 版本说明从过时的 `local.1` 前置改为公开 0.11.0，删掉 publish-maven-local 前置；补 checksum 不可跳/不拿未校验 dylib 补绿 | 说明书与代码同源 |
| `README.md` 质量门禁段 | 同上精简 | 三处同源 |
| `.github/workflows/ci.yml` | 头部与步骤注释改为公开版；删掉 cargo-ndk / Android NDK / publish-to-mavenLocal 步骤与 `LUCIOLA_LOCAL: "1"`；保留公共仓 checkout 源码构建 host `.so`（供 `:core:jvmTest` 真引擎用例） | 依赖从公共仓解析；native 仍与 bindings 同源 |

**没有改** `desktopApp/build.gradle.kts` 的 checksum 钉值：`verifyLuciolaNative` 并不钉死某个
dylib sha，而是从 `runtimeClasspath` 的 `luciola-jvm-*.jar` 读出 85 项 UniFFI checksum 逐项比对
待打包库——公开版 bindings 自动带来公开版期望值，无需改门禁代码。

## 2. 反向验证（证明修复不是空转）

临时把 `libs.versions.toml` 改回 `0.11.0-local.3`，用同一个全新 GRADLE_USER_HOME 解析：

```
\--- io.github.kexuejin:luciola-jvm:0.11.0-local.3 FAILED
```

随后恢复 `0.11.0`。这说明旧 pin 在无本地私有仓的环境**确实不可解析**，N0 的改动解决的是真问题。

另外，首次改 toml 时我误删了 `[versions]` 表头，干净解析测试立刻报
`TOML syntax error / unknown top level elements`；已恢复表头并重跑通过——这道"别人 clone"的
判据确实抓到了回归，不是摆设。

## 3. native 与 bindings 同版验证（不拿未校验 dylib）

- dylib 来源：公开仓 luciola 源码（workspace version `0.11.0`）执行
  `cargo build --release -p luciola-uniffi`，产物位于 cargo release target；
  **不是**从别的 worktree 拷来的未校验二进制，也没有入库。
- 命令：`TENON_LUCIOLA_NATIVE=<cargo-target/release> ./gradlew :desktopApp:copyLuciolaNative :desktopApp:verifyLuciolaNative`
- 读数：
  ```
  dylib    = .../desktopApp/resources/common/native/libluciola_uniffi.dylib
  sha256   = 5b307a66e2c2e3ce60ef81e02aa4aad6437f56c4ac6ba4344cc8480279432e41
  size     = 6739168
  jar      = .../luciola-jvm/0.11.0/.../luciola-jvm-0.11.0.jar
  bindings = 85 项 checksum, contract version 29
  checksums: 85 checked, 0 mismatch
  VERDICT= MATCH (contract version 29)
  ```
- 这条门店**不许跳**：AGENTS §1 记载过 native 0.10.0 + bindings 0.9.0 导致 85 项里 10 项 mismatch、
  用户装完启动即崩的真机事故。

## 4. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | curl 200/404 实测；jar sha 对拍；干净 GRADLE_USER_HOME 解析；反向注入旧 pin 必红 | ✅ |
| 闸2 输入完备 | native 缺失时 verifyLuciolaNative 按既有规则 SKIP 并说"这不是通过"；本轮有同版 dylib 才声称 MATCH | ✅ |
| 闸3 过程审计 | curl 读数、sha、构建命令、Gradle 输出、TOML 回归与恢复记于本文 | ✅ |
| 闸4 输出判据 | §1–§3 + §5 全量测试/门禁 | ✅ |
| 闸5 反向验证 | 旧 pin → `FAILED`；恢复后 200 解析成功 | ✅ |

## 5. 全量测试与门禁

- 门禁 24 项全绿（cjkLiteral / constructionTrace / staleCommentRef / domainComposeFree /
  commonJvmApi / envDependentTest / designSpecDrift / designTokenUsage / designStateSlot /
  designLocaleParity / jlinkModules / driverSpecDrift / driverSpecSelfTest /
  pluginManifestDriverRef / pluginManifestSelfTest / receivePersistence / wcagContrast /
  inputCompleteness / stageGateSelfTest / platformBoundary / platformBoundaryGateSelfTest），
  `BUILD SUCCESSFUL`。
- 八模块测试（`--continue --max-workers=1`，不带 LUCIOLA_LOCAL）：`:core:jvmTest`
  **1101 完成 / 11 failed / 34 skipped**（10 条缺 luciola native 的既有环境性失败 + LinkK1
  真链路超时，后者在其它轮次轮换命中）；`:agentNode:test` **783 完成 / 1 failed**（本机有 `agy`）。
  其余模块通过；没有新增失败。这些既有环境性失败不在 N0 处理范围，也不冒充通过。

`tools/unused-imports.py --check` OK。

## 6. 诚实边界（没验到 ≠ 通过）

- native dylib 不入库；本轮 MATCH 只在本机这份公开源码构建产物上成立，换机器需按同样步骤重建。
- CI 上的完整 walkthrough（GitHub runner 无本地私有仓）由 CI 配置保证，本轮只在本地用全新
  GRADLE_USER_HOME 模拟了"干净解析"，没有真的跑一次 GitHub Actions。
- 公开 0.11.0 与 local.3 的"同一份源码"依据是 lead 的 git diff 审查 + 我实测的 jar sha 相同；
  没有逐字节反编译比对所有 class。
- 本机既有的环境性测试失败（如 LinkK1 真链路超时、agentNode 本机有 agy）不在 N0 处理范围，
  也不拿它补任何绿。
