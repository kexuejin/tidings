# A3 阻断修复：桌面三档布局（真机 AX 坐标证明）· 2026-11-21

> 分支 `refactor/layout-fix`。task-48 rev2。修复 U5 留下的 CSS Grid 错位。
> 验证用独立 binary `/private/tmp/tenon-verify-final/debug/tenon-desktop-native`，
> `osascript` 从 AX 树读精确坐标（不是只看 CSS / 导航项数）。截图仅本机查看未入库。

## 0. 修复前后 AX 坐标（窗口 640,167 1200×831；窗口底 = 998）

| 元素 | 修前（本任务用旧 binary 自测复现） | 修后 |
|---|---|---|
| 侧边导航 | x=640 y=857 **w=1200 h=141**（底部横铺、按钮截成单字） | x=640 y=247 **w=56 h=751**（左侧竖排 rail） |
| 会话二级视图 | x=640 y=278 w=320 h=113 | x=696 y=247 w=1144 h=38（顶栏内一行，不压会话） |
| 活动栏 | x=695 y=405（压在会话上） | x=1575 y=299（右侧活动栏） |
| 卡片 card-…6624986 | y=2093（窗口外） | y=999（滚动容器内，见下文可达性） |
| 消息输入框 | **y=3050**（屏幕外，无法输入） | **y=957 h=31 → 底边 988 < 998（可视）** |

**三档复验（修后）**：

- **500px**：窗口 640,167 500×831；`底部导航 x=640 y=945 w=500 h=53`；
  无主导航/侧边 rail；消息输入框 y=904 h=31 → 底边 935 < 998。
- **800px**：窗口 640,167 800×831；`主导航 x=918 y=210 w=223 h=25`；
  无底导/侧边 rail；活动栏 x=1175 y=299；输入框 y=950 h=32 → 底边 982 < 998。
- **1200px**：`侧边导航 x=640 y=247 w=56 h=751`（左侧竖排）；无主导航；
  活动栏 x=1575 y=299；输入框 y=957 h=31 → 底边 988 < 998。

**卡片可达性**：初始 AX 里后两张卡 y=999/1195 在窗口外，但它们位于
`[data-chat-stream]` 的 `overflow-y:auto` 容器内。用临时探针把该容器滚到底后，
最后一张卡 y=1801→**801**（窗口内），首张卡滚出顶部 y=118；证明是正常滚动而非布局越界。
探针脚本随后删除、重新构建；最终干净 binary 复测读数与修后表一致。

## 1. 根因与修复

- `.body` 两列 `320px 1fr` 却塞三个子项（二级视图 / 会话列表 / 聊天），第三个换行挤进第一列；
  改为显式 `grid-template-rows: auto minmax(0,1fr)`，二级视图跨两列占第 1 行，
  会话列表与聊天各占第 2 行的一列。
- `.rail` 在 wide 档只有 `display:flex`，没有 grid-column/row → 自动排到末行横铺；
  改为 `grid-column:1; grid-row:3; width:56px; height:100%`，并让 header/status/body
  都落在 column 2；shell 网格改为 `auto auto minmax(0,1fr) auto`。
- 聊天工作区 `:host` 与 `.main/.scroll` 补 `min-height:0`，composer 加 `flex:none`，
  小屏隐藏右栏；保证 flex/grid 收缩时 composer 永远在底部可视区。
- 未改功能逻辑、未改 Rust、未新增色值、未新增中文文案。

## 2. 门禁与测试

- 26 项门禁 `BUILD SUCCESSFUL`（含 topicWireGate 自检）；Web CJK 0 硬编码中文；
  `check-design-palette --css-vars` 绿。
- cargo：`--skip detector_matches_kotlin_capture_on_this_machine` 后 **88 passed / 0 failed**。
  全量运行时 `platform-io` 的 `detector_matches_kotlin_capture_on_this_machine`
  在本机红（left 3 / right 8，本机网卡快照与 Kotlin 采集夹具不一致）；
  这是环境依赖用例，与本任务布局改动无关，未改该测试或放宽断言。

## 3. 诚实边界

- 卡片越界项靠滚动可达，AX 初始位置仍在窗口外；这是长列表的正常滚动行为，
  不是"卡片被切在左边缘"的错位。
- 截图未入库，视觉只做人工比对；未逐像素校验。
- 临时 scroll 探针已删除并重建干净 binary；上面的"修后"读数来自干净构建。
