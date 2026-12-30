// automation/cond.rs — 단계 조건 일반형(`scope_json.conds`, PLAN-2026-11-11 6차 Y 계약 · GRILL H4). 배열 = 그리고, 없음/빈 배열 = 조건 없음.
// 앱이 SQL/코드로 거른다(AI 호출 전) — 따로 도는 역할의 묶음 후보(`roles::batch_candidates`: 범위 폴더 · prev · 노트 변화 입력 모두)와
// 정돈에 실려 가는 역할(`roles::eligible`)이 이 한 곳을 지난다. 저장 관문(`def::validate_user_kind`)이 `parse` 로 모양을 검증한다(모르는 field·op = 거부,
// 5차 `scope.cond` 도 거부 — V126 이 conds 로 옮겼다). 조건에 안 맞는 노트는 원장에 넣지 않는다(시간이 지나면 맞게 되는 조건이 있다).
//
// 한 줄 = `{field, op, value?, n?, unit?, from?}`:
//   날짜 field created(만든 날) · edited(고친 날 = 노트·섹션 updated_at 중 늦은 것) · opened(연 날 = notes.last_opened_at, 기록 없으면 edited — E1) ·
//        event(노트 속 일정 = 일(day)까지 정한 단발 날짜의 끝(종료일, 없으면 시작일), 여러 개면 하나라도)
//        op before(기준에서 n 이상 앞) · within(기준 ± n 안) · after(기준에서 n 이상 뒤) · n 1..=3650 · unit day|week|month(=7·30일) · from today|event|created(기본 today).
//        ponytail: 달 = 30일 — 달력 달이 필요하면 SQLite 'months' 수식어로.
//        기준·대상이 일정(event)이면 로컬 날짜(자정) 단위, 그 밖은 시각 단위(today = 지금). 그래서 event before 1 = "오늘보다 앞 날짜"(5차 date_past).
//   tag has|not value · type is|not clip|voice|image · link_in none|atleast n(휴지통 아닌 **다른** 노트의 내부 링크 수)
//   status is|not value(칸반 상태 키) · favorite is|not · title has|not value(대소문자 무시 부분 일치) · length lt|gt n(정돈 본문의 비지 않은 줄 수).
//   type: clip = 수집 표식(`origin_source_id`) 또는 웹 링크 첨부 · voice = 음성 첨부 · image = 이미지 첨부.
use crate::error::{db as dberr, AppResult};
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateField {
    Created,
    Edited,
    Opened,
    Event,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateOp {
    Before,
    Within,
    After,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Cond {
    /// (대상, 비교, 일수, 기준) — 기준 None = 오늘, 그 밖은 Event·Created.
    Date(DateField, DateOp, i64, Option<DateField>),
    Tag(bool, String),
    Type(bool, &'static str),
    /// None = 링크 없음, Some(n) = n 개 이상.
    LinkIn(Option<i64>),
    Status(bool, String),
    Favorite(bool),
    Title(bool, String),
    /// (lt?, n) — lt = n 줄보다 짧다, 아니면 n 줄보다 길다.
    Length(bool, usize),
    /// 저장 관문을 지나지 않은 모양(옛 `cond` 포함) — 아무 노트와도 안 맞는다(조건 없는 것처럼 전부 돌지 않게).
    Invalid,
}

pub const FIELDS: [&str; 11] = ["created", "edited", "opened", "event", "tag", "type", "link_in", "status", "favorite", "title", "length"];
const TYPES: [&str; 3] = ["clip", "voice", "image"];
/// 한 단계의 조건 줄 수 상한.
pub const MAX_CONDS: usize = 10;

fn date_field(s: &str) -> Option<DateField> {
    Some(match s {
        "created" => DateField::Created,
        "edited" => DateField::Edited,
        "opened" => DateField::Opened,
        "event" => DateField::Event,
        _ => return None,
    })
}

/// 줄 하나. 모양이 틀리면 Err(이유 — 저장 관문이 그대로 돌려준다).
fn parse_one(v: &Value, i: usize) -> Result<Cond, String> {
    let at = |k: &str| format!("scope.conds[{i}].{k}");
    let o = v.as_object().ok_or(format!("scope.conds[{i}] must be an object {{field, op, …}}"))?;
    let field = o.get("field").and_then(Value::as_str).ok_or(format!("{} is required", at("field")))?;
    let op = o.get("op").and_then(Value::as_str).ok_or(format!("{} is required", at("op")))?;
    let allowed: &[&str] = match field {
        "created" | "edited" | "opened" | "event" => &["field", "op", "n", "unit", "from"],
        "tag" | "type" | "status" | "title" => &["field", "op", "value"],
        "link_in" | "length" => &["field", "op", "n"],
        "favorite" => &["field", "op"],
        _ => return Err(format!("{} must be one of {:?}", at("field"), FIELDS)),
    };
    if let Some(k) = o.keys().find(|k| !allowed.contains(&k.as_str())) {
        return Err(format!("{} is not allowed for field '{field}'", at(k)));
    }
    let bad_op = |ops: &[&str]| format!("{} must be one of {ops:?} for field '{field}'", at("op"));
    let pick = |ops: &[&str]| -> Result<bool, String> { ops.iter().position(|x| *x == op).map(|p| p == 0).ok_or_else(|| bad_op(ops)) };
    let n = |lo: i64, hi: i64| o.get("n").and_then(Value::as_i64).filter(|n| (lo..=hi).contains(n)).ok_or(format!("{} must be {lo}..={hi}", at("n")));
    let text = || o.get("value").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && s.chars().count() <= 100).map(str::to_string).ok_or(format!("{} must be a non-empty text (≤100)", at("value")));
    Ok(match field {
        "tag" => Cond::Tag(pick(&["has", "not"])?, text()?),
        "status" => Cond::Status(pick(&["is", "not"])?, text()?),
        "title" => Cond::Title(pick(&["has", "not"])?, text()?),
        "type" => {
            let is = pick(&["is", "not"])?;
            let t = o.get("value").and_then(Value::as_str).and_then(|t| TYPES.iter().find(|x| **x == t)).ok_or(format!("{} must be one of {TYPES:?}", at("value")))?;
            Cond::Type(is, t)
        }
        "favorite" => Cond::Favorite(pick(&["is", "not"])?),
        "link_in" => match op {
            "none" if o.get("n").is_none() => Cond::LinkIn(None),
            "none" => return Err(format!("{} is not allowed with op 'none'", at("n"))),
            "atleast" => Cond::LinkIn(Some(n(1, 3650)?)),
            _ => return Err(bad_op(&["none", "atleast"])),
        },
        "length" => Cond::Length(pick(&["lt", "gt"])?, n(1, 3650)? as usize),
        _ => {
            let f = date_field(field).expect("date field");
            let op = match op {
                "before" => DateOp::Before,
                "within" => DateOp::Within,
                "after" => DateOp::After,
                _ => return Err(bad_op(&["before", "within", "after"])),
            };
            let unit = match o.get("unit").map(|u| u.as_str()) {
                None | Some(Some("day")) => 1,
                Some(Some("week")) => 7,
                Some(Some("month")) => 30,
                _ => return Err(format!("{} must be one of [\"day\", \"week\", \"month\"]", at("unit"))),
            };
            let from = match o.get("from").map(|u| u.as_str()) {
                None | Some(Some("today")) => None,
                Some(Some("event")) => Some(DateField::Event),
                Some(Some("created")) => Some(DateField::Created),
                _ => return Err(format!("{} must be one of [\"today\", \"event\", \"created\"]", at("from"))),
            };
            if from == Some(f) {
                return Err(format!("{} cannot be the same date as the field", at("from")));
            }
            Cond::Date(f, op, n(1, 3650)? * unit, from)
        }
    })
}

/// `scope` → 조건 줄들. 없거나 null·빈 배열 = Ok(빈 목록). 옛 `cond`(5차)는 거부.
pub fn parse(scope: &Value) -> Result<Vec<Cond>, String> {
    if scope.get("cond").is_some() {
        return Err("scope.cond was replaced by scope.conds [{field, op, …}]".into());
    }
    let Some(v) = scope.get("conds").filter(|v| !v.is_null()) else { return Ok(vec![]) };
    let a = v.as_array().ok_or("scope.conds must be a list of {field, op, …}")?;
    if a.len() > MAX_CONDS {
        return Err(format!("scope.conds can hold at most {MAX_CONDS} conditions"));
    }
    a.iter().enumerate().map(|(i, c)| parse_one(c, i)).collect()
}

/// 실행 쪽 읽기 — 틀린 모양은 `[Invalid]`(아무것도 안 맞음) + 진단 한 줄.
pub fn of_scope(scope: &Value) -> Vec<Cond> {
    match parse(scope) {
        Ok(c) => c,
        Err(e) => {
            // 틱마다 읽히므로 같은 모양은 한 번만 남긴다(프로세스 수명 동안).
            static SEEN: std::sync::OnceLock<parking_lot::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
            let key = format!("{}|{}", scope.get("cond").map(Value::to_string).unwrap_or_default(), scope.get("conds").map(Value::to_string).unwrap_or_default());
            if SEEN.get_or_init(Default::default).lock().insert(key) {
                crate::diag::warn("automation", "cond_invalid", e);
            }
            vec![Cond::Invalid]
        }
    }
}

/// 조건이 `opened` 를 쓰나(검사 info `opened_fallback`).
pub fn uses_opened(conds: &[Cond]) -> bool {
    conds.iter().any(|c| matches!(c, Cond::Date(DateField::Opened, ..)))
}

const EDITED: &str = "MAX(n.updated_at, COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), ''))";
const EVENT_ROWS: &str = "FROM note_dates d WHERE d.note_id=n.id AND d.rrule IS NULL AND d.day IS NOT NULL";
const EVENT_DATE: &str = "julianday(printf('%04d-%02d-%02d', COALESCE(d.end_year, d.year), COALESCE(d.end_month, d.month), COALESCE(d.end_day, d.day)))";

fn julian(f: DateField) -> String {
    match f {
        DateField::Created => "julianday(n.created_at)".into(),
        DateField::Edited => format!("julianday({EDITED})"),
        DateField::Opened => format!("julianday(COALESCE(n.last_opened_at, {EDITED}))"),
        DateField::Event => EVENT_DATE.into(),
    }
}

/// 날짜 줄의 SQL(노트 `n` 한 행 위). ?2 = 로컬 오늘(YYYY-MM-DD). 일정이 끼면 일정 행 중 하나라도(EXISTS).
fn date_sql(f: DateField, op: DateOp, days: i64, from: Option<DateField>) -> String {
    let base = match from {
        None if f == DateField::Event => "julianday(?2)".to_string(),
        None => "julianday('now')".to_string(),
        // 기준이 일정 — 일정 행 별칭 e(대상 쪽은 n 의 칸).
        Some(DateField::Event) => EVENT_DATE.replace("d.", "e."),
        Some(other) => julian(other),
    };
    let cmp = |x: &str| match op {
        DateOp::Before => format!("{x} <= {base} - {days}"),
        DateOp::After => format!("{x} >= {base} + {days}"),
        DateOp::Within => format!("{x} BETWEEN {base} - {days} AND {base} + {days}"),
    };
    let body = if f == DateField::Event { format!("EXISTS (SELECT 1 {EVENT_ROWS} AND {})", cmp(EVENT_DATE)) } else { cmp(&julian(f)) };
    if from == Some(DateField::Event) {
        format!("EXISTS (SELECT 1 {} AND {body})", EVENT_ROWS.replace("d.", "e.").replace("note_dates d", "note_dates e"))
    } else {
        body
    }
}

/// 본문이 필요 없는 부분(SQL) — `length` 는 참으로 둔다(본문 쪽 `body_ok`).
fn sql_ok(conn: &Connection, c: &Cond, note_id: &str) -> AppResult<bool> {
    let not = |pos: bool, s: String| if pos { s } else { format!("NOT ({s})") };
    let (expr, arg): (String, String) = match c {
        Cond::Date(f, op, days, from) => (date_sql(*f, *op, *days, *from), chrono::Local::now().format("%Y-%m-%d").to_string()),
        Cond::Tag(has, t) => (not(*has, "EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=n.id AND lower(t.name)=lower(?2))".into()), t.clone()),
        Cond::Type(is, "clip") => (not(*is, "(n.origin_source_id IS NOT NULL OR EXISTS (SELECT 1 FROM attachments a WHERE a.note_id=n.id AND a.kind=?2))".into()), "link".into()),
        Cond::Type(is, t) => (not(*is, "EXISTS (SELECT 1 FROM attachments a WHERE a.note_id=n.id AND a.kind=?2)".into()), if *t == "voice" { "audio".into() } else { "image".into() }),
        Cond::LinkIn(at) => {
            let count = "(SELECT COUNT(DISTINCT a.note_id) FROM attachments a JOIN notes ln ON ln.id=a.note_id WHERE a.kind='internal' AND a.url=n.id AND a.note_id<>n.id AND ln.deleted_at IS NULL)";
            match at {
                None => (format!("{count} = 0"), String::new()),
                Some(k) => (format!("{count} >= CAST(?2 AS INTEGER)"), k.to_string()),
            }
        }
        Cond::Status(is, s) => (not(*is, "COALESCE(n.status, '') = ?2".into()), s.clone()),
        Cond::Favorite(is) => (format!("n.is_favorite = {}", *is as i64), String::new()),
        Cond::Title(has, s) => (not(*has, "instr(lower(n.title), lower(?2)) > 0".into()), s.clone()),
        Cond::Length(..) => return Ok(true),
        Cond::Invalid => return Ok(false),
    };
    // `?2 IS ?2` = 늘 참 — 둘째 인자를 쓰지 않는 줄도 같은 두 인자로 부르게.
    let sql = format!("SELECT ({expr}) FROM notes n WHERE n.id=?1 AND ?2 IS ?2");
    Ok(conn.query_row(&sql, params![note_id, arg], |r| r.get::<_, Option<bool>>(0)).map_err(dberr)?.unwrap_or(false))
}

/// 비지 않은 줄 수 — 줄 = HTML 블록 끝(</p>·<br>·</li>·</h…>)도 줄바꿈으로 센 뒤 태그만 남은 줄은 빈 줄.
fn lines(body: &str) -> usize {
    let text = ["</p>", "<br>", "<br/>", "<br />", "</li>", "</h1>", "</h2>", "</h3>", "</blockquote>"].iter().fold(body.to_string(), |t, tag| t.replace(tag, "\n"));
    let visible = |l: &str| -> bool {
        let mut inside = false;
        l.chars().any(|ch| match ch {
            '<' => {
                inside = true;
                false
            }
            '>' => {
                inside = false;
                false
            }
            c => !inside && !c.is_whitespace(),
        })
    };
    text.lines().filter(|l| visible(l)).count()
}

/// 본문 쪽 — `length` 만 본다.
pub fn body_ok(conds: &[Cond], body: &str) -> bool {
    conds.iter().all(|c| match c {
        Cond::Length(lt, n) => if *lt { lines(body) < *n } else { lines(body) > *n },
        _ => true,
    })
}

fn needs_body(conds: &[Cond]) -> bool {
    conds.iter().any(|c| matches!(c, Cond::Length(..)))
}

/// SQL 쪽만(본문 읽기 전에 거를 때) — `length` 는 참.
pub fn sql_matches(conn: &Connection, conds: &[Cond], note_id: &str) -> AppResult<bool> {
    for c in conds {
        if !sql_ok(conn, c, note_id)? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// 노트 하나가 조건 전부에 맞나 — `body` 가 있으면 그것으로, 없고 `length` 가 있으면 정돈 본문을 읽는다.
pub fn matches(conn: &Connection, conds: &[Cond], note_id: &str, body: Option<&str>) -> AppResult<bool> {
    if !sql_matches(conn, conds, note_id)? {
        return Ok(false);
    }
    if !needs_body(conds) {
        return Ok(true);
    }
    Ok(match body {
        Some(b) => body_ok(conds, b),
        None => body_ok(conds, &crate::repo::automation::brain::tidy_body(conn, note_id)?),
    })
}

/// V126 — 5차 `cond`(8종) 한 줄 → 일반형 한 줄. 모르는 모양은 None(이관이 그 단계를 `[Invalid]` 와 같은 "아무것도 안 맞음"으로 남긴다).
/// stale_days 의 "n일 안에 인용 없음" 절은 일반형에 시간 창이 없어 떨어진다(고친 날만 남음 — 보고서 편차).
pub fn from_legacy(c: &Value) -> Option<Value> {
    let o = c.as_object()?;
    let s = |k: &str| o.get(k).and_then(Value::as_str);
    Some(match s("kind")? {
        "stale_days" => json!({ "field": "edited", "op": "before", "n": o.get("n")?.as_i64()?.clamp(1, 3650), "unit": "day" }),
        "new_days" => json!({ "field": "created", "op": "within", "n": o.get("n")?.as_i64()?.clamp(1, 3650), "unit": "day" }),
        "date_past" => json!({ "field": "event", "op": "before", "n": 1, "unit": "day" }),
        "tag" => json!({ "field": "tag", "op": "has", "value": s("tag")? }),
        "type" => json!({ "field": "type", "op": "is", "value": s("type")? }),
        "status" => json!({ "field": "status", "op": "is", "value": s("status")? }),
        "unpinned" => json!({ "field": "favorite", "op": "not" }),
        "short" => json!({ "field": "length", "op": "lt", "n": o.get("lines").and_then(Value::as_i64).unwrap_or(3) }),
        _ => return None,
    })
}

/// V126 — scope 객체에서 `cond` 를 지우고 `conds` 로(이미 conds 가 있으면 옛 줄을 앞에 더한다). 바뀌었으면 true.
/// 옮길 수 없는 옛 줄은 `{field:"_"}`(관문이 거부하는 모양) — 실행은 `[Invalid]`(아무것도 안 맞음)로 남고 검사가 gate 로 알린다(조용히 "조건 없음"이 되지 않게).
pub fn migrate_scope(scope: &mut Map<String, Value>) -> bool {
    let Some(old) = scope.remove("cond") else { return false };
    if old.is_null() {
        return true;
    }
    let line = from_legacy(&old).unwrap_or_else(|| json!({ "field": "_" }));
    let mut list = vec![line];
    if let Some(Value::Array(a)) = scope.remove("conds") {
        list.extend(a);
    }
    scope.insert("conds".into(), Value::Array(list));
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: Value) -> Result<Vec<Cond>, String> {
        parse(&json!({ "conds": [v] }))
    }

    #[test]
    fn parse_accepts_every_field_and_op_and_rejects_the_rest() {
        assert_eq!(parse(&json!({})), Ok(vec![]));
        assert_eq!(parse(&json!({ "conds": [] })), Ok(vec![]));
        assert_eq!(parse(&json!({ "conds": null })), Ok(vec![]));
        let today = None;
        assert_eq!(p(json!({ "field": "created", "op": "within", "n": 7 })), Ok(vec![Cond::Date(DateField::Created, DateOp::Within, 7, today)]));
        assert_eq!(p(json!({ "field": "edited", "op": "before", "n": 2, "unit": "week" })), Ok(vec![Cond::Date(DateField::Edited, DateOp::Before, 14, today)]));
        assert_eq!(p(json!({ "field": "opened", "op": "before", "n": 1, "unit": "month" })), Ok(vec![Cond::Date(DateField::Opened, DateOp::Before, 30, today)]));
        assert_eq!(p(json!({ "field": "event", "op": "after", "n": 3, "from": "created" })), Ok(vec![Cond::Date(DateField::Event, DateOp::After, 3, Some(DateField::Created))]));
        assert_eq!(p(json!({ "field": "edited", "op": "after", "n": 3, "from": "event" })), Ok(vec![Cond::Date(DateField::Edited, DateOp::After, 3, Some(DateField::Event))]));
        assert_eq!(p(json!({ "field": "tag", "op": "not", "value": "회의" })), Ok(vec![Cond::Tag(false, "회의".into())]));
        assert_eq!(p(json!({ "field": "type", "op": "is", "value": "voice" })), Ok(vec![Cond::Type(true, "voice")]));
        assert_eq!(p(json!({ "field": "link_in", "op": "none" })), Ok(vec![Cond::LinkIn(None)]));
        assert_eq!(p(json!({ "field": "link_in", "op": "atleast", "n": 2 })), Ok(vec![Cond::LinkIn(Some(2))]));
        assert_eq!(p(json!({ "field": "status", "op": "not", "value": "done" })), Ok(vec![Cond::Status(false, "done".into())]));
        assert_eq!(p(json!({ "field": "favorite", "op": "is" })), Ok(vec![Cond::Favorite(true)]));
        assert_eq!(p(json!({ "field": "title", "op": "has", "value": "회의" })), Ok(vec![Cond::Title(true, "회의".into())]));
        assert_eq!(p(json!({ "field": "length", "op": "gt", "n": 5 })), Ok(vec![Cond::Length(false, 5)]));
        for bad in [
            json!({ "field": "nope", "op": "is" }),
            json!({ "field": "_", "op": "is" }),
            json!({ "op": "is" }),
            json!("tag"),
            json!({ "field": "created", "op": "is", "n": 1 }),
            json!({ "field": "created", "op": "within" }),
            json!({ "field": "created", "op": "within", "n": 0 }),
            json!({ "field": "created", "op": "within", "n": 3651 }),
            json!({ "field": "created", "op": "within", "n": 1, "unit": "year" }),
            json!({ "field": "created", "op": "within", "n": 1, "from": "created" }),
            json!({ "field": "created", "op": "within", "n": 1, "from": "edited" }),
            json!({ "field": "tag", "op": "has", "value": " " }),
            json!({ "field": "tag", "op": "is", "value": "a" }),
            json!({ "field": "type", "op": "is", "value": "video" }),
            json!({ "field": "link_in", "op": "none", "n": 1 }),
            json!({ "field": "link_in", "op": "atleast" }),
            json!({ "field": "favorite", "op": "is", "value": "x" }),
            json!({ "field": "length", "op": "eq", "n": 3 }),
        ] {
            assert!(p(bad.clone()).is_err(), "{bad}");
        }
        assert!(parse(&json!({ "cond": { "kind": "unpinned" } })).is_err(), "옛 cond 는 저장 관문이 거부");
        assert!(parse(&json!({ "conds": {} })).is_err());
        assert_eq!(of_scope(&json!({ "cond": { "kind": "unpinned" } })), vec![Cond::Invalid], "실행에서 옛 cond 는 '조건 없음'이 아니라 아무것도 안 맞음");
    }

    #[test]
    fn length_counts_non_empty_lines_including_html_blocks() {
        let lt3 = [Cond::Length(true, 3)];
        assert!(body_ok(&lt3, "한 줄\n\n두 줄"));
        assert!(!body_ok(&lt3, "하나\n둘\n셋"));
        assert!(body_ok(&lt3, "<p>하나</p><p></p><p>둘</p>"));
        assert!(!body_ok(&lt3, "<p>하나</p><p>둘</p><p>셋</p>"));
        assert!(body_ok(&[Cond::Length(false, 2)], "1\n2\n3") && !body_ok(&[Cond::Length(false, 3)], "1\n2\n3"));
    }

    /// 각 field·op 가 SQL/코드로 노트를 가른다(AI 호출 없음). 5차 8종과 그 이관 결과가 같은 노트를 고른다.
    #[test]
    fn each_field_filters_notes_from_the_data_and_legacy_conds_migrate_to_the_same_choice() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let mk = |conn: &mut Connection, title: &str| crate::repo::notes::create(conn, &material, Some(title.into()), None).unwrap().note.id;
        let (a, b) = (mk(&mut conn, "회의 메모"), mk(&mut conn, "b"));
        let one = |c: Value| p(c).unwrap();
        let m = |conn: &Connection, c: &[Cond], id: &str| matches(conn, c, id, None).unwrap();
        // 날짜 — a 는 오래된 노트, b 는 방금.
        conn.execute("UPDATE notes SET created_at='2020-01-01T00:00:00Z', updated_at='2020-01-01T00:00:00Z' WHERE id=?1", [&a]).unwrap();
        conn.execute("UPDATE sections SET updated_at='2020-01-01T00:00:00Z' WHERE note_id=?1", [&a]).unwrap();
        let old_edit = one(json!({ "field": "edited", "op": "before", "n": 90 }));
        assert!(m(&conn, &old_edit, &a) && !m(&conn, &old_edit, &b));
        let new_created = one(json!({ "field": "created", "op": "within", "n": 7 }));
        assert!(!m(&conn, &new_created, &a) && m(&conn, &new_created, &b));
        // 고친 날이 만든 날로부터 1주 넘게 뒤 — b 는 방금 만들고 고침.
        conn.execute("UPDATE notes SET created_at='2020-01-01T00:00:00Z' WHERE id=?1", [&b]).unwrap();
        let edited_late = one(json!({ "field": "edited", "op": "after", "n": 1, "unit": "week", "from": "created" }));
        assert!(m(&conn, &edited_late, &b) && !m(&conn, &edited_late, &a));
        // opened — 기록이 없으면 고친 날로 대신.
        let not_opened = one(json!({ "field": "opened", "op": "before", "n": 30 }));
        assert!(m(&conn, &not_opened, &a), "기록 없음 → edited(2020)");
        conn.execute("UPDATE notes SET last_opened_at=?2 WHERE id=?1", params![a, crate::util::now_iso()]).unwrap();
        assert!(!m(&conn, &not_opened, &a), "방금 열었다");
        assert!(uses_opened(&not_opened) && !uses_opened(&old_edit));
        // link_in — 다른 노트의 내부 링크.
        let none = one(json!({ "field": "link_in", "op": "none" }));
        let two = one(json!({ "field": "link_in", "op": "atleast", "n": 1 }));
        assert!(m(&conn, &none, &a) && !m(&conn, &two, &a));
        conn.execute("INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES ('l1', ?1, 'a', 'internal', ?2, 0, ?3)", params![b, a, crate::util::now_iso()]).unwrap();
        assert!(!m(&conn, &none, &a) && m(&conn, &two, &a));
        // tag · status · favorite · title.
        crate::repo::note_tags::set_tags(&mut conn, &a, vec!["회의".into()]).unwrap();
        let tag = one(json!({ "field": "tag", "op": "has", "value": "회의" }));
        let untag = one(json!({ "field": "tag", "op": "not", "value": "회의" }));
        assert!(m(&conn, &tag, &a) && !m(&conn, &tag, &b) && !m(&conn, &untag, &a) && m(&conn, &untag, &b));
        conn.execute("UPDATE notes SET status='done' WHERE id=?1", [&b]).unwrap();
        let done = one(json!({ "field": "status", "op": "is", "value": "done" }));
        let undone = one(json!({ "field": "status", "op": "not", "value": "done" }));
        assert!(m(&conn, &done, &b) && !m(&conn, &done, &a) && m(&conn, &undone, &a) && !m(&conn, &undone, &b));
        conn.execute("UPDATE notes SET is_favorite=1 WHERE id=?1", [&a]).unwrap();
        let fav = one(json!({ "field": "favorite", "op": "is" }));
        let unfav = one(json!({ "field": "favorite", "op": "not" }));
        assert!(m(&conn, &fav, &a) && !m(&conn, &fav, &b) && !m(&conn, &unfav, &a) && m(&conn, &unfav, &b));
        let title = one(json!({ "field": "title", "op": "has", "value": "회의" }));
        let untitle = one(json!({ "field": "title", "op": "not", "value": "회의" }));
        assert!(m(&conn, &title, &a) && !m(&conn, &title, &b) && !m(&conn, &untitle, &a) && m(&conn, &untitle, &b));
        // type — 첨부 종류 · 수집 표식.
        conn.execute("INSERT INTO attachments(id, note_id, name, kind, rel_path, position, created_at) VALUES ('v1', ?1, 'v.m4a', 'audio', 'x/v.m4a', 0, 't')", [&a]).unwrap();
        conn.execute("INSERT INTO attachments(id, note_id, name, kind, rel_path, position, created_at) VALUES ('i1', ?1, 'i.png', 'image', 'x/i.png', 0, 't')", [&b]).unwrap();
        let voice = one(json!({ "field": "type", "op": "is", "value": "voice" }));
        let no_image = one(json!({ "field": "type", "op": "not", "value": "image" }));
        let clip = one(json!({ "field": "type", "op": "is", "value": "clip" }));
        assert!(m(&conn, &voice, &a) && !m(&conn, &voice, &b) && m(&conn, &no_image, &a) && !m(&conn, &no_image, &b));
        assert!(!m(&conn, &clip, &a));
        conn.execute("INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES ('w1', ?1, 'web', 'link', 'https://example.com', 1, 't')", [&a]).unwrap();
        assert!(m(&conn, &clip, &a), "웹 링크 첨부");
        // event — 일까지 정한 날짜. before 1 = 오늘보다 앞.
        let past = one(json!({ "field": "event", "op": "before", "n": 1 }));
        let soon = one(json!({ "field": "event", "op": "within", "n": 7 }));
        assert!(!m(&conn, &past, &a), "연도만 있는 기본 날짜는 일정이 아니다");
        conn.execute("UPDATE note_dates SET year=2020, month=1, day=2 WHERE note_id=?1 AND position=0", [&a]).unwrap();
        assert!(m(&conn, &past, &a) && !m(&conn, &soon, &a));
        let today = chrono::Local::now().date_naive();
        let set_day = |conn: &Connection, id: &str, d: chrono::NaiveDate| {
            use chrono::Datelike;
            conn.execute("UPDATE note_dates SET year=?2, month=?3, day=?4 WHERE note_id=?1 AND position=0", params![id, d.year(), d.month(), d.day()]).unwrap();
        };
        set_day(&conn, &b, today);
        assert!(!m(&conn, &past, &b), "오늘 일정은 지난 일정이 아니다");
        assert!(m(&conn, &soon, &b));
        set_day(&conn, &b, today - chrono::Duration::days(1));
        assert!(m(&conn, &past, &b), "어제 = before 1");
        // 일정이 만든 날로부터 3일 넘게 뒤 — b 는 2020 에 만듦.
        assert!(m(&conn, &one(json!({ "field": "event", "op": "after", "n": 3, "from": "created" })), &b));
        // 고친 날이 일정 날로부터 1일 넘게 뒤 — a 는 2020-01-01 에 고쳤고 일정은 2020-01-02.
        assert!(!m(&conn, &one(json!({ "field": "edited", "op": "after", "n": 1, "from": "event" })), &a));
        // length — 본문.
        let short = one(json!({ "field": "length", "op": "lt", "n": 3 }));
        assert!(matches(&conn, &short, &a, Some("한 줄")).unwrap() && !matches(&conn, &short, &a, Some("1\n2\n3")).unwrap());
        // 그리고 — 둘 다 맞아야.
        let both: Vec<Cond> = tag.iter().chain(&unfav).cloned().collect();
        assert!(!m(&conn, &both, &a), "a 는 즐겨찾기");
        assert!(!m(&conn, &[Cond::Invalid], &a), "틀린 모양은 아무것도 안 맞는다");
        assert!(matches(&conn, &[], &a, None).unwrap(), "조건 없음");
        // 5차 8종 → 이관 결과가 같은 노트를 고른다(stale_days 는 인용 절이 떨어진다 — from_legacy 주석).
        for (legacy, pick) in [
            (json!({ "kind": "new_days", "n": 7 }), vec![false, false]),
            (json!({ "kind": "date_past" }), vec![true, true]),
            (json!({ "kind": "tag", "tag": "회의" }), vec![true, false]),
            (json!({ "kind": "type", "type": "voice" }), vec![true, false]),
            (json!({ "kind": "status", "status": "done" }), vec![false, true]),
            (json!({ "kind": "unpinned" }), vec![false, true]),
        ] {
            let mut scope = json!({ "roles": ["material"], "cond": legacy.clone() }).as_object().cloned().unwrap();
            assert!(migrate_scope(&mut scope));
            let conds = parse(&Value::Object(scope)).unwrap_or_else(|e| panic!("{legacy}: {e}"));
            assert_eq!(vec![m(&conn, &conds, &a), m(&conn, &conds, &b)], pick, "{legacy}");
        }
        let mut s = json!({ "cond": { "kind": "short", "lines": 5 } }).as_object().cloned().unwrap();
        migrate_scope(&mut s);
        assert_eq!(parse(&Value::Object(s)).unwrap(), vec![Cond::Length(true, 5)]);
        let mut s = json!({ "cond": { "kind": "stale_days", "n": 90 } }).as_object().cloned().unwrap();
        migrate_scope(&mut s);
        assert_eq!(parse(&Value::Object(s)).unwrap(), vec![Cond::Date(DateField::Edited, DateOp::Before, 90, None)]);
        let mut s = json!({ "cond": { "kind": "weird" } }).as_object().cloned().unwrap();
        migrate_scope(&mut s);
        assert!(parse(&Value::Object(s.clone())).is_err() && of_scope(&Value::Object(s)) == vec![Cond::Invalid], "옮길 수 없는 옛 줄은 '조건 없음'이 되지 않는다");
    }
}
