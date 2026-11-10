//! 세컨드 브레인 M1 W3 — 역할 폴더·켜기/끄기·설정 키·저장 계층. specs/automation/scenarios.yaml 의 rule B 행.
mod common;

use brise_lib::commands::{ai, AppState};
use brise_lib::error::AppError;
use brise_lib::repo::ai::gate::{folder_role, Role};
use brise_lib::repo::ai::plan_apply::{apply_actions, Actor};
use brise_lib::repo::automation::brain;
use brise_lib::repo::{folders, notes, sections, settings, workspaces};
use brise_lib::util::now_iso;
use serde_json::json;
use std::collections::BTreeMap;

fn world() -> (tempfile::TempDir, AppState, String, String) {
    let common::Ctx { tmp, conn, data_dir, folder_id } = common::setup();
    let state = AppState::new(conn, data_dir);
    let ws: String = state.db.lock().query_row("SELECT workspace_id FROM folders WHERE id=?1", [&folder_id], |r| r.get(0)).unwrap();
    (tmp, state, ws, folder_id)
}

fn folder(state: &AppState, name: &str, role: Option<&str>) -> String {
    let mut conn = state.db.lock();
    let id = folders::create(&mut conn, name, None, None, None, None, None).unwrap().id;
    if let Some(r) = role {
        folders::set_auto_role(&conn, &id, Some(r)).unwrap();
    }
    id
}

fn note(state: &AppState, folder_id: &str, title: &str) -> String {
    let mut conn = state.db.lock();
    notes::create(&mut conn, folder_id, Some(title.into()), Some(2026)).unwrap().note.id
}

fn count(state: &AppState, sql: &str, p: impl rusqlite::Params) -> i64 {
    state.db.lock().query_row(sql, p, |r| r.get(0)).unwrap()
}

fn enable_ai(state: &AppState) {
    let mut conn = state.db.lock();
    let mut e = BTreeMap::new();
    e.insert("ai_enabled".to_string(), json!(true));
    settings::set(&mut conn, &e).unwrap();
}

fn act(state: &AppState, ws: &str, folders_in_scope: &[&str], notes_in_scope: &[&str], exec: &str, kind: &str, payload: serde_json::Value) -> ai::AiPlanActionResult {
    let mut conn = state.db.lock();
    let ids: Vec<String> = notes_in_scope.iter().map(|s| s.to_string()).collect();
    let scope = ai::AiPlanScope::hydrate(&conn, &ids, folders_in_scope.iter().map(|s| s.to_string()).collect()).unwrap();
    let actions = vec![serde_json::from_value(json!({ "action_id": exec, "kind": kind, "payload": payload })).unwrap()];
    apply_actions(&mut conn, ws, &scope, exec, actions, &Actor::Automation("a1".into()), &now_iso).unwrap().remove(0)
}

fn applied(r: &ai::AiPlanActionResult) -> bool {
    r.status == ai::AiPlanActionStatus::Applied
}

/// B-folder-role — `folder_role` 이 `auto_role` 을 읽고, AI 제외가 항상 이긴다.
#[test]
fn w3_folder_role_reads_auto_role_and_ai_excluded_wins() {
    let (_t, state, _ws, plain) = world();
    let conn_role = |id: &str| folder_role(&state.db.lock(), id).unwrap();
    assert_eq!(conn_role(&plain), None, "rules 없는 사용자 폴더");
    for (role, expected) in [("source", Role::Source), ("material", Role::Material), ("record", Role::Record), ("wiki", Role::Wiki)] {
        let id = folder(&state, role, Some(role));
        assert_eq!(conn_role(&id), Some(expected), "{role} (rules 가 비어도 역할이다)");
    }
    let with_rules = folder(&state, "지침", None);
    state.db.lock().execute("UPDATE folders SET rules='지침' WHERE id=?1", [&with_rules]).unwrap();
    assert_eq!(conn_role(&with_rules), Some(Role::Rules));
    // 역할 폴더를 AI 제외로 켜는 건 set_exclusions 가 막는다(folder_ai_role:). 그 전의 옛 데이터(역할+제외)라면 제외가 이긴다.
    let id = folder(&state, "제외", Some("material"));
    {
        let mut conn = state.db.lock();
        let r = folders::set_exclusions(&mut conn, &id, false, true);
        assert!(matches!(r, Err(brise_lib::error::AppError::Validation(ref m)) if m.starts_with("folder_ai_role:")), "{r:?}");
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&id]).unwrap();
    }
    assert_eq!(conn_role(&id), None);
}

/// B-role-matrix — 자동화 쓰기가 §0 표대로 역할 폴더에서 허용/거부된다(끝에서 끝까지, plan_apply 한 지점).
#[test]
fn w3_automation_role_matrix_end_to_end() {
    let (_t, state, ws, _plain) = world();
    enable_ai(&state);
    let source = folder(&state, "받은편지함", Some("source"));
    let material = folder(&state, "자료", Some("material"));
    let record = folder(&state, "기록", Some("record"));
    let wiki = folder(&state, "위키", Some("wiki"));
    let all = [source.as_str(), material.as_str(), record.as_str(), wiki.as_str()];

    // 원천 → 자료로 옮겨 낸다. 자료는 옮겨 내지 못한다. 위키로는 옮겨 오지 못한다.
    let n1 = note(&state, &source, "메모1");
    assert!(applied(&act(&state, &ws, &all, &[&n1], "m1", "move_note", json!({ "note_id": n1, "folder_id": material }))));
    assert!(!applied(&act(&state, &ws, &all, &[&n1], "m2", "move_note", json!({ "note_id": n1, "folder_id": record }))), "자료에서 나가기는 원천만");
    let n2 = note(&state, &source, "메모2");
    assert!(!applied(&act(&state, &ws, &all, &[&n2], "m3", "move_note", json!({ "note_id": n2, "folder_id": wiki }))), "위키는 옮겨 받지 않는다");

    // 메타: 자료·기록은 태그 더하기, 상태는 기록만. 태그 바꾸기(빼기)는 어디서나 금지.
    assert!(applied(&act(&state, &ws, &all, &[&n1], "t1", "set_meta", json!({ "note_id": n1, "tags": ["a"] }))));
    assert!(!applied(&act(&state, &ws, &all, &[&n1], "t2", "set_meta", json!({ "note_id": n1, "status": "done" }))), "상태는 기록 폴더만");
    assert!(!applied(&act(&state, &ws, &all, &[&n1], "t3", "set_meta", json!({ "note_id": n1, "tags": ["b"], "tags_mode": "replace" }))));
    let r1 = note(&state, &record, "기록1");
    assert!(applied(&act(&state, &ws, &all, &[&r1], "s1", "set_meta", json!({ "note_id": r1, "status": "done" }))));
    assert!(!applied(&act(&state, &ws, &all, &[&n2], "t4", "set_meta", json!({ "note_id": n2, "tags": ["x"] }))), "원천에선 메타 금지");

    // 위키: 섹션 덧붙이기·다시 쓰기(AI 글만). 기록 폴더엔 섹션 덧붙이기 금지. 체크박스 삽입 금지.
    let topic = note(&state, &wiki, "주제");
    assert!(applied(&act(&state, &ws, &all, &[&topic], "w1", "append_section", json!({ "note_id": topic, "section_name": "기록", "body_md": "첫 줄" }))));
    let (sid, token): (String, String) = state.db.lock()
        .query_row("SELECT id, updated_at FROM sections WHERE note_id=?1 AND name='기록'", [&topic], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert!(applied(&act(&state, &ws, &all, &[&topic], "w2", "update_section", json!({ "section_id": sid, "body_md": "다시 씀", "expected_updated_at": token }))));
    let human_sid: String = state.db.lock().query_row("SELECT id FROM sections WHERE note_id=?1 ORDER BY position LIMIT 1", [&topic], |r| r.get(0)).unwrap();
    let human_token: String = state.db.lock().query_row("SELECT updated_at FROM sections WHERE id=?1", [&human_sid], |r| r.get(0)).unwrap();
    {
        // 사람 글(ai_origin 없음)로 되돌려 놓고 다시 쓰기를 시도한다.
        let mut conn = state.db.lock();
        sections::update(&mut conn, &human_sid, None, Some("사람이 쓴 글".into()), Some(None)).unwrap();
    }
    let human_token2: String = state.db.lock().query_row("SELECT updated_at FROM sections WHERE id=?1", [&human_sid], |r| r.get(0)).unwrap();
    assert_ne!(human_token, human_token2);
    assert!(!applied(&act(&state, &ws, &all, &[&topic], "w3", "update_section", json!({ "section_id": human_sid, "body_md": "AI 가 덮어씀", "expected_updated_at": human_token2 }))), "사람 글은 고치지 않는다");
    assert!(!applied(&act(&state, &ws, &all, &[&r1], "w4", "append_section", json!({ "note_id": r1, "body_md": "본문" }))));
    assert!(!applied(&act(&state, &ws, &all, &[&topic], "w5", "append_section", json!({ "note_id": topic, "body_md": "- [ ] 할 일" }))), "체크박스 삽입 금지");

    // 링크: 위키 노트에서 자료 노트로.
    assert!(applied(&act(&state, &ws, &all, &[&topic, &n1], "l1", "link_notes", json!({ "note_id": topic, "to_note_id": n1 }))));
    assert!(!applied(&act(&state, &ws, &all, &[&topic, &n1], "l2", "link_notes", json!({ "note_id": n1, "to_note_id": topic }))), "링크는 위키 쪽에서만");
    assert_eq!(count(&state, "SELECT COUNT(*) FROM notes WHERE deleted_at IS NOT NULL", []), 0);
}

/// B-wiki-unique — 위키는 노트북당 하나(코드 검사 + 부분 UNIQUE 인덱스). 다른 노트북은 따로 가질 수 있다.
#[test]
fn w3_a_notebook_can_have_only_one_wiki_folder() {
    let (_t, state, ws, _p) = world();
    let first = folder(&state, "위키1", Some("wiki"));
    let second = folder(&state, "위키2", None);
    let mut conn = state.db.lock();
    let err = folders::set_auto_role(&conn, &second, Some("wiki")).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)), "{err:?}");
    // 같은 폴더에 다시 위키를 주는 건 무해(멱등).
    assert_eq!(folders::set_auto_role(&conn, &first, Some("wiki")).unwrap().auto_role.as_deref(), Some("wiki"));
    // 인덱스가 코드 검사의 뒷받침이다 — 우회해 직접 쓰면 DB 가 거부한다.
    assert!(conn.execute("UPDATE folders SET auto_role='wiki' WHERE id=?1", [&second]).is_err());
    // 다른 노트북은 자기 위키를 가진다.
    let other_ws = workspaces::create(&mut conn, "다른").unwrap();
    let other_folder = folders::create(&mut conn, "위키", Some(other_ws.id.clone()), None, None, None, None).unwrap().id;
    assert!(folders::set_auto_role(&conn, &other_folder, Some("wiki")).is_ok());
    let _ = ws;
}

#[test]
fn w3_set_auto_role_rejects_unknown_roles_and_ai_excluded_folders_and_can_clear() {
    let (_t, state, _ws, _p) = world();
    let f = folder(&state, "폴더", None);
    let mut conn = state.db.lock();
    assert!(matches!(folders::set_auto_role(&conn, &f, Some("boss")), Err(AppError::Validation(_))));
    assert!(matches!(folders::set_auto_role(&conn, "nope", Some("material")), Err(AppError::NotFound(_))));
    folders::set_exclusions(&mut conn, &f, false, true).unwrap();
    assert!(matches!(folders::set_auto_role(&conn, &f, Some("material")), Err(AppError::Validation(_))), "AI 제외 폴더엔 역할 불가");
    folders::set_exclusions(&mut conn, &f, false, false).unwrap();
    assert_eq!(folders::set_auto_role(&conn, &f, Some("record")).unwrap().auto_role.as_deref(), Some("record"));
    assert_eq!(folders::set_auto_role(&conn, &f, None).unwrap().auto_role, None);
    assert_eq!(folders::list(&conn, None).unwrap().folders.iter().find(|x| x.id == f).unwrap().auto_role, None);
}

/// B-role-delete — 역할 폴더는 삭제를 거부한다(노트가 든 채로도). 역할을 풀면 지워진다.
#[test]
fn w3_role_folders_cannot_be_deleted_until_the_role_is_removed() {
    let (_t, state, _ws, _p) = world();
    let f = folder(&state, "기록", Some("record"));
    let n = note(&state, &f, "노트");
    let data_dir = state.data_dir.clone();
    {
        let mut conn = state.db.lock();
        let err = folders::delete(&mut conn, &data_dir, &f).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)), "{err:?}");
    }
    assert_eq!(count(&state, "SELECT COUNT(*) FROM notes WHERE id=?1", [&n]), 1, "거부는 아무것도 지우지 않는다");
    let mut conn = state.db.lock();
    folders::set_auto_role(&conn, &f, None).unwrap();
    assert_eq!(folders::delete(&mut conn, &data_dir, &f).unwrap(), 1);
}

/// B-enable-idempotent — 켜기는 한 트랜잭션, 두 번 켜도 폴더·정의·목차는 한 벌.
#[test]
fn w3_enable_is_idempotent_and_creates_one_set_of_role_folders() {
    let (_t, state, ws, _p) = world();
    let first = brain::enable(&mut state.db.lock(), &ws).unwrap();
    assert_eq!(first.created_folder_ids.len(), 3, "자료·기록·위키 (받은편지함은 원천 역할만 받는다)");
    let roles = |state: &AppState| -> Vec<String> {
        let conn = state.db.lock();
        let mut stmt = conn.prepare("SELECT auto_role FROM folders WHERE workspace_id=?1 AND auto_role IS NOT NULL ORDER BY auto_role").unwrap();
        stmt.query_map([&ws], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
    };
    assert_eq!(roles(&state), vec!["material", "record", "source", "wiki"]);

    let second = brain::enable(&mut state.db.lock(), &ws).unwrap();
    assert!(second.created_folder_ids.is_empty(), "재호출은 새 폴더를 만들지 않는다");
    assert_eq!((second.wiki_folder_id.clone(), second.wiki_index_note_id.clone()), (first.wiki_folder_id.clone(), first.wiki_index_note_id.clone()));
    assert_eq!(roles(&state), vec!["material", "record", "source", "wiki"]);
    assert_eq!(count(&state, "SELECT COUNT(*) FROM automations WHERE workspace_id=?1", [&ws]), 2);
    assert_eq!(count(&state, "SELECT COUNT(*) FROM automation_state s JOIN automations a ON a.id=s.automation_id WHERE a.workspace_id=?1 AND s.enabled=1", [&ws]), 2);
    assert_eq!(count(&state, "SELECT COUNT(*) FROM notes WHERE folder_id=?1", [&first.wiki_folder_id]), 1, "목차 노트는 하나");

    // 포인터·rules 템플릿·목차 노트의 AI 글 표식.
    let conn = state.db.lock();
    let ptr = |k: &str| settings::notebook_setting_raw(&conn, &ws, k).unwrap().and_then(|v| v.as_str().map(String::from));
    assert_eq!(ptr("wiki_folder_id").as_deref(), Some(first.wiki_folder_id.as_str()));
    assert_eq!(ptr("wiki_index_note_id").as_deref(), Some(first.wiki_index_note_id.as_str()));
    let rules: String = conn.query_row("SELECT rules FROM folders WHERE id=?1", [&first.wiki_folder_id], |r| r.get(0)).unwrap();
    assert!(rules.contains("위키 폴더"));
    let origin: Option<String> = conn.query_row("SELECT ai_origin FROM sections WHERE note_id=?1", [&first.wiki_index_note_id], |r| r.get(0)).unwrap();
    assert!(origin.is_some_and(|o| o.starts_with("automation:")));
}

/// B-disable-keeps — 끄기는 정의의 켜짐 칸만 내린다. 다시 켜면 기존 폴더를 그대로 쓴다.
#[test]
fn w3_disable_keeps_folders_and_notes_and_enable_reuses_them() {
    let (_t, state, ws, _p) = world();
    let on = brain::enable(&mut state.db.lock(), &ws).unwrap();
    let topic = note(&state, &on.wiki_folder_id, "주제");
    assert!(brain::status(&state.db.lock(), &ws).unwrap().enabled);

    brain::disable(&state.db.lock(), &ws).unwrap();
    assert!(!brain::status(&state.db.lock(), &ws).unwrap().enabled);
    assert_eq!(count(&state, "SELECT COUNT(*) FROM folders WHERE workspace_id=?1 AND auto_role IS NOT NULL", [&ws]), 4);
    assert_eq!(count(&state, "SELECT COUNT(*) FROM notes WHERE id=?1 AND deleted_at IS NULL", [&topic]), 1);

    let again = brain::enable(&mut state.db.lock(), &ws).unwrap();
    assert!(again.created_folder_ids.is_empty(), "기존 폴더 재사용");
    assert_eq!(again.wiki_folder_id, on.wiki_folder_id);
    assert!(brain::status(&state.db.lock(), &ws).unwrap().enabled);
}

#[test]
fn w3_enable_gives_collect_target_folders_the_material_role_and_unknown_notebook_is_not_found() {
    let (_t, state, ws, _p) = world();
    let target = folder(&state, "수집 — 브라우징", None);
    state.db.lock().execute(
        "INSERT INTO automations(id, workspace_id, kind, name, trigger_kind, result_json, created_at, updated_at) VALUES ('s1', ?1, 'fetch_rss', 'r', 'repeat', json_object('where','new_note','into', json_object('folders', json_array(?3))), ?2, ?2)",
        rusqlite::params![ws, now_iso(), target],
    ).unwrap();
    let on = brain::enable(&mut state.db.lock(), &ws).unwrap();
    assert_eq!(folder_role(&state.db.lock(), &target).unwrap(), Some(Role::Material));
    assert_eq!(on.created_folder_ids.len(), 2, "수집 폴더가 이미 자료라 자료 폴더는 새로 만들지 않는다(기록·위키만)");
    assert!(matches!(brain::enable(&mut state.db.lock(), "nope"), Err(AppError::NotFound(_))));
}

#[test]
fn w3_status_counts_pending_topics_and_todays_calls() {
    let (_t, state, ws, _p) = world();
    let on = brain::enable(&mut state.db.lock(), &ws).unwrap();
    let inbox: String = state.db.lock().query_row("SELECT id FROM folders WHERE workspace_id=?1 AND auto_role='source'", [&ws], |r| r.get(0)).unwrap();
    let (a, b) = (note(&state, &inbox, "a"), note(&state, &inbox, "b"));
    note(&state, &inbox, "빈 노트"); // 정돈이 집지 않으니 대기가 아니다
    state.db.lock().execute("UPDATE sections SET body_md='본문' WHERE note_id IN (?1, ?2)", rusqlite::params![a, b]).unwrap();
    note(&state, &on.wiki_folder_id, "주제1");
    let st = brain::status(&state.db.lock(), &ws).unwrap();
    assert_eq!((st.pending, st.topics, st.calls_today, st.call_cap), (2, 1, 0, 200), "목차 노트는 주제로 세지 않는다");

    let tidy: String = state.db.lock().query_row("SELECT id FROM automations WHERE workspace_id=?1 AND kind='tidy'", [&ws], |r| r.get(0)).unwrap();
    state.db.lock().execute("INSERT INTO automation_ledger(automation_id, note_id, def_hash, at) VALUES (?1, ?2, 'h', ?3)", rusqlite::params![tidy, a, now_iso()]).unwrap();
    assert_eq!(brain::status(&state.db.lock(), &ws).unwrap().pending, 1);
    let _ = b;
    let (y, m, d) = brise_lib::util::today_ymd_local();
    state.db.lock().execute("INSERT INTO ai_usage(workspace_id, day, action_type, provider, calls) VALUES (?1, ?2, 'automation', 'ollama', 7)", rusqlite::params![ws, format!("{y:04}-{m:02}-{d:02}")]).unwrap();
    assert_eq!(brain::status(&state.db.lock(), &ws).unwrap().calls_today, 7);
}

/// 설정 키 6+2 — 기본값·왕복·잘못된 값 거부, 기기 키 vs 노트북 키.
#[test]
fn w3_brain_setting_keys_roundtrip_default_and_reject_bad_values() {
    let (_t, state, ws, _p) = world();
    let mut conn = state.db.lock();
    let all = settings::get_all(&conn).unwrap();
    for (k, v) in [
        ("brain_enabled", json!(false)),
        ("brain_tidy_period", json!("daily")),
        ("brain_tidy_at", json!("03:00")),
        ("brain_report_period", json!("daily")),
        ("brain_report_day", json!(0)),
        ("brain_daily_call_cap", json!(200)),
        ("wiki_folder_id", json!("")),
        ("wiki_index_note_id", json!("")),
    ] {
        assert_eq!(all.get(k), Some(&v), "기본값 {k}");
    }
    let mut good = BTreeMap::new();
    for (k, v) in [
        ("brain_enabled", json!(true)),
        ("brain_tidy_period", json!("monthly")),
        ("brain_tidy_at", json!("23:30")),
        ("brain_report_period", json!("monthly")),
        ("brain_report_day", json!(6)),
        ("brain_daily_call_cap", json!(50)),
        ("wiki_folder_id", json!("folder-xyz")),
        ("wiki_index_note_id", json!("note-xyz")),
    ] {
        good.insert(k.to_string(), v);
    }
    settings::set(&mut conn, &good).unwrap();
    let back = settings::get_all(&conn).unwrap();
    for (k, v) in &good {
        assert_eq!(back.get(k), Some(v), "왕복 {k}");
    }
    // 기기 키는 전역 settings, 노트북 키는 workspace_settings 에 산다.
    let global: i64 = conn.query_row("SELECT COUNT(*) FROM settings WHERE key LIKE 'brain_%'", [], |r| r.get(0)).unwrap();
    let notebook: i64 = conn.query_row("SELECT COUNT(*) FROM workspace_settings WHERE workspace_id=?1 AND key LIKE 'wiki_%'", [&ws], |r| r.get(0)).unwrap();
    // 7 = 기기 키 6 + brain_light_model(토큰 경제 E2, 기본값 시드).
    assert_eq!((global, notebook), (7, 2));

    for (k, bad) in [
        ("brain_enabled", json!("yes")),
        ("brain_tidy_period", json!("hourly")),
        ("brain_tidy_at", json!("25:00")),
        ("brain_report_period", json!("hourly")),
        ("brain_report_day", json!(7)),
        ("brain_daily_call_cap", json!(0)),
        ("brain_daily_call_cap", json!(100_000)),
        ("wiki_folder_id", json!(5)),
    ] {
        let mut e = BTreeMap::new();
        e.insert(k.to_string(), bad.clone());
        assert!(settings::set(&mut conn, &e).is_err(), "{k}={bad} 는 거부돼야 한다");
    }
}

/// 위키 포인터는 설정 복사로 다른 노트북에 따라가지 않는다(역할 칸이 W9 전까지 안 옮겨지므로).
#[test]
fn w3_wiki_pointers_are_not_copied_into_a_new_notebook() {
    let (_t, state, ws, _p) = world();
    let mut conn = state.db.lock();
    let mut e = BTreeMap::new();
    e.insert("wiki_folder_id".to_string(), json!("folder-xyz"));
    e.insert("ui_lang".to_string(), json!("fr"));
    settings::set(&mut conn, &e).unwrap();
    let copy = workspaces::create_with_settings(&mut conn, "복사본", Some(&ws)).unwrap();
    let rows = settings::notebook_rows(&conn, &copy.id).unwrap();
    assert!(rows.iter().any(|(k, _)| k == "ui_lang"), "다른 설정은 복사된다");
    assert!(!rows.iter().any(|(k, _)| k.starts_with("wiki_")), "위키 포인터는 비워진다: {rows:?}");
}
