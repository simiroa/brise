// 자동화가 노트별로 바꾼 것 — 저널을 접어 읽는다(PLAN-2026-11-10-brain-roles W2). 읽기 전용.
use super::AppState;
use crate::error::{AppError, AppResult};
use crate::repo::automation::journal::{self, NoteChange};
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct AutomationRunChangesResult {
    pub changes: Vec<NoteChange>,
}

// sync-ok: 인덱스를 타는 저널 읽기(노트·실행 단위, 수십 줄)
#[tauri::command(rename_all = "snake_case")]
pub fn automation_run_changes(state: State<AppState>, run_id: Option<String>, note_id: Option<String>, since: Option<String>) -> AppResult<AutomationRunChangesResult> {
    if run_id.is_none() && note_id.is_none() {
        return Err(AppError::Validation("run_id or note_id required".into()));
    }
    let conn = state.db.lock();
    Ok(AutomationRunChangesResult { changes: journal::changes(&conn, run_id.as_deref(), note_id.as_deref(), since.as_deref())? })
}
