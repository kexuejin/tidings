// SPDX-License-Identifier: GPL-3.0-only

import java.io.File
import java.security.MessageDigest

import org.jetbrains.compose.desktop.application.dsl.TargetFormat

plugins {
    alias(libs.plugins.kotlinJvm)
    alias(libs.plugins.composeMultiplatform)
    alias(libs.plugins.composeCompiler)
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    // 桌面端只复用 composeApp 的 JVM 变体：控制器、状态、所有 @Composable 页面。
    implementation(project(":composeApp"))
    // 必须显式声明 :core —— composeApp 用的是 implementation(project(":core"))，
    // implementation 不进消费者的**编译** classpath，于是 desktopApp 里每个
    // `import com.kapp.tenon.core.…` 都报 Unresolved reference 'core'。
    // 症状看着像"缺依赖"，根因是上游把协议层当成了实现细节。
    implementation(project(":core"))
    // 控制面（ControlPlane）来自 agentNode：桌面版同进程复用它，不复制一份 HTTP 路由。
    // 注意只复用控制面，不复用它的 Main —— 节点的运行时由 RelayController 拥有。
    implementation(project(":agentNode"))
    // bot→IM 投影桥（最小装配的 bot 通道）。桌面壳直接看见它。
    implementation(project(":bot-im"))
    // 新一代纯 IM Bot 底座与受管插件/MCP 宿主，渐进替代旧 :agentNode。
    implementation(project(":bot-host"))
    implementation(compose.desktop.currentOs)
    // `@Preview` 注解本身。桌面壳原先一个 Preview 都没有，提取出独立组件后无法在 IDE 里
    // 单独看一个 pane；`composeApp` 把这个依赖声明在自己的 androidMain 里，
    // `implementation` 不进消费者的编译 classpath，所以桌面端要自己再声明一次。
    implementation(libs.compose.ui.tooling.preview)
    // 测试里用 Codec 造真实信封(手写 JSON 过不了 Codec 的字段校验 —— 这不是测试取巧,
    // 正是协议层要求"帧必须由编解码器产生")。
    testImplementation(libs.kotlinx.serialization.json)
    // 主源集也要能拼卡片 JSON：合并失败时宿主得把「受阻」帧发回群（见
    // DesktopExtension 的 merge-patch 分支）。手拼字符串在含引号/换行的错误详情上
    // 会出非法 JSON，那是静默丢卡 —— 不如把序列化放进编译类路径。
    implementation(libs.kotlinx.serialization.json)
    // 源码级守卫共用的读盘工具（只被测试引用，永不进 Tenon.app —— AGENTS §0）。
    testImplementation(project(":testsupport"))
    implementation(compose.material3)
    implementation(compose.materialIconsExtended)
    implementation(libs.kotlinx.coroutines.core)
    // 桌面端的 Main 调度器。
    //
    // JVM 上 `Dispatchers.Main` **不会**自己解析成"AWT 事件线程"：没有这个依赖时拿到的是
    // `kotlinx.coroutines.internal.MissingMainCoroutineDispatcher`，一被调度就抛
    // `IllegalStateException: Module with the Main dispatcher is missing`。
    //
    // 这不是理论风险 —— 用户报的「截图报错」就是这一条：`DesktopScreenCaptureService`
    // 用 `scope.launch(Dispatchers.Main)` 起覆盖窗，于是点截图必然炸在协程里
    // （stderr 里一条未捕获异常，界面上什么也不显示，看起来就像按钮坏了）。
    //
    // 版本不在这里写死：`libs.versions.kotlinx.coroutines` 是 core 用的同一个版本引用，
    // swing 与 core 必须同版本，写死两个号迟早漂移（这正是上面那句异常的原文要求：
    // "…and ensure it has the same version as 'kotlinx-coroutines-core'"）。
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-swing:${libs.versions.kotlinx.coroutines.get()}")
    // `Res` / `stringResource` 本身。与上面 `:core`、`@Preview` 同一个根因：`composeApp`
    // 用的是 `implementation(compose.components.resources)`，implementation 不进消费者的
    // **编译** classpath。主源集以前不需要它（桌面文案都是 Kotlin 字面量），现在
    // 「输入法自检」页的文案必须走 strings.xml —— CJK 棘轮门禁不允许新增字面量，
    // 而棘轮只降不升，加基线是禁止的。于是主源集也要能看见 `Res`。
    implementation(compose.components.resources)

    testImplementation(libs.kotlin.test)
    testImplementation(libs.kotlinx.coroutines.test)
    // `StringResource` 本身。`DesktopTrayMenuTest` 断言托盘模型持的是哪条资源
    // （`TrayText(Res.string.desktop_tray_…, args)`），于是要直接写出这个类型；
    // `composeApp` 用的是 `implementation(compose.components.resources)`，
    // implementation 不进消费者的编译 classpath，所以这里要自己再声明一次
    // （与上面 `:core`、`@Preview` 两处同一个根因）。
    testImplementation(compose.components.resources)
}

/** 与 `DesktopDeepLink.MESSAGE_SUFFIX` 同源；改动要同时改两侧。 */
val MESSAGE_EXTENSION = "relaymsg"

/** 与 `DesktopDeepLink.SCHEME` 对应的私有 MIME 类型。 */
val RELAY_MIME = "application/x-relay-message"

val isDesktopDebug = (findProperty("tenon.flavor") as? String)?.equals("debug", ignoreCase = true) == true
val desktopPackageName = if (isDesktopDebug) "Tenon-Debug" else "Tenon"
val desktopBundleId = if (isDesktopDebug) "com.kapp.tenon.desktop.debug" else "com.kapp.tenon.desktop"
val desktopDockName = if (isDesktopDebug) "榫卯 Tenon Debug" else "榫卯 Tenon"
val desktopScheme = if (isDesktopDebug) "relay-debug" else "relay"

/**
 * macOS 的 URL scheme 声明。
 *
 * `CFBundleTypeRole=Viewer`：榫卯只是这个链接的消费者，不是编辑器。
 */
val RELAY_URL_TYPES_XML = """
    <key>CFBundleDisplayName</key>
    <string>$desktopDockName</string>
    <key>CFBundleURLTypes</key>
    <array>
        <dict>
            <key>CFBundleURLName</key>
            <string>$desktopBundleId</string>
            <key>CFBundleTypeRole</key>
            <string>Viewer</string>
            <key>CFBundleURLSchemes</key>
            <array>
                <string>$desktopScheme</string>
            </array>
        </dict>
    </array>
""".trimIndent()

compose.desktop {
    application {
        mainClass = "com.kapp.tenon.desktop.MainKt"

        // 堆上限。**不设这一项时 JVM 用的是自己的默认规则**：最大堆 = 物理内存 / 4。
        // 这台机器 24 GB ⇒ 默认上限 6 GB，于是 GC 几乎不感到压力、堆一路长到 1 GB+
        // 才回收。实测（jpackage 产物，启动 15 分钟、无显式上限）：
        //
        //   footprint 917 MB → 999 MB → 915 MB → 1127 MB → 1173 MB
        //
        // 构成里 380 MB 是图形侧（Skia 的 Owned physical footprint 240 MB +
        // IOSurface 128 MB + IOAccelerator 12 MB），那部分是 Compose 渲染的固有成本，
        // **改代码省不掉**，也不随堆上限变化；剩下的 VM_ALLOCATE 486 MB +
        // MALLOC_SMALL 252 MB 才是这几条参数能压的部分。
        //
        // ## 真正的杠杆是 `-Xms`，不是 `-Xmx`
        //
        // 上面那组读数全是**没设 `-Xms` 时**的。JVM 的默认初始堆 = 物理内存 / 64
        // （这台 24 GB ⇒ 384 MB），**启动时就提交**，而活对象只有 50 MB 上下 ——
        // 于是三百多 MB 是「预留但没用上」。实测（单实例、`jcmd GC.run` 之后）：
        //
        //   -Xmx768m（原样）                  footprint 453~462 MB  堆 committed 393 MB
        //   -Xmx512m                          footprint 468 MB      ← 等于没改
        //   -Xmx384m                          footprint 458 MB      ← 等于没改
        //   -Xms96m  -Xmx768m                 footprint 380 MB
        //   -Xms32m  -Xmx384m -MaxNewSize=32m footprint 364~373 MB
        //   -Xms32m  -Xmx256m -MaxNewSize=32m footprint 369 MB      ← 再压无收益
        //
        // 所以**只调 `-Xmx` 一分不省**。下面这组是实测过的那一档。
        //
        // `+UseSerialGC`：桌面端是 GUI 应用，堆压在几百 MB 时 SerialGC 的停顿与
        // 并行 GC 差别不大，但它没有额外的 GC 线程栈与元数据开销 —— 那部分在
        // footprint 里是实打实的（并发 GC 每个线程都要预留栈与本地缓冲）。
        //
        // `-Xss512k`：线程栈。默认 1 MB，进程里的 Java 线程实测 88 个（AWT-EventQueue /
        // relay-network-poll / DefaultDispatcher-worker-N / ControlPlane 的 pool-1-thread-N
        // / 各编译器线程）。
        //
        // **注意别按「线程数 × 栈上限」估收益**：栈是按需换入的，不是每线程实占常驻。
        // 实测 footprint 里的 stack 项只有 6528 KB（88 个线程的合计 ≈ 6.4 MB），
        // 所以这一条的真实收益是 5~10 MB 量级。早期曾按 91 × 1 MB 估算成 45 MB，
        // 那是错的；真正的大头是初始堆提交（见上）。
        //
        // 安全性有实测依据：用产物同款参数跑探针，512k 栈仍可递归 3607 层；
        // Compose 的 UI 递归深度远达不到，真溢出会是一次明确的 StackOverflowError。
        //
        // `-XX:MaxMetaspaceSize`：元数据区无上限时，长时间运行的 GUI 应用会持续加载
        // 类（协程、序列化、Ktor 反射）把它们留在元空间里。**128m** —— 实测 used
        // 47~55 MB，192m 是多余预留；超限仍是可诊断的 OutOfMemoryError: Metaspace。
        //
        // 这组参数（`-Xms96m -Xmx384m -XX:MaxNewSize=32m -XX:MaxMetaspaceSize=128m`）
        // 必须靠真机读数复核：装上去连续 footprint 稳定在 **≈375 MB**、`/healthz`
        // 正常、`jstat -gcutil` 的 YGC 增长率不异常才算成立。实测过的那一次是
        // footprint 373.4 MB / old gen committed 92,864K / YGC 稳态不涨。
        jvmArgs += listOf(
            "-Xms96m",
            "-Xmx384m",
            "-XX:MaxNewSize=32m",
            "-XX:+UseSerialGC",
            "-Xss512k",
            "-XX:MaxMetaspaceSize=128m",
        )

        // **安装包里的 flavor 必须显式写进 java-options。**
        //
        // 下面 `tasks.withType<JavaExec>` 只覆盖 `:desktopApp:run` 这一条路径；jpackage
        // 产物的启动参数来自本块的 `jvmArgs`，那条注入到不了它。于是 `Tenon-Debug.app`
        // 会以 **release** 身份启动 —— 打包名/bundle id/Dock 名都带 Debug，运行时却用
        // 8788 + 17878 + `_relay._udp` 和正式版同一个数据目录。后果有两级：
        //
        //   1. 正式版在跑时，debug 包拿到同一个单实例锁，直接「转交意图后退出」——
        //      表现是「点了没反应」；
        //   2. 正式版没跑时，debug 包会**写正式版的库**，debug 沙箱形同虚设。
        //
        // 两者都不会有任何报错，正是本仓最贵的那一类（发送侧正常、隔离静默失效）。
        if (isDesktopDebug) {
            jvmArgs += "-Dtenon.flavor=debug"
        }

        nativeDistributions {
            // luciola 的 uniffi 原生库随安装包分发:运行时从
            // compose.application.resources.dir/native 找到它(见 DesktopLuciolaHost)。
            appResourcesRootDir.set(project.layout.projectDirectory.dir("resources"))
            // 先产出可分发目录/DMG；签名与公证交给 DSL，不手工跑 xcrun。
            targetFormats(TargetFormat.Dmg, TargetFormat.Msi, TargetFormat.Deb)
            packageName = desktopPackageName
            packageVersion = "1.0.0"
            description = "Local-first peer-to-peer messaging and agent collaboration"
            vendor = "Tenon"

            // sqldelight 的 JDBC 驱动（`sqlite-driver` → `java.sql.DriverManager`）不在
            // jlink 的默认模块集里。不显式声明时，jpackage 生成的运行时镜像只含
            // java.base / java.datatransfer / java.xml / java.prefs / java.desktop /
            // java.logging / jdk.crypto.ec —— 打出来的 .app **一启动就崩**：
            //   NoClassDefFoundError: java/sql/DriverManager
            //     at app.cash.sqldelight.driver.jdbc.sqlite.ThreadedConnectionManager.getConnection
            //     at com.kapp.tenon.app.MessageStore_jvmKt.createMessageStore(MessageStore.jvm.kt:47)
            //     at com.kapp.tenon.desktop.MainKt.main(Main.kt:64)
            // 这条只在**打包产物**里出现，`./gradlew :desktopApp:run` 走宿主 JDK 全量模块，
            // 因此本地怎么跑都是绿的 —— 必须用 createDistributable 后的 .app 验收。
            //
            // jdk.httpserver：`ControlPlane` 用 `com.sun.net.httpserver.HttpServer` 起
            // 回环控制面（桌面端同进程承载 agent 节点后，这条链路才是 8788 的唯一来源）。
            // 它同样不在默认模块集里，而**失败是静默的**：`DesktopExtension.syncOnce()`
            // 里那句 `catch (t: Throwable)` 是刻意写的（控制面是加装能力，绑不上不能
            // 拖垮 UI），于是 NoClassDefFoundError 被吞掉，桌面端界面完全正常、
            // UDP 17878 / TCP 17879 照常绑定，只有 8788 永远不出现 —— 2026-10-15 实测
            // 装好新版 .app 后正是这个现象（手机看不到这台机器、插件设置页显示未连接）。
            // 与 java.sql 那条同源：只在打包产物里出现，`:/desktopApp:run` 永远发现不了。
            //
            // jdk.management：`HostLoadGuard` 把 `OperatingSystemMXBean` 转成
            // `com.sun.management.OperatingSystemMXBean` 读 CPU 负载（T-G7 宿主自保门），
            // 那个扩展接口在 jdk.management 里，同样不在默认模块集。缺它的症状比上面两条
            // 更隐蔽：自保门拿不到负载只能当"未知"放行，派单照接，只是**避让不生效**。
            // java.net.http：`:bot-host` 与 `DesktopPluginA2uiClient` 使用 JDK 内置 HttpClient
            // 与本地托管插件 / 回环 Bot 网关通信，同样不在 jpackage 默认模块集。
            modules("java.net.http", "java.sql", "jdk.httpserver", "jdk.management")

            macOS {
                bundleID = desktopBundleId
                // `dockName` **只管运行时的 Dock 名称**，它不会写进 Info.plist ——
                // 实测打包产物里 `CFBundleName` 仍是 packageName（`Tenon`），
                // 而 `CFBundleDisplayName` **一个都没有**（0 处）。后果：程序坞 / 菜单栏 /
                // 活动监视器显示的是 `Tenon`，不是产品名「榫卯 Tenon」。
                // 所以真正的 bundle 元数据在下面 `infoPlist` 的 `RELAY_URL_TYPES_XML` 里
                // 显式补了 `CFBundleDisplayName`。两处都留着：一个管运行时、一个管元数据。
                dockName = desktopDockName
                packageBuildVersion = "1"
                signing { sign.set(false) }
                notarization { appleID.set("") }
                // 应用图标。**这一项不写时 Compose 会静默使用它自带的
                // `default-icon-mac.icns`**：编译期、打包期、运行期都没有任何提示，
                // 只有把 .app 拆开比 sha256 才看得出来（实测
                // `build/compose/default-resources/1.11.1/default-icon-mac.icns`
                // 与装到 /Applications 的那份逐字节相同，都是 22ab18eb…）。
                // 所以这里除了设值，还 require 一次文件存在 —— 把"静默换回默认图标"
                // 变成一次响亮的失败。
                //
                // 图标由 `design/icon/make-macos-icns.sh` 生成：源
                // `design/icon/icon-1024.png`（满幅方形，圆角外是米白底）→ 抠底 +
                // 收缩 + 上 Apple Big Sur 的 824/1024 栅格 + 投影 → `Tenon.icns`。
                // 要改口径就改那条脚本，不要手工替换 Tenon.icns。
                //
                // 用 rootProject 定位：图标在仓库根的 `design/icon/`。
                val relayIcns = rootProject.file("design/icon/Tenon.icns")
                require(relayIcns.isFile) {
                    "找不到 macOS 应用图标：${relayIcns.absolutePath}\n" +
                        "在仓库根跑 `bash design/icon/make-macos-icns.sh` 重新生成。"
                }
                iconFile.set(relayIcns)
                // CFBundleURLTypes 是 `relay://` 能被 macOS 交给本应用的前提；jpackage
                // 不认识 URL scheme，只能靠这段原始 XML 补进 Info.plist。
                // 后缀必须与 DesktopDeepLink.SCHEME 一致（有单测钉住那一侧）。
                infoPlist { extraKeysRawXml = RELAY_URL_TYPES_XML }
                // 后缀不带点、不带 *. —— 这是 jpackage 的 --file-associations 语法，
                // 写成 "*.relaymsg" 会注册出一个字面量后缀 "*.relaymsg"。
                // 必须与 DesktopDeepLink.MESSAGE_SUFFIX 一致。
                //
                // 一律写命名实参：这个 DSL 的参数顺序是 (mimeType, extension, description)，
                // 与直觉相反。曾按 (extension, description, mimeType) 写，打包出来的
                // Info.plist 里 CFBundleTypeExtensions 变成了中文名、CFBundleTypeName
                // 变成了 MIME 串 —— 编译期毫无提示，只有拆开 .app 才看得见。
                fileAssociation(
                    mimeType = RELAY_MIME,
                    extension = MESSAGE_EXTENSION,
                    description = "Tenon Message",
                )
            }
            windows {
                menuGroup = "Tenon"
                upgradeUuid = "5B72605E-B68C-4B9F-835A-3453D83D4822"
                fileAssociation(
                    mimeType = RELAY_MIME,
                    extension = MESSAGE_EXTENSION,
                    description = "Tenon Message",
                )
            }
            linux {
                packageName = "relay-desktop"
                fileAssociation(
                    mimeType = RELAY_MIME,
                    extension = MESSAGE_EXTENSION,
                    description = "Tenon Message",
                )
            }
        }
    }
}

tasks.withType<Test>().configureEach {
    // luciola(JNA/uniffi)在测试里加载本地库。**必须指 release**：
    // 2026-10-27 换成 uniffi 0.29.4 的绑定后，这里若仍指 debug，会因 uniffi 的
    // 运行时校验和比对失败抛 ExceptionInInitializerError
    // （"Could not initialize class uniffi.luciola_uniffi"）—— 不是 DllNotFound，
    // 是"加载到了，但版本对不上"，比找不到更难认。
    // 与 :core 同一个教训：debug/release 两份 dylib 混用曾让 50MB 验收差了 538 倍。
    // 路径解析与 :core 同一套规则（见 core/build.gradle.kts 的 resolveLuciolaNativeDir）：
    // 显式 env / -P → 约定目录 → 找不到就不设。**不写死个人绝对路径**。
    val override = System.getProperty("jna.library.path")
    when {
        override != null -> systemProperty("jna.library.path", override)
        desktopLuciolaNativeDir() != null ->
            systemProperty("jna.library.path", desktopLuciolaNativeDir()!!.absolutePath)
    }
    systemProperty("tenon.luciola.nativeDir", desktopLuciolaNativeDir()?.absolutePath ?: "")
}

// 开发验收用:真实进程(./gradlew :desktopApp:run)也能加载 luciola 原生库。
// 正式发行把库复制进 resources/native(见 copyLuciolaNative),运行时自动找到。
tasks.withType<JavaExec>().configureEach {
    val flavorProp = (project.findProperty("tenon.flavor") as? String)
        ?: System.getenv("TENON_FLAVOR")
        ?: "debug"
    systemProperty("tenon.flavor", flavorProp)
    System.getenv("TENON_LUCIOLA_NATIVE")?.takeIf { it.isNotBlank() }?.let { raw ->
        // 同一条基准：相对路径按仓库根解析。这一支是 `./gradlew :desktopApp:run` 走的，
        // 漏了它就变成"测试能加载引擎、开发进程加载不到"，症状是 run 一启动就
        // UnsatisfiedLinkError，而 :desktopApp:test 全绿 —— 最难查的那一类。
        val dir = File(raw).takeIf { it.isAbsolute } ?: project.rootDir.resolve(raw)
        systemProperty("jna.library.path", dir.absolutePath)
    }
}

/**
 * 把 luciola 的 uniffi 原生库复制进 app resources —— jpackage 会把它打进安装包,
 * 运行时 [DesktopLuciolaHost] 从 compose.application.resources.dir/native 加载。
 *
 * 来源优先级:TENON_LUCIOLA_NATIVE 环境变量 → 本机 Rust 构建产物(开发机)。
 * 正式发版应改为从 luciola 的发布构件取并校验 sha256(待 Android 发布形态一起做)。
 */
private val luciolaLibNames = listOf(
    "libluciola_uniffi.dylib", "libluciola_uniffi.so", "luciola_uniffi.dll",
)

/**
 * luciola 版本只有一个真源：gradle/libs.versions.toml 的 `luciola = "X"`。
 * 原生库、bindings jar、发布资产标签必须同版——不一致启动即崩（AGENTS §1）。
 */
val luciolaVersion: String by lazy {
    val text = project.rootDir.resolve("gradle/libs.versions.toml").readText()
    Regex("""^luciola\s*=\s*"([^"]+)"""", RegexOption.MULTILINE).find(text)?.groupValues?.get(1)
        ?: throw GradleException("gradle/libs.versions.toml 缺 luciola 版本（原生库与 bindings 必须同版）")
}

/** 当前平台在 luciola 发布资产里的目录名（与 publish-desktop-native.sh 一致）。 */
val luciolaPlatform: String by lazy {
    val os = System.getProperty("os.name").lowercase()
    when {
        os.contains("mac") -> "macos"
        os.contains("linux") -> "linux"
        os.contains("win") -> "windows"
        else -> throw GradleException("unsupported os for luciola native: $os")
    }
}

/** 发布构件缓存根：可由 env 覆盖；默认在用户缓存目录，不写死个人绝对路径。 */
val luciolaNativeCacheRoot: File by lazy {
    val override = System.getenv("LUCIOLA_NATIVE_CACHE")?.takeIf { it.isNotBlank() }
    if (override != null) {
        File(override).takeIf { it.isAbsolute } ?: project.rootDir.resolve(override)
    } else {
        File(System.getProperty("user.home"), ".cache/luciola-native")
    }
}

private fun sha256Of(file: File): String {
    val md = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            md.update(buf, 0, n)
        }
    }
    return md.digest().joinToString("") { b -> (b.toInt() and 0xff).toString(16).padStart(2, '0') }
}

/**
 * 从 luciola 的**版本化发布资产缓存**取库，逐字段校验 sha256 manifest。
 * manifest 是发布脚本生成的 v<version>/SHA256SUMS（tag, uniffi 版本, 平台, sha256, 相对路径）。
 * 校验失败（哈希不符 / 版本或平台不符）= 大声失败，绝不静默退回本地 cargo-target：
 * 拿错版本的库会在运行时 checksum mismatch 崩，那是本仓真机事故。
 */
private fun releasedLuciolaNativeDir(): File? {
    val versionDir = File(luciolaNativeCacheRoot, "v$luciolaVersion")
    val manifest = File(versionDir, "SHA256SUMS")
    if (!manifest.isFile) return null // 没下载过 = 未验到，不是通过
    val expectedLibName = when (luciolaPlatform) {
        "macos" -> "libluciola_uniffi.dylib"
        "linux" -> "libluciola_uniffi.so"
        else -> "luciola_uniffi.dll"
    }
    val expected = manifest.readLines().mapNotNull { line ->
        val f = line.split('\t')
        if (f.size == 5) f else null
    }.firstOrNull { it[0] == "v$luciolaVersion" && it[2] == luciolaPlatform }
        ?: throw GradleException(
            "luciola SHA256SUMS 没有 v$luciolaVersion / $luciolaPlatform 条目 —— " +
                "发布资产与 bindings 版本不一致，不许取库"
        )
    val lib = File(versionDir, expected[4])
    if (!lib.isFile || lib.name != expectedLibName) {
        throw GradleException("luciola 发布资产缺 ${expected[4]}（缓存根 ${versionDir}）")
    }
    val actual = sha256Of(lib)
    if (actual != expected[3]) {
        throw GradleException(
            "luciola 发布资产 sha256 不符：${expected[4]} 期望 ${expected[3]} 实得 $actual —— " +
                "文件损坏或被替换，拒绝打包"
        )
    }
    println("[luciola-native] RELEASED v$luciolaVersion/$luciolaPlatform ${lib.name} sha256=${actual.take(12)}… (verified)")
    return lib.parentFile
}

/**
 * 原生库目录解析（与 :core 同一套规则，**不写死个人绝对路径**）：
 * 显式 env / -P → luciola 版本化发布资产（sha256 已校验）→ 本机 cargo-target（离线 fallback）。
 * 找不到返回 null；打包任务据 null 给出明确的补库指引。
 */
fun desktopLuciolaNativeDir(): File? {
    fun hasLib(dir: File) = luciolaLibNames.any { File(dir, it).isFile }
    val explicit = (findProperty("luciolaNativeDir") as String?)
        ?: System.getenv("TENON_LUCIOLA_NATIVE")
    if (explicit != null && explicit.isBlank()) return null
    if (explicit != null) {
        // 与 :core 同一条基准：相对路径按**仓库根**解析，不按 Gradle 守护进程的 cwd
        // （理由见 core/build.gradle.kts 同名处的注释；两处必须同规则，否则
        // 测试加载的库与打进安装包的库会指向不同目录）。绝对路径原样使用。
        val dir = File(explicit).takeIf { it.isAbsolute } ?: project.rootDir.resolve(explicit)
        return listOf(dir, File(dir, "release"), File(dir, "debug")).firstOrNull { hasLib(it) } ?: dir
    }
    releasedLuciolaNativeDir()?.let { return it }
    // 本地 cargo-target 只是**离线开发 fallback**，不是解决方案；正式发版必须先把
    // luciola 发布资产下载进 luciolaNativeCacheRoot（README 有命令）。
    val local = listOfNotNull(
        File(project.rootDir.parentFile, "RustBuild/cargo-target"),
        project.rootDir.parentFile.parentFile?.let { File(it, "RustBuild/cargo-target") },
        File(System.getProperty("user.home"), "RustBuild/cargo-target"),
    ).filter { it.isDirectory }
        .flatMap { listOf(File(it, "release")) }
        .firstOrNull { hasLib(it) }
    if (local != null) {
        println("[luciola-native] FALLBACK local cargo-target=$local —— 离线开发可用；正式发版请用 luciola 发布资产")
    }
    return local
}

val luciolaNativeDir: Provider<String> =
    providers.provider { desktopLuciolaNativeDir()?.absolutePath ?: "" }

val copyLuciolaNative by tasks.registering(Copy::class) {
    // 空串 = 没解析到：不要 `from("")`（那会指向工程目录、扫描一大片），直接不复制，
    // 由下面的 doLast 给出「缺库 + 怎么补」的明确失败。
    // **整任务跳过**（onlyIf）：Gradle Copy 会清理"上一次自己复制过、这次源里没有"
    // 的产物——解析不到源的构建（无 -P/env 的 worktree 场景）会把上一次复制好的
    // dylib 从 resources/common/native 里删掉（2026-11-15 实测：dylib 反复消失）。
    // 跳过 = 目标目录原样保留，最后落位（createDistributable 的 doLast）才有得复制。
    onlyIf { desktopLuciolaNativeDir() != null }
    val src = luciolaNativeDir.get()
    // 源=目标时跳过复制：显式把 TENON_LUCIOLA_NATIVE 指到 resources 自己（例如
    // 「就用已打包那份」的口径）会让 Copy 先截断输出再读输入，dylib 被清成
    // 0 字节（2026-11-13 实测，verifyLuciolaNative 以「无法加载」拦下才没进包）。
    val selfCopy = src.isNotBlank() &&
        File(src).canonicalPath == project.layout.projectDirectory.dir("resources/common/native").asFile.canonicalPath
    if (selfCopy) {
        println("[luciola-native] SKIP copy：源目录就是 resources/common/native 本身（保留现有库）。")
    }
    if (src.isNotBlank() && !selfCopy) {
        from(src) {
            include("libluciola_uniffi.dylib", "libluciola_uniffi.so", "luciola_uniffi.dll")
        }
    }
    // Compose Desktop 的 appResourcesRootDir 约定:common/ 下的内容对全平台分发,
    // 打包后落在 app resources 根(运行时用 compose.application.resources.dir 找到)。
    into(project.layout.projectDirectory.dir("resources/common/native"))
    // 校验:复制完必须真的有一份库。缺了就在打包前失败,而不是等用户装完启动才崩
    // (2026-10-26 实测:没有这步时 jpackage 能成功产出"没有库"的安装包)。
    doLast {
        val dir = project.layout.projectDirectory.dir("resources/common/native").asFile
        val libs = dir.listFiles { f -> f.isFile && f.name.startsWith("libluciola_uniffi") || f.name == "luciola_uniffi.dll" }
        if (libs.isNullOrEmpty()) {
            throw GradleException(
                "luciola native library missing under ${dir}. " +
                    "Set TENON_LUCIOLA_NATIVE=<cargo-target/release 或 debug> (or -PluciolaNativeDir=…) " +
                    "before packaging —— 不带库的安装包会在用户机器上启动即崩。",
            )
        }
    }
}

// **打包任务必须等补库任务**（2026-11-15 真机验收发现）：copyLuciolaNative 与打包之间
// 没有依赖边时，compose 打包会先快照 resources 再补库——产出的 app 包 native 目录里
// 只有 README，宿主进程 [transport] unavailable reason=luciola-unavailable，
// 加密信道整条不可用而界面上看不出原因。
// 补库任务先行（dylib 落进 resources/common/native），最终打包依赖它。
listOf("createDistributable", "packageDistributionForCurrentOS", "packageReleaseDistributable")
    .forEach { name ->
        tasks.matching { it.name == name }.configureEach {
            dependsOn(copyLuciolaNative)
        }
    }

// **dylib 进 .app 的确定性落位**（2026-11-15 真机验收发现）：compose 的资源快照任务
// 链里找不到可挂依赖边的那个"扫 appResourcesRootDir"任务（copyNonXmlValueResources*
// 与 prepareComposeResources* 都不扫它）——两代任务名都试过，bundle 里始终只有
// README 没有 dylib，宿主进程 [transport] unavailable reason=luciola-unavailable。
// 所以在 createDistributable 的 doLast 里**直接落位**：找到产出的 .app，把
// resources/common/native 的库复制进 Contents/app/resources/native。jpackage 的
// .dmg 从同一 app-image 目录出，时序天然在 doLast 之后。
tasks.matching { it.name == "createDistributable" }.configureEach {
    doLast {
        val nativeDir = project.layout.projectDirectory.dir("resources/common/native").asFile
        val appRoot = File(project.buildDir, "compose/binaries/main/app")
        val appBundle = appRoot.walkTopDown().firstOrNull { it.isDirectory && it.name.endsWith(".app") }
            ?: return@doLast
        val dest = File(appBundle, "Contents/app/resources/native").apply { mkdirs() }
        nativeDir.listFiles { f -> f.isFile }.orEmpty().forEach { f ->
            f.copyTo(File(dest, f.name), overwrite = true)
        }
        val dylib = File(dest, "libluciola_uniffi.dylib")
        if (!dylib.isFile || dylib.length() == 0L) {
            throw GradleException(
                "luciola dylib missing in produced bundle: ${dylib.absolutePath} " +
                    "—— luciola 信道会整条不可用（[transport] unavailable reason=luciola-unavailable）。",
            )
        }

        // 内置插件脚本必须随包发布。2026-11-29 真机事故：宿主重建后 bot-host 只从
        // 数据目录 plugins/ 找到 08:37 的旧副本，仓库里已修的 TeamBot 代码没生效，
        // 而界面上仍显示插件 online —— 等于在用旧代码验新修复。
        // 把仓库根 plugins/ 复制进 Contents/app/plugins，运行时优先于数据目录。
        val bundledPlugins = File(appBundle, "Contents/app/plugins")
        val sourcePlugins = rootProject.layout.projectDirectory.dir("plugins").asFile
        if (sourcePlugins.isDirectory) {
            sourcePlugins.listFiles { f -> f.isDirectory }?.forEach { dir ->
                // 只复制运行期需要的文件，跳过 .data / node_modules 等本机状态与依赖产物。
                val target = File(bundledPlugins, dir.name)
                dir.walkTopDown().maxDepth(3).forEach { f ->
                    val rel = f.relativeTo(dir).path
                    if (rel.startsWith(".data") || rel == "node_modules" || rel.startsWith("node_modules/")) return@forEach
                    if (f.isFile) f.copyTo(File(target, rel), overwrite = true)
                }
            }
        }

        // 插件依赖的共享包（agent-cli-sdk）也要随包：agent-cli-mcp 的 runner-service.ts
        // 以相对路径 ../../packages/agent-cli-sdk/src/index.ts 引用它。只复制 plugins/ 会
        // 让内置 agent-cli-mcp 启动即 ERR_MODULE_NOT_FOUND（2026-11-29 真机实测）。
        val bundledPackages = File(appBundle, "Contents/app/packages")
        val sourcePackages = rootProject.layout.projectDirectory.dir("packages").asFile
        if (sourcePackages.isDirectory) {
            sourcePackages.listFiles { f -> f.isDirectory }?.forEach { dir ->
                val target = File(bundledPackages, dir.name)
                dir.walkTopDown().maxDepth(4).forEach { f ->
                    val rel = f.relativeTo(dir).path
                    if (rel == "node_modules" || rel.startsWith("node_modules/")) return@forEach
                    if (f.isFile) f.copyTo(File(target, rel), overwrite = true)
                }
            }
        }
    }
}

/**
 * 打包前**契约校验**：`copyLuciolaNative` 只保证「库存在」，不保证「库能用」。
 *
 * 2026-11-05 真机事故：`resources/common/native` 里躺着一份 0.10.0 源码编出的 dylib，
 * 而 `gradle/libs.versions.toml` 钉的是 `luciola-jvm 0.9.0`；71 项 UniFFI checksum
 * 有 10 项对不上，用户装完只要在 luciola 模式启动就
 * `UniFFI API checksum mismatch` 崩在类初始化。当时靠运行时
 * `TENON_LUCIOLA_NATIVE` 覆盖才绕过去 —— 这不是修复，只是本机逃逸口。
 *
 * 现在由 `tools/verify-luciola-native.py` 从 `runtimeClasspath` 上的 bindings jar 读出
 * 期望 checksum，逐项调用待打包 dylib 的导出函数比对；不一致直接让打包失败。
 * 二进制仍不入库，但这道门禁保证「版本配错」不会再被静默打进安装包。
 */
val verifyLuciolaNative by tasks.registering(Exec::class) {
    group = "verification"
    description = "校验待打包 luciola native 与 luciola-jvm bindings 的 UniFFI checksum 一致"
    dependsOn(copyLuciolaNative)
    val script = rootProject.layout.projectDirectory.file("tools/verify-luciola-native.py").asFile
    val nativeDir = project.layout.projectDirectory.dir("resources/common/native").asFile
    inputs.file(script)
    inputs.dir(nativeDir)
    // 缺库**不是失败**：dylib 是不入库的机器产物，新检出上本来就没有 —— 硬失败会让
    // 新检出连 :desktopApp:test 都跑不了（本任务经 prepareAppResources 进了测试的资源
    // 链；2026-11-05 收官 battery 在干净 worktree 实测）。按本仓 §2.7 口径 SKIP 并大声
    // 说「这不是通过」；库在但 checksum 不一致才硬失败。
    onlyIf {
        val have = luciolaLibNames.any { File(nativeDir, it).isFile }
        if (!have) {
            println(
                "[luciola-native] SKIP：resources/common/native 没有 native 库（不入库的机器产物）。" +
                    "这不是通过 —— 契约没有验；要验：设 TENON_LUCIOLA_NATIVE 后重跑 copyLuciolaNative。",
            )
        }
        have
    }
    doFirst {
        val jar = configurations.getByName("runtimeClasspath").files.firstOrNull {
            it.name.startsWith("luciola-jvm-") && it.name.endsWith(".jar")
        } ?: throw GradleException(
            "runtimeClasspath 里找不到 luciola-jvm-*.jar —— 没有 bindings 就无法校验 native 契约",
        )
        val lib = luciolaLibNames.map { File(nativeDir, it) }.firstOrNull { it.isFile }
            ?: throw GradleException(
                "resources/common/native 里没有 native 库；先设 TENON_LUCIOLA_NATIVE 再跑 copyLuciolaNative",
            )
        commandLine(
            "python3", script.absolutePath,
            "--jar", jar.absolutePath,
            "--dylib", lib.absolutePath,
        )
    }
}

/**
 * 打包**之后**再验一次：jpackage 会重签名/裁掉 linker-signed CodeDirectory。
 *
 * 2026-11-05 实测：`resources/common/native` 里是 3,607,120 B / sha 7905b1e7…，
 * 产出的 `Tenon.app/Contents/app/resources/native` 里却是 3,604,288 B / sha 454f964e…
 * （`codesign -dv` 的 Identifier 从 `libluciola_uniffi.dylib` 变成
 * `libluciola_uniffi-5555…`，CodeDirectory 874 → 219 页）。也就是说「staged 库契约一致」
 * **不等于**「用户装到的那份也一致」——中间这道平台后处理是第二个能改坏二进制的地方。
 * 所以 `createDistributable` 由本任务 `finalizedBy`：无论打包任务是否 UP-TO-DATE，
 * 都会把 .app 里真正那份 dylib 再喂给同一个校验器。
 */
val verifyPackagedLuciolaNative by tasks.registering(Exec::class) {
    group = "verification"
    description = "打包后校验 .app 内 native 与 luciola-jvm bindings 的 UniFFI checksum 一致"
    val script = rootProject.layout.projectDirectory.file("tools/verify-luciola-native.py").asFile
    val appDir = project.layout.buildDirectory.dir("compose/binaries/main/app").get().asFile
    inputs.file(script)
    // 与 verifyLuciolaNative 同一口径：staged 阶段本就没有库时，包内也不会有 —— SKIP
    // 并说明「这不是通过」，不硬失败。这条守卫真正要咬的是「staged 有、包里被 jpackage
    // 后处理弄坏 / 丢掉」，那种情况库在、照常验、不一致硬失败。
    onlyIf {
        val have = appDir.listFiles { f -> f.isDirectory && f.name.endsWith(".app") }.orEmpty()
            .flatMap { app -> luciolaLibNames.map { File(app, "Contents/app/resources/native/$it") } }
            .any { it.isFile }
        if (!have) {
            println(
                "[luciola-native] SKIP（打包后）：.app 里没有 native 库 —— staged 阶段本就无库，无契约可验。" +
                    "这不是通过。",
            )
        }
        have
    }
    doFirst {
        val jar = configurations.getByName("runtimeClasspath").files.firstOrNull {
            it.name.startsWith("luciola-jvm-") && it.name.endsWith(".jar")
        } ?: throw GradleException("runtimeClasspath 里找不到 luciola-jvm-*.jar")
        val apps = appDir.listFiles { f -> f.isDirectory && f.name.endsWith(".app") }.orEmpty()
        val lib = apps.flatMap { app ->
            luciolaLibNames.map { File(app, "Contents/app/resources/native/$it") }
        }.firstOrNull { it.isFile } ?: throw GradleException(
            "${appDir} 下没有已打包的 native 库：createDistributable 的产物不完整",
        )
        commandLine("python3", script.absolutePath, "--jar", jar.absolutePath,
            "--dylib", lib.absolutePath)
    }
}

val compileMacosWebViewNative by tasks.registering(Exec::class) {
    group = "build"
    description = "编译 macOS 原生 WKWebView JNI 桥接库（libtenon_webview.dylib）"
    val isMac = System.getProperty("os.name").lowercase().contains("mac")
    val srcFile = project.layout.projectDirectory.file("native/macos/TenonWebViewBridge.m").asFile
    val outFile = project.layout.projectDirectory.file("resources/common/native/libtenon_webview.dylib").asFile
    inputs.file(srcFile)
    outputs.file(outFile)
    onlyIf { isMac && srcFile.isFile }
    mustRunAfter(copyLuciolaNative)
    doFirst {
        outFile.parentFile.mkdirs()
        val jdkHome = javaToolchains.launcherFor {
            languageVersion.set(JavaLanguageVersion.of(21))
        }.get().metadata.installationPath.asFile
        val incDir = File(jdkHome, "include")
        val incDarwinDir = File(incDir, "darwin")
        commandLine(
            "clang",
            "-shared",
            "-fobjc-arc",
            "-O2",
            "-I${incDir.absolutePath}",
            "-I${incDarwinDir.absolutePath}",
            "-framework", "Cocoa",
            "-framework", "WebKit",
            "-o", outFile.absolutePath,
            srcFile.absolutePath,
        )
    }
}

// verifyLuciolaNative 扫整个 resources/common/native 目录，Gradle 9 要求声明与同目录产出任务的先后关系。
verifyLuciolaNative.configure { mustRunAfter(compileMacosWebViewNative) }

// 顺序必须显式:prepareAppResources 会扫描 appResourcesRootDir,若与 copy 并发,
// 会读到"文件正在变"的目录而失败(实测 Failed 一次、单独跑又成功)。
// verify 排在 copy 之后,并由同一批打包任务依赖 —— 校验不过不许产出安装包。
tasks.matching {
    it.name.startsWith("createDistributable") || it.name.startsWith("package") ||
        it.name == "prepareAppResources" || it.name == "run"
}.configureEach { dependsOn(copyLuciolaNative, compileMacosWebViewNative, verifyLuciolaNative) }
// 打包完成后再验真正要交付的那份二进制（finalizedBy 对 UP-TO-DATE 也会跑）。
// Compose Desktop 的 createDistributable 是**延迟注册**的，这里必须用惰性的
// matching+configureEach；直接 tasks.named("createDistributable") 会在配置期报
// "Task with name 'createDistributable' not found"。
tasks.matching { it.name == "createDistributable" }.configureEach {
    finalizedBy(verifyPackagedLuciolaNative)
}

// 不切 JUnit Platform：libs.kotlin.test 默认走 JUnit4，和 :composeApp / :agentNode 保持一致。
// 写成 useJUnitPlatform() 而 classpath 上没有 kotlin-test-junit5，Gradle 会报「找不到引擎」。
// 临时：打印运行时 classpath，便于脱离 Gradle 直接 java -cp 启动取证据
val printRuntimeClasspath by tasks.registering {
    val cp = configurations.named("runtimeClasspath")
    doLast {
        println("RUNTIME_CP=" + cp.get().files.joinToString(":") { it.absolutePath })
    }
}