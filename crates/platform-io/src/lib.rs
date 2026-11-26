// SPDX-License-Identifier: GPL-3.0-only

//! N3：平台网络 IO。地址枚举完全复用 luciola-net 的 NetworkDetector（不手写网卡枚举），
//! 周期 monitor 用 tokio tick 替代 DesktopNetworkMonitor.pollLoop。

/// 移动端 Kotlin/Native cinterop 的 C ABI 出口（仅导出确定性纯规则；原路径不变）。
pub mod c_abi;

use std::collections::BTreeSet;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio::sync::broadcast;

/// teahouse 自己的虚拟网卡名判据（app/commonMain QrPairing.kt 的单一口径）：
/// 只挡 utun/feth/tailscale/tun 四类前缀，真网卡 en*/eth*/wlan* 一律放行。
pub fn is_virtual_interface_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    ["utun", "feth", "tailscale", "tun"].iter().any(|p| lower.starts_with(p))
}

/// 上游已枚举好的网卡上，套用 teahouse 的虚拟口判据，得到需要排除的地址。
/// 注意：这里不自己枚举网卡（get_interfaces 由 luciola-net 提供），只做业务层过滤。
fn virtual_addresses() -> std::collections::BTreeSet<String> {
    let mut out = std::collections::BTreeSet::new();
    let interfaces = match luciola::net::NetworkDetector::get_interfaces() {
        Ok(v) => v,
        Err(_) => return out,
    };
    for itf in &interfaces {
        if !is_virtual_interface_name(&itf.name) { continue; }
        for addr in &itf.addr {
            out.insert(match addr {
                network_interface::Addr::V4(v) => v.ip.to_string(),
                network_interface::Addr::V6(v) => v.ip.to_string().split('%').next().unwrap_or("").to_string(),
            });
        }
    }
    out
}

/// 纯函数：把上游已枚举（尚未过滤）的候选地址按 teahouse 口径分段排序。
/// IPv4（不含 `:`）在前、IPv6（含 `:`）在后；v6 段反转以对拍桌面 JDK 的枚举顺序。
///
/// 独立成纯函数是为了用**合成输入**验证分段不变量（见 cases/ 下的合成输入用例），
/// 不把结论绑在某台机器的网卡上。逻辑与原先内联在 `local_candidates()` 里完全一致。
/// `pub` 只为了让 C ABI 与桌面调用方共用同一份函数体（不复制第二份规则）。
pub fn order_candidates(raw: Vec<String>, excluded: &BTreeSet<String>) -> Vec<String> {
    let mut v4: Vec<String> = Vec::new();
    let mut v6: Vec<String> = Vec::new();
    for a in raw {
        if excluded.contains(&a) { continue; }
        if a.contains(':') { v6.push(a) } else { v4.push(a) }
    }
    v6.reverse();
    v4.extend(v6);
    v4
}

/// 当前机器的候选地址（IPv4 在前、IPv6 GUA/ULA 在后，虚拟网卡已过滤）。
/// 顺序对拍 Kotlin：本机 tap 显示 luciola-net 的 v6 段顺序与桌面 JDK 枚举相反，
/// 这里按已入库的 parity 判据反转 v6 段；对拍用法见 cases/README.md（手动工具，非门禁）。
pub fn local_candidates() -> Vec<String> {
    let excluded = virtual_addresses();
    let raw = luciola::net::NetworkDetector::local_candidate_addresses();
    order_candidates(raw, &excluded)
}

pub fn ipv4_candidates() -> Vec<String> {
    local_candidates().into_iter().filter(|s| s.contains('.')).collect()
}

pub fn ipv6_candidates() -> Vec<String> {
    local_candidates().into_iter().filter(|s| s.contains(':')).collect()
}

/// 子网广播地址：teahouse 口径**含虚拟网卡**（ZeroTier feth 等也是可达网段），
/// 与 luciola-net 默认"只要物理口"不同。网卡与 broadcast 字段都来自上游
/// NetworkDetector::get_interfaces()，这里只做业务层筛选，不自己枚举网卡。
/// 纯函数：从上游枚举出的网卡推导子网广播（teahouse 口径**含虚拟网卡**）。
/// 过滤回环口、受限广播 `255.255.255.255`、把自身 IP 当广播的点对点口，
/// 以及 TUN 基准段 `198.18.0.0/15`；IPv6 地址不产出广播；结果去重且保序。
/// 逻辑与原先内联在 `subnet_broadcasts()` 里完全一致，只把「拿真实网卡」留在调用方。
fn derive_broadcasts(interfaces: &[network_interface::NetworkInterface]) -> Vec<String> {
    let mut out = Vec::new();
    for itf in interfaces {
        if itf.internal { continue; }
        for addr in &itf.addr {
            if let network_interface::Addr::V4(v) = addr {
                if let Some(b) = v.broadcast {
                    let text = b.to_string();
                    // 点对点口（Tailscale/Clash TUN）会把自身 IP 当 broadcast，Java 侧为 null；
                    // 198.18.0.0/15 是 TUN 的基准测试段，同样不是真广播。
                    if text == "255.255.255.255" || text == v.ip.to_string() || text.starts_with("198.18.") { continue; }
                    if !out.contains(&text) { out.push(text); }
                }
            }
        }
    }
    out
}

pub fn subnet_broadcasts() -> Vec<String> {
    // 上游的默认口径（物理口优先）先留着，作为 TUN 环境下的安全回退。
    let upstream = luciola::net::NetworkDetector::subnet_broadcast_addresses();
    let interfaces = match luciola::net::NetworkDetector::get_interfaces() {
        Ok(v) => v,
        Err(_) => return upstream,
    };
    let out = derive_broadcasts(&interfaces);
    if out.is_empty() { upstream } else { out }
}

/// 证据里不写真实地址：只留可复核的短指纹。
pub fn fp(address: &str) -> String {
    format!("{:x}", Sha256::digest(address.as_bytes()))[..12].to_string()
}

pub fn fps(addresses: &[String]) -> BTreeSet<String> {
    addresses.iter().map(|a| fp(a)).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkSnapshot {
    pub candidates: Vec<String>,
    pub broadcasts: Vec<String>,
}

impl NetworkSnapshot {
    pub fn capture() -> Self {
        Self { candidates: local_candidates(), broadcasts: subnet_broadcasts() }
    }

    /// 纯函数：对两份快照判变化，便于确定性测试（不靠真实切网）。
    /// 上游枚举顺序不稳定，按集合比较，避免"地址没变只换了顺序"的伪告警。
    pub fn changed(before: &Self, after: &Self) -> bool {
        fps(&before.candidates) != fps(&after.candidates)
            || fps(&before.broadcasts) != fps(&after.broadcasts)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetworkEvent {
    Unchanged,
    Changed { candidate_count_before: usize, candidate_count_after: usize },
}

/// tokio 周期 tick：捕获快照、与上次比对，变化时广播事件。
pub struct NetworkMonitor {
    interval: Duration,
    tx: broadcast::Sender<NetworkEvent>,
}

impl NetworkMonitor {
    pub fn new(interval: Duration) -> Self {
        let (tx, _) = broadcast::channel(16);
        Self { interval, tx }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<NetworkEvent> { self.tx.subscribe() }

    /// 一次 tick 的纯逻辑，注入前后快照即可确定性地测。
    pub fn evaluate(before: &NetworkSnapshot, after: &NetworkSnapshot) -> NetworkEvent {
        if NetworkSnapshot::changed(before, after) {
            NetworkEvent::Changed {
                candidate_count_before: before.candidates.len(),
                candidate_count_after: after.candidates.len(),
            }
        } else {
            NetworkEvent::Unchanged
        }
    }

    pub async fn run(self) {
        let mut last = NetworkSnapshot::capture();
        let mut ticker = tokio::time::interval(self.interval);
        loop {
            ticker.tick().await;
            let now = NetworkSnapshot::capture();
            let event = Self::evaluate(&last, &now);
            if event != NetworkEvent::Unchanged {
                let _ = self.tx.send(event);
            }
            last = now;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(c: &[&str], b: &[&str]) -> NetworkSnapshot {
        NetworkSnapshot {
            candidates: c.iter().map(|s| s.to_string()).collect(),
            broadcasts: b.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn monitor_detects_change_from_injected_snapshots() {
        let a = snap(&["10.0.0.1"], &["10.0.0.255"]);
        let mut b = a.clone();
        b.candidates.push("10.0.0.2".into());
        assert_eq!(NetworkMonitor::evaluate(&a, &a), NetworkEvent::Unchanged);
        assert_eq!(
            NetworkMonitor::evaluate(&a, &b),
            NetworkEvent::Changed { candidate_count_before: 1, candidate_count_after: 2 }
        );

        // 广播地址变化也算网络变化（虚拟网卡被摘掉时常见）。
        let mut c = a.clone();
        c.broadcasts.clear();
        assert!(NetworkSnapshot::changed(&a, &c));

        // 反向：只有顺序变了不算网络变化（上游枚举顺序实测不稳定）。
        let mut reordered = a.clone();
        reordered.candidates.reverse();
        assert!(!NetworkSnapshot::changed(&a, &reordered));
    }

    #[tokio::test]
    async fn real_detector_returns_stable_snapshot_shape() {
        // 真机/本机枚举：不断言具体地址（会随网络变化），只断言接口可用且形状稳定。
        let s = NetworkSnapshot::capture();
        let again = NetworkSnapshot::capture();
        // 上游两次枚举的顺序可能不同（现场已观测），集合必须一致；顺序不作为判据。
        assert_eq!(fps(&s.candidates), fps(&again.candidates));
        assert_eq!(fps(&s.broadcasts), fps(&again.broadcasts));
        assert!(s.candidates.iter().all(|a| fp(a).len() == 12));
    }
}

/// 合成输入的不变量用例：验证 `order_candidates` / `derive_broadcasts` 的算法语义。
/// 全部用构造出来的地址与网卡，不读本机网卡、不读夹具——换任何机器结论都相同。
#[cfg(test)]
mod synthetic_algorithm_tests {
    use super::*;
    use network_interface::{Addr, NetworkInterface, V4IfAddr, V6IfAddr};
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    fn iface(name: &str, internal: bool, addrs: Vec<Addr>) -> NetworkInterface {
        NetworkInterface { name: name.into(), addr: addrs, mac_addr: None, index: 0, internal }
    }

    fn v4(ip: [u8; 4], broadcast: Option<[u8; 4]>) -> Addr {
        Addr::V4(V4IfAddr {
            ip: Ipv4Addr::from(ip),
            broadcast: broadcast.map(Ipv4Addr::from),
            netmask: None,
        })
    }

    #[test]
    fn order_candidates_segments_ipv4_first_ipv6_second_and_is_stable() {
        let raw = strings(&[
            "192.168.1.10", "2001:db8::1", "10.0.0.5", "fe80::1%en0", "172.16.0.9",
        ]);
        let excluded = BTreeSet::new();

        // 同输入两次调用结果必须一致（确定性；不靠真机枚举）。
        let a = order_candidates(raw.clone(), &excluded);
        let b = order_candidates(raw.clone(), &excluded);
        assert_eq!(a, b);

        // 精确钉住分段语义：v4 保序在前、v6 反转在后。
        assert_eq!(a, strings(&[
            "192.168.1.10", "10.0.0.5", "172.16.0.9", "fe80::1%en0", "2001:db8::1",
        ]));

        // 跨平台恒真的计数 / 分段关系：不变量强度与旧夹具用例相当，只是不绑机器。
        let v4n = a.iter().filter(|x| !x.contains(':')).count();
        let v6n = a.iter().filter(|x| x.contains(':')).count();
        assert_eq!(a.len(), raw.len());
        assert_eq!(v4n + v6n, a.len(), "all.len() 必须等于 v4.len()+v6.len()");
        assert_eq!((v4n, v6n), (3, 2));
        assert!(a.iter().take(v4n).all(|x| !x.contains(':')), "IPv4 必须在前");
        assert!(a.iter().skip(v4n).all(|x| x.contains(':')), "IPv6 必须在后");
    }

    #[test]
    fn order_candidates_drops_excluded_and_keeps_partition_on_empty_input() {
        let raw = strings(&[
            "192.168.1.10", "2001:db8::2", "10.0.0.5", "fd00::1", "172.16.0.9",
        ]);
        let excluded: BTreeSet<String> =
            strings(&["10.0.0.5", "2001:db8::2"]).into_iter().collect();

        let out = order_candidates(raw.clone(), &excluded);
        assert!(!out.contains(&"10.0.0.5".to_string()));
        assert!(!out.contains(&"2001:db8::2".to_string()));
        assert_eq!(out.len(), raw.len() - 2);
        assert_eq!(out, strings(&["192.168.1.10", "172.16.0.9", "fd00::1"]));

        let v4n = out.iter().filter(|x| !x.contains(':')).count();
        assert_eq!(v4n + out.iter().filter(|x| x.contains(':')).count(), out.len());
        assert!(out.iter().take(v4n).all(|x| !x.contains(':')));
        assert!(out.iter().skip(v4n).all(|x| x.contains(':')));

        // 空输入必须稳定产出空结果（纯函数，不读网卡）。
        assert!(order_candidates(Vec::new(), &excluded).is_empty());
    }

    #[test]
    fn derive_broadcasts_filters_bad_shapes_and_dedups() {
        let ifaces = vec![
            // 正常物理口：保留。
            iface("en0", false, vec![v4([192, 168, 1, 10], Some([192, 168, 1, 255]))]),
            // 虚拟口（feth/Tailscale 等）也要广播——teahouse 口径含虚拟网卡。
            iface("feth1234", false, vec![v4([10, 10, 10, 2], Some([10, 10, 10, 255]))]),
            // 回环口：跳过。
            iface("lo0", true, vec![v4([127, 0, 0, 1], Some([255, 255, 255, 255]))]),
            // 点对点口把自身 IP 当 broadcast：跳过。
            iface("utun3", false, vec![v4([10, 5, 0, 2], Some([10, 5, 0, 2]))]),
            // TUN 基准段 198.18.0.0/15：跳过。
            iface("tun0", false, vec![v4([198, 18, 0, 2], Some([198, 18, 0, 255]))]),
            // 重复广播：只保留第一次。
            iface("bridge0", false, vec![v4([172, 16, 0, 2], Some([192, 168, 1, 255]))]),
            // 只有 IPv6 的口：不产出 IPv4 广播。
            iface("en1", false, vec![Addr::V6(V6IfAddr {
                ip: Ipv6Addr::LOCALHOST,
                broadcast: None,
                netmask: None,
            })]),
            // 没有 broadcast 字段的口：不产出。
            iface("en2", false, vec![v4([172, 20, 0, 2], None)]),
        ];

        let bc = derive_broadcasts(&ifaces);
        assert_eq!(bc, strings(&["192.168.1.255", "10.10.10.255"]));
        // 同输入两次调用稳定。
        assert_eq!(bc, derive_broadcasts(&ifaces));

        // 被排除的形态一个都不能漏进来；结果必须去重。
        assert!(!bc.iter().any(|x| x == "255.255.255.255"));
        assert!(!bc.iter().any(|x| x.starts_with("198.18.")));
        let uniq: BTreeSet<&String> = bc.iter().collect();
        assert_eq!(uniq.len(), bc.len());

        // 全是坏广播的网卡集合推导出空集（调用方据此回退上游口径）。
        let only_bad = vec![
            iface("lo0", true, vec![v4([127, 0, 0, 1], Some([255, 255, 255, 255]))]),
            iface("utun3", false, vec![v4([10, 5, 0, 2], Some([10, 5, 0, 2]))]),
            iface("tun0", false, vec![v4([198, 18, 0, 2], Some([198, 18, 0, 255]))]),
        ];
        assert!(derive_broadcasts(&only_bad).is_empty());
    }
}

/// 本机对拍 Kotlin 的**手动工具**：默认 `#[ignore]`，不是门禁。
/// 实现与夹具在 `crates/platform-io/cases/`，用法见该目录的 README.md。
#[cfg(test)]
#[path = "../cases/kotlin_parity_manual.rs"]
mod kotlin_parity_manual;
