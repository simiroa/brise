// repo::pet::writes — 챗 쓰기 도구 = **실행하지 않고 계획에 쌓는다**(PLAN-2026-11-02 W9, GRILL-2026-11-02 Q2·§3-1).
//
// 읽기는 자유, 쓰기는 게이트: 루프 안에서 모델이 아래 도구를 부르면 `plan` 이 인자를 실제 커맨드와 같은 규칙으로 미리
// 검증해 `PlannedWrite` 로 돌려줄 뿐 DB 는 건드리지 않는다(무효면 모델에게 실패 문구). 사용자가 칩/묶음 모달에서 승인한
// 항목만 `commands::pet::chat_plan_apply` 가 **같은 `plan` 으로 다시 검증한 뒤** `to_action` → `plan_apply` 한 관문으로 쓴다
// (클라이언트가 보낸 tool·args 는 신뢰 경계 — 알려진 도구 6종만, 정규화된 모양만 통과).
//
// 이 도구들은 IPC 카탈로그(agent-tools.gen.json)의 쓰기 도구와 이름이 일부 같지만 그 관문(`tools::offered`)을 지나지 않는다 —
// 그 관문은 readOnly 만 허락한다(테스트가 지킨다). WEB_TOOLS 와 같은 자세로 이 목록이 따로 관문이다.
use super::tools::ai_excluded_note;
use super::PetAction;
use crate::repo::ai::plan_apply::{AiPlanAction, AiPlanActionKind, AiPlanActionPayload};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// 한 턴에 쌓을 수 있는 쓰기 수. ponytail: 실효 상한은 min(10, 턴 단계 상한 — Ollama 3·원격 6) — 쌓기도 한 단계를 쓴다
/// (단계를 세지 않으면 쓰기만 부르는 모델을 아무것도 막지 못한다). 이 값은 단계 상한이 커질 때의 백스톱.
pub const PLANNED_WRITES_CAP: usize = 10;

/// 섹션·챗 노트의 `ai_origin`(W3 과 같은 값).
pub const CHAT_AI_ORIGIN: &str = "chat";

/// (이름, 설명, 인자 모양) — 프롬프트·네이티브 정의·집행이 모두 이 표를 본다.
pub const WRITE_TOOLS: &[(&str, &str, &str)] = &[
    ("note_create", "새 노트(받은편지함)를 만들자고 제안한다.", r#"{"title": string, "body": string}"#),
    ("section_create", "노트에 새 섹션을 넣자고 제안한다. note_id 생략 = 열린 노트.", r#"{"note_id"?: string, "title": string, "body": string}"#),
    (
        "section_update",
        "기존 텍스트 섹션 본문 전체를 고쳐 쓰자고 제안한다. section = note_get 의 `## 섹션 이름` 그대로, body = 고친 뒤 전체 본문. note_id 생략 = 열린 노트.",
        r#"{"note_id"?: string, "section": string, "body": string}"#,
    ),
    ("note_set_status", "노트 진행 상태를 바꾸자고 제안한다(in_progress·exported·done 또는 노트북 상태 이름).", r#"{"note_id": string, "status": string}"#),
    (
        "todo_toggle",
        "체크박스 할 일을 체크/해제하자고 제안한다(dashboard_board 의 항목 값 그대로).",
        r#"{"note_id": string, "section_id": string, "line_index": number, "expected_checked": boolean}"#,
    ),
    ("attachment_add_link", "노트에 웹 링크(http/https)를 첨부하자고 제안한다.", r#"{"note_id": string, "url": string, "title"?: string}"#),
    (
        "habit_check",
        "습관을 체크(또는 해제)하자고 제안한다. habit_id 는 habit_today 결과의 값 그대로, day 생략 = 오늘, done 생략 = 체크. 횟수형 습관(count_target 이 있는 것)은 done 대신 count(그날 횟수, 0 = 비움)를 준다.",
        r#"{"habit_id": string, "day"?: string, "done"?: boolean, "count"?: number}"#,
    ),
    (
        "schedule_add",
        "노트에 일정(날짜 YYYY-MM-DD, 시각 HH:MM 또는 HH:MM-HH:MM, 반복 RRULE)을 더하자고 제안한다. note_id 생략 = 열린 노트.",
        r#"{"note_id"?: string, "date": string, "time"?: string, "rrule"?: string, "remind"?: boolean, "title": string}"#,
    ),
];

pub fn is_write_tool(name: &str) -> bool {
    WRITE_TOOLS.iter().any(|(n, _, _)| *n == name)
}

/// 쌓인 쓰기 하나. `args` 는 정규화된 모양(note_id 확정·공백 정리) — 적용 때 `plan` 에 그대로 다시 넣는다.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PlannedWrite {
    pub id: String,
    pub tool: String,
    pub args: Value,
    /// 사람이 읽을 한 줄(제목·상태·URL·날짜). 노트 본문은 싣지 않는다.
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_title: Option<String>,
    /// 이 턴에 바깥 글(웹·수집 노트)을 읽었다 — 모달이 배지를 달고 기본 체크를 끈다.
    #[serde(default)]
    pub from_web: bool,
}

/// JSON 경로 프롬프트 블록.
pub fn prompt_block() -> String {
    let mut out = String::from(
        "\n[쓰기 도구] 사용자가 노트를 바꿔 달라고 할 때만. 같은 형식 {\"action\": \"use_tool\", \"name\": \"<도구 이름>\", \"args\": {...}} 로 부른다. \
**바로 실행되지 않고** 사용자 승인 목록에 쌓인다 — 여러 개 쌓은 뒤 answer 로 무엇을 제안했는지 한두 줄로 끝낸다:\n",
    );
    for (name, desc, args) in WRITE_TOOLS {
        out.push_str(&format!("- {name}: {desc} args: {args}\n"));
    }
    out
}

/// 네이티브 경로 정의.
pub fn native_defs() -> Vec<crate::repo::ai::ToolDef> {
    WRITE_TOOLS
        .iter()
        .map(|(name, description, shorthand)| crate::repo::ai::ToolDef {
            name: (*name).into(),
            description: format!("{description} 바로 실행되지 않고 사용자 승인 목록에 쌓인다."),
            parameters: super::tools::shorthand_schema(shorthand, &Value::Null),
        })
        .collect()
}

fn s<'a>(args: &'a Value, k: &str) -> Option<&'a str> {
    args.get(k)?.as_str().map(str::trim).filter(|v| !v.is_empty())
}

fn short(text: &str, n: usize) -> String {
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    line.chars().take(n).collect()
}

/// 노트 대상 확인 — 활성 노트북·휴지통 아님·AI 제외 아님(읽기 도구와 같은 술어). 반환: 제목.
fn target_note(conn: &Connection, ws: &str, note_id: &str) -> Result<String, String> {
    if ai_excluded_note(conn, ws, note_id) {
        return Err(format!("note not found or not available to AI: {note_id}"));
    }
    conn.query_row("SELECT title FROM notes WHERE id=?1", [note_id], |r| r.get(0)).map_err(|_| format!("note not found: {note_id}"))
}

/// "HH:MM" | "HH:MM-HH:MM" → (start, end).
fn split_time(t: &str) -> Result<(Option<String>, Option<String>), String> {
    let mut parts = t.splitn(2, '-').map(str::trim);
    let start = parts.next().unwrap_or("");
    let end = parts.next();
    let ok = |x: &str| crate::repo::schedule::parse_hhmm_min(x).is_some();
    if !ok(start) || end.is_some_and(|e| !ok(e)) {
        return Err(format!("time must be HH:MM or HH:MM-HH:MM: {t}"));
    }
    Ok((Some(start.to_string()), end.map(str::to_string)))
}

/// "YYYY-MM-DD" → (y, m, d).
fn split_date(d: &str) -> Result<(i64, i64, i64), String> {
    let p: Vec<&str> = d.split('-').collect();
    let n = |x: &str| x.parse::<i64>().ok();
    match (p.len(), p.first().and_then(|x| n(x)), p.get(1).and_then(|x| n(x)), p.get(2).and_then(|x| n(x))) {
        (3, Some(y), Some(m), Some(dd)) => Ok((y, m, dd)),
        _ => Err(format!("date must be YYYY-MM-DD: {d}")),
    }
}

/// 그 제안이 든 어시스턴트 메시지(행 id, meta) — 제안 id 는 그 메시지 meta 의 `planned_writes` 에만 있다.
/// `ws` 를 주면 그 노트북의 메시지에서만 찾는다(챗 맥락 — 다른 노트북의 제안을 실어 오지 않게).
pub fn writes_message(conn: &Connection, write_id: &str, ws: Option<&str>) -> crate::error::AppResult<Option<(String, serde_json::Map<String, serde_json::Value>)>> {
    let needle = format!("%{write_id}%");
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT id, meta FROM pet_messages WHERE role='assistant' AND meta LIKE ?1 AND (?2 IS NULL OR workspace_id = ?2) ORDER BY created_at DESC LIMIT 1",
            rusqlite::params![needle, ws],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(crate::error::db)?;
    Ok(row.and_then(|(id, meta)| {
        let obj = serde_json::from_str::<serde_json::Value>(meta.as_deref()?).ok()?.as_object()?.clone();
        // 정말 그 메시지의 제안인지(LIKE 는 다른 칸에 걸릴 수 있다)
        let has = obj.get("planned_writes")?.as_array()?.iter().any(|w| w.get("id").and_then(|v| v.as_str()) == Some(write_id));
        has.then_some((id, obj))
    }))
}

/// 쓰기 도구 호출 하나를 검증·정규화한다. Err = 모델(또는 적용 요청)에게 돌려줄 이유 — 쌓지 않는다.
/// `active_note_id` = 이 턴의 열린 노트(note_id 생략 시 대상). 적용 때는 None(정규화된 args 에 note_id 가 이미 있다).
pub fn plan(conn: &Connection, ws: &str, active_note_id: Option<&str>, tool: &str, args: &Value) -> Result<PlannedWrite, String> {
    let note_or_active = || s(args, "note_id").or(active_note_id).map(str::to_string).ok_or_else(|| "note_id is required (no open note)".to_string());
    let mk = |args: Value, summary: String, note: Option<(String, String)>| PlannedWrite {
        id: crate::util::new_id(),
        tool: tool.to_string(),
        args,
        // meta 8KB 상한 — 요약·제목은 근거 카드와 같은 길이로(본문은 args 에만).
        summary: summary.chars().take(super::PET_META_TITLE_CHARS).collect(),
        note_id: note.as_ref().map(|n| n.0.clone()),
        note_title: note.map(|n| n.1.chars().take(super::PET_META_TITLE_CHARS).collect()),
        from_web: false,
    };
    match tool {
        "note_create" => {
            let body = s(args, "body").ok_or("body is required")?;
            let title = s(args, "title").map(|t| t.chars().take(200).collect::<String>()).unwrap_or_else(|| short(body, 60));
            Ok(mk(json!({ "title": title, "body": body }), title.clone(), None))
        }
        "section_create" => {
            let note_id = note_or_active()?;
            let title = target_note(conn, ws, &note_id)?;
            let body = s(args, "body").ok_or("body is required")?;
            let name = s(args, "title").map(|t| t.chars().take(120).collect::<String>()).unwrap_or_else(|| short(body, 40));
            Ok(mk(json!({ "note_id": note_id, "title": name, "body": body }), name.clone(), Some((note_id, title))))
        }
        // 섹션 고치기(chat-answer-ui W3) — 모델은 섹션 id 를 못 본다(note_get = `## 이름`). 이름 → id 로 풀어 정규화 args 에
        // section_id·expected_updated_at(충돌 토큰)을 박는다. 적용 때 다시 오면 args 의 id·토큰을 **그대로** 쓴다 — 새로 읽으면
        // 그 사이 사람이 고친 것을 덮어도 충돌이 안 난다. 적용 관문(UpdateSection)의 거부 조건(텍스트 섹션·소속)을 미리 거울로 본다.
        "section_update" => {
            let note_id = note_or_active()?;
            let title = target_note(conn, ws, &note_id)?;
            let mut body = s(args, "body").ok_or("body is required (the whole new section body)")?;
            let (section_id, name, token, base) = match s(args, "section_id") {
                Some(id) => {
                    // 정규화된 args 로 다시 온 것(적용) — 본문을 다듬지 않는다. 골라 적용(W9)이 지킨 지금 본문의 끝 개행이 여기서 사라지면 안 된다.
                    body = args.get("body").and_then(Value::as_str).unwrap_or(body);
                    let row: Option<(String, String, String, Option<String>, String)> = conn
                        .query_row("SELECT note_id, COALESCE(kind,'text'), name, updated_at, body_md FROM sections WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
                        .optional()
                        .map_err(|e| e.to_string())?;
                    let Some((_, kind, name, now, cur)) = row.filter(|r| r.0 == note_id) else {
                        return Err(format!("section {id} not found in note {note_id}"));
                    };
                    if kind != "text" {
                        return Err("only text sections can be rewritten".into());
                    }
                    let mut token = s(args, "expected_updated_at").ok_or("expected_updated_at is required")?.to_string();
                    let base = s(args, "base_sha").map(str::to_string);
                    // 토큰은 달라졌어도 본문이 제안 때와 **바이트까지 같으면** base 는 그대로다(되돌리기·스냅샷 복원은 토큰만 올린다) — 지금 토큰으로 쓴다(W9).
                    if base.as_deref() == Some(crate::collect::sha256_hex16(&cur).as_str()) {
                        token = now.unwrap_or(token);
                    }
                    (id.to_string(), name, token, base)
                }
                None => {
                    let want = s(args, "section").ok_or("section (the section name) is required")?;
                    let mut stmt = conn.prepare("SELECT id, COALESCE(kind,'text'), name, updated_at, body_md FROM sections WHERE note_id=?1 ORDER BY position").map_err(|e| e.to_string())?;
                    let all: Vec<(String, String, String, Option<String>, String)> = stmt
                        .query_map([&note_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
                        .and_then(|rows| rows.collect())
                        .map_err(|e| e.to_string())?;
                    let hits: Vec<_> = all.iter().filter(|r| r.2.trim() == want).collect();
                    let (id, kind, name, token, cur) = match hits.as_slice() {
                        [one] => (*one).clone(),
                        [] => {
                            let names: Vec<&str> = all.iter().map(|r| r.2.as_str()).collect();
                            return Err(format!("section not found: {want} (sections: {})", names.join(", ")));
                        }
                        _ => return Err(format!("{} sections are named {want} — rename one first", hits.len())),
                    };
                    if kind != "text" {
                        return Err("only text sections can be rewritten".into());
                    }
                    (id, name, token.ok_or("this section has no edit token yet — open and save it once")?, Some(crate::collect::sha256_hex16(&cur)))
                }
            };
            let mut args = json!({ "note_id": note_id, "section_id": section_id, "section": name, "body": body, "expected_updated_at": token });
            if let Some(b) = base {
                args["base_sha"] = json!(b); // 제안 때 본문의 해시 — 적용 때 base 가 그대로인지 본다
            }
            Ok(mk(
                args,
                name,
                Some((note_id, title)),
            ))
        }
        "note_set_status" => {
            let note_id = s(args, "note_id").ok_or("note_id is required")?.to_string();
            let title = target_note(conn, ws, &note_id)?;
            let raw = s(args, "status").ok_or("status is required")?;
            // 노트북 상태는 이름으로도 받는다(모델은 id 보다 이름을 본다) — 같은 이름의 id 로 바꾼다.
            let by_name: Option<(String, String)> = conn
                .query_row("SELECT id, name FROM workspace_statuses WHERE workspace_id=?1 AND (id=?2 OR name=?2)", rusqlite::params![ws, raw], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()
                .map_err(|e| e.to_string())?;
            let (status, label) = match by_name {
                Some((id, name)) => (id, name),
                None => (raw.to_string(), raw.to_string()),
            };
            crate::repo::taxonomy::validate_status_for_workspace(conn, ws, &Some(status.clone())).map_err(|e| e.to_string())?;
            Ok(mk(json!({ "note_id": note_id, "status": status }), label, Some((note_id, title))))
        }
        "todo_toggle" => {
            let note_id = s(args, "note_id").ok_or("note_id is required")?.to_string();
            let title = target_note(conn, ws, &note_id)?;
            let section_id = s(args, "section_id").ok_or("section_id is required")?.to_string();
            let line = args.get("line_index").and_then(Value::as_i64).filter(|l| *l >= 0).ok_or("line_index (>= 0) is required")?;
            let expected = args.get("expected_checked").and_then(Value::as_bool).ok_or("expected_checked is required")?;
            let row: Option<(String, String, String)> = conn
                .query_row("SELECT note_id, COALESCE(kind,'text'), body_md FROM sections WHERE id=?1", [&section_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((_, kind, body)) = row.filter(|r| r.0 == note_id) else {
                return Err(format!("section {section_id} not found in note {note_id}"));
            };
            if kind != "text" {
                return Err("only text sections have checkboxes".into());
            }
            let item = crate::repo::dashboard::parse_checkboxes(&body).into_iter().nth(line as usize).ok_or_else(|| format!("checkbox line_index out of range: {line}"))?;
            if item.checked != expected {
                return Err(format!("expected_checked={expected} but the checkbox is checked={}", item.checked));
            }
            Ok(mk(
                json!({ "note_id": note_id, "section_id": section_id, "line_index": line, "expected_checked": expected }),
                item.text.chars().take(80).collect(),
                Some((note_id, title)),
            ))
        }
        "attachment_add_link" => {
            let note_id = s(args, "note_id").ok_or("note_id is required")?.to_string();
            let title = target_note(conn, ws, &note_id)?;
            let url = s(args, "url").ok_or("url is required")?;
            if !crate::repo::attachments::is_safe_link_url(url) {
                return Err("url must start with http:// or https://".into());
            }
            let name = s(args, "title").map(|t| t.chars().take(200).collect::<String>());
            let mut a = json!({ "note_id": note_id, "url": url });
            if let Some(n) = &name {
                a["title"] = json!(n);
            }
            Ok(mk(a, name.unwrap_or_else(|| url.chars().take(120).collect()), Some((note_id, title))))
        }
        // 습관은 노트가 아니라 note_id 가 없다 — 적용은 `apply_habit_check`(되돌리기 = 실행 토큰에 실린 이전 상태).
        "habit_check" => {
            let habit_id = s(args, "habit_id").ok_or("habit_id is required")?;
            let day = s(args, "day").map(str::to_string).unwrap_or_else(|| crate::util::today_local_iso());
            let done = args.get("done").and_then(Value::as_bool).unwrap_or(true);
            let count = args.get("count").and_then(Value::as_i64);
            let h = crate::repo::habits::check_target(conn, ws, habit_id, &day, done, count).map_err(|e| e.to_string())?;
            let name = match h.icon.as_deref().map(str::trim).filter(|i| !i.is_empty()) {
                Some(i) => format!("{i} {}", h.title),
                None => h.title.clone(),
            };
            let (summary, args) = match count {
                Some(c) => (
                    format!("{name} · {day} · {c}{}", h.count_unit.as_deref().unwrap_or("회")),
                    json!({ "habit_id": h.id, "day": day, "done": c > 0, "count": c }),
                ),
                None => (format!("{name} · {day}{}", if done { "" } else { " (해제)" }), json!({ "habit_id": h.id, "day": day, "done": done })),
            };
            Ok(mk(args, summary, None))
        }
        "schedule_add" => {
            let note_id = note_or_active()?;
            let title = target_note(conn, ws, &note_id)?;
            let date = s(args, "date").ok_or("date is required (YYYY-MM-DD)")?;
            let (y, m, d) = split_date(date)?;
            let (start, end) = match s(args, "time") {
                Some(t) => split_time(t)?,
                None => (None, None),
            };
            let rrule = s(args, "rrule").map(str::to_string);
            let label = s(args, "title").ok_or("title is required")?.chars().take(120).collect::<String>();
            // note_date_add 와 같은 관문(정밀도·시각·rrule 문법) — 새 규칙을 만들지 않는다.
            crate::repo::notes::dates::validate_row(y, Some(m), Some(d), None, None, None, &start, &end, None, &rrule).map_err(|e| e.to_string())?;
            let mut a = json!({ "note_id": note_id, "date": date, "title": label, "remind": args.get("remind").and_then(Value::as_bool).unwrap_or(false) });
            if let Some(t) = s(args, "time") {
                a["time"] = json!(t);
            }
            if let Some(r) = &rrule {
                a["rrule"] = json!(r);
            }
            let when = s(args, "time").map(|t| format!("{date} {t}")).unwrap_or_else(|| date.to_string());
            Ok(mk(a, format!("{when} {label}"), Some((note_id, title))))
        }
        other => Err(format!("unknown write tool: {other}")),
    }
}

/// 루프의 쓰기 도구 호출(`use_tool`) → `plan`.
pub fn plan_action(conn: &Connection, ws: &str, active_note_id: Option<&str>, action: &PetAction) -> Result<PlannedWrite, String> {
    let name = action.name.as_deref().unwrap_or("").trim();
    plan(conn, ws, active_note_id, name, action.args.as_ref().unwrap_or(&Value::Null))
}

/// 검증된 습관 체크를 쓴다 — plan_apply 가 아니라 직접(습관은 저널이 노트 전용). 반환 = (habit_id, day, 이전에 체크돼 있었는가) —
/// 묶음 롤백·되돌리기가 이 값으로 원래 상태를 복원한다.
pub fn apply_habit_check(conn: &Connection, w: &PlannedWrite) -> crate::error::AppResult<(String, String, i64)> {
    let get = |k: &str| s(&w.args, k).map(str::to_string).unwrap_or_default();
    let (habit_id, day) = (get("habit_id"), get("day"));
    let done = w.args.get("done").and_then(Value::as_bool).unwrap_or(true);
    // 이전 상태 = 그날 횟수(체크형은 0|1) — 되돌리기 토큰이 이 정수를 싣는다.
    let prev = crate::repo::habits::day_count(conn, &habit_id, &day)?;
    match w.args.get("count").and_then(Value::as_i64) {
        Some(c) => crate::repo::habits::set_count(conn, &habit_id, &day, c).map(|_| ())?,
        None => crate::repo::habits::check(conn, &habit_id, &day, done).map(|_| ())?,
    }
    Ok((habit_id, day, prev))
}

/// 검증된 쓰기 → `plan_apply` 동작. `inbox_folder` = note_create 의 목적지(적용 시점에 구한다 — 쌓을 때는 쓰지 않는다).
pub fn to_action(w: &PlannedWrite, action_id: String, inbox_folder: &str) -> AiPlanAction {
    let a = &w.args;
    let st = |k: &str| s(a, k).map(str::to_string);
    let origin = Some(CHAT_AI_ORIGIN.to_string());
    let (kind, payload) = match w.tool.as_str() {
        "note_create" => (
            AiPlanActionKind::CreateNote,
            AiPlanActionPayload { folder_id: Some(inbox_folder.to_string()), title: st("title"), body_md: st("body"), ai_origin: origin, ..Default::default() },
        ),
        "section_create" => (
            AiPlanActionKind::AppendSection,
            AiPlanActionPayload { note_id: st("note_id"), section_name: st("title"), body_md: st("body"), ai_origin: origin, ..Default::default() },
        ),
        "section_update" => (
            AiPlanActionKind::UpdateSection,
            AiPlanActionPayload {
                note_id: st("note_id"),
                section_id: st("section_id"),
                body_md: a.get("body").and_then(Value::as_str).map(str::to_string), // 다듬지 않는다 — plan 이 확인했다(끝 개행 보존)
                expected_updated_at: st("expected_updated_at"),
                ai_origin: origin,
                ..Default::default()
            },
        ),
        "note_set_status" => (AiPlanActionKind::SetMeta, AiPlanActionPayload { note_id: st("note_id"), status: st("status"), ..Default::default() }),
        "todo_toggle" => (
            AiPlanActionKind::TodoToggle,
            AiPlanActionPayload {
                note_id: st("note_id"),
                section_id: st("section_id"),
                line_index: a.get("line_index").and_then(Value::as_i64),
                expected_checked: a.get("expected_checked").and_then(Value::as_bool),
                ..Default::default()
            },
        ),
        "attachment_add_link" => (AiPlanActionKind::AddLink, AiPlanActionPayload { note_id: st("note_id"), url: st("url"), title: st("title"), ..Default::default() }),
        // schedule_add — plan 이 이미 검증했다(형식 오류면 여기 오지 않는다).
        _ => {
            let (y, m, d) = st("date").as_deref().and_then(|x| split_date(x).ok()).map(|(y, m, d)| (Some(y), Some(m), Some(d))).unwrap_or((None, None, None));
            let (start, end) = st("time").as_deref().and_then(|t| split_time(t).ok()).unwrap_or((None, None));
            (
                AiPlanActionKind::AddDate,
                AiPlanActionPayload {
                    note_id: st("note_id"),
                    year: y,
                    month: m,
                    day: d,
                    start_time: start,
                    end_time: end,
                    rrule: st("rrule"),
                    remind: a.get("remind").and_then(Value::as_bool),
                    label: st("title"),
                    ..Default::default()
                },
            )
        }
    };
    AiPlanAction { action_id, kind, payload }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_and_date_parsing() {
        assert_eq!(split_time("09:00").unwrap(), (Some("09:00".into()), None));
        assert_eq!(split_time("09:00-10:30").unwrap(), (Some("09:00".into()), Some("10:30".into())));
        assert!(split_time("9시").is_err());
        assert_eq!(split_date("2026-11-03").unwrap(), (2026, 11, 3));
        assert!(split_date("11/03").is_err());
    }

    #[test]
    fn write_tools_are_not_in_the_read_gate() {
        for (n, _, _) in WRITE_TOOLS {
            assert!(!super::super::tools::is_allowed(n, true), "{n} must not pass the read-only gate");
        }
    }

    #[test]
    fn habit_check_plan_validates_scope_and_dates() {
        use crate::db::migrations;
        let mut conn = Connection::open_in_memory().unwrap();
        migrations::run(&mut conn).unwrap();
        let ws: String = conn.query_row("SELECT id FROM workspaces LIMIT 1", [], |r| r.get(0)).unwrap();
        let h = crate::repo::habits::create(&conn, &ws, "독서", Some("📚"), None, 127, None, Default::default()).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-01-01T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        let p = |args: Value| plan(&conn, &ws, None, "habit_check", &args);
        let ok = p(json!({ "habit_id": h.id, "day": "2026-10-01" })).unwrap();
        assert_eq!((ok.summary.as_str(), ok.args["done"].as_bool(), ok.note_id.is_none()), ("📚 독서 · 2026-10-01", Some(true), true));
        let off = p(json!({ "habit_id": h.id, "day": "2026-10-01", "done": false })).unwrap();
        assert!(off.summary.ends_with("(해제)"));
        // day 생략 = 오늘 — 정규화된 args 에 날짜가 박힌다.
        assert!(p(json!({ "habit_id": h.id })).unwrap().args["day"].as_str().is_some_and(|d| d.len() == 10));
        assert!(p(json!({ "habit_id": "nope", "day": "2026-10-01" })).is_err());
        assert!(p(json!({ "habit_id": h.id, "day": "2025-12-31" })).is_err(), "만든 날 이전");
        assert!(p(json!({ "habit_id": h.id, "day": "10/01" })).is_err());
        // 다른 노트북의 습관은 이 노트북 챗이 못 건드린다.
        let other = crate::repo::workspaces::create(&mut conn, "다른 노트북").unwrap();
        assert!(plan(&conn, &other.id, None, "habit_check", &json!({ "habit_id": h.id, "day": "2026-10-01" })).is_err());
    }
}
