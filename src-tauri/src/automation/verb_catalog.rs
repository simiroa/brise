// verb_catalog — 세컨드 브레인 자연어 액션 동사 카탈로그 로더 (PLAN 2026-11-13 §2, §2.2, §6 W2).
//
// 단일 원천(SSOT)인 `specs/brain/verb-catalog.yaml` 을 컴파일 시 `include_str!` 로 읽어
// 파서·검사·실행·화면이 같은 동사 정의(종류·위키 갈래·목적지 규칙·저장 칸·i18n 키)를 참조한다.

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

const VERB_CATALOG_RAW: &str = include_str!("../../../specs/brain/verb-catalog.yaml");

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalizedText {
    pub ko: String,
    pub en: String,
    pub fr: String,
}

impl LocalizedText {
    pub fn get(&self, locale: &str) -> &str {
        match locale {
            "en" => &self.en,
            "fr" => &self.fr,
            _ => &self.ko,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StorageFields {
    pub scope_fields: Vec<String>,
    pub config_fields: Vec<String>,
    pub result_fields: Vec<String>,
    pub input_source: String,
    #[serde(default)]
    pub planned_scope_fields: Vec<String>,
    #[serde(default)]
    pub planned_config_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerbSpec {
    pub id: String,
    pub engine_kind: String,
    pub wiki_mode: Option<String>,
    /// `"shipped"` | `"planned_w5"`
    pub engine_status: String,
    pub canonical: LocalizedText,
    pub one_line_meaning: LocalizedText,
    /// `"no"` | `"yes"` | `"location_only"` | `"tags_only"` | `"topic_note"`
    pub modifies_source: String,
    pub creates: String,
    /// `"required"` | `"in_place"` | `"candidates"` | `"wiki_fixed"` | `"none"`
    pub dest_rule: String,
    /// `"yes"` | `"no"` | `"conditional"`
    pub uses_ai: String,
    pub undo_summary: LocalizedText,
    pub storage_fields: StorageFields,
    pub preview_label_key: String,
    pub check_label_key: String,
    pub history_label_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerbCatalog {
    pub version: u32,
    pub verbs: Vec<VerbSpec>,
}

fn parse_yaml_subset(raw: &str) -> VerbCatalog {
    let filtered: String = raw
        .lines()
        .filter(|line| !line.trim_start().starts_with('#'))
        .collect::<Vec<_>>()
        .join("\n");
    serde_json::from_str(&filtered).expect("valid verb-catalog.yaml JSON-compatible YAML subset")
}

/// 동사 카탈로그 전체를 반환한다(프로세스 수명 동안 1회 파싱).
pub fn catalog() -> &'static VerbCatalog {
    static CATALOG: OnceLock<VerbCatalog> = OnceLock::new();
    CATALOG.get_or_init(|| parse_yaml_subset(VERB_CATALOG_RAW))
}

/// 카탈로그 동사 ID(`summarize`, `wiki_update` 등)로 항목을 찾는다.
pub fn by_id(id: &str) -> Option<&'static VerbSpec> {
    catalog().verbs.iter().find(|v| v.id == id)
}

/// 엔진 단계 유형(`engine_kind`)과 위키 갈래(`wiki_mode`)로 카탈로그 항목을 찾는다.
pub fn by_kind_and_mode(engine_kind: &str, wiki_mode: Option<&str>) -> Option<&'static VerbSpec> {
    catalog()
        .verbs
        .iter()
        .find(|v| v.engine_kind == engine_kind && v.wiki_mode.as_deref() == wiki_mode)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::{nl_parser, registry};
    use std::collections::BTreeSet;

    #[test]
    fn catalog_loads_all_ten_verbs_and_lookup_helpers_work() {
        let cat = catalog();
        assert_eq!(cat.version, 1);
        assert_eq!(cat.verbs.len(), 10);

        let expected_ids: BTreeSet<&str> = [
            "summarize",
            "rewrite",
            "tidy",
            "move",
            "meta",
            "wiki_add",
            "wiki_update",
            "wiki_rewrite",
            "lint",
            "report",
        ]
        .into_iter()
        .collect();
        let actual_ids: BTreeSet<&str> = cat.verbs.iter().map(|v| v.id.as_str()).collect();
        assert_eq!(actual_ids, expected_ids);

        for v in &cat.verbs {
            assert!(
                matches!(v.engine_status.as_str(), "shipped" | "planned_w5"),
                "unexpected engine_status for {}: {}",
                v.id,
                v.engine_status
            );
            assert!(
                matches!(
                    v.dest_rule.as_str(),
                    "required" | "in_place" | "candidates" | "wiki_fixed" | "none"
                ),
                "unexpected dest_rule for {}: {}",
                v.id,
                v.dest_rule
            );
            assert!(
                matches!(
                    v.modifies_source.as_str(),
                    "no" | "yes" | "location_only" | "tags_only" | "topic_note"
                ),
                "unexpected modifies_source for {}: {}",
                v.id,
                v.modifies_source
            );
            assert!(
                matches!(v.uses_ai.as_str(), "yes" | "no" | "conditional"),
                "unexpected uses_ai for {}: {}",
                v.id,
                v.uses_ai
            );
            assert!(
                matches!(
                    v.storage_fields.input_source.as_str(),
                    "folder_or_prev" | "folder" | "none"
                ),
                "unexpected input_source for {}: {}",
                v.id,
                v.storage_fields.input_source
            );
            assert_eq!(by_id(&v.id), Some(v));
            assert_eq!(
                by_kind_and_mode(&v.engine_kind, v.wiki_mode.as_deref()),
                Some(v)
            );
        }

        assert!(by_id("unknown").is_none());
        assert!(by_kind_and_mode("wiki", Some("update")).is_some());
        assert!(by_kind_and_mode("wiki", None).is_none());
    }

    #[test]
    fn catalog_matches_nl_parser_lexicon_verbs_across_all_locales() {
        let cat = catalog();
        let cat_ids: BTreeSet<&str> = cat.verbs.iter().map(|v| v.id.as_str()).collect();

        for locale in ["ko", "en", "fr"] {
            let lex = nl_parser::lexicon(locale);
            let lex_ids: BTreeSet<&str> = lex.verbs.keys().map(String::as_str).collect();
            assert_eq!(
                lex_ids, cat_ids,
                "verb keys in lexicon({locale}) must match verb-catalog.yaml"
            );

            for v in &cat.verbs {
                let lv = lex.verbs.get(&v.id).expect("checked key parity above");
                assert_eq!(
                    v.engine_kind, lv.kind,
                    "{locale}: engine_kind mismatch for {}",
                    v.id
                );
                assert_eq!(
                    v.wiki_mode, lv.wiki_mode,
                    "{locale}: wiki_mode mismatch for {}",
                    v.id
                );
                assert_eq!(
                    v.canonical.get(locale),
                    lv.canonical,
                    "{locale}: canonical mismatch for {}",
                    v.id
                );
            }
        }
    }

    #[test]
    fn shipped_verbs_exist_in_registry_kinds_and_match_storage_fields() {
        for v in &catalog().verbs {
            if v.engine_status == "shipped" {
                let spec = registry::kind(&v.engine_kind).unwrap_or_else(|| {
                    panic!(
                        "shipped verb '{}' references missing registry::KINDS '{}'",
                        v.id, v.engine_kind
                    )
                });
                assert_eq!(spec.surface, "brain", "shipped verb '{}' must belong to brain surface", v.id);

                let cat_scope: BTreeSet<&str> =
                    v.storage_fields.scope_fields.iter().map(String::as_str).collect();
                let reg_scope: BTreeSet<&str> = spec.scope_fields.iter().copied().collect();
                assert_eq!(
                    cat_scope, reg_scope,
                    "scope_fields drift between verb-catalog '{}' and registry::KINDS '{}'",
                    v.id, v.engine_kind
                );

                let cat_config: BTreeSet<&str> =
                    v.storage_fields.config_fields.iter().map(String::as_str).collect();
                let reg_config: BTreeSet<&str> = spec.config_fields.iter().copied().collect();
                assert_eq!(
                    cat_config, reg_config,
                    "config_fields drift between verb-catalog '{}' and registry::KINDS '{}'",
                    v.id, v.engine_kind
                );
            } else if v.engine_kind == "wiki" {
                // wiki_add / wiki_rewrite share the shipped 'wiki' engine kind with a planned wiki_mode branch.
                assert!(
                    registry::kind("wiki").is_some(),
                    "wiki kind must exist in registry::KINDS"
                );
                assert!(v.wiki_mode.is_some());
            } else {
                assert!(
                    registry::kind(&v.engine_kind).is_none(),
                    "planned_w5 verb '{}' unexpectedly exists in registry::KINDS — update engine_status to shipped",
                    v.id
                );
            }
        }
    }
}
