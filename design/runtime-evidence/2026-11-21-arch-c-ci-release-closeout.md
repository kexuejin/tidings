# ARCH-C：新栈接 CI/release + 旧 desktopApp 退役

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 迁移口径 / 覆盖率与 fallback 率量具
> 已在 3c-2 完整剥离中整体退役（native 库与 bridge 均已从 HEAD 移除）。本文作为
> **历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> task-56，worktree `refactor/arch-c-ci`（基于 `24c1e1cc`）。用户裁决：Tauri 扶正为唯一桌面、
> 旧 Compose `desktopApp` 退役（源码保留不删）、移动端不动。
> 计划依据 `ARCH-CLOSEOUT-PLAN.md §1④⑤`。口径：**未验到 ≠ 通过**。

## 1. 改了什么

- `.github/workflows/ci.yml` 新增独立 `new-stack` job（新栈红了不会被旧栈结论盖住）：
  - `cargo test --workspace`（`crates/`，独立 workspace）；
  - `npm ci` + `npm run build`（`desktop-native/ui/`）；
  - `cargo install tauri-cli` + `cargo tauri build --no-bundle`（`desktop-native/`）。
- `.github/workflows/release.yml`：删除 Compose 的 `packageDmg/packageMsi/packageDeb` 三个 job；
  新增 Tauri 的 macOS/Windows/Linux 三个 bundle job（`cargo tauri build --config 'bundle.active=true…'`）；
  `publish` job 只收 Android APK + Tauri DMG/MSI/DEB。
- `settings.gradle.kts`：`include(":desktopApp")` 保留并加 DEPRECATED 注释——源码与测试仍可编译回归，
  但不再产发布包；新功能只进 `desktop-native/`。移动端模块未动。
- `tauri.conf.json` 里 `bundle.active=false` 是开发态配置；发布时用 workflow 的 `--config` 显式打开
  并指定图标，**没有改那个文件**（不在写作用域），发布意图只存在于 workflow 里。

## 2. 门禁清单三处同源

ARCH-C 没有新增/删除任何 `:` 开头的 Gradle 任务，AGENTS §1 / README / ci.yml 的 Gradle 任务集合
不变（已与 reviewer-arch 协调：他负责 AGENTS/README，我不碰）。新增的都是 shell 命令，
`GateListSyncGuardTest` 的 taskToken 正则抓不到，不构成清单失配。

## 3. 能力对账（不假装对齐）

| 旧 Compose 桌面栈能力 | Tauri 新栈 | 结论 |
|---|---|---|
| 托盘常驻（AWT SystemTray，未读红点、点击唤出） | `main.rs:325-351` TrayIcon，show/quit 菜单、关窗隐藏后托盘唤出 | **PASS** 关键选型能力在（未读角标新栈当前无，属差异） |
| 关窗即销毁 / 按需创建窗口 | 新栈是关窗**隐藏**（`CloseRequested` → `api.prevent_close()` + hide），不是销毁 | 行为差异，如实列出（更省内存，但不是同一语义） |
| 多窗口（`openPeerWindow` / `DesktopPeerWindow`） | 只有单一 `main` window，tray show 也是 `get_webview_window("main")` | **退役后不再提供** |
| 诊断包导出（`exportDiagnosticsPackage`，菜单入口） | 无对应 command / 菜单项 | **退役后不再提供** |
| 自更新检查（`controller.checkForUpdates`） | 无 tauri-plugin-updater，无更新命令 | **退役后不再提供** |
| 退出（AWT Quit handler + 菜单 Quit） | tray 菜单 `quit` → `app.exit(0)` | **PASS**（实现路径不同） |
| 深链 `relay://` / `relay-debug://` | `tauri.conf.json` deep-link schemes 同名 | **PASS** |

## 4. 验证读数

- `npm ci` 成功（34 packages）；`npm run build` 成功（266 modules，dist/index.html + 417 KB JS）。
- `cargo test --workspace`（crates/）：44 passed / 1 failed。失败的是
  `platform-io::detector_matches_kotlin_capture_on_this_machine`——把当前机器网卡集合与录制的
  `kotlin-parity.json` 逐值对拍，换机器（含 runner）必然不同，**没有 skip 机制**。
  它不是可移植门禁而是本机对拍工具：CI 该步加 `-- --skip detector_matches_kotlin_capture_on_this_machine`，
  其余用例全跑；待该测试改成「缺输入则 skip / 不依赖机器」后去掉 --skip。
- Tauri build：`cargo tauri build --no-bundle`（desktop-native/）**成功**，
  `Built application at: …/release/tenon-desktop-native`，耗时 1m22s（9 个非阻塞命名风格 warning）。
- CI/release YAML 用 `yaml.safe_load` 解析通过；release 中已无 `:desktopApp:package*` 引用。

## 5. 诚实边界（未验到）

- **`npx tsc --noEmit` 当前 9 处类型错误，未进 CI 硬链**（lead 裁决）：5 处是 `Message` 类型定义有
  `text`/`envelope` 而实际构造对象没有（ARCH-B 三栈实体单一源要修的根因），4 处为 CSS side-effect
  import 缺 `.d.ts`、a2ui 泛型、relay-catalog 重复 label。vite build 不做类型检查，
  **build 绿 ≠ 类型正确，tsc 未验到**。等 tsc 降到 0 后再加进硬链。
- 上面那条机器相关 Rust 测试同理：CI 用 --skip，不是通过；待修复后恢复完整 workspace 覆盖。
- GitHub Actions 本身无法在本机执行：ci.yml/release.yml 的 YAML 与命令形状已验证，
  但「在 GitHub runner 上真跑绿」未验到。
- release 的 Tauri bundle 需要各平台 runner 的系统依赖与签名材料；本机只做
  `cargo tauri build --no-bundle` 编译验证，不产出安装包。
