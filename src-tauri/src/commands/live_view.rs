// Commands: live_view (specs/commands/live_view.yaml) — 살아 있는 보기(chat-answer-ui W10). 얇은 IPC, 본체는 repo::live_view.
use super::AppState;
use crate::error::AppError;
use crate::repo::live_view::{self, LiveViewResult};
use serde::Serialize;
use tauri::State;

// async + 읽기 연결 — 칸반·달력은 큰 노트북에서 무겁다(SCALABILITY.md §3). 카드 여럿이 열려도 쓰기 잠금과 메인 스레드를 붙잡지 않는다.
#[tauri::command(rename_all = "snake_case")]
pub async fn live_view_read(state: State<'_, AppState>, source: String, note_id: Option<String>) -> Result<LiveViewResult, AppError> {
    state.with_read(|conn| {
        let ws = live_view::workspace_for(conn, note_id.as_deref())?;
        live_view::read_in(conn, &ws, note_id.as_deref(), &source)
    })
}

#[derive(Debug, Serialize)]
pub struct LiveViewExpandOutput {
    pub md: String,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn live_view_expand(state: State<'_, AppState>, note_id: String, md: String) -> Result<LiveViewExpandOutput, AppError> {
    state.with_read(|conn| {
        let ws = live_view::workspace_for(conn, Some(&note_id))?;
        Ok(LiveViewExpandOutput { md: live_view::expand(conn, &ws, &md) })
    })
}
