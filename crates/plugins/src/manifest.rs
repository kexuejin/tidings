//! PluginManifest 校验：未知 permission/event/slot 加载期拒绝。
//! 移植自 luciola-relay plugins/mod.rs（KNOWN_* + parse/validate）。

use serde::{Deserialize, Serialize};

/// 已知权限词表。permissions 只是"用户安装前看到的能力声明"，**不是安全边界**；
/// 真正的执行点在 Seam 的逐调用校验与 worker 沙箱里。
pub const KNOWN_PERMISSIONS: &[&str] = &[
    "network:fetch", "network:extract", "ai:complete", "clipboard:write",
    "storage", "ui:render", "relay:push", "files:write",
    "agents:probe", "agents:run", "memory:read", "memory:write",
    "message:send", "message:card",
];

pub const KNOWN_EVENTS: &[&str] = &[
    "clipboard:text", "clipboard:url", "file-received", "notification-received",
    "peer-online", "content:text", "content:url", "content:image", "content:file",
];

pub const KNOWN_SLOTS: &[&str] = &["quick-card", "drawer-panel", "settings-view", "page"];

/// 永不进 Seam 的宿主能力：信任只能由本机用户写入，插件不得代用户点批准。
pub const NEVER_IN_SEAM: &[&str] = &["approve_pairing", "revoke_trust"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PluginType {
    #[default]
    Processor,
    Tool,
    AgentProvider,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub events: Vec<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub slots: Vec<String>,
    #[serde(default, rename = "type")]
    pub plugin_type: PluginType,
    #[serde(default)]
    pub type_explicit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestError {
    Invalid(String),
}

impl std::fmt::Display for ManifestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self { ManifestError::Invalid(s) => write!(f, "manifest invalid: {}", s) }
    }
}

impl std::error::Error for ManifestError {}

pub fn is_known_event(event: &str) -> bool {
    if KNOWN_EVENTS.contains(&event) { return true; }
    if let Some(pattern) = event.strip_prefix("mime:") {
        if let Some((ty, sub)) = pattern.split_once('/') {
            return !ty.is_empty()
                && ty.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                && (sub == "*" || sub.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '+'));
        }
    }
    false
}

impl PluginManifest {
    pub fn parse(json: &str) -> Result<Self, ManifestError> {
        let raw: serde_json::Value = serde_json::from_str(json)
            .map_err(|e| ManifestError::Invalid(format!("bad json: {}", e)))?;
        let mut m: PluginManifest = serde_json::from_value(raw.clone())
            .map_err(|e| ManifestError::Invalid(format!("bad shape: {}", e)))?;
        m.type_explicit = raw.as_object()
            .map(|o| o.contains_key("type")).unwrap_or(false);
        if !m.type_explicit && m.has_slot("page") { m.plugin_type = PluginType::Tool; }
        Self::validate(&m)?;
        Ok(m)
    }

    fn validate(m: &Self) -> Result<(), ManifestError> {
        let bad = |s: String| Err(ManifestError::Invalid(s));
        if m.id.is_empty() || !m.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
            return bad(format!("id `{}` must be lowercase ascii [a-z0-9-]", m.id));
        }
        if m.version.is_empty() { return bad("version is required".into()); }
        for p in &m.permissions {
            if NEVER_IN_SEAM.contains(&p.as_str()) {
                return bad(format!("permission `{p}` is a host-only trust action and cannot be declared"));
            }
            if !KNOWN_PERMISSIONS.contains(&p.as_str()) {
                return bad(format!("unknown permission `{p}` (known: {:?})", KNOWN_PERMISSIONS));
            }
        }
        for e in &m.events {
            if !is_known_event(e) { return bad(format!("unknown event `{e}`")); }
        }
        for s in &m.slots {
            if !KNOWN_SLOTS.contains(&s.as_str()) { return bad(format!("unknown slot `{s}`")); }
        }
        match (m.plugin_type, m.has_slot("page")) {
            (PluginType::Tool, false) => return bad(format!("plugin `{}` is a tool but declares no `page` slot", m.id)),
            (PluginType::Processor, true) => return bad(format!("plugin `{}` is a processor but declares the `page` slot", m.id)),
            _ => {}
        }
        Ok(())
    }

    pub fn has_permission(&self, p: &str) -> bool { self.permissions.iter().any(|x| x == p) }
    pub fn has_slot(&self, s: &str) -> bool { self.slots.iter().any(|x| x == s) }
}

/// 事件主题匹配：精确匹配固定词表，`mime:<type>/*` 对 mime 命名空间做通配。
pub fn topic_matches(event: &str, topic: &str) -> bool {
    if event == topic { return true; }
    let (et, es) = match event.strip_prefix("mime:").and_then(|e| e.split_once('/')) { Some(v) => v, None => return false };
    let (tt, ts) = match topic.strip_prefix("mime:").and_then(|t| t.split_once('/')) { Some(v) => v, None => return false };
    et.eq_ignore_ascii_case(tt) && (es == "*" || es == ts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> &'static str {
        r#"{"id":"demo-plugin","name":"Demo","version":"1.0.0","permissions":["ui:render","message:card"],"events":["content:text"],"slots":["quick-card"]}"#
    }

    #[test]
    fn valid_manifest_parses() {
        let m = PluginManifest::parse(good()).unwrap();
        assert_eq!(m.id, "demo-plugin");
        assert!(m.has_permission("message:card"));
        assert_eq!(m.plugin_type, PluginType::Processor);
    }

    #[test]
    fn unknown_permission_event_slot_are_rejected_at_load() {
        let cases = [
            r#"{"id":"demo-plugin","name":"D","version":"1","permissions":["nope:x"]}"#,
            r#"{"id":"demo-plugin","name":"D","version":"1","events":["bogus"]}"#,
            r#"{"id":"demo-plugin","name":"D","version":"1","slots":["bogus"]}"#,
            r#"{"id":"BAD-ID","name":"D","version":"1"}"#,
        ];
        for c in cases { assert!(PluginManifest::parse(c).is_err(), "must reject: {}", c); }
    }

    #[test]
    fn trust_actions_never_in_manifest() {
        for p in NEVER_IN_SEAM {
            let json = format!(r#"{{"id":"p","name":"P","version":"1","permissions":["{}"]}}"#, p);
            assert!(PluginManifest::parse(&json).is_err(), "{} must never be declarable", p);
        }
    }

    #[test]
    fn mime_topic_wildcard_works() {
        assert!(topic_matches("mime:text/*", "mime:text/plain"));
        assert!(!topic_matches("mime:text/*", "mime:image/png"));
        assert!(topic_matches("content:text", "content:text"));
    }
}
