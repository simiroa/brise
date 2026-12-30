// repo::live_view — 살아 있는 답(chat-answer-ui W10): 본문의 ```brise-view 펜스 하나 = 조건 몇 줄. 값은 어디에도 저장하지 않는다 —
// 카드(프런트 NodeView)와 내보내기가 열 때마다·내보낼 때 여기서 다시 읽는다.
//
// 형식은 사람이 읽는 `칸: 값` 줄이다(JSON 아님 — 이전 버전 앱·다른 앱이 봐도 뜻이 통하게). 파서는 이 파일 하나뿐이고 엄격하다:
// 모르는 view·칸, 두 번 적은 칸, 상한 초과는 전부 None → 화면은 원래 코드 블록 그대로, 내보내기도 원문 그대로.
// 값을 만드는 자리는 챗 읽기 도구(`pet::tools::read_for_user`)와 같다 — 다만 사용자 자신의 화면이라 AI 제외 폴더를 걸러 내지 않는다.
//
// 없는 폴더·태그·상태는 조건에서 빼지 않는다(넓어진 목록을 보여주지 않는다) — `missing` 으로 알리고 값은 비운다.
use super::pet::{tools, PetAction};
use crate::error::AppResult;
use chrono::{Datelike, Duration, NaiveDate};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

/// 펜스 언어 이름 — 프런트 `lib/liveView.ts` 의 LIVE_VIEW_LANG 과 같다.
pub const LANG: &str = "brise-view";
const MAX_SOURCE: usize = 2000;
const MAX_LINES: usize = 20;
const MAX_VALUE: usize = 200;
const MAX_FOLDERS: usize = 5;
const MAX_TAGS: usize = 10;
/// 보여주는 줄 상한(챗 도구의 MAX_ROWS 와 같다).
const MAX_ROWS: i64 = 50;
/// 절대 기간 상한(일) — 달마다 한 번씩 읽으므로.
const MAX_RANGE_DAYS: i64 = 366;

/// `이름 (id)` 로 적은 것 — 이름은 사람용, 판정은 id 로.
#[derive(Debug, Clone, PartialEq)]
struct Named {
    name: String,
    id: String,
}

#[derive(Debug, Clone, PartialEq)]
enum Range {
    Today,
    ThisWeek,
    Next14,
    Days(NaiveDate, NaiveDate),
}

#[derive(Debug, Clone, PartialEq, Default)]
struct Notes {
    tags: Vec<String>,
    status: Option<Named>,
    folders: Vec<Named>,
    favorite: bool,
    years: Option<(Option<i64>, Option<i64>)>,
    limit: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
enum Kind {
    Notes(Notes),
    Schedule(Range),
    Board,
    Tags,
    Habits,
    Routines,
    /// K6 데이터 블록 — 같은 노트의 시트 값·표·지표·차트(PLAN-2026-12-04-section-kinds-split §4.5).
    Sheet(SheetBlock),
    /// 같은 노트의 글 섹션 한 개.
    Section(Named),
    /// `att:<id>`(내 영상 첨부) 또는 https 링크.
    Video(String),
    /// 같은 노트의 포인트 하나(첨부 행 kind='bookmark', url "<section_id>#pt-<id>") — PLAN-2026-12-07-points P4.
    /// ponytail: 각주(data-footnote id)는 안 푼다 — 각주는 첨부 행이 없는 별도 종류라 `view: point` 는 저장형 포인트만.
    Point(Named),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Show {
    Value,
    Table,
    Kpi,
    Chart,
}

#[derive(Debug, Clone, PartialEq)]
struct SheetBlock {
    sheet: Named,
    show: Show,
    /// A1 한 칸 또는 `B2:D9`. chart 는 없다.
    range: Option<String>,
    chart: Option<String>,
    delta: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LiveView {
    title: String,
    kind: Kind,
}

/// 못 찾은 것 — 카드·내보내기가 "폴더를 찾지 못했어요: 이름" 으로 말한다.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LiveViewMissing {
    /// folder | tag | status
    pub kind: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveViewResult {
    /// false = 형식이 아니다(코드 블록으로 보인다). 나머지 칸은 빈 값.
    pub valid: bool,
    pub title: String,
    /// 챗 보기(`PetChatView`)와 같은 모양 — 같은 화면이 그린다.
    pub tool: String,
    pub data: Value,
    pub missing: Vec<LiveViewMissing>,
    /// 상한까지 찼다 — 더 있을 수 있다.
    pub capped: bool,
    /// 데이터 블록(시트·섹션·영상)이 읽은 노트의 출처 한 줄(`note_context::ai_brief`) — 알릴 게 없으면 None. 보고서가 툴팁으로만 보인다.
    pub provenance: Option<String>,
}

// ── 파서 ─────────────────────────────────────────────────────────────

fn named(v: &str) -> Option<Named> {
    let (name, rest) = v.rsplit_once(" (")?;
    let id = rest.strip_suffix(')')?;
    let ok = !name.trim().is_empty() && !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then(|| Named { name: name.trim().to_string(), id: id.to_string() })
}

fn year(v: &str) -> Option<i64> {
    v.trim().parse::<i64>().ok().filter(|y| (-9999..=9999).contains(y))
}

fn years(v: &str) -> Option<(Option<i64>, Option<i64>)> {
    let Some((a, b)) = v.split_once('~') else { return year(v).map(|y| (Some(y), Some(y))) };
    let side = |s: &str| if s.trim().is_empty() { Some(None) } else { year(s).map(Some) };
    let (a, b) = (side(a)?, side(b)?);
    match (a, b) {
        (None, None) => None,
        (Some(x), Some(y)) if x > y => None,
        r => Some(r),
    }
}

fn range(v: &str) -> Option<Range> {
    match v {
        "today" => return Some(Range::Today),
        "this week" => return Some(Range::ThisWeek),
        "next 14 days" => return Some(Range::Next14),
        _ => {}
    }
    let (a, b) = v.split_once('~')?;
    let d = |s: &str| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok().filter(|d| (1..=9999).contains(&d.year()));
    let (a, b) = (d(a)?, d(b)?);
    (a <= b && (b - a).num_days() < MAX_RANGE_DAYS).then_some(Range::Days(a, b))
}

/// 표 상한 — 챗 도구의 MAX_ROWS 와 같은 줄 수, 열은 시트 편집기의 한 화면 정도.
const MAX_BLOCK_COLS: usize = 26;
/// 시트 본문이 이보다 크면 보내지 않는다(IPC 한 번에 실리는 값 — 큰 시트는 표 범위를 줄이거나 시트에서 본다).
const MAX_SHEET_BODY: usize = 1_000_000;

/// `B2` → 그대로, `B2:D9` → 상한 안의 범위만. 소문자·$ 는 받지 않는다(저장 키와 같은 정규형).
fn a1_range(v: &str, single: bool) -> Option<String> {
    let cell = |s: &str| crate::repo::sheet::parse_a1(s);
    match v.split_once(':') {
        None => cell(v).map(|_| v.to_string()),
        Some(_) if single => None,
        Some((a, b)) => {
            let ((c1, r1), (c2, r2)) = (cell(a)?, cell(b)?);
            (c1 <= c2 && r1 <= r2 && c2 - c1 < MAX_BLOCK_COLS && (r2 - r1) < MAX_ROWS as usize).then(|| v.to_string())
        }
    }
}

fn plain_id(v: &str) -> Option<String> {
    (!v.is_empty() && v.len() <= 64 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then(|| v.to_string())
}

/// 펜스 안쪽 글 → 보기. 조금이라도 모르는 것이 있으면 None.
pub fn parse(source: &str) -> Option<LiveView> {
    if source.len() > MAX_SOURCE {
        return None;
    }
    let mut fields: Vec<(&str, &str)> = Vec::new();
    for line in source.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let (k, v) = line.split_once(':')?;
        let (k, v) = (k.trim(), v.trim());
        if v.is_empty() || v.chars().count() > MAX_VALUE || (k != "folder" && fields.iter().any(|f| f.0 == k)) {
            return None;
        }
        fields.push((k, v));
    }
    if fields.len() > MAX_LINES {
        return None;
    }
    let get = |k: &str| fields.iter().find(|f| f.0 == k).map(|f| f.1);
    let allowed: &[&str] = match get("view")? {
        "notes" => &["tags", "status", "folder", "favorite", "year", "limit"],
        "schedule" => &["range"],
        "board" | "tags" | "habits" | "routines" => &[],
        "sheet" => &["sheet", "show", "range", "chart", "delta"],
        "section" => &["section"],
        "video" => &["src"],
        "point" => &["point"],
        _ => return None,
    };
    if fields.iter().any(|(k, _)| !matches!(*k, "title" | "view") && !allowed.contains(k)) {
        return None;
    }
    let kind = match get("view")? {
        "notes" => {
            let mut n = Notes::default();
            if let Some(v) = get("tags") {
                n.tags = v.split(',').map(|t| t.trim().to_string()).collect();
                if n.tags.len() > MAX_TAGS || n.tags.iter().any(String::is_empty) {
                    return None;
                }
            }
            if let Some(v) = get("status") {
                // 내장 상태는 키 그대로, 노트북이 만든 상태는 `이름 (id)`.
                n.status = Some(if crate::repo::taxonomy::BUILT_IN_STATUSES.contains(&v) { Named { name: v.into(), id: v.into() } } else { named(v)? });
            }
            n.folders = fields.iter().filter(|f| f.0 == "folder").map(|f| named(f.1)).collect::<Option<_>>()?;
            if n.folders.len() > MAX_FOLDERS {
                return None;
            }
            n.favorite = match get("favorite") {
                None => false,
                Some("yes") => true,
                Some(_) => return None,
            };
            if let Some(v) = get("year") {
                n.years = Some(years(v)?);
            }
            if let Some(v) = get("limit") {
                n.limit = Some(v.parse::<i64>().ok().filter(|x| (1..=MAX_ROWS).contains(x))?);
            }
            Kind::Notes(n)
        }
        "schedule" => Kind::Schedule(range(get("range")?)?),
        "sheet" => {
            let show = match get("show").unwrap_or("table") {
                "value" => Show::Value,
                "table" => Show::Table,
                "kpi" => Show::Kpi,
                "chart" => Show::Chart,
                _ => return None,
            };
            let single = matches!(show, Show::Value | Show::Kpi);
            let (range, chart, delta) = (get("range"), get("chart"), get("delta"));
            // 보기마다 필요한 칸만 — 모르는 조합은 형식 오류(차트는 범위를 시트의 차트 정의에서 가져온다).
            let ok = match show {
                Show::Chart => range.is_none() && chart.is_some() && delta.is_none(),
                Show::Kpi => range.is_some() && chart.is_none(),
                _ => range.is_some() && chart.is_none() && delta.is_none(),
            };
            if !ok {
                return None;
            }
            Kind::Sheet(SheetBlock {
                sheet: named(get("sheet")?)?,
                show,
                range: match range { Some(r) => Some(a1_range(r, single)?), None => None },
                chart: match chart { Some(c) => Some(plain_id(c)?), None => None },
                delta: match delta { Some(d) => Some(a1_range(d, true)?), None => None },
            })
        }
        "section" => Kind::Section(named(get("section")?)?),
        "point" => Kind::Point(named(get("point")?)?),
        "video" => {
            let src = get("src")?;
            let ok = src.strip_prefix("att:").map_or_else(|| src.starts_with("https://") && !src.contains(char::is_whitespace), |id| plain_id(id).is_some());
            if !ok {
                return None;
            }
            Kind::Video(src.to_string())
        }
        "board" => Kind::Board,
        "tags" => Kind::Tags,
        "habits" => Kind::Habits,
        _ => Kind::Routines,
    };
    Some(LiveView { title: get("title").unwrap_or("").to_string(), kind })
}

// ── 다시 읽기 ─────────────────────────────────────────────────────────

/// 노트가 든 노트북(= workspace). 노트가 없거나 못 찾으면 활성 노트북 — 카드는 **그 노트의** 노트북을 본다.
pub fn workspace_for(conn: &Connection, note_id: Option<&str>) -> AppResult<String> {
    if let Some(id) = note_id {
        let ws: Option<String> = conn
            .query_row("SELECT f.workspace_id FROM notes n JOIN folders f ON f.id = n.folder_id WHERE n.id = ?1", [id], |r| r.get(0))
            .optional()
            .map_err(crate::error::db)?;
        if let Some(ws) = ws {
            return Ok(ws);
        }
    }
    crate::repo::folders::active_workspace_id(conn)
}

fn exists(conn: &Connection, sql: &str, p: &[&dyn rusqlite::ToSql]) -> AppResult<bool> {
    Ok(conn.query_row(sql, p, |_| Ok(())).optional().map_err(crate::error::db)?.is_some())
}

fn missing(conn: &Connection, ws: &str, n: &Notes) -> AppResult<Vec<LiveViewMissing>> {
    let mut out = Vec::new();
    let miss = |kind: &str, name: &str| LiveViewMissing { kind: kind.into(), name: name.into() };
    for f in &n.folders {
        if !exists(conn, "SELECT 1 FROM folders WHERE id = ?1 AND workspace_id = ?2", &[&f.id, &ws])? {
            out.push(miss("folder", &f.name));
        }
    }
    for t in &n.tags {
        if !exists(conn, "SELECT 1 FROM tags WHERE name = ?1", &[t])? {
            out.push(miss("tag", t));
        }
    }
    if let Some(s) = &n.status {
        let built_in = crate::repo::taxonomy::BUILT_IN_STATUSES.contains(&s.id.as_str());
        if !built_in && !exists(conn, "SELECT 1 FROM workspace_statuses WHERE id = ?1 AND workspace_id = ?2", &[&s.id, &ws])? {
            out.push(miss("status", &s.name));
        }
    }
    Ok(out)
}

fn days_of(r: &Range, today: NaiveDate, sunday_first: bool) -> (NaiveDate, NaiveDate) {
    match r {
        Range::Today => (today, today),
        Range::ThisWeek => {
            let back = if sunday_first { today.weekday().num_days_from_sunday() } else { today.weekday().num_days_from_monday() };
            let from = today - Duration::days(back as i64);
            (from, from + Duration::days(6))
        }
        Range::Next14 => (today, today + Duration::days(13)),
        Range::Days(a, b) => (*a, *b),
    }
}

/// 기간의 일정 — 달력과 같은 읽기(`dashboard::calendar`)를 달마다 부르고 겹치는 것만. 달 경계에서 잘린 기간은 다시 잇는다.
fn schedule_rows(conn: &Connection, ws: &str, from: NaiveDate, to: NaiveDate) -> AppResult<Vec<Value>> {
    let (from_s, to_s) = (from.to_string(), to.to_string());
    let mut rows: Vec<Value> = Vec::new();
    let (mut y, mut m) = (from.year() as i64, from.month() as i64);
    while (y, m) <= (to.year() as i64, to.month() as i64) {
        for it in crate::repo::dashboard::calendar(conn, ws, y, m)?.items {
            // 잘린 앞 토막이 달 말일에 끝나고 이 토막이 1일에 시작하면 같은 기간이다.
            let first = format!("{y:04}-{m:02}-01");
            let prev_end = NaiveDate::parse_from_str(&first, "%Y-%m-%d").ok().and_then(|d| d.pred_opt()).map(|d| d.to_string());
            if it.span_start == first {
                if let Some(p) = rows.iter_mut().find(|p| p["note_id"] == json!(it.note_id) && p["title"] == json!(it.title) && Some(p["end"].as_str().unwrap_or("")) == prev_end.as_deref() && p["start"] != p["end"]) {
                    p["end"] = json!(it.span_end);
                    continue;
                }
            }
            rows.push(tools::calendar_row(&it));
        }
        (y, m) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    }
    rows.retain(|r| r["start"].as_str().unwrap_or("") <= to_s.as_str() && r["end"].as_str().unwrap_or("") >= from_s.as_str());
    rows.sort_by(|a, b| (a["start"].as_str(), a["start_time"].as_str()).cmp(&(b["start"].as_str(), b["start_time"].as_str())));
    Ok(rows)
}

/// 조건을 지금 다시 읽는다. 값은 저장하지 않는다.
pub fn read(conn: &Connection, ws: &str, source: &str) -> AppResult<LiveViewResult> {
    read_in(conn, ws, None, source)
}

/// `note_id` = 펜스가 든 노트 — 시트·섹션·영상 블록은 **같은 노트 안**만 읽는다(v1 천장, 다른 노트는 `ponytail:`).
pub fn read_in(conn: &Connection, ws: &str, note_id: Option<&str>, source: &str) -> AppResult<LiveViewResult> {
    read_on(conn, ws, note_id, source, chrono::Local::now().date_naive())
}

/// 같은 노트의 섹션 하나 — 없으면 None(= missing).
fn note_section(conn: &Connection, note_id: Option<&str>, id: &str) -> AppResult<Option<(String, String, String)>> {
    let Some(nid) = note_id else { return Ok(None) };
    conn.query_row("SELECT kind, name, body_md FROM sections WHERE id = ?1 AND note_id = ?2", [id, nid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()
        .map_err(crate::error::db)
}

/// 데이터 블록 3종. 값 계산·그리기는 프런트(수식 엔진·차트 렌더러가 TS 한 벌뿐) — 여기는 **무엇을 읽을지**의 판정과 원자료만 준다.
fn read_block(conn: &Connection, note_id: Option<&str>, kind: &Kind, out: &mut LiveViewResult) -> AppResult<()> {
    let miss = |kind: &str, name: &str| LiveViewMissing { kind: kind.into(), name: name.into() };
    match kind {
        Kind::Sheet(b) => {
            out.tool = "sheet_block".into();
            let sec = note_section(conn, note_id, &b.sheet.id)?.filter(|s| s.0 == "sheet");
            let Some((_, name, body)) = sec else {
                out.missing.push(miss("sheet", &b.sheet.name));
                return Ok(());
            };
            let doc: Option<Value> = (body.len() <= MAX_SHEET_BODY).then(|| serde_json::from_str(&body).ok()).flatten();
            let Some(doc) = doc else {
                out.missing.push(miss("sheet", &b.sheet.name));
                return Ok(());
            };
            if let Some(c) = &b.chart {
                if !doc["charts"].as_array().is_some_and(|a| a.iter().any(|x| x["id"] == json!(c))) {
                    out.missing.push(miss("chart", c));
                    return Ok(());
                }
            }
            let show = match b.show { Show::Value => "value", Show::Table => "table", Show::Kpi => "kpi", Show::Chart => "chart" };
            out.data = json!({ "section_id": b.sheet.id, "name": name, "show": show, "range": b.range, "chart": b.chart, "delta": b.delta, "doc": doc });
        }
        Kind::Section(n) => {
            out.tool = "section_block".into();
            match note_section(conn, note_id, &n.id)?.filter(|s| s.0 == "text") {
                // 안의 brise-view 펜스는 벗긴다 — 섹션끼리 서로 펜스로 물고 도는 일이 없게.
                Some((_, name, body)) => out.data = json!({ "section_id": n.id, "name": name, "body_md": strip(&body) }),
                None => out.missing.push(miss("section", &n.name)),
            }
        }
        Kind::Point(n) => {
            out.tool = "point_block".into();
            // 값 풀이는 프런트(resolvePoint — 시트 수식 엔진이 TS 한 벌뿐) — 여기는 첨부 행·섹션 원자료만. 행이 없으면 missing, 섹션이 없으면 끊어짐(프런트 판정).
            let suffix = format!("#pt-{}", n.id);
            let row: Option<(String, String)> = match note_id {
                Some(nid) => {
                    let mut st = conn.prepare("SELECT name, url FROM attachments WHERE note_id = ?1 AND kind = 'bookmark' AND url IS NOT NULL").map_err(crate::error::db)?;
                    let rows = st.query_map([nid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(crate::error::db)?;
                    let found = rows.filter_map(Result::ok).find(|(_, u)| u.len() > suffix.len() && u.ends_with(&suffix));
                    found
                }
                None => None,
            };
            let Some((label, url)) = row else {
                out.missing.push(miss("point", &n.name));
                return Ok(());
            };
            let section_id = &url[..url.len() - suffix.len()];
            let sec = note_section(conn, note_id, section_id)?;
            let mut too_large = false;
            let (kind, section, body) = match sec {
                Some((k, name, body)) => {
                    too_large = body.len() > MAX_SHEET_BODY;
                    (k, name, (!too_large).then_some(body))
                }
                None => (String::new(), String::new(), None),
            };
            if too_large {
                crate::diag::warn("points", "block_body_too_large", format!("kind={kind}"));
            }
            out.data = json!({ "point_id": n.id, "label": label, "section_id": section_id, "section": section, "kind": kind, "body_md": body, "too_large": too_large });
        }
        Kind::Video(src) => {
            out.tool = "video_block".into();
            match src.strip_prefix("att:") {
                // 첨부 영상 — 내 노트의 첨부만. 파일은 프런트가 `att:` 해석 경로(blob)로 읽는다.
                Some(id) => {
                    let row: Option<(String, String)> = match note_id {
                        Some(nid) => conn.query_row("SELECT name, kind FROM attachments WHERE id = ?1 AND note_id = ?2", [id, nid], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(crate::error::db)?,
                        None => None,
                    };
                    match row {
                        Some((name, k)) => out.data = json!({ "att_id": id, "name": name, "kind": k }),
                        None => out.missing.push(miss("attachment", id)),
                    }
                }
                // 외부 링크는 읽지 않는다 — 주소만 카드로(열기만 해서는 외부에 연결하지 않는다).
                None => out.data = json!({ "url": src }),
            }
        }
        _ => unreachable!("데이터 블록이 아니다"),
    }
    Ok(())
}

fn read_on(conn: &Connection, ws: &str, note_id: Option<&str>, source: &str, today: NaiveDate) -> AppResult<LiveViewResult> {
    let Some(v) = parse(source) else {
        return Ok(LiveViewResult { valid: false, title: String::new(), tool: String::new(), data: Value::Null, missing: vec![], capped: false, provenance: None });
    };
    let mut out = LiveViewResult { valid: true, title: v.title, tool: String::new(), data: Value::Null, missing: vec![], capped: false, provenance: None };
    let call = |tool: &str, args: Value| {
        tools::read_for_user(conn, ws, &PetAction { action: "use_tool".into(), name: Some(tool.into()), args: Some(args), ..Default::default() })
    };
    let simple = match &v.kind {
        Kind::Board => Some("dashboard_board"),
        Kind::Tags => Some("tag_counts"),
        Kind::Habits => Some("habit_today"),
        Kind::Routines => Some("routine_today"),
        _ => None,
    };
    if let Some(tool) = simple {
        out.data = call(tool, json!({}))?;
        out.tool = tool.into();
        out.capped = tool == "dashboard_board" && out.data["columns"].as_array().map_or(0, |c| c.iter().map(|c| c["notes"].as_array().map_or(0, Vec::len)).sum()) >= MAX_ROWS as usize;
        return Ok(out);
    }
    match v.kind {
        k @ (Kind::Sheet(_) | Kind::Section(_) | Kind::Video(_) | Kind::Point(_)) => {
            read_block(conn, note_id, &k, &mut out)?;
            // 블록은 같은 노트만 읽는다(note_section) — 그 노트의 지표가 곧 블록 값의 출처.
            out.provenance = note_id.and_then(|n| crate::repo::note_context::ai_brief(conn, n, chrono::Utc::now()));
        }
        Kind::Notes(n) => {
            out.tool = "note_query".into();
            out.missing = missing(conn, ws, &n)?;
            if !out.missing.is_empty() {
                out.data = json!({ "notes": [] });
                return Ok(out);
            }
            let mut args = json!({ "limit": n.limit.unwrap_or(MAX_ROWS) });
            if !n.tags.is_empty() {
                args["tags"] = json!(n.tags);
            }
            if !n.folders.is_empty() {
                args["folder_ids"] = json!(n.folders.iter().map(|f| &f.id).collect::<Vec<_>>());
            }
            if let Some(s) = &n.status {
                args["status"] = json!(s.id);
            }
            if n.favorite {
                args["favorite"] = json!(true);
            }
            if let Some((a, b)) = n.years {
                if let Some(a) = a {
                    args["year_from"] = json!(a);
                }
                if let Some(b) = b {
                    args["year_to"] = json!(b);
                }
            }
            out.data = call("note_query", args)?;
            // 우리가 정한 상한은 조건이 아니다 — [필터로 열기]가 "개수에서 잘린 결과"로 보지 않게 되돌린다.
            let rows = out.data["notes"].as_array().map_or(0, Vec::len) as i64;
            if n.limit.is_none() {
                out.capped = rows >= MAX_ROWS;
                if let Some(q) = out.data.get_mut("query").and_then(Value::as_object_mut) {
                    q.remove("limit");
                }
            }
        }
        Kind::Schedule(r) => {
            out.tool = "dashboard_calendar".into();
            let settings = crate::repo::settings::get_all(conn)?;
            let sunday = settings.get("week_start").and_then(Value::as_str) == Some("sunday");
            let (from, to) = days_of(&r, today, sunday);
            let mut rows = schedule_rows(conn, ws, from, to)?;
            out.capped = rows.len() > MAX_ROWS as usize;
            rows.truncate(MAX_ROWS as usize);
            out.data = json!({ "from": from.to_string(), "to": to.to_string(), "items": rows });
        }
        _ => unreachable!("simple 갈래가 이미 처리했다"),
    }
    Ok(out)
}

// ── 본문 속 펜스 ────────────────────────────────────────────────────────

/// 본문의 **유효한** brise-view 펜스마다 `f(안쪽 글, 들여쓰기)` 의 글로 바꾼다(None = 그대로). 다른 코드 펜스 안의 것은 건드리지 않는다
/// (형식을 설명하는 예시). 바꿀 것이 없으면 원래 글 그대로(바이트 동일).
fn replace_fences(md: &str, mut f: impl FnMut(&str) -> Option<String>) -> String {
    if !md.contains(LANG) {
        return md.to_string();
    }
    let lines: Vec<&str> = md.split_inclusive('\n').collect();
    let mut out = String::with_capacity(md.len());
    let mut i = 0;
    while i < lines.len() {
        let l = lines[i];
        let body = l.trim_start();
        let ch = body.chars().next().unwrap_or(' ');
        let n = body.chars().take_while(|c| *c == ch).count();
        if !(ch == '`' || ch == '~') || n < 3 {
            out.push_str(l);
            i += 1;
            continue;
        }
        // 이 펜스의 끝 — 같은 글자로 같은 길이 이상, 다른 글자 없음. 없으면 글 끝까지가 펜스다.
        let closes = |x: &str| {
            let t = x.trim();
            t.len() >= n && t.chars().all(|c| c == ch)
        };
        let end = (i + 1..lines.len()).find(|j| closes(lines[*j]));
        let stop = end.map_or(lines.len(), |e| e + 1);
        let info = body[ch.len_utf8() * n..].trim();
        let inner: String = lines[i + 1..end.unwrap_or(lines.len())].concat();
        match if info == LANG && end.is_some() { f(&inner) } else { None } {
            Some(text) => {
                let indent = &l[..l.len() - body.len()];
                for t in text.trim_end().lines() {
                    if !t.is_empty() {
                        out.push_str(indent);
                    }
                    out.push_str(t);
                    out.push('\n');
                }
                if !lines[stop - 1].ends_with('\n') && out.ends_with('\n') {
                    out.pop();
                }
            }
            None => lines[i..stop].iter().for_each(|x| out.push_str(x)),
        }
        i = stop;
    }
    out
}

/// 검색·AI 가 읽는 본문에서 조건 글을 뺀다(노트 내용이 아니다). 형식이 깨진 펜스는 화면에도 글로 보이므로 남긴다.
pub fn strip(md: &str) -> String {
    replace_fences(md, |src| parse(src).map(|_| String::new()))
}

/// 내보내기 — 펜스를 **지금 목록의 글**로. 읽지 못한 것은 원문 그대로 남기고 기록한다. `f` 하나가 모든 형식의 관문이다
/// (md 는 Rust 내보내기가, 문서 형식은 `live_view_expand` 로 같은 글을 받아 연다).
pub fn expand(conn: &Connection, ws: &str, md: &str) -> String {
    replace_fences(md, |src| {
        // ponytail: 데이터 블록(시트·섹션·영상)은 노트 맥락과 프런트의 수식 엔진이 있어야 값이 나온다 — 내보내기에선 펜스 원문 그대로 둔다.
        if matches!(parse(src)?.kind, Kind::Sheet(_) | Kind::Section(_) | Kind::Video(_) | Kind::Point(_)) {
            return None;
        }
        match read(conn, ws, src) {
            Ok(r) => Some(text(conn, ws, &r)),
            Err(e) => {
                crate::diag::warn("live_view", "expand_failed", e.code());
                None
            }
        }
    })
}

/// 노트 하나의 텍스트 섹션을 전부 — 내보내기가 파일로 쓰기 직전에.
pub fn expand_detail(conn: &Connection, detail: &mut crate::models::NoteDetail) {
    if !detail.sections.iter().any(|s| s.kind == "text" && s.body_md.contains(LANG)) {
        return;
    }
    let ws = workspace_for(conn, Some(&detail.note.id)).unwrap_or_default();
    for s in detail.sections.iter_mut().filter(|s| s.kind == "text") {
        s.body_md = expand(conn, &ws, &s.body_md);
    }
}

fn esc(s: &str) -> String {
    let one = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::with_capacity(one.len());
    for c in one.chars() {
        if matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '|' | '~') || (c == '#' && out.is_empty()) {
            out.push('\\');
        }
        out.push(c);
    }
    if out.is_empty() { "(제목 없음)".into() } else { out }
}

fn status_name(conn: &Connection, ws: &str, key: &str) -> String {
    let style = crate::repo::settings::notebook_setting_raw(conn, ws, "status_style").ok().flatten();
    let label: Option<String> = conn.query_row("SELECT name FROM workspace_statuses WHERE id = ?1", [key], |r| r.get(0)).optional().ok().flatten();
    tools::board_column_label(Some(key), label.as_deref(), style.as_ref())
}

/// ponytail: 글은 한국어 고정(다른 Rust 템플릿과 같다) — 언어별 내보내기가 필요해지면 이름표를 인자로.
fn text(conn: &Connection, ws: &str, r: &LiveViewResult) -> String {
    let s = |v: &Value| v.as_str().unwrap_or("").to_string();
    let rows = |k: &str| r.data[k].as_array().cloned().unwrap_or_default();
    let title = if r.title.is_empty() {
        match r.tool.as_str() {
            "note_query" => "노트 목록",
            "dashboard_calendar" => "일정",
            "dashboard_board" => "칸반",
            "tag_counts" => "태그 통계",
            "habit_today" => "오늘의 습관",
            _ => "오늘의 루틴",
        }
        .to_string()
    } else {
        // 굵은 글 안이라 첫 `#` 을 벗길 필요가 없다.
        let e = esc(&r.title);
        e.strip_prefix(r"\#").map(|x| format!("#{x}")).unwrap_or(e)
    };
    let mut lines: Vec<String> = Vec::new();
    let item = |title: &str, meta: Vec<String>| {
        let meta: Vec<String> = meta.into_iter().filter(|m| !m.is_empty()).collect();
        if meta.is_empty() { format!("- {title}") } else { format!("- {title} — {}", meta.join(" · ")) }
    };
    match r.tool.as_str() {
        "note_query" => {
            for n in rows("notes") {
                let status = n["status"].as_str().map(|k| esc(&status_name(conn, ws, k))).unwrap_or_default();
                let folder = s(&n["folder"]);
                lines.push(item(&esc(&s(&n["title"])), vec![if folder.is_empty() { folder } else { esc(&folder) }, status]));
            }
        }
        "dashboard_calendar" => {
            for it in rows("items") {
                let (a, b) = (s(&it["start"]), s(&it["end"]));
                let day = if a == b || b.is_empty() { a } else { format!("{a}~{b}") };
                let time = match (it["start_time"].as_str(), it["end_time"].as_str()) {
                    (Some(x), Some(y)) => format!(" {x}–{y}"),
                    (Some(x), None) => format!(" {x}"),
                    _ => String::new(),
                };
                lines.push(format!("- {day}{time} {}", esc(&s(&it["title"]))));
            }
        }
        "dashboard_board" => {
            for c in rows("columns") {
                if !lines.is_empty() {
                    lines.push(String::new());
                }
                lines.push(format!("{}:", esc(&s(&c["label"]))));
                lines.push(String::new());
                for n in c["notes"].as_array().cloned().unwrap_or_default() {
                    lines.push(format!("- {}", esc(&s(&n["title"]))));
                }
            }
        }
        "tag_counts" => {
            let tags = rows("tags");
            if !tags.is_empty() {
                lines.push("| 태그 | 노트 |".into());
                lines.push("| --- | --- |".into());
            }
            for t in tags {
                lines.push(format!("| {} | {} |", esc(&s(&t["tag"])), t["count"].as_i64().unwrap_or(0)));
            }
        }
        _ => {
            for it in rows("items") {
                let mark = if it["done"].as_bool() == Some(true) { "x" } else { " " };
                lines.push(format!("- [{mark}] {}", esc(&s(&it["title"]))));
            }
        }
    }
    for m in &r.missing {
        let what = match m.kind.as_str() {
            "folder" => "폴더를",
            "tag" => "태그를",
            _ => "상태를",
        };
        lines.push(format!("({what} 찾지 못했어요: {})", esc(&m.name)));
    }
    if lines.is_empty() {
        lines.push("(없음)".into());
    }
    if r.capped {
        lines.push(String::new());
        lines.push(format!("(앞 {MAX_ROWS}개까지)"));
    }
    format!("**{title}**\n\n{}", lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    /// 프런트가 쓰는 펜스(붙이기)와 이 파서가 같은 형식을 말하는지 — `lib/liveView.test.ts` 와 같은 표본 파일.
    #[test]
    fn fixtures_shared_with_the_front_end_parse() {
        let all: Value = serde_json::from_str(include_str!("../../../src/lib/liveView.fixtures.json")).unwrap();
        for f in all["valid"].as_array().unwrap() {
            assert!(parse(f.as_str().unwrap()).is_some(), "{f}");
        }
        for f in all["invalid"].as_array().unwrap() {
            assert!(parse(f.as_str().unwrap()).is_none(), "{f}");
        }
    }

    #[test]
    fn caps_and_ranges_are_strict() {
        assert!(parse(&format!("view: notes\ntags: {}", "가".repeat(201))).is_none());
        assert!(parse(&format!("view: notes\ntags: {}", (0..11).map(|i| format!("t{i}")).collect::<Vec<_>>().join(","))).is_none());
        assert!(parse(&("view: notes\n".to_string() + &"folder: 폴더 (a)\n".repeat(6))).is_none());
        assert!(parse(&format!("view: notes\ntitle: {}", "x".repeat(3000))).is_none());
        assert!(parse("view: schedule\nrange: 2026-01-01~2028-01-01").is_none());
        let d = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap();
        // 2026-11-25 = 수요일.
        assert_eq!(days_of(&Range::ThisWeek, d("2026-11-25"), false), (d("2026-11-23"), d("2026-11-29")));
        assert_eq!(days_of(&Range::ThisWeek, d("2026-11-25"), true), (d("2026-11-22"), d("2026-11-28")));
        assert_eq!(days_of(&Range::Next14, d("2026-12-25"), false), (d("2026-12-25"), d("2027-01-07")));
    }

    struct Fx {
        _dir: tempfile::TempDir,
        conn: Connection,
        ws: String,
        work: String,
        secret: String,
    }

    fn fx() -> Fx {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let ws = crate::repo::folders::active_workspace_id(&conn).unwrap();
        let work = crate::repo::folders::create(&conn, "업무", Some(ws.clone()), None, None, None, None).unwrap().id;
        let secret = crate::repo::folders::create(&conn, "비밀", Some(ws.clone()), None, None, None, None).unwrap().id;
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&secret]).unwrap();
        for (title, folder, tag, status) in [("부산 여행", &work, "여행", Some("in_progress")), ("제주 여행", &work, "여행", Some("done")), ("일기", &secret, "여행", None)] {
            let (id, _) = crate::repo::pet::create_inbox_note(&mut conn, &ws, Some(folder), Some(title), "본문").unwrap();
            crate::repo::notes::set_tags(&mut conn, &id, vec![tag.into()]).unwrap();
            conn.execute("UPDATE notes SET status=?2, year=2026, month=11, day=25 WHERE id=?1", params![id, status]).unwrap();
        }
        Fx { _dir: dir, conn, ws, work, secret }
    }

    fn titles(r: &LiveViewResult) -> Vec<String> {
        let mut t: Vec<String> = r.data["notes"].as_array().unwrap().iter().map(|n| n["title"].as_str().unwrap().to_string()).collect();
        t.sort();
        t
    }

    #[test]
    fn notes_follow_the_conditions_including_ai_excluded_folders() {
        let f = fx();
        let r = |src: &str| read(&f.conn, &f.ws, src).unwrap();
        assert_eq!(titles(&r("view: notes\ntags: 여행")), ["부산 여행", "일기", "제주 여행"], "사용자 화면이라 AI 제외 폴더도 보인다");
        assert_eq!(titles(&r("view: notes\ntags: 여행\nstatus: done")), ["제주 여행"]);
        assert_eq!(titles(&r(&format!("view: notes\nfolder: 업무 ({})\nyear: 2026", f.work))), ["부산 여행", "제주 여행"]);
        assert!(titles(&r("view: notes\ntags: 여행\nyear: ~2020")).is_empty());
        assert_eq!(titles(&r("view: notes\ntags: 여행\nlimit: 1")).len(), 1);
        let q = r(&format!("view: notes\nfolder: 비밀 ({})", f.secret));
        assert_eq!(q.data["query"], json!({ "folder_ids": [f.secret] }), "우리 상한은 조건으로 싣지 않는다");
        // 값은 다시 읽는다 — 태그를 떼면 목록이 바뀐다.
        let id: String = f.conn.query_row("SELECT id FROM notes WHERE title='부산 여행'", [], |x| x.get(0)).unwrap();
        f.conn.execute("DELETE FROM note_tags WHERE note_id=?1", [&id]).unwrap();
        assert_eq!(titles(&r("view: notes\ntags: 여행")), ["일기", "제주 여행"]);
    }

    /// 없는 것은 조건에서 빼지 않는다 — 넓어진 목록이 아니라 빈 목록 + 이유. 다른 노트북의 폴더 id 도 없는 것이다.
    #[test]
    fn unknown_folder_tag_status_show_nothing_and_say_so() {
        let f = fx();
        let r = |ws: &str, src: &str| read(&f.conn, ws, src).unwrap();
        for (src, kind, name) in [
            ("view: notes\ntags: 여행\nfolder: 옛 폴더 (no-such)", "folder", "옛 폴더"),
            ("view: notes\ntags: 여행, 없는태그", "tag", "없는태그"),
            ("view: notes\ntags: 여행\nstatus: 검토 (no-such)", "status", "검토"),
        ] {
            let x = r(&f.ws, src);
            assert!(x.valid && titles(&x).is_empty(), "{src}");
            assert_eq!(x.missing, vec![LiveViewMissing { kind: kind.into(), name: name.into() }]);
        }
        let other = { let c = &f.conn; c.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('ws-other','o','t')", []).unwrap(); "ws-other" };
        let x = r(other, &format!("view: notes\nfolder: 업무 ({})", f.work));
        assert_eq!(x.missing.len(), 1);
        assert!(!r(&f.ws, "view: nope").valid);
    }

    #[test]
    fn a_big_notebook_is_capped_and_says_so() {
        let mut f = fx();
        for i in 0..70 {
            let (id, _) = crate::repo::pet::create_inbox_note(&mut f.conn, &f.ws, Some(&f.work), Some(&format!("노트{i}")), "x").unwrap();
            crate::repo::notes::set_tags(&mut f.conn, &id, vec!["많음".into()]).unwrap();
        }
        let r = read(&f.conn, &f.ws, "view: notes\ntags: 많음").unwrap();
        assert_eq!((titles(&r).len(), r.capped), (50, true));
        assert!(text(&f.conn, &f.ws, &r).contains("앞 50개까지"));
        assert!(!read(&f.conn, &f.ws, "view: notes\ntags: 많음\nlimit: 5").unwrap().capped);
    }

    #[test]
    fn schedule_reads_relative_ranges_and_joins_spans_across_months() {
        let f = fx();
        let d = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap();
        let id: String = f.conn.query_row("SELECT id FROM notes WHERE title='부산 여행'", [], |x| x.get(0)).unwrap();
        f.conn.execute("UPDATE notes SET end_year=2026, end_month=12, end_day=3 WHERE id=?1", [&id]).unwrap();
        f.conn.execute("UPDATE note_dates SET year=2026, month=11, day=25, end_year=2026, end_month=12, end_day=3 WHERE note_id=?1", [&id]).unwrap();
        let r = read_on(&f.conn, &f.ws, None, "view: schedule\nrange: next 14 days", d("2026-11-24")).unwrap();
        let items = r.data["items"].as_array().unwrap();
        let trip: Vec<_> = items.iter().filter(|x| x["title"] == json!("부산 여행")).collect();
        assert_eq!(trip.len(), 1, "달 경계에서 잘린 토막을 잇는다: {items:?}");
        assert_eq!((trip[0]["start"].as_str(), trip[0]["end"].as_str()), (Some("2026-11-25"), Some("2026-12-03")));
        assert_eq!(read_on(&f.conn, &f.ws, None, "view: schedule\nrange: today", d("2026-11-20")).unwrap().data["items"], json!([]));
        assert!(!read_on(&f.conn, &f.ws, None, "view: schedule\nrange: 2026-12-01~2026-12-02", d("2030-01-01")).unwrap().data["items"].as_array().unwrap().is_empty());
        for v in ["board", "tags", "habits", "routines"] {
            assert!(read(&f.conn, &f.ws, &format!("view: {v}")).unwrap().valid, "{v}");
        }
    }

    #[test]
    fn fences_are_replaced_only_where_they_are_live() {
        let live = "```brise-view\nview: tags\n```";
        let mark = |md: &str| replace_fences(md, |s| parse(s).map(|_| "글\n줄".to_string()));
        assert_eq!(mark(&format!("앞\n\n{live}\n\n뒤")), "앞\n\n글\n줄\n\n뒤");
        assert_eq!(mark(live), "글\n줄", "끝 개행을 만들지 않는다");
        assert_eq!(mark("- 목록\n  ```brise-view\n  view: tags\n  ```\n"), "- 목록\n  글\n  줄\n", "들여쓰기 유지");
        for same in [
            "그냥 brise-view 라는 글",
            "```js\nview: tags\n```",
            "```brise-view\nview: nope\n```",
            "````\n```brise-view\nview: tags\n```\n````",
            "```brise-view\nview: tags",
        ] {
            assert_eq!(mark(same), same);
        }
        // CRLF 본문도 — 바꾸지 않는 줄은 바이트 그대로.
        assert_eq!(mark("앞\r\n```brise-view\r\nview: tags\r\n```\r\n뒤\r\n"), "앞\r\n글\n줄\n뒤\r\n");
        assert_eq!(strip(&format!("앞\n{live}\n뒤")), "앞\n뒤");
    }

    /// 검색·AI 가 읽는 본문에는 조건 글이 없다(섹션 관문 하나) — 본문은 그대로 저장돼 있다. 깨진 펜스는 글이라 남는다.
    #[test]
    fn search_text_does_not_contain_the_conditions() {
        let f = fx();
        let id: String = f.conn.query_row("SELECT id FROM notes WHERE title='일기'", [], |x| x.get(0)).unwrap();
        let body = "오늘\n\n```brise-view\nview: notes\ntags: 여행\n```\n\n끝\n\n```brise-view\nview: 깨짐\n```\n";
        f.conn.execute("UPDATE sections SET body_md=?2 WHERE note_id=?1", params![id, body]).unwrap();
        let t = crate::repo::sheet::note_body_text(&f.conn, &id, None).unwrap();
        assert!(!t.contains("tags: 여행") && t.contains("깨짐") && t.contains("오늘"), "{t}");
    }

    /// md 내보내기 세 길(노트·섹션·폴더) 모두 글로, 번들·스냅샷·OKF 는 원문 그대로. DB 의 본문은 어느 쪽에서도 안 바뀐다.
    #[test]
    fn every_md_export_writes_the_list_and_raw_paths_stay_raw() {
        let mut f = fx();
        let dir = tempfile::tempdir().unwrap();
        let body = "모음\n\n```brise-view\nview: notes\ntags: 여행\nstatus: done\n```\n";
        let (id, _) = crate::repo::pet::create_inbox_note(&mut f.conn, &f.ws, Some(&f.work), Some("모음 노트"), body).unwrap();
        let sec: String = f.conn.query_row("SELECT id FROM sections WHERE note_id=?1", [&id], |r| r.get(0)).unwrap();
        f.conn.execute("UPDATE sections SET body_md=?2 WHERE id=?1", params![sec, body]).unwrap();
        let read = |p: &std::path::Path| std::fs::read_to_string(p).unwrap();
        let want = "**노트 목록**\n\n- 제주 여행 — 업무 · 완료\n";
        let (a, b) = (dir.path().join("a.md"), dir.path().join("b.md"));
        crate::repo::transfer::export_note(&mut f.conn, dir.path(), &id, &a).unwrap();
        crate::repo::transfer::export_section_md(&f.conn, &sec, &b).unwrap();
        for p in [&a, &b] {
            let t = read(p);
            assert!(t.contains(want) && !t.contains("brise-view"), "{t}");
        }
        let out = crate::repo::transfer::export_folder(&mut f.conn, dir.path(), &f.work, dir.path()).unwrap();
        let t = std::fs::read_dir(&out.written_dir).unwrap().map(|e| read(&e.unwrap().path())).find(|t| t.contains("모음 노트")).unwrap();
        assert!(t.contains(want), "{t}");
        // 원문 그대로인 길
        let detail = crate::repo::notes::note_detail(&f.conn, &id).unwrap();
        assert_eq!(detail.sections[0].body_md, body);
        assert!(crate::repo::transfer::render::render_okf(&f.conn, &detail).unwrap().contains("```brise-view\nview: notes"));
        let snap = crate::repo::snapshots::capture(&mut f.conn, &id).unwrap();
        assert_eq!(crate::repo::snapshots::get(&f.conn, &snap.id).unwrap().sections[0].body_md, body);
        let bundle = crate::repo::transfer::export::dump_workspace(&f.conn, &f.ws).unwrap();
        assert!(bundle.sections.iter().any(|s| s.id == sec && s.body_md == body));
        // 요약·할 일·발췌가 펜스를 내용으로 잡지 않는다.
        assert!(crate::repo::dashboard::parse_checkboxes(body).is_empty());
    }

    #[test]
    fn export_text_lists_what_is_there_now() {
        let f = fx();
        let md = "# 모음\n\n```brise-view\ntitle: 여행 [모음]\nview: notes\ntags: 여행\nstatus: in_progress\n```\n";
        assert_eq!(expand(&f.conn, &f.ws, md), "# 모음\n\n**여행 \\[모음\\]**\n\n- 부산 여행 — 업무 · 작성중\n");
        let md = "```brise-view\nview: notes\nfolder: 옛 폴더 (gone)\n```";
        assert_eq!(expand(&f.conn, &f.ws, md), "**노트 목록**\n\n(폴더를 찾지 못했어요: 옛 폴더)");
        assert_eq!(expand(&f.conn, &f.ws, "```brise-view\nview: tags\n```"), "**태그 통계**\n\n| 태그 | 노트 |\n| --- | --- |\n| 여행 | 3 |");
    }

    fn section(conn: &Connection, note: &str, kind: &str, name: &str, body: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute("INSERT INTO sections (id, note_id, name, body_md, position, kind) VALUES (?1, ?2, ?3, ?4, 9, ?5)", params![id, note, name, body, kind]).unwrap();
        id
    }

    #[test]
    fn data_blocks_read_only_the_same_notes_sections() {
        let mut f = fx();
        let (note, _) = crate::repo::pet::create_inbox_note(&mut f.conn, &f.ws, None, Some("보고서"), "본문").unwrap();
        let (other, _) = crate::repo::pet::create_inbox_note(&mut f.conn, &f.ws, None, Some("다른 노트"), "본문").unwrap();
        let body = r#"{"v":1,"rows":10,"cols":[],"cells":{"A1":{"raw":"월"},"B1":{"raw":"=1+2"}},"charts":[{"id":"c1","type":"bar","series":["B1:B1"]}]}"#;
        let sheet = section(&f.conn, &note, "sheet", "매출표", body);
        let theirs = section(&f.conn, &other, "sheet", "남의표", body);
        let text = section(&f.conn, &note, "text", "요약", "요약 글\n\n```brise-view\nview: tags\n```");
        let today = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();
        let rd = |src: &str, n: Option<&str>| read_on(&f.conn, &f.ws, n, src, today).unwrap();

        let r = rd(&format!("view: sheet\nsheet: 매출표 ({sheet})\nrange: A1:B1"), Some(&note));
        assert!(r.valid && r.tool == "sheet_block" && r.missing.is_empty());
        assert_eq!(r.data["show"], "table");
        assert_eq!(r.data["doc"]["cells"]["B1"]["raw"], "=1+2", "계산은 프런트 엔진이 한다 — 원자료를 그대로");
        let r = rd(&format!("view: sheet\nsheet: 매출표 ({sheet})\nshow: chart\nchart: c1"), Some(&note));
        assert!(r.missing.is_empty());
        let r = rd(&format!("view: sheet\nsheet: 매출표 ({sheet})\nshow: chart\nchart: nope"), Some(&note));
        assert_eq!((r.missing[0].kind.as_str(), r.missing[0].name.as_str()), ("chart", "nope"));
        // 다른 노트의 시트·노트 맥락 없음·글 섹션을 시트로 부르기 — 전부 "찾지 못함", 값은 비운다.
        for (src, n) in [(format!("view: sheet\nsheet: 남의표 ({theirs})\nrange: A1"), Some(note.as_str())), (format!("view: sheet\nsheet: 매출표 ({sheet})\nrange: A1"), None), (format!("view: sheet\nsheet: 요약 ({text})\nrange: A1"), Some(note.as_str()))] {
            let r = rd(&src, n);
            assert!(r.valid && r.data.is_null() && r.missing[0].kind == "sheet", "{src}");
        }
        let r = rd(&format!("view: section\nsection: 요약 ({text})"), Some(&note));
        assert_eq!(r.tool, "section_block");
        assert!(!r.data["body_md"].as_str().unwrap().contains("brise-view"), "안의 펜스는 벗긴다");
        assert_eq!(rd("view: video\nsrc: https://youtu.be/abc", Some(&note)).data["url"], "https://youtu.be/abc");
        assert_eq!(rd("view: video\nsrc: att:nope", Some(&note)).missing[0].kind, "attachment");
        // 내보내기는 펜스 원문을 그대로 둔다.
        let md = format!("```brise-view\nview: section\nsection: 요약 ({text})\n```");
        assert_eq!(expand(&f.conn, &f.ws, &md), md);
    }

    #[test]
    fn data_blocks_carry_the_read_notes_provenance() {
        let mut f = fx();
        let (note, _) = crate::repo::pet::create_inbox_note(&mut f.conn, &f.ws, None, Some("보고서"), "본문").unwrap();
        let text = section(&f.conn, &note, "text", "요약", "요약 글");
        let src = format!("view: section\nsection: 요약 ({text})");
        let today = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();
        let prov = |f: &Fx, s: &str| read_on(&f.conn, &f.ws, Some(&note), s, today).unwrap().provenance;
        let plain = prov(&f, &src);
        f.conn.execute("UPDATE notes SET collected_at='2026-01-01T00:00:00Z' WHERE id=?1", [&note]).unwrap();
        let p = prov(&f, &src).expect("수집 노트는 출처가 붙는다");
        assert!(p.starts_with("출처: 외부 수집 · 미확인"), "{p}");
        assert!(plain.as_ref().is_none_or(|x| !x.contains("외부 수집")));
        assert_eq!(prov(&f, "view: tags"), None, "노트를 읽지 않는 보기엔 안 붙는다");
    }

    #[test]
    fn point_block_reads_the_notes_bookmark_row_and_flags_missing() {
        let mut f = fx();
        let (note, _) = crate::repo::pet::create_inbox_note(&mut f.conn, &f.ws, None, Some("보고서"), "본문").unwrap();
        let (other, _) = crate::repo::pet::create_inbox_note(&mut f.conn, &f.ws, None, Some("다른 노트"), "본문").unwrap();
        let sec = section(&f.conn, &note, "text", "요약", "앞 <span data-point=\"pt1\">핵심 문장</span> 뒤");
        let add = |n: &str, id: &str, name: &str, url: &str| f.conn.execute("INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES (?1,?2,?3,'bookmark',?4,0,'2026-01-01T00:00:00Z')", rusqlite::params![id, n, name, url]).unwrap();
        add(&note, "a1", "핵심", &format!("{sec}#pt-pt1"));
        add(&note, "a2", "섹션 없음", "gone#pt-pt2");
        add(&other, "a3", "남의 것", &format!("{sec}#pt-pt3"));
        let today = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();
        let read = |n: Option<&str>, s: &str| read_on(&f.conn, &f.ws, n, s, today).unwrap();
        let r = read(Some(&note), "view: point\npoint: 핵심 (pt1)");
        assert!(r.valid && r.missing.is_empty(), "{:?}", r.missing);
        assert_eq!(r.tool, "point_block");
        assert_eq!((r.data["label"].as_str(), r.data["kind"].as_str(), r.data["section"].as_str(), r.data["section_id"].as_str()), (Some("핵심"), Some("text"), Some("요약"), Some(sec.as_str())));
        assert!(r.data["body_md"].as_str().unwrap().contains("data-point"));
        // 섹션이 없어도 행이 있으면 읽힌다(끊어짐은 프런트 판정), 행이 없거나 남의 노트 것·노트 없음은 missing.
        let gone = read(Some(&note), "view: point\npoint: x (pt2)");
        assert!(gone.missing.is_empty() && gone.data["body_md"].is_null() && gone.data["kind"] == "");
        for (n, s) in [(Some(note.as_str()), "view: point\npoint: x (nope)"), (Some(note.as_str()), "view: point\npoint: x (pt3)"), (None, "view: point\npoint: x (pt1)")] {
            assert_eq!(read(n, s).missing, vec![LiveViewMissing { kind: "point".into(), name: "x".into() }], "{s}");
        }
        assert!(!read(Some(&note), "view: point\npoint: 핵심").valid);
        // 같은 관문 — 출처 한 줄도 다른 데이터 블록처럼 붙는다.
        f.conn.execute("UPDATE notes SET collected_at='2026-01-01T00:00:00Z' WHERE id=?1", [&note]).unwrap();
        assert!(read(Some(&note), "view: point\npoint: 핵심 (pt1)").provenance.unwrap().starts_with("출처: 외부 수집"));
    }

    #[test]
    fn data_block_syntax_is_strict() {
        for bad in [
            "view: sheet\nrange: A1",
            "view: sheet\nsheet: 표 (s1)",
            "view: sheet\nsheet: 표 (s1)\nshow: value\nrange: A1:B2",
            "view: sheet\nsheet: 표 (s1)\nshow: value\nrange: a1",
            "view: sheet\nsheet: 표 (s1)\nshow: chart\nchart: c1\nrange: A1",
            "view: sheet\nsheet: 표 (s1)\nshow: chart",
            "view: sheet\nsheet: 표 (s1)\nshow: table\nrange: A1:AA2",
            "view: sheet\nsheet: 표 (s1)\nshow: table\nrange: A1:B60",
            "view: sheet\nsheet: 표 (s1)\nshow: table\nrange: B2:A1",
            "view: sheet\nsheet: 표 (s1)\nshow: table\nrange: A1\ndelta: A2",
            "view: sheet\nsheet: 표 (s1)\nshow: pie\nrange: A1",
            "view: section",
            "view: section\nsection: 요약",
            "view: video",
            "view: video\nsrc: http://x.com/a",
            "view: video\nsrc: javascript:alert(1)",
            "view: video\nsrc: https://a.com/ b",
            "view: video\nsrc: att:a b",
        ] {
            assert!(parse(bad).is_none(), "{bad}");
        }
        for ok in ["view: sheet\nsheet: 표 (s1)\nrange: A1:C5", "view: sheet\nsheet: 표 (s1)\nshow: kpi\nrange: C5\ndelta: C4\ntitle: 매출", "view: sheet\nsheet: 표 (s1)\nshow: chart\nchart: c-1"] {
            assert!(parse(ok).is_some(), "{ok}");
        }
    }
}
