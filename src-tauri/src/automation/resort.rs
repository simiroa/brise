//! 기존 노트 다시 나누기(PLAN-2026-11-18-method-presets W6 · P10) — 방식을 바꾼 뒤 묶음 폴더의 노트를 새 구조로 다시 분류하는 장기 작업.
//!
//! 새 엔진이 아니라 **분류 단계의 한 모드**(`run::RunRequest.resort = Some(since)`) — 가림·격리·하루 상한·쓰는 중 건너뛰기·되돌리기 저널이 그대로 따라온다.
//! 다른 점: 후보 = 묶음 폴더(옮겨 받고·내는 폴더, 하위 포함 — 받은편지함은 평소 정돈 몫)의 노트 중 `since` 뒤로 원장에 안 찍힌 것 · 옮기기만(메타·실린 역할·쌍둥이·빈 노트 휴지통·주제 힌트 없음).
//! 빈 노트도 "봤다"고 원장에 찍는다 — 평소 정돈은 받은편지함만 읽으니 원장 줄이 그 노트의 정돈을 막지 않는다(받은편지함으로 옮기면 `ledger_release_if_source` 가 푼다).
//! 실행 기록 하나 = 작업 하나(trigger manual, 보고 `resort`). 하루 상한에 닿거나 [중지]면 남은 수를 남기고 끝난다 — [이어서]는 같은 `since` 로 새 실행을 건다.
//! 도는 동안 그 분류 단계의 자리를 쥔다 — 평소 정돈은 `already_running` 으로 다음 틱에(PLAN §6 W6 메모).
use super::methods;
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::gate::{ActionKind, Role};
use crate::repo::automation::runs;
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// 도는 작업(노트북 → 진행). 큐에 넣을 때 들어가고 워커가 끝내면 빠진다(`finish`).
#[derive(Debug, Clone, Default, Serialize)]
pub struct Live {
    pub run_id: String,
    pub done: usize,
    pub total: usize,
}

fn live() -> &'static Mutex<HashMap<String, Live>> {
    static M: OnceLock<Mutex<HashMap<String, Live>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn stops() -> &'static Mutex<HashSet<String>> {
    static S: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

pub fn running(ws: &str) -> bool {
    live().lock().contains_key(ws)
}

/// 방식 바꾸기·되돌리기가 부른다 — 도는 동안 카드·폴더를 갈아엎으면 작업이 지워진 단계 위에서 돈다.
pub fn refuse_if_running(ws: &str) -> AppResult<()> {
    if running(ws) {
        return Err(AppError::Validation("brain_resort_running: re-sorting existing notes is still running — stop it first".into()));
    }
    Ok(())
}

pub(crate) fn stopped(run_id: &str) -> bool {
    stops().lock().contains(run_id)
}

pub(crate) fn progress(ws: &str, run_id: &str, done: usize, total: usize) {
    if let Some(l) = live().lock().get_mut(ws).filter(|l| l.run_id == run_id) {
        l.done = done.min(total);
        l.total = total;
    }
}

/// 워커가 요청을 끝냈을 때(돌았든 거부됐든) — 진행·중지 표식을 지운다.
pub(crate) fn finish(ws: &str, run_id: &str) {
    live().lock().remove(ws);
    stops().lock().remove(run_id);
}

/// 다시 나눌 폴더 — 방식 묶음(골격 폴더 + 하위) 안에서 옮겨 받고·내는 폴더. 받은편지함(평소 정돈이 본다)·위키·지침·보관(꺼내기 금지)의 노트는 건드리지 않는다.
pub(crate) fn pool(conn: &Connection, ws: &str, step_id: &str) -> AppResult<Vec<String>> {
    let st = methods::state(conn, ws)?;
    let bundle = crate::repo::folders::with_children(conn, &st.folders.values().cloned().collect::<Vec<_>>())?;
    let (scope, _) = super::run::step_json(conn, ws, step_id)?;
    let sources = super::run::source_folders_for(conn, ws, &scope)?;
    let movable: Vec<String> = crate::repo::ai::plan::folder::role_folders(conn, ws)?
        .into_iter()
        .filter(|f| f.role != Role::Source && super::policy::role_allows(Some(f.role), ActionKind::MoveIn) && super::policy::role_allows(Some(f.role), ActionKind::MoveOut))
        .map(|f| f.id)
        .collect();
    Ok(bundle.into_iter().filter(|id| !sources.contains(id) && movable.contains(id)).collect())
}

/// 다시 나눌 노트를 고르는 조건(`n`·`f` 별칭, ?1 = 노트북, ?2 = 단계, ?3 = since) — 묶음 폴더 목록은 부르는 쪽이 `IN (…)` 으로 붙인다.
/// 원장은 `since` 뒤에 찍힌 줄만 본다(이 작업이 이미 본 노트). 결정 노트(L1 ⓖ)는 사람 기록이라 뺀다.
pub(crate) fn eligible_sql(pool: &[String]) -> String {
    let ids = pool.iter().map(|id| format!("'{}'", id.replace('\'', "''"))).collect::<Vec<_>>().join(",");
    format!(
        "f.workspace_id=?1 AND f.ai_excluded=0 AND {} AND n.deleted_at IS NULL AND n.archived_at IS NULL AND n.folder_id IN ({ids})
         AND NOT EXISTS (SELECT 1 FROM automation_ledger l WHERE l.automation_id=?2 AND l.note_id=n.id AND l.at>=?3)
         AND NOT EXISTS (SELECT 1 FROM sections s WHERE s.note_id=n.id AND s.ai_origin='chat_decision')",
        crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded")
    )
}

/// 아직 안 본 노트 수(진행률의 전체·끝날 때 남은 수).
pub(crate) fn left(conn: &Connection, ws: &str, step_id: &str, since: &str) -> AppResult<usize> {
    let pool = pool(conn, ws, step_id)?;
    if pool.is_empty() {
        return Ok(0);
    }
    let sql = format!("SELECT COUNT(*) FROM notes n JOIN folders f ON f.id=n.folder_id WHERE {}", eligible_sql(&pool));
    conn.query_row(&sql, params![ws, step_id, since], |r| r.get::<_, i64>(0)).map(|n| n as usize).map_err(dberr)
}

/// 마지막 다시 나누기 실행(보고 `resort` 가 있는 이 단계의 실행).
fn last(conn: &Connection, step_id: &str) -> AppResult<Option<(String, String, Value, i64)>> {
    conn.query_row(
        "SELECT id, status, report_json, applied_count FROM automation_runs WHERE automation_id=?1 AND json_extract(report_json,'$.resort.since') IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 1",
        [step_id],
        |r| Ok((r.get(0)?, r.get(1)?, serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or(Value::Null), r.get(3)?)),
    )
    .optional()
    .map_err(dberr)
}

/// 다시 나누기가 도는 분류 단계 — 켜진 분류 단계 중 지금 방식이 만든 카드의 것 먼저(방식을 바꾸면 기본 카드는 꺼진다).
fn classify_step(conn: &Connection, ws: &str) -> AppResult<String> {
    let mine = serde_json::to_string(&methods::state(conn, ws)?.groups).map_err(|e| AppError::Io(e.to_string()))?;
    conn.query_row(
        "SELECT a.id FROM automations a JOIN automation_state s ON s.automation_id=a.id LEFT JOIN automation_groups g ON g.id=a.group_id
         WHERE a.workspace_id=?1 AND a.kind='tidy' AND s.enabled=1
         ORDER BY a.group_id IN (SELECT value FROM json_each(?2)) DESC, g.rank, a.step_no, a.created_at, a.id LIMIT 1",
        params![ws, mine],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)?
    .ok_or_else(|| AppError::Validation("brain_resort_no_classify: this notebook has no classify card turned on".into()))
}

/// 작업을 큐에 건다. `resume` = 마지막 작업의 `since` 를 이어 쓴다(이미 본 노트는 건너뜀) — 없으면 새로.
pub fn start(conn: &Connection, ws: &str, resume: bool) -> AppResult<String> {
    refuse_if_running(ws)?;
    let step = classify_step(conn, ws)?;
    let now = crate::util::now_iso();
    let since = match resume {
        true => last(conn, &step)?.and_then(|(_, _, r, _)| r.pointer("/resort/since").and_then(Value::as_str).map(str::to_string)).unwrap_or_else(|| now.clone()),
        false => now.clone(),
    };
    let run_id = runs::create_run(conn, &step, "manual", false, &now)?;
    live().lock().insert(ws.to_string(), Live { run_id: run_id.clone(), done: 0, total: 0 });
    super::enqueue(super::RunRequest { workspace_id: ws.to_string(), run_id: run_id.clone(), dry_run: false, limit: None, automation_id: Some(step), resort: Some(since) });
    super::wake();
    Ok(run_id)
}

/// [중지] — 지금 노트까지 하고 멈춘다(옮긴 것은 그대로, 되돌리기는 실행 기록에서).
pub fn stop(ws: &str) -> bool {
    match live().lock().get(ws) {
        Some(l) => stops().lock().insert(l.run_id.clone()),
        None => false,
    }
}

#[derive(Debug, Serialize)]
pub struct Done {
    pub run_id: String,
    pub status: String,
    pub moved: i64,
    /// 아직 안 본 노트 — 0 보다 크면 [이어서].
    pub left: i64,
    pub stopped: bool,
    pub cap_reached: bool,
}

#[derive(Debug, Serialize)]
pub struct Status {
    pub running: Option<Live>,
    pub last: Option<Done>,
}

pub fn status(conn: &Connection, ws: &str) -> AppResult<Status> {
    let running = live().lock().get(ws).cloned();
    let last = match classify_step(conn, ws).ok() {
        Some(step) => last(conn, &step)?.filter(|(id, ..)| running.as_ref().is_none_or(|l| &l.run_id != id)).map(|(run_id, status, r, moved)| Done {
            run_id,
            status,
            moved,
            left: r.pointer("/resort/left").and_then(Value::as_i64).unwrap_or(0),
            stopped: r.pointer("/resort/stopped").and_then(Value::as_bool).unwrap_or(false),
            cap_reached: r.pointer("/resort/cap").and_then(Value::as_bool).unwrap_or(false),
        }),
        None => None,
    };
    Ok(Status { running, last })
}

#[cfg(test)]
#[path = "resort_tests.rs"]
mod tests;
