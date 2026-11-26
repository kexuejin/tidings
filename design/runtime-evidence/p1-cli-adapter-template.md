# P1 外部工具接入范本（任意 CLI → 插件）· 模板设计 + 真跑证据 · 2026-11-23

> worktree `refactor/ra-orch` @ `d375a00a`（复用 ra-orch，未新建 worktree；已含 P0 bot 契约）。
> 用户诉求："T3 Code 这类外部工具通过插件集成，我们只做底座不被业务绑死"，
> 交付纪律要求"完整、可复制、以后其他产品也能用"。
> 本轮判据不是"接了某个具体工具"，而是**把"接新工具"变成只写配置的标准流程 + 机器可判定门禁**。

---

## 1. 设计：零宿主改动的判据为什么成立

宿主在 P0 之前已经有全部所需机制，本轮**没有新增任何宿主端点、钩子或生产代码**：

| 已有机制 | 位置 | 本轮是否改动 |
|---|---|---|
| 进程外插件注册 | `POST /v1/plugin/register` | 否 |
| 唯一派单入口 | `POST /v1/plugin/task` → `/task/execute` | 否 |
| 流式 NDJSON 事件方言 | `ExternalPluginDriver.parseEventLine`（thought/token/tool/card/finished/error） | 否 |
| 插件发现与拉起 | `PluginHost` 扫目录读 `manifest.json` + spawner | 否 |
| driver key 真源 | `agent-contract/driver-specs.json`（7 家，list） | 否 |
| `provider.driver` 引用门禁 | `pluginManifestDriverRefGate` | 否 |

模板是在**示例插件层**新增的第九类插件形态：一份共享 `adapter.py` + 每工具一份
`plugin.yaml`。adapter 读宿主下发的 task（`prompt`，以及宿主若扩展会带的 `model`），
从配置展开 CLI argv，spawn CLI，把输出映射成宿主已认识的事件：

```
progress → thought.delta      （进度/心跳）
stream   → token.delta        （CLI 输出流）
artifact → card               （cli-adapter-artifact 结构化卡）
done     → finished
error    → error + finished(error)
```

没有新事件类型，没有新协议帧。`--config` 指向哪份 `plugin.yaml`，这个插件就是哪个工具；
adapter 脚本本身不含任何工具名。

## 2. 交付物清点

```
examples/plugins/adapter-template/
  adapter.py            共享 adapter（工具无关，活代码零工具名）
  config_loader.py      YAML 子集解析 + schema 校验（与门禁共用，零第三方依赖）
  config.schema.json    plugin.yaml 必填字段/占位符/取值域的唯一口径
  fake-cli.py           shipped CLI #1：纯文本 stdout
  alt-cli.py            shipped CLI #2：JSON-lines stdout
  README.md             三步接入 + 套任意 CLI 的说明
examples/plugins/adapter-configs/
  cli-adapter-fake/plugin.yaml + manifest.json   # 配置 #1
  cli-adapter-alt/plugin.yaml  + manifest.json   # 配置 #2
tools/plugin-adapter-gate.py / .gradle.kts / plugin-adapter-apply.sh
agentNode/src/test/.../CliAdapterTemplateSpikeTest.kt
```

两份配置**只有配置不同**，adapter.py 与宿主源码字节不变：

| | 配置 #1 `cli-adapter-fake` | 配置 #2 `cli-adapter-alt` |
|---|---|---|
| `provider.driver` | `codex` | `claude` |
| `cli` | `fake-cli.py`（纯文本） | `alt-cli.py`（JSON 行） |
| `outputFormat` | `plain` | `jsonl` + `textFields: [text, message]` |
| 其它 | 同一 `entrypointTemplate` / `modelFlag` / `capabilities` | 同左 |

配置 #2 是"复制 #1 只换配置"的物理证据：同一个 adapter、同一条 `/v1/plugin/task`，
跑出 `ALT-CLI-*` 而不是 `CLI-PLAIN-*`。

## 3. pluginAdapterGate：机器判定"零宿主改动"

`tools/plugin-adapter-gate.py --check --root .` 逐条判：

1. **模板齐备**：adapter.py / config_loader.py / config.schema.json / 两个 fake CLI / README
   缺一即红（缺模板 = 没验到，**不是 SKIP**）；
2. **配置 schema**：每份 plugin.yaml 按 config.schema.json 校验必填字段、占位符取值域、
   outputFormat、capabilities；
3. **driver 引用**：`provider.driver` 必须在 driver-specs.json 的 key 集里；manifest 的
   `pluginId`/`provider.driver`/`capabilities` 与配置一致（不许第二份真相）；配置指向的 CLI
   文件必须真实存在；
4. **adapter 无工具硬编码**：用 `ast` 剥掉注释与 docstring，只看活代码字符串字面量；
   任何 driver key / CLI 名 / 外部工具哨兵出现即红；
5. **可复制性**：至少两份配置、且覆盖 ≥2 个不同 driver 与 ≥2 个不同 CLI，否则红。

实测输出：

```
ok   examples/plugins/adapter-configs/cli-adapter-alt/plugin.yaml (driver=claude cli=alt-cli.py)
ok   examples/plugins/adapter-configs/cli-adapter-fake/plugin.yaml (driver=codex cli=fake-cli.py)
ok   adapter.py — no tool-specific hardcoding in live code
OK — template present, 2 configs valid, driver refs in truth source, adapter tool-agnostic
```

## 4. 端到端真跑（生产路由，非合成输入）

`./gradlew :agentNode:test --tests '*CliAdapterTemplateSpikeTest'` —— 与 P0
`PingBotContractSpikeTest` 同形态：真 python adapter 进程由 `PluginHost` 拉起，经控制面唯一
`/v1/plugin/task` 派单，事件走生产 `ExternalPluginDriver` 的 NDJSON 通道，落会话台账。
三条用例全绿，读数（取自 Gradle XML 报告）：

- **配置 #1 闭环**（prompt = `explain the adapter contract`）：
  `status=finished`，事件序列 `thought.delta → token.delta ×2 → card → finished`；
  token = `CLI-PLAIN-BEGIN::6dead48d98` / `CLI-PLAIN-END::6dead48d98::completed`；
  card = `{"schema":"cli-adapter-artifact","pluginId":"cli-adapter-fake","driver":"codex",
  "lineCount":2,...}`。tag 由 prompt 哈希导出 → 证明 prompt 真的跨了进程边界，输出不是回声；
  card JSON 在 `GET /v1/agent/sessions` 台账里逐字命中。
- **配置 #2 闭环**（同一 adapter）：`status=finished`，
  token = `ALT-CLI-START::1becd9277d` / `ALT-CLI-RESULT::1becd9277d::verified`，
  card 的 `pluginId=cli-adapter-alt`、`driver=claude`。断言第二个工具不串到第一个的输出。
- **失败不伪造**：`FAKE_CLI_FAIL=1` → `status=error`，
  `error` 事件 = `CLI adapter failed: configured CLI exited 3: fake CLI deliberately failed`，
  且**没有** card 产出。

## 5. 反向注入：逐条红（真文件 + 内存量具自检两路）

`--self-test` 内存注入 8 条全过（良性通过 + 6 类坏输入逐条拒）。另在临时根对**真实配置文件**
注入，门禁逐条红：

| 注入 | 结果 |
|---|---|
| 配置 #1 `provider.driver: ghost-cli` | `[unknown-driver]` + `[manifest-drift]`，exit=1 |
| 配置 #1 删 `modelFlag` | `[missing-field] missing required field: modelFlag`，exit=1 |
| adapter.py 追加 `HARDCODED = "codex"` | `[tool-hardcode-in-adapter]`，exit=1 |
| 配置 #2 `cli: t3-code.py`（不存在的工具） | `[unknown-cli]`，exit=1 |
| 删 adapter.py | `adapter template missing files: adapter.py`，exit=1（红不 SKIP） |
| 删配置 #2 目录 | `found 1 config(s), need at least 2 ...`，exit=1 |
| 未注入的对照根 | `OK`，exit=0 |

## 6. "接 T3 Code 只需写配置" —— 诚实边界

**本轮没有真接 T3 Code，也没有任何 T3 Code 二进制参与。** 证明的是**机制**：

- 两份配置用仓库自带的确定性 CLI 跑通真路由；其中一份用已有 driver key `codex`、
  另一份用 `claude`，只为证明"引用真源 key"的形状，不代表接了对应厂商的工具；
- 若将来要接 T3 Code 这类外部 CLI：写一份 `plugin.yaml`（`cli` 指向该可执行文件、
  `outputFormat`/`textFields` 描述其输出、`provider.driver` 引用一个描述它的 driver key）
  + 一份 `manifest.json` 注册 shim，**adapter 脚本与宿主源码零改动**；
- 门禁会挡住三种"假接入"：野 driver 引用、配置指向不存在的 CLI、adapter 被夹带工具名；
- 若某工具确实需要新事件类型或宿主侧新权限，那是**另一次显式评审的宿主改动**，
  不属于本零改动模板的承诺范围。

## 7. 零宿主改动证明

```bash
git diff HEAD -- core/src app/src agentNode/src/main agent-contract/src/main \
    orchestration/src/main composeApp/src/main desktopApp/src/main
# → 空（exit 0，无任何输出）
```

本轮新增仅：示例模板/配置（examples/）、门禁工具（tools/）、一个**测试**文件
（`agentNode/src/test/.../CliAdapterTemplateSpikeTest.kt`，非生产源码）、文档与三处同源登记。
P0 bot 契约、orchestration、现有 7 家 driver-specs 均未改动。

## 8. 三处同源与提交完整性

- 门禁登记：AGENTS.md §1 + §2.1、README「质量门禁与验证」、`.github/workflows/ci.yml`
  均含 `:pluginAdapterGate :pluginAdapterGateSelfTest`；
- 根 `build.gradle.kts` apply `tools/plugin-adapter-gate.gradle.kts`；
- 一键入口 `tools/plugin-adapter-apply.sh` = 两门禁 + 端到端 spike；
- 提交自检（提交后执行）：`git ls-tree -r --name-only HEAD` 必含
  `tools/plugin-adapter-apply.sh`、`tools/plugin-adapter-gate.py`、
  `tools/plugin-adapter-gate.gradle.kts` —— 前几轮曾漏 `git add` 三次，这是针对那次的钉子。
