// SPDX-License-Identifier: GPL-3.0-only
//! transport 双实现对拍的 Rust oracle：读 jsonl（Kotlin 生产权威真跑导出的 golden），
//! 逐条调用 crates/transport 的纯函数，输出 `id\t<JSON verdict>`。
//!
//! 它只重放输入、不产期望值：golden 的 expected 由 Kotlin 生产实现
//! （FileChunkFrame / FileChunkAck / sha256Hex）真跑导出，与 oracle 不同源。
//!
//! case 契约（单一源见 crates/transport/cases/transport-parity-manifest.json）：
//!   encodeChunk: [tid:string, offset:int64, payloadHex:string]
//!   decodeChunk: [rawHex:string]
//!   encodeAck:   [tid:string, upTo:int64]
//!   decodeAck:   [rawHex:string]
//!   fingerprint: [keyHex:string]
//!
//! verdict 编码与 Kotlin 记录器逐字节同口径：
//!   encode 成功 -> "ok:<hex>"，失败 -> "err"（对拍只比接受/拒绝与成功字节，理由不比）
//!   decode      -> null（非本帧）或 ["tid","offset","payloadHex"] / ["tid","upTo"]
//!   fingerprint -> "<sha256 hex>"
//!
//! 编译走独立 --target-dir（系统临时盘），不在此 crate 下建 target。

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tenon_transport::{decode_ack, decode_chunk, encode_ack, encode_chunk, fingerprint};

fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    if s.len() % 2 != 0 {
        return Err("odd hex length".into());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect()
}

fn as_i64_vec(bytes: &[u8]) -> Vec<i64> {
    bytes.iter().map(|b| *b as i64).collect()
}

fn main() {
    let argv: Vec<String> = std::env::args().collect();
    if argv.len() != 3 {
        eprintln!("usage: transport-parity-oracle <golden.jsonl> <out.tsv>");
        std::process::exit(2);
    }
    let golden = PathBuf::from(&argv[1]);
    let out = PathBuf::from(&argv[2]);
    let text = fs::read_to_string(&golden).expect("golden unreadable");
    let mut rows: Vec<String> = Vec::new();
    for (index, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let case: Value = serde_json::from_str(line)
            .unwrap_or_else(|e| panic!("line {}: bad golden json: {e}", index + 1));
        let id = case["id"].as_str().expect("case missing id");
        let args = &case["args"];
        let verdict: Value = match case["fn"].as_str().expect("case missing fn") {
            "encodeChunk" => {
                let tid = args.get(0).and_then(Value::as_str).expect("encodeChunk missing tid");
                let offset = args.get(1).and_then(Value::as_i64).expect("encodeChunk missing offset");
                let payload_hex = args.get(2).and_then(Value::as_str).expect("encodeChunk missing payloadHex");
                let payload = hex_decode(payload_hex).expect("encodeChunk bad payloadHex");
                match encode_chunk(as_i64_vec(tid.as_bytes()), offset, as_i64_vec(&payload)) {
                    Ok(hex) => json!(format!("ok:{}", hex)),
                    Err(_) => json!("err"),
                }
            }
            "decodeChunk" => {
                let raw_hex = args.get(0).and_then(Value::as_str).expect("decodeChunk missing rawHex");
                let raw = hex_decode(raw_hex).expect("decodeChunk bad rawHex");
                match decode_chunk(as_i64_vec(&raw)) {
                    Ok(None) => Value::Null,
                    Ok(Some(parts)) => json!(parts),
                    Err(_) => json!("err"),
                }
            }
            "encodeAck" => {
                let tid = args.get(0).and_then(Value::as_str).expect("encodeAck missing tid");
                let up_to = args.get(1).and_then(Value::as_i64).expect("encodeAck missing upTo");
                match encode_ack(as_i64_vec(tid.as_bytes()), up_to) {
                    Ok(hex) => json!(format!("ok:{}", hex)),
                    Err(_) => json!("err"),
                }
            }
            "decodeAck" => {
                let raw_hex = args.get(0).and_then(Value::as_str).expect("decodeAck missing rawHex");
                let raw = hex_decode(raw_hex).expect("decodeAck bad rawHex");
                match decode_ack(as_i64_vec(&raw)) {
                    Ok(None) => Value::Null,
                    Ok(Some(parts)) => json!(parts),
                    Err(_) => json!("err"),
                }
            }
            "fingerprint" => {
                let key_hex = args.get(0).and_then(Value::as_str).expect("fingerprint missing keyHex");
                let key = hex_decode(key_hex).expect("fingerprint bad keyHex");
                json!(fingerprint(&key))
            }
            other => panic!("line {}: unknown fn {}", index + 1, other),
        };
        let encoded = serde_json::to_string(&verdict).expect("verdict not serializable");
        rows.push(format!("{}\t{}", id, encoded));
    }
    fs::write(out, rows.join("\n") + "\n").expect("tsv write failed");
}
