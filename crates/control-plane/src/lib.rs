// SPDX-License-Identifier: GPL-3.0-only

//! S4：axum 控制面骨架。flavor 双轨 fail-closed 隔离 + 路由契约 + 100% fallback 到 Kotlin。
//!
//! 只迁**纯 HTTP 路由框架**：插件宿主/驱动调用相关路由留到 S5，这里不引入插件或
//! orchestration 概念（platformBoundaryGate 守着）。生产结果仍由 Kotlin 控制面给出。

/// Mobile Kotlin/Native C ABI出口：只暴露本文件里的纯规则，不含任何状态/IO。
/// 它与 `full` feature 下的权威实现编译的是同一份源码（同一函数体），
/// 不是另抄一份判据。
pub mod c_abi;

#[cfg(feature = "full")]
use std::sync::Arc;

#[cfg(feature = "full")]
use axum::body::Body;
#[cfg(feature = "full")]
use axum::extract::{Request, State};
#[cfg(feature = "full")]
use axum::http::{HeaderMap, HeaderValue, StatusCode};
#[cfg(feature = "full")]
use axum::response::{IntoResponse, Response};
#[cfg(feature = "full")]
use axum::Router;
#[cfg(feature = "full")]
use serde_json::Value;

#[cfg(feature = "full")]
pub mod native;

#[cfg(feature = "full")]
use native::RuntimeState;

/// 双轨运行形态。端口/mDNS/scheme/数据目录都从这一份派生，不在业务代码里硬编码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flavor {
    Release,
    Debug,
}

impl Flavor {
    pub fn id(self) -> &'static str {
        match self { Flavor::Release => "release", Flavor::Debug => "debug" }
    }

    pub fn from_id(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "release" => Some(Flavor::Release),
            "debug" => Some(Flavor::Debug),
            _ => None,
        }
    }

    pub fn control_plane_port(self) -> u16 {
        match self { Flavor::Release => 8788, Flavor::Debug => 18788 }
    }

    pub fn udp_port(self) -> u16 {
        match self { Flavor::Release => 17878, Flavor::Debug => 27878 }
    }

    pub fn tcp_port(self) -> u16 {
        match self { Flavor::Release => 17879, Flavor::Debug => 27879 }
    }

    pub fn mdns_service_type(self) -> &'static str {
        match self { Flavor::Release => "_relay._udp", Flavor::Debug => "_relay-debug._udp" }
    }

    pub fn scheme(self) -> &'static str {
        match self { Flavor::Release => "relay", Flavor::Debug => "relay-debug" }
    }

    pub fn data_dir_suffix(self) -> &'static str {
        match self { Flavor::Release => "", Flavor::Debug => " Debug" }
    }
}

/// fail-closed：只接受本轨自己的端口；串到另一轨（或任何别的端口）一律拒绝。
pub fn check_flavor_binding(flavor: Flavor, port: u16) -> Result<(), String> {
    let expected = flavor.control_plane_port();
    if port == expected {
        Ok(())
    } else {
        Err(format!(
            "flavor {} must bind {} only, got {} (cross-flavor binding refused)",
            flavor.id(), expected, port
        ))
    }
}

/// 入站请求声明的 flavor 必须与控制面自身 flavor 一致，否则拒（异轨消息入口直接丢弃）。
pub fn check_request_flavor(flavor: Flavor, declared: Option<&str>) -> Result<(), String> {
    match declared {
        None => Ok(()),
        Some(raw) => match Flavor::from_id(raw) {
            Some(f) if f == flavor => Ok(()),
            Some(f) => Err(format!(
                "cross-flavor request: control plane is {}, request declares {}",
                flavor.id(), f.id()
            )),
            None => Err(format!("unknown flavor declaration: {}", raw)),
        },
    }
}

/// 非插件路由（S4 范围）。插件 / webhook 路由等 S5，不在这里出现。
pub const ROUTES: &[(&str, &str)] = &[
    ("OPTIONS", "/healthz"),
    ("GET", "/"),
    ("GET", "/healthz"),
    ("GET", "/v1/pairing-qr"),
    ("GET", "/v1/peers"),
    ("POST", "/v1/send"),
    ("POST", "/v1/send-file"),
    ("GET", "/v1/transfers"),
    ("GET", "/v1/inbox"),
    ("GET", "/v1/messages"),
    ("POST", "/v1/nudge"),
    ("POST", "/v1/dev/pair"),
    ("GET", "/v1/dev/pairing"),
    ("POST", "/v1/dev/pairing/decision"),
    ("POST", "/v1/bot/session"),
    ("POST", "/v1/bot/event"),
    ("POST", "/v1/bot/approval"),
    ("POST", "/v1/bot/hook/session"),
    ("POST", "/v1/bot/hook/approval"),
    ("POST", "/v1/bot/hook/inject"),
    ("POST", "/v1/bot/hook/inject-feed"),
    ("POST", "/v1/bot/hook/card"),
    ("POST", "/v1/bot/hook/question"),
    ("POST", "/v1/bot/hook/dispatch"),
    ("GET", "/v1/bot/sessions"),
    ("POST", "/v1/bot/workspace"),
    ("GET", "/v1/bot/workspaces"),
    ("GET", "/v1/bot/session-pages"),
    ("POST", "/v1/bot/session-pages"),
    ("POST", "/v1/bot/session-pages/resolve"),
    ("GET", "/v1/bot/grants"),
    ("PUT", "/v1/bot/grants"),
    ("GET", "/v1/host/directories"),
    ("POST", "/v1/host/directories"),
    ("POST", "/v1/host/group-directory"),
    ("POST", "/v1/host/whitelist"),
    ("POST", "/v1/bot/channel"),
    // ---- S5：插件路由（S4 留位，现在接管；webhook 前缀路由仍留 Kotlin）----
    ("POST", "/v1/plugin/register"),
    ("POST", "/v1/plugin/unregister"),
    ("GET", "/v1/plugins"),
    ("POST", "/v1/plugin/toggle"),
    ("GET", "/v1/plugin/states"),
    ("POST", "/v1/plugin/install"),
    ("POST", "/v1/plugin/uninstall"),
    ("POST", "/v1/plugin/settings"),
    ("POST", "/v1/plugin/task"),
    ("POST", "/v1/plugin/action"),
    // P3-FOUNDATION（默认关的底座）：端口注册表 + 代理面在 Kotlin ControlPlanePluginGateway
    // 实现（带插件 token + 授权双门）；这里只登记路由让三处清单可发现，Rust 侧不重复实现、
    // native.rs 的 dispatch 对它也只回 not-implemented，绝不放行假成功。
    ("POST", "/v1/plugin/port-invoke"),
];

pub fn known_route(method: &str, path: &str) -> bool {
    ROUTES.iter().any(|(m, p)| *m == method && *p == path)
}

#[cfg(feature = "full")]
fn is_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "connection" | "keep-alive" | "proxy-authenticate" | "proxy-authorization"
            | "te" | "trailer" | "transfer-encoding" | "upgrade" | "content-length"
    )
}

#[cfg(feature = "full")]
pub struct ControlPlaneState {
    pub flavor: Flavor,
    pub backend: String,
    pub client: reqwest::Client,
    /// N1：Rust 侧真裁决状态；基础路由不再 proxy Kotlin。
    pub runtime: Arc<RuntimeState>,
}

#[cfg(feature = "full")]
impl ControlPlaneState {
    pub fn new(flavor: Flavor, backend: impl Into<String>) -> Self {
        Self {
            flavor,
            backend: backend.into(),
            client: reqwest::Client::new(),
            runtime: Arc::new(RuntimeState::new(
                "tenon-native-node",
                flavor.control_plane_port(),
                match flavor { Flavor::Debug => 27878, Flavor::Release => 17878 },
                match flavor { Flavor::Debug => 27879, Flavor::Release => 17879 },
            )),
        }
    }
}

/// N1 真裁决的 24 条基础路由（agent 编排归插件层，不在此）。
pub fn base_route_strings() -> Vec<String> {
    ROUTES.iter()
        .filter(|(_m, p)| !p.contains("/bot/"))
        .map(|(m, p)| format!("{} {}", m, p))
        .collect()
}

pub fn is_native_route(method: &str, path: &str) -> bool {
    ROUTES.iter().any(|(m, p)| *m == method && *p == path && !p.contains("/bot/"))
}


// ---- N4a：宿主安全前提的运行期探针（不属于 Kotlin 路由表，不进 parity 判据）----
static TAURI_PROBE: std::sync::OnceLock<std::sync::Mutex<Option<String>>> = std::sync::OnceLock::new();

fn probe_slot() -> &'static std::sync::Mutex<Option<String>> {
    TAURI_PROBE.get_or_init(|| std::sync::Mutex::new(None))
}

pub fn tauri_probe_value() -> Option<String> { probe_slot().lock().unwrap().clone() }

#[cfg(feature = "full")]
async fn dispatch(State(state): State<Arc<ControlPlaneState>>, req: Request) -> Response {
    let method = req.method().as_str().to_string();
    let path = req.uri().path().to_string();
    let query = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/").to_string();

    // 宿主运行期探针：前端 JS 把 typeof window.__TAURI__ POST 进来。
    if path == "/__shell/tauri-probe" && method == "POST" {
        let bytes = axum::body::to_bytes(req.into_body(), 1024).await.unwrap_or_default();
        *probe_slot().lock().unwrap() = Some(String::from_utf8_lossy(&bytes).to_string());
        return (StatusCode::OK, "").into_response();
    }
    if path == "/__shell/tauri-probe" && method == "GET" {
        let value = tauri_probe_value().unwrap_or_else(|| "not-yet".into());
        return (StatusCode::OK, value).into_response();
    }

    if !known_route(&method, &path) {
        return (StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({"error": "unknown route", "path": path}))).into_response();
    }

    let headers: Vec<(axum::http::HeaderName, HeaderValue)> = req.headers().iter()
        .filter(|(k, _)| !is_hop(k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let body = axum::body::to_bytes(req.into_body(), usize::MAX).await.unwrap_or_default();

    let declared = headers.iter().find(|(k, _)| k.as_str() == "x-tenon-flavor")
        .and_then(|(_, v)| v.to_str().ok());
    if let Err(msg) = check_request_flavor(state.flavor, declared) {
        return (StatusCode::FORBIDDEN,
            axum::Json(serde_json::json!({"error": msg}))).into_response();
    }

    // N1：基础路由由 Rust 真裁决（不访问 Kotlin）；agent 编排路由仍暂留 Kotlin（归插件层）。
    if is_native_route(&method, &path) {
        let parsed: Value = if body.is_empty() { Value::Null }
            else { serde_json::from_slice(&body).unwrap_or(Value::Null) };
        let (status, body) = native::dispatch(&state.runtime, &method, &path, &query, &parsed).await;
        let mut resp = Response::new(Body::from(body));
        *resp.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
        resp.headers_mut().insert("content-type", HeaderValue::from_static("application/json"));
        return resp;
    }

    let url = format!("{}{}", state.backend.trim_end_matches('/'), query);

    let mut outgoing = state.client.request(
        reqwest::Method::from_bytes(method.as_bytes()).unwrap_or(reqwest::Method::GET), &url);
    for (k, v) in headers { outgoing = outgoing.header(k, v); }
    if !body.is_empty() { outgoing = outgoing.body(body.to_vec()); }

    let resp = match outgoing.send().await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({"error": "kotlin backend unavailable", "detail": e.to_string()}))).into_response(),
    };
    let status = resp.status();
    let mut out_headers = HeaderMap::new();
    for (k, v) in resp.headers().iter() {
        if !is_hop(k.as_str()) { out_headers.insert(k.clone(), v.clone()); }
    }
    let bytes = resp.bytes().await.unwrap_or_default();
    let mut out = Response::new(Body::from(bytes));
    *out.status_mut() = status;
    *out.headers_mut() = out_headers;
    out
}

#[cfg(feature = "full")]
pub fn build_router(state: Arc<ControlPlaneState>) -> Router {
    Router::new().fallback(dispatch).with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kotlin_source(name: &str) -> String {
        let path = format!(
            "{}/../../agentNode/src/main/kotlin/com/kapp/tenon/agent/{}",
            env!("CARGO_MANIFEST_DIR"), name
        );
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {}", path, e))
    }

    fn core_source(relative: &str) -> String {
        let path = format!(
            "{}/../../core/src/commonMain/kotlin/com/kapp/tenon/core/{}",
            env!("CARGO_MANIFEST_DIR"), relative
        );
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {}", path, e))
    }

    fn kotlin_routes() -> Vec<(String, String)> {
        let src = kotlin_source("ControlPlane.kt");
        let mut rows = Vec::new();
        for line in src.lines() {
            let m = match line.find("method == \"").and_then(|i| {
                let start = i + "method == \"".len();
                line[start..].find('"').map(|e| line[start..start + e].to_string())
            }) { Some(m) => m, None => continue };
            // 一行可能是 (path == A || path == B) && method == M —— 全部抽出。
            let mut from = 0usize;
            while let Some(rel) = line[from..].find("path == \"") {
                let start = from + rel + "path == \"".len();
                if let Some(end) = line[start..].find('"') {
                    rows.push((m.clone(), line[start..start + end].to_string()));
                    from = start + end + 1;
                } else { break; }
            }
        }
        rows
    }

    #[test]
    fn flavor_ports_and_isolation_match_kotlin_single_source() {
        let src = core_source("protocol/AppFlavor.kt");
        for (name, rust_value, needle) in [
            ("DEFAULT_CONTROL_PLANE_PORT", Flavor::Release.control_plane_port(), "const val DEFAULT_CONTROL_PLANE_PORT: Int = 8788"),
            ("DEBUG_CONTROL_PLANE_PORT", Flavor::Debug.control_plane_port(), "const val DEBUG_CONTROL_PLANE_PORT: Int = 18788"),
            ("DEFAULT_DEBUG_UDP_PORT", Flavor::Debug.udp_port(), "const val DEFAULT_DEBUG_UDP_PORT: Int = 27878"),
            ("DEFAULT_DEBUG_TCP_PORT", Flavor::Debug.tcp_port(), "const val DEFAULT_DEBUG_TCP_PORT: Int = 27879"),
        ] {
            assert!(src.contains(needle), "{} drifted from Kotlin: {}", name, rust_value);
        }
        assert!(src.contains("\"_relay._udp\"") && src.contains("\"_relay-debug._udp\""));
        assert!(src.contains("\"relay-debug\"") && src.contains("\" Debug\""));
    }

    #[test]
    fn cross_flavor_binding_and_request_are_refused() {
        assert!(check_flavor_binding(Flavor::Release, 8788).is_ok());
        assert!(check_flavor_binding(Flavor::Debug, 18788).is_ok());
        // 反向验证：串台端口必须拒。
        assert!(check_flavor_binding(Flavor::Release, 18788).is_err());
        assert!(check_flavor_binding(Flavor::Debug, 8788).is_err());
        assert!(check_flavor_binding(Flavor::Release, 12345).is_err());
        assert!(check_request_flavor(Flavor::Release, Some("debug")).is_err());
        assert!(check_request_flavor(Flavor::Debug, Some("release")).is_err());
        assert!(check_request_flavor(Flavor::Release, Some("release")).is_ok());
        assert!(check_request_flavor(Flavor::Release, None).is_ok());
    }

    #[test]
    fn non_plugin_route_table_matches_kotlin_and_excludes_plugin_routes() {
        let kotlin = kotlin_routes();
        // S5：显式 plugin 路由已接管；webhook 是 startsWith 前缀路由，仍留 Kotlin。
        let mut expected: Vec<(&str, &str)> = kotlin.iter()
            .filter(|(_m, p)| !p.contains("webhook"))
            .map(|(m, p)| (m.as_str(), p.as_str())).collect();
        expected.sort_unstable();
        let mut rust = ROUTES.to_vec();
        rust.sort_unstable();
        assert_eq!(rust, expected, "S4 非插件路由表必须与 Kotlin 逐项相等");
        assert!(kotlin.iter().any(|(m, p)| p.contains("plugin") && m == "POST"),
            "Kotlin 侧插件路由仍存在（与 Rust 表对拍）");
        assert!(ROUTES.iter().any(|(_m, p)| *p == "/v1/plugins"),
            "S5 必须接管 /v1/plugins 路由");
        assert!(ROUTES.iter().all(|(_m, p)| !p.contains("webhook")),
            "webhook 前缀路由仍留 Kotlin");
    }
}
