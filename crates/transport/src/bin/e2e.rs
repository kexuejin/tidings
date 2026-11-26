// SPDX-License-Identifier: GPL-3.0-only

//! N2 两进程真流量验证：server/client 各自是独立 OS 进程，不启动任何 JVM。
//! 用法：e2e server <portfile> <keyfile> <p2portfile> | e2e client <portfile> <keyfile> <p2portfile>

use std::path::Path;
use std::time::Duration;

use tenon_transport::{connect_pinned, connect_tofu, key_from_hex, key_to_hex, recv_text, send_text};

async fn wait_file(path: &str) -> String {
    for _ in 0..200 {
        if let Ok(s) = std::fs::read_to_string(path) {
            if !s.trim().is_empty() { return s.trim().to_string(); }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timeout waiting for {}", path);
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let role = std::env::args().nth(1).expect("role: server|client");
    let portfile = std::env::args().nth(2).expect("portfile");
    let keyfile = std::env::args().nth(3).expect("keyfile");
    let p2file = std::env::args().nth(4).expect("p2portfile");
    let p2keyfile = std::env::args().nth(5).expect("p2keyfile");

    match role.as_str() {
        "server" => {
            // 第一轮：TOFU 建链，学习对端公钥。
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            let port = listener.local_addr()?.port();
            std::fs::write(&portfile, port.to_string())?;
            let stream = luciola::link::secure::accept_secure(&listener, tenon_transport::SERVER_SEED, None).await?;
            let peer_key = stream.peer_public_key.clone();
            std::fs::write(&keyfile, key_to_hex(&peer_key))?;
            println!("[SERVER-TOFU-LEARNED] fingerprint={} keybytes={}", tenon_transport::fingerprint(&peer_key), peer_key.len());
            let mut stream = stream;
            let msg = recv_text(&mut stream).await?;
            println!("[SERVER-TOFU-RECV] {}", msg);

            // 第二轮：用刚学到的公钥钉住，验证 pin 连接（deny-by-default）。
            let listener2 = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            std::fs::write(&p2file, listener2.local_addr()?.port().to_string())?;
            let mut pinned = luciola::link::secure::accept_secure(&listener2, tenon_transport::SERVER_SEED, Some(&peer_key)).await?;
            let msg2 = recv_text(&mut pinned).await?;
            println!("[SERVER-PINNED-RECV] {}", msg2);
        }
        "client" => {
            let port: u16 = wait_file(&portfile).await.parse()?;
            let mut stream = connect_tofu(port).await?;
            println!("[CLIENT-TOFU-LEARNED] fingerprint={}", tenon_transport::fingerprint(&stream.peer_public_key));
            send_text(&mut stream, "client-node", "hello-from-rust-transport").await?;
            println!("[CLIENT-TOFU-SENT] hello-from-rust-transport");
            // 客户端学到的是服务端公钥；钉住连接必须钉对端，不是自己写进 keyfile 的那把。
            std::fs::write(&p2keyfile, key_to_hex(&stream.peer_public_key))?;
            drop(stream);

            while !Path::new(&p2file).exists() { tokio::time::sleep(Duration::from_millis(50)).await; }
            let port2: u16 = wait_file(&p2file).await.parse()?;
            let key = key_from_hex(&wait_file(&p2keyfile).await)?;
            let mut pinned = connect_pinned(port2, &key).await?;
            send_text(&mut pinned, "client-node", "hello-with-pinned-key").await?;
            println!("[CLIENT-PINNED-SENT] hello-with-pinned-key");
        }
        other => return Err(format!("unknown role {}", other).into()),
    }
    Ok(())
}
