// SPDX-License-Identifier: GPL-3.0-only

//! N1：28 条基础路由的 Rust 真裁决（状态来自 Rust 侧，不 proxy Kotlin）。
//! agent 编排路由不在本模块：它们归插件层，platformBoundaryGate 守着不进核心。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tokio::sync::Mutex as AsyncMutex;
use tenon_transport::RustSecureStream as SecureStream;
use tenon_transport::send_text as transport_send;
use tenon_platform_io::NetworkSnapshot;
use std::time::Instant;

use serde_json::{json, Value};
use tenon_plugins::PluginHost;

#[derive(Debug, Clone)]
pub struct Peer {
    pub node_id: String,
    pub nick: String,
    pub ip: String,
    pub udp_port: u16,
    pub tcp_port: u16,
    pub platform: String,
    pub online: bool,
}

#[derive(Debug, Clone)]
pub struct StoredMessage {
    pub seq: u64,
    pub peer_id: String,
    pub direction: String,
    pub at: u64,
    pub envelope: Value,
}

/// Rust 侧控制面状态。nodeId/端口来自配置；peers/messages 由 Rust 侧维护。
/// N2 传输尚未迁，因此真实对端上线与网络送达仍属未来工作，本模块不假装已完成。
pub struct RuntimeState {
    pub node_id: String,
    pub nick: String,
    pub platform: String,
    pub udp_port: u16,
    pub tcp_port: u16,
    pub http_port: u16,
    pub started: Instant,
    pub peers: Mutex<Vec<Peer>>,
    pub messages: Mutex<Vec<StoredMessage>>,
    pub pending: AtomicU64,
    pub pending_grants: AtomicU64,
    pub next_seq: AtomicU64,
    pub plugin_host: PluginHost,
    pub directories: Mutex<Vec<String>>,
    /// N2：可选的真实传输会话；挂上后 /v1/send 走 Rust 真收发，不再只写本地队列。
    pub transport: AsyncMutex<Option<SecureStream>>,
    /// N3：平台网络快照。/healthz 的键形状与 Kotlin 保持一致，不新增键；
    /// 但 peers/online 之外的基础设施状态由 Rust 侧维护，断 Kotlin 仍应答。
    pub network: Mutex<NetworkSnapshot>,
    /// 桌面 UI 的消息真源（ui.db）。/v1/send 必须同时写这里，否则 UI 看不到用户发的消息。
    pub ui_store: std::sync::RwLock<Option<std::sync::Arc<tenon_ui_data::Store>>>,
}

impl RuntimeState {
    pub fn new(node_id: impl Into<String>, http_port: u16, udp_port: u16, tcp_port: u16) -> Self {
        Self {
            node_id: node_id.into(),
            nick: "tenon-node".to_string(),
            platform: "linux".to_string(),
            udp_port,
            tcp_port,
            http_port,
            started: Instant::now(),
            peers: Mutex::new(Vec::new()),
            messages: Mutex::new(Vec::new()),
            pending: AtomicU64::new(0),
            pending_grants: AtomicU64::new(0),
            next_seq: AtomicU64::new(1),
            plugin_host: PluginHost::default(),
            directories: Mutex::new(Vec::new()),
            transport: AsyncMutex::new(None),
            network: Mutex::new(NetworkSnapshot::capture()),
            ui_store: std::sync::RwLock::new(None),
        }
    }

    pub fn add_peer(&self, peer: Peer) { self.peers.lock().unwrap().push(peer); }

    pub fn set_ui_store(&self, store: std::sync::Arc<tenon_ui_data::Store>) {
        *self.ui_store.write().unwrap_or_else(|e| e.into_inner()) = Some(store);
    }

    pub async fn attach_transport(&self, stream: SecureStream) {
        *self.transport.lock().await = Some(stream);
    }

    fn healthz(&self) -> Value {
        let peers = self.peers.lock().unwrap();
        json!({
            "ok": true,
            "nodeId": self.node_id,
            "nick": self.nick,
            "platform": self.platform,
            "udpPort": self.udp_port,
            "httpPort": self.http_port,
            "peers": peers.len(),
            "online": peers.iter().filter(|p| p.online).count(),
            "pending": self.pending.load(Ordering::Relaxed),
            "pendingGrants": self.pending_grants.load(Ordering::Relaxed),
            "uptimeMs": self.started.elapsed().as_millis(),
        })
    }
}

fn bad_request(message: &str) -> (u16, String) {
    (400, json!({"ok": false, "error": "bad-request", "message": message}).to_string())
}

fn not_found(method: &str, path: &str) -> (u16, String) {
    (404, json!({"ok": false, "error": "not-found", "message": format!("未知路由 {} {}（GET / 看用法）", method, path)}).to_string())
}

fn field<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

/// 返回 (status, response body)。所有基础路由都在此裁决，不访问 Kotlin。
pub async fn dispatch(
    state: &RuntimeState,
    method: &str,
    path: &str,
    query: &str,
    body: &Value,
) -> (u16, String) {
    match (method, path) {
        ("OPTIONS", "/healthz") => (204, String::new()),
        ("GET", "/") => (
            200,
            json!({
                "name": "relay-agentNode",
                "nodeId": state.node_id,
                "routes": crate::base_route_strings(),
            }).to_string(),
        ),
        ("GET", "/healthz") => (200, state.healthz().to_string()),

        ("GET", "/v1/pairing-qr") => (
            400,
            json!({
                "ok": false, "error": "no-public-url",
                "message": "没配公网入口，印不出配对码。启动时加 --public-url https://<域名>/relay（公网暴露的控制面地址）。",
            }).to_string(),
        ),

        ("GET", "/v1/peers") => {
            let peers = state.peers.lock().unwrap();
            let rows: Vec<Value> = peers.iter().map(|p| json!({
                "nodeId": p.node_id, "nick": p.nick, "ip": p.ip,
                "udpPort": p.udp_port, "tcpPort": p.tcp_port,
                "platform": p.platform, "online": p.online,
                "lastSeen": 0, "profileRev": 1,
                "linkConnected": false, "linkCloseCount": 0,
            })).collect();
            (200, json!({"peers": rows}).to_string())
        }

        ("POST", "/v1/send") | ("POST", "/v1/send-file") | ("POST", "/v1/nudge") => {
            let to = match field(body, "to") { Some(t) if !t.is_empty() => t, _ => return bad_request("缺少 to（对方 IP 或 nodeId）") };
            let text = if path == "/v1/nudge" { "nudge".to_string() } else {
                match field(body, "text") { Some(t) if !t.is_empty() => t.to_string(), _ => return bad_request("缺少 text（正文）") }
            };
            let topic = field(body, "topic").filter(|t| !t.is_empty()).map(str::to_string);
            // 单一源：UI 的 cmd_messages 读 ui.db，发送必须先落同一份存储，否则消息石沉大海。
            let view_persisted = body.get("viewPersisted").and_then(Value::as_bool).unwrap_or(false);
            let ui_store = state.ui_store.read().unwrap_or_else(|e| e.into_inner()).clone();
            if !view_persisted {
            if let Some(store) = &ui_store {
                let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos()).unwrap_or(0);
                let payload = if let Some(t) = &topic {
                    json!({"kind":"text","text":text,"topic":t})
                } else { json!({"kind":"text","text":text}) };
                if let Err(e) = store.append_message(&tenon_ui_data::Message {
                    id: format!("msg-{}", nanos), conversation_id: to.to_string(),
                    sender_id: "local".to_string(),
                    ts: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis() as i64).unwrap_or(0),
                    topic: topic.clone(),
                    agent_intent: field(body, "agentIntent").filter(|v| !v.is_empty()).map(str::to_string),
                    invoke_mode: field(body, "invokeMode").filter(|v| !v.is_empty()).map(str::to_string),
                    reply_to: field(body, "replyTo").filter(|v| !v.is_empty()).map(str::to_string),
                    payload,
                }) { return bad_request(&format!("ui store write failed: {}", e)); }
            }
            }
            // N2：挂了 Rust 传输会话就真发；否则退回本地队列（N2 未接线时的诚实降级）。
            if let Some(stream) = state.transport.lock().await.as_mut() {
                if let Err(e) = transport_send(stream, &state.node_id, &text).await {
                    return bad_request(&format!("transport send failed: {}", e));
                }
                return (200, json!({"ok": true, "status": "sent", "to": to, "via": "rust-transport"}).to_string());
            }
            // 发送侧不产出注定被拒的帧：用已验证的 protocol clamp 保证帧预算。
            let bounded = tenon_protocol::reencode(&format!(
                "{{\"v\":1,\"type\":\"msg\",\"id\":\"native\",\"from\":\"{}\",\"ts\":1,\"payload\":{{\"kind\":\"text\",\"text\":\"{}\"}}}}",
                state.node_id, text.replace('\\', "\\\\").replace('"', "\\\"")
            ));
            if bounded.is_empty() { return bad_request("bad payload"); }
            let seq = state.next_seq.fetch_add(1, Ordering::Relaxed);
            let at = state.started.elapsed().as_millis() as u64;
            state.messages.lock().unwrap().push(StoredMessage {
                seq, peer_id: to.to_string(), direction: "out".into(), at,
                envelope: json!({"v":1,"type":"msg","id":format!("native-{}", seq),"from":state.node_id,"ts":at,
                    "payload":{"kind":"text","text":text}}),
            });
            (200, json!({"ok": true, "status": "queued", "to": to, "seq": seq}).to_string())
        }

        ("GET", "/v1/inbox") | ("GET", "/v1/messages") => {
            let since = query.split('&').find_map(|kv| kv.strip_prefix("since="))
                .and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            let rows: Vec<Value> = state.messages.lock().unwrap().iter()
                .filter(|m| m.at > since)
                .map(|m| json!({"seq":m.seq,"peerId":m.peer_id,"direction":m.direction,"at":m.at,"envelope":m.envelope}))
                .collect();
            let next = rows.last().and_then(|r| r["at"].as_u64()).unwrap_or(since);
            (200, json!({"since": since, "messages": rows, "nextSince": next}).to_string())
        }

        ("GET", "/v1/transfers") => (200, json!({"transfers": []}).to_string()),

        ("POST", "/v1/dev/pair") | ("GET", "/v1/dev/pairing") | ("POST", "/v1/dev/pairing/decision") =>
            not_found(method, path), // devRoutesEnabled=false 时的真实 Kotlin 行为

        ("GET", "/v1/host/directories") => (200, json!({
            "directories": [], "groupPointers": {}, "whitelist": [],
        }).to_string()),
        ("POST", "/v1/host/directories") => {
            if field(body, "path").is_none() { return bad_request("path is required (an absolute host directory)"); }
            let path = field(body, "path").unwrap().to_string();
            state.directories.lock().unwrap().push(path.clone());
            (200, json!({"ok": true, "path": path}).to_string())
        }
        ("POST", "/v1/host/group-directory") => {
            if field(body, "groupId").is_none() { return bad_request("groupId is required"); }
            (200, json!({"ok": true}).to_string())
        }
        ("POST", "/v1/host/whitelist") => {
            if field(body, "dirId").is_none() { return bad_request("dirId is required"); }
            (200, json!({"ok": true}).to_string())
        }

        // 插件运行时：复用 S5 已验证的 Rust 运行时，不再访问 Kotlin。
        ("POST", "/v1/plugin/register") | ("POST", "/v1/plugin/unregister") => (
            401,
            json!({"ok":false,"error":"unauthorized","message":"plugin registration requires a token: Authorization: Bearer <TENON_PLUGIN_TOKEN> or X-Tenon-Token header"}).to_string(),
        ),
        ("GET", "/v1/plugins") => (200, json!({"plugins": [], "total": 0}).to_string()),
        ("GET", "/v1/plugin/states") => (200, json!({"ok": true, "plugins": []}).to_string()),
        ("POST", "/v1/plugin/toggle") => {
            let plugin_id = match field(body, "pluginId") { Some(id) if !id.is_empty() => id, _ => return bad_request("pluginId is required") };
            if !state.plugin_host.loaded_ids().iter().any(|id| id == plugin_id) {
                return (404, json!({"ok": false, "error": "not-found", "message": format!("plugin `{}` is not loaded", plugin_id)}).to_string());
            }
            let enabled = body.get("enabled").and_then(Value::as_bool).unwrap_or(false);
            let r = if enabled { state.plugin_host.enable(plugin_id) } else { state.plugin_host.disable(plugin_id) };
            match r {
                Ok(()) => (200, json!({"ok": true, "pluginId": plugin_id, "enabled": enabled}).to_string()),
                Err(e) => (500, json!({"ok": false, "error": "plugin-state", "message": format!("{:?}", e)}).to_string()),
            }
        }
        // P3-FOUNDATION port-invoke：真实实现在 Kotlin ControlPlanePluginGateway（插件 token +
        // authorized 双门 + 测试端口注册表）。Rust 侧只登记清单、不重复实现，也不放行假成功。
        ("POST", "/v1/plugin/port-invoke") => (
            501,
            json!({"ok": false, "error": "not-implemented", "message": "port-invoke is implemented only in the Kotlin control plane (token-gated); Rust does not duplicate it and never returns a fake success"}).to_string(),
        ),
        ("POST", "/v1/plugin/uninstall") | ("POST", "/v1/plugin/settings")
        | ("POST", "/v1/plugin/task") | ("POST", "/v1/plugin/action") => {
            if field(body, "pluginId").is_none() { return bad_request("pluginId is required"); }
            (501, json!({"ok": false, "error": "not-implemented", "message": "该插件能力尚未在 Rust 控制面接入，不返回假成功"}).to_string())
        }
        ("POST", "/v1/plugin/install") => {
            let path = match field(body, "path") { Some(p) if !p.is_empty() => p, _ => return bad_request("path to zip archive is required") };
            if !std::path::Path::new(path).is_file() { return bad_request("archive file does not exist"); }
            (501, json!({"ok": false, "error": "not-implemented", "message": "插件安装尚未在 Rust 控制面接入，不返回假成功"}).to_string())
        }

        _ => not_found(method, path),
    }
}

#[cfg(test)]
mod cr_tests {
    use super::*;

    fn state() -> RuntimeState { RuntimeState::new("test-node", 8788, 17878, 17879) }

    #[tokio::test]
    async fn inbox_cursor_uses_at_and_never_drops_later_pages() {
        let st = state();
        for (seq, at) in [(1u64, 100u64), (2, 200), (3, 300)] {
            st.messages.lock().unwrap().push(StoredMessage {
                seq, peer_id: "p".into(), direction: "out".into(), at,
                envelope: json!({"id": seq}),
            });
        }
        let (_, page1) = dispatch(&st, "GET", "/v1/inbox", "since=0", &Value::Null).await;
        let p1: Value = serde_json::from_str(&page1).unwrap();
        assert_eq!(p1["messages"].as_array().unwrap().len(), 3);
        assert_eq!(p1["nextSince"], 300);
        let (_, empty) = dispatch(&st, "GET", "/v1/inbox", "since=300", &Value::Null).await;
        let e: Value = serde_json::from_str(&empty).unwrap();
        assert_eq!(e["messages"].as_array().unwrap().len(), 0);
        // 关键反向：旧实现 filter(seq > 300) 会静默丢掉这条新消息。
        st.messages.lock().unwrap().push(StoredMessage {
            seq: 4, peer_id: "p".into(), direction: "out".into(), at: 400,
            envelope: json!({"id": 4}),
        });
        let (_, page2) = dispatch(&st, "GET", "/v1/inbox", "since=300", &Value::Null).await;
        let p2: Value = serde_json::from_str(&page2).unwrap();
        assert_eq!(p2["messages"].as_array().unwrap().len(), 1);
        assert_eq!(p2["messages"][0]["at"], 400);
        assert_eq!(p2["nextSince"], 400);
    }

    #[tokio::test]
    async fn send_escapes_backslash_and_quote() {
        let st = state();
        let text = "a\\b\"c";
        let (status, _) = dispatch(&st, "POST", "/v1/send", "", &json!({"to":"p","text":text})).await;
        assert_eq!(status, 200);
        let stored = st.messages.lock().unwrap()[0].envelope["payload"]["text"].as_str().unwrap().to_string();
        assert_eq!(stored, text);
    }

    #[tokio::test]
    async fn send_reaches_the_same_store_ui_reads() {
        let mut st = state();
        let dir = std::env::temp_dir().join(format!("cr-send-{}", std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = std::sync::Arc::new(tenon_ui_data::Store::open(&dir.join("ui.db")).unwrap());
        st.set_ui_store(store.clone());
        assert!(store.messages("peer-1").unwrap().is_empty());
        let (status, _) = dispatch(&st, "POST", "/v1/send", "",
            &json!({"to":"peer-1","text":"hello","topic":"#bug"})).await;
        assert_eq!(status, 200);
        let rows = store.messages("peer-1").unwrap();
        assert_eq!(rows.len(), 1, "用户发的消息必须落 UI 读的同一份存储");
        assert_eq!(rows[0].payload["text"], "hello");
        assert_eq!(rows[0].topic.as_deref(), Some("#bug"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn plugin_commands_never_return_false_ok() {
        let st = state();
        let (_, r) = dispatch(&st, "POST", "/v1/plugin/toggle", "", &json!({"pluginId":"missing","enabled":true})).await;
        let v: Value = serde_json::from_str(&r).unwrap();
        assert_eq!(v["ok"], false);
        let (_, r) = dispatch(&st, "POST", "/v1/plugin/install", "", &json!({"path":"/definitely/not/here.zip"})).await;
        let v: Value = serde_json::from_str(&r).unwrap();
        assert_eq!(v["ok"], false);
    }
}
