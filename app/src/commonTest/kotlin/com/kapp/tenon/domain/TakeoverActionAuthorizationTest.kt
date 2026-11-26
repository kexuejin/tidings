// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** P0-4：转人工的取值域与权限门。判据能区分对错：无权限/无 decidedBy 必须红。 */
class TakeoverActionAuthorizationTest {

    @Test
    fun takeoverIsInTheSingleActionDomain() {
        assertTrue(InvokeBoardActions.TAKEOVER in InvokeBoardActions.ALL)
        assertFalse(CardActionAuthorization.mayDecide("unknown-action", true, "host"))
    }

    @Test
    fun takeoverRequiresApprovalAndDecidedBy() {
        assertTrue(CardActionAuthorization.mayDecide(InvokeBoardActions.TAKEOVER, true, "host-1"))
        assertFalse(CardActionAuthorization.mayDecide(InvokeBoardActions.TAKEOVER, false, "host-1"))
        assertFalse(CardActionAuthorization.mayDecide(InvokeBoardActions.TAKEOVER, true, null))
        assertFalse(CardActionAuthorization.mayDecide(InvokeBoardActions.TAKEOVER, true, ""))
    }

    @Test
    fun retryDoesNotRequireApproval() {
        assertTrue(CardActionAuthorization.mayDecide(InvokeBoardActions.RETRY, false, null))
        assertTrue(CardActionAuthorization.mayDecide(InvokeBoardActions.FALLBACK_LOCAL, false, null))
    }
}
