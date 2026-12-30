//! 세컨드 브레인 M1 W6 — 저널·되돌리기·사람의 덮어쓰기 신호·꺼낸 주제·잠금 해제·브리핑 숫자. 엔진은 W4 와 같은 가짜 transport 로 돌린다.
mod common;

use brise_lib::automation::run::{run_tidy, Env, Geocoder, RunRequest};
use brise_lib::commands::ai::{ai_apply_plan_inner, AiPlanActionKind, AiPlanActionPayload, AiPlanScope};
use brise_lib::commands::AppState;
use brise_lib::error::{AppError, AppResult};
use brise_lib::repo::ai::plan::folder::Creds;
use brise_lib::repo::ai::{Provider, TextTransport};
use brise_lib::repo::automation::{brain, journal, runs};
use brise_lib::repo::{activity, note_tags, notes, sections};
use chrono::{Duration, Utc};
use parking_lot::Mutex;
use serde_json::{json, Value};

type Script = Box<dyn Fn(&str, &str) -> AppResult<String> + Send + Sync>;

struct Fake {
    script: Script,
    seen: Mutex<usize>,
}

impl Fake {
    fn new(script: impl Fn(&str, &str) -> AppResult<String> + Send + Sync + 'static) -> Self {
        Self { script: Box::new(script), seen: Mutex::new(0) }
    }
    fn calls(&self) -> usize {
        *self.seen.lock()
    }
}

impl TextTransport for Fake {
    async fn send_text(&self, _p: Provider, _e: String, _k: Option<String>, _m: Option<String>, system: String, user: String) -> AppResult<String> {
        *self.seen.lock() += 1;
        (self.script)(&system, &user)
    }
}

struct Geo;
impl Geocoder for Geo {
    async fn lookup(&self, name: &str) -> Option<(f64, f64)> {
        (name == "부산").then_some((35.1796, 129.0756))
    }
}

fn input_of(user: &str) -> Value {
    serde_json::from_str(user.trim_start_matches("<untrusted_data>\n").trim_end_matches("\n</untrusted_data>")).unwrap()
}

fn key_of(system: &str, name: &str) -> String {
    system.lines().find_map(|l| l.strip_prefix("- ").and_then(|r| r.split_once(": ")).filter(|(_, rest)| rest.starts_with(name)).map(|(k, _)| k.to_string())).unwrap()
}

fn classify_reply(key: &str, extra: Value) -> String {
    let mut base = json!({ "folder": key, "tags": [], "date": null, "region": null, "todos": [], "topic_hint": null, "suspicious_instructions": false });
    for (k, v) in extra.as_object().unwrap() {
        base[k] = v.clone();
    }
    base.to_string()
}

struct World {
    _tmp: tempfile::TempDir,
    state: AppState,
    ws: String,
    source: String,
    material: String,
    record: String,
    wiki: String,
    index: String,
}

fn world() -> World {
    let common::Ctx { tmp, conn, data_dir, folder_id } = common::setup();
    let state = AppState::new(conn, data_dir);
    let ws: String = state.db.lock().query_row("SELECT workspace_id FROM folders WHERE id=?1", [&folder_id], |r| r.get(0)).unwrap();
    let on = brain::enable(&mut state.db.lock(), &ws).unwrap();
    let role = |r: &str| -> String { state.db.lock().query_row("SELECT id FROM folders WHERE workspace_id=?1 AND auto_role=?2", [&ws, r], |x| x.get(0)).unwrap() };
    let (source, material, record) = (role("source"), role("material"), role("record"));
    World { _tmp: tmp, state, ws, source, material, record, wiki: on.wiki_folder_id, index: on.wiki_index_note_id }
}

fn add_note(w: &World, folder: &str, title: &str, body: &str) -> String {
    let mut conn = w.state.db.lock();
    let note = notes::create(&mut conn, folder, Some(title.into()), Some(2026)).unwrap();
    sections::update(&mut conn, &note.sections[0].id, None, Some(body.into()), None).unwrap();
    note.note.id
}

fn later() -> String {
    (Utc::now() + Duration::hours(1)).to_rfc3339()
}

fn go(w: &World, fake: &Fake) -> brise_lib::automation::run::RunOutcome {
    let creds = Creds { provider: Provider::Ollama, endpoint: "http://localhost:11434".into(), api_key: None, model: Some("fake".into()), ai_enabled: false };
    let clock = later;
    let beat = || {};
    let env = Env { db: &w.state.db, transport: fake, geo: &Geo, creds: &creds, clock: &clock, beat: &beat };
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(run_tidy(&env, &w.ws, &RunRequest { run_id: None, trigger: "manual".into(), dry_run: false, limit: None, resort: None })).unwrap()
}

fn count(w: &World, sql: &str, p: impl rusqlite::Params) -> i64 {
    w.state.db.lock().query_row(sql, p, |r| r.get(0)).unwrap()
}

fn text(w: &World, sql: &str, p: impl rusqlite::Params) -> String {
    w.state.db.lock().query_row(sql, p, |r| r.get(0)).unwrap()
}

fn folder_of(w: &World, n: &str) -> String {
    text(w, "SELECT folder_id FROM notes WHERE id=?1", [n])
}

fn undo(w: &World, run_id: &str, only: Option<&[String]>) -> AppResult<journal::UndoReport> {
    // 단계마다 실행이 따로다 — 사슬 전체를 뒤 단계부터 되돌린다(화면은 실행 하나씩 되돌린다). 되돌릴 줄이 없는 단계(점검 등)는 건너뛴다.
    let mut conn = w.state.db.lock();
    let mut sum: Option<journal::UndoReport> = None;
    let mut runs = common::chain_runs(&conn, run_id);
    if runs.is_empty() {
        runs.push(run_id.to_string()); // 수동 계획 — 실행 기록 없이 저널만 있다
    }
    for id in runs {
        match journal::undo(&mut conn, &id, only, &brise_lib::util::now_iso()) {
            Ok(r) => {
                let s = sum.get_or_insert_with(Default::default);
                s.undone += r.undone;
                s.conflicts += r.conflicts;
                s.unrestorable += r.unrestorable;
                s.skipped.extend(r.skipped);
            }
            Err(AppError::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
    }
    sum.ok_or_else(|| AppError::NotFound(format!("nothing to undo for run: {run_id}")))
}

fn events(w: &World, kind: &str) -> i64 {
    count(w, "SELECT COUNT(*) FROM automation_events WHERE kind=?1", [kind])
}

/// 제목 → (폴더 이름 | "stay", extra) 분류기. 지식 단계 응답은 `knowledge` 클로저가 만든다.
fn script(table: Vec<(&'static str, &'static str, Value)>, knowledge: impl Fn(&Value) -> String + Send + Sync + 'static) -> Fake {
    Fake::new(move |system, user| {
        let input = input_of(user);
        if system.contains("자동 정리기") {
            let title = input["note"]["title"].as_str().unwrap();
            let (_, dest, extra) = table.iter().find(|(t, _, _)| *t == title).unwrap_or_else(|| panic!("unscripted {title}"));
            let key = if *dest == "stay" { "unsure".to_string() } else { key_of(system, dest) };
            return Ok(classify_reply(&key, extra.clone()));
        }
        Ok(knowledge(&input))
    })
}

fn no_knowledge(_: &Value) -> String {
    panic!("지식 모델은 부르면 안 된다")
}

fn knowledge_for(summary: &'static str) -> impl Fn(&Value) -> String + Send + Sync {
    move |input| {
        let log: Vec<Value> = input["notes"].as_array().unwrap().iter().map(|n| json!({ "date": "10-01", "quote": null, "source_id": n["id"] })).collect();
        json!({ "topic_notes": [{ "topic": "수면", "title": "수면", "summary": summary, "log_append": log, "related_topics": [], "links": [] }], "duplicates": [] }).to_string()
    }
}

fn hint() -> Value {
    json!({ "topic_hint": "수면" })
}

// ── 되돌리기 ────────────────────────────────────────────────────────────────────────────────────

#[test]
fn w6_undo_reverts_move_and_meta_and_releases_the_ledger() {
    let w = world();
    let a = add_note(&w, &w.source, "부산 여행", "부산 다녀옴");
    let before_date: (i64, Option<i64>, Option<i64>) = w.state.db.lock().query_row("SELECT year, month, day FROM notes WHERE id=?1", [&a], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
    let fake = script(vec![("부산 여행", "자료", json!({ "tags": ["여행"], "date": { "year": 2026, "month": 10, "day": 3, "time": "12:30", "end": null }, "region": "부산" }))], no_knowledge);
    let out = go(&w, &fake);
    assert_eq!(folder_of(&w, &a), w.material);
    assert!(journal::pending_count(&w.state.db.lock(), &out.run_id).unwrap() >= 2);

    let rep = undo(&w, &out.run_id, None).unwrap();
    assert_eq!((rep.undone, rep.conflicts, rep.unrestorable), (3, 0, 0), "이동·메타·목차: {rep:?}");
    assert_eq!(folder_of(&w, &a), w.source);
    let (y, m, d, start, region, lat): (i64, Option<i64>, Option<i64>, Option<String>, Option<String>, Option<f64>) = w.state.db.lock()
        .query_row("SELECT year, month, day, start_time, region, lat FROM notes WHERE id=?1", [&a], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).unwrap();
    assert_eq!(((y, m, d), start, region, lat), (before_date, None, None, None), "날짜·지역이 원래대로");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM note_tags WHERE note_id=?1", [&a]), 0);
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_ledger", []), 0, "되돌리면 원장도 풀린다(L1 ⓕ — R14 번복)");
    assert_eq!(text(&w, "SELECT status FROM automation_runs WHERE id=?1", [&out.run_id]), "undone");
    assert_eq!(events(&w, "undo"), 2, "되돌린 단계 실행마다 하나(분류·위키)");
    // 두 번 되돌릴 수는 없다.
    assert!(matches!(undo(&w, &out.run_id, None), Err(AppError::NotFound(_))));
    // 원장이 풀렸으니 다음 실행이 한 번 다시 분류한다.
    let again = script(vec![("부산 여행", "자료", json!({}))], no_knowledge);
    assert_eq!(go(&w, &again).counters.notes_scanned, 1);
}

/// 씨앗 → 주제 생성(주제 노트·기록 섹션·링크 2개·목차)을 통째로 되돌리면 씨앗도 되살아난다.
#[test]
fn w6_undoing_a_topic_made_from_a_seed_removes_it_and_brings_the_seed_back() {
    let w = world();
    let a = add_note(&w, &w.source, "낮잠", "낮잠이 좋다");
    go(&w, &script(vec![("낮잠", "자료", hint())], no_knowledge));
    let index_with_seed = text(&w, "SELECT body_md FROM sections WHERE note_id=?1", [&w.index]);
    assert!(index_with_seed.contains("씨앗"));
    let b = add_note(&w, &w.source, "카페인", "커피를 줄임");
    let out = go(&w, &script(vec![("카페인", "자료", hint())], knowledge_for("수면 요약")));
    let topic = text(&w, "SELECT id FROM notes WHERE folder_id=?1 AND id<>?2 AND deleted_at IS NULL", [&w.wiki, &w.index]);
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_seeds", []), 0);
    assert_eq!(count(&w, "SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND kind='internal'", [&topic]), 2);
    // 주제 노트는 AI 가 가꾸므로 잠겨 있다.
    assert_eq!(count(&w, "SELECT content_locked FROM notes WHERE id=?1", [&topic]), 1);

    let rep = undo(&w, &out.run_id, None).unwrap();
    assert_eq!((rep.conflicts, rep.unrestorable), (0, 0), "{rep:?}");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM notes WHERE id=?1 AND deleted_at IS NOT NULL", [&topic]), 1, "주제 노트는 휴지통으로");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND kind='internal'", [&topic]), 0, "링크 첨부도 되돌린다");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1", [&topic]), 0, "섹션 역할 행 정리");
    assert_eq!(folder_of(&w, &b), w.source, "옮긴 노트도 원위치");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_seeds WHERE note_id=?1", [&a]), 1, "씨앗이 되살아난다");
    assert_eq!(text(&w, "SELECT body_md FROM sections WHERE note_id=?1", [&w.index]), index_with_seed, "목차도 이전 실행 직후로");
}

#[test]
fn w6_undo_reverts_a_log_append_and_a_summary_rewrite() {
    let w = world();
    add_note(&w, &w.source, "낮잠", "낮잠이 좋다");
    add_note(&w, &w.source, "커피", "커피를 줄임");
    go(&w, &script(vec![("낮잠", "자료", hint()), ("커피", "자료", hint())], knowledge_for("요약 v1")));
    let topic = text(&w, "SELECT id FROM notes WHERE folder_id=?1 AND id<>?2", [&w.wiki, &w.index]);
    let log1 = text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='기록'", [&topic]);
    add_note(&w, &w.source, "산책", "점심 산책");
    let out = go(&w, &script(vec![("산책", "자료", hint())], knowledge_for("요약 v2")));
    assert_eq!(text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='요약'", [&topic]), "요약 v2");

    let rep = undo(&w, &out.run_id, None).unwrap();
    assert_eq!((rep.conflicts, rep.unrestorable), (0, 0), "{rep:?}");
    assert_eq!(text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='기록'", [&topic]), log1);
    assert_eq!(text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='요약'", [&topic]), "요약 v1");
}

#[test]
fn w6_a_human_edit_after_the_run_is_a_conflict_that_is_skipped_and_partial_undo_touches_only_the_listed_notes() {
    let w = world();
    let a = add_note(&w, &w.source, "노트A", "본문 A");
    let b = add_note(&w, &w.source, "노트B", "본문 B");
    let out = go(&w, &script(vec![("노트A", "자료", json!({})), ("노트B", "자료", json!({}))], no_knowledge));
    // 사람이 A 를 다른 폴더로 옮겼다.
    notes::update(&mut w.state.db.lock(), &a, None, None, Some(w.record.clone()), None).unwrap();
    // 부분 되돌리기: B 만.
    let rep = undo(&w, &out.run_id, Some(&[b.clone()])).unwrap();
    assert_eq!((rep.undone, rep.conflicts), (1, 0));
    assert_eq!((folder_of(&w, &b), folder_of(&w, &a)), (w.source.clone(), w.record.clone()));
    // 전체 되돌리기: 남은 A 는 사람이 손댔으니 건너뛰고 보고한다.
    let rep = undo(&w, &out.run_id, None).unwrap();
    assert_eq!((rep.undone, rep.conflicts), (1, 1), "목차는 되돌아가고 A 의 이동만 충돌");
    assert_eq!(rep.skipped[0].reason, "conflict");
    assert_eq!(folder_of(&w, &a), w.record, "사람의 이동은 그대로");
    assert_eq!(text(&w, "SELECT status FROM automation_runs WHERE id=?1", [&out.run_id]), "ok", "다 되돌리지 못했으니 실행은 undone 이 아니다");
}

#[test]
fn w6_a_purged_note_is_counted_as_unrestorable() {
    let w = world();
    let a = add_note(&w, &w.source, "노트A", "본문");
    let out = go(&w, &script(vec![("노트A", "자료", json!({}))], no_knowledge));
    let dir = w.state.data_dir.clone();
    notes::purge(&mut w.state.db.lock(), &dir, &a).unwrap();
    let rep = undo(&w, &out.run_id, None).unwrap();
    assert_eq!((rep.undone, rep.unrestorable), (1, 1), "목차는 되돌리고 영구 삭제된 노트는 복원 불가");
}

#[test]
fn w6_the_journal_expires_after_ninety_days() {
    let w = world();
    let conn = w.state.db.lock();
    let old = (Utc::now() - Duration::days(91)).to_rfc3339();
    let fresh = (Utc::now() - Duration::days(89)).to_rfc3339();
    for (seq, at) in [(1, &old), (2, &fresh)] {
        conn.execute("INSERT INTO automation_journal(run_id, seq, kind, note_id, before_json, after_hash, at) VALUES ('r', ?1, 'move_note', 'n', '{}', 'h', ?2)", rusqlite::params![seq, at]).unwrap();
    }
    assert_eq!(journal::expire(&conn, &Utc::now().to_rfc3339()).unwrap(), 1);
    let left: i64 = conn.query_row("SELECT COUNT(*) FROM automation_journal", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 1);
}

/// ⚠️ I5 — 사용자가 승인한 수동 계획(ai_apply_plan)도 저널에 남고 되돌려진다.
#[test]
fn w6_manual_plans_are_journaled_and_undoable_too() {
    let w = world();
    let n = add_note(&w, &w.material, "원래 제목", "원래 본문");
    let scope = {
        let conn = w.state.db.lock();
        AiPlanScope::hydrate(&conn, std::slice::from_ref(&n), vec![w.material.clone()]).unwrap()
    };
    let action = |id: &str, kind: AiPlanActionKind, payload: AiPlanActionPayload| brise_lib::commands::ai::AiPlanAction { action_id: id.into(), kind, payload };
    let out = ai_apply_plan_inner(
        w.ws.clone(),
        scope,
        "manual-exec-1".into(),
        vec![action("u1", AiPlanActionKind::UpdateNote, AiPlanActionPayload { note_id: Some(n.clone()), title: Some("바뀐 제목".into()), body_md: Some("바뀐 본문".into()), ..Default::default() })],
        &w.state,
    )
    .unwrap();
    assert_eq!(out[0].status, brise_lib::commands::ai::AiPlanActionStatus::Applied);
    assert_eq!(text(&w, "SELECT title FROM notes WHERE id=?1", [&n]), "바뀐 제목");
    let rep = undo(&w, "manual-exec-1", None).unwrap();
    assert_eq!(rep.undone, 1, "{rep:?}");
    assert_eq!(text(&w, "SELECT title FROM notes WHERE id=?1", [&n]), "원래 제목");
    assert_eq!(text(&w, "SELECT body_md FROM sections WHERE note_id=?1", [&n]), "원래 본문");
}

// ── 활동 기록 actor ─────────────────────────────────────────────────────────────────────────────

#[test]
fn w6_automation_writes_are_logged_with_an_actor_and_hidden_from_the_human_activity_list() {
    let w = world();
    let a = add_note(&w, &w.source, "노트A", "본문");
    go(&w, &script(vec![("노트A", "자료", json!({ "tags": ["x"] }))], no_knowledge));
    let auto: i64 = count(&w, "SELECT COUNT(*) FROM activity_log WHERE actor LIKE 'automation:%' AND note_id=?1", [&a]);
    assert!(auto >= 2, "이동·메타가 자동화 행으로 남는다: {auto}");
    let human = activity::list(&w.state.db.lock(), &w.ws, None).unwrap();
    let visible: i64 = human.iter().filter(|i| i.note_id.as_deref() == Some(a.as_str())).count() as i64;
    let human_rows: i64 = count(&w, "SELECT COUNT(*) FROM activity_log WHERE note_id=?1 AND (actor IS NULL OR actor NOT LIKE 'automation:%')", [&a]);
    assert_eq!(visible, human_rows, "활동 목록은 사람 행만 보인다");
}

// ── 사람의 덮어쓰기 신호 ────────────────────────────────────────────────────────────────────────

#[test]
fn w6_override_signals_record_ids_and_kinds_only() {
    let w = world();
    common::seed_tags(&mut w.state.db.lock(), &w.ws, &["여행", "새태그"]);
    let a = add_note(&w, &w.source, "여행", "부산 다녀옴");
    let b = add_note(&w, &w.source, "회의", "회의록");
    let out = go(&w, &script(vec![("여행", "자료", json!({ "tags": ["여행"] })), ("회의", "자료", hint())], no_knowledge));

    // override_move: 자동화가 둔 곳에서 사람이 되옮김.
    notes::update(&mut w.state.db.lock(), &b, None, None, Some(w.record.clone()), None).unwrap();
    assert_eq!(events(&w, "override_move"), 1);
    // 다른 폴더로의 일반 이동(자동화가 둔 곳이 아님)은 신호가 아니다 — 한 번 더 옮겨도 그대로 1.
    notes::update(&mut w.state.db.lock(), &b, None, None, Some(w.material.clone()), None).unwrap();
    assert_eq!(events(&w, "override_move"), 1);

    // override_tag: 자동화가 단 태그를 사람이 뺌.
    note_tags::set_tags(&mut w.state.db.lock(), &a, vec![]).unwrap();
    assert_eq!(events(&w, "override_tag"), 1);
    // 되돌리기가 태그를 빼는 것은 사람의 덮어쓰기 신호가 아니다.
    let c = add_note(&w, &w.source, "새글", "본문");
    let out2 = go(&w, &script(vec![("새글", "자료", json!({ "tags": ["새태그"] }))], no_knowledge));
    undo(&w, &out2.run_id, None).unwrap();
    assert_eq!(events(&w, "override_tag"), 1);
    let _ = (out, c);

    // 개선 로그에는 id·종류·숫자만 — 본문·제목 없음. override_move 만 폴더 id 세 칸(교정 열쇠 move:<from>:<to>, L10 ①)을 싣는다.
    let leaked: i64 = count(
        &w,
        "SELECT COUNT(*) FROM automation_events WHERE kind LIKE 'override_%' AND data_json IS NOT NULL
           AND NOT (kind='override_move' AND (SELECT COUNT(*) FROM json_each(data_json) WHERE key NOT IN ('key','from','to'))=0)",
        [],
    );
    assert_eq!(leaked, 0);
}

#[test]
fn w6_editing_an_ai_section_clears_its_origin_and_records_override_edit_once() {
    let w = world();
    add_note(&w, &w.source, "낮잠", "낮잠이 좋다");
    add_note(&w, &w.source, "커피", "커피를 줄임");
    go(&w, &script(vec![("낮잠", "자료", hint()), ("커피", "자료", hint())], knowledge_for("요약 v1")));
    let topic = text(&w, "SELECT id FROM notes WHERE folder_id=?1 AND id<>?2", [&w.wiki, &w.index]);
    let sid = text(&w, "SELECT id FROM sections WHERE note_id=?1 AND name='요약'", [&topic]);
    sections::update(&mut w.state.db.lock(), &sid, None, Some("내가 고친 요약".into()), Some(None)).unwrap();
    assert_eq!(events(&w, "override_edit"), 1);
    // 이미 사람 글이다 — 또 고쳐도 신호는 한 번뿐.
    sections::update(&mut w.state.db.lock(), &sid, None, Some("내가 또 고침".into()), Some(None)).unwrap();
    assert_eq!(events(&w, "override_edit"), 1);
}

// ── 꺼낸 주제 · 잠금 해제 ───────────────────────────────────────────────────────────────────────

#[test]
fn w6_a_topic_taken_out_of_the_wiki_is_released_and_never_recreated_only_linked() {
    let w = world();
    add_note(&w, &w.source, "낮잠", "낮잠이 좋다");
    add_note(&w, &w.source, "커피", "커피를 줄임");
    go(&w, &script(vec![("낮잠", "자료", hint()), ("커피", "자료", hint())], knowledge_for("요약 v1")));
    let topic = text(&w, "SELECT id FROM notes WHERE folder_id=?1 AND id<>?2", [&w.wiki, &w.index]);
    let (sum_before, log_before) = (text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='요약'", [&topic]), text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='기록'", [&topic]));

    // 사람이 주제 노트를 위키 밖으로 꺼냈다.
    notes::update(&mut w.state.db.lock(), &topic, None, None, Some(w.material.clone()), None).unwrap();
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_section_roles WHERE user_released=1", []), 2);
    assert_eq!(events(&w, "release"), 1);

    // 같은 주제의 새 노트 — 주제 노트를 새로 만들지 않고, 지식 모델도 안 부르고, 꺼낸 노트로 링크만 건다.
    let n = add_note(&w, &w.source, "산책", "점심 산책");
    let fake = script(vec![("산책", "자료", hint())], no_knowledge);
    go(&w, &fake);
    assert_eq!(fake.calls(), 1, "분류 1회뿐");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM notes WHERE folder_id=?1 AND id<>?2 AND deleted_at IS NULL", [&w.wiki, &w.index]), 0, "위키에 같은 주제를 다시 만들지 않는다");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", [&n, &topic]), 1, "새 노트 → 꺼낸 주제 링크");
    assert_eq!((text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='요약'", [&topic]), text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='기록'", [&topic])), (sum_before, log_before), "꺼낸 노트는 다시 안 쓴다");
}

#[test]
fn w6_unlocking_a_wiki_note_releases_it_and_later_runs_leave_it_alone_but_the_index_keeps_it() {
    let w = world();
    add_note(&w, &w.source, "낮잠", "낮잠이 좋다");
    add_note(&w, &w.source, "커피", "커피를 줄임");
    go(&w, &script(vec![("낮잠", "자료", hint()), ("커피", "자료", hint())], knowledge_for("요약 v1")));
    let topic = text(&w, "SELECT id FROM notes WHERE folder_id=?1 AND id<>?2", [&w.wiki, &w.index]);
    assert_eq!(count(&w, "SELECT content_locked FROM notes WHERE id=?1", [&topic]), 1);

    assert!(!notes::toggle_content_lock(&mut w.state.db.lock(), &topic).unwrap(), "사람이 잠금을 풂");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_section_roles WHERE user_released=1", []), 2);
    assert_eq!(events(&w, "unlock"), 1);

    let (sum, log) = (text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='요약'", [&topic]), text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='기록'", [&topic]));
    add_note(&w, &w.source, "산책", "점심 산책");
    go(&w, &script(vec![("산책", "자료", hint())], no_knowledge));
    assert_eq!((text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='요약'", [&topic]), text(&w, "SELECT body_md FROM sections WHERE note_id=?1 AND name='기록'", [&topic])), (sum, log), "잠금 해제 뒤 무수정");
    assert!(text(&w, "SELECT body_md FROM sections WHERE note_id=?1", [&w.index]).contains(&format!("note://{topic}")), "목차에는 남는다");
}

// ── 브리핑 숫자 ─────────────────────────────────────────────────────────────────────────────────

#[test]
fn w6_digest_counts_what_the_last_run_did_as_numbers_only() {
    let w = world();
    add_note(&w, &w.source, "자료1", "본문");
    add_note(&w, &w.source, "기록1", "본문");
    add_note(&w, &w.source, "낮잠", "낮잠이 좋다");
    add_note(&w, &w.source, "커피", "커피를 줄임");
    go(&w, &script(vec![("자료1", "자료", json!({})), ("기록1", "기록", json!({})), ("낮잠", "자료", hint()), ("커피", "자료", hint())], knowledge_for("요약")));
    let since = (Utc::now() - Duration::hours(1)).to_rfc3339();
    let d = brain::summary(&w.state.db.lock(), &w.ws, &since).unwrap();
    assert_eq!((d.material, d.record, d.topics, d.pending), (3, 1, 1, 0), "{d:?}");
    // 미래 시각 이후는 0.
    let none = brain::summary(&w.state.db.lock(), &w.ws, &(Utc::now() + Duration::hours(2)).to_rfc3339()).unwrap();
    assert_eq!((none.material, none.record, none.topics), (0, 0, 0));
    assert!(matches!(brain::summary(&w.state.db.lock(), &w.ws, "어제"), Err(AppError::Validation(_))));
    let _ = runs::calls_today;
}
