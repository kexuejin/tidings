//! 事件总线：按 manifest.events 订阅（含 mime 通配），发布只投递给声明过的插件。

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde_json::Value;

use crate::manifest::{topic_matches, PluginManifest};

#[derive(Debug, Default)]
pub struct EventBus {
    subscriptions: Mutex<BTreeMap<String, Vec<String>>>,
    delivered: Mutex<Vec<(String, String, Value)>>,
}

impl EventBus {
    pub fn subscribe(&self, plugin: &PluginManifest) {
        let mut guard = self.subscriptions.lock().unwrap();
        for topic in &plugin.events {
            guard.entry(topic.clone()).or_default().push(plugin.id.clone());
        }
    }

    pub fn publish(&self, topic: &str, payload: Value) -> Vec<String> {
        let targets: Vec<String> = {
            let guard = self.subscriptions.lock().unwrap();
            guard.iter()
                .filter(|(pattern, _)| topic_matches(pattern, topic))
                .flat_map(|(_, ids)| ids.iter().cloned())
                .collect()
        };
        let mut out = self.delivered.lock().unwrap();
        for id in &targets { out.push((id.clone(), topic.to_string(), payload.clone())); }
        targets
    }

    pub fn delivered(&self) -> Vec<(String, String, Value)> { self.delivered.lock().unwrap().clone() }

    pub fn clear(&self) {
        self.delivered.lock().unwrap().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_subscribers_receive_and_mime_wildcard_matches() {
        let sub = PluginManifest::parse(r#"{"id":"sub","name":"S","version":"1","events":["mime:text/*"]}"#).unwrap();
        let other = PluginManifest::parse(r#"{"id":"other","name":"O","version":"1","events":["content:image"]}"#).unwrap();
        let bus = EventBus::default();
        bus.subscribe(&sub);
        bus.subscribe(&other);
        assert_eq!(bus.publish("mime:text/plain", serde_json::json!({"x":1})), vec!["sub"]);
        assert!(bus.publish("mime:image/png", serde_json::json!({})).is_empty());
        assert_eq!(bus.delivered().len(), 1);
    }
}
