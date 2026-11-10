// repo/automation/chat_signals.rs — 챗 교정 신호(PLAN-2026-10-30 W7, GRILL Q11). 개선 로그(`automation_events`)에 **종류·이유·id 만** 남긴다
// (본문·제목 금지, signals.rs 와 같은 규칙). 반복 교정은 매일 보고서의 지침 제안으로 돌려주고, 프롬프트 자기 수정은 없다.
//   chat_down      — 응답에 👎(이유 칩: wrong·no_evidence·long·offtopic). 근거 노트마다 한 행 {reason, folder_id}
//   chat_regen     — 같은 질문으로 다시 생성
//   decision_undo  — 결정으로 남긴 직후 되돌림(결정 감지 칩이 과한 신호)
//   loop_cap / tool_fail — 읽기 도구 루프가 상한에 닿음 / 도구가 실패
//   rule_add / rule_dismiss — 지침 제안을 받아들임 / 무시(새 근거 전 재제안 없음)
//   rule_suggest   — 보고서에 제안을 실었음(받아들이든 무시하든 안 하든, 새 근거 전엔 같은 제안을 또 싣지 않는다)
// 앱의 프롬프트를 스스로 고치는 경로는 없다 — 제안을 사용자가 눌러야 폴더 `rules` 한 줄이 늘고, 되돌릴 수 있다.
use super::runs;
use crate::error::{db as dberr, AppError, AppResult};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

/// 이벤트 행의 automation_id — 챗 신호는 어느 자동화 것도 아니다.
const SRC: &str = "chat";

/// 반복 판정 상수(GRILL §5 — 설계값, 오너 지표로 조정한다). 결과 로그에도 같이 남긴다.
pub const REPEAT_DAYS: usize = 3;
pub const REPEAT_NOTES: usize = 3;
pub const REPEAT_WINDOW_DAYS: i64 = 7;

// chat_no_hit(L9) = 챗 검색이 근거 0건 — 개수만(질문 원문은 남기지 않는다, PLAN-2026-10-08 §6). 보고서 "못 찾은 질문 N".
pub const KINDS: [&str; 9] = ["chat_down", "chat_regen", "decision_undo", "loop_cap", "tool_fail", "rule_add", "rule_dismiss", "rule_suggest", "chat_no_hit"];
pub const DOWN_REASONS: [&str; 4] = ["wrong", "no_evidence", "long", "offtopic"];

/// 이유별 지침 한 줄(폴더 `rules` 에 들어가는 데이터 문장 — 역할 폴더 이름처럼 로케일을 따르지 않는다).
pub fn rule_line(reason: &str) -> Option<&'static str> {
    Some(match reason {
        "wrong" => "사실이 불분명하면 단정하지 말고 '확인 필요'로 남긴다.",
        "no_evidence" => "본문에서 찾을 수 없는 내용은 쓰지 않는다.",
        "long" => "요약과 주제 문장은 짧게 쓴다.",
        "offtopic" => "관련이 약한 노트끼리는 연결하지 않는다.",
        _ => return None,
    })
}

fn folder_of(conn: &Connection, note_id: &str) -> Option<String> {
    conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [note_id], |r| r.get(0)).ok()
}

/// 신호 하나를 남긴다. `note_ids` 는 근거 노트 — 있으면 노트마다 한 행(반복 판정이 서로 다른 노트를 센다).
pub fn log(conn: &Connection, kind: &str, reason: Option<&str>, note_ids: &[String], extra: Option<Value>, now: &str) -> AppResult<()> {
    if !KINDS.contains(&kind) {
        return Err(AppError::Validation(format!("unknown chat signal: {kind}")));
    }
    if kind == "chat_down" && !reason.is_some_and(|r| DOWN_REASONS.contains(&r)) {
        return Err(AppError::Validation("chat_down requires a known reason".into()));
    }
    let base = |folder: Option<String>| {
        let mut d = json!({});
        if let Some(r) = reason {
            d["reason"] = json!(r);
        }
        if let Some(f) = folder {
            d["folder_id"] = json!(f);
        }
        if let Some(Value::Object(m)) = &extra {
            for (k, v) in m {
                d[k] = v.clone();
            }
        }
        d
    };
    if note_ids.is_empty() {
        runs::log_event(conn, SRC, None, kind, None, None, None, Some(&base(None)), now);
    }
    for id in note_ids {
        runs::log_event(conn, SRC, None, kind, None, None, Some(id), Some(&base(folder_of(conn, id))), now);
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RuleSuggestion {
    /// `folder_id:reason` — 무시·수락 기록의 열쇠.
    pub key: String,
    pub folder_id: String,
    pub reason: String,
    pub line: String,
    pub days: usize,
    pub notes: usize,
}

fn local_day(ts: &str) -> Option<String> {
    DateTime::parse_from_rfc3339(ts).ok().map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
}

/// 반복 교정 판정 — 같은 (폴더, 이유)에서 7일 창 안에 **서로 다른 3일 · 서로 다른 노트 3개**. 가장 센 것 하나(보고서당 최대 1).
/// 같은 열쇠의 `rule_add`/`rule_dismiss`/`rule_suggest`(이미 보고서에 실었음)가 있으면 **그 뒤의** 근거만 센다(새 근거 전 재제안 없음).
/// 이미 폴더 rules 에 그 줄이 있으면 제외. **이 노트북(`ws`)의 폴더에 쌓인 교정만** 센다 — 다른 노트북의 👎 가 이 노트북 지침이 되지 않게.
pub fn suggest(conn: &Connection, ws: &str, now: &str) -> AppResult<Option<RuleSuggestion>> {
    let Some(now_dt) = runs::parse_ts(now) else { return Ok(None) };
    let since = (now_dt - Duration::days(REPEAT_WINDOW_DAYS)).to_rfc3339();
    let mut stmt = conn
        .prepare("SELECT at, kind, note_id, data_json FROM automation_events WHERE automation_id=?1 AND at>=?2 AND ((kind='chat_down' AND json_extract(data_json,'$.folder_id') IN (SELECT id FROM folders WHERE workspace_id=?3)) OR kind IN ('rule_add','rule_dismiss','rule_suggest')) ORDER BY at")
        .map_err(dberr)?;
    let rows: Vec<(String, String, Option<String>, Option<String>)> = stmt
        .query_map(params![SRC, since, ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let mut last_decision: BTreeMap<String, String> = BTreeMap::new();
    let mut ev: BTreeMap<String, Vec<(String, Option<String>)>> = BTreeMap::new();
    for (at, kind, note, data) in rows {
        let d: Value = data.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
        if kind == "chat_down" {
            let (Some(f), Some(r)) = (d["folder_id"].as_str(), d["reason"].as_str()) else { continue };
            ev.entry(format!("{f}:{r}")).or_default().push((at, note));
        } else if let Some(k) = d["key"].as_str() {
            last_decision.insert(k.to_string(), at);
        }
    }
    let mut best: Option<RuleSuggestion> = None;
    for (key, list) in ev {
        let after = last_decision.get(&key);
        let fresh: Vec<_> = list.iter().filter(|(at, _)| after.map_or(true, |a| at > a)).collect();
        let days: BTreeSet<_> = fresh.iter().filter_map(|(at, _)| local_day(at)).collect();
        let notes: BTreeSet<_> = fresh.iter().filter_map(|(_, n)| n.clone()).collect();
        if days.len() < REPEAT_DAYS || notes.len() < REPEAT_NOTES {
            continue;
        }
        let (folder, reason) = key.split_once(':').unwrap();
        let Some(line) = rule_line(reason) else { continue };
        let has: bool = conn
            .query_row("SELECT COALESCE(rules,'') LIKE ?2 FROM folders WHERE id=?1", params![folder, format!("%{line}%")], |r| r.get(0))
            .unwrap_or(true);
        if has {
            continue;
        }
        let s = RuleSuggestion { key: key.clone(), folder_id: folder.to_string(), reason: reason.to_string(), line: line.to_string(), days: days.len(), notes: notes.len() };
        if best.as_ref().map_or(true, |b| (s.days, s.notes) > (b.days, b.notes)) {
            best = Some(s);
        }
    }
    if best.is_none() {
        best = move_suggestion(conn, ws, &since)?;
    }
    if let Some(s) = &best {
        // 판정 근거를 로그에 — 수치는 코드 상수라 조정하면 여기 값이 달라진다(GRILL §5).
        crate::diag::warn("chat", "rule_suggested", format!("{} days={} notes={} (need {REPEAT_DAYS}/{REPEAT_NOTES} in {REPEAT_WINDOW_DAYS}d)", s.key, s.days, s.notes));
    }
    Ok(best)
}

/// 이동 교정 지침 문장(L10 ①, 2026-11-03 오너 결정) — 받는 폴더 지침에 "‹from› 에서 들어온 노트 중 ‹최근 옮긴 노트 제목 2개› 같은 것은 이 폴더로".
/// 제목은 지금 노트에서 읽는다(이벤트엔 id 만). 이동 이벤트가 없으면 None.
pub fn move_rule_line(conn: &Connection, from: &str, to: &str) -> Option<String> {
    let from_name: String = conn.query_row("SELECT name FROM folders WHERE id=?1", [from], |r| r.get(0)).ok()?;
    let mut stmt = conn
        .prepare(
            "SELECT n.title FROM automation_events e JOIN notes n ON n.id=e.note_id
             WHERE e.kind='override_move' AND json_extract(e.data_json,'$.key')=?1 AND n.deleted_at IS NULL ORDER BY e.at DESC LIMIT 2",
        )
        .ok()?;
    let titles: Vec<String> = stmt.query_map([format!("move:{from}:{to}")], |r| r.get::<_, String>(0)).ok()?.filter_map(Result::ok).map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).collect();
    if titles.is_empty() {
        return None;
    }
    let quoted = titles.iter().map(|t| format!("‘{t}’")).collect::<Vec<_>>().join(", ");
    Some(format!("‘{from_name}’ 에서 들어온 노트 중 {quoted} 같은 것은 이 폴더로."))
}

/// 반복 이동 교정(L10 ①) — 같은 `move:<from>:<to>` 가 `since` 이후 서로 다른 노트 3개(REPEAT_NOTES). 같은 열쇠의 수락·무시·실음 뒤 근거만.
/// 받는 폴더가 이 노트북 것이어야 한다. 반환 제안의 `reason` = "move:<from>"(chat_rule_add 가 문장을 다시 만든다).
fn move_suggestion(conn: &Connection, ws: &str, since: &str) -> AppResult<Option<RuleSuggestion>> {
    let mut stmt = conn
        .prepare(
            "SELECT json_extract(e.data_json,'$.key'), json_extract(e.data_json,'$.from'), json_extract(e.data_json,'$.to'), COUNT(DISTINCT e.note_id)
             FROM automation_events e JOIN folders f ON f.id=json_extract(e.data_json,'$.to')
             WHERE e.kind='override_move' AND e.at>=?1 AND f.workspace_id=?2 AND json_valid(e.data_json)
               AND e.at > COALESCE((SELECT MAX(d.at) FROM automation_events d WHERE d.automation_id=?3 AND d.kind IN ('rule_add','rule_dismiss','rule_suggest')
                                    AND json_extract(d.data_json,'$.key')=json_extract(e.data_json,'$.key')), '')
             GROUP BY 1 ORDER BY 4 DESC",
        )
        .map_err(dberr)?;
    let rows: Vec<(String, String, String, i64)> = stmt
        .query_map(params![since, ws, SRC], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    for (key, from, to, n) in rows {
        if (n as usize) < REPEAT_NOTES {
            continue;
        }
        let Some(line) = move_rule_line(conn, &from, &to) else { continue };
        let has: bool = conn.query_row("SELECT COALESCE(rules,'') LIKE ?2 FROM folders WHERE id=?1", params![to, format!("%{line}%")], |r| r.get(0)).unwrap_or(true);
        if !has {
            return Ok(Some(RuleSuggestion { key, folder_id: to, reason: format!("move:{from}"), line, days: 0, notes: n as usize }));
        }
    }
    Ok(None)
}

/// [지침에 추가] — 폴더 `rules` 끝에 한 줄. 이미 있으면 그대로. 반환: 실제로 더했는지(되돌리기 토스트 여부).
pub fn rule_add(conn: &Connection, folder_id: &str, line: &str, key: &str, now: &str) -> AppResult<bool> {
    let cur: Option<String> = conn.query_row("SELECT rules FROM folders WHERE id=?1", [folder_id], |r| r.get(0)).map_err(|_| AppError::NotFound(format!("folder not found: {folder_id}")))?;
    let cur = cur.unwrap_or_default();
    if cur.contains(line) {
        return Ok(false);
    }
    let next = if cur.trim().is_empty() { format!("- {line}") } else { format!("{}\n- {line}", cur.trim_end()) };
    if next.chars().count() > crate::repo::folders::FOLDER_RULES_CAP {
        return Err(AppError::Validation("folder rules would exceed the cap".into()));
    }
    conn.execute("UPDATE folders SET rules=?1, updated_at=?2 WHERE id=?3", params![next, now, folder_id]).map_err(dberr)?;
    runs::log_event(conn, SRC, None, "rule_add", None, None, None, Some(&json!({ "key": key, "folder_id": folder_id })), now);
    Ok(true)
}

/// 되돌리기 — 위에서 더한 줄만 뺀다(그 사이 사람이 고친 나머지는 건드리지 않는다).
pub fn rule_remove(conn: &Connection, folder_id: &str, line: &str, now: &str) -> AppResult<bool> {
    let cur: Option<String> = conn.query_row("SELECT rules FROM folders WHERE id=?1", [folder_id], |r| r.get(0)).map_err(|_| AppError::NotFound(format!("folder not found: {folder_id}")))?;
    let cur = cur.unwrap_or_default();
    let kept: Vec<&str> = cur.lines().filter(|l| l.trim().trim_start_matches("- ").trim() != line).collect();
    if kept.len() == cur.lines().count() {
        return Ok(false);
    }
    let next = kept.join("\n");
    let next = if next.trim().is_empty() { None } else { Some(next) };
    conn.execute("UPDATE folders SET rules=?1, updated_at=?2 WHERE id=?3", params![next, now, folder_id]).map_err(dberr)?;
    Ok(true)
}

#[derive(Debug, Default, Serialize)]
pub struct ChatMetrics {
    pub answers: i64,
    pub down: i64,
    pub regen: i64,
    pub loop_cap: i64,
    pub cited: i64,
    pub decision_undo: i64,
    pub days: i64,
}

/// 신호 하나를 이 노트북 것으로 표시해 남긴다 — 폴더·노트가 없는 신호(상한 도달·재생성 …)도 노트북 지표에서 가려 낼 수 있게.
pub fn log_in(conn: &Connection, ws: &str, kind: &str, reason: Option<&str>, note_ids: &[String], extra: Option<Value>, now: &str) -> AppResult<()> {
    let mut e = match extra {
        Some(Value::Object(m)) => m,
        _ => Default::default(),
    };
    e.insert("ws".into(), json!(ws));
    log(conn, kind, reason, note_ids, Some(Value::Object(e)), now)
}

/// 이 노트북의 `kind` 신호 수(`since` 이후, 같은 순간은 한 번) — 보고서 "못 찾은 질문 N"(L9).
pub fn count_since(conn: &Connection, ws: &str, kind: &str, since: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(DISTINCT at) FROM automation_events WHERE automation_id=?1 AND kind=?2 AND at>=?3 AND COALESCE(json_extract(data_json,'$.ws'), ?4)=?4",
        params![SRC, kind, since, ws],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

/// 오너 지표(설정 > 세컨드 브레인) — 👎·재생성·상한 도달 비율의 분자와 분모(AI 응답 수), 인용(근거가 붙은 응답) 수. 같은 로그에서 센다.
pub fn metrics(conn: &Connection, ws: &str, since: &str, days: i64) -> AppResult<ChatMetrics> {
    // 보고서 배달 행(meta.report, automation/report.rs)은 AI 응답이 아니다 — 분모에서 뺀다. json_valid 로 감싼다(깨진 meta 에 json_extract 는 오류).
    // 이 노트북 것만(`ws` 표시가 없는 옛 행은 포함). 👎 는 근거 노트마다 한 행이라 같은 순간의 행들을 한 번으로 센다 — 안 그러면 분자만 부푼다.
    let count = |kind: &str| -> i64 {
        conn.query_row(
            "SELECT COUNT(DISTINCT at) FROM automation_events WHERE automation_id=?1 AND kind=?2 AND at>=?3 AND COALESCE(json_extract(data_json,'$.ws'), ?4)=?4",
            params![SRC, kind, since, ws],
            |r| r.get(0),
        )
        .unwrap_or(0)
    };
    let (answers, cited): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(meta LIKE '%\"hits\"%'),0) FROM pet_messages WHERE workspace_id=?1 AND role='assistant' AND created_at>=?2 AND (meta IS NULL OR meta NOT LIKE '%\"failed\"%') AND CASE WHEN json_valid(meta) THEN json_extract(meta,'$.report') IS NULL ELSE 1 END",
            params![ws, since],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));
    Ok(ChatMetrics { answers, down: count("chat_down"), regen: count("chat_regen"), loop_cap: count("loop_cap"), cited, decision_undo: count("decision_undo"), days })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::report::tests::setup;

    fn note_in(conn: &mut Connection, folder: &str, title: &str) -> String {
        crate::repo::notes::create(conn, folder, Some(title.into()), None).unwrap().note.id
    }

    fn at(days_ago: i64) -> String {
        (Utc::now() - Duration::days(days_ago)).to_rfc3339()
    }

    /// L10 ① — 같은 move:<from>:<to> 이동 교정이 노트 3개면 받는 폴더 지침 제안(옛 폴더 이름 + 최근 제목 2개), 2개면 없음, 수락 뒤엔 새 근거 전 없음.
    #[test]
    fn three_moves_between_the_same_folders_suggest_a_rule_for_the_receiving_folder() {
        let (mut conn, ws) = setup();
        let src = crate::repo::automation::brain::folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        let to = crate::repo::automation::brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let notes: Vec<String> = (0..3).map(|i| note_in(&mut conn, &to, &format!("회의록 {i}"))).collect();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let mv = |c: &Connection, n: &str, d: i64| {
            let data = json!({ "key": format!("move:{src}:{to}"), "from": src, "to": to });
            runs::log_event(c, &tidy, None, "override_move", Some("move_note"), None, Some(n), Some(&data), &at(d));
        };
        mv(&conn, &notes[0], 3);
        mv(&conn, &notes[1], 2);
        let now = Utc::now().to_rfc3339();
        assert!(suggest(&conn, &ws, &now).unwrap().is_none(), "2회는 아직");
        mv(&conn, &notes[2], 1);
        let s = suggest(&conn, &ws, &now).unwrap().expect("3회면 제안");
        assert_eq!((s.folder_id.as_str(), s.reason.as_str()), (to.as_str(), format!("move:{src}").as_str()));
        let src_name: String = conn.query_row("SELECT name FROM folders WHERE id=?1", [&src], |r| r.get(0)).unwrap();
        assert!(s.line.contains(&src_name) && s.line.contains("회의록 2") && s.line.contains("회의록 1") && !s.line.contains("회의록 0"), "{}", s.line);
        assert!(rule_add(&conn, &to, &s.line, &s.key, &now).unwrap());
        assert!(suggest(&conn, &ws, &Utc::now().to_rfc3339()).unwrap().is_none(), "수락 뒤엔 새 근거 전 재제안 없음");
    }

    #[test]
    fn repeat_needs_three_days_and_three_notes_and_dismiss_waits_for_new_evidence() {
        let (mut conn, ws) = setup();
        let folder = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let notes: Vec<String> = (0..4).map(|i| note_in(&mut conn, &folder, &format!("n{i}"))).collect();
        let now = Utc::now().to_rfc3339();
        // 같은 날 3노트 → 아직 아니다. 이틀·3노트도 아니다.
        for n in &notes[..3] {
            log(&conn, "chat_down", Some("wrong"), &[n.clone()], None, &at(0)).unwrap();
        }
        assert_eq!(suggest(&conn, &ws, &now).unwrap(), None);
        log(&conn, "chat_down", Some("wrong"), &[notes[0].clone()], None, &at(1)).unwrap();
        assert_eq!(suggest(&conn, &ws, &now).unwrap(), None, "2일");
        log(&conn, "chat_down", Some("wrong"), &[notes[1].clone()], None, &at(2)).unwrap();
        let s = suggest(&conn, &ws, &now).unwrap().expect("3일·3노트");
        assert_eq!((s.reason.as_str(), s.days, s.notes), ("wrong", 3, 3));
        assert_eq!(s.folder_id, folder);

        // 무시 → 새 근거 전까지 재제안 없음.
        log(&conn, "rule_dismiss", None, &[], Some(json!({ "key": s.key })), &at(0)).unwrap();
        assert_eq!(suggest(&conn, &ws, &now).unwrap(), None);
        // 무시 뒤에 쌓인 근거만 센다 — 1건 더로는 부족.
        let later = (Utc::now() + Duration::seconds(5)).to_rfc3339();
        log(&conn, "chat_down", Some("wrong"), &[notes[3].clone()], None, &later).unwrap();
        assert_eq!(suggest(&conn, &ws, &(Utc::now() + Duration::seconds(10)).to_rfc3339()).unwrap(), None);
    }

    #[test]
    fn other_notebooks_corrections_and_an_already_suggested_rule_do_not_suggest() {
        let (mut conn, ws) = setup();
        let other = crate::repo::workspaces::create(&mut conn, "다른 노트북").unwrap().id;
        crate::repo::automation::brain::enable(&mut conn, &other).unwrap();
        let theirs = crate::repo::automation::brain::folder_with_role(&conn, &other, "material").unwrap().unwrap();
        let mine = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let now = Utc::now().to_rfc3339();
        // 다른 노트북 폴더에 쌓인 교정은 이 노트북 제안이 되지 않는다.
        for d in 0..3 {
            let n = note_in(&mut conn, &theirs, &format!("남{d}"));
            log(&conn, "chat_down", Some("wrong"), &[n], None, &at(d)).unwrap();
        }
        assert_eq!(suggest(&conn, &ws, &now).unwrap(), None);
        assert!(suggest(&conn, &other, &now).unwrap().is_some());
        // 이 노트북에서 제안이 한 번 실렸으면(받아들임·무시 없이도) 새 근거 전엔 다시 싣지 않는다.
        for d in 0..3 {
            let n = note_in(&mut conn, &mine, &format!("내{d}"));
            log(&conn, "chat_down", Some("long"), &[n], None, &at(d)).unwrap();
        }
        let s = suggest(&conn, &ws, &now).unwrap().expect("제안");
        log_in(&conn, &ws, "rule_suggest", None, &[], Some(json!({ "key": s.key })), &Utc::now().to_rfc3339()).unwrap();
        assert_eq!(suggest(&conn, &ws, &(Utc::now() + Duration::seconds(5)).to_rfc3339()).unwrap(), None);
    }

    #[test]
    fn metrics_are_per_notebook_and_a_down_with_many_evidence_notes_counts_once() {
        let (mut conn, ws) = setup();
        let other = crate::repo::workspaces::create(&mut conn, "다른 노트북").unwrap().id;
        let mine = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let notes: Vec<String> = (0..3).map(|i| note_in(&mut conn, &mine, &format!("근거{i}"))).collect();
        let t = at(0);
        log_in(&conn, &ws, "chat_down", Some("wrong"), &notes, None, &t).unwrap(); // 한 번의 👎, 근거 3개
        log_in(&conn, &ws, "loop_cap", None, &[], None, &t).unwrap();
        log_in(&conn, &other, "loop_cap", None, &[], None, &at(0)).unwrap();
        let m = metrics(&conn, &ws, &at(1), 1).unwrap();
        assert_eq!((m.down, m.loop_cap), (1, 1), "한 응답에 👎 한 번, 다른 노트북 신호는 제외");
    }

    #[test]
    fn metrics_answers_exclude_report_delivery_rows() {
        let (conn, ws) = setup();
        let sid = crate::repo::pet::ensure_live_session(&conn, &ws).unwrap();
        let add = |meta: Option<&str>| crate::repo::pet::append_message_to(&conn, &ws, &sid, "assistant", "답", meta).unwrap();
        add(None);
        add(Some(r#"{"hits":[{"note_id":"n"}]}"#));
        add(Some(r#"{"report":{"run_id":"r","note_id":"n","date":"2026-10-31","counts":{}}}"#));
        let m = metrics(&conn, &ws, &at(1), 1).unwrap();
        assert_eq!((m.answers, m.cited), (2, 1), "보고서 배달 행은 AI 응답 분모에 들지 않는다");
    }

    #[test]
    fn rule_add_appends_one_line_once_and_remove_only_takes_that_line() {
        let (mut conn, ws) = setup();
        let folder = crate::repo::automation::brain::folder_with_role(&conn, &ws, "wiki").unwrap().unwrap();
        crate::repo::folders::set_rules(&mut conn, &folder, Some("- 기존 지침".into())).unwrap();
        let line = rule_line("long").unwrap();
        assert!(rule_add(&conn, &folder, line, "k", &at(0)).unwrap());
        assert!(!rule_add(&conn, &folder, line, "k", &at(0)).unwrap(), "두 번 더하지 않는다");
        let rules: String = conn.query_row("SELECT rules FROM folders WHERE id=?1", [&folder], |r| r.get(0)).unwrap();
        assert!(rules.contains("기존 지침") && rules.contains(line));
        // 이미 있는 줄은 제안에서 빠진다.
        assert!(rule_remove(&conn, &folder, line, &at(0)).unwrap());
        let rules: String = conn.query_row("SELECT rules FROM folders WHERE id=?1", [&folder], |r| r.get(0)).unwrap();
        assert_eq!(rules.trim(), "- 기존 지침");
    }

    #[test]
    fn unknown_kinds_and_reasons_are_refused_and_no_titles_are_stored() {
        let (mut conn, ws) = setup();
        assert!(log(&conn, "bogus", None, &[], None, &at(0)).is_err());
        assert!(log(&conn, "chat_down", Some("rude"), &[], None, &at(0)).is_err());
        let folder = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let n = note_in(&mut conn, &folder, "비밀 제목");
        log(&conn, "chat_down", Some("long"), &[n], None, &at(0)).unwrap();
        let dump: String = conn.query_row("SELECT group_concat(COALESCE(data_json,'') || COALESCE(note_id,'')) FROM automation_events WHERE kind='chat_down'", [], |r| r.get(0)).unwrap();
        assert!(!dump.contains("비밀 제목"));
    }
}
