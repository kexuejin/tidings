// SPDX-License-Identifier: GPL-3.0-only

//! A2UI v0.9 card 契约的**唯一权威源**（Rust 产 = Web 消费）。
//!
//! card 字符串是 JSON 数组，元素为：
//!   {"version":"v0.9","createSurface":{"surfaceId":...,"catalogId":...}}
//!   {"version":"v0.9","updateComponents":{"surfaceId":...,"components":[{id,component,...}]}}
//!   {"version":"v0.9","updateDataModel":{"surfaceId":...,"path":"/","value":{...}}}
//! 组件用邻接表（children 引用其他组件 id），不能有孤儿引用/重复 id。

use std::collections::HashSet;

use serde_json::{json, Value};

/// CARD_BYTES：协议侧单卡上限，超限**拒绝**不截断（与 core/protocol/Card 同源口径）。
pub const CARD_BYTES: usize = 24 * 1024;

/// 自定义 catalog id：agent 只能用我们注册的组件集与设计系统。
pub const CATALOG_ID: &str = "https://tenon.app/catalogs/relay-v0.9.json";
pub const PROTOCOL_VERSION: &str = "v0.9";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CardError {
    TooLarge { bytes: usize, limit: usize },
    NotArray,
    Empty,
    BadEnvelope(String),
    UnknownCatalog(String),
    DuplicateComponentId(String),
    DanglingReference(String),
    MissingSurface,
    SurfaceMismatch,
}

impl std::fmt::Display for CardError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge { bytes, limit } => write!(f, "card {}B exceeds CARD_BYTES {}", bytes, limit),
            Self::NotArray => write!(f, "card must be a JSON array of A2UI v0.9 messages"),
            Self::Empty => write!(f, "card has no messages"),
            Self::BadEnvelope(m) => write!(f, "bad A2UI message envelope: {}", m),
            Self::UnknownCatalog(c) => write!(f, "unknown catalog: {}", c),
            Self::DuplicateComponentId(id) => write!(f, "duplicate component id: {}", id),
            Self::DanglingReference(id) => write!(f, "dangling component reference: {}", id),
            Self::MissingSurface => write!(f, "createSurface missing"),
            Self::SurfaceMismatch => write!(f, "message surfaceId differs from createSurface"),
        }
    }
}

/// 构造一个样板 bot 卡片：列表 + 文本 + 按钮，全部来自自定义 catalog。
pub fn build_sample_card(surface_id: &str, title: &str, button: &str) -> Result<String, CardError> {
    let messages = vec![
        json!({"version": PROTOCOL_VERSION, "createSurface": {
            "surfaceId": surface_id, "catalogId": CATALOG_ID
        }}),
        json!({"version": PROTOCOL_VERSION, "updateComponents": {"surfaceId": surface_id,
            "components": [
                {"id": "root", "component": "RelayList", "children": ["title", "action"]},
                {"id": "title", "component": "RelayText", "text": title},
                {"id": "action", "component": "RelayButton", "label": button}
            ]
        }}),
        json!({"version": PROTOCOL_VERSION, "updateDataModel": {"surfaceId": surface_id,
            "path": "/", "value": {"title": title}}
        }),
    ];
    let text = serde_json::to_string(&messages).expect("json");
    validate_card(&text)?;
    Ok(text)
}

/// 校验 card 字符串；任何坏格式都返回 Err，调用方必须出兜底卡而不是空白。
pub fn validate_card(card: &str) -> Result<(), CardError> {
    if card.len() > CARD_BYTES {
        return Err(CardError::TooLarge { bytes: card.len(), limit: CARD_BYTES });
    }
    let messages: Vec<Value> = serde_json::from_str(card).map_err(|e| CardError::BadEnvelope(e.to_string()))?;
    if messages.is_empty() { return Err(CardError::Empty); }

    let mut surface: Option<String> = None;
    let mut ids: HashSet<String> = HashSet::new();
    let mut children: Vec<(String, Vec<String>)> = Vec::new();

    for msg in &messages {
        let version = msg.get("version").and_then(Value::as_str)
            .ok_or_else(|| CardError::BadEnvelope("missing version".into()))?;
        if version != PROTOCOL_VERSION {
            return Err(CardError::BadEnvelope(format!("unsupported version {}", version)));
        }
        let keys: Vec<&str> = msg.as_object().unwrap().keys()
            .filter(|k| *k != "version").map(String::as_str).collect();
        if keys.len() != 1 || !["createSurface", "updateComponents", "updateDataModel"].contains(&keys[0]) {
            return Err(CardError::BadEnvelope(format!("expected one A2UI operation, got {:?}", keys)));
        }
        match keys[0] {
            "createSurface" => {
                let cs = &msg["createSurface"];
                let sid = cs.get("surfaceId").and_then(Value::as_str)
                    .ok_or_else(|| CardError::BadEnvelope("createSurface.surfaceId".into()))?;
                if surface.is_some() { return Err(CardError::BadEnvelope("more than one createSurface".into())); }
                let catalog = cs.get("catalogId").and_then(Value::as_str)
                    .ok_or_else(|| CardError::BadEnvelope("createSurface.catalogId".into()))?;
                if catalog != CATALOG_ID { return Err(CardError::UnknownCatalog(catalog.into())); }
                surface = Some(sid.to_string());
            }
            "updateComponents" | "updateDataModel" => {
                let sid = msg[keys[0]].get("surfaceId").and_then(Value::as_str)
                    .ok_or_else(|| CardError::BadEnvelope(format!("{}.surfaceId", keys[0])))?
                    .to_string();
                if surface.as_ref() != Some(&sid) { return Err(CardError::SurfaceMismatch); }
                if keys[0] == "updateComponents" {
                    let comps = msg["updateComponents"]["components"].as_array()
                        .ok_or_else(|| CardError::BadEnvelope("components must be array".into()))?;
                    for c in comps {
                        let id = c.get("id").and_then(Value::as_str)
                            .ok_or_else(|| CardError::BadEnvelope("component id".into()))?;
                        if !ids.insert(id.to_string()) { return Err(CardError::DuplicateComponentId(id.into())); }
                        let refs: Vec<String> = c.get("children").and_then(Value::as_array)
                            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                            .unwrap_or_default();
                        children.push((id.to_string(), refs));
                    }
                }
            }
            _ => unreachable!(),
        }
    }
    if surface.is_none() { return Err(CardError::MissingSurface); }
    for (_, refs) in &children {
        for r in refs {
            if !ids.contains(r) { return Err(CardError::DanglingReference(r.clone())); }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_card_is_valid_and_within_budget() {
        let card = build_sample_card("bot-card-1", "你好，我是助手", "查看详情").unwrap();
        assert!(card.len() <= CARD_BYTES);
        validate_card(&card).unwrap();
    }

    #[test]
    fn reverse_bad_cards_are_rejected() {
        let good = build_sample_card("s", "t", "b").unwrap();
        let cases: Vec<(String, CardError)> = vec![
            ("not json".into(), CardError::BadEnvelope(String::new())),
            ("[]".into(), CardError::Empty),
            (good.replace("\"v0.9\"", "\"v0.8\""), CardError::BadEnvelope(String::new())),
            (good.replace(CATALOG_ID, "https://evil.example/catalog.json"), CardError::UnknownCatalog(String::new())),
            (good.replace("\"children\":[\"title\",\"action\"]", "\"children\":[\"title\",\"missing\"]"), CardError::DanglingReference(String::new())),
            (format!("{} ", "x".repeat(CARD_BYTES + 1)), CardError::TooLarge { bytes: 0, limit: 0 }),
        ];
        for (bad, expected) in cases {
            let err = validate_card(&bad).unwrap_err();
            let same = std::mem::discriminant(&err) == std::mem::discriminant(&expected);
            assert!(same, "expected {:?}, got {:?} for {}", expected, err, &bad[..bad.len().min(60)]);
        }
    }

    #[test]
    fn golden_fixture_matches_contract() {
        let golden = include_str!("../cases/a2ui-card.golden.json");
        validate_card(golden).unwrap();
        let expected = build_sample_card("bot-card-golden", "榫卯助手卡片", "打开").unwrap();
        // 契约是 JSON 消息序列（顺序/字段语义），不是 key 的字节排列；
        // serde_json 的 preserve_order feature 会改变 key 顺序，按 Value 比较才稳。
        let a: Value = serde_json::from_str(&expected).unwrap();
        let b: Value = serde_json::from_str(golden).unwrap();
        assert_eq!(a, b);
    }
}
