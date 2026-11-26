// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

import com.kapp.tenon.domain.PluginCatalog
import com.kapp.tenon.domain.PluginCatalogFailure
import com.kapp.tenon.domain.PluginCatalogResult
import com.kapp.tenon.domain.parsePluginStates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URI

/**
 * 桌面壳的插件列表数据源：直连本机控制面的只读状态端点。
 *
 * 这里是唯一允许知道「控制面在回环哪个端口」的地方；领域层只认 [PluginCatalog]。
 * 端口由桌面宿主按 flavor 注入（Release / Debug 各一个），不写死在代码里。
 * 控制面没起、请求超时、回非成功状态、body 结构不对，各自给不同失败原因 ——
 * 界面据此给出原因和出路，而不是画一张空列表冒充「没装插件」。
 */
internal class ControlPlanePluginCatalog(
    private val port: Int,
) : PluginCatalog {

    override suspend fun load(): PluginCatalogResult {
        if (port <= 0) {
            return PluginCatalogResult.Failed(PluginCatalogFailure.NO_LOCAL_CONTROL_PLANE)
        }
        return withContext(Dispatchers.IO) {
            runCatching {
                val connection =
                    URI("http://127.0.0.1:$port/v1/plugin/states").toURL().openConnection() as HttpURLConnection
                connection.connectTimeout = TIMEOUT_MS
                connection.readTimeout = TIMEOUT_MS
                try {
                    when (connection.responseCode) {
                        in SUCCESS_CODES ->
                            connection.inputStream.bufferedReader().use { parsePluginStates(it.readText()) }
                        else -> PluginCatalogResult.Failed(PluginCatalogFailure.HTTP_ERROR)
                    }
                } finally {
                    connection.disconnect()
                }
            }.getOrElse { PluginCatalogResult.Failed(PluginCatalogFailure.TRANSPORT_FAILED) }
        }
    }

    private companion object {
        const val TIMEOUT_MS = 2_000
        val SUCCESS_CODES = 200..299
    }
}
