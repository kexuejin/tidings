// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.bot_host_open_web_console
import com.kapp.tenon.generated.resources.ic_external
import com.kapp.tenon.ui.components.AppButton
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.LocalCardShape
import java.awt.Frame
import java.io.File
import java.util.concurrent.atomic.AtomicLong

/**
 * Lightweight JNI bridge embedding macOS system `WKWebView` directly inside a Compose [java.awt.Window]
 * (`NSWindow.contentView`) with zero JCEF bundle bloat. Gracefully degrades to `isAvailable = false`
 * on non-macOS hosts, headless environments, and unit tests.
 */
internal object MacosWebViewBridge {
    private val nextHandleId = AtomicLong(1L)

    val isAvailable: Boolean by lazy {
        val os = System.getProperty("os.name").orEmpty().lowercase()
        if (!os.contains("mac")) return@lazy false
        if (runCatching { java.awt.GraphicsEnvironment.isHeadless() }.getOrDefault(true)) return@lazy false
        val lib = resolveLibraryFile() ?: return@lazy false
        runCatching {
            System.load(lib.absolutePath)
            true
        }.getOrElse { err ->
            System.err.println("[webview] failed to load ${lib.absolutePath}: ${err.message}")
            false
        }
    }

    fun allocateHandle(): Long = nextHandleId.getAndIncrement()

    private fun resolveLibraryFile(): File? {
        val libName = "libtenon_webview.dylib"
        val candidates = buildList {
            System.getProperty("tenon.webview.nativeDir")
                ?.takeIf { it.isNotBlank() }
                ?.let { add(File(it, libName)) }
            System.getProperty("compose.application.resources.dir")
                ?.takeIf { it.isNotBlank() }
                ?.let { add(File(File(it, "native"), libName)) }
            add(File("desktopApp/resources/common/native/$libName"))
            add(File("resources/common/native/$libName"))
        }
        return candidates.firstOrNull { it.isFile && it.length() > 0L }
    }

    external fun nativeCreate(
        handleId: Long,
        windowTitle: String,
        winX: Double,
        winY: Double,
        winW: Double,
        winH: Double,
        x: Double,
        y: Double,
        w: Double,
        h: Double,
        url: String,
        isDark: Boolean,
    ): Boolean

    external fun nativeSetBounds(handleId: Long, x: Double, y: Double, w: Double, h: Double)
    external fun nativeSetVisible(handleId: Long, visible: Boolean)
    external fun nativeLoadUrl(handleId: Long, url: String)
    external fun nativeEvalJs(handleId: Long, script: String)
    external fun nativeSetDark(handleId: Long, isDark: Boolean)
    external fun nativeReload(handleId: Long)
    external fun nativeDestroy(handleId: Long)
}

private data class WebViewRect(
    val x: Double,
    val y: Double,
    val w: Double,
    val h: Double,
)

private fun appendThemeParam(rawUrl: String, isDark: Boolean): String {
    val theme = if (isDark) "dark" else "light"
    if (rawUrl.contains("theme=")) return rawUrl
    val sep = if (rawUrl.contains("?")) "&" else "?"
    return "$rawUrl${sep}theme=$theme"
}

private fun urlOriginAndPath(rawUrl: String): String {
    val q = rawUrl.indexOf('?')
    val h = rawUrl.indexOf('#')
    val cut = listOf(q, h).filter { it >= 0 }.minOrNull()
    return if (cut != null) rawUrl.substring(0, cut) else rawUrl
}

/**
 * Full-bleed embedded Web container for rich plugin workspaces (`manifest.ui.pages[].mode == "web"`).
 * Uses macOS native `WKWebView` synced pixel-accurately to this composable's bounds and Tenon's theme.
 */
@Composable
internal fun DesktopEmbeddedWebView(
    url: String,
    activePageId: String,
    isDark: Boolean,
    visible: Boolean,
    reloadNonce: Int,
    onOpenExternal: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val awtWindow = LocalAwtWindow.current
    val density = LocalDensity.current

    if (!MacosWebViewBridge.isAvailable || awtWindow == null) {
        val spacing = LocalAppSpacing.current
        Box(
            modifier = modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background),
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                shape = LocalCardShape.current,
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(Dp.Hairline, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Column(
                    modifier = Modifier.padding(spacing.xl),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(spacing.md),
                ) {
                    Text(
                        text = url,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    AppButton(
                        text = org.jetbrains.compose.resources.stringResource(Res.string.bot_host_open_web_console),
                        onClick = { onOpenExternal(url) },
                        leadingIcon = Res.drawable.ic_external,
                        size = AppButtonSize.Compact,
                    )
                }
            }
        }
        return
    }

    val handleId = remember(awtWindow) { MacosWebViewBridge.allocateHandle() }
    var created by remember(handleId) { mutableStateOf(false) }
    var loadedBase by remember(handleId) { mutableStateOf("") }
    var rect by remember(handleId) { mutableStateOf<WebViewRect?>(null) }

    DisposableEffect(handleId) {
        onDispose {
            if (created) {
                MacosWebViewBridge.nativeDestroy(handleId)
                created = false
            }
        }
    }

    // Create once bounds are known, or reload if plugin port/origin changed.
    LaunchedEffect(handleId, rect, url) {
        val r = rect ?: return@LaunchedEffect
        if (r.w < 2.0 || r.h < 2.0) return@LaunchedEffect
        val base = urlOriginAndPath(url)
        if (!created) {
            val title = (awtWindow as? Frame)?.title.orEmpty()
            val ok = MacosWebViewBridge.nativeCreate(
                handleId = handleId,
                windowTitle = title,
                winX = awtWindow.x.toDouble(),
                winY = awtWindow.y.toDouble(),
                winW = awtWindow.width.toDouble(),
                winH = awtWindow.height.toDouble(),
                x = r.x,
                y = r.y,
                w = r.w,
                h = r.h,
                url = appendThemeParam(url, isDark),
                isDark = isDark,
            )
            created = ok
            if (ok) {
                loadedBase = base
                MacosWebViewBridge.nativeSetVisible(handleId, visible)
            }
        } else {
            MacosWebViewBridge.nativeSetBounds(handleId, r.x, r.y, r.w, r.h)
            if (loadedBase != base) {
                loadedBase = base
                MacosWebViewBridge.nativeLoadUrl(handleId, appendThemeParam(url, isDark))
            }
        }
    }

    // Instant live tab sync without reloading the WebView when staying on the same plugin SPA.
    LaunchedEffect(handleId, created, activePageId) {
        if (!created) return@LaunchedEffect
        val safeId = activePageId.replace("'", "").replace("\\", "")
        MacosWebViewBridge.nativeEvalJs(
            handleId,
            "if(window.__tenonSetTab){window.__tenonSetTab('$safeId');}",
        )
    }

    // Live theme sync (instant, zero flicker).
    LaunchedEffect(handleId, created, isDark) {
        if (!created) return@LaunchedEffect
        MacosWebViewBridge.nativeSetDark(handleId, isDark)
        MacosWebViewBridge.nativeEvalJs(
            handleId,
            "if(window.__tenonApplyTheme){window.__tenonApplyTheme($isDark);}",
        )
    }

    // Visibility sync (e.g. hide cleanly if a Compose modal dialog opens over the window).
    LaunchedEffect(handleId, created, visible) {
        if (!created) return@LaunchedEffect
        MacosWebViewBridge.nativeSetVisible(handleId, visible)
    }

    // Explicit user refresh trigger.
    LaunchedEffect(handleId, reloadNonce) {
        if (created && reloadNonce > 0) {
            MacosWebViewBridge.nativeReload(handleId)
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .onGloballyPositioned { coords ->
                val pos = coords.positionInWindow()
                val size = coords.size
                val d = density.density.toDouble().coerceAtLeast(1.0)
                val next = WebViewRect(
                    x = pos.x / d,
                    y = pos.y / d,
                    w = size.width / d,
                    h = size.height / d,
                )
                if (rect != next) {
                    rect = next
                    if (created) {
                        MacosWebViewBridge.nativeSetBounds(handleId, next.x, next.y, next.w, next.h)
                    }
                }
            },
    )
}
