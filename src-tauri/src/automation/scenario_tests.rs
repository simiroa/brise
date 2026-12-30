//! 세컨드 브레인 "액션" 사용 시나리오 시험(PLAN-2026-11-11 5차 X1~X3) — 사용자가 겪는 순서대로: 액션 저장(`groups::save_group` + `def::save_in`) → [검사](`passed::check`) →
//! 예약 한 주기(`tick` = `roles_tick` 의 거울: 같은 `passed::effective`·`roles::load_effective`·`walk_groups`·`repeat_due`·`has_candidates`·`run_batch_with`) →
//! 실행 기록·저널·보고서·챗 카드. 가짜 전송·픽스처는 `run::tests` 것을 그대로 쓴다. `roles_tick` 자체는 실제 전송·AppState 를 잡아 시험에서 못 부른다 — 그래서 거울이다.
use super::run::tests::{go, in_folder, input_of, later, local, note, q, rt, role, role_picker, Fake, NoGeo};
use super::run::Env;
use super::{repeat_due, roles, walk_groups, Outcome};
use crate::repo::automation::def::{self, Placement, SaveInput};
use crate::repo::automation::groups::{self, Group, GroupInput};
use crate::repo::automation::{passed, runs};
use chrono::NaiveDateTime;
use parking_lot::Mutex;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};

fn stamp() -> String {
    crate::util::now_iso()
}

fn dt(s: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
}

/// 새 액션(그룹) — 켜진 채로. 반환: 그룹 id.
fn action(conn: &Connection, ws: &str, name: &str, kind: &str, trigger: Value) -> String {
    groups::save_group(conn, &GroupInput { workspace_id: ws.into(), group_id: None, name: name.into(), trigger_kind: kind.into(), trigger, enabled: true, rules: None }, &stamp()).unwrap()
}

/// 액션에 단계 하나 — 사람이 폼에서 채운 것. 시험 운행은 0 으로(바로 적용). 반환: 단계 id.
#[allow(clippy::too_many_arguments)]
fn step(conn: &Connection, ws: &str, gid: &str, kind: &str, name: &str, scope: Value, result: Value, config: Value, input: &str) -> String {
    let inp = SaveInput { workspace_id: ws.into(), kind: kind.into(), name: name.into(), condition: name.into(), trigger_kind: "manual".into(), trigger: json!({}), scope, result, config, grade_overrides: json!({}), ..Default::default() };
    let id = def::save_in(conn, &inp, &Placement { group_id: Some(gid.into()), step_no: None, input_source: Some(input.into()) }, &stamp()).unwrap();
    conn.execute("UPDATE automations SET trial_left=0 WHERE id=?1", [&id]).unwrap();
    groups::set_enabled(conn, gid, true).unwrap();
    id
}

/// 기록 폴더 범위의 메타(태그) 단계.
fn tagger(conn: &Connection, ws: &str, gid: &str, name: &str, input: &str) -> String {
    step(conn, ws, gid, "meta", name, json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), input)
}

fn check(conn: &Connection, gid: &str) -> passed::CheckReport {
    passed::check(conn, gid, &stamp()).unwrap()
}

fn codes(r: &passed::CheckReport) -> Vec<String> {
    r.issues.iter().map(|i| i.code.clone()).collect()
}

/// 정착을 지난 노트로(마지막 수정 2020) — 도착 판정의 정착·"쓰는 중" 불가침을 넘긴다.
fn age(conn: &Connection, id: &str) {
    conn.execute("UPDATE sections SET updated_at='2020-01-01T00:00:00Z' WHERE note_id=?1", [id]).unwrap();
    conn.execute("UPDATE notes SET updated_at='2020-01-01T00:00:00Z', created_at='2020-01-01T00:00:00Z' WHERE id=?1", [id]).unwrap();
}

fn aged_note(conn: &mut Connection, folder: &str, title: &str) -> String {
    let id = note(conn, folder, title, "본문이 있다");
    age(conn, &id);
    id
}

fn run_count(db: &Mutex<Connection>, step: &str) -> i64 {
    q(db, "SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1", [step])
}

fn brain_cards(db: &Mutex<Connection>) -> i64 {
    q(db, "SELECT COUNT(*) FROM pet_messages WHERE json_valid(meta) AND json_extract(meta,'$.brain_run') IS NOT NULL", [])
}

fn tags_of(db: &Mutex<Connection>, note: &str) -> i64 {
    q(db, "SELECT COUNT(*) FROM note_tags WHERE note_id=?1", [note])
}

/// 묶음 응답 — `decide(제목)` 이 Some(true) 면 맞음(태그 "정리"·상태 done), Some(false) 면 안 맞음, None 이면 응답에서 뺌.
fn batch_fake(decide: impl Fn(&str) -> bool + Send + Sync + 'static) -> Fake {
    Fake::new(move |_, u| {
        let results: Vec<Value> = input_of(u)["notes"].as_array().unwrap().iter().map(|n| json!({ "id": n["id"], "match": decide(n["title"].as_str().unwrap_or("")), "status": "done", "tags": ["정리"] })).collect();
        Ok(json!({ "results": results }).to_string())
    })
}

fn all_match() -> Fake {
    batch_fake(|_| true)
}

fn broken() -> Fake {
    Fake::new(|_, _| Err(crate::error::AppError::Io("down".into())))
}

fn titles(fake: &Fake, call: usize) -> Vec<String> {
    let mut v: Vec<String> = input_of(&fake.seen.lock()[call].1)["notes"].as_array().unwrap().iter().map(|n| n["title"].as_str().unwrap().to_string()).collect();
    v.sort();
    v
}

/// 워커 한 주기의 사용자 역할 판정 — `roles_tick` 의 거울(실제 전송·AppState 만 가짜로). 반환: 이번 주기에 끝난 그룹 → 결과.
fn tick(db: &Mutex<Connection>, ws: &str, fake: &Fake, now_local: NaiveDateTime) -> HashMap<String, Outcome> {
    let (creds, clock) = (local(), stamp);
    let beat = || {};
    let env = Env { db, transport: fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
    if !roles::notebook_on(&db.lock(), ws).unwrap() {
        return HashMap::new();
    }
    let roles_all = roles::load_effective(&db.lock(), ws, true).unwrap();
    let grps = passed::effective(&db.lock(), ws).unwrap();
    let mut ran: HashSet<String> = HashSet::new();
    let bad: HashSet<String> = HashSet::new();
    let runnable: HashMap<&str, &roles::UserRole> = roles_all.iter().filter(|r| !r.rides_tidy).map(|r| (r.id.as_str(), r)).collect();
    let riding: HashSet<&str> = roles_all.iter().filter(|r| r.rides_tidy).map(|r| r.id.as_str()).collect();
    let kinds = super::step_kinds(&db.lock(), ws);
    // 7차 Z5 — `roles_tick` 와 같은 유형 갈래: 정돈 계열 = run_step · 보고서 = run_report_step · 실린 역할 = 같은 그룹 분류가 돌았으면 돈 것.
    let classified: std::cell::RefCell<HashSet<String>> = Default::default();
    let classify_of: HashMap<String, String> = grps
        .iter()
        .filter_map(|g| g.steps.iter().find(|s| kinds.get(*s).map(String::as_str) == Some("tidy")).map(|c| (g, c.clone())))
        .flat_map(|(g, c)| g.steps.iter().map(move |s| (s.clone(), c.clone())))
        .collect();
    let run = |id: &str, trigger: &str, prev: Option<&str>| -> Outcome {
        match kinds.get(id).map(String::as_str) {
            Some("tidy" | "wiki" | "lint") => {
                let rr = super::run::RunRequest { run_id: None, trigger: trigger.into(), dry_run: false, limit: None, resort: None };
                let o = rt().block_on(super::run::run_step(&env, ws, id, &rr)).unwrap();
                if matches!(o.error_code.as_deref(), Some("disabled" | "already_running")) {
                    return Outcome::NotRun;
                }
                if kinds.get(id).map(String::as_str) == Some("tidy") && o.status != "failed" {
                    classified.borrow_mut().insert(id.to_string());
                }
                return Outcome::of(&o.status);
            }
            Some("report") => {
                let out = super::report::run_report_step(&mut db.lock(), ws, id, &stamp(), now_local.date(), &stamp, trigger, None).unwrap();
                return Outcome::of(&out.status);
            }
            _ if riding.contains(id) => return if classify_of.get(id).is_some_and(|c| classified.borrow().contains(c)) { Outcome::Ok } else { Outcome::NotRun },
            _ => {}
        }
        let Some(role) = runnable.get(id) else { return Outcome::NotRun };
        let input = match prev.filter(|_| role.input_source == "prev") {
            Some(p) => {
                let r = roles::step_result(&db.lock(), ws, p);
                match r {
                    Ok(ids) => Some(ids),
                    Err(_) => return Outcome::NotRun,
                }
            }
            None => None,
        };
        match rt().block_on(roles::run_batch_with(&env, ws, id, None, trigger, input)) {
            Ok(o) if matches!(o.error_code.as_deref(), Some("not_checked" | "disabled" | "brain_off" | "rides_tidy" | "already_running")) => Outcome::NotRun,
            Ok(o) => Outcome::of(&o.status),
            Err(_) => Outcome::NotRun,
        }
    };
    let head_due = |g: &Group| -> Option<&'static str> {
        let head = g.steps.first()?;
        match g.trigger_kind.as_str() {
            "arrive" => {
                let r = runnable.get(head.as_str())?;
                let conn = db.lock();
                roles::has_candidates(&conn, ws, r).unwrap_or(false).then_some("arrive")
            }
            "repeat" => repeat_due(db, head, &g.trigger.as_object().cloned().unwrap_or_default(), now_local).then_some("schedule"),
            _ => None,
        }
    };
    walk_groups(&grps, &mut ran, &bad, head_due, run)
}

fn now0() -> NaiveDateTime {
    dt("2026-11-12 10:00")
}

fn arrive_now() -> Value {
    json!({ "settle_min": 0 })
}

// ── ① 처음 쓰는 사람 ────────────────────────────────────────────────────────────────

/// 새 노트북 → 세컨드 브레인 켜기만 했는데 내장 정돈·보고서 액션이 통과 상태로 서 있고, 사용자가 손대지 않아도 주기가 오면 둘 다 예약대로 돈다(첫 판정은 워터마크만).
#[test]
fn s1_first_time_builtin_groups_schedule_without_user_action() {
    let (conn, ws) = crate::automation::report::tests::setup();
    let detail = groups::list_detailed(&conn, &ws).unwrap();
    let keys: Vec<Option<String>> = detail.iter().map(|g| g.step_rows.first().and_then(|s| s.builtin_key.clone())).collect();
    assert!(keys.contains(&Some("tidy".into())) && keys.contains(&Some("report".into())), "{keys:?}");
    assert!(detail.iter().all(|g| g.passed && g.group.enabled), "내장 액션은 처음부터 통과·켜짐");
    assert_eq!(passed::effective(&conn, &ws).unwrap().len(), detail.len());
    assert!(runs::enabled_workspaces(&conn, "brain").unwrap().contains(&ws));
    // 7차 Z3·Z5: 정돈 그룹 = 분류 → 위키 가꾸기 → 위키 점검, 실행 시각 = 그룹 트리거(설정 아님).
    let tidy_g = detail.iter().find(|g| g.step_rows.first().is_some_and(|s| s.kind == "tidy")).unwrap();
    assert_eq!(tidy_g.step_rows.iter().map(|s| s.kind.as_str()).collect::<Vec<_>>(), ["tidy", "wiki", "lint"]);
    assert_eq!(tidy_g.group.trigger_kind, "repeat");
    assert_eq!(tidy_g.group.trigger["time"], "03:00");
    let db = Mutex::new(conn);
    let fake = all_match();
    // 첫 판정 = 워터마크만(소급 없음) · 같은 슬롯은 다시 안 돈다.
    assert!(tick(&db, &ws, &fake, now0()).is_empty());
    assert!(tick(&db, &ws, &fake, dt("2026-11-12 11:00")).is_empty(), "같은 슬롯은 다시 안 돈다");
    // 다음 날 새벽 3시가 지나면 정돈(세 단계)·보고서가 돈다.
    let done = tick(&db, &ws, &fake, dt("2026-11-13 03:05"));
    assert_eq!(done.len(), 2, "{done:?}");
    assert!(done.values().all(|o| *o == Outcome::Ok), "{done:?}");
    for kind in ["tidy", "wiki", "lint", "report"] {
        let id = runs::state_of(&db.lock(), &ws, kind).unwrap().unwrap().id;
        assert_eq!(run_count(&db, &id), 1, "{kind} 한 번");
    }
}

// ── ⓩ 7차(GRILL-2026-11-11 Z1~Z5) — 잠긴 줄 없음 ─────────────────────────────────────────────

/// Z2 — 기본 정돈을 지우면 다시 생기지 않는다(브레인을 다시 켜도·부팅 동기화를 해도). [액션 추가]로 분류 단계를 다시 만들면 그것이 돈다.
#[test]
fn z2_deleting_the_default_tidy_does_not_bring_it_back() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let gid = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
    groups::delete_group(&conn, &gid).unwrap();
    crate::repo::automation::brain::enable(&mut conn, &ws).unwrap();
    crate::automation::registry::sync_kinds(&conn).unwrap();
    assert!(runs::state_of(&conn, &ws, "tidy").unwrap().is_none(), "되살아나지 않는다");
    assert_eq!(q(&Mutex::new(conn), "SELECT COUNT(*) FROM automations WHERE kind IN ('tidy','wiki','lint')", []), 0);
}

/// Z3 — 실행 시각은 그룹 트리거가 소유: 기본 정돈의 시각을 05:00 으로 고치면 03:05 엔 안 돌고 05:05 에 돈다.
#[test]
fn z3_editing_the_tidy_trigger_moves_its_run_time() {
    let (conn, ws) = crate::automation::report::tests::setup();
    let gid = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
    let rgid = groups::kind_group(&conn, &ws, "report").unwrap().unwrap();
    groups::set_enabled(&conn, &rgid, false).unwrap();
    groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(gid.clone()), name: "정돈".into(), trigger_kind: "repeat".into(), trigger: json!({ "rrule": "FREQ=DAILY", "time": "05:00", "start": "2026-11-01" }), enabled: true, rules: None }, &stamp()).unwrap();
    assert!(check(&conn, &gid).ok, "기본 정돈도 같은 검사");
    let db = Mutex::new(conn);
    let fake = all_match();
    tick(&db, &ws, &fake, now0()); // 첫 판정 = 워터마크
    assert!(tick(&db, &ws, &fake, dt("2026-11-13 03:05")).is_empty(), "옛 03:00 엔 안 돈다");
    assert_eq!(tick(&db, &ws, &fake, dt("2026-11-13 05:05")).get(&gid), Some(&Outcome::Ok));
}

/// Z4 — 처리 기록은 액션마다: 위키 가꾸기 단계가 둘이면 같은 주제 힌트를 각자 다룬다(한쪽 원장으로 다른 쪽이 건너뛰지 않는다).
/// 같은 액션을 고친 뒤엔 규칙 `reprocess_on_change` 가 켜졌을 때만 이미 본 노트를 다시 본다.
#[test]
fn z4_ledgers_are_per_action_and_reprocess_follows_the_rule() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let src = role(&conn, &ws, "source");
    for i in 0..2 {
        note(&mut conn, &src, &format!("단가 {i}"), &format!("A병원 단가 {i}"));
    }
    // 둘째 액션 = 위키 가꾸기 하나(직접 실행).
    let g2 = action(&conn, &ws, "월간 위키", "manual", json!({}));
    let w2 = step(&conn, &ws, &g2, "wiki", "월간 위키", json!({}), json!({ "where": "new_note", "into": { "roles": ["wiki"] } }), json!({}), "folder");
    assert!(check(&conn, &g2).ok, "{:?}", check(&conn, &g2).issues);
    let db = Mutex::new(conn);
    let fake = Fake::new(|s, u| {
        if super::run::tests::is_classify(s) {
            return Ok(super::run::tests::reply(s, "자료", Some("A병원 단가")));
        }
        let log: Vec<Value> = input_of(u)["notes"].as_array().cloned().unwrap_or_default().iter().map(|n| json!({ "date": "11-02", "quote": null, "source_id": n["id"] })).collect();
        Ok(json!({ "topic_notes": [{ "topic": "A병원 단가", "title": "A병원 단가", "summary": "단가", "log_append": log, "related_topics": [], "links": [] }], "duplicates": [] }).to_string())
    });
    let tidy = runs::state_of(&db.lock(), &ws, "tidy").unwrap().unwrap().id;
    let w1 = runs::state_of(&db.lock(), &ws, "wiki").unwrap().unwrap().id;
    assert_ne!(w1, w2);
    let (creds, beat) = (local(), || {});
    let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &later, beat: &beat };
    let run = |id: &str| rt().block_on(super::run::run_step(&env, &ws, id, &super::run::tests::manual())).unwrap();
    run(&tidy);
    assert_eq!(q(&db, "SELECT COUNT(*) FROM automation_topic_hints", []), 2, "분류가 힌트를 남긴다");
    run(&w1);
    let ledger = |id: &str| q(&db, "SELECT COUNT(*) FROM automation_ledger WHERE automation_id=?1 AND status='processed'", [id]);
    assert_eq!(ledger(&w1), 2);
    assert_eq!(ledger(&w2), 0, "다른 액션의 기록으로 건너뛰지 않는다");
    let calls = fake.calls();
    run(&w2);
    assert_eq!(ledger(&w2), 2, "둘째 위키 단계가 같은 노트를 다시 본다");
    assert!(fake.calls() > calls);
    // 같은 액션을 고침 → 규칙 끔(기본) = 다시 안 봄 · 켬 = 다시 봄.
    let edit = |name: &str| {
        let conn = db.lock();
        let mut inp = def::SaveInput { workspace_id: ws.clone(), id: Some(w2.clone()), kind: "wiki".into(), name: name.into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({}), result: json!({ "where": "new_note", "into": { "roles": ["wiki"] } }), config: json!({}), grade_overrides: json!({}), ..Default::default() };
        inp.instruction = format!("{name} 지침");
        def::save(&conn, &inp, &stamp()).unwrap();
        assert!(check(&conn, &g2).ok);
    };
    edit("월간 위키 2");
    let calls = fake.calls();
    run(&w2);
    assert_eq!(fake.calls(), calls, "규칙 끔: 고쳐도 이미 본 노트는 다시 안 본다");
    set_rules(&db.lock(), &ws, &g2, json!({ "reprocess_on_change": true }));
    edit("월간 위키 3");
    assert_eq!(passed::step_rules(&db.lock(), &w2).unwrap().reprocess_on_change, true);
    run(&w2);
    assert!(fake.calls() > calls, "규칙 켬: 다른 정의로 본 노트를 다시 본다");
    assert_eq!(ledger(&w2), 2);
}

/// Z5 — 검사가 새로 막는 것: 위키 단계인데 위키 폴더 없음 · 분류인데 원천 폴더 없음 · 보고서인데 기록 폴더 없음(실행 때 조용히 비지 않게).
#[test]
fn z5_check_blocks_steps_whose_folder_is_missing() {
    let (conn, ws) = crate::automation::report::tests::setup();
    let tidy_g = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
    let report_g = groups::kind_group(&conn, &ws, "report").unwrap().unwrap();
    assert!(check(&conn, &tidy_g).ok && check(&conn, &report_g).ok);
    conn.execute("UPDATE folders SET auto_role=NULL WHERE workspace_id=?1 AND auto_role IN ('wiki','source','record')", [&ws]).unwrap();
    let r = check(&conn, &tidy_g);
    assert!(!r.ok);
    let c = codes(&r);
    assert!(c.contains(&"source_folder_missing".to_string()) && c.iter().filter(|x| *x == "wiki_folder_missing").count() == 2, "{c:?}");
    assert!(codes(&check(&conn, &report_g)).contains(&"record_folder_missing".to_string()));
}

/// 분류가 읽을 폴더는 자유(2026-11-18 오너) — 원천 성격이 아닌 폴더만 적어도 검사가 막지 않고, 그 폴더를 읽는다.
#[test]
fn tidy_scope_may_name_any_folder() {
    let (conn, ws) = crate::automation::report::tests::setup();
    let tidy_g = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
    let (fid, name): (String, String) = conn.query_row("SELECT id, name FROM folders WHERE workspace_id=?1 AND auto_role='material'", [&ws], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    conn.execute("UPDATE automations SET scope_json=?2 WHERE workspace_id=?1 AND kind='tidy'", rusqlite::params![&ws, json!({ "folders": [fid] }).to_string()]).unwrap();
    let r = check(&conn, &tidy_g);
    assert!(!codes(&r).iter().any(|c| c == "tidy_not_source" || c == "source_folder_missing"), "{:?}", codes(&r));
    assert_eq!(crate::automation::run::source_folders_for(&conn, &ws, &json!({ "folders": [fid] })).unwrap(), vec![fid.clone()], "{name} 을 읽는다");
}

// ── ② 액션 만들기 → 검사 → 도착 → 정착 후 실행 → 옮김 ─────────────────────────────────────

/// 받은편지함 → 기록으로 옮기는 단계를 정돈 액션에 넣는다: 검사 전엔 예약에 안 실린다(검사 필요) → 검사 통과 → 노트가 들어오고 정착 전엔 모델을 안 부르고 → 정착 뒤 옮긴다.
/// (원천 범위 옮기기는 정돈에 실리므로 언제나 정돈 액션의 단계다 — 새 그룹으로 못 만든다. 원천 밖 옮기기는 6차 H3 부터 따로 도는 단계.)
#[test]
fn s2_new_move_step_waits_for_check_then_runs_after_settle() {
    let (conn, ws) = crate::automation::report::tests::setup();
    let (src, record) = (role(&conn, &ws, "source"), role(&conn, &ws, "record"));
    let tidy_gid = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
    let mover = step(&conn, &ws, &tidy_gid, "move", "회의록은 기록으로", json!({ "roles": ["source"] }), json!({ "where": "note_itself", "move_to": { "folders": [record] } }), json!({}), "folder");
    assert!(!passed::status(&conn, &tidy_gid).unwrap().0, "고친 뒤 미통과 = 검사 필요");
    assert!(roles::load_effective(&conn, &ws, true).unwrap().iter().all(|r| r.id != mover), "통과 전 단계는 예약에 안 실린다");
    let mut conn = conn;
    let a = note(&mut conn, &src, "회의록 11/12", "참석: 철수");
    let db = Mutex::new(conn);
    let fake = role_picker();
    // 검사 전: 정돈이 돌아도 새 단계는 후보에 안 실린다.
    go(&db, &ws, &fake);
    assert!(!in_folder(&db, &a, &record), "검사 전엔 새 단계(기록으로 옮기기)가 안 돈다");
    if fake.calls() > 0 {
        assert!(fake.seen.lock().iter().all(|(_, u)| input_of(u)["note"]["roles"].as_array().is_none_or(|r| r.is_empty())), "정돈 호출에 새 역할이 실리지 않는다");
    }
    // 검사.
    let rep = check(&db.lock(), &tidy_gid);
    assert!(rep.ok, "{:?}", rep.issues);
    assert!(passed::status(&db.lock(), &tidy_gid).unwrap().0);
    assert!(roles::load_effective(&db.lock(), &ws, true).unwrap().iter().any(|r| r.id == mover));
    // 새 노트 도착 — 정착 전엔 모델을 안 부른다(실시계), 정착 뒤 옮긴다.
    let b = {
        let mut c = db.lock();
        note(&mut c, &src, "회의록 11/13", "참석: 영희")
    };
    let calls = fake.calls();
    let (creds, clock) = (local(), stamp);
    let beat = || {};
    let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
    rt().block_on(super::run::run_tidy(&env, &ws, &super::run::tests::manual())).unwrap();
    assert_eq!(fake.calls(), calls, "방금 쓴 노트 — 정착 전");
    assert!(in_folder(&db, &b, &src));
    go(&db, &ws, &fake);
    assert!(in_folder(&db, &b, &record), "정착 뒤 → 옮김");
}

/// 도착 → 단독 액션(기록 폴더 새 노트에 태그): 검사 전엔 안 돈다 → 검사 → 정착 전엔 안 돈다 → 정착 뒤 한 번 → 같은 노트로는 다시 안 돈다.
#[test]
fn s2b_standalone_arrive_action_is_unscheduled_until_checked() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    crate::automation::report::tests::seed_tags(&mut conn, &ws, &["정리", "자동"]); // 자동화는 새 태그를 만들지 않는다(M4 ⑤)
    let record = role(&conn, &ws, "record");
    let gid = action(&conn, &ws, "기록 태그", "arrive", json!({}));
    let st = tagger(&conn, &ws, &gid, "태그 달기", "folder");
    let a = note(&mut conn, &record, "방금", "본문");
    let db = Mutex::new(conn);
    let fake = all_match();
    assert!(tick(&db, &ws, &fake, now0()).is_empty(), "검사 전 — 예약 안 함");
    assert_eq!(fake.calls(), 0);
    assert!(check(&db.lock(), &gid).ok);
    assert!(tick(&db, &ws, &fake, now0()).is_empty(), "방금 쓴 노트 — 기본 정착(10분) 전");
    age(&db.lock(), &a);
    let done = tick(&db, &ws, &fake, now0());
    assert_eq!(done.get(&gid), Some(&Outcome::Ok));
    assert_eq!((fake.calls(), run_count(&db, &st), tags_of(&db, &a)), (1, 1, 1));
    assert!(tick(&db, &ws, &fake, now0()).is_empty(), "처리한 노트로는 다시 안 돈다");
    assert_eq!(fake.calls(), 1);
}

// ── ③ 검사 없이 고치면 ────────────────────────────────────────────────────────────────

/// 단계·트리거를 고치고 다시 검사하지 않았다 → 예약은 계속 통과 버전으로, [지금 실행]은 group_not_checked 로 거절, 다시 검사하면 새 정의로.
#[test]
fn s3_edit_without_recheck_keeps_schedule_on_passed_version_and_refuses_run_now() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    crate::automation::report::tests::seed_tags(&mut conn, &ws, &["정리", "자동"]); // 자동화는 새 태그를 만들지 않는다(M4 ⑤)
    let record = role(&conn, &ws, "record");
    let mut e = std::collections::BTreeMap::new();
    e.insert("brain_enabled".to_string(), json!(true)); // [지금 실행]은 기기 일시정지도 본다
    crate::repo::settings::set(&mut conn, &e).unwrap();
    let gid = action(&conn, &ws, "수정 시험", "arrive", arrive_now());
    let st = tagger(&conn, &ws, &gid, "태그", "folder");
    assert!(check(&conn, &gid).ok);
    let rh = passed::runnable_head(&conn, &gid);
    assert!(rh.is_ok(), "{rh:?}");
    // 단계 고치기(채우는 칸 tags → status) + 트리거 고치기(도착 → 직접). 둘 다 검사 없이.
    let inp = SaveInput { workspace_id: ws.clone(), id: Some(st.clone()), kind: "meta".into(), name: "태그".into(), condition: "태그".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "roles": ["record"] }), result: json!({}), config: json!({ "fields": ["status"] }), grade_overrides: json!({}), ..Default::default() };
    def::save_in(&conn, &inp, &Placement::default(), &stamp()).unwrap();
    groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(gid.clone()), name: "수정 시험".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: true, rules: None }, &stamp()).unwrap();
    assert!(!passed::status(&conn, &gid).unwrap().0);
    let err = passed::runnable_head(&conn, &gid).unwrap_err().to_string();
    assert!(err.contains("group_not_checked"), "{err}");
    let a = aged_note(&mut conn, &record, "새 노트");
    let db = Mutex::new(conn);
    let fake = all_match();
    // 예약: 통과 버전(도착 · 태그)으로 돈다 — 직접으로 바뀐 트리거도, status 로 바뀐 칸도 아직 안 닿는다.
    let done = tick(&db, &ws, &fake, now0());
    assert_eq!(done.get(&gid), Some(&Outcome::Ok), "통과 버전의 도착 트리거로 돈다");
    assert_eq!((tags_of(&db, &a), q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND status='done'", [&a])), (1, 0), "통과 버전의 칸(tags)만 채웠다");
    // 다시 검사 → 새 정의가 서고 [지금 실행]이 받아들여진다.
    assert!(check(&db.lock(), &gid).ok);
    assert!(passed::runnable_head(&db.lock(), &gid).is_ok());
    let b = {
        let mut c = db.lock();
        aged_note(&mut c, &record, "또 새 노트")
    };
    assert!(tick(&db, &ws, &fake, now0()).is_empty(), "이제 트리거는 직접 — 예약으로는 안 돈다");
    assert_eq!(tags_of(&db, &b), 0);
}

// ── ④ 앞 단계 결과 입력 ─────────────────────────────────────────────────────────────

/// 둘째 단계 입력 = prev → 첫 단계가 바꾼 노트만 본다. 그런데 prev 단계를 머리로 올리면(순서 바꾸기) 검사가 막는다.
#[test]
fn s4_prev_step_sees_only_previous_results_and_check_flags_a_reordered_head() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let gid = action(&conn, &ws, "두 단계", "arrive", arrive_now());
    let first = tagger(&conn, &ws, &gid, "앞 단계", "folder");
    let second = step(&conn, &ws, &gid, "meta", "뒤 단계", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["status"] }), "prev");
    assert!(check(&conn, &gid).ok);
    let (a, b) = (aged_note(&mut conn, &record, "가"), aged_note(&mut conn, &record, "나"));
    let db = Mutex::new(conn);
    // 첫 호출 = 앞 단계(가만 맞음), 둘째 호출 = 뒤 단계(들어온 것 전부 맞음).
    let n = AtomicUsize::new(0);
    let fake = Fake::new(move |_, u| {
        let first_call = n.fetch_add(1, Ordering::SeqCst) == 0;
        let results: Vec<Value> = input_of(u)["notes"].as_array().unwrap().iter().map(|x| json!({ "id": x["id"], "match": !first_call || x["title"] == "가", "status": "done", "tags": ["정리"] })).collect();
        Ok(json!({ "results": results }).to_string())
    });
    let done = tick(&db, &ws, &fake, now0());
    assert_eq!(done.get(&gid), Some(&Outcome::Ok));
    assert_eq!(fake.calls(), 2);
    assert_eq!(titles(&fake, 0), ["가", "나"], "앞 단계는 범위 전부");
    assert_eq!(titles(&fake, 1), ["가"], "뒤 단계는 앞 단계가 바꾼 노트만");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND status='done'", [&a]), 1);
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND status='done'", [&b]), 0);
    assert_eq!(run_count(&db, &second), 1);
    let _ = first;
    // 순서 바꾸기 — prev 단계가 머리 → 검사 실패, 통과 버전은 그대로.
    let before = passed::get(&db.lock(), &gid).unwrap().unwrap().1;
    groups::place(&db.lock(), &second, &gid, Some(0)).unwrap();
    let rep = check(&db.lock(), &gid);
    assert!(!rep.ok && codes(&rep).contains(&"prev_on_first_step".to_string()), "{:?}", rep.issues);
    assert_eq!(rep.issues.iter().find(|i| i.code == "prev_on_first_step").unwrap().step_id.as_deref(), Some(second.as_str()), "머리가 된 그 단계 줄에 이슈");
    assert_eq!(passed::get(&db.lock(), &gid).unwrap().unwrap().1, before, "실패는 통과 버전을 덮지 않는다");
}

// ── ⑤ 왕복·순환 ─────────────────────────────────────────────────────────────────────

/// 다른 그룹 끝나면 순환(A→B, B→A)은 저장이 거부하고, 서 있는 순환·폴더 왕복(이관 등)은 검사가 막아 둘 다 통과 못 하고 예약으로 안 돈다.
#[test]
fn s5_ping_pong_and_after_cycle_are_blocked_and_neither_runs() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let (material, record) = (role(&conn, &ws, "material"), role(&conn, &ws, "record"));
    // after 순환 — 7차 "편집은 자유": 저장은 되고 [검사]가 막는다(예약은 통과 버전만).
    let g1 = action(&conn, &ws, "1", "manual", json!({}));
    let _ = tagger(&conn, &ws, &g1, "하나", "folder");
    let g2 = action(&conn, &ws, "2", "after", json!({ "after_group_id": g1 }));
    groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(g1.clone()), name: "1".into(), trigger_kind: "after".into(), trigger: json!({ "after_group_id": g2 }), enabled: true, rules: None }, &stamp()).unwrap();
    assert!(codes(&check(&conn, &g2)).contains(&"trigger_cycle".to_string()));
    // 서 있는 순환(이관 고리)은 검사가 막는다.
    conn.execute("UPDATE automation_groups SET trigger_kind='after', trigger_json=?2 WHERE id=?1", rusqlite::params![g1, json!({ "after_group_id": g2 }).to_string()]).unwrap();
    let r = check(&conn, &g1);
    assert!(!r.ok && codes(&r).contains(&"trigger_cycle".to_string()), "{:?}", r.issues);
    conn.execute("UPDATE automation_groups SET trigger_kind='manual', trigger_json='{}' WHERE id=?1", [&g1]).unwrap();
    // 서 있는 폴더 왕복 — 메타 단계 둘을 옮기기(자료→기록, 기록→자료)로 바꿔 놓는다(저장 관문은 이런 쌍을 못 만든다).
    let (ga, gb) = (action(&conn, &ws, "A→B", "manual", json!({})), action(&conn, &ws, "B→A", "manual", json!({})));
    let sa = step(&conn, &ws, &ga, "meta", "A", json!({ "roles": ["material"] }), json!({}), json!({ "fields": ["tags"] }), "folder");
    let sb = step(&conn, &ws, &gb, "meta", "B", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), "folder");
    conn.execute("UPDATE automations SET kind='move', scope_json=?2, result_json=?3, config_json='{}' WHERE id=?1", rusqlite::params![sa, json!({ "folders": [material] }).to_string(), json!({ "move_to": { "folders": [record] } }).to_string()]).unwrap();
    conn.execute("UPDATE automations SET kind='move', scope_json=?2, result_json=?3, config_json='{}' WHERE id=?1", rusqlite::params![sb, json!({ "folders": [record] }).to_string(), json!({ "move_to": { "folders": [material] } }).to_string()]).unwrap();
    let (ra, rb) = (check(&conn, &ga), check(&conn, &gb));
    assert!(!ra.ok && codes(&ra).contains(&"folder_ping_pong".to_string()), "{:?}", ra.issues);
    assert!(!rb.ok && codes(&rb).contains(&"folder_ping_pong".to_string()), "{:?}", rb.issues);
    assert_eq!(ra.issues.iter().find(|i| i.code == "folder_ping_pong").unwrap().step_id.as_deref(), Some(sa.as_str()));
    assert!(!passed::status(&conn, &ga).unwrap().0 && !passed::status(&conn, &gb).unwrap().0);
    assert!(passed::runnable_head(&conn, &ga).is_err());
    let _ = aged_note(&mut conn, &material, "자료 노트");
    let _ = aged_note(&mut conn, &record, "기록 노트");
    let db = Mutex::new(conn);
    let fake = all_match();
    assert!(tick(&db, &ws, &fake, now0()).is_empty(), "둘 다 안 돈다");
    assert_eq!(fake.calls(), 0);
}

/// 서 있는 왕복(이관 등)이 있어도 무관한 액션은 저장할 수 있어야 한다.
#[test]
fn s5b_standing_ping_pong_does_not_block_saving_unrelated_actions() {
    let (conn, ws) = crate::automation::report::tests::setup();
    let (material, record) = (role(&conn, &ws, "material"), role(&conn, &ws, "record"));
    let (ga, gb) = (action(&conn, &ws, "A→B", "manual", json!({})), action(&conn, &ws, "B→A", "manual", json!({})));
    let sa = step(&conn, &ws, &ga, "meta", "A", json!({ "roles": ["material"] }), json!({}), json!({ "fields": ["tags"] }), "folder");
    let sb = step(&conn, &ws, &gb, "meta", "B", json!({ "roles": ["record"] }), json!({}), json!({ "fields": ["tags"] }), "folder");
    conn.execute("UPDATE automations SET kind='move', scope_json=?2, result_json=?3, config_json='{}' WHERE id=?1", rusqlite::params![sa, json!({ "folders": [material] }).to_string(), json!({ "move_to": { "folders": [record] } }).to_string()]).unwrap();
    conn.execute("UPDATE automations SET kind='move', scope_json=?2, result_json=?3, config_json='{}' WHERE id=?1", rusqlite::params![sb, json!({ "folders": [record] }).to_string(), json!({ "move_to": { "folders": [material] } }).to_string()]).unwrap();
    let g3 = action(&conn, &ws, "무관", "manual", json!({}));
    let inp = SaveInput { workspace_id: ws.clone(), kind: "meta".into(), name: "무관".into(), condition: "무관".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "roles": ["record"] }), result: json!({}), config: json!({ "fields": ["tags"] }), grade_overrides: json!({}), ..Default::default() };
    let saved = def::save_in(&conn, &inp, &Placement { group_id: Some(g3), step_no: None, input_source: Some("folder".into()) }, &stamp());
    assert!(saved.is_ok(), "{saved:?}");
}

// ── ⑥ 알림 5값 ─────────────────────────────────────────────────────────────────────

/// 알림은 상태라 바꿔도 재검사가 필요 없다(액션이 통과 상태로 남는다). 값마다 정확히 맞는 곳으로, 한 번만.
#[test]
fn s6_each_notify_value_delivers_exactly_once_to_the_right_place() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let gid = action(&conn, &ws, "알림", "arrive", arrive_now());
    let st = tagger(&conn, &ws, &gid, "알림 단계", "folder");
    assert!(check(&conn, &gid).ok);
    let db = Mutex::new(conn);
    let (ok, bad) = (all_match(), broken());
    let go_notify = |f: &Fake, notify: &str, trial: i64| -> (i64, i64) {
        {
            let mut c = db.lock();
            def::set_notify(&c, &st, notify).unwrap();
            c.execute("UPDATE automations SET trial_left=?1 WHERE id=?2", rusqlite::params![trial, st]).unwrap();
            let _ = aged_note(&mut c, &record, &format!("{notify} 노트 {trial}"));
        }
        assert!(passed::status(&db.lock(), &gid).unwrap().0, "알림·시험 운행은 재검사 없이 통과 상태");
        let (c0, r0) = (brain_cards(&db), run_count(&db, &st));
        tick(&db, &ws, f, now0());
        (brain_cards(&db) - c0, run_count(&db, &st) - r0)
    };
    assert_eq!(go_notify(&ok, "chat", 0), (1, 1), "chat = 카드 한 장");
    assert_eq!(go_notify(&ok, "silent", 0), (0, 1), "silent = 없음");
    assert_eq!(go_notify(&ok, "fail", 0), (0, 1), "fail(성공) = 없음");
    assert_eq!(go_notify(&bad, "fail", 0).0, 1, "fail(실패) = 카드 한 장");
    // 실패한 노트는 원장 밖이라 다음 성공 주기에 다시 읽힌다 — 그 주기들은 카드를 더하지 않는다.
    assert_eq!(go_notify(&ok, "approve", 0).0, 0, "approve — 승인할 것 없음");
    assert_eq!(go_notify(&ok, "approve", 1).0, 1, "approve — 시험 운행 제안이 생기면 카드");
    let cards = brain_cards(&db);
    assert_eq!(go_notify(&ok, "report", 0).0, 0, "report = 카드 없음(다음 보고서 한 줄)");
    assert_eq!(brain_cards(&db), cards);
    // 한 번 더 돌려도(후보 없음) 중복 카드가 없다.
    tick(&db, &ws, &ok, now0());
    assert_eq!(brain_cards(&db), cards);
    let today = chrono::Local::now().date_naive();
    let rep = crate::automation::report::run_report(&mut db.lock(), &ws, "2020-01-01T00:00:00Z", today, &later).unwrap();
    let nid = rep.note_id.expect("액션 줄");
    let body: String = db.lock().query_row("SELECT group_concat(body_md, '\n') FROM sections WHERE note_id=?1", [&nid], |r| r.get(0)).unwrap();
    assert!(body.contains("## 액션") && body.contains("알림 — "), "{body}");
    assert_eq!(body.matches("알림 — ").count(), 1, "report 인 실행 한 번만 싣는다: {body}");
    let again = crate::automation::report::run_report(&mut db.lock(), &ws, "2020-01-01T00:00:00Z", today, &later).unwrap();
    assert!(again.note_id.is_none(), "실은 실행은 다시 안 싣는다");
}

// ── ⑦ 하루 여러 시각 · 조용한 시간 · 간격 ─────────────────────────────────────────────

/// times [07:00, 22:00] + 조용한 시간 23:00-07:00 · interval 3h — 하루를 30분씩 흘려 보내며 슬롯이 정확히 한 번씩 돌거나 건너뛰어지는지.
#[test]
fn s7_times_quiet_and_interval_fire_and_skip_across_a_day() {
    let (conn, ws) = crate::automation::report::tests::setup();
    let gt = action(&conn, &ws, "하루 두 번", "repeat", json!({ "rrule": "FREQ=DAILY", "start": "2026-11-01", "times": ["07:00", "22:00"] }));
    let st = tagger(&conn, &ws, &gt, "시각", "folder");
    let gi = action(&conn, &ws, "3시간마다", "repeat", json!({ "rrule": "FREQ=DAILY", "start": "2026-11-01", "interval_hours": 3 }));
    let si = tagger(&conn, &ws, &gi, "간격", "folder");
    assert!(check(&conn, &gt).ok && check(&conn, &gi).ok);
    let db = Mutex::new(conn);
    let fake = all_match();
    let (mut t_fired, mut i_fired) = (vec![], vec![]);
    let mut now = dt("2026-11-12 00:00");
    let end = dt("2026-11-13 07:30");
    while now <= end {
        let (t0, i0) = (run_count(&db, &st), run_count(&db, &si));
        tick(&db, &ws, &fake, now);
        if run_count(&db, &st) > t0 {
            t_fired.push(now.format("%d %H:%M").to_string());
        }
        if run_count(&db, &si) > i0 {
            i_fired.push(now.format("%d %H:%M").to_string());
        }
        now += chrono::Duration::minutes(30);
    }
    assert_eq!(t_fired, ["12 07:00", "12 22:00", "13 07:00"], "times: 07·22 시각만(첫 판정은 워터마크만)");
    assert_eq!(i_fired, ["12 09:00", "12 12:00", "12 15:00", "12 18:00", "12 21:00"], "interval 3h: 조용한 시간(23–07) 슬롯은 건너뜀, 자정·03·06 없음");
}

// ── ⑧ 노트 변화 이벤트 · 개수 문턱 ─────────────────────────────────────────────────────

fn event_action(conn: &Connection, ws: &str, event: &str) -> (String, String) {
    let gid = action(conn, ws, &format!("변화 {event}"), "arrive", json!({ "event": event, "settle_min": 0 }));
    let st = tagger(conn, ws, &gid, &format!("변화 단계 {event}"), "folder");
    assert!(check(conn, &gid).ok);
    (gid, st)
}

/// 사람이 노트를 고치면(편집·태그·이동) 한 번 돈다 — 처음 훑기는 심기만, 그 자동화의 자기 쓰기(태그)는 다시 안 켠다, 사람이 또 바꾸면 또 켜진다.
#[test]
fn s8_human_changes_fire_once_and_automation_writes_do_not_refire() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    crate::automation::report::tests::seed_tags(&mut conn, &ws, &["정리", "자동"]); // 자동화는 새 태그를 만들지 않는다(M4 ⑤)
    let (record, src) = (role(&conn, &ws, "record"), role(&conn, &ws, "source"));
    let a = aged_note(&mut conn, &record, "가");
    let fake = all_match();
    // tag
    let (gid, st) = event_action(&conn, &ws, "tag");
    let db = Mutex::new(conn);
    assert!(tick(&db, &ws, &fake, now0()).is_empty(), "심기만");
    assert_eq!(run_count(&db, &st), 0);
    crate::repo::note_tags::set_tags(&mut db.lock(), &a, vec!["회의".into()]).unwrap();
    assert_eq!(tick(&db, &ws, &fake, now0()).get(&gid), Some(&Outcome::Ok));
    assert_eq!((run_count(&db, &st), fake.calls()), (1, 1));
    assert!(tags_of(&db, &a) >= 2, "자동화가 '정리' 를 붙였다");
    tick(&db, &ws, &fake, now0());
    tick(&db, &ws, &fake, now0());
    assert_eq!((run_count(&db, &st), fake.calls()), (1, 1), "자기 쓰기는 다시 안 켠다(루프 없음)");
    crate::repo::note_tags::set_tags(&mut db.lock(), &a, vec!["회의".into(), "새태그".into()]).unwrap();
    tick(&db, &ws, &fake, now0());
    assert_eq!(run_count(&db, &st), 2, "사람이 또 붙이면 또 켜진다");
    // edit — 종류를 바꾸면 처음 훑기부터(심기만).
    db.lock().execute("UPDATE automation_groups SET trigger_json=?2 WHERE id=?1", rusqlite::params![gid, json!({ "event": "edit", "settle_min": 0 }).to_string()]).unwrap();
    assert!(check(&db.lock(), &gid).ok);
    tick(&db, &ws, &fake, now0());
    let runs0 = run_count(&db, &st);
    let sec: String = db.lock().query_row("SELECT id FROM sections WHERE note_id=?1", [&a], |r| r.get(0)).unwrap();
    crate::repo::sections::update(&mut db.lock(), &sec, None, Some("고친 본문".into()), None).unwrap();
    tick(&db, &ws, &fake, now0());
    assert_eq!(run_count(&db, &st), runs0 + 1, "편집 → 한 번");
    tick(&db, &ws, &fake, now0());
    assert_eq!(run_count(&db, &st), runs0 + 1, "다시 안 돈다(자기 태그 쓰기는 편집이 아니다)");
    // moved — 다른 폴더에서 들어오면.
    db.lock().execute("UPDATE automation_groups SET trigger_json=?2 WHERE id=?1", rusqlite::params![gid, json!({ "event": "moved", "settle_min": 0 }).to_string()]).unwrap();
    assert!(check(&db.lock(), &gid).ok);
    tick(&db, &ws, &fake, now0());
    let (outside, runs1) = {
        let mut c = db.lock();
        (aged_note(&mut c, &src, "밖에서"), run_count_sql(&c, &st))
    };
    tick(&db, &ws, &fake, now0());
    db.lock().execute("UPDATE notes SET folder_id=?1 WHERE id=?2", [&record, &outside]).unwrap();
    tick(&db, &ws, &fake, now0());
    assert_eq!(run_count(&db, &st), runs1 + 1, "이동(들어옴) → 한 번");
    tick(&db, &ws, &fake, now0());
    assert_eq!(run_count(&db, &st), runs1 + 1);
}

fn run_count_sql(c: &Connection, step: &str) -> i64 {
    c.query_row("SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1", [step], |r| r.get(0)).unwrap()
}

/// 새 노트 개수 문턱 3 — 셋째 노트에서 한 번(묶음 전부가 입력), 다시 쌓일 때까지는 안 돈다.
#[test]
fn s8b_count_threshold_three_fires_once_on_the_third_note() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    crate::automation::report::tests::seed_tags(&mut conn, &ws, &["정리", "자동"]); // 자동화는 새 태그를 만들지 않는다(M4 ⑤)
    let record = role(&conn, &ws, "record");
    let gid = action(&conn, &ws, "쌓이면", "arrive", json!({ "event": "new", "count": 3, "settle_min": 0 }));
    let st = tagger(&conn, &ws, &gid, "묶음", "folder");
    assert!(check(&conn, &gid).ok);
    let db_ids: Vec<String> = (0..2).map(|i| aged_note(&mut conn, &record, &format!("쌓임{i}"))).collect();
    let db = Mutex::new(conn);
    let fake = all_match();
    tick(&db, &ws, &fake, now0());
    assert_eq!(run_count(&db, &st), 0, "둘 — 문턱 전");
    let third = {
        let mut c = db.lock();
        aged_note(&mut c, &record, "쌓임2")
    };
    let done = tick(&db, &ws, &fake, now0());
    assert_eq!(done.get(&gid), Some(&Outcome::Ok));
    assert_eq!((run_count(&db, &st), fake.calls()), (1, 1));
    assert_eq!(titles(&fake, 0).len(), 3, "묶음 전부가 한 번에");
    assert!(db_ids.iter().chain([&third]).all(|id| tags_of(&db, id) >= 1));
    tick(&db, &ws, &fake, now0());
    assert_eq!(run_count(&db, &st), 1, "한 번만");
}

// ── ⑨ 다른 액션 끝나면(on) ───────────────────────────────────────────────────────────

/// on=fail 인 뒤 액션은 앞 액션이 실패했을 때만 돈다 — 성공했을 땐 안 돌고, 실패하면 돈다. on=done 은 둘 다.
#[test]
fn s9_after_on_fail_fires_only_when_previous_group_fails() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let p = action(&conn, &ws, "앞", "arrive", arrive_now());
    let ps = tagger(&conn, &ws, &p, "앞 단계", "folder");
    let q_fail = action(&conn, &ws, "실패하면", "after", json!({ "after_group_id": p, "on": "fail" }));
    let qs = tagger(&conn, &ws, &q_fail, "실패 처리", "folder");
    let q_done = action(&conn, &ws, "끝나면", "after", json!({ "after_group_id": p, "on": "done" }));
    let ds = tagger(&conn, &ws, &q_done, "끝 처리", "folder");
    for g in [&p, &q_fail, &q_done] {
        let r = check(&conn, g);
        assert!(r.ok, "{:?}", r.issues);
    }
    let _ = aged_note(&mut conn, &record, "하나");
    let db = Mutex::new(conn);
    // 앞이 성공 → 실패하면 은 안 돈다, 끝나면 은 돈다.
    let ok = all_match();
    let done = tick(&db, &ws, &ok, now0());
    assert_eq!(done.get(&p), Some(&Outcome::Ok));
    assert_eq!((run_count(&db, &ps), run_count(&db, &qs), run_count(&db, &ds)), (1, 0, 1), "성공 → on=fail 안 돎, on=done 돎");
    // 앞이 실패 → 둘 다 돈다.
    {
        let mut c = db.lock();
        let _ = aged_note(&mut c, &record, "둘");
    }
    let bad = broken();
    let done = tick(&db, &ws, &bad, now0());
    assert_eq!(done.get(&p), Some(&Outcome::Failed));
    assert_eq!((run_count(&db, &ps), run_count(&db, &qs), run_count(&db, &ds)), (2, 1, 2), "실패 → on=fail 돎, on=done 도 돎");
}

// ── ⑩ 조건 ───────────────────────────────────────────────────────────────────────────

/// 조건(stale_days·tag·type)에 맞는 노트만 모델에 간다 — 걸러진 노트는 호출에 실리지 않고, 맞는 게 없으면 호출 자체가 없다.
#[test]
fn s10_conditions_filter_before_any_ai_call() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let old = aged_note(&mut conn, &record, "오래된");
    let fresh = note(&mut conn, &record, "방금 고침", "본문이 있다");
    let tagged = aged_note(&mut conn, &record, "회의 태그");
    crate::repo::note_tags::set_tags(&mut conn, &tagged, vec!["회의".into()]).unwrap();
    age(&conn, &tagged);
    let clip = aged_note(&mut conn, &record, "웹 클립");
    conn.execute("INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES (?1, ?2, 'l', 'link', 'https://example.com', 0, ?3)", rusqlite::params![crate::util::new_id(), clip, stamp()]).unwrap();
    let _ = (&old, &fresh);
    let db = Mutex::new(conn);
    let run_with = |cond: Value, label: &str| -> (Fake, i64) {
        let (gid, st) = {
            let c = db.lock();
            let gid = action(&c, &ws, label, "arrive", arrive_now());
            let st = step(&c, &ws, &gid, "meta", label, json!({ "roles": ["record"], "conds": [cond] }), json!({}), json!({ "fields": ["tags"] }), "folder");
            // 새 단계는 범위 안 기존 노트를 기준선으로 덮는다("새로 들어오는 것만") — 이 시험은 기존 노트를 대상으로 하므로 기준선을 지운다.
            roles::clear_baseline(&c, &st).unwrap();
            let r = check(&c, &gid);
            assert!(r.ok, "{label}: {:?}", r.issues);
            (gid, st)
        };
        let fake = all_match();
        tick(&db, &ws, &fake, now0());
        let _ = gid;
        (fake, run_count(&db, &st))
    };
    let (f, _) = run_with(json!({ "field": "edited", "op": "before", "n": 90 }), "오래됨");
    assert_eq!(f.calls(), 1);
    let t = titles(&f, 0);
    assert!(t.contains(&"오래된".to_string()) && !t.contains(&"방금 고침".to_string()), "edited before 90: 방금 고친 노트는 거름 — {t:?}");
    let (f, _) = run_with(json!({ "field": "tag", "op": "has", "value": "회의" }), "태그");
    assert_eq!(f.calls(), 1);
    assert_eq!(titles(&f, 0), ["회의 태그"], "tag");
    let (f, _) = run_with(json!({ "field": "type", "op": "is", "value": "clip" }), "클립");
    assert_eq!(titles(&f, 0), ["웹 클립"], "type clip");
    let (f, _) = run_with(json!({ "field": "type", "op": "is", "value": "voice" }), "음성");
    assert_eq!(f.calls(), 0, "맞는 노트가 없으면 AI 호출 0");
    let (f, _) = run_with(json!({ "field": "tag", "op": "has", "value": "없는태그" }), "없는 태그");
    assert_eq!(f.calls(), 0);
}

// ── 6차 Y1 — 에이전트 규칙 · 원천 밖 옮기기 · 열람 기록 · V126 ─────────────────────────────────────────────

fn env_run(db: &Mutex<Connection>, ws: &str, fake: &Fake, st: &str, prev: Option<Vec<String>>) -> super::run::RunOutcome {
    let (creds, clock) = (local(), stamp);
    let beat = || {};
    let env = Env { db, transport: fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
    rt().block_on(roles::run_batch_with(&env, ws, st, None, "manual", prev)).unwrap()
}

fn set_rules(conn: &Connection, ws: &str, gid: &str, rules: Value) {
    let g = groups::detail(conn, gid).unwrap().group;
    groups::save_group(conn, &GroupInput { workspace_id: ws.into(), group_id: Some(gid.into()), name: g.name, trigger_kind: g.trigger_kind, trigger: g.trigger, enabled: g.enabled, rules: Some(rules) }, &stamp()).unwrap();
}

/// Y 계약 규칙 — 최근 사람 편집 건너뜀(도착 액션 제외) · 한 번에 최대 · agent_note 가 프롬프트에 · 통과 버전에 든다(기본값이면 해시 그대로).
#[test]
fn y1_agent_rules_are_enforced_from_the_passed_version() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let old = aged_note(&mut conn, &record, "오래된");
    let fresh = note(&mut conn, &record, "방금 씀", "본문이 있다");
    // 어제 고침 — 정착(R5)은 지났고 7일 창 안.
    let yesterday = (chrono::Utc::now() - chrono::Duration::days(1)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    conn.execute("UPDATE notes SET updated_at=?2 WHERE id=?1", rusqlite::params![fresh, yesterday]).unwrap();
    conn.execute("UPDATE sections SET updated_at=?2 WHERE note_id=?1", rusqlite::params![fresh, yesterday]).unwrap();
    let gid = action(&conn, &ws, "정리", "manual", json!({}));
    let st = tagger(&conn, &ws, &gid, "태그", "folder");
    roles::clear_baseline(&conn, &st).unwrap();
    assert!(check(&conn, &gid).ok);
    assert!(passed::get(&conn, &gid).unwrap().unwrap().0.get("rules").is_none(), "기본 규칙은 사본에 싣지 않는다(옛 사본 해시 그대로)");
    assert_eq!(groups::detail(&conn, &gid).unwrap().group.rules, groups::Rules::default().to_value(), "응답은 언제나 네 칸");
    let db = Mutex::new(conn);
    // ① 기본 7일 — 방금 사람이 쓴 노트는 건너뛴다(원장에도 안 넣는다).
    let f = all_match();
    let out = env_run(&db, &ws, &f, &st, None);
    assert_eq!(f.calls(), 1, "{out:?}");
    assert_eq!(titles(&f, 0), ["오래된"]);
    assert_eq!(q(&db, "SELECT COUNT(*) FROM automation_ledger WHERE automation_id=?1 AND note_id=?2", [&st, &fresh]), 0, "건너뛴 노트는 원장 밖");
    // 자동화가 쓴 것(태그)은 사람 편집이 아니다.
    assert!(!roles::human_edited_within(&db.lock(), &old, 7).unwrap(), "자동화 쓰기는 사람 편집이 아니다");
    assert!(roles::human_edited_within(&db.lock(), &fresh, 7).unwrap());
    // ② 규칙을 바꾸면 검사 필요 — 예약·실행은 통과 버전(그 전 규칙)으로.
    set_rules(&db.lock(), &ws, &gid, json!({ "skip_recent_human_days": 0, "agent_note": "회의 노트는 참석자만 태그로" }));
    assert!(!groups::detail(&db.lock(), &gid).unwrap().passed, "규칙은 실행 정의 — 검사 필요");
    let f = all_match();
    env_run(&db, &ws, &f, &st, None);
    assert_eq!(f.calls(), 0, "통과 버전은 아직 7일 — 방금 쓴 노트는 계속 건너뜀");
    assert!(check(&db.lock(), &gid).ok);
    let f = all_match();
    env_run(&db, &ws, &f, &st, None);
    assert_eq!(titles(&f, 0), ["방금 씀"], "0 = 끔");
    let sys = f.seen.lock()[0].0.clone();
    assert!(sys.contains("[액션 지침]") && sys.contains("회의 노트는 참석자만 태그로"), "agent_note 가 단계 프롬프트에");
    // ③ 한 번에 최대 — 넘는 건 다음 실행으로.
    {
        let mut c = db.lock();
        for i in 0..3 {
            aged_note(&mut c, &record, &format!("밀림 {i}"));
        }
    }
    set_rules(&db.lock(), &ws, &gid, json!({ "max_per_run": 2 }));
    assert!(check(&db.lock(), &gid).ok);
    let f = all_match();
    env_run(&db, &ws, &f, &st, None);
    assert_eq!((f.calls(), titles(&f, 0).len()), (1, 2));
    let f = all_match();
    env_run(&db, &ws, &f, &st, None);
    assert_eq!(titles(&f, 0).len(), 1, "남은 하나는 다음 실행");
    // ④ 저장 관문 — 모르는 칸·범위 밖.
    for bad in [json!({ "nope": 1 }), json!({ "max_per_run": 0 }), json!({ "skip_after_failures": 11 }), json!({ "agent_note": "가".repeat(1001) }), json!([])] {
        let g = groups::detail(&db.lock(), &gid).unwrap().group;
        let e = groups::save_group(&db.lock(), &GroupInput { workspace_id: ws.clone(), group_id: Some(gid.clone()), name: g.name, trigger_kind: g.trigger_kind, trigger: g.trigger, enabled: true, rules: Some(bad.clone()) }, &stamp());
        assert!(e.is_err(), "{bad}");
    }
}

/// 도착 액션에는 "최근 사람 편집"을 걸지 않는다(새 노트 = 사람이 막 쓴 노트, 정착이 "쓰는 중"을 맡는다).
#[test]
fn y1_recent_human_rule_skips_arrive_actions() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let gid = action(&conn, &ws, "새 노트 오면", "arrive", arrive_now());
    let st = tagger(&conn, &ws, &gid, "태그", "folder");
    assert!(check(&conn, &gid).ok);
    let n = note(&mut conn, &record, "새로 옴", "본문");
    let r = roles::load_effective(&conn, &ws, true).unwrap().into_iter().find(|r| r.id == st).unwrap();
    assert!(roles::rules_allow(&conn, &r, &n, false).unwrap() && !roles::rules_allow(&conn, &r, &n, true).unwrap(), "도착 입력은 제외, 폴더 훑기는 적용");
}

/// 연속 실패 N번 — 이 단계의 마지막 성공(저널) 뒤 실패 기록만 센다.
#[test]
fn y1_skip_after_failures_counts_since_the_last_success() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let gid = action(&conn, &ws, "정리", "manual", json!({}));
    let st = tagger(&conn, &ws, &gid, "태그", "folder");
    assert!(check(&conn, &gid).ok);
    let n = aged_note(&mut conn, &record, "실패하는 노트");
    let r = roles::load_effective(&conn, &ws, true).unwrap().into_iter().find(|r| r.id == st).unwrap();
    let fail = |c: &Connection, at: &str| runs::log_event(c, &st, None, "action_failed", Some("set_meta"), Some("rejected"), Some(&n), None, at);
    fail(&conn, "2026-01-01T00:00:00.000Z");
    fail(&conn, "2026-01-02T00:00:00.000Z");
    assert!(roles::rules_allow(&conn, &r, &n, true).unwrap(), "2 < 3");
    fail(&conn, "2026-01-03T00:00:00.000Z");
    assert!(!roles::rules_allow(&conn, &r, &n, true).unwrap(), "3번 연속");
    let run = runs::create_run(&conn, &st, "manual", false, "2026-01-04T00:00:00.000Z").unwrap();
    conn.execute("INSERT INTO automation_journal(run_id, seq, kind, note_id, at) VALUES (?1, 1, 'set_meta', ?2, '2026-01-04T00:00:00.000Z')", rusqlite::params![run, n]).unwrap();
    assert_eq!(roles::failed_streak(&conn, &st, &n).unwrap(), 0, "성공 뒤로 다시 센다");
    assert!(roles::rules_allow(&conn, &r, &n, true).unwrap());
    // 묶음 응답이 틀리면 노트마다 실패로 남는다.
    let db = Mutex::new(conn);
    let bad = Fake::new(|_, _| Ok("not json".into()));
    roles::clear_baseline(&db.lock(), &st).unwrap();
    db.lock().execute("DELETE FROM automation_ledger WHERE automation_id=?1", [&st]).unwrap();
    env_run(&db, &ws, &bad, &st, None);
    assert_eq!(roles::failed_streak(&db.lock(), &st, &n).unwrap(), 1);
}

/// 6차 H3 — 원천 밖(자료)에서 옮기는 액션이 실제로 옮긴다(따로 도는 묶음) · 왕복은 그룹 사이·한 그룹 안 모두 검사가 막는다 · 고리는 저장 린트가 막는다.
#[test]
fn y1_move_from_a_non_source_folder_runs_and_ping_pong_is_still_caught() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let (material, record) = (role(&conn, &ws, "material"), role(&conn, &ws, "record"));
    let mv = |c: &Connection, gid: &str, from: &str, to: &str| {
        step(c, &ws, gid, "move", "옮기기", json!({ "folders": [from] }), json!({ "where": "note_itself", "move_to": { "folders": [to] } }), json!({}), "folder")
    };
    let g1 = action(&conn, &ws, "자료 → 기록", "manual", json!({}));
    let st = mv(&conn, &g1, &material, &record);
    let n = aged_note(&mut conn, &material, "끝난 자료");
    roles::clear_baseline(&conn, &st).unwrap();
    let r = check(&conn, &g1);
    assert!(r.ok, "{:?}", r.issues);
    let db = Mutex::new(conn);
    let f = all_match();
    let out = env_run(&db, &ws, &f, &st, None);
    assert_eq!((out.status.as_str(), out.counters.applied_count), ("ok", 1), "{out:?}");
    assert!(in_folder(&db, &n, &record), "옮겼다");
    assert!(f.seen.lock()[0].0.contains("옮기기 → 기록"), "역할 줄이 옮기기를 말한다");
    assert_eq!(roles::step_result(&db.lock(), &ws, &st).unwrap(), vec![n.clone()], "옮긴 노트가 다음 단계의 prev");
    let conn = db.lock();
    // 반대 방향(기록 → 자료)은 검사 관문(def::check — [검사]의 gate)이 막는다 — 다른 액션이든 같은 액션이든(노트북 전체 폴더 그래프). 저장 자체는 자유(7차).
    let g2 = action(&conn, &ws, "기록 → 자료", "manual", json!({}));
    let back = SaveInput { workspace_id: ws.clone(), kind: "move".into(), name: "되돌림".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "folders": [record] }), result: json!({ "where": "note_itself", "move_to": { "folders": [material] } }), config: json!({}), grade_overrides: json!({}), ..Default::default() };
    let place = |g: &str| Placement { group_id: Some(g.into()), step_no: None, input_source: None };
    assert!(def::check(&conn, &back).unwrap_err().to_string().contains("cycle"), "왕복");
    let _ = (&place, &g1);
    // 세 폴더 고리(자료 → 기록 → 규칙 → 자료)도 저장 린트가 막는다.
    let rules_f = crate::repo::folders::create(&conn, "규칙", Some(ws.clone()), None, None, None, None).unwrap().id;
    conn.execute("UPDATE folders SET rules='규칙 폴더' WHERE id=?1", [&rules_f]).unwrap();
    let to_rules = SaveInput { scope: json!({ "folders": [record] }), result: json!({ "where": "note_itself", "move_to": { "folders": [rules_f] } }), ..back.clone() };
    let st2 = def::save_in(&conn, &to_rules, &place(&g2), &stamp()).unwrap();
    let from_rules = SaveInput { scope: json!({ "folders": [rules_f] }), result: json!({ "where": "note_itself", "move_to": { "folders": [material] } }), ..back.clone() };
    assert!(def::check(&conn, &from_rules).unwrap_err().to_string().contains("cycle"), "세 폴더 고리");
    // 이미 서 있는 왕복(폴더 역할 변경·SQL·이관이 남긴 것)은 [검사]의 folder_ping_pong — 다른 켜진 액션과도, 같은 액션 안에서도.
    conn.execute("UPDATE automations SET result_json=?2 WHERE id=?1", rusqlite::params![st2, json!({ "where": "note_itself", "move_to": { "folders": [material] } }).to_string()]).unwrap();
    groups::set_enabled(&conn, &g2, true).unwrap();
    assert!(codes(&check(&conn, &g2)).contains(&"folder_ping_pong".to_string()), "다른 액션과");
    let g3 = action(&conn, &ws, "한 액션 안", "manual", json!({}));
    let a = mv(&conn, &g3, &material, &rules_f);
    let b = mv(&conn, &g3, &record, &rules_f);
    conn.execute("UPDATE automations SET scope_json=?2, result_json=?3 WHERE id=?1", rusqlite::params![b, json!({ "folders": [rules_f] }).to_string(), json!({ "where": "note_itself", "move_to": { "folders": [material] } }).to_string()]).unwrap();
    let r = check(&conn, &g3);
    assert!(r.issues.iter().any(|i| i.code == "folder_ping_pong" && (i.step_id.as_deref() == Some(a.as_str()) || i.step_id.as_deref() == Some(b.as_str()))), "{:?}", r.issues);
}

/// E1 — 열람 기록: 최댓값으로만 · updated_at 안 건드림 · 없는 노트는 그대로. 'opened' 조건은 검사 info opened_fallback.
#[test]
fn y1_mark_opened_and_opened_fallback_info() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    let n = aged_note(&mut conn, &record, "읽은 노트");
    assert!(crate::repo::notes::mark_opened(&conn, &n, "2026-11-12T10:00:00.000Z").unwrap());
    assert!(!crate::repo::notes::mark_opened(&conn, &n, "2026-11-12T09:00:00.000Z").unwrap(), "더 이른 기록은 덮지 않는다");
    assert!(!crate::repo::notes::mark_opened(&conn, "없는 노트", "2026-11-12T10:00:00.000Z").unwrap(), "없는 노트 = 아무것도 안 함");
    let (opened, updated): (String, String) = conn.query_row("SELECT last_opened_at, updated_at FROM notes WHERE id=?1", [&n], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((opened.as_str(), updated.as_str()), ("2026-11-12T10:00:00.000Z", "2020-01-01T00:00:00Z"), "열기는 고치기가 아니다");
    let gid = action(&conn, &ws, "안 연 노트", "manual", json!({}));
    let st = step(&conn, &ws, &gid, "meta", "오래 안 연", json!({ "roles": ["record"], "conds": [{ "field": "opened", "op": "before", "n": 3, "unit": "month" }] }), json!({}), json!({ "fields": ["tags"] }), "folder");
    let r = check(&conn, &gid);
    assert!(r.ok, "info 는 통과를 막지 않는다");
    let info = r.infos.iter().find(|i| i.code == "opened_fallback").expect("opened_fallback");
    assert_eq!(info.step_id.as_deref(), Some(st.as_str()));
    assert!(info.params["since"].is_string(), "기록이 쌓이기 시작한 날 — {:?}", info.params);
    assert!(r.warnings.iter().all(|w| w.code != "opened_fallback"));
}

/// V126 — 5차 `cond` 가 든 단계: 행·통과 사본 모두 `conds` 로, 통과였던 그룹은 통과 유지(시각 그대로), 검사 필요였던 그룹은 그대로.
#[test]
fn y1_v126_moves_old_conds_and_keeps_passing_groups_passing() {
    use crate::db::migrations::{apply, migrations};
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let upto: Vec<(i64, &str)> = migrations().into_iter().filter(|(v, _)| *v <= 125).collect();
    apply(&mut conn, &upto).unwrap();
    let ws = crate::repo::workspaces::create(&mut conn, "옛 노트북").unwrap().id;
    crate::repo::automation::brain::enable(&mut conn, &ws).unwrap();
    let mk = |c: &Connection, name: &str| {
        let gid = action(c, &ws, name, "manual", json!({}));
        let st = tagger(c, &ws, &gid, name, "folder");
        c.execute("UPDATE automations SET scope_json=?2 WHERE id=?1", rusqlite::params![st, json!({ "roles": ["record"], "cond": { "kind": "unpinned" } }).to_string()]).unwrap();
        passed::store(c, &gid, "2026-11-11T00:00:00.000Z").unwrap();
        (gid, st)
    };
    let (keep, st) = mk(&conn, "통과");
    let (edited, st2) = mk(&conn, "고친 뒤");
    conn.execute("UPDATE automations SET instruction='고쳤다' WHERE id=?1", [&st2]).unwrap();
    assert!(passed::status(&conn, &keep).unwrap().0 && !passed::status(&conn, &edited).unwrap().0);
    crate::db::migrations::run(&mut conn).unwrap();
    let scope: Value = serde_json::from_str(&conn.query_row("SELECT scope_json FROM automations WHERE id=?1", [&st], |r| r.get::<_, String>(0)).unwrap()).unwrap();
    assert_eq!(scope, json!({ "roles": ["record"], "conds": [{ "field": "favorite", "op": "not" }] }));
    let snap = passed::get(&conn, &keep).unwrap().unwrap();
    assert_eq!(snap.0["steps"][0]["scope"]["conds"], json!([{ "field": "favorite", "op": "not" }]));
    assert!(snap.0["steps"][0]["scope"].get("cond").is_none());
    assert_eq!(passed::status(&conn, &keep).unwrap(), (true, Some("2026-11-11T00:00:00.000Z".to_string())), "통과 유지 · 시각 그대로");
    assert!(!passed::status(&conn, &edited).unwrap().0, "검사 필요는 검사 필요로");
    let r = roles::load_effective(&conn, &ws, true).unwrap().into_iter().find(|r| r.id == st).unwrap();
    assert_eq!(r.conds, vec![super::cond::Cond::Favorite(false)], "엔진은 옮긴 조건으로 돈다");
    let after = check(&conn, &keep);
    assert!(after.ok, "{:?}", after.issues);
}

/// 수정(코디네이터 2026-11-12) — 최근 사람 편집 규칙은 폴더 훑기에만: 도착 액션 뒤에 이어지는 단계(prev)는 갓 들어온 노트를 처리하고, 반복 액션의 폴더 훑기는 건너뛴다.
#[test]
fn y1_recent_human_rule_only_on_folder_scans() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let record = role(&conn, &ws, "record");
    // 도착 액션 → 뒤 단계(prev).
    let gid = action(&conn, &ws, "새 노트 오면", "arrive", arrive_now());
    let head = tagger(&conn, &ws, &gid, "머리", "folder");
    let next = tagger(&conn, &ws, &gid, "뒤", "prev");
    assert!(check(&conn, &gid).ok);
    let n = note(&mut conn, &record, "갓 들어옴", "본문");
    let db = Mutex::new(conn);
    let f = all_match();
    let (creds, clock) = (local(), stamp);
    let beat = || {};
    let env = Env { db: &db, transport: &f, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
    let out = rt().block_on(roles::run_batch_with(&env, &ws, &next, None, "after", Some(vec![n.clone()]))).unwrap();
    assert_eq!((out.status.as_str(), f.calls()), ("ok", 1), "{out:?}");
    assert_eq!(titles(&f, 0), ["갓 들어옴"], "앞 단계 결과로 온 새 노트는 처리");
    let _ = head;
    // 반복 액션의 폴더 훑기 — 어제 사람이 고친 노트는 건너뛴다.
    let (rid, yid) = {
        let mut c = db.lock();
        let y = note(&mut c, &record, "어제 고침", "본문");
        let yesterday = (chrono::Utc::now() - chrono::Duration::days(1)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        c.execute("UPDATE notes SET updated_at=?2 WHERE id=?1", rusqlite::params![y, yesterday]).unwrap();
        c.execute("UPDATE sections SET updated_at=?2 WHERE note_id=?1", rusqlite::params![y, yesterday]).unwrap();
        aged_note(&mut c, &record, "오래됨");
        let g = action(&c, &ws, "매일", "repeat", json!({ "rrule": "FREQ=DAILY", "start": "2026-01-01", "time": "09:00" }));
        let st = tagger(&c, &ws, &g, "훑기", "folder");
        roles::clear_baseline(&c, &st).unwrap();
        assert!(check(&c, &g).ok);
        (st, y)
    };
    let f = all_match();
    env_run(&db, &ws, &f, &rid, None);
    let t = titles(&f, 0);
    assert!(t.contains(&"오래됨".to_string()) && !t.contains(&"어제 고침".to_string()), "{t:?}");
    let _ = yid;
}

// ── W5(PLAN-2026-12-14-brain-reuse) — 처음 시작의 순서 ─────────────────────────────────────────────────

/// 처음 시작([시작] = `proposal::apply` start)은 노트를 바꾸는 그룹을 '직접'으로 둔다 — 받은편지함에 정착한 노트가 쌓여 있어도
/// 변경 미리보기·자동 정돈 동의 전엔 도착·예약 실행이 하나도 돌지 않는다. 미리보기는 그대로 열 수 있다(`runnable_head`).
/// 동의 = 정돈 그룹에 '언제'를 다시 주고 검사 → 그 다음 슬롯부터 돈다. 보고서는 고른 대로 예약된다(노트를 바꾸지 않는다).
#[test]
fn w5_first_start_runs_nothing_before_preview_and_auto_consent() {
    use crate::automation::proposal::{apply, ProposedRole};
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    crate::db::migrations::run(&mut conn).unwrap();
    let ws = crate::repo::workspaces::create(&mut conn, "처음 노트북").unwrap().id;
    crate::repo::settings::set(&mut conn, &[("brain_enabled".to_string(), json!(true))].into_iter().collect()).unwrap();
    let inbox_move = ProposedRole {
        kind: "move".into(),
        name: "회의록은 기록으로".into(),
        condition: "회의록".into(),
        trigger_kind: "arrive".into(),
        scope: json!({ "roles": ["source"] }),
        result: json!({ "where": "note_itself", "move_to": { "roles": ["record"] } }),
        ..Default::default()
    };
    let builtin = |k: &str| ProposedRole { builtin: Some(k.into()), ..Default::default() };
    apply(&mut conn, &ws, &[builtin("tidy"), builtin("report"), inbox_move], true).unwrap();
    let src = role(&conn, &ws, "source");
    for i in 0..3 {
        aged_note(&mut conn, &src, &format!("회의록 {i}"));
    }
    let tidy_g = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
    let report_g = groups::kind_group(&conn, &ws, "report").unwrap().unwrap();
    let eff = passed::effective(&conn, &ws).unwrap();
    let all = groups::list(&conn, &ws).unwrap();
    assert_eq!(eff.len(), all.len(), "모든 그룹이 통과(검사 필요로 멈추지 않는다)");
    for g in &eff {
        let want = if g.id == report_g { "repeat" } else { "manual" };
        assert_eq!((g.trigger_kind.as_str(), g.enabled), (want, true), "{}", g.name);
    }
    passed::runnable_head(&conn, &tidy_g).expect("미리보기·직접 실행은 열려 있다");
    let db = Mutex::new(conn);
    let fake = all_match();
    let steps: Vec<String> = q_ids(&db, &ws);
    let total = |db: &Mutex<Connection>| steps.iter().map(|s| run_count(db, s)).sum::<i64>();
    assert!(tick(&db, &ws, &fake, now0()).is_empty(), "첫 틱 — 쌓인 정착 노트가 있어도 아무것도 안 돈다");
    tick(&db, &ws, &fake, dt("2026-11-12 10:01"));
    let report_step = runs::state_of(&db.lock(), &ws, "report").unwrap().unwrap().id;
    let done = tick(&db, &ws, &fake, dt("2026-11-13 03:05"));
    assert_eq!(done.keys().collect::<Vec<_>>(), vec![&report_g], "다음 날 03:00 — 보고서만(고른 예약)");
    assert_eq!(total(&db) - run_count(&db, &report_step), 0, "노트를 바꾸는 실행 0");
    // 동의 — 정돈 그룹에 '언제'를 주고 검사(화면의 [앞으로 자동 정돈 켜기] 와 같은 두 호출).
    {
        let conn = db.lock();
        crate::automation::card_save::save_frame(&conn, &crate::automation::card_save::FrameIn { group_id: tidy_g.clone(), when: Some(crate::automation::card_save::FrameWhen { trigger_kind: "repeat".into(), trigger: json!({ "rrule": "FREQ=DAILY", "time": "03:00", "start": "2026-11-01" }) }), ..Default::default() }, &stamp()).unwrap();
        assert!(check(&conn, &tidy_g).ok);
    }
    tick(&db, &ws, &fake, dt("2026-11-13 10:00")); // 첫 판정 = 워터마크만
    // 모델 응답은 상관없다(끊긴 전송) — 정돈 실행이 예약으로 생겼는지만 본다.
    tick(&db, &ws, &broken(), dt("2026-11-14 03:05"));
    let tidy_step = runs::state_of(&db.lock(), &ws, "tidy").unwrap().unwrap().id;
    assert_eq!(run_count(&db, &tidy_step), 1, "동의 뒤 다음 슬롯부터 정돈이 돈다");
}

fn q_ids(db: &Mutex<Connection>, ws: &str) -> Vec<String> {
    let conn = db.lock();
    let mut stmt = conn.prepare("SELECT id FROM automations WHERE workspace_id=?1").unwrap();
    let rows = stmt.query_map([ws], |r| r.get(0)).unwrap().collect::<Result<Vec<String>, _>>().unwrap();
    rows
}

/// W5 — 처음 시작의 '직접' 세우기는 이번 시작이 만들거나 바꾼 그룹만이다. 손대지 않은 기존 그룹(역할 목록 밖 사용자 위키·이미 켠 보고서)의 일정은 그대로.
#[test]
fn w5_first_start_hold_leaves_untouched_groups_alone() {
    use crate::automation::proposal::{apply, ProposedRole};
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    crate::db::migrations::run(&mut conn).unwrap();
    let ws = crate::repo::workspaces::create(&mut conn, "기존 노트북").unwrap().id;
    let builtin = |k: &str| ProposedRole { builtin: Some(k.into()), ..Default::default() };
    apply(&mut conn, &ws, &[builtin("tidy"), builtin("report")], true).unwrap();
    let repeat = json!({ "rrule": "FREQ=WEEKLY;BYDAY=MO", "time": "07:00", "start": "2026-11-01" });
    let wiki_step = def::save(&conn, &def::SaveInput { workspace_id: ws.clone(), kind: "wiki".into(), name: "월요 위키".into(), trigger_kind: "repeat".into(), trigger: repeat.clone(), scope: json!({}), result: json!({ "where": "new_note", "into": { "roles": ["wiki"] } }), config: json!({}), grade_overrides: json!({}), ..Default::default() }, &stamp()).unwrap();
    let wiki_g: String = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [&wiki_step], |r| r.get(0)).unwrap();
    let tidy_g = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
    let report_g = groups::kind_group(&conn, &ws, "report").unwrap().unwrap();
    let trig = |c: &Connection, g: &str| groups::list(c, &ws).unwrap().into_iter().find(|x| x.id == g).map(|x| (x.trigger_kind, x.trigger)).unwrap();
    let wiki_before = trig(&conn, &wiki_g);
    let report_before = trig(&conn, &report_g);
    assert_eq!(wiki_before.0, "repeat");
    assert_eq!(trig(&conn, &tidy_g).0, "manual");
    // 다시 처음 시작 — 받은편지함 옮기기가 정돈 그룹에 실린다(바뀐 그룹), 위키·보고서는 손대지 않는다.
    let inbox_move = ProposedRole { kind: "move".into(), name: "회의록".into(), condition: "회의록".into(), trigger_kind: "arrive".into(), scope: json!({ "roles": ["source"] }), result: json!({ "where": "note_itself", "move_to": { "roles": ["record"] } }), ..Default::default() };
    apply(&mut conn, &ws, &[builtin("tidy"), builtin("report"), inbox_move], true).unwrap();
    assert_eq!(trig(&conn, &wiki_g), wiki_before, "역할 목록 밖 기존 그룹의 일정은 그대로");
    assert_eq!(trig(&conn, &report_g), report_before, "손대지 않은 보고서 일정은 그대로");
    let move_g: String = conn.query_row("SELECT group_id FROM automations WHERE workspace_id=?1 AND kind='move'", [&ws], |r| r.get(0)).unwrap();
    assert_eq!(trig(&conn, &move_g).0, "manual", "이번 시작이 만들거나 바꾼 노트 바꾸는 그룹은 '직접'");
}
