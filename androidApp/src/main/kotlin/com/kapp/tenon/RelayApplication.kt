// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon

import android.app.Application
// `R` 现在必须显式 import：本类的包是 `com.kapp.tenon.domain`，而应用壳的 namespace 是
// `com.kapp.tenon`（与 applicationId 一致）。此前 namespace 也是 `com.kapp.tenon.domain`，
// 与 package 同名，所以 `R` 隐式可见 —— 那正是「namespace 与 package 撞在一起」
// 带来的便利，也是它掩盖依赖的地方。
import com.kapp.tenon.R
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.domain.recovery.AndroidMediaRecoveryStore
import com.kapp.tenon.domain.createAgentStore
import com.kapp.tenon.domain.createMessageStore
import com.kapp.tenon.domain.createSettingsStore
import com.kapp.tenon.platform.AndroidAppPlatform
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * 节点活到进程结束，而不是活到某个 Activity 结束。
 *
 * 理由很实际：把控制器挂在 Activity 上，转屏就会走 `onDestroy` → 停掉节点 →
 * 立刻重新 bind 同一个 UDP 端口，而上一次的 socket 未必已经释放，
 * 用户看到的是"转个屏就启动失败"。信使的监听本来就该和进程同寿命。
 */
class RelayApplication : Application() {

    /**
     * 权威裁决已全部回 Kotlin 纯路径，平台 shadow install hook 也已改为 install(null)，
     * 生产没有 native verdict 可注入，tenon-jni 的交叉编译与打包链已整体移除。
     */
    override fun onCreate() {
        super.onCreate()
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /**
     * 平台对象要单独留一手，因为 SAF 的启动器只能在 Activity/Compose 里注册，
     * 而它构造在 Application 里 —— [pickerBridge] 就是这两层之间那根线。
     *
     * 投屏前台服务类同样在这里递进去：清单组件属于 APK，`composeApp` 的平台层
     * 不认识它，只经 `ScreenShareServiceGate` 会合（见 `AndroidScreenSharingService` 类注释）。
     */
    val platform: AndroidAppPlatform by lazy {
        AndroidAppPlatform(
            context = this,
            screenShareServiceClass = ScreenShareForegroundService::class.java,
            // 后台保活的前台服务类，同样只能由宿主递进去（清单组件属于 APK）。
            keepAliveServiceClass = ConnectionKeepAliveService::class.java,
            // 首次运行时的默认显示名：一句要本地化的文案，所以从 Android 资源读，
            // 而不是让共享代码里写死一个词（桌面端就是被那个词害得撞名的）。
            defaultNick = getString(R.string.device_default_nick),
        )
    }

    val controller: RelayController by lazy {
        RelayController(
            platform = platform,
            store = createSettingsStore(platform),
            scope = scope,
            // 设置里那个「消息落盘」开关背后必须是真的文件存储，
            // 否则打开开关也只能活到进程结束 —— 界面在骗人。
            messageStore = createMessageStore(platform),
            agentStore = createAgentStore(platform),
            // L0：身份包写公共 Downloads（KDF(ANDROID_ID) 混淆）。读取失败（A6 属主断裂）
            // 的兜底是设置页的 L1 导入；收养决策在控制器（settings 不存在才收养，Q10）。
            platformRecovery = AndroidMediaRecoveryStore(this),
        ).also { controller ->
            // Phase 4（Diff 审查）：补丁落在本机应用私有目录（传输管理器写盘），
            // java.io.File 直读 —— 读不了（未接收/路径失效）如实给 null。
            controller.questPatchReader = { path -> runCatching { java.io.File(path).readText() }.getOrNull() }
            // 诊断面接线（桌面壳同款）：不接 = 手机侧所有 diagnosticLogSink 读数
            // （对账拉取、通知投递、帧拒收）整个消失 —— 排障时连「发生了什么」
            // 都看不见。落 logcat，`adb logcat -s RELAY-QUEST` 即可取。
            controller.diagnosticLogSink = { tag, message -> android.util.Log.i(tag, message) }
        }
    }
}
