// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.a2ui

import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.domain.model.ChatRowKind
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.feature.chat.RowDecision
import com.kapp.tenon.feature.chat.latestRevCardMessageIds
import com.kapp.tenon.feature.chat.resolveRow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class A2uiDocumentParserTest {

    @Test
    fun parsesValidV09SurfaceWithDataBindingsAndAllControlledComponentFamilies() {
        val raw = """
            [
              {
                "createSurface": {
                  "surfaceId": "board-1",
                  "catalogId": "$A2UI_V09_CATALOG_ID",
                  "rootId": "root"
                }
              },
              {
                "updateComponents": {
                  "surfaceId": "board-1",
                  "components": [
                    { "id": "root", "component": "Card", "title": "Plugin Board", "children": ["tabs", "actions"] },
                    {
                      "id": "tabs",
                      "component": "Tabs",
                      "tabs": [
                        { "id": "t1", "label": "Overview", "child": "overview" },
                        { "id": "t2", "label": "Settings", "child": "form" }
                      ]
                    },
                    { "id": "overview", "component": "Column", "children": ["status", "prog", "kv", "code", "file"] },
                    { "id": "status", "component": "Badge", "label": { "path": "/state" }, "tone": "success" },
                    { "id": "prog", "component": "Progress", "value": { "path": "/percent" }, "label": "Step 2/3" },
                    { "id": "kv", "component": "KeyValue", "label": "Branch", "value": { "path": "/git/branch" } },
                    { "id": "code", "component": "CodeBlock", "code": "val x = 1", "language": "kotlin" },
                    { "id": "file", "component": "FileRef", "path": "src/Main.kt", "line": 42 },
                    { "id": "form", "component": "Column", "children": ["sw", "sel", "inp", "div"] },
                    { "id": "sw", "component": "Switch", "label": "Auto sync", "bindingPath": "autoSync", "defaultChecked": true },
                    {
                      "id": "sel",
                      "component": "Select",
                      "label": "Mode",
                      "bindingPath": "mode",
                      "options": [{ "value": "fast", "label": "Fast" }, { "value": "safe", "label": "Safe" }]
                    },
                    { "id": "inp", "component": "TextInput", "label": "Prefix", "bindingPath": "prefix" },
                    { "id": "div", "component": "Divider" },
                    { "id": "actions", "component": "Row", "children": ["btn", "confirm"] },
                    { "id": "btn", "component": "Button", "label": "Refresh", "actionId": "refresh", "tone": "primary" },
                    {
                      "id": "confirm",
                      "component": "ConfirmAction",
                      "label": "Reset",
                      "confirmPrompt": "Confirm reset?",
                      "actionId": "reset"
                    }
                  ]
                }
              },
              {
                "updateDataModel": {
                  "surfaceId": "board-1",
                  "value": {
                    "state": "RUNNING",
                    "percent": 60,
                    "git": { "branch": "feat/a2ui" }
                  }
                }
              }
            ]
        """.trimIndent()

        val result = assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(raw))
        val doc = result.document
        assertEquals("board-1", doc.surfaceId)
        assertEquals("root", doc.rootId)
        assertEquals(16, doc.components.size)

        val badge = assertIs<A2uiNode.Badge>(doc.components["status"])
        assertEquals("RUNNING", A2uiDocumentParser.resolveString(badge.label, doc.dataModel))

        val prog = assertIs<A2uiNode.Progress>(doc.components["prog"])
        assertEquals(0.6f, A2uiDocumentParser.resolveProgress(prog.value, doc.dataModel))

        val kv = assertIs<A2uiNode.KeyValue>(doc.components["kv"])
        assertEquals("feat/a2ui", A2uiDocumentParser.resolveString(kv.value, doc.dataModel))
    }

    @Test
    fun rejectsOversizedUnsupportedCatalogDuplicateDanglingAndCyclicSurfaces() {
        // 1. Oversized (> 24 KiB)
        val huge = """[{"createSurface":{"surfaceId":"s","catalogId":"$A2UI_V09_CATALOG_ID"}},{"updateComponents":{"surfaceId":"s","components":[{"id":"root","component":"Text","text":"${"x".repeat(Limits.CARD_BYTES)}"}]}}]"""
        assertEquals("card_budget_exceeded", assertIs<A2uiParseResult.Invalid>(A2uiDocumentParser.parseRaw(huge)).reasonCode)

        // 2. Unsupported catalog
        val badCat = """[{"createSurface":{"surfaceId":"s","catalogId":"https://evil.invalid/v1"}}]"""
        assertEquals("unsupported_catalog", assertIs<A2uiParseResult.Invalid>(A2uiDocumentParser.parseRaw(badCat)).reasonCode)

        // 3. Duplicate component id in batch
        val dup = """[{"createSurface":{"surfaceId":"s","catalogId":"$A2UI_V09_CATALOG_ID"}},{"updateComponents":{"surfaceId":"s","components":[{"id":"root","component":"Divider"},{"id":"root","component":"Divider"}]}}]"""
        assertEquals("duplicate_component_id", assertIs<A2uiParseResult.Invalid>(A2uiDocumentParser.parseRaw(dup)).reasonCode)

        // 4. Dangling child reference
        val dangling = """[{"createSurface":{"surfaceId":"s","catalogId":"$A2UI_V09_CATALOG_ID"}},{"updateComponents":{"surfaceId":"s","components":[{"id":"root","component":"Column","children":["missing"]}]}}]"""
        assertEquals("dangling_child_ref", assertIs<A2uiParseResult.Invalid>(A2uiDocumentParser.parseRaw(dangling)).reasonCode)

        // 5. Cycle in component graph
        val cycle = """[{"createSurface":{"surfaceId":"s","catalogId":"$A2UI_V09_CATALOG_ID"}},{"updateComponents":{"surfaceId":"s","components":[{"id":"root","component":"Column","children":["a"]},{"id":"a","component":"Column","children":["root"]}]}}]"""
        assertEquals("cyclic_component_graph", assertIs<A2uiParseResult.Invalid>(A2uiDocumentParser.parseRaw(cycle)).reasonCode)

        // 6. Unknown component type parses safely as A2uiNode.Unknown instead of crashing
        val unknown = """[{"createSurface":{"surfaceId":"s","catalogId":"$A2UI_V09_CATALOG_ID"}},{"updateComponents":{"surfaceId":"s","components":[{"id":"root","component":"FutureWidget"}]}}]"""
        val valid = assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(unknown))
        val node = assertIs<A2uiNode.Unknown>(valid.document.components["root"])
        assertTrue(node.rawType == "FutureWidget")
    }

    @Test
    fun resolveRowFoldsInPlaceA2uiCardRevisionsAndRoutesLatestToA2uiRenderer() {
        val rev1Card = Json.parseToJsonElement(
            """{
                "cardId": "pipe-1",
                "rev": 1,
                "a2ui": [
                  {"createSurface":{"surfaceId":"pipe-1","catalogId":"$A2UI_V09_CATALOG_ID","rootId":"root"}},
                  {"updateComponents":{"surfaceId":"pipe-1","components":[{"id":"root","component":"Text","text":"Step 1"}]}}
                ]
            }""",
        ).jsonObject
        val rev2Card = Json.parseToJsonElement(
            """{
                "cardId": "pipe-1",
                "rev": 2,
                "a2ui": [
                  {"createSurface":{"surfaceId":"pipe-1","catalogId":"$A2UI_V09_CATALOG_ID","rootId":"root"}},
                  {"updateComponents":{"surfaceId":"pipe-1","components":[{"id":"root","component":"Text","text":"Done"}]}}
                ]
            }""",
        ).jsonObject

        val m1 = MessageUi(id = "m1", peerId = "group:dev", mine = false, text = "Step 1", at = 1L, card = rev1Card)
        val m2 = MessageUi(id = "m2", peerId = "group:dev", mine = false, text = "Done", at = 2L, card = rev2Card)
        val visible = latestRevCardMessageIds(listOf(m1, m2))

        assertEquals(RowDecision.Hidden, resolveRow(m1, visible, "unreadable"))
        val latest = assertIs<RowDecision.Render>(resolveRow(m2, visible, "unreadable"))
        assertEquals(ChatRowKind.AgentCard, latest.kind)
        val a2ui = assertNotNull(latest.a2ui)
        assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parse(a2ui))
    }

    @Test
    fun parsesCollapsibleMarkdownCalloutDiffAndButtonDisabledBindings() {
        val raw = """
            [
              {"createSurface":{"surfaceId":"agent-rich-1","catalogId":"$A2UI_V09_CATALOG_ID","rootId":"root"}},
              {
                "updateComponents": {
                  "surfaceId": "agent-rich-1",
                  "components": [
                    {"id":"root","component":"Card","title":"Patch Ready","children":["callout","md","drawer","actions"]},
                    {"id":"callout","component":"Callout","title":"All checks green","text":"6 gates passed","tone":"success"},
                    {"id":"md","component":"Markdown","text":"**Summary**: tightened `clampGroupText` to 32 KiB."},
                    {"id":"drawer","component":"Collapsible","title":"View diff (+2 / -1)","defaultExpanded":false,"child":"diff_code"},
                    {"id":"diff_code","component":"CodeBlock","language":"diff","code":"@@ -1,2 +1,3 @@\n-old\n+new"},
                    {"id":"actions","component":"Row","children":["btn_approve","btn_reject"]},
                    {"id":"btn_approve","component":"Button","label":"Approve","action":{"event":{"name":"approve_ev"}},"tone":"primary","disabled":{"path":"/locked"}},
                    {"id":"btn_reject","component":"ConfirmAction","label":"Reject","confirmBody":"Discard patch?","action":{"event":{"name":"reject_ev"}},"disabled":true}
                  ]
                }
              },
              {"updateDataModel":{"surfaceId":"agent-rich-1","value":{"locked":true}}}
            ]
        """.trimIndent()

        val valid = assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(raw))
        val doc = valid.document
        val callout = assertIs<A2uiNode.Callout>(doc.components["callout"])
        assertEquals(A2uiTone.SUCCESS, callout.tone)
        assertEquals("All checks green", A2uiDocumentParser.resolveString(callout.title, doc.dataModel))

        val md = assertIs<A2uiNode.Markdown>(doc.components["md"])
        assertTrue(A2uiDocumentParser.resolveString(md.text, doc.dataModel).contains("**Summary**"))

        val drawer = assertIs<A2uiNode.Collapsible>(doc.components["drawer"])
        assertEquals(listOf("diff_code"), drawer.children)
        assertEquals(false, drawer.defaultExpanded)

        val btnApprove = assertIs<A2uiNode.Button>(doc.components["btn_approve"])
        assertEquals("approve_ev", btnApprove.actionId)
        assertTrue(A2uiDocumentParser.resolveBooleanElement(btnApprove.disabled, doc.dataModel))

        val btnReject = assertIs<A2uiNode.ConfirmAction>(doc.components["btn_reject"])
        assertEquals("reject_ev", btnReject.actionId)
        assertEquals("Discard patch?", A2uiDocumentParser.resolveString(btnReject.confirmPrompt, doc.dataModel))
        assertTrue(A2uiDocumentParser.resolveBooleanElement(btnReject.disabled, doc.dataModel))

        // Dangling child inside Collapsible must fail closed
        val badDrawer = """[{"createSurface":{"surfaceId":"s","catalogId":"$A2UI_V09_CATALOG_ID"}},{"updateComponents":{"surfaceId":"s","components":[{"id":"root","component":"Collapsible","title":"Bad","child":"ghost"}]}}]"""
        assertEquals("dangling_child_ref", assertIs<A2uiParseResult.Invalid>(A2uiDocumentParser.parseRaw(badDrawer)).reasonCode)
    }

    @Test
    fun parsesLinkAndImageAndEnforcesSafeSchemesAndDataUriDecoding() {
        val tinyPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        val dataUri = "data:image/png;base64,$tinyPngBase64"
        val raw = """
            [
              {"createSurface":{"surfaceId":"media-1","catalogId":"$A2UI_V09_CATALOG_ID","rootId":"root"}},
              {
                "updateComponents": {
                  "surfaceId": "media-1",
                  "components": [
                    {"id":"root","component":"Card","title":"Release Preview","children":["img","lnk"]},
                    {"id":"img","component":"Image","src":{"path":"/thumb"},"alt":"1px preview","caption":"Pixel 6 capture"},
                    {"id":"lnk","component":"Link","label":"Open PR #418","url":"https://github.com/example/repo/pull/418","subtitle":"GitHub"}
                  ]
                }
              },
              {"updateDataModel":{"surfaceId":"media-1","value":{"thumb":"$dataUri"}}}
            ]
        """.trimIndent()

        val valid = assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(raw))
        val doc = valid.document
        val img = assertIs<A2uiNode.Image>(doc.components["img"])
        val resolvedSrc = A2uiDocumentParser.resolveString(img.src, doc.dataModel)
        assertEquals(dataUri, resolvedSrc)
        val decoded = assertNotNull(A2uiDocumentParser.decodeDataImageUri(resolvedSrc))
        assertTrue(decoded.size > 10)
        assertEquals("1px preview", A2uiDocumentParser.resolveString(img.alt, doc.dataModel))
        assertEquals("Pixel 6 capture", A2uiDocumentParser.resolveString(img.caption, doc.dataModel))

        val lnk = assertIs<A2uiNode.Link>(doc.components["lnk"])
        assertEquals("Open PR #418", A2uiDocumentParser.resolveString(lnk.label, doc.dataModel))
        assertEquals("https://github.com/example/repo/pull/418", A2uiDocumentParser.resolveString(lnk.url, doc.dataModel))
        assertEquals("GitHub", A2uiDocumentParser.resolveString(lnk.subtitle, doc.dataModel))

        // URL scheme allowlist enforcement
        assertTrue(A2uiDocumentParser.isSafeExternalUrl("https://tenon.app/docs"))
        assertTrue(A2uiDocumentParser.isSafeExternalUrl("http://127.0.0.1:4173/relay.html"))
        assertTrue(!A2uiDocumentParser.isSafeExternalUrl("javascript:alert(1)"))
        assertTrue(!A2uiDocumentParser.isSafeExternalUrl("file:///etc/passwd"))
        assertTrue(!A2uiDocumentParser.isSafeExternalUrl("intent://scan/#Intent;end"))
        assertTrue(!A2uiDocumentParser.isSafeExternalUrl("https://"))
        assertTrue(!A2uiDocumentParser.isSafeExternalUrl("https://example.com/a b"))

        // Malformed or non-image data URIs return null
        assertEquals(null, A2uiDocumentParser.decodeDataImageUri("data:text/html;base64,PGgxPmg8L2gxPg=="))
        assertEquals(null, A2uiDocumentParser.decodeDataImageUri("https://example.com/a.png"))
        assertEquals(null, A2uiDocumentParser.decodeDataImageUri(dataUri, maxBytes = 4))
    }

    @Test
    fun parsesCascadedSelectFilterByPathAndFiltersOptionsByGroup() {
        val raw = """
            [
              {"createSurface":{"surfaceId":"cascade-1","catalogId":"$A2UI_V09_CATALOG_ID","rootId":"root"}},
              {
                "updateComponents": {
                  "surfaceId": "cascade-1",
                  "components": [
                    {"id":"root","component":"Column","children":["sel_prov","sel_mod"]},
                    {
                      "id":"sel_prov",
                      "component":"Select",
                      "label":"Provider",
                      "bindingPath":"defaultProvider",
                      "options":[{"value":"","label":"Default"},{"value":"antigravity","label":"Antigravity"},{"value":"codex","label":"Codex"}]
                    },
                    {
                      "id":"sel_mod",
                      "component":"Select",
                      "label":"Model",
                      "bindingPath":"defaultModel",
                      "filterByPath":"defaultProvider",
                      "options":[
                        {"value":"","label":"Follow Default"},
                        {"value":"antigravity::gemini-4-neon","label":"Gemini 4 Neon","group":"antigravity"},
                        {"value":"codex::gpt-6.2-sol","label":"GPT-6.2-Sol","group":"codex"}
                      ]
                    }
                  ]
                }
              }
            ]
        """.trimIndent()
        val valid = assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(raw))
        val selMod = assertIs<A2uiNode.Select>(valid.document.components["sel_mod"])
        assertEquals("defaultProvider", selMod.filterByPath)
        assertEquals(3, selMod.filteredOptions("").size)
        assertEquals(
            listOf("", "antigravity::gemini-4-neon"),
            selMod.filteredOptions("antigravity").map { it.value },
        )
        assertEquals(
            listOf("", "codex::gpt-6.2-sol"),
            selMod.filteredOptions("codex").map { it.value },
        )
    }

    @Test
    fun parsesGridCardToneAndMultilineTextInputAndValidatesGridChildren() {
        val raw = """
            [
              {"createSurface":{"surfaceId":"kanban-1","catalogId":"$A2UI_V09_CATALOG_ID","rootId":"root"}},
              {
                "updateComponents": {
                  "surfaceId": "kanban-1",
                  "components": [
                    {"id":"root","component":"Grid","columns":3,"children":["lane_a","lane_b","prompt_inp"]},
                    {"id":"lane_a","component":"Card","title":"In Progress","tone":"primary","badge":"Working","badgeTone":"primary","children":["t1"]},
                    {"id":"lane_b","component":"Card","title":"Backlog","tone":"muted","children":[]},
                    {"id":"t1","component":"Text","text":"Implement Grid"},
                    {"id":"prompt_inp","component":"TextInput","label":"System Prompt","bindingPath":"prompt","multiline":true,"minLines":5}
                  ]
                }
              }
            ]
        """.trimIndent()
        val valid = assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(raw))
        val grid = assertIs<A2uiNode.Grid>(valid.document.components["root"])
        assertEquals(3, grid.columns)
        assertEquals(listOf("lane_a", "lane_b", "prompt_inp"), grid.children)

        val laneA = assertIs<A2uiNode.Card>(valid.document.components["lane_a"])
        assertEquals(A2uiTone.PRIMARY, laneA.tone)
        assertEquals("Working", A2uiDocumentParser.resolveString(laneA.badge, valid.document.dataModel))
        assertEquals(A2uiTone.PRIMARY, laneA.badgeTone)
        val laneB = assertIs<A2uiNode.Card>(valid.document.components["lane_b"])
        assertEquals(A2uiTone.MUTED, laneB.tone)

        val promptInp = assertIs<A2uiNode.TextInput>(valid.document.components["prompt_inp"])
        assertTrue(promptInp.multiline)
        assertEquals(5, promptInp.minLines)

        // Dangling child inside Grid must fail closed
        val badGrid = """[{"createSurface":{"surfaceId":"s","catalogId":"$A2UI_V09_CATALOG_ID"}},{"updateComponents":{"surfaceId":"s","components":[{"id":"root","component":"Grid","columns":2,"children":["missing"]}]}}]"""
        assertEquals("dangling_child_ref", assertIs<A2uiParseResult.Invalid>(A2uiDocumentParser.parseRaw(badGrid)).reasonCode)
    }
}
