// SPDX-License-Identifier: GPL-3.0-only

//! S2：core/protocol 编解码的 Rust 端口。
//!
//! 判据不是"我觉得对"，而是 46 条 golden vectors 逐字节对拍：解码结论一致、
//! 解码后重编码与原始线上字节逐字节相同。golden 数据不手改，机器可读副本从
//! Kotlin 测试源提取后入库（cases/golden.jsonl）。
//!
//! JsonElement 过不了 JNI 桥（S-P 发现），所以这里对外的 wire 类型是 String：
//! `decode_verdict(text, limit)` 返回 `ok:<known>` / `reject:<reason>`，
//! `reencode(text)` 返回重编码后的线上文本。

/// iOS cinterop 的 C ABI 出口（JNI 路径不受影响）。
pub mod c_abi;

use serde_json::{Map, Value};

pub const UDP_MAX_INBOUND: usize = 4096;
pub const TEXT_UDP_LIMIT: usize = 800;
pub const TEXT_TCP_LIMIT: usize = 4096;
pub const GROUP_TEXT_TCP_LIMIT: usize = 32 * 1024;
pub const CARD_BYTES: usize = 24 * 1024;
pub const VERSION: i64 = 1;

/// 已知消息类型（与 MessageSpecs 的 known 集逐项对拍，见 tests）。
pub const KNOWN_TYPES: &[&str] = &[
    "ack", "agent-ack", "agent-approval", "agent-artifact", "agent-cancel",
    "agent-channel", "agent-channel-result", "agent-event", "agent-grant",
    "agent-grant-list", "agent-grant-request", "agent-invoke", "agent-invoke-result",
    "agent-queue", "agent-run", "agent-session", "agent-session-page",
    "agent-tool-rules-list", "agent-tool-rules-request", "agent-workspace", "alive",
    "avatar", "entry", "exit", "file-ctl", "group", "msg", "peers", "presence",
    "profile", "quest-dispatch", "quest-notice", "quest-sync-req", "quest-sync-resp",
    "recovery-data", "recovery-req", "scan-ranges", "screen", "share",
    "stream-cancel", "stream-chunk", "stream-sub", "update",
];

/// A 组里逐字段镜像风险高的已知类型：Rust 走显式拒绝档，不是"`_ => true` 放行"。
/// 这是真实的功能缺口（Rust 成唯一权威前必须补齐镜像），不是"已支持"。
/// 已逐字段镜像并移出本表：quest-dispatch / avatar / scan-ranges / quest-notice、
/// recovery-data / share / screen（前几轮）、agent-invoke / agent-invoke-result（本轮，
/// 两者判据短且无深层递归，见 validate_invoke / validate_invoke_result）。
/// 仅剩 group 一类：CodecGroup 310 行 / 72 判据 / 三层嵌套，零 golden 覆盖下镜像
/// 本身就会产生未验证的分歧，维持显式拒绝。
pub const FAILCLOSED_UNSUPPORTED_TYPES: &[&str] = &["group"];

/// agent-invoke 的 op 取值域（Kotlin CodecInvoke.InvokeOps，封闭两态）。
pub const INVOKE_OPS: &[&str] = &["task", "action"];
/// agent-invoke 的严格白名单（Kotlin CodecInvoke.INVOKE_EXPECTED_KEYS，16 键）。
/// 只查"无外键"；可选键是否必填由各 op 分支显式决定，不在这里制造新判据。
pub const INVOKE_EXPECTED_KEYS: &[&str] = &[
    "invokeId", "op", "agentId", "prompt", "actionId", "cardId", "cardRev",
    "sessionId", "groupId", "groupRev", "wsId", "convId", "deadlineMs", "requestedBy", "decidedBy", "at",
];
/// agent-invoke-result 的严格白名单（Kotlin CodecInvoke.RESULT_EXPECTED_KEYS，7 键）。
pub const INVOKE_RESULT_EXPECTED_KEYS: &[&str] = &[
    "invokeId", "ok", "status", "summary", "error", "card", "at",
];

/// recovery-data 帧级精确三键与单批上限（Kotlin CodecRecovery.RECOVERY_DATA_KEYS /
/// RECOVERY_DATA_MAX_MESSAGES 单一源，见 single_source 守卫）。messages 元素只做形状
/// 校验（对象 + 非空字符串 id），完整消息实体 schema 归应用层，core 不越层验字段。
pub const RECOVERY_DATA_KEYS: &[&str] = &["batch", "more", "messages"];
pub const RECOVERY_DATA_MAX_MESSAGES: usize = 128;

/// share 的 op / perm 取值域（Kotlin CodecShare.validateShare 的 when 分支单一源）。
/// ShareOps 还定义了 put，但 validator 的 when 没有该分支 ⇒ else -> false；这里同样不收，
/// 漏掉这个细节就会把"对端拒收的 put 帧"在 Rust 侧放行。
pub const SHARE_OPS: &[&str] = &["list", "list-ok", "deny", "get"];
pub const SHARE_PERMS: &[&str] = &["read", "write"];

/// screen 四 op 与两组 reason 取值域（Kotlin CodecScreen / ScreenPayload / Ids 单一源）。
/// sessionId 是严格 UUIDv4 正则、token 是 32 位小写 hex（见 is_uuid_v4 / is_screen_token），
/// 每个 op 还有精确键集（2/3/3/3），多一个键整帧拒收。
pub const SCREEN_OPS: &[&str] = &["request", "accept", "reject", "end"];
pub const SCREEN_REJECT_REASONS: &[&str] = &[
    "declined", "busy", "unsupported", "permission-denied", "capture-failed", "timeout",
];
pub const SCREEN_END_REASONS: &[&str] = &[
    "user", "canceled", "timeout", "locked", "suspended", "disconnected",
    "capture-ended", "protocol-error", "app-exit",
];

/// scan-ranges 判据（Kotlin CodecScanRanges / CidrUtils / Limits 单一源，见
/// mirrored_types_match_kotlin_single_source）：每包 1..10 段、CIDR 串 ≤ 45、前缀 8..30。
pub const SCAN_RANGES_PER_PACKET: usize = 10;
pub const LIMIT_CIDR: usize = 45;
pub const CIDR_PREFIX_MIN: i32 = 8;
pub const CIDR_PREFIX_MAX: i32 = 30;

/// quest-notice 键集 / 取值域 / 长度界（Kotlin CodecQuest / AssistantQuestNotice 单一源）。
/// 六个必填键缺一即整帧拒；五个可选键在场时逐字段校验、缺省合法。
pub const QUEST_NOTICE_REQUIRED_KEYS: &[&str] =
    &["questId", "title", "status", "summary", "convId", "rev"];
pub const QUEST_NOTICE_OPTIONAL_KEYS: &[&str] =
    &["clientToken", "questionText", "questionKind", "diffStats", "patchSha256"];
/// QuestStatus 枚举名（Kotlin AssistantQuestNotice 单一源，漏一值就是第 7 种静默丢失）。
pub const QUEST_STATUSES: &[&str] = &[
    "PENDING_DISPATCH", "RUNNING", "WAITING_INPUT", "PAUSED", "COMPLETED",
    "FAILED", "CANCELLED", "CONFLICT", "INTERRUPTED",
];
pub const QUESTION_MERGE_APPROVAL: &str = "merge_approval";
pub const LIMIT_QUEST_TITLE: usize = 200;
pub const LIMIT_QUEST_SUMMARY: usize = 400;
pub const LIMIT_QUESTION_TEXT: usize = 400;
pub const LIMIT_DIFF_STATS: usize = 100;
pub const LIMIT_PATCH_SHA256: usize = 64;

/// avatar.op 取值域（Kotlin AvatarOps.ALL 单一源，见 mirrored_types_match_kotlin_single_source）。
pub const AVATAR_OPS: &[&str] = &["get", "data", "miss"];
/// avatar(op:"data").data 的 Base64 字符上限。Kotlin `Limits.AVATAR_DATA_B64 =
/// MAX_FRAME_BYTES(65536) - AVATAR_ENVELOPE_HEADROOM(1024)`；单一源由 Rust 单测读
/// Kotlin 源文件比对钉住，改一边不跟即红，不在生产代码里写第二份中文说明。
pub const LIMIT_AVATAR_DATA_B64: usize = 64512;

/// `agent-ack.kind` 取值域（全仓唯一一份；漏 `allow_session` / `revoke_session`
/// 就是真机上"点了免审宿主仍 pending"的第 7 种静默丢失）。
pub const AGENT_ACK_KINDS: &[&str] = &[
    "queued", "approved", "denied", "cancelled", "received",
    "allow_session", "revoke_session", "always",
];
pub const AGENT_GRANT_STATES: &[&str] = &["approved", "denied", "revoked"];
pub const AGENT_GRANT_SCOPES: &[&str] = &["all", "agent", "workspace"];
pub const AGENT_GRANT_ACCESS: &[&str] = &["ro", "rw", "admin", "owner"];
pub const AGENT_RISK_LEVELS: &[&str] = &["L1", "L2", "L3"];
pub const MSG_KINDS: &[&str] = &["text", "group-text", "recall", "nudge", "pk"];
/// `msg` 的 pk 分支：Kotlin CodecPk.PK_KEYS 单一源（6 键，**无 text**）。
/// 漏掉这一支会让每条合法 pk 帧落进文本分支被要求非空 text 而整帧拒收。
pub const PK_KEYS: &[&str] = &["kind", "game", "value", "groupId", "groupRev", "resend"];
/// Kotlin PkGames.ALL 单一源。
pub const PK_GAMES: &[&str] = &["rps", "dice"];
/// Kotlin RpsValues.ALL 单一源（rps 的 value 是字符串三值）。
pub const RPS_VALUES: &[&str] = &["rock", "paper", "scissors"];
pub const GROUP_AGENT_STATES: &[&str] = &["accept", "blocked", "completed", "failed"];
pub const INVOKE_RESULT_STATES: &[&str] = &[
    "done", "denied", "no-executor", "no-plugin", "timeout", "error",
];
pub const CHANNEL_OPS: &[&str] = &["assign", "transfer"];
/// Kotlin CodecChannel.CHANNEL_EXPECTED_KEYS 单一源（15 键，含 `tools`）。
/// 之前 Rust 只有 14 键，带工具限制的合法 channel 帧整帧拒收。
/// `tools` 的形状谓词在 Kotlin 只存在于构造器 ChannelTools.isWellFormed（require），
/// validateChannel 解码路径只查白名单不查形状 —— 这里逐字段镜像解码路径，
/// 不额外加严，否则又会制造一类新的「Rust 多拒」分歧。
pub const CHANNEL_EXPECTED_KEYS: &[&str] = &[
    "channelId", "op", "fromAgent", "toAgent", "targetTag", "task", "expectedResult",
    "resources", "tools", "sourceMessageIds", "deadlineMs", "sessionId", "groupId", "groupRev", "at",
];
/// `agent-queue.op` 取值域（与 Kotlin AgentQueueOps 单一源对拍，见 self-test）。
pub const AGENT_QUEUE_OPS: &[&str] = &["enqueue", "dequeue"];
/// `agent-run.state` 取值域（与 Kotlin AgentRunStates 单一源对拍）。
pub const AGENT_RUN_STATES: &[&str] = &["running", "succeeded", "failed", "cancelled"];

/// 群文本严格字段白名单：多一个键 = 对端整帧 extra-field 拒收。
pub const GROUP_TEXT_KEYS: &[&str] = &[
    "kind", "text", "groupId", "groupRev", "mentions", "resend", "replyTo",
    "senderId", "agentSessionId", "agentCursor", "agentSessionTitle", "agentIntent",
    "agentState", "card", "topic",
];

pub const LIMIT_TYPE: usize = 32;
pub const LIMIT_ID: usize = 64;
pub const LIMIT_FROM: usize = 64;
pub const LIMIT_AGENT_SESSION_ID: usize = 64;
pub const LIMIT_AGENT_ALIAS: usize = 64;
pub const LIMIT_AGENT_KIND: usize = 32;
pub const LIMIT_AGENT_STATE: usize = 16;
pub const LIMIT_AGENT_TITLE: usize = 200;
pub const LIMIT_AGENT_WS_ID: usize = 64;
pub const LIMIT_AGENT_WS_TITLE: usize = 200;
pub const LIMIT_AGENT_WS_PATH: usize = 512;
pub const LIMIT_AGENT_EVENT_TYPE: usize = 32;
pub const LIMIT_AGENT_CHANNEL_TAG: usize = 32;
pub const LIMIT_AGENT_SUMMARY: usize = 200;
pub const LIMIT_AGENT_REF: usize = 64;
pub const LIMIT_AGENT_BODY_TCP: usize = 65536;
pub const LIMIT_AGENT_ARTIFACT_ID: usize = 64;
pub const LIMIT_AGENT_ARTIFACT_NAME: usize = 200;
pub const LIMIT_AGENT_ARTIFACT_MIME: usize = 128;
// agent-event 的 attachment 元数据：与 Kotlin Limits.AGENT_ATTACHMENT_* / AGENT_MEDIA_TYPE
// 单一源对拍（tools/protocol-limits-parity.py）。**不是**上面 agent-artifact 帧的那三个界：
// 两套字段同名字但语义/数值都不同，复用一个常量正是这次漂移的根因，绝不合并。
pub const LIMIT_AGENT_ATTACHMENT_ID: usize = 128;
pub const LIMIT_AGENT_MEDIA_TYPE: usize = 64;
pub const LIMIT_AGENT_ATTACHMENT_NAME: usize = 128;
pub const LIMIT_AGENT_ATTACHMENT_DIMENSION_MAX: i64 = 32768;
pub const LIMIT_AGENT_ATTACHMENT_BYTES_MAX: i64 = 512 * 1024 * 1024;
pub const LIMIT_AGENT_TOOL: usize = 64;
pub const LIMIT_AGENT_NOTE: usize = 200;
pub const LIMIT_AGENT_TASK_ID: usize = 64;
/// Kotlin Limits.AGENT_ID（agent-invoke 的 agentId）；与 RUN_ID 数值相同但来源不同，
/// 单列一笔避免把两个协议常量并成一个事实（见 invoke_domains_match_kotlin_single_source）。
pub const LIMIT_AGENT_ID: usize = 64;
pub const LIMIT_AGENT_RUN_ID: usize = 64;
pub const LIMIT_AGENT_APPROVAL_ID: usize = 64;
pub const LIMIT_AGENT_CHOICES: usize = 64;
pub const LIMIT_AGENT_DIFF: usize = 16 * 1024;
pub const LIMIT_AGENT_PROMPT: usize = 4096;
pub const LIMIT_AGENT_INVOKE_SUMMARY: usize = 2000;
pub const LIMIT_NICK: usize = 32;
pub const LIMIT_GROUP_NAME: usize = 32;
pub const LIMIT_GROUP_MAX_MEMBERS: usize = 200;
pub const LIMIT_QUEST_SYNC_MAX: usize = 10;
pub const LIMIT_QUEST_SYNC_REQ_BUDGET: usize = 1024;
pub const LIMIT_QUEST_SYNC_RESP_BUDGET: usize = 32 * 1024;
pub const UNKNOWN_KEYS_MAX: usize = 8;
pub const UNKNOWN_KEY_BYTES_MAX: usize = 1024;

// --- validator top-3 对拍：profile 全量 / agent-ack 键集 / stream-chunk 字节界 ---
// 与 Kotlin Limits.kt / CodecProfile.kt / CodecAgent.kt 单一源对拍（protocolParityGate
// 的 source_parity_issues + frame_budgets_match_kotlin_single_source），改一边不同步即红。
pub const LIMIT_COMPANY: usize = 32;
pub const LIMIT_DEPT: usize = 32;
pub const LIMIT_TEAM: usize = 32;
pub const LIMIT_HOST: usize = 64;
pub const LIMIT_VER: usize = 16;
pub const LIMIT_CAPS: usize = 16;
pub const LIMIT_CAP_ITEM: usize = 16;
pub const LIMIT_IP: usize = 45;
pub const LIMIT_AVATAR_HASH: usize = 64;
pub const LIMIT_TLS_PIN: usize = 128;
/// stream-chunk.text 的 UTF-8 与 UTF-16 共用同一份 32 KiB 预算。
pub const LIMIT_STREAM_CHUNK_BODY: usize = 32 * 1024;
/// Kotlin CodecProfile.kt 顶层常量：avatar 合法域 [-1, 209]（含旧的 -1 初始哨兵）。
pub const AVATAR_LEGACY_INITIAL_VALUE: i64 = -1;
pub const AVATAR_INITIAL_COLOR_MAX: i64 = 209;
/// 拨号端口合法域：tcpPort / luciolaPort / screenPort 共用。
pub const PORT_MIN: i64 = 1;
pub const PORT_MAX: i64 = 65535;
/// Kotlin Platforms.ALL 单一源：手机端伪装成 linux，协议里没有 mobile。
pub const PROFILE_PLATFORMS: &[&str] = &["win", "mac", "linux"];
/// Kotlin CodecAgent.AGENT_ACK_EXPECTED_KEYS 单一源（多一个键整帧拒收）。
pub const AGENT_ACK_EXPECTED_KEYS: &[&str] = &["ackOf", "kind", "at", "decidedBy"];

/// `agent-ack.kind` 取值域判定（rust-anything 459/459 验过的端口）。
pub fn is_known_ack_kind(kind: Option<&str>) -> bool {
    match kind { Some(k) => AGENT_ACK_KINDS.contains(&k), None => false }
}

/// `agent-ack` 两参函数级校验（ack.jsonl 459 条录制仍是函数级入口，保持签名不变）。
pub fn validate_agent_ack(ack_of: Option<&str>, kind: Option<&str>) -> bool {
    let valid_id = match ack_of {
        Some(s) => !s.is_empty() && utf16_len(s) <= LIMIT_ID,
        None => false,
    };
    valid_id && is_known_ack_kind(kind)
}

/// `agent-ack` **整帧**校验：在两参函数级之上补齐 Kotlin `validateAgentAck` 的
/// 另外三项（`at` 整数 / `decidedBy ≤ NICK` / `hasOnlyKeys`）。调用点把整个 payload
/// 对象传进来，才能在解码处拦住「多一个 evil 键 / at:"x" / 201 字 decidedBy」——
/// 这些帧在旧实现里落进两参函数后一律放行（AGENTS §3 第 7 种的同源家族）。
fn validate_agent_ack_payload(o: &Map<String, Value>) -> bool {
    if !validate_agent_ack(str_or_null(o.get("ackOf"), LIMIT_ID), string_of(o.get("kind"))) { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    if o.contains_key("decidedBy") && str_allow_empty_or_null(o.get("decidedBy"), LIMIT_NICK).is_none() { return false; }
    has_only_keys(o, AGENT_ACK_EXPECTED_KEYS)
}

fn utf16_len(s: &str) -> usize { s.encode_utf16().count() }

/// Kotlin `Char.isWhitespace()` 的实测口径（Kotlin 2.x JVM）：Unicode White_Space
/// 去掉 U+0085（NEL），另加 U+001C..U+001F 四个信息分隔符；NBSP/U+2007/U+202F
/// **算**空白。它既不等于 Rust `char::is_whitespace()`（含 NEL），也不等于
/// Java `Character.isWhitespace`（不含 NBSP/U+2007/U+202F）。用错会让 quest-notice
/// 可选字段的 isNotBlank 判定翻转、Rust 多收或错拒坏帧；观测夹具的 nbsp/nel 两行
/// 与 `kotlin_whitespace_matches_oracle` 钉住这组边界。
fn kotlin_is_whitespace(c: char) -> bool {
    matches!(c as u32,
        0x0009..=0x000D | 0x001C..=0x001F | 0x0020 | 0x00A0 | 0x1680 |
        0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000)
}
fn kotlin_trim(s: &str) -> &str { s.trim_matches(kotlin_is_whitespace) }
fn kotlin_is_blank(s: &str) -> bool { s.chars().all(kotlin_is_whitespace) }

/// Kotlin `(o[k] as? JsonPrimitive)?.content`：字符串、数字、布尔都是 JsonPrimitive，
/// 都取到 content；JsonNull / JsonObject / JsonArray 不是 JsonPrimitive，返回 None
/// （对应 Kotlin 那边整个可选字段校验被跳过）。注意这里**不**要求 isString——
/// quest-notice 的五个可选字段就是这么写的，误用 `as_str()` 会制造新分歧。
fn primitive_content(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// Kotlin `(o["ok"] as? JsonPrimitive)?.takeIf { !it.isString }?.let { it.content == "true" }`：
/// 只认非字符串 primitive（number / bool）的 content，字符串 / 对象 / 数组 / null 返回 None。
/// 与 bool_of 不同：Kotlin 把 number 1 的 content "1" 当成 ok=false 继续走状态机，不是拒收；
/// 误用 bool_of 会让 `{"ok":1,"status":"error"}` 这类帧在 Rust 侧多拒造成分歧。
fn primitive_content_non_string(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn str_or_null<'a>(v: Option<&'a Value>, max: usize) -> Option<&'a str> {
    let s = v?.as_str()?;
    if s.is_empty() || utf16_len(s) > max { None } else { Some(s) }
}

fn str_allow_empty_or_null<'a>(v: Option<&'a Value>, max: usize) -> Option<&'a str> {
    let s = v?.as_str()?;
    if utf16_len(s) > max { None } else { Some(s) }
}

fn int_of(v: Option<&Value>) -> Option<i64> { v?.as_i64() }
fn bool_of(v: Option<&Value>) -> Option<bool> { v?.as_bool() }
fn as_obj(v: Option<&Value>) -> Option<&Map<String, Value>> { v?.as_object() }
fn as_arr(v: Option<&Value>) -> Option<&Vec<Value>> { v?.as_array() }
fn string_of(v: Option<&Value>) -> Option<&str> { v?.as_str() }

/// Kotlin `JsonPrimitive.content`：字符串取本身，数字/布尔取 wire 文本；null/数组/对象不是 primitive。
/// `validateMsg` 的 topic 走它，而不是 Rust 早先的 `str_or_null`（只认字符串，会多拒数字/布尔 topic）。
fn json_primitive_content(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn has_only_keys(o: &Map<String, Value>, allowed: &[&str]) -> bool {
    o.keys().all(|k| allowed.contains(&k.as_str()))
}

fn tolerant_keys(o: &Map<String, Value>, required: &[&str], known: &[&str]) -> bool {
    if required.iter().any(|k| !o.contains_key(*k)) { return false; }
    let mut count = 0usize;
    let mut bytes = 0usize;
    for (k, v) in o {
        if known.contains(&k.as_str()) { continue; }
        count += 1;
        if count > UNKNOWN_KEYS_MAX { return false; }
        bytes += k.len() + v.to_string().len();
        if bytes > UNKNOWN_KEY_BYTES_MAX { return false; }
    }
    true
}

fn is_sha256_hex(v: Option<&str>) -> bool {
    match v {
        Some(s) => s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        None => false,
    }
}

/// Kotlin `isAvatarHash`：非空、≤ AVATAR_HASH(64) 且是小写 hex64。
/// 复用 `is_sha256_hex` 的 hex64 判定（Kotlin `isHex64` 同一个正则），
/// 但把长度界走常量，便于单一源守卫钉住「常量加了就真的用」。
fn is_avatar_hash(v: Option<&Value>) -> bool {
    match str_or_null(v, LIMIT_AVATAR_HASH) { Some(s) => is_sha256_hex(Some(s)), None => false }
}

fn is_cursor_shape(v: Option<&Value>) -> bool {
    let s = match string_of(v) { Some(s) => s, None => return false };
    let at = match s.rfind('@') { Some(i) if i > 0 && i + 1 < s.len() => i, _ => return false };
    if s.len() > CARD_BYTES { return false; }
    match s[at + 1..].parse::<i64>() { Ok(n) => n >= 0, Err(_) => false }
}

// --------------------------------------------------------------- validators

fn validate_msg(o: &Map<String, Value>, text_limit: usize) -> bool {
    let kind = match string_of(o.get("kind")) { Some(k) => k, None => return false };
    if !MSG_KINDS.contains(&kind) { return false; }
    if let Some(r) = o.get("resend") {
        if r.is_string() || bool_of(Some(r)).is_none() { return false; }
    }
    match kind {
        "nudge" => return !o.contains_key("resend"),
        "recall" => {
            if str_or_null(o.get("targetId"), LIMIT_ID).is_none() { return false; }
            return validate_group_ref(o);
        }
        // Kotlin `MsgKinds.PK -> return validatePk(o)`：pk 无 text，落进文本分支会被整帧拒收。
        "pk" => return validate_pk(o),
        _ => {}
    }
    let text = match string_of(o.get("text")) { Some(t) if !t.is_empty() => t, _ => return false };
    let effective = if kind == "group-text" && text_limit > TEXT_UDP_LIMIT {
        text_limit.max(GROUP_TEXT_TCP_LIMIT)
    } else { text_limit };
    if text.len() > effective { return false; }
    if kind != "group-text" { return true; }

    if str_or_null(o.get("groupId"), LIMIT_ID).is_none() { return false; }
    let rev = match int_of(o.get("groupRev")) { Some(r) if r >= 0 => r, _ => return false };
    let _ = rev;
    if let Some(mentions) = as_arr(o.get("mentions")) {
        if mentions.len() > LIMIT_GROUP_MAX_MEMBERS { return false; }
        if mentions.iter().any(|m| str_or_null(Some(m), LIMIT_FROM).is_none()) { return false; }
    }
    if o.contains_key("replyTo") && str_allow_empty_or_null(o.get("replyTo"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("senderId") && str_or_null(o.get("senderId"), LIMIT_ID).is_none() { return false; }
    let has_session = o.contains_key("agentSessionId");
    let has_cursor = o.contains_key("agentCursor");
    if has_session != has_cursor { return false; }
    if has_session {
        if str_or_null(o.get("agentSessionId"), LIMIT_ID).is_none() { return false; }
        if !matches!(int_of(o.get("agentCursor")), Some(n) if n >= 0) { return false; }
    }
    if o.contains_key("agentSessionTitle") {
        if !has_session || str_or_null(o.get("agentSessionTitle"), LIMIT_GROUP_NAME).is_none() { return false; }
    }
    if !has_only_keys(o, GROUP_TEXT_KEYS) { return false; }
    if o.contains_key("agentIntent") && !o.get("agentIntent").unwrap().is_object() { return false; }
    if let Some(card) = o.get("card") {
        if !card.is_object() || card.to_string().len() > CARD_BYTES { return false; }
    }
    if o.contains_key("agentState") {
        if !GROUP_AGENT_STATES.contains(&string_of(o.get("agentState")).unwrap_or("")) { return false; }
    }
    // topic 与 Kotlin validateMsg 同判据：JsonPrimitive.content + isBlank + 禁 # 前缀 + ≤ AGENT_CHANNEL_TAG。
    // 空白串 Kotlin isBlank 拒而旧 Rust is_empty 放行（坏帧漏）；数字/布尔 primitive Kotlin content 接受
    // 而旧 Rust 要求字符串拒（合法帧多拒）——两向都对齐 Kotlin 权威。
    // Kotlin wireJson.explicitNulls=false：parseToJsonElement 把显式 null 当缺失，
    // 所以 `topic:null` 在权威侧等价于没带 topic；Rust 也跳过，避免新增一类反向多拒。
    if let Some(topic) = o.get("topic").filter(|v| !v.is_null()) {
        let t = match json_primitive_content(topic) { Some(t) => t, None => return false };
        if t.chars().all(|c| c.is_whitespace()) || t.starts_with('#') || utf16_len(&t) > LIMIT_AGENT_CHANNEL_TAG { return false; }
    }
    true
}

fn validate_group_ref(o: &Map<String, Value>) -> bool {
    match (o.contains_key("groupId"), o.contains_key("groupRev")) {
        (true, false) | (false, true) => return false,
        (true, true) => {
            if str_or_null(o.get("groupId"), LIMIT_ID).is_none() { return false; }
            if !matches!(int_of(o.get("groupRev")), Some(n) if n >= 0) { return false; }
        }
        _ => {}
    }
    true
}

/// Kotlin CodecPk.validatePk 逐字段镜像：6 键白名单（**无 text**）、game/value 取值域、
/// groupId/groupRev 成对。pk 是 IM 协议底座（bot 化后仍需要），不是已废弃分支。
fn validate_pk(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, PK_KEYS) { return false; }
    let game = match string_of(o.get("game")) { Some(g) => g, None => return false };
    if !PK_GAMES.contains(&game) { return false; }
    match game {
        "rps" => {
            let value = match string_of(o.get("value")) { Some(v) => v, None => return false };
            if !RPS_VALUES.contains(&value) { return false; }
        }
        // Kotlin: intOf(value) ?: (value as JsonPrimitive).takeIf { isString }?.content?.toLongOrNull()
        "dice" => {
            let parsed = match int_of(o.get("value")) {
                Some(n) => Some(n),
                None => string_of(o.get("value")).and_then(|s| s.parse::<i64>().ok()),
            };
            if !matches!(parsed, Some(n) if (1..=6).contains(&n)) { return false; }
        }
        _ => return false,
    }
    validate_group_ref(o)
}

/// Kotlin `validateProfile` 的 17 项逐字段镜像 + `probeId` 一项。
/// 旧实现只查 nodeId/nick/probeId 三项，platform:"plan9" / tcpPort:0 / avatar:999 /
/// caps 超 16 项等坏档案会被 Rust 权威照收（面最广：entry/alive/profile 三帧共用）。
fn validate_profile_payload(o: &Map<String, Value>) -> bool {
    let p = match as_obj(o.get("profile")) { Some(p) => p, None => return false };
    if str_or_null(p.get("nodeId"), LIMIT_FROM).is_none() { return false; }
    if str_or_null(p.get("nick"), LIMIT_NICK).is_none() { return false; }
    if str_allow_empty_or_null(p.get("company"), LIMIT_COMPANY).is_none() { return false; }
    if str_allow_empty_or_null(p.get("dept"), LIMIT_DEPT).is_none() { return false; }
    if str_allow_empty_or_null(p.get("team"), LIMIT_TEAM).is_none() { return false; }
    let avatar = match int_of(p.get("avatar")) { Some(n) => n, None => return false };
    if avatar < AVATAR_LEGACY_INITIAL_VALUE || avatar > AVATAR_INITIAL_COLOR_MAX { return false; }
    // 显式 null 也算「存在」——Kotlin 用 containsKey 判定，这里必须同口径。
    if p.contains_key("avatarHash") && !is_avatar_hash(p.get("avatarHash")) { return false; }
    let rev = match int_of(p.get("profileRev")) { Some(n) => n, None => return false };
    if rev < 0 { return false; }
    if str_or_null(p.get("host"), LIMIT_HOST).is_none() { return false; }
    match string_of(p.get("platform")) {
        Some(s) if PROFILE_PLATFORMS.contains(&s) => {}
        _ => return false,
    }
    let tcp_port = match int_of(p.get("tcpPort")) { Some(n) => n, None => return false };
    if tcp_port < PORT_MIN || tcp_port > PORT_MAX { return false; }
    if str_allow_empty_or_null(p.get("ver"), LIMIT_VER).is_none() { return false; }
    if p.contains_key("tlsPin") && str_or_null(p.get("tlsPin"), LIMIT_TLS_PIN).is_none() { return false; }
    let caps = match as_arr(p.get("caps")) { Some(a) => a, None => return false };
    if caps.len() > LIMIT_CAPS { return false; }
    if caps.iter().any(|c| str_allow_empty_or_null(Some(c), LIMIT_CAP_ITEM).is_none()) { return false; }
    // luciolaPort / screenPort 是拨号目标：越界值不拒会被 toUShort() 静默截断成另一个端口。
    for k in ["luciolaPort", "screenPort"] {
        if p.contains_key(k) && !matches!(int_of(p.get(k)), Some(n) if n >= PORT_MIN && n <= PORT_MAX) { return false; }
    }
    if let Some(addrs) = p.get("addresses") {
        let addrs = match as_arr(Some(addrs)) { Some(a) => a, None => return false };
        if addrs.len() > LIMIT_CAPS { return false; }
        if addrs.iter().any(|a| str_or_null(Some(a), LIMIT_IP).is_none()) { return false; }
    }
    if o.contains_key("probeId") && str_or_null(o.get("probeId"), LIMIT_ID).is_none() { return false; }
    true
}

fn validate_presence(o: &Map<String, Value>) -> bool {
    matches!(int_of(o.get("seq")), Some(n) if n >= 0)
        && matches!(int_of(o.get("profileRev")), Some(n) if n >= 0)
}

fn validate_agent_session(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    if o.contains_key("alias") && str_allow_empty_or_null(o.get("alias"), LIMIT_AGENT_ALIAS).is_none() { return false; }
    if o.contains_key("agentKind") && str_or_null(o.get("agentKind"), LIMIT_AGENT_KIND).is_none() { return false; }
    if o.contains_key("state") && str_or_null(o.get("state"), LIMIT_AGENT_STATE).is_none() { return false; }
    if o.contains_key("title") && str_allow_empty_or_null(o.get("title"), LIMIT_AGENT_TITLE).is_none() { return false; }
    if o.contains_key("startedAt") && int_of(o.get("startedAt")).is_none() { return false; }
    if o.contains_key("agentId") && str_or_null(o.get("agentId"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("wsId") && str_or_null(o.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
    if o.contains_key("wsTitle") && str_allow_empty_or_null(o.get("wsTitle"), LIMIT_AGENT_WS_TITLE).is_none() { return false; }
    if o.contains_key("wsPath") && str_or_null(o.get("wsPath"), LIMIT_AGENT_WS_PATH).is_none() { return false; }
    if o.contains_key("updatedAt") && int_of(o.get("updatedAt")).is_none() { return false; }
    if o.contains_key("origin") && str_or_null(o.get("origin"), LIMIT_AGENT_KIND).is_none() { return false; }
    if o.contains_key("blank") && bool_of(o.get("blank")).is_none() { return false; }
    let drop_bare_path = o.contains_key("wsPath") && !o.contains_key("wsId") && !o.contains_key("wsTitle");
    let known: Vec<&str> = AGENT_SESSION_ALL_KEYS.iter().copied()
        .filter(|k| !drop_bare_path || *k != "wsPath").collect();
    tolerant_keys(o, &["sessionId"], &known)
}

const AGENT_SESSION_ALL_KEYS: &[&str] = &[
    "sessionId", "alias", "agentKind", "state", "title", "startedAt",
    "agentId", "wsId", "wsTitle", "wsPath", "updatedAt", "origin", "blank",
];
const AGENT_EVENT_KEYS: &[&str] = &[
    "sessionId", "cursor", "eventType", "summary", "body", "ref", "attachment",
];

fn validate_agent_event(o: &Map<String, Value>, text_limit: usize) -> bool {
    if str_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    if !matches!(int_of(o.get("cursor")), Some(n) if n >= 0) { return false; }
    if str_or_null(o.get("eventType"), LIMIT_AGENT_EVENT_TYPE).is_none() { return false; }
    if o.contains_key("summary") && str_allow_empty_or_null(o.get("summary"), LIMIT_AGENT_SUMMARY).is_none() { return false; }
    if let Some(body) = o.get("body") {
        let s = match body.as_str() { Some(s) => s, None => return false };
        let effective = if text_limit > TEXT_UDP_LIMIT { text_limit.max(LIMIT_AGENT_BODY_TCP) } else { text_limit };
        if s.len() > effective { return false; }
    }
    if o.contains_key("ref") && str_or_null(o.get("ref"), LIMIT_AGENT_REF).is_none() { return false; }
    if let Some(a) = o.get("attachment") {
        let a = match as_obj(Some(a)) { Some(a) => a, None => return false };
        if str_or_null(a.get("attachmentId"), LIMIT_AGENT_ATTACHMENT_ID).is_none() { return false; }
        if str_or_null(a.get("mediaType"), LIMIT_AGENT_MEDIA_TYPE).is_none() { return false; }
        for k in ["width", "height"] {
            if a.contains_key(k) && !matches!(int_of(a.get(k)), Some(n) if n > 0 && n <= LIMIT_AGENT_ATTACHMENT_DIMENSION_MAX) { return false; }
        }
        if a.contains_key("bytes") && !matches!(int_of(a.get("bytes")), Some(n) if n >= 0 && n <= LIMIT_AGENT_ATTACHMENT_BYTES_MAX) { return false; }
        if a.contains_key("name") && str_allow_empty_or_null(a.get("name"), LIMIT_AGENT_ATTACHMENT_NAME).is_none() { return false; }
        if !has_only_keys(a, &["attachmentId", "mediaType", "width", "height", "bytes", "name"]) { return false; }
    }
    tolerant_keys(o, &["sessionId", "cursor", "eventType"], AGENT_EVENT_KEYS)
}

fn validate_agent_session_page(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
    for k in ["offset", "limit"] {
        if o.contains_key(k) && !matches!(int_of(o.get(k)), Some(n) if n >= 0) { return false; }
    }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    has_only_keys(o, &["wsId", "offset", "limit", "at"])
}

fn validate_tool_rules_request(o: &Map<String, Value>) -> bool {
    if let Some(tool) = o.get("tool") {
        let t = match tool.as_str() { Some(t) if !t.trim().is_empty() && utf16_len(t) <= LIMIT_AGENT_TOOL => t, _ => return false };
        let _ = t;
        if str_or_null(o.get("nodeId"), LIMIT_ID).is_none() { return false; }
    } else if o.contains_key("nodeId") && str_or_null(o.get("nodeId"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("agentKey") && str_or_null(o.get("agentKey"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("wsId") && str_or_null(o.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    has_only_keys(o, &["nodeId", "tool", "agentKey", "wsId", "at"])
}

fn validate_tool_rules_list(o: &Map<String, Value>) -> bool {
    if o.contains_key("total") && !matches!(int_of(o.get("total")), Some(n) if n >= 0) { return false; }
    let rules = match as_arr(o.get("rules")) { Some(r) => r, None => return false };
    for row in rules {
        let r = match row.as_object() { Some(r) => r, None => return false };
        match r.get("tool").and_then(Value::as_str) {
            Some(t) if !t.trim().is_empty() && utf16_len(t) <= LIMIT_AGENT_TOOL => {}
            _ => return false,
        }
        if str_or_null(r.get("nodeId"), LIMIT_ID).is_none() { return false; }
        if r.contains_key("agentKey") && str_or_null(r.get("agentKey"), LIMIT_ID).is_none() { return false; }
        if r.contains_key("wsId") && str_or_null(r.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
        if r.contains_key("grantedAt") && int_of(r.get("grantedAt")).is_none() { return false; }
        if r.contains_key("grantedBy") && str_or_null(r.get("grantedBy"), LIMIT_ID).is_none() { return false; }
        if !has_only_keys(r, &["nodeId", "tool", "agentKey", "wsId", "grantedAt", "grantedBy"]) { return false; }
    }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    has_only_keys(o, &["total", "rules", "at"])
}

fn validate_agent_artifact(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    if str_or_null(o.get("artifactId"), LIMIT_AGENT_ARTIFACT_ID).is_none() { return false; }
    if str_or_null(o.get("name"), LIMIT_AGENT_ARTIFACT_NAME).is_none() { return false; }
    if o.contains_key("fileId") && str_or_null(o.get("fileId"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("bytes") && !matches!(int_of(o.get("bytes")), Some(n) if n >= 0) { return false; }
    if o.contains_key("mime") && str_allow_empty_or_null(o.get("mime"), LIMIT_AGENT_ARTIFACT_MIME).is_none() { return false; }
    if o.contains_key("sha256") && !is_sha256_hex(o.get("sha256").and_then(Value::as_str)) { return false; }
    if o.contains_key("summary") && str_allow_empty_or_null(o.get("summary"), LIMIT_AGENT_SUMMARY).is_none() { return false; }
    has_only_keys(o, &["sessionId", "artifactId", "fileId", "name", "bytes", "mime", "sha256", "summary"])
}

fn validate_agent_workspace(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
    if o.contains_key("wsTitle") && str_allow_empty_or_null(o.get("wsTitle"), LIMIT_AGENT_WS_TITLE).is_none() { return false; }
    if o.contains_key("wsPath") && str_or_null(o.get("wsPath"), LIMIT_AGENT_WS_PATH).is_none() { return false; }
    if o.contains_key("agentId") && str_or_null(o.get("agentId"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("agentKind") && str_or_null(o.get("agentKind"), LIMIT_AGENT_KIND).is_none() { return false; }
    if o.contains_key("online") && bool_of(o.get("online")).is_none() { return false; }
    if o.contains_key("sessionCount") && !matches!(int_of(o.get("sessionCount")), Some(n) if n >= 0) { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    if o.contains_key("order") && !matches!(int_of(o.get("order")), Some(n) if n >= 0) { return false; }
    has_only_keys(o, &["wsId", "wsTitle", "wsPath", "agentId", "agentKind", "online", "sessionCount", "at", "order"])
}

fn validate_grant_request(o: &Map<String, Value>) -> bool {
    if o.contains_key("agentKey") && str_or_null(o.get("agentKey"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("wsId") && str_or_null(o.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
    if o.contains_key("access") && !AGENT_GRANT_ACCESS.contains(&string_of(o.get("access")).unwrap_or("")) { return false; }
    if o.contains_key("reason") && str_allow_empty_or_null(o.get("reason"), LIMIT_AGENT_NOTE).is_none() { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    has_only_keys(o, &["agentKey", "wsId", "access", "reason", "at"])
}

fn validate_grant(o: &Map<String, Value>) -> bool {
    if !AGENT_GRANT_STATES.contains(&string_of(o.get("state")).unwrap_or("")) { return false; }
    if !AGENT_GRANT_SCOPES.contains(&string_of(o.get("scope")).unwrap_or("")) { return false; }
    if o.contains_key("agentKey") && str_or_null(o.get("agentKey"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("wsId") && str_or_null(o.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
    if o.contains_key("access") && !AGENT_GRANT_ACCESS.contains(&string_of(o.get("access")).unwrap_or("")) { return false; }
    if o.contains_key("isMyDevice") && bool_of(o.get("isMyDevice")).is_none() { return false; }
    if o.contains_key("delegatedApproval") && bool_of(o.get("delegatedApproval")).is_none() { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    has_only_keys(o, &["state", "scope", "agentKey", "wsId", "access", "isMyDevice", "delegatedApproval", "at"])
}

fn validate_grant_list(o: &Map<String, Value>) -> bool {
    if !AGENT_GRANT_SCOPES.contains(&string_of(o.get("scope")).unwrap_or("")) { return false; }
    if o.contains_key("agentKey") && str_or_null(o.get("agentKey"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("wsId") && str_or_null(o.get("wsId"), LIMIT_AGENT_WS_ID).is_none() { return false; }
    if o.contains_key("access") && !AGENT_GRANT_ACCESS.contains(&string_of(o.get("access")).unwrap_or("")) { return false; }
    if o.contains_key("total") && !matches!(int_of(o.get("total")), Some(n) if n >= 0) { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    has_only_keys(o, &["scope", "agentKey", "wsId", "access", "total", "at"])
}

fn validate_stream_sub(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, &["questId", "sinceSeq"]) { return false; }
    if str_or_null(o.get("questId"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("sinceSeq") && !matches!(int_of(o.get("sinceSeq")), Some(n) if n >= 0) { return false; }
    true
}

fn validate_stream_chunk(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, &["questId", "seq", "text"]) { return false; }
    if str_or_null(o.get("questId"), LIMIT_ID).is_none() { return false; }
    if !matches!(int_of(o.get("seq")), Some(n) if n >= 1) { return false; }
    // UTF-16 界与 UTF-8 界都是 STREAM_CHUNK_BODY(32 KiB)，与 Kotlin CodecStream 同款。
    // 旧实现 UTF-8 界误用 CARD_BYTES(24 KiB)，25–32 KiB 的合法日志帧整齐被拒。
    let text = match str_or_null(o.get("text"), LIMIT_STREAM_CHUNK_BODY) { Some(t) => t, None => return false };
    text.len() <= LIMIT_STREAM_CHUNK_BODY
}

fn validate_stream_cancel(o: &Map<String, Value>) -> bool {
    has_only_keys(o, &["questId"]) && str_or_null(o.get("questId"), LIMIT_ID).is_some()
}

fn validate_quest_sync_req(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, &["quests", "cursor"]) { return false; }
    let quests = match as_arr(o.get("quests")) { Some(q) => q, None => return false };
    if quests.len() > LIMIT_QUEST_SYNC_MAX { return false; }
    if serde_json::to_string(o).unwrap_or_default().len() > LIMIT_QUEST_SYNC_REQ_BUDGET { return false; }
    for item in quests {
        let pair = match item.as_object() { Some(p) => p, None => return false };
        if !has_only_keys(pair, &["questId", "rev"]) { return false; }
        if str_or_null(pair.get("questId"), LIMIT_ID).is_none() { return false; }
        if !matches!(int_of(pair.get("rev")), Some(n) if n >= 0) { return false; }
    }
    if o.contains_key("cursor") && !is_cursor_shape(o.get("cursor")) { return false; }
    true
}

fn validate_quest_sync_resp(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, &["snapshots", "hasMore", "cursor"]) { return false; }
    if serde_json::to_string(o).unwrap_or_default().len() > LIMIT_QUEST_SYNC_RESP_BUDGET { return false; }
    let snaps = match as_arr(o.get("snapshots")) { Some(s) => s, None => return false };
    for item in snaps {
        let s = match item.as_object() { Some(s) => s, None => return false };
        if !has_only_keys(s, &["questId", "rev", "cardPayload", "agentState"]) { return false; }
        if str_or_null(s.get("questId"), LIMIT_ID).is_none() { return false; }
        if !matches!(int_of(s.get("rev")), Some(n) if n >= 1) { return false; }
        let card = match str_or_null(s.get("cardPayload"), CARD_BYTES) { Some(c) => c, None => return false };
        if card.len() > CARD_BYTES { return false; }
        if str_allow_empty_or_null(s.get("agentState"), LIMIT_AGENT_STATE).is_none() { return false; }
    }
    if o.contains_key("hasMore") && bool_of(o.get("hasMore")).is_none() { return false; }
    if bool_of(o.get("hasMore")) == Some(true) && !is_cursor_shape(o.get("cursor")) { return false; }
    true
}

fn validate_channel_result(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, &["channelId", "ok", "status", "summary", "artifactIds", "error", "at"]) { return false; }
    if str_or_null(o.get("channelId"), LIMIT_ID).is_none() { return false; }
    let ok = match bool_of(o.get("ok")) { Some(v) => v, None => return false };
    let status = match string_of(o.get("status")) { Some(s) => s, None => return false };
    if !INVOKE_RESULT_STATES.contains(&status) { return false; }
    if ok != (status == "done") { return false; }
    if o.contains_key("summary") && str_allow_empty_or_null(o.get("summary"), LIMIT_AGENT_INVOKE_SUMMARY).is_none() { return false; }
    if let Some(ids) = as_arr(o.get("artifactIds")) {
        if ids.len() > 8 { return false; }
        if ids.iter().any(|i| str_or_null(Some(i), LIMIT_AGENT_ARTIFACT_ID).is_none()) { return false; }
    }
    if o.contains_key("error") && str_allow_empty_or_null(o.get("error"), LIMIT_AGENT_NOTE).is_none() { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    true
}

fn validate_channel(o: &Map<String, Value>) -> bool {
    // Kotlin CodecChannel.validateChannel 只查 15 键白名单（含 tools），不查 tools 形状；
    // 形状 require 只在构造器里。这里不额外加严，否则带合法 tools 的帧仍会被多拒。
    if !has_only_keys(o, CHANNEL_EXPECTED_KEYS) { return false; }
    if str_or_null(o.get("channelId"), LIMIT_ID).is_none() { return false; }
    let op = match string_of(o.get("op")) { Some(o) => o, None => return false };
    if !CHANNEL_OPS.contains(&op) { return false; }
    if str_or_null(o.get("fromAgent"), LIMIT_ID).is_none() { return false; }
    let to_agent = o.get("toAgent").and_then(Value::as_str);
    let target_tag = o.get("targetTag").and_then(Value::as_str);
    if to_agent.is_some() == target_tag.is_some() { return false; }
    if let Some(t) = to_agent { if str_or_null(Some(&Value::String(t.to_string())), LIMIT_ID).is_none() { return false; } }
    if let Some(t) = target_tag {
        if t.is_empty() || utf16_len(t) > 32 { return false; }
        let ok = if let Some(suffix) = t.strip_prefix("model:") {
            !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'_' || b == b'-')
        } else {
            t.as_bytes()[0].is_ascii_lowercase() && t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'_' || b == b'-')
        };
        if !ok { return false; }
    }
    let task = match string_of(o.get("task")) { Some(t) if !t.is_empty() && t.len() <= LIMIT_AGENT_PROMPT => t, _ => return false };
    let _ = task;
    if o.contains_key("expectedResult") && str_allow_empty_or_null(o.get("expectedResult"), LIMIT_AGENT_NOTE).is_none() { return false; }
    if let Some(arr) = as_arr(o.get("resources")) {
        if arr.len() > 8 { return false; }
        for r in arr.iter().filter_map(Value::as_str) {
            let ok = match r {
                "browser" | "gpu" => true,
                _ => match r.strip_prefix("workspace:") {
                    Some(path) => !path.is_empty() && utf16_len(path) <= LIMIT_AGENT_WS_PATH && path.starts_with('/'),
                    None => false,
                },
            };
            if !ok { return false; }
        }
    }
    if let Some(arr) = as_arr(o.get("sourceMessageIds")) {
        if arr.len() > 8 || arr.iter().any(|i| str_or_null(Some(i), LIMIT_ID).is_none()) { return false; }
    }
    if o.contains_key("deadlineMs") && !matches!(int_of(o.get("deadlineMs")), Some(n) if n > 0) { return false; }
    if o.contains_key("sessionId") && str_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    if o.contains_key("groupId") && str_or_null(o.get("groupId"), LIMIT_ID).is_none() { return false; }
    if o.contains_key("groupRev") && !matches!(int_of(o.get("groupRev")), Some(n) if n >= 0) { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    match op {
        "assign" => int_of(o.get("deadlineMs")).unwrap_or(0) > 0,
        "transfer" => !o.contains_key("deadlineMs") && !o.contains_key("expectedResult")
            && !o.contains_key("targetTag") && to_agent.is_some(),
        _ => false,
    }
}

fn validate_ack(o: &Map<String, Value>) -> bool {
    // 类型 "ack"（可靠帧回执）只校验 ackFor；agent-ack 的 kind 取值域走单独的 validator。
    str_or_null(o.get("ackFor"), LIMIT_ID).is_some()
}

// ---- agent P1（queue / run / approval / cancel）--------------------------------
// 逐字段镜像 Kotlin CodecAgent.validateAgentQueue/Run/Approval/Cancel。
// 这四类此前落进 validate_payload 的 `_ => true`，任何对象都收；golden 46 条里
// 这四类 0 向量，所以 549/549 全绿也测不出这个差（AGENTS §3 第 7 种）。

fn validate_agent_queue(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("taskId"), LIMIT_AGENT_TASK_ID).is_none() { return false; }
    if o.contains_key("sessionId")
        && str_allow_empty_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    let op = match string_of(o.get("op")) { Some(op) => op, None => return false };
    if !AGENT_QUEUE_OPS.contains(&op) { return false; }
    if o.contains_key("prompt")
        && str_allow_empty_or_null(o.get("prompt"), LIMIT_AGENT_PROMPT).is_none() { return false; }
    if o.contains_key("queuedAt") && int_of(o.get("queuedAt")).is_none() { return false; }
    has_only_keys(o, &["taskId", "sessionId", "op", "prompt", "queuedAt"])
}

fn validate_agent_run(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    if str_or_null(o.get("runId"), LIMIT_AGENT_RUN_ID).is_none() { return false; }
    let state = match string_of(o.get("state")) { Some(s) => s, None => return false };
    if !AGENT_RUN_STATES.contains(&state) { return false; }
    if o.contains_key("at") && int_of(o.get("at")).is_none() { return false; }
    if o.contains_key("note") && str_allow_empty_or_null(o.get("note"), LIMIT_AGENT_NOTE).is_none() { return false; }
    has_only_keys(o, &["sessionId", "runId", "state", "at", "note"])
}

fn validate_agent_approval(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("approvalId"), LIMIT_AGENT_APPROVAL_ID).is_none() { return false; }
    if str_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    if o.contains_key("tool") && str_allow_empty_or_null(o.get("tool"), LIMIT_AGENT_TOOL).is_none() { return false; }
    if o.contains_key("summary") && str_allow_empty_or_null(o.get("summary"), LIMIT_AGENT_SUMMARY).is_none() { return false; }
    match int_of(o.get("expiresAt")) { Some(n) if n >= 0 => {}, _ => return false }
    if o.contains_key("choices") && str_allow_empty_or_null(o.get("choices"), LIMIT_AGENT_CHOICES).is_none() { return false; }
    if o.contains_key("riskLevel") {
        let level = match string_of(o.get("riskLevel")) { Some(l) => l, None => return false };
        if !AGENT_RISK_LEVELS.contains(&level) { return false; }
    }
    if o.contains_key("diff") && str_allow_empty_or_null(o.get("diff"), LIMIT_AGENT_DIFF).is_none() { return false; }
    has_only_keys(o, &["approvalId", "sessionId", "tool", "summary", "expiresAt", "choices", "riskLevel", "diff"])
}

fn validate_agent_cancel(o: &Map<String, Value>) -> bool {
    if str_or_null(o.get("sessionId"), LIMIT_AGENT_SESSION_ID).is_none() { return false; }
    if o.contains_key("runId") && str_or_null(o.get("runId"), LIMIT_AGENT_RUN_ID).is_none() { return false; }
    if o.contains_key("reason") && str_allow_empty_or_null(o.get("reason"), LIMIT_AGENT_NOTE).is_none() { return false; }
    has_only_keys(o, &["sessionId", "runId", "reason"])
}

/// 逐字段镜像 Kotlin `CodecQuest.validateQuestDispatch`：键集精确为 {clientToken, prompt}，
/// clientToken 为非空且 ≤ Limits.ID 的串，prompt 为非空且 ≤ textLimit 的串。
/// 两个 `str_or_null` 同时保证必填键在场（Kotlin 的 hasOnlyKeys(required, emptySet())）。
/// 判据短、可逐字核对，故选镜像而非拒绝；单一源见单测 mirrored_types_match_kotlin_single_source。
fn validate_quest_dispatch(o: &Map<String, Value>, text_limit: usize) -> bool {
    if !has_only_keys(o, &["clientToken", "prompt"]) { return false; }
    if str_or_null(o.get("clientToken"), LIMIT_ID).is_none() { return false; }
    if str_or_null(o.get("prompt"), text_limit).is_none() { return false; }
    true
}

/// 逐字段镜像 Kotlin `validateAvatar`：op∈{get,data,miss}；hash 为 hex64（非空、恰 64 位小写
/// 十六进制）；op==data 时 data 为非空且 ≤ LIMIT_AVATAR_DATA_B64 的串。
/// Kotlin 不查额外键，这里同样不查（多一个键仍按 Kotlin 口径收，不制造新分歧）。
fn validate_avatar(o: &Map<String, Value>) -> bool {
    let op = match string_of(o.get("op")) { Some(op) => op, None => return false };
    if !AVATAR_OPS.contains(&op) { return false; }
    if !is_avatar_hash(o.get("hash")) { return false; }
    if op == "data" && str_or_null(o.get("data"), LIMIT_AVATAR_DATA_B64).is_none() { return false; }
    true
}

/// 逐字段镜像 Kotlin `CodecScanRanges.validateScanRanges` + `CidrUtils.normalizeCidr`：
/// ranges 必须是 1..SCAN_RANGES_PER_PACKET 个对象，每段 cidr 为非空且 ≤ LIMIT_CIDR 的串，
/// 且能被解析成 prefix 8..30 的 IPv4 CIDR；addedAt 为 JSON number 整数且 > 0。
/// Kotlin 不查额外键，这里同样不查（多一个键仍按 Kotlin 口径收，不制造新分歧）。
fn normalize_cidr(input: &str) -> Option<String> {
    // Kotlin 是 `input.trim()`（kotlin_is_whitespace 口径），不是 Rust 的 trim()。
    let parts: Vec<&str> = kotlin_trim(input).split('/').collect();
    if parts.len() != 2 { return None; }
    let prefix: i32 = parts[1].parse().ok()?;
    if prefix < CIDR_PREFIX_MIN || prefix > CIDR_PREFIX_MAX { return None; }
    let octets: Vec<&str> = parts[0].split('.').collect();
    if octets.len() != 4 { return None; }
    let mut o = [0i64; 4];
    for (i, octet) in octets.iter().enumerate() {
        let v: i32 = octet.parse().ok()?;
        if v < 0 || v > 255 { return None; }
        o[i] = v as i64;
    }
    let host_bits = 32 - prefix;
    let base = (o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3];
    let mask = (0xFFFF_FFFFi64 << host_bits) & 0xFFFF_FFFF;
    let network = base & mask;
    Some(format!("{}.{}.{}.{}/{}",
        (network >> 24) & 0xFF, (network >> 16) & 0xFF,
        (network >> 8) & 0xFF, network & 0xFF, prefix))
}

fn validate_scan_ranges(o: &Map<String, Value>) -> bool {
    let ranges = match as_arr(o.get("ranges")) { Some(a) => a, None => return false };
    if ranges.is_empty() || ranges.len() > SCAN_RANGES_PER_PACKET { return false; }
    for r in ranges {
        let r = match r.as_object() { Some(r) => r, None => return false };
        let cidr = match str_or_null(r.get("cidr"), LIMIT_CIDR) { Some(c) => c, None => return false };
        if normalize_cidr(cidr).is_none() { return false; }
        if !matches!(int_of(r.get("addedAt")), Some(n) if n > 0) { return false; }
    }
    true
}

/// 逐字段镜像 Kotlin `CodecQuest.validateQuestNotice`：6 必填 + 5 可选键、QuestStatus
/// 枚举、五处长度界。可选字段只在「JsonPrimitive.content 非空白」时才校验（Kotlin 的
/// `as? JsonPrimitive` + `takeIf isNotBlank`），这里用 primitive_content + kotlin_is_blank
/// 逐字对齐；`rev` 允许字符串形态的 Long（Kotlin 取 content 再 toLongOrNull）。
/// 判据短、可逐字核对，故选镜像而非拒绝；单一源见单测 mirrored_types_match_kotlin_single_source。
fn validate_quest_notice(o: &Map<String, Value>) -> bool {
    if !o.keys().all(|k| QUEST_NOTICE_REQUIRED_KEYS.contains(&k.as_str())
        || QUEST_NOTICE_OPTIONAL_KEYS.contains(&k.as_str())) { return false; }
    if QUEST_NOTICE_REQUIRED_KEYS.iter().any(|k| !o.contains_key(*k)) { return false; }
    if str_or_null(o.get("questId"), LIMIT_ID).is_none() { return false; }
    if str_or_null(o.get("title"), LIMIT_QUEST_TITLE).is_none() { return false; }
    if !string_of(o.get("status")).map_or(false, |s| QUEST_STATUSES.contains(&s)) { return false; }
    if str_or_null(o.get("summary"), LIMIT_QUEST_SUMMARY).is_none() { return false; }
    if str_or_null(o.get("convId"), LIMIT_ID).is_none() { return false; }
    for (key, max) in [
        ("clientToken", LIMIT_ID),
        ("questionText", LIMIT_QUESTION_TEXT),
        ("diffStats", LIMIT_DIFF_STATS),
        ("patchSha256", LIMIT_PATCH_SHA256),
    ] {
        if let Some(content) = primitive_content(o.get(key)) {
            if !kotlin_is_blank(&content) && utf16_len(&content) > max { return false; }
        }
    }
    if let Some(content) = primitive_content(o.get("questionKind")) {
        if !kotlin_is_blank(&content) && content != QUESTION_MERGE_APPROVAL { return false; }
    }
    let rev: i64 = match o.get("rev").and_then(|v| v.as_i64()) {
        Some(n) => n,
        None => match primitive_content(o.get("rev")) {
            Some(s) => match s.parse::<i64>() { Ok(n) => n, Err(_) => return false },
            None => return false,
        },
    };
    rev >= 0
}

/// Kotlin `intField` = JsonPrimitive 非字符串 + `content.toIntOrNull()`（i32 严格十进制）。
/// 通用 `int_of` 是 i64；这里补上 i32 范围，避免 2^31..2^63 的 JSON number 被 Rust 误收
/// （Kotlin 侧 toIntOrNull 会返回 null 拒收）。负数由调用点的 `>= 0` 判据再拦一次。
fn int_of_i32(v: Option<&Value>) -> Option<i32> {
    match int_of(v) {
        Some(n) if n >= i32::MIN as i64 && n <= i32::MAX as i64 => Some(n as i32),
        _ => None,
    }
}

/// 逐字段镜像 Kotlin `CodecRecovery.validateRecoveryData`：帧级精确三键；batch 为
/// JSON number 整数且 ≥ 0（i32）；more 必须是 JSON boolean（Kotlin: JsonPrimitive 非字符串
/// 且 content ∈ {true,false}）；messages 是数组且 ≤ 128，每个元素是对象、id 为非空且
/// 非 Kotlin 空白的字符串。元素只做形状校验，不越层验消息实体完整 schema。
fn validate_recovery_data(o: &Map<String, Value>) -> bool {
    if o.len() != RECOVERY_DATA_KEYS.len() || !has_only_keys(o, RECOVERY_DATA_KEYS) { return false; }
    if !matches!(int_of_i32(o.get("batch")), Some(n) if n >= 0) { return false; }
    // Kotlin 取 `content` 比 "true"/"false"，且排除字符串 primitive；等价于 JSON boolean。
    if bool_of(o.get("more")).is_none() { return false; }
    let messages = match as_arr(o.get("messages")) { Some(a) => a, None => return false };
    if messages.len() > RECOVERY_DATA_MAX_MESSAGES { return false; }
    for m in messages {
        let m = match m.as_object() { Some(m) => m, None => return false };
        let id = match string_of(m.get("id")) { Some(id) => id, None => return false };
        if kotlin_is_blank(id) { return false; }
    }
    true
}

/// 逐字段镜像 Kotlin `CodecShare.validateShare`：op / reqId 必填；四个 op 各自必填字段。
/// Kotlin 的 `intOf` 是 Long（longOrNull），与通用 `int_of` 的 i64 对齐；reqId / snapshotId
/// 走 `isStr`（非空 + UTF-16 ≤ ID）；deny.reason 只查非空（**不是**非空白，空格串也算合法）；
/// get.paths 只查非空数组。validateShare 完全不查额外键，这里同样不查，不制造新分歧。
fn validate_share(o: &Map<String, Value>) -> bool {
    let op = match string_of(o.get("op")) { Some(op) => op, None => return false };
    if !SHARE_OPS.contains(&op) { return false; }
    if str_or_null(o.get("reqId"), LIMIT_ID).is_none() { return false; }
    match op {
        "list" => {
            if !matches!(int_of(o.get("offset")), Some(n) if n >= 0) { return false; }
            if o.contains_key("snapshotId") && str_or_null(o.get("snapshotId"), LIMIT_ID).is_none() { return false; }
            true
        }
        "list-ok" => {
            if !matches!(int_of(o.get("offset")), Some(n) if n >= 0) { return false; }
            if !matches!(int_of(o.get("total")), Some(n) if n >= 0) { return false; }
            if str_or_null(o.get("snapshotId"), LIMIT_ID).is_none() { return false; }
            matches!(string_of(o.get("perm")), Some(p) if SHARE_PERMS.contains(&p))
        }
        "deny" => matches!(string_of(o.get("reason")), Some(r) if !r.is_empty()),
        "get" => matches!(as_arr(o.get("paths")), Some(p) if !p.is_empty()),
        _ => false,
    }
}

/// 镜像 Kotlin `Ids.UUID_V4` 正则 `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`：
/// 只认小写 hex、固定连字符位置、version nibble 必须是 4、variant nibble ∈ {8,9,a,b}。
fn is_uuid_v4(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 { return false; }
    const DASHES: [usize; 4] = [8, 13, 18, 23];
    for &i in &DASHES { if b[i] != b'-' { return false; } }
    for (i, &c) in b.iter().enumerate() {
        if DASHES.contains(&i) { continue; }
        if !(c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) { return false; }
    }
    b[14] == b'4' && matches!(b[19], b'8' | b'9' | b'a' | b'b')
}

/// 镜像 Kotlin `Ids.HEX32` 正则 `^[a-f0-9]{32}$`（screen token，恰好 32 位小写 hex）。
fn is_screen_token(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

/// 精确键集：Kotlin `o.keys == setOf(...)` 是集合相等（键数相等且无外键）。
fn exact_keys(o: &Map<String, Value>, keys: &[&str]) -> bool {
    o.len() == keys.len() && has_only_keys(o, keys)
}

/// 逐字段镜像 Kotlin `CodecScreen.validateScreen`：op / sessionId 必填且 sessionId 严格
/// UUIDv4；四个 op 各自精确键集（request 2 键、其余 3 键，多一键整帧拒）；accept.token
/// 是 32 位小写 hex；reject / end 的 reason 各走自己的封闭取值域（互不串用）。
fn validate_screen(o: &Map<String, Value>) -> bool {
    let op = match string_of(o.get("op")) { Some(op) => op, None => return false };
    let sid = match string_of(o.get("sessionId")) { Some(s) => s, None => return false };
    if !is_uuid_v4(sid) { return false; }
    match op {
        "request" => exact_keys(o, &["op", "sessionId"]),
        "accept" => {
            if !exact_keys(o, &["op", "sessionId", "token"]) { return false; }
            matches!(string_of(o.get("token")), Some(t) if is_screen_token(t))
        }
        "reject" => {
            if !exact_keys(o, &["op", "sessionId", "reason"]) { return false; }
            matches!(string_of(o.get("reason")), Some(r) if SCREEN_REJECT_REASONS.contains(&r))
        }
        "end" => {
            if !exact_keys(o, &["op", "sessionId", "reason"]) { return false; }
            matches!(string_of(o.get("reason")), Some(r) if SCREEN_END_REASONS.contains(&r))
        }
        _ => false,
    }
}

/// 逐字段镜像 Kotlin `CodecInvoke.validateInvoke`：16 键白名单（只查无外键）；
/// invokeId/agentId/requestedBy 必填非空串（UTF-16 上限）；op 两态；deadlineMs > 0；
/// 三个可选 id 出现时必须合法；两态字段互斥（task 禁 actionId/cardId/cardRev/decidedBy，
/// action 禁 prompt 且必须有 cardId/actionId/decidedBy + cardRev ≥ 0）。
/// prompt 的正文预算按 UTF-8 字节（Kotlin utf8ByteLength），不是 UTF-16。
fn validate_invoke(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, INVOKE_EXPECTED_KEYS) { return false; }
    if str_or_null(o.get("invokeId"), LIMIT_AGENT_RUN_ID).is_none() { return false; }
    if str_or_null(o.get("agentId"), LIMIT_AGENT_ID).is_none() { return false; }
    if str_or_null(o.get("requestedBy"), LIMIT_FROM).is_none() { return false; }
    let op = match string_of(o.get("op")) { Some(op) => op, None => return false };
    if !INVOKE_OPS.contains(&op) { return false; }
    if !matches!(int_of(o.get("deadlineMs")), Some(n) if n > 0) { return false; }
    for (k, lim) in [("groupId", LIMIT_ID), ("wsId", LIMIT_AGENT_WS_ID), ("sessionId", LIMIT_AGENT_SESSION_ID)] {
        if o.contains_key(k) && str_or_null(o.get(k), lim).is_none() { return false; }
    }
    match op {
        "task" => {
            let prompt = match string_of(o.get("prompt")) { Some(p) if !p.is_empty() => p, _ => return false };
            if prompt.len() > LIMIT_AGENT_PROMPT { return false; }
            !["actionId", "cardId", "cardRev", "decidedBy"].iter().any(|k| o.contains_key(*k))
        }
        "action" => {
            if o.contains_key("prompt") { return false; }
            if str_or_null(o.get("actionId"), LIMIT_AGENT_RUN_ID).is_none() { return false; }
            if str_or_null(o.get("cardId"), LIMIT_AGENT_RUN_ID).is_none() { return false; }
            if str_or_null(o.get("decidedBy"), LIMIT_FROM).is_none() { return false; }
            matches!(int_of(o.get("cardRev")), Some(n) if n >= 0)
        }
        _ => false,
    }
}

/// 逐字段镜像 Kotlin `CodecInvoke.validateInvokeResult`：7 键白名单；invokeId 必填；
/// ok 走非字符串 primitive 的 content（见 primitive_content_non_string）；status 六态封闭；
/// ok 必须等于 (status == done)；card 仅 done/error 可带且必须是 JsonObject、UTF-8 字节 ≤ CARD_BYTES；
/// summary/error 出现时必须是字符串且 UTF-8 字节分别 ≤ 2000 / 200。
/// card 只做形状 + 字节预算校验，不越层验卡片实体 schema（与 Kotlin 一致）。
fn validate_invoke_result(o: &Map<String, Value>) -> bool {
    if !has_only_keys(o, INVOKE_RESULT_EXPECTED_KEYS) { return false; }
    if str_or_null(o.get("invokeId"), LIMIT_AGENT_RUN_ID).is_none() { return false; }
    let ok = match primitive_content_non_string(o.get("ok")) { Some(c) => c == "true", None => return false };
    let status = match string_of(o.get("status")) { Some(s) => s, None => return false };
    if !INVOKE_RESULT_STATES.contains(&status) { return false; }
    if ok != (status == "done") { return false; }
    if o.contains_key("card") {
        if status != "done" && status != "error" { return false; }
        let card = match as_obj(o.get("card")) { Some(c) => c, None => return false };
        if serde_json::to_string(card).map(|s| s.len()).unwrap_or(usize::MAX) > CARD_BYTES { return false; }
    }
    if o.contains_key("summary") {
        let summary = match string_of(o.get("summary")) { Some(s) => s, None => return false };
        if summary.len() > LIMIT_AGENT_INVOKE_SUMMARY { return false; }
    }
    if o.contains_key("error") {
        let error = match string_of(o.get("error")) { Some(s) => s, None => return false };
        if error.len() > LIMIT_AGENT_NOTE { return false; }
    }
    true
}

fn validate_payload(ty: &str, payload: &Value, text_limit: usize) -> bool {
    let o = match payload.as_object() { Some(o) => o, None => return false };
    match ty {
        "entry" | "alive" | "profile" => validate_profile_payload(o),
        "presence" => validate_presence(o),
        "msg" => validate_msg(o, text_limit),
        "ack" => validate_ack(o),
        "agent-session" => validate_agent_session(o),
        "agent-event" => validate_agent_event(o, text_limit),
        "agent-session-page" => validate_agent_session_page(o),
        "agent-tool-rules-request" => validate_tool_rules_request(o),
        "agent-tool-rules-list" => validate_tool_rules_list(o),
        "agent-artifact" => validate_agent_artifact(o),
        "agent-workspace" => validate_agent_workspace(o),
        "agent-grant-request" => validate_grant_request(o),
        "agent-grant" => validate_grant(o),
        "agent-grant-list" => validate_grant_list(o),
        "stream-sub" => validate_stream_sub(o),
        "stream-chunk" => validate_stream_chunk(o),
        "stream-cancel" => validate_stream_cancel(o),
        "quest-sync-req" => validate_quest_sync_req(o),
        "quest-sync-resp" => validate_quest_sync_resp(o),
        "agent-channel" => validate_channel(o),
        "agent-channel-result" => validate_channel_result(o),
        "agent-queue" => validate_agent_queue(o),
        "agent-run" => validate_agent_run(o),
        "agent-approval" => validate_agent_approval(o),
        "agent-cancel" => validate_agent_cancel(o),
        "agent-ack" => validate_agent_ack_payload(o),
        // recovery-req 的 Kotlin 判据只有一条（严格空对象），逐字段镜像零风险，故镜像而非拒绝。
        "recovery-req" => o.is_empty(),
        // exit / file-ctl / peers / update 在 Kotlin 侧同样是 `else -> true`（isRecord）：
        // 这是逐项列出的显式镜像，不是兜底 —— 每个已知类型都必须在这里有明确归宿。
        "exit" | "file-ctl" | "peers" | "update" => true,
        // TODO(fail-closed): group —— 唯一剩余的显式拒绝档，未逐字段镜像 Kotlin validator。
        // golden 覆盖为 0；Kotlin 侧 310 行 / 72 判据 / 三层嵌套 virtualAgents/teamMembers/
        // allowedWorkspaces + 成员关系，零覆盖下镜像本身就有未验证的分歧风险。
        // 显式拒绝胜过 `_ => true` 静默放行坏帧；这是真实功能缺口（Rust 侧连合法帧也拒），
        // 若 Rust 成为唯一权威必须先补齐镜像，并把观测夹具里 group 的 legit 分歧清零。
        "group" => false,
        // agent-invoke —— 已逐字段镜像（validate_invoke），合法帧不再被拒。
        "agent-invoke" => validate_invoke(o),
        // agent-invoke-result —— 已逐字段镜像（validate_invoke_result），合法帧不再被拒。
        "agent-invoke-result" => validate_invoke_result(o),
        // quest-dispatch —— 已逐字段镜像（validate_quest_dispatch），合法帧不再被拒。
        "quest-dispatch" => validate_quest_dispatch(o, text_limit),
        // scan-ranges —— 已逐字段镜像（validate_scan_ranges），合法帧不再被拒。
        "scan-ranges" => validate_scan_ranges(o),
        // quest-notice —— 已逐字段镜像（validate_quest_notice），合法帧不再被拒。
        "quest-notice" => validate_quest_notice(o),
        // avatar —— 已逐字段镜像（validate_avatar），合法帧不再被拒。
        "avatar" => validate_avatar(o),
        // recovery-data —— 已逐字段镜像（validate_recovery_data），合法帧不再被拒。
        "recovery-data" => validate_recovery_data(o),
        // share —— 已逐字段镜像（validate_share），合法帧不再被拒。
        "share" => validate_share(o),
        // screen —— 已逐字段镜像（validate_screen），合法帧不再被拒。
        "screen" => validate_screen(o),
        // 未知类型不进本函数（decode_verdict 先查 KNOWN_TYPES 并原样放行 ok:unknown）；
        // 这里仍 fail-closed，杜绝任何类型靠兜底被当成合法载荷。
        _ => false,
    }
}

// --------------------------------------------------------------- public wire

/// 与 `Codec.decode(text)` 同判据。`textLimit` 传 TEXT_UDP_LIMIT 或 TEXT_TCP_LIMIT。
pub fn decode_verdict(text: &str, text_limit: usize) -> String {
    if text.len() > text_limit { return "reject:oversize".to_string(); }
    let raw: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => return "reject:bad-json".to_string(),
    };
    let o = match raw.as_object() { Some(o) => o, None => return "reject:not-object".to_string() };
    let v = match int_of(o.get("v")) { Some(v) if v == VERSION => v, _ => return "reject:version".to_string() };
    let ty = match str_or_null(o.get("type"), LIMIT_TYPE) { Some(t) => t, None => return "reject:bad-type".to_string() };
    if str_or_null(o.get("id"), LIMIT_ID).is_none() { return "reject:bad-id".to_string(); }
    if str_or_null(o.get("from"), LIMIT_FROM).is_none() { return "reject:bad-from".to_string(); }
    match int_of(o.get("ts")) { Some(ts) if ts > 0 => ts, _ => return "reject:bad-ts".to_string() };
    let payload = match o.get("payload") { Some(p) => p, None => return "reject:no-payload".to_string() };
    let known = KNOWN_TYPES.contains(&ty);
    if known && !validate_payload(ty, payload, text_limit) {
        return format!("reject:bad-payload:{}", ty);
    }
    let _ = v;
    if known { "ok:known".to_string() } else { "ok:unknown".to_string() }
}

/// 解码后重编码：信封字段顺序固定为 v/type/id/from/ts/payload，payload 保留原始键序。
/// 与 kotlinx.serialization 的 `encodeDefaults=false` + JsonElement 语义对齐。
pub fn reencode(text: &str) -> String {
    let raw: Value = match serde_json::from_str(text) { Ok(v) => v, Err(_) => return String::new() };
    let o = match raw.as_object() { Some(o) => o, None => return String::new() };
    let json_str = |v: &Value| serde_json::to_string(v).unwrap_or_default();
    let payload = o.get("payload").map(json_str).unwrap_or_else(|| "null".to_string());
    format!(
        "{{\"v\":{},\"type\":{},\"id\":{},\"from\":{},\"ts\":{},\"payload\":{}}}",
        o.get("v").map(json_str).unwrap_or_default(),
        o.get("type").map(json_str).unwrap_or_default(),
        o.get("id").map(json_str).unwrap_or_default(),
        o.get("from").map(json_str).unwrap_or_default(),
        o.get("ts").map(json_str).unwrap_or_default(),
        payload,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn golden_cases() -> Vec<serde_json::Value> {
        let path = format!("{}/cases/golden.jsonl", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(&path).unwrap()
            .lines().filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    #[test]
    fn all_46_golden_vectors_are_loaded() {
        assert_eq!(golden_cases().len(), 46);
    }

    #[test]
    fn every_golden_vector_decodes_as_expected() {
        let mut checked = 0;
        for c in golden_cases() {
            let json = c["json"].as_str().unwrap();
            let expected = if c["decodes"].as_bool().unwrap() {
                if c["known"].as_bool().unwrap() { "ok:known" } else { "ok:unknown" }
            } else {
                c["reason"].as_str().unwrap()
            };
            // 向量里的 reason 是裸字符串（如 "version"），decode_verdict 用 "reject:" 前缀。
            // 两条 *-old-node 记录的是"老节点视角"（解码通过、known=false）；本端实现
            // agent-* 后按 GoldenVectorTest.oldNodeVerdictsAreRecordedButWeNowRefuseThoseShapes
            // 必须拒收，所以当前期望是 bad-payload:<type>，不能照抄数据文件的老节点结论。
            let name = c["name"].as_str().unwrap();
            let want = if name.ends_with("-old-node") {
                let ty = serde_json::from_str::<Value>(json).unwrap()["type"].as_str().unwrap().to_string();
                format!("reject:bad-payload:{}", ty)
            } else if expected.starts_with("ok:") {
                expected.to_string()
            } else {
                format!("reject:{}", expected)
            };
            let got = decode_verdict(json, TEXT_UDP_LIMIT);
            assert_eq!(got, want, "vector {}", c["name"].as_str().unwrap());
            checked += 1;
        }
        assert_eq!(checked, 46);
    }

    #[test]
    fn decoded_golden_vectors_reencode_byte_identical() {
        let mut checked = 0;
        for c in golden_cases() {
            if !c["decodes"].as_bool().unwrap() { continue; }
            let json = c["json"].as_str().unwrap();
            assert_eq!(reencode(json), json, "vector {}", c["name"].as_str().unwrap());
            checked += 1;
        }
        assert_eq!(checked, 31, "31 vectors decode successfully");
    }

    fn kotlin_protocol_src(file: &str) -> String {
        let path = format!(
            "{}/../../core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/{}",
            env!("CARGO_MANIFEST_DIR"), file
        );
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {}", path, e))
    }

    /// 取值域单一源守卫：Rust 的 AgentAckKinds 必须与 Kotlin 定义逐项相等。
    /// 漏 `allow_session` / `revoke_session` 就是真机上"免审点了却一直 pending"的第 7 种静默丢失。
    #[test]
    fn ack_kind_domain_matches_kotlin_single_source() {
        let src = kotlin_protocol_src("MessageTypes.kt");
        let block = src.split("object AgentAckKinds").nth(1).expect("AgentAckKinds not found")
            .split("object ").next().unwrap();
        let mut kotlin: Vec<&str> = block.lines()
            .filter_map(|l| l.trim().strip_prefix("const val "))
            .filter_map(|l| l.split('=').nth(1))
            .filter_map(|l| l.trim().strip_prefix('"').and_then(|s| s.split('"').next()))
            .collect();
        kotlin.sort_unstable();
        let mut rust = AGENT_ACK_KINDS.to_vec();
        rust.sort_unstable();
        assert_eq!(rust, kotlin, "agent-ack.kind 取值域必须与 Kotlin 单一源逐项相等（漏值即红）");
        assert!(kotlin.contains(&"allow_session"));
        assert!(kotlin.contains(&"revoke_session"));
    }

    /// 从一个 Kotlin object 里取 `const val X = "..."` 的字面量，截至指定的 `val ...` 行。
    /// 与门禁里的剥注释对拍同口径：改一侧取值域不同步即红。
    fn kotlin_const_literals(src: &str, object_name: &str, until_val: &str) -> Vec<String> {
        let block = src.split(object_name).nth(1)
            .unwrap_or_else(|| panic!("Kotlin 找不到 {}", object_name))
            .split(until_val).next().unwrap_or("");
        block.lines()
            .filter_map(|l| l.trim().strip_prefix("const val "))
            .filter_map(|l| l.split('=').nth(1))
            .filter_map(|v| v.trim().strip_prefix('"').and_then(|s| s.split('"').next()))
            .map(|s| s.to_string())
            .collect()
    }

    /// agent P1 取值域单一源守卫：op / state / riskLevel 三个封闭域必须与 Kotlin 逐项相等。
    /// 漏一个在用值就是第 7 种静默丢失（键对、值不在白名单，整帧被对端退回）。
    #[test]
    fn agent_p1_domains_match_kotlin_single_source() {
        let words = kotlin_protocol_src("AgentStateWords.kt");
        let types = kotlin_protocol_src("MessageTypes.kt");
        let mut kt_queue = kotlin_const_literals(&words, "object AgentQueueOps", "val ALL");
        let mut kt_run = kotlin_const_literals(&words, "object AgentRunStates", "val TERMINAL");
        let mut kt_risk = kotlin_const_literals(&types, "object AgentRiskLevels", "val VALUES");
        kt_queue.sort();
        kt_run.sort();
        kt_risk.sort();
        let mut rust_queue = AGENT_QUEUE_OPS.to_vec();
        let mut rust_run = AGENT_RUN_STATES.to_vec();
        let mut rust_risk = AGENT_RISK_LEVELS.to_vec();
        rust_queue.sort();
        rust_run.sort();
        rust_risk.sort();
        assert_eq!(rust_queue, kt_queue, "agent-queue.op 必须与 Kotlin AgentQueueOps 逐项相等（改一边不同步即红）");
        assert_eq!(rust_run, kt_run, "agent-run.state 必须与 Kotlin AgentRunStates 逐项相等");
        assert_eq!(rust_risk, kt_risk, "agent-approval.riskLevel 必须与 Kotlin AgentRiskLevels 逐项相等");
    }

    fn agent_frame(ty: &str, payload: Value) -> String {
        json!({"v":1,"type":ty,"id":"33333333-3333-4333-8333-333333333333",
               "from":"11111111-1111-4111-8111-111111111111","ts":1700000000000i64,
               "payload":payload}).to_string()
    }

    /// fail-closed 回归钉子：合法帧收、域外值/空必填/负数整帧拒。
    /// 任一把对应 match arm 换回 `_ => true`，这里的 reject 断言立刻变红。
    #[test]
    fn agent_p1_validators_fail_closed() {
        let legal = [
            agent_frame("agent-queue", json!({"taskId":"t-1","op":"enqueue"})),
            agent_frame("agent-run", json!({"sessionId":"s-1","runId":"r-1","state":"succeeded"})),
            agent_frame("agent-approval", json!({"approvalId":"a-1","sessionId":"s-1","expiresAt":1})),
            agent_frame("agent-cancel", json!({"sessionId":"s-1"})),
        ];
        for frame in &legal {
            assert_eq!(decode_verdict(frame, TEXT_UDP_LIMIT), "ok:known", "{}", frame);
        }
        let bad = [
            ("agent-queue", agent_frame("agent-queue", json!({"taskId":"t-1","op":"restart"}))),
            ("agent-run", agent_frame("agent-run", json!({"sessionId":"s-1","runId":"r-1","state":"paused"}))),
            ("agent-approval", agent_frame("agent-approval", json!({"approvalId":"a-1","sessionId":"s-1","expiresAt":-1}))),
            ("agent-cancel", agent_frame("agent-cancel", json!({"sessionId":"","reason":"x"}))),
        ];
        for (ty, frame) in &bad {
            assert_eq!(decode_verdict(frame, TEXT_UDP_LIMIT), format!("reject:bad-payload:{}", ty), "{}", frame);
        }
    }

    /// 帧预算三处一致：Rust 常量 ↔ Kotlin Limits.kt 单一源。
    /// 800 / 4096 / 24 KiB 的任一侧漂移都会让"发得出去、收不下"复现。
    /// 第二个取值域守卫：invoke-result.status 与 Kotlin CodecInvoke 单一源逐项相等。
    #[test]
    fn invoke_result_domain_matches_kotlin_single_source() {
        let src = std::fs::read_to_string(format!(
            "{}/../../core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/CodecInvoke.kt",
            env!("CARGO_MANIFEST_DIR")
        )).unwrap();
        let block = src.split("object InvokeResultStates").nth(1).expect("InvokeResultStates not found")
            .split("val ALL").next().unwrap();
        let mut kotlin: Vec<&str> = block.lines()
            .filter_map(|l| l.trim().strip_prefix("const val "))
            .filter_map(|l| l.split('=').nth(1))
            .filter_map(|v| v.trim().strip_prefix('"').and_then(|s| s.split('"').next()))
            .collect();
        kotlin.sort_unstable();
        let mut rust = INVOKE_RESULT_STATES.to_vec();
        rust.sort_unstable();
        assert_eq!(rust, kotlin, "invoke-result.status 必须与 Kotlin 单一源逐项相等");
    }

    #[test]
    fn frame_budgets_match_kotlin_single_source() {
        let src = kotlin_protocol_src("Limits.kt");
        let find = |name: &str| -> i64 {
            src.lines().find_map(|l| {
                let l = l.trim();
                let rest = l.strip_prefix("const val ")?;
                let (n, value) = rest.split_once('=')?;
                if n.trim().split(':').next().unwrap_or("").trim() != name { return None; }
                let value = value.trim().trim_end_matches(';').trim();
                if value.contains('*') {
                    let parts: Vec<i64> = value.split('*').filter_map(|p| p.trim().parse().ok()).collect();
                    return Some(parts.iter().product());
                }
                value.parse().ok()
            }).unwrap_or_else(|| panic!("{} not found in Limits.kt", name))
        };
        assert_eq!(TEXT_UDP_LIMIT as i64, find("TEXT_UDP_LIMIT"));
        assert_eq!(TEXT_TCP_LIMIT as i64, find("TEXT_TCP_LIMIT"));
        assert_eq!(CARD_BYTES as i64, find("CARD_BYTES"));
        assert_eq!(LIMIT_STREAM_CHUNK_BODY as i64, find("STREAM_CHUNK_BODY"));
        assert_eq!(UDP_MAX_INBOUND as i64, 4096);
        assert_eq!(LIMIT_AGENT_CHANNEL_TAG as i64, find("AGENT_CHANNEL_TAG"));
    }

    /// Kotlin `const val` 整数求值：接受 `512L * 1024 * 1024` 这类 Long 字面量乘式。
    fn kotlin_limit_int(src: &str, name: &str) -> i64 {
        let expr = src.lines().find_map(|l| {
            let rest = l.trim().strip_prefix("const val ")?;
            let (n, value) = rest.split_once('=')?;
            if n.trim().split(':').next().unwrap_or("").trim() != name { return None; }
            Some(value.trim().trim_end_matches(';').trim().to_string())
        }).unwrap_or_else(|| panic!("{} not found in Limits.kt", name));
        let cleaned = expr.replace('L', "").replace(' ', "");
        cleaned.split('*').map(|p| p.parse::<i64>()
            .unwrap_or_else(|_| panic!("bad const {}: {}", name, expr))).product()
    }

    /// 附件限界单一源守卫：Rust 五个 LIMIT_* 必须与 Kotlin Limits.kt 逐项相等。
    /// 改一边不同步即红（LIMIT_AGENT_ARTIFACT_* 是 agent-artifact 帧的另一套界，不在此列）。
    #[test]
    fn agent_attachment_limits_match_kotlin_single_source() {
        let src = kotlin_protocol_src("Limits.kt");
        assert_eq!(LIMIT_AGENT_ATTACHMENT_ID as i64, kotlin_limit_int(&src, "AGENT_ATTACHMENT_ID"));
        assert_eq!(LIMIT_AGENT_MEDIA_TYPE as i64, kotlin_limit_int(&src, "AGENT_MEDIA_TYPE"));
        assert_eq!(LIMIT_AGENT_ATTACHMENT_NAME as i64, kotlin_limit_int(&src, "AGENT_ATTACHMENT_NAME"));
        assert_eq!(LIMIT_AGENT_ATTACHMENT_DIMENSION_MAX, kotlin_limit_int(&src, "AGENT_ATTACHMENT_DIMENSION_MAX"));
        assert_eq!(LIMIT_AGENT_ATTACHMENT_BYTES_MAX, kotlin_limit_int(&src, "AGENT_ATTACHMENT_BYTES_MAX"));
    }

    /// fail-closed：边界合法帧收；五个界各 +1（bytes 为 MAX+1）一律整帧拒。
    #[test]
    fn agent_attachment_limits_fail_closed() {
        let legal_att = json!({
            "attachmentId": "a".repeat(LIMIT_AGENT_ATTACHMENT_ID),
            "mediaType": "m".repeat(LIMIT_AGENT_MEDIA_TYPE),
            "width": LIMIT_AGENT_ATTACHMENT_DIMENSION_MAX,
            "height": LIMIT_AGENT_ATTACHMENT_DIMENSION_MAX,
            // Kotlin 用 `bytes > MAX` 判越界，所以 MAX 本身（512 MiB）是合法边界值。
            "bytes": LIMIT_AGENT_ATTACHMENT_BYTES_MAX,
            "name": "n".repeat(LIMIT_AGENT_ATTACHMENT_NAME),
        });
        let att_frame = |att: Value| -> String {
            agent_frame("agent-event", json!({
                "sessionId": "s-1", "cursor": 1, "eventType": "e", "attachment": att
            }))
        };
        assert_eq!(decode_verdict(&att_frame(legal_att), TEXT_UDP_LIMIT), "ok:known");

        let over = [
            ("attachmentId", json!({"attachmentId":"a".repeat(129),"mediaType":"m"})),
            ("mediaType", json!({"attachmentId":"a","mediaType":"m".repeat(65)})),
            ("name", json!({"attachmentId":"a","mediaType":"m","name":"n".repeat(129)})),
            ("width", json!({"attachmentId":"a","mediaType":"m","width":32769})),
            ("height", json!({"attachmentId":"a","mediaType":"m","height":32769})),
            ("bytes", json!({"attachmentId":"a","mediaType":"m","bytes":LIMIT_AGENT_ATTACHMENT_BYTES_MAX + 1})),
        ];
        for (label, att) in &over {
            let frame = att_frame(att.clone());
            assert_eq!(decode_verdict(&frame, TEXT_UDP_LIMIT), "reject:bad-payload:agent-event", "{}", label);
        }
    }

    fn group_text_wire(text: &str, topic: Option<&str>) -> String {
        let mut payload = json!({"kind":"group-text","text":text,"groupId":"grp-1","groupRev":1});
        if let Some(t) = topic { payload["topic"] = json!(t); }
        json!({"v":1,"type":"msg","id":"m-1","from":"node-1","ts":1,"payload":payload}).to_string()
    }

    #[test]
    fn tcp_large_group_text_is_not_rejected_by_udp_limit() {
        let big = "x".repeat(20 * 1024); // 20 KiB > 4096，< 32 KiB 群文本预算
        let wire = group_text_wire(&big, None);
        assert_eq!(decode_verdict(&wire, GROUP_TEXT_TCP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&wire, TEXT_UDP_LIMIT), "reject:oversize");
        // 超过群文本 TCP 预算仍必须拒收，不放宽帧预算。
        let oversized = group_text_wire(&"x".repeat(GROUP_TEXT_TCP_LIMIT + 1), None);
        assert_eq!(decode_verdict(&oversized, GROUP_TEXT_TCP_LIMIT), "reject:oversize");
    }

    #[test]
    fn topic_whitelist_matches_kotlin_and_validates_wire_value() {
        assert!(GROUP_TEXT_KEYS.contains(&"topic"));
        let wire = group_text_wire("hello", Some("bug"));
        assert_eq!(decode_verdict(&wire, TEXT_UDP_LIMIT), "ok:known");
        // 反向：wire 上带 # 前缀与空值必须拒收（与 Kotlin validateMsg 同判据）。
        assert_eq!(decode_verdict(&group_text_wire("hello", Some("#bug")), TEXT_UDP_LIMIT),
            "reject:bad-payload:msg");
        assert_eq!(decode_verdict(&group_text_wire("hello", Some("")), TEXT_UDP_LIMIT),
            "reject:bad-payload:msg");
        // Kotlin isBlank 拒纯空白（旧 Rust is_empty 放行，坏帧漏过）。
        assert_eq!(decode_verdict(&group_text_wire("hello", Some("   ")), TEXT_UDP_LIMIT),
            "reject:bad-payload:msg");
        // Kotlin JsonPrimitive.content 接受数字/布尔（旧 Rust 要求字符串，合法帧多拒）。
        let mut numeric = json!({"kind":"group-text","text":"hello","groupId":"grp-1","groupRev":1});
        numeric["topic"] = json!(42);
        let numeric_wire = json!({"v":1,"type":"msg","id":"m-1","from":"node-1","ts":1,"payload":numeric}).to_string();
        assert_eq!(decode_verdict(&numeric_wire, TEXT_UDP_LIMIT), "ok:known");
    }

    #[test]
    fn ack_recorded_cases_replay() {
        let path = format!("{}/cases/ack.jsonl", env!("CARGO_MANIFEST_DIR"));
        let mut total = 0;
        for line in std::fs::read_to_string(&path).unwrap().lines() {
            if line.trim().is_empty() { continue; }
            let c: Value = serde_json::from_str(line).unwrap();
            let args = c["args"].as_array().unwrap();
            let got = match c["fn"].as_str().unwrap() {
                "isKnownAckKind" => is_known_ack_kind(args.get(0).and_then(Value::as_str)),
                "validateAgentAck" => validate_agent_ack(args.get(0).and_then(Value::as_str), args.get(1).and_then(Value::as_str)),
                other => panic!("unknown fn {}", other),
            };
            assert_eq!(got, c["ok"].as_bool().unwrap(), "case {}", line);
            total += 1;
        }
        assert_eq!(total, 459);
    }

    /// profile 新增 LIMIT 常量单一源：与 Kotlin Limits.kt 逐项相等（改一边不同步即红）。
    #[test]
    fn profile_limits_match_kotlin_single_source() {
        let src = kotlin_protocol_src("Limits.kt");
        for (rs, kt) in [
            (LIMIT_COMPANY, "COMPANY"), (LIMIT_DEPT, "DEPT"), (LIMIT_TEAM, "TEAM"),
            (LIMIT_HOST, "HOST"), (LIMIT_VER, "VER"), (LIMIT_CAPS, "CAPS"),
            (LIMIT_CAP_ITEM, "CAP_ITEM"), (LIMIT_IP, "IP"),
            (LIMIT_AVATAR_HASH, "AVATAR_HASH"), (LIMIT_TLS_PIN, "TLS_PIN"),
        ] {
            assert_eq!(rs as i64, kotlin_limit_int(&src, kt), "Rust {} 与 Kotlin {} 漂移", rs, kt);
        }
    }

    /// profile 取值域 / agent-ack 键集单一源：与 Kotlin 顶层声明逐项相等。
    #[test]
    fn validator_top3_domains_match_kotlin_single_source() {
        let limits = kotlin_protocol_src("Limits.kt");
        let int_of = |name: &str| -> i64 {
            limits.lines().find_map(|l| {
                let rest = l.trim().strip_prefix("const val ")?;
                let (n, v) = rest.split_once('=')?;
                if n.trim().split(':').next().unwrap_or("").trim() != name { return None; }
                v.trim().parse().ok()
            }).unwrap_or_else(|| panic!("{} not found in Limits.kt", name))
        };
        assert_eq!(AVATAR_LEGACY_INITIAL_VALUE, int_of("AVATAR_LEGACY_INITIAL_VALUE"));
        assert_eq!(AVATAR_INITIAL_COLOR_MAX, int_of("AVATAR_INITIAL_COLOR_MAX"));

        let types = kotlin_protocol_src("MessageTypes.kt");
        let plat_block = types.split("object Platforms").nth(1).expect("Platforms not found")
            .split("val ALL").next().unwrap();
        let mut kt_platforms: Vec<&str> = plat_block.split('"').skip(1).step_by(2).collect();
        kt_platforms.sort_unstable();
        let mut rs_platforms = PROFILE_PLATFORMS.to_vec();
        rs_platforms.sort_unstable();
        assert_eq!(rs_platforms, kt_platforms, "profile.platform 取值域必须与 Kotlin Platforms 逐项相等");

        let agent = kotlin_protocol_src("CodecAgent.kt");
        let keys_line = agent.split("AGENT_ACK_EXPECTED_KEYS =").nth(1)
            .expect("AGENT_ACK_EXPECTED_KEYS not found").lines().next().unwrap();
        let mut kt_keys: Vec<&str> = keys_line.split('"').skip(1).step_by(2).collect();
        kt_keys.sort_unstable();
        let mut rs_keys = AGENT_ACK_EXPECTED_KEYS.to_vec();
        rs_keys.sort_unstable();
        assert_eq!(rs_keys, kt_keys, "agent-ack 键集必须与 Kotlin AGENT_ACK_EXPECTED_KEYS 逐项相等");
    }

    /// fail-closed：三类合法帧收；profile 坏值、agent-ack 键集外/类型错、
    /// stream-chunk 32 KiB+1 一律整帧拒；25–32 KiB 合法 chunk 不再被 CARD_BYTES 多拒。
    #[test]
    fn validator_top3_fail_closed() {
        let legal_profile = json!({
            "nodeId":"22222222-2222-4222-8222-222222222222","nick":"电脑","company":"","dept":"","team":"",
            "avatar":AVATAR_INITIAL_COLOR_MAX,"avatarHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "profileRev":3,"host":"host","platform":"linux","tcpPort":PORT_MAX,"ver":"0.61.1",
            "caps":["fd1","mrec1"],"luciolaPort":PORT_MIN,"screenPort":PORT_MAX,"addresses":["10.0.0.1"]
        });
        assert_eq!(decode_verdict(&agent_frame("profile", json!({"profile":legal_profile})), TEXT_UDP_LIMIT), "ok:known");
        for (label, bad) in [
            ("platform", json!({"nodeId":"n","nick":"n","company":"","dept":"","team":"","avatar":1,"profileRev":0,"host":"h","platform":"plan9","tcpPort":1,"ver":"v","caps":[]})),
            ("tcpPort", json!({"nodeId":"n","nick":"n","company":"","dept":"","team":"","avatar":1,"profileRev":0,"host":"h","platform":"linux","tcpPort":0,"ver":"v","caps":[]})),
            ("avatar", json!({"nodeId":"n","nick":"n","company":"","dept":"","team":"","avatar":210,"profileRev":0,"host":"h","platform":"linux","tcpPort":1,"ver":"v","caps":[]})),
            ("caps", json!({"nodeId":"n","nick":"n","company":"","dept":"","team":"","avatar":1,"profileRev":0,"host":"h","platform":"linux","tcpPort":1,"ver":"v","caps":vec!["x"; 17]})),
        ] {
            assert_eq!(decode_verdict(&agent_frame("profile", json!({"profile":bad})), TEXT_UDP_LIMIT),
                "reject:bad-payload:profile", "{}", label);
        }
        assert_eq!(decode_verdict(&agent_frame("agent-ack", json!({"ackOf":"a-1","kind":"approved","at":1,"decidedBy":"d"})), TEXT_UDP_LIMIT), "ok:known");
        for (label, bad) in [
            ("extra-key", json!({"ackOf":"a-1","kind":"approved","evil":1})),
            ("at-string", json!({"ackOf":"a-1","kind":"approved","at":"x"})),
            ("decidedBy-long", json!({"ackOf":"a-1","kind":"approved","decidedBy":"d".repeat(LIMIT_NICK + 1)})),
        ] {
            assert_eq!(decode_verdict(&agent_frame("agent-ack", bad), TEXT_UDP_LIMIT),
                "reject:bad-payload:agent-ack", "{}", label);
        }
        let chunk = |text: String| agent_frame("stream-chunk", json!({"questId":"q-1","seq":1,"text":text}));
        assert_eq!(decode_verdict(&chunk("x".repeat(25 * 1024)), 65536), "ok:known");
        assert_eq!(decode_verdict(&chunk("x".repeat(LIMIT_STREAM_CHUNK_BODY)), 65536), "ok:known");
        assert_eq!(decode_verdict(&chunk("x".repeat(LIMIT_STREAM_CHUNK_BODY + 1)), 65536),
            "reject:bad-payload:stream-chunk");
    }

    /// B 组收尾钉子：pk / topic / agent-channel 三条「Rust 反向多拒」的合法帧必须收；
    /// 每条判据的 ±1 坏帧仍整帧拒。三个反向注入（去 pk 分支 / topic 退回 is_empty /
    /// channel 去掉 tools）分别让对应合法断言变红。
    #[test]
    fn b_group_fail_closed() {
        let msg = |payload: Value| agent_frame("msg", payload);
        let chan = |payload: Value| agent_frame("agent-channel", payload);

        // msg-pk：6 键白名单无 text，合法 pk 帧不带 text 也必须过线。
        assert_eq!(decode_verdict(&msg(json!({"kind":"pk","game":"rps","value":"rock"})), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&msg(json!({"kind":"pk","game":"dice","value":6,
            "groupId":"grp-1","groupRev":0})), TEXT_UDP_LIMIT), "ok:known");
        // dice 的 value 允许字符串数字（Kotlin 的 toLongOrNull 回退），不是额外加严点。
        assert_eq!(decode_verdict(&msg(json!({"kind":"pk","game":"dice","value":"3"})), TEXT_UDP_LIMIT), "ok:known");
        for (label, bad) in [
            ("game", json!({"kind":"pk","game":"spade","value":"rock"})),
            ("rps-value", json!({"kind":"pk","game":"rps","value":"lizard"})),
            ("rps-value-type", json!({"kind":"pk","game":"rps","value":1})),
            ("dice-below", json!({"kind":"pk","game":"dice","value":0})),
            ("dice-above", json!({"kind":"pk","game":"dice","value":7})),
            ("extra-text", json!({"kind":"pk","game":"rps","value":"rock","text":"hello"})),
            ("groupId-only", json!({"kind":"pk","game":"rps","value":"rock","groupId":"grp-1"})),
            ("groupRev-negative", json!({"kind":"pk","game":"rps","value":"rock","groupId":"grp-1","groupRev":-1})),
        ] {
            assert_eq!(decode_verdict(&msg(bad), TEXT_UDP_LIMIT), "reject:bad-payload:msg", "{}", label);
        }

        // msg-topic：JsonPrimitive.content + isBlank + 禁 # + ≤32；数字/布尔/null 按 Kotlin 权威同判。
        let topic = |v: Value| msg(json!({"kind":"group-text","text":"hello","groupId":"grp-1","groupRev":1,"topic":v}));
        assert_eq!(decode_verdict(&topic(json!("release")), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&topic(json!("t".repeat(LIMIT_AGENT_CHANNEL_TAG))), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&topic(json!(42)), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&topic(json!(true)), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&topic(json!(null)), TEXT_UDP_LIMIT), "ok:known");
        for (label, bad) in [
            ("blank-spaces", json!("   ")),
            ("blank-tab", json!("\t")),
            ("empty", json!("")),
            ("hash", json!("#release")),
            ("over-32", json!("t".repeat(LIMIT_AGENT_CHANNEL_TAG + 1))),
        ] {
            assert_eq!(decode_verdict(&topic(bad), TEXT_UDP_LIMIT), "reject:bad-payload:msg", "{}", label);
        }

        // agent-channel：15 键白名单含 tools；解码路径不查 tools 形状（别额外加严）。
        let ch_assign = |tools: Value| chan(json!({"channelId":"ch-1","op":"assign","fromAgent":"agent:a",
            "toAgent":"agent:b","task":"do the job","tools":tools,"deadlineMs":60000}));
        assert_eq!(decode_verdict(&ch_assign(json!(["bash","read_file"])), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&ch_assign(json!(["BAD!"])), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&chan(json!({"channelId":"ch-2","op":"assign","fromAgent":"agent:a",
            "toAgent":"agent:b","task":"do the job","deadlineMs":60000})), TEXT_UDP_LIMIT), "ok:known");
        let mut evil = json!({"channelId":"ch-1","op":"assign","fromAgent":"agent:a","toAgent":"agent:b",
            "task":"do the job","tools":["bash"],"deadlineMs":60000}).as_object().unwrap().clone();
        evil.insert("evil".to_string(), json!("x"));
        assert_eq!(decode_verdict(&chan(Value::Object(evil)), TEXT_UDP_LIMIT), "reject:bad-payload:agent-channel");
    }

    /// A 组 fail-closed 钉子：显式拒绝档的类型，任何对象载荷都不得再 ok:known。
    /// 反向注入：把任一 arm 改回放行或删掉，这里（或源码守卫）立刻变红。
    #[test]
    fn failclosed_unsupported_types_reject_every_object() {
        for ty in FAILCLOSED_UNSUPPORTED_TYPES {
            for payload in [json!({}), json!({"anything": 1, "op": "need"})] {
                let frame = agent_frame(ty, payload);
                assert_eq!(decode_verdict(&frame, TEXT_UDP_LIMIT),
                    format!("reject:bad-payload:{}", ty), "{}", ty);
            }
        }
        // 镜像档（recovery-req）与 Kotlin 严格空对象一致：空对象收、多一键拒。
        assert_eq!(decode_verdict(&agent_frame("recovery-req", json!({})), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(decode_verdict(&agent_frame("recovery-req", json!({"x": 1})), TEXT_UDP_LIMIT),
            "reject:bad-payload:recovery-req");
    }

    const MIRROR_HASH64: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    /// 本轮从拒绝档改为逐字段镜像的两类：合法帧收、坏帧拒，且额外键按 Kotlin 口径不新增分歧。
    /// avatar data 上界取 Kotlin 同源数值，逐字边界钉在 64512 收 / 64513 拒。
    #[test]
    fn mirrored_types_accept_legit_and_reject_bad() {
        let qd = |payload: Value, limit: usize| decode_verdict(&agent_frame("quest-dispatch", payload), limit);
        assert_eq!(qd(json!({"clientToken":"c-1","prompt":"p"}), TEXT_UDP_LIMIT), "ok:known");
        for (label, bad) in [
            ("extra-key", json!({"clientToken":"c-1","prompt":"p","evil":1})),
            ("missing-prompt", json!({"clientToken":"c-1"})),
            ("empty-token", json!({"clientToken":"","prompt":"p"})),
            ("token-over-limit", json!({"clientToken":"t".repeat(LIMIT_ID + 1),"prompt":"p"})),
        ] {
            assert_eq!(qd(bad, TEXT_UDP_LIMIT), "reject:bad-payload:quest-dispatch", "{}", label);
        }

        let av = |payload: Value, limit: usize| decode_verdict(&agent_frame("avatar", payload), limit);
        for op in ["get", "data", "miss"] {
            let mut payload = json!({"op":op,"hash":MIRROR_HASH64});
            if op == "data" { payload["data"] = json!("AQID"); }
            assert_eq!(av(payload, TEXT_UDP_LIMIT), "ok:known", "op={}", op);
        }
        // Kotlin validateAvatar 不查额外键：多一个键仍收，不制造新分歧。
        assert_eq!(av(json!({"op":"get","hash":MIRROR_HASH64,"extra":1}), TEXT_UDP_LIMIT), "ok:known");
        for (label, bad) in [
            ("bad-op", json!({"op":"bogus","hash":MIRROR_HASH64})),
            ("op-number", json!({"op":1,"hash":MIRROR_HASH64})),
            ("hash-short", json!({"op":"get","hash":"aaaa"})),
            ("hash-uppercase", json!({"op":"get","hash":"A".repeat(64)})),
            ("hash-missing", json!({"op":"get"})),
            ("data-empty", json!({"op":"data","hash":MIRROR_HASH64,"data":""})),
            ("data-missing", json!({"op":"data","hash":MIRROR_HASH64})),
        ] {
            assert_eq!(av(bad, TEXT_UDP_LIMIT), "reject:bad-payload:avatar", "{}", label);
        }
        // 上界两侧；用大 limit 让帧不先被 framing 层 oversize 拦下。
        assert_eq!(av(json!({"op":"data","hash":MIRROR_HASH64,"data":"x".repeat(LIMIT_AVATAR_DATA_B64)}), 80 * 1024), "ok:known");
        assert_eq!(av(json!({"op":"data","hash":MIRROR_HASH64,"data":"x".repeat(LIMIT_AVATAR_DATA_B64 + 1)}), 80 * 1024),
            "reject:bad-payload:avatar");
    }

    /// 新增镜像的单一源守卫：Rust 键集/常量必须与 Kotlin 定义逐项相等，改一边不跟即红。
    #[test]
    fn mirrored_types_match_kotlin_single_source() {
        let rs_src = std::fs::read_to_string(format!("{}/src/lib.rs", env!("CARGO_MANIFEST_DIR"))).unwrap();
        // quest-dispatch 键集：Rust 生产 arm vs Kotlin CodecQuest.QUEST_DISPATCH_EXPECTED_KEYS。
        let rs_qd_line = rs_src.lines().find(|l| l.contains("has_only_keys(o, &[") && l.contains("clientToken"))
            .expect("quest-dispatch 键集 arm not found");
        let rs_qd = rs_qd_line.split("&[").nth(1).unwrap().split(']').next().unwrap();
        let mut rs_keys: Vec<&str> = rs_qd.split(',')
            .filter_map(|s| s.trim().strip_prefix('"').and_then(|x| x.split('"').next())).collect();
        rs_keys.sort_unstable();
        let qd_src = kotlin_protocol_src("CodecQuest.kt");
        let kt_qd_line = qd_src.lines().find(|l| l.contains("QUEST_DISPATCH_EXPECTED_KEYS = setOf"))
            .expect("Kotlin QUEST_DISPATCH_EXPECTED_KEYS not found");
        let kt_qd = kt_qd_line.split("setOf(").nth(1).unwrap().split(')').next().unwrap();
        let mut kt_keys: Vec<&str> = kt_qd.split(',')
            .filter_map(|s| s.trim().strip_prefix('"').and_then(|x| x.split('"').next())).collect();
        kt_keys.sort_unstable();
        assert_eq!(rs_keys, kt_keys, "quest-dispatch 键集必须与 Kotlin QUEST_DISPATCH_EXPECTED_KEYS 逐项相等");

        // avatar op 取值域：Rust AVATAR_OPS vs Kotlin AvatarOps 的 const val。
        let av_src = kotlin_protocol_src("AvatarPayload.kt");
        let av_block = av_src.split("object AvatarOps").nth(1).expect("AvatarOps not found")
            .split("\n}").next().unwrap();
        let mut kt_ops: Vec<&str> = av_block.lines()
            .filter_map(|l| l.trim().strip_prefix("const val "))
            .filter_map(|l| l.split('=').nth(1))
            .filter_map(|l| l.trim().strip_prefix('"').and_then(|s| s.split('"').next()))
            .collect();
        kt_ops.sort_unstable();
        let mut rs_ops = AVATAR_OPS.to_vec();
        rs_ops.sort_unstable();
        assert_eq!(rs_ops, kt_ops, "AVATAR_OPS 必须与 Kotlin AvatarOps 常量逐项相等");

        // avatar data 上限：Rust 常量 vs Kotlin Limits.MAX_FRAME_BYTES - AVATAR_ENVELOPE_HEADROOM。
        let limits_src = kotlin_protocol_src("Limits.kt");
        let read_int = |src: &str, name: &str| -> usize {
            let line = src.lines().find(|l| l.trim_start().starts_with(&format!("const val {}", name)))
                .unwrap_or_else(|| panic!("Kotlin {} not found", name));
            let expr = line.split('=').nth(1).unwrap().trim();
            expr.split('*').map(|p| p.trim().parse::<usize>().unwrap()).product()
        };
        let expected = read_int(&limits_src, "MAX_FRAME_BYTES") - read_int(&limits_src, "AVATAR_ENVELOPE_HEADROOM");
        assert_eq!(LIMIT_AVATAR_DATA_B64, expected, "LIMIT_AVATAR_DATA_B64 必须与 Kotlin Limits.AVATAR_DATA_B64 相等");
    }

    /// 本轮新增两类镜像的单一源守卫：键集 / 取值域 / 长度界必须与 Kotlin 定义逐项相等，
    /// 改一边不跟即红。剥注释只看活代码（Kotlin 行内 // 注释不参与）。
    #[test]
    fn scan_ranges_and_quest_notice_match_kotlin_single_source() {
        fn leading_int(s: &str) -> i64 {
            let s = s.trim();
            let end = s.char_indices()
                .find(|(_, c)| !c.is_ascii_digit() && *c != '-' && *c != '+')
                .map(|(i, _)| i).unwrap_or(s.len());
            s[..end].parse().unwrap_or_else(|_| panic!("Kotlin 整数解析失败: {}", s))
        }
        fn set_after(src: &str, marker: &str) -> Vec<String> {
            let at = src.find(marker).unwrap_or_else(|| panic!("Kotlin {} not found", marker));
            let inside = src[at..].split("setOf(").nth(1)
                .unwrap_or_else(|| panic!("setOf not found after {}", marker))
                .split(')').next().unwrap();
            let mut v: Vec<String> = inside.split(',')
                .filter_map(|s| s.trim().strip_prefix('"').and_then(|s| s.split('"').next()))
                .map(|s| s.to_string()).collect();
            v.sort(); v
        }
        fn int_const(src: &str, name: &str) -> i64 {
            let line = src.lines().find(|l| l.trim_start().starts_with(&format!("const val {}", name)))
                .unwrap_or_else(|| panic!("Kotlin const {} not found", name));
            leading_int(line.split('=').nth(1).unwrap())
        }
        fn isstr_limit(src: &str, field: &str) -> i64 {
            let line = src.lines().find(|l| l.contains(&format!("isStr(o[\"{}\"]", field)))
                .unwrap_or_else(|| panic!("Kotlin isStr {} not found", field));
            leading_int(line.split("], ").nth(1).unwrap())
        }
        fn optional_limit(src: &str, field: &str) -> String {
            let lines: Vec<&str> = src.lines().collect();
            let needle = format!("(o[\"{}\"] as? JsonPrimitive)", field);
            let i = lines.iter().position(|l| l.contains(&needle))
                .unwrap_or_else(|| panic!("Kotlin optional field {} not found", field));
            let next = lines.get(i + 1).unwrap();
            let after = next.split("length >").nth(1)
                .unwrap_or_else(|| panic!("Kotlin {} length bound not found", field))
                .trim();
            after.split(|c: char| c.is_whitespace() || c == ')' || c == '}')
                .next().unwrap().to_string()
        }

        let quest_src = kotlin_protocol_src("CodecQuest.kt");
        let scan_src = kotlin_protocol_src("CodecScanRanges.kt");
        let cidr_src = kotlin_protocol_src("CidrUtils.kt");
        let notice_src = kotlin_protocol_src("AssistantQuestNotice.kt");
        let limits_src = kotlin_protocol_src("Limits.kt");

        let mut rs_required = QUEST_NOTICE_REQUIRED_KEYS.to_vec(); rs_required.sort_unstable();
        let mut rs_optional = QUEST_NOTICE_OPTIONAL_KEYS.to_vec(); rs_optional.sort_unstable();
        assert_eq!(rs_required, set_after(&quest_src, "QUEST_NOTICE_REQUIRED_KEYS ="));
        assert_eq!(rs_optional, set_after(&quest_src, "QUEST_NOTICE_OPTIONAL_KEYS ="));

        let block = notice_src.split("enum class QuestStatus").nth(1).unwrap()
            .split('}').next().unwrap();
        let mut kt_status: Vec<String> = block.lines().filter_map(|l| {
            let name = l.split('/').next().unwrap().trim().trim_end_matches(',').trim();
            if !name.is_empty() && name.chars().all(|c| c.is_ascii_uppercase() || c == '_') {
                Some(name.to_string())
            } else { None }
        }).collect();
        kt_status.sort();
        let mut rs_status = QUEST_STATUSES.to_vec(); rs_status.sort_unstable();
        assert_eq!(rs_status, kt_status, "QUEST_STATUSES 必须与 QuestStatus 枚举逐项相等");
        let qa_line = notice_src.lines().find(|l| l.contains("QUESTION_MERGE_APPROVAL: String")).unwrap();
        assert_eq!(QUESTION_MERGE_APPROVAL, qa_line.split('=').nth(1).unwrap().trim().trim_matches('"'));

        assert_eq!(LIMIT_QUEST_TITLE as i64, isstr_limit(&quest_src, "title"));
        assert_eq!(LIMIT_QUEST_SUMMARY as i64, isstr_limit(&quest_src, "summary"));
        assert_eq!(optional_limit(&quest_src, "clientToken"), "Limits.ID");
        assert_eq!(LIMIT_QUESTION_TEXT as i64, optional_limit(&quest_src, "questionText").parse::<i64>().unwrap());
        assert_eq!(LIMIT_DIFF_STATS as i64, optional_limit(&quest_src, "diffStats").parse::<i64>().unwrap());
        assert_eq!(LIMIT_PATCH_SHA256 as i64, optional_limit(&quest_src, "patchSha256").parse::<i64>().unwrap());
        assert_eq!(LIMIT_ID as i64, int_const(&limits_src, "ID"));

        assert_eq!(SCAN_RANGES_PER_PACKET as i64, int_const(&limits_src, "SCAN_RANGES_PER_PACKET"));
        let cidr_line = scan_src.lines().find(|l| l.contains("strOrNull(r[\"cidr\"]")).unwrap();
        assert_eq!(LIMIT_CIDR as i64, leading_int(cidr_line.split(", ").nth(1).unwrap()));
        let prefix_line = cidr_src.lines().find(|l| l.contains("prefix !in")).unwrap();
        let range = prefix_line.split("!in").nth(1).unwrap();
        assert_eq!(CIDR_PREFIX_MIN as i64, leading_int(range.split("..").next().unwrap()));
        assert_eq!(CIDR_PREFIX_MAX as i64, leading_int(range.split("..").nth(1).unwrap()));

        // 空白口径钉子：这组值来自真跑 Kotlin `Char.isWhitespace()` 的读数（见证据文档），
        // 不是从仓库源文件对拍得来——stdlib 行为不在本仓。误用 Rust 标准库会翻转判定。
        kotlin_whitespace_matches_oracle();
    }

    /// Kotlin 2.x JVM `Char.isWhitespace()` 的实测集合。NBSP/U+2007/U+202F 算空白、
    /// NEL 不算、U+001C..U+001F 算——与 Java 和 Rust 标准库都不同。
    fn kotlin_whitespace_matches_oracle() {
        let yes = [0x09u32, 0x0A, 0x0B, 0x0C, 0x0D, 0x1C, 0x1D, 0x1E, 0x1F, 0x20,
            0xA0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
            0x2007, 0x2008, 0x2009, 0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000];
        let no = [0x00u32, 0x08, 0x21, 0x7F, 0x85, 0x200B, 0x202A, 0xFFFD];
        for cp in yes {
            assert!(kotlin_is_whitespace(char::from_u32(cp).unwrap()),
                "U+{:04X} 应为 Kotlin 空白", cp);
        }
        for cp in no {
            assert!(!kotlin_is_whitespace(char::from_u32(cp).unwrap()),
                "U+{:04X} 不应为 Kotlin 空白", cp);
        }
    }

    /// 新增镜像档的行为钉子：合法帧收、坏帧拒；可选字段的 Kotlin 特殊口径
    /// （数字/布尔 content、空白跳过、rev 字符串形态）逐条钉住，防镜像被改成放行。
    #[test]
    fn scan_ranges_and_quest_notice_accept_legit_and_reject_bad() {
        let sr = |payload: Value| decode_verdict(&agent_frame("scan-ranges", payload), TEXT_UDP_LIMIT);
        assert_eq!(sr(json!({"ranges":[{"cidr":"10.0.0.0/8","addedAt":1}]})), "ok:known");
        assert_eq!(sr(json!({"ranges":[{"cidr":"192.168.1.55/24","addedAt":1}],"extra":1})), "ok:known");
        let too_many = json!({"ranges": Value::Array(
            (0..SCAN_RANGES_PER_PACKET + 1)
                .map(|_| json!({"cidr":"10.0.0.0/8","addedAt":1})).collect::<Vec<_>>(),
        )});
        for (label, bad) in [
            ("empty", json!({"ranges":[]})),
            ("not-array", json!({"ranges":{}})),
            ("prefix-low", json!({"ranges":[{"cidr":"10.0.0.0/7","addedAt":1}]})),
            ("prefix-high", json!({"ranges":[{"cidr":"10.0.0.0/31","addedAt":1}]})),
            ("octet-over", json!({"ranges":[{"cidr":"10.0.0.256/8","addedAt":1}]})),
            ("addedAt-zero", json!({"ranges":[{"cidr":"10.0.0.0/8","addedAt":0}]})),
            ("addedAt-string", json!({"ranges":[{"cidr":"10.0.0.0/8","addedAt":"1"}]})),
            ("cidr-number", json!({"ranges":[{"cidr":10,"addedAt":1}]})),
            ("element-not-object", json!({"ranges":["10.0.0.0/8"]})),
            ("too-many", too_many),
        ] {
            assert_eq!(sr(bad), "reject:bad-payload:scan-ranges", "scan-ranges {}", label);
        }

        let qn = |payload: Value| decode_verdict(&agent_frame("quest-notice", payload), TEXT_UDP_LIMIT);
        let base = || json!({"questId":"q-1","title":"t","status":"RUNNING","summary":"s","convId":"c-1","rev":0});
        assert_eq!(qn(base()), "ok:known");
        let mut full = base();
        full["clientToken"] = json!("c");
        full["questionText"] = json!("q");
        full["questionKind"] = json!(QUESTION_MERGE_APPROVAL);
        full["diffStats"] = json!("d");
        full["patchSha256"] = json!("p");
        assert_eq!(qn(full), "ok:known");
        // Kotlin 的三个「可选字段跳过」口径：数字 content / 空白串 / rev 字符串形态。
        let mut numeric_opt = base();
        numeric_opt["clientToken"] = json!(123);
        assert_eq!(qn(numeric_opt), "ok:known");
        let mut blank_kind = base();
        blank_kind["questionKind"] = json!("  ");
        assert_eq!(qn(blank_kind), "ok:known");
        let mut str_rev = base();
        str_rev["rev"] = json!("0");
        assert_eq!(qn(str_rev), "ok:known");
        for (label, bad) in [
            ("missing-rev", json!({"questId":"q-1","title":"t","status":"RUNNING","summary":"s","convId":"c-1"})),
            ("bad-status", { let mut p = base(); p["status"] = json!("running"); p }),
            ("negative-rev", { let mut p = base(); p["rev"] = json!(-1); p }),
            ("rev-bool", { let mut p = base(); p["rev"] = json!(true); p }),
            ("extra-key", { let mut p = base(); p["evil"] = json!(1); p }),
            ("bad-kind", { let mut p = base(); p["questionKind"] = json!("bogus"); p }),
            ("empty-title", { let mut p = base(); p["title"] = json!(""); p }),
            ("title-over", { let mut p = base(); p["title"] = json!("x".repeat(LIMIT_QUEST_TITLE + 1)); p }),
        ] {
            assert_eq!(qn(bad), "reject:bad-payload:quest-notice", "quest-notice {}", label);
        }
    }

    /// 本轮两类新镜像档的行为钉子：invoke 两态互斥 / 租约正数 / 正文预算，
    /// invoke-result 的 ok⟺done 状态机 / 六态 / 卡双形态 / 正文预算，以及
    /// "ok 是非字符串 primitive 时按 content 判真假（number 1 ⇒ false）"的反直觉口径。
    /// 任一镜像 arm 被改成 `=> true` 这里立刻变红。
    #[test]
    fn invoke_accept_legit_and_reject_bad() {
        let base = json!({"invokeId":"i-1","agentId":"a-1","requestedBy":"r-1","deadlineMs":1000});
        let invoke = |mut payload: Value, limit: usize| {
            // 用 base 补齐必填字段，测试项只写差异键；对象的插入顺序不影响结论。
            if let (Some(b), Some(p)) = (base.as_object(), payload.as_object_mut()) {
                for (k, v) in b { p.entry(k.clone()).or_insert_with(|| v.clone()); }
            }
            decode_verdict(&agent_frame("agent-invoke", payload), limit)
        };
        // task / action 两条合法路径 + 可选 id 合法出现。
        assert_eq!(invoke(json!({"op":"task","prompt":"do it"}), TEXT_UDP_LIMIT), "ok:known");
        let action_legit = json!({"op":"action","actionId":"act-1","cardId":"card-1","decidedBy":"d-1","cardRev":0});
        assert_eq!(invoke(action_legit.clone(), TEXT_UDP_LIMIT), "ok:known");
        let mut with_optional = action_legit.clone();
        if let Some(p) = with_optional.as_object_mut() {
            p.insert("groupId".into(), json!("g-1"));
            p.insert("wsId".into(), json!("w-1"));
            p.insert("sessionId".into(), json!("s-1"));
            p.insert("convId".into(), json!("c-1"));
            p.insert("groupRev".into(), json!(1));
            p.insert("at".into(), json!(1));
        }
        assert_eq!(invoke(with_optional, TEXT_UDP_LIMIT), "ok:known");

        for (label, bad, limit) in [
            ("extra-key", json!({"op":"task","prompt":"p","evil":1}), TEXT_UDP_LIMIT),
            ("op-missing", json!({"prompt":"p"}), TEXT_UDP_LIMIT),
            ("op-number", json!({"op":1,"prompt":"p"}), TEXT_UDP_LIMIT),
            ("op-bogus", json!({"op":"need","prompt":"p"}), TEXT_UDP_LIMIT),
            ("invoke-id-empty", json!({"op":"task","prompt":"p","invokeId":""}), TEXT_UDP_LIMIT),
            ("deadline-zero", json!({"op":"task","prompt":"p","deadlineMs":0}), TEXT_UDP_LIMIT),
            ("deadline-negative", json!({"op":"task","prompt":"p","deadlineMs":-1}), TEXT_UDP_LIMIT),
            ("deadline-string", json!({"op":"task","prompt":"p","deadlineMs":"1000"}), TEXT_UDP_LIMIT),
            ("group-id-number", json!({"op":"task","prompt":"p","groupId":1}), TEXT_UDP_LIMIT),
            ("task-empty-prompt", json!({"op":"task","prompt":""}), TEXT_UDP_LIMIT),
            ("task-prompt-number", json!({"op":"task","prompt":1}), TEXT_UDP_LIMIT),
            ("task-with-action-id", json!({"op":"task","prompt":"p","actionId":"a"}), TEXT_UDP_LIMIT),
            ("task-with-card-id", json!({"op":"task","prompt":"p","cardId":"c"}), TEXT_UDP_LIMIT),
            ("task-with-decided-by", json!({"op":"task","prompt":"p","decidedBy":"d"}), TEXT_UDP_LIMIT),
            ("action-with-prompt", json!({"op":"action","prompt":"p","actionId":"a","cardId":"c","decidedBy":"d","cardRev":0}), TEXT_UDP_LIMIT),
            ("action-missing-card", json!({"op":"action","actionId":"a","decidedBy":"d","cardRev":0}), TEXT_UDP_LIMIT),
            ("action-card-rev-negative", json!({"op":"action","actionId":"a","cardId":"c","decidedBy":"d","cardRev":-1}), TEXT_UDP_LIMIT),
            ("task-prompt-over-budget", json!({"op":"task","prompt":"x".repeat(LIMIT_AGENT_PROMPT + 1)}), 80 * 1024),
        ] {
            assert_eq!(invoke(bad, limit), "reject:bad-payload:agent-invoke", "invoke {}", label);
        }
        // 正文预算上界：4096 字节收 / 4097 字节拒（utf8 字节，中文一个字 3 字节也按字节算）。
        assert_eq!(invoke(json!({"op":"task","prompt":"x".repeat(LIMIT_AGENT_PROMPT)}), 80 * 1024), "ok:known");

        let ir = |payload: Value, limit: usize| decode_verdict(&agent_frame("agent-invoke-result", payload), limit);
        assert_eq!(ir(json!({"invokeId":"i-1","ok":true,"status":"done"}), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(ir(json!({"invokeId":"i-1","ok":false,"status":"error","error":"boom"}), TEXT_UDP_LIMIT), "ok:known");
        assert_eq!(ir(json!({"invokeId":"i-1","ok":false,"status":"denied"}), TEXT_UDP_LIMIT), "ok:known");
        // 反直觉：Kotlin 的 ok 取非字符串 primitive 的 content，number 1 ⇒ false；
        // 配 status=error（ok 应为 false）自洽，因此是合法帧，不是 bad-payload。
        assert_eq!(ir(json!({"invokeId":"i-1","ok":1,"status":"error"}), TEXT_UDP_LIMIT), "ok:known");
        // at 在白名单里但不校验类型：字符串形态仍收，不制造新分歧。
        assert_eq!(ir(json!({"invokeId":"i-1","ok":true,"status":"done","at":"x"}), TEXT_UDP_LIMIT), "ok:known");

        for (label, bad) in [
            ("extra-key", json!({"invokeId":"i-1","ok":true,"status":"done","evil":1})),
            ("ok-string", json!({"invokeId":"i-1","ok":"true","status":"done"})),
            ("ok-missing", json!({"invokeId":"i-1","status":"done"})),
            ("status-bogus", json!({"invokeId":"i-1","ok":false,"status":"nope"})),
            ("ok-true-error", json!({"invokeId":"i-1","ok":true,"status":"error"})),
            ("ok-false-done", json!({"invokeId":"i-1","ok":false,"status":"done"})),
            ("card-on-denied", json!({"invokeId":"i-1","ok":false,"status":"denied","card":{}})),
            ("card-not-object", json!({"invokeId":"i-1","ok":true,"status":"done","card":"x"})),
            ("summary-number", json!({"invokeId":"i-1","ok":true,"status":"done","summary":1})),
            ("error-number", json!({"invokeId":"i-1","ok":false,"status":"error","error":1})),
            ("invoke-id-empty", json!({"invokeId":"","ok":true,"status":"done"})),
        ] {
            assert_eq!(ir(bad, TEXT_UDP_LIMIT), "reject:bad-payload:agent-invoke-result", "invoke-result {}", label);
        }
        // error+card 的双形态终局卡在 Kotlin 是合法帧（真机 A22 抓到的整帧拒收根因）。
        assert_eq!(ir(json!({"invokeId":"i-1","ok":false,"status":"error","card":{"x":1}}), TEXT_UDP_LIMIT), "ok:known");
        // 正文预算上界：summary 2000 收 / 2001 拒；error 200 收 / 201 拒（大 limit 避免 framing 抢先）。
        assert_eq!(ir(json!({"invokeId":"i-1","ok":true,"status":"done","summary":"x".repeat(LIMIT_AGENT_INVOKE_SUMMARY)}), 80 * 1024), "ok:known");
        assert_eq!(ir(json!({"invokeId":"i-1","ok":true,"status":"done","summary":"x".repeat(LIMIT_AGENT_INVOKE_SUMMARY + 1)}), 80 * 1024), "reject:bad-payload:agent-invoke-result");
        assert_eq!(ir(json!({"invokeId":"i-1","ok":false,"status":"error","error":"x".repeat(LIMIT_AGENT_NOTE)}), 80 * 1024), "ok:known");
        assert_eq!(ir(json!({"invokeId":"i-1","ok":false,"status":"error","error":"x".repeat(LIMIT_AGENT_NOTE + 1)}), 80 * 1024), "reject:bad-payload:agent-invoke-result");
    }

    /// 本轮三类新镜像档的行为钉子：合法帧收、坏帧拒，且 Kotlin 的几个反直觉口径
    /// （i32 batch / 元素额外键 / deny.reason 只查非空 / UUIDv4 nibble / reason 域不串用）
    /// 逐条钉死。任一镜像 arm 被改成 `=> true` 这里立刻变红。
    #[test]
    fn recovery_data_share_screen_accept_legit_and_reject_bad() {
        const UUID: &str = "33333333-3333-4333-8333-333333333333";

        // ---- recovery-data ----
        let rd = |payload: Value| decode_verdict(&agent_frame("recovery-data", payload), TEXT_UDP_LIMIT);
        // 128 条消息的帧 > UDP 4096 预算；用 TCP 上限测负载判据本身，避免先被 framing 层拦下。
        let rd_big = |payload: Value| decode_verdict(&agent_frame("recovery-data", payload), 64 * 1024);
        let rd_bad_reason = format!("reject:bad-payload:recovery-data");
        assert_eq!(rd(json!({"batch":0,"more":false,"messages":[]})), "ok:known");
        // Kotlin 元素只做形状校验：id 之外的额外键不算坏帧。
        assert_eq!(rd(json!({"batch":1,"more":true,"messages":[{"id":"m-1","extra":1}]})), "ok:known");
        let messages_128 = json!({"batch":0,"more":false,"messages":
            (0..RECOVERY_DATA_MAX_MESSAGES).map(|i| json!({"id":format!("m-{}", i)})).collect::<Vec<_>>()});
        assert_eq!(rd_big(messages_128), "ok:known");
        let mut messages_129 = json!({"batch":0,"more":false,"messages":[]});
        messages_129["messages"] = json!((0..RECOVERY_DATA_MAX_MESSAGES + 1)
            .map(|i| json!({"id":format!("m-{}", i)})).collect::<Vec<_>>());
        for (label, bad) in [
            ("extra-frame-key", json!({"batch":0,"more":false,"messages":[],"evil":1})),
            ("batch-negative", json!({"batch":-1,"more":false,"messages":[]})),
            ("batch-string", json!({"batch":"0","more":false,"messages":[]})),
            ("batch-i32-overflow", json!({"batch":2147483648i64,"more":false,"messages":[]})),
            ("batch-float", json!({"batch":1.0,"more":false,"messages":[]})),
            ("more-string", json!({"batch":0,"more":"false","messages":[]})),
            ("more-number", json!({"batch":0,"more":1,"messages":[]})),
            ("messages-object", json!({"batch":0,"more":false,"messages":{}})),
            ("element-not-object", json!({"batch":0,"more":false,"messages":["m"]})),
            ("id-missing", json!({"batch":0,"more":false,"messages":[{}]})),
            ("id-blank", json!({"batch":0,"more":false,"messages":[{"id":"\u{00a0}"}]})),
            ("id-number", json!({"batch":0,"more":false,"messages":[{"id":1}]})),
        ] {
            assert_eq!(rd(bad), rd_bad_reason, "recovery-data {}", label);
        }
        assert_eq!(rd_big(messages_129), rd_bad_reason, "recovery-data 129 条越界");

        // ---- share ----
        let sh = |payload: Value| decode_verdict(&agent_frame("share", payload), TEXT_UDP_LIMIT);
        let sh_bad = "reject:bad-payload:share";
        for (label, good) in [
            ("list", json!({"op":"list","reqId":"r-1","offset":0})),
            ("list-ok", json!({"op":"list-ok","reqId":"r-1","offset":0,"total":1,"snapshotId":"s-1","perm":"read"})),
            ("deny", json!({"op":"deny","reqId":"r-1","reason":"no-perm"})),
            ("get", json!({"op":"get","reqId":"r-1","paths":["/a"]})),
        ] {
            assert_eq!(sh(good), "ok:known", "share {}", label);
        }
        // Kotlin validateShare 不查额外键：多一个键仍收。
        assert_eq!(sh(json!({"op":"deny","reqId":"r-1","reason":"no","extra":1})), "ok:known");
        // deny.reason 只看 isNotEmpty，一个空格也是合法 reason（不是 isNotBlank）。
        assert_eq!(sh(json!({"op":"deny","reqId":"r-1","reason":" "})), "ok:known");
        for (label, bad) in [
            ("op-put", json!({"op":"put","reqId":"r-1"})),
            ("op-bogus", json!({"op":"bogus","reqId":"r-1"})),
            ("op-number", json!({"op":1,"reqId":"r-1"})),
            ("missing-reqId", json!({"op":"list","offset":0})),
            ("reqId-empty", json!({"op":"list","reqId":"","offset":0})),
            ("list-no-offset", json!({"op":"list","reqId":"r-1"})),
            ("list-offset-neg", json!({"op":"list","reqId":"r-1","offset":-1})),
            ("list-offset-string", json!({"op":"list","reqId":"r-1","offset":"0"})),
            ("list-snapshot-empty", json!({"op":"list","reqId":"r-1","offset":0,"snapshotId":""})),
            ("list-ok-bad-perm", json!({"op":"list-ok","reqId":"r-1","offset":0,"total":1,"snapshotId":"s","perm":"admin"})),
            ("list-ok-no-perm", json!({"op":"list-ok","reqId":"r-1","offset":0,"total":1,"snapshotId":"s"})),
            ("list-ok-no-snapshot", json!({"op":"list-ok","reqId":"r-1","offset":0,"total":1,"perm":"read"})),
            ("deny-empty-reason", json!({"op":"deny","reqId":"r-1","reason":""})),
            ("get-empty-paths", json!({"op":"get","reqId":"r-1","paths":[]})),
            ("get-paths-string", json!({"op":"get","reqId":"r-1","paths":"/a"})),
        ] {
            assert_eq!(sh(bad), sh_bad, "share {}", label);
        }

        // ---- screen ----
        let sc = |payload: Value| decode_verdict(&agent_frame("screen", payload), TEXT_UDP_LIMIT);
        let sc_bad = "reject:bad-payload:screen";
        let token32 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        for (label, good) in [
            ("request", json!({"op":"request","sessionId":UUID})),
            ("accept", json!({"op":"accept","sessionId":UUID,"token":token32})),
            ("reject", json!({"op":"reject","sessionId":UUID,"reason":"busy"})),
            ("end", json!({"op":"end","sessionId":UUID,"reason":"user"})),
        ] {
            assert_eq!(sc(good), "ok:known", "screen {}", label);
        }
        for (label, bad) in [
            ("op-put", json!({"op":"put","sessionId":UUID})),
            ("session-version-3", json!({"op":"request","sessionId":"33333333-3333-3333-8333-333333333333"})),
            ("session-variant-0", json!({"op":"request","sessionId":"33333333-3333-4333-0333-333333333333"})),
            ("session-uppercase", json!({"op":"request","sessionId":"33333333-3333-4333-8333-33333333333A"})),
            ("session-short", json!({"op":"request","sessionId":"33333333-3333-4333-8333-33333333333"})),
            ("accept-token-uppercase", json!({"op":"accept","sessionId":UUID,"token":"A".repeat(32)})),
            ("accept-token-short", json!({"op":"accept","sessionId":UUID,"token":"aaa"})),
            ("accept-extra-key", json!({"op":"accept","sessionId":UUID,"token":token32,"extra":1})),
            ("request-extra-key", json!({"op":"request","sessionId":UUID,"extra":1})),
            ("reject-reason-from-end", json!({"op":"reject","sessionId":UUID,"reason":"user"})),
            ("end-reason-from-reject", json!({"op":"end","sessionId":UUID,"reason":"busy"})),
            ("missing-session", json!({"op":"request"})),
        ] {
            assert_eq!(sc(bad), sc_bad, "screen {}", label);
        }
    }

    /// 本轮三类新镜像档的单一源守卫：键集 / 取值域 / 上限必须与 Kotlin 源文件逐项相等，
    /// 改一边不跟即红（含 ShareOps 定义了 put 但 validator 的 when 没处理的细节）。
    #[test]
    fn recovery_data_share_screen_match_kotlin_single_source() {
        fn set_after(src: &str, marker: &str) -> Vec<String> {
            let at = src.find(marker).unwrap_or_else(|| panic!("Kotlin {} not found", marker));
            let inside = src[at..].split("setOf(").nth(1)
                .unwrap_or_else(|| panic!("setOf not found after {}", marker))
                .split(')').next().unwrap();
            let mut v: Vec<String> = inside.split(',')
                .filter_map(|s| s.trim().strip_prefix('"').and_then(|s| s.split('"').next()))
                .map(|s| s.to_string()).collect();
            v.sort(); v
        }
        fn const_values(src: &str, object: &str) -> Vec<(String, String)> {
            let block = src.split(object).nth(1).unwrap_or_else(|| panic!("{} not found", object))
                .split("\n}").next().unwrap();
            block.lines().filter_map(|l| {
                let rest = l.trim().strip_prefix("const val ")?;
                let (name, value) = rest.split_once('=')?;
                let value = value.trim().strip_prefix('"')?.split('"').next()?.to_string();
                Some((name.trim().to_string(), value))
            }).collect()
        }
        fn sorted_values(pairs: Vec<(String, String)>) -> Vec<String> {
            let mut v: Vec<String> = pairs.into_iter().map(|(_, v)| v).collect();
            v.sort(); v
        }

        // recovery-data：精确三键 + 128 上限。
        let rec = kotlin_protocol_src("CodecRecovery.kt");
        let mut rs_keys = RECOVERY_DATA_KEYS.to_vec(); rs_keys.sort_unstable();
        assert_eq!(rs_keys, set_after(&rec, "RECOVERY_DATA_KEYS ="), "recovery-data 键集漂移");
        let max_line = rec.lines().find(|l| l.contains("RECOVERY_DATA_MAX_MESSAGES =")).unwrap();
        assert_eq!(RECOVERY_DATA_MAX_MESSAGES as i64,
            max_line.split('=').nth(1).unwrap().trim().parse::<i64>().unwrap());

        // share：validateShare 的 when 分支真正处理的 op（不是 ShareOps 全集）。
        let share = kotlin_protocol_src("CodecShare.kt");
        let payload = kotlin_protocol_src("SharePayload.kt");
        let when_block = share.split("when (op)").nth(1).expect("validateShare when not found")
            .split("else ->").next().unwrap();
        let share_ops_def = const_values(&payload, "object ShareOps");
        let handled: Vec<String> = share_ops_def.iter()
            .filter(|(name, _)| when_block.contains(&format!("ShareOps.{}", name)))
            .map(|(_, value)| value.clone()).collect();
        let mut rs_share = SHARE_OPS.to_vec(); rs_share.sort_unstable();
        let mut handled_sorted = handled.clone(); handled_sorted.sort_unstable();
        assert_eq!(rs_share, handled_sorted, "share op 必须与 Kotlin when 分支逐项相等");
        assert!(share_ops_def.iter().any(|(_, v)| v == "put"), "Kotlin ShareOps 应仍定义 put");
        assert!(!handled.iter().any(|v| v == "put"), "share validateShare 不应处理 put（else -> false）");
        let perm_line = share.lines().find(|l| l.contains("perm !=")).unwrap();
        let kt_perms: Vec<String> = perm_line.split('"').skip(1).step_by(2).map(|s| s.to_string()).collect();
        let mut rs_perms = SHARE_PERMS.to_vec(); rs_perms.sort_unstable();
        assert_eq!(rs_perms, sorted_values(kt_perms.into_iter().map(|v| (v.clone(), v)).collect()),
            "share.perm 取值域漂移");

        // screen：四 op + 两组 reason（REJECT / END 不串用）。
        let sp = kotlin_protocol_src("ScreenPayload.kt");
        let mut rs_screen = SCREEN_OPS.to_vec(); rs_screen.sort_unstable();
        assert_eq!(rs_screen, sorted_values(const_values(&sp, "object ScreenOps")), "screen op 漂移");
        let mut rs_rej = SCREEN_REJECT_REASONS.to_vec(); rs_rej.sort_unstable();
        assert_eq!(rs_rej, sorted_values(const_values(&sp, "object ScreenRejectReasons")), "screen reject reason 漂移");
        let mut rs_end = SCREEN_END_REASONS.to_vec(); rs_end.sort_unstable();
        assert_eq!(rs_end, sorted_values(const_values(&sp, "object ScreenEndReasons")), "screen end reason 漂移");
        // 两组 reason 不得串用（否则上一轮行为钉子的串用负例会失去单一源依据）。
        assert!(!SCREEN_REJECT_REASONS.contains(&"user"));
        assert!(!SCREEN_END_REASONS.contains(&"busy"));
    }

    /// 本轮两类新镜像档的单一源守卫：键集 / op 取值域 / agentId 长度必须与 Kotlin
    /// CodecInvoke.kt 与 Limits.kt 逐项相等，改一边不跟即红。status 六态由已有的
    /// invoke_result_domain_matches_kotlin_single_source 钉死，这里复用不重复定义。
    #[test]
    fn invoke_domains_match_kotlin_single_source() {
        fn set_after(src: &str, marker: &str) -> Vec<String> {
            let at = src.find(marker).unwrap_or_else(|| panic!("Kotlin {} not found", marker));
            let inside = src[at..].split("setOf(").nth(1)
                .unwrap_or_else(|| panic!("setOf not found after {}", marker))
                .split(')').next().unwrap();
            let mut v: Vec<String> = inside.split(',')
                .filter_map(|s| s.trim().strip_prefix('"').and_then(|s| s.split('"').next()))
                .map(|s| s.to_string()).collect();
            v.sort(); v
        }
        fn const_values(src: &str, object: &str) -> Vec<String> {
            // CodecInvoke 的对象嵌套在 CodecInvoke 内（缩进 4 空格），不能用 "\n}" 切，
            // 否则会吞进后面 InvokeResultStates 的六个值；按"首个只有 } 的行"收口。
            let after = src.split(object).nth(1).unwrap_or_else(|| panic!("{} not found", object));
            let block = after.split_inclusive('\n')
                .take_while(|l| l.trim() != "}")
                .collect::<String>();
            let mut v: Vec<String> = block.lines().filter_map(|l| {
                let rest = l.trim().strip_prefix("const val ")?;
                let value = rest.split_once('=')?.1.trim();
                value.strip_prefix('"')?.split('"').next().map(|s| s.to_string())
            }).collect();
            v.sort(); v
        }
        fn sorted(mut v: Vec<&str>) -> Vec<String> { v.sort_unstable(); v.into_iter().map(String::from).collect() }

        let src = kotlin_protocol_src("CodecInvoke.kt");
        assert_eq!(sorted(INVOKE_OPS.to_vec()), const_values(&src, "object InvokeOps"), "invoke op 漂移");
        assert_eq!(sorted(INVOKE_EXPECTED_KEYS.to_vec()), set_after(&src, "INVOKE_EXPECTED_KEYS ="),
            "invoke 键集必须与 Kotlin INVOKE_EXPECTED_KEYS 逐项相等");
        assert_eq!(sorted(INVOKE_RESULT_EXPECTED_KEYS.to_vec()), set_after(&src, "RESULT_EXPECTED_KEYS ="),
            "invoke-result 键集必须与 Kotlin RESULT_EXPECTED_KEYS 逐项相等");
        // status 六态来自另一条已有守卫；这里断言本 validator 复用的正是那份常量。
        assert_eq!(INVOKE_RESULT_STATES.len(), 6);
        assert!(INVOKE_RESULT_STATES.contains(&"done") && INVOKE_RESULT_STATES.contains(&"error"));

        // agentId 上限：Rust LIMIT_AGENT_ID ↔ Kotlin Limits.AGENT_ID，单列一笔不与 RUN_ID 混用。
        let limits = kotlin_protocol_src("Limits.kt");
        let line = limits.lines().find(|l| l.trim_start().starts_with("const val AGENT_ID"))
            .expect("Kotlin Limits.AGENT_ID not found");
        let kt = line.split('=').nth(1).unwrap().trim().trim_end_matches(';').trim().parse::<usize>().unwrap();
        assert_eq!(LIMIT_AGENT_ID, kt, "LIMIT_AGENT_ID 必须与 Kotlin Limits.AGENT_ID 相等");
    }

    /// 剥出 validate_payload 的 `match ty` 分支源码（去掉注释，只看活代码）。
    fn validate_payload_arms_source() -> String {
        let path = format!("{}/src/lib.rs", env!("CARGO_MANIFEST_DIR"));
        let src = std::fs::read_to_string(&path).unwrap();
        let start = src.find("fn validate_payload(").expect("validate_payload not found");
        let open = start + src[start..].find('{').expect("fn brace");
        let mut depth = 0i32;
        let mut close = open;
        for (i, ch) in src[open..].char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => { depth -= 1; if depth == 0 { close = open + i; break; } }
                _ => {}
            }
        }
        let body = &src[open..close];
        // 注释里正当提到函数名不得唤起判据；函数体字符串里没有 `//`。
        let stripped: String = body.lines()
            .map(|l| l.split("//").next().unwrap_or(""))
            .collect::<Vec<_>>().join("\n");
        let m = stripped.find("match ty").expect("match ty not found");
        let mo = m + stripped[m..].find('{').expect("match brace");
        let mut d = 0i32;
        let mut mc = mo;
        for (i, ch) in stripped[mo..].char_indices() {
            match ch {
                '{' => d += 1,
                '}' => { d -= 1; if d == 0 { mc = mo + i; break; } }
                _ => {}
            }
        }
        stripped[mo..mc].to_string()
    }

    /// 源码守卫：KNOWN_TYPES 每个类型在 validate_payload 的 match 里必须有显式 arm，
    /// 且显式拒绝档必须固定为 `false`，兜底必须 fail-closed。反向注入（删一个已知
    /// 类型 arm / 把拒绝改成放行 / 恢复 `_ => true`）必红。
    #[test]
    fn every_known_type_has_explicit_validate_payload_arm() {
        let arms = validate_payload_arms_source();
        for ty in KNOWN_TYPES {
            let needle = format!("\"{}\"", ty);
            assert!(arms.contains(needle.as_str()),
                "KNOWN_TYPES 的 {} 在 validate_payload 的 match 里没有显式 arm（落进兜底）", ty);
        }
        for ty in FAILCLOSED_UNSUPPORTED_TYPES {
            let arm = format!("\"{}\" => false", ty);
            assert!(arms.contains(arm.as_str()), "{} 不再是显式拒绝档", ty);
        }
        // 已镜像的九类必须有真正的 validator arm，不能被改成放行任意载荷。
        // 这与 `_ => true` 守卫互补：单类型 arm 写成 `=> true` 同样会让坏帧照收。
        for (ty, validator) in [
            ("quest-dispatch", "validate_quest_dispatch"),
            ("avatar", "validate_avatar"),
            ("scan-ranges", "validate_scan_ranges"),
            ("quest-notice", "validate_quest_notice"),
            ("recovery-data", "validate_recovery_data"),
            ("share", "validate_share"),
            ("screen", "validate_screen"),
            ("agent-invoke", "validate_invoke"),
            ("agent-invoke-result", "validate_invoke_result"),
        ] {
            assert!(arms.contains(&format!("\"{}\" => {}(", ty, validator)),
                "{} 的镜像 arm 缺失或被改成放行", ty);
            assert!(!arms.contains(&format!("\"{}\" => true", ty)),
                "{} 被改成放行任意载荷", ty);
        }
        assert!(!arms.contains("_ => true"),
            "validate_payload 仍有 `_ => true` 兜底：已知类型坏帧会被照收");
        assert!(arms.contains("_ => false"), "兜底必须 fail-closed");
    }

    /// 观测夹具：同一批帧在 Rust 侧的真实读数（Kotlin 侧由 ProtocolParityOracleTest
    /// 的同名观测测试真跑记录）。divergence=true 的行诚实标注两侧尚未镜像的分歧。
    #[test]
    fn failclosed_observation_fixture_matches_rust() {
        let path = format!("{}/cases/protocol-failclosed-unsupported.jsonl", env!("CARGO_MANIFEST_DIR"));
        let mut checked = 0;
        for line in std::fs::read_to_string(&path).unwrap().lines() {
            if line.trim().is_empty() { continue; }
            let c: Value = serde_json::from_str(line).unwrap();
            let got = decode_verdict(c["json"].as_str().unwrap(), TEXT_UDP_LIMIT);
            assert_eq!(got, c["rust"].as_str().unwrap(), "fixture {}", c["id"].as_str().unwrap());
            checked += 1;
        }
        assert_eq!(checked, 70, "观测夹具应有 70 条");
    }
}
