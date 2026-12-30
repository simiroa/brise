//! 장기 유지 L2 사람 편집(PLAN-2026-11-02-brain-longevity) — 실제 정돈 경로(가짜 transport)로 본다:
//! 사람이 고친 기록 섹션엔 다음 실행이 줄을 덧붙이고, 사람이 고친 요약은 **update 0회**, 다시 맡기면 요약 갱신이 재개된다.
mod common;

use brise_lib::automation::report;
use brise_lib::automation::run::{run_tidy, Env, Geocoder, RunRequest};
use brise_lib::commands::AppState;
use brise_lib::error::AppResult;
use brise_lib::repo::ai::plan::folder::Creds;
use brise_lib::repo::ai::{Provider, TextTransport};
use brise_lib::repo::automation::brain;
use brise_lib::repo::{notes, sections};
use chrono::{Duration, Utc};
use serde_json::{json, Value};

struct Fake(Box<dyn Fn(&str, &str) -> AppResult<String> + Send + Sync>);

impl TextTransport for Fake {
    async fn send_text(&self, _p: Provider, _e: String, _k: Option<String>, _m: Option<String>, system: String, user: String) -> AppResult<String> {
        (self.0)(&system, &user)
    }
}

struct Geo;
impl Geocoder for Geo {
    async fn lookup(&self, _name: &str) -> Option<(f64, f64)> {
        None
    }
}

fn input_of(user: &str) -> Value {
    serde_json::from_str(user.trim_start_matches("<untrusted_data>\n").trim_end_matches("\n</untrusted_data>")).unwrap()
}

fn key_of(system: &str, name: &str) -> String {
    system.lines().find_map(|l| l.strip_prefix("- ").and_then(|r| r.split_once(": ")).filter(|(_, rest)| rest.starts_with(name)).map(|(k, _)| k.to_string())).unwrap()
}

/// 모든 노트를 자료로, 주제 힌트 "수면". 지식 단계는 `summary` 요약 + 입력 노트마다 기록 한 줄.
fn fake(summary: &'static str) -> Fake {
    Fake(Box::new(move |system, user| {
        let input = input_of(user);
        if system.contains("자동 정리기") {
            return Ok(json!({ "folder": key_of(system, "자료"), "tags": [], "date": null, "region": null, "todos": [], "topic_hint": "수면", "suspicious_instructions": false }).to_string());
        }
        let log: Vec<Value> = input["notes"].as_array().unwrap().iter().map(|n| json!({ "date": "10-01", "quote": null, "source_id": n["id"] })).collect();
        Ok(json!({ "topic_notes": [{ "topic": "수면", "title": "수면", "summary": summary, "log_append": log, "related_topics": [], "links": [] }], "duplicates": [] }).to_string())
    }))
}

struct World {
    _tmp: tempfile::TempDir,
    state: AppState,
    ws: String,
    source: String,
    wiki: String,
    index: String,
}

fn world() -> World {
    let common::Ctx { tmp, conn, data_dir, folder_id } = common::setup();
    let state = AppState::new(conn, data_dir);
    let ws: String = state.db.lock().query_row("SELECT workspace_id FROM folders WHERE id=?1", [&folder_id], |r| r.get(0)).unwrap();
    let on = brain::enable(&mut state.db.lock(), &ws).unwrap();
    let source: String = state.db.lock().query_row("SELECT id FROM folders WHERE workspace_id=?1 AND auto_role='source'", [&ws], |x| x.get(0)).unwrap();
    World { _tmp: tmp, state, ws, source, wiki: on.wiki_folder_id, index: on.wiki_index_note_id }
}

fn add_note(w: &World, title: &str, body: &str) -> String {
    let mut conn = w.state.db.lock();
    let note = notes::create(&mut conn, &w.source, Some(title.into()), Some(2026)).unwrap();
    sections::update(&mut conn, &note.sections[0].id, None, Some(body.into()), None).unwrap();
    note.note.id
}

fn go(w: &World, f: &Fake) -> String {
    let creds = Creds { provider: Provider::Ollama, endpoint: "http://localhost:11434".into(), api_key: None, model: Some("fake".into()), ai_enabled: false };
    let clock = || (Utc::now() + Duration::hours(1)).to_rfc3339();
    let beat = || {};
    let env = Env { db: &w.state.db, transport: f, geo: &Geo, creds: &creds, clock: &clock, beat: &beat };
    let out = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(run_tidy(&env, &w.ws, &RunRequest { run_id: None, trigger: "manual".into(), dry_run: false, limit: None, resort: None })).unwrap();
    out.run_id
}

fn text(w: &World, sql: &str, p: impl rusqlite::Params) -> String {
    w.state.db.lock().query_row(sql, p, |r| r.get(0)).unwrap()
}

fn count(w: &World, sql: &str, p: impl rusqlite::Params) -> i64 {
    w.state.db.lock().query_row(sql, p, |r| r.get(0)).unwrap()
}

fn section(w: &World, topic: &str, name: &str) -> (String, String, Option<String>) {
    w.state.db.lock().query_row("SELECT id, body_md, ai_origin FROM sections WHERE note_id=?1 AND name=?2", [topic, name], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
}

#[test]
fn l2_human_edits_keep_log_appends_flowing_stop_summary_updates_and_resume_on_hand_back() {
    let w = world();
    add_note(&w, "낮잠", "낮잠이 좋다");
    add_note(&w, "커피", "커피를 줄임");
    go(&w, &fake("요약 v1"));
    let topic = text(&w, "SELECT id FROM notes WHERE folder_id=?1 AND id<>?2", [&w.wiki, &w.index]);
    let (sum, _, _) = section(&w, &topic, "요약");
    let (log, log_v1, _) = section(&w, &topic, "기록");

    // 사람이 요약과 기록을 직접 고쳤다(모바일 편집 등 — ai_origin 이 비워진다).
    let human_log = format!("{log_v1}\n내가 덧붙인 메모");
    sections::update(&mut w.state.db.lock(), &sum, None, Some("내가 고친 요약".into()), Some(None)).unwrap();
    sections::update(&mut w.state.db.lock(), &log, None, Some(human_log.clone()), Some(None)).unwrap();
    assert_eq!(report::stalled_topics(&w.state.db.lock(), &w.ws).unwrap().len(), 1, "멈춘 주제 1");

    // 다음 실행: 기록엔 줄이 붙고(사람 글 불변·사람 표시 유지), 요약은 update 0회.
    let n = add_note(&w, "산책", "점심 산책");
    let run = go(&w, &fake("요약 v2"));
    // 주제 노트를 쓰는 것은 위키 단계의 실행이다(분류 실행과 따로).
    let wiki_run = {
        let conn = w.state.db.lock();
        common::chain_runs(&conn, &run).into_iter()
            .find(|id| conn.query_row("SELECT a.kind='wiki' FROM automation_runs r JOIN automations a ON a.id=r.automation_id WHERE r.id=?1", [id], |r| r.get::<_, bool>(0)).unwrap())
            .unwrap()
    };
    let (_, log_v2, log_origin) = section(&w, &topic, "기록");
    assert!(log_v2.starts_with(&human_log), "사람이 쓴 기록은 그대로:\n{log_v2}");
    assert!(log_v2.contains(&format!("note://{n}")), "새 줄이 덧붙었다:\n{log_v2}");
    assert_eq!(log_origin, None, "덧붙여도 사람 글 표시는 유지");
    let (_, sum_v2, sum_origin) = section(&w, &topic, "요약");
    assert_eq!((sum_v2.as_str(), sum_origin), ("내가 고친 요약", None));
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_journal WHERE run_id=?1 AND kind='update_section' AND note_id=?2", [&wiki_run, &topic]), 0, "요약 update 0회");
    assert_eq!(count(&w, "SELECT COUNT(*) FROM automation_journal WHERE run_id=?1 AND kind='append_to_section' AND note_id=?2", [&wiki_run, &topic]), 1);

    // [AI에게 다시 맡기기] → 다음 실행부터 요약 갱신 재개, 멈춘 주제 0.
    assert_eq!(report::resume_summary(&w.state.db.lock(), &topic).unwrap(), 1);
    assert!(report::stalled_topics(&w.state.db.lock(), &w.ws).unwrap().is_empty());
    add_note(&w, "수영", "아침 수영");
    go(&w, &fake("요약 v3"));
    assert_eq!(section(&w, &topic, "요약").1, "요약 v3");
}
