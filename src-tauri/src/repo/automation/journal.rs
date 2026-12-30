// repo/automation/journal.rs — 되돌리기 저널(PLAN-2026-10-28-second-brain-M1 §2 W6, R14). 사다리 없음.
//
// `plan_apply` 가 쓰기 하나를 적용할 때마다 **같은 트랜잭션 안에서** 사전 이미지(`pre`)와 사후 상태 해시를 남긴다 — 수동 계획
// (`ai_apply_plan`, ⚠️ I5)도 같다. `run_id` 는 실행 id(워커) 또는 execution id(수동 계획). 90일 뒤 만료(GRILL-11-02 Q13).
// 되돌리기는 **역순**으로, 항목마다 **현재 상태 해시 == 쓴 직후 해시**일 때만 한다 — 그 사이 사람이 고친 것은 건드리지 않고 건너뛰어
// 보고한다. 영구 삭제돼 없는 것은 "복원 불가"로 센다. 이동을 되돌려 노트가 원천 폴더로 돌아가면 원장에서 뺀다 — 다음 실행이 다시
// 정돈한다(L1 ⓕ, PLAN-2026-11-02-brain-longevity — 예전엔 원장에 남겨 다시 처리하지 않았다).
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::plan_apply::AiPlanActionPayload;
use crate::repo::{fts, note_tags, notes, sections};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// 저널 보관 기간(일) — 월간 보고서 창보다 길게(GRILL-11-02 Q13, L1 ⓗ).
pub const JOURNAL_RETENTION_DAYS: i64 = 90;

fn sha(v: &Value) -> String {
    hex::encode(Sha256::digest(serde_json::to_string(v).unwrap_or_default().as_bytes()))
}

fn meta_fields(p: &AiPlanActionPayload) -> Vec<&'static str> {
    let mut t = vec![];
    if p.title.is_some() { t.push("title"); }
    if p.tags.is_some() { t.push("tags"); }
    if p.status.is_some() { t.push("status"); }
    if p.year.is_some() || p.month.is_some() || p.day.is_some() || p.start_time.is_some() || p.end_time.is_some() { t.push("date"); }
    if p.region.is_some() { t.push("region"); }
    if p.lat.is_some() || p.lng.is_some() { t.push("geo"); }
    t
}

/// 노트 메타의 지금 모습(되돌릴 수 있는 칸 전부).
fn meta_now(conn: &Connection, note_id: &str) -> AppResult<Value> {
    let row = conn
        .query_row(
            "SELECT n.title, n.status, n.region, n.lat, n.lng,
                    (SELECT year FROM note_dates d WHERE d.note_id=n.id AND d.position=0),
                    (SELECT month FROM note_dates d WHERE d.note_id=n.id AND d.position=0),
                    (SELECT day FROM note_dates d WHERE d.note_id=n.id AND d.position=0),
                    (SELECT start_time FROM note_dates d WHERE d.note_id=n.id AND d.position=0),
                    (SELECT end_time FROM note_dates d WHERE d.note_id=n.id AND d.position=0)
             FROM notes n WHERE n.id=?1",
            [note_id],
            |r| {
                Ok(json!({
                    "title": r.get::<_, String>(0)?, "status": r.get::<_, Option<String>>(1)?, "region": r.get::<_, Option<String>>(2)?,
                    "lat": r.get::<_, Option<f64>>(3)?, "lng": r.get::<_, Option<f64>>(4)?,
                    "year": r.get::<_, Option<i64>>(5)?, "month": r.get::<_, Option<i64>>(6)?, "day": r.get::<_, Option<i64>>(7)?,
                    "start_time": r.get::<_, Option<String>>(8)?, "end_time": r.get::<_, Option<String>>(9)?,
                }))
            },
        )
        .optional()
        .map_err(dberr)?
        .unwrap_or(Value::Null);
    let mut tags = note_tags::tag_names(conn, note_id)?;
    tags.sort();
    let mut v = row;
    if let Some(o) = v.as_object_mut() {
        o.insert("tags".into(), json!(tags));
    }
    Ok(v)
}

fn meta_subset(all: &Value, touched: &[Value]) -> Value {
    let keys: Vec<&str> = touched
        .iter()
        .filter_map(Value::as_str)
        .flat_map(|t| match t {
            "title" => vec!["title"],
            "tags" => vec!["tags"],
            "status" => vec!["status"],
            "date" => vec!["year", "month", "day", "start_time", "end_time"],
            "region" => vec!["region"],
            "geo" => vec!["lat", "lng"],
            _ => vec![],
        })
        .collect();
    let mut out = serde_json::Map::new();
    for k in keys {
        out.insert(k.to_string(), all.get(k).cloned().unwrap_or(Value::Null));
    }
    Value::Object(out)
}

fn note_content(conn: &Connection, note_id: &str) -> AppResult<Value> {
    let title: Option<String> = conn.query_row("SELECT title FROM notes WHERE id=?1", [note_id], |r| r.get(0)).optional().map_err(dberr)?;
    let mut stmt = conn.prepare("SELECT body_md FROM sections WHERE note_id=?1 ORDER BY position").map_err(dberr)?;
    let bodies = stmt.query_map([note_id], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(json!({ "title": title, "bodies": bodies }))
}

fn section_body(conn: &Connection, section_id: &str) -> Option<String> {
    conn.query_row("SELECT body_md FROM sections WHERE id=?1", [section_id], |r| r.get(0)).ok()
}

/// 쓰기 **전** 사전 이미지.
pub fn snapshot(conn: &Connection, kind: &str, p: &AiPlanActionPayload) -> AppResult<Value> {
    let note = p.note_id.as_deref().unwrap_or("");
    Ok(match kind {
        "move_note" => json!({ "folder_id": conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [note], |r| r.get::<_, String>(0)).optional().map_err(dberr)? }),
        "append_to_section" | "update_section" | "todo_toggle" => {
            let sid = p.section_id.as_deref().unwrap_or("");
            let origin: Option<String> = conn.query_row("SELECT ai_origin FROM sections WHERE id=?1", [sid], |r| r.get(0)).optional().map_err(dberr)?.flatten();
            json!({ "body_md": section_body(conn, sid), "ai_origin": origin })
        }
        "set_meta" => meta_now(conn, note)?,
        "link_notes" => {
            let existing: bool = conn
                .query_row("SELECT 1 FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", params![note, p.to_note_id.as_deref().unwrap_or("")], |_| Ok(true))
                .optional()
                .map_err(dberr)?
                .unwrap_or(false);
            json!({ "existing": existing })
        }
        "update_note" => {
            let first: Option<(String, String)> = conn.query_row("SELECT id, body_md FROM sections WHERE note_id=?1 ORDER BY position LIMIT 1", [note], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)?;
            json!({ "title": conn.query_row("SELECT title FROM notes WHERE id=?1", [note], |r| r.get::<_, String>(0)).optional().map_err(dberr)?, "section_id": first.as_ref().map(|f| f.0.clone()), "body_md": first.map(|f| f.1) })
        }
        "merge_notes" => json!({ "sources": p.source_note_ids.clone().unwrap_or_default() }),
        _ => json!({}),
    })
}

/// 쓰기 **후**의 상태 — 해시의 재료이자(되돌리기에서) "사람이 그 뒤에 손댔나"의 기준.
fn state(conn: &Connection, kind: &str, note_id: &str, post: &Value) -> AppResult<Value> {
    Ok(match kind {
        "move_note" => json!(conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [note_id], |r| r.get::<_, String>(0)).optional().map_err(dberr)?),
        "append_to_section" | "update_section" | "append_section" | "todo_toggle" => {
            let sid = post.get("section_id").and_then(Value::as_str).unwrap_or("");
            json!(section_body(conn, sid))
        }
        "set_meta" => meta_subset(&meta_now(conn, note_id)?, post.get("touched").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])),
        "link_notes" | "add_link" => {
            let aid = post.get("attachment_id").and_then(Value::as_str).unwrap_or("");
            json!(conn.query_row("SELECT 1 FROM attachments WHERE id=?1", [aid], |_| Ok(true)).optional().map_err(dberr)?.unwrap_or(false))
        }
        "create_note" | "merge_notes" | "update_note" => note_content(conn, note_id)?,
        "add_date" => {
            let did = post.get("date_id").and_then(Value::as_str).unwrap_or("");
            json!(conn.query_row("SELECT 1 FROM note_dates WHERE id=?1", [did], |_| Ok(true)).optional().map_err(dberr)?.unwrap_or(false))
        }
        "delete_note" => json!(conn.query_row("SELECT deleted_at IS NOT NULL FROM notes WHERE id=?1", [note_id], |r| r.get::<_, bool>(0)).optional().map_err(dberr)?),
        _ => Value::Null,
    })
}

fn next_seq(conn: &Connection, run_id: &str) -> AppResult<i64> {
    conn.query_row("SELECT COALESCE(MAX(seq), 0) + 1 FROM automation_journal WHERE run_id=?1", [run_id], |r| r.get(0)).map_err(dberr)
}

/// 쓰기 직후 저널 한 줄. `pre` 는 `snapshot` 이 쓰기 전에 읽은 값. 이미 있는 링크처럼 아무것도 바뀌지 않은 쓰기는 남기지 않는다.
pub fn record(tx: &Transaction<'_>, run_id: &str, kind: &str, note_id: &str, p: &AiPlanActionPayload, pre: Value, now: &str) -> AppResult<()> {
    if kind == "link_notes" && pre.get("existing").and_then(Value::as_bool) == Some(true) {
        return Ok(());
    }
    let mut section_id = p.section_id.clone();
    let mut post = json!({});
    match kind {
        "move_note" => post["folder_id"] = json!(tx.query_row("SELECT folder_id FROM notes WHERE id=?1", [note_id], |r| r.get::<_, String>(0)).ok()),
        "append_section" => {
            let sid: Option<String> = tx.query_row("SELECT id FROM sections WHERE note_id=?1 ORDER BY position DESC LIMIT 1", [note_id], |r| r.get(0)).ok();
            post["section_id"] = json!(sid);
            section_id = sid;
        }
        "append_to_section" | "update_section" | "todo_toggle" => post["section_id"] = json!(p.section_id),
        // W9 챗 쓰기 묶음 — 방금 넣은 행(같은 트랜잭션, 맨 뒤 position).
        "add_link" => post["attachment_id"] = json!(tx.query_row("SELECT id FROM attachments WHERE note_id=?1 AND kind='link' AND url=?2 ORDER BY position DESC LIMIT 1", params![note_id, p.url.as_deref().unwrap_or("")], |r| r.get::<_, String>(0)).ok()),
        "add_date" => post["date_id"] = json!(tx.query_row("SELECT id FROM note_dates WHERE note_id=?1 ORDER BY position DESC LIMIT 1", [note_id], |r| r.get::<_, String>(0)).ok()),
        "set_meta" => {
            post["touched"] = json!(meta_fields(p));
            post["tags"] = meta_now(tx, note_id)?.get("tags").cloned().unwrap_or(Value::Null);
        }
        "link_notes" => post["attachment_id"] = json!(tx.query_row("SELECT id FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2 ORDER BY position DESC LIMIT 1", params![note_id, p.to_note_id.as_deref().unwrap_or("")], |r| r.get::<_, String>(0)).ok()),
        _ => {}
    }
    let after = sha(&state(tx, kind, note_id, &post)?);
    tx.execute(
        "INSERT INTO automation_journal(run_id, seq, kind, note_id, section_id, before_json, after_hash, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![run_id, next_seq(tx, run_id)?, kind, note_id, section_id, json!({ "pre": pre, "post": post }).to_string(), after, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 노트 변화 트리거(X2, `roles::event_scan`)의 자기 흡수 — `since` 이후(같은 순간 포함) **브레인 자동화**(surface='brain' 실행 — 챗 계획·수집은 아님)가 이 노트에 한
/// `event` 종류의 쓰기 중 가장 최근 것이 **아직 서 있나**(지금 상태 해시 == 쓴 직후 해시 — 되돌리기와 같은 판정). 서 있으면 지금 모습은 자동화가 만든 것이라 이벤트가 아니다.
/// 그 뒤 사람이 같은 곳을 고쳤으면 해시가 달라 false(사람 변화로 본다). 종류: edit = 본문·제목 쓰기 · tag/status = 그 칸을 건드린 set_meta · moved = move_note.
pub(crate) fn automation_write_stands(conn: &Connection, note_id: &str, event: &str, since: &str) -> AppResult<bool> {
    const BODY: [&str; 7] = ["create_note", "update_note", "append_section", "append_to_section", "update_section", "todo_toggle", "merge_notes"];
    let mut stmt = conn
        .prepare(
            "SELECT j.kind, j.before_json, j.after_hash, j.section_id FROM automation_journal j JOIN automation_runs r ON r.id=j.run_id JOIN automations a ON a.id=r.automation_id
             JOIN automation_kinds k ON k.id=a.kind WHERE k.surface='brain' AND j.note_id=?1 AND j.at >= ?2 ORDER BY j.at DESC, j.seq DESC",
        )
        .map_err(dberr)?;
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, Value, Option<String>, Option<String>)> = stmt
        .query_map(params![note_id, since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?
        .into_iter()
        .map(|(k, b, a, s)| (k, b.as_deref().and_then(|b| serde_json::from_str::<Value>(b).ok()).unwrap_or(Value::Null), a, s))
        .collect();
    let relevant = |kind: &str, post: &Value| {
        let touched = |f: &str| post.get("touched").and_then(Value::as_array).is_some_and(|a| a.iter().any(|t| t.as_str() == Some(f)));
        match event {
            "edit" => BODY.contains(&kind) || (kind == "set_meta" && touched("title")),
            "tag" => kind == "set_meta" && touched("tags"),
            "status" => kind == "set_meta" && touched("status"),
            "moved" => kind == "move_note",
            _ => false,
        }
    };
    let Some((kind, before, after, _)) = rows.iter().find(|(k, b, ..)| relevant(k, &b["post"])) else { return Ok(false) };
    let Some(h) = after.as_deref().filter(|h| !h.is_empty()) else { return Ok(false) };
    if h != sha(&state(conn, kind, note_id, &before["post"])?) {
        return Ok(false);
    }
    // 고치기(edit)는 섹션 단위로도 — 그 사이 자동화가 쓴 섹션 **밖의** 섹션이 바뀌었으면 사람 변화가 섞였다(흡수 안 함). 노트 전체 쓰기(만들기·합치기)는 섹션을 가리지 않는다.
    if event == "edit" && !rows.iter().any(|(k, ..)| matches!(k.as_str(), "create_note" | "merge_notes")) {
        let mine: Vec<String> = rows
            .iter()
            .filter(|(k, b, ..)| relevant(k, &b["post"]))
            .filter_map(|(_, b, _, s)| s.clone().or_else(|| b["pre"]["section_id"].as_str().map(str::to_string)))
            .collect();
        let other: bool = conn
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM sections WHERE note_id=?1 AND updated_at >= ?2 AND id NOT IN (SELECT value FROM json_each(?3)))",
                params![note_id, since, serde_json::to_string(&mine).unwrap_or_else(|_| "[]".into())],
                |r| r.get(0),
            )
            .map_err(dberr)?;
        if other {
            return Ok(false);
        }
    }
    Ok(true)
}

/// 엔진 수준 기록(씨앗 등 plan_apply 밖의 쓰기). 해시는 의미가 없어 빈 문자열 — 충돌 판정이 없다.
pub fn record_raw(conn: &Connection, run_id: &str, kind: &str, note_id: &str, pre: Value, now: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO automation_journal(run_id, seq, kind, note_id, section_id, before_json, after_hash, at) VALUES (?1, ?2, ?3, ?4, NULL, ?5, '', ?6)",
        params![run_id, next_seq(conn, run_id)?, kind, note_id, json!({ "pre": pre, "post": {} }).to_string(), now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 자동화가 노트를 휴지통으로 보냈다(빈 노트 — token-economy E1). 쓴 **뒤** 부른다: 사후 해시가 진짜 상태라 되돌리기가 복구한다.
pub fn record_trash(conn: &Connection, run_id: &str, note_id: &str, now: &str) -> AppResult<()> {
    let after = sha(&state(conn, "delete_note", note_id, &Value::Null)?);
    conn.execute(
        "INSERT INTO automation_journal(run_id, seq, kind, note_id, section_id, before_json, after_hash, at) VALUES (?1, ?2, 'delete_note', ?3, NULL, ?4, ?5, ?6)",
        params![run_id, next_seq(conn, run_id)?, note_id, json!({ "pre": { "deleted": false }, "post": {} }).to_string(), after, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 보관 기간(90일)이 지난 저널을 지운다. 반환: 지운 줄 수.
pub fn expire(conn: &Connection, now: &str) -> AppResult<usize> {
    let Some(cutoff) = cutoff_iso(now, JOURNAL_RETENTION_DAYS) else { return Ok(0) };
    // 한 문장으로 — 예전엔 전 행을 읽어(`at` 이 큰 before_json 뒤라 오버플로 페이지까지) Rust 에서 판정하고 줄마다 autocommit DELETE 했다.
    // ponytail: `at` 단독 색인 없음(idx 는 (note_id, at)) → 전체 스캔. 하루 한 번·보존 90일(JOURNAL_RETENTION_DAYS)이라 표가 작다. 실측으로 느려지면 마이그레이션으로 idx(at).
    conn.execute("DELETE FROM automation_journal WHERE at < ?1", [cutoff]).map_err(dberr)
}

/// 보관 기한 경계를 `util::now_iso` 와 같은 고정 형식(`YYYY-MM-DDTHH:MM:SS.mmmZ`, UTC)으로 — 저널·격리 캐시·개선 로그의 `at` 은 모두
/// 이 형식으로 쓰이므로 문자열 비교가 시간 순서와 같다. ponytail: `at` 색인이 없어 저널·캐시는 여전히 표를 한 번 훑는다 — 워커가
/// 하루 한 번만 부르므로 둔다(`automation::housekeeping`). 커지면 `at` 색인 마이그레이션.
pub(crate) fn cutoff_iso(now: &str, days: i64) -> Option<String> {
    let n = DateTime::parse_from_rfc3339(now).ok()?.with_timezone(&Utc);
    Some((n - Duration::days(days)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

/// 개선 로그 보관 — 180일 또는 최근 5만 행(specs/db/schemas/automation.sql). 지금까지 아무도 지우지 않았다.
pub const EVENTS_RETENTION_DAYS: i64 = 180;
pub const EVENTS_MAX_ROWS: i64 = 50_000;

pub fn expire_events(conn: &Connection, now: &str) -> AppResult<usize> {
    let Some(cutoff) = cutoff_iso(now, EVENTS_RETENTION_DAYS) else { return Ok(0) };
    let old = conn.execute("DELETE FROM automation_events WHERE at < ?1", [cutoff]).map_err(dberr)?;
    let over = conn
        .execute(
            "DELETE FROM automation_events WHERE id IN (SELECT id FROM automation_events ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?1)",
            [EVENTS_MAX_ROWS],
        )
        .map_err(dberr)?;
    Ok(old + over)
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct UndoSkip {
    pub note_id: Option<String>,
    pub kind: String,
    /// `conflict`(그 뒤 사람이 고침) · `unrestorable`(영구 삭제 등) · `cannot`(되돌릴 수 없는 상태)
    pub reason: String,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct UndoReport {
    pub undone: usize,
    pub conflicts: usize,
    pub unrestorable: usize,
    pub skipped: Vec<UndoSkip>,
}

struct Entry {
    seq: i64,
    kind: String,
    note_id: Option<String>,
    section_id: Option<String>,
    pre: Value,
    post: Value,
    after_hash: String,
}

fn load_entries(conn: &Connection, run_id: &str) -> AppResult<Vec<Entry>> {
    let mut stmt = conn.prepare("SELECT seq, kind, note_id, section_id, before_json, after_hash FROM automation_journal WHERE run_id=?1 ORDER BY seq DESC").map_err(dberr)?;
    let rows = stmt
        .query_map([run_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(5)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(rows
        .into_iter()
        .map(|(seq, kind, note_id, section_id, before, after)| {
            let v: Value = before.and_then(|b| serde_json::from_str(&b).ok()).unwrap_or(Value::Null);
            Entry { seq, kind, note_id, section_id, pre: v.get("pre").cloned().unwrap_or(Value::Null), post: v.get("post").cloned().unwrap_or(Value::Null), after_hash: after.unwrap_or_default() }
        })
        .collect())
}

enum Outcome {
    Done,
    Conflict,
    Unrestorable,
    Cannot,
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

fn undo_one(conn: &mut Connection, e: &Entry, now: &str) -> AppResult<Outcome> {
    let note_id = e.note_id.as_deref().unwrap_or("");
    let note_exists = |c: &Connection| c.query_row("SELECT 1 FROM notes WHERE id=?1", [note_id], |_| Ok(true)).optional().map(|o| o.is_some()).unwrap_or(false);
    // 씨앗 기록은 해시가 없다 — 바로 되돌린다.
    match e.kind.as_str() {
        "seed_put" => {
            conn.execute("DELETE FROM automation_seeds WHERE note_id=?1 AND automation_id=?2", params![note_id, s(&e.pre, "automation_id").unwrap_or_default()]).map_err(dberr)?;
            return Ok(Outcome::Done);
        }
        // 주제 병합이 남는 쪽에 더한 별명(L7) — 그 키들만 뺀다.
        "alias_add" => {
            for k in e.pre.get("alias_keys").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                conn.execute("DELETE FROM automation_topic_aliases WHERE topic_note_id=?1 AND alias_key=?2", params![note_id, k]).map_err(dberr)?;
            }
            return Ok(Outcome::Done);
        }
        "seed_delete" => {
            conn.execute(
                "INSERT OR IGNORE INTO automation_seeds(automation_id, note_id, hint_key, hint_label, suspicious, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![s(&e.pre, "automation_id").unwrap_or_default(), note_id, s(&e.pre, "hint_key").unwrap_or_default(), s(&e.pre, "hint_label").unwrap_or_default(), e.pre.get("suspicious").and_then(Value::as_i64).unwrap_or(0), now],
            )
            .map_err(dberr)?;
            return Ok(Outcome::Done);
        }
        _ => {}
    }
    if !note_exists(conn) {
        return Ok(Outcome::Unrestorable);
    }
    // 휴지통 노트의 본문은 고쳐 쓸 수 없다(섹션 쓰기가 거절한다) — 복원 불가로 세고 다음 줄로(레드팀 U1).
    if matches!(e.kind.as_str(), "append_to_section" | "update_section" | "todo_toggle" | "append_section" | "update_note")
        && conn.query_row("SELECT deleted_at IS NOT NULL FROM notes WHERE id=?1", [note_id], |r| r.get::<_, bool>(0)).map_err(dberr)?
    {
        return Ok(Outcome::Unrestorable);
    }
    // 현재 상태가 쓴 직후와 같을 때만(R14) — 다르면 사람이 그 뒤에 고친 것이다.
    if sha(&state(conn, &e.kind, note_id, &e.post)?) != e.after_hash {
        return Ok(Outcome::Conflict);
    }
    match e.kind.as_str() {
        "move_note" => {
            let Some(folder) = s(&e.pre, "folder_id") else { return Ok(Outcome::Cannot) };
            if conn.query_row("SELECT 1 FROM folders WHERE id=?1", [&folder], |_| Ok(true)).optional().map_err(dberr)?.is_none() {
                return Ok(Outcome::Unrestorable);
            }
            let tx = conn.transaction().map_err(dberr)?;
            tx.execute("UPDATE notes SET folder_id=?1, updated_at=?2 WHERE id=?3", params![folder, now, note_id]).map_err(dberr)?;
            fts::fts_upsert(&tx, note_id)?;
            tx.commit().map_err(dberr)?;
            // 관문(`notes::update` → `signals::on_note_moved`)을 지나지 않는 폴더 복원 — 원장 풀기를 여기서도 한다(L1 ⓕ).
            if let Err(e) = super::runs::ledger_release_if_source(conn, note_id, &folder, now) {
                crate::diag::warn("automation", "ledger_release_failed", e.code().to_string());
            }
        }
        "set_meta" => {
            let tx = conn.transaction().map_err(dberr)?;
            for t in e.post.get("touched").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                match t {
                    "title" => {
                        tx.execute("UPDATE notes SET title=?1 WHERE id=?2", params![s(&e.pre, "title").unwrap_or_default(), note_id]).map_err(dberr)?;
                    }
                    "tags" => {
                        let tags: Vec<String> = e.pre.get("tags").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
                        // 되돌리기는 사람의 행동이다 — 태그를 빼도 override_tag 신호가 아니다.
                        note_tags::replace_note_tags_quiet(&tx, note_id, &tags)?;
                    }
                    "status" => {
                        tx.execute("UPDATE notes SET status=?1 WHERE id=?2", params![s(&e.pre, "status"), note_id]).map_err(dberr)?;
                    }
                    "date" => {
                        let i = |k: &str| e.pre.get(k).and_then(Value::as_i64);
                        tx.execute(
                            "UPDATE note_dates SET year=?1, month=?2, day=?3, start_time=?4, end_time=?5 WHERE note_id=?6 AND position=0",
                            params![i("year"), i("month"), i("day"), s(&e.pre, "start_time"), s(&e.pre, "end_time"), note_id],
                        )
                        .map_err(dberr)?;
                        notes::dates::project_primary(&tx, note_id)?;
                    }
                    "region" => notes::write_region(&tx, note_id, s(&e.pre, "region"))?,
                    "geo" => notes::write_location(&tx, note_id, e.pre.get("lat").and_then(Value::as_f64), e.pre.get("lng").and_then(Value::as_f64))?,
                    _ => {}
                }
            }
            tx.execute("UPDATE notes SET updated_at=?1 WHERE id=?2", params![now, note_id]).map_err(dberr)?;
            fts::fts_upsert(&tx, note_id)?;
            tx.commit().map_err(dberr)?;
        }
        "append_to_section" | "update_section" | "todo_toggle" => {
            let sid = s(&e.post, "section_id").unwrap_or_default();
            let tx = conn.transaction().map_err(dberr)?;
            sections::write_body_tx(&tx, note_id, &sid, &s(&e.pre, "body_md").unwrap_or_default(), now)?;
            tx.execute("UPDATE sections SET ai_origin=?1 WHERE id=?2", params![s(&e.pre, "ai_origin"), sid]).map_err(dberr)?;
            fts::fts_upsert(&tx, note_id)?;
            tx.commit().map_err(dberr)?;
        }
        "append_section" => {
            let sid = s(&e.post, "section_id").unwrap_or_default();
            if sections::delete(conn, &sid).is_err() {
                return Ok(Outcome::Cannot); // 노트의 유일한 섹션이라 지울 수 없다
            }
            conn.execute("DELETE FROM automation_section_roles WHERE section_id=?1", [&sid]).map_err(dberr)?;
        }
        "add_date" => {
            notes::dates::date_remove(conn, &s(&e.post, "date_id").unwrap_or_default())?;
        }
        "link_notes" | "add_link" => {
            let aid = s(&e.post, "attachment_id").unwrap_or_default();
            // 내부 링크를 되돌리면 같은 대상의 note:// 출처도 빠진다(지식 봉투 K1 — 출처와 링크는 한 경로).
            let to: Option<String> = conn.query_row("SELECT url FROM attachments WHERE id=?1 AND kind='internal'", [&aid], |r| r.get(0)).optional().map_err(dberr)?.flatten();
            conn.execute("DELETE FROM attachments WHERE id=?1", [&aid]).map_err(dberr)?;
            if let Some(to) = to {
                crate::repo::knowledge::uncite_note(conn, note_id, &to)?;
            }
        }
        "create_note" => {
            conn.execute("DELETE FROM automation_section_roles WHERE section_id IN (SELECT id FROM sections WHERE note_id=?1)", [note_id]).map_err(dberr)?;
            notes::delete(conn, note_id)?;
        }
        "merge_notes" => {
            notes::delete(conn, note_id)?;
            for src in e.pre.get("sources").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                if conn.query_row("SELECT 1 FROM notes WHERE id=?1", [src], |_| Ok(true)).optional().map_err(dberr)?.is_some() {
                    notes::restore(conn, src)?;
                }
            }
        }
        "update_note" => {
            let tx = conn.transaction().map_err(dberr)?;
            tx.execute("UPDATE notes SET title=?1, updated_at=?2 WHERE id=?3", params![s(&e.pre, "title").unwrap_or_default(), now, note_id]).map_err(dberr)?;
            if let Some(sid) = s(&e.pre, "section_id") {
                sections::write_body_tx(&tx, note_id, &sid, &s(&e.pre, "body_md").unwrap_or_default(), now)?;
            }
            fts::fts_upsert(&tx, note_id)?;
            tx.commit().map_err(dberr)?;
        }
        "delete_note" => {
            notes::restore(conn, note_id)?;
        }
        _ => return Ok(Outcome::Cannot),
    }
    Ok(Outcome::Done)
}

/// 실행 하나를 되돌린다(역순). `note_ids` 가 있으면 그 노트의 줄만(부분 되돌리기). 되돌린 줄은 저널에서 지운다.
pub fn undo(conn: &mut Connection, run_id: &str, note_ids: Option<&[String]>, now: &str) -> AppResult<UndoReport> {
    let entries = load_entries(conn, run_id)?;
    if entries.is_empty() {
        return Err(AppError::NotFound(format!("nothing to undo for run: {run_id}")));
    }
    let mut report = UndoReport::default();
    for e in &entries {
        if let Some(only) = note_ids {
            if !e.note_id.as_deref().is_some_and(|n| only.iter().any(|o| o == n)) {
                continue;
            }
        }
        let skip = |report: &mut UndoReport, reason: &str| report.skipped.push(UndoSkip { note_id: e.note_id.clone(), kind: e.kind.clone(), reason: reason.into() });
        // 한 줄의 고장이 나머지 되돌리기를 막지 않는다 — 그 줄은 복원 불가로 세고 저널에 남긴다(레드팀 U1).
        let outcome = undo_one(conn, e, now).unwrap_or_else(|err| {
            crate::diag::warn("automation", "undo_line_failed", format!("{}: {}", e.kind, err.code()));
            Outcome::Unrestorable
        });
        match outcome {
            Outcome::Done => {
                conn.execute("DELETE FROM automation_journal WHERE run_id=?1 AND seq=?2", params![run_id, e.seq]).map_err(dberr)?;
                report.undone += 1;
            }
            Outcome::Conflict => {
                report.conflicts += 1;
                skip(&mut report, "conflict");
            }
            Outcome::Unrestorable => {
                report.unrestorable += 1;
                skip(&mut report, "unrestorable");
            }
            Outcome::Cannot => skip(&mut report, "cannot"),
        }
    }
    // 실행 기록: 남은 줄이 없으면 '되돌림'으로 표시하고, 개선 로그에 `undo`(숫자만)를 남긴다.
    let remaining: i64 = conn.query_row("SELECT COUNT(*) FROM automation_journal WHERE run_id=?1", [run_id], |r| r.get(0)).map_err(dberr)?;
    let automation: Option<String> = conn.query_row("SELECT automation_id FROM automation_runs WHERE id=?1", [run_id], |r| r.get(0)).optional().map_err(dberr)?;
    if let Some(aid) = automation {
        if remaining == 0 && report.undone > 0 {
            conn.execute("UPDATE automation_runs SET status='undone' WHERE id=?1", [run_id]).map_err(dberr)?;
        }
        super::runs::log_event(conn, &aid, Some(run_id), "undo", None, Some(if note_ids.is_some() { "partial" } else { "full" }), None, Some(&json!({ "undone": report.undone, "conflicts": report.conflicts, "unrestorable": report.unrestorable })), now);
    }
    Ok(report)
}

/// 이 실행의 되돌릴 수 있는 줄 수(화면의 "이 실행 되돌리기" 활성 판정용).
pub fn pending_count(conn: &Connection, run_id: &str) -> AppResult<i64> {
    conn.query_row("SELECT COUNT(*) FROM automation_journal WHERE run_id=?1", [run_id], |r| r.get(0)).map_err(dberr)
}

/// 노트 하나가 한 실행에서 겪은 일 — 저널 줄을 노트 단위로 접은 것(PLAN-2026-11-10-brain-roles W2, 감사 F5). 본문·섹션 내용은 싣지 않는다.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct NoteChange {
    pub run_id: String,
    /// 이 노트의 가장 마지막 저널 줄 시각.
    pub at: String,
    pub note_id: String,
    pub title: String,
    pub moved_to_folder_name: Option<String>,
    pub tags_added: Vec<String>,
    /// 날짜를 건드렸다면 지금 값(`YYYY-MM-DD`, 일부만 있으면 그만큼).
    pub date: Option<String>,
    pub region: Option<String>,
    pub status: Option<String>,
    pub sections_written: i64,
    pub links_added: i64,
    pub created: bool,
    pub trashed: bool,
}

/// 저널을 노트별로 접는다. `run_id`·`note_id`·`since`(RFC 3339) 는 모두 선택 필터 — 최소 하나는 호출자가 준다.
/// 실행 필터면 저널 순서, 아니면 최근 것이 먼저. 씨앗·별명처럼 사람이 볼 변화가 아닌 줄은 건너뛴다.
/// 되돌린 줄은 저널에서 지워지므로 되돌린 뒤 다시 부르면 그만큼 사라진다.
/// 실행을 고르지 않은 조회(노트별 "AI가 바꿈" 띠)는 수집 실행(들여오기 역할, W6)의 줄을 뺀다 — 들여온 노트·덧붙인 줄은 AI 가 고친 게 아니다.
/// 실행을 고른 조회(실행 기록 펼침 — 브레인·수집 화면 둘 다)는 그 실행의 줄 전부. 수집 줄은 줄 자체의 `surface='collect'`(V120)로 가른다 —
/// 소스를 지우면 실행 행은 CASCADE 로 사라지지만 저널 줄은 남으므로 실행 행에 기대면 지운 소스의 노트가 "AI가 바꿈"으로 보인다.
pub fn changes(conn: &Connection, run_id: Option<&str>, note_id: Option<&str>, since: Option<&str>) -> AppResult<Vec<NoteChange>> {
    let mut stmt = conn
        .prepare(
            "SELECT run_id, kind, note_id, before_json, at FROM automation_journal j
             WHERE note_id IS NOT NULL AND (?1 IS NULL OR run_id=?1) AND (?2 IS NULL OR note_id=?2) AND (?3 IS NULL OR at>=?3)
               AND (?1 IS NOT NULL OR j.surface IS NULL)
             ORDER BY at, run_id, seq",
        )
        .map_err(dberr)?;
    let rows = stmt
        .query_map(params![run_id, note_id, since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, String>(4)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let mut out: Vec<NoteChange> = vec![];
    for (run, kind, note, before, at) in rows {
        if matches!(kind.as_str(), "seed_put" | "seed_delete" | "alias_add") {
            continue;
        }
        let v: Value = before.and_then(|b| serde_json::from_str(&b).ok()).unwrap_or(Value::Null);
        let (pre, post) = (v.get("pre").cloned().unwrap_or(Value::Null), v.get("post").cloned().unwrap_or(Value::Null));
        let i = match out.iter().position(|c| c.run_id == run && c.note_id == note) {
            Some(i) => i,
            None => {
                let title = conn.query_row("SELECT title FROM notes WHERE id=?1", [&note], |r| r.get::<_, String>(0)).optional().map_err(dberr)?.unwrap_or_default();
                out.push(NoteChange { run_id: run.clone(), note_id: note.clone(), title, ..Default::default() });
                out.len() - 1
            }
        };
        let c = &mut out[i];
        c.at = at;
        match kind.as_str() {
            "move_note" => {
                if let Some(f) = s(&post, "folder_id") {
                    c.moved_to_folder_name = conn.query_row("SELECT name FROM folders WHERE id=?1", [&f], |r| r.get(0)).optional().map_err(dberr)?;
                }
            }
            "set_meta" => {
                let names = |x: &Value| x.get("tags").and_then(Value::as_array).map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect::<Vec<_>>()).unwrap_or_default();
                let before_tags = names(&pre);
                for t in names(&post) {
                    if !before_tags.contains(&t) && !c.tags_added.contains(&t) {
                        c.tags_added.push(t);
                    }
                }
                let touched: Vec<&str> = post.get("touched").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                let now = meta_now(conn, &note)?;
                if touched.contains(&"date") {
                    c.date = date_label(&now);
                }
                if touched.contains(&"region") {
                    c.region = s(&now, "region");
                }
                if touched.contains(&"status") {
                    c.status = s(&now, "status");
                }
            }
            "add_date" => c.date = date_label(&meta_now(conn, &note)?),
            "append_to_section" | "update_section" | "append_section" | "todo_toggle" | "update_note" | "merge_notes" => c.sections_written += 1,
            "link_notes" | "add_link" => c.links_added += 1,
            "create_note" => c.created = true,
            "delete_note" => c.trashed = true,
            _ => {}
        }
    }
    if run_id.is_none() {
        out.sort_by(|a, b| b.at.cmp(&a.at));
    }
    Ok(out)
}

fn date_label(meta: &Value) -> Option<String> {
    let y = meta.get("year").and_then(Value::as_i64)?;
    Some(match (meta.get("month").and_then(Value::as_i64), meta.get("day").and_then(Value::as_i64)) {
        (Some(m), Some(d)) => format!("{y:04}-{m:02}-{d:02}"),
        (Some(m), None) => format!("{y:04}-{m:02}"),
        _ => format!("{y:04}"),
    })
}

#[cfg(test)]
mod expire_tests {
    use super::*;

    fn conn() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut c).unwrap();
        c
    }

    /// 경계는 now_iso 형식 문자열 비교 — 91일 전은 지우고 89일 전은 남긴다(같은 형식이라 사전순 = 시간순). 보관은 90일(L1 ⓗ).
    #[test]
    fn expire_deletes_only_rows_older_than_the_retention_in_one_statement() {
        let c = conn();
        let now = "2026-10-31T12:00:00.000Z";
        assert_eq!(JOURNAL_RETENTION_DAYS, 90);
        for (seq, at) in [(1, "2026-08-02T11:59:59.999Z"), (2, "2026-08-04T12:00:00.000Z"), (3, "2026-08-02T12:00:00.001Z")] {
            c.execute("INSERT INTO automation_journal(run_id, seq, kind, at) VALUES ('r', ?1, 'x', ?2)", params![seq, at]).unwrap();
        }
        assert_eq!(cutoff_iso(now, 90).as_deref(), Some("2026-08-02T12:00:00.000Z"));
        assert_eq!(expire(&c, now).unwrap(), 1);
        let left: Vec<i64> = c.prepare("SELECT seq FROM automation_journal ORDER BY seq").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(left, vec![2, 3]);
        assert_eq!(expire(&c, "not a date").unwrap(), 0);
    }

    #[test]
    fn events_are_kept_for_180_days_and_capped_at_50k_rows() {
        let mut c = conn();
        let now = "2026-10-31T12:00:00.000Z";
        let tx = c.transaction().unwrap();
        tx.execute("INSERT INTO automation_events(id, at, kind) VALUES ('old', '2026-04-01T00:00:00.000Z', 'x')", []).unwrap();
        for i in 0..(EVENTS_MAX_ROWS + 2) {
            tx.execute("INSERT INTO automation_events(id, at, kind) VALUES (?1, ?2, 'x')", params![format!("e{i:06}"), format!("2026-10-30T00:00:{:02}.{:03}Z", i / 1000 % 60, i % 1000)]).unwrap();
        }
        tx.commit().unwrap();
        assert_eq!(expire_events(&c, now).unwrap(), 3, "180일 넘은 1 + 상한 넘은 2");
        let n: i64 = c.query_row("SELECT COUNT(*) FROM automation_events", [], |r| r.get(0)).unwrap();
        assert_eq!(n, EVENTS_MAX_ROWS);
        let oldest_gone: i64 = c.query_row("SELECT COUNT(*) FROM automation_events WHERE id IN ('old','e000000','e000001')", [], |r| r.get(0)).unwrap();
        assert_eq!(oldest_gone, 0, "가장 오래된 것부터 지운다");
    }
}

#[cfg(test)]
mod changes_tests {
    use super::*;

    /// 한 실행이 노트 A 를 옮기고·태그 달고·날짜 넣고, 노트 B 도 옮겼다 → A 의 요약에 세 칸이 모두 나오고,
    /// A 만 되돌리면 B 의 저널·위치는 그대로다.
    #[test]
    fn run_changes_fold_per_note_and_single_note_undo_leaves_the_other() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let ws = crate::repo::workspaces::create(&mut conn, "노트북").unwrap().id;
        for (id, name) in [("f-src", "받은편지함"), ("f-dst", "기록")] {
            conn.execute("INSERT INTO folders(id, workspace_id, name, position, created_at) VALUES (?1, ?2, ?3, 0, 'x')", params![id, ws, name]).unwrap();
        }
        let (src, dst) = ("f-src".to_string(), "f-dst".to_string());
        let mk = |c: &mut Connection, t: &str| crate::repo::notes::create(c, &src, Some(t.into()), None).unwrap().note.id;
        let (a, b) = (mk(&mut conn, "회의록"), mk(&mut conn, "메모"));
        let now = "2026-11-10T01:00:00.000Z";
        for id in [&a, &b] {
            let p = AiPlanActionPayload { note_id: Some(id.clone()), folder_id: Some(dst.clone()), ..Default::default() };
            let tx = conn.transaction().unwrap();
            let pre = snapshot(&tx, "move_note", &p).unwrap();
            tx.execute("UPDATE notes SET folder_id=?1 WHERE id=?2", params![dst, id]).unwrap();
            record(&tx, "run1", "move_note", id, &p, pre, now).unwrap();
            tx.commit().unwrap();
        }
        let p = AiPlanActionPayload { note_id: Some(a.clone()), tags: Some(vec!["철수".into(), "영희".into()]), year: Some(2026), month: Some(11), day: Some(10), ..Default::default() };
        let tx = conn.transaction().unwrap();
        let pre = snapshot(&tx, "set_meta", &p).unwrap();
        crate::repo::note_tags::replace_note_tags_quiet(&tx, &a, &["철수".to_string(), "영희".to_string()]).unwrap();
        tx.execute("UPDATE note_dates SET year=2026, month=11, day=10 WHERE note_id=?1 AND position=0", [&a]).unwrap();
        record(&tx, "run1", "set_meta", &a, &p, pre, now).unwrap();
        tx.commit().unwrap();

        let ch = changes(&conn, Some("run1"), None, None).unwrap();
        assert_eq!(ch.len(), 2);
        let ca = ch.iter().find(|c| c.note_id == a).unwrap();
        assert_eq!(ca.title, "회의록");
        assert_eq!(ca.moved_to_folder_name.as_deref(), Some("기록"));
        assert_eq!(ca.tags_added, vec!["영희".to_string(), "철수".to_string()], "저널의 태그는 이름순");
        assert_eq!(ca.date.as_deref(), Some("2026-11-10"));
        assert!(changes(&conn, None, Some(&a), Some("2026-11-11T00:00:00.000Z")).unwrap().is_empty(), "since 필터");
        assert_eq!(changes(&conn, None, Some(&a), Some("2026-11-03T00:00:00.000Z")).unwrap().len(), 1);

        let rep = undo(&mut conn, "run1", Some(&[a.clone()]), now).unwrap();
        assert!(rep.undone >= 1 && rep.conflicts == 0, "{rep:?}");
        let folder_of = |c: &Connection, id: &str| c.query_row("SELECT folder_id FROM notes WHERE id=?1", [id], |r| r.get::<_, String>(0)).unwrap();
        assert_eq!(folder_of(&conn, &a), src);
        assert_eq!(folder_of(&conn, &b), dst, "같은 실행의 다른 노트는 그대로");
        let left = changes(&conn, Some("run1"), None, None).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].note_id, b);
    }

    /// 레드팀 U1 — 섹션 쓰기 셋 중 가운데 노트가 휴지통에 갔다 → 되돌리기는 Ok, 나머지 둘은 복원, 복원 불가 1(예전엔 한 줄 Err 로 전체 중단).
    #[test]
    fn u1_one_trashed_note_does_not_abort_the_rest_of_the_undo() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let ws = crate::repo::workspaces::create(&mut conn, "노트북").unwrap().id;
        conn.execute("INSERT INTO folders(id, workspace_id, name, position, created_at) VALUES ('f', ?1, '폴더', 0, 'x')", [&ws]).unwrap();
        let now = "2026-12-14T01:00:00.000Z";
        let mut ids = vec![];
        for t in ["가", "나", "다"] {
            let n = crate::repo::notes::create(&mut conn, "f", Some(t.into()), None).unwrap();
            let (id, sid) = (n.note.id.clone(), n.sections[0].id.clone());
            let p = AiPlanActionPayload { note_id: Some(id.clone()), section_id: Some(sid.clone()), ..Default::default() };
            let tx = conn.transaction().unwrap();
            let pre = snapshot(&tx, "update_section", &p).unwrap();
            sections::write_body_tx(&tx, &id, &sid, "AI 가 쓴 본문", now).unwrap();
            record(&tx, "run1", "update_section", &id, &p, pre, now).unwrap();
            tx.commit().unwrap();
            ids.push((id, sid));
        }
        crate::repo::notes::delete(&mut conn, &ids[1].0).unwrap();
        let rep = undo(&mut conn, "run1", None, now).expect("한 줄 실패가 전체를 멈추지 않는다");
        assert_eq!((rep.undone, rep.unrestorable), (2, 1), "{rep:?}");
        let body = |c: &Connection, sid: &str| c.query_row("SELECT body_md FROM sections WHERE id=?1", [sid], |r| r.get::<_, String>(0)).unwrap();
        assert_ne!(body(&conn, &ids[0].1), "AI 가 쓴 본문");
        assert_ne!(body(&conn, &ids[2].1), "AI 가 쓴 본문");
        assert_eq!(pending_count(&conn, "run1").unwrap(), 1, "복원 못 한 줄은 저널에 남는다");
    }
}
