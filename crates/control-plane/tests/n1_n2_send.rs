// SPDX-License-Identifier: GPL-3.0-only

//! N1→N2 衔接：/v1/send 挂上 Rust 传输会话后真送达，不经 JVM/Kotlin transport。

use std::sync::Arc;

use tenon_control_plane::{build_router, ControlPlaneState, Flavor};
use tenon_transport::{connect_tofu, recv_text, rust_accept_secure, SERVER_SEED};

#[tokio::test]
async fn v1_send_goes_through_real_rust_transport() {
    // 服务端：真 luciola TOFU accept + 真收帧。
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    tokio::spawn(async move {
        let mut stream = rust_accept_secure(&listener, SERVER_SEED, None).await.unwrap();
        let msg = recv_text(&mut stream).await.unwrap();
        tx.send(msg).unwrap();
    });

    // 客户端：真 TOFU 连接，挂到 N1 控制面状态上。
    let stream = connect_tofu(port).await.unwrap();
    let state = Arc::new(ControlPlaneState::new(Flavor::Release, "http://127.0.0.1:1"));
    state.runtime.attach_transport(stream).await;

    let app = build_router(state);
    let cp_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", cp_listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(cp_listener, app).await.unwrap() });

    let resp = reqwest::Client::new().post(format!("{}/v1/send", base))
        .header("content-type", "application/json")
        .body(r#"{"to":"transport-peer","text":"n1-to-n2-real-delivery"}"#)
        .send().await.unwrap();
    assert_eq!(resp.status(), 200);
    let body: serde_json::Value = serde_json::from_slice(&resp.bytes().await.unwrap()).unwrap();
    assert_eq!(body["status"], "sent");
    assert_eq!(body["via"], "rust-transport");

    let received = tokio::time::timeout(std::time::Duration::from_secs(10), rx).await.unwrap().unwrap();
    assert!(received.contains("n1-to-n2-real-delivery"), "received={}", received);
    assert!(received.contains("\"type\":\"msg\""), "received={}", received);
}
