// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.schedule

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.coroutines.runBlocking
import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermission
import java.time.LocalDateTime
import java.time.ZoneId
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * 用户定时任务底座的单测：cron 校验、文件 store 的 CRUD/原子写/读回、
 * runner 的 fail-closed（默认关、坏 cron、重复 id、目标不存在）与 missed-fire 策略。
 *
 * 时间全部注入固定值，不读机器时钟；派单用一个计数 fake，真派单通道由桌面壳的
 * bot-im 生产接缝测试覆盖（那条复现真 ping-bot → 真 IM 消息）。
 */
class UserScheduleCoreTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private val now = LocalDateTime.of(2026, 11, 25, 10, 7).atZone(zone).toInstant().toEpochMilli()
    private fun at(hour: Int, minute: Int): Long =
        LocalDateTime.of(2026, 11, 25, hour, minute).atZone(zone).toInstant().toEpochMilli()

    private lateinit var dir: File

    @BeforeTest
    fun setUp() {
        dir = Files.createTempDirectory("user-schedule-").toFile()
    }

    @AfterTest
    fun tearDown() {
        val paths = Files.walk(dir.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
        paths.forEach { runCatching { Files.deleteIfExists(it) } }
    }

    private fun target(text: String = "hello") = UserScheduleTarget("ping-bot", text, "group:conv-1")

    private fun draft(
        id: String = "s-1",
        cron: String = "*/15 * * * *",
        enabled: Boolean = true,
        policy: String = MissedFirePolicies.RUN_ONCE,
    ) = UserSchedule.create(
        id = id,
        name = "test schedule",
        cron = cron,
        timezone = zone.id,
        enabled = enabled,
        missedFirePolicy = policy,
        target = target(),
        now = now,
        zone = zone,
    )

    private fun storeFile(): File = File(dir, "user-schedules.json")

    // ---------------------------------------------------------------- cron 校验

    @Test
    fun validFiveFieldCronIsAcceptedAndComputesNextFire() {
        val s = draft(cron = "0 8 * * 1-5")
        val expected = LocalDateTime.of(2026, 11, 26, 8, 0).atZone(zone).toInstant().toEpochMilli()
        assertEquals(expected, s.nextRunAt, "工作日 08:00：周三上午的下一次是周四 08:00")
        assertTrue(s.nextRunAt > now, "nextRunAt 必须严格晚于基准")
        // 直接的合法表达式也过校验（星号、步长、列表、区间、周 7=周日）。
        listOf("* * * * *", "*/15 * * * *", "0 9 * * 1,3,5", "0 12 1 * 7").forEach {
            UserScheduleValidation.validate(draft(cron = it))
        }
    }

    @Test
    fun illegalCronIsRejectedAtValidationAndAtWrite() {
        val bad = listOf(
            "* * * *",           // 少一个字段
            "0 8 * * 1-5 *",     // 多一个字段
            "60 * * * *",        // 分钟越界
            "*/0 * * * *",       // 步长为零
            "0 9 * JAN *",       // 不认月份名
            "0 9 * * 5-1",       // 降序区间
        )
        bad.forEach { cron ->
            assertFailsWith<IllegalArgumentException>("cron 必须拒: $cron") {
                UserScheduleValidation.validate(draft(cron = cron))
            }
        }
        // 绕过工厂直接构造坏 cron，写入边界仍要拒（反向注入）。
        val forged = draft().copy(cron = "0 8 * *")
        val store = JsonUserScheduleStore(storeFile(), nowMillis = { now })
        assertFailsWith<IllegalArgumentException> { store.add(forged) }
        assertEquals(0, store.all().size, "被拒的写入不许留下半条记录")
    }

    // ------------------------------------------------------------ 存储 CRUD / 原子写

    @Test
    fun crudRoundTripsThroughDiskWithAtomicWriteAndPrivatePermissions() {
        val store = JsonUserScheduleStore(storeFile(), nowMillis = { now })
        store.add(draft())
        assertEquals(1, store.all().size)
        assertEquals(target(), store.get("s-1")!!.target)

        store.setEnabled("s-1", false)
        assertFalse(store.get("s-1")!!.enabled)
        store.setEnabled("s-1", true)
        assertTrue(store.get("s-1")!!.enabled)
        store.saveRunState("s-1", now, at(10, 15), 3)
        assertEquals(3, store.get("s-1")!!.missedRuns)

        val edited = store.get("s-1")!!.copy(name = "renamed")
        store.update(edited)
        assertEquals("renamed", store.get("s-1")!!.name)

        // 新实例从磁盘读回，证明不是内存假绿。
        val reopened = JsonUserScheduleStore(storeFile(), nowMillis = { now })
        assertEquals("renamed", reopened.get("s-1")!!.name)
        assertEquals(3, reopened.get("s-1")!!.missedRuns)
        assertTrue(reopened.delete("s-1"))
        assertFalse(reopened.delete("s-1"), "重复删除要如实返回 false")
        assertEquals(0, JsonUserScheduleStore(storeFile(), nowMillis = { now }).all().size)

        // 原子写：tmp 已 rename 走，不留残片；落盘文件只有属主可读写。
        assertFalse(File(dir, "user-schedules.json.tmp").exists())
        val perms = Files.getPosixFilePermissions(storeFile().toPath())
        assertEquals(
            setOf(
                PosixFilePermission.OWNER_READ,
                PosixFilePermission.OWNER_WRITE,
            ),
            perms,
        )
    }

    @Test
    fun duplicateIdAndUnknownUpdateAreRejected() {
        val store = JsonUserScheduleStore(storeFile(), nowMillis = { now })
        store.add(draft())
        assertFailsWith<IllegalArgumentException> { store.add(draft()) }
        assertFailsWith<IllegalArgumentException> { store.update(draft(id = "no-such")) }
        assertEquals(1, store.all().size)
    }

    @Test
    fun corruptOrWrongVersionFileFailsLoudlyInsteadOfSilentlyEmpty() {
        storeFile().writeText("{ this is not json")
        assertFailsWith<IllegalStateException> { JsonUserScheduleStore(storeFile(), nowMillis = { now }) }
        storeFile().writeText("{\"schemaVersion\":99,\"schedules\":[]}")
        assertFailsWith<IllegalArgumentException> { JsonUserScheduleStore(storeFile(), nowMillis = { now }) }
    }

    @Test
    fun persistFsyncsParentDirectoryAfterAtomicRename() {
        // 行为上原子写已由 crudRoundTripsThroughDiskWithAtomicWriteAndPrivatePermissions 覆盖；
        // 目录项是否 fsync 无法从单测的返回值观察，只能在源码层钉住顺序。
        val src = GuardSourceScan.stripComments(
            GuardSourceScan.read("agentNode/src/main/kotlin/com/kapp/tenon/agent/schedule/UserScheduleStore.kt"),
        )
        val moveAt = src.indexOf("Files.move(")
        val openAt = src.indexOf("FileChannel.open")
        assertTrue(moveAt >= 0 && openAt > moveAt, "rename 后必须打开父目录 fd")
        // 文件内容早先也有一次 force(true)；这里要的是 rename 之后那次目录 fd 的。
        val forceAt = src.indexOf(".force(true)", openAt)
        assertTrue(forceAt > openAt, "rename 后必须对父目录 fd force(true)，否则原子但不持久")
        assertTrue(src.contains("StandardOpenOption.READ"), "目录只能以只读方式打开")
    }

    /** 写盘替身：构造时走正常路径，之后把路径换到「父级是普通文件」的非法位置，注入 persist 失败。 */
    private class FailOnPersistFile(path: String) : File(path) {
        var failingPath: String? = null
        override fun getAbsolutePath(): String = failingPath ?: super.getAbsolutePath()
    }

    @Test
    fun failedPersistLeavesInMemoryStateExactlyAsBeforeForEveryWriteMethod() {
        val failingFile = FailOnPersistFile(storeFile().absolutePath)
        val store = JsonUserScheduleStore(failingFile, nowMillis = { now })
        store.add(draft())
        val baseline = store.get("s-1")!!

        val blocker = File(dir, "not-a-directory")
        blocker.writeText("x")
        failingFile.failingPath = File(blocker, "child.json").absolutePath

        assertFailsWith<IllegalStateException> { store.add(draft(id = "s-2")) }
        assertEquals(listOf("s-1"), store.all().map { it.id }, "add 写失败不许在内存里留下新任务")

        assertFailsWith<IllegalStateException> { store.update(baseline.copy(name = "changed")) }
        assertEquals(baseline.name, store.get("s-1")!!.name, "update 写失败不许改内存")

        assertFailsWith<IllegalStateException> { store.setEnabled("s-1", false) }
        assertTrue(store.get("s-1")!!.enabled, "setEnabled 写失败不许改内存")

        assertFailsWith<IllegalStateException> { store.saveRunState("s-1", now, now, 7) }
        assertEquals(baseline.missedRuns, store.get("s-1")!!.missedRuns, "saveRunState 写失败不许改内存")

        assertFailsWith<IllegalStateException> { store.delete("s-1") }
        assertEquals(1, store.all().size, "delete 写失败不许从内存移除")

        // 磁盘原文件仍是 baseline；新实例读回不幻不丢。
        val reopened = JsonUserScheduleStore(storeFile(), nowMillis = { now })
        assertEquals(listOf("s-1"), reopened.all().map { it.id })
        assertEquals(baseline.name, reopened.get("s-1")!!.name)
    }

    // ------------------------------------------------------------------ 触发机制

    private class FakeStore(private var current: List<UserSchedule>) : UserScheduleStore {
        override fun all(): List<UserSchedule> = current
        override fun get(id: String): UserSchedule? = current.firstOrNull { it.id == id }
        override fun add(schedule: UserSchedule) {
            UserScheduleValidation.validate(schedule)
            current = current + schedule
        }
        override fun update(schedule: UserSchedule) {
            current = current.map { if (it.id == schedule.id) schedule else it }
        }
        override fun delete(id: String): Boolean {
            val next = current.filterNot { it.id == id }
            val changed = next.size != current.size
            current = next
            return changed
        }
        override fun setEnabled(id: String, enabled: Boolean): Boolean {
            current = current.map { if (it.id == id) it.copy(enabled = enabled) else it }
            return current.any { it.id == id }
        }
        override fun saveRunState(id: String, lastRunAt: Long?, nextRunAt: Long, missedRuns: Int): Boolean {
            current = current.map {
                if (it.id == id) it.copy(lastRunAt = lastRunAt, nextRunAt = nextRunAt, missedRuns = missedRuns) else it
            }
            return current.any { it.id == id }
        }
    }

    private class RecordingFire(private val verdict: FireVerdict = FireVerdict.Dispatched("sess-1", "finished")) :
        ScheduleFirePort {
        val calls = mutableListOf<UserScheduleTarget>()
        override suspend fun fire(target: UserScheduleTarget, scheduleName: String): FireVerdict {
            calls += target
            return verdict
        }
    }

    @Test
    fun runNowDispatchesAndAdvancesRunState() {
        runBlocking {
            val store = FakeStore(listOf(draft()))
            val fire = RecordingFire()
            val runner = UserScheduleRunner(store, fire, nowMillis = { now }, zone = zone)

            val result = runner.runScheduleNow("s-1")
            assertEquals("sess-1", assertIs<ScheduleRunResult.Ran>(result).sessionId)
            assertEquals(1, fire.calls.size)
            assertNotNull(store.get("s-1")!!.lastRunAt)
            assertEquals(at(10, 15), store.get("s-1")!!.nextRunAt)
        }
    }

    @Test
    fun disabledAndMissingSchedulesNeverFire() {
        runBlocking {
            val store = FakeStore(listOf(draft(enabled = false)))
            val fire = RecordingFire()
            val runner = UserScheduleRunner(store, fire, nowMillis = { now }, zone = zone)
            assertIs<ScheduleRunResult.Disabled>(runner.runScheduleNow("s-1"))
            assertIs<ScheduleRunResult.NotFound>(runner.runScheduleNow("nope"))
            assertEquals(0, fire.calls.size)
        }
    }

    @Test
    fun badCronAndMissingTargetAreRejectedAtFireTime() {
        runBlocking {
            // 反向注入：文件被改成坏 cron / store 直接给出坏数据，触发点必须拒而不是硬派。
            val badCron = FakeStore(listOf(draft().copy(cron = "not a cron")))
            val fire1 = RecordingFire()
            assertIs<ScheduleRunResult.BadCron>(
                UserScheduleRunner(badCron, fire1, nowMillis = { now }, zone = zone).runScheduleNow("s-1"),
            )
            assertEquals(0, fire1.calls.size)

            val fire2 = RecordingFire(FireVerdict.TargetMissing("plugin not registered"))
            val missing = UserScheduleRunner(FakeStore(listOf(draft())), fire2, nowMillis = { now }, zone = zone)
            assertIs<ScheduleRunResult.TargetMissing>(missing.runScheduleNow("s-1"))
            assertEquals(1, fire2.calls.size, "端口被调用才知道目标不存在；但它没有派单")

            val fire3 = RecordingFire(FireVerdict.Failed("session-not-opened"))
            val failed = UserScheduleRunner(FakeStore(listOf(draft())), fire3, nowMillis = { now }, zone = zone)
            assertIs<ScheduleRunResult.FireFailed>(failed.runScheduleNow("s-1"))
        }
    }

    @Test
    fun automaticTickIsOffByDefaultAndStaysOffUntilExplicitlyEnabled() {
        runBlocking {
            // 到点的一条：nextRunAt 落在过去，cron 的下一槽仍在未来。
            val due = draft().copy(nextRunAt = at(10, 0))
            val store = FakeStore(listOf(due))
            val fire = RecordingFire()
            val runner = UserScheduleRunner(store, fire, nowMillis = { now }, zone = zone)
            assertEquals(emptyList<ScheduleRunResult>(), runner.tick(now))
            assertEquals(0, fire.calls.size, "影子阶段：默认不自动派单")

            runner.autoFireEnabled = true
            val results = runner.tick(now)
            assertEquals(1, results.size)
            assertIs<ScheduleRunResult.Ran>(results.single())
            assertEquals(1, fire.calls.size)
        }
    }

    @Test
    fun missedFirePolicyRunsOnceOrSkipsAndRecordsRemainder() {
        runBlocking {
            // 09:30 起始，到 10:07 共 09:30 / 09:45 / 10:00 三个到点窗口；补 1 余 2。
            val runStore = FakeStore(listOf(draft(policy = MissedFirePolicies.RUN_ONCE).copy(nextRunAt = at(9, 30))))
            val fire = RecordingFire()
            val runner = UserScheduleRunner(runStore, fire, nowMillis = { now }, zone = zone)
            runner.autoFireEnabled = true
            val ran = runner.tick(now)
            assertEquals(1, fire.calls.size, "RUN_ONCE 只补一次")
            assertIs<ScheduleRunResult.Ran>(ran.single())
            assertEquals(2, runStore.get("s-1")!!.missedRuns, "三个错过窗口补一余二，如实记账")
            assertEquals(at(10, 15), runStore.get("s-1")!!.nextRunAt)

            val skipStore = FakeStore(listOf(draft(policy = MissedFirePolicies.SKIP).copy(nextRunAt = at(9, 30))))
            val skipFire = RecordingFire()
            val skipRunner = UserScheduleRunner(skipStore, skipFire, nowMillis = { now }, zone = zone)
            skipRunner.autoFireEnabled = true
            assertIs<ScheduleRunResult.Skipped>(skipRunner.tick(now).single())
            assertEquals(0, skipFire.calls.size, "SKIP 不补跑")
            assertEquals(at(10, 15), skipStore.get("s-1")!!.nextRunAt)
        }
    }

    @Test
    fun savedTimezoneBeatsHostZoneWhenRunNowRecomputesNextFire() {
        runBlocking {
            // 反向钉：保存 America/New_York、宿主时区注入 Asia/Shanghai。
            // 旧实现按宿主 zone 重算，nextRunAt 与用户保存的时区差 12 小时。
            val hostZone = ZoneId.of("Asia/Shanghai")
            val savedZone = ZoneId.of("America/New_York")
            val cron = "0 12 * * *"
            val expected = CronExpression.parse(cron).nextAfter(now, savedZone)!!
            val wrong = CronExpression.parse(cron).nextAfter(now, hostZone)!!
            assertTrue(expected != wrong, "用例前置：两个时区的下一次必须不同，否则钉不住旧实现")

            val ny = draft(cron = cron).copy(timezone = savedZone.id, nextRunAt = expected)
            val store = FakeStore(listOf(ny))
            val runner = UserScheduleRunner(store, RecordingFire(), nowMillis = { now }, zone = hostZone)
            assertIs<ScheduleRunResult.Ran>(runner.runScheduleNow("s-1"))
            val after = store.get("s-1")!!
            assertEquals(now, after.lastRunAt)
            assertEquals(expected, after.nextRunAt, "保存 NY 必须按 NY 重算，不能用宿主上海时区")
        }
    }

    @Test
    fun tickCountsWindowsAndRecomputesInSavedTimezoneNotHostZone() {
        runBlocking {
            val hostZone = ZoneId.of("Asia/Shanghai")
            val savedZone = ZoneId.of("America/New_York")
            val cron = "0 8 * * *"
            val start = LocalDateTime.of(2026, 11, 24, 8, 0).atZone(savedZone).toInstant().toEpochMilli()
            val expectedNext = CronExpression.parse(cron).nextAfter(now, savedZone)!!
            val wrongNext = CronExpression.parse(cron).nextAfter(now, hostZone)!!
            assertTrue(expectedNext != wrongNext, "用例前置：两个时区的下一次必须不同")

            val store = FakeStore(
                listOf(
                    draft(cron = cron, policy = MissedFirePolicies.SKIP).copy(
                        timezone = savedZone.id,
                        nextRunAt = start,
                    ),
                ),
            )
            val runner = UserScheduleRunner(store, RecordingFire(), nowMillis = { now }, zone = hostZone)
            runner.autoFireEnabled = true
            assertIs<ScheduleRunResult.Skipped>(runner.tick(now).single())
            assertEquals(expectedNext, store.get("s-1")!!.nextRunAt, "tick 的窗口与重算都必须按保存时区")
        }
    }

    @Test
    fun tickUsesItsInjectedNowForRunStateNotTheRealClock() {
        runBlocking {
            val savedZone = ZoneId.of("America/New_York")
            val cron = "0 8 * * *"
            val start = LocalDateTime.of(2026, 11, 24, 8, 0).atZone(savedZone).toInstant().toEpochMilli()
            val store = FakeStore(listOf(draft(cron = cron).copy(timezone = savedZone.id, nextRunAt = start)))
            val runner = UserScheduleRunner(
                store,
                RecordingFire(),
                nowMillis = { now + 5L * 24 * 60 * 60 * 1000 }, // 与 tick(now) 分叉的真实时钟
                zone = ZoneId.of("Asia/Shanghai"),
            )
            runner.autoFireEnabled = true
            assertIs<ScheduleRunResult.Ran>(runner.tick(now).single())
            assertEquals(now, store.get("s-1")!!.lastRunAt, "运行态必须用 tick(now) 的 now，不能另读真实时钟")
            assertEquals(
                CronExpression.parse(cron).nextAfter(now, savedZone)!!,
                store.get("s-1")!!.nextRunAt,
            )
        }
    }

    @Test
    fun failedTickAdvancesNextRunAtSoItDoesNotRetryEveryBeat() {
        runBlocking {
            val savedZone = ZoneId.of("America/New_York")
            val cron = "0 8 * * *"
            val start = LocalDateTime.of(2026, 11, 24, 8, 0).atZone(savedZone).toInstant().toEpochMilli()
            val store = FakeStore(listOf(draft(cron = cron).copy(timezone = savedZone.id, nextRunAt = start)))
            val fire = RecordingFire(FireVerdict.Failed("probe down"))
            val runner = UserScheduleRunner(store, fire, nowMillis = { now }, zone = ZoneId.of("Asia/Shanghai"))
            runner.autoFireEnabled = true

            assertIs<ScheduleRunResult.FireFailed>(runner.tick(now).single())
            assertEquals(1, fire.calls.size)
            val after = store.get("s-1")!!
            assertEquals(CronExpression.parse(cron).nextAfter(now, savedZone)!!, after.nextRunAt, "失败也要推进到下一窗口")
            assertEquals(1, after.missedRuns, "没跑成的窗口如实记账")

            runner.tick(now)
            assertEquals(1, fire.calls.size, "同一 now 再拍一次不许重试（退避）")
        }
    }
}
