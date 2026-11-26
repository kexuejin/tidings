// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 内置 CLI 驱动的**覆盖守卫**。
 *
 * [CliDriverSpecs] 是「每家驱动是什么」的单一来源。凡是列得出表的消费面，都必须与它对齐：
 * 少一家 = 装了却派不到 / 配了模型不生效；多一家 = 表里没有的野驱动没人管。两类都是
 * 编译通过、测试全绿、只在真机暴露的缺陷，所以在这里一次性钉死。
 *
 * 派生面（[BotProfiles] / [DriverModelFlags]）直接读身份卡，本守卫钉「没有改回手写」；
 * 其余四处（凭证白名单、装配、发现、UI 显示名）是行为/敏感值，不搬进身份卡，用源码扫描
 * 比对其键集。模型目录与登录态探针执行器已退役，本守卫不再扫描其宿主实现。
 * 判据用合成输入 + 固定源码路径，不读本机环境，过 envDependentTestGate。
 */
class CliDriverCoverageGuardTest {

    private fun live(path: String): String = GuardSourceScan.stripComments(GuardSourceScan.read(path))

    /**
     * 身份卡真源守卫：`driver-specs.json` 是唯一真源，`builtins` 只能引用它的投影产物。
     *
     * 两类漂移都要红：
     * 1. JSON 与公开的 [CliDriverSpecs.keys] 不一致 —— 说明有人改了 JSON 没投影，或反过来；
     * 2. `builtins` 又长出一份手写清单 —— 重新制造两份真相，守卫就会对着假的那份全绿。
     *
     * 读的是仓库里的 JSON + Kotlin 源码（合成输入、固定路径），不读本机环境，过
     * envDependentTestGate。逐字节的 JSON↔生成物一致由 `:driverSpecDrift` 在构建期守。
     */
    @Test
    fun driverSpecJsonIsTheSingleSourceOfTruth() {
        val root = GuardSourceScan.scaffoldRoot()
        val jsonFile = java.io.File(root, "agent-contract/driver-specs.json")
        assertTrue(jsonFile.isFile, "身份卡真源缺失：agent-contract/driver-specs.json")
        val jsonText = jsonFile.readText()
        val jsonKeys = Regex("\"key\"\\s*:\\s*\"([a-z0-9]+)\"")
            .findAll(jsonText).map { it.groupValues[1] }.toSet()
        assertEquals(
            CliDriverSpecs.keys, jsonKeys,
            "driver-specs.json 的 key 集必须与 CliDriverSpecs.keys 严格相等（改真源要重投影）",
        )

        val specs = live("agent-contract/src/main/kotlin/com/kapp/tenon/agent/drivers/CliDriverSpecs.kt")
        assertTrue(
            Regex("""val builtins\s*:\s*List<Spec>\s*=\s*driverSpecRows""").find(specs) != null,
            "builtins 必须引用 JSON 投影产物 driverSpecRows（不许手写清单）",
        )
        // builtins 之后到 byKey 之间若有手写清单，这里不该出现 Spec(" 这种位置参数构造。
        val builtinsSlice = specs.substring(
            specs.indexOf("val builtins: List<Spec>"),
            specs.indexOf("val byKey:"),
        )
        assertTrue(
            Regex("Spec\\(\"([a-z0-9]+)").find(builtinsSlice) == null,
            "builtins 不许再手写清单（两份真相必然漂）—— 改 JSON 后跑 :driverSpecProject",
        )
    }

    /**
     * 取函数体：从签名起按**括号配对**收到与之配对的收尾大括号。
     *
     * 早先按「行首无缩进的 `}`」截断，只够用在类里独占一行的顶层函数上；换成
     * `= when (…) { … }` 这种表达式体后，`when` 的收尾也缩进、类收尾才是列 0，
     * 于是一路吃到文件末尾，把邻居函数也算了进来（守卫会因别人的表而变绿）。
     */
    private fun bodyOf(source: String, signature: String): String {
        val start = source.indexOf(signature).takeIf { it >= 0 }
            ?: throw AssertionError("找不到函数签名：$signature")
        var depth = 0
        for (i in start until source.length) {
            when (source[i]) {
                '{' -> depth++
                '}' -> {
                    depth--
                    if (depth == 0) return source.substring(start, i + 1)
                }
            }
        }
        throw AssertionError("函数体没有收尾大括号：$signature")
    }

    @Test
    fun derivedConsumersStillReadTheSpec() {
        val profiles = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/BotProfiles.kt")
        assertTrue("CliDriverSpecs.builtins" in profiles, "BotProfiles.known 必须从身份卡派生")

        val flags = live("agent-contract/src/main/kotlin/com/kapp/tenon/agent/drivers/DriverModelFlags.kt")
        assertTrue("CliDriverSpecs.builtins" in flags, "DriverModelFlags 必须从身份卡派生，别再手写模型旗标表")
    }

    /**
     * 批5 反向钉：多棒审查选人链已随大脑编排退役（deniedMarkers 明禁「多棒审查」），
     * 只留身份卡静态字段、不许活代码重新长出「选干活棒/审核棒」的零件。
     *
     * 扫活代码（剥注释）与 JSON 真源，不读本机环境：任一被禁符号复活即红。
     */
    @Test
    fun reviewSelectionChainStaysRemoved() {
        val profiles = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/BotProfiles.kt")
        val spec = live("agent-contract/src/main/kotlin/com/kapp/tenon/agent/drivers/CliDriverSpecs.kt")
        val runtime = live("agent-contract/src/main/kotlin/com/kapp/tenon/agent/drivers/DriverSpecRuntime.kt")
        val registry = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginRegistry.kt")
        val json = java.io.File(GuardSourceScan.scaffoldRoot(), "agent-contract/driver-specs.json").readText()

        for (forbidden in listOf(
            "defaultWorkerKey", "defaultReviewerKey", "crossVendorReviewerNames",
            "workerPreference", "reviewerPreference", "enum class Role", "defaultRole",
        )) {
            assertFalseRegExp(profiles, Regex.escape(forbidden), "BotProfiles 不许复活选人链零件：$forbidden")
        }
        for (forbidden in listOf("workerKeys", "reviewerKeys", "workerPriority", "reviewerPriority")) {
            assertFalseRegExp(spec, Regex.escape(forbidden), "CliDriverSpecs 不许复活优先序零件：$forbidden")
            assertFalseRegExp(runtime, Regex.escape(forbidden), "DriverSpecRuntime 不许复活优先序投影：$forbidden")
            assertFalseRegExp(json, Regex.escape(forbidden), "driver-specs.json 不许复活优先序字段：$forbidden")
        }
        assertFalseRegExp(registry, "defaultRole", "插件注册不许再传岗位参数")
    }

    @Test
    fun providerEnvCoversEverySpecKey() {
        val code = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliProviderEnv.kt")
        val keys = Regex("""cliDriverId\("([a-z0-9]+)"\)""").findAll(code)
            .map { it.groupValues[1] }.toSet()
        assertEquals(CliDriverSpecs.keys, keys, "CliProviderEnv.forDriver 必须与身份卡键集严格相等")
    }

    @Test
    fun registrationCoversEverySpecKey() {
        val code = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliSubprocessDriver.kt")
        val keys = Regex("""cliDriverId\("([a-z0-9]+)"\)""").findAll(code)
            .map { it.groupValues[1] }.toSet()
        assertEquals(CliDriverSpecs.keys, keys, "cliDriverRegistrations 必须与身份卡键集严格相等")
    }

    @Test
    fun discoveryCoversEverySpecKey() {
        val code = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliDiscovery.kt")
        val keys = Regex("fun resolve([A-Z][A-Za-z]*)Cli\\(").findAll(code)
            .map { it.groupValues[1].lowercase() }.toSet()
        assertEquals(CliDriverSpecs.keys, keys, "CliDiscovery 必须为每家内置 CLI 提供 resolve 入口")
    }

    /**
     * 沙箱网络策略必须从真源来：`driver-specs.json` 的 `networkPolicy` 是唯一判据。
     *
     * 从前这里是「默认值必须是字面量 OPEN」——守的是实现参数，而 JSON 里的声明零消费：把某家
     * 改成 AIR_GAPPED 只会写进生成物、不影响任何一条命令（症状是「策略改了没反应」）。
     * 现在守两件事：
     * 1. 默认值读 [OsSandboxGuard.declaredPolicyOf]，装配点不许再写字面量档位；
     * 2. 且每家内置驱动当前都声明 OPEN（云 API 必备）——真有断网驱动时连这条断言和理由一起改。
     */
    @Test
    fun sandboxNetworkPolicyComesFromTheSpecProjection() {
        val code = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/SandboxedCliDriver.kt")
        assertTrue(
            "OsSandboxGuard.declaredPolicyOf(driverId)" in code,
            "SandboxedCliDriver.networkPolicy 默认值必须读 JSON 声明（OsSandboxGuard.declaredPolicyOf）",
        )

        val registrations = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliSubprocessDriver.kt")
        assertFalseRegExp(
            registrations,
            "networkPolicy\\s*=\\s*OsSandboxGuard\\.NetworkPolicy\\.",
            "装配点不许再写字面量网络策略（真源在 JSON 的 networkPolicy）",
        )

        // 三档映射的守卫是**编译期**的：declaredPolicyOf 的 when 没有 else，新增档位就编不过。
        for (key in CliDriverSpecs.keys) {
            assertEquals(
                CliDriverSpecs.NetworkPolicy.OPEN,
                CliDriverSpecs.networkPolicyOf(DriverKeys.cliDriverId(key)),
                "$key 当前声明为 OPEN（模型 API 必须出网）；改档位请连同这条断言与理由一起改",
            )
        }
    }

    /** 断言源码里不出现给定正则（守卫用，避免在别处重复 import assertFalse）。 */
    private fun assertFalseRegExp(code: String, regex: String, message: String) {
        assertTrue(Regex(regex).find(code) == null, message)
    }

    /**
     * 批1 行为声明面（envKeys / homeLinks / networkPolicy / sandboxMode）的真源守卫。
     *
     * 两类漂移都要红：
     * 1. 生产代码又长出第二份硬编码（白名单 listOf、挂载清单、sandbox 三值 when）——
     *    那会让 JSON 改了却不生效，守卫对着投影全绿、真机照旧错；
     * 2. JSON 里的声明与生产可读的投影脱钩（键集对不上身份卡）。
     */
    @Test
    fun behaviorDeclarationsAreReadFromTheSpecProjection() {
        val root = GuardSourceScan.scaffoldRoot()
        val json = java.io.File(root, "agent-contract/driver-specs.json").readText()

        // JSON 的 networkPolicy 必须每家**显式**声明（缺席 = 校验器会红，这里再钉一层）。
        // 具体档位是否合理由 sandboxNetworkPolicyComesFromTheSpecProjection 判。
        val policyCount = Regex("\"networkPolicy\"\\s*:\\s*\"[A-Z_]+\"").findAll(json).count()
        assertEquals(CliDriverSpecs.keys.size, policyCount, "每家都必须显式声明 networkPolicy")

        // sandboxHomeLinks 的 owner 必须归属身份卡或 shared（codegen 已校验，守卫钉生产读投影）。
        val sandbox = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/WorktreeSandbox.kt")
        assertTrue(
            "CliDriverSpecs.sandboxHomeLinks" in sandbox,
            "SANDBOX_CREDENTIAL_ENTRIES 必须读 JSON 投影，不许再手写挂载清单",
        )
        assertFalseRegExp(
            sandbox,
            "\\\".gemini\\\"|\\\".codebuddy\\\"|\\\".zcode\\\"",
            "WorktreeSandbox 不许再出现手写挂载目录字面量（真源在 JSON）",
        )

        // CliProviderEnv：7 张白名单必须来自投影，不许回到硬编码 listOf("ANTHROPIC_...")。
        val env = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliProviderEnv.kt")
        assertEquals(
            CliDriverSpecs.keys.size,
            Regex("""CliDriverSpecs\.envKeysOf\(DriverKeys\.cliDriverId\("([a-z0-9]+)"\)\)""")
                .findAll(env).map { it.groupValues[1] }.toSet().size,
            "CliProviderEnv 每家都必须从投影取白名单",
        )
        assertFalseRegExp(
            env,
            "\\\"ANTHROPIC_BASE_URL\\\"|\\\"DEEPSEEK_API_KEY\\\"|\\\"CODEBUDDY_API_KEY\\\"",
            "CliProviderEnv 不许再手写凭证白名单键（真源在 JSON）",
        )

        // codexSandboxMode 必须读投影的合法值/默认，不许再写死三值 when。
        val driver = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliSubprocessDriver.kt")
        assertTrue(
            "CliDriverSpecs.sandboxModeOf" in driver,
            "codexSandboxMode 必须读 JSON 投影的 sandboxMode 声明",
        )
        assertFalseRegExp(
            driver,
            "\\\"danger-full-access\\\" -> raw|else -> \\\"workspace-write\\\"",
            "codexSandboxMode 不许再硬编码合法值/默认（真源在 JSON）",
        )

        // 投影访问器本身可用：每家键都能查到非空 or 空表（agy 合法空）。
        for (key in CliDriverSpecs.keys) {
            val driverId = DriverKeys.cliDriverId(key)
            // envKeysOf 对裸键与 driverId 都应返回同一张表（stripCliSuffix 幂等）。
            assertEquals(
                CliDriverSpecs.envKeysOf(key),
                CliDriverSpecs.envKeysOf(driverId),
                "$key 的 envKeysOf 对裸键与 driverId 必须一致",
            )
        }
    }

    /**
     * 发现参数与启动形态（批2）的真源守卫：CliDiscovery 的 env 名/bin 名/应用包路径/
     * node 后缀必须来自投影，不许回到硬编码清单。
     *
     * aliases 刻意不在本表也不在此守卫：它是身份地基（DriverKeys），已是单一真源，
     * 且 DriverKeySingleSourceGuardTest 钉死不许第二份规则（含 -cli 通用算法服务 native）。
     */
    @Test
    fun discoveryAndLaunchReadFromTheSpecProjection() {
        val disc = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliDiscovery.kt")
        assertTrue(
            "CliDriverSpecs.discoveryOf" in disc && "CliDriverSpecs.launch" in disc,
            "CliDiscovery 必须从投影读发现参数与 launch 规则",
        )
        // 不许再出现硬编码的 env 名 / bin 名 / 应用包相对路径字面量。
        assertFalseRegExp(
            disc,
            "\\\"TENON_(CLAUDE|CODEX|AGY|OPENCODE|DSH|CODEBUDDY|ZCODE)_CLI\\\"",
            "CliDiscovery 不许手写 ENV_*_CLI 值（真源在 JSON）",
        )
        assertFalseRegExp(
            disc,
            "WorkBuddy\\.app/Contents|ZCode\\.app/Contents",
            "CliDiscovery 不许手写应用包相对路径（真源在 JSON）",
        )
        // 只查 launchOf 函数体：zcodeBundledProviderConfigOf 里的 .cjs 是配置路径推导，
        // 那是机制不是 launch 判定，合法。
        val launchBody = bodyOf(disc, "fun launchOf(cliPath: String)")
        assertTrue(
            "CliDriverSpecs.launch.nodeExtensions" in launchBody,
            "launchOf 必须按 JSON 投影的 nodeExtensions 判定，不许硬编码后缀",
        )
        assertFalseRegExp(
            launchBody,
            "\\\"\\.cjs\\\"|\\\"\\.js\\\"",
            "launchOf 不许硬编码 node 后缀（真源在 JSON 的 launch）",
        )

        // 投影访问器逐家可用，值与身份卡键集对齐。
        for (key in CliDriverSpecs.keys) {
            val d = CliDriverSpecs.discoveryOf(DriverKeys.cliDriverId(key))
                ?: throw AssertionError("$key 缺 discovery 投影")
            assertTrue(d.envVar.startsWith("TENON_"), "$key 的 discovery.envVar 形态不对：${d.envVar}")
            assertTrue(d.bin.isNotBlank(), "$key 的 discovery.bin 不许空")
        }
        assertTrue(
            CliDriverSpecs.launch.nodeExtensions.containsAll(listOf(".cjs", ".js")),
            "launch 投影必须含 .cjs/.js 两种 node 脚本形态",
        )
    }

    /**
     * argv 模板（批3）的真源守卫：生产装配必须从 JSON 投影取 token 骨架，
     * 不许再在 helper 里手写 `listOf("-p", prompt, ...)`——那是「模型旗标插哪」靠人记忆的旧世界。
     */
    @Test
    fun argvTemplatesAreRenderedFromTheSpecProjection() {
        val driver = live("agentNode/src/main/kotlin/com/kapp/tenon/agent/drivers/CliSubprocessDriver.kt")
        assertTrue(
            "CliArgv.render" in driver && "CliDriverSpecs.argvOf" in driver,
            "argv 必须经 CliArgv.render + CliDriverSpecs.argvOf 渲染，模板骨架唯一真源在 JSON",
        )
        // 不许再出现各家 argv 的静态前缀骨架（旧世界的手写 listOf）。
        for (hardcoded in listOf(
            "\\\"--output-format\\\", \\\"stream-json\\\"",
            "\\\"run\\\", \\\"--standalone\\\", \\\"--auto\\\"",
            "\\\"--profile\\\", \\\"headless\\\", \\\"--json\\\"",
            "\\\"--mode\\\", \\\"yolo\\\", \\\"--json\\\"",
        )) {
            assertFalseRegExp(driver, hardcoded, "CliSubprocessDriver 不许再手写 argv 骨架：$hardcoded")
        }

        // 投影访问器逐家可用；plain 模板恰好一个 ${prompt}，且有 sandbox 模板的驱动其 plain 无提权旗标。
        val privilege = setOf("--permission-mode", "bypassPermissions", "--dangerously-skip-permissions", "-y")
        for (key in CliDriverSpecs.keys) {
            val a = CliDriverSpecs.argvOf(DriverKeys.cliDriverId(key))
                ?: throw AssertionError("$key 缺 argv 投影")
            assertEquals(1, a.plain.count { it == "\${prompt}" }, "$key 的 plain 模板 prompt 次数")
            if (a.sandbox != null) {
                assertTrue(
                    a.plain.none { it in privilege },
                    "$key 的 plain（裸路径）模板不许含提权旗标：${a.plain}",
                )
            }
            // 有续跑模板就必须带 ${session}（codegen 也校验，这里对投影再钉一层）。
            for (resume in listOf(a.resumePlain, a.resumeSandbox)) {
                if (resume != null) {
                    assertTrue("\${session}" in resume, "$key 的续跑模板必须含 \${session}")
                }
            }
        }
    }

    @Test
    fun uiDisplayNamesCoverEverySpecKey() {
        // 回落显示名只有一份手写表：`DriverBrand.displayNameOf`（名册读不到时才用得上）。
        // 从前 `formatDriverName` 里还抄了一份 `when`，两份表必然漂（`Codex CLI` vs `Codex`），
        // 所以那份抄件被删了 —— 这张表就是唯一的落点。
        // UI 显示名是通用函数，允许为历史/外部 agentKind 多留映射；但每家内置 CLI 必须有。
        val code = live("composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/theme/DriverBrand.kt")
        val body = bodyOf(code, "fun displayNameOf(driverKey: String): String = when")
        val keys = Regex("\"([a-z0-9]+)\" ->").findAll(body).map { it.groupValues[1] }.toSet()
        val missing = CliDriverSpecs.keys - keys
        assertTrue(missing.isEmpty(), "DriverBrand.displayNameOf 缺了内置 CLI 的回落名：$missing")

        // 反向钉子： DriverBrand.displayNameOf 是唯一的回落名表。
        // 原先 TeamRosterDialog.formatDriverName 另抄过一份 when，那份已随 team UI 整文件删除；
        // 现在扫全部生产 UI，`"codex" ->` 这类手写键分支只允许出现在 DriverBrand 里。
        val files = GuardSourceScan.kotlinFiles("composeApp/src/commonMain")
        assertTrue(files.isNotEmpty(), "驱动名表守卫一个 .kt 都没扫到 —— 空清单会让本用例恒真")
        val offenders = mutableListOf<String>()
        files.forEach { path ->
            if (path.endsWith("DriverBrand.kt")) return@forEach
            val body = live(path)
            CliDriverSpecs.keys.forEach { key ->
                if (Regex("\"" + Regex.escape(key) + "\" ->").find(body) != null) {
                    offenders += "$path -> $key"
                }
            }
        }
        assertTrue(
            offenders.isEmpty(),
            "DriverBrand.displayNameOf 之外又长出第二份驱动名表（两份表必然漂）：$offenders",
        )
    }
}
