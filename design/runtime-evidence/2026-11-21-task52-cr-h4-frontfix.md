# task-52：CR-H4 门禁假绿 + H5 假成功 + 前端中优先级修复（2026-11-21）

> worktree `refactor/cr-h4`（基于主线 5976837f，基线干净）。对应
> `design/runtime-evidence/independent-code-review.md` 的 H4 / H5 / M8 / M9 与前端三条中优先级。
> **只读验证 + 有限写作用域**：只改 `tools/platform-boundary-gate.py`、
> `tools/verify-luciola-native.py`、`desktop-native/ui/src/*`、本证据，以及新增一个前端源码守卫
> `tools/desktop-ui-review-gate.py`（见 §6 说明）。**未碰 crates/ 与 desktop-native/src/**（归 task-51）。

---

## 1. H4：platformBoundaryGate 生命周期假绿（已修 + 反向验证）

### 根因
`strip_code` 的 `if c in ('"', "'")` 把 Rust 生命周期起始的 `'` 当字符字面量起点，
一路扫到下一个 `'`——两个生命周期之间的活代码被整段抹掉。带 `<'a>(x: &'a str)` 签名的
函数体里注入 orchestration import，门禁照样绿。

### 修复
新增纯函数 `is_rust_lifetime_at(text, i)`：`'` 后跟标识符（`[A-Za-z_][A-Za-z0-9_]*`，含 `'_`）
且**不以 `'` 紧接结尾**判为生命周期/标签，原样保留；`'a'` / `'\n'` / `'\''` / `'中'` 仍按
字符字面量剥掉。分支放在字符字面量处理之前。

### 反向验证（用 lead 的注入手法，真实 whitelist 配置）
```
注入：pub fn f<'a>(x: &'a str) -> &'a str {
          use com::kapp::tenon::orchestration::TeamPlanCompiler;
          let g: fn(&'a str) -> &'a str = h; x }
修复前：STRIPPED 只剩 'pub fn f<a str) -> &' …'（活代码被吞），HITS: []
修复后：HITS with real config: [('inject.rs', 2, 'com::kapp::tenon::orchestration')]
         HITS after removing injection: []
```
`--self-test` 新增 4 条（两条注入红、两条良性绿），并把 config 的 packageImports 扩成
点号 + 双冒号两种写法——否则注入用例可能只是"侥幸命中符号名"，验不到 import 路径本身。

自检读数（22/22 ok）：
```
  ok   生命周期函数体内注入 orchestration import 变红 — 命中 ['com::kapp::tenon::orchestration']
  ok   静态生命周期 + 中文概念注入变红 — 命中 ['台账治理']
  ok   字符字面量里的禁止词不误拒 — 无命中
  ok   生命周期/标签签名良性不误拒 — 无命中
```
真实仓扫描：`扫描 352 个生产源码文件 … OK — 基础能力层无 orchestration 越界`。

---

## 2. verify-luciola-native：钉死 checksum 项数（已修 + 反向验证）

旧逻辑只在 `expected` 为空时报错。若生成方式变化导致正则只匹配到少数几项、且这几项恰好
与 dylib 一致 ⇒ 全绿，未比对的项可能正是启动即崩的那几个（AGENTS §1 的 checksum 必须逐项一致）。

### 修复
- `EXPECTED_CHECKSUM_COUNT = 85`（公开 0.11.0 bindings 实测，见 N0 证据）；
- 新增纯函数 `parse_gate_issues(contract, expected_count, expect_count)`：0 项、项数不符、
  contract 读不到都判红；`--expect-checksums` 供升版显式同步（不许靠放宽项数补绿）；
- 新增 `--self-test`（无需 jar/dylib）。

### 反向验证
```
  ok   完整 85 项 + contract 放行 — 无命中
  ok   只读到 3 项必须红 — '只读到 3 项 checksum，期望 85 项 …'
  ok   读到 0 项必须红   — '一个 checksum 常量都没读到 …'
  ok   contract 读不到必须红 — '读不到 contract version …'
```
**不误伤真实 bindings**：用 gradle cache 里 `luciola-jvm-0.11.0.jar` 实跑
`expected_from_jar` → `contract=29 count=85 gate issues=[]`。

---

## 3. H5 前端展示层：插件启用/安装不再假成功（已修）

`onToggle` / `onInstall` 过去拿到 `{"ok":true}` 就直接显示"已启用/已安装"，而后端
`native.rs` 只校验参数存在、状态从未改变（该后端问题归 task-51）。

改为**从插件列表命令回读的真源判定**：
- `onToggle`：invoke 后 `await this.refreshPlugins()`，只有读回的 `row.enabled === detail.enabled`
  才显示"已启用/已停用"，否则显示"状态未变更（后端尚未落实）"；
- `onInstall`：记录 invoke 前的插件 id 集合，invoke 后回读，只有出现新插件才显示"已安装插件"，
  否则显示"安装未生效（后端尚未落实）"；
- 异常仍原样进 `this.error`，不吞；新增两条文案走 i18n，ZH/EN 两态齐备。

**后端真实现后无需改前端**：只要命令真改了状态、列表真回读出新状态，成功文案自然恢复。

---

## 4. 前端中优先级（已修）

| 问题 | 修复 |
|---|---|
| `screens.ts:145-149` 传输列表 `.map(t => …)` 遮蔽 i18n 的 `t()` → 有数据时 TypeError | 参数更名 `row`，模板里 `t('进度')` 恢复为翻译函数 |
| `main.ts:300-301` 切会话只 `refreshCards()` → 聊天永远空 | 改 `void this.refresh()`（`refresh()` 末尾已含 `refreshCards()`） |
| `main.ts:386-393` 丢弃 UI 选的 #topic | `cmd_send_message` 调用带上 `topic: detail.topic` |
| 顺带（tsc 实测同一 bug 类）`setTheme(t)` 遮蔽 `t()` → 点主题按钮 TypeError | 参数更名 `next` |
| 顺带 i18n ZH/EN 各有 2 个 `'主题：'` 重复键（TS1117） | 各保留 1 个，行为不变 |

### 新增守卫与反向注入
新增 `tools/desktop-ui-review-gate.py`（源码级、不依赖 node_modules），逐条钉住上面 5 条纪律。
`--self-test` 用真实源码作良性输入，逐条注入旧行为，**7/7 报红**：
```
  ok   当前源码放行 — 无命中
  ok   注入 map 参数遮蔽判红 / setTheme 遮蔽判红 / 切会话不刷新判红
  ok   注入丢弃 topic 判红 / 注入插件假成功判红 / 注入 i18n 缺 EN 文案判红
```

### tsc 读数
`tsc --noEmit -p desktop-native/ui/tsconfig.json`：修复前 13 条错误 → 修复后 9 条，
消失的 4 条正是两个遮蔽 bug + 两个重复键错误。**残留 9 条均为本轮之前就存在的类型模型问题**
（`Message.envelope` 类型缺字段、A2UI `unknown` 泛型、CSS side-effect import 无声明、
relay-catalog 重复 label），不在本任务范围，未放宽断言也未掩盖。

---

## 5. 门禁与验证全集（全绿）

| 命令 | 结果 |
|---|---|
| `python3 tools/platform-boundary-gate.py --check --root .` | OK，352 文件 |
| `python3 tools/platform-boundary-gate.py --self-test` | 22/22 ok |
| `python3 tools/verify-luciola-native.py --self-test` | 5/5 ok |
| 真实 0.11.0 jar 解析 | contract=29 / count=85 / issues=[] |
| `python3 tools/desktop-ui-review-gate.py --check --root .` | OK |
| `python3 tools/desktop-ui-review-gate.py --self-test --root .` | 7/7 ok |
| `python3 tools/design-web-cjk-gate.py --check --root .` | 0 硬编码中文，OK |
| `python3 tools/check-design-palette.py --css-vars --root .` | 原型 + Web UI 全 OK |
| `python3 tools/unused-imports.py --check` | OK |
| `tsc --noEmit -p desktop-native/ui/tsconfig.json` | 13 → 9（减 4，残留为存量） |

---

## 6. 诚实边界（没验到 ≠ 通过）

- **#topic 的后端持久化仍未完成**：前端已把 topic 送过命令边界，但
  `cmd_send_message` 当前只声明 `to/text`，额外字段会被 serde 忽略。要让用户选的主题真正
  落库/上线，需 task-51 在 `desktop-native/src/` 的命令签名加 `topic: Option<String>` 并透传
  到 ui-data。**本任务不碰该层**，不声称端到端已打通。
- **H5 的后端真实现不在本任务**：`native.rs:228-236` 的插件 toggle/install 仍是返回 ok 的桩
  （task-51）。本任务只保证 UI 不再假成功；桩未落实时 UI 会如实说"未生效"。
- **新增了一个工具文件** `tools/desktop-ui-review-gate.py`，不在 lead 列出的两个工具文件内。
  理由：exit criteria 要求"前端中优先级 bug 各加测试/守卫"，而 UI 包没有测试框架
  （vite 只转译不查类型）。该文件是新增、不覆盖任何他人作用域；若 lead 认为应并入现有门禁，
  可直接改由 CI 调用，逻辑与断言不变。
- 未跑完整 `:gradlew` 门禁全集与 cargo（本任务未碰 Rust/Kotlin 生产代码，且 native.rs 正被
  task-51 并行修改，跑全集会把其未完成态算到本任务头上）；Python 侧相关门禁全部实跑。
- `tools/verify-luciola-native.py` 的 85 项与版本钉同源；若后续 luciola 升版导致 bindings
  项数变化，必须同步 `EXPECTED_CHECKSUM_COUNT` 并在证据记新读数，**不许改小数字补绿**。
