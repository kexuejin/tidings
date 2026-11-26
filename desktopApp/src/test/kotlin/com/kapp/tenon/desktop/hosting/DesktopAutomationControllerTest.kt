// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.agent.schedule.FireVerdict
import com.kapp.tenon.agent.schedule.ScheduleFirePort
import com.kapp.tenon.agent.schedule.UserScheduleRunner
import com.kapp.tenon.agent.schedule.UserScheduleStore
import com.kapp.tenon.feature.automation.AutomationDraft
import com.kapp.tenon.feature.automation.AutomationRunResult
import com.kapp.tenon.feature.automation.AutomationSave
import kotlinx.coroutines.runBlocking
import java.io.File
import kotlin.io.path.createTempDirectory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 桌面适配器的**行为**测试（不是只数源码）：真 store 落临时文件、真 runner 判到点，
 * 只把 fire 端口换成可判定的假实现。关心的是「UI 拿到的结果是不是事实」：
 *
 * - 非法 cron / 空字段在写入边界被拒，文件里不留半条；
 * - 只有 runner 真派单成功才报 Ran，其余（停用 / 目标缺失）一律 NotRan 带原因；
 * - 文件损坏时读失败带原因，不静默当空表。
 */
class DesktopAutomationControllerTest {

    private fun newDir(): File = createTempDirectory(prefix = "sched-ui-").toFile().also {
        it.deleteOnExit()
    }

    private fun draft(
        name: String = "daily ping",
        cron: String = "0 9 * * 1",
        bot: String = "ping-bot",
    ) = AutomationDraft(
        name = name,
        cron = cron,
        timezone = "UTC",
        enabled = true,
        missedFirePolicy = "RUN_ONCE",
        botPluginId = bot,
        prompt = "say hello",
        convId = "conv-1",
    )

    @Test
    fun `cron校验走真解析器并给出理由`() {
        val controller = DesktopAutomationController(newDir().absolutePath) { null }
        assertNull(controller.validateCron("0 9 * * 1"))
        val reason = controller.validateCron("* * * *")
        assertNotNull(reason, "5 字段缺一字段必须被拒")
        assertTrue(reason.contains("5"), "理由要带上解析器给出的说明，UI 才给得出原因：$reason")
        assertNotNull(controller.validateTimezone("Not/AZone"), "坏时区必须给出理由")
        assertNull(controller.validateTimezone("UTC"))
    }

    @Test
    fun `表单非法与写失败分开报且不落半条`() = runBlocking {
        val dir = newDir()
        val controller = DesktopAutomationController(dir.absolutePath) { null }

        val blank = controller.save(draft(name = "  "))
        assertIs<AutomationSave.Rejected>(blank, "空名字必须在写入边界被拒")
        val badCron = controller.save(draft(cron = "* * * *"))
        assertIs<AutomationSave.Rejected>(badCron)
        assertTrue(badCron.reason.isNotBlank(), "cron 非法要带真实理由")

        val file = File(dir, "user-schedules.json")
        assertTrue(!file.exists(), "被拒的表单不能落盘留下半条任务")

        val ok = controller.save(draft())
        val id = assertIs<AutomationSave.Ok>(ok).id
        val duplicateIdFailures = controller.save(draft().copy(id = id))
        // 同 id 复制走 update 路径：底座允许更新同一条，不算失败。
        assertIs<AutomationSave.Ok>(duplicateIdFailures)
        assertEquals(1, controller.load().tasks.size, "更新不能悄悄多建一条")
    }

    @Test
    fun `立即运行只在真派单成功时报Ran其余如实带原因`() = runBlocking {
        val dir = newDir()
        var verdict: FireVerdict = FireVerdict.Dispatched("session-1", "ok")
        val controller = DesktopAutomationController(dir.absolutePath) { store ->
            UserScheduleRunner(store, ScheduleFirePort { _, _ -> verdict })
        }
        val id = assertIs<AutomationSave.Ok>(controller.save(draft())).id

        val ran = controller.runNow(id)
        assertIs<AutomationRunResult.Ran>(ran)
        assertEquals("session-1", ran.sessionId)
        assertNotNull(controller.load().tasks.single().lastRunAt, "真跑了才推进运行态")

        controller.setEnabled(id, false)
        val disabled = controller.runNow(id)
        assertIs<AutomationRunResult.NotRan>(disabled)
        assertTrue(disabled.reason.contains("disabled"), "停用要如实说没跑，不能报成功")

        controller.setEnabled(id, true)
        verdict = FireVerdict.TargetMissing("no registered plugin: ping-bot")
        val missing = controller.runNow(id)
        assertIs<AutomationRunResult.NotRan>(missing)
        assertTrue(missing.reason.contains("no registered plugin"), "目标缺失必须带真实理由：$missing")
    }

    @Test
    fun `读失败给原因不静默当空表`() = runBlocking {
        val dir = newDir()
        File(dir, "user-schedules.json").writeText("{ this is not json")
        val controller = DesktopAutomationController(dir.absolutePath) { null }
        val loaded = controller.load()
        assertTrue(loaded.tasks.isEmpty())
        assertNotNull(loaded.error, "文件损坏必须报原因，不能静默当空表（那会让用户以为任务还在）")
        assertTrue(loaded.error!!.isNotBlank())
    }

    @Test
    fun `修好文件后重试重建store不再返回构造时的缓存异常`() = runBlocking {
        val dir = newDir()
        val file = File(dir, "user-schedules.json")
        file.writeText("{ this is not json")
        val controller = DesktopAutomationController(dir.absolutePath) { null }
        assertNotNull(controller.load().error)

        // 外部把文件修好：旧实现缓存了构造时的异常，UI 的「重试」只是再 load 一次 → 永远失败。
        file.writeText("{\"schemaVersion\":${UserScheduleStore.SCHEMA_VERSION},\"schedules\":[]}")
        val after = controller.load()
        assertNull(after.error, "重试必须重新构造 store，不能返回构造时缓存的异常")
        assertTrue(after.tasks.isEmpty())

        val saved = controller.save(draft())
        assertIs<AutomationSave.Ok>(saved)
        assertEquals(1, controller.load().tasks.size, "重建后的 store 必须仍落在同一个文件上")
    }
}
