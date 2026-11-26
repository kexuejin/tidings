//! QuickJS worker：无 DOM / 无 __TAURI__，32MB 内存上限 + deadline 可中断。
//! 移植自 luciola-relay plugins/worker.rs 的资源护栏与错误分类。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rquickjs::{Context, Function, Object, Runtime};
use serde_json::Value;

use crate::manifest::PluginManifest;
use crate::seams::SeamHost;

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub memory_bytes: usize,
    pub stack_bytes: usize,
    pub call_timeout: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            memory_bytes: 32 * 1024 * 1024,
            stack_bytes: 512 * 1024,
            call_timeout: Duration::from_secs(5),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkerError {
    Start(String),
    Memory,
    TimeBudget,
    Runtime(String),
}

fn now_ms() -> u64 {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64
}

#[derive(Debug)]
struct Control {
    deadline_ms: AtomicU64,
    start: Instant,
}

impl Control {
    fn new() -> Self { Self { deadline_ms: AtomicU64::new(u64::MAX), start: Instant::now() } }
    fn arm(&self, d: Duration) {
        self.deadline_ms.store(now_ms().saturating_add(d.as_millis() as u64), Ordering::SeqCst);
    }
    fn expired(&self) -> bool {
        let deadline = self.deadline_ms.load(Ordering::SeqCst);
        deadline != u64::MAX && now_ms() > deadline
    }
    fn elapsed(&self) -> Duration { self.start.elapsed() }
}

fn classify(raw: &str) -> WorkerError {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("out of memory") || lower.contains("allocation failed") || lower.contains("memory budget") {
        WorkerError::Memory
    } else if lower.contains("interrupted") || lower.contains("time budget") || lower.contains("deadline") {
        WorkerError::TimeBudget
    } else {
        WorkerError::Runtime(raw.to_string())
    }
}

/// 跑一个 worker.js，返回它 emit 的事件。Seam 调用逐调用过 SeamHost 的权限门。
pub fn run_worker(
    manifest: &PluginManifest,
    worker_js: &str,
    seams: &SeamHost,
    limits: Limits,
) -> Result<Vec<Value>, WorkerError> {
    let rt = Runtime::new().map_err(|e| WorkerError::Start(format!("cannot create JS runtime: {}", e)))?;
    rt.set_memory_limit(limits.memory_bytes);
    rt.set_max_stack_size(limits.stack_bytes);
    let control = Arc::new(Control::new());
    {
        let probe = control.clone();
        rt.set_interrupt_handler(Some(Box::new(move || probe.expired())));
    }
    let ctx = Context::full(&rt).map_err(|e| WorkerError::Start(format!("cannot create JS context: {}", e)))?;

    let emitted: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let boot = ctx.with(|ctx| -> Result<(), String> {
        let globals = ctx.globals();
        let host = Object::new(ctx.clone()).map_err(|e| e.to_string())?;

        let seam_host = seams.clone();
        let plugin = manifest.clone();
        host.set("seam", Function::new(ctx.clone(), move |call: String, args_json: String| -> String {
            let args: Value = serde_json::from_str(&args_json).unwrap_or(Value::Null);
            match seam_host.execute(&plugin, &call, &args) {
                Ok(data) => format!(r#"{{"ok":true,"data":{}}}"#, data),
                Err(e) => format!(r#"{{"ok":false,"error":"{}"}}"#, e),
            }
        }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;

        let sink = emitted.clone();
        host.set("emit", Function::new(ctx.clone(), move |json: String| {
            if let Ok(v) = serde_json::from_str::<Value>(&json) { sink.lock().unwrap().push(v); }
        }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;

        host.set("log", Function::new(ctx.clone(), move |_msg: String| {}).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        globals.set("host", host).map_err(|e| e.to_string())?;
        Ok(())
    });

    if let Err(e) = boot { return Err(WorkerError::Start(e)); }

    // 沙箱证明：没有 window / document / __TAURI__，且插件无法从 host 拿到 Tauri 命令。
    let sandbox = ctx.with(|ctx| -> Result<bool, String> {
        let check = r#"(typeof window === "undefined") && (typeof document === "undefined") && (typeof __TAURI__ === "undefined")"#;
        ctx.eval::<bool, _>(check).map_err(|e| e.to_string())
    });
    match sandbox {
        Ok(true) => {}
        Ok(false) => return Err(WorkerError::Start("sandbox leak: DOM/Tauri global present".into())),
        Err(e) => return Err(WorkerError::Start(e)),
    }

    // deadline 用单调时钟；QuickJS 在执行中轮询 interrupt handler。
    control.arm(limits.call_timeout);
    let result = ctx.with(|ctx| ctx.eval::<(), _>(worker_js).map_err(|e| {
        let caught = ctx.catch();
        format!("{} | js_exception={:#?}", e, caught)
    }));
    let _ = control.elapsed();
    match result {
        Ok(()) => Ok(emitted.lock().unwrap().clone()),
        Err(raw) => Err(classify(&raw)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plugin() -> PluginManifest {
        PluginManifest::parse(r#"{"id":"sample","name":"S","version":"1","permissions":["message:card","ui:render"],"slots":["quick-card"]}"#).unwrap()
    }

    #[test]
    fn worker_emits_events_and_calls_message_seam() {
        let seams = SeamHost::default();
        let js = r#"
            host.emit(JSON.stringify({kind:"ready"}));
            host.seam("message.card", JSON.stringify({to:"n1", card:"{\"type\":\"note\"}"}));
        "#;
        let events = run_worker(&plugin(), js, &seams, Limits::default()).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "ready");
        assert_eq!(seams.sink.count(), 1);
    }

    #[test]
    fn plugin_cannot_see_tauri_or_dom() {
        let seams = SeamHost::default();
        let js = r#"if (typeof __TAURI__ !== "undefined") { host.emit({leak:true}); }"#;
        let events = run_worker(&plugin(), js, &seams, Limits::default()).unwrap();
        assert!(events.is_empty(), "__TAURI__ must be absent");
    }

    #[test]
    fn memory_bomb_is_capped() {
        let seams = SeamHost::default();
        let limits = Limits { memory_bytes: 2 * 1024 * 1024, ..Limits::default() };
        let js = r#"let a=[]; while(true){ a.push("x".repeat(10000)); }"#;
        let err = run_worker(&plugin(), js, &seams, limits).unwrap_err();
        assert!(matches!(err, WorkerError::Memory | WorkerError::TimeBudget), "got {:?}", err);
    }

    #[test]
    fn infinite_loop_is_interrupted_at_deadline() {
        let seams = SeamHost::default();
        let limits = Limits { call_timeout: Duration::from_millis(50), ..Limits::default() };
        let js = r#"while(true){}"#;
        let err = run_worker(&plugin(), js, &seams, limits).unwrap_err();
        assert!(matches!(err, WorkerError::TimeBudget | WorkerError::Runtime(_)), "got {:?}", err);
    }
}
