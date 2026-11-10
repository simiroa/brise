// Commands: folder_set_auto_role · brain_* (specs/commands/automation.yaml) — 세컨드 브레인 M1 W3. Thin Tauri IPC wrappers
// over repo::folders / repo::automation::brain. 전부 http:false.
use super::AppState;
use crate::error::{AppError, AppResult};
use crate::models::Folder;
use crate::repo::automation::chat_signals;
use crate::repo::automation::brain::{self, BrainSummary, BrainEnableResult, BrainStatus};
use crate::repo::automation::journal::{self, UndoReport};
use crate::repo::automation::runs::{self, BrainRun};
use crate::repo::folders;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct BrainOkResult {
    pub ok: bool,
}

// sync-ok: 폴더 한 행 갱신 + 위키 유일성 조회뿐
#[tauri::command(rename_all = "snake_case")]
pub fn folder_set_auto_role(state: State<AppState>, folder_id: String, role: Option<String>) -> AppResult<Folder> {
    let conn = state.db.lock();
    folders::set_auto_role(&conn, &folder_id, role.as_deref())
}

// sync-ok: COUNT 몇 개(상태 줄) — 인덱스를 타는 작은 쿼리
#[tauri::command(rename_all = "snake_case")]
pub fn brain_status(state: State<AppState>, workspace_id: String) -> AppResult<BrainStatus> {
    let conn = state.db.lock();
    brain::status(&conn, &workspace_id)
}

// sync-ok: 설정 한 칸 + 인덱스를 타는 EXISTS 한 번
#[tauri::command(rename_all = "snake_case")]
pub fn brain_note_role(state: State<AppState>, note_id: String) -> AppResult<serde_json::Value> {
    let (index, stalled) = crate::automation::report::note_role(&state.db.lock(), &note_id)?;
    Ok(serde_json::json!({ "index": index, "stalled": stalled }))
}

// sync-ok: 한 노트의 섹션 UPDATE 한 번 — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_summary_resume(state: State<AppState>, note_id: String) -> AppResult<serde_json::Value> {
    let resumed = crate::automation::report::resume_summary(&state.db.lock(), &note_id)?;
    Ok(serde_json::json!({ "resumed": resumed }))
}

// sync-ok: 한 번의 짧은 트랜잭션(폴더 4개 이하 + 노트 1개) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_enable(state: State<AppState>, workspace_id: String) -> AppResult<BrainEnableResult> {
    let mut conn = state.db.lock();
    let result = brain::enable(&mut conn, &workspace_id)?;
    // 새로 만든 폴더·목차 노트가 트리에 뜨도록 — 노트 변경 신호 하나(워커가 아니라 사용자 행동이라 ambient origin).
    crate::events::publish(Some(&result.wiki_index_note_id), true);
    Ok(result)
}

// sync-ok: 정의 상태 칸 갱신 한 문장
#[tauri::command(rename_all = "snake_case")]
pub fn brain_disable(state: State<AppState>, workspace_id: String) -> AppResult<BrainOkResult> {
    let conn = state.db.lock();
    brain::disable(&conn, &workspace_id)?;
    Ok(BrainOkResult { ok: true })
}

#[derive(Serialize)]
pub struct AutomationSaveResult {
    pub id: String,
}

/// 역할 저장 관문(PLAN-2026-11-10-brain-roles W1, 0-B6·0-B7) — 레지스트리 검증 · 등급은 조이기만 · 순환 거부(`repo::automation::def::save`).
/// 원격(sync-HTTP)은 자동 실행을 만들 수 없다 — http:false 이고, 혹시 디스패치에 실려도 여기서 한 번 더 거부한다(settings_set 의 예약 거부와 같은 규칙).
// sync-ok: 노트북 역할 몇 행 + 역할 폴더 목록 읽기 → 한두 행 쓰기 — 모델·네트워크 없음
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub fn automation_save(
    state: State<AppState>,
    workspace_id: String,
    id: Option<String>,
    kind: String,
    name: String,
    instruction: Option<String>,
    condition: Option<String>,
    trigger_kind: String,
    trigger: Option<serde_json::Value>,
    scope: Option<serde_json::Value>,
    result: Option<serde_json::Value>,
    config: Option<serde_json::Value>,
    grade_overrides: Option<serde_json::Value>,
    rank: Option<i64>,
    model: Option<String>,
) -> AppResult<AutomationSaveResult> {
    if crate::events::is_remote_call() {
        return Err(AppError::Validation("automation_save: roles cannot be changed over the remote API".to_string()));
    }
    let obj = |v: Option<serde_json::Value>| v.unwrap_or_else(|| serde_json::json!({}));
    let conn = state.db.lock();
    // 고칠 때 순위를 안 보내면 지금 순위 그대로(폼의 재시도·순위를 모르는 호출자가 역할을 맨 위로 끌어올리지 않게).
    let rank = match (rank, &id) {
        (Some(r), _) => r,
        (None, Some(existing)) => {
            use rusqlite::OptionalExtension;
            conn.query_row("SELECT rank FROM automations WHERE id=?1", [existing], |r| r.get(0)).optional().map_err(crate::error::db)?.unwrap_or(0)
        }
        (None, None) => 0,
    };
    let input = crate::repo::automation::def::SaveInput {
        workspace_id,
        id,
        kind,
        name,
        instruction: instruction.unwrap_or_default(),
        condition: condition.unwrap_or_default(),
        trigger_kind,
        trigger: obj(trigger),
        scope: obj(scope),
        result: obj(result),
        config: obj(config),
        grade_overrides: obj(grade_overrides),
        rank,
        model,
    };
    let id = crate::repo::automation::def::save(&conn, &input, &crate::util::now_iso())?;
    Ok(AutomationSaveResult { id })
}

fn refuse_remote(cmd: &str) -> AppResult<()> {
    if crate::events::is_remote_call() {
        return Err(AppError::Validation(format!("{cmd}: roles cannot be changed over the remote API")));
    }
    Ok(())
}

#[derive(Serialize)]
pub struct BrainSourceResult {
    pub folder_id: Option<String>,
}

/// 원천 폴더 보장(W4 후속) — 빈 채로 시작한 노트북에서 받은편지함 범위 역할을 만들 때. `brain_enable` 과 같은 한 걸음(`brain::ensure_source_folder`).
// sync-ok: 폴더 역할 한 칸 쓰기(한 트랜잭션)
#[tauri::command(rename_all = "snake_case")]
pub fn brain_ensure_source(state: State<AppState>, workspace_id: String) -> AppResult<BrainSourceResult> {
    refuse_remote("brain_ensure_source")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let folder_id = brain::ensure_source_folder(&tx, &workspace_id)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(BrainSourceResult { folder_id })
}

#[derive(Serialize)]
pub struct AutomationListResult {
    pub roles: Vec<crate::automation::roles::RoleRow>,
    /// 이 노트북의 기본 정돈이 꺼져 있다(또는 없다) — 사용자 역할은 켜짐과 무관하게 멈춰 있다.
    pub paused: bool,
}

/// 이 노트북의 사용자 역할(옮기기·메타) 목록, 순위순 — 브레인 화면 역할 목록(W4). 기본 역할(정돈·보고서)은 빠진다.
// sync-ok: 역할 몇 행 + 범위 폴더 역할 판정
#[tauri::command(rename_all = "snake_case")]
pub fn automation_list(state: State<AppState>, workspace_id: String) -> AppResult<AutomationListResult> {
    let conn = state.db.lock();
    Ok(AutomationListResult { roles: crate::automation::roles::list(&conn, &workspace_id)?, paused: !crate::automation::roles::notebook_on(&conn, &workspace_id)? })
}

/// 사용자 역할 켜기/끄기(행별 켜짐, 0-B4 의 유일한 저장 스위치). 기본 역할은 브레인 스위치로만.
// sync-ok: 한 행 갱신
#[tauri::command(rename_all = "snake_case")]
pub fn automation_set_enabled(state: State<AppState>, id: String, enabled: bool) -> AppResult<BrainOkResult> {
    refuse_remote("automation_set_enabled")?;
    crate::automation::roles::set_enabled(&state.db.lock(), &id, enabled)?;
    Ok(BrainOkResult { ok: true })
}

/// 사용자 역할 지우기 — 실행 기록·원장은 함께 지워지고(FK), 저널(되돌리기)은 run_id 로 남는다.
// sync-ok: 한 행 삭제 + 대기 제안 정리
#[tauri::command(rename_all = "snake_case")]
pub fn automation_delete(state: State<AppState>, id: String) -> AppResult<BrainOkResult> {
    refuse_remote("automation_delete")?;
    crate::automation::roles::delete(&state.db.lock(), &id)?;
    Ok(BrainOkResult { ok: true })
}

/// 끌어서 순위 바꾸기 — 받은 순서대로 rank 0, 1, 2….
// sync-ok: 역할 몇 행 갱신
#[tauri::command(rename_all = "snake_case")]
pub fn automation_reorder(state: State<AppState>, workspace_id: String, ids: Vec<String>) -> AppResult<BrainOkResult> {
    refuse_remote("automation_reorder")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    crate::automation::roles::reorder(&tx, &workspace_id, &ids)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(BrainOkResult { ok: true })
}

/// 저장 전 미리보기 — 범위 안 지금 노트 수와 [지금 한 번 돌리기]의 예상 모델 호출 수.
// sync-ok: 범위 폴더의 노트 id 목록 + 태그 확인
#[tauri::command(rename_all = "snake_case")]
pub fn automation_scope_preview(state: State<AppState>, workspace_id: String, scope: serde_json::Value) -> AppResult<crate::automation::roles::ScopePreview> {
    crate::automation::roles::preview(&state.db.lock(), &workspace_id, &scope)
}

#[derive(Serialize)]
pub struct BrainRunNowResult {
    pub run_id: String,
}

#[derive(Serialize)]
pub struct BrainRunsResult {
    pub runs: Vec<BrainRun>,
}

/// "지금 정돈" — 실행 기록을 만들고 큐에 넣은 뒤 워커를 깨우고 **바로 돌아온다**(R13).
// sync-ok: 실행 기록 한 행 삽입 + 큐 push + try_send — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub fn brain_run_now(
    state: State<AppState>,
    workspace_id: String,
    dry_run: Option<bool>,
    limit: Option<i64>,
    automation_id: Option<String>,
    include_existing: Option<bool>,
) -> AppResult<BrainRunNowResult> {
    let dry_run = dry_run.unwrap_or(false);
    // 사용자 역할의 [지금 실행](W4) — 정돈에 실리는 역할은 정돈 한 번으로, 따로 도는 역할은 그 역할 한 번으로. `include_existing` = 범위 안 기존 노트도(기준선 지움).
    if let Some(aid) = automation_id {
        refuse_remote("brain_run_now")?;
        let conn = state.db.lock();
        // 질문 답변 역할(W5)은 챗 한 턴 — 정돈 켜짐과 무관하고, 활성 노트북의 것만 돈다(엔진이 활성 노트북으로 돈다).
        if crate::automation::answer::is_answer(&conn, &aid) {
            let on: bool = conn.query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [&aid], |r| r.get::<_, i64>(0)).map_err(crate::error::db)? != 0;
            if !on {
                return Err(AppError::Validation("this role is off — turn it on first".to_string()));
            }
            if crate::repo::pet::active_workspace(&conn)? != workspace_id {
                return Err(AppError::Validation("an answer role runs in the notebook that is open — switch to its notebook first".to_string()));
            }
            let run_id = runs::create_run(&conn, &aid, "manual", false, &crate::util::now_iso())?;
            drop(conn);
            crate::automation::enqueue(crate::automation::RunRequest { workspace_id, run_id: run_id.clone(), dry_run: false, limit: None, automation_id: Some(aid) });
            crate::automation::wake();
            return Ok(BrainRunNowResult { run_id });
        }
        let role = crate::automation::roles::load(&conn, &workspace_id, false)?.into_iter().find(|r| r.id == aid).ok_or_else(|| AppError::NotFound(format!("role not found: {aid}")))?;
        let on: bool = conn.query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [&aid], |r| r.get::<_, i64>(0)).map_err(crate::error::db)? != 0;
        if !on {
            return Err(AppError::Validation("this role is off — turn it on first".to_string()));
        }
        if !crate::automation::roles::notebook_on(&conn, &workspace_id)? {
            return Err(AppError::Validation("roles are paused while tidy is off for this notebook — turn the second brain on first".to_string()));
        }
        if include_existing.unwrap_or(false) {
            crate::automation::roles::clear_baseline(&conn, &aid)?;
        }
        if !role.rides_tidy {
            let run_id = runs::create_run(&conn, &aid, "manual", false, &crate::util::now_iso())?;
            drop(conn);
            crate::automation::enqueue(crate::automation::RunRequest { workspace_id, run_id: run_id.clone(), dry_run: false, limit: None, automation_id: Some(aid) });
            crate::automation::wake();
            return Ok(BrainRunNowResult { run_id });
        }
    }
    let limit = match limit {
        Some(n) if !(1..=30).contains(&n) => return Err(AppError::Validation("limit must be 1..=30".to_string())),
        Some(n) => Some(n as usize),
        None => None,
    };
    let run_id = {
        let conn = state.db.lock();
        let st = runs::state_of(&conn, &workspace_id, "tidy")?.filter(|s| s.enabled).ok_or_else(|| AppError::Validation("brain is not enabled for this notebook".to_string()))?;
        runs::create_run(&conn, &st.id, "manual", dry_run, &crate::util::now_iso())?
    };
    crate::automation::enqueue(crate::automation::RunRequest { workspace_id, run_id: run_id.clone(), dry_run, limit, automation_id: None });
    crate::automation::wake();
    Ok(BrainRunNowResult { run_id })
}

// sync-ok: 인덱스를 타는 작은 목록(최대 200행, plan 본문 제외)
#[tauri::command(rename_all = "snake_case")]
pub fn brain_runs_list(state: State<AppState>, workspace_id: String, limit: Option<i64>, surface: Option<String>) -> AppResult<BrainRunsResult> {
    let surface = surface.unwrap_or_else(|| "brain".to_string());
    if !matches!(surface.as_str(), "brain" | "collect") {
        return Err(AppError::Validation("surface must be 'brain' or 'collect'".to_string()));
    }
    let conn = state.db.lock();
    Ok(BrainRunsResult { runs: runs::list_runs(&conn, &workspace_id, &surface, limit.unwrap_or(20))? })
}

// sync-ok: 실행 한 행 조회
#[tauri::command(rename_all = "snake_case")]
pub fn brain_run_get(state: State<AppState>, run_id: String) -> AppResult<BrainRun> {
    let conn = state.db.lock();
    runs::get_run(&conn, &run_id)
}

/// 실행 하나(또는 그 안의 노트 몇 개)를 되돌린다 — 저널 역순, 항목마다 현재 상태가 쓴 직후와 같을 때만(R14).
// sync-ok: 저널 줄마다 작은 쓰기 몇 번(수십 줄) — 모델·네트워크 없음. 사용자가 누르는 일회성 행동
#[tauri::command(rename_all = "snake_case")]
pub fn brain_run_undo(state: State<AppState>, run_id: String, note_ids: Option<Vec<String>>) -> AppResult<UndoReport> {
    let mut conn = state.db.lock();
    let report = journal::undo(&mut conn, &run_id, note_ids.as_deref(), &crate::util::now_iso())?;
    if report.undone > 0 {
        crate::events::publish(None, false);
    }
    Ok(report)
}

#[derive(serde::Serialize)]
pub struct ReviewDoneResult {
    pub ok: bool,
}

// sync-ok: 이벤트 한 줄 쓰기
#[tauri::command(rename_all = "snake_case")]
pub fn brain_review_done(state: State<AppState>, note_id: String) -> AppResult<ReviewDoneResult> {
    let conn = state.db.lock();
    let ws: String = conn
        .query_row("SELECT f.workspace_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", [&note_id], |r| r.get(0))
        .map_err(|_| AppError::NotFound(format!("note not found: {note_id}")))?;
    crate::automation::report::review_done(&conn, &ws, &note_id, &crate::util::now_iso())?;
    Ok(ReviewDoneResult { ok: true })
}

#[derive(serde::Serialize)]
pub struct TopicMergeResult {
    pub run_id: String,
}

// sync-ok: 주제 두 개의 섹션 몇 개·링크·별명 쓰기(한 트랜잭션) + 휴지통 한 번
#[tauri::command(rename_all = "snake_case")]
pub fn brain_topic_merge(state: State<AppState>, keep_id: String, drop_id: String) -> AppResult<TopicMergeResult> {
    let mut conn = state.db.lock();
    let ws_of = |id: &str| -> AppResult<String> {
        conn.query_row("SELECT f.workspace_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1 AND n.deleted_at IS NULL", [id], |r| r.get(0))
            .map_err(|_| crate::error::AppError::NotFound(format!("topic not found: {id}")))
    };
    let ws = ws_of(&keep_id)?;
    if ws_of(&drop_id)? != ws {
        return Err(crate::error::AppError::Validation("topics must be in the same notebook".into()));
    }
    for id in [&keep_id, &drop_id] {
        if !crate::automation::wiki::load_topic(&conn, id)?.is_some_and(|t| t.has_roles) {
            return Err(crate::error::AppError::Validation(format!("not a wiki topic: {id}")));
        }
    }
    let tidy = crate::repo::automation::runs::state_of(&conn, &ws, "tidy")?.ok_or_else(|| crate::error::AppError::Validation("brain is not enabled for this notebook".into()))?;
    let now = crate::util::now_iso();
    let run_id = crate::repo::automation::runs::create_run(&conn, &tidy.id, "manual", false, &now)?;
    crate::automation::merge::merge_topics(&mut conn, &run_id, None, &keep_id, &drop_id, &now)?; // 사람이 누른 병합 — 활동 행은 사람
    crate::repo::automation::runs::finish_run(&conn, &run_id, "ok", &Default::default(), None, &serde_json::json!({ "kind": "topic_merge", "keep_id": keep_id, "drop_id": drop_id }), None, &now)?;
    drop(conn);
    crate::events::publish(None, false);
    Ok(TopicMergeResult { run_id })
}

// sync-ok: 저널 한 번 훑기(30일치) + COUNT 하나
#[tauri::command(rename_all = "snake_case")]
pub fn brain_digest(state: State<AppState>, workspace_id: String, since: String) -> AppResult<BrainSummary> {
    let conn = state.db.lock();
    brain::summary(&conn, &workspace_id, &since)
}

/// 브리프 제안 덱 — 확인 필요·합치기·지침 제안을 현재 상태로(읽기 전용, 세 종류 정의는 `report::proposals`).
// sync-ok: 인덱스를 타는 읽기 몇 번(확인 필요 100행 상한 + 최근 정돈 14회 JSON + 보고서 1행)
#[tauri::command(rename_all = "snake_case")]
pub fn brain_proposals(state: State<AppState>, workspace_id: String) -> AppResult<crate::automation::report::Proposals> {
    let conn = state.db.lock();
    crate::automation::report::proposals(&conn, &workspace_id, &crate::util::now_iso())
}

/// 클립보드·화면 저장으로 들어온 노트에 오염 표식(R4)을 찍는다 — 프런트 저장 경로(petBridgeShared)가 저장 직후 부른다.
// sync-ok: 노트 한 행 UPDATE
#[tauri::command(rename_all = "snake_case")]
pub fn note_mark_collected(state: State<AppState>, note_id: String) -> AppResult<BrainOkResult> {
    let conn = state.db.lock();
    let exists: bool = conn.query_row("SELECT 1 FROM notes WHERE id=?1", [&note_id], |_| Ok(true)).ok().unwrap_or(false);
    if !exists {
        return Err(AppError::NotFound(format!("note not found: {note_id}")));
    }
    crate::repo::notes::mark_tainted(&conn, &note_id, "collected")?;
    Ok(BrainOkResult { ok: true })
}

#[derive(Serialize)]
pub struct ChatDecisionSaveResult {
    pub note_id: String,
}

/// 결정 노트 섹션의 ai_origin — 되돌리기가 이 표식이 있는 노트만 지운다.
const CHAT_DECISION_ORIGIN: &str = "chat_decision";
/// 결정 노트 태그(GRILL-2026-10-30 Q5). 데이터 값이라 로케일을 따르지 않는다(역할 폴더 이름과 같은 규칙).
const CHAT_DECISION_TAG: &str = "결정";

/// 챗 "결정으로 남기기"(PLAN-2026-10-30 W5) — 기록 폴더 새 노트 + 태그·대표 날짜 + 근거 링크. 쓰기는 plan_apply 한 관문.
// sync-ok: 노트 1개 + 링크 몇 개의 짧은 트랜잭션들 — 모델·네트워크 없음. 사용자가 누르는 일회성 행동
#[tauri::command(rename_all = "snake_case")]
pub fn chat_decision_save(
    state: State<AppState>,
    title: String,
    body_md: String,
    year: i64,
    month: i64,
    day: i64,
    evidence_note_ids: Option<Vec<String>>,
) -> AppResult<ChatDecisionSaveResult> {
    let mut conn = state.db.lock();
    chat_decision_save_inner(&mut conn, &title, &body_md, (year, month, day), evidence_note_ids.unwrap_or_default())
}

pub fn chat_decision_save_inner(
    conn: &mut rusqlite::Connection,
    title: &str,
    body_md: &str,
    (year, month, day): (i64, i64, i64),
    evidence: Vec<String>,
) -> AppResult<ChatDecisionSaveResult> {
    use crate::repo::ai::plan_apply::{
        apply_actions, Actor, AiPlanAction, AiPlanActionKind, AiPlanActionPayload, AiPlanActionResult, AiPlanActionStatus, AiPlanScope,
    };
    let (title, body_md) = (title.trim(), body_md.trim());
    if title.is_empty() || body_md.is_empty() {
        return Err(AppError::Validation("chat_decision_save: title and body are required".to_string()));
    }
    let ws = folders::active_workspace_id(conn)?;
    let folder = brain::folder_with_role(conn, &ws, "record")?
        .ok_or_else(|| AppError::Validation("second brain is off for this notebook (no record folder)".to_string()))?;
    let exec = crate::util::new_id();
    let now = crate::util::now_iso;
    let failed = |r: &[AiPlanActionResult]| {
        r.iter().find(|x| matches!(x.status, AiPlanActionStatus::Failed)).and_then(|x| x.error.clone())
    };
    let create = AiPlanAction {
        action_id: "create".to_string(),
        kind: AiPlanActionKind::CreateNote,
        payload: AiPlanActionPayload {
            folder_id: Some(folder.clone()),
            title: Some(title.to_string()),
            body_md: Some(body_md.to_string()),
            ..Default::default()
        },
    };
    let scope = AiPlanScope::hydrate(conn, &[], vec![folder.clone()])?;
    let res = apply_actions(conn, &ws, &scope, &exec, vec![create], &Actor::User, &now)?;
    if let Some(e) = failed(&res) {
        return Err(AppError::Validation(e));
    }
    let note_id = res
        .first()
        .and_then(|r| r.note_id.clone())
        .ok_or_else(|| AppError::Db("chat_decision_save: no note id".to_string()))?;
    conn.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", rusqlite::params![CHAT_DECISION_ORIGIN, note_id])
        .map_err(crate::error::db)?;

    // 근거 노트는 지워졌거나 다른 노트북이면 조용히 뺀다 — 결정 자체는 남긴다(링크는 부가).
    let evidence: Vec<String> = evidence
        .into_iter()
        .filter(|id| id != &note_id)
        .filter(|id| {
            conn.query_row(
                "SELECT 1 FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1 AND n.deleted_at IS NULL AND f.workspace_id=?2",
                rusqlite::params![id, ws],
                |_| Ok(()),
            )
            .is_ok()
        })
        .collect();
    let mut ids = vec![note_id.clone()];
    ids.extend(evidence.iter().cloned());
    let scope = AiPlanScope::hydrate(conn, &ids, vec![folder])?;
    let mut actions = vec![AiPlanAction {
        action_id: "meta".to_string(),
        kind: AiPlanActionKind::SetMeta,
        payload: AiPlanActionPayload {
            note_id: Some(note_id.clone()),
            tags: Some(vec![CHAT_DECISION_TAG.to_string()]),
            year: Some(year),
            month: Some(month),
            day: Some(day),
            ..Default::default()
        },
    }];
    for (i, to) in evidence.iter().enumerate() {
        actions.push(AiPlanAction {
            action_id: format!("link-{i}"),
            kind: AiPlanActionKind::LinkNotes,
            payload: AiPlanActionPayload { note_id: Some(note_id.clone()), to_note_id: Some(to.clone()), ..Default::default() },
        });
    }
    let res = apply_actions(conn, &ws, &scope, &exec, actions, &Actor::User, &now)?;
    if let Some(e) = failed(&res) {
        // 노트는 이미 있다 — 링크·태그 실패는 기록만(되돌리기 토스트가 노트째 지울 수 있다).
        crate::diag::warn("chat", "decision_meta_failed", e);
    }
    Ok(ChatDecisionSaveResult { note_id })
}

/// 되돌리기 — chat_decision 이 만든 노트만 영구 삭제(링크 첨부·이 노트를 가리키던 링크까지 원상).
// sync-ok: 노트 1개 삭제 트랜잭션
#[tauri::command(rename_all = "snake_case")]
pub fn chat_decision_undo(state: State<AppState>, note_id: String) -> AppResult<BrainOkResult> {
    let mut conn = state.db.lock();
    chat_decision_undo_inner(&mut conn, &state.data_dir, &note_id)
}

pub fn chat_decision_undo_inner(conn: &mut rusqlite::Connection, data_dir: &std::path::Path, note_id: &str) -> AppResult<BrainOkResult> {
    let ours: bool = conn
        .query_row(
            "SELECT 1 FROM sections WHERE note_id=?1 AND ai_origin=?2 LIMIT 1",
            rusqlite::params![note_id, CHAT_DECISION_ORIGIN],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !ours {
        return Err(AppError::Validation("chat_decision_undo: not a chat decision note".to_string()));
    }
    crate::repo::notes::purge(conn, data_dir, note_id)?;
    crate::events::publish(None, false);
    Ok(BrainOkResult { ok: true })
}

// ── W7 교정 신호(PLAN-2026-10-30) ─────────────────────────────────────────────────────────────

/// 챗 교정 신호 한 개(👎+이유·재생성·결정 되돌림 …) — 개선 로그에 종류·이유·id 만. 본문·제목 금지.
// sync-ok: 로그 행 몇 개 INSERT
#[tauri::command(rename_all = "snake_case")]
pub fn chat_signal_log(state: State<AppState>, kind: String, reason: Option<String>, note_ids: Option<Vec<String>>, key: Option<String>) -> AppResult<BrainOkResult> {
    // 프런트(IPC·폰)가 낼 수 있는 신호만 — loop_cap·tool_fail·rule_add·rule_suggest 는 Rust 가 직접 남긴다(위조 금지).
    if !IPC_CHAT_SIGNAL_KINDS.contains(&kind.as_str()) {
        return Err(AppError::Validation(format!("chat signal not loggable from the client: {kind}")));
    }
    // 👎 는 근거 노트마다 한 행 — 근거 카드 상한만큼만 받는다(한 번의 호출이 행을 무한정 만들지 못하게).
    let mut note_ids = note_ids.unwrap_or_default();
    note_ids.truncate(crate::repo::pet::PET_META_HITS_CAP);
    let conn = state.db.lock();
    let ws = folders::active_workspace_id(&conn)?;
    let extra = key.map(|k| serde_json::json!({ "key": k }));
    chat_signals::log_in(&conn, &ws, &kind, reason.as_deref(), &note_ids, extra, &crate::util::now_iso())?;
    Ok(BrainOkResult { ok: true })
}

/// `chat_signal_log` 로 받는 종류 — 실제 호출부(SidebarChat 👎·useChatTurn 다시 생성·chatDecision 되돌리기·ReportModal 무시).
const IPC_CHAT_SIGNAL_KINDS: [&str; 4] = ["chat_down", "chat_regen", "decision_undo", "rule_dismiss"];

#[cfg(test)]
mod chat_signal_kind_tests {
    use super::*;

    #[test]
    fn client_loggable_kinds_are_known_and_exclude_rust_only_signals() {
        assert!(IPC_CHAT_SIGNAL_KINDS.iter().all(|k| chat_signals::KINDS.contains(k)));
        for internal in ["loop_cap", "tool_fail", "rule_add", "rule_suggest"] {
            assert!(!IPC_CHAT_SIGNAL_KINDS.contains(&internal), "{internal} 는 Rust 만 남긴다");
        }
    }
}

#[derive(Serialize)]
pub struct ChatRuleAddResult {
    pub added: bool,
}

/// 보고서의 지침 제안 [지침에 추가] — 폴더 `rules` 에 한 줄. `added=false` 면 이미 있었다(되돌리기 토스트 없음).
// sync-ok: 폴더 한 행 UPDATE
#[tauri::command(rename_all = "snake_case")]
pub fn chat_rule_add(state: State<AppState>, folder_id: String, reason: String, key: String) -> AppResult<ChatRuleAddResult> {
    let conn = state.db.lock();
    let line = rule_line_for(&conn, &folder_id, &reason)?;
    let added = chat_signals::rule_add(&conn, &folder_id, &line, &key, &crate::util::now_iso())?;
    Ok(ChatRuleAddResult { added })
}

/// 지침 문장 — 👎 이유는 고정 문장, 이동 교정(`move:<from>`, L10 ①)은 받는 폴더(`folder_id`)와 최근 옮긴 노트 제목으로 다시 만든다.
fn rule_line_for(conn: &rusqlite::Connection, folder_id: &str, reason: &str) -> AppResult<String> {
    if let Some(from) = reason.strip_prefix("move:") {
        return chat_signals::move_rule_line(conn, from, folder_id).ok_or_else(|| AppError::Validation("no move corrections for this folder pair".to_string()));
    }
    chat_signals::rule_line(reason).map(str::to_string).ok_or_else(|| AppError::Validation(format!("unknown rule reason: {reason}")))
}

/// 위 추가의 되돌리기 — 그 줄만 뺀다.
// sync-ok: 폴더 한 행 UPDATE
#[tauri::command(rename_all = "snake_case")]
pub fn chat_rule_remove(state: State<AppState>, folder_id: String, reason: String) -> AppResult<BrainOkResult> {
    let conn = state.db.lock();
    let line = rule_line_for(&conn, &folder_id, &reason)?;
    chat_signals::rule_remove(&conn, &folder_id, &line, &crate::util::now_iso())?;
    Ok(BrainOkResult { ok: true })
}

/// 오너 지표 — 최근 `days`(기본 30)일의 👎·재생성·상한 도달·인용 수와 분모(AI 응답 수).
// sync-ok: COUNT 몇 개
#[tauri::command(rename_all = "snake_case")]
pub fn chat_metrics(state: State<AppState>, days: Option<i64>) -> AppResult<chat_signals::ChatMetrics> {
    let conn = state.db.lock();
    let days = days.unwrap_or(30).clamp(1, 365);
    let ws = folders::active_workspace_id(&conn)?;
    let since = (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339();
    chat_signals::metrics(&conn, &ws, &since, days)
}

#[cfg(test)]
mod chat_decision_tests {
    use super::*;
    use rusqlite::Connection;

    fn setup() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let ws = folders::active_workspace_id(&conn).unwrap();
        brain::enable(&mut conn, &ws).unwrap();
        conn
    }

    #[test]
    fn decision_lands_in_record_folder_with_tag_date_links_and_undo_restores() {
        let mut conn = setup();
        let ws = folders::active_workspace_id(&conn).unwrap();
        let plain = folders::create(&conn, "plain", Some(ws.clone()), None, None, None, None).unwrap().id;
        let ev = crate::repo::notes::create(&mut conn, &plain, Some("근거".to_string()), None).unwrap().note.id;
        let out = chat_decision_save_inner(&mut conn, "결정 A", "본문", (2026, 10, 30), vec![ev.clone()]).unwrap();
        let (role, y, m, d): (String, i64, i64, i64) = conn
            .query_row(
                "SELECT f.auto_role, n.year, n.month, n.day FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1",
                [&out.note_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!((role.as_str(), y, m, d), ("record", 2026, 10, 30));
        let tags = crate::repo::note_tags::tag_names(&conn, &out.note_id).unwrap();
        assert!(tags.iter().any(|t| t == CHAT_DECISION_TAG), "{tags:?}");
        let links: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2",
                rusqlite::params![out.note_id, ev],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(links, 1);

        let dir = std::env::temp_dir();
        chat_decision_undo_inner(&mut conn, &dir, &out.note_id).unwrap();
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM notes WHERE id=?1", [&out.note_id], |r| r.get(0)).unwrap();
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM attachments WHERE url=?1 OR note_id=?1", [&out.note_id], |r| r.get(0))
            .unwrap();
        assert_eq!((left, links), (0, 0));
        // 남의 노트는 지우지 않는다.
        assert!(chat_decision_undo_inner(&mut conn, &dir, &ev).is_err());
    }

    #[test]
    fn decision_refused_when_second_brain_is_off() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        assert!(chat_decision_save_inner(&mut conn, "t", "b", (2026, 1, 1), vec![]).is_err());
    }
}
