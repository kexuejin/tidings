//! Seam 按名代理 + 逐调用校验。移植自 luciola-relay plugins/seams.rs 的纪律：
//! permissions 不是安全边界，真正的门在每一次 call 上；信任类宿主能力永不进 Seam。

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::manifest::{ManifestError, PluginManifest, NEVER_IN_SEAM};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SeamError {
    ForbiddenCall(String),
    PermissionDenied { plugin: String, permission: String },
    NotFound(String),
    BadArgs(String),
    NotImplemented(String),
}

/// seam 名 → 所需权限。这张表就是"命令收敛成 Seam 代理"的单一来源。
pub const SEAM_PERMISSIONS: &[(&str, &str)] = &[
    ("net.fetch", "network:fetch"),
    ("net.extract_article", "network:extract"),
    ("ai.complete", "ai:complete"),
    ("ui.render", "ui:render"),
    ("storage.read", "storage"),
    ("storage.write", "storage"),
    ("files.write", "files:write"),
    ("message.send", "message:send"),
    ("message.card", "message:card"),
];


impl std::fmt::Display for SeamError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SeamError::ForbiddenCall(c) => write!(f, "forbidden host-only call: {}", c),
            SeamError::PermissionDenied { plugin, permission } =>
                write!(f, "plugin `{}` lacks permission `{}`", plugin, permission),
            SeamError::NotFound(c) => write!(f, "unknown seam: {}", c),
            SeamError::BadArgs(m) => write!(f, "bad seam args: {}", m),
            SeamError::NotImplemented(c) => write!(f, "seam `{}` is declared but not implemented", c),
        }
    }
}

pub fn required_permission(call: &str) -> Option<&'static str> {
    SEAM_PERMISSIONS.iter().find(|(c, _)| *c == call).map(|(_, p)| *p)
}

/// MessageSeam 的产出：bot 发消息 / 产 A2UI card。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MessageOutcome {
    Message { to: String, text: String },
    Card { to: String, card: String },
}

#[derive(Debug, Clone)]
pub struct MessageSink {
    outcomes: Arc<Mutex<Vec<MessageOutcome>>>,
}

impl Default for MessageSink { fn default() -> Self { Self { outcomes: Arc::new(Mutex::new(Vec::new())) } } }

impl MessageSink {
    pub fn take_all(&self) -> Vec<MessageOutcome> {
        self.outcomes.lock().unwrap().drain(..).collect()
    }
    pub fn count(&self) -> usize { self.outcomes.lock().unwrap().len() }
}

/// 全部 seam 调用的统一执行器。逐调用查权限，不信任 manifest 声明本身。
#[derive(Debug, Clone)]
pub struct SeamHost {
    pub sink: MessageSink,
    calls: Arc<Mutex<Vec<String>>>,
}

impl Default for SeamHost { fn default() -> Self { Self { sink: MessageSink::default(), calls: Arc::new(Mutex::new(Vec::new())) } } }

impl SeamHost {
    pub fn call_log(&self) -> Vec<String> { self.calls.lock().unwrap().clone() }

    pub fn execute(&self, plugin: &PluginManifest, call: &str, args: &Value) -> Result<Value, SeamError> {
        // 第一道：宿主级禁区，无论 manifest 怎么写都拒。
        if NEVER_IN_SEAM.contains(&call) {
            return Err(SeamError::ForbiddenCall(format!("{} is a host-only trust action", call)));
        }
        self.calls.lock().unwrap().push(format!("{}:{}", plugin.id, call));

        let permission = required_permission(call)
            .ok_or_else(|| SeamError::NotFound(format!("unknown seam {}", call)))?;
        if !plugin.has_permission(permission) {
            return Err(SeamError::PermissionDenied {
                plugin: plugin.id.clone(), permission: permission.to_string(),
            });
        }

        match call {
            "message.send" => {
                let to = args.get("to").and_then(Value::as_str).unwrap_or("");
                let text = args.get("text").and_then(Value::as_str).unwrap_or("");
                if to.is_empty() || text.is_empty() { return Err(SeamError::BadArgs("to/text required".into())); }
                self.sink.outcomes.lock().unwrap().push(MessageOutcome::Message { to: to.into(), text: text.into() });
                Ok(json!({"ok": true, "kind": "message"}))
            }
            "message.card" => {
                let to = args.get("to").and_then(Value::as_str).unwrap_or("");
                let card = args.get("card").and_then(Value::as_str).unwrap_or("");
                if to.is_empty() || card.is_empty() { return Err(SeamError::BadArgs("to/card required".into())); }
                self.sink.outcomes.lock().unwrap().push(MessageOutcome::Card { to: to.into(), card: card.into() });
                Ok(json!({"ok": true, "kind": "card"}))
            }
            // 未接入的 seam 必须 fail-closed：声明了权限不等于真的做了 IO。
            _ => Err(SeamError::NotImplemented(call.to_string())),
        }
    }
}

impl From<SeamError> for ManifestError {
    fn from(e: SeamError) -> Self { ManifestError::Invalid(format!("seam: {:?}", e)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plugin() -> PluginManifest {
        PluginManifest::parse(r#"{"id":"sample","name":"S","version":"1","permissions":["ui:render","message:card","network:fetch"],"slots":["quick-card"]}"#).unwrap()
    }

    #[test]
    fn unauthorized_seam_call_is_refused() {
        let host = SeamHost::default();
        let err = host.execute(&plugin(), "message.send", &json!({"to":"n1","text":"hi"})).unwrap_err();
        assert_eq!(err, SeamError::PermissionDenied { plugin: "sample".into(), permission: "message:send".into() });
        assert_eq!(host.sink.count(), 0, "越权调用不得产生任何副作用");
    }

    #[test]
    fn trust_actions_are_never_reachable_through_seam() {
        let host = SeamHost::default();
        for call in NEVER_IN_SEAM {
            let err = host.execute(&plugin(), call, &json!({})).unwrap_err();
            assert!(matches!(err, SeamError::ForbiddenCall(_)), "{} must be forbidden", call);
        }
    }

    #[test]
    fn unimplemented_seam_fails_closed() {
        let host = SeamHost::default();
        let err = host.execute(&plugin(), "net.fetch", &json!({"url":"https://example.test"})).unwrap_err();
        assert_eq!(err, SeamError::NotImplemented("net.fetch".into()));
    }

    #[test]
    fn message_seam_sends_and_produces_card() {
        let host = SeamHost::default();
        let m = plugin();
        host.execute(&m, "message.card", &json!({"to":"n1","card":"{\"type\":\"note\"}"})).unwrap();
        assert_eq!(host.sink.take_all(), vec![MessageOutcome::Card { to: "n1".into(), card: "{\"type\":\"note\"}".into() }]);
    }
}
