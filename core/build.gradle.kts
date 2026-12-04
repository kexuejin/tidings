// SPDX-License-Identifier: GPL-3.0-only

// Tenon core：协议 + 传输 + 会话。
//
// 刻意不依赖 Compose：composeApp（手机 UI）与 agentNode（headless JVM）
// 共用这一份实现，UI 框架不能泄漏进协议层。
import org.jetbrains.kotlin.gradle.plugin.KotlinHierarchyTemplate

plugins {
    alias(libs.plugins.kotlinMultiplatform)
    alias(libs.plugins.androidKotlinMultiplatformLibrary)
    alias(libs.plugins.kotlinSerialization)
}

kotlin {
    jvm()

    androidLibrary {
        namespace = "com.kapp.tenon.core"
        compileSdk = libs.versions.android.compileSdk.get().toInt()
        buildToolsVersion = libs.versions.android.buildToolsVersion.get()
        minSdk = libs.versions.android.minSdk.get().toInt()
        withJava()
    }

    // 与 composeApp 保持一致：Compose ≥1.11 不生成 iosX64()。
    listOf(iosArm64(), iosSimulatorArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "RelayCore"
            isStatic = true
        }
    }

    // JVM 与 Android 的公共实现放在同一层（`src/jvmShared/`）。
    //
    // 这三对 actual 原来在 `jvmMain/` 与 `androidMain/` 下各留一份，是逐行抄出来的：
    // 实测 `Platform` 逐字节相同、`HostAddress` 只差一行注释、`FileIo` 只差一个
    // 内部类名。抄出来的两份没有任何机制保证一起改，而漏改的两边都能编译 ——
    // 症状是「桌面续传正常、安卓 resume 从 0 重拉」，只有真机能暴露。
    //
    // 为什么不用 `create("jvmShared")` + `dependsOn`（那是最直白的写法，也是先试过的）：
    // KGP 认源集是靠**名字里的平台前缀**来推断归属的，一旦你手工造一个新源集，
    // 默认层级模板整个不生效了 —— `iosMain`/`appleMain`/`nativeMain` 从图上消失，
    // 于是那三个目录被忽略，iOS 编译报一屏
    // `Expected nowMillis has no actual declaration in module <commonMain> for Native`
    // （报错指向 commonMain，看起来像 expect 写错了，真因是源集图被改坏）。已实测。
    @OptIn(org.jetbrains.kotlin.gradle.ExperimentalKotlinGradlePluginApi::class)
    applyHierarchyTemplate(KotlinHierarchyTemplate.Templates.default) {
        common {
            group("jvmShared") {
                withJvm()
                // `withAndroidTarget()` 只认 KMP 自己的 `androidTarget()`；这里用的是
                // AGP 的 `androidLibrary()`（编译目标名 `android`），所以按名字点名。
                withCompilations { it.target.name == "android" }
            }
        }
    }

    sourceSets {
        // luciola 发现引擎(JVM/Android;iOS 保留自研)。luciola 仓库迁移阶段一。
        val jvmMain by getting { dependencies { implementation(libs.luciola) } }
        // Android 必须用 AAR 变体:luciola-jvm 只有桌面 dylib,JNA 在 Android 上加载不到;
        // AAR 里带 jniLibs/*.so(见 luciola 仓 verifyNativeLib 的守卫)。
        val androidMain by getting { dependencies { implementation(libs.luciola.android) } }
        // iOS 必须用 **KMP 根模块**（luciola-multiplatform）：只有它发布了 iosArm64 /
        // iosSimulatorArm64 变体（klib + 内嵌 xcframework）。luciola-jvm 只有桌面 dylib、
        // luciola-android 只有 AAR —— 用错坐标 JVM 侧完全看不出问题，只有 iOS 编译才炸。
        // iOS 侧 native cinterop 绑定已随判据层整体剥离；iOS 的 crypto/QR/协议/
        // 会话/持久化判定一律走 Kotlin 权威实现。
        val iosMain by getting {
            dependencies {
                implementation(libs.luciola.multiplatform)
            }
        }
        getByName("jvmSharedMain").dependencies {
            implementation(libs.kotlinx.coroutines.core)
            implementation(libs.ktor.network)
        }

        commonMain.dependencies {
            implementation(libs.kotlinx.coroutines.core)
            implementation(libs.kotlinx.serialization.json)
            implementation(libs.ktor.network)
            // 计数据（入站丢帧/阻塞/投放失败）要用无锁原子量。JVM 的 AtomicLong 在
            // Kotlin/Native 不存在，atomicfu 是两端都有且不需要编译器插件的写法
            // （它是普通库，不用上 atomicfu 的 Gradle 插件）。
            implementation("org.jetbrains.kotlinx:atomicfu:0.26.1")
        }
        commonTest.dependencies {
            implementation(libs.kotlin.test)
            implementation(libs.kotlinx.coroutines.test)
        }
        // 源码级守卫（ARP-17 的接线钉子：光测纯函数按不住「发送路径真的用了它」）。
        // 只在 JVM 测试源集上，`:testsupport` 永远不进产物。
        val jvmTest by getting { dependencies { implementation(project(":testsupport")) } }
    }
}

// luciola(JNA) 在测试里加载本地库；分支阶段指向本机构建产物。
//
// **优先 release**：debug 引擎的 AES-GCM/握手是未优化的，同一条数据面实测慢 6-8 倍
// （投屏 10fps×100KiB 的单帧 p95：release 6ms / debug 29ms；50MB 文件 3s vs 46s）。
// 拿 debug 的数去验收会得到「加密信道就是慢」的错误结论 —— 而真机装的是 release。
// ## 原生库定位：**不写死任何个人绝对路径**
//
// 解析顺序（先到先得）：
//   ① `-PluciolaNativeDir=<dir>` 或环境变量 `TENON_LUCIOLA_NATIVE`（显式指定：CI / 发版 / 非常规布局）
//   ② 仓库根的兄弟目录 `../RustBuild/cargo-target/{release,debug}`（本机开发常见布局）
//   ③ `$HOME/RustBuild/cargo-target/{release,debug}`
//
// 找不到就**不设** `jna.library.path`，并把 `tenon.luciola.nativeDir` 置空：真引擎用例由
// `LuciolaNativeGuard` 跳过并打印原因。**不要**退回一条个人路径当默认值 —— 那样别人 clone
// 后拿到的是一堆 `UnsatisfiedLinkError`，症状看起来像产品缺陷，根因却是配置。
private val luciolaLibNames = listOf(
    "libluciola_uniffi.dylib", "libluciola_uniffi.so", "luciola_uniffi.dll",
)

fun resolveLuciolaNativeDir(): File? {
    fun hasLib(dir: File) = luciolaLibNames.any { File(dir, it).isFile }

    // ① 显式指定：允许直接给 cargo-target 根，也允许给 release/debug 目录。
    //    显式配置了却找不到库 ⇒ 仍然返回该目录（让用例**响亮地失败**，而不是静默跳过）：
    //    「我明明配了」和「我没配」必须能区分开。
    val explicit = (findProperty("luciolaNativeDir") as String?)
        ?: System.getenv("TENON_LUCIOLA_NATIVE")
    // 注意区分「没设」与「设成空」：没设 ⇒ 走约定目录；显式设成空 ⇒ 就是没有（CI 用它稳定跳过）。
    if (explicit != null && explicit.isBlank()) return null
    if (explicit != null) {
        // 相对路径按**仓库根**解析，不按 Gradle 守护进程的 cwd。
        //
        // 2026-11-11 实测：`-PluciolaNativeDir=desktopApp/resources/common/native` 被解析成
        // `<gradle-user-home>/daemon/9.8.0/desktopApp/resources/common/native` —— 一个用户
        // 从没打过的路径，而 `LuciolaNativeGuard` 的失败信息会把它当成"你配的那个目录"
        // 打印出来。症状指向"路径写错"，真因是解析基准错，排查被引到反方向。
        // 绝对路径原样使用（`File.resolve` 对绝对入参的处理是平台相关的，不能靠它）。
        val dir = File(explicit).takeIf { it.isAbsolute } ?: project.rootDir.resolve(explicit)
        return listOf(dir, File(dir, "release"), File(dir, "debug"))
            .firstOrNull { hasLib(it) }
            ?: dir.takeIf { it.isDirectory }
            ?: dir
    }

    // ②③ 约定目录（找不到就是 null，不猜）。
    val roots = listOf(
        File(project.rootDir.parentFile, "RustBuild/cargo-target"),
        project.rootDir.parentFile.parentFile?.let { File(it, "RustBuild/cargo-target") },
        File(System.getProperty("user.home"), "RustBuild/cargo-target"),
    ).filterNotNull()
    return roots.filter { it.isDirectory }
        .flatMap { listOf(File(it, "release"), File(it, "debug")) }
        .firstOrNull { hasLib(it) }
}

val luciolaNativeDir: File? = resolveLuciolaNativeDir()

if (luciolaNativeDir == null) {
    logger.warn(
        ":core luciola 原生库未找到 —— 依赖真引擎的用例将被跳过（不是失败）。" +
            "要跑它们：TENON_LUCIOLA_NATIVE=<cargo-target/release 或 debug> ./gradlew :core:jvmTest",
    )
}

tasks.withType<Test>().configureEach {
    val override = System.getProperty("jna.library.path")
    when {
        override != null -> systemProperty("jna.library.path", override)
        luciolaNativeDir != null -> systemProperty("jna.library.path", luciolaNativeDir.absolutePath)
    }
    // 让用例自己判断「能不能跑真引擎」；空串 = 没有。
    systemProperty("tenon.luciola.nativeDir", luciolaNativeDir?.absolutePath ?: "")
    // crypto-stdlib 接线对拍用例读 Kotlin 真跑 golden；路径只从仓库相对约定取，
    // 允许显式系统属性覆盖（CI / 本机重录）。缺文件时用例如实 SKIP，不冒充通过。
    systemProperty(
        "tenon.crypto.golden",
        System.getProperty("tenon.crypto.golden")
            ?: rootProject.file("core/src/jvmTest/resources/rust-strip-golden/crypto-stdlib/golden.jsonl").absolutePath,
    )
    // 批四薄校验 / QR 的接线对拍读各自 Kotlin 真跑 golden；同样只从仓库相对约定取。
    systemProperty(
        "tenon.validation.golden",
        System.getProperty("tenon.validation.golden")
            ?: rootProject.file("core/src/jvmTest/resources/rust-strip-golden/crypto-stdlib/validation-golden.jsonl").absolutePath,
    )
    systemProperty(
        "tenon.qr.golden",
        System.getProperty("tenon.qr.golden")
            ?: rootProject.file("core/src/jvmTest/resources/rust-strip-golden/crypto-stdlib/qr-golden.jsonl").absolutePath,
    )
    // protocol 随机差分录制器的输出目录：默认写 build/ 下（不污染入库 golden），
    // --rerecord 传系统属性指向暂存目录做逐字节对账。仓库相对约定，不写死个人路径。
    systemProperty(
        "tenon.protocol.random.out",
        System.getProperty("tenon.protocol.random.out")
            ?: rootProject.file("build/protocol-random-diff").absolutePath,
    )
    // session 随机差分录制器的输出目录：与 protocol 同口径，默认 build/ 下（不污染入库 golden），
    // --rerecord 传系统属性指向暂存目录逐字节对账。仓库相对约定，不写死个人路径。
    systemProperty(
        "tenon.session.random.out",
        System.getProperty("tenon.session.random.out")
            ?: rootProject.file("build/session-random-diff").absolutePath,
    )
    // persist 随机差分录制器的输出目录：与 session/protocol 同口径，默认 build/ 下
    // （不污染入库 golden），--rerecord 传系统属性指向暂存目录逐字节对账。仓库相对约定，
    // 不写死个人路径。
    systemProperty(
        "tenon.persist.random.out",
        System.getProperty("tenon.persist.random.out")
            ?: rootProject.file("build/persist-random-diff").absolutePath,
    )
    // transport 双实现编解码对拍录制器：输入 / 输出目录 / golden 文件名可由系统属性覆盖
    // （--rerecord 指向暂存目录逐字节对账）；默认仓库相对约定，不写死个人路径。
    systemProperty(
        "tenon.transport.parity.input",
        System.getProperty("tenon.transport.parity.input")
            ?: "crates/transport/cases/transport-random-inputs.jsonl",
    )
    systemProperty(
        "tenon.transport.parity.out",
        System.getProperty("tenon.transport.parity.out")
            ?: rootProject.file("build/transport-parity").absolutePath,
    )
    systemProperty(
        "tenon.transport.parity.golden",
        System.getProperty("tenon.transport.parity.golden")
            ?: "transport-random-golden.jsonl",
    )
}

// ## 为什么验收用例要单独一个 JVM
//
// `ChannelFileTransferE2ETest` 是**真验收**：两条真实 luciola 加密信道、真实分块窗口、
// 真落盘 50MB 再校验 sha256，跑一次 ~40s 并持续做文件 IO。把它放进 `:core:jvmTest`
// 会把同一 JVM 里后续的 luciola 握手用例挤到超时 —— 实测连跑时
// `binaryChunkFrameFromTrustedPeerCarriesPeerEndpoint` 这类用例会在 10s 上超时，
// 单个类跑却是绿的（683/683）。所以判据拆成两条，都跑才算过：
//
//   ./gradlew :core:jvmTest              # 单元/协议（四套 JVM 套件的一项）
//   ./gradlew :core:jvmAcceptanceTest    # ≥50MB 信道验收（goal 第 3 步证据）
val jvmAcceptanceTest = tasks.register<Test>("jvmAcceptanceTest") {
    group = "verification"
    description = "luciola 信道 ≥50MB 验收（真实信道 + 真实落盘 + sha256 一致）"
    val base = tasks.named<Test>("jvmTest")
    dependsOn("jvmTestClasses")
    testClassesDirs = base.get().testClassesDirs
    classpath = base.get().classpath
    filter {
        includeTestsMatching("com.kapp.tenon.core.transport.ChannelFileTransferE2ETest")
    }
    // **必须与上面 tasks.withType<Test> 同一份 release 路径**。
    //
    // 这里原来硬编码成 `cargo-target/debug`，而本文件上面对 release 的注释已经写明：
    // debug 引擎的 AES-GCM/握手未优化，同一条数据面慢 6-8 倍（50MB：3s vs 46s），
    // 「拿 debug 的数去验收会得到『加密信道就是慢』的错误结论。」
    //
    // 实际后果（2026-10-27 查明）：这条验收长期跑在 debug 引擎上 ——
    //   ① 吞吐只有 0.15-0.16 MiB/s，被误判成协议/加密的问题，查了十几轮；
    //   ② 上游 Rust 的修复（取消安全 recv、写失败不丢帧、LinkStats 新字段）
    //      **一次都没被这条验收执行过**，因为它加载的是另一个 .so/.dylib；
    //   ③ 装上 0.4.6 的 6 字段 LinkStats 后，debug 那份旧引擎只有 4 字段，
    //      读 stats() 直接 BufferUnderflowException —— 这才把真相暴露出来。
    // 与上面 tasks.withType<Test> 同一份解析结果（不要在这里另算一遍，否则又是两份真相）。
    val override = System.getProperty("jna.library.path")
    when {
        override != null -> systemProperty("jna.library.path", override)
        luciolaNativeDir != null -> systemProperty("jna.library.path", luciolaNativeDir.absolutePath)
    }
    systemProperty("tenon.luciola.nativeDir", luciolaNativeDir?.absolutePath ?: "")
    // 一次只跑一条：这条用例独占端口与磁盘，并行只会互相干扰。
    maxParallelForks = 1
}

// 单元套件里排除这条验收：它由 jvmAcceptanceTest 负责。
tasks.named<Test>("jvmTest") {
    exclude("**/ChannelFileTransferE2ETest*")
}
// ── 发行方基础设施：WAN 信令 / 中继 / STUN ────────────────────────────────────────
//
// 这三个地址属于「谁发布这个包」，不属于用户 —— 用户既不知道也不该知道。
// 但它们同样**不属于仓库**：公开仓不该带自己的部署地址（同 §2.7-1 的可复现性口径，
// 且地址一进仓就再也删不掉）。所以走构建期注入：
//
//     ./gradlew :androidApp:assembleRelease -Ptenon.wan.signaling=wss://…/ws \
//         -Ptenon.wan.relay=wss://…/ws -Ptenon.wan.stun=stun:…
//
// **缺省值就是下面这行 `luciolaPublicSignaling`**（不是空串）：不传任何 `-P` 时，
// 发布/调试包一律带这条公共信令地址，`WanHostDefaults.available` 为 true。
// 换部署传 `-Ptenon.wan.signaling=wss://…`；`-Ptenon.wan.offline=true` 则是唯一的
// 「整段关闭」通道（企业内网/离线分发包用：端点空串 ⇒ 卡不画、WAN 不装配、直连行为逐字不变）。
// 生成物落在 build/ 下，不进版本库。
// 这个地址是**上游（luciola）对外提供的公共 Worker**，不是本仓自己的部署（与 Firefly 的
// `DEFAULT_SIGNALING_ENDPOINT` 同一个）。它在部分网络下会被 DNS 劫持（`*.workers.dev`
// 在实测网络里 TLS 直接 reset），所以自建部署必须走 `-P`/离线两档，不能指望它可达。
val luciolaPublicSignaling: String = "wss://luciola-signaling.kexuejin.workers.dev/ws"
val wanOffline: Boolean = (findProperty("tenon.wan.offline") as String?)?.toBoolean() == true
val wanSignaling: String = if (wanOffline) {
    ""
} else {
    (findProperty("tenon.wan.signaling") as String?).orEmpty().ifBlank { luciolaPublicSignaling }
}
val wanRelay: String = (findProperty("tenon.wan.relay") as String?).orEmpty()
val wanStun: String = (findProperty("tenon.wan.stun") as String?).orEmpty()

val generateWanPublisherDefaults = tasks.register("generateWanPublisherDefaults") {
    val outDir = layout.buildDirectory.dir("generated/wan/commonMain/kotlin")
    inputs.property("signaling", wanSignaling)
    inputs.property("relay", wanRelay)
    inputs.property("stun", wanStun)
    outputs.dir(outDir)
    doLast {
        fun lit(s: String) = s.replace("\\", "\\\\").replace("\"", "\\\"").replace("$", "\\$")
        val file = outDir.get().file("com/kapp/tenon/core/transport/WanPublisherDefaults.kt").asFile
        file.parentFile.mkdirs()
        file.writeText(
            """
            // 生成文件 —— 不要手改，改 core/build.gradle.kts 的 `tenon.wan.*` 注入。
            package com.kapp.tenon.core.transport

            internal object WanPublisherDefaults {
                const val SIGNALING_ENDPOINT: String = "${lit(wanSignaling)}"
                const val RELAY_ENDPOINT: String = "${lit(wanRelay)}"
                const val STUN_SERVER: String = "${lit(wanStun)}"
            }

            """.trimIndent(),
        )
    }
}

kotlin.sourceSets.commonMain { kotlin.srcDir(generateWanPublisherDefaults) }
