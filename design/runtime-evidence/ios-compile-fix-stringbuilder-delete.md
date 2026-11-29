# iOS 编译阻断修复：commonMain 的 StringBuilder.delete

> 独立修复一件事：`:app:compileKotlinIosSimulatorArm64` 因 commonMain 一行 JVM 专有
> `StringBuilder.delete` 报 `Unresolved reference 'delete'`。不改协议、身份、判据层、
> 生产 decider；只改一处调用写法、一道门禁的量具与本报告。

## 1. 根因与漏网路径

| 项 | 读数 |
|---|---|
| 起点 | `main` @ `4179c233`（本地验证基线，工作树干净） |
| 缺陷点 | `app/src/commonMain/kotlin/com/kapp/tenon/domain/QuestStreamHub.kt:234` |
| 原写法 | `if (cut <= 0) st.pending.clear() else st.pending.delete(0, cut)` |
| 症状 | Kotlin/Native 的 `StringBuilder` 没有 `delete(start,end)`（这是 `java.lang.StringBuilder` 的方法），iOS 编译期 `Unresolved reference 'delete'` |
| 为什么 JVM 侧全绿 | JVM / Android / 桌面的 `StringBuilder` 就是 `java.lang.StringBuilder`，方法存在；`:app:jvmTest`、`:commonJvmApiGate` 都不编 iOS，看不到这一行在非 JVM 目标上的缺失 |

`commonJvmApiGate` 先前没抓到，是因为旧 `tools/common-jvm-api-guard.py` 的 `RULES`
只列了 `java.*` 包引用、`putIfAbsent` / `merge` / `computeIfAbsent`、`@JvmName` /
`@JvmStatic` / `synchronized` / `String.format` 等**符号/包名**形态。这里漏的是
一个**方法名**：`StringBuilder` 类型本身在 Kotlin/Native 存在（所以没有 "Unresolved
reference StringBuilder"），缺的只是它身上的 JVM 专有可变方法。旧规则里既没有
`.delete(` 也没有 `StringBuilder.delete` 签名，因此基线门禁给出的是真绿（它确实没
覆盖这一类），而不是假绿；缺口在**判据覆盖面**，不在执行。iOS 编译又不在收工清单
里，于是这个缺口可以一直躺到有人真编一次 iOS 才暴露。

## 2. 修法

`:228–:233`（UTF-8 字节预算、切点避开代理对）**一字未动**，只替换 `:234`：

```kotlin
if (cut <= 0) st.pending.clear() else {
    val kept = text.substring(cut)
    st.pending.clear()
    st.pending.append(kept)
}
```

`text` 是 :230 已经取好的 `st.pending.toString()`；`substring` / `clear` / `append`
都是 commonMain 可用 API。语义与 `delete(0, cut)` 完全一致：保留 `[cut, length)`，
先清空再写回；`cut <= 0` 分支仍走原来的整段清空。没有改变字节预算、切点规则、
seq、环形缓冲或任何协议字段。

门禁同步补判据：`tools/common-jvm-api-guard.py` 新增 `scan_sb_deletes()`，只把
**能证明接收者是 StringBuilder** 的 `.delete(` / `.deleteCharAt(` 判红——同文件里
`val x = StringBuilder(...)` 或 `x: StringBuilder` 绑定出的名字，以及
`StringBuilder(...).delete(...)` 直接构造接收者。`composeApp` 里合法的
`controller.delete(task.id)`（`AutomationController`）和其它文件注释里的
`remarks.delete(nodeId)` / `profileConfirmationOnly.delete(nodeId)` 不会被误伤。
允许清单机制不变（逐文件逐签名，写理由且判陈旧）。

量具自检：`python3 tools/common-jvm-api-guard.py --self-test`，在临时目录走正式
`scan()` 的文件遍历与剥注释路径，7 条全过（见 §4）。

## 3. iOS 编译实测读数

所有命令在本机 `main` 工作树实跑（Kotlin/Native 工具链 `~/.konan` 已就绪，Xcode
已安装），没有跳过任务：

| 命令 | 结果 |
|---|---|
| `./gradlew :app:compileKotlinIosSimulatorArm64`（修复后首跑） | `BUILD SUCCESSFUL in 18s`；`8 actionable tasks: 3 executed, 5 up-to-date`；`:app:compileKotlinIosSimulatorArm64` 实跑 |
| `./gradlew :app:compileKotlinIosSimulatorArm64 --rerun-tasks`（恢复后强制重编） | `BUILD SUCCESSFUL in 8s`；`8 actionable tasks: 8 executed`——排除「UP-TO-DATE 冒充绿」 |
| `./gradlew :composeApp:linkDebugFrameworkIosSimulatorArm64 :commonJvmApiGate :app:jvmTest --continue --max-workers=1` | `BUILD SUCCESSFUL in 5m 46s`；`30 actionable tasks: 13 executed, 17 up-to-date`。framework 链接任务实际执行；`:commonJvmApiGate` 输出 `[common-jvm-api] OK — 扫描 674 个 common 文件，0 处 JVM 专有 API（允许清单 4 条）` |
| `:app:jvmTest`（XML 汇总） | 187 个 `TEST-*.xml`，1139 tests / 0 failures / 0 errors / 0 skipped；其中 `QuestStreamHubTest` 7/7 通过——不回退 |

编译输出里余留的 `w:` 全是仓库既有 warning（MessageStore 的 Elvis、Compose 的
deprecated API、cinterop 的 unchecked cast 等），与本次改动无关；没有新增 error。

## 4. 反向钉（红→绿→红→绿）

1. **修复前（注入旧写法 / 就是 HEAD 的原行）**：
   - iOS 编译：`e: file:///…/QuestStreamHub.kt:234:58 Unresolved reference 'delete'.`，
     `BUILD FAILED in 6s`，exit 1。
   - 扩充后的 guard：`[common-jvm-api] FAIL … [StringBuilder.delete] … if (cut <= 0)
     st.pending.clear() else st.pending.delete(0, cut)`，exit 1。
   - 这一步同时证明：**旧门禁规则确实抓不到**（补充规则前同一份源码 guard 为绿），
     新规则是这次真正补上的覆盖面。
2. **恢复修复**：guard 回到 `OK — 674 files / 0 offenders`；iOS 编译回到
   `BUILD SUCCESSFUL`（再以 `--rerun-tasks` 强制全量重编确认 8/8 任务实跑）。
3. **量具自检（永久反向钉，随仓库留存）**：

```
  ok   注入真实缺陷 st.pending.delete(0, cut) 变红 — 命中=['StringBuilder.delete']
  ok   恢复 substring/clear/append 变绿 — 无命中
  ok   StringBuilder(...).delete(...) 直接构造变红 — 命中=['StringBuilder.delete']
  ok   StringBuilder 形参 .deleteCharAt(...) 变红 — 命中=['StringBuilder.deleteCharAt']
  ok   合法 controller.delete(id) 不误拒 — 无命中
  ok   MutableList.removeAt 不误拒 — 无命中
  ok   注释与字符串里的 .delete( 不误拒 — 无命中
commonJvmApiGate 量具自检全过
```

## 5. 诚实边界

- 只编译了 `iosSimulatorArm64` 目标；**没有**编 `iosArm64`（设备目标）、没有跑 iOS
  模拟器或真机。修复本身是纯编译期 API 替换，行为由现有 JVM 单测覆盖；真机日志流
  表现不在本次证据范围内。
- 没有为 `trimPendingLocked` 的字节预算新写专门单测：`:228–:233` 未改，`:234` 是
  等价替换，既有 `QuestStreamHubTest` 7 项与全量 `:app:jvmTest` 1139 项构成不回退
  证据。若以后要单独钉字节预算/代理对，应新增可注入的纯函数测试，不要用 64 KiB
  输入去赌 100ms 合批节拍。
- guard 的接收者判定是**同文件绑定**的启发式：若 StringBuilder 经跨文件别名、
  `Any` 容器或反射取出后在一个没有 `StringBuilder` 绑定的文件里调用 `.delete(...)`，
  静态门禁看不见；这类只能靠真编 iOS。门禁的定位仍是「便宜的早期预警」，不取代
  编译（与工具头部说明一致）。
- 未改 bot 身份 / wire key / 协议白名单 / Rust 判据层 / 生产 decider；无协议兼容
  后果，无需两端同版本发布。
- 证据文件是文字读数，截图/日志临时文件留在 `/tmp`，未入库。
