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
    if let Err(e) = crate::automation::methods::fit_guide_folder(&conn, &workspace_id) {
        crate::diag::warn("automation", "brain_guide_fit_failed", format!("{e}"));
    }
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
    group_id: Option<String>,
    step_no: Option<i64>,
    input_source: Option<String>,
) -> AppResult<AutomationSaveResult> {
    if crate::events::is_remote_call() {
        return Err(AppError::Validation("automation_save: roles cannot be changed over the remote API".to_string()));
    }
    let obj = |v: Option<serde_json::Value>| v.unwrap_or_else(|| serde_json::json!({}));
    let mut conn = state.db.lock();
    let conn = conn.transaction().map_err(crate::error::db)?;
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
    let place = crate::repo::automation::def::Placement { group_id, step_no, input_source };
    let id = crate::repo::automation::def::save_in(&conn, &input, &place, &crate::util::now_iso())?;
    conn.commit().map_err(crate::error::db)?;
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
    /// 이 노트북의 세컨드 브레인 스위치(`brain_on`)가 꺼져 있다 — 역할은 켜짐과 무관하게 멈춰 있다.
    pub paused: bool,
    /// brain 소속 내장 줄(정돈·보고서) — 표의 줄 토글이 `automation_set_enabled` 로 켜짐을 쓴다(Q11). 행이 아직 없으면(역할 폴더가 없는 노트북) 빈 목록.
    pub builtins: Vec<BuiltinRow>,
    /// 정돈 줄의 `config.profile_id`(없으면 "") — 표가 "이 기기에 없는 프로필" 표시를 하는 데 쓴다.
    pub tidy_profile_id: String,
    /// 저장 그룹(원천, V1a) — rank 순서, `steps` = 단계 자동화 id(step_no 순서), `step_rows` = 단계 줄. 위 평평한 칸은 그대로(V1b 화면 전까지 하위 호환).
    pub groups: Vec<crate::repo::automation::groups::GroupDetail>,
}

/// brain 소속 내장 줄(정돈·보고서) — 표가 그룹·폴더 칸·알림을 계산하는 데 필요한 값 전부(PLAN-2026-11-11 W5).
#[derive(Serialize)]
pub struct BuiltinRow {
    pub id: String,
    pub key: String,
    pub enabled: bool,
    pub kind: String,
    pub trigger_kind: String,
    pub trigger: serde_json::Value,
    pub rank: i64,
    /// `result.notify`(chat·report·silent) — 정돈은 보고서에 싣는지, 보고서는 챗 배달이 있는지.
    pub notify: String,
    /// AI 프로필 id(없으면 "") — 보고서는 모델을 안 쓰므로 언제나 "".
    pub profile_id: String,
    /// 읽는 폴더 — 정돈 = 원천(받은편지함) 폴더들. 보고서는 비어 있다.
    pub scope_folders: Vec<crate::automation::roles::FolderRef>,
    /// 쓰는·보내는 폴더 — 정돈 = 자료·기록·규칙 폴더, 보고서 = 보고서 노트가 놓이는 기록 폴더.
    pub dest_folders: Vec<crate::automation::roles::FolderRef>,
    /// 정돈이 주제 노트를 쓰는 위키 폴더(보고서는 비어 있다).
    pub wiki_folders: Vec<crate::automation::roles::FolderRef>,
}

/// 이 노트북의 사용자 역할(옮기기·메타) 목록, 순위순 — 브레인 화면 역할 목록(W4). 기본 역할(정돈·보고서)은 빠진다.
// sync-ok: 역할 몇 행 + 범위 폴더 역할 판정
#[tauri::command(rename_all = "snake_case")]
pub fn automation_list(state: State<AppState>, workspace_id: String) -> AppResult<AutomationListResult> {
    let conn = state.db.lock();
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.builtin_key, s.enabled, a.kind, a.trigger_kind, a.trigger_json, a.rank, a.scope_json, a.result_json, COALESCE(json_extract(a.config_json, '$.profile_id'), '')
             FROM automations a JOIN automation_state s ON s.automation_id=a.id
             JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id=?1 AND a.builtin_key IN ('tidy','report') AND k.surface='brain' ORDER BY a.builtin_key",
        )
        .map_err(crate::error::db)?;
    #[allow(clippy::type_complexity)]
    let raw: Vec<(String, String, i64, String, String, String, i64, String, String, String)> = stmt
        .query_map([&workspace_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?)))
        .map_err(crate::error::db)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(crate::error::db)?;
    let parse = |s: &str| serde_json::from_str::<serde_json::Value>(s).unwrap_or_else(|_| serde_json::json!({}));
    let mut builtins = vec![];
    for (id, key, enabled, kind, trigger_kind, trigger, rank, scope, result, profile_id) in raw {
        let (scope, result) = (parse(&scope), parse(&result));
        let roles_of = |ids: Vec<String>| crate::automation::roles::folder_refs(&conn, &ids);
        let wiki_folders = if key == "tidy" { roles_of(crate::automation::roles::resolve_folders(&conn, &workspace_id, Some(&serde_json::json!({ "roles": ["wiki"] })))?)? } else { vec![] };
        builtins.push(BuiltinRow {
            id,
            enabled: enabled != 0,
            kind,
            trigger_kind,
            trigger: parse(&trigger),
            rank,
            notify: result.get("notify").and_then(|v| v.as_str()).or_else(|| crate::automation::report::default_notify(if key == "tidy" { "tidy" } else { "report" })).unwrap_or("silent").to_string(),
            profile_id,
            scope_folders: roles_of(crate::automation::roles::resolve_folders(&conn, &workspace_id, Some(&scope))?)?,
            dest_folders: crate::automation::roles::output_folders(&conn, &workspace_id, &result)?,
            wiki_folders,
            key,
        });
    }
    let tidy_profile_id = builtins.iter().find(|b| b.key == "tidy").map(|b| b.profile_id.clone()).unwrap_or_default();
    Ok(AutomationListResult {
        roles: crate::automation::roles::list(&conn, &workspace_id)?,
        paused: !crate::automation::roles::notebook_on(&conn, &workspace_id)?,
        builtins,
        tidy_profile_id,
        groups: crate::repo::automation::groups::list_detailed(&conn, &workspace_id)?,
    })
}

/// 그룹(액션) 만들기·고치기(V1a) — 이름·트리거·켜짐. 켜짐이 그 단계들의 유일한 스위치다. 반환: 그 그룹(단계 줄 포함).
// sync-ok: 그룹 한 행 + 그룹 몇 행 읽기(순환 검사) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_save(
    state: State<AppState>,
    workspace_id: String,
    group_id: Option<String>,
    name: String,
    trigger_kind: String,
    trigger: Option<serde_json::Value>,
    enabled: bool,
    rules: Option<serde_json::Value>,
) -> AppResult<crate::repo::automation::groups::GroupDetail> {
    refuse_remote("automation_group_save")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let inp = crate::repo::automation::groups::GroupInput { workspace_id, group_id, name, trigger_kind, trigger: trigger.unwrap_or_else(|| serde_json::json!({})), enabled, rules };
    let gid = crate::repo::automation::groups::save_group(&tx, &inp, &crate::util::now_iso())?;
    let out = crate::repo::automation::groups::detail(&tx, &gid)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(out)
}

/// 그룹 순서(끌어서 놓기, V1a) — 받은 순서대로 rank 0, 1, 2….
// sync-ok: 그룹 몇 행 갱신
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_reorder(state: State<AppState>, workspace_id: String, group_ids: Vec<String>) -> AppResult<BrainOkResult> {
    refuse_remote("automation_group_reorder")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    crate::repo::automation::groups::reorder(&tx, &workspace_id, &group_ids)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(BrainOkResult { ok: true })
}

#[derive(Serialize)]
pub struct StepMoveResult {
    /// 이 노트북의 그룹 전부(옮긴 뒤, rank 순서).
    pub groups: Vec<crate::repo::automation::groups::GroupDetail>,
    /// 단계가 빠져 비게 되어 지운 원래 그룹(없으면 null).
    pub removed_group_id: Option<String>,
}

/// 단계 옮기기(V1a) — 같은 그룹 안 순서 또는 다른 그룹으로. step_no 는 양쪽 다 빈틈없이 다시 매긴다.
// sync-ok: 그룹 두 개의 단계 몇 행 갱신
#[tauri::command(rename_all = "snake_case")]
pub fn automation_step_move(state: State<AppState>, automation_id: String, group_id: String, step_no: i64) -> AppResult<StepMoveResult> {
    refuse_remote("automation_step_move")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let removed_group_id = crate::repo::automation::groups::place(&tx, &automation_id, &group_id, Some(step_no))?;
    let ws = crate::repo::automation::groups::group_ws(&tx, &group_id)?;
    let groups = crate::repo::automation::groups::list_detailed(&tx, &ws)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(StepMoveResult { groups, removed_group_id })
}

#[derive(Serialize)]
pub struct GroupDeleteResult {
    pub group_id: String,
    /// 함께 지운 단계 자동화 id(step_no 순서) — 그 실행 기록·원장도 함께 지워졌다.
    pub deleted_step_ids: Vec<String>,
}

/// 그룹 지우기(V1a) — 단계 행까지. 내장 그룹·다른 그룹이 뒤에 달린 그룹은 거부.
// sync-ok: 그룹 한 개 + 그 단계 몇 행 삭제(FK) + 대기 제안 정리
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_delete(state: State<AppState>, group_id: String) -> AppResult<GroupDeleteResult> {
    refuse_remote("automation_group_delete")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let deleted_step_ids = crate::repo::automation::groups::delete_group(&tx, &group_id)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(GroupDeleteResult { group_id, deleted_step_ids })
}

/// 역할 줄 켜기/끄기(행별 켜짐 — 사용자 역할·brain 소속 내장 줄 공통, Q11). 노트북 스위치(`brain_on`)는 별개다.
// sync-ok: 한 행 갱신
#[tauri::command(rename_all = "snake_case")]
pub fn automation_set_enabled(state: State<AppState>, id: String, enabled: bool) -> AppResult<BrainOkResult> {
    refuse_remote("automation_set_enabled")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    crate::automation::roles::set_enabled(&tx, &id, enabled)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(BrainOkResult { ok: true })
}

/// 역할 줄(내장 줄 포함)의 사용자 소유 칸 바꾸기 — AI 프로필(`config.profile_id`, "" = 기본으로)·알림 유무(`result.notify`). 준 칸만 쓴다.
/// 외부 전송을 막은 노트북은 클라우드 프로필을 거부한다(저장 관문과 같은 검사). 둘 다 안 주면 VALIDATION.
// sync-ok: 한 행 갱신
#[tauri::command(rename_all = "snake_case")]
pub fn automation_set_profile(state: State<AppState>, id: String, profile_id: Option<String>, notify: Option<String>) -> AppResult<BrainOkResult> {
    refuse_remote("automation_set_profile")?;
    if profile_id.is_none() && notify.is_none() {
        return Err(AppError::Validation("automation_set_profile: give profile_id or notify".to_string()));
    }
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    if let Some(p) = &profile_id {
        crate::repo::automation::def::set_profile(&tx, &id, p)?;
    }
    if let Some(n) = &notify {
        crate::repo::automation::def::set_notify(&tx, &id, n)?;
    }
    tx.commit().map_err(crate::error::db)?;
    Ok(BrainOkResult { ok: true })
}

/// 시작·추가 제안 모달의 AI 제안(PLAN-2026-11-11 W4) — 정의 목록 + 줄마다 저장 관문 드라이런. 저장 0.
// sync-ok: async — 모델 호출 동안 DB 잠금을 놓는다(`automation::proposal::propose`)
#[tauri::command(rename_all = "snake_case")]
pub async fn brain_propose_roles(
    state: State<'_, AppState>,
    workspace_id: String,
    current_defs: Vec<crate::automation::proposal::ProposedRole>,
    request: String,
    start: Option<bool>,
) -> AppResult<Vec<crate::automation::proposal::ProposalRow>> {
    refuse_remote("brain_propose_roles")?;
    // 관문 판정은 안쪽(`admit_tidy`)이 하고 거절도 거기서 낸다 — 같은 요청의 증표로만 실전송기를 만든다.
    let pass = crate::automation::tidy_pass(&state.db.lock(), &workspace_id, "brain:propose_roles");
    let transport = pass.map(|p| p.text_db(&state.db, crate::repo::ai::gateway::Deadline::Interactive));
    crate::automation::proposal::propose(&state.db, &workspace_id, current_defs, &request, start.unwrap_or(false), &transport).await
}

/// 켜기 뒤 지침 한 곳(PLAN-2026-11-18-brain-methods M4) — 묶음 안 지침 폴더 + 기본 지침 노트. 실패는 진단에만(켜기는 이미 끝났다, 부팅 맞춤이 다시 본다).
fn fit_guide(state: &State<AppState>, workspace_id: &str) {
    if let Err(e) = crate::automation::methods::fit_guide_folder(&state.db.lock(), workspace_id) {
        crate::diag::warn("automation", "brain_guide_fit_failed", format!("{e}"));
    }
}

/// 지금 방식(PLAN-2026-11-18-brain-methods M3).
// sync-ok: 설정 한 줄 읽기
#[tauri::command(rename_all = "snake_case")]
pub fn brain_method_info(state: State<AppState>, workspace_id: String) -> AppResult<crate::automation::methods::MethodInfo> {
    crate::automation::methods::info(&state.db.lock(), &workspace_id)
}

/// 방식 바꾸기 대화의 줄 — 지금 골격 폴더마다 새 자리 제안.
// sync-ok: 폴더 몇 행 읽기
#[tauri::command(rename_all = "snake_case")]
pub fn brain_method_preview(state: State<AppState>, workspace_id: String, method: String) -> AppResult<crate::automation::methods::MethodPreview> {
    crate::automation::methods::preview(&state.db.lock(), &workspace_id, &method)
}

/// 방식 바꾸기 — 한 트랜잭션(폴더 짝짓기·이전 구조·카드). 트리가 새 폴더를 보도록 신호.
// sync-ok: 한 트랜잭션(폴더 몇 행 + 카드 몇 그룹) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_method_apply(state: State<AppState>, workspace_id: String, method: String, map: std::collections::HashMap<String, String>, keep_acts: Option<bool>) -> AppResult<BrainOkResult> {
    refuse_remote("brain_method_apply")?;
    crate::automation::resort::refuse_if_running(&workspace_id)?;
    crate::automation::methods::apply(&mut state.db.lock(), &workspace_id, &method, &map, keep_acts.unwrap_or(true))?;
    crate::events::publish(None, true);
    Ok(BrainOkResult { ok: true })
}

/// [복제해서 고치기]·[지금 구성을 방식으로 저장](PLAN-2026-11-18-method-presets W3) — 지금 구성을 내 방식으로. 반환: 방식 id.
// sync-ok: 한 트랜잭션(폴더 몇 행 읽기 + 표 한 행) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_preset_save(state: State<AppState>, workspace_id: String, name: Option<String>, use_line: Option<String>) -> AppResult<BrainPresetSaved> {
    refuse_remote("brain_preset_save")?;
    let method = crate::automation::methods::save_preset(&mut state.db.lock(), &workspace_id, name.as_deref(), use_line.as_deref())?;
    Ok(BrainPresetSaved { method })
}

#[derive(serde::Serialize)]
pub struct BrainPresetSaved {
    pub method: String,
}

/// 내 방식 지우기 — 지금 방식·되돌리기 대상이면 VALIDATION.
// sync-ok: 한 행 지우기
#[tauri::command(rename_all = "snake_case")]
pub fn brain_preset_delete(state: State<AppState>, workspace_id: String, method: String) -> AppResult<BrainOkResult> {
    refuse_remote("brain_preset_delete")?;
    crate::automation::methods::delete_preset(&state.db.lock(), &workspace_id, &method)?;
    Ok(BrainOkResult { ok: true })
}

/// 방식 파일 내보내기(PLAN-2026-11-18-method-presets W5) — 내 방식 → `{kind:"brise.method", v:1, body, folders}` JSON 파일. 내장은 VALIDATION.
// sync-ok: 표 한 행 + 폴더 몇 행 읽기 + 작은 파일 쓰기
#[tauri::command(rename_all = "snake_case")]
pub fn brain_preset_export(state: State<AppState>, workspace_id: String, method: String, path: String) -> AppResult<BrainOkResult> {
    refuse_remote("brain_preset_export")?;
    let raw = crate::automation::method_io::export(&state.db.lock(), &workspace_id, &method)?;
    std::fs::write(&path, raw).map_err(|e| AppError::Io(e.to_string()))?;
    Ok(BrainOkResult { ok: true })
}

/// 방식 파일 가져오기 — 이 노트북의 새 내 방식(적용 안 함). 묶음 밖 폴더는 이름(없으면 성격)으로 짝짓고, 못 맞춘 이름을 돌려준다.
// sync-ok: 작은 파일 읽기 + 표 한 행
#[tauri::command(rename_all = "snake_case")]
pub fn brain_preset_import(state: State<AppState>, workspace_id: String, path: String) -> AppResult<crate::automation::method_io::Imported> {
    refuse_remote("brain_preset_import")?;
    // 방식 파일은 수십 KB — 엉뚱한 큰 파일을 통째로 읽지 않는다.
    let len = std::fs::metadata(&path).map_err(|e| AppError::Io(e.to_string()))?.len();
    if len > 4 * 1024 * 1024 {
        return Err(AppError::Validation("brain_method_file_bad: file too large".into()));
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| AppError::Io(e.to_string()))?;
    crate::automation::method_io::import(&state.db.lock(), &workspace_id, &raw)
}

/// 마지막 방식 바꾸기 되돌리기.
// sync-ok: 한 트랜잭션 — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_method_undo(state: State<AppState>, workspace_id: String) -> AppResult<BrainOkResult> {
    refuse_remote("brain_method_undo")?;
    crate::automation::resort::refuse_if_running(&workspace_id)?;
    crate::automation::methods::undo(&mut state.db.lock(), &workspace_id)?;
    crate::events::publish(None, true);
    Ok(BrainOkResult { ok: true })
}

#[derive(Serialize)]
pub struct BrainResortStarted {
    pub run_id: String,
}

/// 기존 노트 다시 나누기(PLAN-2026-11-18-method-presets W6 · P10) — 분류 단계를 묶음 전체로 한 번 큐에. `resume` = 마지막 작업에 이어서(이미 본 노트는 건너뜀).
/// 이미 도는 중이면 VALIDATION `brain_resort_running`, 분류 카드가 없으면 `brain_resort_no_classify`. 큐에 넣고 바로 돌아온다(R13).
// sync-ok: 단계 한 행 읽기 + 실행 기록 한 행 + 큐 push — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_resort_start(state: State<AppState>, workspace_id: String, resume: Option<bool>) -> AppResult<BrainResortStarted> {
    refuse_remote("brain_resort_start")?;
    let run_id = crate::automation::resort::start(&state.db.lock(), &workspace_id, resume.unwrap_or(false))?;
    Ok(BrainResortStarted { run_id })
}

/// [중지] — 지금 노트까지 하고 멈춘다. 도는 작업이 없으면 ok=false.
// sync-ok: 메모리 표식 하나 — DB·모델 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_resort_stop(workspace_id: String) -> AppResult<BrainOkResult> {
    refuse_remote("brain_resort_stop")?;
    Ok(BrainOkResult { ok: crate::automation::resort::stop(&workspace_id) })
}

/// 다시 나누기 상태 — 도는 중이면 진행(본 수/전체), 아니면 마지막 작업의 결과(옮긴 수·남은 수·멈춤·상한).
// sync-ok: 메모리 + 인덱스를 타는 실행 기록 한 행
#[tauri::command(rename_all = "snake_case")]
pub fn brain_resort_status(state: State<AppState>, workspace_id: String) -> AppResult<crate::automation::resort::Status> {
    crate::automation::resort::status(&state.db.lock(), &workspace_id)
}

/// [이대로 시작]·[적용] — 최종 목록을 한 트랜잭션으로(PLAN-2026-11-11 W4). 한 줄이라도 관문에 걸리면 아무것도 쓰지 않는다.
// sync-ok: 한 트랜잭션(켜기 준비 + 역할 몇 행) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_apply_roles(state: State<AppState>, workspace_id: String, defs: Vec<crate::automation::proposal::ProposedRole>, start: Option<bool>) -> AppResult<BrainOkResult> {
    refuse_remote("brain_apply_roles")?;
    crate::automation::proposal::apply(&mut state.db.lock(), &workspace_id, &defs, start.unwrap_or(false))?;
    fit_guide(&state, &workspace_id);
    // 켜기 준비가 만든 폴더·목차 노트가 트리에 뜨도록(brain_enable 과 같은 신호).
    crate::events::publish(None, true);
    Ok(BrainOkResult { ok: true })
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct ProfileUsage {
    /// 명시 참조 수(서비스 키 + 프리셋 + 역할의 profile_id 가 이 id) — 삭제 확인이 읽는다. 기본 프로필로 **풀리는** 곳은 세지 않는다.
    pub count: i64,
    /// 이 프로필로 **풀리는** 서비스(`chat`·`pet`·`collect`·`link`) — 명시 선택, 또는 키가 비었거나 모르는 id 인데 이 프로필이 기본일 때(쓰는 곳 칩).
    pub services: Vec<String>,
    /// 같은 해석 규칙의 AI 프리셋 수(명시 일치, 또는 profile_id 가 없거나 모르는 id 이고 이 프로필이 기본).
    pub presets: i64,
    /// 같은 해석 규칙의 역할 수(모든 노트북).
    pub roles: i64,
}

/// AI 프로필을 쓰는 곳 — `count` 는 프로필 삭제 확인(명시 참조), 나머지는 프로필 관리 줄의 쓰는 곳 칩(PLAN-2026-11-20 W1).
// sync-ok: 설정 한 번 읽기 + 역할 표 한 번 읽기
#[tauri::command(rename_all = "snake_case")]
pub fn automation_profile_usage(state: State<AppState>, profile_id: String) -> AppResult<ProfileUsage> {
    profile_usage(&state.db.lock(), &profile_id)
}

const SERVICE_PROFILE_KEYS: [(&str, &str); 4] = [("chat", "chat_ai_profile"), ("pet", "pet_ai_profile"), ("collect", "collect_ai_profile"), ("link", "link_ai_profile")];

fn profile_usage(conn: &rusqlite::Connection, profile_id: &str) -> AppResult<ProfileUsage> {
    use crate::repo::ai;
    let s = crate::repo::settings::get_all(conn)?;
    let is_default = ai::resolve_ai_creds(&s, None).profile_id == profile_id;
    let id_of = |v: Option<&serde_json::Value>| v.and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    // 해석 규칙(쓰는 곳 칩): 있는 id 면 그 id, 없거나 모르는 id 면 기본 프로필.
    // ponytail: 프리셋에 id 가 없으면 실제로는 챗 프로필(`chat_ai_profile`)을 따르고, 정돈 역할의 모르는 id 는 관문이 거절한다(G4) — 칩은 "기본으로 간다"로 단순화.
    let resolves = |id: Option<String>| match id {
        Some(id) if ai::profile_exists(&s, &id) => id == profile_id,
        _ => is_default,
    };
    let explicit = |id: &Option<String>| id.as_deref() == Some(profile_id);
    // 서비스 키의 해석(`read_ai_creds_for`)과 같은 규칙 — 빈 값·모르는 id = 기본.
    let services: Vec<String> = SERVICE_PROFILE_KEYS.iter().filter(|(_, k)| resolves(id_of(s.get(*k)))).map(|(n, _)| n.to_string()).collect();
    let keys = SERVICE_PROFILE_KEYS.iter().filter(|(_, k)| explicit(&id_of(s.get(*k)))).count() as i64;
    let preset_ids: Vec<Option<String>> = s.get(crate::automation::answer::PRESETS_KEY).and_then(|v| v.as_array()).map_or_else(Vec::new, |a| a.iter().map(|p| id_of(p.get("profile_id"))).collect());
    let role_ids: Vec<Option<String>> = conn
        .prepare("SELECT CAST(json_extract(config_json, '$.profile_id') AS TEXT) FROM automations")
        .and_then(|mut st| st.query_map([], |r| r.get::<_, Option<String>>(0))?.collect())
        .map_err(crate::error::db)?;
    let role_ids: Vec<Option<String>> = role_ids.into_iter().map(|v| v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())).collect();
    let n_explicit = |ids: &[Option<String>]| ids.iter().filter(|i| explicit(i)).count() as i64;
    let n_resolved = |ids: &[Option<String>]| ids.iter().filter(|i| resolves((*i).clone())).count() as i64;
    Ok(ProfileUsage {
        count: keys + n_explicit(&preset_ids) + n_explicit(&role_ids),
        services,
        presets: n_resolved(&preset_ids),
        roles: n_resolved(&role_ids),
    })
}

/// 사용자 역할 지우기 — 실행 기록·원장은 함께 지워지고(FK), 저널(되돌리기)은 run_id 로 남는다.
// sync-ok: 한 행 삭제 + 대기 제안 정리
#[tauri::command(rename_all = "snake_case")]
pub fn automation_delete(state: State<AppState>, id: String) -> AppResult<BrainOkResult> {
    refuse_remote("automation_delete")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    crate::automation::roles::delete(&tx, &id)?;
    tx.commit().map_err(crate::error::db)?;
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

/// 카드 견적(시안 J 바닥 비용 한 줄 · [미리 돌려보기]) — 다음 한 번 돌리면 단계마다 노트·호출·토큰이 얼마인지. 저장 0 · 모델 0.
// sync-ok: 범위 노트 몇 개 세기 + 본문 길이 합 — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_estimate(state: State<AppState>, group_id: String) -> AppResult<crate::automation::estimate::GroupEstimate> {
    crate::automation::estimate::group(&state.db.lock(), &group_id)
}

#[derive(Serialize)]
pub struct BrainRunNowResult {
    pub run_id: String,
}

#[derive(Serialize)]
pub struct BrainRunsResult {
    pub runs: Vec<BrainRun>,
}

/// 액션 머리 단계 하나를 큐에 넣는다 — **IPC 가 아니다**(오너 2026-11-17: 실행은 액션 단위 하나, 단계 하나만 도는 사용자 진입점 없음). 부르는 곳은 `brain_run_group` 하나이고
/// 그쪽이 `passed::runnable_head` 로 통과를 확인한 뒤에만 온다. 실행 정의는 어느 쪽이든 통과 버전이다(`passed::step_source`).
/// 요청을 큐에 넣고 워커를 깨운 뒤 바로 돌아온다(R13). 유형으로 간다: 보고서 = 보고서 한 번(모델 없음) · 분류·위키 가꾸기·위키 점검 = 그 단계 · 질문 답변 = 챗 한 턴 · 그 밖 = 그 역할 한 번.
/// `dry` = 첫 정돈 미리보기(W2) — 정돈 단계로 풀릴 때만 받고, 노트를 바꾸지 않는 dry_run 으로 넣는다(워커는 dry_run 뒤 단계를 잇지 않는다).
fn queue_head(db: &parking_lot::Mutex<rusqlite::Connection>, workspace_id: String, head: String, limit: Option<i64>, dry: bool) -> AppResult<BrainRunNowResult> {
    let limit = match limit {
        Some(n) if !(1..=30).contains(&n) => return Err(AppError::Validation("limit must be 1..=30".to_string())),
        Some(n) => Some(n as usize),
        None => None,
    };
    let off = || AppError::Validation("this role is off — turn it on first".to_string());
    let paused = || AppError::Validation("roles are paused while the second brain is off for this notebook — turn it on first".to_string());
    let conn = db.lock();
    let kind: Option<String> = conn.query_row("SELECT kind FROM automations WHERE id=?1 AND workspace_id=?2", [&head, &workspace_id], |r| r.get(0)).ok();
    let queue = |conn: parking_lot::MutexGuard<'_, rusqlite::Connection>, step: &str, limit: Option<usize>| -> AppResult<BrainRunNowResult> {
        if dry && conn.query_row("SELECT kind FROM automations WHERE id=?1", [step], |r| r.get::<_, String>(0)).ok().as_deref() != Some("tidy") {
            return Err(AppError::Validation("preview_tidy_only: the change preview is only for tidying".to_string()));
        }
        let run_id = runs::create_run(&conn, step, "manual", dry, &crate::util::now_iso())?;
        drop(conn);
        crate::automation::enqueue(crate::automation::RunRequest { workspace_id: workspace_id.clone(), run_id: run_id.clone(), dry_run: dry, limit, automation_id: Some(step.to_string()), resort: None });
        crate::automation::wake();
        Ok(BrainRunNowResult { run_id })
    };
    match kind.as_deref() {
        Some("report") => {
            if !runs::state_by_id(&conn, &head)?.is_some_and(|s| s.enabled) {
                return Err(off());
            }
            if !crate::automation::roles::notebook_on(&conn, &workspace_id)? {
                return Err(paused());
            }
            queue(conn, &head, None)
        }
        Some("tidy" | "wiki" | "lint") => {
            let st = runs::state_by_id(&conn, &head)?.filter(|s| s.enabled && brain::is_enabled(&conn, &workspace_id).unwrap_or(false)).ok_or_else(|| AppError::Validation("brain is not enabled for this notebook".to_string()))?;
            queue(conn, &st.id, limit)
        }
        _ => {
            // 질문 답변 역할(W5)은 챗 한 턴 — 활성 노트북의 것만 돈다(엔진이 활성 노트북으로 돈다).
            let is_answer = crate::automation::answer::is_answer(&conn, &head);
            let role = if is_answer { None } else { Some(crate::automation::roles::load(&conn, &workspace_id, false)?.into_iter().find(|r| r.id == head).ok_or_else(|| AppError::NotFound(format!("role not found: {head}")))?) };
            let on: bool = conn.query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [&head], |r| r.get::<_, i64>(0)).map_err(crate::error::db)? != 0;
            if !on {
                return Err(off());
            }
            if !crate::automation::roles::notebook_on(&conn, &workspace_id)? {
                return Err(paused());
            }
            if is_answer {
                if crate::repo::pet::active_workspace(&conn)? != workspace_id {
                    return Err(AppError::Validation("an answer role runs in the notebook that is open — switch to its notebook first".to_string()));
                }
                return queue(conn, &head, None);
            }
            let role = role.expect("non-answer role loaded above");
            if !role.rides_tidy {
                let is_nl = matches!(role.kind.as_str(), "summarize" | "rewrite");
                return queue(conn, &head, if is_nl { limit } else { None });
            }
            // 정돈에 실린 역할이 머리 — 노트북의 첫 분류 단계 한 번(옛 "지금 정돈").
            let st = runs::state_of(&conn, &workspace_id, "tidy")?.filter(|s| s.enabled && brain::is_enabled(&conn, &workspace_id).unwrap_or(false)).ok_or_else(|| AppError::Validation("brain is not enabled for this notebook".to_string()))?;
            queue(conn, &st.id, limit)
        }
    }
}

#[derive(Serialize)]
pub struct BrainRunAllResult {
    pub queued: i64,
    pub skipped_answer: i64,
    /// 통과본이 없어(한 번도 검사 전) 건너뛴 켜진 액션 수 — 화면이 "검사부터" 를 알린다.
    pub skipped_unchecked: i64,
}

/// 머리줄 [전체 실행](PLAN-2026-11-11 W5, GRILL Q13′·Q14) — 켜진 **최상위 줄**을 차례로 큐에: 정돈 1회(정돈에 실린 역할은 따라 돈다) · 따로 도는 켜진 사용자 역할(실려 가는 것·"완료 후" 제외 —
/// 그 둘은 사슬로 따라 돈다) · 질문 답변(열린 노트북에서만, 아니면 `skipped_answer`) · 보고서. 노트북 스위치가 꺼져 있으면 VALIDATION. 큐에 넣고 바로 돌아온다(R13).
// sync-ok: 실행 기록 몇 행 삽입 + 큐 push + try_send — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_run_all(state: State<AppState>, workspace_id: String) -> AppResult<BrainRunAllResult> {
    refuse_remote("brain_run_all")?;
    let (reqs, skipped_answer, skipped_unchecked) = {
        let conn = state.db.lock();
        crate::automation::plan_run_all(&conn, &workspace_id)?
    };
    let queued = reqs.len() as i64;
    for req in reqs {
        crate::automation::enqueue(req);
    }
    crate::automation::wake();
    Ok(BrainRunAllResult { queued, skipped_answer, skipped_unchecked })
}

/// [정리·검사](X1, GRILL S5·S6) — 그룹 하나의 규칙 검사(줄 구조·위험 낱말·트리거 순환·폴더 왕복·자기 도착 경고) + 단계마다 저장 관문 드라이런.
/// 통과하면 지금 정의를 통과 버전으로 저장한다(예약·[지금 실행]이 이것으로 돈다). 실패는 이전 통과 버전을 덮지 않는다.
// sync-ok: 그룹·단계 몇 행 읽기 + 단계마다 저장 관문(쓰기 없음) + 통과 사본 한 행 — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_check(state: State<AppState>, group_id: String, dry: Option<bool>) -> AppResult<crate::repo::automation::passed::CheckReport> {
    refuse_remote("automation_group_check")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let out = crate::repo::automation::passed::check_with(&tx, &group_id, &crate::util::now_iso(), !dry.unwrap_or(false))?;
    tx.commit().map_err(crate::error::db)?;
    Ok(out)
}

/// 카드 줄 저장 — 줄 글 → 실행 칸 변환의 유일한 길(`automation::card_save` → `compile`). 한 트랜잭션.
// sync-ok: 한 트랜잭션(그룹 트리거 + 단계 몇 행) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn automation_card_save_lines(
    state: State<AppState>,
    group_id: String,
    when: Option<String>,
    steps: Option<serde_json::Value>,
    notify: Option<String>,
    status_keys: Option<serde_json::Value>,
    prune: Option<bool>,
) -> AppResult<crate::repo::automation::groups::GroupDetail> {
    refuse_remote("automation_card_save_lines")?;
    use crate::automation::card_save::{save, CardLinesIn, StepLineIn};
    let steps: Vec<StepLineIn> = steps
        .as_ref()
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|s| Some(StepLineIn { id: s.get("id").and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(String::from), line: s.get("line").and_then(|x| x.as_str()).map(String::from) })).collect())
        .unwrap_or_default();
    let status_keys = status_keys.as_ref().and_then(|v| v.as_object()).map(|o| o.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect()).unwrap_or_default();
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let out = save(&tx, &CardLinesIn { group_id, when, steps, notify, prune: prune.unwrap_or(true), status_keys }, &crate::util::now_iso())?;
    tx.commit().map_err(crate::error::db)?;
    Ok(out)
}

/// 카드 틀 저장(PLAN-2026-11-17-card-frame K2) — 칸 값(트리거 · 단계 칸 · 알림 채널)을 줄 글 없이 저장 칸으로(`automation::card_save::save_frame`). 한 트랜잭션.
// sync-ok: 한 트랜잭션(그룹 트리거 + 단계 몇 행) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn automation_card_save_frame(
    state: State<AppState>,
    group_id: String,
    when: Option<serde_json::Value>,
    steps: Option<serde_json::Value>,
    notify: Option<String>,
) -> AppResult<crate::repo::automation::groups::GroupDetail> {
    refuse_remote("automation_card_save_frame")?;
    use crate::automation::card_save::{save_frame, FrameIn, FrameStepIn, FrameWhen};
    let bad = |what: &str, e: serde_json::Error| crate::error::AppError::Validation(format!("{what}: {e}"));
    let when = when.filter(|v| !v.is_null()).map(serde_json::from_value::<FrameWhen>).transpose().map_err(|e| bad("when", e))?;
    let steps = steps.filter(|v| !v.is_null()).map(serde_json::from_value::<Vec<FrameStepIn>>).transpose().map_err(|e| bad("steps", e))?.unwrap_or_default();
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let out = save_frame(&tx, &FrameIn { group_id, when, steps, notify }, &crate::util::now_iso())?;
    tx.commit().map_err(crate::error::db)?;
    Ok(out)
}

/// [설정 초기화](2026-11-18) — 카드를 기본 모양으로(`automation::card_save::reset`). 한 트랜잭션.
// sync-ok: 한 트랜잭션(그룹 트리거·규칙 + 단계 몇 행) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_reset(state: State<AppState>, group_id: String) -> AppResult<crate::repo::automation::groups::GroupDetail> {
    refuse_remote("automation_group_reset")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let out = crate::automation::card_save::reset(&tx, &group_id, &crate::util::now_iso())?;
    tx.commit().map_err(crate::error::db)?;
    Ok(out)
}

#[derive(Serialize)]
pub struct GroupExportResult {
    pub json: String,
}

/// 액션 내보내기(6차 Y 계약) — v:1 JSON 글(이름·트리거·단계·규칙·알림, 폴더는 이름 · id·통과 기록 없음). 내장 액션은 VALIDATION `builtin_group:`.
// sync-ok: 그룹·단계 몇 행 읽기
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_export(state: State<AppState>, group_id: String) -> AppResult<GroupExportResult> {
    refuse_remote("automation_group_export")?;
    let conn = state.db.lock();
    Ok(GroupExportResult { json: crate::repo::automation::group_io::export(&conn, &group_id)? })
}

#[derive(Serialize)]
pub struct GroupImportResult {
    pub group: crate::repo::automation::groups::GroupDetail,
    pub unmatched_folders: Vec<String>,
}

/// 액션 가져오기 — 새 그룹(꺼짐·검사 전), 단계는 저장 관문 그대로(한 트랜잭션 — 한 줄이라도 걸리면 아무것도 안 남는다). 못 맞춘 폴더는 빈칸 + 이름 목록.
// sync-ok: 한 트랜잭션(그룹 한 행 + 단계 몇 행) — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn automation_group_import(state: State<AppState>, workspace_id: String, json: String, replace_group_id: Option<String>) -> AppResult<GroupImportResult> {
    refuse_remote("automation_group_import")?;
    let mut conn = state.db.lock();
    let tx = conn.transaction().map_err(crate::error::db)?;
    let now = crate::util::now_iso();
    let (gid, unmatched_folders) = match replace_group_id.as_deref() {
        Some(g) => crate::repo::automation::group_io::import_replace(&tx, &workspace_id, g, &json, &now)?,
        None => crate::repo::automation::group_io::import(&tx, &workspace_id, &json, &now)?,
    };
    let group = crate::repo::automation::groups::detail(&tx, &gid)?;
    tx.commit().map_err(crate::error::db)?;
    Ok(GroupImportResult { group, unmatched_folders })
}

/// 프롬프트 변환(6차 Y 계약) — 자연어 → 이 액션의 새 모양(저장 안 함). AI 1회(정돈 줄의 AI 프로필 · 같은 하루 상한) + 관문 드라이런(걸린 줄은 notes 에).
#[tauri::command(rename_all = "snake_case")]
pub async fn automation_group_draft(state: State<'_, AppState>, group_id: String, prompt: String) -> AppResult<crate::automation::proposal::GroupDraft> {
    refuse_remote("automation_group_draft")?;
    let pass = {
        let conn = state.db.lock();
        crate::repo::automation::groups::group_ws(&conn, &group_id).ok().and_then(|ws| crate::automation::tidy_pass(&conn, &ws, "brain:draft_steps"))
    };
    let transport = pass.map(|p| p.text_db(&state.db, crate::repo::ai::gateway::Deadline::Interactive));
    crate::automation::proposal::draft(&state.db, &group_id, &prompt, &transport).await
}

#[derive(Serialize)]
pub struct BrainRunGroupResult {
    /// 머리 단계의 실행 기록(뒤 단계의 실행은 워커가 같은 주기에 차례로 만든다 — `brain-run-finished` 이벤트).
    pub run_id: String,
    pub group_id: String,
}

/// 그룹 [지금 실행](X1) — 머리부터 마지막 단계까지 한 번(입력 'prev' 는 앞 단계 결과 묶음). **지금 정의 == 통과 버전**일 때만(GRILL S5 "고치면 지금 실행 막힘") —
/// 아니면 VALIDATION `group_not_checked`. 그룹이 꺼짐·노트북 스위치 꺼짐·빈 그룹도 VALIDATION. 머리 실행은 `queue_head`(정돈·보고서·질문 답변·사용자 역할),
/// 뒤 단계는 워커가 같은 주기에 단계 순서대로 잇는다(앞 단계가 실패하면 멈춘다). 큐에 넣고 바로 돌아온다(R13).
// sync-ok: 그룹·단계 몇 행 읽기 + 실행 기록 한 행 삽입 + 큐 push — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_run_group(state: State<AppState>, group_id: String, limit: Option<i64>) -> AppResult<BrainRunGroupResult> {
    refuse_remote("brain_run_group")?;
    let (ws, head) = crate::repo::automation::passed::runnable_head(&state.db.lock(), &group_id)?;
    let out = queue_head(&state.db, ws, head, limit, false)?;
    Ok(BrainRunGroupResult { run_id: out.run_id, group_id })
}

/// 첫 정돈 변경 미리보기(PLAN-2026-12-14-brain-reuse W2) — 그룹 머리의 정돈을 dry_run 으로(노트 그대로, AI 호출은 쓴다). 결과는 `brain_tidy_preview_get`.
// sync-ok: 그룹·단계 몇 행 읽기 + 실행 기록 한 행 삽입 + 큐 push — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn brain_tidy_preview(state: State<AppState>, group_id: String, limit: i64) -> AppResult<BrainRunGroupResult> {
    refuse_remote("brain_tidy_preview")?;
    if !(1..=10).contains(&limit) {
        return Err(AppError::Validation("limit must be 1..=10".to_string()));
    }
    let (ws, head) = crate::repo::automation::passed::runnable_head(&state.db.lock(), &group_id)?;
    let out = queue_head(&state.db, ws, head, Some(limit), true)?;
    Ok(BrainRunGroupResult { run_id: out.run_id, group_id })
}

// sync-ok: 실행 한 행 + 계획 속 노트 수(≤10) 만큼 작은 조회
#[tauri::command(rename_all = "snake_case")]
pub fn brain_tidy_preview_get(state: State<AppState>, run_id: String) -> AppResult<crate::automation::run::PreviewView> {
    refuse_remote("brain_tidy_preview_get")?;
    crate::automation::run::preview_view(&state.db.lock(), &run_id, &crate::util::now_iso())
}

/// 미리보기에서 고른 항목만 적용 — 실제 실행과 같은 이동·메타 단계, 새 실행 id 아래 저널(되돌리기 = `brain_run_undo`).
// sync-ok: async — 지역 좌표 조회 동안 DB 잠금을 놓는다(`run::apply_preview`)
#[tauri::command(rename_all = "snake_case")]
pub async fn brain_tidy_apply(state: State<'_, AppState>, run_id: String, item_ids: Vec<String>) -> AppResult<crate::automation::run::PreviewApplyOutcome> {
    refuse_remote("brain_tidy_apply")?;
    let creds = {
        let conn = state.db.lock();
        let step: String = conn.query_row("SELECT automation_id FROM automation_runs WHERE id=?1", [&run_id], |r| r.get(0)).map_err(|_| AppError::NotFound(format!("run not found: {run_id}")))?;
        let ws: String = conn.query_row("SELECT workspace_id FROM automations WHERE id=?1", [&step], |r| r.get(0)).map_err(crate::error::db)?;
        crate::automation::creds_for(&conn, &ws, &step)?.0
    };
    // 시계(`&dyn Fn`)는 Sync 가 아니라 async 명령의 Future 에 실을 수 없다 — 워커처럼 블로킹 스레드에서 한 번 돌린다.
    let db = state.db.clone();
    let out = tauri::async_runtime::spawn_blocking(move || {
        let clock = || crate::util::now_iso();
        tauri::async_runtime::block_on(crate::automation::run::apply_preview(&db, &crate::automation::run::RealGeocoder, &creds, &clock, &run_id, &item_ids))
    })
    .await
    .map_err(|e| AppError::Io(format!("preview apply task: {e}")))??;
    if out.applied > 0 {
        crate::events::publish(None, false);
    }
    crate::events::emit_desktop_json("brain-run-finished", serde_json::json!({ "run_id": out.run_id, "status": if out.failed > 0 { "partial" } else { "ok" } }));
    Ok(out)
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
    // 병합 기록의 주인 = 위키 가꾸기 단계(없으면 분류 단계) — 실행 기록·되돌리기가 그 아래 남는다.
    let owner = match crate::repo::automation::runs::state_of(&conn, &ws, "wiki")? {
        Some(s) => Some(s),
        None => crate::repo::automation::runs::state_of(&conn, &ws, "tidy")?,
    };
    let tidy = owner.ok_or_else(|| crate::error::AppError::Validation("brain is not enabled for this notebook".into()))?;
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

// sync-ok: 메모리 내 단어집 줄 파서 (folders·notes 생략 시에만 노트북 제목 목록 단건 조회)
pub(crate) fn resolve_line_parse_vocab(
    conn: &rusqlite::Connection,
    ws_id: &str,
    folders: Option<Vec<String>>,
    notes: Option<Vec<String>>,
) -> AppResult<(Vec<String>, Vec<String>)> {
    let f_list = match folders {
        Some(f) => f,
        None => {
            let mut stmt = conn
                .prepare(
                    concat!("SELECT name FROM folders WHERE workspace_id=?1 AND ai_excluded=0 AND ", crate::repo::folders::not_excluded_by_parent!("", "ai_excluded"), " ORDER BY position, created_at"),
                )
                .map_err(crate::error::db)?;
            let rows = stmt
                .query_map([ws_id], |r| r.get::<_, String>(0))
                .map_err(crate::error::db)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(crate::error::db)?;
            rows
        }
    };
    let n_list = match notes {
        Some(n) => n,
        None => {
            let mut stmt = conn
                .prepare(
                    concat!("SELECT n.title FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND f.ai_excluded=0 AND ", crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"), " AND n.deleted_at IS NULL AND n.archived_at IS NULL AND n.title != '' ORDER BY n.updated_at DESC"),
                )
                .map_err(crate::error::db)?;
            let rows = stmt
                .query_map([ws_id], |r| r.get::<_, String>(0))
                .map_err(crate::error::db)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(crate::error::db)?;
            rows
        }
    };
    Ok((f_list, n_list))
}

#[tauri::command(rename_all = "snake_case")]
pub fn brain_line_parse(
    state: State<AppState>,
    role: String,
    text: String,
    folders: Option<Vec<String>>,
    notes: Option<Vec<String>>,
    workspace_id: Option<String>,
    locale: Option<String>,
) -> AppResult<crate::automation::nl_parser::LineParseResult> {
    if !matches!(role.as_str(), "when" | "step" | "notify" | "t" | "n") {
        return Err(AppError::Validation(format!(
            "invalid line role: {role}"
        )));
    }
    let (mut resolved_folders, resolved_notes) = match (folders, notes) {
        (Some(f), Some(n)) => (f, n),
        (f_opt, n_opt) => {
            if let Some(ws_id) = workspace_id.clone() {
                let conn = state.db.lock();
                resolve_line_parse_vocab(&conn, &ws_id, f_opt, n_opt)?
            } else {
                (f_opt.unwrap_or_default(), n_opt.unwrap_or_default())
            }
        }
    };
    // 원천 폴더의 보통 이름(받은편지함·Inbox …)도 폴더 낱말로 — 저장 변환(`card_save::lexis`)과 같은 어휘.
    if let Some(ws_id) = workspace_id.as_deref() {
        let conn = state.db.lock();
        let extra = crate::automation::card_save::inbox_aliases(&conn, ws_id, &resolved_folders)?;
        resolved_folders.extend(extra.into_iter().map(|(_, w)| w));
    }
    let loc = locale.as_deref().unwrap_or("ko");
    Ok(crate::automation::nl_parser::parse_line(
        &role,
        &text,
        &resolved_folders,
        &resolved_notes,
        loc,
    ))
}

#[derive(serde::Serialize)]
pub struct DecisionRecorded {
    pub recorded: bool,
}

/// §5.2b 해석 기록 — 질문 답(전·후 단계 줄)에서 해석을 뽑아 「해석 기록」 노트에 붙인다. 뽑을 게 없으면 recorded:false.
#[tauri::command(rename_all = "snake_case")]
pub fn brain_decision_record(state: State<AppState>, workspace_id: String, kind: String, before: String, after: String) -> AppResult<DecisionRecorded> {
    refuse_remote("brain_decision_record")?;
    let mut conn = state.db.lock();
    let (folders, notes) = resolve_line_parse_vocab(&conn, &workspace_id, None, None)?;
    let Some((folder_alias, word, target)) = crate::repo::automation::decisions::derive(&kind, &before, &after, &folders, &notes) else {
        return Ok(DecisionRecorded { recorded: false });
    };
    let recorded = crate::repo::automation::decisions::record(&mut conn, &workspace_id, folder_alias, &word, &target, &crate::util::now_iso())?;
    Ok(DecisionRecorded { recorded })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn brain_card_refine(
    state: State<'_, AppState>,
    workspace_id: String,
    group_id: Option<String>,
    name: Option<String>,
    when: String,
    steps: Vec<String>,
    notify: String,
    locale: Option<String>,
) -> AppResult<crate::automation::nl_refine::RefineCardResult> {
    refuse_remote("brain_card_refine")?;
    let pass = crate::automation::tidy_pass(&state.db.lock(), &workspace_id, "brain:nl_refine");
    let transport = pass.map(|p| p.text_db(&state.db, crate::repo::ai::gateway::Deadline::Interactive));
    crate::automation::nl_refine::refine_card_with_transport(
        &state.db,
        crate::automation::nl_refine::RefineCardInput {
            workspace_id,
            group_id,
            name,
            when,
            steps,
            notify,
            locale,
        },
        &transport,
    )
    .await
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

    #[test]
    fn line_parse_vocab_queries_real_schema_excluding_deleted_archived_and_ai_excluded() {
        let mut conn = setup();
        let ws = folders::active_workspace_id(&conn).unwrap();
        let f_ok = folders::create(&conn, "회의", Some(ws.clone()), None, None, None, None).unwrap().id;
        let f_excl = folders::create(&conn, "비밀폴더", Some(ws.clone()), None, None, None, None).unwrap().id;
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&f_excl]).unwrap();

        let _n_ok = crate::repo::notes::create(&mut conn, &f_ok, Some("요약규칙".to_string()), None).unwrap().note.id;
        let n_del = crate::repo::notes::create(&mut conn, &f_ok, Some("삭제된노트".to_string()), None).unwrap().note.id;
        let n_arch = crate::repo::notes::create(&mut conn, &f_ok, Some("보관된노트".to_string()), None).unwrap().note.id;
        let _n_excl = crate::repo::notes::create(&mut conn, &f_excl, Some("비밀노트".to_string()), None).unwrap().note.id;
        conn.execute("UPDATE notes SET deleted_at='2026-11-01T00:00:00Z' WHERE id=?1", [&n_del]).unwrap();
        conn.execute("UPDATE notes SET archived_at='2026-11-01T00:00:00Z' WHERE id=?1", [&n_arch]).unwrap();

        let (f_names, n_titles) = resolve_line_parse_vocab(&conn, &ws, None, None).unwrap();
        assert!(f_names.contains(&"회의".to_string()));
        assert!(!f_names.contains(&"비밀폴더".to_string()));
        assert!(n_titles.contains(&"요약규칙".to_string()));
        assert!(!n_titles.contains(&"삭제된노트".to_string()));
        assert!(!n_titles.contains(&"보관된노트".to_string()));
        assert!(!n_titles.contains(&"비밀노트".to_string()));

        let parsed = crate::automation::nl_parser::parse_line(
            "step",
            "회의 폴더의 노트를 「요약규칙」대로 요약한다",
            &f_names,
            &n_titles,
            "ko",
        );
        assert!(parsed.segments.iter().any(|s| s.kind == "folder" && s.text.contains("회의")));
        assert!(parsed.segments.iter().any(|s| s.kind == "note" && s.text.contains("요약규칙")));
    }
}

#[cfg(test)]
mod profile_usage_tests {
    use super::*;
    use serde_json::json;

    /// PLAN-2026-11-20 W1: `count` 는 명시 참조만(삭제 확인), 나머지는 **풀리는** 곳 — 비었거나 모르는 id 는 기본 프로필로.
    #[test]
    fn usage_counts_explicit_refs_and_resolves_implicit_ones_to_the_default() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let ws = folders::active_workspace_id(&conn).unwrap();
        brain::enable(&mut conn, &ws).unwrap();
        let n_roles: i64 = conn.query_row("SELECT COUNT(*) FROM automations", [], |r| r.get(0)).unwrap();
        assert!(n_roles >= 2, "켜기 준비가 역할 행을 심는다");
        conn.execute("UPDATE automations SET config_json = json_set(config_json, '$.profile_id', 'work') WHERE id = (SELECT id FROM automations ORDER BY id LIMIT 1)", []).unwrap();
        let entries = [
            ("ai_profiles", json!([{ "id": "work", "name": "업무", "provider": "ollama", "endpoint": "", "api_key": "", "model": "" }])),
            ("chat_ai_profile", json!("work")),
            ("pet_ai_profile", json!("ghost")),
            ("link_ai_profile", json!("")),
            (crate::automation::answer::PRESETS_KEY, json!([
                { "id": "p1", "name": "a", "prompt": "x", "kind": "text", "isBuiltin": false, "hidden": false, "profile_id": "work" },
                { "id": "p2", "name": "b", "prompt": "y", "kind": "text", "isBuiltin": false, "hidden": false }
            ])),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        crate::repo::settings::set(&mut conn, &entries).unwrap();

        let work = profile_usage(&conn, "work").unwrap();
        assert_eq!(work, ProfileUsage { count: 3, services: vec!["chat".into()], presets: 1, roles: 1 });
        let main = profile_usage(&conn, "main").unwrap();
        assert_eq!(main.count, 0, "기본으로 풀리는 곳은 삭제 확인 수에 들지 않는다");
        assert_eq!(main.services, vec!["pet", "collect", "link"], "모르는 id·빈 값·키 없음 = 기본");
        assert_eq!((main.presets, main.roles), (1, n_roles - 1));
    }
}
