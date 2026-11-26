// SPDX-License-Identifier: GPL-3.0-only

//! S6 迁移覆盖率台账量具（只读观测）。
//!
//! 不做 lift、不改任何已有模块；只审计"哪些 code path 走 native、哪些暂留 Kotlin"，
//! 并把 S6 裁决的诚实边界变成可反向验证的判据。

use std::path::PathBuf;

use serde_json::Value;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn ledger() -> Value {
    let path = root().join("tools/migration-coverage-ledger.json");
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {}", path.display(), e));
    serde_json::from_str(&text).unwrap()
}

/// 按 JSON 值计数：record 的自定义输入含换行时会产生物理片段行，按行计数会虚高。
pub fn count_json_values(path: &std::path::Path) -> usize {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {}", path.display(), e));
    serde_json::Deserializer::from_str(&text)
        .into_iter::<Value>()
        .map(|v| v.unwrap_or_else(|e| panic!("{}: bad json value: {}", path.display(), e)))
        .count()
}

pub fn native_case_total() -> usize {
    let doc = ledger();
    let mut total = 0;
    for module in doc["modules"].as_array().unwrap() {
        for unit in module["native_units"].as_array().unwrap() {
            let Some(fixture) = unit["fixture"].as_str() else { continue };
            total += count_json_values(&root().join(fixture));
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ledger_totals_match_recorded_fixtures() {
        let doc = ledger();
        let mut declared = 0usize;
        for module in doc["modules"].as_array().unwrap() {
            for unit in module["native_units"].as_array().unwrap() {
                let n = unit["cases"].as_u64().unwrap() as usize;
                match unit["fixture"].as_str() {
                    Some(f) => {
                        let actual = count_json_values(&root().join(f));
                        assert_eq!(actual, n, "fixture {} case count drifted", f);
                        declared += actual;
                    }
                    None => assert_eq!(n, 0, "unit without fixture must declare 0 cases"),
                }
            }
        }
        assert_eq!(declared, 4781, "S1-S3 recorded case total from stage evidence");
        assert_eq!(native_case_total(), declared);
    }

    #[test]
    fn honesty_boundaries_are_encoded_not_assumed() {
        let h = ledger()["honesty"].clone();
        for key in [
            "full_backend_lift_claimed", "full_backend_fallback_zero_claimed",
            "kotlin_fallback_removed", "kill_switch_removed", "uncovered_inputs_forced_to_native",
        ] {
            assert_eq!(h[key], Value::Bool(false), "{} must stay false", key);
        }
        assert_eq!(h["full_backend_fallback_rate"], Value::String("unmeasured".into()));
    }

    #[test]
    fn every_stage_evidence_file_is_in_repo() {
        let doc = ledger();
        for rel in doc["references"]["stage_evidence"].as_array().unwrap() {
            let path = root().join(rel.as_str().unwrap());
            assert!(path.is_file(), "stage evidence missing: {}", path.display());
        }
    }

    #[test]
    fn kotlin_paths_have_reasons() {
        let doc = ledger();
        for module in doc["modules"].as_array().unwrap() {
            for path in module["kotlin_paths"].as_array().unwrap() {
                let reason = path["reason"].as_str().unwrap_or("");
                assert!(reason.len() > 10, "{} / {}: reason too vague", module["module"], path["path"]);
            }
        }
    }
}
