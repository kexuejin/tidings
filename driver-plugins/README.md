# driver-plugins — kind=driver 插件目录

**共享机制 + 每产品一份配置**：契约字段只在
`crates/plugins/src/driver.rs` 的 `DriverPluginManifest` / `DriverDeclaration` struct 与其
`validate()` 里定义一次（改字段只改那一处）；每个子目录是一份产品配置（manifest + worker.js），
可以自由复制、改 id 与行为差异。宿主引擎 `crates/drivers` 对具体 CLI 零适配代码。

## 加一家 CLI = 加一个目录

```
driver-plugins/<vendor>-cli/
  manifest.json   # kind=driver 的清单：引用 specs 或自声明 + 行为映射
  worker.js       # 输出格式/鉴权差异的解析（不写命令，命令从 host.driver_context() 取）
```

两种声明方式（manifest 里**恰好一种**）：

| 方式 | 字段 | 适用 | 是否产生第二份真相 |
|---|---|---|---|
| `specs_ref: "<key>"` | 引用 `agent-contract/driver-specs.json` 的 driver key | 内置驱动（codex/claude…） | 否——argv/env/discovery 仍从 specs 读，S8 单一真源 |
| `declare: {...}` | 与 specs 同形状的自声明 | 新 CLI、specs 里还没有的厂商 | 否——字段形状由共享 struct 定义，不是宿主代码 |

`field_map`（`exit_to_state` / `line_to_event`）与 `worker.js` 是插件**行为差异**的表达处：
特殊退出码、特殊输出行、鉴权流程都在这里改，零宿主改动。

## 运行时契约

- `host.driver_context()` → JSON 字符串 `{command, args}`，由宿主从单一真源装配；插件不得自己写死命令。
- `host.seam("process.run" | "process.probe" | "files.read" | "env.get", JSON.stringify(args))`
  → JSON 字符串 `{ok, data}` 或 `{ok:false, error}`；每次调用都过权限门（permissions 不是安全边界）。
- `host.emit(JSON.stringify(...))` → 插件事件；`kind:"driver-result"` 的 `data` 由宿主做 field_map 映射。
- 进程 / 文件 / env 的真实 IO 由宿主注入 handler；worker 无 DOM / `__TAURI__`，有内存与 deadline 上限。

## 现有样例

| 插件 | 声明方式 | 证明什么 |
|---|---|---|
| `codex-cli` | `specs_ref: codex` | 内置驱动从 driver-specs.json 读声明，manifest 不复制 argv/env |
| `new-vendor-cli` | `declare` + `/bin/echo` | 加一家 CLI 只写 manifest + worker.js，真 spawn、零宿主代码 |

反向验证：删掉插件目录后该 driver 从 `DriverEngine::available()` 消失、`resolve()` 返回
`None`、`run()` 报 `NotFound`——宿主没有硬编码兜底。见
`design/runtime-evidence/2026-11-20-s10-driver-plugin.md`。
