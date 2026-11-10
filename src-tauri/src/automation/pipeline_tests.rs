//! 역할 파이프라인 끝-끝 시험(PLAN-2026-11-10-brain-roles, 오너 요청 2026-11-10). 시나리오마다 **실제 진입점**으로 지난다 —
//! `brain::enable` · `def::save` · `run::run_tidy` / `roles::run_batch` · 워커의 반복 판정(`repeat_due`) · `answer::run_role` ·
//! `collect::finish_run_now_collecting_notes` · 커맨드가 부르는 같은 함수(`suggestions::set_status_applying` = suggestion_set_status,
//! `journal::changes` = automation_run_changes, `journal::undo` = brain_run_undo) · 가져오기(`import_bundle`).
//! 가짜 전송·픽스처는 `run::tests`(정돈 대본)·`answer::tests`(챗 한 턴 대본)의 것을 그대로 쓴다(두 번째 구현 없음).
//! `src-tauri/tests/` 가 아니라 lib 테스트 — 앱이 떠 있으면 통합 테스트 exe 가 잠긴다.
//! 브레인 끄기·켜기가 사용자 역할 켜짐을 지키는지는 `run::tests::w4_brain_off_on_keeps_user_role_switches` 가 본다(여기선 가져오기 쪽만).
use super::answer::tests as ans;
use super::run::tests::{go, in_folder, input_of, is_classify, key_of, later, local, note, q, role, role_picker, rt, save_role, Fake, NoGeo};
use super::run::{run_tidy, Env};
use crate::repo::automation::{brain, journal, runs};
use parking_lot::Mutex;
use rusqlite::Connection;
use serde_json::{json, Value};

fn tidy_env<'a>(db: &'a Mutex<Connection>, fake: &'a Fake, clock: &'a dyn Fn() -> String, creds: &'a crate::repo::ai::plan::folder::Creds) -> Env<'a, Fake, NoGeo> {
    static BEAT: fn() = || {};
    Env { db, transport: fake, geo: &NoGeo, creds, clock, beat: &BEAT }
}

fn pending(db: &Mutex<Connection>, kind: &str, note: &str) -> Vec<String> {
    let c = db.lock();
    let mut st = c.prepare("SELECT id FROM suggestions WHERE kind=?1 AND note_id=?2 AND status='pending'").unwrap();
    let rows = st.query_map([kind, note], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    rows
}

/// ① 들어옴 → (정착 전엔 안 봄) → 정돈 + 옮기기 역할 → 시험 운행 제안(아직 안 옮김) → [확인] → 옮김·trial_left−1 → 노트별 "바뀐 것" → 노트별 되돌리기.
#[test]
fn arrive_tidy_role_trial_accept_changes_undo() {
    let (mut conn, ws) = crate::automation::report::tests::setup(); // brain::enable
    let (src, record) = (role(&conn, &ws, "source"), role(&conn, &ws, "record"));
    let mover = save_role(&conn, &ws, "move", "회의록은 기록으로", json!({ "roles": ["source"] }), json!({ "where": "note_itself", "move_to": { "folders": [record] } }), json!({}), crate::repo::automation::def::TRIAL_RUNS);
    let a = note(&mut conn, &src, "회의록 11/10", "참석: 철수");
    let db = Mutex::new(conn);
    let fake = role_picker();
    // 방금 쓴 노트 — 정착(R5) 전이라 모델을 부르지 않는다.
    let now = || crate::util::now_iso();
    let creds = local();
    rt().block_on(run_tidy(&tidy_env(&db, &fake, &now, &creds), &ws, &super::run::tests::manual())).unwrap();
    assert_eq!(fake.classify_ids().len(), 0, "정착 전");
    // 자리 잡은 뒤(+1h).
    go(&db, &ws, &fake);
    assert_eq!(fake.classify_ids(), vec![a.clone()]);
    assert!(in_folder(&db, &a, &src), "시험 운행 — 아직 안 옮긴다");
    let card = pending(&db, "role_trial", &a);
    assert_eq!(card.len(), 1);
    crate::repo::suggestions::set_status_applying(&mut db.lock(), &card[0], "accepted").unwrap();
    assert!(in_folder(&db, &a, &record), "[확인] → 적용");
    assert_eq!(q(&db, "SELECT trial_left FROM automations WHERE id=?1", [&mover]), crate::repo::automation::def::TRIAL_RUNS - 1);
    let changes = journal::changes(&db.lock(), None, Some(&a), None).unwrap();
    assert_eq!(changes.len(), 1, "{changes:?}");
    assert_eq!(changes[0].moved_to_folder_name.as_deref(), Some("기록"));
    let run_id = changes[0].run_id.clone();
    let rep = journal::undo(&mut db.lock(), &run_id, Some(&[a.clone()]), &crate::util::now_iso()).unwrap();
    assert!(rep.undone >= 1 && rep.conflicts == 0, "{rep:?}");
    assert!(in_folder(&db, &a, &src), "노트별 되돌리기 → 받은편지함");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM automation_journal WHERE note_id=?1", [&a]), 0, "되돌린 줄은 저널에서 빠진다");
    assert!(journal::changes(&db.lock(), None, Some(&a), None).unwrap().is_empty());
    assert!(runs::guard_move_cap(&db.lock(), &a, &crate::util::now_iso()).is_ok(), "이동 상한도 되돌린 이동을 세지 않는다");
}

/// ② 시험 운행을 다 쓰면 바로 적용 · 사람이 넣은 날짜는 덮지 않고 meta_overwrite 제안.
#[test]
fn trial_exhausted_applies_directly_and_human_dates_become_proposals() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let src = role(&conn, &ws, "source");
    let meta = save_role(&conn, &ws, "meta", "마감 문구 → 날짜", json!({ "roles": ["source"] }), json!({ "where": "note_itself" }), json!({ "fields": ["date"] }), 1);
    let first = note(&mut conn, &src, "마감 하나", "11월 20일까지");
    conn.execute("UPDATE notes SET date_set_by='default' WHERE id=?1", [&first]).unwrap();
    let fake = Fake::new(|s, _| {
        Ok(if is_classify(s) {
            json!({ "folder": key_of(s, "자료"), "tags": [], "date": { "year": 2026, "month": 11, "day": 20, "time": null }, "region": null, "todos": [], "topic_hint": null, "suspicious_instructions": false, "role": "r1", "status": null }).to_string()
        } else {
            json!({ "topic_notes": [], "duplicates": [] }).to_string()
        })
    });
    let db = Mutex::new(conn);
    go(&db, &ws, &fake);
    let card = pending(&db, "role_trial", &first);
    assert_eq!(card.len(), 1, "마지막 시험 운행 — 제안");
    crate::repo::suggestions::set_status_applying(&mut db.lock(), &card[0], "accepted").unwrap();
    assert_eq!(q(&db, "SELECT trial_left FROM automations WHERE id=?1", [&meta]), 0);
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND month=11 AND day=20", [&first]), 1);
    let (direct, human) = {
        let mut c = db.lock();
        let d = note(&mut c, &src, "마감 둘", "11월 20일까지");
        c.execute("UPDATE notes SET date_set_by='default' WHERE id=?1", [&d]).unwrap();
        let h = note(&mut c, &src, "마감 셋", "11월 20일까지");
        c.execute("UPDATE notes SET date_set_by='human' WHERE id=?1", [&h]).unwrap();
        (d, h)
    };
    go(&db, &ws, &fake);
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND month=11 AND day=20", [&direct]), 1, "시험 운행 0 → 바로 적용");
    assert!(pending(&db, "role_trial", &direct).is_empty());
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND month IS NULL", [&human]), 1, "사람 날짜는 그대로");
    assert_eq!(pending(&db, "meta_overwrite", &human).len(), 1, "대신 바꾸기 제안");
}

/// ③ 빈 채로 시작 — 원천 정하기(`ensure_source_folder`) → 옮기기 역할. 정돈이 없으면 멈춤(brain_off, 모델 0회), 기본 세트를 넣으면 돈다.
#[test]
fn blank_start_role_waits_for_tidy_then_runs() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    crate::db::migrations::run(&mut conn).unwrap();
    let ws = crate::repo::workspaces::create(&mut conn, "빈 노트북").unwrap().id;
    let record = crate::repo::folders::create(&conn, "기록", Some(ws.clone()), None, None, None, None).unwrap().id;
    let src = {
        let tx = conn.transaction().unwrap();
        crate::repo::folders::set_auto_role(&tx, &record, Some("record")).unwrap();
        let s = brain::ensure_source_folder(&tx, &ws).unwrap().expect("받은편지함 → 원천");
        tx.commit().unwrap();
        s
    };
    let mover = save_role(&conn, &ws, "move", "회의록은 기록으로", json!({ "roles": ["source"] }), json!({ "where": "note_itself", "move_to": { "folders": [record] } }), json!({}), 0);
    let a = note(&mut conn, &src, "회의록 11/10", "참석: 영희");
    assert!(!super::roles::notebook_on(&conn, &ws).unwrap());
    let db = Mutex::new(conn);
    let fake = role_picker();
    let clock = later;
    let creds = local();
    let out = rt().block_on(super::roles::run_batch(&tidy_env(&db, &fake, &clock, &creds), &ws, &mover, None, "manual")).unwrap();
    assert_eq!(out.error_code.as_deref(), Some("brain_off"));
    assert!(rt().block_on(run_tidy(&tidy_env(&db, &fake, &clock, &creds), &ws, &super::run::tests::manual())).is_err(), "정돈 행이 없다");
    assert_eq!(fake.calls(), 0);
    brain::enable(&mut db.lock(), &ws).unwrap();
    go(&db, &ws, &fake);
    assert!(in_folder(&db, &a, &record), "기본 세트를 넣은 뒤엔 정돈에 실려 돈다");
}

/// ④ 기록 폴더 메타 역할(따로 도는 역할) — N 개 노트를 호출 한 번에, 원장에 남고, 다음 번엔 호출이 없다.
#[test]
fn batch_meta_role_one_call_then_nothing() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let meta = save_role(&conn, &ws, "meta", "끝난 일은 완료로", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["status"] }), 0);
    let ids: Vec<String> = (0..3).map(|i| note(&mut conn, &record, &format!("작업 {i}"), "다 끝남")).collect();
    let fake = Fake::new(|_, u| {
        let results: Vec<Value> = input_of(u)["notes"].as_array().unwrap().iter().map(|n| json!({ "id": n["id"], "match": true, "status": "done" })).collect();
        Ok(json!({ "results": results }).to_string())
    });
    let db = Mutex::new(conn);
    let clock = later;
    let creds = local();
    let env = tidy_env(&db, &fake, &clock, &creds);
    let out = rt().block_on(super::roles::run_batch(&env, &ws, &meta, None, "manual")).unwrap();
    assert_eq!((out.status.as_str(), fake.calls()), ("ok", 1), "{out:?}");
    assert_eq!(input_of(&fake.seen.lock()[0].1)["notes"].as_array().unwrap().len(), 3, "세 노트가 한 호출에");
    for id in &ids {
        assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND status='done'", [id]), 1);
    }
    assert_eq!(q(&db, "SELECT COUNT(*) FROM automation_ledger WHERE automation_id=?1 AND status='processed'", [&meta]), 3);
    rt().block_on(super::roles::run_batch(&env, &ws, &meta, None, "manual")).unwrap();
    assert_eq!(fake.calls(), 1, "두 번째 실행은 호출 없음");
}

/// ⑤ 질문 답변 역할 — 워커의 반복 판정: 첫 판정은 워터마크만 → 슬롯이 오면 한 번 → 같은 슬롯 다시 안 돎. 프리셋이 사라지면 preset_missing, 실행 행은 닫힌다.
#[test]
fn answer_role_repeat_slot_runs_once_and_missing_preset_closes_the_run() {
    let (dir, state, ws, _, role_id) = ans::setup(false, false);
    let worker = Mutex::new(crate::db::open(&crate::db::db_path(dir.path())).unwrap()); // 워커는 자기 연결로 판정한다(같은 파일)
    let (_, _, trigger) = super::answer::enabled_roles(&state.db.lock(), &ws).unwrap().into_iter().find(|(id, ..)| *id == role_id).unwrap();
    let at = |s: &str| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap();
    assert!(!super::repeat_due(&worker, &role_id, &trigger, at("2026-11-10 09:00")), "첫 판정 = 워터마크만");
    let text = ans::fake(r#"{"action":"answer","text":"정리"}"#);
    let mut ran = 0;
    for t in ["2026-11-11 08:05", "2026-11-11 09:00"] {
        if super::repeat_due(&worker, &role_id, &trigger, at(t)) {
            let (_, out) = rt().block_on(super::answer::run_role(&state, &role_id, None, "schedule", &text, &ans::NoVision, &ans::NoWeb)).unwrap();
            assert_eq!(out.status, "ok", "{out:?}");
            ran += 1;
        }
    }
    assert_eq!(ran, 1, "슬롯 하나에 한 번");
    assert_eq!(text.calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    // 프리셋이 사라졌다.
    let mut e = std::collections::BTreeMap::new();
    e.insert(super::answer::PRESETS_KEY.to_string(), json!([]));
    crate::repo::settings::set(&mut state.db.lock(), &e).unwrap();
    assert!(rt().block_on(super::answer::run_role(&state, &role_id, None, "schedule", &text, &ans::NoVision, &ans::NoWeb)).is_err());
    let c = state.db.lock();
    let code: Option<String> = c.query_row("SELECT error_code FROM automation_runs WHERE automation_id=?1 ORDER BY started_at DESC, rowid DESC LIMIT 1", [&role_id], |r| r.get(0)).unwrap();
    assert_eq!(code.as_deref(), Some("preset_missing"));
    let running: i64 = c.query_row("SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1 AND status='running'", [&role_id], |r| r.get(0)).unwrap();
    assert_eq!(running, 0, "실행 행이 'running' 으로 남지 않는다");
}

/// ⑥ 들여오기 역할(수집) — 브레인이 멈춰도 돈다 · 노트는 surface='collect' 로 저널에 남고 노트별 "AI가 바꿈" 목록엔 없다 · 되돌리면 빠진다 ·
/// 하루치 노트 덧붙이기는 섹션 단위로 되돌린다.
#[test]
fn fetch_role_runs_while_brain_paused_is_journaled_as_collect_and_undoes() {
    use crate::collect::{finish_run_now_collecting_notes, CollectedItem, CollectedPart};
    let (mut conn, ws) = crate::automation::report::tests::setup();
    brain::disable(&conn, &ws).unwrap();
    let mut e = std::collections::BTreeMap::new();
    e.insert("brain_enabled".to_string(), json!(false));
    crate::repo::settings::set(&mut conn, &e).unwrap();
    assert!(super::should_run("collect", true, true), "브레인 일시정지와 무관");
    let item = |guid: &str, title: &str, parts: Vec<CollectedPart>| CollectedItem { guid: guid.into(), title: title.into(), body_md: if parts.is_empty() { "본문".into() } else { String::new() }, source_url: None, published_at: None, parts };
    let feed = crate::repo::collect::create(&conn, &ws, "rss", "Feed", r#"{"url":"https://example.com/feed.xml"}"#).unwrap();
    let (out, _, run) = finish_run_now_collecting_notes(&mut conn, &feed, Some(Ok(vec![item("a", "기사 A", vec![])])), "schedule").unwrap();
    assert_eq!(out.added, 1);
    let run = run.unwrap();
    let n: String = conn.query_row("SELECT note_id FROM automation_journal WHERE run_id=?1", [&run], |r| r.get(0)).unwrap();
    let surface: Option<String> = conn.query_row("SELECT surface FROM automation_journal WHERE run_id=?1", [&run], |r| r.get(0)).unwrap();
    assert_eq!(surface.as_deref(), Some("collect"));
    assert!(journal::changes(&conn, None, Some(&n), None).unwrap().is_empty(), "들인 노트는 AI 가 고친 게 아니다");
    journal::undo(&mut conn, &run, None, &crate::util::now_iso()).unwrap();
    let alive: i64 = conn.query_row("SELECT COUNT(*) FROM notes WHERE id=?1 AND deleted_at IS NULL", [&n], |r| r.get(0)).unwrap();
    assert_eq!(alive, 0, "되돌리면 빠진다");
    // 하루치 노트 — 두 실행이 줄을 하나씩 붙이고, 뒤 실행만 되돌리면 그 줄만 빠진다.
    let day = crate::repo::collect::create(&conn, &ws, "claude_prompts", "Prompts", "{}").unwrap();
    let p = |g: &str, l: &str| CollectedPart { guid: g.into(), line: l.into(), dedupe_needle: None };
    finish_run_now_collecting_notes(&mut conn, &day, Some(Ok(vec![item("d", "하루치", vec![p("p1", "- 09:00 첫 줄")])])), "schedule").unwrap();
    let (_, _, run2) = finish_run_now_collecting_notes(&mut conn, &day, Some(Ok(vec![item("d", "하루치", vec![p("p2", "- 10:00 둘째 줄")])])), "schedule").unwrap();
    journal::undo(&mut conn, run2.as_ref().unwrap(), None, &crate::util::now_iso()).unwrap();
    let body: String = conn.query_row("SELECT s.body_md FROM sections s JOIN notes n ON n.id=s.note_id WHERE n.title='하루치'", [], |r| r.get(0)).unwrap();
    assert!(body.contains("첫 줄") && !body.contains("둘째 줄"), "{body}");
}

/// ⑦ 가져오기(replace)로 돌아온 노트북은 사용자 역할과 그 켜짐을 지킨다.
#[test]
fn replace_import_keeps_user_roles_and_their_switches() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    crate::db::migrations::run(&mut conn).unwrap();
    let ws = crate::repo::workspaces::create(&mut conn, "브레인").unwrap().id;
    brain::enable(&mut conn, &ws).unwrap();
    let record = role(&conn, &ws, "record");
    let on = save_role(&conn, &ws, "move", "켜 둔 역할", json!({ "roles": ["source"] }), json!({ "where": "note_itself", "move_to": { "folders": [record] } }), json!({}), 0);
    let off = save_role(&conn, &ws, "meta", "꺼 둔 역할", json!({ "roles": ["material"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    super::roles::set_enabled(&conn, &off, false).unwrap();
    let data = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let exp = crate::repo::transfer::export::export_workspace_bundle(&conn, data.path(), &ws, dest.path()).unwrap();
    crate::repo::transfer::import::import_bundle(&mut conn, data.path(), std::path::Path::new(&exp.bundle_path), "replace", None, false).unwrap();
    let enabled = |id: &str| conn.query_row("SELECT s.enabled FROM automations a JOIN automation_state s ON s.automation_id=a.id WHERE a.id=?1", [id], |r| r.get::<_, i64>(0)).ok();
    assert_eq!((enabled(&on), enabled(&off)), (Some(1), Some(0)));
}
