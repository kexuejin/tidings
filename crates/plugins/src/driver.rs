// SPDX-License-Identifier: GPL-3.0-only

//! S10：kind=driver 插件类型（复刻 luciola-relay oar-agents）。
//!
//! 这是 S5 插件系统的**新增类型**，不改 S5 已有逻辑文件（manifest/seams/worker/events/slots/
//! package）。driver 插件需要 S5 没有的进程/文件/env Seam，因此自带 [DriverSeamHost] 与
//! [run_driver_worker]；实际 IO 由宿主注入 handler，插件运行时只做权限门与参数校验。
//!
//! 契约字段的**唯一权威源是本文件的 struct + [DriverPluginManifest::validate]**；
//! `driver-plugins/` 下每个插件 manifest 只是一份配置（共享机制 + 每产品一份配置）。
//! S8 的 `driver-specs.json` 仍是内置驱动声明的唯一真源：样板 manifest 用 `specs_ref`
//! 引用它，不复制 argv/env/command。新 CLI 用 `declare` 自声明，字段形状与 specs 一致。
//!
//! 安全纪律沿用 S5：permissions 不是安全边界，每次 seam 调用都过权限门；信任类宿主能力
//! （approve_pairing/revoke_trust）永不进 Seam；worker 无 DOM / 无 __TAURI__，有内存与
//! deadline 上限。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rquickjs::{Context, Function, Object, Runtime};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 插件 kind 字面量。`kind` 必须是它，否则不是 driver 插件。
pub const DRIVER_KIND: &str = "driver";

/// driver 插件可声明的权限（不是安全边界，Seam 逐调用仍校验）。
pub const DRIVER_PERMISSIONS: &[&str] = &["drivers:probe", "drivers:run", "files:read"];

/// seam 名 → 所需权限。这张表是 driver seam 名称与权限的单一来源。
pub const DRIVER_SEAMS: &[(&str, &str)] = &[
    ("process.probe", "drivers:probe"),
    ("process.run", "drivers:run"),
    ("files.read", "files:read"),
    ("env.get", "drivers:probe"),
];

fn default_version() -> String { "0.0.0".to_string() }
fn default_kind() -> String { DRIVER_KIND.to_string() }

/// 进程发现声明（oar-agents 的 command/probe_args）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct CommandDecl {
    pub bin: String,
    #[serde(default)]
    pub env_var: Option<String>,
    #[serde(default)]
    pub probe_args: Vec<String>,
}

/// 一家 CLI 的声明。与 driver-specs.json 的 drivers[] 同形状（共享机制）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct DriverDeclaration {
    pub command: CommandDecl,
    #[serde(default)]
    pub run_args: Vec<String>,
    #[serde(default)]
    pub env_keys: Vec<String>,
}

/// 一条「退出码 → 状态」映射（oar-agents 的 field_* 映射）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct ExitMapping {
    pub exit_code: i32,
    pub state: String,
}

/// 一条「输出行 → 事件」映射。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct LineMapping {
    pub contains: String,
    pub event: String,
}

/// 插件内的行为差异：输出格式特殊、鉴权流程不同都在这里表达，宿主零改动。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct FieldMap {
    #[serde(default)]
    pub exit_to_state: Vec<ExitMapping>,
    #[serde(default)]
    pub line_to_event: Vec<LineMapping>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DriverManifestError {
    Invalid(String),
    NotDriver,
}

impl std::fmt::Display for DriverManifestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DriverManifestError::Invalid(s) => write!(f, "driver manifest invalid: {}", s),
            DriverManifestError::NotDriver => write!(f, "not a kind=driver manifest"),
        }
    }
}
impl std::error::Error for DriverManifestError {}

/// kind=driver 插件清单。契约字段只在这里定义一次。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct DriverPluginManifest {
    #[serde(default = "default_kind")]
    pub kind: String,
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    /// S8 单一真源引用：内置驱动的 argv/env/discovery 从 driver-specs.json 读。
    #[serde(default)]
    pub specs_ref: Option<String>,
    /// 新 CLI 的自声明（与 specs 同形状；本 struct 是字段权威源）。
    #[serde(default)]
    pub declare: Option<DriverDeclaration>,
    #[serde(default)]
    pub field_map: FieldMap,
}

impl DriverPluginManifest {
    pub fn parse(json: &str) -> Result<Self, DriverManifestError> {
        let m: Self = serde_json::from_str(json)
            .map_err(|e| DriverManifestError::Invalid(format!("bad json/shape: {}", e)))?;
        Self::validate(&m)?;
        Ok(m)
    }

    pub fn validate(m: &Self) -> Result<(), DriverManifestError> {
        let bad = |s: String| Err(DriverManifestError::Invalid(s));
        if m.kind != DRIVER_KIND { return Err(DriverManifestError::NotDriver); }
        if m.id.is_empty() || !m.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
            return bad(format!("id `{}` must be lowercase ascii [a-z0-9-]", m.id));
        }
        if m.version.is_empty() { return bad("version is required".into()); }
        for p in &m.permissions {
            if !DRIVER_PERMISSIONS.contains(&p.as_str()) {
                return bad(format!("unknown driver permission `{p}` (known: {:?})", DRIVER_PERMISSIONS));
            }
        }
        // specs_ref 与 declare 必须恰好有一个：既不产生第二份真相，也不留下悬空引用。
        match (&m.specs_ref, &m.declare) {
            (None, None) => return bad("driver manifest needs specs_ref or declare".into()),
            (Some(_), Some(_)) => return bad("specs_ref and declare are mutually exclusive".into()),
            (Some(r), None) if r.trim().is_empty() => return bad("specs_ref must not be blank".into()),
            _ => {}
        }
        if let Some(d) = &m.declare {
            if d.command.bin.trim().is_empty() { return bad("declare.command.bin must not be blank".into()); }
            let prompts = d.run_args.iter().filter(|a| a.as_str() == "${prompt}").count();
            if prompts != 1 { return bad(format!("declare.run_args must contain ${{prompt}} exactly once, got {}", prompts)); }
        }
        // field_map 的合法值域：state 非空、event 非空、contains 非空（防止空映射永远命中）。
        for x in &m.field_map.exit_to_state {
            if x.state.trim().is_empty() { return bad("exit_to_state.state must not be blank".into()); }
        }
        for x in &m.field_map.line_to_event {
            if x.contains.is_empty() || x.event.trim().is_empty() {
                return bad("line_to_event.contains/event must not be blank".into());
            }
        }
        Ok(())
    }

    pub fn has_permission(&self, p: &str) -> bool { self.permissions.iter().any(|x| x == p) }
}

/// Driver seam 的执行错误（与 S5 SeamError 分离，未改 S5 文件）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DriverSeamError {
    Forbidden(String),
    PermissionDenied { plugin: String, permission: String },
    NotFound(String),
    BadArgs(String),
    Handler(String),
}

impl std::fmt::Display for DriverSeamError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DriverSeamError::Forbidden(c) => write!(f, "forbidden host-only call: {}", c),
            DriverSeamError::PermissionDenied { plugin, permission } =>
                write!(f, "plugin `{}` lacks permission `{}`", plugin, permission),
            DriverSeamError::NotFound(c) => write!(f, "unknown driver seam: {}", c),
            DriverSeamError::BadArgs(m) => write!(f, "bad driver seam args: {}", m),
            DriverSeamError::Handler(m) => write!(f, "driver seam handler: {}", m),
        }
    }
}

type SeamHandler = Arc<dyn Fn(&Value) -> Result<Value, String> + Send + Sync>;

/// driver seam 宿主：权限门 + 宿主注入 handler。宿主提供真正的进程/文件 IO，插件只声明调用。
#[derive(Clone)]
pub struct DriverSeamHost {
    handlers: Arc<Mutex<HashMap<String, SeamHandler>>>,
    calls: Arc<Mutex<Vec<String>>>,
}

impl Default for DriverSeamHost {
    fn default() -> Self {
        Self { handlers: Arc::new(Mutex::new(HashMap::new())), calls: Arc::new(Mutex::new(Vec::new())) }
    }
}

impl std::fmt::Debug for DriverSeamHost {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DriverSeamHost").field("calls", &self.call_log()).finish()
    }
}

impl DriverSeamHost {
    /// 宿主注入一个 seam 实现（同一 call 覆盖旧 handler）。
    pub fn register<F>(&self, call: &str, handler: F)
    where F: Fn(&Value) -> Result<Value, String> + Send + Sync + 'static {
        self.handlers.lock().unwrap().insert(call.to_string(), Arc::new(handler));
    }

    pub fn call_log(&self) -> Vec<String> { self.calls.lock().unwrap().clone() }

    /// 宿主已注入的 handler 不被默认真 handler 覆盖（测试/特殊宿主可覆盖真 IO）。
    pub fn has_handler(&self, call: &str) -> bool {
        self.handlers.lock().unwrap().contains_key(call)
    }

    pub fn execute(&self, m: &DriverPluginManifest, call: &str, args: &Value) -> Result<Value, DriverSeamError> {
        // 信任类宿主能力永不进 driver Seam（S5 同纪律）。
        if matches!(call, "approve_pairing" | "revoke_trust") {
            return Err(DriverSeamError::Forbidden(format!("{} is host-only", call)));
        }
        self.calls.lock().unwrap().push(format!("{}:{}", m.id, call));
        let permission = DRIVER_SEAMS.iter().find(|(c, _)| *c == call).map(|(_, p)| *p)
            .ok_or_else(|| DriverSeamError::NotFound(call.to_string()))?;
        if !m.has_permission(permission) {
            return Err(DriverSeamError::PermissionDenied {
                plugin: m.id.clone(), permission: permission.to_string(),
            });
        }
        let handler = self.handlers.lock().unwrap().get(call).cloned()
            .ok_or_else(|| DriverSeamError::Handler(format!("no host handler for `{}`", call)))?;
        handler(args).map_err(DriverSeamError::Handler)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct DriverLimits {
    pub memory_bytes: usize,
    pub call_timeout: Duration,
}
impl Default for DriverLimits {
    fn default() -> Self {
        Self { memory_bytes: 16 * 1024 * 1024, call_timeout: Duration::from_secs(5) }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DriverWorkerError {
    Start(String),
    Budget(String),
    Runtime(String),
}

fn classify(raw: &str) -> DriverWorkerError {
    let low = raw.to_ascii_lowercase();
    if low.contains("out of memory") || low.contains("allocation failed") || low.contains("memory budget") {
        DriverWorkerError::Budget("memory".into())
    } else if low.contains("interrupted") || low.contains("time budget") || low.contains("deadline") {
        DriverWorkerError::Budget("deadline".into())
    } else {
        DriverWorkerError::Runtime(raw.to_string())
    }
}

/// 跑 driver 插件的 worker.js：自带 driver seams，沙箱纪律与 S5 相同（无 DOM/Tauri）。
pub fn run_driver_worker(
    manifest: &DriverPluginManifest,
    worker_js: &str,
    seams: &DriverSeamHost,
    limits: DriverLimits,
) -> Result<Vec<Value>, DriverWorkerError> {
    run_driver_worker_with_context(manifest, worker_js, seams, limits, &Value::Null)
}

/// 与 [run_driver_worker] 相同，但把宿主装配好的声明注入 `host.driver_context()`。
/// 插件 worker 从这里拿 command/args（来自 driver-specs.json 单一源或插件自声明），
/// 而不是在 JS 里再写一遍命令——否则就会出现第二份真相。
pub fn run_driver_worker_with_context(
    manifest: &DriverPluginManifest,
    worker_js: &str,
    seams: &DriverSeamHost,
    limits: DriverLimits,
    context: &Value,
) -> Result<Vec<Value>, DriverWorkerError> {
    let rt = Runtime::new().map_err(|e| DriverWorkerError::Start(format!("runtime: {}", e)))?;
    rt.set_memory_limit(limits.memory_bytes);
    let deadline = Arc::new(AtomicU64::new(u64::MAX));
    let start = Instant::now();
    {
        let d = deadline.clone();
        rt.set_interrupt_handler(Some(Box::new(move || {
            let v = d.load(Ordering::SeqCst);
            v != u64::MAX && start.elapsed().as_millis() as u64 > v
        })));
    }
    let ctx = Context::full(&rt).map_err(|e| DriverWorkerError::Start(format!("context: {}", e)))?;
    let emitted: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));

    let boot = ctx.with(|ctx| -> Result<(), String> {
        let globals = ctx.globals();
        let host = Object::new(ctx.clone()).map_err(|e| e.to_string())?;
        let seams = seams.clone();
        let m = manifest.clone();
        host.set("seam", Function::new(ctx.clone(), move |call: String, args_json: String| -> String {
            let args: Value = serde_json::from_str(&args_json).unwrap_or(Value::Null);
            match seams.execute(&m, &call, &args) {
                Ok(v) => format!(r#"{{"ok":true,"data":{}}}"#, v),
                Err(e) => format!(r#"{{"ok":false,"error":"{}"}}"#, e),
            }
        }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let sink = emitted.clone();
        host.set("emit", Function::new(ctx.clone(), move |json: String| {
            if let Ok(v) = serde_json::from_str::<Value>(&json) { sink.lock().unwrap().push(v); }
        }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let ctx_json = context.to_string();
        host.set("driver_context", Function::new(ctx.clone(), move || ctx_json.clone())
            .map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        globals.set("host", host).map_err(|e| e.to_string())?;
        Ok(())
    });
    if let Err(e) = boot { return Err(DriverWorkerError::Start(e)); }

    let sandbox = ctx.with(|ctx| ctx.eval::<bool, _>(
        r#"(typeof window === "undefined") && (typeof document === "undefined") && (typeof __TAURI__ === "undefined")"#
    ).map_err(|e| e.to_string()));
    match sandbox {
        Ok(true) => {}
        Ok(false) => return Err(DriverWorkerError::Start("sandbox leak: DOM/Tauri global present".into())),
        Err(e) => return Err(DriverWorkerError::Start(e)),
    }

    deadline.store(limits.call_timeout.as_millis() as u64, Ordering::SeqCst);
    let result = ctx.with(|ctx| ctx.eval::<(), _>(worker_js).map_err(|e| {
        let caught = ctx.catch();
        format!("{} | js_exception={:#?}", e, caught)
    }));
    match result {
        Ok(()) => Ok(emitted.lock().unwrap().clone()),
        Err(raw) => Err(classify(&raw)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn manifest(json: &str) -> DriverPluginManifest { DriverPluginManifest::parse(json).unwrap() }

    fn fake() -> DriverPluginManifest {
        manifest(r#"{"kind":"driver","id":"fake-cli","name":"Fake","version":"1",
            "permissions":["drivers:probe","drivers:run"],"specs_ref":"codex"}"#)
    }

    #[test]
    fn driver_kind_manifest_parses() {
        let m = fake();
        assert_eq!(m.kind, DRIVER_KIND);
        assert_eq!(m.specs_ref.as_deref(), Some("codex"));
    }

    #[test]
    fn non_driver_kind_is_rejected() {
        let err = DriverPluginManifest::parse(r#"{"kind":"tool","id":"x","name":"X","version":"1","declare":{"command":{"bin":"x"},"run_args":["${prompt}"]}}"#).unwrap_err();
        assert_eq!(err, DriverManifestError::NotDriver);
    }

    #[test]
    fn unknown_field_and_missing_single_source_are_rejected() {
        assert!(DriverPluginManifest::parse(r#"{"kind":"driver","id":"x","name":"X","version":"1","specs_ref":"codex","argv":["-p"]}"#).is_err());
        assert!(DriverPluginManifest::parse(r#"{"kind":"driver","id":"x","name":"X","version":"1"}"#).is_err());
        assert!(DriverPluginManifest::parse(r#"{"kind":"driver","id":"x","name":"X","version":"1","specs_ref":"codex","declare":{"command":{"bin":"x"},"run_args":["${prompt}"]}}"#).is_err());
    }

    #[test]
    fn prompt_placeholder_is_validated_even_in_declare() {
        let bad = r#"{"kind":"driver","id":"x","name":"X","version":"1","declare":{"command":{"bin":"x"},"run_args":["-p"]}}"#;
        assert!(DriverPluginManifest::parse(bad).is_err());
        let good = r#"{"kind":"driver","id":"x","name":"X","version":"1","declare":{"command":{"bin":"x"},"run_args":["-p","${prompt}"]}}"#;
        assert!(DriverPluginManifest::parse(good).is_ok());
    }

    #[test]
    fn seam_permission_gate_and_handler_injection() {
        let seams = DriverSeamHost::default();
        seams.register("process.run", |a| Ok(json!({"echo": a.get("cmd").cloned().unwrap_or(Value::Null)})));
        let out = seams.execute(&fake(), "process.run", &json!({"cmd":"echo hi"})).unwrap();
        assert_eq!(out["echo"], json!("echo hi"));
        // 缺权限的 seam 必须红。
        let no_perm = manifest(r#"{"kind":"driver","id":"np","name":"NP","version":"1","permissions":["drivers:run"],"specs_ref":"codex"}"#);
        assert!(matches!(seams.execute(&no_perm, "files.read", &json!({})), Err(DriverSeamError::PermissionDenied { .. })));
    }

    #[test]
    fn worker_runs_with_driver_seam_and_emits() {
        let seams = DriverSeamHost::default();
        seams.register("process.run", |_| Ok(json!({"exit_code":0,"stdout":"ok"})));
        let js = r#"
            const r = host.seam("process.run", JSON.stringify({cmd:"echo hi"}));
            host.emit(JSON.stringify({kind:"driver-result", data:r.data}));
        "#;
        let events = run_driver_worker(&fake(), js, &seams, DriverLimits::default()).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "driver-result");
    }
}
