# 两处门禁假绿修复（task-47）证据

> 分支 `refactor/gate-falsegreen-fix`（基于主线 `2bd1e7af`）。独立验收发现的两处工具级假绿：
> 实现与底层不变量都正确，**门禁/守卫没测到关键点**。按本仓纪律：
> 「门禁必须能区分对错」——注入坏输入必须红，恢复必须绿。
> 只修工具/守卫，**未改被测实现**（RelayDatabase.sq 与 CodecMsg.kt 最终均 `git status` 干净）。

---

## FAIL-1：FTS Rust 源码守卫假绿

**根因**（lead 与 verifier 已核实）：`crates/persist/src/lib.rs` 的
`kotlin_sql_source_keeps_all_three_fts_guards` 用裸 `sql.contains("WHEN old.text IS NOT new.text")`。
该串在 `RelayDatabase.sq` 出现 **2 次**：L47 注释 + L99 真 trigger。
verifier 只删 L99 真 clause、留 L47 注释 ⇒ 守卫仍绿。

**修复**：新增 `strip_sql_comments()` 剥掉 `--` 行注释与 `/* */` 块注释，
所有断言改在剥过的 `live` SQL 上做；AFTER UPDATE 那条还同时锚定
`CREATE TRIGGER message_after_update`，防止别处出现同名 clause 冒绿。
底层 FTS 不变量仍由 C4a Kotlin 测试（读真实 `sqlite_master`）独立覆盖，**未触碰**。

**反向注入读数**（隔离 worktree，改坏 → 跑真守卫 → 恢复 → 验净）：

```
注入：删除 RelayDatabase.sq L99 的 "WHEN old.text IS NOT new.text"，L47 注释保留
$ cargo test -p tenon-persist kotlin_sql_source_keeps_all_three_fts_guards
test tests::kotlin_sql_source_keeps_all_three_fts_guards ... FAILED
panicked at crates/persist/src/lib.rs:220:
  AFTER UPDATE 触发器必须带 WHEN old.text IS NOT new.text（活 SQL；注释不算）
test result: FAILED. 0 passed; 1 failed

恢复后：
test result: ok. 5 passed; 0 failed
```

**过程中自查到的一个量具自身的洞**（如实记录）：第一版 `strip_sql_comments` 在没有
`/* */` 的文件里把整段 SQL 抹成空串，导致"恢复后仍红"——那不是判据变严而是量具坏了。
改成「无块注释时整段保留 + 逐行剥 `--`」后重做注入，才得到上面**精确命中 WHEN 断言**的红。

## FAIL-2：topicWireGate 的 # 校验强度缺口

**根因**：旧判据 `'startsWith("#")' not in body` —— 文件里剩一处即绿。
`CodecMsg.kt` 有 2 处 live：L155 `validateMsg` 入站校验（P0 关键，挡坏帧），
L327 编码器 `takeIf` 净化。verifier 只删 L155、留 L327 ⇒ 门仍绿，**入站校验被摘抓不到**。

**修复**：新增 `function_block(src, signature)` 按花括号平衡取函数体，
**分别锚定** `validateMsg` 与 `groupTextPayload` 两处；缺任一处即报红，
错误信息指名是哪一处。自检新增两条反向用例（只删入站 / 只删编码器）。

**反向注入读数**：

```
注入：删 CodecMsg.kt L155 的 ' || topic.startsWith("#")'，L327 编码器保留
$ python3 tools/topic-wire-gate.py --check --root .
exit=1
FAIL validateMsg 入站校验缺 topic 的 # 前缀/空值/长度判定（只删这一处必须红）

恢复后：
OK — topic 在白名单、校验禁 #、两端对拍测试齐备（协议改动需两端同版本发布）
exit=0
```

---

## 五道闸自检

| 闸 | 落实 | 结果 |
|---|---|---|
| 闸1 量具自检 | `topicWireGate --self-test` 5 条（良性/删白名单/只删入站/只删编码器/缺对拍）全过；FTS 守卫反向注入精确报红 | ✅ |
| 闸2 输入完备 | 函数块取不到 / SQL 读不到即失败；空串strip 的坏量具已自查并修 | ✅ |
| 闸3 过程审计 | 本证据含逐条注入读数与 panic 位置；被测文件恢复后验净 | ✅ |
| 闸4 输出判据 | `cargo test --workspace` **89 passed / 0 failed**；22 条门禁 BUILD SUCCESSFUL | ✅ |
| 闸5 反向验证 | 两处均"改坏→红→恢复→绿"，且红在**正确的断言**上 | ✅ |

## 复现命令

```bash
cd crates && cargo test -p tenon-persist kotlin_sql_source_keeps_all_three_fts_guards
python3 tools/topic-wire-gate.py --self-test
python3 tools/topic-wire-gate.py --check --root .
python3 tools/check-design-palette.py --css-vars
```

## 诚实边界

- 三处门禁清单本任务未增删任务，`AGENTS.md` / `README.md` / `ci.yml` 集合仍相等（23 条）。
- 只修守卫工具，未改 `RelayDatabase.sq` / `CodecMsg.kt` 的被测实现；两个文件注入后已恢复，
  `git status` 对它们为空。
- 原生库不可用时本次 Rust 测试为纯内存/Cargo 用例，未跑真机；89/0 是 workspace 计数，
  不冒充真机验收。
