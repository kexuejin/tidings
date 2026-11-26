# D1 消费端：从 luciola 发布资产取桌面 native 库

> task-50（B 部分），teahouse worktree `refactor/d1-consumer`（基于 `5976837f`）。
> 另一仓库的发布流水线改动在 luciola worktree `desktop-native-release`（commit `d4a2fba`）。
> 根因：luciola 的 JVM/KMP 发布只产 Android `.so`，桌面 dylib 从未是发布构件；
> 本地自建 debug dylib 只是权宜，不是解法。

## 1. 消费端改动（只改 build.gradle.kts + native/README.md）

- `luciolaVersion` 从 `gradle/libs.versions.toml` 的 `luciola = "0.11.0"` 单点读取——
  库、bindings jar、发布资产标签必须同版。
- `luciolaPlatform` 由 `os.name` 映射为 `macos|linux|windows`，与发布脚本的目录名一致。
- `releasedLuciolaNativeDir()`：在 `$LUCIOLA_NATIVE_CACHE/v<version>/<platform>/`
  （默认 `~/.cache/luciola-native/...`）定位库，读同版本目录的 `SHA256SUMS`，
  按 **tag + 平台 + 相对路径 + sha256** 逐字段核对；哈希不符抛 `GradleException`
  并打印期望/实得值，**绝不静默退回本地 cargo-target**（错版本库启动即 checksum mismatch）。
- `desktopLuciolaNativeDir()` 优先级：显式 `-P`/env → **已校验的发布资产缓存** →
  本机 cargo-target（打印 `FALLBACK`，仅离线开发）。
- `verifyLuciolaNative` 未改；它继续用 bindings 的 85 项 UniFFI checksum 对拍。

## 2. 验证读数（不带 TENON_LUCIOLA_NATIVE）

发布资产缓存由 luciola 发布脚本在本机 staging 的真产物填充
（`dist/desktop-native/v0.11.0/macos/libluciola_uniffi.dylib`，
sha256 `5b307a66e2c2…`），模拟「按版本下载后的缓存位置」：

```
$ env -u TENON_LUCIOLA_NATIVE ./gradlew :desktopApp:verifyLuciolaNative
[luciola-native] RELEASED v0.11.0/macos libluciola_uniffi.dylib sha256=5b307a66e2c2… (verified)
bindings = 85 项 checksum, contract version 29
checksums: 85 checked, 0 mismatch
BUILD SUCCESSFUL

$ env -u TENON_LUCIOLA_NATIVE ./gradlew :desktopApp:createDistributable
[luciola-native] RELEASED v0.11.0/macos ... (verified)
BUILD SUCCESSFUL
.app/Contents/app/resources/native/libluciola_uniffi.dylib  6,739,168 bytes
```

**反向验证（量具能区分对错）**：给缓存 dylib 追加一个字节后重跑：

```
FAILURE: luciola 发布资产 sha256 不符：macos/libluciola_uniffi.dylib
  期望 5b307a66… 实得 e273babc… —— 文件损坏或被替换，拒绝打包
BUILD FAILED
```

恢复文件后 `85 checked, 0 mismatch` 重新绿。

## 3. 诚实边界（未验到）

- 缓存内容来自 **luciola 本地 staging 产物**，不是从公开 GitHub Release 下载——
  `v0.11.0` 标签目前没有桌面 native 资产（已知缺口，CHANGELOG 已写明）。
  发布流水线（脚本 + tag 触发的矩阵 workflow）已落地，但按 luciola §9 纪律
  **不能从未推送的工作树发版**；资产在下一个 pushed tag 出现。
- Linux / Windows 库**没有在本机构建**：本机缺对应交叉链接器，matrix workflow
  让各平台 runner 各建自己的库；这两条腿本次未验到，不写成通过。
- 未改 `verifyLuciolaNative`、未改 Android/KMP/Node 发布、未改协议或领域实现。
