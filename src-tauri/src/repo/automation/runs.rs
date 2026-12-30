// repo/automation/runs.rs — 실행 기록·원장·실행 상태·개선 로그의 DB 헬퍼(M1 W4). 표 SSOT = specs/db/schemas/automation_v2.sql.
// 판정(R8 재시도 간격·R13 한 번에 하나)이 여기 산다 — 워커·"지금 정돈"·테스트가 같은 함수를 지난다.
use crate::error::{db as dberr, AppError, AppResult};
use crate::util::new_id;
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

/// R13: 앱이 죽어 `running_since` 가 남아도 이 시간이 지나면 풀린다.
pub const RUNNING_STALE_MIN: i64 = 10;
/// R8: 실패 뒤 재시도 간격(분) — 1 → 5 → 30 → 120.
pub const RETRY_BACKOFF_MIN: [i64; 4] = [1, 5, 30, 120];
/// R8: 연속 실패가 이만큼이면 `paused` + 알림 1번.
pub const MAX_CONSECUTIVE_FAILURES: i64 = 5;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BrainRun {
    pub id: String,
    /// 이 실행을 돈 단계 행 id — 액션 모달의 기록이 그룹의 단계 id 로 거른다.
    pub automation_id: String,
    pub automation_kind: String,
    pub trigger: String,
    pub dry_run: bool,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub status: String,
    pub notes_scanned: i64,
    pub applied_count: i64,
    pub skipped_count: i64,
    pub ai_calls: i64,
    pub model_used: Option<String>,
    pub redactions: i64,
    pub error_code: Option<String>,
    pub report: Option<Value>,
    pub plan: Option<Value>,
    /// 아직 되돌릴 수 있는 저널 줄 수(`journal::pending_count`). `applied_count` 는 이동·메타만 세서 주제 노트·연결·목차만 쓴 실행이나
    /// 부분 쓰기 뒤 `failed` 로 끝난 실행을 0 으로 보인다 — 되돌리기 활성 판정은 이 값을 본다.
    pub pending_undo: i64,
}

/// 실행이 끝나며 채우는 숫자들.
#[derive(Debug, Clone, Default)]
pub struct RunCounters {
    pub notes_scanned: i64,
    pub applied_count: i64,
    pub skipped_count: i64,
    pub ai_calls: i64,
    pub redactions: i64,
    pub model_used: Option<String>,
}

pub fn parse_ts(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc))
}

/// 노트북의 기본 역할 하나 — (자동화 id, 소속, 켜짐, 상태, 연속 실패, 다음 시도, 실행 시작, 예약 워터마크).
#[derive(Debug, Clone)]
pub struct AutomationState {
    pub id: String,
    /// 유형의 소속(`automation_kinds.surface`) — 워커가 브레인 일시정지를 걸지 판정한다(`automation::should_run`).
    pub surface: String,
    pub enabled: bool,
    pub status: String,
    pub fail_count: i64,
    pub next_try_at: Option<String>,
    pub running_since: Option<String>,
    pub schedule_watermark: Option<String>,
}

const STATE_COLS: &str = "a.id, k.surface, s.enabled, s.status, s.fail_count, s.next_try_at, s.running_since, s.schedule_watermark
         FROM automations a JOIN automation_state s ON s.automation_id=a.id JOIN automation_kinds k ON k.id=a.kind";

/// 이 노트북의 **`kind` 단계 중 첫 번째**(7차 — 출신 `builtin_key` 가 아니라 유형으로 찾는다: 기본 카드를 지우고 새로 만들어도 같은 길).
/// 순서 = 기본 세트에서 온 것 먼저 · 그룹 순위 · 단계 순서 · 만든 순서. 노트북 단위 한 곳을 고를 때만(검토 이벤트 주인·자격 지문 등) — 실행은 단계 id 로 간다.
pub fn state_of(conn: &Connection, workspace_id: &str, kind: &str) -> AppResult<Option<AutomationState>> {
    let order = if crate::repo::automation::groups::has_groups(conn)? {
        "LEFT JOIN automation_groups g ON g.id=a.group_id WHERE a.workspace_id=?1 AND a.kind=?2 ORDER BY a.builtin_key IS NULL, g.rank, a.step_no, a.created_at, a.id LIMIT 1"
    } else {
        "WHERE a.workspace_id=?1 AND a.kind=?2 ORDER BY a.builtin_key IS NULL, a.created_at, a.id LIMIT 1"
    };
    conn.query_row(&format!("SELECT {STATE_COLS} {order}"), params![workspace_id, kind], read_state).optional().map_err(dberr)
}

/// 단계 하나의 상태(id 로).
pub fn state_by_id(conn: &Connection, automation_id: &str) -> AppResult<Option<AutomationState>> {
    conn.query_row(&format!("SELECT {STATE_COLS} WHERE a.id=?1"), [automation_id], read_state).optional().map_err(dberr)
}

fn read_state(r: &rusqlite::Row<'_>) -> rusqlite::Result<AutomationState> {
    Ok(AutomationState {
        id: r.get(0)?,
        surface: r.get(1)?,
        enabled: r.get::<_, i64>(2)? != 0,
        status: r.get(3)?,
        fail_count: r.get(4)?,
        next_try_at: r.get(5)?,
        running_since: r.get(6)?,
        schedule_watermark: r.get(7)?,
    })
}

/// 이 소속(`'brain'`·`'collect'`)의 켜진 행이 있는 노트북 id 들(브레인 일시정지와 별개 — 호출자가 `should_run` 으로 본다).
pub fn enabled_workspaces(conn: &Connection, surface: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT a.workspace_id FROM automations a JOIN automation_state s ON s.automation_id=a.id JOIN automation_kinds k ON k.id=a.kind
             WHERE s.enabled=1 AND k.surface=?1
               AND (k.surface<>'brain' OR EXISTS (SELECT 1 FROM workspace_settings w WHERE w.workspace_id=a.workspace_id AND w.key='brain_on' AND w.value<>'\"\"'))
             ORDER BY a.workspace_id",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map([surface], |r| r.get(0)).map_err(dberr)?.collect::<Result<Vec<String>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 0-B6 실행 때 상한 — 자동화가 한 노트를 24시간 안에 옮길 수 있는 횟수. 저장 린트는 폴더 구조가 바뀌어 생기는 핑퐁을 못 본다.
/// ponytail: 고정 2회(정돈 한 번 + 사용자 역할 한 번) — 실사용에서 정당한 3단 이동이 막히면 유형별 상한(레지스트리 칸)으로.
pub const MAX_AUTOMATION_MOVES_PER_NOTE_PER_DAY: i64 = 2;

/// 자동화 이동 직전(plan_apply `move_note`, 자동화 행위자만) — 지난 24시간 이 노트의 자동화 이동(저널 `move_note` 중 실행 기록이 있는 것 =
/// 자동화 실행, 수동 AI 계획은 제외)이 상한이면 거부한다. 걸리면 진단에 남기고(함정 11) 호출자의 실행 기록엔 `action_failed`(move_note) 로 남는다.
pub fn guard_move_cap(conn: &Connection, note_id: &str, now: &str) -> AppResult<()> {
    let Some(cut) = super::journal::cutoff_iso(now, 1) else { return Ok(()) };
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM automation_journal j WHERE j.note_id=?1 AND j.kind='move_note' AND j.at>=?2
               AND EXISTS (SELECT 1 FROM automation_runs r WHERE r.id=j.run_id)",
            params![note_id, cut],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    if n >= MAX_AUTOMATION_MOVES_PER_NOTE_PER_DAY {
        crate::diag::warn("automation", "move_cap", format!("note {note_id}: {n} automation moves in 24h — further moves refused"));
        return Err(AppError::Validation(format!("move_note: automation move cap reached ({MAX_AUTOMATION_MOVES_PER_NOTE_PER_DAY} per note per day)")));
    }
    Ok(())
}

pub fn set_watermark(conn: &Connection, automation_id: &str, slot: &str) -> AppResult<()> {
    conn.execute("UPDATE automation_state SET schedule_watermark=?1 WHERE automation_id=?2", params![slot, automation_id]).map_err(dberr)?;
    Ok(())
}

/// 실행 한 번의 자리를 잡는다(R13) — 같은 자동화가 이미 돌고 있으면(10분 안) false. 원자적 UPDATE 한 문장이다.
pub fn try_begin(conn: &Connection, automation_id: &str, now: &str) -> AppResult<bool> {
    let current: Option<String> = conn
        .query_row("SELECT running_since FROM automation_state WHERE automation_id=?1", [automation_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .flatten();
    if let (Some(cur), Some(now_t)) = (current.as_deref().and_then(parse_ts), parse_ts(now)) {
        if now_t - cur < Duration::minutes(RUNNING_STALE_MIN) {
            return Ok(false);
        }
    }
    // 읽은 값과 같을 때만 쓴다(compare-and-set) — 다른 연결이 그 사이 먼저 잡았으면 0 행.
    let n = conn
        .execute(
            "UPDATE automation_state SET running_since=?1 WHERE automation_id=?2 AND running_since IS ?3",
            params![now, automation_id, current],
        )
        .map_err(dberr)?;
    Ok(n == 1)
}

/// 실행이 끝났다. 성공이면 연속 실패를 0 으로, 실패면 R8 간격으로 다음 시도를 잡고 5회째에 `paused` 로 멈춘다.
/// `manual` 성공은 `paused` 도 푼다(R8: 수동 실행 성공 시 자동 재개). 반환: 이번에 새로 `paused` 가 됐는가(알림 1번).
pub fn end_running(conn: &Connection, automation_id: &str, ok: bool, manual: bool, now: &str) -> AppResult<bool> {
    if ok {
        conn.execute(
            "UPDATE automation_state SET running_since=NULL, last_run_at=?1, fail_count=0, next_try_at=NULL, status='ok', paused_reason=NULL
             WHERE automation_id=?2 AND (status<>'paused' OR ?3=1)",
            params![now, automation_id, manual as i64],
        )
        .map_err(dberr)?;
        conn.execute("UPDATE automation_state SET running_since=NULL, last_run_at=?1 WHERE automation_id=?2", params![now, automation_id]).map_err(dberr)?;
        return Ok(false);
    }
    let fails: i64 = conn.query_row("SELECT fail_count FROM automation_state WHERE automation_id=?1", [automation_id], |r| r.get::<_, i64>(0)).map_err(dberr)? + 1;
    let paused = fails >= MAX_CONSECUTIVE_FAILURES;
    let wait = RETRY_BACKOFF_MIN[((fails - 1).max(0) as usize).min(RETRY_BACKOFF_MIN.len() - 1)];
    let next = parse_ts(now).map(|n| (n + Duration::minutes(wait)).to_rfc3339());
    conn.execute(
        "UPDATE automation_state SET running_since=NULL, fail_count=?1, next_try_at=?2, status=?3, paused_reason=?4 WHERE automation_id=?5",
        params![fails, next, if paused { "paused" } else { "failing" }, if paused { Some("repeated_failures") } else { None }, automation_id],
    )
    .map_err(dberr)?;
    Ok(paused)
}

/// 미리 돌려보기(dry_run)의 끝 — 자리(`running_since`)만 풀고 **상태는 건드리지 않는다**(W3 E3): 성공해도 일시정지·재시도 대기를 풀지 않고, 실패해도 연속 실패 셈에 들어가지 않는다.
pub fn release_running(conn: &Connection, automation_id: &str) -> AppResult<()> {
    conn.execute("UPDATE automation_state SET running_since=NULL WHERE automation_id=?1", [automation_id]).map_err(dberr)?;
    Ok(())
}

/// AI 설정이 바뀌었거나 사용자가 다시 켰을 때 — 멈춘 상태와 재시도 대기를 푼다(R8 자동 재개).
pub fn resume(conn: &Connection, automation_id: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE automation_state SET status='ok', paused_reason=NULL, fail_count=0, next_try_at=NULL WHERE automation_id=?1",
        [automation_id],
    )
    .map_err(dberr)?;
    Ok(())
}

pub fn create_run(conn: &Connection, automation_id: &str, trigger: &str, dry_run: bool, now: &str) -> AppResult<String> {
    let id = new_id();
    conn.execute(
        "INSERT INTO automation_runs(id, automation_id, trigger, started_at, status, report_json) VALUES (?1, ?2, ?3, ?4, 'running', ?5)",
        params![id, automation_id, trigger, now, serde_json::json!({ "dry_run": dry_run }).to_string()],
    )
    .map_err(dberr)?;
    Ok(id)
}

pub fn finish_run(
    conn: &Connection,
    run_id: &str,
    status: &str,
    c: &RunCounters,
    error_code: Option<&str>,
    report: &Value,
    plan: Option<&Value>,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "UPDATE automation_runs SET finished_at=?1, status=?2, notes_scanned=?3, applied_count=?4, skipped_count=?5, ai_calls=?6,
                model_used=?7, redactions=?8, error_code=?9, report_json=?10, plan_json=?11 WHERE id=?12",
        params![now, status, c.notes_scanned, c.applied_count, c.skipped_count, c.ai_calls, c.model_used, c.redactions, error_code, report.to_string(), plan.map(|p| p.to_string()), run_id],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 앱이 죽어 `running` 으로 남은 실행을 닫는다(워커 시작 시) — 10분 넘은 것만.
pub fn close_stale_runs(conn: &Connection, now: &str) -> AppResult<usize> {
    let Some(now_t) = parse_ts(now) else { return Ok(0) };
    let mut stmt = conn.prepare("SELECT id, started_at FROM automation_runs WHERE status='running'").map_err(dberr)?;
    let stale: Vec<String> = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(dberr)?
        .filter_map(Result::ok)
        .filter(|(_, started)| parse_ts(started).is_some_and(|t| now_t - t >= Duration::minutes(RUNNING_STALE_MIN)))
        .map(|(id, _)| id)
        .collect();
    for id in &stale {
        conn.execute("UPDATE automation_runs SET status='failed', error_code='interrupted', finished_at=?1 WHERE id=?2", params![now, id]).map_err(dberr)?;
    }
    Ok(stale.len())
}

fn row_to_run(r: &rusqlite::Row<'_>, with_plan: bool) -> rusqlite::Result<BrainRun> {
    let report: Option<String> = r.get(14)?;
    let report = report.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let plan: Option<String> = if with_plan { r.get(15)? } else { None };
    Ok(BrainRun {
        id: r.get(0)?,
        automation_kind: r.get(1)?,
        trigger: r.get(2)?,
        dry_run: report.as_ref().and_then(|v| v.get("dry_run")).and_then(Value::as_bool).unwrap_or(false),
        started_at: r.get(3)?,
        finished_at: r.get(4)?,
        status: r.get(5)?,
        notes_scanned: r.get(6)?,
        applied_count: r.get(7)?,
        skipped_count: r.get(8)?,
        ai_calls: r.get(9)?,
        model_used: r.get(10)?,
        redactions: r.get(11)?,
        error_code: r.get(12)?,
        report,
        plan: plan.and_then(|s| serde_json::from_str(&s).ok()),
        pending_undo: 0,
        automation_id: r.get(16)?,
    })
}

const RUN_COLS: &str = "r.id, a.kind, r.trigger, r.started_at, r.finished_at, r.status, r.notes_scanned, r.applied_count, r.skipped_count,
    r.ai_calls, r.model_used, r.redactions, r.error_code, 0, r.report_json, r.plan_json, r.automation_id";

pub fn get_run(conn: &Connection, run_id: &str) -> AppResult<BrainRun> {
    conn.query_row(
        &format!("SELECT {RUN_COLS} FROM automation_runs r JOIN automations a ON a.id=r.automation_id WHERE r.id=?1"),
        [run_id],
        |r| row_to_run(r, true),
    )
    .optional()
    .map_err(dberr)?
    .ok_or_else(|| AppError::NotFound(format!("run not found: {run_id}")))
    .and_then(|run| with_pending(conn, run))
}

fn with_pending(conn: &Connection, mut run: BrainRun) -> AppResult<BrainRun> {
    run.pending_undo = super::journal::pending_count(conn, &run.id)?;
    Ok(run)
}

/// 한 화면의 실행 기록 — `surface` 로 갈린다(W6, GRILL Q4: 안은 하나, 밖은 기능별). 브레인 화면은 'brain', 수집 화면은 'collect'(들여오기 역할).
pub fn list_runs(conn: &Connection, workspace_id: &str, surface: &str, limit: i64) -> AppResult<Vec<BrainRun>> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {RUN_COLS} FROM automation_runs r JOIN automations a ON a.id=r.automation_id JOIN automation_kinds k ON k.id=a.kind
             WHERE a.workspace_id=?1 AND k.surface=?3 ORDER BY r.started_at DESC, r.id LIMIT ?2"
        ))
        .map_err(dberr)?;
    let rows = stmt.query_map(params![workspace_id, limit.clamp(1, 200), surface], |r| row_to_run(r, false)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    // ponytail: 실행마다 PK 접두 COUNT 하나(최대 200) — 목록이 커지면 서브쿼리로 합친다.
    rows.into_iter().map(|r| with_pending(conn, r)).collect()
}

/// 승인할 것이 생겼나(알림 `approve`) — 이 실행이 남긴 시험 운행 제안·확인 필요(분류 불확실·수상함·사람 값 덮어쓰기 제안)를 노트 수로 + 병합 제안 수.
pub fn pending_approvals(conn: &Connection, run_id: &str) -> AppResult<i64> {
    let events: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT note_id) FROM automation_events WHERE run_id=?1 AND kind IN ('trial_proposed','unsure','suspicious') AND note_id IS NOT NULL",
            [run_id],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    let merges: i64 = conn
        .query_row("SELECT COALESCE(json_array_length(json_extract(report_json,'$.merge_suggestions')), 0) FROM automation_runs WHERE id=?1", [run_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .unwrap_or(0);
    Ok(events + merges)
}

/// 실행 하나의 결과 묶음(X1 — 다음 단계의 입력 `prev`): 옮긴·메타를 바꾼 노트(저널 `move_note`·`set_meta`) + `created` 면 만든 노트(저널 `create_note`,
/// 보고서처럼 plan_apply 로 쓴 것) + 실행 기록의 `report.note_id`(질문 답변처럼 plan_apply 밖에서 쓴 결과 노트). 처음 쓴 순서.
/// **승인 대기는 빠진다**: 시험 운행 제안·등급 보류는 저널에 안 남고, 같은 실행에서 확인 필요(`unsure`·`suspicious`·`trial_proposed`)가 붙은 노트는 걸러낸다.
/// 정돈은 `created=false` — 위키 주제·목차 쓰기는 정돈의 "결과 노트"가 아니다(옮기고 꼬리표 단 노트가 결과).
pub fn result_notes(conn: &Connection, run_id: &str, created: bool) -> AppResult<Vec<String>> {
    let mut stmt = conn
        .prepare(
            "SELECT note_id FROM automation_journal WHERE run_id=?1 AND note_id IS NOT NULL AND (kind IN ('move_note','set_meta') OR (?2 AND kind IN ('create_note','update_section','update_note','append_section','append_to_section')))
               AND note_id NOT IN (SELECT note_id FROM automation_events WHERE run_id=?1 AND note_id IS NOT NULL AND kind IN ('trial_proposed','unsure','suspicious'))
             GROUP BY note_id ORDER BY MIN(seq)",
        )
        .map_err(dberr)?;
    let mut ids: Vec<String> = stmt.query_map(params![run_id, created], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    let own: Option<String> = conn
        .query_row("SELECT json_extract(report_json,'$.note_id') FROM automation_runs WHERE id=?1", [run_id], |r| r.get::<_, Option<String>>(0))
        .optional()
        .map_err(dberr)?
        .flatten();
    if let Some(n) = own.filter(|n| created && !ids.contains(n)) {
        ids.push(n);
    }
    Ok(ids)
}

/// 이 자동화의 마지막으로 끝난 실행 id.
pub fn latest_finished_run(conn: &Connection, automation_id: &str) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT id FROM automation_runs WHERE automation_id=?1 AND finished_at IS NOT NULL ORDER BY started_at DESC, finished_at DESC LIMIT 1",
        [automation_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)
}

pub fn ledger_ids(conn: &Connection, automation_id: &str) -> AppResult<std::collections::HashSet<String>> {
    let mut stmt = conn.prepare("SELECT note_id FROM automation_ledger WHERE automation_id=?1").map_err(dberr)?;
    let rows = stmt.query_map([automation_id], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    Ok(rows)
}

pub fn ledger_put(conn: &Connection, automation_id: &str, note_id: &str, def_hash: &str, run_id: &str, now: &str) -> AppResult<()> {
    ledger_put_as(conn, automation_id, note_id, def_hash, "", "processed", run_id, now)
}

/// 원장 한 줄 — `status` 는 `processed`(정돈됨) · `dismissed`(3회 실패 → 확인 필요, L1 ⓒ). `content_hash` 는 넣을 때의 본문 해시(E1·L8).
#[allow(clippy::too_many_arguments)]
pub fn ledger_put_as(conn: &Connection, automation_id: &str, note_id: &str, def_hash: &str, content_hash: &str, status: &str, run_id: &str, now: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO automation_ledger(automation_id, note_id, def_hash, content_hash, status, run_id, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(automation_id, note_id) DO NOTHING",
        params![automation_id, note_id, def_hash, content_hash, status, run_id, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 다시 나누기(W6)가 본 노트 — 원장 줄을 덮어 `at` 을 지금으로(이미 있던 줄도). 이어서 할 때 `at >= since` 로 건너뛴다.
#[allow(clippy::too_many_arguments)]
pub fn ledger_mark(conn: &Connection, automation_id: &str, note_id: &str, def_hash: &str, content_hash: &str, status: &str, run_id: &str, now: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO automation_ledger(automation_id, note_id, def_hash, content_hash, status, run_id, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(automation_id, note_id) DO UPDATE SET def_hash=excluded.def_hash, content_hash=excluded.content_hash, status=excluded.status, run_id=excluded.run_id, at=excluded.at",
        params![automation_id, note_id, def_hash, content_hash, status, run_id, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 에이전트 규칙 `reprocess_on_change`(7차 Z4) — 이 단계가 **다른 정의로** 처리한 노트(processed, 해시 ≠ 지금)를 원장에서 빼 다시 보게 한다.
/// 기준선(baseline)·확인 필요(dismissed)는 그대로(원래 안 보는 노트·사람 몫). 해시 '' 줄(7차 전 기록·정의를 모름 — V127 이 비웠다)도 그대로: 규칙을 켠 순간 과거 전부가 다시 과금되지 않게.
/// 반환: 푼 줄 수.
pub fn release_changed(conn: &Connection, automation_id: &str, def_hash: &str) -> AppResult<usize> {
    // ponytail: 푼 줄마다 이유 코드 한 줄(put = 색인 읽기 1 + 쓰기 1) — 정의를 바꾼 뒤 한 번뿐이라 둔다. 수만 줄이면 INSERT…SELECT 한 문장으로.
    let ids: Vec<String> = {
        let mut st = conn.prepare("SELECT note_id FROM automation_ledger WHERE automation_id=?1 AND status='processed' AND def_hash<>'' AND def_hash<>?2").map_err(dberr)?;
        let rows = st.query_map(params![automation_id, def_hash], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let n = conn.execute("DELETE FROM automation_ledger WHERE automation_id=?1 AND status='processed' AND def_hash<>'' AND def_hash<>?2", params![automation_id, def_hash]).map_err(dberr)?;
    let now = crate::util::now_iso();
    for id in &ids {
        super::note_trace::put(conn, id, Some(automation_id), None, super::note_trace::act::RELEASED, super::note_trace::Reason::DefChanged, None, &now);
    }
    Ok(n)
}

/// 원장 풀기(L1 ⓕ) — 노트가 원천 폴더(`auto_role='source'`)로 돌아오면 원장에서 빼 다음 실행이 다시 정돈한다(`dismissed` 도 풀린다).
/// 사람의 이동(`signals::on_note_moved`)과 되돌리기의 폴더 복원(`journal::undo`) 두 지점이 부른다. 풀 때 `ledger_release` 를 남겨
/// 3회 실패 셈이 그 뒤부터 다시 시작하게 한다. 반환: 지운 원장 줄 수.
pub fn ledger_release_if_source(conn: &Connection, note_id: &str, folder_id: &str, now: &str) -> AppResult<usize> {
    let is_source: bool = conn
        .query_row("SELECT auto_role='source' FROM folders WHERE id=?1", [folder_id], |r| r.get::<_, Option<bool>>(0))
        .optional()
        .map_err(dberr)?
        .flatten()
        .unwrap_or(false);
    if !is_source {
        return Ok(0);
    }
    let auts: Vec<String> = {
        let mut stmt = conn.prepare("SELECT automation_id FROM automation_ledger WHERE note_id=?1").map_err(dberr)?;
        let rows = stmt.query_map([note_id], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let n = conn.execute("DELETE FROM automation_ledger WHERE note_id=?1", [note_id]).map_err(dberr)?;
    for aid in &auts {
        log_event(conn, aid, None, "ledger_release", None, None, Some(note_id), None, now);
        super::note_trace::put(conn, note_id, Some(aid), None, super::note_trace::act::RELEASED, super::note_trace::Reason::UserReleased, None, now);
    }
    Ok(n)
}

/// 3회 실패(L1 ⓒ) — 실패 kind(`invalid_output` · 이동 `action_failed` · `held`)가 마지막 원장 풀기 뒤로 3번 이상인 노트들.
/// 이번 묶음에서 실패한 노트만 넘긴다(쿼리 한 번). ponytail: events 에 note_id 색인이 없어 표를 한 번 훑는다 — 5만 행 상한이라 둔다.
pub const MAX_NOTE_FAILURES: i64 = 3;
pub fn repeatedly_failed(conn: &Connection, automation_id: &str, note_ids: &[String]) -> AppResult<Vec<String>> {
    if note_ids.is_empty() {
        return Ok(vec![]);
    }
    let ids = serde_json::to_string(note_ids).unwrap_or_else(|_| "[]".into());
    let mut stmt = conn
        .prepare(
            "SELECT e.note_id FROM automation_events e
             WHERE e.automation_id=?1 AND e.note_id IN (SELECT value FROM json_each(?2))
               AND (e.kind IN ('invalid_output','held') OR (e.kind='action_failed' AND e.action_kind='move_note'))
               AND e.at > COALESCE((SELECT MAX(r.at) FROM automation_events r WHERE r.note_id=e.note_id AND r.kind='ledger_release'), '')
             GROUP BY e.note_id HAVING COUNT(*) >= ?3 ORDER BY e.note_id",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map(params![automation_id, ids, MAX_NOTE_FAILURES], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 이어서 도는 실행(L1 ⓐ)이 10분 넘게 걸려도 자리가 풀리지 않게 묶음마다 `running_since` 를 당긴다.
pub fn touch_running(conn: &Connection, automation_id: &str, now: &str) {
    let _ = conn.execute("UPDATE automation_state SET running_since=?1 WHERE automation_id=?2 AND running_since IS NOT NULL", params![now, automation_id]); // silent-ok: 하트비트 — 실패해도 다음 묶음이 다시 당긴다
}

/// 실행 기록 보존(L1 ⓗ, GRILL Q13) — 1년 지난 실행은 숫자 칸만 두고 상세 JSON(보고·계획)을 비운다. 반환: 비운 줄 수.
pub const RUN_DETAIL_RETENTION_DAYS: i64 = 365;
pub fn expire_details(conn: &Connection, now: &str) -> AppResult<usize> {
    let Some(cutoff) = super::journal::cutoff_iso(now, RUN_DETAIL_RETENTION_DAYS) else { return Ok(0) };
    conn.execute(
        "UPDATE automation_runs SET report_json=NULL, plan_json=NULL WHERE started_at < ?1 AND (report_json IS NOT NULL OR plan_json IS NOT NULL)",
        [cutoff],
    )
    .map_err(dberr)
}

/// 개선 로그 한 줄 — 본문·제목·경로 저장 금지(id·종류·숫자만, CLAUDE.md 함정 11). 쓰기 실패는 호출자를 막지 않는다.
pub fn log_event(conn: &Connection, automation_id: &str, run_id: Option<&str>, kind: &str, action_kind: Option<&str>, outcome: Option<&str>, note_id: Option<&str>, data: Option<&Value>, now: &str) {
    let _ = conn.execute(
        "INSERT INTO automation_events(id, at, automation_id, run_id, kind, action_kind, outcome, note_id, data_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![new_id(), now, automation_id, run_id, kind, action_kind, outcome, note_id, data.map(|d| d.to_string())],
    );
}

/// 오늘(로컬일) **이 기기 전체**(모든 노트북 합계)의 자동화 모델 호출 수 — 하루 상한은 기기 합계다(GRILL Q13, L1 ⓔ).
/// 상한 판정(`run.rs`)과 상태 줄(`brain::status`)이 이 함수 하나를 본다.
/// (읽기 지점은 `repo::ai::budget` 하나 — 이 이름은 기존 호출부·테스트 호환용 위임이다.)
pub fn calls_today(conn: &Connection, day: &str) -> AppResult<i64> {
    crate::repo::ai::budget::used_on(conn, day)
}

/// 하루 상한 미리 알림(L1 ⓘ) — 오늘 호출이 상한의 80% 에 닿았거나 밀린 양이 남은 상한을 넘을 때. 순수 판정.
pub fn cap_warning_due(used: i64, cap: i64, backlog: i64) -> bool {
    cap > 0 && (used * 5 >= cap * 4 || backlog > (cap - used).max(0))
}

/// 오늘(로컬일 `day`) 이미 미리 알림을 띄웠나 — 기기 전체에서 하루 한 번. 기록은 개선 로그(`cap_warn`, 숫자만)라 재시작해도 유지된다.
pub fn cap_warned_on(conn: &Connection, day: &str) -> bool {
    let tag = serde_json::json!({ "day": day }).to_string();
    conn.query_row("SELECT 1 FROM automation_events WHERE kind='cap_warn' AND data_json=?1 LIMIT 1", [tag], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut c).unwrap();
        c.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('w','n','t')", []).unwrap();
        crate::repo::automation::def::seed_defaults(&c, "w", "2026-10-28T00:00:00Z").unwrap();
        c
    }

    fn tidy(c: &Connection) -> String {
        state_of(c, "w", "tidy").unwrap().unwrap().id
    }

    /// R8 — 간격 1→5→30→120→(5회째 정지). 수동 성공이 풀어 준다.
    #[test]
    fn failures_back_off_and_the_fifth_pauses_until_a_manual_success() {
        let c = conn();
        let id = tidy(&c);
        let t0 = "2026-10-28T03:00:00+00:00";
        let mut waits = vec![];
        for i in 0..5 {
            assert!(try_begin(&c, &id, t0).unwrap(), "시도 {i}");
            let paused = end_running(&c, &id, false, false, t0).unwrap();
            let st = state_of(&c, "w", "tidy").unwrap().unwrap();
            waits.push(parse_ts(st.next_try_at.as_deref().unwrap()).unwrap().signed_duration_since(parse_ts(t0).unwrap()).num_minutes());
            assert_eq!(paused, i == 4, "정지 알림은 5회째 한 번");
        }
        assert_eq!(waits, vec![1, 5, 30, 120, 120]);
        let st = state_of(&c, "w", "tidy").unwrap().unwrap();
        assert_eq!((st.status.as_str(), st.fail_count), ("paused", 5));
        // 스케줄 성공은 정지를 풀지 않는다. 수동 성공은 푼다.
        assert!(try_begin(&c, &id, t0).unwrap());
        end_running(&c, &id, true, false, t0).unwrap();
        assert_eq!(state_of(&c, "w", "tidy").unwrap().unwrap().status, "paused");
        assert!(try_begin(&c, &id, t0).unwrap());
        end_running(&c, &id, true, true, t0).unwrap();
        let st = state_of(&c, "w", "tidy").unwrap().unwrap();
        assert_eq!((st.status.as_str(), st.fail_count, st.next_try_at), ("ok", 0, None));
    }

    /// 0-B6 런타임 상한 — 자동화가 같은 노트를 하루 세 번째로 옮기려 하면 plan_apply 가 거부한다(사람 이동은 무관).
    #[test]
    fn third_automation_move_of_a_note_in_a_day_is_refused() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let tidy = state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let source = crate::repo::automation::brain::folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let note = crate::repo::notes::create(&mut conn, &source, Some("핑퐁".into()), None).unwrap().note.id;
        let actor = crate::repo::ai::plan_apply::Actor::Automation(tidy.clone());
        let clock = || crate::util::now_iso();
        let mut statuses = vec![];
        for i in 0..3 {
            let run = create_run(&conn, &tidy, "schedule", false, &clock()).unwrap();
            let act = serde_json::json!({ "action_id": format!("mv-{i}"), "kind": "move_note", "payload": { "note_id": note, "folder_id": material } });
            let r = crate::automation::run::exec(&mut conn, &ws, &actor, &run, &[note.clone()], &[source.clone(), material.clone()], vec![act], &clock).unwrap();
            statuses.push((r[0].status.clone(), r[0].error.clone().unwrap_or_default()));
            // 사람이 되돌려 놓는다(원천 → 다시 정돈 대상) — 자동화는 원천에서만 옮겨 낼 수 있다.
            conn.execute("UPDATE notes SET folder_id=?1 WHERE id=?2", [&source, &note]).unwrap();
        }
        use crate::repo::ai::plan_apply::AiPlanActionStatus::*;
        assert_eq!(statuses[0].0, Applied);
        assert_eq!(statuses[1].0, Applied);
        assert_eq!(statuses[2].0, Failed);
        assert!(statuses[2].1.contains("move cap"), "{}", statuses[2].1);
    }

    /// R13 — 한 자동화는 한 번에 하나. 10분이 지나면 풀린다.
    #[test]
    fn only_one_run_per_automation_and_a_stale_claim_expires() {
        let c = conn();
        let id = tidy(&c);
        assert!(try_begin(&c, &id, "2026-10-28T03:00:00+00:00").unwrap());
        assert!(!try_begin(&c, &id, "2026-10-28T03:05:00+00:00").unwrap(), "돌고 있다");
        assert!(try_begin(&c, &id, "2026-10-28T03:11:00+00:00").unwrap(), "10분 지나 풀림");
    }
}
