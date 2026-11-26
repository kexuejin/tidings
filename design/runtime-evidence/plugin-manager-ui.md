# 插件管理 UI —— 让已建插件地基进产品（第一步）

## 1. 结论摘要

Compose 设置页现在有一个真实可达的「插件管理」二级屏：设置首页「外观与能力」组入口 → 列表 / 空态 / 错误态；桌面设置窗侧栏同一项共用同一屏。列表来自**真实控制面**的只读状态端点（桌面壳注入），移动端没有本地控制面时**如实显示读不到**，不画假数据。

范围严格限定为**查看 / 列表**：没有安装执行、没有启停开关、没有改 agentNode 路由 / 编排 / 生产 decider。

## 2. 可行性核实（file:line）

| 问题 | 证据 |
|---|---|
| `/v1/plugin/states` 能拿到插件清单 + 状态 | `agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlanePluginAdmin.kt:59-92`：返回 `{ok, plugins:[{pluginId,name,version,type,enabled,status,baseUrl?,httpPort?,settings}]}`，遍历已安装 manifest；未注册的按 enabled 给 `installed`/`disabled` |
| `/v1/plugins` 是已注册台账（另一个端点） | `agentNode/.../ControlPlanePluginGateway.kt:231-262`：`{plugins:[{pluginId,name,version,type,status,baseUrl,httpPort,capabilities,agentSenderIds,registeredAt,lastError?}],total}` |
| 状态取值域 | `agentNode/.../plugins/PluginRegistry.kt:160-163`：只有 `online`/`offline`；解析映射收敛在 `PluginCatalog.kt:87` 一处，未知值落 `UNKNOWN` 不猜在线 |
| 路由与鉴权 | `ControlPlane.kt:603,605` 注册；`:557` 起 `authorized()`，默认 token 为空即回环放行（桌面 `DesktopExtension` 未传 token） |
| 端点真跑可用 | `:agentNode:test --tests '*ControlPlanePluginAdminTest.pluginStatesReturnsInstalledPluginsAndStatus*'` —— 起真控制面 + 真回环 HTTP，BUILD SUCCESSFUL |
| UI 规格来源 | `prototype/relay.html:5564` 首页入口（`grid` 图标 / 值「已启用 5 / 已安装 6」/ `m-set-plugins`）；`:5812-5838` 手机二级屏（标题栏计数 + `plgRow` 行 + 安装按钮）；`:7353-7377` 桌面二级屏，`:7377` 明确写「数据源直连控制面 `GET /v1/plugin/states`」 |
| Compose 接缝 | 设置子页是页签内局部状态 + `when`（`App.kt:333-334,672`）；首页入口 `SettingsHomeScreen.kt:275-313`；页键 `SettingsPageChrome.kt:484`；桌面侧栏 `DesktopSettingsChrome.kt:170` + `DesktopHosting.kt:1304` |
| 数据可达性边界 | composeApp 不依赖 agentNode；`SimpleHttpClient` 无生产实现（`app/.../PlatformContracts.kt:625-641`）。故真实读路径只能由桌面壳注入；移动端默认实现 `NoLocalControlPlaneCatalog`（`PluginCatalog.kt:73`）如实失败 |

## 3. 实现范围（改动清单）

**数据端口与解析（领域层）**
- 新增 `app/src/commonMain/kotlin/com/kapp/tenon/domain/PluginCatalog.kt:25`：端口 + `PluginListEntry` + `PluginRunState` + 失败原因四档；`:73` 默认「本机无控制面」；`:87` 纯解析，坏结构整单判 `BAD_RESPONSE`，不返回半张列表。
- `RelayController.kt:1479`：`var pluginCatalog`，默认诚实空态，桌面壳覆盖。

**桌面真实数据源**
- 新增 `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/ControlPlanePluginCatalog.kt`：`HttpURLConnection` 直连 `http://127.0.0.1:<flavor.controlPlanePort>/v1/plugin/states`；连接/读取超时 2s；区分 `NO_LOCAL_CONTROL_PLANE` / `TRANSPORT_FAILED` / `HTTP_ERROR` / `BAD_RESPONSE`；`Main.kt:125` 按 flavor 注入端口。

**UI（手机与桌面共用一份）**
- 新增 `composeApp/.../feature/settings/SettingsPluginsSubpage.kt:135`：复用 `SettingsPageScaffold` / `SettingRow` / `SettingsGroupBlock` / `TagPill`；`:64` 四态投影、`:76` 原因→文案映射、`:96` 端口读取与重试、`:110` 首页值列；列表行显示名称 / 版本标签 / 类型 · pluginId · 状态，颜色全走 `MaterialTheme.colorScheme`。
- 入口：`SettingsHomeScreen.kt:313`（`ic_grid`，值列真实读数）；路由 `App.kt:710`；页键 `SettingsPageChrome.kt:484`；桌面侧栏 `DesktopSettingsChrome.kt:170` + `DesktopHosting.kt:1304`。
- 不画开关、不画安装按钮：安装与启停需人工授权，画按下去没反应的控件比没有更糟；空态文案给 `examples/plugins` 路径，错误态给原因 + 重试。

**文案与资源**
- `values/strings.xml` 与 `values-en/strings.xml` 各新增 24 条 `set_plugins_*`，中英 key 对账由测试钉住；无硬编码中文、无硬编码色值。

**测试**
- `app/src/jvmTest/.../PluginCatalogTest.kt`：5 条（状态映射、真结构解析、真空态、坏 body fail-closed、默认端口不造假）。
- `composeApp/src/jvmTest/.../SettingsPluginsScreenTest.kt`：9 条（列表 / 空态 / 错误态纯投影 + 入口 / 路由 / 桌面注入 / strings 对账 / 无假数据无硬编码色的源码守卫）。本仓无 compose ui-test，按既有惯例走纯函数 + 源码守卫。

## 4. 真跑读数

- `:app:jvmTest` —— 1310 tests, 0 failures（含新增 5 条全绿）。
- `:composeApp:jvmTest` —— 1214 tests, 0 failures（含新增 9 条全绿）。
- `:composeApp:testAndroidHostTest` —— 随全量任务通过（不在失败清单）。
- `python3 tools/unused-imports.py --check` —— OK。
- 新屏源码编译：`:app:compileKotlinJvm` / `:composeApp:compileKotlinJvm` / `:desktopApp:compileKotlin` 全绿。
- 真控制面端点测试：BUILD SUCCESSFUL（见上表）。

**既存失败（非本次引入，未刷基线、未放宽断言）**

| 失败 | 根因 / 与本改动无关的证据 |
|---|---|
| `:core:jvmTest` 9 条 | 本 worktree 缺 `RustBuild/cargo-target/release/libluciola_uniffi.dylib`，`UnsatisfiedLinkError`；与插件 UI 无关 |
| `:orchestration:test` `HealSteeringWiringGuardTest` | 缺 `orchestration_revision_supersedes_card` 词条；`git show HEAD:.../values/strings.xml` 中该 key 计数为 0 —— HEAD 已缺 |
| `:agentNode:test` `AgyAuthProbeTest` | 本机 PATH 上有 `agy`，用例期望 missing；环境依赖，HEAD 既有 |
| `:desktopApp:test` `LuciolaNativeDirResolutionTest` | 指向 `desktopApp/build.gradle.kts` 的变异探针，该文件本次零改动（`git diff` 为空） |
| `:designSpecDrift` / `:designStateSlotGate` / `:designScreenDiffGate` / `:designIconGate` / `:designFormPairingGate` / `:designDupFrameGate` | 全部指向 Batch A1 已删的 agent 屏 / 预览 / 参考图（agents\|* 状态槽、`AgentApprovalCards.kt` 不存在、0 张参考图、`d-settings font-weight` 等）；没有一条提到插件管理屏。按门禁纪律**不刷基线**，留给负责该批次的改动处理 |

## 5. 诚实边界

- 这是**查看 / 列表 UI**：连的是只读的 `GET /v1/plugin/states`；未做插件安装执行、未做启停（`/v1/plugin/toggle`）、未动插件契约、agentNode 生产路由、orchestration 或生产 decider。
- 移动端**没有本地控制面**：默认端口返回 `NO_LOCAL_CONTROL_PLANE`，首页值列是「—」且副标题给原因，二级屏给原因与重试；这是诚实空态，不是「已装 0 个」，也不是静态假数据冒充产品化。
- 原型的两组卡片（内置 CLI 席位 / 第三方扩展）在数据里没有对应字段（manifest `type` 只有 `single`/`team`），因此用一张「已安装插件（N）」列表卡呈现所有行；没有发明分类依据。
- 原型二级屏的安装按钮有意不画：安装执行不在本任务范围，画死按钮违反本仓「一个按下去没反应的入口比没有更糟」的纪律；出路写在空态与底部说明里。
- 桌面读数要求控制面已启动且 token 为空（默认形态）；若生产配置了 token，当前实现会如实报失败，需要后续把 token 出处作为端口参数补上（不在本切片范围）。
