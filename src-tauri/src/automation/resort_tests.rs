// 기존 노트 다시 나누기(W6) — 묶음 폴더 노트를 새 구조로 옮기고, 하루 상한에 닿으면 남은 수를 남기고, [이어서]는 본 노트를 건너뛰고, [중지]는 카드를 멈추지 않는다.
use super::*;
use crate::automation::methods::{apply, fit_guide_folder};
use crate::automation::run::tests::{is_classify, later, local, note, q, reply, rt, Fake, NoGeo};
use crate::automation::run::{run_step, Env, RunRequest};
use std::collections::BTreeMap;

fn go(db: &Mutex<Connection>, ws: &str, step: &str, fake: &Fake, req: &RunRequest) -> crate::automation::run::RunOutcome {
    let clock = later;
    let beat = || {};
    let c = local();
    let env = Env { db, transport: fake, geo: &NoGeo, creds: &c, clock: &clock, beat: &beat };
    rt().block_on(run_step(&env, ws, step, req)).unwrap()
}

fn cap(conn: &mut Connection, n: i64) {
    let mut e = BTreeMap::new();
    e.insert("brain_daily_call_cap".to_string(), serde_json::json!(n));
    crate::repo::settings::set(conn, &e).unwrap();
}

fn req(since: &str, run_id: Option<String>) -> RunRequest {
    RunRequest { run_id, trigger: "manual".into(), dry_run: false, limit: None, resort: Some(since.into()) }
}

#[test]
fn resort_moves_bundle_notes_stops_at_the_cap_resumes_and_stops_without_pausing() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    fit_guide_folder(&mut conn, &ws).unwrap();
    apply(&mut conn, &ws, "para", &std::collections::HashMap::new(), true).unwrap();
    let st = methods::state(&conn, &ws).unwrap();
    let (p1, p2, p4) = (st.folders["p1"].clone(), st.folders["p2"].clone(), st.folders["p4"].clone());
    let inbox = crate::repo::automation::brain::folder_with_role(&conn, &ws, "source").unwrap().unwrap();
    let old: Vec<String> = (0..3).map(|i| note(&mut conn, &p1, &format!("운동 {i}"), &format!("주 3회 달리기 {i}"))).collect();
    let empty = note(&mut conn, &p1, "빈 노트", "");
    conn.execute("UPDATE notes SET created_at='2020-01-01T00:00:00Z' WHERE id=?1", [&empty]).unwrap();
    let archived = note(&mut conn, &p4, "끝난 일", "보관된 프로젝트");
    let waiting = note(&mut conn, &inbox, "받은 것", "받은편지함 노트");
    cap(&mut conn, 2);
    let step = classify_step(&conn, &ws).unwrap();
    assert_ne!(Some(step.clone()), runs::state_of(&conn, &ws, "tidy").unwrap().map(|s| s.id), "꺼진 기본 분류 카드가 아니라 PARA 의 카드");
    let since = crate::util::now_iso();
    assert_eq!(left(&conn, &ws, &step, &since).unwrap(), 4, "묶음 폴더(p1 노트 넷) — 보관·받은편지함 노트는 빠진다");
    let db = Mutex::new(conn);
    let fake = Fake::new(|s, _| Ok(if is_classify(s) { reply(s, "2 영역", None) } else { "{}".into() }));

    // 하루 상한 2 — 둘을 옮기고 멈춘다(실패가 아니다). 빈 노트는 "봤다"로 찍혀 남은 수에서 빠진다.
    let out = go(&db, &ws, &step, &fake, &req(&since, None));
    assert_eq!((out.status.as_str(), fake.calls(), out.counters.applied_count), ("ok", 2, 2), "{out:?}");
    let rep = runs::get_run(&db.lock(), &out.run_id).unwrap().report.unwrap();
    assert_eq!((rep["resort"]["left"].as_i64(), rep["resort"]["cap"].as_bool()), (Some(1), Some(true)), "{rep}");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND deleted_at IS NULL", [&empty]), 1, "빈 노트를 휴지통에 넣지 않는다");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM automation_topic_hints", []), 0, "주제 힌트를 남기지 않는다");
    let done = status(&db.lock(), &ws).unwrap().last.unwrap();
    assert_eq!((done.left, done.cap_reached, done.stopped, done.moved), (1, true, false, 2));

    // [이어서] — 같은 since: 본 노트는 건너뛰고 남은 하나만.
    cap(&mut db.lock(), 100);
    let out = go(&db, &ws, &step, &fake, &req(&since, None));
    assert_eq!((out.status.as_str(), fake.calls()), ("ok", 3), "{out:?}");
    assert_eq!(runs::get_run(&db.lock(), &out.run_id).unwrap().report.unwrap()["resort"]["left"], 0);
    for id in &old {
        assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND folder_id=?2", rusqlite::params![id, p2]), 1, "p1 → 2 영역");
    }
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND folder_id=?2", rusqlite::params![archived, p4]), 1, "보관은 그대로");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM notes WHERE id=?1 AND folder_id=?2", rusqlite::params![waiting, inbox]), 1, "받은편지함은 평소 정돈 몫");

    // [중지] — 모델을 부르지 않고 멈춤으로 닫는다. 연달아 멈춰도 카드는 멈춤(paused)이 되지 않는다.
    for _ in 0..4 {
        let since = crate::util::now_iso();
        let run_id = runs::create_run(&db.lock(), &step, "manual", false, &since).unwrap();
        live().lock().insert(ws.clone(), Live { run_id: run_id.clone(), done: 0, total: 0 });
        assert!(stop(&ws));
        let before = fake.calls();
        let out = go(&db, &ws, &step, &fake, &req(&since, Some(run_id.clone())));
        finish(&ws, &run_id);
        assert_eq!((out.status.as_str(), fake.calls()), ("ok", before), "{out:?}");
        assert_eq!(runs::get_run(&db.lock(), &run_id).unwrap().report.unwrap()["resort"]["stopped"], true);
    }
    assert_ne!(runs::state_by_id(&db.lock(), &step).unwrap().unwrap().status, "paused");
    assert!(!running(&ws) && refuse_if_running(&ws).is_ok());

    // 응답을 못 받은 노트 — 남지만 "하루 상한"이 아니다. 세 번 실패하면 확인 필요로 찍혀 [이어서]가 끝없이 부르지 않는다.
    let bad = note(&mut db.lock(), &p1, "깨진 답", "모델이 못 읽는 노트");
    let broken = Fake::new(|_, _| Ok("not json".into()));
    let since = crate::util::now_iso();
    let lefts: Vec<(i64, bool)> = (0..4)
        .map(|_| {
            let out = go(&db, &ws, &step, &broken, &req(&since, None));
            let r = runs::get_run(&db.lock(), &out.run_id).unwrap().report.unwrap();
            (r["resort"]["left"].as_i64().unwrap(), r["resort"]["cap"].as_bool().unwrap())
        })
        .collect();
    assert_eq!(lefts.first(), Some(&(1, false)), "{lefts:?}");
    assert_eq!(lefts.last(), Some(&(0, false)), "세 번 실패 → dismissed 로 봤다: {lefts:?}");
    assert_eq!(q(&db, "SELECT COUNT(*) FROM automation_ledger WHERE note_id=?1 AND status='dismissed'", [&bad]), 1);
}

/// 규모 측정(손으로 돌림) — 묶음 노트 3000개를 한 실행으로(묶음 100번). `collect_resort` 가 묶음마다 남은 머리 칸을 다시 훑는 천장(ponytail)을 잰다.
///   cargo test --release --lib automation::resort::tests::resort_scale -- --ignored --nocapture
#[test]
#[ignore]
fn resort_scale() {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    fit_guide_folder(&mut conn, &ws).unwrap();
    apply(&mut conn, &ws, "para", &std::collections::HashMap::new(), true).unwrap();
    let p1 = methods::state(&conn, &ws).unwrap().folders["p1"].clone();
    for i in 0..3000 {
        note(&mut conn, &p1, &format!("n{i}"), &format!("본문 {i}"));
    }
    cap(&mut conn, 10_000);
    let step = classify_step(&conn, &ws).unwrap();
    let since = crate::util::now_iso();
    let db = Mutex::new(conn);
    let fake = Fake::new(|s, _| Ok(if is_classify(s) { reply(s, "2 영역", None) } else { "{}".into() }));
    let t = std::time::Instant::now();
    let out = go(&db, &ws, &step, &fake, &req(&since, None));
    println!("resort 3000 notes: {:?} · calls {} · moved {}", t.elapsed(), fake.calls(), out.counters.applied_count);
    assert_eq!(out.counters.applied_count, 3000);
}
