// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.schedule

import java.io.File
import java.io.FileOutputStream
import java.nio.channels.FileChannel
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import kotlinx.serialization.json.Json

/**
 * 用户定时任务的持久化口。
 *
 * 存储方案取 JSON 文件而不是新增 SQLDelight 表：本批是影子阶段（默认不自动触发），
 * 新表要加 .sqm、抬版本号、同步 ScreenHistoryRecordTest 的版本断言，而且一旦加迁移
 * 旧构建就打不开新库（放弃回滚）——对一个还没启用的底座不划算。
 * 文件存储不碰 schema 不变量；这里做到 0600 + fsync + tmp 原子 rename，写失败抛异常，
 * 不做「runCatching 吞掉」那套会静默丢的写法。
 *
 * 写顺序是「先落盘、后提交内存」：persist 抛异常时内存 state 一动不动。反过来（先改内存再写）
 * 会让 UI 收到失败却已经在列表里看见任务，重启后那条又凭空消失 —— 比报错本身更坏。
 */
interface UserScheduleStore {
    companion object {
        /** 落盘信封版本；不匹配就整份拒读，不静默当空。 */
        const val SCHEMA_VERSION: Int = 1
    }

    fun all(): List<UserSchedule>
    fun get(id: String): UserSchedule?
    /** 重复 id 必拒：两个同名任务会让「停掉一个」变成不知道停了哪个。 */
    fun add(schedule: UserSchedule)
    /** 未知 id 必拒：更新不存在的东西等于悄悄建了一条。 */
    fun update(schedule: UserSchedule)
    fun delete(id: String): Boolean
    fun setEnabled(id: String, enabled: Boolean): Boolean
    /** 更新运行态（lastRunAt / nextRunAt / missedRuns）；未知 id 返回 false。 */
    fun saveRunState(id: String, lastRunAt: Long?, nextRunAt: Long, missedRuns: Int): Boolean
}

/** 用户 schedule 落在宿主数据目录的独立文件，不与设置/授权台账混写。 */
class JsonUserScheduleStore(
    private val file: File,
    private val nowMillis: () -> Long = { System.currentTimeMillis() },
) : UserScheduleStore {

    private val lock = Any()
    private var state: UserScheduleFile

    init {
        state = readFromDisk()
    }

    override fun all(): List<UserSchedule> = synchronized(lock) { state.schedules.toList() }

    override fun get(id: String): UserSchedule? = synchronized(lock) { state.schedules.firstOrNull { it.id == id } }

    override fun add(schedule: UserSchedule) = synchronized(lock) {
        UserScheduleValidation.validate(schedule)
        require(state.schedules.none { it.id == schedule.id }) { "duplicate schedule id: " + schedule.id }
        require(state.schedules.size < MAX_SCHEDULES) { "too many schedules (limit " + MAX_SCHEDULES + ")" }
        val nextState = state.copy(schedules = state.schedules + schedule)
        persistLocked(nextState)
        state = nextState
    }

    override fun update(schedule: UserSchedule) = synchronized(lock) {
        UserScheduleValidation.validate(schedule)
        val index = state.schedules.indexOfFirst { it.id == schedule.id }
        require(index >= 0) { "unknown schedule id: " + schedule.id }
        val next = state.schedules.toMutableList()
        next[index] = schedule.copy(updatedAt = nowMillis())
        val nextState = state.copy(schedules = next)
        persistLocked(nextState)
        state = nextState
    }

    override fun delete(id: String): Boolean = synchronized(lock) {
        val next = state.schedules.filterNot { it.id == id }
        if (next.size == state.schedules.size) return false
        val nextState = state.copy(schedules = next)
        persistLocked(nextState)
        state = nextState
        true
    }

    override fun setEnabled(id: String, enabled: Boolean): Boolean = synchronized(lock) {
        val index = state.schedules.indexOfFirst { it.id == id }
        if (index < 0) return false
        val next = state.schedules.toMutableList()
        next[index] = next[index].copy(enabled = enabled, updatedAt = nowMillis())
        val nextState = state.copy(schedules = next)
        persistLocked(nextState)
        state = nextState
        true
    }

    override fun saveRunState(id: String, lastRunAt: Long?, nextRunAt: Long, missedRuns: Int): Boolean =
        synchronized(lock) {
            val index = state.schedules.indexOfFirst { it.id == id }
            if (index < 0) return false
            val next = state.schedules.toMutableList()
            next[index] = next[index].copy(
                lastRunAt = lastRunAt,
                nextRunAt = nextRunAt,
                missedRuns = missedRuns.coerceAtLeast(0),
                updatedAt = nowMillis(),
            )
            val nextState = state.copy(schedules = next)
            persistLocked(nextState)
            state = nextState
            true
        }

    private fun readFromDisk(): UserScheduleFile {
        val target = file
        if (!target.isFile) return UserScheduleFile()
        val text = target.readText()
        val parsed = try {
            JSON.decodeFromString(UserScheduleFile.serializer(), text)
        } catch (t: Exception) {
            throw IllegalStateException("unreadable user-schedule file: " + target.name, t)
        }
        require(parsed.schemaVersion == UserScheduleStore.SCHEMA_VERSION) {
            "unknown user-schedule schemaVersion " + parsed.schemaVersion + " in " + target.name
        }
        val seen = HashSet<String>()
        parsed.schedules.forEach {
            UserScheduleValidation.validate(it)
            require(seen.add(it.id)) { "duplicate schedule id in file: " + it.id }
        }
        return parsed
    }

    /** 持锁调用：写失败抛异常，不吞；只有它成功返回，调用方才提交新 state。tmp 与 target 都设 0600；rename 不继承源权限。 */
    private fun persistLocked(snapshot: UserScheduleFile) {
        val text = JSON.encodeToString(UserScheduleFile.serializer(), snapshot)
        val tmp = File(file.absolutePath + ".tmp")
        try {
            file.parentFile?.mkdirs()
            FileOutputStream(tmp).use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.flush()
                out.channel.force(true)
            }
            check(tmp.setReadable(false, false) && tmp.setReadable(true, true)) { "cannot set tmp owner-only read" }
            check(tmp.setWritable(false, false) && tmp.setWritable(true, true)) { "cannot set tmp owner-only write" }
            try {
                Files.move(
                    tmp.toPath(),
                    file.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            } catch (e: AtomicMoveNotSupportedException) {
                Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            // rename 只保证原子，不保证目录项已落盘：崩溃后可能出现「文件在、目录里找不到」。
            // 对父目录 fd 做 fsync 才把 rename 变成持久的；失败同样走下面的 fail-closed 分支。
            file.parentFile?.let { parent ->
                FileChannel.open(parent.toPath(), StandardOpenOption.READ).use { it.force(true) }
            }
            check(file.setReadable(false, false) && file.setReadable(true, true)) { "cannot set owner-only read" }
            check(file.setWritable(false, false) && file.setWritable(true, true)) { "cannot set owner-only write" }
        } catch (t: Throwable) {
            runCatching { tmp.delete() }
            throw IllegalStateException("cannot persist user schedules to " + file.name, t)
        }
    }

    companion object {
        const val MAX_SCHEDULES: Int = 500
        private val JSON = Json { ignoreUnknownKeys = false }
    }
}
