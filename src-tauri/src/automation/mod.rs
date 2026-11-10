// automation — 세컨드 브레인 엔진 워커(PLAN-2026-10-28-second-brain-M1 §2 W4). 주기 판정만 한다(도착·검토함·천천히 모드 없음).
//   due.rs  — 예약 슬롯 판정(순수, 놓친 슬롯 따라잡기 1회)
//   run.rs  — 정돈 한 번: 원천 노트 수집 → 분류 모델 → 이동·메타(plan_apply) → 위키 → 원장·실행 기록
//   wiki.rs — 주제 노트(요약 + 기록) 갱신과 코드가 쓰는 목차 노트
//   report.rs — 정돈 보고서(코드만, 모델 호출 없음): 기록 폴더 노트 + 챗 배달 한 줄
//   answer.rs — 질문 답변 역할(W5, 예전 프리셋 예약): AI 프리셋을 참조해 챗 엔진 한 턴 → 결과 노트 + 배달 카드. 브레인 켜짐과 무관(행별 켜짐만)
// 실행은 **언제나 워커 스레드 하나**(R13). "지금 정돈"은 요청을 큐에 넣고 워커를 깨운 뒤 바로 돌아온다 — 깨우기는 `try_send` 만
// (F10: 수집 스레드가 `state.db` 잠금을 쥔 채 깨울 수 있어 블로킹하면 교착한다).
pub mod answer;
pub mod candidates;
pub mod classify_input;
pub mod due;
pub mod isolate;
pub mod lint;
pub mod merge;
pub mod meta_guard;
pub mod policy;
pub mod registry;
pub mod report;
pub mod roles;
#[cfg(test)]
mod role_eval;
#[cfg(test)]
mod pipeline_tests;
pub mod run;
pub mod wiki;

use crate::repo::ai::{self, gate, RealTextTransport};
use crate::repo::automation::runs;
use crate::repo::settings;
use chrono::Local;
use parking_lot::Mutex;
use rusqlite::Connection;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::OnceLock;
use std::time::Duration;

const TICK: Duration = Duration::from_secs(60);

/// "지금 정돈" 요청 — 실행 기록(`run_id`)은 요청 시점에 만들어 둔다(화면이 바로 열 수 있게).
#[derive(Debug, Clone)]
pub struct RunRequest {
    pub workspace_id: String,
    pub run_id: String,
    pub dry_run: bool,
    /// 노트 수 상한(L5 "지금 10개") — run::RunRequest.limit 로 넘긴다.
    pub limit: Option<usize>,
    /// 따로 도는 사용자 역할의 [지금 실행](W4) — Some 이면 정돈이 아니라 그 역할 한 번(`roles::run_batch`). 정돈에 실리는 역할은 정돈 요청(None)으로 온다.
    pub automation_id: Option<String>,
}

fn queue() -> &'static Mutex<VecDeque<RunRequest>> {
    static Q: OnceLock<Mutex<VecDeque<RunRequest>>> = OnceLock::new();
    Q.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn wake_tx() -> &'static (SyncSender<()>, Mutex<Option<Receiver<()>>>) {
    static W: OnceLock<(SyncSender<()>, Mutex<Option<Receiver<()>>>)> = OnceLock::new();
    W.get_or_init(|| {
        let (tx, rx) = sync_channel(1);
        (tx, Mutex::new(Some(rx)))
    })
}

/// 요청을 큐에 넣는다(R13). 워커가 다음에 깨어나 처리한다 — `wake()` 와 짝.
pub fn enqueue(req: RunRequest) {
    queue().lock().push_back(req);
}

/// 워커를 깨운다. **`try_send` 만** — 이미 깨우기가 쌓여 있으면(Full) 그걸로 충분하고, 워커가 없으면(Disconnected) 무시한다.
pub fn wake() {
    match wake_tx().0.try_send(()) {
        Ok(()) | Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {}
    }
}

pub(crate) fn drain_queue() -> Vec<RunRequest> {
    queue().lock().drain(..).collect()
}

/// 앱 부팅 시 1회 — 스레드를 띄우고 즉시 반환한다(`collect::start` 와 같은 틀: 자체 연결 · tokio current-thread · catch_unwind).
pub fn start(data_dir: PathBuf) {
    std::thread::spawn(move || {
        let conn = match crate::db::open(&crate::db::db_path(&data_dir)) {
            Ok(c) => c,
            Err(e) => {
                crate::diag::worker_stopped("automation", &format!("failed to open background connection: {e}"));
                return;
            }
        };
        let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(rt) => rt,
            Err(e) => {
                crate::diag::worker_stopped("automation", &format!("failed to build tokio runtime: {e}"));
                return;
            }
        };
        let db = Mutex::new(conn);
        if let Ok(n) = runs::close_stale_runs(&db.lock(), &crate::util::now_iso()) {
            if n > 0 {
                crate::diag::warn("automation", "stale_runs_closed", format!("{n} run(s) left running by a previous session were closed"));
            }
        }
        let rx = wake_tx().1.lock().take();
        loop {
            crate::diag::heartbeat("automation");
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| cycle(&db, &rt)));
            match outcome {
                Ok(Ok(())) => {}
                Ok(Err(e)) => crate::diag::error("automation", "cycle_failed", format!("{e}")),
                Err(_) => crate::diag::error("automation", "cycle_panicked", "cycle discarded, worker continues"),
            }
            match &rx {
                // 깨우기를 기다리되 틱 간격이 상한이다.
                Some(rx) => {
                    let _ = rx.recv_timeout(TICK);
                }
                None => std::thread::sleep(TICK),
            }
        }
    });
}

/// 모델 자격 + 그 노트북의 게이트 — 워커는 활성 노트북이 아닌 노트북도 돌리므로 노트북 단위로 읽는다(F2).
fn creds_for(conn: &Connection, ws: &str) -> crate::error::AppResult<ai::plan::folder::Creds> {
    let c = ai::read_ai_creds_from(&settings::get_all(conn)?);
    let (provider, endpoint) = ai::resolve_provider_and_endpoint(&c.provider.to_lowercase(), c.endpoint)?;
    if gate::policy_level_for(conn, ws)? < gate::AiPolicyLevel::Organize {
        return Err(crate::error::AppError::Validation("AI policy level must be 'organize' for this notebook".to_string()));
    }
    Ok(ai::plan::folder::Creds { provider, endpoint, api_key: c.api_key, model: c.model, ai_enabled: gate::ai_enabled_for(conn, ws)? })
}

/// 모델 설정 지문 — 공급자·엔드포인트·모델·키(해시)·그 노트북의 ai_enabled. 바뀌면 멈춘 자동화를 다시 켠다(R8: AI 설정 변경 시 자동 재개).
fn creds_fingerprint(conn: &Connection, ws: &str) -> String {
    use sha2::{Digest, Sha256};
    let c = ai::read_ai_creds(conn);
    let key = c.api_key.as_deref().map(|k| format!("{:x}", Sha256::digest(k.as_bytes()))).unwrap_or_default();
    format!("{}|{}|{}|{}|{}", c.provider, c.endpoint.unwrap_or_default(), c.model.unwrap_or_default(), key, gate::ai_enabled_for(conn, ws).unwrap_or(false))
}

/// 설정이 **바뀐 것을 본 순간** 멈춤·재시도 대기를 푼다. 처음 보는 노트북은 지문만 기록한다(재시작이 정지를 푸는 일은 없다).
/// 반환: 이번에 풀었는가.
pub(crate) fn resume_if_creds_changed(conn: &Connection, ws: &str, seen: &mut std::collections::HashMap<String, String>) -> bool {
    let now = creds_fingerprint(conn, ws);
    let changed = seen.get(ws).is_some_and(|prev| *prev != now);
    seen.insert(ws.to_string(), now);
    if !changed {
        return false;
    }
    match runs::state_of(conn, ws, "tidy") {
        Ok(Some(st)) if st.status != "ok" => runs::resume(conn, &st.id).is_ok(),
        _ => false,
    }
}

/// 보관 기한 정리 — 되돌리기 저널 90일·격리 캐시 90일·개선 로그 180일/5만 행·실행 기록 상세 1년(L1 ⓗ). 켜져 있든 아니든 돈다. 기한이 일 단위라 **하루 한 번**
/// (UTC 날짜가 바뀐 첫 주기)만 — 예전엔 60초 주기마다 저널·캐시를 통째로 훑었다. 실패는 진단에 남긴다(함정 11).
fn housekeeping(conn: &Connection, now: &str) {
    static LAST_DAY: OnceLock<Mutex<String>> = OnceLock::new();
    let day = now.get(..10).unwrap_or(now).to_string();
    {
        let mut last = LAST_DAY.get_or_init(Default::default).lock();
        if *last == day {
            return;
        }
        *last = day;
    }
    let steps: [(&str, fn(&Connection, &str) -> crate::error::AppResult<usize>); 4] = [
        ("journal", crate::repo::automation::journal::expire),
        ("isolation", isolate::expire),
        ("events", crate::repo::automation::journal::expire_events),
        ("run_details", runs::expire_details),
    ];
    for (what, f) in steps {
        if let Err(e) = f(conn, now) {
            crate::diag::warn("automation", "expire_failed", format!("{what}: {}", e.code()));
        }
    }
}

/// 이 행을 지금 돌려도 되나(0-B4, PLAN-2026-11-10-brain-roles W1) — 켜고 끄는 장치는 둘뿐이다:
/// ① 행별 `automation_state.enabled`(유일한 저장 스위치 — 노트북 브레인 켜기/끄기는 그 노트북 brain 행들의 이 칸을 한꺼번에 쓴다) ·
/// ② 기기 설정 `brain_enabled` = **브레인 일시정지**(꺼져 있으면 `surface='brain'` 행만 멈춘다; `collect` 행은 무관).
pub fn should_run(surface: &str, row_enabled: bool, brain_paused: bool) -> bool {
    row_enabled && !(surface == "brain" && brain_paused)
}

/// 한 번의 워커 주기: ① 큐의 수동 요청 ② 켜진 노트북의 예약 판정.
fn cycle(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime) -> crate::error::AppResult<()> {
    housekeeping(&db.lock(), &crate::util::now_iso());
    // 질문 답변 역할의 반복 — 챗 기능이라 브레인 켜짐·일시정지와 무관하므로 아래 brain_paused 판정보다 앞.
    answer_tick(db, rt, Local::now().naive_local());
    // 브레인 일시정지(기기 설정 `brain_enabled` 꺼짐) — brain 소속 행만 멈춘다(`should_run`).
    let brain_paused = !settings::get_all(&db.lock())?.get("brain_enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    // 이번 주기에 돈 정돈(노트북) — 정돈에 실린 역할이 돈 것으로 보고 `after` 역할을 잇는다(W4).
    let mut tidied: std::collections::HashSet<String> = std::collections::HashSet::new();
    for req in drain_queue() {
        let result = match &req.automation_id {
            Some(aid) => run_role(db, rt, &req.workspace_id, aid, Some(&req.run_id), "manual", brain_paused).map(|_| false),
            None => run_one(db, rt, &req.workspace_id, Some(&req), brain_paused, "manual"),
        };
        match result {
            Ok(true) => {
                tidied.insert(req.workspace_id.clone());
            }
            Ok(false) => {}
            Err(e) => crate::diag::error("automation", "manual_run_failed", format!("{e}")),
        }
    }
    if brain_paused {
        // 아래는 전부 brain 소속(정돈·보고서·사용자 역할) 판정이라 행마다 볼 것 없이 여기서 끝낸다. 수집(들여오기 역할, W6)은 이 워커로 오지 않는다 —
        // 자기 스레드(collect::run_cycle)가 돌고 `repo::collect::find_due` 가 `should_run("collect", …)` 을 본다(정돈 block_on 이 수집을 막지 않게).
        return Ok(());
    }
    let now_local = Local::now().naive_local();
    let (tidy_period, at_min, report) = {
        let conn = db.lock();
        let s = settings::get_all(&conn)?;
        let period = s.get("brain_tidy_period").and_then(|v| v.as_str()).and_then(due::Period::parse).unwrap_or(due::Period::Daily);
        let at = s.get("brain_tidy_at").and_then(|v| v.as_str()).and_then(crate::repo::schedule::parse_hhmm_min).unwrap_or(180);
        let rp = s.get("brain_report_period").and_then(|v| v.as_str()).and_then(due::Period::parse).unwrap_or(due::Period::Daily);
        let rd = s.get("brain_report_day").and_then(|v| v.as_i64()).unwrap_or(0).clamp(0, 6) as u32;
        (period, at, (rp, rd))
    };
    let workspaces = runs::enabled_workspaces(&db.lock(), "brain")?;
    let mut due_tidy = vec![];
    for ws in &workspaces {
        crate::diag::heartbeat("automation");
        {
            static SEEN: OnceLock<Mutex<std::collections::HashMap<String, String>>> = OnceLock::new();
            let mut seen = SEEN.get_or_init(Default::default).lock();
            if resume_if_creds_changed(&db.lock(), ws, &mut seen) {
                crate::diag::warn("automation", "resumed_after_settings_change", "AI settings changed — the paused automation was resumed");
            }
        }
        if let Some(d) = tidy_due(db, ws, tidy_period, at_min, now_local) {
            due_tidy.push(d);
        }
    }
    // 같은 주기에 돌 노트북들은 묶음 단위로 번갈아 — 기기 합계 상한을 첫 노트북이 다 먹지 않게(L1 ⓓ).
    tidied.extend(run_scheduled_tidies(db, rt, due_tidy));
    for ws in &workspaces {
        schedule_report(db, ws, report, at_min, now_local);
    }
    for ws in &workspaces {
        roles_tick(db, rt, ws, tidied.contains(ws), now_local);
    }
    Ok(())
}

/// 사용자 역할의 예약 판정(W4) — 정돈에 실리지 않는(자료·기록 범위) 켜진 역할만. 언제 = 들어오면(정착한 후보가 있으면) · 반복(rrule + 시각,
/// 예약 실행과 같은 슬롯 계산 + 워터마크, 보고서처럼 실행 **전에** 전진) · 다른 역할 뒤(같은 주기에 그 역할이 돌았으면 — 정돈에 실린 역할은 정돈이 돌면 돈 것).
/// `after` 는 두 번째 판에서 본다(앞 판이 돈 역할 뒤로 한 단계만, GRILL Q10 ③). 수동은 큐로만 온다.
fn roles_tick(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, ws: &str, tidied: bool, now_local: chrono::NaiveDateTime) {
    // 노트북 브레인 꺼짐(기본 정돈 행 꺼짐·없음) = 사용자 역할도 멈춤 — 스위치가 사용자 역할의 켜짐을 쓰지 않으므로 여기서 건너뛴다(W4 후속).
    let on = roles::notebook_on(&db.lock(), ws);
    if !on.unwrap_or(false) {
        return;
    }
    let roles = match roles::load(&db.lock(), ws, true) {
        Ok(r) => r,
        Err(e) => {
            crate::diag::warn("automation", "roles_load_failed", e.code().to_string());
            return;
        }
    };
    let mut ran: std::collections::HashSet<String> = if tidied { roles.iter().filter(|r| r.rides_tidy).map(|r| r.id.clone()).collect() } else { Default::default() };
    for second in [false, true] {
        for r in roles.iter().filter(|r| !r.rides_tidy && (r.trigger_kind == "after") == second) {
            let due = match r.trigger_kind.as_str() {
                "arrive" => roles::has_candidates(&db.lock(), ws, r).unwrap_or(false),
                "repeat" => repeat_due(db, &r.id, &r.trigger, now_local),
                "after" => r.trigger.get("after_id").and_then(|v| v.as_str()).is_some_and(|a| ran.contains(a)),
                _ => false,
            };
            if !due {
                continue;
            }
            let trigger = if r.trigger_kind == "repeat" { "schedule" } else { r.trigger_kind.as_str() };
            match run_role(db, rt, ws, &r.id, None, trigger, false) {
                Ok(true) => {
                    ran.insert(r.id.clone());
                }
                Ok(false) => {}
                Err(e) => {
                    if note_schedule_error(&format!("{ws}:{}", r.id), Some(e.code())) {
                        crate::diag::warn("automation", "role_run_failed", format!("role {}: {}", r.id, e.code()));
                    }
                }
            }
        }
    }
}

/// 반복 역할(메타·질문 답변 공통)이 돌 차례인가 — 슬롯은 `due::rrule_latest_slot`, 판정은 `due::decide`. 첫 판정은 워터마크만 잡는다(새 반복은 소급하지 않는다).
/// 돌 차례면 워터마크를 먼저 전진한다(실패한 슬롯을 틱마다 다시 돌리지 않는다 — 보고서와 같다). 반복 스케줄러는 이 하나뿐이다.
fn repeat_due(db: &Mutex<Connection>, role_id: &str, trigger: &serde_json::Map<String, serde_json::Value>, now_local: chrono::NaiveDateTime) -> bool {
    let s = |k: &str| trigger.get(k).and_then(|v| v.as_str()).unwrap_or_default().to_string();
    let start = Some(s("start")).filter(|x| !x.is_empty()).unwrap_or_else(|| now_local.date().format("%Y-%m-%d").to_string());
    let Some(slot) = due::rrule_latest_slot(&s("rrule"), &s("time"), &start, now_local) else { return false };
    let conn = db.lock();
    let watermark: Option<String> = conn.query_row("SELECT schedule_watermark FROM automation_state WHERE automation_id=?1", [role_id], |row| row.get(0)).unwrap_or(None);
    match due::decide(slot, watermark.as_deref()) {
        due::Decision::Idle => false,
        due::Decision::InitWatermark(s) => {
            advance_watermark(&conn, role_id, &s.format(due::SLOT_FMT).to_string());
            false
        }
        due::Decision::Run(s) => {
            advance_watermark(&conn, role_id, &s.format(due::SLOT_FMT).to_string());
            true
        }
    }
}

/// 질문 답변 역할의 반복 판정(W5) — **활성 노트북**의 켜진 답변 역할만(챗 엔진이 활성 노트북으로 돈다, `answer` 머리 주석). 다른 노트북의 역할은 워터마크를 건드리지 않아
/// 그 노트북이 활성이 됐을 때 밀린 슬롯이 한 번 돈다. 수동([지금 실행])은 큐로 와서 `run_role` 이 같은 러너로 보낸다.
fn answer_tick(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, now_local: chrono::NaiveDateTime) {
    use tauri::Manager;
    // AppState 가 아직 없으면(부팅 직후 첫 주기) 다음 틱에.
    let Some(state) = crate::events::app_handle().and_then(|a| a.try_state::<crate::commands::AppState>()) else { return };
    let roles = {
        let conn = state.db.lock();
        crate::repo::pet::active_workspace(&conn).and_then(|ws| answer::enabled_roles(&conn, &ws))
    };
    let roles = match roles {
        Ok(r) => r,
        Err(e) => {
            crate::diag::warn("scheduled_run", "answer_load_failed", e.code().to_string());
            return;
        }
    };
    for (id, trigger_kind, trigger) in roles {
        if trigger_kind != "repeat" || !repeat_due(db, &id, &trigger, now_local) {
            continue;
        }
        if let Err(e) = run_answer(&state, rt, &id, None, "schedule") {
            if note_schedule_error(&format!("answer:{id}"), Some(e.code())) {
                crate::diag::warn("scheduled_run", "answer_failed", format!("role {id}: {}", e.code()));
            }
        }
    }
}

/// 답변 역할 한 번(반복·수동 공통) — `answer::run_role`(기록·자리 잡기·챗 한 턴·결과 노트 + 카드). 반환: 성공 여부. 실행은 **본 창이 쓰는 AppState**(같은 `state.db` 잠금)로 돈다 —
/// 엔진(`pet_chat_turn`)이 AppState 를 받고, 이 워커의 연결(`db`)과는 다른 연결이다.
fn run_answer(state: &crate::commands::AppState, rt: &tokio::runtime::Runtime, role_id: &str, run_id: Option<&str>, trigger: &str) -> crate::error::AppResult<bool> {
    let fallback = crate::commands::ai::fallback_model_setting(state);
    let (text, vision) = (ai::RealTextTransport::new(fallback.clone()), ai::RealVisionTransport::new(fallback));
    let (run_id, out) = rt.block_on(Box::pin(answer::run_role(state, role_id, run_id, trigger, &text, &vision, &crate::repo::web_search::RealWeb)))?;
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "run_id": run_id, "status": out.status, "kind": "role" }));
    Ok(out.status == "ok")
}

/// 따로 도는 사용자 역할 한 번(W4). 반환: 성공 여부(`after` 잇기 판정).
fn run_role(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, ws: &str, automation_id: &str, run_id: Option<&str>, trigger: &str, brain_paused: bool) -> crate::error::AppResult<bool> {
    let now = crate::util::now_iso();
    // 질문 답변 역할(W5)은 자기 러너 — 챗 한 턴이라 브레인 일시정지·노트북 정돈 꺼짐과 무관하다(`answer` 머리 주석). AppState 가 아직 없으면 기록을 실패로 닫는다.
    let is_answer = answer::is_answer(&db.lock(), automation_id);
    if is_answer {
        use tauri::Manager;
        let state = crate::events::app_handle().and_then(|a| a.try_state::<crate::commands::AppState>());
        let Some(state) = state else {
            if let Some(id) = run_id {
                runs::finish_run(&db.lock(), id, "failed", &Default::default(), Some("not_ready"), &serde_json::json!({ "dry_run": false }), None, &now)?;
            }
            return Ok(false);
        };
        return run_answer(&state, rt, automation_id, run_id, trigger);
    }
    let refuse = |code: &str| -> crate::error::AppResult<bool> {
        if let Some(id) = run_id {
            runs::finish_run(&db.lock(), id, "failed", &Default::default(), Some(code), &serde_json::json!({ "dry_run": false }), None, &now)?;
        }
        Ok(false)
    };
    if brain_paused {
        return refuse("brain_disabled");
    }
    // 결과를 먼저 묶는다 — match 대상의 잠금 임시값은 match 끝까지 살아, 갈래 안의 db.lock() 이 교착한다(edition 2021).
    let creds = creds_for(&db.lock(), ws);
    let creds = match creds {
        Ok(c) => c,
        Err(e) => {
            refuse("ai_unavailable")?;
            return Err(e);
        }
    };
    let transport = RealTextTransport::background();
    let clock = || crate::util::now_iso();
    let beat = || crate::diag::heartbeat("automation");
    let env = run::Env { db, transport: &transport, geo: &run::RealGeocoder, creds: &creds, clock: &clock, beat: &beat };
    let ctx = ai::call_log::CallCtx { op: Some("automation".to_string()), caller: Some("brain".to_string()), note_id: None, request_id: None };
    let outcome = rt.block_on(ai::call_log::with_call_ctx(ctx, roles::run_batch(&env, ws, automation_id, run_id, trigger)))?;
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "workspace_id": ws, "run_id": outcome.run_id, "status": outcome.status, "kind": "role" }));
    if outcome.newly_paused {
        crate::diag::warn("automation", "paused", "a role paused after repeated failures — fix the AI settings or run it manually to resume");
    }
    Ok(outcome.status == "ok" || outcome.status == "partial")
}

/// 예약 정돈 판정 — 돌 차례면 (노트북, 자동화 id, 슬롯). 첫 판정은 워터마크만 잡는다.
fn tidy_due(db: &Mutex<Connection>, ws: &str, period: due::Period, at_min: i64, now_local: chrono::NaiveDateTime) -> Option<(String, String, String)> {
    let Ok(Some(st)) = runs::state_of(&db.lock(), ws, "tidy") else { return None };
    if !should_run(&st.surface, st.enabled, false) || st.status == "paused" {
        return None;
    }
    let now_ts = crate::util::now_iso();
    if st.next_try_at.as_deref().and_then(runs::parse_ts).is_some_and(|t| runs::parse_ts(&now_ts).is_some_and(|n| n < t)) {
        return None; // R8: 재시도 간격 안
    }
    let slot = due::latest_slot(period, due::Anchor::Tidy, at_min, now_local);
    match due::decide(slot, st.schedule_watermark.as_deref()) {
        due::Decision::Idle => None,
        due::Decision::InitWatermark(s) => {
            advance_watermark(&db.lock(), &st.id, &s.format(due::SLOT_FMT).to_string());
            None
        }
        due::Decision::Run(s) => Some((ws.to_string(), st.id, s.format(due::SLOT_FMT).to_string())),
    }
}

/// 돌 차례인 노트북들의 예약 정돈 — 라운드로빈 한 번(`run::run_round_robin`). 성공한 노트북만 워터마크를 전진한다. 반환: 성공한 노트북.
fn run_scheduled_tidies(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, due: Vec<(String, String, String)>) -> Vec<String> {
    let mut done = vec![];
    if due.is_empty() {
        return done;
    }
    let mut ready = vec![];
    for (ws, aid, slot) in due {
        match creds_for(&db.lock(), &ws) {
            Ok(c) => ready.push((ws, aid, slot, c)),
            Err(e) => {
                // 자격·정책 문제(creds_for)는 60초마다 되풀이된다 — (노트북, 코드)마다 한 번만 남긴다(함정 11).
                if note_schedule_error(&ws, Some(e.code())) {
                    crate::diag::warn("automation", "scheduled_run_failed", format!("notebook {ws}: {}", e.code()));
                }
            }
        }
    }
    let transport = RealTextTransport::background();
    let clock = || crate::util::now_iso();
    let beat = || crate::diag::heartbeat("automation");
    let envs: Vec<run::Env<'_, RealTextTransport, run::RealGeocoder>> =
        ready.iter().map(|(_, _, _, c)| run::Env { db, transport: &transport, geo: &run::RealGeocoder, creds: c, clock: &clock, beat: &beat }).collect();
    let jobs: Vec<_> = ready.iter().zip(envs.iter()).map(|((ws, ..), env)| (env, ws.clone(), run::RunRequest { run_id: None, trigger: "schedule".into(), dry_run: false, limit: None })).collect();
    let ctx = ai::call_log::CallCtx { op: Some("automation".to_string()), caller: Some("brain".to_string()), note_id: None, request_id: None };
    let results = rt.block_on(ai::call_log::with_call_ctx(ctx, run::run_round_robin(&jobs)));
    for ((ws, aid, slot, _), (_, res)) in ready.iter().zip(results) {
        match res {
            Ok(outcome) => {
                note_schedule_error(ws, None);
                crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "workspace_id": ws, "run_id": outcome.run_id, "status": outcome.status }));
                if outcome.newly_paused {
                    crate::diag::warn("automation", "paused", "automation paused after repeated failures — fix the AI settings or run it manually to resume");
                }
                if outcome.status == "ok" || outcome.status == "partial" {
                    advance_watermark(&db.lock(), aid, slot);
                    done.push(ws.clone());
                }
            }
            Err(e) => {
                if note_schedule_error(ws, Some(e.code())) {
                    crate::diag::warn("automation", "scheduled_run_failed", format!("notebook {ws}: {}", e.code()));
                }
            }
        }
    }
    done
}

/// 예약 실행 실패의 메모리 중복 제거 — 노트북마다 마지막으로 기록한 오류 코드. `Some(code)` 는 처음 보는 (노트북, 코드)면 true(기록할 것),
/// `None`(성공)은 그 노트북 항목을 지워 같은 실패가 다시 나면 다시 남게 한다. ponytail: 프로세스 수명 동안만 — 재시작하면 한 번 더 남는다.
fn note_schedule_error(ws: &str, code: Option<&str>) -> bool {
    static LAST: OnceLock<Mutex<std::collections::HashMap<String, String>>> = OnceLock::new();
    let mut last = LAST.get_or_init(Default::default).lock();
    match code {
        None => {
            last.remove(ws);
            false
        }
        Some(c) => last.insert(ws.to_string(), c.to_string()).as_deref() != Some(c),
    }
}

/// 워터마크 전진 — 실패해도 틱을 막지 않지만 기록은 남긴다(안 남기면 같은 슬롯이 조용히 되풀이된다, 함정 11).
fn advance_watermark(conn: &Connection, automation_id: &str, slot: &str) {
    if let Err(e) = runs::set_watermark(conn, automation_id, slot) {
        crate::diag::warn("automation", "watermark_write_failed", e.code().to_string());
    }
}

/// 보고서 — 정돈 바로 뒤에 같은 주기에서 판정한다(슬롯이 겹치면 "정돈 직후"). 워터마크는 실행 **전에** 전진한다: 실패해도 같은 슬롯을
/// 틱마다 다시 돌리지 않는다(실패는 실행 기록 `failed` + 진단). 놓친 일은 사라지지 않는다 — 다음 창이 직전 `ok` 보고서부터 다시 센다.
fn schedule_report(db: &Mutex<Connection>, ws: &str, (period, day): (due::Period, u32), at_min: i64, now_local: chrono::NaiveDateTime) {
    let mut conn = db.lock();
    let Ok(Some(st)) = runs::state_of(&conn, ws, "report") else { return };
    if !should_run(&st.surface, st.enabled, false) {
        return;
    }
    let slot = due::latest_slot(period, due::Anchor::Weekday(day), at_min, now_local);
    match due::decide(slot, st.schedule_watermark.as_deref()) {
        due::Decision::Idle => {}
        due::Decision::InitWatermark(s) => {
            advance_watermark(&conn, &st.id, &s.format(due::SLOT_FMT).to_string());
        }
        due::Decision::Run(s) => {
            // 이전 보고서가 없을 때의 창 시작 = 이전 워터마크 슬롯(로컬 → UTC).
            let fallback = st
                .schedule_watermark
                .as_deref()
                .and_then(|w| chrono::NaiveDateTime::parse_from_str(w, due::SLOT_FMT).ok())
                .and_then(|w| w.and_local_timezone(Local).earliest())
                .map(|t| t.with_timezone(&chrono::Utc).to_rfc3339())
                .unwrap_or_else(crate::util::now_iso);
            advance_watermark(&conn, &st.id, &s.format(due::SLOT_FMT).to_string());
            match report::run_report(&mut conn, ws, &fallback, now_local.date(), &crate::util::now_iso) {
                Ok(out) => {
                    drop(conn);
                    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "workspace_id": ws, "run_id": out.run_id, "status": out.status, "kind": "report" }));
                }
                Err(e) => crate::diag::error("automation", "report_failed", format!("{e}")),
            }
        }
    }
}

/// 노트북 하나의 정돈 한 번 — 수동이면 미리 만든 실행 기록을 쓴다. 반환: 성공 여부(워터마크 전진 판정).
fn run_one(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, ws: &str, req: Option<&RunRequest>, brain_paused: bool, trigger: &str) -> crate::error::AppResult<bool> {
    let now = crate::util::now_iso();
    // 정돈은 brain 소속 — 행별 켜짐은 claim 이 본다(꺼짐 → `disabled`), 여기는 일시정지만.
    if !should_run(registry::kind("tidy").map_or("brain", |k| k.surface), true, brain_paused) {
        if let Some(r) = req {
            let c = db.lock();
            runs::finish_run(&c, &r.run_id, "failed", &Default::default(), Some("brain_disabled"), &serde_json::json!({ "dry_run": r.dry_run }), None, &now)?;
        }
        return Ok(false);
    }
    // 결과를 먼저 묶는다 — match 대상의 잠금 임시값은 match 끝까지 살아, 갈래 안의 db.lock() 이 교착한다(edition 2021).
    let creds = creds_for(&db.lock(), ws);
    let creds = match creds {
        Ok(c) => c,
        Err(e) => {
            if let Some(r) = req {
                let c = db.lock();
                runs::finish_run(&c, &r.run_id, "failed", &Default::default(), Some("ai_unavailable"), &serde_json::json!({ "dry_run": r.dry_run }), None, &now)?;
            }
            return Err(e);
        }
    };
    let transport = RealTextTransport::background();
    let clock = || crate::util::now_iso();
    let beat = || crate::diag::heartbeat("automation");
    let env = run::Env { db, transport: &transport, geo: &run::RealGeocoder, creds: &creds, clock: &clock, beat: &beat };
    let rr = run::RunRequest { run_id: req.map(|r| r.run_id.clone()), trigger: trigger.to_string(), dry_run: req.is_some_and(|r| r.dry_run), limit: req.and_then(|r| r.limit) };
    let ctx = ai::call_log::CallCtx { op: Some("automation".to_string()), caller: Some("brain".to_string()), note_id: None, request_id: None };
    let outcome = rt.block_on(ai::call_log::with_call_ctx(ctx, run::run_tidy(&env, ws, &rr)))?;
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "workspace_id": ws, "run_id": outcome.run_id, "status": outcome.status }));
    if outcome.newly_paused {
        crate::diag::warn("automation", "paused", "automation paused after repeated failures — fix the AI settings or run it manually to resume");
    }
    Ok(outcome.status == "ok" || outcome.status == "partial")
}

/// `prompts/automation/*.md` 로더 — CRLF 정규화, 맨 앞 HTML 주석 제거(평가 하네스 `loadPrompt` 와 같은 규칙).
pub(crate) fn load_prompt(raw: &str) -> String {
    let t = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let t = match (t.trim_start().starts_with("<!--"), t.find("-->")) {
        (true, Some(end)) => t[end + 3..].trim_start_matches([' ', '\t']).trim_start_matches('\n').to_string(),
        _ => t,
    };
    format!("{}\n", t.trim())
}

/// 정돈 프롬프트 — 사용자가 설정 > AI > 앱 내부 지침에서 고친 문장(`ai_internal_instructions[id]`)이 있으면 그것, 없거나 비어 있으면 번들 기본값.
/// 빈 지침은 모델을 헛돌려 JSON 출력 계약까지 잃으므로 비어 있는 재정의는 기본값으로 본다(앱의 다른 엔진 지침과 다른 점).
pub(crate) fn prompt_or_override(conn: &Connection, id: &str, bundled: &str) -> String {
    let custom = settings::get_all(conn)
        .ok()
        .and_then(|s| s.get("ai_internal_instructions").and_then(|v| v.get(id)).and_then(|v| v.as_str()).map(str::to_string))
        .filter(|s| !s.trim().is_empty());
    load_prompt(custom.as_deref().unwrap_or(bundled))
}

#[cfg(test)]
mod tests {
    #[test]
    fn scheduled_run_errors_are_recorded_once_per_notebook_and_code_until_a_success() {
        assert!(super::note_schedule_error("ws-dedupe", Some("VALIDATION")));
        assert!(!super::note_schedule_error("ws-dedupe", Some("VALIDATION")), "같은 실패는 다시 남기지 않는다");
        assert!(super::note_schedule_error("ws-dedupe", Some("DB")), "다른 코드는 남긴다");
        assert!(!super::note_schedule_error("ws-dedupe", None));
        assert!(super::note_schedule_error("ws-dedupe", Some("DB")), "성공 뒤 같은 실패는 다시 남긴다");
    }

    use super::*;

    #[test]
    fn load_prompt_strips_the_leading_comment_and_normalizes_newlines() {
        assert_eq!(load_prompt("<!--\n메모\n-->\r\n본문 {{X}}\r\n끝\r\n"), "본문 {{X}}\n끝\n");
        assert_eq!(load_prompt("주석 없음"), "주석 없음\n");
    }

    /// F10 — 깨우기는 try_send 라 쌓여도(Full)·받는 쪽이 없어도 절대 블로킹하지 않는다.
    #[test]
    fn waking_never_blocks_even_when_nobody_is_listening() {
        for _ in 0..5 {
            wake();
        }
    }

    /// R8 — AI 설정이 바뀌면 멈춘 자동화가 풀린다. 처음 본 지문은 풀지 않는다.
    #[test]
    fn paused_automation_resumes_when_the_ai_settings_change() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('w','n','t')", []).unwrap();
        crate::repo::automation::def::ensure_definitions(&conn, "w", "2026-10-28T00:00:00Z").unwrap();
        let id = runs::state_of(&conn, "w", "tidy").unwrap().unwrap().id;
        conn.execute("UPDATE automation_state SET status='paused', fail_count=5 WHERE automation_id=?1", [&id]).unwrap();
        let mut seen = std::collections::HashMap::new();
        assert!(!resume_if_creds_changed(&conn, "w", &mut seen), "처음 본 지문: 재시작이 정지를 풀면 안 된다");
        assert_eq!(runs::state_of(&conn, "w", "tidy").unwrap().unwrap().status, "paused");
        let mut e = std::collections::BTreeMap::new();
        e.insert("ai_model".to_string(), serde_json::json!("another-model"));
        crate::repo::settings::set(&mut conn, &e).unwrap();
        assert!(resume_if_creds_changed(&conn, "w", &mut seen));
        let st = runs::state_of(&conn, "w", "tidy").unwrap().unwrap();
        assert_eq!((st.status.as_str(), st.fail_count), ("ok", 0));
        assert!(!resume_if_creds_changed(&conn, "w", &mut seen), "같은 설정이면 다시 풀지 않는다");
    }

    /// WB1 — 지침 편집기에서 고친 정돈 프롬프트가 엔진에 닿고, 비어 있으면 번들 기본값으로 돌아간다.
    #[test]
    fn a_saved_instruction_override_replaces_the_bundled_prompt_but_an_empty_one_does_not() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        assert_eq!(prompt_or_override(&conn, "automation_classify", "기본 {{FOLDERS}}"), "기본 {{FOLDERS}}
");
        let mut e = std::collections::BTreeMap::new();
        e.insert("ai_internal_instructions".to_string(), serde_json::json!({ "automation_classify": "내 지침 {{FOLDERS}}", "automation_knowledge": "  " }));
        crate::repo::settings::set(&mut conn, &e).unwrap();
        assert_eq!(prompt_or_override(&conn, "automation_classify", "기본"), "내 지침 {{FOLDERS}}
");
        assert_eq!(prompt_or_override(&conn, "automation_knowledge", "기본"), "기본
");
        assert_eq!(prompt_or_override(&conn, "automation_other", "기본"), "기본
");
    }

    /// F7 — 꺼져 있다 켜져 매일 슬롯을 놓쳤으면 다음 주기에 보고서가 **정확히 하나** 나오고, 같은 슬롯에서는 다시 돌지 않는다.
    #[test]
    fn a_missed_daily_report_slot_catches_up_exactly_once() {
        let (mut conn, ws) = report::tests::setup();
        report::tests::fake_tidy(&mut conn, &ws);
        let rid = runs::state_of(&conn, &ws, "report").unwrap().unwrap().id;
        runs::set_watermark(&conn, &rid, "2026-10-28T03:00:00").unwrap();
        let db = Mutex::new(conn);
        let now = chrono::NaiveDateTime::parse_from_str("2026-10-30 09:00", "%Y-%m-%d %H:%M").unwrap();
        let count = |db: &Mutex<Connection>| -> (i64, i64) {
            let c = db.lock();
            let runs_n = c.query_row("SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1", [&rid], |r| r.get(0)).unwrap();
            let notes_n = c.query_row("SELECT COUNT(*) FROM notes WHERE title='2026-10-30 정돈 보고'", [], |r| r.get(0)).unwrap();
            (runs_n, notes_n)
        };
        schedule_report(&db, &ws, (due::Period::Daily, 0), 180, now);
        assert_eq!(count(&db), (1, 1));
        schedule_report(&db, &ws, (due::Period::Daily, 0), 180, now + chrono::Duration::minutes(1));
        assert_eq!(count(&db), (1, 1), "같은 슬롯은 한 번");
        assert_eq!(runs::state_of(&db.lock(), &ws, "report").unwrap().unwrap().schedule_watermark.as_deref(), Some("2026-10-30T03:00:00"));
    }

    #[test]
    fn the_real_prompt_files_load_without_their_header_comment() {
        let classify = load_prompt(include_str!("../../../specs/ai/prompts/automation/classify.md"));
        assert!(classify.starts_with("너는 개인 노트 앱 Brise") && classify.contains("{{FOLDERS}}") && classify.contains("{{EXISTING_TOPICS}}"));
        let knowledge = load_prompt(include_str!("../../../specs/ai/prompts/automation/knowledge.md"));
        assert!(knowledge.starts_with("너는 개인 노트 앱 Brise"));
    }

    /// W4 — 따로 도는 역할의 트리거: 반복은 첫 판정에 워터마크만(소급 없음) → 다음 슬롯에 한 번 → 같은 슬롯은 다시 안 돎.
    /// 들어오면은 정착 시간 안에 고친 노트는 후보가 아니다.
    #[test]
    fn w4_role_triggers_repeat_once_per_slot_and_arrive_waits_for_settle() {
        let (mut conn, ws) = report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let save = |conn: &Connection, trigger_kind: &str, trigger: serde_json::Value| {
            let inp = crate::repo::automation::def::SaveInput {
                workspace_id: ws.clone(),
                kind: "meta".into(),
                name: trigger_kind.into(),
                trigger_kind: trigger_kind.into(),
                trigger,
                scope: serde_json::json!({ "roles": ["material"] }),
                result: serde_json::json!({}),
                config: serde_json::json!({ "fields": ["tags"] }),
                grade_overrides: serde_json::json!({}),
                ..Default::default()
            };
            let id = crate::repo::automation::def::save(conn, &inp, "2026-11-10T00:00:00Z").unwrap();
            roles::set_enabled(conn, &id, true).unwrap();
            id
        };
        let rep = save(&conn, "repeat", serde_json::json!({ "rrule": "FREQ=DAILY", "time": "07:00", "start": "2026-11-01" }));
        let arr = save(&conn, "arrive", serde_json::json!({ "settle_min": 10 }));
        let n = crate::repo::notes::create(&mut conn, &material, Some("새 자료".into()), None).unwrap();
        crate::repo::sections::update(&mut conn, &n.sections[0].id, None, Some("본문".into()), None).unwrap();
        let db = Mutex::new(conn);
        let role = |id: &str| roles::load(&db.lock(), &ws, true).unwrap().into_iter().find(|r| r.id == id).unwrap();
        let at = |s: &str| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap();
        assert!(!repeat_due(&db, &rep, &role(&rep).trigger, at("2026-11-10 09:00")), "첫 판정 = 워터마크만");
        assert!(!repeat_due(&db, &rep, &role(&rep).trigger, at("2026-11-10 10:00")), "같은 슬롯");
        assert!(repeat_due(&db, &rep, &role(&rep).trigger, at("2026-11-11 07:01")), "다음 슬롯에 한 번");
        assert!(!repeat_due(&db, &rep, &role(&rep).trigger, at("2026-11-11 08:00")), "그 슬롯은 다시 안 돎");
        let arrive = role(&arr); // 잠금 한 번에 하나 — 같은 문장에서 db.lock() 두 번은 교착
        assert!(!roles::has_candidates(&db.lock(), &ws, &arrive).unwrap(), "방금 고친 노트 — 정착 전");
        db.lock().execute("UPDATE sections SET updated_at='2020-01-01T00:00:00Z' WHERE note_id=?1", [&n.note.id]).unwrap();
        db.lock().execute("UPDATE notes SET updated_at='2020-01-01T00:00:00Z' WHERE id=?1", [&n.note.id]).unwrap();
        assert!(roles::has_candidates(&db.lock(), &ws, &arrive).unwrap(), "정착한 뒤엔 후보");
    }
}
