// automation/meta_guard.rs — 정돈이 사람이 넣은 날짜·지역을 모델 값으로 덮지 않게 하는 지점(PLAN-2026-11-10-brain-roles 0-B2, W0 F2).
// `set_meta` 페이로드 조립 직후·적용 직전에 한 번 부른다. 출처(`notes.date_set_by`/`region_set_by`)가 default·automation 이 아니면
// (사람·가져오기·수집·승인된 AI 계획) 그 칸을 페이로드에서 빼고, 값이 실제로 다르면 `policy::grade(OverwriteHumanMeta)` 를 물어
// Approve 일 때 제안(suggestions kind='meta_overwrite')으로 남긴다. 사람은 제안을 수락해야만(`suggestion_set_status` accepted) 값이 바뀐다.
use super::policy::{self, Action, Ctx, Grade};
use crate::error::{db as dberr, AppResult};
use crate::repo::ai::gate::{self, ActionKind};
use crate::repo::automation::runs;
use crate::repo::{provenance, suggestions};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};

/// 대표 날짜의 현재 값 — (연, 월, 일, 시작 시각).
type Cur = (i64, Option<i64>, Option<i64>, Option<String>);

fn current_date(conn: &Connection, note_id: &str) -> AppResult<Option<Cur>> {
    conn.query_row("SELECT year, month, day, start_time FROM note_dates WHERE note_id=?1 AND position=0", [note_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .optional()
        .map_err(dberr)
}

/// `set_primary_event_tx` 가 이 입력으로 만들 값이 현재와 다른가 — 같은 규칙(연도가 바뀌면 월·일은 새 값만 인정, 아니면 준 칸만 덮음).
fn date_would_change(cur: &Cur, p: &Value) -> bool {
    let i = |k: &str| p.get(k).and_then(Value::as_i64);
    let new_year = i("year").unwrap_or(cur.0);
    let (new_month, new_day) = if i("year").is_some() && i("year") != Some(cur.0) { (i("month"), if i("month").is_some() { i("day") } else { None }) } else { (i("month").or(cur.1), i("day").or(cur.2)) };
    let new_time = p.get("start_time").and_then(Value::as_str).map(str::to_string).or_else(|| cur.3.clone());
    (new_year, new_month, new_day, new_time) != (cur.0, cur.1, cur.2, cur.3.clone())
}

fn propose(conn: &Connection, ws: &str, automation_id: &str, run_id: &str, note_id: &str, field: &str, value: Value, current: Value) -> AppResult<()> {
    let payload = json!({ "note_id": note_id, "field": field, "value": value, "current": current });
    suggestions::upsert_meta_overwrite(conn, ws, note_id, field, &payload.to_string())?;
    // 확인 필요 목록·브리프 제안 덱에 이 노트가 오르게 한다(수락은 제안 행으로, [확인] 은 목록에서 내리기만).
    let now = crate::util::now_iso();
    runs::log_event(conn, automation_id, Some(run_id), "unsure", Some("meta_overwrite"), Some(field), Some(note_id), None, &now);
    crate::repo::automation::note_trace::put(conn, note_id, Some(automation_id), Some(run_id), crate::repo::automation::note_trace::act::DEFERRED, crate::repo::automation::note_trace::Reason::HumanMetaProtected, Some(&json!({ "field": field })), &now);
    Ok(())
}

/// 날짜·지역 칸이 비었나 — (날짜, 지역). 날짜는 늘 값이 있으므로(만든 날 자리표시자) 출처 `default` 가 곧 "빈 칸"이다.
pub fn empty_fields(conn: &Connection, note_id: &str) -> AppResult<(bool, bool)> {
    let (date_by, _, _) = provenance::of_note(conn, note_id)?;
    let region: Option<String> = conn.query_row("SELECT region FROM notes WHERE id=?1", [note_id], |r| r.get(0)).map_err(dberr)?;
    Ok((date_by == provenance::SetBy::Default.as_str(), region.is_none_or(|r| r.trim().is_empty())))
}

/// 이 폴더에서 쓸 수 있는 칸만 `p` 에 남긴다 — 메타 폴더는 그대로, 지침 있는 사용자 폴더는 **빈 날짜·지역만**(`FillEmptyMeta`).
/// 반환 = 쓸 것이 남았나(메타를 아예 못 붙이는 폴더면 false).
pub fn fit_to_folder(conn: &Connection, folder_id: &str, note_id: &str, p: &mut Value) -> AppResult<bool> {
    if gate::folder_allows(conn, folder_id, ActionKind::SetMeta)? {
        return Ok(true);
    }
    if !gate::folder_allows(conn, folder_id, ActionKind::FillEmptyMeta)? {
        return Ok(false);
    }
    let (date_empty, region_empty) = empty_fields(conn, note_id)?;
    let Some(o) = p.as_object_mut() else { return Ok(false) };
    o.retain(|k, _| match k.as_str() {
        "note_id" => true,
        "year" | "month" | "day" | "start_time" => date_empty,
        "region" | "lat" | "lng" => region_empty,
        _ => false,
    });
    Ok(o.len() > 1)
}

/// 반환 = 제안으로 돌린 칸 수. `p` 는 호출자가 그대로 `set_meta` 로 적용한다.
pub fn guard_human_meta(conn: &Connection, ws: &str, automation_id: &str, run_id: &str, note_id: &str, p: &mut Value, _now: &str) -> AppResult<usize> {
    let (date_by, region_by, _) = provenance::of_note(conn, note_id)?;
    let grade = policy::grade(Action::OverwriteHumanMeta, &Ctx::default());
    let mut proposed = 0;

    if p.get("year").is_some() && !provenance::automation_may_overwrite(&date_by) {
        let value = json!({ "year": p.get("year"), "month": p.get("month"), "day": p.get("day"), "start_time": p.get("start_time") });
        let cur = current_date(conn, note_id)?;
        if let Some(o) = p.as_object_mut() {
            for k in ["year", "month", "day", "start_time"] {
                o.remove(k);
            }
        }
        if let Some(cur) = cur.filter(|c| date_would_change(c, &value)) {
            if grade == Grade::Approve {
                propose(conn, ws, automation_id, run_id, note_id, "date", value, json!({ "year": cur.0, "month": cur.1, "day": cur.2, "start_time": cur.3 }))?;
                proposed += 1;
            }
        }
    }

    if p.get("region").is_some() && !provenance::automation_may_overwrite(&region_by) {
        let cur: Option<String> = conn.query_row("SELECT region FROM notes WHERE id=?1", [note_id], |r| r.get(0)).map_err(dberr)?;
        let cur = cur.filter(|r| !r.trim().is_empty());
        // 현재 지역이 비어 있으면 보호할 값이 없다 — 채운다(출처는 automation 으로 찍힌다).
        if let Some(cur) = cur {
            let value = json!({ "region": p.get("region"), "lat": p.get("lat"), "lng": p.get("lng") });
            if let Some(o) = p.as_object_mut() {
                for k in ["region", "lat", "lng"] {
                    o.remove(k);
                }
            }
            let differs = value["region"].as_str().is_some_and(|m| m.trim() != cur.trim());
            if differs && grade == Grade::Approve {
                propose(conn, ws, automation_id, run_id, note_id, "region", value, json!({ "region": cur }))?;
                proposed += 1;
            }
        }
    }
    Ok(proposed)
}
