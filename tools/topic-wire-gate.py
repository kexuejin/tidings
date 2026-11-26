#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""topicWireGate：#主题 进白名单的协议门禁（P0-1）。

真身：`CodecMsg.GROUP_TEXT_KEYS` 是 group-text 的严格字段白名单；漏加一个键，
本端编码成功、对端 hasOnlyKeys 判 extra-field 整帧拒收（senderId 事故同形）。
本门把「topic 在白名单 + 校验禁 # + 两端同版本对拍测试存在」变成构建期判据。

反向用例：删掉白名单里的 `"topic"` 必须红；恢复必须绿。模拟对端旧版本
（白名单没有 topic）时，本门也必须红——这正是协议改动要两端同版本的原因。
"""
import argparse
import os
import re
import sys

CODEC_REL = "core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/CodecMsg.kt"
FACADE_REL = "core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/Codec.kt"
TEST_REL = "core/src/commonTest/kotlin/com/kapp/tenon/core/protocol/CodecTest.kt"
RUST_PROTOCOL_REL = "crates/protocol/src/lib.rs"
RUST_NATIVE_REL = "crates/control-plane/src/native.rs"
KOTLIN_STORE_REL = "core/src/commonMain/kotlin/com/kapp/tenon/core/transport/Stores.kt"


def strip_comments(text: str) -> str:
    return re.sub(r"/\*.*?\*/", "", re.sub(r"//[^\n]*", "", text), flags=re.S)


def whitelist_block(codec: str) -> str:
    m = re.search(r"GROUP_TEXT_KEYS\s*=\s*setOf\(", codec)
    if m is None:
        raise ValueError("找不到 GROUP_TEXT_KEYS（协议结构改写？）")
    start = codec.index("(", m.start())
    depth = 0
    for i in range(start, len(codec)):
        if codec[i] == "(":
            depth += 1
        elif codec[i] == ")":
            depth -= 1
            if depth == 0:
                return codec[start:i]
    raise ValueError("GROUP_TEXT_KEYS 括号没闭合")


def function_block(src: str, signature: str) -> str:
    """按花括号平衡取出一个函数体。锚定到具体函数，避免'文件里剩一处就绿'。"""
    m = re.search(r'\bfun\s+' + re.escape(signature) + r'\s*\(', src)
    if m is None:
        return ""
    opened = src.index("{", m.end())
    depth = 0
    for i in range(opened, len(src)):
        if src[i] == "{":
            depth += 1
        elif src[i] == "}":
            depth -= 1
            if depth == 0:
                return src[opened:i]
    return ""


def quoted_keys(block: str) -> set:
    return set(re.findall(r'"([a-zA-Z][\w]*)"', block))


def rust_whitelist(rust: str) -> set:
    m = re.search(r"GROUP_TEXT_KEYS[^=]*=\s*&\[(.*?)\]", rust, re.S)
    if m is None:
        raise ValueError("找不到 Rust GROUP_TEXT_KEYS")
    return quoted_keys(m.group(1))


def issues(codec: str, facade: str, test: str, rust_protocol: str = "",
           rust_native: str = "", kotlin_store: str = "") -> list:
    out = []
    w = whitelist_block(strip_comments(codec))
    if '"topic"' not in w:
        out.append("GROUP_TEXT_KEYS 缺 topic：带 topic 的帧会被对端整帧拒收（两端必须同版本）")
    body = strip_comments(codec)
    # 两处 live 校验必须**分别锚定**：过去只判 'startsWith("#")' not in body，
    # 删掉入站校验（validateMsg L155）、只留编码器 takeIf（L327）时仍绿——
    # 而入站校验正是挡坏帧的那道门，摘了它整族坏值都能过线。
    inbound = function_block(body, "validateMsg")
    if 'o["topic"]' not in inbound or 'startsWith("#")' not in inbound:
        out.append("validateMsg 入站校验缺 topic 的 # 前缀/空值/长度判定（只删这一处必须红）")
    encoder = function_block(body, "groupTextPayload")
    if 'topic?.takeIf' not in encoder or 'startsWith("#")' not in encoder:
        out.append("groupTextPayload 编码器缺 topic 的发送侧净化（坏值会产出注定被拒的帧）")
    if 'topic: String? = null' not in strip_comments(facade):
        out.append("Codec.groupTextPayload 没有 topic 参数：发送侧无法产出带主题的帧")
    if 'groupTextWithTopicSurvivesInboundValidation' not in test or 'topicFrameRoundTripsOnBothEnds' not in test:
        out.append("缺少 topic 的两端对拍测试（走 decodeTcp 的 roundtrip）")
    # CR-H3：Rust 白名单必须与 Kotlin 单一源逐项相等，不能只扫 Kotlin。
    if rust_protocol:
        try:
            rust_keys = rust_whitelist(rust_protocol)
        except ValueError as e:
            out.append(str(e))
        else:
            kotlin_keys = quoted_keys(whitelist_block(strip_comments(codec)))
            if rust_keys != kotlin_keys:
                out.append(f"Rust GROUP_TEXT_KEYS 与 Kotlin 不一致：Rust 独有 {sorted(rust_keys-kotlin_keys)}，Kotlin 独有 {sorted(kotlin_keys-rust_keys)}")
        rp = strip_comments(rust_protocol)
        if 'if text.len() > text_limit' not in rp:
            out.append("Rust decode_verdict 未用 text_limit 判上限（H2：TCP 大帧误判）")
        if 'if text.len() > UDP_MAX_INBOUND' in rp:
            out.append("Rust decode_verdict 仍有与 text_limit 无关的 4096 硬上限")
        if 'tcp_large_group_text_is_not_rejected_by_udp_limit' not in rp or 'topic_whitelist_matches_kotlin_and_validates_wire_value' not in rp:
            out.append("Rust 侧缺 TCP 大帧 / topic 白名单对拍用例")
    # CR-H1：inbox 游标语义两端必须都是 at > since，并返回 at 作游标。
    if rust_native and 'm.at > since' not in strip_comments(rust_native):
        out.append("Rust /v1/inbox 未按 at>since 过滤（H1：第二页起静默丢消息）")
    if rust_native and 'm.seq > since' in strip_comments(rust_native):
        out.append("Rust /v1/inbox 仍用 seq>since 过滤（游标语义与 Kotlin 不一致）")
    if kotlin_store and 'it.at > sinceAt' not in strip_comments(kotlin_store):
        out.append("Kotlin sinceAll 不再按 at>sinceAt 过滤（对端契约漂移）")
    return out


def check(root: str) -> int:
    try:
        codec = open(os.path.join(root, CODEC_REL), encoding="utf-8").read()
        facade = open(os.path.join(root, FACADE_REL), encoding="utf-8").read()
        test = open(os.path.join(root, TEST_REL), encoding="utf-8").read()
        rust_protocol = open(os.path.join(root, RUST_PROTOCOL_REL), encoding="utf-8").read()
        rust_native = open(os.path.join(root, RUST_NATIVE_REL), encoding="utf-8").read()
        kotlin_store = open(os.path.join(root, KOTLIN_STORE_REL), encoding="utf-8").read()
        found = issues(codec, facade, test, rust_protocol, rust_native, kotlin_store)
    except (OSError, ValueError) as e:
        print(f"FAIL — topicWireGate 读不到判据：{e}", file=sys.stderr)
        return 1
    if found:
        for f in found:
            print("FAIL " + f, file=sys.stderr)
        return 1
    print("OK — topic 在白名单、校验禁 #、两端对拍测试齐备（协议改动需两端同版本发布）")
    return 0


def self_test() -> int:
    good_codec = (
        'object C { private val GROUP_TEXT_KEYS = setOf("kind","text","groupId",\n "topic",)\n'
        ' internal fun validateMsg(o: JsonObject, textLimit: Int): Boolean {'
        ' if (o.containsKey("topic")) { val t = (o["topic"] as? JsonPrimitive)?.content ?: return false;'
        ' if (t.isBlank() || t.startsWith("#")) return false } return true }\n'
        ' fun groupTextPayload(topic: String? = null): JsonElement {'
        ' topic = topic?.takeIf { it.isNotBlank() && !it.startsWith("#") }; return json } }'
    )
    good_facade = 'fun groupTextPayload(topic: String? = null) {}'
    good_test = 'fun groupTextWithTopicSurvivesInboundValidation() {} fun topicFrameRoundTripsOnBothEnds() {}'
    good_rust_protocol = ('pub const GROUP_TEXT_KEYS: &[&str] = &["kind","text","groupId","topic"];\n'
        'pub fn decode_verdict(text: &str, text_limit: usize) -> String { if text.len() > text_limit { return "reject:oversize".into(); } }\n'
        'fn tcp_large_group_text_is_not_rejected_by_udp_limit() {}\n'
        'fn topic_whitelist_matches_kotlin_and_validates_wire_value() {}')
    good_rust_native = 'let rows = state.messages.iter().filter(|m| m.at > since); let next = rows.last().and_then(|r| r["at"].as_u64());'
    good_kotlin_store = 'override fun sinceAll(sinceAt: Long) = rows.filter { it.at > sinceAt }'
    failures = 0
    def show(name, args, want_bad, detail):
        nonlocal failures
        got = bool(issues(*args))
        ok = got == want_bad
        print(("  ok   " if ok else "  FAIL ") + name + " — " + detail)
        if not ok: failures += 1
    show("良性输入", (good_codec, good_facade, good_test, good_rust_protocol, good_rust_native, good_kotlin_store), False, "全通过")
    show("删白名单 topic 判红", (good_codec.replace('"topic",', ''), good_facade, good_test, good_rust_protocol, good_rust_native, good_kotlin_store), True,
         "模拟对端旧版本整帧拒收")
    # FAIL-2 的核心反向：只摘 validateMsg 入站的 # 校验，编码器那处留着，仍必须红。
    inbound_only = good_codec.replace('if (t.isBlank() || t.startsWith("#")) return false', '')
    show("只删入站 # 校验判红", (inbound_only, good_facade, good_test, good_rust_protocol, good_rust_native, good_kotlin_store), True,
         "过去这处被删时旧门仍绿——入站校验才是挡坏帧的门")
    encoder_only = good_codec.replace('topic?.takeIf { it.isNotBlank() && !it.startsWith("#") }', 'topic')
    show("只删编码器净化判红", (encoder_only, good_facade, good_test, good_rust_protocol, good_rust_native, good_kotlin_store), True,
         "发送侧不再净化 = 产出注定被拒的帧")
    show("缺对拍测试判红", (good_codec, good_facade, good_test.replace('topicFrameRoundTripsOnBothEnds', 'x'), good_rust_protocol, good_rust_native, good_kotlin_store), True,
         "两端一致性无证据")
    show("删 Rust 侧 topic 白名单判红",
         (good_codec, good_facade, good_test, good_rust_protocol.replace('"topic"', ''), good_rust_native, good_kotlin_store), True,
         "Rust 漏键会让带 topic 的帧整帧拒收")
    show("Rust 恢复 4096 硬上限判红",
         (good_codec, good_facade, good_test, good_rust_protocol.replace('text.len() > text_limit', 'text.len() > UDP_MAX_INBOUND'), good_rust_native, good_kotlin_store), True,
         "H2 大帧误判回归")
    show("Rust inbox 回退 seq 游标判红",
         (good_codec, good_facade, good_test, good_rust_protocol, good_rust_native.replace('m.at > since', 'm.seq > since'), good_kotlin_store), True,
         "H1 第二页静默丢失回归")
    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("topicWireGate 量具自检全过（两处 live 校验分别锚定）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--root", default=".")
    a = ap.parse_args()
    if a.self_test:
        return self_test()
    if a.check:
        return check(os.path.abspath(a.root))
    print("请给 --check 或 --self-test", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
