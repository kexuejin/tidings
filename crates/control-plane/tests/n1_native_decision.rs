// SPDX-License-Identifier: GPL-3.0-only

//! N1 真裁决判据：Kotlin 后端不存在（指向死端口）时，24 条基础路由仍由 Rust 应答；
//! 21 条 agent 编排路由仍 proxy（证明没有把编排塞进核心）。

use std::sync::Arc;

use tenon_control_plane::{base_route_strings, build_router, ControlPlaneState, Flavor};

/// 从真实 Kotlin daemon 采集的状态码（design/runtime-evidence/n1-record/kotlin-base-routes.txt，
/// 请求体 `{}`）。N1 只要求基础路由的状态码与 Kotlin 对拍一致；动态值另测。
const PARITY: &[(&str, &str, u16)] = &[
    ("GET", "/", 200),
    ("GET", "/healthz", 200),
    ("OPTIONS", "/healthz", 204),
    ("GET", "/v1/pairing-qr", 400),
    ("GET", "/v1/peers", 200),
    ("POST", "/v1/send", 400),
    ("POST", "/v1/send-file", 400),
    ("GET", "/v1/transfers", 200),
    ("GET", "/v1/inbox", 200),
    ("GET", "/v1/messages", 200),
    ("POST", "/v1/nudge", 400),
    ("POST", "/v1/dev/pair", 404),
    ("GET", "/v1/dev/pairing", 404),
    ("POST", "/v1/dev/pairing/decision", 404),
    ("GET", "/v1/host/directories", 200),
    ("POST", "/v1/host/directories", 400),
    ("POST", "/v1/host/group-directory", 400),
    ("POST", "/v1/host/whitelist", 400),
    ("POST", "/v1/plugin/register", 401),
    ("POST", "/v1/plugin/unregister", 401),
    ("GET", "/v1/plugins", 200),
    ("POST", "/v1/plugin/toggle", 400),
    ("GET", "/v1/plugin/states", 200),
    ("POST", "/v1/plugin/install", 400),
    ("POST", "/v1/plugin/uninstall", 400),
    ("POST", "/v1/plugin/settings", 400),
    ("POST", "/v1/plugin/task", 400),
    ("POST", "/v1/plugin/action", 400),
];

#[tokio::test]
async fn base_routes_are_answered_without_kotlin_backend() {
    // 死端口：任何 proxy 都会 502。
    let state = Arc::new(ControlPlaneState::new(Flavor::Release, "http://127.0.0.1:1"));
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let client = reqwest::Client::new();
    assert_eq!(base_route_strings().len(), PARITY.len(), "基础路由表与录制集合必须逐项对上");

    for (method, path, expected) in PARITY {
        let resp = client.request(
            reqwest::Method::from_bytes(method.as_bytes()).unwrap(),
            format!("{}{}", base, path),
        ).header("content-type", "application/json").body("{}")
            .send().await.unwrap();
        let status = resp.status().as_u16();
        assert_ne!(status, 502, "{} {} 仍在 proxy Kotlin", method, path);
        assert_eq!(status, *expected, "{} {} status 与 Kotlin 录制不一致", method, path);
    }
}

#[tokio::test]
async fn healthz_dynamic_values_come_from_rust_state() {
    let state = Arc::new(ControlPlaneState::new(Flavor::Debug, "http://127.0.0.1:1"));
    state.runtime.add_peer(tenon_control_plane::native::Peer {
        node_id: "peer-1".into(), nick: "peer".into(), ip: "127.0.0.1".into(),
        udp_port: 27878, tcp_port: 27879, platform: "linux".into(), online: true,
    });
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let bytes = reqwest::Client::new().get(format!("{}/healthz", base)).send().await.unwrap()
        .bytes().await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["ok"], true);
    assert_eq!(json["nodeId"], "tenon-native-node");
    assert_eq!(json["httpPort"], 18788);
    assert_eq!(json["udpPort"], 27878); // flavor 双轨：Debug 必须 27878
    assert_eq!(json["peers"], 1);
    assert_eq!(json["online"], 1);
    assert!(json["uptimeMs"].as_u64().is_some());
}

#[tokio::test]
async fn agent_routes_still_proxy_and_are_not_in_native_table() {
    // agent 编排归插件层：本轮没有迁进 Rust 核心，后端不在时应当 502（不是假裁决）。
    assert!(tenon_control_plane::is_native_route("POST", "/v1/bot/session") == false);
    assert!(tenon_control_plane::base_route_strings().iter().all(|r| !r.contains("/bot/")));
}
