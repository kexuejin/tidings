# P0-1 修复证据：桌面生产控制面装配漏调 `created.start()`

> 工作树：`refactor/ra-orch` @ `5ff847b0`（与 main 同步；未新建 worktree、未合并 main）。
> 修复对象：review 证据 `CORE-CODE-REVIEW-2026-11-24.md` §1 P0-1。
> 范围：只补桌面最小装配的控制面启动 + 运行期测试 + 本证据；未改 `ControlPlane` 自身、
> bot 桥、agentNode 路由、编排残留、backup bundle。

## 1. 根因（读码复核）

- `DesktopMinimalHosting.syncOnce()` 构造 `created = ControlPlane(...)` 后只接
  `created.observeInbound(scope)` 与 `PluginHost.start()`，**全文件没有 `created.start()`**。
- `ControlPlane.start()` 是唯一做 `HttpServer.create(...)` + `server.start()` 的地方，
  也是 `boundPort` 从初值 `httpPort` 更新为真实监听端口的唯一处；
  `DesktopMinimalHosting.controlPlanePort = plane?.boundPort ?: 0` 因此返回**初值而非真实端口**。
- 后果：生产回环（8788 / Debug 18788）根本没有监听，插件注册、`/v1/plugin/*`、`/v1/send`、
  bot→IM 桥整条链全断；UI 却因为 `boundPort` 初值非零显示「已连接」——
  正是 AGENTS §3 的「发送侧一切正常、接收侧什么都没有」形态。
- 来源：B1 删除编排时把原 DesktopExtension 装配里的 `created.start()` 一并删掉，
  B0 新建的最小装配从未补回，B1 后它成了唯一装配。

## 2. 修法

在 `DesktopMinimalHosting.kt` 的 `syncOnce()` 里、`grantStore = grants` 之后、
`created.observeInbound(scope)` 之前插入一行 `created.start()`：

- 与 `detach()` 里 `plane?.stop()` 对称：谁构造谁起、谁起谁停。
- 放在现有 `try { … } catch (t: Throwable) { detach(); throw t }` 之内：
  端口占用等启动失败会被 `detach()` 回滚，异常继续冒到跟随循环
  `catch (t: Throwable) { …隔离… }`，**一次失败不杀死跟随循环**，
  运行时重启后仍能重挂（这正是那段单拍异常隔离存在的理由）。
- `plane = created` 在 `start()` 之前赋值，保证 `start()` 抛异常时 `detach()` 能停到刚建的实例。

## 3. 测试怎么做到的「运行期」——用的是首选方案（真起 hosting），不是 mock/spy 退化方案

新增 `DesktopMinimalHostingRuntimeTest`（`desktopApp/src/test/.../hosting/`）：

1. 用临时目录 + `InMemoryAppPlatform` 真建 `RelayController` 与 `MessageStore`；
2. 真起一个 `NodeRuntime`（`UdpTransport(0, LOOPBACK)`），
   通过反射放进控制器的 internal `runtime` 字段——
   **只为让跟随循环 `activeRuntime()` 看得见运行时**，不改生产可见性、不改装配逻辑；
   `RelayController.runtime` 是 `app` 模块 internal，桌面测试模块无法直接写，这是唯一夹具入口；
3. 真构 `DesktopMinimalHosting(controller, scope, httpPort = 0)` 并调它自己的 `start()`；
4. 探针**从生产装配自己的 `controlPlanePort` 取端口**（不猜、不写死）：
   - 真 `Socket.connect(127.0.0.1, port, 超时)` 判定可连；
   - 再真发 `GET /healthz`，要求 200 且回包含 `nodeId` / `httpPort`；
5. `underTest.stop()` 后在同一端口轮询真 TCP 连接，要求**连不上**，且 `controlPlanePort == 0`。
6. 等待全部是「真探针 + `System.nanoTime()` 有界观测窗 + 25ms 轮询间隔」，
   退出由确定事件决定，没有固定 sleep 赌时序；端口用 0（系统分配）避免和真机端口冲突。

这是**行为级**：断言的是一个真实 socket 在那个端口上真的连上了、healthz 真的回了业务身份，
而不是源码里是否出现 `ControlPlane(` 或 `start()` 字样。

### 反向验证（本仓 §4 硬纪律）

临时把新增的 `created.start()` 注释掉，重跑同一条测试：**红**。
失败信息（`DesktopMinimalHostingRuntimeTest.xml`）：
`java.lang.AssertionError: 桌面装配后控制面端口仍不可连/healthz 不回 200（最后读到的端口=0）`
——正是「没有 start ⇒ boundPort 停在初值 0 ⇒ 端口不存在」的被测形态。恢复该行后重新变绿。

## 4. 真跑读数

命令（JDK 21，`refactor/ra-orch`）：

```
./gradlew :desktopApp:test --tests 'com.kapp.tenon.desktop.hosting.DesktopMinimalHostingRuntimeTest' --max-workers=1
```

`BUILD SUCCESSFUL`，`tests=1 failures=0`。全量 `:desktopApp:test` 也通过本条；
测试 XML（`TEST-com.kapp.tenon.desktop.hosting.DesktopMinimalHostingRuntimeTest.xml`）的
`system-out` 原文两次真跑读数（端口每次由系统分配，数值不同）：

```
# 单独跑
[p0-1][runtime] listening port=55487 healthz={"ok":true,"nodeId":"dd9003b0-f09e-41e9-af92-2b8b0ffc042e","nick":"Minimal Hosting Runtime Host","platform":"linux","udpPort":59751,"httpPort":55487,"peers":0,"online":0,"pending":0,"pendingGrants":0,"uptimeMs":48}
[p0-1][runtime] after stop port=55487 is closed

# 全量串行跑（当前 test-results 里的读数）
[p0-1][runtime] listening port=56039 healthz={"ok":true,"nodeId":"40f398c9-ec3d-4bd9-a43a-3857c9717332","nick":"Minimal Hosting Runtime Host","platform":"linux","udpPort":51018,"httpPort":56039,"peers":0,"online":0,"pending":0,"pendingGrants":0,"uptimeMs":57}
[p0-1][runtime] after stop port=56039 is closed
```

- healthz 里的 `httpPort` 与 `controlPlanePort` 读到的端口一致：
  `boundPort` 已被 `start()` 从初值 0 更新成真实监听端口。
- stop 后同一端口 TCP 连接失败、端口归 0：装配与拆卸对称。

### 既有测试回读（任务 3）

- `BotImProductionSeamTest` 与 `BotImBridgeE2ETest` 各自 `ControlPlane(...)` 后**自己只调一次
  `plane.start()`**，从不构造 `DesktopMinimalHosting`；新增的装配内 `start()` 不会与它们
  二次绑定同一端口。全仓唯一构造 `DesktopMinimalHosting` 的测试就是本次新增这一条。
- `:desktopApp:test --max-workers=1` 全量：193 条，2 条 bot 接缝 E2E、assembly 守卫与本条新测试
  均绿。唯一失败是**与本次改动无关**的基线用例
  `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  （对 `desktopApp/build.gradle.kts` 做「删掉片段后判据应变红」的变异自检，本次未触碰该文件；
  `git status --short desktopApp/build.gradle.kts core/build.gradle.kts` 为空，
  即失败 Input 与 HEAD 逐字节相同，属于本工作树基线自带）。

### 门禁

```
:envDependentTestGate  扫描 731 个测试文件；A/B 类 0 个
:cjkLiteralGate        当前 51 / 基线 51（持平，棘轮未升）
:constructionTraceGate 命中 0 / staleCommentRefGate broken 0
python3 tools/unused-imports.py --check   OK
```

## 5. 诚实边界

- **未跑真机**：本证据是 JVM 运行期端口探测，不是桌面真机回归；
  review 的静态结论与本次修复都由这条行为级测试覆盖，但真机 8788/18788 的最终验收仍需人工。
- **端口用 0 而非 8788/18788**：测试用系统分配端口保证可复现、不依赖机器上是否已有监听；
  这覆盖了同一个因果链（`start()` 更新 `boundPort` 并打开监听），
  但没有逐字复现「初值非零导致 UI 误报已连接」那个数值形态。
- **反射注入 runtime 是测试夹具**：生产 `activeRuntime()` 仍由控制器自身生命周期赋值；
  反射只把真运行时放到跟随循环的输入位置，不能替代生产启动链。
- **未修相邻 P1**：Debug token 路径错配、多份台账落 Release 目录（`CORE-CODE-REVIEW` 的
  agentNode P1-1/P1-2）在本次范围外；`ControlPlane` 构造仍使用部分默认 store。
- **观察到的噪声（非本修引入，未处理）**：stop 时 stderr 出现
  `SourceWebhookRegistry.dispose()` 关闭 channel 引发的 `ClosedReceiveChannelException`
  （`ControlPlane.stop()` → `dispose()` 路径），不影响端口关闭判据，也不在本任务允许改的文件内。
