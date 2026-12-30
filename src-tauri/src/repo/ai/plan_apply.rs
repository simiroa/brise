// repo/ai/plan_apply.rs — 에이전트 계획 적용: 좁고 내구성 있는 쓰기 경계(PLAN-2026-10-08 W1).
//
// 원래 commands/ai.rs 에 있던 `apply_plan_action` 과 영수증·범위 검증을 옮겨 왔다. 호출자는 둘이다 —
// 사용자가 검토한 수동 계획(`ai_apply_plan`, `Actor::AiPlan`)과 세컨드 브레인 워커(`Actor::Automation`).
// 모든 쓰기가 이 한 지점을 지나므로 규칙도 여기서 한 번만 건다:
//   · 모든 호출자 — AI 제외 폴더 거부(범위·목적지), 범위 검증, 영수증 멱등, Immediate 트랜잭션.
//   · `Actor::Automation` 만 — M1 §0 역할 권한표(`automation::policy::role_allows`, `gate::folder_allows` 경유) + 공통 금지(삭제·병합·사람 글 수정·
//     태그 빼기·제목 바꾸기·`- [ ]` 삽입). 수동 계획은 사용자가 보고 승인한 것이라 역할을 따지지 않는다.
//   · 사용자 AI 히스토리(`record_history`)는 수동 계획만 남긴다 — 백그라운드 쓰기가 50행을 밀어내면 안 된다(F5, R15).
use super::gate::{self, ActionKind};
use super::record_history;
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::automation::journal;
use crate::repo::provenance::{self, SetBy};
use crate::repo::{activity, attachments, fts, note_tags, notes, sections, taxonomy};
use crate::util::{new_id, today_ymd_local};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AiPlanActionKind {
    CreateNote,
    UpdateNote,
    DeleteNote,
    MergeNotes,
    /// `note_id` 를 `folder_id` 로 옮긴다.
    MoveNote,
    /// 노트 끝에 새 텍스트 섹션(`section_name?`, `body_md`).
    AppendSection,
    /// 기존 텍스트 섹션 끝에 `text` 를 덧붙인다(충돌 없는 덧붙이기라 토큰이 필요 없다).
    AppendToSection,
    /// 제목·태그·날짜·지역·상태를 한 동작으로. 칸마다 선택.
    SetMeta,
    /// 섹션 본문 다시 쓰기 — `expected_updated_at` 토큰이 현재와 다르면 CONFLICT(AI 가 양보한다).
    UpdateSection,
    /// `note_id` → `to_note_id` 내부 링크 첨부(백링크·관계도 선은 이 첨부에서만 생긴다).
    LinkNotes,
    // ── 챗 쓰기 묶음(PLAN-2026-11-02 W9) — 사용자가 승인한 챗 계획만. 자동화는 거부(`reject_destructive`).
    /// `section_id` 의 `line_index` 번째 체크박스를 뒤집는다 — `expected_checked` 가 지금과 다르면 CONFLICT(`todo_toggle` 과 같은 규칙).
    TodoToggle,
    /// 웹 링크 첨부(`url`, 이름 = `title` 또는 url).
    AddLink,
    /// 관련 날짜 한 행(`note_date_add` 와 같은 검증): year/month/day/start_time/end_time/rrule/remind/label.
    AddDate,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct AiPlanActionPayload {
    pub note_id: Option<String>,
    pub source_note_ids: Option<Vec<String>>,
    pub title: Option<String>,
    pub body_md: Option<String>,
    pub folder_id: Option<String>,
    // 아래는 W1 에서 더한 칸 — 영수증 해시(`action_payload_hash`)가 기존 계획과 같게 비어 있으면 직렬화하지 않는다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    /// `"add"`(기본) | `"replace"` — 자동화는 add 만(태그 빼기 금지).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub month: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub day: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    /// 지역 좌표는 호출자가 미리 해결해 넘긴다(트랜잭션 안에서 네트워크를 부르지 않는다, F23).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lat: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lng: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    // W9 챗 쓰기 묶음 칸 — 비어 있으면 직렬화하지 않아 기존 영수증 해시가 그대로다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_index: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_checked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rrule: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remind: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// 사람 액터가 만든 섹션의 `ai_origin`(챗 = "chat", W3). 자동화는 무시하고 정의 id 를 쓴다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_origin: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct AiPlanAction {
    pub action_id: String,
    pub kind: AiPlanActionKind,
    pub payload: AiPlanActionPayload,
}

/// App-hydrated plan scope. Model output never supplies this: it proves which current notes and
/// folders the user reviewed, and makes an old plan fail closed if its target changes meanwhile.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct AiPlanScope {
    pub note_revisions: HashMap<String, String>,
    pub note_folder_ids: HashMap<String, String>,
    pub folder_ids: Vec<String>,
}

impl AiPlanScope {
    /// 현재 DB 기준으로 범위를 채운다 — 워커가 자기 대상 노트·폴더로 부른다(수동 경로는 화면이 채운다).
    pub fn hydrate(conn: &Connection, note_ids: &[String], folder_ids: Vec<String>) -> AppResult<Self> {
        let mut scope = AiPlanScope { folder_ids, ..Default::default() };
        for id in note_ids {
            let (rev, folder): (String, String) = conn
                .query_row("SELECT updated_at, folder_id FROM notes WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()
                .map_err(dberr)?
                .ok_or_else(|| AppError::NotFound(format!("note not found: {id}")))?;
            scope.note_revisions.insert(id.clone(), rev);
            scope.note_folder_ids.insert(id.clone(), folder);
        }
        Ok(scope)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AiPlanActionStatus {
    Applied,
    AlreadyApplied,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct AiPlanActionResult {
    pub action_id: String,
    pub status: AiPlanActionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 누가 쓰는가 — 판정(역할 게이트)과 부수 기록(히스토리·활동·이벤트 origin)을 가른다. 삭제가 없으므로 `deleted_by`
/// 자리는 만들지 않는다(M1). `Actor` 는 활동 기록 `actor` 와 되돌리기 저널에 쓰인다(W3·W6).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Actor {
    User,
    Remote,
    /// 사용자가 검토·승인한 수동 계획.
    AiPlan,
    /// 세컨드 브레인 워커 — 자동화 정의 id.
    Automation(String),
    Undo,
}

impl Actor {
    pub fn is_automation(&self) -> bool {
        matches!(self, Actor::Automation(_))
    }
}

/// 주입 가능한 시계 — 판정·시각 기록이 `now` 를 이 함수에서만 얻는다(시나리오가 시각을 고정해 시험한다).
pub type Clock<'a> = &'a dyn Fn() -> String;

pub fn validate_execution_key(label: &str, value: &str) -> AppResult<()> {
    if value.trim().is_empty() || value.len() > 128 {
        return Err(AppError::Validation(format!("{label} must be 1..=128 characters")));
    }
    Ok(())
}

fn receipt_for(
    conn: &Connection,
    execution_id: &str,
    action_id: &str,
) -> AppResult<Option<(String, String, Option<String>, Option<String>)>> {
    conn.query_row(
        "SELECT payload_hash, status, note_id, error FROM ai_plan_action_receipts WHERE execution_id=?1 AND action_id=?2",
        params![execution_id, action_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .optional()
    .map_err(dberr)
}

fn record_failed_receipt(
    conn: &Connection,
    execution_id: &str,
    action_id: &str,
    payload_hash: &str,
    error: &AppError,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO ai_plan_action_receipts(execution_id, action_id, payload_hash, status, note_id, error, created_at)
         VALUES (?1, ?2, ?3, 'failed', NULL, ?4, ?5)
         ON CONFLICT(execution_id, action_id) DO UPDATE SET
           status='failed', note_id=NULL, error=excluded.error, created_at=excluded.created_at",
        params![execution_id, action_id, payload_hash, error.to_string(), now],
    )
    .map_err(dberr)?;
    Ok(())
}

fn action_payload_hash(action: &AiPlanAction) -> AppResult<String> {
    let canonical = serde_json::to_vec(action)
        .map_err(|error| AppError::Validation(format!("could not serialize plan action: {error}")))?;
    let mut hasher = Sha256::new();
    hasher.update(canonical);
    Ok(hex::encode(hasher.finalize()))
}

fn folder_row(tx: &Transaction<'_>, folder_id: &str) -> AppResult<(String, bool)> {
    let workspace_id: String = tx
        .query_row("SELECT workspace_id FROM folders WHERE id=?1", [folder_id], |row| row.get(0))
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| AppError::NotFound(format!("folder not found: {folder_id}")))?;
    // 제외 판정은 gate 한 곳(자기 OR 부모, 폴더 없음 → 제외) — 여기서 SQL 로 다시 계산하지 않는다.
    Ok((workspace_id, super::gate::is_ai_excluded(tx, folder_id)?))
}

fn validate_scoped_folder_tx(
    tx: &Transaction<'_>,
    workspace_id: &str,
    scope: &AiPlanScope,
    folder_id: &str,
) -> AppResult<()> {
    if !scope.folder_ids.iter().any(|id| id == folder_id) {
        return Err(AppError::Validation("plan folder is outside the approved scope".to_string()));
    }
    let (actual_workspace, excluded) = folder_row(tx, folder_id)?;
    if actual_workspace != workspace_id {
        return Err(AppError::Validation("plan folder is outside the approved workspace".to_string()));
    }
    if excluded {
        return Err(AppError::Validation("plan folder is excluded from AI".to_string()));
    }
    Ok(())
}

fn validate_scoped_note_tx(
    tx: &Transaction<'_>,
    workspace_id: &str,
    scope: &AiPlanScope,
    note_id: &str,
) -> AppResult<()> {
    let expected_revision = scope.note_revisions.get(note_id)
        .ok_or_else(|| AppError::Validation("plan note is outside the approved scope".to_string()))?;
    let expected_folder = scope.note_folder_ids.get(note_id)
        .ok_or_else(|| AppError::Validation("plan note folder is outside the approved scope".to_string()))?;
    let row: Option<(String, String, String)> = tx.query_row(
        "SELECT n.updated_at, n.folder_id, f.workspace_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1",
        [note_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).optional().map_err(dberr)?;
    let Some((actual_revision, actual_folder, actual_workspace)) = row else {
        return Err(AppError::NotFound(format!("note not found: {note_id}")));
    };
    if actual_workspace != workspace_id {
        return Err(AppError::Validation("plan note is outside the approved workspace".to_string()));
    }
    if super::gate::is_ai_excluded(tx, &actual_folder)? {
        return Err(AppError::Validation("plan note is in a folder excluded from AI".to_string()));
    }
    if &actual_revision != expected_revision || &actual_folder != expected_folder {
        return Err(AppError::Conflict("plan is stale; note changed after review".to_string()));
    }
    Ok(())
}

/// 새 동작 종류용 범위 검사 — 범위에 든 노트인지·같은 노트북인지·AI 제외가 아닌지만 보고 **현재 폴더**를 돌려준다.
/// 노트 시각·폴더 일치(낡은 계획 판정)는 보지 않는다: 이 종류들은 앞선 동작(이동·덧붙이기)이 같은 노트의 시각을
/// 바꾸는 것이 정상이고, 덮어쓰기(`UpdateSection`)는 섹션 토큰이 따로 지킨다.
fn scoped_note_current_folder(
    tx: &Transaction<'_>,
    workspace_id: &str,
    scope: &AiPlanScope,
    note_id: &str,
) -> AppResult<String> {
    if !scope.note_folder_ids.contains_key(note_id) {
        return Err(AppError::Validation("plan note is outside the approved scope".to_string()));
    }
    let row: Option<(String, String, bool)> = tx.query_row(
        "SELECT n.folder_id, f.workspace_id, n.deleted_at IS NOT NULL FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1",
        [note_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).optional().map_err(dberr)?;
    let Some((folder_id, actual_workspace, trashed)) = row else {
        return Err(AppError::NotFound(format!("note not found: {note_id}")));
    };
    if trashed {
        return Err(AppError::NotFound(format!("note is in trash: {note_id}")));
    }
    if actual_workspace != workspace_id {
        return Err(AppError::Validation("plan note is outside the approved workspace".to_string()));
    }
    if super::gate::is_ai_excluded(tx, &folder_id)? {
        return Err(AppError::Validation("plan note is in a folder excluded from AI".to_string()));
    }
    Ok(folder_id)
}

fn require_body<'a>(payload: &'a AiPlanActionPayload, kind: &str) -> AppResult<&'a str> {
    payload.body_md.as_deref().ok_or_else(|| AppError::Validation(format!("{kind} requires body_md")))
}

fn require_note_id<'a>(payload: &'a AiPlanActionPayload, kind: &str) -> AppResult<&'a str> {
    payload.note_id.as_deref().filter(|id| !id.trim().is_empty())
        .ok_or_else(|| AppError::Validation(format!("{kind} requires note_id")))
}

fn require_field<'a>(value: &'a Option<String>, kind: &str, field: &str) -> AppResult<&'a str> {
    value.as_deref().filter(|v| !v.trim().is_empty())
        .ok_or_else(|| AppError::Validation(format!("{kind} requires {field}")))
}

/// 자동화 호출자에게만 거는 폴더 역할 판정 — 거부는 VALIDATION(수동 계획은 통과).
fn gate_folder(tx: &Transaction<'_>, actor: &Actor, folder_id: &str, kind: ActionKind, label: &str) -> AppResult<()> {
    if actor.is_automation() && !gate::folder_allows(tx, folder_id, kind)? {
        return Err(AppError::Validation(format!("{label} is not permitted in this folder's role")));
    }
    Ok(())
}

/// §0 공통 금지 — 자동화는 할 일 체크박스를 심지 않는다.
fn reject_checkbox(actor: &Actor, text: &str, label: &str) -> AppResult<()> {
    if actor.is_automation() && text.lines().any(|l| l.trim_start().starts_with("- [ ]")) {
        return Err(AppError::Validation(format!("{label} must not insert a task checkbox")));
    }
    Ok(())
}

fn reject_destructive(actor: &Actor, label: &str) -> AppResult<()> {
    if actor.is_automation() {
        return Err(AppError::Validation(format!("{label} is not permitted for automation")));
    }
    Ok(())
}

/// 섹션 `ai_origin` 에 찍는 값 — 자동화는 정의 id, 수동 계획은 payload 의 `ai_origin`(챗) 또는 액션 id.
fn origin_tag(actor: &Actor, action: &AiPlanAction) -> String {
    match actor {
        Actor::Automation(id) => format!("automation:{id}"),
        _ => action.payload.ai_origin.clone().filter(|o| !o.trim().is_empty()).unwrap_or_else(|| action.action_id.clone()),
    }
}

/// 활동 기록 — 자동화 쓰기는 `actor = "automation:<id>"` 로 남기고, 보관 상한은 사람 것과 따로 센다(A7, F17: 자동화 쓰기가
/// 사람 활동을 밀어내지 않는다). 활동 목록·브리핑 "최근 작업"은 사람 행만 본다.
fn log_activity(
    tx: &Transaction<'_>,
    actor: &Actor,
    workspace_id: &str,
    note_id: Option<&str>,
    kind: &str,
    summary: &str,
) -> AppResult<()> {
    let label = match actor {
        Actor::Automation(id) => Some(format!("automation:{id}")),
        _ => None,
    };
    activity::record_tx_as(tx, workspace_id, note_id, kind, summary, None, label.as_deref())
}

/// 파생 오염 전파(R4) — 자동화가 쓴 글이 오염된(`taint` 가 있는) 노트를 `note://<id>` 로 인용하면 쓴 노트는 `derived` 가 된다.
/// 인용만으로 퍼진다: 주제 노트가 수집 글을 인용하면 그 주제 노트도 "바깥 글에서 파생"된 것으로 본다. 이미 표식이 있으면 그대로.
fn propagate_taint(tx: &Transaction<'_>, note_id: &str, written: &str) -> AppResult<()> {
    for id in linked_note_ids(written) {
        let tainted: bool = tx
            .query_row("SELECT taint IS NOT NULL FROM notes WHERE id=?1", [&id], |r| r.get(0))
            .optional()
            .map_err(dberr)?
            .unwrap_or(false);
        if tainted {
            notes::mark_tainted(tx, note_id, "derived")?;
            break;
        }
    }
    Ok(())
}

/// 본문에서 `note://<id>` 링크의 id 들(중복 제거).
fn linked_note_ids(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for part in text.split("note://").skip(1) {
        let id: String = part.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
        if !id.is_empty() && !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

fn kind_name(k: AiPlanActionKind) -> &'static str {
    match k {
        AiPlanActionKind::CreateNote => "create_note",
        AiPlanActionKind::UpdateNote => "update_note",
        AiPlanActionKind::DeleteNote => "delete_note",
        AiPlanActionKind::MergeNotes => "merge_notes",
        AiPlanActionKind::MoveNote => "move_note",
        AiPlanActionKind::AppendSection => "append_section",
        AiPlanActionKind::AppendToSection => "append_to_section",
        AiPlanActionKind::SetMeta => "set_meta",
        AiPlanActionKind::UpdateSection => "update_section",
        AiPlanActionKind::LinkNotes => "link_notes",
        AiPlanActionKind::TodoToggle => "todo_toggle",
        AiPlanActionKind::AddLink => "add_link",
        AiPlanActionKind::AddDate => "add_date",
    }
}

pub(crate) fn create_plan_note_tx(
    tx: &Transaction<'_>,
    folder_id: &str,
    title: Option<&str>,
    body_md: &str,
    now: &str,
) -> AppResult<String> {
    let note_id = new_id();
    let (year, month, day) = today_ymd_local();
    tx.execute(
        "INSERT INTO notes(id, folder_id, title, year, month, day, is_favorite, exported_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, NULL, ?7, ?7)",
        params![note_id, folder_id, title.unwrap_or(crate::util::UNTITLED_NOTE), year, month, day, now],
    ).map_err(dberr)?;
    // PLAN-2026-09-08-dates-rebuild.md W1: 이 경로도 노트 생성 경로다 — position=0 행을 함께 심는다
    // (repo::notes::create_with_sections_with_hook 과 동일 이유, repo::notes::dates::insert_primary_row).
    crate::repo::notes::dates::insert_primary_row(
        tx, &note_id, year, Some(month), Some(day), None, None, None, None, None, false, None, None, now,
    )?;
    provenance::stamp_date(tx, &note_id, SetBy::Default)?; // 날짜를 정한 사람이 없다 — 오늘이 기본값
    tx.execute(
        "INSERT INTO sections(id, note_id, name, body_md, position, updated_at)
         VALUES (?1, ?2, 'Overview', ?3, 0, ?4)",
        params![new_id(), note_id, body_md, now],
    ).map_err(dberr)?;
    fts::fts_upsert(tx, &note_id)?;
    Ok(note_id)
}

/// 동작 하나를 한 트랜잭션(IMMEDIATE — 첫 문장이 판정용 SELECT 라 지연 트랜잭션이면 다른 연결이 그 사이 커밋했을 때
/// 쓰기 승격이 SQLITE_BUSY_SNAPSHOT 으로 죽는다, 워커는 자기 연결로 돈다)에서 검증·적용·영수증까지 끝낸다.
fn apply_plan_action(
    conn: &mut Connection,
    workspace_id: &str,
    scope: &AiPlanScope,
    execution_id: &str,
    payload_hash: &str,
    action: &AiPlanAction,
    actor: &Actor,
    now: &str,
) -> AppResult<String> {
    validate_execution_key("execution_id", execution_id)?;
    validate_execution_key("action_id", &action.action_id)?;

    // Every scope check happens after the transaction has started, so a stale plan can't be validated
    // outside the transaction that mutates it.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
    let workspace_exists: bool = tx.query_row("SELECT 1 FROM workspaces WHERE id=?1", [workspace_id], |_| Ok(true))
        .optional().map_err(dberr)?.unwrap_or(false);
    if !workspace_exists {
        return Err(AppError::NotFound(format!("workspace not found: {workspace_id}")));
    }
    let p = &action.payload;
    // 되돌리기 저널(W6) — 쓰기 전 사전 이미지. 섹션 쓰기는 payload 에 note_id 가 없을 수 있어 섹션에서 찾는다.
    let journal_pre = journal::snapshot(&tx, kind_name(action.kind), p)?;
    let (note_id, audit_note_id): (String, Option<String>) = match action.kind {
        AiPlanActionKind::CreateNote => {
            let folder_id = p.folder_id.as_deref().filter(|id| !id.trim().is_empty())
                .ok_or_else(|| AppError::Validation("create_note requires folder_id".to_string()))?;
            let body = require_body(p, "create_note")?;
            validate_scoped_folder_tx(&tx, workspace_id, scope, folder_id)?;
            gate_folder(&tx, actor, folder_id, ActionKind::CreateNote, "create_note")?;
            reject_checkbox(actor, body, "create_note")?;
            let note_id = create_plan_note_tx(&tx, folder_id, p.title.as_deref(), body, now)?;
            if let Some(name) = p.section_name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
                tx.execute("UPDATE sections SET name=?1 WHERE note_id=?2", params![name, note_id]).map_err(dberr)?;
            }
            if !actor.is_automation() && p.ai_origin.as_deref().is_some_and(|o| !o.trim().is_empty()) {
                tx.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", params![origin_tag(actor, action), note_id]).map_err(dberr)?;
            }
            if actor.is_automation() {
                // 자동화가 만든 본문은 AI 글이다 — 이후 요약 다시 쓰기·덧붙이기가 이 표식으로 허용된다.
                tx.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", params![origin_tag(actor, action), note_id]).map_err(dberr)?;
                // AI 가 가꾸는 노트는 잠가 둔다(읽기 전용) — 사람이 잠금을 풀면 "내가 가져간다"는 신호가 된다(R11 축소판, W6).
                tx.execute("UPDATE notes SET content_locked=1 WHERE id=?1", [&note_id]).map_err(dberr)?;
            }
            log_activity(&tx, actor, workspace_id, Some(&note_id), activity::KIND_CREATE, p.title.as_deref().unwrap_or(crate::util::UNTITLED_NOTE))?;
            (note_id, None)
        }
        AiPlanActionKind::UpdateNote | AiPlanActionKind::DeleteNote => {
            let label = if matches!(action.kind, AiPlanActionKind::UpdateNote) { "update_note" } else { "delete_note" };
            reject_destructive(actor, label)?;
            let note_id = require_note_id(p, label)?;
            validate_scoped_note_tx(&tx, workspace_id, scope, note_id)?;
            if matches!(action.kind, AiPlanActionKind::UpdateNote) {
                if p.title.is_none() && p.body_md.is_none() {
                    return Err(AppError::Validation("update_note requires title or body_md".to_string()));
                }
                let current_title: String = tx.query_row("SELECT title FROM notes WHERE id=?1", [note_id], |row| row.get(0)).map_err(dberr)?;
                let current_section: (String, String) = tx.query_row(
                    "SELECT id, body_md FROM sections WHERE note_id=?1 AND kind='text' ORDER BY position LIMIT 1", [note_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                ).optional().map_err(dberr)?.ok_or_else(|| AppError::Validation("update_note requires an existing section".to_string()))?;
                let title_changed = p.title.as_deref().is_some_and(|title| title != current_title);
                let body_changed = p.body_md.as_deref().is_some_and(|body| body != current_section.1);
                if title_changed {
                    tx.execute("UPDATE notes SET title=?1, updated_at=?2 WHERE id=?3", params![p.title.as_deref(), now, note_id]).map_err(dberr)?;
                }
                if let Some(body) = p.body_md.as_deref().filter(|_| body_changed) {
                    sections::write_body_tx(&tx, note_id, &current_section.0, body, now)?;
                }
                if title_changed || body_changed { fts::fts_upsert(&tx, note_id)?; }
                if body_changed {
                    log_activity(&tx, actor, workspace_id, Some(note_id), activity::KIND_EDIT, p.title.as_deref().unwrap_or(&current_title))?;
                }
            } else {
                let title: String = tx.query_row("SELECT title FROM notes WHERE id=?1", [note_id], |row| row.get(0)).map_err(dberr)?;
                tx.execute("UPDATE notes SET deleted_at=?1 WHERE id=?2", params![now, note_id]).map_err(dberr)?;
                fts::fts_delete(&tx, note_id)?;
                log_activity(&tx, actor, workspace_id, Some(note_id), activity::KIND_DELETE, &title)?;
            }
            (note_id.to_string(), Some(note_id.to_string()))
        }
        AiPlanActionKind::MergeNotes => {
            reject_destructive(actor, "merge_notes")?;
            let sources = p.source_note_ids.as_deref().unwrap_or_default();
            if sources.len() < 2 || sources.iter().collect::<HashSet<_>>().len() != sources.len() {
                return Err(AppError::Validation("merge_notes requires at least two distinct source_note_ids".to_string()));
            }
            let folder_id = p.folder_id.as_deref().filter(|id| !id.trim().is_empty())
                .ok_or_else(|| AppError::Validation("merge_notes requires folder_id".to_string()))?;
            let body = require_body(p, "merge_notes")?;
            validate_scoped_folder_tx(&tx, workspace_id, scope, folder_id)?;
            for source_id in sources {
                validate_scoped_note_tx(&tx, workspace_id, scope, source_id)?;
            }
            let note_id = create_plan_note_tx(&tx, folder_id, p.title.as_deref(), body, now)?;
            log_activity(&tx, actor, workspace_id, Some(&note_id), activity::KIND_CREATE, p.title.as_deref().unwrap_or(crate::util::UNTITLED_NOTE))?;
            for source_id in sources {
                let title: String = tx.query_row("SELECT title FROM notes WHERE id=?1", [source_id], |row| row.get(0)).map_err(dberr)?;
                tx.execute("UPDATE notes SET deleted_at=?1 WHERE id=?2", params![now, source_id]).map_err(dberr)?;
                fts::fts_delete(&tx, source_id)?;
                log_activity(&tx, actor, workspace_id, Some(source_id), activity::KIND_DELETE, &title)?;
            }
            (note_id, sources.first().cloned())
        }
        AiPlanActionKind::MoveNote => {
            let note_id = require_note_id(p, "move_note")?;
            let dest = require_field(&p.folder_id, "move_note", "folder_id")?;
            validate_scoped_folder_tx(&tx, workspace_id, scope, dest)?;
            let src = scoped_note_current_folder(&tx, workspace_id, scope, note_id)?;
            if src == dest {
                return Err(AppError::Validation("move_note: note is already in the destination folder".to_string()));
            }
            gate_folder(&tx, actor, &src, ActionKind::MoveOut, "move_note (source)")?;
            gate_folder(&tx, actor, dest, ActionKind::MoveIn, "move_note (destination)")?;
            if actor.is_automation() {
                // 0-B6 런타임 상한 — 모든 자동화 이동이 지나는 한 지점(정돈·쌍둥이·이후 역할 유형).
                crate::repo::automation::runs::guard_move_cap(&tx, note_id, now)?;
            }
            tx.execute("UPDATE notes SET folder_id=?1, updated_at=?2 WHERE id=?3", params![dest, now, note_id]).map_err(dberr)?;
            fts::fts_upsert(&tx, note_id)?;
            (note_id.to_string(), Some(note_id.to_string()))
        }
        AiPlanActionKind::AppendSection => {
            let note_id = require_note_id(p, "append_section")?;
            let body = require_body(p, "append_section")?;
            let folder = scoped_note_current_folder(&tx, workspace_id, scope, note_id)?;
            gate_folder(&tx, actor, &folder, ActionKind::AppendSection, "append_section")?;
            reject_checkbox(actor, body, "append_section")?;
            sections::append_text_tx(&tx, note_id, p.section_name.as_deref(), body, &origin_tag(actor, action), now)?;
            fts::fts_upsert(&tx, note_id)?;
            (note_id.to_string(), Some(note_id.to_string()))
        }
        AiPlanActionKind::AppendToSection => {
            let note_id = require_note_id(p, "append_to_section")?;
            let section_id = require_field(&p.section_id, "append_to_section", "section_id")?;
            let text = require_field(&p.text, "append_to_section", "text")?;
            let folder = scoped_note_current_folder(&tx, workspace_id, scope, note_id)?;
            gate_folder(&tx, actor, &folder, ActionKind::AppendToSection, "append_to_section")?;
            reject_checkbox(actor, text, "append_to_section")?;
            let (body, origin) = text_section_of(&tx, note_id, section_id, "append_to_section")?;
            // L2 ⓐ(PLAN-2026-11-02-brain-longevity): 사람이 고친 **기록(log)** 섹션에는 자동화도 덧붙인다 — 기존 글은 그대로이고
            // (아래 append-only 검사), `ai_origin` 은 NULL 로 남아 사람 글 표시가 유지된다. 요약·역할 없는 사람 섹션은 계속 거부.
            if actor.is_automation() && origin.is_none() && !is_log_section(&tx, section_id)? {
                return Err(AppError::Validation("append_to_section: section is human-authored".to_string()));
            }
            if let Actor::Automation(writer) = actor {
                guard_wiki_section(&tx, section_id, "append_to_section", None, &body, writer)?;
            }
            let sep = if body.is_empty() || body.ends_with('\n') { "" } else { "\n" };
            sections::write_body_tx(&tx, note_id, section_id, &format!("{body}{sep}{text}"), now)?;
            fts::fts_upsert(&tx, note_id)?;
            (note_id.to_string(), Some(note_id.to_string()))
        }
        AiPlanActionKind::UpdateSection => {
            let section_id = require_field(&p.section_id, "update_section", "section_id")?;
            let body = require_body(p, "update_section")?;
            let expected = require_field(&p.expected_updated_at, "update_section", "expected_updated_at")?;
            let note_id = sections::note_id_of(&tx, section_id)?;
            if p.note_id.as_deref().is_some_and(|n| n != note_id) {
                return Err(AppError::Validation("update_section: section does not belong to note_id".to_string()));
            }
            let folder = scoped_note_current_folder(&tx, workspace_id, scope, &note_id)?;
            gate_folder(&tx, actor, &folder, ActionKind::UpdateSection, "update_section")?;
            reject_checkbox(actor, body, "update_section")?;
            let (old_body, origin) = text_section_of(&tx, &note_id, section_id, "update_section")?;
            if actor.is_automation() && origin.is_none() {
                return Err(AppError::Validation("update_section: section is human-authored".to_string()));
            }
            if let Actor::Automation(writer) = actor {
                guard_wiki_section(&tx, section_id, "update_section", Some(body), &old_body, writer)?;
            }
            sections::write_body_checked_tx(&tx, &note_id, section_id, body, expected, &origin_tag(actor, action), now)?;
            fts::fts_upsert(&tx, &note_id)?;
            (note_id.clone(), Some(note_id))
        }
        AiPlanActionKind::SetMeta => {
            let note_id = require_note_id(p, "set_meta")?;
            apply_set_meta(&tx, workspace_id, scope, actor, p, note_id, now)?;
            (note_id.to_string(), Some(note_id.to_string()))
        }
        AiPlanActionKind::LinkNotes => {
            let from = require_note_id(p, "link_notes")?;
            let to = require_field(&p.to_note_id, "link_notes", "to_note_id")?;
            if from == to {
                return Err(AppError::Validation("link_notes: a note cannot link to itself".to_string()));
            }
            let folder = scoped_note_current_folder(&tx, workspace_id, scope, from)?;
            scoped_note_current_folder(&tx, workspace_id, scope, to)?;
            if actor.is_automation() && !gate::folder_allows(&tx, &folder, ActionKind::LinkNotes)? {
                // 예외 하나: 사람이 위키 밖으로 꺼내 간 주제(`user_released`)로 가는 링크는 자료·기록 노트에서도 건다 — 같은 주제를
                // 새로 만들지 않고 꺼낸 노트로 이어 주는 길이다(M1 W6).
                let to_released: bool = tx
                    .query_row(
                        &format!("SELECT 1 FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 AND r.user_released=1 AND r.role IN ({}) LIMIT 1", crate::automation::slot::WIKI_ROLES_SQL),
                        [to],
                        |_| Ok(true),
                    )
                    .optional().map_err(dberr)?.unwrap_or(false);
                if !(to_released && gate::folder_allows(&tx, &folder, ActionKind::SetMeta)?) {
                    return Err(AppError::Validation("link_notes is not permitted in this folder's role".to_string()));
                }
            }
            // `note://` 출처와 내부 링크 첨부는 한 경로(지식 봉투 K1) — 백링크·관계도는 첨부를 그대로 본다.
            crate::repo::knowledge::cite_note(&tx, from, to)?;
            (from.to_string(), Some(from.to_string()))
        }
        AiPlanActionKind::TodoToggle => {
            reject_destructive(actor, "todo_toggle")?;
            let note_id = require_note_id(p, "todo_toggle")?;
            let section_id = require_field(&p.section_id, "todo_toggle", "section_id")?;
            let (line, expected) = match (p.line_index, p.expected_checked) {
                (Some(l), Some(e)) if l >= 0 => (l as usize, e),
                _ => return Err(AppError::Validation("todo_toggle requires line_index >= 0 and expected_checked".to_string())),
            };
            scoped_note_current_folder(&tx, workspace_id, scope, note_id)?;
            let (body, _) = text_section_of(&tx, note_id, section_id, "todo_toggle")?;
            let current = crate::repo::dashboard::parse_checkboxes(&body)
                .get(line)
                .map(|c| c.checked)
                .ok_or_else(|| AppError::Validation(format!("todo_toggle: checkbox line_index out of range: {line}")))?;
            if current != expected {
                return Err(AppError::Conflict(format!("todo_toggle: expected checked={expected}, actual checked={current}")));
            }
            let new_body = crate::repo::dashboard::toggle_checkbox_in_body(&body, line, !expected)
                .ok_or_else(|| AppError::Validation(format!("todo_toggle: failed to toggle line_index {line}")))?;
            sections::write_body_tx(&tx, note_id, section_id, &new_body, now)?;
            fts::fts_upsert(&tx, note_id)?;
            (note_id.to_string(), Some(note_id.to_string()))
        }
        AiPlanActionKind::AddLink => {
            reject_destructive(actor, "add_link")?;
            let note_id = require_note_id(p, "add_link")?;
            let url = require_field(&p.url, "add_link", "url")?;
            scoped_note_current_folder(&tx, workspace_id, scope, note_id)?;
            let name = p.title.as_deref().map(str::trim).filter(|t| !t.is_empty()).unwrap_or(url);
            attachments::insert_link(&tx, note_id, name, url)?;
            (note_id.to_string(), Some(note_id.to_string()))
        }
        AiPlanActionKind::AddDate => {
            reject_destructive(actor, "add_date")?;
            let note_id = require_note_id(p, "add_date")?;
            let year = p.year.ok_or_else(|| AppError::Validation("add_date requires year".to_string()))?;
            scoped_note_current_folder(&tx, workspace_id, scope, note_id)?;
            notes::dates::date_add_tx(
                &tx, note_id, year, p.month, p.day, None, None, None, p.start_time.clone(), p.end_time.clone(),
                p.remind.unwrap_or(false), None, p.rrule.clone(), p.label.clone(),
            )?;
            (note_id.to_string(), Some(note_id.to_string()))
        }
    };
    // 새 동작 종류의 활동 기록(편집) — 구 4종은 위 arm 이 이미 남겼다.
    if matches!(action.kind, AiPlanActionKind::MoveNote | AiPlanActionKind::AppendSection | AiPlanActionKind::AppendToSection | AiPlanActionKind::SetMeta | AiPlanActionKind::UpdateSection | AiPlanActionKind::LinkNotes | AiPlanActionKind::TodoToggle | AiPlanActionKind::AddLink | AiPlanActionKind::AddDate) {
        let title: String = tx.query_row("SELECT title FROM notes WHERE id=?1", [&note_id], |r| r.get(0)).unwrap_or_default();
        log_activity(&tx, actor, workspace_id, Some(&note_id), activity::KIND_EDIT, &title)?;
    }
    // 지식 봉투 생성 기록(K1) — 본문을 쓰는 동작만. AI 행위자(수동 계획·자동화)면 AI 생성, 그 밖(보고서 등 사용자 행위자)은 섹션 출처로 계산.
    if matches!(action.kind, AiPlanActionKind::CreateNote | AiPlanActionKind::MergeNotes | AiPlanActionKind::AppendSection | AiPlanActionKind::AppendToSection | AiPlanActionKind::UpdateSection) {
        let writer = if matches!(actor, Actor::Automation(_) | Actor::AiPlan) { crate::repo::knowledge::Writer::Ai } else { crate::repo::knowledge::Writer::Human };
        crate::repo::knowledge::note_written(&tx, &note_id, writer, now)?;
    }
    // 파생 오염 전파 — 쓴 글이 오염된 노트를 인용하거나(링크) 직접 링크했으면 쓴 노트는 `derived`.
    if actor.is_automation() {
        match action.kind {
            AiPlanActionKind::CreateNote | AiPlanActionKind::AppendSection | AiPlanActionKind::UpdateSection => propagate_taint(&tx, &note_id, p.body_md.as_deref().unwrap_or(""))?,
            AiPlanActionKind::AppendToSection => propagate_taint(&tx, &note_id, p.text.as_deref().unwrap_or(""))?,
            AiPlanActionKind::LinkNotes => {
                if let Some(to) = p.to_note_id.as_deref() {
                    propagate_taint(&tx, &note_id, &format!("note://{to}"))?;
                }
            }
            _ => {}
        }
    }
    journal::record(&tx, execution_id, kind_name(action.kind), &note_id, p, journal_pre, now)?;
    tx.execute(
        "INSERT INTO ai_plan_action_receipts(execution_id, action_id, payload_hash, status, note_id, error, created_at)
         VALUES (?1, ?2, ?3, 'applied', ?4, NULL, ?5)
         ON CONFLICT(execution_id, action_id) DO UPDATE SET
           status='applied', note_id=excluded.note_id, error=NULL, created_at=excluded.created_at",
        params![execution_id, action.action_id, payload_hash, note_id, now],
    ).map_err(dberr)?;
    if !actor.is_automation() {
        record_history(
            &tx,
            workspace_id,
            audit_note_id.as_deref(),
            super::AiAuditEvent::PlanApplied.action_type(),
            None,
            &format!("[plan action applied · {:?}]", action.kind),
        )?;
    }
    tx.commit().map_err(dberr)?;
    Ok(note_id)
}

/// 위키 섹션 보호(R9) — 슬롯 섹션이면 `slot::guard_write` 한 관문이 방식대로 판정한다(풀림·요약/목차 출처·기록 덧붙이기 접두·지침 읽기 전용, B2).
/// 슬롯이 아닌 섹션(사람 섹션)은 여기서 판정하지 않는다 — 그쪽은 호출부의 출처 검사가 맡는다. `new_body` 가 None 이면 덧붙이기라 접두는 구조상 보장된다.
/// 쓰는 자동화 id 는 호출부가 `Actor::Automation` 일 때만 이 함수를 부르므로 늘 있다.
fn guard_wiki_section(tx: &Transaction<'_>, section_id: &str, label: &str, new_body: Option<&str>, old_body: &str, writer: &str) -> AppResult<()> {
    let is_slot = tx
        .query_row("SELECT 1 FROM automation_section_roles WHERE section_id=?1", [section_id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some();
    if !is_slot {
        return Ok(());
    }
    crate::automation::slot::guard_write(tx, section_id, old_body, new_body.unwrap_or(old_body), writer).map_err(|e| AppError::Validation(format!("{label}: {e}")))
}

fn is_log_section(tx: &Transaction<'_>, section_id: &str) -> AppResult<bool> {
    tx.query_row("SELECT 1 FROM automation_section_roles WHERE section_id=?1 AND role='log'", [section_id], |_| Ok(()))
        .optional()
        .map(|r| r.is_some())
        .map_err(dberr)
}

/// 텍스트 섹션 하나의 (본문, ai_origin) — 노트 소속·종류를 함께 확인한다.
fn text_section_of(
    tx: &Transaction<'_>,
    note_id: &str,
    section_id: &str,
    label: &str,
) -> AppResult<(String, Option<String>)> {
    let row: Option<(String, String, String, Option<String>)> = tx
        .query_row(
            "SELECT note_id, kind, body_md, ai_origin FROM sections WHERE id=?1",
            [section_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional().map_err(dberr)?;
    let Some((owner, kind, body, origin)) = row else {
        return Err(AppError::NotFound(format!("section not found: {section_id}")));
    };
    if owner != note_id {
        return Err(AppError::Validation(format!("{label}: section does not belong to the note")));
    }
    if kind != "text" {
        return Err(AppError::Validation(format!("{label}: only text sections can be written")));
    }
    Ok((body, origin))
}

/// `SetMeta` — 한 동작 안에서 칸마다 같은 쓰기 경로를 지난다(날짜는 대표 날짜를 **바꾸고**, 태그는 기본 **더하기**).
fn apply_set_meta(
    tx: &Transaction<'_>,
    workspace_id: &str,
    scope: &AiPlanScope,
    actor: &Actor,
    p: &AiPlanActionPayload,
    note_id: &str,
    now: &str,
) -> AppResult<()> {
    let wants_date = p.year.is_some() || p.month.is_some() || p.day.is_some() || p.start_time.is_some() || p.end_time.is_some();
    let wants_geo = p.region.is_some() || p.lat.is_some() || p.lng.is_some();
    if p.title.is_none() && p.tags.is_none() && p.status.is_none() && !wants_date && !wants_geo {
        return Err(AppError::Validation("set_meta requires at least one field".to_string()));
    }
    let folder = scoped_note_current_folder(tx, workspace_id, scope, note_id)?;
    if actor.is_automation() && !gate::folder_allows(tx, &folder, ActionKind::SetMeta)? {
        // 지침 있는 사용자 폴더 — 빈 날짜·지역만 채운다. 호출자(`meta_guard::fit_to_folder`)가 이미 걸렀어도 관문에서 다시 본다.
        gate_folder(tx, actor, &folder, ActionKind::FillEmptyMeta, "set_meta")?;
        let (date_empty, region_empty) = crate::automation::meta_guard::empty_fields(tx, note_id)?;
        if p.title.is_some() || p.tags.is_some() || p.status.is_some() || (wants_date && !date_empty) || (wants_geo && !region_empty) {
            return Err(AppError::Validation("set_meta may only fill an empty date or region in this folder".to_string()));
        }
    }
    if p.status.is_some() {
        gate_folder(tx, actor, &folder, ActionKind::SetStatus, "set_meta status")?;
    }
    if p.title.is_some() && actor.is_automation() {
        // 제목 바꾸기는 §0 의 "바로 하는 것" 어디에도 없다.
        return Err(AppError::Validation("set_meta: automation does not change titles".to_string()));
    }
    // 출처(0-A4): 워커 = automation, 사람이 검토한 AI 계획·원격 = ai, 사람 직접(수락 포함) = human.
    let by = match actor {
        Actor::Automation(_) => SetBy::Automation,
        Actor::AiPlan | Actor::Remote => SetBy::Ai,
        Actor::User | Actor::Undo => SetBy::Human,
    };
    let replace = match p.tags_mode.as_deref() {
        None | Some("add") => false,
        Some("replace") => true,
        Some(other) => return Err(AppError::Validation(format!("set_meta: unknown tags_mode '{other}'"))),
    };
    if replace && actor.is_automation() {
        return Err(AppError::Validation("set_meta: automation may add tags but never remove them".to_string()));
    }

    if let Some(title) = p.title.as_deref() {
        let title = title.trim();
        if title.is_empty() {
            return Err(AppError::Validation("set_meta: title is empty".to_string()));
        }
        tx.execute("UPDATE notes SET title=?1 WHERE id=?2", params![title, note_id]).map_err(dberr)?;
    }
    if let Some(mut tags) = p.tags.clone() {
        // 태그 값 검증(PLAN-2026-11-18-brain-methods M4, 오너 ⑤) — 자동화는 새 태그를 만들지 않는다: 그 단계 설정 `tag_values`(메타 단계가 고른 값)가
        // 있으면 그 값만, 없으면 노트북에 이미 있는 태그만. 버린 값은 진단에 수만(태그 글은 싣지 않는다, 함정 11). 모든 자동화 태그 쓰기가 여기를 지난다.
        if let Actor::Automation(step) = actor {
            // 통과본에서 읽는다(실행은 검사 통과한 정의를 쓴다 — 통과본 불변식). 통과본이 없는 단계(사람 저장 직후 등)는 지금 행.
            let config: Option<serde_json::Value> = match crate::repo::automation::passed::step_source(tx, workspace_id, step)? {
                crate::repo::automation::passed::StepSource::Passed(def) => def.get("config").cloned(),
                _ => tx
                    .query_row("SELECT config_json FROM automations WHERE id=?1", [step], |r| r.get::<_, String>(0))
                    .optional()
                    .map_err(dberr)?
                    .and_then(|c| serde_json::from_str::<serde_json::Value>(&c).ok()),
            };
            let configured: Vec<String> = config
                .and_then(|c| c.get("tag_values").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()))
                .unwrap_or_default();
            let allowed: Vec<String> = if configured.is_empty() { note_tags::tag_counts(tx, workspace_id)?.into_iter().map(|(t, _)| t).collect() } else { configured };
            let before = tags.len();
            tags.retain(|t| allowed.iter().any(|a| a.eq_ignore_ascii_case(t.trim())));
            if tags.len() < before {
                crate::diag::warn("automation", "tag_dropped", format!("automation {step}: {} tag(s) not in the allowed values", before - tags.len()));
            }
        }
        let names = if replace {
            note_tags::normalize_tag_names(tags)
        } else {
            let mut all = note_tags::tag_names(tx, note_id)?;
            all.extend(tags);
            note_tags::normalize_tag_names(all)
        };
        note_tags::replace_note_tags_as(tx, note_id, &names, by)?;
    }
    if let Some(status) = p.status.clone() {
        let status = Some(status);
        taxonomy::validate_status_for_workspace(tx, workspace_id, &status)?;
        tx.execute("UPDATE notes SET status=?1 WHERE id=?2", params![status, note_id]).map_err(dberr)?;
        provenance::stamp_status(tx, note_id, by)?;
    }
    if wants_date {
        notes::dates::set_primary_event_tx(tx, note_id, p.year, p.month, p.day, p.start_time.clone(), p.end_time.clone())?;
        provenance::stamp_date(tx, note_id, by)?;
    }
    if let Some(region) = p.region.clone() {
        notes::write_region(tx, note_id, Some(region))?;
        provenance::stamp_region(tx, note_id, by)?;
    }
    if p.lat.is_some() || p.lng.is_some() {
        notes::write_location(tx, note_id, p.lat, p.lng)?;
    }
    tx.execute("UPDATE notes SET updated_at=?1 WHERE id=?2", params![now, note_id]).map_err(dberr)?;
    fts::fts_upsert(tx, note_id)?;
    Ok(())
}

/// 계획의 동작들을 차례로 적용한다. 호출자는 DB 락을 쥐고 부른다(수동 경로) 또는 자기 연결로 부른다(워커).
/// 자동화는 노트북 게이트(`ai_enabled`·정책 사다리)를 **그 노트북 값으로** 먼저 통과해야 한다(F2).
pub fn apply_actions(
    conn: &mut Connection,
    workspace_id: &str,
    scope: &AiPlanScope,
    execution_id: &str,
    actions: Vec<AiPlanAction>,
    actor: &Actor,
    now: Clock<'_>,
) -> AppResult<Vec<AiPlanActionResult>> {
    apply_actions_gated(conn, workspace_id, scope, execution_id, actions, actor, now, true)
}

/// `apply_actions` 의 본체. `require_ai_enabled=false` 는 **모델 호출 전에 프라이버시 게이트를 이미 통과한** 엔진(세컨드 브레인 워커)용이다 —
/// 로컬(루프백 Ollama) 모델은 `ai_enabled` 가 꺼져 있어도 도는 게 기존 AI 기능의 규칙(`privacy_gate_ok`)이라, 여기서 다시 막으면
/// 로컬 사용자는 세컨드 브레인을 쓸 수 없다. 정책 사다리(Organize)는 어느 쪽이든 본다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_actions_gated(
    conn: &mut Connection,
    workspace_id: &str,
    scope: &AiPlanScope,
    execution_id: &str,
    actions: Vec<AiPlanAction>,
    actor: &Actor,
    now: Clock<'_>,
    require_ai_enabled: bool,
) -> AppResult<Vec<AiPlanActionResult>> {
    validate_execution_key("execution_id", execution_id)?;
    if actor.is_automation() {
        if require_ai_enabled && !gate::ai_enabled_for(conn, workspace_id)? {
            return Err(AppError::Validation("AI is disabled for this notebook".to_string()));
        }
        if gate::policy_level_for(conn, workspace_id)? < gate::AiPolicyLevel::Organize {
            return Err(AppError::Validation("automation requires AI policy level 'organize' for this notebook".to_string()));
        }
    }
    let mut results = Vec::with_capacity(actions.len());
    for action in actions {
        validate_execution_key("action_id", &action.action_id)?;
        let payload_hash = action_payload_hash(&action)?;
        if let Some((stored_hash, status, note_id, error)) = receipt_for(conn, execution_id, &action.action_id)? {
            if stored_hash != payload_hash {
                return Err(AppError::Conflict("plan action id was reused with a different payload".to_string()));
            }
            // 실패 영수증은 관찰용이다 — 같은 페이로드는 일시적 원인이 사라진 뒤 다시 시도할 수 있다.
            // 바뀐 페이로드는 위에서 CONFLICT 이고 새 검토 뒤 새 action id 를 받아야 한다.
            if status == "applied" {
                results.push(AiPlanActionResult { action_id: action.action_id, status: AiPlanActionStatus::AlreadyApplied, note_id, error });
                continue;
            }
        }
        let stamp = now();
        match apply_plan_action(conn, workspace_id, scope, execution_id, &payload_hash, &action, actor, &stamp) {
            Ok(note_id) => {
                if actor.is_automation() {
                    crate::events::publish_with_origin("automation", Some(&note_id), false);
                } else {
                    crate::events::publish(Some(&note_id), false);
                }
                results.push(AiPlanActionResult { action_id: action.action_id, status: AiPlanActionStatus::Applied, note_id: Some(note_id), error: None });
            }
            Err(error) => {
                record_failed_receipt(conn, execution_id, &action.action_id, &payload_hash, &error, &stamp)?;
                results.push(AiPlanActionResult { action_id: action.action_id, status: AiPlanActionStatus::Failed, note_id: None, error: Some(error.to_string()) });
            }
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations;
    use crate::util::now_iso;

    /// B1(AUDIT-2026-12-05): update_note 가 첫 섹션이 HTML 계열이어도 그 원문을 덮던 구멍 — 첫 **text** 섹션만 대상이다.
    #[test]
    fn update_note_skips_html_family_sections() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrations::run(&mut conn).unwrap();
        let (folder, ws): (String, String) =
            conn.query_row("SELECT id, workspace_id FROM folders LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let t = now_iso();
        conn.execute(
            "INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('n1', ?1, 't', 2026, ?2, ?2)",
            params![folder, t],
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('s-page', 'n1', '', '<p>원문</p>', 0, 'page');
             INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('s-text', 'n1', '', '옛 글', 1, 'text');",
        )
        .unwrap();
        let scope = AiPlanScope::hydrate(&conn, &["n1".to_string()], vec![]).unwrap();
        let action = AiPlanAction {
            action_id: "u1".into(),
            kind: AiPlanActionKind::UpdateNote,
            payload: AiPlanActionPayload { note_id: Some("n1".into()), body_md: Some("새 글".into()), ..Default::default() },
        };
        let res = apply_actions(&mut conn, &ws, &scope, "exec-1", vec![action], &Actor::User, &now_iso).unwrap();
        assert!(matches!(res[0].status, AiPlanActionStatus::Applied), "{:?}", res[0].error);
        let body = |id: &str| -> String { conn.query_row("SELECT body_md FROM sections WHERE id=?1", [id], |r| r.get(0)).unwrap() };
        assert_eq!(body("s-page"), "<p>원문</p>");
        assert_eq!(body("s-text"), "새 글");
    }
}
