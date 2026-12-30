// automation — 세컨드 브레인 엔진 워커(PLAN-2026-10-28-second-brain-M1 §2 W4). 주기 판정만 한다(도착·검토함·천천히 모드 없음).
//   due.rs  — 예약 슬롯 판정(순수, 놓친 슬롯 따라잡기 1회)
//   run.rs  — 정돈 한 번: 원천 노트 수집 → 분류 모델 → 이동·메타(plan_apply) → 위키 → 원장·실행 기록
//   wiki.rs — 주제 노트(요약 + 기록) 갱신과 코드가 쓰는 목차 노트
//   report.rs — 정돈 보고서(코드만, 모델 호출 없음): 기록 폴더 노트 + 챗 배달 한 줄
//   answer.rs — 질문 답변 역할(W5, 예전 프리셋 예약): AI 프리셋을 참조해 챗 엔진 한 턴 → 결과 노트 + 배달 카드. 세컨드 브레인 스위치(기기 일시정지·노트북 정돈 켜짐)에 묶인다 — 꺼지면 멈춘다(GRILL-2026-11-11 Q1)
// 7차(GRILL-2026-11-11 Z3·Z5): 예약은 저장 그룹의 트리거만 정한다 — 기본 정돈·보고서의 설정 시각(`brain_tidy_*`·`brain_report_*`)은 V127 로 옮기고 은퇴.
// 단계는 유형으로 갈린다(`roles_tick` 의 `run`). ponytail: 예약 분류의 노트북 간 묶음 라운드로빈(L1 ⓓ, 옛 `run_round_robin`)은 없어졌다 — 주기마다 노트북 순서대로 돈다.
// 실행은 **언제나 워커 스레드 하나**(R13). "지금 정돈"은 요청을 큐에 넣고 워커를 깨운 뒤 바로 돌아온다 — 깨우기는 `try_send` 만
// (F10: 수집 스레드가 `state.db` 잠금을 쥔 채 깨울 수 있어 블로킹하면 교착한다).
pub mod answer;
pub mod candidates;
pub mod card_save;
pub mod classify_input;
pub mod compile;
pub mod cond;
mod date_evidence;
pub mod due;
pub mod estimate;
pub mod isolate;
pub mod lint;
pub mod merge;
pub mod method_io;
pub mod methods;
pub mod meta_guard;
pub mod nl_actions;
pub mod nl_autofix;
pub mod nl_parser;
pub mod nl_refine;
pub mod nl_slots;
pub mod policy;
pub mod proposal;
pub mod registry;
pub mod report;
pub mod resort;
pub mod roles;
#[cfg(test)]
mod refine_eval;
#[cfg(test)]
mod role_eval;
#[cfg(test)]
mod pipeline_tests;
#[cfg(test)]
mod redteam_t3_tests;
#[cfg(test)]
mod scenario_tests;
#[cfg(test)]
mod ui_lines_tests;
pub mod ui_templates;
pub mod run;
pub mod slot;
pub mod verb_catalog;
pub mod wiki;

use crate::repo::ai::{self, gate};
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
/// 설정 `brain_quiet_hours` 의 기본값(값이 없을 때) — 기본값 표(`settings_schema`)와 같다.
pub const QUIET_DEFAULT: &str = "23:00-07:00";

/// 한 단계(역할·정돈·보고서) 실행 결과 — 그룹 사슬은 `Partial` 도 잇는다. "다른 그룹 끝나면"의 `on`(X2): ok = Failed 가 아님(partial 포함 — 지금 동작),
/// fail = Ok 가 아님(failed·partial), done = 어느 쪽이든. 그래서 partial 이면 ok·fail 둘 다 잇는다.
/// `NotRun` = 돌지 못했다(자격·꺼짐·통과 전·이미 도는 중·보류 단계 등 거부) — 그룹이 끝나지 않은 것(뒤 그룹 안 돎, `fail` 도 아님: 고장 난 자격으로 실패 처리기가 틱마다 돌지 않게).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outcome {
    Ok,
    Partial,
    Failed,
    NotRun,
}

impl Outcome {
    fn of(status: &str) -> Self {
        match status {
            "ok" => Outcome::Ok,
            "partial" => Outcome::Partial,
            _ => Outcome::Failed,
        }
    }
}

impl From<bool> for Outcome {
    fn from(ok: bool) -> Self {
        if ok { Outcome::Ok } else { Outcome::Failed }
    }
}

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
    /// 기존 노트 다시 나누기(W6, `resort::start`) — Some(since). 분류 단계 한 번만(뒤 단계·"끝나면" 사슬을 잇지 않는다).
    pub resort: Option<String>,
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

/// [전체 실행]이 큐에 넣을 요청(PLAN-2026-11-11 W5 G5) — 켜진 **저장 그룹**의 머리를 그룹 순서로(V1a — 그룹이 원천, 다시 맞추기 없음). 7차: 머리가 무엇이든(분류·위키·보고서·사용자 역할) 같은 요청
/// (`automation_id` = 머리) — 워커가 유형으로 가른다(`run_manual_step`). 질문 답변은 열린 노트북 것만. 그룹 안 단계는 머리 뒤에 차례로 따라 돈다(`roles_tick`).
/// 그룹 트리거가 "다른 그룹 끝나면"(after)이면 빠진다 — 앞 그룹이 끝나면 같은 주기에 따라 돈다. 머리가 실려 가는 역할이면 빠진다(분류 단계가 머리가 아님 — 돌 것이 없다).
/// 실행 기록은 여기서 만들어 둔다(화면이 바로 열 수 있게). 반환: (요청들, 열린 노트북이 아니라 건너뛴 질문 답변 수, **통과본이 없어 건너뛴 켜진 액션 수** — 한 번도 검사 전). 노트북 스위치가 꺼져 있으면 VALIDATION.
pub fn plan_run_all(conn: &Connection, ws: &str) -> crate::error::AppResult<(Vec<RunRequest>, i64, i64)> {
    if !roles::notebook_on(conn, ws)? {
        return Err(crate::error::AppError::Validation("roles are paused while the second brain is off for this notebook — turn it on first".to_string()));
    }
    let now = crate::util::now_iso();
    let active = crate::repo::pet::active_workspace(conn)?;
    let (mut reqs, mut skipped_answer) = (vec![], 0i64);
    let user: std::collections::HashMap<String, roles::RoleRow> = roles::list(conn, ws)?.into_iter().map(|r| (r.id.clone(), r)).collect();
    // 통과 버전이 있는 그룹만, 머리는 통과 사본의 것(X1 — 예약과 같은 길).
    let effective = crate::repo::automation::passed::effective(conn, ws)?;
    let skipped_unchecked = crate::repo::automation::groups::list(conn, ws)?.iter().filter(|g| g.enabled && g.trigger_kind != "after" && !effective.iter().any(|e| e.id == g.id)).count() as i64;
    for g in effective.into_iter().filter(|g| g.enabled && g.trigger_kind != "after") {
        let Some(head) = g.steps.first() else { continue };
        if let Some(r) = user.get(head) {
            if r.rides_tidy {
                continue;
            }
            if r.kind == "answer" && active != ws {
                skipped_answer += 1;
                continue;
            }
        }
        reqs.push(RunRequest { workspace_id: ws.to_string(), run_id: runs::create_run(conn, head, "manual", false, &now)?, dry_run: false, limit: None, automation_id: Some(head.clone()), resort: None });
    }
    Ok((reqs, skipped_answer, skipped_unchecked))
}

/// 승인 대기 모아 보기(PLAN-2026-11-18-brain-methods M4, 사용법 "매일 오전 9시 승인 대기 확인") — 기기 설정 `brain_review_digest_at` 의 매일 슬롯이
/// 지나면 승인 대기(`report::pending_review`)가 있는 노트북마다 알림 하나(`diag::notify_user` — 앱 알림 대기열). 따라잡기는 1회, 켠 직후는 소급하지 않는다
/// (`due::decide` — 예약과 같은 규칙). 실패는 진단에만 남기고 주기는 계속 돈다(함정 11).
pub(crate) fn review_digest_tick(conn: &mut Connection, workspaces: &[String], now: chrono::NaiveDateTime) {
    let s = match settings::get_all(conn) {
        Ok(s) => s,
        Err(e) => return crate::diag::warn("automation", "review_digest_skipped", format!("settings: {e}")),
    };
    let Some(at_min) = s.get("brain_review_digest_at").and_then(|v| v.as_str()).and_then(crate::repo::schedule::parse_hhmm_min) else { return };
    let slot = due::latest_slot(due::Period::Daily, due::Anchor::Tidy, at_min as i64, now);
    let mark = s.get("brain_review_digest_mark").and_then(|v| v.as_str()).filter(|m| !m.is_empty()).map(str::to_string);
    let run = match due::decide(slot, mark.as_deref()) {
        due::Decision::Idle => return,
        due::Decision::InitWatermark(_) => false,
        due::Decision::Run(_) => true,
    };
    let entries = std::collections::BTreeMap::from([("brain_review_digest_mark".to_string(), serde_json::json!(slot.format(due::SLOT_FMT).to_string()))]);
    // 워터마크를 먼저 — 못 쓰면 알리지 않는다(매 주기 같은 알림이 반복되는 것보다 한 번 놓치는 쪽).
    if let Err(e) = settings::set(conn, &entries) {
        return crate::diag::warn("automation", "review_digest_skipped", format!("watermark: {e}"));
    }
    if !run {
        return;
    }
    let iso = crate::util::now_iso();
    for ws in workspaces {
        match crate::automation::report::pending_review(conn, ws, &iso) {
            Ok(v) if !v.is_empty() => crate::diag::notify_user("brain", "review_digest", &[("n", v.len().to_string())]),
            Ok(_) => {}
            Err(e) => crate::diag::warn("automation", "review_digest_skipped", format!("{e}")),
        }
    }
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

/// 이 자동화 행(`config.profile_id`)이 고른 AI 프로필 id. 없거나 비면 None = 기본 프로필(없는 id 는 해석기가 기본으로 돌리며 diag 에 남긴다).
fn role_profile_id(conn: &Connection, automation_id: &str) -> Option<String> {
    conn.query_row("SELECT json_extract(config_json, '$.profile_id') FROM automations WHERE id=?1", [automation_id], |r| r.get::<_, Option<String>>(0))
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// 모델 자격 + 그 노트북의 게이트 — 워커는 활성 노트북이 아닌 노트북도 돌리므로 노트북 단위로 읽는다(F2).
/// `automation_id` = 도는 역할 행(정돈이면 정돈 행) — 그 행의 AI 프로필로 푼다(PLAN-2026-11-11 W2).
/// 관문(`Gateway::admit`)을 지난다 — 통과하면 증표(실전송기를 만들 수 있는 유일한 열쇠)도 함께 돌려준다.
/// 프라이버시 거절만은 오류가 아니다: 러너가 그 거절을 실행 기록(`error_code="ai_disabled"`, 연속 실패 셈)으로 남기는 것이 현행 계약이라
/// 자격만 돌려주고 증표는 `None` — 러너는 모델을 부르기 전에 같은 판정으로 멈춘다. 사다리·프로바이더 거절은 현행 문구 그대로 오류.
pub(crate) fn creds_for(conn: &Connection, ws: &str, automation_id: &str) -> crate::error::AppResult<(ai::plan::folder::Creds, Option<ai::gateway::Admitted>)> {
    use ai::gateway::{AiRefusal, AiRequest, Budget, ContextUse, Deadline, Gateway, Level, ProfileSel, Refuse, Surface};
    let profile = role_profile_id(conn, automation_id);
    let req = AiRequest {
        feature: "brain:run",
        workspace_id: ws,
        profile: profile.as_deref().map_or(ProfileSel::Default, ProfileSel::Id),
        level: Level::Required(gate::AiPolicyLevel::Organize),
        budget: Budget::Exempt("the runner checks the daily cap per batch"),
        context: ContextUse::None,
        deadline: Deadline::Background,
        refuse: Refuse::Err,
        require_enabled: false,
    };
    match Gateway::admit(conn, &req) {
        Ok(a) => Ok((a.creds, Some(a.pass))),
        Err(AiRefusal::PrivacyBlocked) => {
            // 관문은 프라이버시를 사다리보다 먼저 본다 — 사다리 거절이 겹치면 현행처럼 사다리 오류가 이긴다.
            let have = gate::policy_level_for(conn, ws)?;
            if have < gate::AiPolicyLevel::Organize {
                return Err(AiRefusal::PolicyBlocked { required: gate::AiPolicyLevel::Organize, have }.into_app_error(Surface::Automation));
            }
            Ok((Gateway::resolve(conn, &req).map_err(|r| r.into_app_error(Surface::Automation))?, None))
        }
        Err(r) => Err(r.into_app_error(Surface::Automation)),
    }
}

/// 정돈 행이 고른 프로필로 관문(`Gateway::admit`)을 통과시킨다 — 대화형 제안·다듬기·초안(역할/단계 제안 3종)의 공통 앞단.
/// 거절은 자동화 표면의 현행 문구 그대로 `Validation` 이다. 한도는 `Budget::Brain`(소진이면 거절).
pub(crate) fn admit_tidy(conn: &Connection, ws: &str, feature: &'static str) -> crate::error::AppResult<ai::plan::folder::Creds> {
    admit_tidy_full(conn, ws, feature)?.map(|a| a.creds).map_err(|r| r.into_app_error(ai::gateway::Surface::Automation))
}

/// `admit_tidy` 와 같은 관문 통과의 증표 — 전송기를 안쪽 함수 앞에서 만들어 넘기는 커맨드(`brain_propose_roles`·`automation_group_draft`·
/// `brain_card_refine`)용. 안쪽이 같은 요청으로 다시 판정하고 거절도 거기서 낸다 — 여기 `None` 은 `None` 전송기(보내지 않음)일 뿐이다.
pub(crate) fn tidy_pass(conn: &Connection, ws: &str, feature: &'static str) -> Option<ai::gateway::Admitted> {
    admit_tidy_full(conn, ws, feature).ok()?.ok().map(|a| a.pass)
}

fn admit_tidy_full(conn: &Connection, ws: &str, feature: &'static str) -> crate::error::AppResult<Result<ai::gateway::Admission, ai::gateway::AiRefusal>> {
    use ai::gateway::{AiRequest, Budget, ContextUse, Deadline, Gateway, Level, ProfileSel, Refuse};
    let tidy = runs::state_of(conn, ws, "tidy")?.map(|s| s.id).unwrap_or_default();
    let profile = role_profile_id(conn, &tidy);
    let req = AiRequest {
        feature,
        workspace_id: ws,
        profile: profile.as_deref().map_or(ProfileSel::Default, ProfileSel::Id),
        level: Level::Required(gate::AiPolicyLevel::Organize),
        budget: Budget::Brain,
        context: ContextUse::None,
        deadline: Deadline::Interactive,
        refuse: Refuse::Err,
        require_enabled: false,
    };
    Ok(Gateway::admit(conn, &req))
}

/// 모델 설정 지문 — 공급자·엔드포인트·모델·키(해시)·그 노트북의 ai_enabled. 바뀌면 멈춘 자동화를 다시 켠다(R8: AI 설정 변경 시 자동 재개).
fn creds_fingerprint(conn: &Connection, ws: &str) -> String {
    use sha2::{Digest, Sha256};
    // 정지를 푸는 쪽은 정돈이므로 정돈 행이 고른 프로필의 자격으로 지문을 낸다.
    let tidy_profile = runs::state_of(conn, ws, "tidy").ok().flatten().and_then(|s| role_profile_id(conn, &s.id));
    let c = ai::resolve_ai_creds(&settings::get_all(conn).unwrap_or_default(), tidy_profile.as_deref());
    let key = c.api_key.as_deref().map(|k| hex::encode(Sha256::digest(k.as_bytes()))).unwrap_or_default();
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
    // 멈춘 정돈 계열 단계 전부(7차 — 분류가 여럿일 수 있다).
    let stuck: Vec<String> = conn
        .prepare("SELECT a.id FROM automations a JOIN automation_state s ON s.automation_id=a.id WHERE a.workspace_id=?1 AND a.kind IN ('tidy','wiki','lint') AND s.status<>'ok'")
        .and_then(|mut st| st.query_map([ws], |r| r.get(0)).and_then(|rows| rows.collect()))
        .unwrap_or_default();
    let mut any = false;
    for id in &stuck {
        any |= runs::resume(conn, id).is_ok();
    }
    any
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
    let steps: [(&str, fn(&Connection, &str) -> crate::error::AppResult<usize>); 5] = [
        ("journal", crate::repo::automation::journal::expire),
        ("isolation", isolate::expire),
        ("events", crate::repo::automation::journal::expire_events),
        ("run_details", runs::expire_details),
        ("note_trace", crate::repo::automation::note_trace::expire),
    ];
    for (what, f) in steps {
        if let Err(e) = f(conn, now) {
            crate::diag::warn("automation", "expire_failed", format!("{what}: {}", e.code()));
        }
    }
}

/// 이 행을 지금 돌려도 되나(0-B4, PLAN-2026-11-10-brain-roles W1) — 행 단위 판정은 둘이다(노트북 스위치 `brain_on` 은 그 앞에서 노트북째 거른다, Q11):
/// ① 행별 `automation_state.enabled`(줄 토글) ·
/// ② 기기 설정 `brain_enabled` = **브레인 일시정지**(꺼져 있으면 `surface='brain'` 행만 멈춘다; `collect` 행은 무관).
pub fn should_run(surface: &str, row_enabled: bool, brain_paused: bool) -> bool {
    row_enabled && !(surface == "brain" && brain_paused)
}

/// 한 번의 워커 주기: ① 큐의 수동 요청 ② 켜진 노트북의 그룹 예약(7차 Z3 — 기본 정돈·보고서도 그룹 트리거로, 설정 시각은 없다).
fn cycle(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime) -> crate::error::AppResult<()> {
    // 이 주기의 시작 — 다단계 그룹 알림이 이 뒤에 시작한 실행만 모은다(`report::notify_groups`).
    let cycle_start = crate::util::now_iso();
    housekeeping(&db.lock(), &cycle_start);
    // 브레인 일시정지(기기 설정 `brain_enabled` 꺼짐) — brain 소속 행만 멈춘다(`should_run`). 질문 답변 역할도 같은 스위치다(Q1).
    let brain_paused = !settings::get_all(&db.lock())?.get("brain_enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    // 예약은 저장 그룹이 정한다(V1a — 그룹이 원천, 읽을 때 다시 맞추지 않는다).
    let workspaces = runs::enabled_workspaces(&db.lock(), "brain")?;
    // 이번 주기에 돈 단계 id(노트북 무관 — id 는 전역 유일) — 답변 역할의 예약 실행과 수동 실행이 들어가 그룹 사슬이 뒤따른다(W5 G2).
    // `bad` = 이번 주기에 실행됐지만 failed·partial 로 끝난 단계 id — "다른 그룹 끝나면 · 실패하면/끝나면"(X2 `on`)이 본다. 돌지 못한 것(자격·꺼짐 거부)은 넣지 않는다.
    let (mut ran_ids, mut bad): (std::collections::HashSet<String>, std::collections::HashSet<String>) = if brain_paused { Default::default() } else { answer_tick(db, rt, Local::now().naive_local()) };
    for req in drain_queue() {
        // 옛 "지금 정돈"(automation_id 없음) = 노트북의 첫 분류 단계.
        let aid = match &req.automation_id {
            Some(a) => Some(a.clone()),
            None => runs::state_of(&db.lock(), &req.workspace_id, "tidy").ok().flatten().map(|s| s.id),
        };
        let Some(aid) = aid else {
            let now = crate::util::now_iso();
            if let Err(e) = runs::finish_run(&db.lock(), &req.run_id, "failed", &Default::default(), Some("brain_off"), &serde_json::json!({ "dry_run": req.dry_run }), None, &now) {
                crate::diag::error("automation", "manual_run_failed", format!("{e}"));
            }
            continue;
        };
        let res = run_manual_step(db, rt, &req, &aid, brain_paused);
        if req.resort.is_some() {
            resort::finish(&req.workspace_id, &req.run_id);
        }
        match res {
            // 다시 나누기는 사슬이 아니다 — 뒤 단계(위키 가꾸기)·"끝나면/실패하면" 그룹을 깨우지 않는다.
            Ok(_) if req.resort.is_some() => {}
            Ok(o) => {
                // 미리 보기(dry_run)는 아무것도 쓰지 않았다 — 뒤 단계·"끝나면" 그룹을 잇지 않는다.
                if matches!(o, Outcome::Ok | Outcome::Partial) && !req.dry_run {
                    ran_ids.insert(aid.clone());
                }
                if matches!(o, Outcome::Partial | Outcome::Failed) {
                    bad.insert(aid);
                }
            }
            Err(e) => crate::diag::error("automation", "manual_run_failed", format!("{e}")),
        }
    }
    if !brain_paused {
        review_digest_tick(&mut db.lock(), &workspaces, Local::now().naive_local());
    }
    if brain_paused {
        // 아래는 전부 brain 소속 판정이라 행마다 볼 것 없이 여기서 끝낸다. 수집(들여오기 역할, W6)은 이 워커로 오지 않는다 —
        // 자기 스레드(collect::run_cycle)가 돌고 `repo::collect::find_due` 가 `should_run("collect", …)` 을 본다(정돈 block_on 이 수집을 막지 않게).
        return Ok(());
    }
    let now_local = Local::now().naive_local();
    for ws in &workspaces {
        crate::diag::heartbeat("automation");
        {
            static SEEN: OnceLock<Mutex<std::collections::HashMap<String, String>>> = OnceLock::new();
            let mut seen = SEEN.get_or_init(Default::default).lock();
            if resume_if_creds_changed(&db.lock(), ws, &mut seen) {
                crate::diag::warn("automation", "resumed_after_settings_change", "AI settings changed — the paused automation was resumed");
            }
        }
        roles_tick(db, rt, ws, &ran_ids, &bad, &cycle_start, now_local);
    }
    Ok(())
}

/// 그룹 예약 한 주기(W4 → V1a 그룹 → 7차 Z5). 예약은 **저장 그룹**이 정한다: 켜진 그룹의 머리를 그룹 트리거(들어오면 · 반복 · 다른 그룹 끝나면 · 직접)로 판정하고,
/// 머리가 이번 주기에 돌았으면 단계를 step_no 차례로 — 단계 n 은 단계 n−1 이 이번 주기에 돌았을 때 돈다. 단계는 유형으로 갈린다:
/// 분류·위키 가꾸기·위키 점검 = `run::run_step` · 보고서 = `report::run_report_step` · 옮기기·메타 = `roles::run_batch_with` ·
/// 분류에 실린 역할 = 같은 그룹의 분류가 이번 주기에 돌았으면 돈 것(분류 호출 안에서) · 질문 답변 = `answer_tick`(머리만, `already_ran` 으로 들어온다).
/// 그룹 밖 행(새 행의 길이 모두 그룹을 주므로 옛 스키마로 넣은 행뿐)은 예전처럼 자기 트리거로. 수동은 큐로만 온다.
#[allow(clippy::too_many_arguments)]
fn roles_tick(
    db: &Mutex<Connection>,
    rt: &tokio::runtime::Runtime,
    ws: &str,
    already_ran: &std::collections::HashSet<String>,
    bad: &std::collections::HashSet<String>,
    cycle_start: &str,
    now_local: chrono::NaiveDateTime,
) {
    // 노트북 브레인 꺼짐(노트북 플래그 brain_on) = 단계도 멈춤.
    let on = roles::notebook_on(&db.lock(), ws);
    if !on.unwrap_or(false) {
        return;
    }
    let roles = match roles::load_effective(&db.lock(), ws, true) {
        Ok(r) => r,
        Err(e) => {
            crate::diag::warn("automation", "roles_load_failed", e.code().to_string());
            return;
        }
    };
    // 예약은 통과 버전으로(X1, GRILL S5): 통과 사본이 있는 그룹만, 트리거·단계 순서·단계 정의 = 사본(정의는 `load_effective` 가 덮는다).
    let groups = crate::repo::automation::passed::effective(&db.lock(), ws).unwrap_or_else(|e| {
        crate::diag::warn("automation", "groups_load_failed", e.code().to_string());
        vec![]
    });
    let kinds: std::collections::HashMap<String, String> = step_kinds(&db.lock(), ws);
    // 실린 역할 → 같은 그룹의 분류 단계(통과 사본 순서의 첫 분류).
    let classify_of: std::collections::HashMap<String, String> = groups
        .iter()
        .filter_map(|g| g.steps.iter().find(|s| kinds.get(*s).map(String::as_str) == Some("tidy")).map(|c| (g, c.clone())))
        .flat_map(|(g, c)| g.steps.iter().map(move |s| (s.clone(), c.clone())))
        .collect();
    let mut ran: std::collections::HashSet<String> = already_ran.clone();
    // 이번 주기에 돈 분류 단계 — 그 그룹에 실린 역할이 돈 것으로 본다(수동으로 돈 분류 포함).
    let classified = std::cell::RefCell::new(ran.iter().filter(|id| kinds.get(*id).map(String::as_str) == Some("tidy")).cloned().collect::<std::collections::HashSet<String>>());
    // 따로 도는(실려 가지 않는) 켜진 옮기기·메타 — 답변·보류 단계는 여기서 못 돈다(사슬이 거기서 멈춘다).
    let runnable: std::collections::HashMap<&str, &roles::UserRole> = roles.iter().filter(|r| !r.rides_tidy).map(|r| (r.id.as_str(), r)).collect();
    let riding: std::collections::HashSet<&str> = roles.iter().filter(|r| r.rides_tidy).map(|r| r.id.as_str()).collect();
    // `prev` = 앞 단계 id — 그 단계의 결과 묶음을 넘긴다(입력이 'prev' 인 단계만 쓴다, `roles::run_batch_with`).
    let run = |id: &str, trigger: &str, prev: Option<&str>| -> Outcome {
        let kind = kinds.get(id).map(String::as_str).unwrap_or_default();
        let res = match kind {
            "tidy" | "lint" => run_brain_step(db, rt, ws, id, None, trigger, false, None, false),
            "wiki" => {
                let prev_ids = match prev.filter(|_| step_input_is_prev(&db.lock(), ws, id)) {
                    Some(p) => match roles::step_result(&db.lock(), ws, p) {
                        Ok(ids) => Some(ids),
                        Err(e) => {
                            crate::diag::warn("automation", "prev_result_failed", e.code().to_string());
                            return Outcome::NotRun;
                        }
                    },
                    None => None,
                };
                run_brain_step_with_prev(db, rt, ws, id, None, trigger, false, None, false, prev_ids, None)
            }
            "report" => run_report_now(db, ws, id, None, trigger, false),
            _ if riding.contains(id) => Ok(if classify_of.get(id).is_some_and(|c| classified.borrow().contains(c)) { Outcome::Ok } else { Outcome::NotRun }),
            _ => {
                let Some(role) = runnable.get(id) else {
                    // 통과 사본에 있는데 지금 못 돈다(지워짐·보류·질문 답변 단계가 사슬 중간) — 사슬은 여기서 끝나지 않은 것으로(같은 일은 한 번만 남긴다).
                    if note_schedule_error(&format!("{ws}:{id}:step"), Some("not_runnable")) {
                        crate::diag::warn("automation", "step_not_runnable", format!("step {id} is in the checked version but cannot run now"));
                    }
                    return Outcome::NotRun;
                };
                let input = match prev.filter(|_| role.input_source == "prev") {
                    Some(p) => match roles::step_result(&db.lock(), ws, p) {
                        Ok(ids) => Some(ids),
                        Err(e) => {
                            crate::diag::warn("automation", "prev_result_failed", e.code().to_string());
                            return Outcome::NotRun;
                        }
                    },
                    None => None,
                };
                run_role(db, rt, ws, id, None, trigger, false, input)
            }
        };
        match res {
            Ok(o) => {
                if kind == "tidy" && matches!(o, Outcome::Ok | Outcome::Partial) {
                    classified.borrow_mut().insert(id.to_string());
                }
                o
            }
            Err(e) => {
                if note_schedule_error(&format!("{ws}:{id}"), Some(e.code())) {
                    crate::diag::warn("automation", "step_run_failed", format!("step {id}: {}", e.code()));
                }
                Outcome::NotRun
            }
        }
    };
    let head_due = |g: &crate::repo::automation::groups::Group| -> Option<&'static str> {
        let head = g.steps.first()?;
        match g.trigger_kind.as_str() {
            // 들어오면 판정(정착·노트 변화·개수)은 머리 역할의 `trigger` = 통과 사본의 **그룹** 트리거(`roles::load_effective` 가 덮는다) — 실행(`run_batch_with`)과 같은 값.
            "arrive" => match runnable.get(head.as_str()) {
                Some(r) => arrive_due(&db.lock(), ws, r).then_some("arrive"),
                None if kinds.get(head).map(String::as_str) == Some("tidy") => classify_arrive_due(&db.lock(), ws, head, &g.trigger).then_some("arrive"),
                None => None,
            },
            "repeat" => repeat_due(db, head, &g.trigger.as_object().cloned().unwrap_or_default(), now_local).then_some("schedule"),
            _ => None,
        }
    };
    walk_groups(&groups, &mut ran, bad, head_due, run);
    // 다단계 그룹의 알림은 사슬 끝에 그룹마다 한 번(단계별 `notify_run` 은 건너뛴다).
    report::notify_groups(&db.lock(), ws, &groups, cycle_start);
    // 그룹 밖 행 — 예전 규칙(자기 트리거, `after` 는 둘째 판).
    let grouped: std::collections::HashSet<&str> = groups.iter().flat_map(|g| g.steps.iter().map(String::as_str)).collect();
    let loose: Vec<&roles::UserRole> = roles.iter().filter(|r| !r.rides_tidy && !grouped.contains(r.id.as_str())).collect();
    for second in [false, true] {
        for r in loose.iter().filter(|r| (r.trigger_kind == "after") == second) {
            if ran.contains(&r.id) {
                continue;
            }
            let due = match r.trigger_kind.as_str() {
                "arrive" => arrive_due(&db.lock(), ws, r),
                "repeat" => repeat_due(db, &r.id, &r.trigger, now_local),
                "after" => r.trigger.get("after_id").and_then(|v| v.as_str()).is_some_and(|a| ran.contains(a)),
                _ => false,
            };
            let label = if r.trigger_kind == "repeat" { "schedule" } else { r.trigger_kind.as_str() };
            if due && matches!(run_role(db, rt, ws, &r.id, None, label, false, None), Ok(Outcome::Ok | Outcome::Partial)) {
                ran.insert(r.id.clone());
            }
        }
    }
}

/// 노트북의 brain 단계 id → 유형.
fn step_kinds(conn: &Connection, ws: &str) -> std::collections::HashMap<String, String> {
    let r = (|| -> crate::error::AppResult<std::collections::HashMap<String, String>> {
        let mut stmt = conn.prepare("SELECT id, kind FROM automations WHERE workspace_id=?1").map_err(crate::error::db)?;
        let rows = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(crate::error::db)?.collect::<Result<_, _>>().map_err(crate::error::db)?;
        Ok(rows)
    })();
    r.unwrap_or_else(|e| {
        crate::diag::warn("automation", "step_kinds_failed", e.code().to_string());
        Default::default()
    })
}

/// 분류가 머리인 그룹의 "들어오면" — 범위 원천 폴더에 정착(`settle_min`, 기본 10분)이 지난 원장 밖 노트가 하나라도 있나(7차: 옛 내장 정돈은 시각 예약뿐이었다).
fn classify_arrive_due(conn: &Connection, ws: &str, step_id: &str, trigger: &serde_json::Value) -> bool {
    let settle = trigger.get("settle_min").and_then(|v| v.as_i64()).unwrap_or(roles::DEFAULT_SETTLE_MIN);
    let r = (|| -> crate::error::AppResult<bool> {
        let (scope, _) = run::step_json(conn, ws, step_id)?; // 실행과 같은 통과 버전 범위(검사 전 단계는 Err → 도착 아님)
        let sources = run::source_folders_for(conn, ws, &scope)?;
        let cut = (chrono::Utc::now() - chrono::Duration::minutes(settle)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let sql = format!(
            "SELECT EXISTS (SELECT 1 FROM notes n JOIN folders f ON f.id=n.folder_id WHERE {} AND n.folder_id IN (SELECT value FROM json_each(?3))
               AND COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), n.updated_at) <= ?4)",
            crate::repo::automation::brain::TIDY_ELIGIBLE_SQL
        );
        conn.query_row(&sql, rusqlite::params![ws, step_id, serde_json::to_string(&sources).unwrap_or_default(), cut], |r| r.get(0)).map_err(crate::error::db)
    })();
    match r {
        Ok(b) => b,
        Err(e) => {
            if note_schedule_error(&format!("{ws}:{step_id}:arrive"), Some(e.code())) {
                crate::diag::warn("automation", "arrive_check_failed", format!("step {step_id}: {}", e.code()));
            }
            false
        }
    }
}

/// 도착 판정 — 실패는 false 로 두되 기록한다(같은 오류는 한 번, 함정 11).
fn arrive_due(conn: &Connection, ws: &str, r: &roles::UserRole) -> bool {
    match roles::has_candidates(conn, ws, r) {
        Ok(b) => {
            note_schedule_error(&format!("{ws}:{}:arrive", r.id), None);
            b
        }
        Err(e) => {
            if note_schedule_error(&format!("{ws}:{}:arrive", r.id), Some(e.code())) {
                crate::diag::warn("automation", "arrive_check_failed", format!("role {}: {}", r.id, e.code()));
            }
            false
        }
    }
}

/// 그룹 예약 한 주기(순수 — 판정·실행은 부르는 쪽 클로저). `ran` = 이번 주기에 이미 돈 단계 id(수동·답변·정돈·보고서 — partial 포함), 돈 단계를 더해 간다.
/// `bad` = 이번 주기에 밖에서 돌아 failed·partial 로 끝난 단계 id(X2 `on` 판정용 — 사슬은 `ran` 이 잇는다).
/// ① 켜진 그룹 중 트리거가 after 아닌 것을 순위 순서로: 머리가 이미 돌았거나 `head_due` 가 돌 차례라 하면(`run(머리, 라벨)`) 사슬을 잇는다.
/// ② "다른 그룹 끝나면"(`after_group_id`) 그룹은 앞 그룹이 **끝난** 뒤 — 위상 순서(순위가 앞서도 기다린다, W5 G3 와 같은 성질), 진전이 없을 때까지.
///    `on`(X2): `ok`(기본) = 앞 그룹이 Failed 가 아님(partial 포함 — 지금 동작) · `fail` = 앞 그룹이 Ok 가 아님(failed·partial) · `done` = 어느 쪽이든.
///    partial 이면 ok·fail 둘 다 잇는다. 돌지 못한 단계가 있는 그룹은 끝나지 않은 것이라 아무것도 잇지 않는다.
/// ③ 끝내 차례가 안 온 그룹(꺼진 앞 그룹 등)도 머리가 수동으로 돌았으면 사슬은 잇는다. 사슬 = 단계 n 은 이미 돌았거나, 단계 n−1 이 돌았으면(partial 포함) `run(단계, "after", Some(단계 n−1))`.
/// `run` 의 셋째 인자 = 앞 단계 id(머리는 None) — 부르는 쪽이 그 단계의 결과 묶음을 입력 'prev' 로 넘긴다(X1).
/// 반환: 이번 주기에 끝난 그룹 id → 결과(Ok · Partial = 어느 단계가 partial · Failed = 사슬이 멈춤). 돌지 못한 단계가 있으면 끝나지 않은 것(빠짐).
fn walk_groups<O: Into<Outcome>>(
    groups: &[crate::repo::automation::groups::Group],
    ran: &mut std::collections::HashSet<String>,
    bad: &std::collections::HashSet<String>,
    mut head_due: impl FnMut(&crate::repo::automation::groups::Group) -> Option<&'static str>,
    mut run: impl FnMut(&str, &str, Option<&str>) -> O,
) -> std::collections::HashMap<String, Outcome> {
    type Run<'a> = dyn FnMut(&str, &str, Option<&str>) -> Outcome + 'a;
    /// 단계 하나 — 이미 돌았으면(밖에서) 그 결과, 아니면 `go` 일 때 돌린다. None = 돌지 않음.
    fn step(id: &str, label: Option<(&str, Option<&str>)>, ran: &std::collections::HashSet<String>, bad: &std::collections::HashSet<String>, run: &mut Run<'_>) -> Option<Outcome> {
        match (ran.contains(id), bad.contains(id)) {
            (true, true) => Some(Outcome::Partial),
            (true, false) => Some(Outcome::Ok),
            (false, true) => Some(Outcome::Failed),
            (false, false) => label.map(|(l, prev)| run(id, l, prev)),
        }
    }
    /// 그룹 결과 — None = 끝나지 않음(머리가 안 돎·어느 단계가 돌지 못함) · Failed(사슬 멈춤) · Partial(어느 단계든) · Ok.
    fn fire(g: &crate::repo::automation::groups::Group, ran: &mut std::collections::HashSet<String>, bad: &std::collections::HashSet<String>, label: Option<&str>, run: &mut Run<'_>) -> Option<Outcome> {
        let head = g.steps.first()?;
        let mut all = match step(head, label.map(|l| (l, None)), ran, bad, run)? {
            Outcome::NotRun => return None,
            Outcome::Failed => return Some(Outcome::Failed),
            o => o,
        };
        ran.insert(head.clone());
        for (before, s) in g.steps.iter().zip(g.steps.iter().skip(1)) {
            match step(s, Some(("after", Some(before.as_str()))), ran, bad, run) {
                None | Some(Outcome::NotRun) => return None,
                Some(Outcome::Failed) => return Some(Outcome::Failed),
                Some(Outcome::Partial) => all = Outcome::Partial,
                Some(Outcome::Ok) => {}
            }
            ran.insert(s.clone());
        }
        Some(all)
    }
    let mut run = move |id: &str, l: &str, p: Option<&str>| -> Outcome { run(id, l, p).into() };
    let run: &mut Run<'_> = &mut run;
    let mut done = std::collections::HashMap::new();
    let mut seen = std::collections::HashSet::new();
    for g in groups.iter().filter(|g| g.enabled && g.trigger_kind != "after") {
        seen.insert(g.id.clone());
        // 밖에서 이미 돈(성공·실패) 머리는 판정하지 않는다 — 판정은 반복 워터마크를 전진시키므로 돌지 않을 슬롯을 먹지 않게.
        let label = match g.steps.first() {
            Some(h) if ran.contains(h) || bad.contains(h) => None,
            _ => head_due(g),
        };
        if let Some(r) = fire(g, ran, bad, label, run) {
            done.insert(g.id.clone(), r);
        }
    }
    loop {
        let mut progressed = false;
        for g in groups.iter().filter(|g| g.enabled && g.trigger_kind == "after") {
            let Some(prev) = g.trigger.get("after_group_id").and_then(|v| v.as_str()).and_then(|t| done.get(t).copied()) else { continue };
            if seen.contains(&g.id) {
                continue;
            }
            let wanted = match g.trigger.get("on").and_then(|v| v.as_str()) {
                Some("done") => true,
                Some("fail") => prev != Outcome::Ok,
                _ => prev != Outcome::Failed,
            };
            if !wanted {
                continue; // 앞 그룹 결과가 조건과 다르다 — 이번 주기엔 안 돈다(③ 수동 머리 잇기는 남긴다)
            }
            seen.insert(g.id.clone());
            progressed = true;
            if let Some(r) = fire(g, ran, bad, Some("after"), run) {
                done.insert(g.id.clone(), r);
            }
        }
        if !progressed {
            break;
        }
    }
    for g in groups.iter().filter(|g| g.enabled && !seen.contains(&g.id)) {
        if let Some(r) = fire(g, ran, bad, None, run) {
            done.insert(g.id.clone(), r);
        }
    }
    done
}

fn step_input_is_prev(conn: &Connection, ws: &str, id: &str) -> bool {
    if let Ok(defs) = crate::repo::automation::passed::row_defs(conn, ws) {
        if let Some(cfg) = defs.get(id) {
            return cfg.get("input_source").and_then(serde_json::Value::as_str) == Some("prev");
        }
    }
    let raw: Option<String> = conn
        .query_row("SELECT config_json FROM automations WHERE id=?1", [id], |r| r.get(0))
        .ok();
    raw.and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("input_source").and_then(serde_json::Value::as_str).map(|s| s == "prev"))
        .unwrap_or(false)
}

/// 수동 요청 한 건 — 단계 유형으로 가른다(분류·위키·점검 · 보고서 · 그 밖 = 따로 도는 역할·자연어 액션·질문 답변). 반환: 결과(그룹 사슬·"끝나면" 판정).
fn run_manual_step(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, req: &RunRequest, automation_id: &str, brain_paused: bool) -> crate::error::AppResult<Outcome> {
    let ws = req.workspace_id.as_str();
    let kind: String = db.lock().query_row("SELECT kind FROM automations WHERE id=?1", [automation_id], |r| r.get(0)).unwrap_or_default();
    match kind.as_str() {
        "tidy" | "wiki" | "lint" => run_brain_step_with_prev(db, rt, ws, automation_id, Some(&req.run_id), "manual", req.dry_run, req.limit, brain_paused, None, req.resort.clone()),
        "report" => run_report_now(db, ws, automation_id, Some(&req.run_id), "manual", brain_paused),
        "summarize" | "rewrite" => run_role_with(db, rt, ws, automation_id, Some(&req.run_id), "manual", brain_paused, None, req.dry_run, req.limit),
        _ => run_role(db, rt, ws, automation_id, Some(&req.run_id), "manual", brain_paused, None),
    }
}

/// 보고서 단계 한 번(예약·수동 공통, 7차 Z5 — 시각은 그룹 트리거가 정했다). 창 시작 폴백 = 이 단계의 이전 워터마크 슬롯.
fn run_report_now(db: &Mutex<Connection>, ws: &str, step_id: &str, run_id: Option<&str>, trigger: &str, brain_paused: bool) -> crate::error::AppResult<Outcome> {
    let mut conn = db.lock();
    let now = crate::util::now_iso();
    if brain_paused || !roles::notebook_on(&conn, ws).unwrap_or(false) {
        if let Some(id) = run_id {
            runs::finish_run(&conn, id, "failed", &Default::default(), Some(if brain_paused { "brain_disabled" } else { "brain_off" }), &serde_json::json!({ "dry_run": false }), None, &now)?;
        }
        return Ok(Outcome::NotRun);
    }
    let watermark = runs::state_by_id(&conn, step_id)?.and_then(|s| s.schedule_watermark);
    let out = report::run_report_step(&mut conn, ws, step_id, &report_window_fallback(watermark.as_deref()), Local::now().date_naive(), &crate::util::now_iso, trigger, run_id)?;
    drop(conn);
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "workspace_id": ws, "run_id": out.run_id, "status": out.status, "kind": "report" }));
    // 통과본이 없으면 실행이 아니다(사슬은 거기서 멈춘다 — 다른 단계의 `not_checked` 와 같은 뜻).
    Ok(if out.refused { Outcome::NotRun } else { Outcome::of(&out.status) })
}

/// 정돈 계열 단계 하나(분류·위키 가꾸기·위키 점검, `run::run_step`). 자격은 그 단계 행의 AI 프로필로(W2). 거부(꺼짐·이미 도는 중)는 실행이 아니다(NotRun).
/// 미리 보기(dry_run)는 아무것도 쓰지 않았다 — 부르는 쪽이 사슬을 잇지 않는다.
#[allow(clippy::too_many_arguments)]
fn run_brain_step(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, ws: &str, step_id: &str, run_id: Option<&str>, trigger: &str, dry_run: bool, limit: Option<usize>, brain_paused: bool) -> crate::error::AppResult<Outcome> {
    run_brain_step_with_prev(db, rt, ws, step_id, run_id, trigger, dry_run, limit, brain_paused, None, None)
}

#[allow(clippy::too_many_arguments)]
fn run_brain_step_with_prev(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, ws: &str, step_id: &str, run_id: Option<&str>, trigger: &str, dry_run: bool, limit: Option<usize>, brain_paused: bool, prev: Option<Vec<String>>, resort: Option<String>) -> crate::error::AppResult<Outcome> {
    let now = crate::util::now_iso();
    let refuse = |code: &str| -> crate::error::AppResult<Outcome> {
        if let Some(id) = run_id {
            runs::finish_run(&db.lock(), id, "failed", &Default::default(), Some(code), &serde_json::json!({ "dry_run": dry_run }), None, &now)?;
        }
        Ok(Outcome::NotRun)
    };
    if brain_paused {
        return refuse("brain_disabled");
    }
    if !roles::notebook_on(&db.lock(), ws)? {
        return refuse("brain_off");
    }
    // 예약 실행만 — 연속 실패로 멈췄거나 재시도 간격 안이면(R8) 이번 슬롯은 건너뛴다. ponytail: 반복 워터마크는 판정 때 이미 전진했다 — 실패한 슬롯은 다음 슬롯까지 기다린다(옛 내장 정돈은 다음 틱에 재시도).
    if trigger != "manual" {
        let st = runs::state_by_id(&db.lock(), step_id)?;
        let now_t = runs::parse_ts(&now);
        if st.as_ref().is_some_and(|s| s.status == "paused" || s.next_try_at.as_deref().and_then(runs::parse_ts).is_some_and(|t| now_t.is_some_and(|n| n < t))) {
            return refuse("paused");
        }
    }
    // 결과를 먼저 묶는다 — match 대상의 잠금 임시값은 match 끝까지 살아, 갈래 안의 db.lock() 이 교착한다(edition 2021).
    let creds = creds_for(&db.lock(), ws, step_id);
    let (creds, pass) = match creds {
        Ok(c) => c,
        // 프로필 하루 한도(PLAN-2026-11-20 W2) — 오류가 아니라 그날 그 프로필 쉼: 실행 기록 코드만 남긴다(진단은 관문이 하루 1회).
        Err(e) if ai::gateway::is_profile_cap(&e) => return refuse(ai::gateway::PROFILE_CAP_CODE),
        Err(e) => {
            refuse("ai_unavailable")?;
            return Err(e);
        }
    };
    // 증표가 없으면(프라이버시 거절) `None` 전송기 — 러너가 모델을 부르기 전에 `ai_disabled` 로 멈춘다.
    let transport = pass.map(|p| p.text_db(db, ai::gateway::Deadline::Background));
    let clock = || crate::util::now_iso();
    let beat = || crate::diag::heartbeat("automation");
    let env = run::Env { db, transport: &transport, geo: &run::RealGeocoder, creds: &creds, clock: &clock, beat: &beat };
    let rr = run::RunRequest { run_id: run_id.map(str::to_string), trigger: trigger.to_string(), dry_run, limit, resort };
    let ctx = ai::call_log::CallCtx { op: Some("automation".to_string()), caller: Some("brain".to_string()), note_id: None, request_id: None };
    let outcome = rt.block_on(ai::call_log::with_call_ctx(ctx, run::run_step_with_prev(&env, ws, step_id, &rr, prev)))?;
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "workspace_id": ws, "run_id": outcome.run_id, "status": outcome.status }));
    if outcome.newly_paused {
        crate::diag::warn("automation", "paused", "automation paused after repeated failures — fix the AI settings or run it manually to resume");
    }
    let refused = matches!(outcome.error_code.as_deref(), Some("disabled" | "already_running" | "not_checked"));
    Ok(if refused { Outcome::NotRun } else { Outcome::of(&outcome.status) })
}

/// 이전 보고서가 없을 때의 창 시작 = 이전 워터마크 슬롯(로컬 → UTC), 없으면 지금(예약·수동 공통).
fn report_window_fallback(watermark: Option<&str>) -> String {
    watermark
        .and_then(|w| chrono::NaiveDateTime::parse_from_str(w, due::SLOT_FMT).ok())
        .and_then(|w| w.and_local_timezone(Local).earliest())
        .map(|t| t.with_timezone(&chrono::Utc).to_rfc3339())
        .unwrap_or_else(crate::util::now_iso)
}

/// 반복 역할(메타·질문 답변 공통)이 돌 차례인가 — 슬롯은 `due::rrule_latest_slot`, 판정은 `due::decide`. 첫 판정은 워터마크만 잡는다(새 반복은 소급하지 않는다).
/// 돌 차례면 워터마크를 먼저 전진한다(실패한 슬롯을 틱마다 다시 돌리지 않는다 — 보고서와 같다). 반복 스케줄러는 이 하나뿐이다.
fn repeat_due(db: &Mutex<Connection>, role_id: &str, trigger: &serde_json::Map<String, serde_json::Value>, now_local: chrono::NaiveDateTime) -> bool {
    let start = trigger.get("start").and_then(|v| v.as_str()).filter(|x| !x.is_empty()).map(str::to_string).unwrap_or_else(|| now_local.date().format("%Y-%m-%d").to_string());
    let conn = db.lock();
    let quiet = settings::get_all(&conn).ok().and_then(|s| s.get("brain_quiet_hours").and_then(|v| v.as_str()).map(str::to_string)).unwrap_or_else(|| QUIET_DEFAULT.to_string());
    let Some(slot) = due::repeat_latest_slot(trigger, &start, due::parse_quiet(&quiet), now_local) else { return false };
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
/// 반환: (성공한 역할 id, failed·partial 로 끝난 역할 id).
fn answer_tick(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, now_local: chrono::NaiveDateTime) -> (std::collections::HashSet<String>, std::collections::HashSet<String>) {
    use tauri::Manager;
    let (mut ran, mut bad) = (std::collections::HashSet::new(), std::collections::HashSet::new());
    // AppState 가 아직 없으면(부팅 직후 첫 주기) 다음 틱에.
    let Some(state) = crate::events::app_handle().and_then(|a| a.try_state::<crate::commands::AppState>()) else { return (ran, bad) };
    let roles = {
        let conn = state.db.lock();
        // 이 노트북의 세컨드 브레인이 꺼져 있으면(노트북 플래그 `brain_on`, Q11) 답변 역할도 멈춘다 — `roles::notebook_on`.
        crate::repo::pet::active_workspace(&conn).and_then(|ws| if roles::notebook_on(&conn, &ws)? { answer::enabled_roles(&conn, &ws) } else { Ok(Vec::new()) })
    };
    let roles = match roles {
        Ok(r) => r,
        Err(e) => {
            crate::diag::warn("scheduled_run", "answer_load_failed", e.code().to_string());
            return (ran, bad);
        }
    };
    for (id, trigger_kind, trigger) in roles {
        if trigger_kind != "repeat" || !repeat_due(db, &id, &trigger, now_local) {
            continue;
        }
        match run_answer(&state, rt, &id, None, "schedule") {
            Ok(Outcome::Ok) => {
                ran.insert(id);
            }
            Ok(_) => {
                bad.insert(id);
            }
            Err(e) => {
                if note_schedule_error(&format!("answer:{id}"), Some(e.code())) {
                    crate::diag::warn("scheduled_run", "answer_failed", format!("role {id}: {}", e.code()));
                }
            }
        }
    }
    (ran, bad)
}

/// 답변 역할 한 번(반복·수동 공통) — `answer::run_role`(기록·자리 잡기·챗 한 턴·결과 노트 + 카드). 반환: 성공 여부. 실행은 **본 창이 쓰는 AppState**(같은 `state.db` 잠금)로 돈다 —
/// 엔진(`pet_chat_turn`)이 AppState 를 받고, 이 워커의 연결(`db`)과는 다른 연결이다.
fn run_answer(state: &crate::commands::AppState, rt: &tokio::runtime::Runtime, role_id: &str, run_id: Option<&str>, trigger: &str) -> crate::error::AppResult<Outcome> {
    // 챗 엔진의 판정은 턴 안쪽(역할 프로필로 덮인 챗 자격)에 있다 — 같은 덮기 안에서 같은 판정으로 증표를 얻는다(`pet::service_pass`).
    let profile = answer::role_profile(&state.db.lock(), role_id);
    let (pass, (ws, provider)) = rt.block_on(crate::commands::pet::with_role_profile(profile, async {
        let conn = state.db.lock();
        (crate::commands::pet::service_pass(&conn, "chat_ai_profile", "chat:turn"), crate::commands::pet::chat_ledger(&conn))
    }));
    let (text, vision) = (pass.as_ref().map(|p| p.text_db(&state.db, ai::gateway::Deadline::Interactive)), pass.as_ref().map(|p| p.vision_db(&state.db)));
    // 답변 역할 = 챗 엔진 — 호출은 챗과 같이 `chat` 으로 센다(Q1·PLAN §4.3, 실행 횟수 상한은 `answer` 의 하루 실행 수가 따로).
    let text = ai::gateway::Counted::new(&text, &state.db, ws, provider, "chat", "chat:turn");
    let (run_id, out) = rt.block_on(Box::pin(answer::run_role(state, role_id, run_id, trigger, &text, &vision, &crate::repo::web_search::RealWeb)))?;
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "run_id": run_id, "status": out.status, "kind": "role" }));
    Ok(Outcome::of(&out.status))
}

/// 따로 도는 사용자 역할 한 번(W4). `prev` = 앞 단계 결과 묶음(X1, 질문 답변은 머리에만 놓여 받지 않는다). 반환: 결과(`after` 잇기 판정).
#[allow(clippy::too_many_arguments)]
fn run_role(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, ws: &str, automation_id: &str, run_id: Option<&str>, trigger: &str, brain_paused: bool, prev: Option<Vec<String>>) -> crate::error::AppResult<Outcome> {
    run_role_with(db, rt, ws, automation_id, run_id, trigger, brain_paused, prev, false, None)
}

#[allow(clippy::too_many_arguments)]
fn run_role_with(db: &Mutex<Connection>, rt: &tokio::runtime::Runtime, ws: &str, automation_id: &str, run_id: Option<&str>, trigger: &str, brain_paused: bool, prev: Option<Vec<String>>, dry_run: bool, limit: Option<usize>) -> crate::error::AppResult<Outcome> {
    let now = crate::util::now_iso();
    let refuse = |code: &str| -> crate::error::AppResult<Outcome> {
        if let Some(id) = run_id {
            runs::finish_run(&db.lock(), id, "failed", &Default::default(), Some(code), &serde_json::json!({ "dry_run": dry_run }), None, &now)?;
        }
        Ok(Outcome::NotRun)
    };
    if brain_paused {
        return refuse("brain_disabled");
    }
    // 질문 답변 역할(W5)은 자기 러너 — 챗 한 턴이지만 세컨드 브레인 스위치에 묶인다(Q1: 일시정지는 위에서, 노트북 꺼짐은 여기서). AppState 가 아직 없으면 기록을 실패로 닫는다.
    if answer::is_answer(&db.lock(), automation_id) {
        if !roles::notebook_on(&db.lock(), ws)? {
            return refuse("brain_off");
        }
        use tauri::Manager;
        let state = crate::events::app_handle().and_then(|a| a.try_state::<crate::commands::AppState>());
        let Some(state) = state else { return refuse("not_ready") };
        return run_answer(&state, rt, automation_id, run_id, trigger);
    }
    let kind: String = db.lock().query_row("SELECT kind FROM automations WHERE id=?1", [automation_id], |r| r.get(0)).unwrap_or_default();
    // 결과를 먼저 묶는다 — match 대상의 잠금 임시값은 match 끝까지 살아, 갈래 안의 db.lock() 이 교착한다(edition 2021).
    let creds = creds_for(&db.lock(), ws, automation_id);
    let (creds, pass) = match creds {
        Ok(c) => c,
        // 프로필 하루 한도(PLAN-2026-11-20 W2) — 오류가 아니라 그날 그 프로필 쉼: 실행 기록 코드만 남긴다(진단은 관문이 하루 1회).
        Err(e) if ai::gateway::is_profile_cap(&e) => return refuse(ai::gateway::PROFILE_CAP_CODE),
        Err(e) => {
            refuse("ai_unavailable")?;
            return Err(e);
        }
    };
    // 증표가 없으면(프라이버시 거절) `None` 전송기 — 러너가 모델을 부르기 전에 `ai_disabled` 로 멈춘다.
    let transport = pass.map(|p| p.text_db(db, ai::gateway::Deadline::Background));
    let clock = || crate::util::now_iso();
    let beat = || crate::diag::heartbeat("automation");
    let env = run::Env { db, transport: &transport, geo: &run::RealGeocoder, creds: &creds, clock: &clock, beat: &beat };
    let ctx = ai::call_log::CallCtx { op: Some("automation".to_string()), caller: Some("brain".to_string()), note_id: None, request_id: None };
    let outcome = if matches!(kind.as_str(), "summarize" | "rewrite") {
        rt.block_on(ai::call_log::with_call_ctx(ctx, nl_actions::run_with(&env, ws, automation_id, run_id, trigger, prev, dry_run, limit)))?
    } else {
        rt.block_on(ai::call_log::with_call_ctx(ctx, roles::run_batch_with(&env, ws, automation_id, run_id, trigger, prev)))?
    };
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "workspace_id": ws, "run_id": outcome.run_id, "status": outcome.status, "kind": "role" }));
    if outcome.newly_paused {
        crate::diag::warn("automation", "paused", "a role paused after repeated failures — fix the AI settings or run it manually to resume");
    }
    // 러너의 거부(통과 전·꺼짐·노트북 꺼짐·실려 감·이미 도는 중)는 실행이 아니다.
    let refused = matches!(outcome.error_code.as_deref(), Some("not_checked" | "disabled" | "brain_off" | "rides_tidy" | "already_running"));
    Ok(if refused { Outcome::NotRun } else { Outcome::of(&outcome.status) })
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
        crate::repo::automation::def::seed_defaults(&conn, "w", "2026-10-28T00:00:00Z").unwrap();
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
        // 7차 Z3: 예약 = 보고서 그룹 트리거(기본 매일 03:00) — 워커와 같은 판정(`repeat_due`) → 보고서 단계(`run_report_now`).
        let gid = crate::repo::automation::groups::kind_group(&conn, &ws, "report").unwrap().unwrap();
        let trigger: serde_json::Value = serde_json::from_str(&conn.query_row::<String, _, _>("SELECT trigger_json FROM automation_groups WHERE id=?1", [&gid], |r| r.get(0)).unwrap()).unwrap();
        let trigger = trigger.as_object().cloned().unwrap();
        let db = Mutex::new(conn);
        let now = chrono::NaiveDateTime::parse_from_str("2026-10-30 09:00", "%Y-%m-%d %H:%M").unwrap();
        let count = |db: &Mutex<Connection>| -> (i64, i64) {
            let c = db.lock();
            let runs_n = c.query_row("SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1", [&rid], |r| r.get(0)).unwrap();
            let notes_n = c.query_row("SELECT COUNT(*) FROM notes WHERE title LIKE '% 정돈 보고'", [], |r| r.get(0)).unwrap();
            (runs_n, notes_n)
        };
        let fire = |t: chrono::NaiveDateTime| {
            if repeat_due(&db, &rid, &trigger, t) {
                run_report_now(&db, &ws, &rid, None, "schedule", false).unwrap();
            }
        };
        fire(now);
        assert_eq!(count(&db), (1, 1));
        fire(now + chrono::Duration::minutes(1));
        assert_eq!(count(&db), (1, 1), "같은 슬롯은 한 번");
        assert_eq!(runs::state_of(&db.lock(), &ws, "report").unwrap().unwrap().schedule_watermark.as_deref(), Some("2026-10-30T03:00:00"));
    }

    fn group(id: &str, trigger_kind: &str, trigger: serde_json::Value, steps: &[&str]) -> crate::repo::automation::groups::Group {
        crate::repo::automation::groups::Group {
            id: id.into(),
            name: id.into(),
            trigger_kind: trigger_kind.into(),
            trigger,
            rank: 0,
            enabled: true,
            preset_id: None,
            preset_version: None,
            steps: steps.iter().map(|s| s.to_string()).collect(),
            rules: serde_json::json!({}),
        }
    }

    /// W5 G3 → V1a — 사슬은 저장 그룹의 step_no 차례: 이관이 깊이 우선(부모 먼저)으로 놓았으니 손자(c)가 순위상 앞서도 같은 주기에 b → c 로 닿는다.
    /// 머리가 안 돌면 단계도 안 돈다 · 중간 단계가 실패하면 뒤 단계는 멈춘다(V1a: 단계 n 은 단계 n−1 뒤 — 형제 `after`(d 도 a 뒤)는 이제 c 뒤다).
    /// 고리(저장 관문이 막지만 이관은 그대로 둔다 — 머리 x 의 트리거가 after_id)는 끝나고 아무것도 안 돈다.
    #[test]
    fn group_steps_run_in_step_order_after_the_head_and_stop_at_a_failed_step() {
        // 순위 c, b, d, a 를 이관한 그룹 = a,b,c,d (groups::plan 시험이 증명).
        let groups = [group("G", "repeat", serde_json::json!({}), &["a", "b", "c", "d"])];
        let mut order = vec![];
        let mut ran = std::collections::HashSet::new();
        walk_groups(&groups, &mut ran, &Default::default(), |_| Some("schedule"), |id, t, _| {
            order.push(format!("{id}:{t}"));
            true
        });
        assert_eq!(order, ["a:schedule", "b:after", "c:after", "d:after"], "부모 먼저, 손자도 같은 주기에");
        // X1 — 단계마다 앞 단계 id 가 넘어간다(입력 'prev' 의 결과 묶음 출처). 머리는 None. 머리가 이미 돌았으면([지금 실행] 그룹) 사슬만 잇는다.
        let mut prevs = vec![];
        let mut ran: std::collections::HashSet<String> = ["a".to_string()].into();
        walk_groups(&groups, &mut ran, &Default::default(), |_| None, |id, _, p| {
            prevs.push((id.to_string(), p.map(str::to_string)));
            true
        });
        assert_eq!(prevs, [("b".to_string(), Some("a".to_string())), ("c".into(), Some("b".into())), ("d".into(), Some("c".into()))]);
        let mut order = vec![];
        walk_groups(&groups, &mut Default::default(), &Default::default(), |_| None, |id, _, _| {
            order.push(id.to_string());
            true
        });
        assert!(order.is_empty(), "머리가 돌 차례가 아니면 단계도 안 돈다");
        let mut order = vec![];
        let mut ran = std::collections::HashSet::new();
        walk_groups(&groups, &mut ran, &Default::default(), |_| Some("schedule"), |id, _, _| {
            order.push(id.to_string());
            id != "b"
        });
        assert_eq!(order, ["a", "b"], "b 가 실패하면 c·d 는 멈춘다");
        // 수동으로 머리가 이미 돌았으면(ran) 판정 없이 사슬만 잇는다 — 같은 주기에 머리를 또 돌리지 않는다.
        let mut ran: std::collections::HashSet<String> = ["a".to_string()].into();
        let mut order = vec![];
        walk_groups(&groups, &mut ran, &Default::default(), |_| panic!("이미 돈 머리는 판정하지 않는다"), |id, _, _| {
            order.push(id.to_string());
            true
        });
        assert_eq!(order, ["b", "c", "d"]);
        let cyc = [group("X", "after", serde_json::json!({ "after_id": "y" }), &["x", "y"])];
        let mut order = vec![];
        walk_groups(&cyc, &mut Default::default(), &Default::default(), |_| Some("x"), |id, _, _| {
            order.push(id.to_string());
            true
        });
        assert!(order.is_empty(), "이관된 고리는 끝나고 돌지 않는다(예전과 같다)");
    }

    /// V1a — 그룹 트리거 "다른 그룹 끝나면"(after_group_id): 앞 그룹이 **끝까지** 돈 뒤에, 순위가 앞서도 기다려 같은 주기에 돈다. 앞 그룹이 중간에 멈추면 안 돈다.
    /// 꺼진 그룹은 판정하지 않는다. 정돈 그룹(정돈·실린 역할이 ran 으로 들어옴) 뒤에도 같은 규칙.
    #[test]
    fn an_after_group_waits_for_the_whole_previous_group_even_when_ranked_first() {
        let groups = [
            group("B", "after", serde_json::json!({ "after_group_id": "A" }), &["b1", "b2"]),
            group("A", "repeat", serde_json::json!({}), &["a1", "a2"]),
            group("C", "after", serde_json::json!({ "after_group_id": "B" }), &["c1"]),
        ];
        let mut order = vec![];
        let done = walk_groups(&groups, &mut Default::default(), &Default::default(), |g| (g.id == "A").then_some("schedule"), |id, t, _| {
            order.push(format!("{id}:{t}"));
            true
        });
        assert_eq!(order, ["a1:schedule", "a2:after", "b1:after", "b2:after", "c1:after"]);
        assert_eq!(done.len(), 3);
        let mut order = vec![];
        walk_groups(&groups, &mut Default::default(), &Default::default(), |g| (g.id == "A").then_some("schedule"), |id, _, _| {
            order.push(id.to_string());
            id != "a2"
        });
        assert_eq!(order, ["a1", "a2"], "앞 그룹이 끝나지 않으면 뒤 그룹은 안 돈다");
        let mut off = groups.clone();
        off[1].enabled = false;
        let mut order = vec![];
        walk_groups(&off, &mut Default::default(), &Default::default(), |_| Some("schedule"), |id, _, _| {
            order.push(id.to_string());
            true
        });
        assert!(order.is_empty(), "꺼진 앞 그룹 → 아무것도 안 돈다");
        // 정돈 그룹: 정돈(T)·실린 역할(r)이 ran 으로 들어오면 뒤 단계(x)와 "정돈 끝나면" 그룹이 잇는다.
        let tidy = [group("TG", "repeat", serde_json::json!({ "setting": "brain_tidy" }), &["T", "r", "x"]), group("W", "after", serde_json::json!({ "after_group_id": "TG" }), &["w"])];
        let mut ran: std::collections::HashSet<String> = ["T".to_string(), "r".to_string()].into();
        let mut order = vec![];
        walk_groups(&tidy, &mut ran, &Default::default(), |_| None, |id, _, _| {
            order.push(id.to_string());
            true
        });
        assert_eq!(order, ["x", "w"]);
    }

    /// X2 — "다른 그룹 끝나면"의 `on`: ok(기본) = 앞 그룹 모든 단계 ok · fail = failed·partial(어느 단계든, 밖에서 돈 머리 포함) · done = 어느 쪽이든.
    /// partial 단계 뒤 사슬은 그대로 잇는다(그룹 안 동작은 지금과 같다).
    #[test]
    fn after_groups_follow_the_previous_groups_outcome() {
        let groups = [
            group("A", "repeat", serde_json::json!({}), &["a1", "a2"]),
            group("OK", "after", serde_json::json!({ "after_group_id": "A" }), &["ok"]),
            group("F", "after", serde_json::json!({ "after_group_id": "A", "on": "fail" }), &["f"]),
            group("D", "after", serde_json::json!({ "after_group_id": "A", "on": "done" }), &["d"]),
        ];
        let walk = |a1: Outcome, a2: Outcome, bad: &[&str]| -> Vec<String> {
            let mut order = vec![];
            let bad: std::collections::HashSet<String> = bad.iter().map(|s| s.to_string()).collect();
            let head = |g: &crate::repo::automation::groups::Group| (g.id == "A").then_some("schedule");
            walk_groups(&groups, &mut Default::default(), &bad, head, |id, _, _| {
                order.push(id.to_string());
                match id {
                    "a1" => a1,
                    "a2" => a2,
                    _ => Outcome::Ok,
                }
            });
            order
        };
        assert_eq!(walk(Outcome::Ok, Outcome::Ok, &[]), ["a1", "a2", "ok", "d"]);
        assert_eq!(walk(Outcome::Ok, Outcome::Partial, &[]), ["a1", "a2", "ok", "f", "d"], "partial = ok(지금 동작)·fail 둘 다");
        assert_eq!(walk(Outcome::Partial, Outcome::Ok, &[]), ["a1", "a2", "ok", "f", "d"], "partial 단계 뒤 사슬은 잇는다");
        assert_eq!(walk(Outcome::Ok, Outcome::NotRun, &[]), ["a1", "a2"], "돌지 못한 단계 = 끝나지 않음 — fail 도 아니다");
        assert_eq!(walk(Outcome::Failed, Outcome::Ok, &[]), ["a1", "f", "d"], "실패하면 사슬은 멈추고 fail·done 이 잇는다");
        // 밖에서 실패한 머리(예약 정돈·보고서) — 다시 돌리지도 판정하지도 않고 결과만 본다.
        assert_eq!(walk(Outcome::Ok, Outcome::Ok, &["a1"]), ["f", "d"]);
    }

    /// W5 G5 — [전체 실행]: 켜진 최상위 줄만(정돈 → 따로 도는 사용자 역할 → 보고서), 실려 가는·"완료 후"·꺼진 줄은 빠지고, 노트북 스위치가 꺼지면 거부.
    #[test]
    fn run_all_queues_only_enabled_top_level_rows_in_order() {
        let (mut conn, ws) = report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let _ = material;
        let save = |conn: &Connection, name: &str, trigger_kind: &str, trigger: serde_json::Value, scope: serde_json::Value| {
            let inp = crate::repo::automation::def::SaveInput {
                workspace_id: ws.clone(),
                kind: "meta".into(),
                name: name.into(),
                trigger_kind: trigger_kind.into(),
                trigger,
                scope,
                result: serde_json::json!({}),
                config: serde_json::json!({ "fields": ["tags"] }),
                grade_overrides: serde_json::json!({}),
                ..Default::default()
            };
            let id = crate::repo::automation::def::save(conn, &inp, "2026-11-11T00:00:00Z").unwrap();
            roles::set_enabled(conn, &id, true).unwrap();
            run::tests::pass_group_of(conn, &id);
            id
        };
        let standalone = save(&conn, "따로", "manual", serde_json::json!({}), serde_json::json!({ "roles": ["material"] }));
        let child = save(&conn, "뒤에", "after", serde_json::json!({ "after_id": standalone }), serde_json::json!({ "roles": ["material"] }));
        let riding = save(&conn, "실림", "arrive", serde_json::json!({}), serde_json::json!({ "roles": ["source"] }));
        let off = save(&conn, "꺼짐", "manual", serde_json::json!({}), serde_json::json!({ "roles": ["material"] }));
        roles::set_enabled(&conn, &off, false).unwrap();
        let (tidy, report_id) = (runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id, runs::state_of(&conn, &ws, "report").unwrap().unwrap().id);
        let (reqs, skipped, _) = plan_run_all(&conn, &ws).unwrap();
        let ids: Vec<Option<String>> = reqs.iter().map(|r| r.automation_id.clone()).collect();
        assert_eq!(ids, vec![Some(tidy.clone()), Some(standalone.clone()), Some(report_id.clone())], "정돈(머리 = 분류 단계) → 따로 도는 역할 → 보고서 (child {child}, riding {riding}, off {off} 제외)");
        assert_eq!(skipped, 0);
        assert!(reqs.iter().all(|r| runs::get_run(&conn, &r.run_id).unwrap().trigger == "manual"), "실행 기록은 미리 만들어 둔다");
        // W1 ③ — 켜졌지만 한 번도 검사하지 않은 액션은 건너뛰고 개수를 돌려준다(요청·실행 기록 0).
        let inp = crate::repo::automation::def::SaveInput { workspace_id: ws.clone(), kind: "meta".into(), name: "미검사".into(), condition: "미검사".into(), trigger_kind: "manual".into(), trigger: serde_json::json!({}), scope: serde_json::json!({ "roles": ["material"] }), result: serde_json::json!({}), config: serde_json::json!({ "fields": ["tags"] }), grade_overrides: serde_json::json!({}), ..Default::default() };
        let unchecked = crate::repo::automation::def::save(&conn, &inp, "2026-11-11T00:00:00Z").unwrap();
        roles::set_enabled(&conn, &unchecked, true).unwrap();
        let (reqs2, _, skipped_unchecked) = plan_run_all(&conn, &ws).unwrap();
        assert_eq!((reqs2.len(), skipped_unchecked), (reqs.len(), 1), "미검사 액션만 빠지고 개수가 온다");
        assert!(reqs2.iter().all(|r| r.automation_id.as_deref() != Some(unchecked.as_str())));
        conn.execute("DELETE FROM automations WHERE id=?1", [&unchecked]).unwrap();
        // 꺼진 정돈 줄은 빠지고, 노트북 스위치가 꺼지면 거부.
        crate::repo::automation::def::set_brain_enabled(&conn, &ws, false).unwrap();
        let (reqs, ..) = plan_run_all(&conn, &ws).unwrap();
        assert_eq!(reqs.iter().map(|r| r.automation_id.clone()).collect::<Vec<_>>(), vec![Some(standalone)], "정돈·보고서 줄이 꺼졌다");
        crate::repo::automation::brain::disable(&conn, &ws).unwrap();
        assert!(plan_run_all(&conn, &ws).is_err());
        let _ = &mut conn;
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
