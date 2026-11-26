# 修复信道文件完成事件被迟到 Progress 覆盖

## 根因
`OfflinePatchBundleTest` 单跑稳定红。诊断读数：

- 发送侧字节已全部 ACK：`chunksSent=1 ackAdvanceSum=211`
- 接收侧文件已落盘：`[xfer] completed ... saved=1`
- 接收侧也曾 emit `Completed`
- 但 30 秒后 B 的卡片状态仍是 `Active`

`FileChannelRouter` 按 `onProgress → onCompleted` 同步调用回调，但 `TransferManager.registerOnChannel` 把两个回调各自 `scope.launch`。完成事件可能先发、进度事件后发，UI 用后者把 `Completed` 覆盖回 `Active`，形成“文件到了、卡片永远转圈”的静默丢失。

## 修法
- 同一入站传输用一把非挂起 `CoreLock` 串行化事件派发。
- `Progress` 在锁内检查终态后直接 `tryEmit`，不再经过协程重排。
- `Completed/Failed` 先置终态再发；终态后的任何迟到 `Progress` 直接丢弃。
- `acceptedOffers` 的清理仍走 suspend `Mutex`，但异步清理不参与事件顺序。

## 反向验证
新增 `lateProgressAfterCompletionCannotOverwriteTerminalState`：

1. 修复形态：`TransferChannelCompletionTest` + `OfflinePatchBundleTest` 全绿。
2. 把 `TransferManager` 注回旧实现：新测试稳定红（`BUILD FAILED`，失败点即 Completed 之后仍出现 Progress）。
3. 恢复修复：两条测试再次全绿。
4. `:testStabilityGate` 连续三轮跑 `:core:jvmTest :app:jvmTest`：3/3 PASS。

## 边界
- 不改协议字段、不改文件字节格式、不改 UI 模型。
- 只修入站信道路由的事件顺序；legacy pull 路径不变。
- 生产真实设备仍需在后续真机验收中复跑文件卡完成态。
