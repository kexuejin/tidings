// SPDX-License-Identifier: GPL-3.0-only

//! N1 可执行验证物：纯 Rust axum 控制面，监听 flavor 端口，基础路由真裁决，
//! 不依赖 Kotlin 进程。agent 编排路由仍需要 Kotlin（归插件层，N1 不迁）。

use std::sync::Arc;

use tenon_control_plane::{build_router, ControlPlaneState, Flavor};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let flavor = match std::env::var("TENON_FLAVOR").ok().as_deref() {
        Some("debug") => Flavor::Debug,
        _ => Flavor::Release,
    };
    let port = flavor.control_plane_port();
    // 无 Kotlin 后端：基础路由由 Rust 真裁决；agent 路由会 502（未迁，属插件层）。
    let backend = std::env::var("TENON_BACKEND").unwrap_or_else(|_| "http://127.0.0.1:1".into());
    let state = Arc::new(ControlPlaneState::new(flavor, backend));
    // N3：tokio 周期 tick 替代 Kotlin 的 NetworkMonitor.pollLoop；变化只记日志，不改路由判据。
    let monitor = tenon_platform_io::NetworkMonitor::new(std::time::Duration::from_secs(5));
    let mut events = monitor.subscribe();
    tokio::spawn(monitor.run());
    tokio::spawn(async move {
        while let Ok(event) = events.recv().await {
            println!("[N3-NETWORK] {:?}", event);
        }
    });
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    println!("[N1-CONTROL] {} bound {} (native base routes, no Kotlin)", flavor.id(), port);
    axum::serve(listener, app).await?;
    Ok(())
}
