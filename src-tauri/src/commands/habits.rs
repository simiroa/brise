// Commands: habit_* (specs/commands/habits.yaml) — 브리핑 습관. Thin Tauri IPC wrappers over repo::habits.
use super::AppState;
use crate::error::AppError;
use crate::models::{Habit, HabitHistory, HabitTodayItem, HabitWeek};
use crate::repo::{folders, habits, settings};
use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

fn ws_or_active(conn: &Connection, workspace_id: Option<String>) -> Result<String, AppError> {
    match workspace_id {
        Some(w) => Ok(w),
        None => folders::active_workspace_id(conn),
    }
}

#[derive(Serialize)]
pub struct HabitListResult {
    pub habits: Vec<Habit>,
}

#[derive(Serialize)]
pub struct HabitTodayResult {
    pub items: Vec<HabitTodayItem>,
}

#[derive(Serialize)]
pub struct HabitOkResult {
    pub ok: bool,
}

#[derive(Serialize)]
pub struct HabitCheckResult {
    pub habit_id: String,
    pub day: String,
    pub done: bool,
}

#[tauri::command(rename_all = "snake_case")]
pub fn habit_list(state: State<AppState>, workspace_id: Option<String>) -> Result<HabitListResult, AppError> {
    let conn = state.db.lock();
    let ws = ws_or_active(&conn, workspace_id)?;
    Ok(HabitListResult { habits: habits::list(&conn, &ws)? })
}

#[tauri::command(rename_all = "snake_case")]
pub fn habit_create(
    state: State<AppState>,
    workspace_id: Option<String>,
    title: String,
    icon: Option<String>,
    hue: Option<i64>,
    weekday_mask: Option<i64>,
    time_of_day: Option<String>,
    target_per_week: Option<i64>,
    target_per_month: Option<i64>,
    ends_on: Option<String>,
    remind_at: Option<String>,
    kind: Option<String>,
    count_target: Option<i64>,
    count_dir: Option<String>,
    count_unit: Option<String>,
    count_period: Option<String>,
    remind_days_before: Option<String>,
    starts_on: Option<String>,
) -> Result<Habit, AppError> {
    let conn = state.db.lock();
    let ws = ws_or_active(&conn, workspace_id)?;
    let goal = habits::Goal { target_per_week, target_per_month, ends_on: ends_on.as_deref(), remind_at: remind_at.as_deref(), kind: kind.as_deref(), count_target, count_dir: count_dir.as_deref(), count_unit: count_unit.as_deref(), count_period: count_period.as_deref(), remind_days_before: remind_days_before.as_deref(), starts_on: starts_on.as_deref() };
    habits::create(&conn, &ws, &title, icon.as_deref(), hue, weekday_mask.unwrap_or(127), time_of_day.as_deref(), goal)
}

#[tauri::command(rename_all = "snake_case")]
pub fn habit_update(
    state: State<AppState>,
    id: String,
    title: Option<String>,
    icon: Option<String>,
    hue: Option<i64>,
    weekday_mask: Option<i64>,
    archived: Option<bool>,
    time_of_day: Option<String>,
    target_per_week: Option<i64>,
    target_per_month: Option<i64>,
    ends_on: Option<String>,
    remind_at: Option<String>,
    kind: Option<String>,
    count_target: Option<i64>,
    count_dir: Option<String>,
    count_unit: Option<String>,
    count_period: Option<String>,
    remind_days_before: Option<String>,
    starts_on: Option<String>,
) -> Result<Habit, AppError> {
    let conn = state.db.lock();
    // icon/hue/목표·기한은 항상 통째 교체(null=지움) — timeline_routine_update 의 color_hue 와 같은 자세.
    let goal = habits::Goal { target_per_week, target_per_month, ends_on: ends_on.as_deref(), remind_at: remind_at.as_deref(), kind: kind.as_deref(), count_target, count_dir: count_dir.as_deref(), count_unit: count_unit.as_deref(), count_period: count_period.as_deref(), remind_days_before: remind_days_before.as_deref(), starts_on: starts_on.as_deref() };
    habits::update(&conn, &id, title.as_deref(), icon.as_deref(), hue, weekday_mask, archived, time_of_day.as_deref(), goal)
}

// sync-ok: 보관 습관 한 노트북 목록 — 인덱스 한 번 조회
#[tauri::command(rename_all = "snake_case")]
pub fn habit_list_archived(state: State<AppState>, workspace_id: Option<String>) -> Result<HabitListResult, AppError> {
    let conn = state.db.lock();
    let ws = ws_or_active(&conn, workspace_id)?;
    Ok(HabitListResult { habits: habits::list_archived(&conn, &ws)? })
}

#[derive(Serialize)]
pub struct HabitSkipResult {
    pub habit_id: String,
    pub day: String,
    pub skipped: bool,
}

// sync-ok: 한 행 INSERT/DELETE — habit_check 와 같은 무게
#[tauri::command(rename_all = "snake_case")]
pub fn habit_skip(state: State<AppState>, habit_id: String, day: String, skipped: bool) -> Result<HabitSkipResult, AppError> {
    let conn = state.db.lock();
    let skipped = habits::skip(&conn, &habit_id, &day, skipped)?;
    Ok(HabitSkipResult { habit_id, day, skipped })
}

// sync-ok: 한 행 UPDATE
#[tauri::command(rename_all = "snake_case")]
pub fn habit_set_archived(state: State<AppState>, id: String, archived: bool) -> Result<Habit, AppError> {
    let conn = state.db.lock();
    habits::set_archived(&conn, &id, archived)
}

#[tauri::command(rename_all = "snake_case")]
pub fn habit_delete(state: State<AppState>, id: String) -> Result<HabitOkResult, AppError> {
    let conn = state.db.lock();
    Ok(HabitOkResult { ok: habits::delete(&conn, &id)? })
}

#[tauri::command(rename_all = "snake_case")]
pub fn habit_reorder(
    state: State<AppState>,
    workspace_id: Option<String>,
    ids: Vec<String>,
) -> Result<HabitOkResult, AppError> {
    let conn = state.db.lock();
    let ws = ws_or_active(&conn, workspace_id)?;
    habits::reorder(&conn, &ws, &ids)?;
    Ok(HabitOkResult { ok: true })
}

#[tauri::command(rename_all = "snake_case")]
pub fn habit_check(
    state: State<AppState>,
    habit_id: String,
    day: String,
    done: bool,
    count: Option<i64>,
) -> Result<HabitCheckResult, AppError> {
    let conn = state.db.lock();
    // 횟수형은 count(절대값)로 맞춘다 — done 은 무시. 체크형은 done.
    let done = match count {
        Some(c) => habits::set_count(&conn, &habit_id, &day, c)? > 0,
        None => habits::check(&conn, &habit_id, &day, done)?,
    };
    Ok(HabitCheckResult { habit_id, day, done })
}

#[derive(Serialize)]
pub struct HabitChecksClearResult {
    pub habit_id: String,
    pub cleared: i64,
}

/// 편집 모달의 "전체 리셋" — 그 습관의 체크 전부 삭제(습관은 유지).
// sync-ok: 습관 하나의 habit_checks 행 삭제 — habit_check 와 같은 무게.
#[tauri::command(rename_all = "snake_case")]
pub fn habit_checks_clear(state: State<AppState>, habit_id: String) -> Result<HabitChecksClearResult, AppError> {
    let conn = state.db.lock();
    let cleared = habits::clear_checks(&conn, &habit_id)? as i64;
    Ok(HabitChecksClearResult { habit_id, cleared })
}

#[tauri::command(rename_all = "snake_case")]
pub fn habit_week(
    state: State<AppState>,
    workspace_id: Option<String>,
    day: String,
    week_start: Option<String>,
    goal_week_start: Option<String>,
) -> Result<HabitWeek, AppError> {
    let conn = state.db.lock();
    let ws = ws_or_active(&conn, workspace_id)?;
    habits::week(&conn, &ws, &day, week_start.as_deref(), goal_week_start.as_deref())
}

/// 오늘의 습관 목록 — 챗 읽기 도구 `habit_today` 와 폰/MCP 가 쓴다. `day` 생략 = 이 기기의 오늘.
// sync-ok: 활성 노트북 습관(수십) × PK 조회 — habit_week 과 같은 무게.
#[tauri::command(rename_all = "snake_case")]
pub fn habit_today(state: State<AppState>, workspace_id: Option<String>, day: Option<String>) -> Result<HabitTodayResult, AppError> {
    let conn = state.db.lock();
    let ws = ws_or_active(&conn, workspace_id)?;
    let day = day.unwrap_or_else(|| crate::util::today_local_iso());
    let week_start = settings::get_all(&conn)?
        .get("week_start")
        .and_then(|v| v.as_str())
        .filter(|v| matches!(*v, "monday" | "sunday"))
        .map(str::to_string);
    Ok(HabitTodayResult { items: habits::today(&conn, &ws, &day, week_start.as_deref())? })
}

/// 브리핑 "오늘의 습관" 12주 히트맵 — repo::habits::history(날별 scheduled/done, 생성일 이전 제외).
// sync-ok: 범위 ≤400일 × 습관 수(수십) — habit_week 과 같은 무게의 PK·인덱스 조회.
#[tauri::command(rename_all = "snake_case")]
pub fn habit_history(
    state: State<AppState>,
    workspace_id: Option<String>,
    from: String,
    to: String,
    habit_id: Option<String>,
    week_start: Option<String>,
) -> Result<HabitHistory, AppError> {
    let conn = state.db.lock();
    let ws = ws_or_active(&conn, workspace_id)?;
    habits::history(&conn, &ws, &from, &to, habit_id.as_deref(), week_start.as_deref())
}
