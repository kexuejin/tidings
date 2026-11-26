# N4c：界面资产对齐（新 Web UI 设计门禁 + spec 投影核对 + 屏幕语义对齐）证据

> task-37，分支 `refactor/n4c-assets`（基于主线 `2bd1e7af`）。
> 用户裁决：新桌面界面方向对、不重画；旧 Compose 九屏移动端保持不动；智能体专属控制台删除、
> bot 降为插件。本任务只修**周边设计资产**的真不一致。
> 证据口径：文字入库、截图不入库。

---

## 1. 旧紫色：不是残留，是代码投影（裁决 A）

任务描述原说 `design-spec.json` 有 4 处旧紫色 `#6B4EE6`/`#8B5CF6` 要清掉。核查后向 lead 澄清并获采纳方案 A：**不清、不改、不删**，理由如下：

| spec 位置 | 值 | 权威来源 | 消费点 |
|---|---|---|---|
| `tokens.colors.agentAccent` | `#6B4EE6` | `Accents.kt:121 RelayLightAccents.agentAccent` | 13 处（spec `usage` 实测） |
| `tokens.colors.accentGradientEnd` | `#8B5CF6` | `Accents.kt:123 RelayLightAccents.accentGradientEnd` | 1 处（`AgentCards.kt`） |
| `tokens.colorsDark.accentGradientEnd` | `#8B5CF6` | `Accents.kt:137 RelayDarkAccents.accentGradientEnd` | 同上 |
| `prototypeOnly.agentAccent.light` | `#6B4EE6` | 手写说明，`status=adopted`、`where` 指向 `Accents.kt` | 说明性条目 |

**这些是 agent 消息的视觉强调 token，不是旧主色残留**：主色 `RelayPrimary` 早已是 `#2D6A4F`
（`Color.kt:10`），spec 的 `tokens.colors.primary` 也是 `#2D6A4F`。bot 降为插件是**架构决策**
（没有专属控制台/大脑），但 bot 作为群成员，其消息与卡片用紫色强调是**合理的 UI 视觉**，
两者不冲突；移动端保持现状是用户裁决。

**投影对拍实测**（`design_contract.read_code_tokens` 直接比）：

```
colors   spec 47 / code 47 / diff {}
colorsDark spec 47 / code 47 / diff {}
#6B4EE6 → code agentAccent（light）
#8B5CF6 → code accentGradientEnd（light + dark）
```

`./gradlew :designSpecDrift` 绿：spec 没有自己手写的游离色值（投影段逐键与代码相等）。
只改 spec 紫色会让这道门红；改 Accents.kt 会改移动端视觉并越出写作用域——两条都不做。

**新 Web UI 完全不含紫色**：`desktop-native/ui/src/theme.css` 只声明 Color.kt 对齐的茶绿/中性色，
下面的门禁会把它对拍到权威声明集并阻止任何另立色值（含注入的旧紫）。

---

## 2. 设计门禁覆盖新 Web UI（"测试绿 ≠ 测到了"的翻版）

### 2.1 色值门禁：复用 `check-design-palette.py --css-vars`

过去这条门只扫 `prototype/relay.html`，桌面 Web UI 的 `theme.css` 一概没验到。现在同一条门
多扫 `desktop-native/ui/src/theme.css`，三条判据：

1. `:root` 里的色值必须在 `Color.kt`/`Accents.kt` 权威声明集里（不许另立色值）；
2. 规则体里不许硬编码色值，只能用 `:root` 变量（或 `:root` 已声明过的同值）；
3. `var(--x)` 不许指向未定义且无兜底的变量；`:root` 颜色变量必须在深色块覆盖
   （两态刻意同值的品牌/状态色逐条列入白名单并写理由，与原型 `--chrome-bg` 同口径）。

**没新增门禁任务**（仍走 AGENTS §1 已有的 `python3 tools/check-design-palette.py --css-vars`），
因此三处门禁清单的任务集合不变（21 条，见 §5）。新 UI 入场时输出：
`[css-vars] desktop-native/ui/src/theme.css：63 个权威声明色 … 共 0 项`。

### 2.2 中文门禁：把 Web 侧接进 `designLocaleParityGate`

过去没有任何中文门扫到 `desktop-native/ui/src/*.ts`：`cjkLiteralGate` 只收 `.kt`，
`design-locale-parity.py` 只收 `composeResources/*.xml`。新增 `tools/design-web-cjk-gate.py`
（复用后者的 `CJK_RE`，不另立正则），从 `:designLocaleParityGate` 的同一 doLast 里调用，
**不新增门禁清单条目**。口径是棘轮：新源入场冻结存量（基线 4 文件 / 597 处，
`tools/design-web-cjk-baseline.txt` 写明理由），**新增一处即红**，迁 Web i18n 后自然缩小。

**Web i18n 方案（如实标注，尚未实现）**：新 UI 当前没有 i18n 层，存量中文被冻结而不是
被判绿；后续按 `i18n.ts` + `t('key')` 逐屏迁出，基线只降不升，门禁保证不会倒退。
本任务不重画已做对的新界面，故未改 UI 文案。

### 2.3 反向验证（注入坏输入变红、移除变绿）

| 注入 | 门禁 | 结果 |
|---|---|---|
| `theme.css` 末尾加 `.n4c-probe { color: #6B4EE6; }` | `check-design-palette.py --css-vars` | red：`theme.css:97 硬编码色值 #6B4EE6 未走 :root 变量`（exit 1）；移除后 exit 0 |
| `relay-catalog.ts` 加 `export const probeLabel = "新增硬编码中文探针"` | `design-web-cjk-gate.py --check` | red：`relay-catalog.ts: 硬编码中文 2 → 11（新增 9 处）`（exit 1）；移除后 exit 0 |
| 量具自检（内存注入） | `--self-test` | 旧紫 ×2 / 死变量 / 深色漏覆盖 / 新增中文 / 新文件全部报红，干净输入放行 |

两次真实文件注入都**已回滚**，`git status --short` 对这两个文件为空。

### 2.4 扫描根同步的诚实边界

AGENTS §2.7-4 点名的四份注释门禁根清单（`construction-trace.py`、
`construction-trace-gate.gradle.kts`、`stale-comment-ref.py`、`cjk-literal-gate.gradle.kts`）
**未在本任务写作用域内**（task-37 写作用域是 `tools/design-*` 等），故没有改它们。
新 Web UI 由上面的两把设计门覆盖；这四份清单仍只收 Kotlin，桌面 Web UI 的注释类痕迹
（日期/行号引用）目前**没有**对应门禁——这是"未验到"，不说成通过。若后续要补，
需要单独授权扩写作用域同步四份清单。

`designTokenUsageGate`（`.dp`/`fontSize` 欠债）与 `designStateSlotGate`（`@Preview` 覆盖）
对 TS/CSS 没有对应概念，**不硬套**；桌面 Web UI 的间距/字阶由 `theme.css` 与 N4b-3
无障碍树证据约束，不冒充这两把门已经覆盖。

---

## 3. 六屏 ↔ 九屏语义对齐

见 [2026-11-20-n4c-screen-alignment.md](2026-11-20-n4c-screen-alignment.md)：逐屏映射表、
Compose 独有屏（Nodes/Scan/Search 移动端保留，Web 暂未提供）、Agents/Automation 控制台
按裁决删除且不在 Web 复活。结论：**领域模型同源（Rust 核心类型/帧/控制面命令），外壳各平台独立**。

---

## 4. 五道闸自检

| 闸 | 落实 | 结果 |
|---|---|---|
| 闸1 量具自检 | `--self-test` 覆盖旧紫/死变量/深色漏覆盖/新增中文 | ✅ |
| 闸2 输入完备 | 主题 CSS/判据源/中文基线缺失即 error（空集不是通过） | ✅ |
| 闸3 过程审计 | 本证据 + spec 投影对拍读数 + 基线理由 + 提交信息写为什么 | ✅ |
| 闸4 输出判据 | 门禁全集绿；三处清单集合相等；spec 投影零 diff | ✅ |
| 闸5 反向验证 | 真实文件注入紫/中文均红，回滚后绿，工作树干净 | ✅ |

---

## 5. 门禁清单三处同源与验证命令

`AGENTS.md §1` / `README.md 质量门禁与验证` / `.github/workflows/ci.yml` 任务集合相等，
**21 条**（本任务未增删门禁任务，只扩展既有两把门的扫描范围）。用与
`GateListSyncGuardTest` 相同的抽取规则复算，三处差集为空。

```bash
python3 tools/check-design-palette.py --self-test   # Web CSS 量具自检全过
python3 tools/check-design-palette.py --css-vars    # 原型 + Web 主题均通过
python3 tools/design-web-cjk-gate.py --self-test    # 中文棘轮量具自检全过
python3 tools/design-web-cjk-gate.py --check --root .
./gradlew :designSpecDrift :designLocaleParityGate --continue
#   BUILD SUCCESSFUL
```

---

## 6. 诚实边界

- 旧紫色的"保留"依据 lead 裁决 A：它们是 `Accents.kt` 的 agent 专属视觉 token 的忠实投影，
  不是旧主色残留；主色早已 `#2D6A4F`。
- Web i18n 尚未实现，存量中文是**冻结基线**不是"已通过"；后续需逐屏迁 `t()`。
- 四份注释门禁根清单因写作用域未改，桌面 Web UI 的注释类痕迹未受门（见 §2.4）。
- 未重画任何已做对的新界面，未删任何 Compose 屏，未另立色值；本次只动工具、基线、证据
  与 AGENTS 说明。
- `:jlinkModulesGate` 在完整门禁链里红：`desktopApp:createDistributable` 报缺 luciola
  native dylib（本机未 stage，与本改动无关；AGENTS §1 前置条件不满足）。本次 20 条门禁
  （除它）`BUILD SUCCESSFUL`，**未验到 ≠ 通过**。
