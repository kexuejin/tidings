# driverDoctor 整簇退役证据 · 2026-11-26

## 1. 裁决与范围

用户确认整簇退役 `:agentNode:driverDoctor`。本次删除宿主侧驱动诊断执行器、auth/model probe 及其专属测试；不删除 CLI 执行链、driver 规格声明、插件运行时或历史伪插件退役名单。

`AgyAuthProbeTest` 随簇删除。它保护的不是派单预检，而是只被 doctor 使用的 agy 诊断探针；保留它会继续把宿主绑定在 agy 专属实现上。

## 2. 删除面

生产文件 8 个：

- `DriverDoctor.kt`
- `DriverDoctorMain.kt`
- `DriverModelCatalog.kt`
- `CliAuthProbes.kt`
- `DriverAuthJudgement.kt`
- `DriverAuthProbes.kt`
- `AgyAuthProbe.kt`
- `ProbeProcess.kt`

测试文件 8 个：

- `DriverDoctorTest.kt`
- `DriverModelCatalogTest.kt`
- `CliAuthProbesTest.kt`
- `DriverAuthJudgementTest.kt`
- `DriverAuthProbesTest.kt`
- `AgyAuthProbeTest.kt`
- `AuthProbeGoldenTest.kt`
- `ProbeProcessTest.kt`

同时删除 `:agentNode:driverDoctor` Gradle 任务与 `AgyAuthProbeTest` 的 env-test allowlist 条目。

## 3. 保留面

- `CliDiscovery` 的七家执行发现器、`launchOf`、`childPath`、zcode provider 配置路径保留；只删诊断专用 `resolveFor` / `zcodeSettingPathOf`。
- `CliProviderEnv` 的 `forXxx` / `forDriver` / `describe` 保留；只删 doctor 专用 `declaredKeys`。
- `CliChildEnv` 的真实子进程环境装配保留；只删 doctor 展示用 `MODE_INHERIT`。
- `DshCredentials`、`OpenCodeConfig`、`CliSubprocessDriver`、`SandboxedCliDriver`、`WorktreeSandbox`、`DriverRegistry` 全部保留。
- `driver-specs.json` 的 `modelProbe` / `authProbe` / `probeLimits` 字段与 `CliDriverSpecs` / `DriverSpecRuntime` 投影保留；它们仍是插件 manifest gate、运行期规格投影与 Rust `specs_ref` 的共享契约。
- `PluginManifest.provider.driver`、`pluginManifestDriverRefGate`、`pluginAdapterGate`、伪插件退役名单全部保留。
- 历史 runtime-evidence 未改；其中的 `AgyAuthProbeTest` 基线红记录继续作为历史事实保留。

## 4. 守卫与文档调整

- `CliDriverCoverageGuardTest` 删除模型目录/登录态探针执行器的源码守卫；身份卡、env、装配、发现、argv、network policy、UI 名守卫保留。
- `discoveryCoversEverySpecKey` 不再要求诊断专用 `resolveFor` 路由表，继续逐家检查执行发现器。
- `CliDriverSpecs`、`driver-specs.json`、`driver-spec-project.py`、`DshCredentials` 的注释改为“声明保留给插件 probe，宿主 doctor 已退役”。
- `docs/agent-lifecycle-end-to-end-plan.md` 移除配置页手动检测/重查、登录态四态、检测台账与时间戳设计，改为只展示已安装/未安装与安装指引；认证错误由 CLI 在派单时报告。
- README / AGENTS / CI 未引用 driverDoctor，无需改动。

## 5. 验证读数

```bash
./gradlew :agentNode:test :agent-contract:test :desktopApp:test \
  :driverSpecDrift :driverSpecSelfTest \
  :pluginManifestDriverRefGate :pluginManifestSelfTest \
  :pluginAdapterGate :pluginAdapterGateSelfTest \
  :envDependentTestGate --continue --max-workers=1
python3 tools/unused-imports.py --check
```

- `:agentNode:test`：662 tests，0 failures，1 skipped。
  - skipped：`RealCliChainEvidenceTest.twoRoundsAccumulateThroughTheRollingBase`。
- `:agent-contract:test`：27 tests，0 failures，0 skipped。
- `:desktopApp:test`：204 tests，0 failures，0 skipped。
- `driverSpecDrift`：通过，7 家驱动声明合法。
- `driverSpecSelfTest`：通过，全部反向注入被拒。
- `pluginManifestDriverRefGate`：通过，扫描 10 份 manifest（4 份声明 provider）。
- `pluginManifestSelfTest`：通过。
- `pluginAdapterGate`：通过，2 份配置、2 个 driver 引用，adapter 无工具硬编码。
- `pluginAdapterGateSelfTest`：通过。
- `envDependentTestGate`：扫描 716 个测试文件，A/B 类 0 个。
- `unused-imports`：通过。

## 6. 残留搜索与诚实边界

- 生产与测试源码中已删除符号 `DriverDoctor` / `DriverModelCatalog` / `CliAuthProbes` / `DriverAuthJudgement` / `DriverAuthProbes` / `AgyAuthProbe` / `ProbeProcess` 的精确引用为 0。
- `resolveFor` / `zcodeSettingPathOf` / `declaredKeys` / `MODE_INHERIT` 的残留引用为 0。
- 当前方案文档只保留“已退役”说明；历史证据保留原记录。
- 本次未跑真实 CLI、真实设备或端到端派单；上列 skipped 的真 CLI 证据用例未执行。
- 未 push。
