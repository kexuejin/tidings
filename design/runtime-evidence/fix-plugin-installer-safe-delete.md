# 批3·P1-4 修复证据：PluginInstaller 的递归删除改走 NOFOLLOW 安全遍历

> 来源：`design/runtime-evidence/DEEP-REVIEW-2026-11-25C.md` §3「P1-4【血泪禁令】`PluginInstaller.kt:70/84/96` 三处 `deleteRecursively()`，已亲自核实」。
> 工作树：`refactor/ra-orch` @ 46dd5979（与 main 同步），未新建 worktree、未合并 main。本次改动只碰 PluginInstaller、它的测试、本证据。

## 1. 三处根因（逐条）

| 位置 | 原调用 | 触发面 | 为什么会伤到宿主 |
|---|---|---|---|
| 重装删旧目录（原 `:70`） | `if (targetDir.exists()) targetDir.deleteRecursively()` | 用户点「重装」 | `plugins/<pluginId>` 是磁盘上的目录，插件或从别处拷进来的目录可在其中放一个指向真实 `$HOME` 的目录软链。`File.deleteRecursively()` 用 `listFiles()` 遍历，遇到目录软链会把它当普通目录下钻，逐个 unlink 目标里的真实文件（§2.8 真身：58ms 内 298 次 unlink + 189 次 rmdir）。原来的 `exists()` 前置也挡不住断链软链（`exists()` 跟随链接，断链返回 false，但后续 `copyRecursively` 仍会撞上它）。 |
| `finally` 清临时目录（原 `:84`） | `tempExtractDir.deleteRecursively()` | 每次安装结束（成功/失败/Zip Slip 拒装都走） | 该目录虽由 `File.createTempFile` 创建，内容来自不可信 ZIP。Zip Slip 守卫只保证解压落在根内，不保证根内没有链接形状；§2.8 的禁令是按「临时目录清理」这个动作下的，不因目录是自己建的就豁免。三处里它执行频率最高。 |
| 卸载删目标（原 `:96`） | `return targetDir.deleteRecursively()` | 用户点「卸载」 | 与重装同源，且卸载是用户主动触发的高频入口。返回值语义（删成功 true）必须保留。 |

共同根因只有一条：标准库递归删除**跟随符号链接目录**。修复不是「先摘顶层链接」——顶层白名单在二级目录挂载下早已翻过车（§2.8），必须整棵树 NOFOLLOW 遍历。

## 2. 范式选择与取舍（写进证据）

- **已核实范式**：`WorktreeSandboxExecutor.deleteArtifactsSafely()`（companion object 内的 `internal` 方法）——不传 `FOLLOW_LINKS` 的 `Files.walkFileTree()`，`visitFile` / `postVisitDirectory` 对每个条目 `Files.deleteIfExists()`，`visitFileFailed` 尽力删不中断，末尾只对根做一次 `deleteIfExists()`；链接本体当文件删、遍历不下钻、范围是整个目标树。
- **选 (b) 就地内联同款 helper（`PluginInstaller.deleteSafely`）**，不选 (a) 提共享工具。理由：范式住在 `WorktreeSandboxExecutor` 的 companion object 里，是一段绑定沙箱语境（`.sandbox-home` / 嵌套挂载）的实现，且它自己的两条反向钉直接调用 `WorktreeSandboxExecutor.deleteArtifactsSafely()`。提公共 util 必须同时改沙箱生产码与那两条测试调用点，波及面大于本次修复；任务约束明确「波及面大就选内联，别硬重构」。
- **抵消重复风险的办法**：三处清理调用**同一个** `deleteSafely` helper（没有第二份实现漂移的余地），新增反向测试直接打这个 helper，另有一条源码守卫钉住「三处调用点、活代码零 `deleteRecursively`」。因此内联不等于三份拷贝。
- **语义细节**：重装处删掉了 `if (targetDir.exists())` 前置，直接调 `deleteSafely`——helper 自己用 `Files.exists(root, NOFOLLOW_LINKS)` 判存并会删断链本体；卸载处 `return deleteSafely(targetDir)`，保留原来的布尔语义，且只有在最终根确实不存在时才报成功（不假绿）。

## 3. 反向验证读数

1. **先把旧行为放回去测新钉**（§4 纪律）：把重装、卸载两处临时还原成 `deleteRecursively()`，定向跑 3 条新用例，全部红：
   - `uninstallDoesNotFollowSymlinksIntoHostSecretDir` → `host-secret.txt 绝不能被软链下钻删除`
   - `reinstallDoesNotFollowSymlinkIntoHostSecretDir` → `host-secret.txt 绝不能被下钻删除`
   - `installerHasNoRecursiveDeleteInLiveCode` → `PluginInstaller 活代码里出现 deleteRecursively`
   随后按备份逐字节恢复（sha256 `7277cc8d…` 前后一致），重跑全绿。反向读数证明新钉确实能区分对错，不是假绿。
2. **新增 4 条钉子**（均在 `PluginInstallerTest`）：
   - 卸载：插件目录里放顶层 `evil-top` 与二级 `config/evil-nested` 两条软链指向外部 `host-secret` 目录；断言软链本体被删、宿主目录与 `host-secret.txt` 内容完好。
   - 重装：装一次后塞软链，再装同名新包；断言软链本体被删、宿主文件完好、新包 `main.py` 正常落盘。
   - 临时目录：`deleteSafely` 直接打一个伪装成解压目录的夹具（顶层 + 嵌套软链），断言宿主文件完好。
   - 源码守卫：`GuardSourceScan.stripComments` 剥注释后，`deleteRecursively` 零命中、`deleteSafely(targetDir)` 恰好 2 处、`deleteSafely(tempExtractDir)` 恰好 1 处。
3. **全套测试**：`:agentNode:test` 715 用例，0 失败，1 跳过（原生库未找到的既有 skip），含上面 4 条新钉与 `WorktreeSandboxExecutorTest` 原有的 2 条 NOFOLLOW 反向钉。`PluginInstallerTest` 定向 11 条全绿。
4. **门禁全集**：AGENTS §1 的 34 个门禁任务（含 `cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` / `envDependentTestGate` / `plugin*` / `orchestrator*` 等）带 `--continue` 全部 `BUILD SUCCESSFUL`；`python3 tools/unused-imports.py --check` 与 `python3 tools/check-design-palette.py --css-vars` 均 OK。没有重刷任何基线。
5. **全仓生产源码扫描**：剥注释后扫 `src/main` 与 `src/*Main`，`deleteRecursively(` 只剩 1 处——`MergeBaseRef.kt` 的 `runCatching { tmpDir.deleteRecursively() }`。该临时目录由方法自己创建，期间只写入 git 的 `index` 普通文件，不接纳插件/任务产物；属于「明确安全场景」，按任务约束**如实列出、不越界改**。`PluginInstaller` 与 `WorktreeSandbox` 的活代码均为 0 命中。测试夹具里的 `deleteRecursively()` 不在本次范围内（不改、不算生产命中）。

## 4. 诚实边界（未修 / 读不到的部分）

- **基线红**：默认 PATH 下 `:agentNode:test` 有 1 条既存失败——`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（期望 `UNKNOWN`、实得 `AUTHENTICATED`）。该用例把裸名 `agy` 交给真实 PATH，而本机用户级 bin 目录装了 `agy`。在未改动的 `main` @ 46dd5979 单独跑同一条同样红，与本次改动无关；按「基线红如实标注」保留，未修改该用例或环境配置。第 3 节的 715/0/1 全绿读数是在**从 PATH 中移除本机用户级 bin 目录**后取得，环境差异已在此写明，不冒充默认环境全绿。
- **`:84` 的直接注入限制**：`tempExtractDir` 由 `File.createTempFile` 在系统临时目录随机生成，测试无法在解压前放入软链；当前 `safeExtractZip` 也只写普通文件（ZIP 条目不会变成软链）。因此该处不是「测试里真的塞了软链再触发 finally」，而是「finally 与其它两处共用同一 helper + helper 被直接反向钉 + 源码守卫钉住三处调用点」。不把间接覆盖说成直接覆盖。
- **未越界**：未改 bot 身份 / wire key / 判据层 Rust / 生产 decider / 其它 P1；未改 `WorktreeSandboxExecutor` 及其测试；未合并 main；无新依赖。
- **兼容性**：只替换删除实现，不改变安装/卸载的结果形状或 `PluginInstallResult` 的字段；旧插件目录里的正常文件与目录照常删除，含软链时行为由「跟着删宿主」变为「只删链接本体」。
