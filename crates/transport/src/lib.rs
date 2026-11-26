// SPDX-License-Identifier: GPL-3.0-only

//! N2 传输管道层：直接链接 luciola 0.11.0 Rust crate（生产依赖，零 JNI/JVM）。
//! 只做"建链 + 收发"，不重写 luciola 已有的握手/加密/发现能力；
//! teahouse 自己的分块/断点/位图等业务逻辑属另一层，按 unit 渐进迁。
//!
//! `c_abi` 只把本 crate 的纯函数以 C ABI 暴露给 Kotlin/Native cinterop；网络
//! 路径本身不经过它，JNI/Android 路径也不受影响。

/// 移动端 Kotlin/Native cinterop 的 C ABI 出口（JNI / 网络路径不受影响）。
pub mod c_abi;

use luciola::link::secure::{accept_secure, connect_secure, connect_secure_tofu, SecureStream};
pub use luciola::link::secure::SecureStream as RustSecureStream;
pub use luciola::link::secure::accept_secure as rust_accept_secure;
use tokio::net::TcpListener;

/// 稳定的进程身份种子（真实部署应来自平台 keystore；此处只用于端到端机制验证）。
pub const SERVER_SEED: &[u8; 32] = b"tenon-n2-server-seed-00000000000";
pub const CLIENT_SEED: &[u8; 32] = b"tenon-n2-client-seed-00000000000";

/// 监听侧 TOFU：接受任意对端身份并返回其已验签公钥，供调用方落盘钉存。
pub async fn serve_tofu(port: u16) -> Result<(SecureStream, Vec<u8>), luciola::link::secure::LinkError> {
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let stream = accept_secure(&listener, SERVER_SEED, None).await?;
    let peer_key = stream.peer_public_key.clone();
    Ok((stream, peer_key))
}

/// 发起侧 TOFU：从握手消息学习对端公钥（首连信任，签名绑定整个 transcript）。
pub async fn connect_tofu(port: u16) -> Result<SecureStream, luciola::link::secure::LinkError> {
    connect_secure_tofu("127.0.0.1", port, CLIENT_SEED).await
}

/// 用已学到的公钥钉住连接（TOFU 之后的正常通信 posture：deny-by-default）。
pub async fn connect_pinned(port: u16, peer_key: &[u8]) -> Result<SecureStream, luciola::link::secure::LinkError> {
    connect_secure("127.0.0.1", port, CLIENT_SEED, peer_key).await
}

/// 监听侧钉住对端公钥（只接受已配对身份）。
pub async fn serve_pinned(
    port: u16,
    peer_key: &[u8],
) -> Result<SecureStream, luciola::link::secure::LinkError> {
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    accept_secure(&listener, SERVER_SEED, Some(peer_key)).await
}

pub fn key_to_hex(key: &[u8]) -> String {
    key.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn key_from_hex(hex: &str) -> Result<Vec<u8>, String> {
    if hex.len() % 2 != 0 { return Err("odd hex length".into()); }
    (0..hex.len()).step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect()
}

/// 发一条协议信封消息（用已验证的 protocol crate 构造，保证帧预算与白名单不回退）。
pub async fn send_text(stream: &mut SecureStream, from: &str, text: &str) -> Result<(), Box<dyn std::error::Error>> {
    let text_escaped = text.replace('\\', "\\\\").replace('"', "\\\"");
    let wire = format!(
        "{{\"v\":1,\"type\":\"msg\",\"id\":\"n2-msg\",\"from\":\"{}\",\"ts\":1,\"payload\":{{\"kind\":\"text\",\"text\":\"{}\"}}}}",
        from, text_escaped
    );
    // 用 protocol 的判据先自检：不产出注定被拒的帧。
    let verdict = tenon_protocol::decode_verdict(&wire, 800);
    if verdict != "ok:known" { return Err(format!("frame rejected by protocol: {}", verdict).into()); }
    stream.send(wire.as_bytes()).await?;
    Ok(())
}

/// 收一条消息并按 protocol 判据校验后返回原始线上文本。
pub async fn recv_text(stream: &mut SecureStream) -> Result<String, Box<dyn std::error::Error>> {
    let mut buf = Vec::new();
    stream.recv(&mut buf).await?;
    let text = String::from_utf8(buf)?;
    let verdict = tenon_protocol::decode_verdict(&text, 800);
    if verdict != "ok:known" { return Err(format!("received frame rejected: {}", verdict).into()); }
    Ok(text)
}


// ---- N2 业务逻辑层：文件分块/确认帧（rust-anything 666/666 对拍）----
const CHUNK_MAGIC: &[u8; 4] = b"TDCH";
const ACK_MAGIC: &[u8; 4] = b"TDCA";
const MAX_TID: usize = 128;
const MAX_PAYLOAD: usize = 256 * 1024;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn encode_chunk(
    tid_bytes: Vec<i64>,
    offset: i64,
    payload_bytes: Vec<i64>,
) -> Result<String, String> {
    if offset < 0 {
        return Err("IllegalArgumentException: offset must be >= 0".into());
    }
    let payload: Vec<u8> = payload_bytes.iter().map(|v| *v as u8).collect();
    if payload.len() > MAX_PAYLOAD {
        return Err("IllegalArgumentException: payload too large".into());
    }
    let id: Vec<u8> = tid_bytes.iter().map(|v| *v as u8).collect();
    if id.is_empty() || id.len() > MAX_TID {
        return Err("IllegalArgumentException: bad tid".into());
    }
    let mut out = Vec::with_capacity(19 + id.len() + payload.len());
    out.extend_from_slice(CHUNK_MAGIC);
    out.push(1);
    out.push(((id.len() >> 8) & 0xff) as u8);
    out.push((id.len() & 0xff) as u8);
    out.extend_from_slice(&id);
    for sh in (0..=56).rev().step_by(8) {
        out.push(((offset as u64 >> sh) & 0xff) as u8);
    }
    for sh in (0..=24).rev().step_by(8) {
        out.push(((payload.len() >> sh) & 0xff) as u8);
    }
    out.extend_from_slice(&payload);
    Ok(hex(&out))
}

pub fn decode_chunk(bytes: Vec<i64>) -> Result<Option<Vec<String>>, String> {
    let b: Vec<u8> = bytes.iter().map(|v| *v as u8).collect();
    if b.len() < 19 || &b[..4] != CHUNK_MAGIC {
        return Ok(None);
    }
    let mut i = 4;
    if b[i] != 1 {
        return Ok(None);
    }
    i += 1;
    let tid_len = ((b[i] as usize) << 8) | (b[i + 1] as usize);
    i += 2;
    if !(1..=MAX_TID).contains(&tid_len) || b.len() < 19 + tid_len {
        return Ok(None);
    }
    let tid = String::from_utf8_lossy(&b[i..i + tid_len]).to_string();
    i += tid_len;
    let mut offset = 0u64;
    for _ in 0..8 {
        offset = (offset << 8) | (b[i] as u64);
        i += 1;
    }
    // 高位帧（最高字节 >= 0x80）不可能是合法 encode 产物（encode 对负值 Err），
    // 只可能是损坏/恶意帧：两端都必须拒收，不能解出 2^63..2^64 的大正数。
    if offset > i64::MAX as u64 {
        return Ok(None);
    }
    let mut len = 0usize;
    for _ in 0..4 {
        len = (len << 8) | (b[i] as usize);
        i += 1;
    }
    if len > MAX_PAYLOAD || b.len() != i + len {
        return Ok(None);
    }
    Ok(Some(vec![tid, offset.to_string(), hex(&b[i..i + len])]))
}

pub fn encode_ack(tid_bytes: Vec<i64>, up_to: i64) -> Result<String, String> {
    if up_to < 0 {
        return Err("IllegalArgumentException: ackedUpTo >= 0".into());
    }
    let id: Vec<u8> = tid_bytes.iter().map(|v| *v as u8).collect();
    if id.is_empty() || id.len() > MAX_TID {
        return Err("IllegalArgumentException: bad tid".into());
    }
    let mut out = Vec::with_capacity(15 + id.len());
    out.extend_from_slice(ACK_MAGIC);
    out.push(1);
    out.push(((id.len() >> 8) & 0xff) as u8);
    out.push((id.len() & 0xff) as u8);
    out.extend_from_slice(&id);
    for sh in (0..=56).rev().step_by(8) {
        out.push(((up_to as u64 >> sh) & 0xff) as u8);
    }
    Ok(hex(&out))
}

pub fn decode_ack(bytes: Vec<i64>) -> Result<Option<Vec<String>>, String> {
    let b: Vec<u8> = bytes.iter().map(|v| *v as u8).collect();
    if b.len() < 15 || &b[..4] != ACK_MAGIC {
        return Ok(None);
    }
    let mut i = 4;
    if b[i] != 1 {
        return Ok(None);
    }
    i += 1;
    let tid_len = ((b[i] as usize) << 8) | (b[i + 1] as usize);
    i += 2;
    if !(1..=MAX_TID).contains(&tid_len) || b.len() != 15 + tid_len {
        return Ok(None);
    }
    let tid = String::from_utf8_lossy(&b[i..i + tid_len]).to_string();
    i += tid_len;
    let mut up_to = 0u64;
    for _ in 0..8 {
        up_to = (up_to << 8) | (b[i] as u64);
        i += 1;
    }
    if up_to > i64::MAX as u64 {
        return Ok(None);
    }
    Ok(Some(vec![tid, up_to.to_string()]))
}

/// 公钥指纹（便于证据里对拍，不输出密钥本身）。
pub fn fingerprint(public_key: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(public_key))
}

#[cfg(test)]
mod chunk_replay_tests {
    use super::*;

    #[test]
    fn recorded_chunk_cases_replay() {
        let path = format!("{}/cases/chunk.jsonl", env!("CARGO_MANIFEST_DIR"));
        let mut total = 0usize;
        for line in std::fs::read_to_string(&path).unwrap().lines() {
            if line.trim().is_empty() { continue; }
            let c: serde_json::Value = serde_json::from_str(line).unwrap();
            let args = c["args"].as_array().unwrap();
            let ints = |v: Option<&serde_json::Value>| -> Vec<i64> {
                v.unwrap().as_array().unwrap().iter().map(|x| x.as_i64().unwrap()).collect()
            };
            let got: Result<String, String> = match c["fn"].as_str().unwrap() {
                "encodeChunk" => encode_chunk(ints(args.get(0)), args[1].as_i64().unwrap(), ints(args.get(2))),
                "decodeChunk" => decode_chunk(ints(args.get(0))).map(|v| serde_json::to_string(&v).unwrap()),
                "encodeAck" => encode_ack(ints(args.get(0)), args[1].as_i64().unwrap()),
                "decodeAck" => decode_ack(ints(args.get(0))).map(|v| serde_json::to_string(&v).unwrap()),
                other => panic!("unknown fn {}", other),
            };
            match got {
                Ok(v) => {
                    // ok 是字符串（hex）或数组；hex 可能被误解析成数字，先按字符串直接比。
                    match &c["ok"] {
                        serde_json::Value::String(expected) => assert_eq!(&v, expected, "case {}", line),
                        other => {
                            let got = serde_json::from_str::<serde_json::Value>(&v)
                                .unwrap_or(serde_json::Value::String(v));
                            assert_eq!(got, *other, "case {}", line);
                        }
                    }
                }
                Err(_) => assert!(c.get("error").is_some(), "case {}", line),
            }
            total += 1;
        }
        assert_eq!(total, 666);
    }
}

#[cfg(test)]
mod pinned_reverse_tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn wrong_pinned_key_is_refused() {
        // 反向验证：服务端钉 A，客户端拿 B 连，握手必须失败（不能"先连上再慢慢发现"）。
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let pinned_a = [1u8; 32];
        let srv = tokio::spawn(async move { accept_secure(&listener, SERVER_SEED, Some(&pinned_a)).await });

        let wrong_b = [2u8; 32];
        let client = connect_pinned(port, &wrong_b).await;
        assert!(client.is_err(), "wrong pinned key must be refused");

        // 让服务端的握手超时/失败自然收尾，不留下悬挂任务。
        let _ = tokio::time::timeout(std::time::Duration::from_millis(200), srv).await;
    }
}

#[cfg(test)]
mod high_bit_rejection_tests {
    use super::*;

    fn to_i64_vec(bytes: &[u8]) -> Vec<i64> {
        bytes.iter().map(|b| *b as i64).collect()
    }

    fn chunk_frame(raw_num: [u8; 8], payload: &[u8]) -> Vec<i64> {
        let tid = b"hi-bit";
        let mut out = Vec::new();
        out.extend_from_slice(CHUNK_MAGIC);
        out.push(1);
        out.push(((tid.len() >> 8) & 0xff) as u8);
        out.push((tid.len() & 0xff) as u8);
        out.extend_from_slice(tid);
        out.extend_from_slice(&raw_num);
        let len = payload.len() as u32;
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(payload);
        to_i64_vec(&out)
    }

    fn ack_frame(raw_num: [u8; 8]) -> Vec<i64> {
        let tid = b"hi-bit";
        let mut out = Vec::new();
        out.extend_from_slice(ACK_MAGIC);
        out.push(1);
        out.push(((tid.len() >> 8) & 0xff) as u8);
        out.push((tid.len() & 0xff) as u8);
        out.extend_from_slice(tid);
        out.extend_from_slice(&raw_num);
        to_i64_vec(&out)
    }

    const HIGH_BIT: [[u8; 8]; 3] = [
        [0x80, 0, 0, 0, 0, 0, 0, 0],
        [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
        [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe],
    ];

    #[test]
    fn decode_chunk_rejects_high_bit_offset() {
        for raw in HIGH_BIT {
            assert_eq!(decode_chunk(chunk_frame(raw, &[1, 2])), Ok(None), "high-bit offset must be rejected");
        }
    }

    #[test]
    fn decode_ack_rejects_high_bit_up_to() {
        for raw in HIGH_BIT {
            assert_eq!(decode_ack(ack_frame(raw)), Ok(None), "high-bit upTo must be rejected");
        }
    }

    #[test]
    fn decode_legal_boundary_frames_unchanged() {
        let max = [0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
        assert_eq!(
            decode_chunk(chunk_frame(max, &[1, 2])),
            Ok(Some(vec!["hi-bit".to_string(), i64::MAX.to_string(), "0102".to_string()]))
        );
        assert_eq!(
            decode_ack(ack_frame(max)),
            Ok(Some(vec!["hi-bit".to_string(), i64::MAX.to_string()]))
        );
        let zero = [0u8; 8];
        assert_eq!(
            decode_chunk(chunk_frame(zero, &[])),
            Ok(Some(vec!["hi-bit".to_string(), "0".to_string(), "".to_string()]))
        );
        assert_eq!(decode_ack(ack_frame(zero)), Ok(Some(vec!["hi-bit".to_string(), "0".to_string()])));
    }
}
