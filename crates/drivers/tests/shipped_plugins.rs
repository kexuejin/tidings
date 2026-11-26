// SPDX-License-Identifier: GPL-3.0-only

//! 交付验收：直接装载仓库里真正入库的 driver-plugins/ 目录运行，不用测试夹具冒充。

use std::path::PathBuf;

use serde_json::json;
use tenon_drivers::{DriverEngine, RenderArgs};

fn root() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..") }

#[test]
fn shipped_plugins_load_and_new_vendor_runs_with_real_spawn() {
    let mut engine = DriverEngine::new(&root().join("agent-contract/driver-specs.json")).unwrap();
    let n = engine.load_dir(&root().join("driver-plugins")).unwrap();
    assert_eq!(n, 2, "入库的两个样板插件都要被装载");
    let ids = engine.available();
    assert!(ids.contains(&"codex".to_string()), "{:?}", ids);
    assert!(ids.contains(&"new-vendor-cli".to_string()), "{:?}", ids);

    // new-vendor-cli：完全由 manifest + worker.js 定义，宿主没有为它写过一行代码。
    let r = engine.run("new-vendor-cli", &RenderArgs { prompt: "hi".into(), ..Default::default() }).unwrap();
    assert_eq!(r.adapter_id, "new-vendor-cli");
    assert_eq!(r.stdout.trim(), "vendor:hi", "worker.js 里的厂商格式差异已生效");
    assert_eq!(r.events, vec!["VENDOR_OUTPUT"]);
    assert_eq!(r.args, vec!["-n", "hi"]);
    assert!(engine.seams().call_log().iter().any(|c| c == "new-vendor-cli:process.run"));
}

#[test]
fn codex_uses_specs_declaration_and_plugin_field_map() {
    let mut engine = DriverEngine::new(&root().join("agent-contract/driver-specs.json")).unwrap();
    engine.load_dir(&root().join("driver-plugins")).unwrap();
    let d = engine.declaration_for("codex").unwrap();
    assert_eq!(d.command.bin, "codex");
    assert!(d.run_args.iter().any(|a| a == "--json"));

    // 真进程对 codex 依赖本机是否安装；用宿主注入的 fake handler 做确定性判据。
    engine.seams().register("process.run", |_| Ok(json!({"exit_code":0,"stdout":"login required"})));
    let r = engine.run("codex", &RenderArgs { prompt: "x".into(), ..Default::default() }).unwrap();
    assert_eq!(r.state.as_deref(), Some("OK"), "插件 field_map 把 exit 0 映射成 OK");
    assert!(r.worker_emits.iter().any(|v| v.get("kind").and_then(|k| k.as_str()) == Some("driver-probe")),
        "worker.js 里的 codex 特有登录提示解析已生效");
}

#[test]
fn removing_a_shipped_plugin_removes_its_driver() {
    let tmp = std::env::temp_dir().join(format!("tenon-s10-shipped-del-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    for id in ["codex-cli", "new-vendor-cli"] {
        let src = root().join("driver-plugins").join(id);
        let dst = tmp.join(id);
        std::fs::create_dir_all(&dst).unwrap();
        for f in ["manifest.json", "worker.js"] {
            std::fs::copy(src.join(f), dst.join(f)).unwrap();
        }
    }
    let mut engine = DriverEngine::new(&root().join("agent-contract/driver-specs.json")).unwrap();
    assert_eq!(engine.load_dir(&tmp).unwrap(), 2);
    std::fs::remove_dir_all(tmp.join("codex-cli")).unwrap();

    let mut after = DriverEngine::new(&root().join("agent-contract/driver-specs.json")).unwrap();
    assert_eq!(after.load_dir(&tmp).unwrap(), 1);
    assert!(after.resolve("codex").is_none(), "删掉插件后 driver 不再可用（宿主无硬编码兜底）");
    assert!(after.available().contains(&"new-vendor-cli".to_string()));
    let _ = std::fs::remove_dir_all(&tmp);
}
