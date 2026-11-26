// SPDX-License-Identifier: GPL-3.0-only

//! S10 通用 driver 引擎：CLI 适配层由 kind=driver 插件提供，宿主零适配代码。
//!
//! - 内置驱动的 argv/env/discovery 仍从 `driver-specs.json` 读（S8 单一真源，不复制第二份）；
//!   插件 manifest 用 `specs_ref` 引用它，只用 `field_map`/worker.js 表达行为差异。
//! - 新 CLI（不在 specs 里）在插件 manifest 里 `declare` 自声明，字段形状与 specs 一致；
//!   「契约字段」只在 tenon-plugins::driver 的 struct 定义一次（共享机制 + 每产品一份配置）。
//! - 进程/文件/env IO 通过 driver Seam 由宿主注入 handler；插件运行时只过权限门。
//! - 删掉插件目录 ⇒ 该 driver 从 available() 消失、resolve() 返回 None，宿主没有硬编码兜底。

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use serde_json::{json, Value};
use tenon_plugins::driver::{
    run_driver_worker_with_context, DriverDeclaration, DriverLimits, DriverManifestError, DriverPluginManifest,
    DriverSeamHost,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    Specs(String),
    Plugin(String),
    NotFound(String),
    Run(String),
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EngineError::Specs(s) => write!(f, "driver-specs: {}", s),
            EngineError::Plugin(s) => write!(f, "driver plugin: {}", s),
            EngineError::NotFound(s) => write!(f, "driver `{}` has no plugin (deleted or never installed)", s),
            EngineError::Run(s) => write!(f, "driver run: {}", s),
        }
    }
}
impl std::error::Error for EngineError {}

/// 一个已装载的 driver 插件（manifest + worker 脚本）。
#[derive(Debug, Clone)]
pub struct LoadedDriver {
    pub manifest: DriverPluginManifest,
    pub worker_js: String,
    pub dir: PathBuf,
}

#[derive(Debug, Clone, Default)]
pub struct RenderArgs {
    pub prompt: String,
    pub model: Option<String>,
    pub sandbox: Option<String>,
    pub patch: Option<String>,
    pub session: Option<String>,
}

/// 一次运行的完整结果（含驱动插件 id，证明结果来自插件而不是宿主硬编码）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriverRunResult {
    pub adapter_id: String,
    pub command: String,
    pub args: Vec<String>,
    pub exit_code: i32,
    pub stdout: String,
    pub state: Option<String>,
    pub events: Vec<String>,
    pub worker_emits: Vec<Value>,
}

/// 把 driver-specs.json 的一条 drivers[] 声明转成共享的 [DriverDeclaration]。
fn declaration_from_specs(specs: &Value, key: &str) -> Result<DriverDeclaration, EngineError> {
    let drivers = specs.get("drivers").and_then(Value::as_array)
        .ok_or_else(|| EngineError::Specs("drivers must be an array".into()))?;
    let d = drivers.iter().find(|x| x.get("key").and_then(Value::as_str) == Some(key))
        .ok_or_else(|| EngineError::Specs(format!("no driver key `{}` in driver-specs.json", key)))?;
    let discovery = d.get("discovery").ok_or_else(|| EngineError::Specs(format!("{}: no discovery", key)))?;
    let bin = discovery.get("bin").and_then(Value::as_str).unwrap_or("").to_string();
    let run_args = d.get("argv").and_then(|a| a.get("plain"))
        .and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let env_keys = d.get("envKeys").and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    Ok(DriverDeclaration {
        command: tenon_plugins::driver::CommandDecl {
            bin,
            env_var: discovery.get("envVar").and_then(Value::as_str).map(str::to_string),
            probe_args: d.get("modelProbe").and_then(|m| m.get("argv")).and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        },
        run_args,
        env_keys,
    })
}

/// 占位符渲染：整条占位符没有取值 ⇒ 删掉这一项（例如没有 model 时不要留一个空参数）。
fn render_args(template: &[String], a: &RenderArgs) -> Vec<String> {
    template.iter().filter_map(|arg| {
        let value = match arg.as_str() {
            "${prompt}" => Some(a.prompt.clone()),
            "${model}" => a.model.clone(),
            "${sandbox}" => a.sandbox.clone(),
            "${patch}" => a.patch.clone(),
            "${session}" => a.session.clone(),
            _ => return Some(arg.clone()),
        };
        value
    }).collect()
}

/// 宿主提供的真实 IO handler：进程 spawn、env 白名单读取、文件读取。
fn install_real_handlers(seams: &DriverSeamHost, env_whitelist: Arc<Vec<String>>) {
    if seams.has_handler("process.run") { return; } // 宿主已注入 fake/自定义 handler：不覆盖
    seams.register("process.run", move |args| {
        let cmd = args.get("cmd").and_then(Value::as_str)
            .ok_or_else(|| "process.run requires cmd".to_string())?;
        let argv = args.get("args").and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>())
            .unwrap_or_default();
        let mut command = Command::new(cmd);
        command.args(&argv);
        for key in env_whitelist.iter() {
            if let Ok(v) = std::env::var(key) { command.env(key, v); }
        }
        let out = command.output().map_err(|e| format!("spawn `{}`: {}", cmd, e))?;
        Ok(json!({
            "exit_code": out.status.code().unwrap_or(-1),
            "stdout": String::from_utf8_lossy(&out.stdout).to_string(),
            "stderr": String::from_utf8_lossy(&out.stderr).to_string(),
        }))
    });
    seams.register("process.probe", |args| {
        let cmd = args.get("cmd").and_then(Value::as_str).unwrap_or("");
        Ok(json!({"probe": cmd, "ok": !cmd.is_empty()}))
    });
    seams.register("env.get", |args| {
        let key = args.get("key").and_then(Value::as_str).unwrap_or("");
        Ok(json!({"present": std::env::var(key).is_ok()}))
    });
    seams.register("files.read", |args| {
        let path = args.get("path").and_then(Value::as_str)
            .ok_or_else(|| "files.read requires path".to_string())?;
        let text = std::fs::read_to_string(path).map_err(|e| format!("read {}: {}", path, e))?;
        Ok(json!({"text": text}))
    });
}

pub struct DriverEngine {
    specs: Value,
    adapters: HashMap<String, LoadedDriver>,
    seams: DriverSeamHost,
    limits: DriverLimits,
}

impl DriverEngine {
    /// 真源缺失/坏形状一律 error（空集不是通过）。
    pub fn new(specs_path: &Path) -> Result<Self, EngineError> {
        let text = std::fs::read_to_string(specs_path)
            .map_err(|e| EngineError::Specs(format!("{}: {}", specs_path.display(), e)))?;
        let specs: Value = serde_json::from_str(&text)
            .map_err(|e| EngineError::Specs(format!("bad json: {}", e)))?;
        if specs.get("drivers").and_then(Value::as_array).map_or(true, |a| a.is_empty()) {
            return Err(EngineError::Specs("drivers must be a non-empty array".into()));
        }
        Ok(Self {
            specs,
            adapters: HashMap::new(),
            seams: DriverSeamHost::default(),
            limits: DriverLimits::default(),
        })
    }

    /// 暴露 seam 宿主：宿主可注入真 handler，测试可覆盖成 fake handler 做确定性反向验证。
    pub fn seams(&self) -> &DriverSeamHost { &self.seams }
    pub fn set_limits(&mut self, limits: DriverLimits) { self.limits = limits; }

    /// 扫插件目录：每个子目录的 manifest.json + worker.js。坏 manifest 加载期 fail-closed。
    pub fn load_dir(&mut self, dir: &Path) -> Result<usize, EngineError> {
        if !dir.is_dir() { return Err(EngineError::Plugin(format!("{} is not a directory", dir.display()))); }
        let mut count = 0;
        for entry in std::fs::read_dir(dir).map_err(|e| EngineError::Plugin(e.to_string()))? {
            let entry = entry.map_err(|e| EngineError::Plugin(e.to_string()))?;
            let p = entry.path();
            if !p.is_dir() { continue; }
            let manifest_path = p.join("manifest.json");
            let worker_path = p.join("worker.js");
            if !manifest_path.is_file() || !worker_path.is_file() { continue; }
            let mtext = std::fs::read_to_string(&manifest_path).map_err(|e| EngineError::Plugin(e.to_string()))?;
            let manifest = DriverPluginManifest::parse(&mtext).map_err(|e: DriverManifestError| {
                EngineError::Plugin(format!("{}: {}", p.display(), e))
            })?;
            let worker_js = std::fs::read_to_string(&worker_path).map_err(|e| EngineError::Plugin(e.to_string()))?;
            self.adapters.insert(manifest.id.clone(), LoadedDriver { manifest, worker_js, dir: p.clone() });
            count += 1;
        }
        if count == 0 { return Err(EngineError::Plugin(format!("0 driver plugins under {}", dir.display()))); }
        Ok(count)
    }

    pub fn available(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.adapters.keys().cloned().collect();
        ids.sort();
        ids
    }

    pub fn resolve(&self, id: &str) -> Option<&LoadedDriver> { self.adapters.get(id) }

    /// 可观测性/测试入口：返回该插件最终生效的声明（来自 specs 或自声明）。
    pub fn declaration_for(&self, id: &str) -> Result<DriverDeclaration, EngineError> {
        let ld = self.adapters.get(id).ok_or_else(|| EngineError::NotFound(id.to_string()))?;
        self.declaration_of(ld)
    }

    fn declaration_of(&self, ld: &LoadedDriver) -> Result<DriverDeclaration, EngineError> {
        match (&ld.manifest.specs_ref, &ld.manifest.declare) {
            (Some(key), None) => declaration_from_specs(&self.specs, key),
            (None, Some(d)) => Ok(d.clone()),
            _ => Err(EngineError::Plugin(format!("{}: invalid single-source declaration", ld.manifest.id))),
        }
    }

    /// 运行一家 CLI：装配声明 → 渲染参数 → worker JS 调 seam → 真进程 → field_map 映射。
    pub fn run(&self, id: &str, args: &RenderArgs) -> Result<DriverRunResult, EngineError> {
        let ld = self.adapters.get(id).ok_or_else(|| EngineError::NotFound(id.to_string()))?;
        let decl = self.declaration_of(ld)?;
        let argv = render_args(&decl.run_args, args);
        let env_keys = Arc::new(decl.env_keys.clone());
        install_real_handlers(&self.seams, env_keys);

        // 宿主把单一真源装配出的 command/args 注入插件，插件只负责行为映射。
        let context = json!({"command": decl.command.bin, "args": argv});
        let js = &ld.worker_js;
        let emits = run_driver_worker_with_context(&ld.manifest, js, &self.seams, self.limits, &context)
            .map_err(|e| EngineError::Run(format!("{}: {:?}", ld.manifest.id, e)))?;

        // worker 通过 seam 调用真进程；结果由 worker 的 driver-result emit 携带。
        // SeamHost.call_log() 同时保留逐调用审计轨迹（plugin:seam）。
        let run_emit = emits.iter().rev()
            .find(|v| v.get("kind").and_then(Value::as_str) == Some("driver-result"))
            .and_then(|v| v.get("data")).cloned()
            .unwrap_or(json!({"exit_code": -1, "stdout": ""}));
        let exit_code = run_emit.get("exit_code").and_then(Value::as_i64).unwrap_or(-1) as i32;
        let stdout = run_emit.get("stdout").and_then(Value::as_str).unwrap_or("").to_string();

        let state = ld.manifest.field_map.exit_to_state.iter()
            .find(|m| m.exit_code == exit_code).map(|m| m.state.clone());
        let events = ld.manifest.field_map.line_to_event.iter()
            .filter(|m| stdout.lines().any(|l| l.contains(&m.contains))).map(|m| m.event.clone()).collect();

        Ok(DriverRunResult {
            adapter_id: ld.manifest.id.clone(),
            command: decl.command.bin.clone(),
            args: argv,
            exit_code,
            stdout,
            state,
            events,
            worker_emits: emits,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn root() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..") }

    fn fixture_engine(tmp: &Path) -> DriverEngine {
        let mut e = DriverEngine::new(&root().join("agent-contract/driver-specs.json")).unwrap();
        e.load_dir(&tmp.join("plugins")).unwrap();
        e
    }

    fn write_plugin(base: &Path, id: &str, manifest: &str, worker: &str) {
        let dir = base.join("plugins").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("manifest.json"), manifest).unwrap();
        let mut f = std::fs::File::create(dir.join("worker.js")).unwrap();
        f.write_all(worker.as_bytes()).unwrap();
    }

    const CODEX_MANIFEST: &str = r#"{"kind":"driver","id":"codex","name":"Codex","version":"1","permissions":["drivers:run","drivers:probe"],"specs_ref":"codex","field_map":{"exit_to_state":[{"exit_code":0,"state":"OK"}],"line_to_event":[{"contains":"echoed","event":"ECHOED"}]}}"#;
    const WORKER: &str = r#"const c=JSON.parse(host.driver_context()); const r=JSON.parse(host.seam("process.run",JSON.stringify({cmd:c.command,args:c.args}))); host.emit(JSON.stringify({kind:"driver-result",data:r.data}));"#;
    const ECHO_MANIFEST: &str = r#"{"kind":"driver","id":"echo","name":"Echo","version":"1","permissions":["drivers:run"],"declare":{"command":{"bin":"/bin/echo"},"run_args":["${prompt}"],"env_keys":[]},"field_map":{"exit_to_state":[{"exit_code":0,"state":"OK"},{"exit_code":42,"state":"RATE_LIMITED"}],"line_to_event":[{"contains":"echoed","event":"ECHOED"}]}}"#;

    #[test]
    fn specs_ref_resolves_declaration_from_single_source() {
        let tmp = std::env::temp_dir().join(format!("tenon-s10-specs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        write_plugin(&tmp, "codex", CODEX_MANIFEST, WORKER);
        let e = fixture_engine(&tmp);
        let d = e.declaration_for("codex").unwrap();
        // 声明来自 driver-specs.json，插件 manifest 里没有重复 argv/bin。
        assert_eq!(d.command.bin, "codex");
        assert!(d.run_args.iter().any(|a| a == "--json"), "specs 的 argv 必须被读到: {:?}", d.run_args);
        assert!(d.run_args.iter().any(|a| a == "${prompt}"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn real_process_spawn_via_plugin() {
        let tmp = std::env::temp_dir().join(format!("tenon-s10-real-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        write_plugin(&tmp, "echo", ECHO_MANIFEST, WORKER);
        let e = fixture_engine(&tmp);
        let r = e.run("echo", &RenderArgs { prompt: "echoed".into(), ..Default::default() }).unwrap();
        assert_eq!(r.adapter_id, "echo");
        assert_eq!(r.exit_code, 0);
        assert!(r.stdout.contains("echoed"), "真 spawn 的 stdout 必须出现: {:?}", r.stdout);
        assert_eq!(r.state.as_deref(), Some("OK"));
        assert_eq!(r.events, vec!["ECHOED"]);
        assert!(e.seams().call_log().iter().any(|c| c == "echo:process.run"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn fake_handler_gives_deterministic_behavior_in_plugin() {
        let tmp = std::env::temp_dir().join(format!("tenon-s10-fake-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        write_plugin(&tmp, "echo", ECHO_MANIFEST, WORKER);
        let e = fixture_engine(&tmp);
        // 宿主注入 fake handler 覆盖真进程：退出码 42 由插件 field_map 翻译成 RATE_LIMITED。
        e.seams().register("process.run", |_| Ok(json!({"exit_code":42,"stdout":"quiet"})));
        let r = e.run("echo", &RenderArgs { prompt: "x".into(), ..Default::default() }).unwrap();
        assert_eq!(r.exit_code, 42);
        assert_eq!(r.stdout, "quiet");
        assert_eq!(r.state.as_deref(), Some("RATE_LIMITED"), "行为差异在插件 manifest 内表达");
        assert!(r.events.is_empty(), "quiet 不含 echoed，映射不应命中");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn add_vendor_by_manifest_only_zero_host_change() {
        let tmp = std::env::temp_dir().join(format!("tenon-s10-vendor-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let vendor = r#"{"kind":"driver","id":"new-vendor","name":"New Vendor","version":"1","permissions":["drivers:run"],"declare":{"command":{"bin":"/bin/echo"},"run_args":["-n","${prompt}"],"env_keys":[]},"field_map":{"line_to_event":[{"contains":"hi","event":"VENDOR"}]}}"#;
        write_plugin(&tmp, "new-vendor", vendor, WORKER);
        let e = fixture_engine(&tmp);
        let r = e.run("new-vendor", &RenderArgs { prompt: "hi".into(), ..Default::default() }).unwrap();
        assert_eq!(r.stdout.trim(), "hi");
        assert_eq!(r.events, vec!["VENDOR"]);
        assert_eq!(r.args, vec!["-n", "hi"], "自声明的 run_args 渲染正确");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn deleting_plugin_makes_driver_unavailable() {
        let tmp = std::env::temp_dir().join(format!("tenon-s10-del-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        write_plugin(&tmp, "echo", ECHO_MANIFEST, WORKER);
        let e = fixture_engine(&tmp);
        assert!(e.available().contains(&"echo".to_string()));
        let _ = std::fs::remove_dir_all(&tmp.join("plugins/echo"));
        let mut e2 = DriverEngine::new(&root().join("agent-contract/driver-specs.json")).unwrap();
        // 空目录必须报错，不是静默通过；重扫后该 driver 不存在，宿主无硬编码兜底。
        assert!(e2.load_dir(&tmp.join("plugins")).is_err());
        assert!(e2.resolve("echo").is_none());
        assert!(matches!(e2.run("echo", &RenderArgs::default()), Err(EngineError::NotFound(_))));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn missing_plugin_resolve_is_none() {
        let e = DriverEngine::new(&root().join("agent-contract/driver-specs.json")).unwrap();
        assert!(e.resolve("codex").is_none());
        assert!(matches!(e.run("codex", &RenderArgs::default()), Err(EngineError::NotFound(_))));
    }
}
