//! 묶음(`brise-bundle.json`) 스키마 완전성 가드 — QA2 A6.
//!
//! 끝 날짜·아이콘·보관·받아쓰기 같은 누락이 반복됐다. 실제 마이그레이션된 DB(`sqlite_master` +
//! `PRAGMA table_info`)의 모든 표·열이 아래 두 목록("싣는다" 또는 "이유와 함께 뺀다") 중 정확히
//! 한 곳에 있어야 통과한다. 새 표나 새 열을 추가하고 번들 방침을 정하지 않으면 여기서 즉시 실패한다.
use super::bundle;
use crate::db::migrations;
use rusqlite::Connection;
use std::collections::{BTreeMap, BTreeSet};

struct BundledTable<'a> {
    name: &'a str,
    bundled_cols: Vec<String>,
    excluded_cols: &'a [(&'a str, &'a str)],
}

fn parse_cols(csv: &str) -> Vec<String> {
    csv.split(',')
        .map(|s| {
            let trimmed = s.trim();
            trimmed.rsplit('.').next().unwrap_or(trimmed).to_string()
        })
        .filter(|s| !s.is_empty())
        .collect()
}

fn cols_of(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_string()).collect()
}

fn bundled_tables() -> Vec<BundledTable<'static>> {
    vec![
        BundledTable {
            name: "workspaces",
            bundled_cols: cols_of(&["id", "name", "created_at"]),
            excluded_cols: &[
                ("bg_image_path", "기기 로컬 배경 이미지 경로 — 백업 ZIP 의 workspace_bg/ 가 담당"),
                ("space_bootstrapped", "가져오기가 spaces 유무로 자동 세팅"),
                ("icon", "UI 아이콘 프리셋 — duplicate_notebook 은 복사, 번들 포맷 제외"),
                ("position", "로컬 정렬 순서"),
                ("updated_at", "동기화용 수정 시각"),
            ],
        },
        BundledTable {
            name: "folders",
            bundled_cols: parse_cols(bundle::FOLDER_COLS),
            excluded_cols: &[("updated_at", "동기화용 수정 시각")],
        },
        BundledTable {
            name: "notes",
            bundled_cols: parse_cols(&bundle::note_cols("")),
            excluded_cols: &[
                ("deleted_at", "휴지통 노트는 번들에서 제외(A2) — 백업 ZIP 이 담당"),
                ("last_opened_at", "기기 로컬 최근 열람 시각"),
                ("date_set_by", "출처 표식은 import 시 'import' 로 재설정"),
                ("region_set_by", "출처 표식은 import 시 'import' 로 재설정"),
                ("status_set_by", "출처 표식은 import 시 'import' 로 재설정"),
                ("origin_source_id", "수집 소스 id — 수집 소스는 번들에 미포함"),
                ("collected_at", "수집 시각 — 수집 소스는 번들에 미포함(백업 ZIP 이 담당)"),
            ],
        },
        BundledTable {
            name: "sections",
            bundled_cols: parse_cols(bundle::SECTION_COLS),
            excluded_cols: &[("updated_at", "동기화용 수정 시각")],
        },
        BundledTable {
            name: "sources",
            bundled_cols: cols_of(&["id", "note_id", "name", "ext", "body", "position", "created_at"]),
            excluded_cols: &[
                ("truncated", "원문 절단 배지 플래그(V81) — 본문 자체는 보존, 필요 시 별도 추가"),
                ("updated_at", "동기화용 수정 시각"),
            ],
        },
        BundledTable {
            name: "attachments",
            bundled_cols: parse_cols(bundle::ATTACHMENT_COLS),
            excluded_cols: &[
                ("ext_path", "기기 로컬 외부 절대경로 — 번들은 복사 불가"),
            ],
        },
        BundledTable {
            name: "tags",
            bundled_cols: cols_of(&["id", "name"]),
            excluded_cols: &[
                ("color_hue", "로컬 태그 색상 프리셋"),
                ("updated_at", "동기화용 수정 시각"),
            ],
        },
        BundledTable {
            name: "note_tags",
            bundled_cols: cols_of(&["note_id", "tag_id"]),
            excluded_cols: &[
                ("set_by", "가져오기가 항상 'import' 로 기록"),
            ],
        },
        BundledTable {
            name: "settings",
            bundled_cols: cols_of(&["key", "value"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "workspace_regions",
            bundled_cols: cols_of(&["id", "workspace_id", "name", "position", "created_at"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "workspace_eras",
            bundled_cols: cols_of(&["id", "workspace_id", "name", "from_year", "to_year", "position", "created_at"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "workspace_statuses",
            bundled_cols: cols_of(&["id", "workspace_id", "name", "position", "created_at"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "workspace_settings",
            bundled_cols: cols_of(&["workspace_id", "key", "value"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "timeline_routines",
            bundled_cols: parse_cols(bundle::TimelineRoutineRow::COLUMNS),
            excluded_cols: &[],
        },
        BundledTable {
            name: "calendar_sources",
            bundled_cols: parse_cols(crate::repo::calendar_marks::SOURCE_COLUMNS),
            excluded_cols: &[],
        },
        BundledTable {
            name: "calendar_marks",
            bundled_cols: parse_cols(crate::repo::calendar_marks::MARK_COLUMNS),
            excluded_cols: &[],
        },
        BundledTable {
            name: "calendar_mark_hides",
            bundled_cols: cols_of(&["workspace_id", "source", "iso_day"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "note_regions",
            bundled_cols: cols_of(&["id", "note_id", "name", "lat", "lng", "position", "created_at"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "note_dates",
            bundled_cols: cols_of(&[
                "id", "note_id", "position", "year", "month", "day", "end_year", "end_month", "end_day",
                "remind", "created_at", "start_time", "end_time", "remind_offset_min", "rrule", "label",
            ]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "note_related_exclusions",
            bundled_cols: cols_of(&["id_1", "id_2", "created_at"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "routine_completions",
            bundled_cols: cols_of(&["note_id", "occur_on", "done_at"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "spaces",
            bundled_cols: cols_of(&[
                "id", "workspace_id", "title", "position", "is_home", "is_favorite", "archived_at",
                "default_style", "last_viewport_x", "last_viewport_y", "last_viewport_zoom",
                "home_viewport_x", "home_viewport_y", "home_viewport_zoom", "layout_locked",
                "created_at", "updated_at",
            ]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "space_items",
            bundled_cols: cols_of(&[
                "id", "space_id", "kind", "source_id", "content", "x", "y", "width", "height",
                "z_index", "display_mode", "style", "locked", "created_at", "updated_at",
            ]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "automation_section_roles",
            bundled_cols: cols_of(&["section_id", "role", "user_released"]),
            excluded_cols: &[("automation_id", "받는 노트북의 위키 단계 id 로 재결합")],
        },
        BundledTable {
            name: "note_knowledge",
            bundled_cols: cols_of(&[
                "note_id", "kind_override", "description", "lifecycle", "superseded_by",
                "stale_after", "generated_by", "generated_at", "updated_at",
            ]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "note_verifications",
            bundled_cols: cols_of(&["note_id", "verified_by", "at", "content_hash"]),
            excluded_cols: &[
                ("id", "가져오기가 새 UUID 발급"),
                ("updated_at", "가져오기가 현재 시각으로 기록"),
            ],
        },
        BundledTable {
            name: "note_citations",
            bundled_cols: cols_of(&["note_id", "key", "resource", "title", "author", "last_modified", "created_at"]),
            excluded_cols: &[
                ("id", "가져오기가 새 UUID 발급"),
                ("updated_at", "가져오기가 현재 시각으로 기록"),
            ],
        },
        BundledTable {
            name: "automation_topic_aliases",
            bundled_cols: cols_of(&["topic_note_id", "alias", "alias_key", "created_at"]),
            excluded_cols: &[("updated_at", "가져오기가 현재 시각으로 기록")],
        },
        BundledTable {
            name: "notebook_context",
            bundled_cols: cols_of(&["workspace_id", "section", "body", "updated_at"]),
            excluded_cols: &[],
        },
        BundledTable {
            name: "habits",
            bundled_cols: parse_cols(crate::repo::habits::SELECT_COLUMNS),
            excluded_cols: &[("updated_at", "가져오기가 현재 시각으로 기록")],
        },
        BundledTable {
            name: "habit_checks",
            bundled_cols: cols_of(&["habit_id", "day", "done_at", "count"]),
            excluded_cols: &[("updated_at", "가져오기가 done_at 으로 기록")],
        },
        BundledTable {
            name: "habit_skips",
            bundled_cols: cols_of(&["habit_id", "day", "created_at"]),
            excluded_cols: &[("updated_at", "가져오기가 created_at 으로 기록")],
        },
    ]
}

/// 번들에 일부러 싣지 않는 DB 테이블과 이유 — 비어 있는 이유는 허용하지 않는다.
const EXCLUDED_TABLES: &[(&str, &str)] = &[
    // 기기 로컬 자동화 / 수집 (받는 PC 에서 저절로 AI/수집이 돌면 안 됨)
    ("automations", "세컨드 브레인·수집 소스 — 받는 PC 에서 저절로 실행되지 않게 제외"),
    ("automation_events", "기기 로컬 자동화 이벤트 큐"),
    ("automation_groups", "기기 로컬 자동화 그룹"),
    ("automation_group_passed", "기기 로컬 자동화 통과 스냅샷"),
    ("automation_isolation", "기기 로컬 자동화 격리 상태"),
    ("automation_journal", "기기 로컬 자동화 되돌리기 저널"),
    ("automation_kinds", "기기 로컬 자동화 종류 목록"),
    ("automation_state", "기기 로컬 자동화 실행 상태"),
    ("automation_runs", "기기 로컬 자동화 실행 기록"),
    ("automation_ledger", "기기 로컬 자동화 처리 원장"),
    ("automation_seeds", "기기 로컬 자동화 시드 상태"),
    ("automation_event_seen", "기기 로컬 자동화 이벤트 수신 기록"),
    ("automation_topic_hints", "분류 단계가 남기는 임시 주제 힌트(기기 로컬 자동화)"),
    ("note_trace", "세컨드 브레인 엔진 판정 사유 로그"),
    ("collect_seen", "기기 로컬 수집 중복 방지 기록"),
    ("collect_subtitles", "번들에 없는 수집 소스와 원본 노트에 연결된 기기 로컬 자막 재시도 기록"),
    ("brain_presets", "기기 로컬 세컨드 브레인 프리셋"),
    // AI 이력 / 제안 / 사용량
    ("ai_history", "AI 실행 기록"),
    ("ai_judge_shadow_daily", "AI 판정 섀도 일별 통계"),
    ("ai_usage", "AI 사용량 기록"),
    ("ai_usage_daily", "AI 일별 사용량 기록"),
    ("ai_usage_profile_daily", "AI 프로필별 일별 사용량 기록"),
    ("ai_plan_action_receipts", "AI 적용 영수증"),
    ("suggestions", "기기 로컬 AI 제안"),
    // 활동 / 스냅샷 / 휴지통 / 동기화 툼스톤 / 챗
    ("activity_log", "활동 기록"),
    ("note_snapshots", "노트 스냅샷 이력 — 백업 ZIP 이 담당"),
    ("section_trash", "삭제된 섹션 휴지통 — 백업 ZIP 이 담당"),
    ("deleted_rows", "동기화용 삭제 툼스톤"),
    ("pet_sessions", "로컬 챗 대화 세션 — 내보내기에 개인 AI 대화 미포함"),
    ("pet_messages", "로컬 챗 대화 메시지 — 내보내기에 개인 AI 대화 미포함"),
    // 캔버스 휴면 표 (2026-09-28 제거)
    ("canvas_pages", "캔버스 휴면 표(2026-09-28 제거)"),
    ("canvas_page_edges", "캔버스 휴면 표(2026-09-28 제거)"),
    ("canvas_page_items", "캔버스 휴면 표(2026-09-28 제거)"),
    ("space_edges", "캔버스 휴면 표(2026-09-28 제거)"),
];

fn real_tables(conn: &Connection) -> BTreeSet<String> {
    let mut st = conn
        .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .unwrap();
    let rows: Vec<(String, Option<String>)> = st
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let virtuals: Vec<String> = rows
        .iter()
        .filter(|(_, sql)| sql.as_deref().is_some_and(|s| s.to_uppercase().starts_with("CREATE VIRTUAL TABLE")))
        .map(|(n, _)| format!("{n}_"))
        .collect();
    rows.into_iter()
        .filter(|(n, sql)| {
            n != "schema_migrations"
                && !sql.as_deref().is_some_and(|s| s.to_uppercase().starts_with("CREATE VIRTUAL TABLE"))
                && !virtuals.iter().any(|p| n.starts_with(p.as_str()))
        })
        .map(|(n, _)| n)
        .collect()
}

fn table_columns(conn: &Connection, table: &str) -> BTreeSet<String> {
    let mut st = conn.prepare(&format!("PRAGMA table_info(\"{table}\")")).unwrap();
    st.query_map([], |r| r.get::<_, String>(1))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

#[test]
fn bundle_schema_guard_accounts_for_every_table_and_column() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrations::run(&mut conn).unwrap();

    let db_tables = real_tables(&conn);
    let bundled = bundled_tables();
    let bundled_map: BTreeMap<&str, &BundledTable> = bundled.iter().map(|t| (t.name, t)).collect();
    let excluded_map: BTreeMap<&str, &str> = EXCLUDED_TABLES.iter().copied().collect();

    assert_eq!(bundled_map.len(), bundled.len(), "duplicate table in BUNDLED_TABLES");
    assert_eq!(excluded_map.len(), EXCLUDED_TABLES.len(), "duplicate table in EXCLUDED_TABLES");

    let mut errors = Vec::new();
    for (t, reason) in EXCLUDED_TABLES {
        if reason.trim().is_empty() {
            errors.push(format!("excluded table '{t}' has empty reason"));
        }
        if bundled_map.contains_key(t) {
            errors.push(format!("table '{t}' appears in BOTH BUNDLED_TABLES and EXCLUDED_TABLES"));
        }
        if !db_tables.contains(*t) {
            errors.push(format!("stale table '{t}' in EXCLUDED_TABLES (not in DB)"));
        }
    }
    for t in &db_tables {
        if !bundled_map.contains_key(t.as_str()) && !excluded_map.contains_key(t.as_str()) {
            errors.push(format!("UNCLASSIFIED table '{t}' — add to BUNDLED_TABLES or EXCLUDED_TABLES with reason"));
        }
    }
    for bt in &bundled {
        if !db_tables.contains(bt.name) {
            errors.push(format!("stale table '{}' in BUNDLED_TABLES (not in DB)", bt.name));
            continue;
        }
        let actual_cols = table_columns(&conn, bt.name);
        let b_set: BTreeSet<&str> = bt.bundled_cols.iter().map(String::as_str).collect();
        let e_map: BTreeMap<&str, &str> = bt.excluded_cols.iter().copied().collect();
        if b_set.len() != bt.bundled_cols.len() {
            errors.push(format!("table '{}': duplicate bundled column", bt.name));
        }
        if e_map.len() != bt.excluded_cols.len() {
            errors.push(format!("table '{}': duplicate excluded column", bt.name));
        }
        for (c, reason) in bt.excluded_cols {
            if reason.trim().is_empty() {
                errors.push(format!("table '{}' excluded col '{c}' has empty reason", bt.name));
            }
            if b_set.contains(c) {
                errors.push(format!("table '{}' col '{c}' is BOTH bundled and excluded", bt.name));
            }
            if !actual_cols.contains(*c) {
                errors.push(format!("table '{}' stale excluded col '{c}' (not in DB)", bt.name));
            }
        }
        for c in &b_set {
            if !actual_cols.contains(*c) {
                errors.push(format!("table '{}' stale bundled col '{c}' (not in DB)", bt.name));
            }
        }
        for c in &actual_cols {
            if !b_set.contains(c.as_str()) && !e_map.contains_key(c.as_str()) {
                errors.push(format!(
                    "table '{}' UNCLASSIFIED col '{c}' — add to bundle or excluded_cols with reason",
                    bt.name
                ));
            }
        }
    }

    assert!(errors.is_empty(), "Bundle schema guard failed:\n{}", errors.join("\n"));
}
