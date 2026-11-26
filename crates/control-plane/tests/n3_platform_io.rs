// SPDX-License-Identifier: GPL-3.0-only

//! N3：平台网络 IO 由 Rust 真出，断 Kotlin 后端 /healthz 与 /v1/host/* 仍应答。

use std::sync::Arc;

use tenon_control_plane::{build_router, ControlPlaneState, Flavor};

#[tokio::test]
async fn healthz_and_host_routes_survive_without_kotlin() {
    let state = Arc::new(ControlPlaneState::new(Flavor::Release, "http://127.0.0.1:1"));
    // 平台快照在 RuntimeState 构造时由 luciola NetworkDetector 真采。
    let snapshot = state.runtime.network.lock().unwrap().clone();
    assert_eq!(snapshot.candidates, tenon_platform_io::local_candidates());

    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let client = reqwest::Client::new();
    for path in ["/healthz", "/v1/host/directories", "/v1/peers"] {
        let resp = client.get(format!("{}{}", base, path)).send().await.unwrap();
        assert_ne!(resp.status().as_u16(), 502, "{} 仍在 proxy Kotlin", path);
        assert_eq!(resp.status().as_u16(), 200);
    }
}
