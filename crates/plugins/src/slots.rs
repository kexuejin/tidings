//! slot 注册与 Disposer：逆序、幂等释放。移植自 luciola-relay 的生命周期纪律：
//! dispose 之前只清 innerHTML 会留下 N 个 document 监听器，重绘累积。

use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlotRegistration {
    pub plugin_id: String,
    pub slot: String,
    pub effect: String,
}

#[derive(Clone)]
pub struct Disposer {
    inner: Arc<Mutex<Option<Vec<Box<dyn FnOnce() + Send>>>>>,
}

impl std::fmt::Debug for Disposer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let n = self.inner.lock().unwrap().as_ref().map(|v| v.len()).unwrap_or(0);
        write!(f, "Disposer(pending={})", n)
    }
}

impl Disposer {
    pub fn new() -> Self { Self { inner: Arc::new(Mutex::new(Some(Vec::new()))) } }

    pub fn push<F: FnOnce() + Send + 'static>(&self, cleanup: F) {
        if let Some(v) = self.inner.lock().unwrap().as_mut() { v.push(Box::new(cleanup)); }
    }

    /// 逆序释放，且只执行一次（幂等）。第二次调用什么都不做。
    pub fn dispose(&self) -> usize {
        let mut guard = self.inner.lock().unwrap();
        let Some(tasks) = guard.take() else { return 0 };
        let count = tasks.len();
        for task in tasks.into_iter().rev() { task(); }
        count
    }

    pub fn pending(&self) -> usize {
        self.inner.lock().unwrap().as_ref().map(|v| v.len()).unwrap_or(0)
    }
}

impl Default for Disposer { fn default() -> Self { Self::new() } }

#[derive(Debug, Default)]
pub struct SlotRegistry {
    rows: Mutex<Vec<SlotRegistration>>,
    pub disposer: Disposer,
}

impl SlotRegistry {
    pub fn register(&self, plugin_id: &str, slot: &str, effect: &str, cleanup: impl FnOnce() + Send + 'static) {
        self.rows.lock().unwrap().push(SlotRegistration {
            plugin_id: plugin_id.into(), slot: slot.into(), effect: effect.into(),
        });
        self.disposer.push(cleanup);
    }

    pub fn list(&self) -> Vec<SlotRegistration> { self.rows.lock().unwrap().clone() }

    pub fn for_plugin(&self, plugin_id: &str) -> Vec<SlotRegistration> {
        self.list().into_iter().filter(|r| r.plugin_id == plugin_id).collect()
    }

    pub fn clear_registrations(&self) { self.rows.lock().unwrap().clear(); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disposer_runs_in_reverse_order_and_only_once() {
        let d = Disposer::new();
        let order = Arc::new(Mutex::new(Vec::new()));
        for i in 0..3 {
            let o = order.clone();
            d.push(move || o.lock().unwrap().push(i));
        }
        assert_eq!(d.dispose(), 3);
        assert_eq!(*order.lock().unwrap(), vec![2, 1, 0]);
        assert_eq!(d.dispose(), 0, "二次 dispose 必须幂等");
        assert_eq!(*order.lock().unwrap(), vec![2, 1, 0]);
    }

    #[test]
    fn slot_registry_tracks_effects() {
        let r = SlotRegistry::default();
        r.register("p1", "quick-card", "effect", || {});
        r.register("p1", "settings-view", "on", || {});
        r.register("p2", "quick-card", "interval", || {});
        assert_eq!(r.for_plugin("p1").len(), 2);
        assert_eq!(r.list().len(), 3);
        assert_eq!(r.disposer.dispose(), 3);
    }
}
