// 브리핑 습관 — specs/db/schemas/habits.sql, specs/commands/habits.yaml (PLAN-2026-09-30-briefing).
// 시간 없이 날짜별로 체크한다. `timeline_routine`(시간축 반복 블록)·`routine`(노트-연결 반복 체크)와
// 별개 — 혼동 금지. 날짜는 전부 로컬일 'YYYY-MM-DD' 문자열이고 서버는 시계를 보지 않는다.
use crate::error::{db as dberr, AppError, AppResult};
use crate::models::{Habit, HabitDay, HabitHistory, HabitHistoryDay, HabitPeriod, HabitWeek, HabitWeekRow};
use crate::util::{new_id, now_iso};
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};

pub(crate) const SELECT_COLUMNS: &str =
    "id, workspace_id, title, icon, hue, weekday_mask, position, archived_at, created_at, time_of_day, target_per_week, ends_on, target_per_month, remind_at, kind, count_target, count_dir, count_unit, count_period, remind_days_before, starts_on";

pub(crate) fn row_to_habit(row: &rusqlite::Row) -> rusqlite::Result<Habit> {
    Ok(Habit {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        title: row.get(2)?,
        icon: row.get(3)?,
        hue: row.get(4)?,
        weekday_mask: row.get(5)?,
        position: row.get(6)?,
        archived_at: row.get(7)?,
        created_at: row.get(8)?,
        time_of_day: row.get(9)?,
        target_per_week: row.get(10)?,
        ends_on: row.get(11)?,
        target_per_month: row.get(12)?,
        remind_at: row.get(13)?,
        kind: row.get(14)?,
        count_target: row.get(15)?,
        count_dir: row.get(16)?,
        count_unit: row.get(17)?,
        count_period: row.get(18)?,
        remind_days_before: row.get(19)?,
        starts_on: row.get(20)?,
    })
}

/// 주·월 N회 목표·기한(GRILL-2026-11-03 H4·F4) — 기본값 = 요일 지정만·무기한. create·update 가 함께 받는다.
#[derive(Debug, Default, Clone, Copy)]
pub struct Goal<'a> {
    pub target_per_week: Option<i64>,
    pub target_per_month: Option<i64>,
    pub ends_on: Option<&'a str>,
    /// 알림 시각 'HH:MM'(F8) — 목표와 같이 폼 전체로 통째 교체된다.
    pub remind_at: Option<&'a str>,
    /// 'habit' | 'dday'. None = 만들 땐 'habit', 고칠 땐 현재 종류 유지.
    pub kind: Option<&'a str>,
    /// 횟수형(하루 N회 이상/이하) — target·dir 은 함께 있거나 함께 없다. 폼 전체로 통째 교체(None = 체크형으로).
    pub count_target: Option<i64>,
    pub count_dir: Option<&'a str>,
    pub count_unit: Option<&'a str>,
    /// 기간 상한형 — 'week'|'month'. count_target 이 그 기간 합계의 상한이다(count_dir='max' 와 함께만). None = 하루 기준.
    pub count_period: Option<&'a str>,
    /// D-day 알림 며칠 전 CSV "2,1,0"(0 = 당일). None = 당일만.
    pub remind_days_before: Option<&'a str>,
    /// 유효 시작일 'YYYY-MM-DD'. None = 만든 날. 폼 전체로 통째 교체된다.
    pub starts_on: Option<&'a str>,
}

pub const KIND_DDAY: &str = "dday";
fn is_dday(h: &Habit) -> bool {
    h.kind == KIND_DDAY
}
fn is_count(h: &Habit) -> bool {
    h.count_target.is_some()
}

/// **하루 달성 판정 한 곳**(횟수형) — 이상(min): count >= 목표, 이하(max): count <= 목표. 기록 없는 날 = count 0 이라 이하는 달성,
/// 이상은 미달성(오늘도 같다 — 이하의 오늘은 "초과하지 않은 지금까지는 OK"로 달성 취급). week/history/today/streak/lifetime 이 전부 이 함수를 쓴다.
pub fn day_achieved(habit: &Habit, count: i64, _is_today: bool) -> bool {
    let Some(target) = habit.count_target else { return count > 0 };
    if is_period_max(habit) {
        return count > 0; // 하루 판정은 없다 — 그날 발생이 있었는가(기간 판정은 period_max_*)
    }
    if habit.count_dir.as_deref() == Some("max") {
        count <= target
    } else {
        count >= target
    }
}
/// 기간 상한형(주 N회 이하·월 N회 이하) — 매 발생을 날짜별 count 로 쌓고, 기간 합계 <= N 이면 지킴(초과하는 순간 못 지킴).
fn is_period_max(h: &Habit) -> bool {
    is_count(h) && h.count_period.is_some()
}
fn period_max_of(h: &Habit, sunday: bool) -> Option<(i64, Period)> {
    let n = h.count_target?;
    match h.count_period.as_deref() {
        Some("week") => Some((n, Period::Week { sunday })),
        Some("month") => Some((n, Period::Month)),
        _ => None,
    }
}
fn is_max(h: &Habit) -> bool {
    is_count(h) && h.count_dir.as_deref() == Some("max")
}

/// 횟수형 검증 — 목표·방향은 함께, 목표 1..=99, 방향 min|max, 단위는 다듬어 ≤8자. 주·월 목표·D-day 와 함께 둘 수 없다.
fn validate_count(goal: Goal, kind: &str) -> AppResult<Option<String>> {
    match (goal.count_target, goal.count_dir) {
        (None, None) => {
            if goal.count_unit.is_some_and(|u| !u.trim().is_empty()) || goal.count_period.is_some() {
                return Err(AppError::Validation("count_unit/count_period need count_target".to_string()));
            }
            Ok(None)
        }
        (Some(n), Some(dir)) => {
            if !(1..=99).contains(&n) {
                return Err(AppError::Validation(format!("count_target must be 1..=99: {n}")));
            }
            if !matches!(dir, "min" | "max") {
                return Err(AppError::Validation(format!("count_dir must be min|max: {dir}")));
            }
            if goal.target_per_week.is_some() || goal.target_per_month.is_some() || kind == KIND_DDAY {
                return Err(AppError::Validation("a count habit has no per-week/month goal and is not a dday".to_string()));
            }
            if let Some(p) = goal.count_period {
                if !matches!(p, "week" | "month") {
                    return Err(AppError::Validation(format!("count_period must be week|month: {p}")));
                }
                if dir != "max" {
                    return Err(AppError::Validation("count_period (period cap) needs count_dir=max".to_string()));
                }
            }
            let unit = goal.count_unit.map(str::trim).unwrap_or("");
            if unit.chars().count() > 8 {
                return Err(AppError::Validation("count_unit must be at most 8 characters".to_string()));
            }
            Ok(Some(unit.to_string()).filter(|u| !u.is_empty()))
        }
        _ => Err(AppError::Validation("count_target and count_dir go together".to_string())),
    }
}

/// N 은 마스크에 든 요일 안에서 센다 — 주 = 1..=마스크 요일 수, 월 = 1..=31. 주·월 목표는 둘 중 하나만.
/// 기한은 로컬일 형식만 본다(지난 날이면 곧 "종료").
/// D-day(kind='dday') 규칙 — 목표일(ends_on) 필수·오늘 이후(keep = 이미 저장된 같은 날이면 과거여도 통과), 요일 마스크 127, 주·월 목표 없음.
fn validate_dday(mask: i64, goal: Goal, keep: Option<&str>) -> AppResult<()> {
    let Some(target) = goal.ends_on else {
        return Err(AppError::Validation("dday requires ends_on (target date)".to_string()));
    };
    let d = parse_day(target)?;
    if d < Local::now().date_naive() && keep != Some(target) {
        return Err(AppError::Validation(format!("dday target date is in the past: {target}")));
    }
    if mask != 127 || goal.target_per_week.is_some() || goal.target_per_month.is_some() {
        return Err(AppError::Validation("dday has no weekday mask or per-week/month goal".to_string()));
    }
    // 시작일은 선택(PLAN-2026-11-08-brief-tab D7·D15·D17) — 카드의 진행 띠 기준일일 뿐이다(없으면 만든 날). 과거·미래 모두 허용하고,
    // 형식·시작 ≤ 목표일은 validate_goal 이 이미 본다(create/update 가 둘 다 거친다).
    Ok(())
}

/// D-day 알림 "며칠 전" — CSV 정수 0..=30(0 = 당일). D-day 에서만, 정규화(중복 제거·큰 수 먼저)해서 돌려준다. 빈 문자열 = None.
fn validate_remind_days(goal: Goal, kind: &str) -> AppResult<Option<String>> {
    let Some(raw) = goal.remind_days_before.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if kind != KIND_DDAY {
        return Err(AppError::Validation("remind_days_before applies to a dday only".to_string()));
    }
    let mut days = Vec::new();
    for part in raw.split(',') {
        let n: i64 = part.trim().parse().map_err(|_| AppError::Validation(format!("remind_days_before must be CSV integers: {raw}")))?;
        if !(0..=30).contains(&n) {
            return Err(AppError::Validation(format!("remind_days_before must be 0..=30: {n}")));
        }
        days.push(n);
    }
    days.sort_unstable_by(|a, b| b.cmp(a));
    days.dedup();
    Ok(Some(days.iter().map(i64::to_string).collect::<Vec<_>>().join(",")))
}
fn remind_days_of(h: &Habit) -> Vec<i64> {
    h.remind_days_before
        .as_deref()
        .map(|v| v.split(',').filter_map(|p| p.trim().parse().ok()).collect::<Vec<i64>>())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| vec![0])
}

fn validate_kind(kind: &str) -> AppResult<()> {
    match kind {
        "habit" | KIND_DDAY => Ok(()),
        _ => Err(AppError::Validation(format!("kind must be habit|dday: {kind}"))),
    }
}

fn validate_goal(mask: i64, goal: Goal) -> AppResult<()> {
    if goal.target_per_week.is_some() && goal.target_per_month.is_some() {
        return Err(AppError::Validation("target_per_week and target_per_month are exclusive".to_string()));
    }
    if let Some(n) = goal.target_per_month {
        // 한 달에 각 요일은 적어도 4번 온다 — 그보다 큰 N 은 채울 수 없는 달이 생긴다(리뷰 3).
        let cap = ((mask & 127).count_ones() as i64 * 4).min(31);
        if !(1..=cap).contains(&n) {
            return Err(AppError::Validation(format!("target_per_month must be 1..={cap} for this weekday_mask: {n}")));
        }
    }
    if let Some(n) = goal.target_per_week {
        let days = (mask & 127).count_ones() as i64;
        if !(1..=days).contains(&n) {
            return Err(AppError::Validation(format!("target_per_week must be 1..={days} for this weekday_mask: {n}")));
        }
    }
    if let Some(d) = goal.ends_on {
        parse_day(d)?;
    }
    if let Some(st) = goal.starts_on {
        let start = parse_day(st)?;
        if let Some(end) = goal.ends_on {
            if start > parse_day(end)? {
                return Err(AppError::Validation(format!("starts_on must not be after ends_on: {st} > {end}")));
            }
        }
    }
    if let Some(t) = goal.remind_at {
        if crate::repo::schedule::parse_hhmm_min(t).is_none() {
            return Err(AppError::Validation(format!("remind_at must be HH:MM: {t}")));
        }
    }
    Ok(())
}

/// 보관되지 않은 습관, position asc(동률은 created_at·id 로 고정 — 실행마다 흔들리지 않게).
pub fn list(conn: &Connection, workspace_id: &str) -> AppResult<Vec<Habit>> {
    let sql = format!(
        "SELECT {SELECT_COLUMNS} FROM habits WHERE workspace_id=?1 AND archived_at IS NULL
         ORDER BY position ASC, created_at ASC, id ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(dberr)?;
    let rows = stmt.query_map([workspace_id], row_to_habit).map_err(dberr)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(dberr)
}

fn get(conn: &Connection, id: &str) -> AppResult<Option<Habit>> {
    let sql = format!("SELECT {SELECT_COLUMNS} FROM habits WHERE id=?1");
    conn.query_row(&sql, [id], row_to_habit).optional().map_err(dberr)
}

fn validate_mask(mask: i64) -> AppResult<()> {
    if (1..=127).contains(&mask) {
        Ok(())
    } else {
        Err(AppError::Validation(format!("weekday_mask out of range (1..127): {mask}")))
    }
}

fn validate_time_of_day(v: &str) -> AppResult<()> {
    if matches!(v, "any" | "morning" | "evening") {
        Ok(())
    } else {
        Err(AppError::Validation(format!("time_of_day must be any|morning|evening: {v}")))
    }
}

fn clean_title(title: &str) -> AppResult<String> {
    let t = title.trim();
    if t.is_empty() {
        return Err(AppError::Validation("title must not be empty".to_string()));
    }
    Ok(t.to_string())
}

/// 'YYYY-MM-DD' 만 받는다. chrono 는 "2026-9-1" 도 받아주므로 문자열 왕복이 같은지까지 본다.
fn parse_day(day: &str) -> AppResult<NaiveDate> {
    NaiveDate::parse_from_str(day, "%Y-%m-%d")
        .ok()
        .filter(|d| d.format("%Y-%m-%d").to_string() == day)
        .ok_or_else(|| AppError::Validation(format!("invalid day (YYYY-MM-DD): {day}")))
}

#[allow(clippy::too_many_arguments)]
pub fn create(
    conn: &Connection,
    workspace_id: &str,
    title: &str,
    icon: Option<&str>,
    hue: Option<i64>,
    weekday_mask: i64,
    time_of_day: Option<&str>,
    goal: Goal,
) -> AppResult<Habit> {
    let ws_exists: bool = conn
        .query_row("SELECT 1 FROM workspaces WHERE id=?1", [workspace_id], |_| Ok(true))
        .optional()
        .map_err(dberr)?
        .unwrap_or(false);
    if !ws_exists {
        return Err(AppError::NotFound(format!("workspace not found: {workspace_id}")));
    }
    let kind = goal.kind.unwrap_or("habit");
    validate_kind(kind)?;
    // D-day 는 마스크를 서버가 127 로 고정한다(폼이 무엇을 보내든) — 그 밖의 검증은 습관과 같다.
    let weekday_mask = if kind == KIND_DDAY { 127 } else { weekday_mask };
    validate_mask(weekday_mask)?;
    validate_goal(weekday_mask, goal)?;
    if kind == KIND_DDAY {
        validate_dday(weekday_mask, goal, None)?;
    }
    let count_unit = validate_count(goal, kind)?;
    let remind_days = validate_remind_days(goal, kind)?;
    let time_of_day = time_of_day.unwrap_or("any");
    validate_time_of_day(time_of_day)?;
    let title = clean_title(title)?;
    // 보관된 것도 포함해 MAX+1 — 복원 시 다른 습관과 position 이 겹치지 않게.
    let position: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM habits WHERE workspace_id=?1",
            [workspace_id],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    let id = new_id();
    conn.execute(
        "INSERT INTO habits(id, workspace_id, title, icon, hue, weekday_mask, position, created_at, time_of_day, target_per_week, ends_on, target_per_month, remind_at, kind, count_target, count_dir, count_unit, count_period, remind_days_before, starts_on, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?8)",
        params![
            id,
            workspace_id,
            title,
            icon,
            hue,
            weekday_mask,
            position,
            now_iso(),
            time_of_day,
            goal.target_per_week,
            goal.ends_on,
            goal.target_per_month,
            goal.remind_at,
            kind,
            goal.count_target,
            goal.count_dir,
            count_unit,
            goal.count_period,
            remind_days,
            goal.starts_on
        ],
    )
    .map_err(dberr)?;
    get(conn, &id)?.ok_or_else(|| AppError::Io("habit vanished after insert".to_string()))
}

/// title·weekday_mask·time_of_day·archived 는 None=안 건드림. icon·hue·goal(목표·기한)은 항상 통째 교체(null=지움) —
/// Tauri 가 생략과 null 을 구분하지 못해서다. 부르는 쪽(설정 습관 폼)은 폼 전체를 보낸다.
#[allow(clippy::too_many_arguments)]
pub fn update(
    conn: &Connection,
    id: &str,
    title: Option<&str>,
    icon: Option<&str>,
    hue: Option<i64>,
    weekday_mask: Option<i64>,
    archived: Option<bool>,
    time_of_day: Option<&str>,
    goal: Goal,
) -> AppResult<Habit> {
    let cur = get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("habit not found: {id}")))?;
    let next_title = match title {
        Some(t) => clean_title(t)?,
        None => cur.title,
    };
    let next_kind = goal.kind.unwrap_or(&cur.kind).to_string();
    validate_kind(&next_kind)?;
    let next_mask = if next_kind == KIND_DDAY { 127 } else { weekday_mask.unwrap_or(cur.weekday_mask) };
    validate_mask(next_mask)?;
    validate_goal(next_mask, goal)?;
    if next_kind == KIND_DDAY {
        validate_dday(next_mask, goal, cur.ends_on.as_deref())?;
    }
    let count_unit = validate_count(goal, &next_kind)?;
    let remind_days = validate_remind_days(goal, &next_kind)?;
    let next_tod = match time_of_day {
        Some(v) => {
            validate_time_of_day(v)?;
            v.to_string()
        }
        None => cur.time_of_day,
    };
    let next_archived = match archived {
        Some(true) => cur.archived_at.or_else(|| Some(now_iso())), // 이미 보관이면 시각 유지
        Some(false) => None,
        None => cur.archived_at,
    };
    conn.execute(
        "UPDATE habits SET title=?1, icon=?2, hue=?3, weekday_mask=?4, archived_at=?5, time_of_day=?6, target_per_week=?7, ends_on=?8,
         target_per_month=?9, remind_at=?10, kind=?11, count_target=?12, count_dir=?13, count_unit=?14, count_period=?15, remind_days_before=?16, starts_on=?17, updated_at=?19 WHERE id=?18",
        params![
            next_title,
            icon,
            hue,
            next_mask,
            next_archived,
            next_tod,
            goal.target_per_week,
            goal.ends_on,
            goal.target_per_month,
            goal.remind_at,
            next_kind,
            goal.count_target,
            goal.count_dir,
            count_unit,
            goal.count_period,
            remind_days,
            goal.starts_on,
            id,
            now_iso()
        ],
    )
    .map_err(dberr)?;
    get(conn, id)?.ok_or_else(|| AppError::Io("habit vanished after update".to_string()))
}

/// 체크 이력은 FK CASCADE. id 가 없어도 true(멱등).
/// 보관함 — 보관된 습관, 최근 보관 먼저(PLAN-2026-12-02-body-first-for-mobile B2).
pub fn list_archived(conn: &Connection, workspace_id: &str) -> AppResult<Vec<Habit>> {
    let sql = format!(
        "SELECT {SELECT_COLUMNS} FROM habits WHERE workspace_id=?1 AND archived_at IS NOT NULL
         ORDER BY archived_at DESC, id ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(dberr)?;
    let rows = stmt.query_map([workspace_id], row_to_habit).map_err(dberr)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(dberr)
}

/// 보관/되살리기만 — 다른 칸은 건드리지 않는다. `update` 는 아이콘·목표를 통째 교체하므로 보관 하나에 폼 전체를 실어야 했다(B2).
/// 이미 보관이면 처음 보관 시각을 유지한다(update 와 같은 규칙). 없는 습관은 NOT_FOUND.
pub fn set_archived(conn: &Connection, id: &str, archived: bool) -> AppResult<Habit> {
    let n = conn
        .execute(
            "UPDATE habits SET archived_at = CASE WHEN ?2 THEN COALESCE(archived_at, ?3) ELSE NULL END, updated_at=?3 WHERE id=?1",
            params![id, archived, now_iso()],
        )
        .map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("habit not found: {id}")));
    }
    get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("habit not found: {id}")))
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<bool> {
    // 체크 이력은 CASCADE 로 같이 사라지므로 습관 묘비 하나가 전부를 뜻한다(tombstone.rs 캐스케이드 규칙).
    if conn.execute("DELETE FROM habits WHERE id=?1", [id]).map_err(dberr)? > 0 {
        crate::repo::tombstone::record_tombstone(conn, "habits", id)?;
    }
    Ok(true)
}

/// 그 습관의 체크 이력 전부 삭제(습관은 남긴다) — 지운 행 수. 없는 습관은 NOT_FOUND.
pub fn clear_checks(conn: &Connection, habit_id: &str) -> AppResult<usize> {
    if get(conn, habit_id)?.is_none() {
        return Err(AppError::NotFound(format!("habit not found: {habit_id}")));
    }
    let days: Vec<String> = conn
        .prepare("SELECT day FROM habit_checks WHERE habit_id=?1")
        .map_err(dberr)?
        .query_map([habit_id], |r| r.get(0))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    for day in &days {
        delete_check(conn, habit_id, day)?;
    }
    // 기록 초기화는 건너뜀도 지운다(B3) — 수는 체크만 센다(기존 계약).
    let skipped: Vec<String> = conn
        .prepare("SELECT day FROM habit_skips WHERE habit_id=?1")
        .map_err(dberr)?
        .query_map([habit_id], |r| r.get(0))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    for day in &skipped {
        delete_skip(conn, habit_id, day)?;
    }
    Ok(days.len())
}

/// 체크 한 행을 지우고 묘비를 남긴다 — 체크 해제·횟수 0·이력 비우기가 전부 이 한 곳을 지난다.
/// 묘비 id 는 복합 PK 의 합성 `"{habit_id}:{day}"` (docs/SYNC.md §8.2 와 같은 규칙).
fn delete_check(conn: &Connection, habit_id: &str, day: &str) -> AppResult<()> {
    if conn.execute("DELETE FROM habit_checks WHERE habit_id=?1 AND day=?2", params![habit_id, day]).map_err(dberr)? > 0 {
        crate::repo::tombstone::record_tombstone(conn, "habit_checks", &format!("{habit_id}:{day}"))?;
    }
    Ok(())
}

/// ids 의 인덱스가 곧 position. 이 노트북 소속이 아닌 id·중복은 무시하고,
/// 목록에 없는 습관은 상대 순서를 지킨 채 뒤로 민다. 한 트랜잭션.
pub fn reorder(conn: &Connection, workspace_id: &str, ids: &[String]) -> AppResult<()> {
    let mut stmt = conn
        .prepare("SELECT id FROM habits WHERE workspace_id=?1 ORDER BY position ASC, created_at ASC, id ASC")
        .map_err(dberr)?;
    let existing: Vec<String> = stmt
        .query_map([workspace_id], |r| r.get(0))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let known: HashSet<&String> = existing.iter().collect();
    let mut order: Vec<&String> = Vec::with_capacity(existing.len());
    let mut seen: HashSet<&String> = HashSet::new();
    for id in ids {
        if let Some(k) = known.get(id) {
            if seen.insert(*k) {
                order.push(*k);
            }
        }
    }
    for id in &existing {
        if seen.insert(id) {
            order.push(id);
        }
    }
    let tx = conn.unchecked_transaction().map_err(dberr)?;
    for (i, id) in order.iter().enumerate() {
        tx.execute("UPDATE habits SET position=?1, updated_at=?3 WHERE id=?2 AND position<>?1", params![i as i64, id, now_iso()])
            .map_err(dberr)?;
    }
    tx.commit().map_err(dberr)
}

/// 멱등 체크 — done=true 는 행 upsert(최초 done_at 유지), false 는 행 삭제.
/// done=true 는 만든 로컬일 이전·기한 뒤 날을 거절한다(리뷰 4 — UI 만 막고 있었다). 해제(false)는 언제나 받는다 — 옛 체크를
/// 지울 수 있어야 한다. 쉬는 요일 체크는 막지 않는다(집계가 무시한다).
/// ponytail: 미래 날은 막지 않는다 — 이 모듈은 시계를 보지 않는 계약이다(기준일은 늘 클라이언트가 준다). 집계는 기준일 이후를
/// 세지 않으므로 해가 없다. 막아야 하면 커맨드가 today 를 받는다.
pub fn check(conn: &Connection, habit_id: &str, day: &str, done: bool) -> AppResult<bool> {
    check_in(conn, habit_id, day, done, &Local)
}

/// done=true 의 날짜 가드 — check() 와 챗 제안(check_target)이 같은 규칙을 쓴다.
fn check_guard<Tz: TimeZone>(habit: &Habit, d: NaiveDate, day: &str, done: bool, tz: &Tz) -> AppResult<()> {
    if done {
        if is_dday(habit) {
            return Err(AppError::Validation("a dday has no check-ins".to_string()));
        }
        if start_local(habit, tz).is_some_and(|s| d < s) {
            return Err(AppError::Validation(format!("day is before the habit started: {day}")));
        }
        if ends_local(habit).is_some_and(|e| d > e) {
            return Err(AppError::Validation(format!("day is after the habit's deadline: {day}")));
        }
    }
    Ok(())
}

/// 챗 쓰기 제안용 사전 검증(GRILL-2026-11-03) — 이 노트북의 보관되지 않은 습관이고 check() 가 받아들일 날짜인지. 쓰지 않고 습관만 돌려준다.
pub fn check_target(conn: &Connection, workspace_id: &str, habit_id: &str, day: &str, done: bool, count: Option<i64>) -> AppResult<Habit> {
    let d = parse_day(day)?;
    let habit = get(conn, habit_id)?
        .filter(|h| h.workspace_id == workspace_id && h.archived_at.is_none())
        .ok_or_else(|| AppError::NotFound(format!("habit not found: {habit_id}")))?;
    match count {
        Some(c) => count_guard(&habit, d, day, count_of(conn, habit_id, day)?, c, &Local)?,
        None if is_count(&habit) && done => return Err(AppError::Validation("a count habit needs an explicit count".to_string())),
        None => check_guard(&habit, d, day, done, &Local)?,
    }
    Ok(habit)
}

/// 횟수형의 그날 횟수(기록 없으면 0).
fn count_of(conn: &Connection, habit_id: &str, day: &str) -> AppResult<i64> {
    Ok(conn
        .query_row("SELECT count FROM habit_checks WHERE habit_id=?1 AND day=?2", params![habit_id, day], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .unwrap_or(0))
}

/// 횟수를 absolute 로 맞추는 가드 — 늘리는 쓰기(미래·만든 날 전·기한 뒤 거절)는 check_guard 의 규칙에 "오늘 뒤 금지"를 더하고, 줄이기·0 으로 비우기는 언제나 받는다.
fn count_guard<Tz: TimeZone>(habit: &Habit, d: NaiveDate, day: &str, cur: i64, next: i64, tz: &Tz) -> AppResult<()> {
    if !is_count(habit) {
        return Err(AppError::Validation("habit has no count".to_string()));
    }
    if !(0..=999).contains(&next) {
        return Err(AppError::Validation(format!("count must be 0..=999: {next}")));
    }
    if next > cur {
        check_guard(habit, d, day, true, tz)?;
        if d > chrono::Utc::now().with_timezone(tz).date_naive() {
            return Err(AppError::Validation(format!("day is in the future: {day}")));
        }
    }
    Ok(())
}

/// 횟수형 — 그날 횟수를 absolute 로 맞춘다(0 = 행 삭제, 멱등). 돌려주는 값 = 새 횟수.
pub fn set_count(conn: &Connection, habit_id: &str, day: &str, count: i64) -> AppResult<i64> {
    set_count_in(conn, habit_id, day, count, &Local)
}

fn set_count_in<Tz: TimeZone>(conn: &Connection, habit_id: &str, day: &str, count: i64, tz: &Tz) -> AppResult<i64> {
    let d = parse_day(day)?;
    let Some(habit) = get(conn, habit_id)? else {
        return Err(AppError::NotFound(format!("habit not found: {habit_id}")));
    };
    count_guard(&habit, d, day, count_of(conn, habit_id, day)?, count, tz)?;
    write_count(conn, habit_id, day, count)?;
    Ok(count)
}

/// 가드 없이 쓴다(되돌리기·롤백 전용 — 원래 상태 복원은 막지 않는다).
fn write_count(conn: &Connection, habit_id: &str, day: &str, count: i64) -> AppResult<()> {
    if count > 0 {
        delete_skip(conn, habit_id, day)?; // 했으면 건너뛴 게 아니다(B3)
        conn.execute(
            "INSERT INTO habit_checks(habit_id, day, done_at, count, updated_at) VALUES (?1, ?2, ?3, ?4, ?3)
             ON CONFLICT(habit_id, day) DO UPDATE SET count=excluded.count, updated_at=excluded.updated_at",
            params![habit_id, day, now_iso(), count],
        )
        .map_err(dberr)?;
    } else {
        delete_check(conn, habit_id, day)?;
    }
    Ok(())
}

/// 그날의 이전 상태로 되돌린다 — 챗 묶음 롤백·되돌리기 토큰이 쓴다. prev = 이전 횟수(체크형은 0|1).
pub fn restore_day(conn: &Connection, habit_id: &str, day: &str, prev: i64) -> AppResult<()> {
    let Some(habit) = get(conn, habit_id)? else {
        return Err(AppError::NotFound(format!("habit not found: {habit_id}")));
    };
    if is_count(&habit) {
        write_count(conn, habit_id, day, prev)
    } else {
        check(conn, habit_id, day, prev > 0).map(|_| ())
    }
}

/// 그날의 현재 횟수 — 체크형은 0|1. 챗 되돌리기 토큰이 "이전 상태"로 싣는다.
pub fn day_count(conn: &Connection, habit_id: &str, day: &str) -> AppResult<i64> {
    count_of(conn, habit_id, day)
}

fn check_in<Tz: TimeZone>(conn: &Connection, habit_id: &str, day: &str, done: bool, tz: &Tz) -> AppResult<bool> {
    let d = parse_day(day)?;
    let Some(habit) = get(conn, habit_id)? else {
        return Err(AppError::NotFound(format!("habit not found: {habit_id}")));
    };
    if is_count(&habit) && done {
        return Err(AppError::Validation("a count habit needs an explicit count".to_string()));
    }
    check_guard(&habit, d, day, done, tz)?;
    if done {
        delete_skip(conn, habit_id, day)?; // 했으면 건너뛴 게 아니다(B3)
        conn.execute(
            "INSERT OR IGNORE INTO habit_checks(habit_id, day, done_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
            params![habit_id, day, now_iso()],
        )
        .map_err(dberr)?;
    } else {
        delete_check(conn, habit_id, day)?;
    }
    Ok(done)
}

/// 오늘 건너뛰기 / 풀기(B3, habit_skip) — 날마다 하는 습관만(주·월 N회·기간 상한·D-day 는 아무 날이나 하면 되니 건너뛸 "오늘"이 없다),
/// **오늘만**(부르는 기기의 오늘 — 시간대 차이로 PC 시계와 ±1일까지 받는다), 그날 할 일이어야 하고 아직 체크가 없어야 한다. 풀기는 언제든(멱등).
pub fn skip(conn: &Connection, habit_id: &str, day: &str, skipped: bool) -> AppResult<bool> {
    skip_in(conn, habit_id, day, skipped, &Local)
}

fn skip_in<Tz: TimeZone>(conn: &Connection, habit_id: &str, day: &str, skipped: bool, tz: &Tz) -> AppResult<bool> {
    let d = parse_day(day)?;
    let Some(habit) = get(conn, habit_id)? else {
        return Err(AppError::NotFound(format!("habit not found: {habit_id}")));
    };
    if !skipped {
        delete_skip(conn, habit_id, day)?;
        return Ok(false);
    }
    if is_dday(&habit) || goal_of(&habit, false).is_some() || is_period_max(&habit) {
        return Err(AppError::Validation("only daily habits can skip a day".to_string()));
    }
    // "오늘"은 부르는 기기의 날 — 여행 중인 폰은 PC 와 하루 어긋날 수 있어 ±1일을 받는다(날짜는 클라이언트가 주는 규약).
    if (d - chrono::Utc::now().with_timezone(tz).date_naive()).num_days().abs() > 1 {
        return Err(AppError::Validation(format!("only today can be skipped: {day}")));
    }
    if !is_due(&habit, d) {
        return Err(AppError::Validation(format!("{day} is already a rest day")));
    }
    if count_of(conn, habit_id, day)? > 0 {
        return Err(AppError::Validation(format!("already checked on {day}")));
    }
    conn.execute(
        "INSERT INTO habit_skips(habit_id, day, created_at, updated_at) VALUES (?1, ?2, ?3, ?3) ON CONFLICT(habit_id, day) DO NOTHING",
        params![habit_id, day, now_iso()],
    )
    .map_err(dberr)?;
    Ok(true)
}

/// 건너뜀 한 행을 지우고 묘비를 남긴다(delete_check 와 같은 규칙, id = "{habit_id}:{day}").
fn delete_skip(conn: &Connection, habit_id: &str, day: &str) -> AppResult<()> {
    if conn.execute("DELETE FROM habit_skips WHERE habit_id=?1 AND day=?2", params![habit_id, day]).map_err(dberr)? > 0 {
        crate::repo::tombstone::record_tombstone(conn, "habit_skips", &format!("{habit_id}:{day}"))?;
    }
    Ok(())
}

fn rate(done: i64, scheduled: i64) -> Option<f64> {
    (scheduled > 0).then(|| done as f64 / scheduled as f64)
}

/// 현재 연속 일수 — 기준일부터 거슬러 요일 마스크에 든 날만 센다(쉬는 요일은 끊지도 더하지도 않음).
/// 기준일이 아직 미체크면 어제부터 세어 스트릭을 끊지 않는다. 상한 365일(ponytail: 더 긴 기록은 365 로 자른다 —
/// 조회 창을 고정해 habit_checks PK(habit_id, day) 범위 스캔 한 번으로 끝내려는 것).
const STREAK_CAP_DAYS: i64 = 365;

/// `checked` 는 적어도 base-364..=base 를 담아야 한다(week_in 이 평생 조회와 한 번에 읽는다).
/// `skips` = 건너뛴 날(B3) — 쉬는 요일과 같이 끊지도 더하지도 않는다.
fn streak(checked: &HashSet<NaiveDate>, skips: &HashSet<NaiveDate>, habit: &Habit, base: NaiveDate) -> i64 {
    let mut n = 0;
    for i in 0..STREAK_CAP_DAYS {
        let d = base - Duration::days(i);
        if !is_due(habit, d) || skips.contains(&d) {
            continue;
        }
        if checked.contains(&d) {
            n += 1;
        } else if i != 0 {
            break;
        }
    }
    n
}

/// 습관을 만든 로컬일 — 생성 전 날을 분모에 넣지 않으려고 week·history 가 같이 쓴다. 생성 시각을 못 읽으면
/// None(하한 없음) + 진단 기록.
fn created_local<Tz: TimeZone>(habit: &Habit, tz: &Tz) -> Option<NaiveDate> {
    match DateTime::parse_from_rfc3339(&habit.created_at) {
        Ok(t) => Some(t.with_timezone(tz).date_naive()),
        Err(e) => {
            crate::diag::warn("habits", "created_at_unparsed", format!("{e}"));
            None
        }
    }
}

/// **유효 시작일 한 곳** — starts_on 이 있으면 그날, 없으면 만든 로컬일(created_local). 체크 가드·week·history 가 전부 이 함수를 거친다.
/// 시작일 이전 날은 체크할 수 없고 분모·평생·기간 집계에 들지 않는다. 형식이 깨진 starts_on(외부 편집)은 없는 것으로 보고 만든 날로 폴백한다.
fn start_local<Tz: TimeZone>(habit: &Habit, tz: &Tz) -> Option<NaiveDate> {
    habit.starts_on.as_deref().and_then(|d| parse_day(d).ok()).or_else(|| created_local(habit, tz))
}

fn is_due(habit: &Habit, d: NaiveDate) -> bool {
    habit.weekday_mask & (1 << d.weekday().num_days_from_monday()) != 0
}

/// 기한 로컬일 — 형식이 깨졌으면(외부 편집) 무기한으로 본다.
fn ends_local(habit: &Habit) -> Option<NaiveDate> {
    habit.ends_on.as_deref().and_then(|e| parse_day(e).ok())
}

/// 주의 첫날 — `sunday` 면 일요일 시작, 아니면 월요일 시작.
fn week_first(d: NaiveDate, sunday: bool) -> NaiveDate {
    let back = if sunday { d.weekday().num_days_from_sunday() } else { d.weekday().num_days_from_monday() };
    d - Duration::days(back as i64)
}

/// 목표 기간 — 주(시작 요일) 또는 달력 달(F4).
#[derive(Debug, Clone, Copy, PartialEq)]
enum Period {
    Week { sunday: bool },
    Month,
}

impl Period {
    /// d 가 속한 기간의 첫날.
    fn first(self, d: NaiveDate) -> NaiveDate {
        match self {
            Period::Week { sunday } => week_first(d, sunday),
            Period::Month => d.with_day(1).unwrap_or(d),
        }
    }
    /// 기간 첫날 → 마지막 날.
    fn last(self, first: NaiveDate) -> NaiveDate {
        match self {
            Period::Week { .. } => first + Duration::days(6),
            Period::Month => {
                let (y, m) = if first.month() == 12 { (first.year() + 1, 1) } else { (first.year(), first.month() + 1) };
                NaiveDate::from_ymd_opt(y, m, 1).map_or(first, |next| next - Duration::days(1))
            }
        }
    }
}

/// 습관의 목표 (N, 기간) — 없으면 요일 지정만.
fn goal_of(habit: &Habit, sunday: bool) -> Option<(i64, Period)> {
    habit
        .target_per_week
        .map(|n| (n, Period::Week { sunday }))
        .or(habit.target_per_month.map(|n| (n, Period::Month)))
}

/// 'monday'(기본)|'sunday' → 일요일 시작이면 true.
fn parse_week_start(v: Option<&str>) -> AppResult<bool> {
    match v {
        None | Some("monday") => Ok(false),
        Some("sunday") => Ok(true),
        Some(o) => Err(AppError::Validation(format!("week_start must be monday|sunday: {o}"))),
    }
}

/// 한 습관의 first..=last 체크 날.
fn skipped_days(conn: &Connection, habit_id: &str, first: NaiveDate, last: NaiveDate) -> AppResult<HashSet<NaiveDate>> {
    let mut stmt = conn.prepare("SELECT day FROM habit_skips WHERE habit_id=?1 AND day BETWEEN ?2 AND ?3").map_err(dberr)?;
    let days = stmt
        .query_map(params![habit_id, first.format("%Y-%m-%d").to_string(), last.format("%Y-%m-%d").to_string()], |r| r.get::<_, String>(0))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(days.iter().filter_map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()).collect())
}

fn checked_days(conn: &Connection, habit_id: &str, first: NaiveDate, last: NaiveDate) -> AppResult<HashSet<NaiveDate>> {
    let mut stmt = conn
        .prepare("SELECT day FROM habit_checks WHERE habit_id=?1 AND day BETWEEN ?2 AND ?3")
        .map_err(dberr)?;
    let days = stmt
        .query_map(params![habit_id, first.format("%Y-%m-%d").to_string(), last.format("%Y-%m-%d").to_string()], |r| {
            r.get::<_, String>(0)
        })
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(days.iter().filter_map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()).collect())
}

/// 한 습관의 first..=last "달성한 날" — 체크형 = 체크 행 있는 날, 횟수형 = day_achieved 인 날(이하는 만든 날 이후·기한 이전의 기록 없는 지난 날도).
fn achieved_days(
    conn: &Connection,
    habit: &Habit,
    first: NaiveDate,
    last: NaiveDate,
    base: NaiveDate,
    since: Option<NaiveDate>,
    end: Option<NaiveDate>,
) -> AppResult<HashSet<NaiveDate>> {
    if !is_count(habit) {
        return checked_days(conn, &habit.id, first, last);
    }
    let mut stmt = conn
        .prepare("SELECT day, count FROM habit_checks WHERE habit_id=?1 AND day BETWEEN ?2 AND ?3")
        .map_err(dberr)?;
    let rows: HashMap<NaiveDate, i64> = stmt
        .query_map(params![habit.id, first.format("%Y-%m-%d").to_string(), last.format("%Y-%m-%d").to_string()], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })
        .map_err(dberr)?
        .filter_map(|r| r.ok())
        .filter_map(|(d, c)| Some((NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()?, c)))
        .collect();
    let mut out = HashSet::new();
    let mut d = first;
    while d <= last {
        let ok = match rows.get(&d) {
            Some(&c) => day_achieved(habit, c, d == base),
            None => d <= base && since.is_none_or(|s| d >= s) && end.is_none_or(|e| d <= e) && day_achieved(habit, 0, d == base),
        };
        if ok {
            out.insert(d);
        }
        d += Duration::days(1);
    }
    Ok(out)
}

/// 평생 달성(GRILL-2026-11-03 H2) — (체크한 날, 해야 하는 날). first(만든 로컬일)..last(기준일, 기한이 먼저면 기한)의
/// 해당 요일을 센다. 기준일이 해당 요일인데 아직 미체크면 분모에서 뺀다 — 할 시간이 남은 오늘을 놓친 날로 세지 않는다
/// (스트릭과 같은 자세).
/// ponytail: 생성일부터 하루씩 훑는다 — 10년 × 습관 수십 개라도 수십만 번 비교라 그대로 둔다. 느려지면 온전한 주는
/// popcount(mask) 로 한 번에 센다.
fn lifetime(checked: &HashSet<NaiveDate>, skips: &HashSet<NaiveDate>, habit: &Habit, first: NaiveDate, last: NaiveDate, base: NaiveDate) -> (i64, i64) {
    let (mut done, mut due) = (0i64, 0i64);
    let mut d = first;
    while d <= last {
        if is_due(habit, d) && !skips.contains(&d) {
            if checked.contains(&d) {
                done += 1;
                due += 1;
            } else if d != base {
                due += 1;
            }
        }
        d += Duration::days(1);
    }
    (done, due)
}

/// 목표 기간 하나의 집계 — first..=last 는 기간 전체(주 7일·달 전체), c = min(체크, N), full = 온전히 지나간 기간, current = 이번 기간.
struct GoalPeriod {
    first: NaiveDate,
    last: NaiveDate,
    c: i64,
    full: bool,
    current: bool,
}

/// 습관의 first..=last 를 기간(period)별로 쪼개 기간마다 min(체크, N) 을 센다 — 기간 경계·부분 기간 규칙의 한 곳(goal_stats·history 가 같이 쓴다).
fn goal_periods(
    checked: &HashSet<NaiveDate>,
    habit: &Habit,
    n: i64,
    period: Period,
    first: NaiveDate,
    last: NaiveDate,
    base: NaiveDate,
) -> Vec<GoalPeriod> {
    let current = period.first(base);
    let mut out = Vec::new();
    let mut ws = period.first(first);
    while ws <= last {
        let we = period.last(ws);
        let mut c = 0i64;
        let mut d = ws.max(first);
        while d <= we.min(last) {
            if is_due(habit, d) && checked.contains(&d) {
                c += 1;
            }
            d += Duration::days(1);
        }
        out.push(GoalPeriod { first: ws, last: we, c: c.min(n), full: ws >= first && we <= last && ws < current, current: ws == current });
        ws = we + Duration::days(1);
    }
    out
}

/// 연속 = 목표를 채운 기간을 이번 기간부터 거슬러 센다(이번 기간은 채웠으면 더하고, 아직이면 끊지 않는다).
fn goal_streak(periods: &[GoalPeriod], n: i64) -> i64 {
    let mut streak = 0;
    for p in periods.iter().rev() {
        if p.c >= n {
            streak += 1;
        } else if !p.current {
            break;
        }
    }
    streak
}

/// 기간 상한형의 한 기간 — sum = 기간 안 발생 합계(날짜별 count 의 합), current = 이번 기간.
struct MaxPeriod {
    first: NaiveDate,
    last: NaiveDate,
    sum: i64,
    current: bool,
}

/// first..=last 의 날짜별 발생 횟수(count>0 인 날만).
fn counts_between(conn: &Connection, habit_id: &str, first: NaiveDate, last: NaiveDate) -> AppResult<HashMap<NaiveDate, i64>> {
    let mut stmt = conn
        .prepare("SELECT day, count FROM habit_checks WHERE habit_id=?1 AND day BETWEEN ?2 AND ?3")
        .map_err(dberr)?;
    let rows = stmt
        .query_map(params![habit_id, first.format("%Y-%m-%d").to_string(), last.format("%Y-%m-%d").to_string()], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })
        .map_err(dberr)?;
    let mut out = HashMap::new();
    for r in rows {
        let (d, c) = r.map_err(dberr)?;
        if let Ok(d) = NaiveDate::parse_from_str(&d, "%Y-%m-%d") {
            out.insert(d, c);
        }
    }
    Ok(out)
}

/// 기간 상한형 판정 **한 곳** — first..=last 를 기간으로 쪼개 기간 합계를 센다. 지킴 = 합계 <= N(0 도 지킴), 초과하는 순간 못 지킴(진행 중 기간도 즉시).
fn period_max_periods(counts: &HashMap<NaiveDate, i64>, period: Period, first: NaiveDate, last: NaiveDate, base: NaiveDate) -> Vec<MaxPeriod> {
    let current = period.first(base);
    let mut out = Vec::new();
    let mut ws = period.first(first);
    while ws <= last {
        let we = period.last(ws);
        let mut sum = 0i64;
        let mut d = ws.max(first);
        while d <= we.min(last) {
            sum += counts.get(&d).copied().unwrap_or(0);
            d += Duration::days(1);
        }
        out.push(MaxPeriod { first: ws, last: we, sum, current: ws == current });
        ws = we + Duration::days(1);
    }
    out
}

/// 연속 = 지킨 기간을 이번 기간부터 거슬러 센다 — 이번 기간이 이미 초과면 곧바로 0, 한도 안이면 포함(끊지 않는다).
fn period_max_streak(periods: &[MaxPeriod], n: i64) -> i64 {
    periods.iter().rev().take_while(|p| p.sum <= n).count() as i64
}

/// 평생 — (지킨 기간 수, 끝난 기간 수). 진행 중 기간은 분모에 넣지 않는다(아직 끝나지 않았다), 연속은 period_max_streak.
fn period_max_stats(counts: &HashMap<NaiveDate, i64>, n: i64, period: Period, first: NaiveDate, last: NaiveDate, base: NaiveDate) -> (i64, i64, i64) {
    let ps = period_max_periods(counts, period, first, last, base);
    let finished: Vec<&MaxPeriod> = ps.iter().filter(|p| !p.current).collect();
    let kept = finished.iter().filter(|p| p.sum <= n).count() as i64;
    (kept, finished.len() as i64, period_max_streak(&ps, n))
}

/// 주·월 N회 습관(H4·F4)의 평생 (달성, 분모)와 연속 기간 수. 기간마다 min(체크, N) 을 센다 — 온전히 지나간 기간은
/// 분모 N, 부분 기간(생성·이번·기한 기간)은 한 만큼만 분모에 든다(H2 ② 와 같은 자세 — 진행 중이거나 일부만 걸친 기간을 놓친
/// 것으로 세지 않는다). 연속 = goal_streak.
/// ponytail: 생성 기간부터 하나씩 훑는다(10년 ≈ 520주) — lifetime 과 같은 천장.
fn goal_stats(
    checked: &HashSet<NaiveDate>,
    habit: &Habit,
    n: i64,
    period: Period,
    first: NaiveDate,
    last: NaiveDate,
    base: NaiveDate,
) -> (i64, i64, i64) {
    let periods = goal_periods(checked, habit, n, period, first, last, base);
    let done = periods.iter().map(|p| p.c).sum();
    let due = periods.iter().map(|p| if p.full { n } else { p.c }).sum();
    (done, due, goal_streak(&periods, n))
}

/// 기간 상한형의 최근 기간들 — done = 기간 합계(한도 N 을 넘을 수 있다), met = 합계 <= N(지킴), current = 진행 중. 연속 = period_max_streak.
fn goal_history_max(conn: &Connection, habit: &Habit, n: i64, period: Period, since: Option<NaiveDate>, end: Option<NaiveDate>, base: NaiveDate) -> AppResult<(Vec<HabitPeriod>, i64)> {
    let first = since.unwrap_or(base);
    let last = end.map_or(base, |e| e.min(base));
    if first > last {
        return Ok((Vec::new(), 0));
    }
    let counts = counts_between(conn, &habit.id, first, last)?;
    let all = period_max_periods(&counts, period, first, last, base);
    let streak = period_max_streak(&all, n);
    let skip = all.len().saturating_sub(HISTORY_PERIODS);
    let fmt = |d: NaiveDate| d.format("%Y-%m-%d").to_string();
    let periods = all
        .iter()
        .skip(skip)
        .map(|p| HabitPeriod { from: fmt(p.first.max(first)), to: fmt(end.map_or(p.last, |e| p.last.min(e))), done: p.sum, n, met: p.sum <= n, current: p.current })
        .collect();
    Ok((periods, streak))
}

/// 목표형 습관 하나의 최근 기간들(최대 HISTORY_PERIODS, 오래된 것 먼저)과 연속 — 상세 모달의 한 줄 요약. 만든 날 이전 기간은 없다(생성 기간부터).
/// 기간·연속 규칙은 goal_periods/goal_streak 한 곳 — week() 의 streak 와 같은 값이다. base = 오늘.
fn goal_history(conn: &Connection, habit: &Habit, n: i64, period: Period, since: Option<NaiveDate>, end: Option<NaiveDate>, base: NaiveDate) -> AppResult<(Vec<HabitPeriod>, i64)> {
    let first = since.unwrap_or(base);
    let last = end.map_or(base, |e| e.min(base));
    if first > last {
        return Ok((Vec::new(), 0));
    }
    let checked = achieved_days(conn, habit, first, last, base, since, end)?;
    let all = goal_periods(&checked, habit, n, period, first, last, base);
    let streak = goal_streak(&all, n);
    let skip = all.len().saturating_sub(HISTORY_PERIODS);
    let fmt = |d: NaiveDate| d.format("%Y-%m-%d").to_string();
    let periods = all
        .iter()
        .skip(skip)
        .map(|p| HabitPeriod {
            from: fmt(p.first.max(first)),
            to: fmt(end.map_or(p.last, |e| p.last.min(e))),
            done: p.c,
            n,
            met: p.c >= n,
            current: p.current,
        })
        .collect();
    Ok((periods, streak))
}

/// 습관 7일 창을 습관별로 집계한다(오래된 날 먼저). 보관된 습관은 제외.
/// - `week_start` None = 롤링: 기준일로 끝나는 7일(day-6..day).
/// - `week_start` "monday"|"sunday": 기준일이 속한 주의 첫날..+6일. **기준일 이후(미래) 칸은
///   scheduled=false 로 내려 분모·체크 대상에서 뺀다** — 주 초에 달성률이 0% 로 곤두박질치지 않게.
/// 습관을 만든 로컬일 이전 칸·기한 뒤 칸도 scheduled=false(history 와 같은 규칙 — 새 습관이 첫날 0/6 으로 보이지 않게).
/// 기한이 기준일 전인 습관(종료)은 rows 에서 뺀다. `goal_week_start` = 주 N회 목표의 주 경계(기본 월요일).
/// 응답 `today` = 기준일(롤링에선 to 와 같다).
pub fn week(
    conn: &Connection,
    workspace_id: &str,
    day: &str,
    week_start: Option<&str>,
    goal_week_start: Option<&str>,
) -> AppResult<HabitWeek> {
    week_in(conn, workspace_id, day, week_start, goal_week_start, &Local)
}

fn week_in<Tz: TimeZone>(
    conn: &Connection,
    workspace_id: &str,
    day: &str,
    week_start: Option<&str>,
    goal_week_start: Option<&str>,
    tz: &Tz,
) -> AppResult<HabitWeek> {
    let base = parse_day(day)?;
    let first = match week_start {
        None => base - Duration::days(6),
        Some(_) => week_first(base, parse_week_start(week_start)?),
    };
    let goal_sunday = parse_week_start(goal_week_start)?;
    let dates: Vec<NaiveDate> = (0..7).map(|i| first + Duration::days(i)).collect();
    let to = dates[6].format("%Y-%m-%d").to_string();
    let from = dates[0].format("%Y-%m-%d").to_string();
    // 체크 조회 = 7일 창 ∪ 이번 목표 주 ∪ 이번 달(goal_days 가 기간 전체를 그린다).
    let (week, month) = (Period::Week { sunday: goal_sunday }, Period::Month);
    let (wf, mf) = (week.first(base), month.first(base));
    let query_from = dates[0].min(wf).min(mf).format("%Y-%m-%d").to_string();
    let query_to = dates[6].max(week.last(wf)).max(month.last(mf)).format("%Y-%m-%d").to_string();

    let mut stmt = conn
        .prepare(
            "SELECT c.habit_id, c.day, c.count FROM habit_checks c JOIN habits h ON h.id = c.habit_id
             WHERE h.workspace_id=?1 AND c.day BETWEEN ?2 AND ?3",
        )
        .map_err(dberr)?;
    let counts: HashMap<(String, String), i64> = stmt
        .query_map(params![workspace_id, query_from, query_to], |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let checked: HashSet<(String, String)> = counts.keys().cloned().collect();

    let (mut total_done, mut total_sched) = (0i64, 0i64);
    let rows = list(conn, workspace_id)?
        .into_iter()
        .filter(|h| is_dday(h) || !ends_local(h).is_some_and(|e| e < base)) // 기한이 지난 습관 = 종료 (D-day 는 카드가 "지남"으로 계속 보인다)
        .map(|habit| -> AppResult<HabitWeekRow> {
            if is_dday(&habit) {
                // 체크가 없는 종류 — 집계(분모·달성률·연속·n/m)에 아무것도 보태지 않는 중립 행.
                let days = dates.iter().map(|&d| HabitDay { scheduled: false, done: false, count: 0, day: d.format("%Y-%m-%d").to_string() }).collect();
                return Ok(HabitWeekRow {
                    habit,
                    days,
                    done_count: 0,
                    scheduled_count: 0,
                    rate: None,
                    streak: 0,
                    lifetime_done: 0,
                    lifetime_due: 0,
                    lifetime_rate: None,
                    goal_done: 0,
                    due_today: false,
                    skipped_today: false,
                    goal_days: Vec::new(),
                });
            }
            let since = start_local(&habit, tz);
            let end = ends_local(&habit);
            let pm = period_max_of(&habit, goal_sunday);
            // 건너뛴 날(B3) — 날마다 하는 습관만 가진다(skip 이 막는다). 연속 창(365일)과 평생 첫날 중 이른 쪽부터.
            let skips = if pm.is_none() && goal_of(&habit, goal_sunday).is_none() {
                skipped_days(conn, &habit.id, since.unwrap_or(base).min(base - Duration::days(STREAK_CAP_DAYS - 1)), base)?
            } else {
                HashSet::new()
            };
            // 체크할 수 있는 날 — 지난 날·오늘, 만든 날 이후, 기한 이전, 해당 요일, 건너뛰지 않은 날.
            let checkable = |d: NaiveDate| {
                d <= base && !since.is_some_and(|f| d < f) && !end.is_some_and(|e| d > e) && is_due(&habit, d) && !skips.contains(&d)
            };
            let key = |d: NaiveDate| (habit.id.clone(), d.format("%Y-%m-%d").to_string());
            let count_on = |d: NaiveDate| counts.get(&key(d)).copied().unwrap_or(0);
            // 횟수형은 day_achieved 한 판정 — 이하는 기록 없는 지난 날·오늘도 달성(만든 날 이후·기한 이전의 해당 요일만).
            let is_checked = |d: NaiveDate| {
                if !is_count(&habit) {
                    return checked.contains(&key(d));
                }
                match counts.get(&key(d)) {
                    Some(&c) => day_achieved(&habit, c, d == base),
                    None => checkable(d) && day_achieved(&habit, 0, d == base),
                }
            };
            let days: Vec<HabitDay> = dates
                .iter()
                .map(|&d| HabitDay {
                    scheduled: checkable(d),
                    done: is_checked(d),
                    count: if is_count(&habit) { count_on(d) } else { i64::from(is_checked(d)) },
                    day: d.format("%Y-%m-%d").to_string(),
                })
                .collect();
            // 기간 상한형은 "오늘 할 일"이 아니다 — 7일 달성률·n/m 에 아무것도 보태지 않는 중립(발생 기록만 있다).
            let scheduled_count = if pm.is_some() { 0 } else { days.iter().filter(|d| d.scheduled).count() as i64 };
            // 쉬는 요일에 남은 체크는 달성률에 넣지 않는다(분자가 분모보다 커지지 않게).
            let done_count = if pm.is_some() { 0 } else { days.iter().filter(|d| d.scheduled && d.done).count() as i64 };
            total_done += done_count;
            total_sched += scheduled_count;
            // 이번 목표 기간의 체크(오늘 포함)와, 오늘을 뺀 체크 — due_today 는 오늘 체크로 안 바뀌어야 한다.
            let goal = goal_of(&habit, goal_sunday);
            let (goal_days, goal_done, due_today) = match (pm, goal) {
                // 기간 상한형 — 이번 기간 칸마다 그날 발생 횟수, goal_done = 이번 기간 합계, 갚을 몫(due_today)은 없다.
                (Some((_, period)), _) => {
                    let pf = period.first(base);
                    let span: Vec<NaiveDate> = (0..=(period.last(pf) - pf).num_days()).map(|i| pf + Duration::days(i)).collect();
                    let cells = span
                        .iter()
                        .map(|&d| HabitDay { scheduled: checkable(d), done: count_on(d) > 0, count: count_on(d), day: d.format("%Y-%m-%d").to_string() })
                        .collect();
                    (cells, span.iter().map(|&d| count_on(d)).sum(), false)
                }
                (None, None) => (Vec::new(), 0, checkable(base)),
                (None, Some((n, period))) => {
                    let pf = period.first(base);
                    let span: Vec<NaiveDate> =
                        (0..=(period.last(pf) - pf).num_days()).map(|i| pf + Duration::days(i)).collect();
                    let hit = |d: NaiveDate| checkable(d) && is_checked(d);
                    let done = span.iter().filter(|&&d| hit(d)).count() as i64;
                    let before_today = span.iter().filter(|&&d| d < base && hit(d)).count() as i64;
                    let cells = span
                        .iter()
                        .map(|&d| HabitDay { scheduled: checkable(d), done: is_checked(d), count: i64::from(is_checked(d)), day: d.format("%Y-%m-%d").to_string() })
                        .collect();
                    (cells, done, checkable(base) && before_today < n)
                }
            };

            let life_first = since.unwrap_or(base);
            let life_last = end.map_or(base, |e| e.min(base));
            // 습관당 체크 조회 한 번 — 평생 범위와 날 단위 연속(365일)을 함께 담는다(리뷰 9).
            let life_checked = if pm.is_some() {
                HashSet::new()
            } else {
                achieved_days(conn, &habit, life_first.min(base - Duration::days(STREAK_CAP_DAYS - 1)), base, base, since, end)?
            };
            let (lifetime_done, lifetime_due, week_streak) = if life_first > life_last {
                (0, 0, 0)
            } else {
                match (pm, goal) {
                    (Some((n, period)), _) => period_max_stats(&counts_between(conn, &habit.id, life_first, life_last)?, n, period, life_first, life_last, base),
                    (None, Some((n, period))) => goal_stats(&life_checked, &habit, n, period, life_first, life_last, base),
                    (None, None) => {
                        let (d, due) = lifetime(&life_checked, &skips, &habit, life_first, life_last, base);
                        (d, due, 0)
                    }
                }
            };
            // 요일 지정 = 날 단위 연속(체크를 거슬러 센다 — 생성일과 무관한 기존 계약), 주·월 N회 = 목표를 채운 연속 기간.
            let streak = if goal.is_some() || pm.is_some() { week_streak } else { streak(&life_checked, &skips, &habit, base) };
            Ok(HabitWeekRow {
                rate: rate(done_count, scheduled_count),
                habit,
                days,
                done_count,
                scheduled_count,
                streak,
                lifetime_done,
                lifetime_due,
                lifetime_rate: rate(lifetime_done, lifetime_due),
                goal_done,
                due_today,
                skipped_today: skips.contains(&base),
                goal_days,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;

    Ok(HabitWeek {
        from,
        to,
        today: day.to_string(),
        rows,
        done_count: total_done,
        scheduled_count: total_sched,
        rate: rate(total_done, total_sched),
    })
}

/// 오늘의 습관 목록(챗 도구 habit_today) — week() 의 한 판정을 그대로 요약한다(두 번째 구현 없음). 기준일 = day, 목표 주 경계 = 설정 week_start.
pub fn today(conn: &Connection, workspace_id: &str, day: &str, goal_week_start: Option<&str>) -> AppResult<Vec<crate::models::HabitTodayItem>> {
    let w = week(conn, workspace_id, day, None, goal_week_start)?;
    Ok(w
        .rows
        .into_iter()
        .filter(|r| !is_dday(&r.habit)) // D-day 는 "오늘의 습관"이 아니다(챗 읽기 도구에서도 뺀다)
        .map(|r| crate::models::HabitTodayItem {
            done: r.days.last().is_some_and(|d| d.done),
            due_today: r.due_today,
            goal: r
                .habit
                .count_period
                .as_deref()
                .zip(r.habit.count_target)
                .map(|(p, n)| format!("{} {n}{} 이하", if p == "month" { "월" } else { "주" }, r.habit.count_unit.as_deref().unwrap_or("회")))
                .or(r.habit.target_per_week
                .map(|n| format!("주 {n}회")))
                .or(r.habit.target_per_month.map(|n| format!("월 {n}회")))
                .or(r.habit.count_target.map(|n| {
                    let unit = r.habit.count_unit.as_deref().unwrap_or("회");
                    format!("하루 {n}{unit} {}", if r.habit.count_dir.as_deref() == Some("max") { "이하" } else { "이상" })
                })),
            goal_done: r.goal_done,
            streak: r.streak,
            lifetime_rate: r.lifetime_rate,
            habit_id: r.habit.id,
            title: r.habit.title,
            icon: r.habit.icon,
            remind_at: r.habit.remind_at,
            ends_on: r.habit.ends_on,
            count: r.habit.count_target.map(|_| r.days.last().map_or(0, |d| d.count)),
            count_target: r.habit.count_target,
            count_dir: r.habit.count_dir,
            count_unit: r.habit.count_unit,
        })
        .collect())
}

/// 습관 알림 한 건(F8) — 일정 알림 틱(repo::schedule)이 노트 알림과 같은 채널로 보낸다.
#[derive(Debug, Clone, PartialEq)]
pub struct HabitReminder {
    pub habit_id: String,
    /// 아이콘 + 제목.
    pub title: String,
    /// 로컬 "YYYY-MM-DDTHH:MM".
    pub fire_at: String,
}

/// `(after, now]` 반개구간(로컬 "YYYY-MM-DDTHH:MM", 틱 워터마크 창)에 알림 시각이 드는 습관 중 그날 **해야 하는데 아직
/// 안 한** 것만. "해야 하는가"는 week() 의 due_today 한 판정을 그대로 쓴다(n/m·넛지·OS 요약과 같은 판정) — 주 N회를 이미
/// 채웠거나 체크했으면 울리지 않는다. 목표 주 경계 = 설정 week_start.
/// 창에 시각이 드는 습관이 없으면 week() 를 부르지 않는다(틱은 1분마다 돈다).
pub fn reminders_between(conn: &Connection, workspace_id: &str, after: &str, now: &str) -> AppResult<Vec<HabitReminder>> {
    let stamp = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").ok();
    let (Some(a), Some(n)) = (stamp(after), stamp(now)) else {
        return Ok(Vec::new());
    };
    if n <= a {
        return Ok(Vec::new());
    }
    let timed: Vec<(String, NaiveTime)> = list(conn, workspace_id)?
        .into_iter()
        .filter_map(|h| Some((h.id, NaiveTime::parse_from_str(h.remind_at.as_deref()?, "%H:%M").ok()?)))
        .collect();
    if timed.is_empty() {
        return Ok(Vec::new());
    }
    let week_start = crate::repo::settings::get_all(conn)?
        .get("week_start")
        .and_then(|v| v.as_str())
        .filter(|v| matches!(*v, "monday" | "sunday"))
        .map(str::to_string);
    let mut out = Vec::new();
    let mut day = a.date();
    while day <= n.date() {
        let firing: Vec<(&String, NaiveDateTime)> =
            timed.iter().map(|(id, t)| (id, day.and_time(*t))).filter(|(_, f)| *f > a && *f <= n).collect();
        if !firing.is_empty() {
            let w = week(conn, workspace_id, &day.format("%Y-%m-%d").to_string(), None, week_start.as_deref())?;
            for (id, fire) in firing {
                let Some(row) = w.rows.iter().find(|r| &r.habit.id == id) else { continue }; // 종료·보관
                if is_max(&row.habit) {
                    continue; // 이하 습관은 기본이 달성 — 알릴 몫이 없다
                }
                let due = if is_dday(&row.habit) {
                    // D-day: 목표일의 (오늘 + 며칠 전 목록 중 하나)일 때 — 기본(목록 없음)은 목표일 당일 한 번.
                    row.habit.ends_on.as_deref().and_then(|e| parse_day(e).ok()).is_some_and(|target| remind_days_of(&row.habit).contains(&(target - day).num_days()))
                } else {
                    row.due_today && !row.days.last().is_some_and(|d| d.done)
                };
                if due {
                    let title = match row.habit.icon.as_deref() {
                        Some(i) if !i.trim().is_empty() => format!("{} {}", i.trim(), row.habit.title),
                        _ => row.habit.title.clone(),
                    };
                    out.push(HabitReminder { habit_id: id.clone(), title, fire_at: fire.format("%Y-%m-%dT%H:%M").to_string() });
                }
            }
        }
        day += Duration::days(1);
    }
    Ok(out)
}

/// habit_history 범위 상한(양끝 포함 일수) — 12주 히트맵(84일)에 넉넉한 여유. 넘으면 VALIDATION.
pub const HISTORY_MAX_DAYS: i64 = 400;
/// 상세 모달 한 줄이 보이는 최근 기간 수(주·월 공통).
const HISTORY_PERIODS: usize = 8;

/// 브리핑 "오늘의 습관" 12주 히트맵 — from..to(양끝 포함, 오래된 날 먼저)의 날별 scheduled/done 수.
/// 보관된 습관은 제외. 습관을 만든 날(created_at 의 로컬 날짜) 이전은 scheduled 에 넣지 않는다 — 생성 전 날을 0% 로
/// 칠하지 않게(`week()` 도 같은 규칙). 기한(ends_on) 뒤 날도 세지 않는다. 합산(habit_id 없음)에서 주 N회 습관은 **체크한 날만**
/// 센다 — 아무 요일에나 하면 되는 습관의 안 한 날을 놓친 날로 칠하지 않게(H4). habit_id 를 주면 scheduled = 체크할 수 있는 날.
/// ponytail: 생성일 변환은 **이 기기의 시간대**(chrono Local) 기준이다. 다른 시간대로 옮긴 기기·폰과는 경계 하루가
/// 어긋날 수 있다 — habit_checks.day 처럼 생성 로컬일을 저장하거나 클라이언트가 tz 를 넘기면 업그레이드된다.
/// `habit_id` 를 주면 그 습관 하나만 센다(펼친 카드의 12주 격자 — scheduled·done 이 0|1).
pub fn history(conn: &Connection, workspace_id: &str, from: &str, to: &str, habit_id: Option<&str>, week_start: Option<&str>) -> AppResult<HabitHistory> {
    history_in(conn, workspace_id, from, to, habit_id, week_start, &Local)
}

fn history_in<Tz: TimeZone>(
    conn: &Connection,
    workspace_id: &str,
    from: &str,
    to: &str,
    habit_id: Option<&str>,
    week_start: Option<&str>,
    tz: &Tz,
) -> AppResult<HabitHistory> {
    let first = parse_day(from)?;
    let last = parse_day(to)?;
    if first > last {
        return Err(AppError::Validation(format!("from must be <= to: {from} > {to}")));
    }
    let span = (last - first).num_days() + 1;
    if span > HISTORY_MAX_DAYS {
        return Err(AppError::Validation(format!("range too long ({span} days, max {HISTORY_MAX_DAYS})")));
    }

    // 생성 시각을 못 읽으면 하한 없이 센다 + 진단 기록(created_local).
    struct Span {
        id: String,
        mask: i64,
        since: Option<NaiveDate>,
        end: Option<NaiveDate>,
        /// 합산에서 체크한 날만 세는 습관(주 N회).
        only_checked: bool,
        habit: Habit,
    }
    let today_local = chrono::Utc::now().with_timezone(tz).date_naive();
    let habits: Vec<Span> = list(conn, workspace_id)?
        .into_iter()
        .filter(|h| habit_id.is_none_or(|id| h.id == id) && !is_dday(h) && !(habit_id.is_none() && is_period_max(h))) // 기간 상한형은 합산(달성 농도)의 분모에서 뺀다 — 해야 할 일이 아니다
        .map(|h| Span {
            since: start_local(&h, tz),
            end: ends_local(&h),
            only_checked: habit_id.is_none() && (h.target_per_week.is_some() || h.target_per_month.is_some()),
            mask: h.weekday_mask,
            id: h.id.clone(),
            habit: h,
        })
        .collect();

    let mut stmt = conn
        .prepare(
            "SELECT c.habit_id, c.day, c.count FROM habit_checks c JOIN habits h ON h.id = c.habit_id
             WHERE h.workspace_id=?1 AND h.archived_at IS NULL AND c.day BETWEEN ?2 AND ?3",
        )
        .map_err(dberr)?;
    let counts: HashMap<(String, String), i64> = stmt
        .query_map(params![workspace_id, from, to], |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;

    // 건너뛴 날(B3)은 그 습관의 할 일이 아니다 — week 와 같은 판정.
    let skips: HashSet<(String, String)> = conn
        .prepare("SELECT s.habit_id, s.day FROM habit_skips s JOIN habits h ON h.id = s.habit_id WHERE h.workspace_id=?1 AND s.day BETWEEN ?2 AND ?3")
        .map_err(dberr)?
        .query_map(params![workspace_id, from, to], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;

    let days = (0..span)
        .map(|i| {
            let d = first + Duration::days(i);
            let day = d.format("%Y-%m-%d").to_string();
            let bit = 1 << d.weekday().num_days_from_monday();
            let (mut scheduled, mut done, mut count) = (0i64, 0i64, 0i64);
            for h in &habits {
                if h.mask & bit == 0 || h.since.is_some_and(|s| d < s) || h.end.is_some_and(|e| d > e) || skips.contains(&(h.id.clone(), day.clone())) {
                    continue;
                }
                let row = counts.get(&(h.id.clone(), day.clone())).copied();
                // 횟수형 = day_achieved(이하는 기록 없는 오늘까지의 날도 달성), 체크형 = 행 있음.
                let hit = if is_count(&h.habit) {
                    match row {
                        Some(c) => day_achieved(&h.habit, c, d == today_local),
                        None => d <= today_local && day_achieved(&h.habit, 0, d == today_local),
                    }
                } else {
                    row.is_some()
                };
                if h.only_checked && !hit {
                    continue;
                }
                scheduled += 1;
                if hit {
                    done += 1;
                }
                if habit_id.is_some() {
                    count = row.unwrap_or(0);
                }
            }
            HabitHistoryDay { day, scheduled, done, count }
        })
        .collect();
    // 목표형 습관 하나를 week_start 와 함께 물었을 때만 기간별 달성·연속(상세 모달 한 줄). 주 경계는 goal_week_start 와 같은 값.
    let sunday = parse_week_start(week_start)?;
    let (periods, streak) = match (week_start, habit_id.and_then(|id| habits.iter().find(|h| h.id == id))) {
        (Some(_), Some(h)) => match (period_max_of(&h.habit, sunday), goal_of(&h.habit, sunday)) {
            (Some((n, period)), _) => goal_history_max(conn, &h.habit, n, period, h.since, h.end, today_local)?,
            (None, Some((n, period))) => goal_history(conn, &h.habit, n, period, h.since, h.end, today_local)?,
            (None, None) => (Vec::new(), 0),
        },
        _ => (Vec::new(), 0),
    };
    Ok(HabitHistory { from: from.to_string(), to: to.to_string(), days, periods, streak })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations;

    fn setup() -> (Connection, String) {
        let mut conn = Connection::open_in_memory().unwrap();
        migrations::run(&mut conn).unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        let ws: String = conn.query_row("SELECT id FROM workspaces LIMIT 1", [], |r| r.get(0)).unwrap();
        (conn, ws)
    }

    // 목표·기한(v104) 이전 테스트용 어댑터 — Goal 기본값(요일 지정만·무기한)·목표 주 월요일. 목표 테스트는 super:: 를 부른다.
    /// 만든 시각은 연초로 당긴다 — 옛 테스트는 과거 날짜를 체크하는데 check() 가 생성 전 날을 거절한다(리뷰 4).
    fn create(c: &Connection, ws: &str, t: &str, icon: Option<&str>, hue: Option<i64>, mask: i64, tod: Option<&str>) -> AppResult<Habit> {
        let h = super::create(c, ws, t, icon, hue, mask, tod, Goal::default())?;
        c.execute("UPDATE habits SET created_at='2026-01-01T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        Ok(Habit { created_at: "2026-01-01T00:00:00.000Z".to_string(), ..h })
    }

    #[allow(clippy::too_many_arguments)]
    fn update(
        c: &Connection,
        id: &str,
        t: Option<&str>,
        icon: Option<&str>,
        hue: Option<i64>,
        mask: Option<i64>,
        archived: Option<bool>,
        tod: Option<&str>,
    ) -> AppResult<Habit> {
        super::update(c, id, t, icon, hue, mask, archived, tod, Goal::default())
    }

    /// B3: 오늘 건너뛰기 — 쉬는 요일처럼 분모·연속에서 빠지고 due_today=false, 체크하면 풀린다, 날마다 하는 습관·오늘만.
    #[test]
    fn skip_today_is_a_rest_day_for_streak_rate_and_due() {
        let (conn, ws) = setup();
        let today = Local::now().date_naive();
        let iso = |d: NaiveDate| d.format("%Y-%m-%d").to_string();
        let (t, y1, y2) = (iso(today), iso(today - Duration::days(1)), iso(today - Duration::days(2)));
        let h = create(&conn, &ws, "운동", None, None, 127, None).unwrap();
        check(&conn, &h.id, &y2, true).unwrap();
        // 어제를 건너뛴 것처럼(건너뛰기는 오늘만 받으니 행을 직접) — 그제 체크 + 어제 건너뜀 + 오늘 체크 = 연속 2, 끊기지 않는다.
        conn.execute("INSERT INTO habit_skips(habit_id, day, created_at) VALUES (?1, ?2, '2026-01-01T00:00:00Z')", params![h.id, y1]).unwrap();
        check(&conn, &h.id, &t, true).unwrap();
        let row = |c: &Connection| week(c, &ws, &t, None).unwrap().rows.into_iter().find(|r| r.habit.id == h.id).unwrap();
        assert_eq!(row(&conn).streak, 2);
        assert_eq!(row(&conn).days[5].scheduled, false, "skipped day is not scheduled");
        // 오늘: 체크가 있으면 건너뛸 수 없다 → 해제 뒤 건너뛰기 → due_today 거짓·skipped_today 참.
        assert!(matches!(skip(&conn, &h.id, &t, true), Err(AppError::Validation(_))));
        check(&conn, &h.id, &t, false).unwrap();
        assert!(skip(&conn, &h.id, &t, true).unwrap());
        let r = row(&conn);
        assert!(r.skipped_today && !r.due_today);
        assert_eq!(r.streak, 1, "today skipped, yesterday skipped, day before checked");
        let hist = history(&conn, &ws, &y2, &t, Some(&h.id), None).unwrap();
        assert_eq!(hist.days.iter().map(|d| d.scheduled).collect::<Vec<_>>(), vec![1, 0, 0]);
        // 체크하면 건너뜀은 지워진다.
        check(&conn, &h.id, &t, true).unwrap();
        assert!(!row(&conn).skipped_today);
        // 오늘이 아니면·주 N회면 거절, 풀기는 멱등.
        assert!(matches!(skip(&conn, &h.id, &iso(today - Duration::days(3)), true), Err(AppError::Validation(_))));
        assert!(!skip(&conn, &h.id, &y1, false).unwrap());
        let weekly = super::create(&conn, &ws, "주3", None, None, 127, None, Goal { target_per_week: Some(3), ..Goal::default() }).unwrap();
        assert!(matches!(skip(&conn, &weekly.id, &t, true), Err(AppError::Validation(_))));
        // 기록 초기화는 건너뜀도 지운다.
        check(&conn, &h.id, &t, false).unwrap();
        skip(&conn, &h.id, &t, true).unwrap();
        clear_checks(&conn, &h.id).unwrap();
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM habit_skips WHERE habit_id=?1", [&h.id], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    /// B2: 보관·되살리기는 archived_at 만 바꾼다 — 아이콘·목표·기록은 그대로, 보관함 목록에만 나타나고, 되살리면 원래 자리.
    #[test]
    fn set_archived_keeps_every_other_field_and_moves_between_lists() {
        let (conn, ws) = setup();
        let a = super::create(&conn, &ws, "물", Some("💧"), Some(190), 127, None, Goal::default()).unwrap();
        let b = create(&conn, &ws, "책", None, None, 127, None).unwrap();
        check(&conn, &b.id, "2026-09-30", true).unwrap();
        let archived = set_archived(&conn, &b.id, true).unwrap();
        let first = archived.archived_at.clone().expect("archived");
        assert_eq!(set_archived(&conn, &b.id, true).unwrap().archived_at, Some(first), "already archived keeps the first time");
        assert_eq!(list(&conn, &ws).unwrap().iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), vec![a.id.as_str()]);
        assert_eq!(list_archived(&conn, &ws).unwrap().iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), vec![b.id.as_str()]);
        let back = set_archived(&conn, &b.id, false).unwrap();
        assert!(back.archived_at.is_none());
        assert_eq!((back.position, back.icon.clone(), back.hue), (b.position, b.icon.clone(), b.hue));
        assert_eq!(day_count(&conn, &b.id, "2026-09-30").unwrap(), 1, "checks survive archiving");
        assert!(list_archived(&conn, &ws).unwrap().is_empty());
        assert!(matches!(set_archived(&conn, "nope", true), Err(AppError::NotFound(_))));
    }

    fn week(c: &Connection, ws: &str, day: &str, week_start: Option<&str>) -> AppResult<HabitWeek> {
        super::week(c, ws, day, week_start, None)
    }

    fn goal(n: Option<i64>, ends_on: Option<&str>) -> Goal<'_> {
        Goal { target_per_week: n, target_per_month: None, ends_on, remind_at: None, kind: None, ..Goal::default() }
    }

    /// 지금 만든 습관을 과거 날짜 창으로 조회하는 테스트용 — 생성 전 날은 분모에서 빠지므로 생성일을 연초로 당긴다.
    fn backdate(conn: &Connection) {
        conn.execute("UPDATE habits SET created_at='2026-01-01T00:00:00.000Z'", []).unwrap();
    }

    fn checks(conn: &Connection, id: &str) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM habit_checks WHERE habit_id=?1", [id], |r| r.get(0)).unwrap()
    }

    fn dday_goal(ends: &str) -> Goal<'_> {
        Goal { kind: Some("dday"), ends_on: Some(ends), ..Goal::default() }
    }

    fn count_goal<'a>(n: i64, dir: &'a str, unit: &'a str) -> Goal<'a> {
        Goal { count_target: Some(n), count_dir: Some(dir), count_unit: Some(unit), ..Goal::default() }
    }

    #[test]
    fn count_validation() {
        let (conn, ws) = setup();
        let mk = |g: Goal| super::create(&conn, &ws, "물", None, None, 127, None, g);
        let h = mk(count_goal(8, "min", " 잔 ")).unwrap();
        assert_eq!((h.count_target, h.count_dir.as_deref(), h.count_unit.as_deref()), (Some(8), Some("min"), Some("잔")));
        assert_eq!(mk(count_goal(3, "max", "")).unwrap().count_unit, None);
        for bad in [
            count_goal(0, "min", ""),
            count_goal(100, "min", ""),
            count_goal(3, "zzz", ""),
            count_goal(3, "min", "아홉글자이상단위입니다"),
            Goal { count_target: Some(3), ..Goal::default() },
            Goal { count_dir: Some("min"), ..Goal::default() },
            Goal { target_per_week: Some(2), ..count_goal(3, "min", "") },
            Goal { target_per_month: Some(2), ..count_goal(3, "min", "") },
            Goal { kind: Some("dday"), ends_on: Some("2099-01-01"), ..count_goal(3, "min", "") },
        ] {
            assert!(matches!(mk(bad), Err(AppError::Validation(_))), "{bad:?}");
        }
        // 요일 마스크는 횟수형에도 쓸 수 있다
        assert!(super::create(&conn, &ws, "물", None, None, 0b11111, None, count_goal(3, "min", "")).is_ok());
        // update 는 통째 교체 — 체크형으로 되돌릴 수 있다
        let u = super::update(&conn, &h.id, None, None, None, None, None, None, Goal::default()).unwrap();
        assert_eq!((u.count_target, u.count_dir, u.count_unit), (None, None, None));
    }

    #[test]
    fn day_achieved_min_and_max() {
        let (conn, ws) = setup();
        let min = super::create(&conn, &ws, "물", None, None, 127, None, count_goal(8, "min", "잔")).unwrap();
        let max = super::create(&conn, &ws, "커피", None, None, 127, None, count_goal(3, "max", "잔")).unwrap();
        let plain = super::create(&conn, &ws, "독서", None, None, 127, None, Goal::default()).unwrap();
        assert!(!day_achieved(&min, 0, false) && !day_achieved(&min, 7, true) && day_achieved(&min, 8, true) && day_achieved(&min, 12, false));
        assert!(day_achieved(&max, 0, false) && day_achieved(&max, 0, true) && day_achieved(&max, 3, true) && !day_achieved(&max, 4, true));
        assert!(!day_achieved(&plain, 0, false) && day_achieved(&plain, 1, false)); // 체크형 = 행이 있으면
    }

    #[test]
    fn set_count_sets_clears_and_guards() {
        let (conn, ws) = setup();
        let h = super::create(&conn, &ws, "물", None, None, 127, None, Goal { ends_on: Some("2026-10-20"), ..count_goal(8, "min", "잔") }).unwrap();
        backdate(&conn);
        assert_eq!(set_count(&conn, &h.id, "2026-10-05", 5).unwrap(), 5);
        assert_eq!(day_count(&conn, &h.id, "2026-10-05").unwrap(), 5);
        assert_eq!(set_count(&conn, &h.id, "2026-10-05", 5).unwrap(), 5); // 멱등
        assert_eq!(checks(&conn, &h.id), 1);
        assert_eq!(set_count(&conn, &h.id, "2026-10-05", 2).unwrap(), 2);
        assert_eq!(set_count(&conn, &h.id, "2026-10-05", 0).unwrap(), 0);
        assert_eq!(checks(&conn, &h.id), 0); // 0 = 행 삭제
        // 늘리기 가드 — 만든 날 전 · 기한 뒤 · 범위 밖
        assert!(matches!(set_count(&conn, &h.id, "2025-12-31", 1), Err(AppError::Validation(_))));
        assert!(matches!(set_count(&conn, &h.id, "2026-10-21", 1), Err(AppError::Validation(_))));
        assert!(matches!(set_count(&conn, &h.id, "2026-10-05", 1000), Err(AppError::Validation(_))));
        assert!(matches!(set_count(&conn, &h.id, "2026-10-05", -1), Err(AppError::Validation(_))));
        let open = super::create(&conn, &ws, "물2", None, None, 127, None, count_goal(8, "min", "잔")).unwrap();
        backdate(&conn);
        assert!(matches!(set_count(&conn, &open.id, "2099-01-01", 1), Err(AppError::Validation(_))), "미래");
        // 줄이기·비우기는 가드 밖 — 기한 뒤에 남은 옛 기록도 지울 수 있다
        conn.execute("INSERT INTO habit_checks(habit_id, day, done_at, count) VALUES (?1, '2026-10-25', 'x', 4)", [&h.id]).unwrap();
        assert!(set_count(&conn, &h.id, "2026-10-25", 3).is_ok());
        assert!(set_count(&conn, &h.id, "2026-10-25", 0).is_ok());
        // 체크형에 count 는 거절, 횟수형에 done=true 만은 거절(해제는 허용)
        let plain = super::create(&conn, &ws, "독서", None, None, 127, None, Goal::default()).unwrap();
        backdate(&conn);
        assert!(matches!(set_count(&conn, &plain.id, "2026-10-05", 1), Err(AppError::Validation(_))));
        assert!(matches!(check(&conn, &open.id, "2026-10-05", true), Err(AppError::Validation(_))));
        set_count(&conn, &open.id, "2026-10-05", 3).unwrap();
        assert!(check(&conn, &open.id, "2026-10-05", false).is_ok());
        assert_eq!(day_count(&conn, &open.id, "2026-10-05").unwrap(), 0);
        // 체크형은 그대로 — 행 하나, count 1
        check(&conn, &plain.id, "2026-10-05", true).unwrap();
        assert_eq!(day_count(&conn, &plain.id, "2026-10-05").unwrap(), 1);
    }

    #[test]
    fn count_habits_in_week_history_and_today() {
        let (conn, ws) = setup();
        let min = super::create(&conn, &ws, "물", Some("💧"), None, 127, None, count_goal(8, "min", "잔")).unwrap();
        let max = super::create(&conn, &ws, "커피", None, None, 127, None, count_goal(3, "max", "잔")).unwrap();
        backdate(&conn);
        set_count(&conn, &min.id, "2026-10-17", 8).unwrap();
        set_count(&conn, &min.id, "2026-10-18", 5).unwrap();
        set_count(&conn, &max.id, "2026-10-17", 4).unwrap(); // 초과
        set_count(&conn, &max.id, "2026-10-19", 2).unwrap(); // 오늘 OK
        let w = week(&conn, &ws, "2026-10-19", None).unwrap();
        let row = |id: &str| w.rows.iter().find(|r| r.habit.id == id).unwrap();
        let day = |id: &str, d: &str| row(id).days.iter().find(|x| x.day == d).unwrap().clone();
        // 이상: 8/8 달성, 5/8 미달, 기록 없는 오늘 미달
        assert_eq!((day(&min.id, "2026-10-17").done, day(&min.id, "2026-10-17").count), (true, 8));
        assert_eq!((day(&min.id, "2026-10-18").done, day(&min.id, "2026-10-18").count), (false, 5));
        assert_eq!((day(&min.id, "2026-10-19").done, day(&min.id, "2026-10-19").count), (false, 0));
        // 이하: 초과한 날만 미달, 기록 없는 지난 날 달성, 오늘 OK
        assert_eq!((day(&max.id, "2026-10-17").done, day(&max.id, "2026-10-17").count), (false, 4));
        assert!(day(&max.id, "2026-10-18").done && day(&max.id, "2026-10-19").done);
        // n/m 판정 — 둘 다 오늘의 분모, 이하는 달성 취급
        assert!(row(&min.id).due_today && row(&max.id).due_today);
        // 평생 달성률: 이하 = 만든 날부터 기록 없는 날 전부 달성, 17일 초과 하루만 미달
        let r = row(&max.id);
        assert_eq!(r.lifetime_due - r.lifetime_done, 1);
        // 연속: 오늘·어제(기록 없음)부터 거슬러 17일 초과에서 끊긴다
        assert_eq!(r.streak, 2);
        assert_eq!(row(&min.id).done_count, 1);
        // history: 습관 하나를 고르면 횟수·달성
        let h = history(&conn, &ws, "2026-10-17", "2026-10-19", Some(&min.id), None).unwrap();
        assert_eq!(h.days.iter().map(|d| (d.done, d.count)).collect::<Vec<_>>(), vec![(1, 8), (0, 5), (0, 0)]);
        let hm = history(&conn, &ws, "2026-10-17", "2026-10-19", Some(&max.id), None).unwrap();
        assert_eq!(hm.days.iter().map(|d| (d.done, d.count)).collect::<Vec<_>>(), vec![(0, 4), (1, 0), (1, 2)]);
        // today()
        let items = today(&conn, &ws, "2026-10-19", None).unwrap();
        let it = items.iter().find(|i| i.habit_id == min.id).unwrap();
        assert_eq!((it.count, it.count_target, it.count_dir.as_deref(), it.count_unit.as_deref(), it.goal.as_deref()), (Some(0), Some(8), Some("min"), Some("잔"), Some("하루 8잔 이상")));
        let it = items.iter().find(|i| i.habit_id == max.id).unwrap();
        assert_eq!((it.count, it.done, it.goal.as_deref()), (Some(2), true, Some("하루 3잔 이하")));
    }

    #[test]
    fn count_habit_reminders_skip_max_and_check_habits_are_unchanged() {
        let (conn, ws) = setup();
        let min = super::create(&conn, &ws, "물", None, None, 127, None, Goal { remind_at: Some("09:00"), ..count_goal(8, "min", "잔") }).unwrap();
        let _max = super::create(&conn, &ws, "커피", None, None, 127, None, Goal { remind_at: Some("09:00"), ..count_goal(3, "max", "잔") }).unwrap();
        backdate(&conn);
        let got = super::reminders_between(&conn, &ws, "2026-10-19T08:00", "2026-10-19T10:00").unwrap();
        assert_eq!(got.iter().map(|r| r.habit_id.as_str()).collect::<Vec<_>>(), vec![min.id.as_str()]);
        // 체크형: 행 하나·count 1·done = 행 있음
        let plain = super::create(&conn, &ws, "독서", None, None, 127, None, Goal::default()).unwrap();
        backdate(&conn);
        check(&conn, &plain.id, "2026-10-19", true).unwrap();
        let w = week(&conn, &ws, "2026-10-19", None).unwrap();
        let d = w.rows.iter().find(|r| r.habit.id == plain.id).unwrap().days.last().unwrap().clone();
        assert_eq!((d.done, d.count), (true, 1));
    }

    #[test]
    fn dday_validation() {
        let (conn, ws) = setup();
        // 목표일 필수
        assert!(matches!(super::create(&conn, &ws, "시험", None, None, 127, None, Goal { kind: Some("dday"), ..Goal::default() }), Err(AppError::Validation(_))));
        // 과거 거절, 오늘·미래 통과
        assert!(matches!(super::create(&conn, &ws, "시험", None, None, 127, None, dday_goal("2000-01-01")), Err(AppError::Validation(_))));
        let today = crate::util::today_local_iso();
        assert!(super::create(&conn, &ws, "오늘", None, None, 127, None, dday_goal(&today)).is_ok());
        // 마스크는 127 로 고정, 주·월 목표는 거절, 모르는 kind 거절
        let h = super::create(&conn, &ws, "시험", None, None, 0b11, None, dday_goal("2099-01-01")).unwrap();
        assert_eq!((h.kind.as_str(), h.weekday_mask, h.ends_on.as_deref()), ("dday", 127, Some("2099-01-01")));
        assert!(matches!(
            super::create(&conn, &ws, "x", None, None, 127, None, Goal { target_per_week: Some(2), ..dday_goal("2099-01-01") }),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { kind: Some("zzz"), ..Goal::default() }), Err(AppError::Validation(_))));
        // update: kind 생략 = 유지(여전히 목표일 필수), 같은 과거 날 그대로 저장은 통과
        assert!(matches!(super::update(&conn, &h.id, None, None, None, None, None, None, Goal::default()), Err(AppError::Validation(_))));
        conn.execute("UPDATE habits SET ends_on='2000-01-01' WHERE id=?1", [&h.id]).unwrap();
        assert!(super::update(&conn, &h.id, Some("시험2"), None, None, None, None, None, Goal { ends_on: Some("2000-01-01"), ..Goal::default() }).is_ok());
        assert!(matches!(super::update(&conn, &h.id, None, None, None, None, None, None, dday_goal("1999-01-01")), Err(AppError::Validation(_))));
    }

    #[test]
    fn dday_rejects_checks_but_allows_release() {
        let (conn, ws) = setup();
        let h = super::create(&conn, &ws, "시험", None, None, 127, None, dday_goal("2099-01-01")).unwrap();
        assert!(matches!(check(&conn, &h.id, "2026-01-02", true), Err(AppError::Validation(_))));
        assert_eq!(checks(&conn, &h.id), 0);
        assert!(check(&conn, &h.id, "2026-01-02", false).is_ok()); // 해제는 언제나
    }

    #[test]
    fn dday_is_neutral_in_week_excluded_from_today_and_history() {
        let (conn, ws) = setup();
        let plain = super::create(&conn, &ws, "물", None, None, 127, None, Goal::default()).unwrap();
        let d = super::create(&conn, &ws, "시험", None, None, 127, None, dday_goal("2099-01-01")).unwrap();
        backdate(&conn);
        let w = super::week(&conn, &ws, "2026-10-19", None, None).unwrap();
        let row = w.rows.iter().find(|r| r.habit.id == d.id).unwrap();
        assert_eq!((row.due_today, row.scheduled_count, row.lifetime_due, row.goal_done, row.streak), (false, 0, 0, 0, 0));
        assert!(row.lifetime_rate.is_none() && row.days.iter().all(|x| !x.scheduled && !x.done));
        // 분모는 습관 하나뿐
        assert_eq!(w.scheduled_count, w.rows.iter().find(|r| r.habit.id == plain.id).unwrap().scheduled_count);
        // 목표일이 한참 지나도 행은 남는다(카드가 "지남"을 그린다)
        conn.execute("UPDATE habits SET ends_on='2026-01-05' WHERE id=?1", [&d.id]).unwrap();
        assert!(super::week(&conn, &ws, "2026-10-19", None, None).unwrap().rows.iter().any(|r| r.habit.id == d.id));
        // today() 는 D-day 를 뺀다
        let items = super::today(&conn, &ws, "2026-10-19", None).unwrap();
        assert_eq!(items.iter().map(|i| i.habit_id.as_str()).collect::<Vec<_>>(), vec![plain.id.as_str()]);
        // 합산 히스토리에도 안 든다
        let hist = super::history(&conn, &ws, "2026-10-19", "2026-10-19", None, None).unwrap();
        assert_eq!(hist.days[0].scheduled, 1);
    }

    #[test]
    fn dday_reminder_fires_only_on_the_target_day() {
        let (conn, ws) = setup();
        let h = super::create(&conn, &ws, "시험", None, None, 127, None, Goal { remind_at: Some("09:00"), ..dday_goal("2099-03-10") }).unwrap();
        backdate(&conn);
        let fire = |after: &str, now: &str| super::reminders_between(&conn, &ws, after, now).unwrap();
        assert!(fire("2099-03-09T08:00", "2099-03-09T10:00").is_empty()); // 전날
        let on = fire("2099-03-10T08:00", "2099-03-10T10:00");
        assert_eq!(on.len(), 1);
        assert_eq!(on[0].habit_id, h.id);
        assert!(fire("2099-03-11T08:00", "2099-03-11T10:00").is_empty()); // 다음 날
    }

    /// docs/SYNC.md §10 — 쓰기는 updated_at 을 찍고, 지우는 쓰기(체크 해제·이력 비우기·습관 삭제)는 묘비를 남긴다.
    #[test]
    fn writes_stamp_updated_at_and_deletes_leave_tombstones() {
        let (conn, ws) = setup();
        let h = super::create(&conn, &ws, "달리기", None, None, 127, None, Goal { starts_on: Some("2026-01-01"), ..Goal::default() }).unwrap();
        let stamped = |sql: &str| -> bool { conn.query_row(sql, [&h.id], |r| r.get::<_, Option<String>>(0)).unwrap().is_some() };
        assert!(stamped("SELECT updated_at FROM habits WHERE id=?1"));
        check(&conn, &h.id, "2026-01-02", true).unwrap();
        check(&conn, &h.id, "2026-01-03", true).unwrap();
        assert!(stamped("SELECT updated_at FROM habit_checks WHERE habit_id=?1 LIMIT 1"));
        let tombs = |tbl: &str| -> Vec<String> {
            conn.prepare("SELECT id FROM deleted_rows WHERE tbl=?1 ORDER BY id").unwrap().query_map([tbl], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert!(tombs("habit_checks").is_empty());
        check(&conn, &h.id, "2026-01-02", false).unwrap(); // 해제
        assert_eq!(tombs("habit_checks"), vec![format!("{}:2026-01-02", h.id)]);
        check(&conn, &h.id, "2026-01-02", false).unwrap(); // 이미 없는 날은 묘비를 또 남기지 않는다
        assert_eq!(tombs("habit_checks").len(), 1);
        assert_eq!(clear_checks(&conn, &h.id).unwrap(), 1);
        assert_eq!(tombs("habit_checks").len(), 2);
        delete(&conn, &h.id).unwrap();
        assert_eq!(tombs("habits"), vec![h.id.clone()]);
        delete(&conn, &h.id).unwrap(); // 멱등 — 없는 습관은 묘비를 만들지 않는다
        assert_eq!(tombs("habits").len(), 1);
    }

    #[test]
    fn clear_checks_removes_only_that_habit() {
        let (conn, ws) = setup();
        let a = create(&conn, &ws, "a", None, None, 127, None).unwrap();
        let b = create(&conn, &ws, "b", None, None, 127, None).unwrap();
        for d in ["2026-01-02", "2026-01-03"] {
            conn.execute("INSERT INTO habit_checks(habit_id, day, done_at) VALUES (?1, ?2, 'x')", params![a.id, d]).unwrap();
        }
        conn.execute("INSERT INTO habit_checks(habit_id, day, done_at) VALUES (?1, '2026-01-02', 'x')", [&b.id]).unwrap();
        assert_eq!(clear_checks(&conn, &a.id).unwrap(), 2);
        assert_eq!((checks(&conn, &a.id), checks(&conn, &b.id)), (0, 1));
        assert!(get(&conn, &a.id).unwrap().is_some()); // 습관은 남는다
        assert_eq!(clear_checks(&conn, &a.id).unwrap(), 0);
        assert!(matches!(clear_checks(&conn, "nope"), Err(AppError::NotFound(_))));
    }

    #[test]
    fn create_validates_and_appends() {
        let (conn, ws) = setup();
        let a = create(&conn, &ws, "  물 마시기 ", Some("💧"), Some(200), 127, None).unwrap();
        let b = create(&conn, &ws, "독서", None, None, 0b0011111, None).unwrap();
        assert_eq!((a.title.as_str(), a.position, b.position), ("물 마시기", 0, 1));
        assert!(matches!(create(&conn, &ws, "  ", None, None, 127, None), Err(AppError::Validation(_))));
        assert!(matches!(create(&conn, &ws, "x", None, None, 0, None), Err(AppError::Validation(_))));
        assert!(matches!(create(&conn, &ws, "x", None, None, 128, None), Err(AppError::Validation(_))));
        assert!(matches!(create(&conn, "nope", "x", None, None, 127, None), Err(AppError::NotFound(_))));
    }

    #[test]
    fn check_is_idempotent_and_validates() {
        let (conn, ws) = setup();
        let h = create(&conn, &ws, "운동", None, None, 127, None).unwrap();
        check(&conn, &h.id, "2026-09-30", true).unwrap();
        let first: String = conn
            .query_row("SELECT done_at FROM habit_checks WHERE habit_id=?1", [&h.id], |r| r.get(0))
            .unwrap();
        check(&conn, &h.id, "2026-09-30", true).unwrap();
        assert_eq!(checks(&conn, &h.id), 1);
        let again: String = conn
            .query_row("SELECT done_at FROM habit_checks WHERE habit_id=?1", [&h.id], |r| r.get(0))
            .unwrap();
        assert_eq!(first, again);
        check(&conn, &h.id, "2026-09-30", false).unwrap();
        check(&conn, &h.id, "2026-09-30", false).unwrap();
        assert_eq!(checks(&conn, &h.id), 0);
        for bad in ["2026-9-30", "20260930", "2026-02-30", ""] {
            assert!(matches!(check(&conn, &h.id, bad, true), Err(AppError::Validation(_))), "{bad}");
        }
        assert!(matches!(check(&conn, "nope", "2026-09-30", true), Err(AppError::NotFound(_))));
    }

    #[test]
    fn week_aggregates_scheduled_days_only() {
        let (conn, ws) = setup();
        // 2026-09-30 = 수. 7일 창: 09-24(목) .. 09-30(수).
        let daily = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        let weekdays = create(&conn, &ws, "평일", None, None, 0b0011111, None).unwrap();
        let archived = create(&conn, &ws, "보관", None, None, 127, None).unwrap();
        update(&conn, &archived.id, None, None, None, None, Some(true), None).unwrap();
        backdate(&conn);

        check(&conn, &daily.id, "2026-09-30", true).unwrap();
        check(&conn, &daily.id, "2026-09-29", true).unwrap();
        check(&conn, &daily.id, "2026-09-23", true).unwrap(); // 창 밖
        check(&conn, &weekdays.id, "2026-09-26", true).unwrap(); // 토 — 쉬는 요일이라 집계 제외
        check(&conn, &weekdays.id, "2026-09-25", true).unwrap(); // 금

        let w = week(&conn, &ws, "2026-09-30", None).unwrap();
        assert_eq!((w.from.as_str(), w.to.as_str()), ("2026-09-24", "2026-09-30"));
        assert_eq!(w.rows.len(), 2); // 보관 제외
        let d = &w.rows[0];
        assert_eq!((d.scheduled_count, d.done_count), (7, 2));
        assert_eq!(d.days.len(), 7);
        assert_eq!(d.days[6].day, "2026-09-30");
        assert!(d.days[6].done && !d.days[0].done);
        let p = &w.rows[1];
        assert_eq!((p.scheduled_count, p.done_count), (5, 1)); // 목·금·월·화·수
        assert!(p.days[2].done && !p.days[2].scheduled); // 토: 행은 있으나 비집계
        assert_eq!((w.scheduled_count, w.done_count), (12, 3));
        assert_eq!(w.rate, Some(3.0 / 12.0));
        assert!(matches!(week(&conn, &ws, "bad", None), Err(AppError::Validation(_))));
    }

    #[test]
    fn week_start_window_excludes_future_days() {
        let (conn, ws) = setup();
        // 2026-09-30 = 수. 월요일 시작: 09-28(월)..10-04(일), 분모는 월·화·수 3일.
        let daily = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        backdate(&conn);
        check(&conn, &daily.id, "2026-09-28", true).unwrap();
        check(&conn, &daily.id, "2026-09-27", true).unwrap(); // 지난주 일요일 — 창 밖
        let m = week(&conn, &ws, "2026-09-30", Some("monday")).unwrap();
        assert_eq!((m.from.as_str(), m.to.as_str(), m.today.as_str()), ("2026-09-28", "2026-10-04", "2026-09-30"));
        assert_eq!((m.done_count, m.scheduled_count), (1, 3));
        assert_eq!(m.rows[0].days.len(), 7);
        assert!(!m.rows[0].days[3].scheduled); // 목(미래)
        // 일요일 시작: 09-27(일)..10-03(토), 분모 일·월·화·수 4일, 일요일 체크 포함.
        let s = week(&conn, &ws, "2026-09-30", Some("sunday")).unwrap();
        assert_eq!((s.from.as_str(), s.to.as_str()), ("2026-09-27", "2026-10-03"));
        assert_eq!((s.done_count, s.scheduled_count), (2, 4));
        // 기준일이 주의 첫날이면 그 하루만 분모.
        let first = week(&conn, &ws, "2026-09-28", Some("monday")).unwrap();
        assert_eq!((first.done_count, first.scheduled_count), (1, 1));
        // 일요일 기준 + 월요일 시작 = 지난 월요일이 창 시작(6일 전).
        assert_eq!(week(&conn, &ws, "2026-10-04", Some("monday")).unwrap().from, "2026-09-28");
        assert!(matches!(week(&conn, &ws, "2026-09-30", Some("x")), Err(AppError::Validation(_))));
        // 롤링은 today == to.
        let r = week(&conn, &ws, "2026-09-30", None).unwrap();
        assert_eq!((r.to.as_str(), r.today.as_str()), ("2026-09-30", "2026-09-30"));
    }

    #[test]
    fn week_rate_is_none_without_scheduled_days() {
        let (conn, ws) = setup();
        assert_eq!(week(&conn, &ws, "2026-09-30", None).unwrap().rate, None);
    }

    #[test]
    fn delete_cascades_checks_and_is_idempotent() {
        let (conn, ws) = setup();
        let h = create(&conn, &ws, "운동", None, None, 127, None).unwrap();
        check(&conn, &h.id, "2026-09-30", true).unwrap();
        assert!(delete(&conn, &h.id).unwrap());
        assert_eq!(checks(&conn, &h.id), 0);
        assert!(delete(&conn, &h.id).unwrap());
    }

    #[test]
    fn update_partial_archive_and_restore() {
        let (conn, ws) = setup();
        let h = create(&conn, &ws, "운동", Some("x"), Some(10), 127, None).unwrap();
        let u = update(&conn, &h.id, Some("헬스"), Some("y"), None, None, None, None).unwrap();
        assert_eq!((u.title.as_str(), u.icon.as_deref(), u.hue, u.weekday_mask), ("헬스", Some("y"), None, 127));
        assert!(matches!(update(&conn, &h.id, Some(" "), None, None, None, None, None), Err(AppError::Validation(_))));
        assert!(matches!(update(&conn, &h.id, None, None, None, Some(0), None, None), Err(AppError::Validation(_))));
        assert!(matches!(update(&conn, "nope", None, None, None, None, None, None), Err(AppError::NotFound(_))));
        update(&conn, &h.id, None, None, None, None, Some(true), None).unwrap();
        assert!(list(&conn, &ws).unwrap().is_empty());
        update(&conn, &h.id, None, None, None, None, Some(false), None).unwrap();
        assert_eq!(list(&conn, &ws).unwrap().len(), 1);
    }

    #[test]
    fn reorder_sets_positions_and_pushes_unlisted_back() {
        let (conn, ws) = setup();
        create(&conn, &ws, "A", None, None, 127, None).unwrap();
        let b = create(&conn, &ws, "B", None, None, 127, None).unwrap();
        let c = create(&conn, &ws, "C", None, None, 127, None).unwrap();
        reorder(&conn, &ws, &[c.id.clone(), "foreign".into(), b.id.clone(), c.id.clone()]).unwrap();
        let titles: Vec<_> = list(&conn, &ws).unwrap().into_iter().map(|h| h.title).collect();
        assert_eq!(titles, ["C", "B", "A"]);
    }
    #[test]
    fn time_of_day_default_validate_and_keep() {
        let (conn, ws) = setup();
        let h = create(&conn, &ws, "x", None, None, 127, None).unwrap();
        assert_eq!(h.time_of_day, "any");
        let m = create(&conn, &ws, "y", None, None, 127, Some("morning")).unwrap();
        assert_eq!(m.time_of_day, "morning");
        assert!(matches!(create(&conn, &ws, "z", None, None, 127, Some("noon")), Err(AppError::Validation(_))));
        let u = update(&conn, &m.id, None, None, None, None, None, Some("evening")).unwrap();
        assert_eq!(u.time_of_day, "evening");
        let k = update(&conn, &m.id, Some("y2"), None, None, None, None, None).unwrap(); // 생략 = 유지
        assert_eq!(k.time_of_day, "evening");
        assert!(matches!(update(&conn, &m.id, None, None, None, None, None, Some("x")), Err(AppError::Validation(_))));
    }

    fn streak_of(conn: &Connection, ws: &str, day: &str, mode: Option<&str>) -> i64 {
        week(conn, ws, day, mode).unwrap().rows[0].streak
    }

    #[test]
    fn streak_counts_back_and_skips_unchecked_today() {
        let (conn, ws) = setup();
        let h = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        // 09-30 수. 09-26..09-29 체크(4일), 오늘 미체크 → 어제부터 4.
        for d in ["2026-09-26", "2026-09-27", "2026-09-28", "2026-09-29"] {
            check(&conn, &h.id, d, true).unwrap();
        }
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 4);
        check(&conn, &h.id, "2026-09-30", true).unwrap();
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 5);
        // week_start 모드도 같다(09-26·27 은 월요일 시작 창 밖 — 서버가 창 밖까지 센다).
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", Some("monday")), 5);
        // 끊김: 09-27 해제 → 09-28..30 = 3.
        check(&conn, &h.id, "2026-09-27", false).unwrap();
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 3);
        // 어제도 오늘도 미체크면 0.
        check(&conn, &h.id, "2026-09-30", false).unwrap();
        check(&conn, &h.id, "2026-09-29", false).unwrap();
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 0);
    }

    #[test]
    fn streak_skips_rest_days() {
        let (conn, ws) = setup();
        // 평일만. 09-30 수 기준: 수·화·월 체크, 토·일 쉼, 금·목 체크 → 5.
        let h = create(&conn, &ws, "평일", None, None, 0b0011111, None).unwrap();
        for d in ["2026-09-30", "2026-09-29", "2026-09-28", "2026-09-25", "2026-09-24"] {
            check(&conn, &h.id, d, true).unwrap();
        }
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 5);
        // 쉬는 날에 남은 체크는 세지 않는다.
        check(&conn, &h.id, "2026-09-26", true).unwrap();
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 5);
        // 오늘(수) 체크 해제 → 어제(화)부터 월까지 + 금·목 = 4.
        check(&conn, &h.id, "2026-09-30", false).unwrap();
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 4);
    }

    #[test]
    fn streak_is_capped_at_365() {
        let (conn, ws) = setup();
        let h = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        let base = NaiveDate::from_ymd_opt(2026, 9, 30).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..400 {
            let d = (base - Duration::days(i)).format("%Y-%m-%d").to_string();
            tx.execute("INSERT INTO habit_checks(habit_id, day, done_at) VALUES (?1, ?2, 'x')", params![h.id, d]).unwrap();
        }
        tx.commit().unwrap();
        assert_eq!(streak_of(&conn, &ws, "2026-09-30", None), 365);
    }

    #[test]
    fn history_counts_scheduled_from_creation_day_only() {
        let (conn, ws) = setup();
        // 2026-09-28 = 월 .. 2026-10-04 = 일.
        let daily = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        let weekdays = create(&conn, &ws, "평일", None, None, 0b0011111, None).unwrap();
        let archived = create(&conn, &ws, "보관", None, None, 127, None).unwrap();
        // 생성 시각을 고정 — 매일은 09-30 정오(UTC), 평일은 그 전부터.
        conn.execute("UPDATE habits SET created_at='2026-09-30T12:00:00.000Z' WHERE id=?1", [&daily.id]).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-01-01T00:00:00.000Z' WHERE id IN (?1, ?2)", params![weekdays.id, archived.id]).unwrap();
        update(&conn, &archived.id, None, None, None, None, Some(true), None).unwrap();
        check(&conn, &archived.id, "2026-10-01", true).unwrap(); // 보관 — 집계 제외
        // 생성 전 체크(옛 데이터) — 이제 check() 가 거절하므로 행을 직접 넣는다. 집계는 세지 않는다.
        assert!(matches!(check(&conn, &daily.id, "2026-09-29", true), Err(AppError::Validation(_))));
        conn.execute("INSERT INTO habit_checks(habit_id, day, done_at) VALUES (?1, '2026-09-29', 'x')", [&daily.id]).unwrap();
        check(&conn, &daily.id, "2026-10-01", true).unwrap();
        check(&conn, &weekdays.id, "2026-10-01", true).unwrap();
        check(&conn, &weekdays.id, "2026-10-03", true).unwrap(); // 토 — 쉬는 요일

        let h = history_in(&conn, &ws, "2026-09-28", "2026-10-04", None, None, &chrono::Utc).unwrap();
        assert_eq!((h.from.as_str(), h.to.as_str(), h.days.len()), ("2026-09-28", "2026-10-04", 7));
        let got: Vec<(&str, i64, i64)> = h.days.iter().map(|d| (d.day.as_str(), d.scheduled, d.done)).collect();
        assert_eq!(
            got,
            [
                ("2026-09-28", 1, 0), // 월: 평일만(매일은 아직 없음)
                ("2026-09-29", 1, 0), // 화: 매일의 생성 전 체크는 무시
                ("2026-09-30", 2, 0), // 수: 생성일 당일부터 센다
                ("2026-10-01", 2, 2),
                ("2026-10-02", 2, 0),
                ("2026-10-03", 1, 0), // 토: 매일만, 평일의 체크는 비집계
                ("2026-10-04", 1, 0),
            ]
        );
        // 한 날짜 범위.
        let one = history_in(&conn, &ws, "2026-10-01", "2026-10-01", None, None, &chrono::Utc).unwrap();
        assert_eq!(one.days.len(), 1);
        // habit_id 를 주면 그 습관 하나만(0|1) — 펼친 카드의 격자.
        let only = history_in(&conn, &ws, "2026-09-28", "2026-10-04", Some(&daily.id), None, &chrono::Utc).unwrap();
        let got: Vec<(i64, i64)> = only.days.iter().map(|d| (d.scheduled, d.done)).collect();
        assert_eq!(got, [(0, 0), (0, 0), (1, 0), (1, 1), (1, 0), (1, 0), (1, 0)]);
    }

    #[test]
    fn week_lifetime_counts_from_creation_and_skips_unchecked_today() {
        let (conn, ws) = setup();
        let daily = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        let weekdays = create(&conn, &ws, "평일", None, None, 0b0011111, None).unwrap();
        let fresh = create(&conn, &ws, "새것", None, None, 127, None).unwrap();
        // 매일 = 09-28(월) 생성, 평일 = 09-26(토) 생성, 새것 = 10-01 생성.
        conn.execute("UPDATE habits SET created_at='2026-09-28T00:00:00.000Z' WHERE id=?1", [&daily.id]).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-26T00:00:00.000Z' WHERE id=?1", [&weekdays.id]).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-10-01T09:00:00.000Z' WHERE id=?1", [&fresh.id]).unwrap();
        check(&conn, &daily.id, "2026-09-28", true).unwrap();
        check(&conn, &daily.id, "2026-09-30", true).unwrap();

        // 기준일 10-01(목) 미체크 — 분모는 28·29·30 세 날, 오늘은 빠진다.
        let w = week_in(&conn, &ws, "2026-10-01", None, None, &chrono::Utc).unwrap();
        let d = &w.rows[0];
        assert_eq!((d.lifetime_done, d.lifetime_due, d.lifetime_rate), (2, 3, Some(2.0 / 3.0)));
        // 롤링 창 09-25..10-01 — 생성 전(25·26·27)은 scheduled=false.
        let sched: Vec<bool> = d.days.iter().map(|x| x.scheduled).collect();
        assert_eq!(sched, [false, false, false, true, true, true, true]);
        assert_eq!((d.scheduled_count, d.done_count), (4, 2));
        // 오늘 생성·미체크 = 분모 0 → None.
        assert_eq!((w.rows[2].lifetime_due, w.rows[2].lifetime_rate), (0, None));

        // 오늘을 체크하면 분자·분모가 함께 +1.
        check(&conn, &daily.id, "2026-10-01", true).unwrap();
        let w = week_in(&conn, &ws, "2026-10-01", None, None, &chrono::Utc).unwrap();
        assert_eq!((w.rows[0].lifetime_done, w.rows[0].lifetime_due), (3, 4));

        // 평일 습관, 기준일 10-04(일): 월~금 다섯 날이 분모, 일요일(쉬는 날) 체크는 세지 않는다.
        check(&conn, &weekdays.id, "2026-09-27", true).unwrap();
        check(&conn, &weekdays.id, "2026-10-01", true).unwrap();
        let w = week_in(&conn, &ws, "2026-10-04", None, None, &chrono::Utc).unwrap();
        assert_eq!((w.rows[1].lifetime_done, w.rows[1].lifetime_due), (1, 5));
    }

    #[test]
    fn history_validates_range() {
        let (conn, ws) = setup();
        for (f, t) in [("bad", "2026-10-01"), ("2026-10-01", "2026-9-30"), ("2026-10-02", "2026-10-01")] {
            assert!(matches!(history(&conn, &ws, f, t, None, None), Err(AppError::Validation(_))), "{f}..{t}");
        }
        // 400일 = 통과, 401일 = 거절.
        assert_eq!(history(&conn, &ws, "2026-01-01", "2027-02-04", None, None).unwrap().days.len(), 400);
        assert!(matches!(history(&conn, &ws, "2026-01-01", "2027-02-05", None, None), Err(AppError::Validation(_))));
    }

    #[test]
    fn goal_validates_target_against_mask_and_deadline_format() {
        let (conn, ws) = setup();
        let mwf = 0b0010101; // 월·수·금
        assert!(matches!(super::create(&conn, &ws, "x", None, None, mwf, None, goal(Some(4), None)), Err(AppError::Validation(_))));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, mwf, None, goal(Some(0), None)), Err(AppError::Validation(_))));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, goal(None, Some("2026-13-01"))), Err(AppError::Validation(_))));
        let h = super::create(&conn, &ws, "x", None, None, mwf, None, goal(Some(3), Some("2026-11-30"))).unwrap();
        assert_eq!((h.target_per_week, h.ends_on.as_deref()), (Some(3), Some("2026-11-30")));
        // 마스크를 줄이면 기존 목표가 넘친다 → 거절. 목표·기한은 통째 교체(Goal 기본값 = 지움).
        assert!(matches!(
            super::update(&conn, &h.id, None, None, None, Some(0b0000011), None, None, goal(Some(3), None)),
            Err(AppError::Validation(_))
        ));
        let u = super::update(&conn, &h.id, None, None, None, None, None, None, Goal::default()).unwrap();
        assert_eq!((u.target_per_week, u.ends_on), (None, None));
    }

    #[test]
    fn goal_week_counts_weeks_due_today_and_week_streak() {
        let (conn, ws) = setup();
        // 주 3회(아무 요일), 09-14(월) 생성. 기준일 10-01(목), 목표 주 = 월요일 시작.
        let h = super::create(&conn, &ws, "운동", None, None, 127, None, goal(Some(3), None)).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-14T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        for d in ["2026-09-15", "2026-09-17"] {
            check(&conn, &h.id, d, true).unwrap(); // 첫 주 2회 — 온전한 주, 못 채움
        }
        for d in ["2026-09-21", "2026-09-23", "2026-09-25"] {
            check(&conn, &h.id, d, true).unwrap(); // 둘째 주 3회
        }
        for d in ["2026-09-28", "2026-09-29"] {
            check(&conn, &h.id, d, true).unwrap(); // 이번 주 오늘 전 2회
        }
        let at = |c: &Connection| week_in(c, &ws, "2026-10-01", None, None, &chrono::Utc).unwrap().rows.remove(0);
        let r = at(&conn);
        assert_eq!((r.goal_done, r.due_today), (2, true));
        // 평생: 첫 주 2/3 + 둘째 주 3/3 + 이번 주(부분 — 한 만큼만) 2/2 = 7/8. 연속: 이번 주는 아직이라 끊지 않고 둘째 주 1.
        assert_eq!((r.lifetime_done, r.lifetime_due, r.streak), (7, 8, 1));
        // 오늘 체크해도 due_today 는 그대로(오늘 전 체크 기준), 목표를 채우면 이번 주도 연속에 든다.
        check(&conn, &h.id, "2026-10-01", true).unwrap();
        let r = at(&conn);
        assert_eq!((r.goal_done, r.due_today, r.lifetime_done, r.lifetime_due, r.streak), (3, true, 8, 9, 2));
        // 이미 채운 주의 다음 날 — 갚을 것 없음(체크는 여전히 가능 = scheduled).
        let r = week_in(&conn, &ws, "2026-10-02", None, None, &chrono::Utc).unwrap().rows.remove(0);
        assert_eq!((r.due_today, r.days[6].scheduled), (false, true));
        // 추가 체크는 min(체크, N) 이라 비율을 넘기지 않는다.
        check(&conn, &h.id, "2026-10-02", true).unwrap();
        let r = week_in(&conn, &ws, "2026-10-02", None, None, &chrono::Utc).unwrap().rows.remove(0);
        assert_eq!((r.goal_done, r.lifetime_done, r.lifetime_due), (4, 8, 9));
        // 일요일 시작이면 09-27(일)~ 이 이번 주 — 같은 기준일에 이번 주 체크 수가 달라진다.
        check(&conn, &h.id, "2026-09-27", true).unwrap();
        let sun = week_in(&conn, &ws, "2026-10-01", None, Some("sunday"), &chrono::Utc).unwrap().rows.remove(0);
        assert_eq!(sun.goal_done, 4); // 27·28·29·10-01
        assert!(matches!(week_in(&conn, &ws, "2026-10-01", None, Some("x"), &chrono::Utc), Err(AppError::Validation(_))));
    }

    #[test]
    fn deadline_ends_the_habit_and_caps_counts() {
        let (conn, ws) = setup();
        let h = super::create(&conn, &ws, "30일", None, None, 127, None, goal(None, Some("2026-09-30"))).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-28T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        check(&conn, &h.id, "2026-09-28", true).unwrap();
        check(&conn, &h.id, "2026-09-29", true).unwrap();
        // 기한 당일 — 아직 보이고, 미체크 오늘은 분모 밖.
        let r = week_in(&conn, &ws, "2026-09-30", None, None, &chrono::Utc).unwrap().rows.remove(0);
        assert_eq!((r.lifetime_done, r.lifetime_due, r.due_today), (2, 2, true));
        // 기한 다음 날 — 종료라 rows 에서 빠진다.
        assert!(week_in(&conn, &ws, "2026-10-01", None, None, &chrono::Utc).unwrap().rows.is_empty());
        // 히스토리도 기한 뒤 날은 세지 않는다.
        let one = history_in(&conn, &ws, "2026-09-28", "2026-10-02", Some(&h.id), None, &chrono::Utc).unwrap();
        let got: Vec<i64> = one.days.iter().map(|d| d.scheduled).collect();
        assert_eq!(got, [1, 1, 1, 0, 0]);
    }

    #[test]
    fn history_aggregate_counts_goal_habits_only_on_checked_days() {
        let (conn, ws) = setup();
        let fixed = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        let free = super::create(&conn, &ws, "주3", None, None, 127, None, goal(Some(3), None)).unwrap();
        backdate(&conn);
        check(&conn, &free.id, "2026-10-01", true).unwrap();
        let h = history_in(&conn, &ws, "2026-10-01", "2026-10-02", None, None, &chrono::Utc).unwrap();
        let got: Vec<(i64, i64)> = h.days.iter().map(|d| (d.scheduled, d.done)).collect();
        assert_eq!(got, [(2, 1), (1, 0)]); // 주3 은 체크한 10-01 에만 든다
        // 한 습관 모드에선 체크할 수 있는 날이 전부 scheduled.
        let one = history_in(&conn, &ws, "2026-10-01", "2026-10-02", Some(&free.id), None, &chrono::Utc).unwrap();
        assert_eq!(one.days.iter().map(|d| d.scheduled).collect::<Vec<_>>(), [1, 1]);
        let _ = fixed;
    }

    /// goal_history 를 한 습관·기준일로 부른다(오늘을 주입 — history_in 은 실제 오늘을 쓴다).
    fn gh(conn: &Connection, h: &Habit, sunday: bool, base: &str) -> (Vec<HabitPeriod>, i64) {
        let (n, period) = goal_of(h, sunday).unwrap();
        goal_history(conn, h, n, period, start_local(h, &chrono::Utc), ends_local(h), parse_day(base).unwrap()).unwrap()
    }
    fn span(p: &HabitPeriod) -> (&str, &str, i64, bool, bool) {
        (p.from.as_str(), p.to.as_str(), p.done, p.met, p.current)
    }

    #[test]
    fn goal_history_week_periods_boundaries_met_and_streak() {
        let (conn, ws) = setup();
        // 주 2회, 09-14(월) 생성. 09-15·17(첫 주 2 — 채움), 09-21(둘째 주 1 — 못 채움), 09-28·29(셋째 주 2 — 채움), 10-05(이번 주 1).
        let h = super::create(&conn, &ws, "운동", None, None, 127, None, goal(Some(2), None)).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-14T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        for d in ["2026-09-15", "2026-09-17", "2026-09-21", "2026-09-28", "2026-09-29", "2026-10-05"] {
            check(&conn, &h.id, d, true).unwrap();
        }
        let h = super::list(&conn, &ws).unwrap().into_iter().find(|x| x.id == h.id).unwrap();
        // 기준일 10-07(수), 월요일 시작: 09-14·21·28·10-05 주 4개(생성 주부터). 이번 주 1/2 — 진행 중, 연속을 끊지 않는다 → 셋째 주만 1.
        let (ps, streak) = gh(&conn, &h, false, "2026-10-07");
        assert_eq!(ps.len(), 4);
        assert_eq!(span(&ps[0]), ("2026-09-14", "2026-09-20", 2, true, false));
        assert_eq!(span(&ps[1]), ("2026-09-21", "2026-09-27", 1, false, false));
        assert_eq!(span(&ps[2]), ("2026-09-28", "2026-10-04", 2, true, false));
        assert_eq!(span(&ps[3]), ("2026-10-05", "2026-10-11", 1, false, true));
        assert_eq!(streak, 1); // 이번 주 못 채웠어도 끊지 않고, 둘째 주가 끊는다
        // 이번 주를 채우면 연속에 든다(2).
        check(&conn, &h.id, "2026-10-06", true).unwrap();
        let (ps, streak) = gh(&conn, &h, false, "2026-10-07");
        assert_eq!((ps[3].done, ps[3].met, streak), (2, true, 2));
        // 일요일 시작이면 경계가 하루 앞 — 09-13(일)~09-19 가 첫 주(생성 기준 09-14 로 잘림), 마지막은 10-04(일)~10-10.
        let (ps, _) = gh(&conn, &h, true, "2026-10-07");
        assert_eq!((ps[0].from.as_str(), ps[0].to.as_str()), ("2026-09-14", "2026-09-19")); // 생성일 이전 날은 걸치지 않는다
        assert_eq!((ps.last().unwrap().from.as_str(), ps.last().unwrap().to.as_str()), ("2026-10-04", "2026-10-10"));
        // 최근 8기간까지만, 오래된 것 먼저.
        let (ps, _) = gh(&conn, &h, false, "2027-03-01");
        assert_eq!(ps.len(), 8);
        assert!(ps[0].from < ps[7].from && ps[7].current);
    }

    #[test]
    fn goal_history_month_periods_and_deadline() {
        let (conn, ws) = setup();
        let mg = |n, ends| Goal { target_per_week: None, target_per_month: Some(n), ends_on: ends, remind_at: None, kind: None, ..Goal::default() };
        // 월 2회, 08-10 생성 — 8월(부분)·9월·10월(이번 달). 8월 2, 9월 1, 10월 2.
        let h = super::create(&conn, &ws, "대청소", None, None, 127, None, mg(2, None)).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-08-10T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        for d in ["2026-08-11", "2026-08-20", "2026-09-05", "2026-10-03", "2026-10-14"] {
            check(&conn, &h.id, d, true).unwrap();
        }
        let h = super::list(&conn, &ws).unwrap().into_iter().find(|x| x.id == h.id).unwrap();
        let (ps, streak) = gh(&conn, &h, false, "2026-10-15");
        assert_eq!(ps.iter().map(span).collect::<Vec<_>>(), [
            ("2026-08-10", "2026-08-31", 2, true, false), // 생성일로 시작이 잘린다
            ("2026-09-01", "2026-09-30", 1, false, false),
            ("2026-10-01", "2026-10-31", 2, true, true), // 진행 중 — 달 전체가 to
        ]);
        assert_eq!(streak, 1); // 10월만(9월이 끊는다)
        // 기한이 있으면 to 가 기한으로 잘리고, 기한 뒤 기간은 없다.
        let e = super::create(&conn, &ws, "기한", None, None, 127, None, mg(1, Some("2026-09-20"))).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-01T00:00:00.000Z' WHERE id=?1", [&e.id]).unwrap();
        check(&conn, &e.id, "2026-09-05", true).unwrap();
        let e = super::list(&conn, &ws).unwrap().into_iter().find(|x| x.id == e.id).unwrap();
        let (ps, streak) = gh(&conn, &e, false, "2026-10-15");
        assert_eq!(ps.iter().map(span).collect::<Vec<_>>(), [("2026-09-01", "2026-09-20", 1, true, false)]);
        assert_eq!(streak, 1);
    }

    #[test]
    fn history_periods_only_for_goal_habit_with_week_start() {
        let (conn, ws) = setup();
        let daily = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        let g = super::create(&conn, &ws, "주3", None, None, 127, None, goal(Some(3), None)).unwrap();
        backdate(&conn);
        // week_start 없음 / 목표 없는 습관 / 합산 — 빈 값.
        let none = history_in(&conn, &ws, "2026-10-01", "2026-10-02", Some(&g.id), None, &chrono::Utc).unwrap();
        assert!(none.periods.is_empty() && none.streak == 0);
        let plain = history_in(&conn, &ws, "2026-10-01", "2026-10-02", Some(&daily.id), Some("monday"), &chrono::Utc).unwrap();
        assert!(plain.periods.is_empty());
        let agg = history_in(&conn, &ws, "2026-10-01", "2026-10-02", None, Some("monday"), &chrono::Utc).unwrap();
        assert!(agg.periods.is_empty());
        // 목표형 + week_start = 채워진다(마지막 기간이 진행 중).
        let some = history_in(&conn, &ws, "2026-10-01", "2026-10-02", Some(&g.id), Some("sunday"), &chrono::Utc).unwrap();
        assert!(some.periods.last().is_some_and(|p| p.current && p.n == 3));
        assert!(matches!(history_in(&conn, &ws, "2026-10-01", "2026-10-02", Some(&g.id), Some("x"), &chrono::Utc), Err(AppError::Validation(_))));
    }

    // ── 기간 상한형(주/월 N회 이하) ─────────────────────────────────────────────

    fn cap_goal<'a>(n: i64, period: &'a str) -> Goal<'a> {
        Goal { count_target: Some(n), count_dir: Some("max"), count_period: Some(period), ..Goal::default() }
    }
    /// 기간 상한형 습관 하나(09-14 월요일 생성) + 날짜별 발생 횟수.
    fn cap_habit(conn: &Connection, ws: &str, n: i64, period: &str, counts: &[(&str, i64)]) -> Habit {
        let h = super::create(conn, ws, "담배", None, None, 127, None, cap_goal(n, period)).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-14T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        for (d, c) in counts {
            set_count_in(conn, &h.id, d, *c, &chrono::Utc).unwrap();
        }
        super::list(conn, ws).unwrap().into_iter().find(|x| x.id == h.id).unwrap()
    }
    fn gm(conn: &Connection, h: &Habit, sunday: bool, base: &str) -> (Vec<HabitPeriod>, i64) {
        let (n, period) = period_max_of(h, sunday).unwrap();
        goal_history_max(conn, h, n, period, start_local(h, &chrono::Utc), ends_local(h), parse_day(base).unwrap()).unwrap()
    }

    #[test]
    fn period_max_week_boundaries_limit_exceed_zero_and_streak() {
        let (conn, ws) = setup();
        // 주 3회 이하. 09-14 주 합계 3(= 한도, 지킴) · 09-21 주 0(0 도 지킴) · 09-28 주 4(초과 = 못 지킴) · 10-05 주(진행 중) 2.
        let h = cap_habit(&conn, &ws, 3, "week", &[("2026-09-15", 2), ("2026-09-17", 1), ("2026-09-29", 4), ("2026-10-06", 2)]);
        let (ps, streak) = gm(&conn, &h, false, "2026-10-07");
        assert_eq!(ps.iter().map(|p| (p.from.as_str(), p.to.as_str(), p.done, p.met, p.current)).collect::<Vec<_>>(), [
            ("2026-09-14", "2026-09-20", 3, true, false),
            ("2026-09-21", "2026-09-27", 0, true, false),
            ("2026-09-28", "2026-10-04", 4, false, false),
            ("2026-10-05", "2026-10-11", 2, true, true),
        ]);
        assert_eq!(streak, 1); // 진행 중(한도 안)만 — 09-28 주가 끊는다
        // 진행 중 기간이 초과하는 순간 연속은 0 (기간 끝을 기다리지 않는다).
        set_count_in(&conn, &h.id, "2026-10-06", 4, &chrono::Utc).unwrap();
        let (ps, streak) = gm(&conn, &h, false, "2026-10-07");
        assert_eq!((ps[3].done, ps[3].met, streak), (4, false, 0));
        // 한도 정확히 N 은 지킴 — 줄여서 3 으로.
        set_count_in(&conn, &h.id, "2026-10-06", 3, &chrono::Utc).unwrap();
        let (ps, _) = gm(&conn, &h, false, "2026-10-07");
        assert!(ps[3].met);
        // 일요일 시작이면 경계가 하루 앞(09-13 일 ~ 09-19)이라 같은 발생이 다른 기간으로 간다 — 첫 기간은 생성일(09-14)로 잘린다.
        let (ps, _) = gm(&conn, &h, true, "2026-10-07");
        assert_eq!((ps[0].from.as_str(), ps[0].to.as_str()), ("2026-09-14", "2026-09-19"));
        assert_eq!(ps.last().map(|p| (p.from.as_str(), p.to.as_str())), Some(("2026-10-04", "2026-10-10")));
        // 최근 8기간까지만.
        let (ps, _) = gm(&conn, &h, false, "2027-03-01");
        assert_eq!(ps.len(), 8);
    }

    #[test]
    fn period_max_month_boundary_and_week_row_semantics() {
        let (conn, ws) = setup();
        // 월 4회 이하, 09-14 생성. 9월 3(지킴) · 10월 5(초과).
        let h = cap_habit(&conn, &ws, 4, "month", &[("2026-09-20", 3), ("2026-10-02", 2), ("2026-10-06", 3)]);
        let (ps, streak) = gm(&conn, &h, false, "2026-10-07");
        assert_eq!(ps.iter().map(|p| (p.from.as_str(), p.to.as_str(), p.done, p.met, p.current)).collect::<Vec<_>>(), [
            ("2026-09-14", "2026-09-30", 3, true, false),
            ("2026-10-01", "2026-10-31", 5, false, true),
        ]);
        assert_eq!(streak, 0);
        // habit_week: 기간 상한형은 오늘 할 일이 아니다 — due_today false, n/m·달성률 집계에 안 들어가고, goal_done = 이번 기간 합계, goal_days 칸마다 발생 횟수.
        let w = week_in(&conn, &ws, "2026-10-07", None, None, &chrono::Utc).unwrap();
        let r = w.rows.iter().find(|r| r.habit.id == h.id).unwrap();
        assert_eq!((r.due_today, r.goal_done, r.done_count, r.scheduled_count, r.streak), (false, 5, 0, 0, 0));
        assert_eq!(r.goal_days.len(), 31);
        assert_eq!((r.goal_days[1].count, r.goal_days[5].count, r.goal_days[0].count), (2, 3, 0));
        assert_eq!((w.done_count, w.scheduled_count), (0, 0));
        // 평생: 끝난 기간만(9월 하나, 지킴) → 1/1. 진행 중인 10월은 분모에 없다.
        assert_eq!((r.lifetime_done, r.lifetime_due), (1, 1));
        // 7일 창의 day.done = 그날 발생 여부, count = 발생 횟수.
        let d = r.days.iter().find(|d| d.day == "2026-10-06").unwrap();
        assert_eq!((d.count, d.done), (3, true));
    }

    #[test]
    fn period_max_validation_aggregate_exclusion_check_and_today_text() {
        let (conn, ws) = setup();
        // 검증: count_period 는 count_target + count_dir=max 와 함께만.
        for bad in [
            Goal { count_target: Some(3), count_dir: Some("min"), count_period: Some("week"), ..Goal::default() },
            Goal { count_period: Some("week"), ..Goal::default() },
            Goal { count_target: Some(3), count_dir: Some("max"), count_period: Some("year"), ..Goal::default() },
            Goal { count_target: Some(3), count_dir: Some("max"), count_period: Some("week"), target_per_week: Some(2), ..Goal::default() },
        ] {
            assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, bad), Err(AppError::Validation(_))));
        }
        let h = cap_habit(&conn, &ws, 5, "week", &[("2026-10-01", 1), ("2026-10-06", 1)]);
        let plain = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        // 합산(달성 농도)의 분모에서 제외 — 매일 습관만 센다.
        let agg = history_in(&conn, &ws, "2026-10-01", "2026-10-01", None, None, &chrono::Utc).unwrap();
        assert_eq!((agg.days[0].scheduled, agg.days[0].done), (1, 0));
        // 한 습관 조회에선 그날 발생 여부가 done.
        let one = history_in(&conn, &ws, "2026-10-01", "2026-10-02", Some(&h.id), None, &chrono::Utc).unwrap();
        assert_eq!(one.days.iter().map(|d| (d.done, d.count)).collect::<Vec<_>>(), [(1, 1), (0, 0)]);
        // 챗 쓰기 제안(check_target): 횟수형처럼 명시 count 가 필요하다.
        assert!(matches!(check_target(&conn, &ws, &h.id, "2026-10-01", true, None), Err(AppError::Validation(_))));
        assert!(check_target(&conn, &ws, &h.id, "2026-10-01", true, Some(2)).is_ok());
        // 오늘의 습관 요약 글자.
        let t = today(&conn, &ws, "2026-10-07", None).unwrap();
        let it = t.iter().find(|i| i.habit_id == h.id).unwrap();
        assert_eq!((it.goal.as_deref(), it.goal_done, it.due_today), (Some("주 5회 이하"), 1, false));
        let _ = plain;
    }

    #[test]
    fn dday_reminder_days_before() {
        let (conn, ws) = setup();
        let h = super::create(&conn, &ws, "시험", None, None, 127, None, Goal { remind_at: Some("09:00"), remind_days_before: Some("0,2,2"), ..dday_goal("2099-03-10") }).unwrap();
        assert_eq!(h.remind_days_before.as_deref(), Some("2,0")); // 정규화(큰 수 먼저·중복 제거)
        let fires = |a: &str, b: &str| reminders_between(&conn, &ws, a, b).unwrap().len();
        assert_eq!(fires("2099-03-07T08:59", "2099-03-08T09:00"), 1); // 2일 전
        assert_eq!(fires("2099-03-08T09:00", "2099-03-09T09:00"), 0); // 전날은 고르지 않았다
        assert_eq!(fires("2099-03-09T09:00", "2099-03-10T09:00"), 1); // 당일
        // 목록이 없으면(기존 동작) 당일만.
        let legacy = super::create(&conn, &ws, "옛", None, None, 127, None, Goal { remind_at: Some("09:00"), ..dday_goal("2099-03-20") }).unwrap();
        assert!(legacy.remind_days_before.is_none());
        let n = |a: &str, b: &str| reminders_between(&conn, &ws, a, b).unwrap().iter().filter(|r| r.habit_id == legacy.id).count();
        assert_eq!((n("2099-03-17T08:59", "2099-03-18T09:00"), n("2099-03-19T09:00", "2099-03-20T09:00")), (0, 1));
        // 검증: D-day 에서만, 정수 0..=30.
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { remind_days_before: Some("1"), ..Goal::default() }), Err(AppError::Validation(_))));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { remind_days_before: Some("1,40"), ..dday_goal("2099-03-10") }), Err(AppError::Validation(_))));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { remind_days_before: Some("a"), ..dday_goal("2099-03-10") }), Err(AppError::Validation(_))));
    }

    #[test]
    fn starts_on_is_the_one_effective_start_for_guards_week_history_and_lifetime() {
        let (conn, ws) = setup();
        let h = super::create(&conn, &ws, "운동", None, None, 127, None, Goal { starts_on: Some("2026-10-05"), ..Goal::default() }).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-01T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        assert_eq!(h.starts_on.as_deref(), Some("2026-10-05"));
        // 체크 가드 — 시작일 이전은 거절, 시작일부터 허용.
        assert!(matches!(check(&conn, &h.id, "2026-10-04", true), Err(AppError::Validation(_))));
        check(&conn, &h.id, "2026-10-05", true).unwrap();
        // history(한 습관) — 시작 전 날은 scheduled 0.
        let one = history_in(&conn, &ws, "2026-10-03", "2026-10-06", Some(&h.id), None, &chrono::Utc).unwrap();
        assert_eq!(one.days.iter().map(|d| (d.scheduled, d.done)).collect::<Vec<_>>(), [(0, 0), (0, 0), (1, 1), (1, 0)]);
        // week — 시작 전 칸은 scheduled=false, 평생은 시작일부터(10-05~10-07 = 3일 중 오늘 미체크 제외 → 1/2).
        let w = week_in(&conn, &ws, "2026-10-07", None, None, &chrono::Utc).unwrap();
        let r = w.rows.iter().find(|r| r.habit.id == h.id).unwrap();
        assert!(!r.days.iter().find(|d| d.day == "2026-10-04").unwrap().scheduled);
        assert!(r.days.iter().find(|d| d.day == "2026-10-05").unwrap().scheduled);
        assert_eq!((r.lifetime_done, r.lifetime_due), (1, 2));
        // 시작일이 없으면 만든 날(기존 동작).
        let plain = super::create(&conn, &ws, "옛", None, None, 127, None, Goal::default()).unwrap();
        assert!(plain.starts_on.is_none());
        conn.execute("UPDATE habits SET created_at='2026-09-01T00:00:00.000Z' WHERE id=?1", [&plain.id]).unwrap();
        check(&conn, &plain.id, "2026-09-02", true).unwrap();
        // 검증 — 시작 > 종료·형식 오류·D-day 는 거절. 수정은 통째 교체라 null 로 되돌릴 수 있다.
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { starts_on: Some("2026-10-10"), ends_on: Some("2026-10-09"), ..Goal::default() }), Err(AppError::Validation(_))));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { starts_on: Some("nope"), ..Goal::default() }), Err(AppError::Validation(_))));
        // D-day 도 시작일을 받는다(진행 띠 기준, 선택) — 단 시작 > 목표일·형식 오류는 거절.
        let dd = super::create(&conn, &ws, "여행", None, None, 127, None, Goal { starts_on: Some("2026-10-10"), ..dday_goal("2099-03-10") }).unwrap();
        assert_eq!(dd.starts_on.as_deref(), Some("2026-10-10"));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { starts_on: Some("2099-03-11"), ..dday_goal("2099-03-10") }), Err(AppError::Validation(_))));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, Goal { starts_on: Some("nope"), ..dday_goal("2099-03-10") }), Err(AppError::Validation(_))));
        // 시작일 없는 D-day 는 그대로(null = 만든 날), 수정은 통째 교체라 null 로 되돌릴 수 있다.
        let plain_dd = super::create(&conn, &ws, "마감", None, None, 127, None, dday_goal("2099-03-10")).unwrap();
        assert!(plain_dd.starts_on.is_none());
        let cleared = super::update(&conn, &dd.id, None, None, None, None, None, None, dday_goal("2099-03-10")).unwrap();
        assert!(cleared.starts_on.is_none());
        // 과거 시작일(소급)도 허용 — D17.
        let past = super::update(&conn, &dd.id, None, None, None, None, None, None, Goal { starts_on: Some("2020-01-01"), ..dday_goal("2099-03-10") }).unwrap();
        assert_eq!(past.starts_on.as_deref(), Some("2020-01-01"));
        let u = super::update(&conn, &h.id, None, None, None, None, None, None, Goal::default()).unwrap();
        assert!(u.starts_on.is_none());
        // 주 N회 기간도 시작일을 따른다(첫 부분 기간이 시작일로 시작).
        let g = super::create(&conn, &ws, "주", None, None, 127, None, Goal { target_per_week: Some(2), starts_on: Some("2026-10-07"), ..Goal::default() }).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-01T00:00:00.000Z' WHERE id=?1", [&g.id]).unwrap();
        let g = super::list(&conn, &ws).unwrap().into_iter().find(|x| x.id == g.id).unwrap();
        let (ps, _) = gh(&conn, &g, false, "2026-10-08");
        assert_eq!((ps[0].from.as_str(), ps[0].to.as_str()), ("2026-10-07", "2026-10-11"));
    }

    #[test]
    fn month_goal_counts_calendar_months_and_returns_whole_month() {
        let (conn, ws) = setup();
        let mg = |n| Goal { target_per_week: None, target_per_month: Some(n), ends_on: None, remind_at: None, kind: None, ..Goal::default() };
        // 주·월 목표는 배타, 월 N 은 1..=31.
        let both = Goal { target_per_week: Some(1), target_per_month: Some(1), ends_on: None, remind_at: None, kind: None, ..Goal::default() };
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, both), Err(AppError::Validation(_))));
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, mg(32)), Err(AppError::Validation(_))));
        // 월 2회, 08-10 생성. 8월(부분 달) 2회, 9월(온전) 1회, 10월(이번 달) 오늘 전 1회. 기준일 10-15.
        let h = super::create(&conn, &ws, "대청소", None, None, 127, None, mg(2)).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-08-10T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        for d in ["2026-08-11", "2026-08-20", "2026-09-05", "2026-10-03"] {
            check(&conn, &h.id, d, true).unwrap();
        }
        let r = week_in(&conn, &ws, "2026-10-15", None, None, &chrono::Utc).unwrap().rows.remove(0);
        // 8월 2/2(부분이지만 채움) + 9월 1/2 + 10월(부분 — 한 만큼) 1/1 = 4/5. 연속: 10월 아직(안 끊음) → 9월 못 채움 → 0.
        assert_eq!((r.lifetime_done, r.lifetime_due, r.streak), (4, 5, 0));
        assert_eq!((r.goal_done, r.due_today), (1, true));
        // goal_days = 10월 전체 31칸, 미래 날은 scheduled=false.
        assert_eq!(r.goal_days.len(), 31);
        assert_eq!((r.goal_days[0].day.as_str(), r.goal_days[30].day.as_str()), ("2026-10-01", "2026-10-31"));
        assert!(r.goal_days[2].done && r.goal_days[14].scheduled && !r.goal_days[15].scheduled);
        // 이번 달을 채우면 갚을 것 없음 + 연속 1(이번 달).
        check(&conn, &h.id, "2026-10-14", true).unwrap();
        let r = week_in(&conn, &ws, "2026-10-15", None, None, &chrono::Utc).unwrap().rows.remove(0);
        assert_eq!((r.goal_done, r.due_today, r.streak), (2, false, 1));
        // 목표 없는 습관은 goal_days 가 비어 있다.
        let plain = create(&conn, &ws, "매일", None, None, 127, None).unwrap();
        let w = week_in(&conn, &ws, "2026-10-15", None, None, &chrono::Utc).unwrap();
        assert!(w.rows.iter().find(|x| x.habit.id == plain.id).unwrap().goal_days.is_empty());
    }

    #[test]
    fn reminders_fire_in_window_only_when_owed_and_not_done() {
        let (conn, ws) = setup();
        let at = |t: &'static str| Goal { target_per_week: None, target_per_month: None, ends_on: None, remind_at: Some(t), kind: None, ..Goal::default() };
        assert!(matches!(super::create(&conn, &ws, "x", None, None, 127, None, at("25:00")), Err(AppError::Validation(_))));
        let read = super::create(&conn, &ws, "독서", Some("📚"), None, 127, None, at("21:00")).unwrap();
        let gym = super::create(&conn, &ws, "운동", None, None, 127, None, Goal { target_per_week: Some(1), ..at("21:00") }).unwrap();
        let _quiet = create(&conn, &ws, "알림 없음", None, None, 127, None).unwrap();
        backdate(&conn);
        // 창 (20:59, 21:00] — 둘 다 오늘 해야 함·미체크 → 둘 다.
        let r = reminders_between(&conn, &ws, "2026-10-01T20:59", "2026-10-01T21:00").unwrap();
        let titles: Vec<&str> = r.iter().map(|x| x.title.as_str()).collect();
        assert_eq!(titles, ["📚 독서", "운동"]);
        assert_eq!(r[0].fire_at, "2026-10-01T21:00");
        // 창이 시각을 지나지 않으면 없음 — 반개구간이라 (21:00, 21:01] 에선 다시 안 울린다.
        assert!(reminders_between(&conn, &ws, "2026-10-01T21:00", "2026-10-01T21:01").unwrap().is_empty());
        // 독서를 체크했고, 운동(주 1회)은 이번 주 이미 채웠다 → 아무것도 안 울린다.
        check(&conn, &read.id, "2026-10-01", true).unwrap();
        check(&conn, &gym.id, "2026-09-29", true).unwrap();
        assert!(reminders_between(&conn, &ws, "2026-10-01T20:59", "2026-10-01T21:00").unwrap().is_empty());
        // 자정을 넘는 창도 날마다 본다.
        let r = reminders_between(&conn, &ws, "2026-10-02T20:00", "2026-10-03T22:00").unwrap();
        assert_eq!(r.iter().filter(|x| x.habit_id == read.id).count(), 2);
    }

    #[test]
    fn check_guards_deadline_and_month_cap() {
        let (conn, ws) = setup();
        // 월요일만 + 월 10회 = 불가능(한 달 월요일 ≥4 → 상한 4).
        let mon = 0b0000001;
        let g = |n| Goal { target_per_week: None, target_per_month: Some(n), ends_on: None, remind_at: None, kind: None, ..Goal::default() };
        assert!(matches!(super::create(&conn, &ws, "x", None, None, mon, None, g(5)), Err(AppError::Validation(_))));
        assert!(super::create(&conn, &ws, "x", None, None, mon, None, g(4)).is_ok());
        // 기한 뒤 체크는 거절, 해제는 받는다.
        let h = super::create(&conn, &ws, "30일", None, None, 127, None, Goal { ends_on: Some("2026-09-30"), ..Goal::default() }).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-09-01T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        assert!(check(&conn, &h.id, "2026-09-30", true).is_ok());
        assert!(matches!(check(&conn, &h.id, "2026-10-01", true), Err(AppError::Validation(_))));
        conn.execute("INSERT INTO habit_checks(habit_id, day, done_at) VALUES (?1, '2026-10-02', 'x')", [&h.id]).unwrap();
        assert!(check(&conn, &h.id, "2026-10-02", false).is_ok());
        assert_eq!(checks(&conn, &h.id), 1);
        // 습관 알림 조회가 깨져도 틱은 노트 알림을 막지 않는다 — 형식이 틀린 창은 빈 목록.
        assert!(reminders_between(&conn, &ws, "bad", "worse").unwrap().is_empty());
    }

    #[test]
    fn today_summarizes_week_judgement_for_the_chat_tool() {
        let (conn, ws) = setup();
        let gym = super::create(&conn, &ws, "운동", Some("🏃"), None, 127, None, Goal { target_per_week: Some(2), ..Goal::default() }).unwrap();
        let read = create(&conn, &ws, "독서", None, None, 127, None).unwrap();
        backdate(&conn);
        check(&conn, &read.id, "2026-10-01", true).unwrap();
        check(&conn, &gym.id, "2026-09-29", true).unwrap();
        check(&conn, &gym.id, "2026-09-30", true).unwrap(); // 이번 주 목표(2) 채움
        let items = today(&conn, &ws, "2026-10-01", None).unwrap();
        let by = |t: &str| items.iter().find(|i| i.title == t).unwrap();
        assert_eq!((by("독서").done, by("독서").due_today, by("독서").goal.as_deref()), (true, true, None));
        let g = by("운동");
        assert_eq!((g.done, g.due_today, g.goal.as_deref(), g.goal_done), (false, false, Some("주 2회"), 2));
        assert_eq!(g.icon.as_deref(), Some("🏃"));
    }
}
