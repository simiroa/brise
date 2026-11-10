//! 세컨드 브레인 M1 W1 — 쓰기 경로(plan_apply) 시나리오. specs/automation/scenarios.yaml 의 W1 행.
//! 새 동작 종류는 JSON 으로 만들어 `ai_apply_plan_inner` 로 구동한다(수동 경로도 같은 관문을 지난다).
mod common;

use brise_lib::commands::{ai, AppState};
use brise_lib::repo::{folders, notes};
use serde_json::json;

fn plan(kind: &str, payload: serde_json::Value) -> Vec<ai::AiPlanAction> {
    vec![serde_json::from_value(json!({ "action_id": format!("{kind}-1"), "kind": kind, "payload": payload }))
        .expect("known action kind")]
}

fn scope_of(state: &AppState, folder_ids: Vec<String>, note_ids: &[String]) -> (String, ai::AiPlanScope) {
    let conn = state.db.lock();
    let ws: String = conn.query_row("SELECT workspace_id FROM folders WHERE id=?1", [&folder_ids[0]], |r| r.get(0)).unwrap();
    let mut scope = ai::AiPlanScope { folder_ids, ..Default::default() };
    for id in note_ids {
        let s = notes::note_summary(&conn, id).unwrap();
        scope.note_revisions.insert(id.clone(), s.updated_at);
        scope.note_folder_ids.insert(id.clone(), s.folder_id);
    }
    (ws, scope)
}

fn seeded() -> (tempfile::TempDir, AppState, String) {
    let common::Ctx { tmp, conn, data_dir, folder_id } = common::setup();
    let state = AppState::new(conn, data_dir);
    let note_id = {
        let mut conn = state.db.lock();
        notes::create(&mut conn, &folder_id, Some("메모".into()), Some(2026)).unwrap().note.id
    };
    (tmp, state, note_id)
}

/// R1-ai-excluded-dest — AI 제외 폴더로의 이동은 거부(범위·목적지 Rust 강제).
#[test]
fn w1_move_into_ai_excluded_folder_is_rejected() {
    let (_c, state, note_id) = seeded();
    let (src, excluded) = {
        let mut conn = state.db.lock();
        let src: String = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [&note_id], |r| r.get(0)).unwrap();
        let f = folders::create(&mut conn, "비공개", None, None, None, None, None).unwrap();
        folders::set_exclusions(&mut conn, &f.id, false, true).unwrap();
        (src, f.id)
    };
    let (ws, scope) = scope_of(&state, vec![src.clone(), excluded.clone()], std::slice::from_ref(&note_id));
    let out = ai::ai_apply_plan_inner(
        ws, scope, "exec-excl".into(),
        plan("move_note", json!({ "note_id": note_id, "folder_id": excluded })),
        &state,
    ).unwrap();
    assert_eq!(out[0].status, ai::AiPlanActionStatus::Failed, "{out:?}");
    let conn = state.db.lock();
    let now_in: String = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [&note_id], |r| r.get(0)).unwrap();
    assert_eq!(now_in, src, "거부된 이동은 노트를 옮기지 않는다");
}

/// S-map-needs-coords — 지역 이름과 좌표가 함께 들어가야 지도에 뜬다(F23).
#[test]
fn w1_set_meta_region_writes_coordinates() {
    let (_c, state, note_id) = seeded();
    let folder = state.db.lock().query_row("SELECT folder_id FROM notes WHERE id=?1", [&note_id], |r| r.get::<_, String>(0)).unwrap();
    let (ws, scope) = scope_of(&state, vec![folder], std::slice::from_ref(&note_id));
    let out = ai::ai_apply_plan_inner(
        ws, scope, "exec-geo".into(),
        plan("set_meta", json!({ "note_id": note_id, "region": "부산", "lat": 35.1796, "lng": 129.0756 })),
        &state,
    ).unwrap();
    assert_eq!(out[0].status, ai::AiPlanActionStatus::Applied, "{out:?}");
    let conn = state.db.lock();
    let (region, lat, lng): (Option<String>, Option<f64>, Option<f64>) =
        conn.query_row("SELECT region, lat, lng FROM notes WHERE id=?1", [&note_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
    assert_eq!(region.as_deref(), Some("부산"));
    assert_eq!((lat, lng), (Some(35.1796), Some(129.0756)));
}

/// S-date-replaces-primary — 날짜는 대표 날짜를 **바꾼다**(추가하면 달력에 두 번 뜬다, F24).
#[test]
fn w1_set_meta_date_replaces_the_primary_date() {
    let (_c, state, note_id) = seeded();
    let folder = state.db.lock().query_row("SELECT folder_id FROM notes WHERE id=?1", [&note_id], |r| r.get::<_, String>(0)).unwrap();
    let (ws, scope) = scope_of(&state, vec![folder], std::slice::from_ref(&note_id));
    let out = ai::ai_apply_plan_inner(
        ws, scope, "exec-date".into(),
        plan("set_meta", json!({ "note_id": note_id, "year": 2026, "month": 10, "day": 8, "start_time": "15:00" })),
        &state,
    ).unwrap();
    assert_eq!(out[0].status, ai::AiPlanActionStatus::Applied, "{out:?}");
    let conn = state.db.lock();
    let rows: i64 = conn.query_row("SELECT COUNT(*) FROM note_dates WHERE note_id=?1", [&note_id], |r| r.get(0)).unwrap();
    assert_eq!(rows, 1, "날짜 행이 늘면 달력에 중복으로 뜬다");
    let (m, d, t): (Option<i64>, Option<i64>, Option<String>) = conn
        .query_row("SELECT month, day, start_time FROM notes WHERE id=?1", [&note_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap();
    assert_eq!((m, d, t.as_deref()), (Some(10), Some(8), Some("15:00")));
}

// ── 자동화 호출자(Actor::Automation)와 새 동작 종류 ───────────────────────────────────────────────

use brise_lib::repo::ai::plan_apply::{apply_actions, Actor};
use brise_lib::repo::settings;
use brise_lib::util::now_iso;
use std::collections::BTreeMap;

fn enable_ai(state: &AppState) {
    let mut conn = state.db.lock();
    let mut entries = BTreeMap::new();
    entries.insert("ai_enabled".to_string(), json!(true));
    settings::set(&mut conn, &entries).unwrap();
}

fn folder_of(state: &AppState, note_id: &str) -> String {
    state.db.lock().query_row("SELECT folder_id FROM notes WHERE id=?1", [note_id], |r| r.get(0)).unwrap()
}

fn new_folder(state: &AppState, name: &str, rules: Option<&str>) -> String {
    let mut conn = state.db.lock();
    folders::create(&mut conn, name, None, None, None, rules.map(String::from), None).unwrap().id
}

fn new_note(state: &AppState, folder: &str, title: &str) -> String {
    let mut conn = state.db.lock();
    notes::create(&mut conn, folder, Some(title.into()), Some(2026)).unwrap().note.id
}

fn run(state: &AppState, actor: &Actor, folders_in_scope: &[&str], notes_in_scope: &[&str], exec: &str, kind: &str, payload: serde_json::Value) -> ai::AiPlanActionResult {
    let mut conn = state.db.lock();
    let ws: String = conn.query_row("SELECT workspace_id FROM folders WHERE id=?1", [folders_in_scope[0]], |r| r.get(0)).unwrap();
    let ids: Vec<String> = notes_in_scope.iter().map(|s| s.to_string()).collect();
    let scope = ai::AiPlanScope::hydrate(&conn, &ids, folders_in_scope.iter().map(|s| s.to_string()).collect()).unwrap();
    let mut out = apply_actions(&mut conn, &ws, &scope, exec, plan(kind, payload), actor, &now_iso).unwrap();
    out.remove(0)
}

fn count(state: &AppState, sql: &str, p: impl rusqlite::Params) -> i64 {
    state.db.lock().query_row(sql, p, |r| r.get(0)).unwrap()
}

/// R15-gate-own-notebook — 자동화 게이트는 **그 노트북**의 `ai_enabled` 를 본다(활성 노트북이 켜져 있어도).
#[test]
fn w1_automation_is_gated_by_its_own_notebook_not_the_active_one() {
    let (_c, state, note_id) = seeded();
    enable_ai(&state); // 활성 노트북은 켜짐
    let folder = folder_of(&state, &note_id);
    let ws: String = state.db.lock().query_row("SELECT workspace_id FROM folders WHERE id=?1", [&folder], |r| r.get(0)).unwrap();
    let mut conn = state.db.lock();
    let scope = ai::AiPlanScope::hydrate(&conn, std::slice::from_ref(&note_id), vec![folder.clone()]).unwrap();
    // 다른 노트북(행 없음 = 기본값 = 꺼짐) — 거부
    let denied = apply_actions(&mut conn, "other-notebook", &scope, "e1", vec![], &Actor::Automation("a".into()), &now_iso);
    assert!(matches!(denied, Err(brise_lib::error::AppError::Validation(_))), "{denied:?}");
    // 자기 노트북은 켜져 있으니 통과(빈 계획)
    assert!(apply_actions(&mut conn, &ws, &scope, "e2", vec![], &Actor::Automation("a".into()), &now_iso).is_ok());
}

/// 역할 없는 폴더(= `rules` 없는 사용자 폴더)에서는 자동화의 어떤 새 동작도 거부된다. 수동 계획은 같은 동작이 통과한다.
#[test]
fn w1_automation_is_rejected_in_a_folder_without_a_role_but_manual_plans_pass() {
    let (_c, state, note_id) = seeded();
    enable_ai(&state);
    let plain = folder_of(&state, &note_id);
    let other = new_folder(&state, "다른", Some("지침"));
    let auto = Actor::Automation("a".into());
    let cases = [
        ("move_note", json!({ "note_id": note_id, "folder_id": other })),
        ("set_meta", json!({ "note_id": note_id, "tags": ["x"] })),
        ("set_meta", json!({ "note_id": note_id, "status": "done" })),
        ("append_section", json!({ "note_id": note_id, "body_md": "본문" })),
        ("create_note", json!({ "folder_id": plain, "body_md": "본문" })),
    ];
    for (i, (kind, payload)) in cases.iter().enumerate() {
        let r = run(&state, &auto, &[&plain, &other], &[&note_id], &format!("auto-{i}"), kind, payload.clone());
        assert_eq!(r.status, ai::AiPlanActionStatus::Failed, "{kind}: {r:?}");
    }
    assert_eq!(folder_of(&state, &note_id), plain, "거부된 이동은 노트를 옮기지 않는다");
    // 같은 이동이 수동 계획(사용자가 검토한 것)에선 통과한다.
    let manual = run(&state, &Actor::AiPlan, &[&plain, &other], &[&note_id], "manual-1", "move_note", json!({ "note_id": note_id, "folder_id": other }));
    assert_eq!(manual.status, ai::AiPlanActionStatus::Applied, "{manual:?}");
}

/// 삭제·병합·덮어쓰기는 `rules` 있는 폴더(옮겨 받기만 허용)에서도 거부된다.
#[test]
fn w1_automation_never_deletes_merges_or_overwrites() {
    let (_c, state, note_id) = seeded();
    enable_ai(&state);
    let folder = folder_of(&state, &note_id);
    state.db.lock().execute("UPDATE folders SET rules='지침' WHERE id=?1", [&folder]).unwrap();
    let second = new_note(&state, &folder, "둘째");
    let auto = Actor::Automation("a".into());
    let cases = [
        ("delete_note", json!({ "note_id": note_id })),
        ("merge_notes", json!({ "source_note_ids": [note_id, second], "folder_id": folder, "body_md": "합침" })),
        ("update_note", json!({ "note_id": note_id, "body_md": "덮어씀" })),
        ("append_section", json!({ "note_id": note_id, "body_md": "본문" })),
    ];
    for (i, (kind, payload)) in cases.iter().enumerate() {
        let r = run(&state, &auto, &[&folder], &[&note_id, &second], &format!("destroy-{i}"), kind, payload.clone());
        assert_eq!(r.status, ai::AiPlanActionStatus::Failed, "{kind}: {r:?}");
    }
    assert_eq!(count(&state, "SELECT COUNT(*) FROM notes WHERE deleted_at IS NOT NULL", []), 0);
}

/// 수동 경로에서 새 동작 종류가 각자의 쓰기 경로를 지난다 — 섹션 덧붙이기·다시 쓰기(토큰 충돌 포함)·링크 멱등.
#[test]
fn w1_new_kinds_write_through_the_manual_path() {
    let (_c, state, note_id) = seeded();
    let folder = folder_of(&state, &note_id);
    let peer = new_note(&state, &folder, "원본");
    let me = Actor::AiPlan;
    let go = |exec: &str, kind: &str, payload: serde_json::Value| run(&state, &me, &[&folder], &[&note_id, &peer], exec, kind, payload);

    assert_eq!(go("a1", "append_section", json!({ "note_id": note_id, "section_name": "기록", "body_md": "첫 줄" })).status, ai::AiPlanActionStatus::Applied);
    let (sid, origin): (String, Option<String>) = state.db.lock()
        .query_row("SELECT id, ai_origin FROM sections WHERE note_id=?1 AND name='기록'", [&note_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(origin.as_deref(), Some("append_section-1"), "AI 가 쓴 섹션은 ai_origin 이 찍힌다");

    assert_eq!(go("a2", "append_to_section", json!({ "note_id": note_id, "section_id": sid, "text": "둘째 줄" })).status, ai::AiPlanActionStatus::Applied);
    let body: String = state.db.lock().query_row("SELECT body_md FROM sections WHERE id=?1", [&sid], |r| r.get(0)).unwrap();
    assert_eq!(body, "첫 줄\n둘째 줄");

    // 다시 쓰기: 낡은 토큰은 CONFLICT(양보), 현재 토큰은 통과.
    let stale = go("a3", "update_section", json!({ "section_id": sid, "body_md": "새 본문", "expected_updated_at": "2000-01-01T00:00:00Z" }));
    assert_eq!(stale.status, ai::AiPlanActionStatus::Failed, "{stale:?}");
    assert!(stale.error.unwrap_or_default().contains("changed since read"));
    let token: String = state.db.lock().query_row("SELECT updated_at FROM sections WHERE id=?1", [&sid], |r| r.get(0)).unwrap();
    assert_eq!(go("a4", "update_section", json!({ "section_id": sid, "body_md": "새 본문", "expected_updated_at": token })).status, ai::AiPlanActionStatus::Applied);

    // 링크: 두 번 요청해도 내부 링크 첨부는 하나.
    assert_eq!(go("a5", "link_notes", json!({ "note_id": note_id, "to_note_id": peer })).status, ai::AiPlanActionStatus::Applied);
    assert_eq!(go("a6", "link_notes", json!({ "note_id": note_id, "to_note_id": peer })).status, ai::AiPlanActionStatus::Applied);
    assert_eq!(count(&state, "SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", rusqlite::params![note_id, peer]), 1);
}

/// 태그는 기본이 "더하기"이고, "바꾸기"는 수동 계획에서만 된다. 상태는 노트북 상태 집합에 있어야 한다.
#[test]
fn w1_set_meta_tags_add_by_default_and_replace_only_when_asked() {
    let (_c, state, note_id) = seeded();
    let folder = folder_of(&state, &note_id);
    let me = Actor::AiPlan;
    let tags = |state: &AppState| -> Vec<String> {
        let conn = state.db.lock();
        let mut stmt = conn.prepare("SELECT t.name FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=?1").unwrap();
        let mut v: Vec<String> = stmt.query_map([&note_id], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        v.sort();
        v
    };
    run(&state, &me, &[&folder], &[&note_id], "t0", "set_meta", json!({ "note_id": note_id, "tags": ["a"] }));
    run(&state, &me, &[&folder], &[&note_id], "t1", "set_meta", json!({ "note_id": note_id, "tags": ["b"] }));
    assert_eq!(tags(&state), vec!["a", "b"], "기본은 더하기");
    run(&state, &me, &[&folder], &[&note_id], "t2", "set_meta", json!({ "note_id": note_id, "tags": ["c"], "tags_mode": "replace" }));
    assert_eq!(tags(&state), vec!["c"]);
    let bad = run(&state, &me, &[&folder], &[&note_id], "t3", "set_meta", json!({ "note_id": note_id, "status": "no-such-status" }));
    assert_eq!(bad.status, ai::AiPlanActionStatus::Failed);
}

/// 주입한 시계가 영수증 시각을 정한다 — 시나리오가 시각을 고정해 시험할 수 있다.
#[test]
fn w1_injected_clock_stamps_the_receipt() {
    let (_c, state, note_id) = seeded();
    let folder = folder_of(&state, &note_id);
    let mut conn = state.db.lock();
    let scope = ai::AiPlanScope::hydrate(&conn, std::slice::from_ref(&note_id), vec![folder.clone()]).unwrap();
    let ws: String = conn.query_row("SELECT workspace_id FROM folders WHERE id=?1", [&folder], |r| r.get(0)).unwrap();
    let fixed = || "2026-10-28T03:00:00.000Z".to_string();
    apply_actions(&mut conn, &ws, &scope, "clock-1", plan("set_meta", json!({ "note_id": note_id, "tags": ["x"] })), &Actor::AiPlan, &fixed).unwrap();
    let at: String = conn.query_row("SELECT created_at FROM ai_plan_action_receipts WHERE execution_id='clock-1'", [], |r| r.get(0)).unwrap();
    assert_eq!(at, "2026-10-28T03:00:00.000Z");
}

/// R15-usage-not-history(앞 절반) — 자동화 쓰기는 사용자 AI 히스토리를 밀어내지 않는다. 수동 계획은 남긴다.
#[test]
fn w1_only_manual_plans_write_ai_history() {
    let (_c, state, note_id) = seeded();
    let folder = folder_of(&state, &note_id);
    let before = count(&state, "SELECT COUNT(*) FROM ai_history", []);
    run(&state, &Actor::AiPlan, &[&folder], &[&note_id], "h1", "set_meta", json!({ "note_id": note_id, "tags": ["x"] }));
    assert_eq!(count(&state, "SELECT COUNT(*) FROM ai_history", []), before + 1);
    enable_ai(&state);
    run(&state, &Actor::Automation("a".into()), &[&folder], &[&note_id], "h2", "set_meta", json!({ "note_id": note_id, "tags": ["y"] }));
    assert_eq!(count(&state, "SELECT COUNT(*) FROM ai_history", []), before + 1, "자동화는 히스토리를 남기지 않는다(거부돼도 마찬가지)");
}
