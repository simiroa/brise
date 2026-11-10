// repo::collect — 수집 소스 = **들여오기 역할**(automations 의 `fetch_*` 행, surface='collect')의 화면용 보기 + collect_seen 접근
// (PLAN-2026-11-10-brain-roles W6, V120 — 표 SSOT specs/db/schemas/automation_fetch.sql). collect_sources 표는 없다(0-A1).
// commands::collect(사용자 CRUD·자연어 추가)와 crate::collect(백그라운드 러너)가 함께 쓴다 — 어댑터별 fetch/파싱은 여기 없다.
//
// 행 ↔ `CollectSource` 대응(화면·러너가 보던 모양을 그대로 유지한다):
//   kind               = automations.kind 에서 `fetch_` 를 뗀 어댑터 이름
//   config             = config_json.source(어댑터 설정 — collect::config 스키마)
//   dry_run·show_in_briefing·post_process("summary"|"none") = config_json.dry_run·briefing·summary
//   target_folder_id   = result_json.into.folders[0](없으면 받은편지함)
//   interval_minutes   = trigger_json.every_min · on_open → 0(ON_OPEN_SENTINEL)
//   post_process_model = automations.model
//   enabled·last_run_at = automation_state
//   last_status·last_error = 이 역할의 마지막 실행 기록(automation_runs: ok·partial·failed→"error", report_json.error)
// 저장은 전부 자동화 저장 관문(`repo::automation::def::save`)을 지난다 — 유형·트리거·결과·설정 모양을 레지스트리가 검증한다.
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::automation::{def, runs};
use crate::util::now_iso;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

/// 주기를 따로 안 준 소스의 기본 주기.
pub const DEFAULT_INTERVAL_MINUTES: i64 = 60;
/// 사용자가 아무리 짧게 설정해도 이보다 자주 돌지 않는다 — 60초 tick 러너가 매 tick마다 같은
/// 소스를 재실행하는 사고를 막는 하한선.
pub const MIN_INTERVAL_MINUTES: i64 = 15;
/// 들여오기 역할 유형 id 접두 — `fetch_<어댑터>`(automation/registry.rs).
pub const KIND_PREFIX: &str = "fetch_";

/// 어댑터 이름 → 역할 유형 id.
pub fn role_kind(adapter: &str) -> String {
    format!("{KIND_PREFIX}{adapter}")
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct CollectSource {
    pub id: String,
    pub workspace_id: String,
    pub kind: String,
    pub name: String,
    /// kind별 엄격한 JSON(문자열) — crate::collect::config가 등록·실행 경계에서 스키마를 검증한다.
    pub config: String,
    pub enabled: bool,
    pub dry_run: bool,
    /// 브리핑 "최근 수집 노트"에 이 소스의 노트를 보일지. 기본 true.
    pub show_in_briefing: bool,
    pub target_folder_id: Option<String>,
    pub post_process: String,
    pub post_process_model: Option<String>,
    pub interval_minutes: Option<i64>,
    pub last_run_at: Option<String>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 상태·오류 = 마지막 실행 기록 하나(시작 순 — 같은 시각이면 rowid).
const SELECT_SQL: &str = "SELECT a.id, a.workspace_id, a.kind, a.name, a.config_json, s.enabled, a.trigger_json, a.result_json, a.model, s.last_run_at,
        (SELECT r.status FROM automation_runs r WHERE r.automation_id=a.id ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1),
        (SELECT json_extract(r.report_json, '$.error') FROM automation_runs r WHERE r.automation_id=a.id ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1),
        a.created_at, a.updated_at
   FROM automations a JOIN automation_state s ON s.automation_id=a.id JOIN automation_kinds k ON k.id=a.kind
  WHERE k.surface='collect'";

fn obj(raw: &str) -> serde_json::Map<String, Value> {
    serde_json::from_str::<Value>(raw).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn flag(m: &serde_json::Map<String, Value>, k: &str, default: bool) -> bool {
    m.get(k).and_then(|v| v.as_bool().or_else(|| v.as_i64().map(|i| i != 0))).unwrap_or(default)
}

fn row_to_source(r: &rusqlite::Row) -> rusqlite::Result<CollectSource> {
    let kind: String = r.get(2)?;
    let config = obj(&r.get::<_, String>(4)?);
    let trigger = obj(&r.get::<_, String>(6)?);
    let result = obj(&r.get::<_, String>(7)?);
    let interval_minutes = if flag(&trigger, "on_open", false) { Some(ON_OPEN_SENTINEL) } else { trigger.get("every_min").and_then(Value::as_i64) };
    let target_folder_id =
        result.get("into").and_then(|i| i.get("folders")).and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str).map(str::to_string);
    // 끝나지 않은 실행(running)은 상태 없음, 되돌린 실행(undone)은 그 fetch 자체는 성공이었다.
    let last_status = r.get::<_, Option<String>>(10)?.and_then(|s| match s.as_str() {
        "failed" => Some("error".to_string()),
        "running" => None,
        "undone" => Some("ok".to_string()),
        _ => Some(s),
    });
    Ok(CollectSource {
        id: r.get(0)?,
        workspace_id: r.get(1)?,
        kind: kind.strip_prefix(KIND_PREFIX).unwrap_or(&kind).to_string(),
        name: r.get(3)?,
        config: config.get("source").filter(|v| v.is_object()).map(Value::to_string).unwrap_or_else(|| "{}".to_string()),
        enabled: r.get::<_, i64>(5)? != 0,
        dry_run: flag(&config, "dry_run", false),
        show_in_briefing: flag(&config, "briefing", true),
        target_folder_id,
        post_process: if flag(&config, "summary", false) { "summary" } else { "none" }.to_string(),
        post_process_model: r.get(8)?,
        interval_minutes,
        last_run_at: r.get(9)?,
        last_status,
        last_error: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
    })
}

pub fn list(conn: &Connection, workspace_id: &str) -> AppResult<Vec<CollectSource>> {
    let mut stmt = conn.prepare(&format!("{SELECT_SQL} AND a.workspace_id = ?1 ORDER BY a.created_at DESC, a.id")).map_err(dberr)?;
    let rows = stmt.query_map(params![workspace_id], row_to_source).map_err(dberr)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(dberr)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Option<CollectSource>> {
    conn.query_row(&format!("{SELECT_SQL} AND a.id = ?1"), params![id], row_to_source).optional().map_err(dberr)
}

#[derive(Debug, Clone)]
pub struct CreateCollectSourceParams<'a> {
    pub workspace_id: &'a str,
    pub kind: &'a str,
    pub name: &'a str,
    pub config: &'a str,
    pub dry_run: bool,
    pub target_folder_id: Option<&'a str>,
    pub post_process: &'a str,
    pub post_process_model: Option<&'a str>,
    pub interval_minutes: Option<i64>,
    pub show_in_briefing: bool,
}

/// 새 소스를 저장한다 (기본 옵션).
pub fn create(conn: &Connection, workspace_id: &str, kind: &str, name: &str, config: &str) -> AppResult<CollectSource> {
    create_with_options(
        conn,
        CreateCollectSourceParams {
            workspace_id,
            kind,
            name,
            config,
            dry_run: false,
            target_folder_id: None,
            post_process: "none",
            post_process_model: None,
            interval_minutes: None,
            show_in_briefing: true,
        },
    )
}

/// `post_process` 허용값 — `none` | `summary`(가져오는 순간의 요약, 들여오기 유형의 할 일 옵션).
/// `suggest`(정리 제안 카드)는 W6 에서 폐지됐다 — 같은 일을 정돈이 맡는다(GRILL Q3). create/update 둘 다 여길 지난다.
const ALLOWED_POST_PROCESS: &[&str] = &["none", "summary"];

fn validate_post_process(value: &str) -> AppResult<()> {
    if ALLOWED_POST_PROCESS.contains(&value) {
        Ok(())
    } else {
        Err(AppError::Validation(format!("invalid post_process {value:?} — must be one of {ALLOWED_POST_PROCESS:?}")))
    }
}

/// 어댑터 설정 문자열 → (설정 객체, 그 안의 옛 `interval_minutes`). 주기는 트리거 칸 하나에만 둔다(0-A1) — 설정에서 빼서 주기 폴백으로 쓴다.
/// JSON 이 아니면 그대로 문자열로 넘겨 저장 관문이 거부하게 한다(조용히 `{}` 로 바꾸지 않는다).
fn split_source(config: &str) -> (Value, Option<i64>) {
    match serde_json::from_str::<Value>(config) {
        Ok(Value::Object(mut m)) => {
            let legacy = m.remove("interval_minutes").and_then(|v| v.as_i64());
            (Value::Object(m), legacy)
        }
        Ok(other) => (other, None),
        Err(_) => (Value::String(config.to_string()), None),
    }
}

fn trigger_of(interval: Option<i64>, legacy: Option<i64>) -> Value {
    match interval.map(clamp_interval_or_on_open_sentinel) {
        Some(ON_OPEN_SENTINEL) => json!({ "on_open": true }),
        Some(m) => json!({ "every_min": m }),
        None => json!({ "every_min": legacy.unwrap_or(DEFAULT_INTERVAL_MINUTES).max(MIN_INTERVAL_MINUTES) }),
    }
}

fn result_of(target_folder_id: Option<&str>) -> Value {
    match target_folder_id.map(str::trim).filter(|f| !f.is_empty()) {
        Some(f) => json!({ "where": "new_note", "notify": "silent", "into": { "folders": [f] } }),
        None => json!({ "where": "new_note", "notify": "silent" }),
    }
}

struct Fields<'a> {
    workspace_id: &'a str,
    id: Option<String>,
    kind: &'a str,
    name: &'a str,
    source: Value,
    trigger: Value,
    result: Value,
    summary: bool,
    dry_run: bool,
    briefing: bool,
    model: Option<&'a str>,
    rank: i64,
}

/// 자동화 저장 관문(`def::save`) 한 번 — 들여오기 유형의 모양 검증(`def::validate_fetch`)·순환 린트·쓰기가 거기 있다.
fn save(conn: &Connection, f: Fields) -> AppResult<String> {
    def::save(
        conn,
        &def::SaveInput {
            workspace_id: f.workspace_id.to_string(),
            id: f.id,
            kind: role_kind(f.kind),
            name: f.name.to_string(),
            instruction: String::new(),
            condition: String::new(),
            trigger_kind: "repeat".to_string(),
            trigger: f.trigger,
            scope: json!({}),
            result: f.result,
            config: json!({ "source": f.source, "summary": f.summary, "dry_run": f.dry_run, "briefing": f.briefing }),
            grade_overrides: json!({}),
            rank: f.rank,
            model: f.model.map(str::to_string),
        },
        &now_iso(),
    )
}

/// 새 소스를 상세 옵션과 함께 저장한다. 새 수집 소스는 **켜진 채** 시작한다(수집 화면의 예전 동작 — 자동화 저장 관문은 꺼진 채 만든다).
pub fn create_with_options(conn: &Connection, params: CreateCollectSourceParams) -> AppResult<CollectSource> {
    validate_post_process(params.post_process)?;
    let (source, legacy) = split_source(params.config);
    let id = save(
        conn,
        Fields {
            workspace_id: params.workspace_id,
            id: None,
            kind: params.kind,
            name: params.name,
            source,
            trigger: trigger_of(params.interval_minutes, legacy),
            result: result_of(params.target_folder_id),
            summary: params.post_process == "summary",
            dry_run: params.dry_run,
            briefing: params.show_in_briefing,
            model: params.post_process_model,
            rank: 0,
        },
    )?;
    conn.execute("UPDATE automation_state SET enabled=1 WHERE automation_id=?1", [&id]).map_err(dberr)?;
    get(conn, &id)?.ok_or_else(|| AppError::Db("collect source vanished right after insert".to_string()))
}

#[derive(Debug, Clone, Default)]
pub struct UpdateCollectSourceParams<'a> {
    pub name: Option<&'a str>,
    pub config: Option<&'a str>,
    pub dry_run: Option<bool>,
    pub target_folder_id: Option<Option<&'a str>>,
    pub post_process: Option<&'a str>,
    pub post_process_model: Option<Option<&'a str>>,
    pub interval_minutes: Option<Option<i64>>,
    /// None = 유지(dry_run 과 같은 관례).
    pub show_in_briefing: Option<bool>,
}

/// 기존 소스의 메타데이터 및 설정을 갱신한다.
pub fn update(conn: &Connection, id: &str, params: UpdateCollectSourceParams) -> AppResult<CollectSource> {
    if let Some(pp) = params.post_process {
        validate_post_process(pp)?;
    }
    let current = get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("collect source not found: {id}")))?;
    let (source, legacy) = split_source(params.config.unwrap_or(&current.config));
    let interval = match params.interval_minutes {
        Some(opt) => opt,
        None => current.interval_minutes,
    };
    let target = match params.target_folder_id {
        Some(opt) => opt.map(str::to_string),
        None => current.target_folder_id.clone(),
    };
    let model = match params.post_process_model {
        Some(opt) => opt.map(str::to_string),
        None => current.post_process_model.clone(),
    };
    let rank: i64 = conn.query_row("SELECT rank FROM automations WHERE id=?1", [id], |r| r.get(0)).map_err(dberr)?;
    save(
        conn,
        Fields {
            workspace_id: &current.workspace_id,
            id: Some(id.to_string()),
            kind: &current.kind,
            name: params.name.unwrap_or(&current.name),
            source,
            trigger: trigger_of(interval, legacy),
            result: result_of(target.as_deref()),
            summary: params.post_process.unwrap_or(&current.post_process) == "summary",
            dry_run: params.dry_run.unwrap_or(current.dry_run),
            briefing: params.show_in_briefing.unwrap_or(current.show_in_briefing),
            model: model.as_deref(),
            rank,
        },
    )?;
    get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("collect source not found: {id}")))
}

/// 이 id 가 들여오기 역할인가(다른 역할을 수집 커맨드로 끄거나 지우지 못하게).
fn ensure_fetch(conn: &Connection, id: &str) -> AppResult<()> {
    let is_fetch = conn
        .query_row("SELECT 1 FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.id=?1 AND k.surface='collect'", [id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some();
    if is_fetch {
        Ok(())
    } else {
        Err(AppError::NotFound(format!("collect source not found: {id}")))
    }
}

pub fn set_enabled(conn: &Connection, id: &str, enabled: bool) -> AppResult<()> {
    ensure_fetch(conn, id)?;
    conn.execute("UPDATE automation_state SET enabled=?1 WHERE automation_id=?2", params![enabled as i64, id]).map_err(dberr)?;
    conn.execute("UPDATE automations SET updated_at=?1 WHERE id=?2", params![now_iso(), id]).map_err(dberr)?;
    Ok(())
}

/// 소스와 그 collect_seen 기록을 함께 지운다. seen·state·실행 기록은 FK CASCADE 지만 seen·state 는 먼저 지운다 — FK 강제는
/// 연결별 PRAGMA(db::open 이 켠다)라 그걸 안 켠 연결에서도 같은 결과여야 한다. 되돌리기 저널(run_id 는 FK 아님)은 90일 만료로 간다.
pub fn delete(conn: &mut Connection, id: &str) -> AppResult<()> {
    ensure_fetch(conn, id)?;
    let tx = conn.transaction().map_err(dberr)?;
    tx.execute("DELETE FROM collect_seen WHERE automation_id = ?1", params![id]).map_err(dberr)?;
    tx.execute("DELETE FROM automation_state WHERE automation_id = ?1", params![id]).map_err(dberr)?;
    let n = tx.execute("DELETE FROM automations WHERE id = ?1", params![id]).map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("collect source not found: {id}")));
    }
    tx.commit().map_err(dberr)?;
    Ok(())
}

/// interval_minutes 저장값 하나를 검증한다: 0은 "창을 열 때"(ON_OPEN_SENTINEL) 예약값이라 그대로
/// 통과, 그 외는 MIN_INTERVAL_MINUTES로 클램프.
fn clamp_interval_or_on_open_sentinel(m: i64) -> i64 {
    if m == ON_OPEN_SENTINEL { m } else { m.max(MIN_INTERVAL_MINUTES) }
}

/// "창을 열 때"(앱을 새로 켤 때마다 한 번) — 트리거 `{"on_open":true}` 를 화면·커맨드에서는 주기 0 으로 주고받는다.
/// is_due 가 boot_at 이후로 아직 한 번도 안 돌았으면 due 로 판정하고, 같은 세션 안에서는 60초 tick 마다 재실행되지 않는다.
pub const ON_OPEN_SENTINEL: i64 = 0;

/// `source`가 `now`(ISO8601) 시점에 실행 도래했는지 — 들여오기 유형의 고유 트리거(`repeat` + `every_min`|`on_open`) 판정.
/// - "partial"(browser_history 가 VISIT_LIMIT 을 꽉 채운 실행 — 방문 기록 이어받기)은 주기와 무관하게 다음 tick 에 바로.
/// - 창을 열 때: last_run_at 이 없거나 이번 부팅(`boot_at`)보다 이전이면 due.
/// - 그 외: last_run_at 이 없으면 due, 있으면 last_run_at + 주기 <= now. 타임스탬프 파싱 실패는 due(안전 쪽).
fn is_due(source: &CollectSource, now: &str, boot_at: &str) -> bool {
    if source.last_status.as_deref() == Some("partial") {
        return true;
    }
    let Some(last) = source.last_run_at.as_deref() else { return true };
    let Ok(last_t) = chrono::DateTime::parse_from_rfc3339(last) else { return true };
    if source.interval_minutes == Some(ON_OPEN_SENTINEL) {
        let Ok(boot_t) = chrono::DateTime::parse_from_rfc3339(boot_at) else { return true };
        return last_t < boot_t;
    }
    let Ok(now_t) = chrono::DateTime::parse_from_rfc3339(now) else { return false };
    let interval = source.interval_minutes.unwrap_or(DEFAULT_INTERVAL_MINUTES).max(MIN_INTERVAL_MINUTES);
    now_t.signed_duration_since(last_t) >= chrono::Duration::minutes(interval)
}

/// 켜진 들여오기 역할 중 `now` 시점에 주기가 도래한 것들. dry_run 소스는 제외(드라이런은 미리보기 전용). 브레인 일시정지와 무관하다
/// (`automation::should_run` — surface='collect' 는 브레인 일시정지가 멈추지 않는다). 60초 tick 하나당 1쿼리(소스 수는 수십 단위).
pub fn find_due(conn: &Connection, now: &str, boot_at: &str) -> AppResult<Vec<CollectSource>> {
    let mut stmt = conn.prepare(&format!("{SELECT_SQL} AND s.enabled = 1")).map_err(dberr)?;
    let rows = stmt.query_map([], row_to_source).map_err(dberr)?;
    let all: Vec<CollectSource> = rows.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(all.into_iter().filter(|s| crate::automation::should_run("collect", s.enabled, true) && !s.dry_run && is_due(s, now, boot_at)).collect())
}

/// 실행 하나를 연다 — 들여온 노트·덧붙인 줄의 되돌리기 저널이 이 id 로 묶인다(0-B1). `trigger` = 'schedule'(러너) | 'manual'(지금 실행).
pub fn begin_run(conn: &Connection, id: &str, trigger: &str) -> AppResult<String> {
    runs::create_run(conn, id, trigger, false, &now_iso())
}

/// 실행을 닫는다 — `status` 는 'ok' | 'partial'(방문 기록 이어받기) | 'error'. 실행 기록(`automation_runs`) 한 행이 이 소스의 마지막 상태다.
/// 되돌릴 것 없는 지난 실행(쓴 노트 0·모델 호출 0·저널 0)은 지운다 — 60분 주기 소스가 하루 24행씩 빈 기록을 쌓지 않게. 남는 건 쓴 실행 + 마지막 한 행.
/// ponytail: 쓴 실행은 계속 쌓인다(브레인 실행 기록과 같은 천장) — 커지면 저널 만료(90일) 뒤 빈 실행을 함께 지운다.
pub fn finish_run(conn: &Connection, id: &str, run_id: &str, status: &str, error: Option<&str>, scanned: i64, added: i64) -> AppResult<()> {
    let now = now_iso();
    let run_status = if status == "error" { "failed" } else { status };
    let counters = runs::RunCounters { notes_scanned: scanned, applied_count: added, ..Default::default() };
    runs::finish_run(conn, run_id, run_status, &counters, error.map(|_| "fetch_failed"), &json!({ "dry_run": false, "added": added, "error": error }), None, &now)?;
    conn.execute("UPDATE automation_state SET last_run_at=?1 WHERE automation_id=?2", params![now, id]).map_err(dberr)?;
    mark_journal(conn, run_id)?;
    conn.execute(
        "DELETE FROM automation_runs WHERE automation_id=?1 AND id<>?2 AND status<>'running' AND applied_count=0 AND ai_calls=0
           AND NOT EXISTS (SELECT 1 FROM automation_journal j WHERE j.run_id=automation_runs.id)",
        params![id, run_id],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 이 실행의 저널 줄을 수집 소속으로 적는다(V120 `automation_journal.surface`) — 노트별 "AI가 바꿈" 목록이 실행 행이 사라진 뒤에도 거른다.
pub fn mark_journal(conn: &Connection, run_id: &str) -> AppResult<()> {
    conn.execute("UPDATE automation_journal SET surface='collect' WHERE run_id=?1 AND surface IS NULL", [run_id]).map_err(dberr)?;
    Ok(())
}

/// 어댑터가 아무것도 쓰기 전에 끝난 실행(fetch 실패 등) — 열고 바로 닫는다.
pub fn record_result(conn: &Connection, id: &str, trigger: &str, status: &str, error: Option<&str>) -> AppResult<()> {
    let run_id = begin_run(conn, id, trigger)?;
    finish_run(conn, id, &run_id, status, error, 0, 0)
}

pub fn is_seen(conn: &Connection, source_id: &str, guid: &str) -> AppResult<bool> {
    conn.query_row("SELECT 1 FROM collect_seen WHERE automation_id = ?1 AND guid = ?2", params![source_id, guid], |_| Ok(()))
        .optional()
        .map_err(dberr)
        .map(|r| r.is_some())
}

/// `guids` 중 이 소스에 대해 이미 collect_seen인 것들의 집합을 배치로 조회한다 — 드라이런
/// seen-체크가 항목 하나당 `is_seen` SELECT를 쏘던 N+1 을 청크당 쿼리 1회로 줄인다.
pub fn seen_guids(conn: &Connection, source_id: &str, guids: &[String]) -> AppResult<std::collections::HashSet<String>> {
    let mut out = std::collections::HashSet::new();
    for chunk in guids.chunks(crate::util::IN_CHUNK) {
        let placeholders = std::iter::repeat_n("?", chunk.len()).collect::<Vec<_>>().join(",");
        let sql = format!("SELECT guid FROM collect_seen WHERE automation_id = ? AND guid IN ({placeholders})");
        let mut stmt = conn.prepare(&sql).map_err(dberr)?;
        let mut binds: Vec<&str> = Vec::with_capacity(chunk.len() + 1);
        binds.push(source_id);
        binds.extend(chunk.iter().map(String::as_str));
        let rows = stmt.query_map(rusqlite::params_from_iter(binds.iter()), |r| r.get::<_, String>(0)).map_err(dberr)?;
        for row in rows {
            out.insert(row.map_err(dberr)?);
        }
    }
    Ok(out)
}

/// Atomically claim an item for ingestion. The composite primary key makes this safe when a
/// background run and a manual run observe the same feed item at the same time: exactly one
/// caller receives `true` and is allowed to create the note.
pub fn claim_seen(conn: &Connection, source_id: &str, guid: &str) -> AppResult<bool> {
    let inserted = conn.execute("INSERT OR IGNORE INTO collect_seen(automation_id, guid) VALUES (?1, ?2)", params![source_id, guid]).map_err(dberr)?;
    Ok(inserted == 1)
}

/// Release a claim when note creation fails. A later run can then retry the item instead of
/// treating a failed insert as permanently seen.
pub fn release_seen_claim(conn: &Connection, source_id: &str, guid: &str) -> AppResult<()> {
    conn.execute("DELETE FROM collect_seen WHERE automation_id = ?1 AND guid = ?2", params![source_id, guid]).map_err(dberr)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FEED: &str = r#"{"url":"https://example.com/feed.xml"}"#;

    fn test_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('ws1', 'ws', ?1)", params![now_iso()]).unwrap();
        conn
    }

    fn src(interval_minutes: Option<i64>, last_run_at: Option<&str>, last_status: Option<&str>) -> CollectSource {
        CollectSource {
            id: "s".into(), workspace_id: "ws1".into(), kind: "rss".into(), name: "n".into(),
            config: "{}".into(), enabled: true, dry_run: false, show_in_briefing: true, target_folder_id: None,
            post_process: "none".into(), post_process_model: None, interval_minutes,
            last_run_at: last_run_at.map(str::to_string), last_status: last_status.map(str::to_string), last_error: None,
            created_at: now_iso(), updated_at: now_iso(),
        }
    }

    #[test]
    fn create_list_set_enabled_delete_round_trip() {
        let mut conn = test_conn();
        let s = create(&conn, "ws1", "rss", "Example Feed", FEED).unwrap();
        assert!(s.enabled, "new sources start enabled");
        assert_eq!(s.last_run_at, None);
        let (kind, surface): (String, String) =
            conn.query_row("SELECT a.kind, k.surface FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.id=?1", [&s.id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((kind.as_str(), surface.as_str()), ("fetch_rss", "collect"), "수집 소스 = 들여오기 역할 행");

        let listed = list(&conn, "ws1").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, s.id);

        set_enabled(&conn, &s.id, false).unwrap();
        assert!(!get(&conn, &s.id).unwrap().unwrap().enabled);

        claim_seen(&conn, &s.id, "guid-1").unwrap();
        assert!(is_seen(&conn, &s.id, "guid-1").unwrap());

        delete(&mut conn, &s.id).unwrap();
        assert!(get(&conn, &s.id).unwrap().is_none());
        assert!(!is_seen(&conn, &s.id, "guid-1").unwrap(), "collect_seen must be cleaned up on delete");
    }

    /// 들여오기 역할이 아닌 행(브레인 역할)은 수집 커맨드로 보이지도, 끄거나 지우지도 못한다.
    #[test]
    fn brain_rows_are_invisible_to_the_collect_view() {
        let mut conn = test_conn();
        crate::repo::automation::def::ensure_definitions(&conn, "ws1", &now_iso()).unwrap();
        let tidy: String = conn.query_row("SELECT id FROM automations WHERE builtin_key='tidy'", [], |r| r.get(0)).unwrap();
        assert!(list(&conn, "ws1").unwrap().is_empty());
        assert!(get(&conn, &tidy).unwrap().is_none());
        assert!(matches!(set_enabled(&conn, &tidy, true), Err(AppError::NotFound(_))));
        assert!(matches!(delete(&mut conn, &tidy), Err(AppError::NotFound(_))));
    }

    #[test]
    fn create_and_update_reject_unknown_post_process_values_and_the_retired_suggest() {
        let conn = test_conn();
        for bad in ["bogus", "suggest"] {
            let err = create_with_options(
                &conn,
                CreateCollectSourceParams {
                    workspace_id: "ws1", kind: "rss", name: "A", config: FEED,
                    dry_run: false, target_folder_id: None, post_process: bad, post_process_model: None,
                    interval_minutes: None, show_in_briefing: true,
                },
            )
            .unwrap_err();
            assert!(matches!(err, AppError::Validation(_)), "{bad}");
        }
        let s = create(&conn, "ws1", "rss", "B", FEED).unwrap();
        let err = update(&conn, &s.id, UpdateCollectSourceParams { post_process: Some("suggest"), ..Default::default() }).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        for allowed in ["none", "summary"] {
            let after = update(&conn, &s.id, UpdateCollectSourceParams { post_process: Some(allowed), ..Default::default() }).unwrap();
            assert_eq!(after.post_process, allowed);
        }
    }

    /// 저장 관문이 어댑터 설정을 검증한다 — URL 없는 RSS, 루프백 URL, 모르는 어댑터는 행이 생기지 않는다.
    #[test]
    fn the_save_gate_rejects_bad_adapter_config_and_unknown_adapters() {
        let conn = test_conn();
        assert!(matches!(create(&conn, "ws1", "rss", "A", "{}"), Err(AppError::Validation(_))));
        assert!(matches!(create(&conn, "ws1", "rss", "A", r#"{"url":"http://127.0.0.1/x"}"#), Err(AppError::Validation(_))));
        assert!(matches!(create(&conn, "ws1", "mail", "A", "{}"), Err(AppError::Validation(_))));
        assert!(list(&conn, "ws1").unwrap().is_empty());
    }

    #[test]
    fn show_in_briefing_defaults_on_and_update_none_keeps_it() {
        let conn = test_conn();
        let s = create(&conn, "ws1", "rss", "A", FEED).unwrap();
        assert!(s.show_in_briefing, "새 소스는 브리핑에 표시가 기본");
        let off = update(&conn, &s.id, UpdateCollectSourceParams { show_in_briefing: Some(false), ..Default::default() }).unwrap();
        assert!(!off.show_in_briefing);
        let kept = update(&conn, &s.id, UpdateCollectSourceParams { name: Some("B"), ..Default::default() }).unwrap();
        assert!(!kept.show_in_briefing);
        assert!(!list(&conn, "ws1").unwrap()[0].show_in_briefing);
    }

    #[test]
    fn set_enabled_and_delete_reject_unknown_id() {
        let mut conn = test_conn();
        assert!(matches!(set_enabled(&conn, "nope", true), Err(AppError::NotFound(_))));
        assert!(matches!(delete(&mut conn, "nope"), Err(AppError::NotFound(_))));
    }

    /// 주기는 트리거 칸 하나에만 — 어댑터 설정의 옛 `interval_minutes` 는 빼서 주기로 옮기고, 없으면 60분, 하한 15분.
    #[test]
    fn the_interval_lives_in_the_trigger_only() {
        let conn = test_conn();
        let legacy = create(&conn, "ws1", "rss", "A", r#"{"url":"https://example.com/a.xml","interval_minutes":30}"#).unwrap();
        assert_eq!(legacy.interval_minutes, Some(30));
        assert!(!legacy.config.contains("interval_minutes"), "설정에 주기가 두 곳 남지 않는다: {}", legacy.config);
        assert_eq!(create(&conn, "ws1", "rss", "B", FEED).unwrap().interval_minutes, Some(DEFAULT_INTERVAL_MINUTES));
        let floor = create(&conn, "ws1", "rss", "C", r#"{"url":"https://example.com/c.xml","interval_minutes":5}"#).unwrap();
        assert_eq!(floor.interval_minutes, Some(MIN_INTERVAL_MINUTES));
    }

    #[test]
    fn is_due_true_when_never_run() {
        assert!(is_due(&src(None, None, None), &now_iso(), &now_iso()));
    }

    #[test]
    fn is_due_false_just_after_running_true_once_interval_elapses() {
        let s = src(Some(30), Some("2026-08-08T00:00:00.000Z"), Some("ok"));
        let boot_at = "2020-01-01T00:00:00.000Z"; // irrelevant here — not an ON_OPEN_SENTINEL source
        assert!(!is_due(&s, "2026-08-08T00:10:00.000Z", boot_at), "10min < 30min interval — not due yet");
        assert!(is_due(&s, "2026-08-08T00:30:00.000Z", boot_at), "exactly the interval — due");
        assert!(is_due(&s, "2026-08-08T01:00:00.000Z", boot_at), "well past the interval — due");
    }

    /// "창을 열 때"(ON_OPEN_SENTINEL=0) — 이번 부팅에서 아직 안 돌았으면 due, 이번 부팅 안에서 한 번 돌고 나면 같은 세션 동안은 다시 due 가 되지 않는다.
    #[test]
    fn is_due_on_open_sentinel_fires_once_per_boot() {
        let boot_at = "2026-08-30T09:00:00.000Z";
        assert!(is_due(&src(Some(ON_OPEN_SENTINEL), None, None), "2026-08-30T09:00:05.000Z", boot_at), "never run — due on boot");
        assert!(is_due(&src(Some(ON_OPEN_SENTINEL), Some("2026-08-29T12:00:00.000Z"), None), "2026-08-30T09:00:05.000Z", boot_at), "last run predates this boot — due");
        assert!(
            !is_due(&src(Some(ON_OPEN_SENTINEL), Some("2026-08-30T09:00:05.000Z"), None), "2026-08-30T18:00:00.000Z", boot_at),
            "already ran this boot — quiet for the rest of the session"
        );
    }

    #[test]
    fn is_due_true_immediately_when_last_status_is_partial_regardless_of_interval() {
        assert!(is_due(&src(Some(999_999), Some(&now_iso()), Some("partial")), &now_iso(), &now_iso()), "a partial run must be due immediately, ignoring the interval");
    }

    #[test]
    fn find_due_filters_disabled_dry_run_and_not_yet_due_sources() {
        let conn = test_conn();
        let boot_at = now_iso();
        let due_never_run = create(&conn, "ws1", "rss", "A", FEED).unwrap();
        let due_soon = create(&conn, "ws1", "rss", "B", r#"{"url":"https://example.com/b.xml","interval_minutes":30}"#).unwrap();
        record_result(&conn, &due_soon.id, "schedule", "ok", None).unwrap(); // last_run_at = now → not due yet
        let disabled = create(&conn, "ws1", "rss", "C", FEED).unwrap();
        set_enabled(&conn, &disabled.id, false).unwrap();
        let preview = create(&conn, "ws1", "rss", "D", FEED).unwrap();
        update(&conn, &preview.id, UpdateCollectSourceParams { dry_run: Some(true), ..Default::default() }).unwrap();

        let due = find_due(&conn, &now_iso(), &boot_at).unwrap();
        let due_ids: Vec<&str> = due.iter().map(|s| s.id.as_str()).collect();
        assert!(due_ids.contains(&due_never_run.id.as_str()));
        assert!(!due_ids.contains(&due_soon.id.as_str()), "just ran, interval not elapsed");
        assert!(!due_ids.contains(&disabled.id.as_str()), "disabled sources are never due");
        assert!(!due_ids.contains(&preview.id.as_str()), "dry-run sources are preview-only");
    }

    /// 0-B4 — 브레인 일시정지(기기 설정 `brain_enabled` 꺼짐)는 수집을 멈추지 않는다.
    #[test]
    fn the_brain_pause_does_not_stop_collect() {
        let conn = test_conn();
        let mut e = std::collections::BTreeMap::new();
        e.insert("brain_enabled".to_string(), json!(false));
        let mut c2 = conn;
        crate::repo::settings::set(&mut c2, &e).unwrap();
        let s = create(&c2, "ws1", "rss", "A", FEED).unwrap();
        assert!(find_due(&c2, &now_iso(), &now_iso()).unwrap().iter().any(|d| d.id == s.id));
    }

    /// 수집 소스만 있는 노트북에 부팅 재시드가 브레인 기본 역할을 심지 않는다(브레인 첫 켜기 카드가 그대로 — W6).
    #[test]
    fn reseed_does_not_give_a_collect_only_notebook_brain_roles() {
        let conn = test_conn();
        create(&conn, "ws1", "rss", "A", FEED).unwrap();
        crate::repo::automation::def::reseed_builtins(&conn, &now_iso()).unwrap();
        let brain: i64 = conn
            .query_row("SELECT COUNT(*) FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id='ws1' AND k.surface='brain'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(brain, 0);
    }

    #[test]
    fn create_and_update_preserve_the_on_open_sentinel_without_clamping_it_up() {
        let conn = test_conn();
        let s = create_with_options(
            &conn,
            CreateCollectSourceParams {
                workspace_id: "ws1", kind: "rss", name: "On-open", config: FEED,
                dry_run: false, target_folder_id: None, post_process: "none", post_process_model: None,
                interval_minutes: Some(ON_OPEN_SENTINEL), show_in_briefing: true,
            },
        )
        .unwrap();
        assert_eq!(s.interval_minutes, Some(ON_OPEN_SENTINEL), "0 must survive create, not clamp up to MIN_INTERVAL_MINUTES");
        let trig: String = conn.query_row("SELECT trigger_json FROM automations WHERE id=?1", [&s.id], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&trig).unwrap(), json!({ "on_open": true }));

        let updated = update(&conn, &s.id, UpdateCollectSourceParams { interval_minutes: Some(Some(ON_OPEN_SENTINEL)), ..Default::default() }).unwrap();
        assert_eq!(updated.interval_minutes, Some(ON_OPEN_SENTINEL));
        let clamped = update(&conn, &s.id, UpdateCollectSourceParams { interval_minutes: Some(Some(5)), ..Default::default() }).unwrap();
        assert_eq!(clamped.interval_minutes, Some(MIN_INTERVAL_MINUTES));
    }

    /// 상태·오류는 마지막 실행 기록에서 — 빈 지난 실행은 지워지고 마지막 한 행만 남는다.
    #[test]
    fn record_result_stores_status_and_error_in_the_run_history() {
        let conn = test_conn();
        let s = create(&conn, "ws1", "rss", "A", FEED).unwrap();
        record_result(&conn, &s.id, "schedule", "error", Some("boom")).unwrap();
        let after = get(&conn, &s.id).unwrap().unwrap();
        assert_eq!(after.last_status.as_deref(), Some("error"));
        assert_eq!(after.last_error.as_deref(), Some("boom"));
        assert!(after.last_run_at.is_some());
        record_result(&conn, &s.id, "manual", "ok", None).unwrap();
        let after = get(&conn, &s.id).unwrap().unwrap();
        assert_eq!((after.last_status.as_deref(), after.last_error.as_deref()), (Some("ok"), None));
        let runs: i64 = conn.query_row("SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1", [&s.id], |r| r.get(0)).unwrap();
        assert_eq!(runs, 1, "되돌릴 것 없는 지난 실행은 쌓이지 않는다");
    }

    #[test]
    fn seen_guids_returns_only_the_seen_subset_for_this_source() {
        let conn = test_conn();
        let source = create(&conn, "ws1", "rss", "A", FEED).unwrap();
        let other_source = create(&conn, "ws1", "rss", "B", FEED).unwrap();
        claim_seen(&conn, &source.id, "g1").unwrap();
        claim_seen(&conn, &source.id, "g2").unwrap();
        claim_seen(&conn, &other_source.id, "g3").unwrap();
        let requested = vec!["g1".to_string(), "g2".to_string(), "g3".to_string(), "g4".to_string()];
        let seen = seen_guids(&conn, &source.id, &requested).unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen.contains("g1") && seen.contains("g2"));
        assert!(!seen.contains("g3"), "guid seen under a different source must not match");
        assert!(seen_guids(&conn, &source.id, &[]).unwrap().is_empty());
    }

    #[test]
    fn claim_seen_is_atomic_and_only_the_first_claim_succeeds() {
        let conn = test_conn();
        let source = create(&conn, "ws1", "rss", "A", FEED).unwrap();
        assert!(claim_seen(&conn, &source.id, "guid-1").unwrap());
        assert!(!claim_seen(&conn, &source.id, "guid-1").unwrap());
        assert!(is_seen(&conn, &source.id, "guid-1").unwrap());
        release_seen_claim(&conn, &source.id, "guid-1").unwrap();
        assert!(!is_seen(&conn, &source.id, "guid-1").unwrap());
    }

    /// 노트북 삭제(repo::workspaces::delete)가 그 노트북의 들여오기 역할과 seen 기록까지 지운다(FK CASCADE). 실제 앱 연결(db::bootstrap → FK ON)로 확인.
    #[test]
    fn deleting_a_notebook_cascades_to_its_collect_sources_and_seen() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let gone = crate::repo::workspaces::create(&mut conn, "지울 노트북").unwrap();
        let keep_ws: String = conn.query_row("SELECT id FROM workspaces WHERE id <> ?1 LIMIT 1", params![gone.id], |r| r.get(0)).unwrap();
        let doomed = create(&conn, &gone.id, "rss", "Gone Feed", FEED).unwrap();
        let kept = create(&conn, &keep_ws, "rss", "Kept Feed", FEED).unwrap();
        claim_seen(&conn, &doomed.id, "g1").unwrap();
        claim_seen(&conn, &kept.id, "g1").unwrap();

        crate::repo::workspaces::delete(&mut conn, dir.path(), &gone.id).unwrap();

        assert!(get(&conn, &doomed.id).unwrap().is_none(), "source must die with its notebook");
        assert!(!is_seen(&conn, &doomed.id, "g1").unwrap(), "its seen rows must go too");
        assert!(get(&conn, &kept.id).unwrap().is_some(), "other notebooks' sources are untouched");
        assert!(is_seen(&conn, &kept.id, "g1").unwrap());
    }
}
