// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import android.content.Context
import io.github.kexuejin.luciola.AndroidNetworkGuard

/**
 * 封装 luciola-android 提供的 Android 网络守卫，避免上层模块直接依赖引擎包名。
 *
 * 启动后自动绑定非 VPN 局域网网卡（避免私有局域网流量被全局 VPN 吞掉），
 * 并提供跨网拨号期间的并发 VPN 退避与系统 HTTP 代理探测。
 */
class AndroidLuciolaNetworkGuard(context: Context) : AutoCloseable {
    private val delegate = AndroidNetworkGuard(context)

    fun start() {
        delegate.start()
    }

    fun <T> withWanNetwork(block: () -> T): T = delegate.withWanNetwork(block)

    override fun close() {
        delegate.close()
    }

    companion object {
        fun defaultSystemHttpProxy(context: Context): String? =
            AndroidNetworkGuard.defaultSystemHttpProxy(context)
    }
}
