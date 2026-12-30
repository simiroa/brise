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

/// 방금 쓴 노트를 폴더 훑기로 바로 처리하는 시험용 — 그룹 규칙 "최근 사람 편집 건너뜀"(Y 계약, 기본 7일)을 끄고 다시 통과시킨다.
fn no_human_rule(conn: &Connection, step: &str) {
    conn.execute("UPDATE automation_groups SET rules_json='{\"skip_recent_human_days\":0}' WHERE id=(SELECT group_id FROM automations WHERE id=?1)", [step]).unwrap();
    super::run::tests::pass_group_of(conn, step);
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
    no_human_rule(&conn, &meta);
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
    let item = |guid: &str, title: &str, parts: Vec<CollectedPart>| CollectedItem { subtitle_failure: None, guid: guid.into(), title: title.into(), body_md: if parts.is_empty() { "본문".into() } else { String::new() }, source_url: None, published_at: None, parts };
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
    // X1 — 통과 버전도 돌아온다(그룹 FK 뒤에 되살림), 새로 심긴 내장 줄 id 로 사본이 맞춰져 정돈 그룹이 그대로 통과·머리가 지금 정돈 행이다.
    assert!(crate::repo::automation::groups::list_detailed(&conn, &ws).unwrap().iter().all(|g| g.passed), "가져오기 뒤에도 전부 통과");
    let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
    let eff = crate::repo::automation::passed::effective(&conn, &ws).unwrap();
    assert!(eff.iter().any(|g| g.steps.first() == Some(&tidy)), "정돈 그룹 사본의 머리 = 지금 정돈 행");
}

fn brain_cards(db: &Mutex<Connection>) -> i64 {
    q(db, "SELECT COUNT(*) FROM pet_messages WHERE json_valid(meta) AND json_extract(meta,'$.brain_run') IS NOT NULL", [])
}

fn tag_all() -> Fake {
    Fake::new(|_, u| {
        let results: Vec<Value> = input_of(u)["notes"].as_array().unwrap().iter().map(|n| json!({ "id": n["id"], "match": true, "status": "done", "tags": ["정리"] })).collect();
        Ok(json!({ "results": results }).to_string())
    })
}

/// ⑧ X1 입력 `prev` — 앞 단계 결과 묶음만(범위 밖 노트도, 범위 안 다른 노트는 안 봄) · 승인 대기(확인 필요) 노트는 빠짐 · 중복은 한 번 · 빈 묶음 = 모델 0회 ok(skipped) ·
/// 'folder' 단계는 prev 를 받아도 자기 범위로.
#[test]
fn prev_input_takes_only_the_previous_result_and_skips_when_empty() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    crate::automation::report::tests::seed_tags(&mut conn, &ws, &["정리", "자동"]); // 자동화는 새 태그를 만들지 않는다(M4 ⑤)
    let (record, material) = (role(&conn, &ws, "record"), role(&conn, &ws, "material"));
    let first = save_role(&conn, &ws, "meta", "앞 단계", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["status"] }), 0);
    let next = save_role(&conn, &ws, "meta", "뒤 단계", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    conn.execute("UPDATE automations SET input_source='prev' WHERE id=?1", [&next]).unwrap();
    super::run::tests::pass_group_of(&conn, &next); // 입력도 통과 버전에 든다
    no_human_rule(&conn, &first);
    let (a, b, c) = (note(&mut conn, &record, "가", "끝"), note(&mut conn, &record, "나", "끝"), note(&mut conn, &record, "다", "끝"));
    let outside = note(&mut conn, &material, "범위 밖", "자료");
    let db = Mutex::new(conn);
    let fake = tag_all();
    let (clock, creds) = (later, local());
    let env = tidy_env(&db, &fake, &clock, &creds);
    let run1 = rt().block_on(super::roles::run_batch(&env, &ws, &first, None, "manual")).unwrap();
    assert_eq!(run1.status, "ok");
    runs::log_event(&db.lock(), &first, Some(&run1.run_id), "unsure", Some("meta_overwrite"), Some("date"), Some(&c), None, &later());
    let prev = super::roles::step_result(&db.lock(), &ws, &first).unwrap();
    let mut sorted = prev.clone();
    sorted.sort();
    let mut want = vec![a.clone(), b.clone()];
    want.sort();
    assert_eq!(sorted, want, "옮긴/바꾼 노트, 승인 대기(c)는 빠짐");
    let calls = fake.calls();
    let input = vec![a.clone(), outside.clone(), a.clone()];
    let out = rt().block_on(super::roles::run_batch_with(&env, &ws, &next, None, "after", Some(input))).unwrap();
    assert_eq!(out.status, "ok", "{out:?}");
    let sent: Vec<String> = input_of(&fake.seen.lock()[calls].1)["notes"].as_array().unwrap().iter().map(|n| n["title"].as_str().unwrap().to_string()).collect();
    assert_eq!(sent.len(), 2, "중복은 한 번, 범위 안 b·c 는 안 봄: {sent:?}");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM note_tags WHERE note_id=?1", [&outside]), 1, "범위 밖이어도 앞 단계 결과면 처리");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM note_tags WHERE note_id=?1", [&b]), 0);
    let calls = fake.calls();
    let empty = rt().block_on(super::roles::run_batch_with(&env, &ws, &next, None, "after", Some(vec![]))).unwrap();
    assert_eq!((empty.status.as_str(), fake.calls()), ("ok", calls), "빈 묶음 = 모델 0회, 사슬은 잇는다");
    assert_eq!(runs::get_run(&db.lock(), &empty.run_id).unwrap().report.unwrap()["skipped"], "empty_prev");
    let folder = rt().block_on(super::roles::run_batch_with(&env, &ws, &first, None, "after", Some(vec![]))).unwrap();
    assert!(runs::get_run(&db.lock(), &folder.run_id).unwrap().report.unwrap().get("skipped").is_none(), "'folder' 단계는 prev 를 쓰지 않는다");
}

/// ⑨ X1 알림 — chat = 카드 · silent = 없음 · fail = 실패했을 때만 · approve = 승인할 것(시험 운행 제안)이 생겼을 때만 · report = 카드 없이 다음 보고서의 "액션" 줄(한 번만).
#[test]
fn notify_values_reach_chat_cards_and_the_next_report() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let meta = save_role(&conn, &ws, "meta", "완료 표시", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["status"] }), 0);
    no_human_rule(&conn, &meta);
    let db = Mutex::new(conn);
    let fake = tag_all();
    let broken = Fake::new(|_, _| Err(crate::error::AppError::Io("down".into())));
    let (clock, creds) = (later, local());
    let run = |f: &Fake, notify: &str, trial: i64| {
        {
            let mut c = db.lock();
            crate::repo::automation::def::set_notify(&c, &meta, notify).unwrap();
            c.execute("UPDATE automations SET trial_left=?1 WHERE id=?2", rusqlite::params![trial, meta]).unwrap();
            note(&mut c, &record, &format!("{notify} 노트"), "다 끝남");
        }
        rt().block_on(super::roles::run_batch(&tidy_env(&db, f, &clock, &creds), &ws, &meta, None, "manual")).unwrap()
    };
    run(&fake, "chat", 0);
    assert_eq!(brain_cards(&db), 1, "chat");
    run(&fake, "silent", 0);
    run(&fake, "fail", 0);
    assert_eq!(brain_cards(&db), 1, "silent·fail(성공)은 카드 없음");
    let failed = run(&broken, "fail", 0);
    assert_eq!((failed.status.as_str(), brain_cards(&db)), ("failed", 2), "fail(실패) → 카드");
    run(&fake, "approve", 0);
    assert_eq!(brain_cards(&db), 2, "승인할 것 없음");
    run(&fake, "approve", 1);
    assert_eq!(brain_cards(&db), 3, "시험 운행 제안 → 카드");
    run(&fake, "report", 0);
    assert_eq!(brain_cards(&db), 3, "report 는 카드가 아니라 보고서");
    let today = chrono::Local::now().date_naive();
    let rep = crate::automation::report::run_report(&mut db.lock(), &ws, "2020-01-01T00:00:00Z", today, &later).unwrap();
    let note_id = rep.note_id.expect("액션 줄만으로도 보고서를 쓴다");
    let body: String = db.lock().query_row("SELECT group_concat(body_md, '\n') FROM sections WHERE note_id=?1", [&note_id], |r| r.get(0)).unwrap();
    assert!(body.contains("## 액션") && body.contains("완료 표시 — "), "{body}");
    assert_eq!(rep.report["step_run_ids"].as_array().map(Vec::len), Some(1), "알림 report 인 실행만 싣는다");
    let again = crate::automation::report::run_report(&mut db.lock(), &ws, "2020-01-01T00:00:00Z", today, &later).unwrap();
    assert!(again.note_id.is_none(), "실은 실행은 다시 싣지 않는다: {:?}", again.report);
}

/// ⑩ S6 엔진 규칙 — 자동화가 만든 노트(자동화 실행 아래 create_note 저널)는 도착 트리거를 켜지 않는다. 사람이 만든 노트는 켠다.
#[test]
fn notes_made_by_an_automation_do_not_fire_arrive_triggers() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let arr = save_role(&conn, &ws, "meta", "기록 도착", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    let made = note(&mut conn, &record, "보고서처럼 자동화가 만든 노트", "본문");
    let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
    let run = runs::create_run(&conn, &tidy, "schedule", false, &crate::util::now_iso()).unwrap();
    conn.execute("INSERT INTO automation_journal(run_id, seq, kind, note_id, before_json, after_hash, at) VALUES (?1, 1, 'create_note', ?2, '{}', '', ?3)", rusqlite::params![run, made, crate::util::now_iso()]).unwrap();
    let old = |c: &Connection, id: &str| {
        c.execute("UPDATE sections SET updated_at='2020-01-01T00:00:00Z' WHERE note_id=?1", [id]).unwrap();
        c.execute("UPDATE notes SET updated_at='2020-01-01T00:00:00Z' WHERE id=?1", [id]).unwrap();
    };
    old(&conn, &made);
    let role_of = |c: &Connection| super::roles::load_effective(c, &ws, true).unwrap().into_iter().find(|r| r.id == arr).unwrap();
    assert!(!super::roles::has_candidates(&conn, &ws, &role_of(&conn)).unwrap(), "자동화가 만든 노트로는 도착 트리거가 안 켜진다");
    let human = note(&mut conn, &record, "사람 노트", "본문");
    old(&conn, &human);
    assert!(super::roles::has_candidates(&conn, &ws, &role_of(&conn)).unwrap(), "사람이 만든 노트는 켠다");
}

// ── X2 트리거·조건 확장 ─────────────────────────────────────────────────────────────────

/// 단계 행의 그룹 트리거를 바꾸고 통과 버전으로(사람이 [검사]를 누른 것). 반환: 그룹 id.
fn arrive_group(conn: &Connection, step: &str, trigger: Value) -> String {
    let gid: String = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [step], |r| r.get(0)).unwrap();
    conn.execute("UPDATE automation_groups SET trigger_kind='arrive', trigger_json=?2 WHERE id=?1", rusqlite::params![gid, trigger.to_string()]).unwrap();
    crate::repo::automation::passed::store(conn, &gid, &crate::util::now_iso()).unwrap();
    gid
}

fn role_of(conn: &Connection, ws: &str, id: &str) -> super::roles::UserRole {
    super::roles::load_effective(conn, ws, true).unwrap().into_iter().find(|r| r.id == id).unwrap()
}

fn scan(conn: &Connection, ws: &str, id: &str) -> Vec<String> {
    let mut v = super::roles::event_scan(conn, ws, &role_of(conn, ws, id), chrono::Utc::now()).unwrap();
    v.sort();
    v
}

/// 브레인 자동화(역할 `by`)의 실행 아래 plan_apply 쓰기 하나 — 되돌리기 저널이 남는 진짜 길.
fn automation_write(conn: &mut Connection, ws: &str, by: &str, note: &str, folders: &[&str], action: Value) {
    let run = runs::create_run(conn, by, "schedule", false, &crate::util::now_iso()).unwrap();
    let now = || crate::util::now_iso();
    let r = super::run::exec(conn, ws, &crate::repo::ai::plan_apply::Actor::Automation(by.into()), &run, &[note.to_string()], &folders.iter().map(|f| f.to_string()).collect::<Vec<_>>(), vec![action], &now).unwrap();
    assert_eq!(r[0].status, crate::repo::ai::plan_apply::AiPlanActionStatus::Applied, "{r:?}");
}

/// ⑪ X2 노트 변화 트리거(tag·status·edit·moved) — 처음 훑기는 심기만 · 사람 변화에만 켜진다 · 브레인 자동화가 바꾼 것(남의 실행·자기 실행)은 흡수 ·
/// tag 는 붙은 것만 · 정착 시간은 그룹 값(0 = 바로) · moved 는 그 사이 들어온 것만(새로 만든 노트는 아님) · 실행은 그 묶음 전부를 입력으로 받고 실행 전에 본 것으로 찍는다.
#[test]
fn note_change_triggers_fire_on_human_changes_and_absorb_automation_writes() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let (record, src) = (role(&conn, &ws, "record"), role(&conn, &ws, "source"));
    let meta = save_role(&conn, &ws, "meta", "변화", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    let (a, b) = (note(&mut conn, &record, "가", "본문"), note(&mut conn, &record, "나", "본문"));
    let mut both = vec![a.clone(), b.clone()];
    both.sort();

    // tag
    arrive_group(&conn, &meta, json!({ "event": "tag", "settle_min": 0 }));
    assert!(scan(&conn, &ws, &meta).is_empty(), "처음 훑기는 심기만(소급 없음)");
    crate::repo::note_tags::set_tags(&mut conn, &a, vec!["회의".into()]).unwrap();
    assert_eq!(scan(&conn, &ws, &meta), [a.clone()]);
    assert_eq!(scan(&conn, &ws, &meta), [a.clone()], "실행 전까지는 돌 차례로 남는다");
    automation_write(&mut conn, &ws, &meta, &b, &[&record], json!({ "action_id": "t", "kind": "set_meta", "payload": { "note_id": b, "tags": ["자동"] } }));
    assert_eq!(scan(&conn, &ws, &meta), [a.clone()], "자동화가 붙인 태그는 이벤트가 아니다");
    crate::repo::note_tags::set_tags(&mut conn, &b, vec!["자동".into(), "사람".into()]).unwrap();
    assert_eq!(scan(&conn, &ws, &meta), both, "그 뒤 사람이 붙이면 켜진다");
    // 실행 — 돌 차례 묶음 전부가 입력, 자기 쓰기(태그)는 다시 켜지 않는다.
    let db = Mutex::new(conn);
    let fake = tag_all();
    let (clock, creds) = (later, local());
    let env = tidy_env(&db, &fake, &clock, &creds);
    let out = rt().block_on(super::roles::run_batch_with(&env, &ws, &meta, None, "arrive", None)).unwrap();
    assert_eq!((out.status.as_str(), fake.calls()), ("ok", 1), "{out:?}");
    assert_eq!(input_of(&fake.seen.lock()[0].1)["notes"].as_array().unwrap().len(), 2);
    assert_eq!(runs::get_run(&db.lock(), &out.run_id).unwrap().report.unwrap()["input"], "event");
    assert!(scan(&db.lock(), &ws, &meta).is_empty(), "본 것으로 찍었고 자기 쓰기는 흡수");
    let mut conn = db.into_inner();
    crate::repo::note_tags::set_tags(&mut conn, &a, vec![]).unwrap();
    assert!(scan(&conn, &ws, &meta).is_empty(), "태그 떼기는 이벤트가 아니다");

    // status — 종류가 바뀌면 처음 훑기부터.
    arrive_group(&conn, &meta, json!({ "event": "status", "settle_min": 0 }));
    assert!(scan(&conn, &ws, &meta).is_empty());
    conn.execute("UPDATE notes SET status='in_progress' WHERE id=?1", [&a]).unwrap();
    assert_eq!(scan(&conn, &ws, &meta), [a.clone()]);

    // edit — 정착 시간(그룹 값): 0 이면 바로, 30분이면 방금 고친 노트는 아직.
    arrive_group(&conn, &meta, json!({ "event": "edit", "settle_min": 0 }));
    assert!(scan(&conn, &ws, &meta).is_empty());
    let sec: String = conn.query_row("SELECT id FROM sections WHERE note_id=?1", [&a], |r| r.get(0)).unwrap();
    crate::repo::sections::update(&mut conn, &sec, None, Some("고친 본문".into()), None).unwrap();
    assert_eq!(scan(&conn, &ws, &meta), [a.clone()]);
    arrive_group(&conn, &meta, json!({ "event": "edit", "settle_min": 30 }));
    assert!(scan(&conn, &ws, &meta).is_empty(), "정착 전");
    assert_eq!(super::roles::settle_min(&role_of(&conn, &ws, &meta)), 30, "판정이 그룹 정착 값을 본다");

    // moved — 그 사이 들어온 노트만. 새로 만든 노트·자동화가 옮긴 노트는 아님.
    let (outside, auto) = (note(&mut conn, &src, "밖", "본문"), note(&mut conn, &src, "자동으로 옮겨질", "본문"));
    arrive_group(&conn, &meta, json!({ "event": "moved", "settle_min": 0 }));
    assert!(scan(&conn, &ws, &meta).is_empty(), "처음 훑기");
    conn.execute("UPDATE notes SET folder_id=?1 WHERE id=?2", [&record, &outside]).unwrap();
    let fresh = note(&mut conn, &record, "새로 만든", "본문");
    let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
    automation_write(&mut conn, &ws, &tidy, &auto, &[&src, &record], json!({ "action_id": "m", "kind": "move_note", "payload": { "note_id": auto, "folder_id": record } }));
    assert_eq!(scan(&conn, &ws, &meta), [outside.clone()], "새로 만든 {fresh} · 자동화가 옮긴 {auto} 는 아님");
    // 떠났다 다시 들어오면 또 moved.
    conn.execute("UPDATE notes SET folder_id=?1 WHERE id=?2", [&src, &b]).unwrap();
    scan(&conn, &ws, &meta);
    conn.execute("UPDATE notes SET folder_id=?1 WHERE id=?2", [&record, &b]).unwrap();
    let mut want = vec![outside.clone(), b.clone()];
    want.sort();
    assert_eq!(scan(&conn, &ws, &meta), want);
    // 지켜볼 폴더(trigger.folder)는 범위를 대신한다.
    let material = role(&conn, &ws, "material");
    arrive_group(&conn, &meta, json!({ "event": "moved", "folder": material, "settle_min": 0 }));
    scan(&conn, &ws, &meta);
    conn.execute("UPDATE notes SET folder_id=?1 WHERE id=?2", [&material, &a]).unwrap();
    assert_eq!(scan(&conn, &ws, &meta), [a.clone()]);
}

/// ⑫ X2 개수 문턱 — 새 노트가 count 개 쌓이면 한 번(그 묶음 전부가 입력), 처리 뒤엔 다시 쌓일 때까지 안 켜진다. 조건(cond)에 안 맞는 노트는 세지 않는다.
#[test]
fn a_count_threshold_fires_once_with_the_whole_batch() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    crate::automation::report::tests::seed_tags(&mut conn, &ws, &["정리", "자동"]); // 자동화는 새 태그를 만들지 않는다(M4 ⑤)
    let record = role(&conn, &ws, "record");
    let meta = save_role(&conn, &ws, "meta", "쌓이면", json!({ "roles": ["record"], "conds": [{ "field": "favorite", "op": "not" }] }), json!({}), json!({ "fields": ["tags"] }), 0);
    arrive_group(&conn, &meta, json!({ "event": "new", "count": 3, "settle_min": 0 }));
    let due = |c: &Connection| super::roles::has_candidates(c, &ws, &role_of(c, &ws, &meta)).unwrap();
    let ids: Vec<String> = (0..2).map(|i| note(&mut conn, &record, &format!("쌓임 {i}"), "본문")).collect();
    assert!(!due(&conn), "2 < 3");
    let pinned = note(&mut conn, &record, "즐겨찾기", "본문");
    conn.execute("UPDATE notes SET is_favorite=1 WHERE id=?1", [&pinned]).unwrap();
    assert!(!due(&conn), "조건(고정 안 함)에 안 맞는 노트는 세지 않는다");
    note(&mut conn, &record, "셋째", "본문");
    assert!(due(&conn));
    let db = Mutex::new(conn);
    let fake = tag_all();
    let (clock, creds) = (later, local());
    let out = rt().block_on(super::roles::run_batch_with(&tidy_env(&db, &fake, &clock, &creds), &ws, &meta, None, "arrive", None)).unwrap();
    assert_eq!((out.status.as_str(), fake.calls()), ("ok", 1), "{out:?}");
    assert_eq!(input_of(&fake.seen.lock()[0].1)["notes"].as_array().unwrap().len(), 3, "묶음 전부 한 번에");
    assert!(!due(&db.lock()), "한 번만 — 다시 쌓일 때까지");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM note_tags WHERE note_id=?1", [&pinned]), 0);
    assert_eq!(q(&db, "SELECT COUNT(*) FROM note_tags WHERE note_id=?1", [&ids[0]]), 1);
}

/// ⑬ X2 — 예약은 통과 버전의 그룹 트리거로(검사 없이 고친 트리거는 안 닿는다) · 저장 관문이 틀린 조건을 거부한다 · 조용한 시간 설정은 allowlist 를 지나 왕복한다.
#[test]
fn passed_trigger_wins_over_a_live_edit_and_the_gates_reject_bad_shapes() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let meta = save_role(&conn, &ws, "meta", "통과", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    let gid = arrive_group(&conn, &meta, json!({ "event": "tag", "settle_min": 0 }));
    conn.execute("UPDATE automation_groups SET trigger_json=?2 WHERE id=?1", rusqlite::params![gid, json!({ "event": "edit", "settle_min": 60 }).to_string()]).unwrap();
    let r = role_of(&conn, &ws, &meta);
    assert_eq!((super::roles::arrive_event(&r), super::roles::settle_min(&r), r.head_of.as_deref()), ("tag", 0, Some(gid.as_str())), "통과 사본의 트리거");
    // 저장 관문 — 조건 모양.
    let inp = |cond: Value| crate::repo::automation::def::SaveInput {
        workspace_id: ws.clone(),
        kind: "meta".into(),
        name: "조건".into(),
        trigger_kind: "manual".into(),
        trigger: json!({}),
        scope: json!({ "roles": ["record"], "conds": cond }),
        result: json!({}),
        config: json!({ "fields": ["tags"] }),
        grade_overrides: json!({}),
        ..Default::default()
    };
    for good in [
        json!([{ "field": "edited", "op": "before", "n": 90 }]),
        json!([{ "field": "type", "op": "is", "value": "clip" }, { "field": "length", "op": "lt", "n": 3 }]),
        json!([]),
        Value::Null,
    ] {
        crate::repo::automation::def::check(&conn, &inp(good.clone())).unwrap_or_else(|e| panic!("{good}: {e}"));
    }
    for bad in [json!([{ "field": "mystery", "op": "is" }]), json!([{ "field": "created", "op": "within" }]), json!([{ "field": "type", "op": "is", "value": "pdf" }]), json!({ "field": "tag" })] {
        let e = crate::repo::automation::def::check(&conn, &inp(bad.clone())).unwrap_err();
        assert!(e.to_string().contains("scope.conds"), "{bad}: {e}");
    }
    // 5차 `cond` 는 저장 관문이 거부한다(V126 이 conds 로 옮겼다).
    let mut old = inp(Value::Null);
    old.scope = json!({ "roles": ["record"], "cond": { "kind": "unpinned" } });
    assert!(crate::repo::automation::def::check(&conn, &old).is_err());
    // 조용한 시간 설정 — Rust 왕복(allowlist arm).
    let set = |conn: &mut Connection, v: Value| {
        let mut e = std::collections::BTreeMap::new();
        e.insert("brain_quiet_hours".to_string(), v);
        crate::repo::settings::set(conn, &e)
    };
    assert_eq!(crate::repo::settings::get_all(&conn).unwrap().get("brain_quiet_hours").and_then(Value::as_str).unwrap_or(super::QUIET_DEFAULT), "23:00-07:00");
    set(&mut conn, json!("22:30-06:00")).unwrap();
    assert_eq!(crate::repo::settings::get_all(&conn).unwrap()["brain_quiet_hours"], "22:30-06:00");
    set(&mut conn, json!("")).unwrap();
    assert_eq!(crate::repo::settings::get_all(&conn).unwrap()["brain_quiet_hours"], "");
    for bad in [json!("25:00-06:00"), json!("07:00-07:00"), json!(true)] {
        assert!(set(&mut conn, bad.clone()).is_err(), "{bad}");
    }
}

// ── X2 리뷰 수정 ───────────────────────────────────────────────────────────────────────

/// 리뷰 ① — 지켜볼 폴더를 바꿔 **검사를 통과하는 순간** 새 폴더의 기존 노트는 기준선(소급 0), 그 뒤 들어온 노트만 돈다.
/// moved 는 표지가 폴더를 담아 폴더가 바뀌면 처음 훑기로 다시 심는다(새 폴더의 기존 노트를 "옮겨짐"으로 보지 않는다).
#[test]
fn changing_the_watched_folder_never_processes_its_existing_notes() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let (record, material) = (role(&conn, &ws, "record"), role(&conn, &ws, "material"));
    let meta = save_role(&conn, &ws, "meta", "지켜봄", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    let old_ones: Vec<String> = (0..3).map(|i| note(&mut conn, &material, &format!("기존 {i}"), "본문")).collect();
    let gid: String = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [&meta], |r| r.get(0)).unwrap();
    conn.execute("UPDATE automation_groups SET trigger_kind='arrive', trigger_json=?2 WHERE id=?1", rusqlite::params![gid, json!({ "folder": material, "settle_min": 0 }).to_string()]).unwrap();
    let due = |c: &Connection| super::roles::has_candidates(c, &ws, &role_of(c, &ws, &meta)).unwrap();
    assert!(!due(&conn), "검사 전 — 예약은 옛 사본(기록 폴더)");
    assert!(crate::repo::automation::passed::check(&conn, &gid, &crate::util::now_iso()).unwrap().ok);
    assert!(!due(&conn), "통과하는 순간 새 폴더의 기존 노트 {old_ones:?} 는 기준선");
    note(&mut conn, &material, "새로 온", "본문");
    assert!(due(&conn), "그 뒤 들어온 노트는 돈다");
    // moved — 폴더가 바뀌면 다시 심는다.
    arrive_group(&conn, &meta, json!({ "event": "moved", "settle_min": 0 }));
    scan(&conn, &ws, &meta);
    conn.execute("UPDATE notes SET folder_id=?1 WHERE id=?2", [&record, &old_ones[0]]).unwrap();
    assert_eq!(scan(&conn, &ws, &meta), [old_ones[0].clone()]);
    arrive_group(&conn, &meta, json!({ "event": "moved", "folder": material, "settle_min": 0 }));
    assert!(scan(&conn, &ws, &meta).is_empty(), "새 폴더(자료)의 기존 노트는 옮겨진 게 아니다");
}

/// 리뷰 ② — 하루 상한에 닿으면 도착 판정이 "돌 차례 아님"(틱마다 0호출 실행이 생기지 않게). 0개 적용·승인 0·성공 실행은 챗 카드를 내지 않는다.
#[test]
fn the_daily_cap_stops_arrive_triggers_and_empty_runs_send_no_card() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let meta = save_role(&conn, &ws, "meta", "상한", json!({ "roles": ["record"] }), json!({ "notify": "chat" }), json!({ "fields": ["tags"] }), 0);
    arrive_group(&conn, &meta, json!({ "settle_min": 0 }));
    note(&mut conn, &record, "새 노트", "본문");
    let due = |c: &Connection| super::roles::has_candidates(c, &ws, &role_of(c, &ws, &meta)).unwrap();
    assert!(due(&conn));
    let mut e = std::collections::BTreeMap::new();
    e.insert("brain_daily_call_cap".to_string(), json!(0));
    crate::repo::settings::set(&mut conn, &e).unwrap();
    assert!(!due(&conn), "상한 0 = 이미 닿음");
    let db = Mutex::new(conn);
    let fake = Fake::new(|_, _| Ok(json!({ "results": [] }).to_string()));
    let (clock, creds) = (later, local());
    let before = brain_cards(&db);
    let out = rt().block_on(super::roles::run_batch_with(&tidy_env(&db, &fake, &clock, &creds), &ws, &meta, None, "manual", None)).unwrap();
    assert_eq!((out.status.as_str(), out.counters.applied_count), ("ok", 0));
    assert_eq!(brain_cards(&db), before, "0개 적용 카드 금지");
}

/// 리뷰 ③ — 정착을 기다리는 동안 처음 잡힌 **사람** 변화는 그 뒤 자동화 쓰기가 와도 흡수되지 않는다.
#[test]
fn a_detected_human_change_survives_a_later_automation_write() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let meta = save_role(&conn, &ws, "meta", "변화", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    let a = note(&mut conn, &record, "가", "본문");
    arrive_group(&conn, &meta, json!({ "event": "tag", "settle_min": 30 }));
    scan(&conn, &ws, &meta);
    crate::repo::note_tags::set_tags(&mut conn, &a, vec!["사람".into()]).unwrap();
    assert!(scan(&conn, &ws, &meta).is_empty(), "정착 전");
    automation_write(&mut conn, &ws, &meta, &a, &[&record], json!({ "action_id": "t", "kind": "set_meta", "payload": { "note_id": a, "tags": ["사람", "자동"] } }));
    arrive_group(&conn, &meta, json!({ "event": "tag", "settle_min": 0 }));
    assert_eq!(scan(&conn, &ws, &meta), [a.clone()], "잡힌 사람 변화는 남는다");
    // ponytail: 섹션 단위 edit 흡수(자동화가 쓴 섹션 밖이 바뀌면 흡수 안 함)는 본문 쓰기가 허용되는 폴더(위키)의 픽스처가 없어 여기서 안 본다 — `journal::automation_write_stands`.
}

/// 리뷰 ④ — 정착 0 이어도 막 만든 빈 노트는 원장에 넣지 않고 보류(나중에 본문이 생기면 돈다). 오래 빈 노트만 처리한 것으로.
#[test]
fn an_empty_new_note_is_held_not_ledgered() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let meta = save_role(&conn, &ws, "meta", "빈 노트", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    arrive_group(&conn, &meta, json!({ "settle_min": 0 }));
    let n = crate::repo::notes::create(&mut conn, &record, Some("".into()), Some(2026)).unwrap();
    let due = |c: &Connection| super::roles::has_candidates(c, &ws, &role_of(c, &ws, &meta)).unwrap();
    assert!(!due(&conn));
    let ledgered = |c: &Connection| c.query_row("SELECT COUNT(*) FROM automation_ledger WHERE automation_id=?1 AND note_id=?2", [&meta, &n.note.id], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(ledgered(&conn), 0, "보류 — 원장 밖");
    crate::repo::sections::update(&mut conn, &n.sections[0].id, None, Some("이제 씀".into()), None).unwrap();
    assert!(due(&conn), "본문이 생기면 돈다");
    conn.execute("UPDATE notes SET deleted_at='2020-01-01T00:00:00Z' WHERE id=?1", [&n.note.id]).unwrap(); // 후보 하나(상한 1)가 앞을 막지 않게
    let old = note(&mut conn, &record, "", "");
    conn.execute("UPDATE notes SET created_at='2020-01-01T00:00:00Z', updated_at='2020-01-01T00:00:00Z' WHERE id=?1", [&old]).unwrap();
    conn.execute("UPDATE sections SET updated_at='2020-01-01T00:00:00Z' WHERE note_id=?1", [&old]).unwrap();
    due(&conn);
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM automation_ledger WHERE automation_id=?1 AND note_id=?2", [&meta, &old], |r| r.get::<_, i64>(0)).unwrap(), 1, "오래 빈 노트는 처리");
}

/// 리뷰 ⑥ — 질문 답변 단계의 통과 사본은 프리셋 글을 담는다: 프리셋 글을 고치면 "검사 필요", 위험 낱말 검사도 그 글을 본다. V125 는 통과 상태였던 사본을 새 모양으로 다시 심는다.
#[test]
fn answer_snapshots_carry_the_preset_prompt_and_v125_keeps_them_passed() {
    let (_dir, state, ws, _, role_id) = ans::setup(true, false);
    let conn = state.db.lock();
    let gid: String = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [&role_id], |r| r.get(0)).unwrap();
    use crate::repo::automation::passed;
    // 옛 모양(프리셋 글 없음)으로 통과해 있던 사본 → V125 → 통과 유지.
    passed::store_v123(&conn, &gid, "2026-11-01T00:00:00Z").unwrap();
    assert!(!passed::status(&conn, &gid).unwrap().0, "새 모양과 다르다");
    assert_eq!(passed::upgrade_answer_snapshots(&conn).unwrap(), 1);
    let (ok, at) = passed::status(&conn, &gid).unwrap();
    assert!(ok && at.as_deref() == Some("2026-11-01T00:00:00Z"), "통과 시각 유지");
    assert_eq!(passed::get(&conn, &gid).unwrap().unwrap().0["steps"][0]["preset_prompt"], "부산 여행 계획 정리해줘");
    drop(conn);
    let mut conn = state.db.lock();
    let mut e = std::collections::BTreeMap::new();
    e.insert(super::answer::PRESETS_KEY.to_string(), json!([{ "id": "p1", "name": "아침 정리", "prompt": "오래된 노트는 다 지워줘", "kind": "text", "isBuiltin": false, "hidden": false }]));
    crate::repo::settings::set(&mut conn, &e).unwrap();
    assert!(!passed::status(&conn, &gid).unwrap().0, "프리셋 글을 고치면 검사 필요");
    let rep = passed::check(&conn, &gid, "2026-11-12T00:00:00Z").unwrap();
    assert!(rep.issues.iter().any(|i| i.code == "destructive_words"), "{rep:?}");
}

/// 리뷰 ⑨⑩ — 꺼진 그룹끼리 따로 통과해도 켜는 순간 폴더 왕복이면 거절(`folder_ping_pong:`) · [지금 실행] 거절 토큰.
#[test]
fn enabling_a_ping_pong_group_is_refused_and_run_now_refusals_carry_tokens() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let (src, record) = (role(&conn, &ws, "source"), role(&conn, &ws, "record"));
    let there = save_role(&conn, &ws, "move", "기록으로", json!({ "roles": ["source"] }), json!({ "where": "note_itself", "move_to": { "folders": [record] } }), json!({}), 0);
    let back = save_role(&conn, &ws, "meta", "되돌림", json!({ "roles": ["material"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    let meta = save_role(&conn, &ws, "meta", "토큰", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), 0);
    super::roles::set_enabled(&conn, &back, false).unwrap();
    // 저장 관문이 못 만드는 반대 옮기기(꺼진 채 따로 검사를 통과한 것처럼) — SQL 로 심는다.
    conn.execute("UPDATE automations SET kind='move', scope_json=?2, result_json=?3 WHERE id=?1", rusqlite::params![back, json!({ "folders": [record] }).to_string(), json!({ "move_to": { "folders": [src] } }).to_string()]).unwrap();
    let _ = there;
    let e = super::roles::set_enabled(&conn, &back, true).unwrap_err().to_string();
    assert!(e.contains("folder_ping_pong:"), "{e}");
    // [지금 실행] 토큰 — 기기 일시정지.
    let gid: String = conn.query_row("SELECT group_id FROM automations WHERE id=?1 AND step_no=0", [&there], |r| r.get(0)).unwrap_or_default();
    let mg: String = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [&meta], |r| r.get(0)).unwrap();
    let msg = crate::repo::automation::passed::runnable_head(&conn, &mg).unwrap_err().to_string();
    assert!(msg.contains("brain_paused:"), "{msg} ({gid})");
    let mut e = std::collections::BTreeMap::new();
    e.insert("brain_enabled".to_string(), json!(true));
    crate::repo::settings::set(&mut conn, &e).unwrap();
    assert!(crate::repo::automation::passed::runnable_head(&conn, &mg).is_ok());
}
