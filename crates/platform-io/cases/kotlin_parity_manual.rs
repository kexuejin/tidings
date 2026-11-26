//! 本机 Kotlin 对拍工具的**实现体**（不是门禁）。
//!
//! 由 `src/lib.rs` 通过 `#[path] mod kotlin_parity_manual;` 挂进测试构建，
//! 但用例默认 `#[ignore]`，所以普通 `cargo test -p tenon-platform-io` 不会跑它。
//! 需要手动对拍时运行 `run-kotlin-parity.sh`，用法见同目录 README.md。

use super::*;

#[test]
#[ignore = "本机网卡对拍工具，不是门禁；见 cases/README.md"]
fn detector_matches_kotlin_capture_on_this_machine() {
    let path = format!("{}/cases/kotlin-parity.json", env!("CARGO_MANIFEST_DIR"));
    let fixture: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();

    let v4 = ipv4_candidates();
    let v6 = ipv6_candidates();
    let all = local_candidates();
    let bc = subnet_broadcasts();

    assert_eq!(v4.len(), fixture["v4_count"].as_u64().unwrap() as usize);
    assert_eq!(v6.len(), fixture["v6_count"].as_u64().unwrap() as usize);
    assert_eq!(all.len(), fixture["all_count"].as_u64().unwrap() as usize);
    assert_eq!(bc.len(), fixture["broadcast_count"].as_u64().unwrap() as usize);

    let expect = |key: &str| -> BTreeSet<String> {
        fixture[key].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect()
    };
    // 上游网卡枚举顺序在两次采样间就不稳定（现场观测），因此判据用集合而非顺序。
    // Kotlin 的"IPv4 在前、IPv6 在后"由 local_candidates() 的分段保证；段内顺序不可硬判。
    assert_eq!(fps(&v4), expect("v4_fp"), "IPv4 集合与 Kotlin 对拍不一致");
    assert_eq!(fps(&v6), expect("v6_fp"), "IPv6 集合与 Kotlin 对拍不一致");
    assert_eq!(fps(&bc), expect("broadcast_fp"), "子网广播集合与 Kotlin 对拍不一致");
    assert_eq!(all.len(), v4.len() + v6.len());
    assert!(all.iter().take(v4.len()).all(|a| a.contains('.')));
    assert!(all.iter().skip(v4.len()).all(|a| a.contains(':')));
}
