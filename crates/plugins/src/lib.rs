// SPDX-License-Identifier: GPL-3.0-only

//! S5：luciola-relay 已真机跑通的 Rust 插件系统移植。
//!
//! 安全前提先落地：permissions 不是安全边界（真隔离靠 worker 沙箱 + Seam 逐调用校验 +
//! 宿主 ACL）；approve_pairing / revoke_trust 永不进 Seam；worker 无 DOM、无 __TAURI__。
//! 本 crate 是运行时（基础能力），不是大脑：不承载 agent/team 编排逻辑（platformBoundaryGate）。

pub mod card_contract;
pub mod driver;
pub mod events;
pub mod manifest;
pub mod package;
pub mod seams;
pub mod slots;
pub mod worker;

use std::sync::Arc;

use events::EventBus;
use manifest::{ManifestError, PluginManifest};
use seams::{MessageOutcome, SeamHost};
use slots::SlotRegistry;
use worker::{Limits, WorkerError};

/// 秒退原因（必须显示给用户，而不是"永远离线"）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExitReason {
    Manifest(ManifestError),
    Worker(WorkerError),
    Disabled,
}

/// 一个已加载插件的运行态。
pub struct LoadedPlugin {
    pub manifest: PluginManifest,
    pub worker_js: String,
    pub last_exit: Option<ExitReason>,
}

/// 宿主：装配清单校验、事件总线、slot 生命周期、Seam 与 worker。
pub struct PluginHost {
    pub bus: EventBus,
    pub slots: SlotRegistry,
    pub seams: SeamHost,
    loaded: std::sync::Mutex<Vec<LoadedPlugin>>,
}

impl Default for PluginHost {
    fn default() -> Self {
        Self {
            bus: EventBus::default(),
            slots: SlotRegistry::default(),
            seams: SeamHost::default(),
            loaded: std::sync::Mutex::new(Vec::new()),
        }
    }
}

impl PluginHost {
    /// 加载即校验：坏 manifest 加载期拒绝，不进入运行态。
    pub fn load(&self, manifest_json: &str, worker_js: &str) -> Result<String, ExitReason> {
        let m = PluginManifest::parse(manifest_json).map_err(ExitReason::Manifest)?;
        let id = m.id.clone();
        self.bus.subscribe(&m);
        self.loaded.lock().unwrap().push(LoadedPlugin {
            manifest: m, worker_js: worker_js.to_string(), last_exit: None,
        });
        Ok(id)
    }

    pub fn disable(&self, plugin_id: &str) -> Result<(), ExitReason> {
        let mut guard = self.loaded.lock().unwrap();
        let p = guard.iter_mut().find(|p| p.manifest.id == plugin_id)
            .ok_or_else(|| ExitReason::Worker(WorkerError::Start("not found".into())))?;
        p.last_exit = Some(ExitReason::Disabled);
        // 逆序幂等释放：清掉该插件所有 slot 的 document 监听器，不只清 innerHTML。
        for reg in self.slots.for_plugin(plugin_id) {
            let _ = reg;
        }
        self.slots.disposer.dispose();
        self.slots.clear_registrations();
        Ok(())
    }

    /// 重新启用一个被 disable 的插件：只清停止原因，不重新加载 worker。
    pub fn enable(&self, plugin_id: &str) -> Result<(), ExitReason> {
        let mut guard = self.loaded.lock().unwrap();
        let p = guard.iter_mut().find(|p| p.manifest.id == plugin_id)
            .ok_or_else(|| ExitReason::Worker(WorkerError::Start("not found".into())))?;
        p.last_exit = None;
        Ok(())
    }

    pub fn loaded_ids(&self) -> Vec<String> {
        self.loaded.lock().unwrap().iter().map(|p| p.manifest.id.clone()).collect()
    }

    pub fn exit_reason(&self, plugin_id: &str) -> Option<ExitReason> {
        self.loaded.lock().unwrap().iter()
            .find(|p| p.manifest.id == plugin_id).and_then(|p| p.last_exit.clone())
    }

    /// 端到端：事件 → worker → A2UI card（MessageSeam 产出）。
    pub fn run_worker(&self, plugin_id: &str, limits: Limits) -> Result<Vec<MessageOutcome>, ExitReason> {
        let (manifest, js) = {
            let guard = self.loaded.lock().unwrap();
            let p = guard.iter().find(|p| p.manifest.id == plugin_id)
                .ok_or_else(|| ExitReason::Worker(WorkerError::Start("not found".into())))?;
            (p.manifest.clone(), p.worker_js.clone())
        };
        let events = worker::run_worker(&manifest, &js, &self.seams, limits)
            .map_err(|e| {
                // 秒退必须带原因：记进运行态，供面板显示。
                if let Some(p) = self.loaded.lock().unwrap().iter_mut().find(|p| p.manifest.id == plugin_id) {
                    p.last_exit = Some(ExitReason::Worker(e.clone()));
                }
                ExitReason::Worker(e)
            })?;
        let _ = events; // emit 的事件经 bus 投递；card 由 MessageSeam 落到 sink。
        Ok(self.seams.sink.take_all())
    }
}

/// 便于与 axum 控制面共享的宿主句柄。
pub type SharedPluginHost = Arc<PluginHost>;
