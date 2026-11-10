//! 세컨드 브레인 M1 W2 — 폴더 계획 엔진(`ai_plan_folder_inner`) 전 과정. 가짜 `TextTransport` 로 두 번의 모델 호출을 본다.
mod common;

use brise_lib::commands::ai::ai_plan_folder_inner;
use brise_lib::commands::AppState;
use brise_lib::error::{AppError, AppResult};
use brise_lib::repo::ai::plan::folder::{destination_candidates, role_folders, FolderPlanRequest};
use brise_lib::repo::ai::plan::{PlanActionType, SourceNote};
use brise_lib::repo::ai::{Provider, TextTransport};
use brise_lib::repo::{folders, notes, sections};
use parking_lot::Mutex;
use serde_json::json;

/// 호출마다 큐에서 응답을 하나씩 꺼내고, 받은 사용자 텍스트를 기록한다.
struct Queued {
    replies: Mutex<Vec<String>>,
    prompts: Mutex<Vec<String>>,
}

impl Queued {
    fn new(replies: &[String]) -> Self {
        Self { replies: Mutex::new(replies.iter().rev().cloned().collect()), prompts: Mutex::new(vec![]) }
    }
    fn calls(&self) -> usize {
        self.prompts.lock().len()
    }
}

impl TextTransport for Queued {
    async fn send_text(&self, _p: Provider, _e: String, _k: Option<String>, _m: Option<String>, _sys: String, user: String) -> AppResult<String> {
        self.prompts.lock().push(user);
        self.replies.lock().pop().ok_or_else(|| AppError::Io("no queued reply".into()))
    }
}

fn plan_reply(actions: serde_json::Value) -> String {
    json!({ "title": "정리", "summary": "요약", "actions": actions }).to_string()
}

struct World {
    _tmp: tempfile::TempDir,
    state: AppState,
    folder: String,
    notes: Vec<String>,
}

fn world(bodies: &[(&str, &str)]) -> World {
    let common::Ctx { tmp, conn, data_dir, folder_id } = common::setup();
    let state = AppState::new(conn, data_dir);
    let mut ids = vec![];
    {
        let mut conn = state.db.lock();
        for (title, body) in bodies {
            let note = notes::create(&mut conn, &folder_id, Some((*title).into()), Some(2026)).unwrap();
            let sid = note.sections[0].id.clone();
            sections::update(&mut conn, &sid, None, Some((*body).into()), None).unwrap();
            ids.push(note.note.id);
        }
    }
    World { _tmp: tmp, state, folder: folder_id, notes: ids }
}

fn req(folder: &str) -> FolderPlanRequest {
    FolderPlanRequest { folder_id: folder.to_string(), ..Default::default() }
}

fn block_on<F: std::future::Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
}

#[test]
fn folder_plan_runs_collect_model_finalize_and_scopes_the_result() {
    let w = world(&[("회의록", "본문1"), ("메모", "본문2")]);
    let reply = plan_reply(json!([
        { "id": "d", "type": "delete_note", "description": "", "payload": { "noteId": w.notes[0] } },
        { "id": "inj", "type": "delete_note", "description": "", "payload": { "noteId": "not-in-folder" } },
    ]));
    let t = Queued::new(&[reply]);
    let plan = block_on(ai_plan_folder_inner(&w.state, req(&w.folder), &t)).unwrap().expect("plan");
    assert_eq!(plan.actions.len(), 1, "폴더 밖 노트를 겨눈 동작은 버려진다");
    assert_eq!(plan.filtered_out_of_scope_count, Some(1));
    let scope = plan.apply_scope.unwrap();
    assert!(scope.workspace_id.is_some(), "워크스페이스 id 를 Rust 가 채운다");
    assert!(scope.note_revisions.contains_key(&w.notes[0]));
    let prompt = t.prompts.lock()[0].clone();
    assert!(prompt.contains("회의록") && prompt.contains("노트 목록:"));
    assert!(!prompt.contains("목적지 후보 폴더"), "destinations 를 안 주면 수동 폴더 정리의 기존 프롬프트 그대로");
}

#[test]
fn empty_or_ai_excluded_folders_never_call_the_model() {
    let w = world(&[]);
    let t = Queued::new(&[]);
    assert!(block_on(ai_plan_folder_inner(&w.state, req(&w.folder), &t)).unwrap().is_none());

    let w = world(&[("비공개", "x")]);
    {
        let mut conn = w.state.db.lock();
        folders::set_exclusions(&mut conn, &w.folder, false, true).unwrap();
    }
    assert!(block_on(ai_plan_folder_inner(&w.state, req(&w.folder), &t)).unwrap().is_none());
    assert_eq!(t.calls(), 0);
}

#[test]
fn destinations_block_lists_rules_folders_with_their_role_and_first_rule_line() {
    let w = world(&[("노트", "본문")]);
    let rules_folder = {
        let mut conn = w.state.db.lock();
        folders::create(&mut conn, "프로젝트", None, None, None, Some("프로젝트 노트만\n둘째 줄".into()), None).unwrap().id
    };
    let t = Queued::new(&[plan_reply(json!([{ "id": "c", "type": "create_note", "description": "", "payload": { "bodyMd": "b" } }]))]);
    let r = FolderPlanRequest { destinations: Some(vec![]), ..req(&w.folder) };
    block_on(ai_plan_folder_inner(&w.state, r, &t)).unwrap();
    let prompt = t.prompts.lock()[0].clone();
    assert!(prompt.contains("목적지 후보 폴더:"));
    assert!(prompt.contains(&format!("[{rules_folder}] \"프로젝트\" (역할: rules) 지침: 프로젝트 노트만")));
    assert!(!prompt.contains("둘째 줄"));
}

#[test]
fn role_folders_and_destination_candidates_follow_folder_role() {
    let w = world(&[]);
    let (with_rules, excluded, plain) = {
        let mut conn = w.state.db.lock();
        let a = folders::create(&mut conn, "지침있음", None, None, None, Some("지침".into()), None).unwrap().id;
        let b = folders::create(&mut conn, "제외", None, None, None, Some("지침".into()), None).unwrap().id;
        folders::set_exclusions(&mut conn, &b, false, true).unwrap();
        let c = folders::create(&mut conn, "지침없음", None, None, None, None, None).unwrap().id;
        (a, b, c)
    };
    let conn = w.state.db.lock();
    let ws: String = conn.query_row("SELECT workspace_id FROM folders WHERE id=?1", [&w.folder], |r| r.get(0)).unwrap();
    let got: Vec<String> = destination_candidates(&conn, &ws).unwrap().into_iter().map(|f| f.id).collect();
    assert_eq!(got, vec![with_rules.clone()], "rules 있는 사용자 폴더만 — AI 제외·지침 없음은 후보가 아니다 ({excluded} {plain})");
    assert_eq!(role_folders(&conn, &ws).unwrap().len(), 1);
}

#[test]
fn merge_candidates_trigger_a_second_pass_from_full_bodies() {
    let w = world(&[("A", "전문 A 본문"), ("B", "전문 B 본문")]);
    let first = plan_reply(json!([{ "id": "m", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": [w.notes[0], w.notes[1]], "title": "요약 병합", "bodyMd": "요약" } }]));
    let second = plan_reply(json!([{ "id": "dm", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": [w.notes[0], w.notes[1]], "title": "합본", "bodyMd": "전문 A 전문 B" } }]));
    let t = Queued::new(&[first, second]);
    let plan = block_on(ai_plan_folder_inner(&w.state, req(&w.folder), &t)).unwrap().expect("plan");
    assert_eq!(t.calls(), 2);
    assert!(t.prompts.lock()[1].contains("전문 A 본문") && t.prompts.lock()[1].contains("[2단계 병합 초안]"));
    assert_eq!(plan.actions.len(), 1);
    assert_eq!(plan.actions[0].id, "dm");
    let sources: &Vec<SourceNote> = plan.actions[0].payload.source_notes.as_ref().unwrap();
    assert_eq!(sources.len(), 2);
    assert_eq!(plan.actions[0].payload.folder_id.as_deref(), Some(w.folder.as_str()));
}

#[test]
fn a_failed_second_pass_leaves_no_merge_and_no_plan() {
    let w = world(&[("A", "a"), ("B", "b")]);
    let first = plan_reply(json!([{ "id": "m", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": [w.notes[0], w.notes[1]], "bodyMd": "요약" } }]));
    let t = Queued::new(&[first, "죄송합니다".to_string()]);
    assert!(block_on(ai_plan_folder_inner(&w.state, req(&w.folder), &t)).unwrap().is_none());
}

#[test]
fn allowed_kinds_keep_only_what_the_caller_may_do() {
    let w = world(&[("A", "a")]);
    let reply = plan_reply(json!([
        { "id": "c", "type": "create_note", "description": "", "payload": { "bodyMd": "b" } },
        { "id": "d", "type": "delete_note", "description": "", "payload": { "noteId": w.notes[0] } },
    ]));
    let t = Queued::new(&[reply]);
    let r = FolderPlanRequest { allowed_kinds: Some(vec![PlanActionType::CreateNote]), ..req(&w.folder) };
    let plan = block_on(ai_plan_folder_inner(&w.state, r, &t)).unwrap().unwrap();
    assert_eq!(plan.actions.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["c"]);
}

#[test]
fn policy_below_organize_is_rejected_before_any_model_call() {
    let w = world(&[("A", "a")]);
    {
        let mut conn = w.state.db.lock();
        let mut e = std::collections::BTreeMap::new();
        e.insert("ai_policy_level".to_string(), json!("refine"));
        brise_lib::repo::settings::set(&mut conn, &e).unwrap();
    }
    let t = Queued::new(&[]);
    let err = block_on(ai_plan_folder_inner(&w.state, req(&w.folder), &t)).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)), "{err:?}");
    assert_eq!(t.calls(), 0);
}
