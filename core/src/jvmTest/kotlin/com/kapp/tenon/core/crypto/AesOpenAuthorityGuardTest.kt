// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.crypto

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 第四批安全红线守卫：AES **open（解密）路径零权威入口调用**。
 *
 * seal（加密）可以切权威，因为只产出新数据且对拍逐字节一致；open 面对的是用户历史
 * 恢复包密文，对拍只覆盖公开向量与块边界，不是用户真实密文 —— 一旦把解密权交给
 * 未对拍的 native，数据解不开且不可逆。所以这里在源码层钉住三件事：
 * ①解密入口仍调 Kotlin 原实现；②生产解密文件里没有任何权威入口符号；
 * ③权威层根本不提供 open verdict / decideOpen。反向注入用例证明守卫不是恒真。
 */
class AesOpenAuthorityGuardTest {

    /** 权威入口符号集合：出现在解密路径里任意一条都必须判红。 */
    private val authorityMarkers = listOf(
        "CryptoShadowSupport",
        "CryptoRustBridge",
        "nativeOnly",
        "nativeDecideEnabled",
        "decideSeal",
        "decideOpen",
        "decide(",
        "AesSealAuthority",
        "aes256GcmSealAuthoritative",
        "CryptoDecisionSwitch",
        "installPlatformCryptoShadow",
        "aes256GcmSealVerdict",
    )

    private fun live(path: String): String =
        GuardSourceScan.stripComments(GuardSourceScan.read(path))

    private fun between(text: String, startMarker: String, endMarker: String): String {
        val start = text.indexOf(startMarker)
        assertTrue(start >= 0, "源码里找不到起点：$startMarker")
        val end = text.indexOf(endMarker, start + startMarker.length)
        assertTrue(end > start, "源码里找不到终点：$endMarker")
        return text.substring(start, end)
    }

    /** 两个真正的解密入口（openBundle / importIdentity）的活代码。 */
    private fun openPathSource(): String {
        val bundle = live("core/src/commonMain/kotlin/com/kapp/tenon/core/persist/RecoveryBundle.kt")
        val openBundle = between(bundle, "fun openBundle(", "private fun validatePayloadForExport")
        val importIdentity = between(bundle, "fun importIdentity(", "fun identityPayloadOf")
        return openBundle + "\n" + importIdentity
    }

    private fun markersIn(source: String): List<String> = authorityMarkers.filter { source.contains(it) }

    @Test
    fun openPathUsesKotlinAesGcmOpenAndNoAuthorityEntry() {
        val source = openPathSource()
        assertTrue(source.contains("aes256GcmOpen("), "解密必须仍调用 Kotlin 原实现")
        assertEquals(emptyList(), markersIn(source), "open 路径出现权威入口调用：" + markersIn(source))
    }

    @Test
    fun recoveryActionsAndServiceHaveNoAuthorityCall() {
        for (path in listOf(
            "app/src/commonMain/kotlin/com/kapp/tenon/domain/recovery/RecoveryActions.kt",
            "app/src/commonMain/kotlin/com/kapp/tenon/domain/recovery/RecoveryService.kt",
        )) {
            assertEquals(emptyList(), markersIn(live(path)), "$path 的恢复路径出现权威入口调用")
        }
    }

    /** 权威层只提供 seal verdict；不得出现任何解密方向的 verdict / decide。 */
    @Test
    fun noNativeOpenVerdictOrDecideOpenExists() {
        // native 裁决层与 bridge 已随完整剥离删除；这里守住剩下的 seal 权威入口不再长出解密方向。
        val sources = listOf(
            "core/src/commonMain/kotlin/com/kapp/tenon/core/crypto/AesSealAuthority.kt",
        ).joinToString("\n") { live(it) }
        for (banned in listOf("aes256GcmOpenVerdict", "nativeOnlyAes256GcmOpen", "decideOpen", "openVerdict")) {
            assertFalse(sources.contains(banned), "不得存在解密方向的权威入口：$banned")
        }
    }

    /** 反向注入：把权威调用塞进 open 路径活代码，守卫必须判红（证明不是恒真）。 */
    @Test
    fun guardDetectsAuthorityInjectedIntoOpenPath() {
        val injected = openPathSource() +
            "\nval decided = CryptoShadowSupport.decideSeal(key, nonce, ciphertext, header, hex)\n"
        assertTrue(markersIn(injected).contains("CryptoShadowSupport"), "裁决层注入必须被判红")

        val injectedBridge = openPathSource() +
            "\nval wire = CryptoRustBridge.nativeOnlyAes256GcmSealHex(key, nonce, plaintext, aad)\n"
        assertTrue(markersIn(injectedBridge).contains("CryptoRustBridge"), "bridge 注入也必须被判红")
    }
}
