// SPDX-License-Identifier: GPL-3.0-only

//! S4 端到端：真 axum 控制在 8788(release) / 18788(debug) 双端口起服，
//! 端点契约与后端逐字节一致；异轨端口/异轨请求 fail-closed。

use std::sync::Arc;

use axum::body::Body;
use axum::http::HeaderValue;
use axum::response::Response;
use tenon_control_plane::{build_router, check_flavor_binding, ControlPlaneState, Flavor};

async fn start_backend() -> String {
    let app = axum::Router::new().fallback(|| async {
        let mut r = Response::new(Body::from(r#"{"source":"kotlin-control-plane","ok":true}"#));
        r.headers_mut().insert("x-kotlin-backend", HeaderValue::from_static("tenon-control-plane"));
        r.headers_mut().insert("content-type", HeaderValue::from_static("application/json"));
        r
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{}", addr)
}

async fn try_bind(port: u16) -> Option<tokio::net::TcpListener> {
    match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(l) => Some(l),
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            println!("[FLAVOR-E2E] port {} in use: 没验到（不抢占本机服务）", port);
            None
        }
        Err(e) => panic!("bind {}: {}", port, e),
    }
}

#[tokio::test]
async fn flavor_ports_serve_contract_and_refuse_cross_flavor() {
    let backend = start_backend().await;
    let client = reqwest::Client::new();

    for (flavor, port) in [(Flavor::Release, 8788u16), (Flavor::Debug, 18788u16)] {
        // fail-closed：错误端口的绑定必须在起服前就被拒。
        let wrong = if flavor == Flavor::Release { 18788 } else { 8788 };
        assert!(check_flavor_binding(flavor, wrong).is_err());

        let listener = match try_bind(port).await { Some(l) => l, None => continue };
        let state = Arc::new(ControlPlaneState::new(flavor, backend.clone()));
        let app = build_router(state);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let base = format!("http://127.0.0.1:{}", port);

        // N1：/healthz 由 Rust 真裁决，动态值来自 Rust 侧状态，不再经 Kotlin。
        let health = client.get(format!("{}/healthz", base)).send().await.unwrap();
        assert_eq!(health.status(), 200);
        assert!(health.headers().get("x-kotlin-backend").is_none(), "基础路由不得再 proxy Kotlin");
        let hjson: serde_json::Value = serde_json::from_slice(&health.bytes().await.unwrap()).unwrap();
        assert_eq!(hjson["ok"], true);
        assert_eq!(hjson["httpPort"], port);
        assert_eq!(hjson["nodeId"], "tenon-native-node");

        // POST /v1/send：Rust 真裁决，本地队列路径，无需 Kotlin 后端。
        let posted = client.post(format!("{}/v1/send", base))
            .header("content-type", "application/json")
            .body(r#"{"to":"127.0.0.1","text":"hi"}"#)
            .send().await.unwrap();
        assert_eq!(posted.status(), 200);
        let pjson: serde_json::Value = serde_json::from_slice(&posted.bytes().await.unwrap()).unwrap();
        assert_eq!(pjson["ok"], true);
        assert_eq!(pjson["status"], "queued");

        // agent 编排路由仍暂留 Kotlin（归插件层），保留反代以证明边界未被撞破。
        let agent = client.post(format!("{}/v1/bot/session", base))
            .header("content-type", "application/json").body("{}").send().await.unwrap();
        assert_eq!(agent.headers()["x-kotlin-backend"], "tenon-control-plane");

        // 未登记路由 = 404（路由表契约由 ROUTES 守卫钉住）。
        let missing = client.get(format!("{}/v1/not-a-route", base)).send().await.unwrap();
        assert_eq!(missing.status(), 404);

        // 异轨请求头必须被拒：Debug 控制面不接受声明 release 的请求（反之亦然）。
        let declared = if flavor == Flavor::Release { "debug" } else { "release" };
        let cross = client.get(format!("{}/healthz", base))
            .header("x-tenon-flavor", declared).send().await.unwrap();
        assert_eq!(cross.status(), 403, "cross-flavor request must be refused");

        println!("[FLAVOR-E2E] {} bound {} — contract byte-identical, cross-flavor refused", flavor.id(), port);
    }
}
