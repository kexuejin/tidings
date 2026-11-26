// SPDX-License-Identifier: GPL-3.0-only

//! N4a：Tauri 2 桌面壳骨架。主进程直接链接 N1–N3 的 Rust crates，不带 JVM。
//! N4b 只负责真正的 A2UI 页面；这里的 UI 只是宿主验证用的最小静态页。
//! 桌面最小接通：发消息经 Rust reducer + effect-executor 产出一张本地确定性卡。

mod effect_wiring;

use std::sync::Arc;

use effect_wiring::{drive_local_ack, EffectWiring, LocalAckOutcome};
use serde_json::{json, Value};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

/// 平台数据目录（与 AGENTS §2.9 契约一致）：Release=`榫卯 Tenon`，Debug=`榫卯 Tenon Debug`。
/// 不用 std::env::temp_dir()——/tmp 会被系统清理，用户会话不能放在那里。
fn platform_data_dir(f: tenon_control_plane::Flavor, sub: &str) -> std::path::PathBuf {
    let base = dirs::data_dir().unwrap_or_else(std::env::temp_dir);
    let app = match f {
        tenon_control_plane::Flavor::Release => "榫卯 Tenon",
        tenon_control_plane::Flavor::Debug => "榫卯 Tenon Debug",
    };
    base.join(app).join(sub)
}

fn flavor() -> tenon_control_plane::Flavor {
    match std::env::var("TENON_FLAVOR").ok().as_deref() {
        Some("debug") => tenon_control_plane::Flavor::Debug,
        _ => tenon_control_plane::Flavor::Release,
    }
}

/// UI 调用的唯一入口：命令白名单，不做 localhost fetch（withGlobalTauri=false）。
struct AppState {
    cp: Arc<tenon_control_plane::ControlPlaneState>,
    /// U1：桌面自己的清爽数据层（不迁旧 SQLDelight 库）。
    store: Arc<tenon_ui_data::Store>,
    /// 桌面最小接通：reducer 决策 → effect 执行 → 同一份 ui.db。
    effects: EffectWiring,
}

// ---- U1：清爽数据模型的 Tauri command（impl 可被 cargo test 直接断言） ----
fn store_list_conversations(store: &tenon_ui_data::Store) -> Result<Value, String> {
    let rows = store.conversations()?;
    serde_json::to_value(rows).map_err(|e| e.to_string())
}
fn store_list_messages(store: &tenon_ui_data::Store, conversation_id: &str) -> Result<Value, String> {
    let rows = store.messages(conversation_id)?;
    serde_json::to_value(rows).map_err(|e| e.to_string())
}
fn store_taskcards(store: &tenon_ui_data::Store, topic: Option<&str>) -> Result<Value, String> {
    // 看板即投影：只读 task_cards 表；#主题是第二分组维度（过滤，不另存副本）。
    let rows = store.task_cards(topic)?;
    serde_json::to_value(rows).map_err(|e| e.to_string())
}
fn store_taskcards_for(store: &tenon_ui_data::Store, conversation_id: &str) -> Result<Value, String> {
    let rows = store.task_cards_for_conversation(conversation_id)?;
    serde_json::to_value(rows).map_err(|e| e.to_string())
}
fn store_create_task(store: &tenon_ui_data::Store, conversation_id: &str, title: &str,
                     assignee: &str, source: &str, push_target: &str, kind: &str,
                     topic: Option<&str>, agent_intent: Option<&str>, invoke_mode: Option<&str>,
                     reply_to: Option<&str>, issue_key: Option<&str>) -> Result<Value, String> {
    let card = store.create_task(conversation_id, title, assignee, source, push_target, kind,
        topic, agent_intent, invoke_mode, reply_to, issue_key)?;
    serde_json::to_value(card).map_err(|e| e.to_string())
}
/// 唯一视图写入口：用户消息落 ui.db（UI 的 cmd_messages 读同一份）。
fn store_send_message(store: &tenon_ui_data::Store, to: &str, text: &str,
                      topic: Option<&str>) -> Result<Value, String> {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos()).unwrap_or(0);
    let msg = tenon_ui_data::Message {
        id: format!("msg-{}", nanos), conversation_id: to.to_string(),
        sender_id: "local".to_string(),
        ts: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64).unwrap_or(0),
        topic: topic.map(str::to_string), agent_intent: None, invoke_mode: None, reply_to: None,
        payload: if let Some(t) = topic {
            serde_json::json!({"kind":"text","text":text,"topic":t})
        } else { serde_json::json!({"kind":"text","text":text}) },
    };
    store.append_message(&msg).map_err(|e| e.to_string())?;
    serde_json::to_value(msg).map_err(|e| e.to_string())
}

fn store_task_action(store: &tenon_ui_data::Store, card_id: &str, action: &str) -> Result<Value, String> {
    let card = store.task_action(card_id, action)?;
    serde_json::to_value(card).map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_conversations(state: State<'_, AppState>) -> Result<Value, String> {
    store_list_conversations(&state.store)
}
#[tauri::command]
async fn cmd_messages(conversationId: String, state: State<'_, AppState>) -> Result<Value, String> {
    store_list_messages(&state.store, &conversationId)
}
#[tauri::command]
async fn cmd_taskcards(topic: Option<String>, state: State<'_, AppState>) -> Result<Value, String> {
    store_taskcards(&state.store, topic.as_deref())
}
#[tauri::command]
async fn cmd_taskcards_for_conversation(conversationId: String, state: State<'_, AppState>) -> Result<Value, String> {
    store_taskcards_for(&state.store, &conversationId)
}
#[tauri::command]
async fn cmd_create_task(conversationId: String, title: String, assignee: String,
                         source: String, pushTarget: String, kind: String, topic: Option<String>,
                         agentIntent: Option<String>, invokeMode: Option<String>,
                         replyTo: Option<String>, issueKey: Option<String>,
                         state: State<'_, AppState>) -> Result<Value, String> {
    store_create_task(&state.store, &conversationId, &title, &assignee, &source, &pushTarget, &kind,
        topic.as_deref(), agentIntent.as_deref(), invokeMode.as_deref(),
        replyTo.as_deref(), issueKey.as_deref())
}
#[tauri::command]
async fn cmd_task_action(cardId: String, action: String, state: State<'_, AppState>) -> Result<Value, String> {
    store_task_action(&state.store, &cardId, &action)
}

#[tauri::command]
async fn cmd_healthz(state: State<'_, AppState>) -> Result<Value, String> {
    let (status, body) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "GET", "/healthz", "/healthz", &Value::Null,
    ).await;
    if status != 200 { return Err(format!("healthz status {}", status)); }
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_inbox(state: State<'_, AppState>) -> Result<Value, String> {
    let (status, body) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "GET", "/v1/inbox", "/v1/inbox", &Value::Null,
    ).await;
    if status != 200 { return Err(format!("inbox status {}", status)); }
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_send_message(to: String, text: String, topic: Option<String>, state: State<'_, AppState>) -> Result<Value, String> {
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    send_message_with_effects(&state, &to, &text, topic.as_deref(), now_ms, store_send_message).await
}

/// 命令体抽成普通 async 函数，方便在真实 ControlPlaneState + 真实 ui.db 上单测。
/// `write_view` 由命令显式传入唯一视图写入口，helper 无法偷偷换成内存 Vec。
/// 放在 cmd_send_message 之后：源码级守卫按相邻 command 切分命令体，避免把它算到别的命令上。
type ViewWriter = fn(&tenon_ui_data::Store, &str, &str, Option<&str>) -> Result<Value, String>;

async fn send_message_with_effects(
    state: &AppState,
    to: &str,
    text: &str,
    topic: Option<&str>,
    now_ms: i64,
    write_view: ViewWriter,
) -> Result<Value, String> {
    // 视图写入口：命令层先经控制面做传输裁决，再显式写 ui.db；
    // viewPersisted 告诉控制面不要再写第二份，避免重复消息。
    let payload = json!({"to": to, "text": text, "topic": topic, "viewPersisted": true});
    let (status, body) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "POST", "/v1/send", "/v1/send", &payload,
    ).await;
    if status != 200 { return Err(format!("send failed ({}): {}", status, body)); }
    let mut message = write_view(&state.store, to, text, topic)?;
    // effect 链路真跑一遍；失败时 agentReply.status=failed + error，绝不谎称已回复。
    let ack: LocalAckOutcome = drive_local_ack(&state.effects.runner, &state.effects.ledger,
        to, text, now_ms)?;
    message["agentReply"] = serde_json::to_value(&ack).map_err(|e| e.to_string())?;
    Ok(message)
}

/// 插件页：列出已装插件（N1 /v1/plugins 真裁决）。
#[tauri::command]
async fn cmd_plugin_list(state: State<'_, AppState>) -> Result<Value, String> {
    let (status, body) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "GET", "/v1/plugins", "/v1/plugins", &Value::Null,
    ).await;
    if status != 200 { return Err(format!("plugin list status {}", status)); }
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

/// 插件页：启用/停用（真改 S5 插件宿主状态）。
#[tauri::command]
async fn cmd_plugin_set_enabled(plugin_id: String, enabled: bool, state: State<'_, AppState>) -> Result<Value, String> {
    let payload = json!({"pluginId": plugin_id, "enabled": enabled});
    let (status, body) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "POST", "/v1/plugin/toggle", "/v1/plugin/toggle", &payload,
    ).await;
    let value: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    if status != 200 { return Err(format!("toggle failed ({}): {}", status, body)); }
    Ok(value)
}

/// 插件页：Tauri 原生文件对话选 .ffp，再走 /v1/plugin/install。
#[tauri::command]
async fn cmd_plugin_install(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file()
        .add_filter("Tenon Plugin", &["ffp"])
        .pick_file(move |picked| { let _ = tx.send(picked); });
    let path = rx.await.map_err(|_| "文件对话已关闭".to_string())?
        .ok_or_else(|| "未选择文件（安装已取消）".to_string())?
        .to_string();
    let payload = json!({"path": path});
    let (status, body) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "POST", "/v1/plugin/install", "/v1/plugin/install", &payload,
    ).await;
    if status != 200 { return Err(format!("install failed ({}): {}", status, body)); }
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

/// 传输页：进行中传输与历史（N1 真裁决路由）。
#[tauri::command]
async fn cmd_transfers(state: State<'_, AppState>) -> Result<Value, String> {
    let (status, body) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "GET", "/v1/transfers", "/v1/transfers", &Value::Null,
    ).await;
    if status != 200 { return Err(format!("transfers status {}", status)); }
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

/// 设置页：flavor 只读展示（来自进程环境）。
#[tauri::command]
async fn cmd_flavor() -> Result<String, String> {
    Ok(flavor().id().to_string())
}

/// 样板 bot：经 S5 MessageSeam 的 message.card 产出 A2UI v0.9 card。
#[tauri::command]
async fn cmd_bot_card(to: String) -> Result<Value, String> {
    use tenon_plugins::card_contract::{build_sample_card, validate_card};
    use tenon_plugins::manifest::PluginManifest;
    use tenon_plugins::seams::{MessageOutcome, SeamHost};

    let card = build_sample_card("bot-card-demo", "榫卯助手卡片", "查看详情")
        .map_err(|e| e.to_string())?;
    validate_card(&card).map_err(|e| e.to_string())?;
    let manifest = PluginManifest::parse(
        r#"{"id":"sample-bot","name":"Sample Bot","version":"1","permissions":["message:card"],"slots":[]}"#,
    ).map_err(|e| format!("{:?}", e))?;
    let host = SeamHost::default();
    host.execute(&manifest, "message.card", &json!({"to": to, "card": card}))
        .map_err(|e| e.to_string())?;
    let produced = host.sink.take_all().into_iter().find_map(|o| match o {
        MessageOutcome::Card { card, .. } => Some(card),
        _ => None,
    }).ok_or_else(|| "MessageSeam 没有产出 card".to_string())?;
    Ok(json!({"to": to, "card": produced}))
}

/// flavor 隔离的单实例锁：两个 flavor 各自的数据目录/锁文件，绝不互相占用。
/// Drop 时删除锁文件，避免正常退出后留下陈旧锁让下次启动假红（崩溃时仍可能残留，如实标注）。
struct InstanceLock(std::path::PathBuf);

impl Drop for InstanceLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn acquire_single_instance_lock(f: tenon_control_plane::Flavor) -> std::io::Result<InstanceLock> {
    let dir = platform_data_dir(f, "runtime");
    std::fs::create_dir_all(&dir)?;
    let lock = dir.join("instance.lock");
    eprintln!("[N4A-LOCK] {}", lock.display());
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&lock) {
        Ok(_) => Ok(InstanceLock(lock)),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            format!("another {} instance is running", f.id()),
        )),
        Err(e) => Err(e),
    }
}

/// V2 spike：插件自带页面。文档由插件提供，经自定义协议交 iframe 沙箱渲染。
/// 参照 luciola-relay 的 firefly-plugin 方案（Apache/MIT 双许可）；这里只做最小协议验证。
const SPIKE_PLUGIN_PAGE: &str = r#"<!doctype html><html><head><meta charset="utf-8">
<title>任务看板</title>
<meta http-equiv="content-security-policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>
 body{font:14px/1.5 -apple-system,sans-serif;margin:0;padding:12px;background:#FAFAF8;color:#1A1C1A}
 h1{font-size:15px;margin:0 0 10px;color:#2D6A4F}
 .row{display:flex;gap:8px;align-items:center;padding:8px;border:1px solid #D4D4D0;border-radius:8px;margin:6px 0;background:#fff}
 .grow{flex:1}
 button{background:#2D6A4F;color:#fff;border:0;border-radius:6px;padding:6px 10px;cursor:pointer}
 .done{text-decoration:line-through;color:#5C5F5C}
 .muted{color:#5C5F5C;font-size:12px}
</style></head><body>
<h1>任务看板（插件自带页面）</h1>
<div id="tasks"></div>
<p class="muted" id="probe">等待宿主 init…</p>
<script>
 const tasks=[{id:'t1',text:'对齐插件槽位契约',done:false},{id:'t2',text:'审阅沙箱安全前提',done:false}];
 function render(){document.getElementById('tasks').innerHTML=tasks.map(t=>
   '<div class="row" data-id="'+t.id+'"><span class="grow '+(t.done?'done':'')+'">'+t.text+'</span>'+
   '<button data-act="toggle" data-id="'+t.id+'">'+(t.done?'重开':'完成')+'</button></div>').join('');}
 render();
 document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
   const t=tasks.find(x=>x.id===b.dataset.id);if(!t)return;t.done=!t.done;render();
   parent.postMessage({kind:'action',pluginId:'task-board',action:t.done?'task-done':'task-reopen',taskId:t.id},'*');});
 window.addEventListener('message',e=>{const m=e.data||{};if(m.kind==='init'){
   document.getElementById('probe').textContent='origin='+window.location.origin+' __TAURI__='+(typeof window.__TAURI__);
   parent.postMessage({kind:'ready',pluginId:'task-board',tauri:typeof window.__TAURI__,
     origin:window.location.origin,count:tasks.length},'*');}});
 parent.postMessage({kind:'ready',pluginId:'task-board',tauri:typeof window.__TAURI__,
   origin:window.location.origin,count:tasks.length},'*');
</script></body></html>"#;

fn plugin_page_response(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    let path = request.uri().path().trim_matches('/');
    let mut parts = path.splitn(2, '/');
    let id = parts.next().unwrap_or("");
    let rest = parts.next().unwrap_or("");
    if id == "task-board" && rest.is_empty() {
        Response::builder().status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header("x-content-type-options", "nosniff")
            .body(SPIKE_PLUGIN_PAGE.as_bytes().to_vec()).unwrap_or_else(|_| Response::new(Vec::new()))
    } else {
        Response::builder().status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(format!("plugin `{id}` not found").into_bytes()).unwrap_or_else(|_| Response::new(Vec::new()))
    }
}

fn main() {
    let f = flavor();
    let _lock = match acquire_single_instance_lock(f) { Ok(l) => l, Err(e) => {
        eprintln!("[N4A] single-instance guard: {}", e);
        std::process::exit(1);
    }};
    let port = f.control_plane_port();

    tauri::Builder::default()
        .register_uri_scheme_protocol("tenon-plugin", |_ctx, request| plugin_page_response(request))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![cmd_healthz, cmd_inbox, cmd_send_message, cmd_bot_card,
        cmd_conversations, cmd_messages, cmd_taskcards, cmd_taskcards_for_conversation,
        cmd_create_task, cmd_task_action, cmd_plugin_list, cmd_plugin_set_enabled, cmd_plugin_install, cmd_transfers, cmd_flavor])
        .setup(move |app| {
            // N1 控制面（基础路由 Rust 真裁决）+ N2 传输 + N3 平台 IO，同一进程、无 JVM。
            // ui.db 落在平台数据目录（不是 /tmp），按 flavor 隔离，见 platform_data_dir。
            let db_dir = platform_data_dir(f, "ui-data");
            std::fs::create_dir_all(&db_dir).expect("ui data dir");
            let store = Arc::new(tenon_ui_data::Store::open(&db_dir.join("ui.db")).expect("ui store"));
            let cp_state = tenon_control_plane::ControlPlaneState::new(
                f, "http://127.0.0.1:1", // agent 编排路由归插件层，N4a 不接 Kotlin
            );
            cp_state.runtime.set_ui_store(store.clone());
            // effect-store 的根目录也是宿主按 flavor 给的，Rust 不拼 home 绝对路径。
            let ledger_dir = platform_data_dir(f, "effect-ledger");
            std::fs::create_dir_all(&ledger_dir).expect("effect ledger dir");
            let effects = EffectWiring::open(store.clone(), &ledger_dir);
            let state = Arc::new(cp_state);
            app.manage(AppState { cp: state.clone(), store, effects });
            let monitor = tenon_platform_io::NetworkMonitor::new(std::time::Duration::from_secs(5));
            let mut events = monitor.subscribe();
            std::thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_multi_thread()
                    .enable_all().worker_threads(2).build().expect("tokio runtime");
                rt.block_on(async move {
                    tokio::spawn(monitor.run());
                    tokio::spawn(async move {
                        while let Ok(ev) = events.recv().await {
                            println!("[N4A-NETWORK] {:?}", ev);
                        }
                    });
                    let router = tenon_control_plane::build_router(state);
                    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await
                        .expect("control plane bind");
                    println!("[N4A] control bound {} (flavor {}, no JVM)", port, f.id());
                    axum::serve(listener, router).await.unwrap();
                });
            });

            // 托盘常驻 + 按需窗口（关窗只隐藏，托盘可重新唤出）。
            let show = MenuItem::with_id(app, "show", "Show", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let icon = tauri::include_image!("icons/tray.png");
            let _tray = TrayIconBuilder::with_id("main-tray")
                .icon(icon)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => app.exit(0),
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            // 关窗不销毁进程：托盘常驻，下次点击再显示（与旧 desktopApp 的按需窗口语义一致）。
            if let Some(window) = app.get_webview_window("main") {
                let w = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = w.hide();
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Tauri shell failed");
}

#[cfg(test)]
mod u1_command_tests {
    use super::*;
    use tenon_ui_data::{BotPlugin, Conversation};

    fn fresh_store() -> (tenon_ui_data::Store, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("u1-cmd-{}", std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        (tenon_ui_data::Store::open(&dir.join("ui.db")).unwrap(), dir)
    }

    #[test]
    fn commands_are_callable_end_to_end() {
        let (store, dir) = fresh_store();
        store.upsert_conversation(&Conversation { id: "c1".into(), kind: "group".into(),
            members: vec!["me".into()], unread: 0, last_message: "".into(), ts: 1 }).unwrap();
        store.upsert_bot_plugin(&BotPlugin { id: "bot1".into(), name: "Bot".into(),
            kind: "bot".into(), status: "enabled".into(), config: json!({}) }).unwrap();

        assert_eq!(store_list_conversations(&store).unwrap()[0]["id"], "c1");
        assert_eq!(store_list_messages(&store, "c1").unwrap().as_array().unwrap().len(), 0);
        let created = store_create_task(&store, "c1", "task title", "bot1", "group", "group", "task", Some("#bug"), Some("invoke_agent"), Some("chat"), Some("msg-0"), Some("ISSUE-1")).unwrap();
        let card_id = created["card_id"].as_str().unwrap().to_string();
        assert_eq!(store_taskcards(&store, None).unwrap().as_array().unwrap().len(), 1);
        assert_eq!(store_taskcards_for(&store, "c1").unwrap().as_array().unwrap().len(), 1);
        assert_eq!(store_list_messages(&store, "c1").unwrap().as_array().unwrap().len(), 1);
        let acted = store_task_action(&store, &card_id, "start").unwrap();
        assert_eq!(acted["status"], "doing");
        assert_eq!(acted["rev"], 2);
        // 单一源：看板与右栏同时看到同一 rev
        assert_eq!(store_taskcards(&store, None).unwrap()[0]["rev"], 2);
        assert_eq!(store_taskcards_for(&store, "c1").unwrap()[0]["rev"], 2);
        // 坏 action 必须红
        assert!(store_task_action(&store, &card_id, "bogus").is_err());
        std::fs::remove_dir_all(dir).ok();
    }
}

#[cfg(test)]
mod desktop_effect_wiring_tests {
    use super::*;
    use effect_wiring::{EffectWiring, REPLY_KIND, TITLE_MARKER};

    struct TestDir(std::path::PathBuf);

    impl TestDir {
        fn new() -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("desk-cmd-{nanos}"));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            effect_store::remove_tree_no_follow(&self.0);
        }
    }

    #[tokio::test]
    async fn send_command_writes_card_readable_by_board_and_side_panel() {
        let dir = TestDir::new();
        let db = dir.0.join("ui.db");
        let store = Arc::new(tenon_ui_data::Store::open(&db).unwrap());
        store.upsert_conversation(&tenon_ui_data::Conversation {
            id: "c-cmd".into(), kind: "single".into(), members: vec![], unread: 0,
            last_message: String::new(), ts: 1,
        }).unwrap();
        let cp = tenon_control_plane::ControlPlaneState::new(
            tenon_control_plane::Flavor::Debug, "http://127.0.0.1:1");
        cp.runtime.set_ui_store(store.clone());
        let effects = EffectWiring::open(store.clone(), &dir.0.join("ledger"));
        let app_state = AppState { cp: Arc::new(cp), store: store.clone(), effects };

        // 这就是 cmd_send_message 的完整命令体（State 换成直接引用）。
        let out = send_message_with_effects(&app_state, "c-cmd", "fix login now",
            None, 123, store_send_message).await.unwrap();
        assert_eq!(out["agentReply"]["status"], "delivered", "{out}");
        assert_eq!(out["agentReply"]["reply_kind"], REPLY_KIND);
        assert_eq!(out["agentReply"]["cards_created"], 1);
        eprintln!("WIRE cmd first: agentReply={}", out["agentReply"]);

        // 真 sqlite 读回 + 命令读回：看板与右栏都必须看到这一张。
        let conn = rusqlite::Connection::open(&db).unwrap();
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM task_cards", [], |r| r.get(0)).unwrap();
        let row: (String, String, String, String, String) = conn.query_row(
            "SELECT card_id,title,status,issue_key,source_conversation_id FROM task_cards LIMIT 1",
            [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap();
        eprintln!("WIRE sqlite: count={} card_id={} title={} status={} issue_key={} conv={}",
            n, row.0, row.1, row.2, row.3, row.4);
        assert_eq!(n, 1, "sqlite task_cards 必须有一张真卡");
        let board = store_taskcards(&store, None).unwrap();
        let side = store_taskcards_for(&store, "c-cmd").unwrap();
        assert_eq!(board.as_array().unwrap().len(), 1);
        assert_eq!(side.as_array().unwrap().len(), 1);
        assert_eq!(board[0], side[0], "看板与右栏是同一张卡");
        assert!(side[0]["title"].as_str().unwrap().starts_with(TITLE_MARKER),
            "卡标题必须自带本地确定性标识");

        // 重发同一条消息：消息可再落一条，但卡不重复建。
        let replay = send_message_with_effects(&app_state, "c-cmd", "fix login now",
            None, 456, store_send_message).await.unwrap();
        assert_eq!(replay["agentReply"]["status"], "replay", "{replay}");
        assert_eq!(replay["agentReply"]["cards_created"], 0);
        let n2: i64 = conn.query_row("SELECT COUNT(*) FROM task_cards", [], |r| r.get(0)).unwrap();
        eprintln!("WIRE replay: agentReply={} sqlite_cards={} decisions={}",
            replay["agentReply"], n2, app_state.effects.ledger.state().decision_count);
        assert_eq!(n2, 1, "重放不得重复建卡");
        assert_eq!(store_taskcards(&store, None).unwrap().as_array().unwrap().len(), 1);
        assert_eq!(app_state.effects.ledger.state().decision_count, 1);
    }
}

#[cfg(test)]
mod view_store_invariant_tests {

    /// 命令层静态判据：凡是视图写命令（消息/卡），必须显式写 ui-data Store；
    /// 禁止只写内存 Vec 或只经控制面转发就算"已送达"。
    fn validate(main_src: &str, native_src: &str) -> Vec<String> {
        let mut issues = Vec::new();
        // 测试模块里的注入夹具不是生产 command，先截掉再扫。
        let main_src = main_src.split("#[cfg(test)]").next().unwrap_or(main_src);
        let mut rest = main_src;
        while let Some(at) = rest.find("#[tauri::command]") {
            rest = &rest[at + "#[tauri::command]".len()..];
            let fn_at = match rest.find("async fn cmd_") { Some(i) => i, None => break };
            rest = &rest[fn_at..];
            let name_end = rest.find('(').unwrap_or(rest.len());
            let name = &rest[..name_end].trim_start_matches("async fn ").trim();
            let next = rest.find("#[tauri::command]").unwrap_or(rest.len());
            let body = &rest[..next];
            let is_view_write = name.contains("send") || name.contains("create_task")
                || name.contains("task_action") || body.contains("\"/v1/send\"");
            let is_view_read = matches!(*name, "cmd_messages" | "cmd_taskcards"
                | "cmd_taskcards_for_conversation" | "cmd_conversations");
            if is_view_write && !body.contains("store_send_message") && !body.contains("store_create_task")
                && !body.contains("store_task_action") {
                issues.push(format!("{} 写视图却未落 ui-data Store（内存 Vec / 转发不算）", name));
            }
            if is_view_read && !body.contains("state.store") {
                issues.push(format!("{} 读视图却没从 state.store 读", name));
            }
            if body.contains("state.messages") || body.contains("state.cp.runtime.messages") {
                issues.push(format!("{} 直接碰内存消息 Vec，视图源必须是 Store", name));
            }
        }
        let send_branch = native_src.split("(\"POST\", \"/v1/send\")").nth(1).unwrap_or("");
        if !send_branch.contains("ui_store") || !send_branch.contains("append_message") {
            issues.push("/v1/send 未把出站消息落 ui_store（直连 HTTP 调用方会静默丢消息）".into());
        }
        issues
    }

    #[test]
    fn command_layer_sources_match_view_store() {
        let main_src = std::fs::read_to_string(format!("{}/src/main.rs", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let native_src = std::fs::read_to_string(format!("{}/../crates/control-plane/src/native.rs", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let issues = validate(&main_src, &native_src);
        assert!(issues.is_empty(), "{:?}", issues);
    }

    #[test]
    fn invariant_self_test_rejects_route_without_store_write() {
        let main_src = std::fs::read_to_string(format!("{}/src/main.rs", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let native_src = std::fs::read_to_string(format!("{}/../crates/control-plane/src/native.rs", env!("CARGO_MANIFEST_DIR"))).unwrap();
        // 反向注入：控制面 /v1/send 分支不再写 ui_store（只回 ok），守卫必须红。
        let bad_native = native_src.replace("append_message", "noop_message");
        let found = validate(&main_src, &bad_native);
        assert!(found.iter().any(|i| i.contains("/v1/send")), "{:?}", found);
        assert!(validate(&main_src, &native_src).is_empty());
    }

    #[test]
    fn invariant_self_test_rejects_memory_only_command() {
        let main_src = std::fs::read_to_string(format!("{}/src/main.rs", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let native_src = std::fs::read_to_string(format!("{}/../crates/control-plane/src/native.rs", env!("CARGO_MANIFEST_DIR"))).unwrap();
        // 反向注入：新增一个只写内存、转发 /v1/send 却不写 Store 的假 command 必须判红。
        let marker = "#[tauri";
        let injected = format!(r#"
{}::command]
async fn cmd_fake_send(state: State<'_, AppState>) -> Result<Value, String> {{
    let (_, _) = tenon_control_plane::native::dispatch(
        &state.cp.runtime, "POST", "/v1/send", "/v1/send", &Value::Null).await;
    Ok(json!({{"ok": true}}))
}}
"#, marker);
        let cut = main_src.find("#[cfg(test)]").unwrap_or(main_src.len());
        let bad = format!("{}{}{}", &main_src[..cut], injected, &main_src[cut..]);
        let found = validate(&bad, &native_src);
        assert!(found.iter().any(|i| i.contains("cmd_fake_send")), "{:?}", found);
        assert!(validate(&main_src, &native_src).is_empty());
    }
}
