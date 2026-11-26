# luciola 原生库（打包用）

这里的 `libluciola_uniffi.{dylib,so,dll}` **不入库**（二进制、体积大、来源应可追溯）。
`copyLuciolaNative` 按下面优先级解析来源：

1. 显式覆盖：`TENON_LUCIOLA_NATIVE=<目录>` 或 `-PluciolaNativeDir=<目录>`；
2. **luciola 版本化发布资产缓存**（默认取，正式发版路径）；
3. 本机 `cargo-target/release`（**仅离线开发 fallback**，构建日志打印 `FALLBACK`）。

发布资产按 `gradle/libs.versions.toml` 的 `luciola` 版本定位，缓存在
`$LUCIOLA_NATIVE_CACHE/v<version>/<platform>/`（未设 env 时为
`~/.cache/luciola-native/v<version>/<platform>/`）。下载并校验：

```bash
TAG=v0.11.0             # 必须与 libs.versions.toml 的 luciola 版本一致
PLATFORM=macos          # linux | windows
gh release download "$TAG" \
  --pattern "$TAG/$PLATFORM/*" --pattern "$TAG/SHA256SUMS" \
  --dir "${LUCIOLA_NATIVE_CACHE:-$HOME/.cache/luciola-native}"
./gradlew :desktopApp:verifyLuciolaNative :desktopApp:createDistributable
```

Gradle 在配置阶段读 `v<version>/SHA256SUMS`，逐字段核对 tag / 平台 / sha256；
**哈希不符直接失败**，绝不静默退回本机库——拿错版本的库会在启动时 checksum mismatch 崩。
`verifyLuciolaNative` 随后用 `luciola-jvm` bindings 的 85 项 UniFFI checksum 对拍：
sha256 证明字节来自发布，UniFFI checksum 证明 ABI 匹配，两者缺一不可。
`verifyLuciolaNative` 本身没有被改动。

本地 cargo-target 只作为离线开发的权宜手段，不是发版方案；`v0.11.0` 公开标签
目前还没有桌面 native 资产（luciola 发布流水线已补齐，资产在下一个版本标签出现），
在那之前缓存可以由 `scripts/publish-desktop-native.sh` 的本地 staging 产物填充。
