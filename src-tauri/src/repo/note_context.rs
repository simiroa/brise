// repo/note_context.rs — "노트 맥락" 패널의 읽기 전용 조립(PLAN-2026-12-06-note-context 웨이브 2). 새 표·쓰기 없음:
// 봉투(knowledge) + 출처 수 + 처리 이력(note_trace) + 되돌릴 수 있는 저널 + AI 가 보는 머리말을 한 번에 모은다.
// 지표는 점수로 합치지 않고 따로 낸다(§2.6). 외부 여부 판정은 `knowledge::external_origin` 한 곳.
use crate::error::{db as dberr, AppResult};
use crate::repo::automation::note_trace;
use crate::repo::knowledge::{self, ExternalKind, NoteKnowledge};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

/// 처리 이력은 최근 이만큼만(보관 상한은 노트당 20줄이라 사실상 전부).
const TRACE_LIMIT: i64 = 30;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Origin {
    /// human · ai · automation · agent.
    pub author_kind: String,
    /// `generated_by` 원문(`human:local` · `brise/<모델>` · `process:<이름>` · `agent:<클라이언트>`).
    pub generated_by: String,
    /// author_kind=ai 일 때 모델 id.
    pub model: Option<String>,
    pub external: Option<ExternalKind>,
    pub source_count: i64,
    pub source_url_count: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Verification {
    pub trust: String,
    pub verified_at: Option<String>,
    pub changed_since_verify: bool,
    /// 마지막 확인 뒤 AI 가 쓴 섹션이 고쳐졌다.
    pub ai_edited_after_verify: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Freshness {
    pub generated_at: Option<String>,
    pub verified_at: Option<String>,
    pub stale_after: Option<String>,
    /// 작성·확인 중 나중 것 — "N개월 전 기준".
    pub basis_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct TraceItem {
    pub at: String,
    pub automation_id: Option<String>,
    /// 자동화가 지워졌으면 None.
    pub automation_name: Option<String>,
    pub action: String,
    pub reason: String,
    pub n: i64,
    pub run_id: Option<String>,
    /// 이 실행의 이 노트 저널 줄이 남아 있다 = `brain_run_undo(run_id, [note_id])` 로 되돌릴 수 있다(되돌리면 줄이 지워지고 90일이 지나면 만료).
    pub undoable: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteContext {
    pub knowledge: NoteKnowledge,
    pub origin: Origin,
    pub verification: Verification,
    pub freshness: Freshness,
    pub trace: Vec<TraceItem>,
    pub signals: Vec<String>,
    /// AI·MCP 가 이 노트에서 처음 보는 OKF 머리말(본문 제외). AI 제외 폴더면 None.
    pub ai_view: Option<String>,
    pub ai_excluded: bool,
}

fn author_of(generated_by: &str) -> (&'static str, Option<String>) {
    if let Some(m) = generated_by.strip_prefix("brise/") {
        ("ai", Some(m.to_string()))
    } else if generated_by.starts_with("process:") {
        ("automation", None)
    } else if generated_by.starts_with("agent:") {
        ("agent", None)
    } else {
        ("human", None)
    }
}

/// 문제 신호 코드(닫힌 집합은 아니다 — 프런트 i18n `signal.<code>`). 이력에서는 최근 `TRACE_LIMIT`줄만 본다.
fn signals_of(k: &NoteKnowledge, v: &Verification, trace: &[TraceItem]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut push = |s: &str| {
        if !out.iter().any(|x| x == s) {
            out.push(s.to_string());
        }
    };
    for t in trace {
        let r = t.reason.as_str();
        if matches!(r, "failed_3x" | "invalid_output" | "tainted_isolated") || r.ends_with("_rejected") {
            push(r);
        }
    }
    if v.changed_since_verify {
        push("changed_since_verify");
    }
    if v.ai_edited_after_verify {
        push("ai_edited_after_verify");
    }
    let expired = k.stale_after.as_deref().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).is_some_and(|s| chrono::Utc::now() >= s);
    if expired {
        push("stale_expired");
    }
    if k.lifecycle == "past" {
        push("lifecycle_past");
    }
    // ponytail: missing_source(AI 가 썼는데 출처 0)는 챗 메모 대부분이 걸려 소음이라 뺐다 — 필요가 확인되면 origin.source_count 로 프런트가 판정.
    out
}

pub fn get(conn: &Connection, note_id: &str) -> AppResult<NoteContext> {
    let k = knowledge::get(conn, note_id)?; // 없는·휴지통 노트는 NOT_FOUND
    let (kind, model) = author_of(&k.generated_by);
    let (source_count, source_url_count): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(resource LIKE 'http://%' OR resource LIKE 'https://%'), 0) FROM note_citations WHERE note_id=?1",
            [note_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(dberr)?;
    let origin = Origin { author_kind: kind.into(), generated_by: k.generated_by.clone(), model, external: knowledge::external_origin(conn, note_id)?, source_count, source_url_count };

    let ai_edited_after_verify = match k.verified_at.as_deref() {
        Some(at) => conn
            .query_row("SELECT 1 FROM sections WHERE note_id=?1 AND ai_origin IS NOT NULL AND updated_at > ?2 LIMIT 1", params![note_id, at], |_| Ok(()))
            .optional()
            .map_err(dberr)?
            .is_some(),
        None => false,
    };
    let verification = Verification { trust: k.trust.clone(), verified_at: k.verified_at.clone(), changed_since_verify: k.changed_since_verify, ai_edited_after_verify };
    let basis_at = [k.generated_at.as_deref(), k.verified_at.as_deref()].into_iter().flatten().max().map(str::to_string);
    let freshness = Freshness { generated_at: k.generated_at.clone(), verified_at: k.verified_at.clone(), stale_after: k.stale_after.clone(), basis_at };

    let mut trace = vec![];
    for r in note_trace::list(conn, note_id, TRACE_LIMIT)? {
        let automation_name: Option<String> = match &r.automation_id {
            Some(a) => conn.query_row("SELECT name FROM automations WHERE id=?1", [a], |x| x.get(0)).optional().map_err(dberr)?,
            None => None,
        };
        let undoable = match &r.run_id {
            Some(run) => conn
                .query_row("SELECT 1 FROM automation_journal WHERE run_id=?1 AND note_id=?2 LIMIT 1", params![run, note_id], |_| Ok(()))
                .optional()
                .map_err(dberr)?
                .is_some(),
            None => false,
        };
        trace.push(TraceItem { at: r.at, automation_id: r.automation_id, automation_name, action: r.action, reason: r.reason, n: r.n, run_id: r.run_id, undoable });
    }
    let signals = signals_of(&k, &verification, &trace);

    // AI 가 보는 내용 — 제외 폴더(부모 상속 포함, `gate::is_ai_excluded` 한 관문)면 아무것도 내지 않는다.
    let folder: String = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [note_id], |r| r.get(0)).map_err(dberr)?;
    let ai_excluded = crate::repo::ai::gate::is_ai_excluded(conn, &folder).unwrap_or(true);
    let ai_view = if ai_excluded {
        None
    } else {
        let n = crate::repo::notes::note_summary(conn, note_id)?;
        Some(crate::repo::transfer::render::okf_header(conn, note_id, &n.title, &n.tag_names, &n.created_at)?.trim_end().to_string())
    };
    Ok(NoteContext { knowledge: k, origin, verification, freshness, trace, signals, ai_view, ai_excluded })
}

/// AI 맥락·보고서 데이터 블록이 읽는 출처 한 줄의 낱말 — 프롬프트 글이라 한 곳에 모아 둔다(§2.6 웨이브 3).
mod brief_words {
    pub const PREFIX: &str = "출처: ";
    pub const SEP: &str = " · ";
    pub const AI: &str = "AI 작성";
    pub const AUTOMATION: &str = "자동 작성";
    pub const AGENT: &str = "외부 에이전트";
    pub const COLLECTED: &str = "외부 수집";
    pub const IMPORTED: &str = "가져옴";
    pub const DERIVED: &str = "파생";
    pub const UNVERIFIED: &str = "미확인";
    pub const MACHINE: &str = "기계 확인";
    pub const REVIEWED: &str = "사람 검토됨";
    pub const CHANGED: &str = "확인 뒤 바뀜";
    pub const AI_EDITED: &str = "확인 뒤 AI 수정됨";
    pub const PAST: &str = "지난 글";
    pub const EXPIRED: &str = "만료 지남";
    pub const TODAY: &str = "오늘 기준";
    /// 모델 id 는 설정값이라 사용자 글이다 — 허용 문자만 남기고 이만큼만.
    pub const MODEL_MAX: usize = 24;
}

/// "N일/N개월/N년 전 기준" — 달력 대신 30일·365일 몫(보고서 한 줄의 어림이면 충분). 해석 실패·미래 시각은 None/오늘.
fn ago_text(basis: &str, now: chrono::DateTime<chrono::Utc>) -> Option<String> {
    let t = chrono::DateTime::parse_from_rfc3339(basis).ok()?;
    let days = (now - t.with_timezone(&chrono::Utc)).num_days();
    Some(match days {
        ..=0 => brief_words::TODAY.to_string(),
        1..=29 => format!("{days}일 전 기준"),
        30..=364 => format!("{}개월 전 기준", days / 30),
        _ => format!("{}년 전 기준", days / 365),
    })
}

/// 모델 id → 프롬프트에 안전한 짧은 이름(`[A-Za-z0-9._:-]` 만, `/` 는 제거된다 — `brise/` 접두는 이미 뗐다).
fn safe_model(m: &str) -> String {
    m.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-')).take(brief_words::MODEL_MAX).collect()
}

/// AI 가 보는 출처 한 줄(예: `출처: 외부 수집 · 미확인 · 3개월 전 기준`) — 챗 근거·활성 노트·노트 읽기·정돈·HTML 데이터 블록이 **이 한 함수**를 읽는다.
/// 가벼운 길(봉투 + 외부 판정 + AI 수정 여부)만 탄다 — 처리 이력·머리말 조립은 안 한다. 노트 글·제목은 담지 않는다.
/// None = 알릴 게 없다(사람이 쓴 평범한 현행 글) · AI 제외 폴더 · 없는 노트. 알릴 때만 내서 프롬프트 예산과 소음을 아낀다.
pub fn ai_brief(conn: &Connection, note_id: &str, now: chrono::DateTime<chrono::Utc>) -> Option<String> {
    use brief_words as w;
    let folder: String = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [note_id], |r| r.get(0)).ok()?;
    if crate::repo::ai::gate::is_ai_excluded(conn, &folder).unwrap_or(true) {
        return None;
    }
    let k = match knowledge::get(conn, note_id) {
        Ok(k) => k,
        Err(e) => {
            crate::diag::warn("note_context", "ai_brief_failed", format!("knowledge: {e}"));
            return None;
        }
    };
    let external = knowledge::external_origin(conn, note_id).unwrap_or_else(|e| {
        crate::diag::warn("note_context", "ai_brief_failed", format!("external_origin: {e}"));
        None
    });
    let (kind, model) = author_of(&k.generated_by);
    let mut parts: Vec<String> = vec![];
    match kind {
        "ai" => parts.push(match model.map(|m| safe_model(&m)).filter(|m| !m.is_empty()) {
            Some(m) => format!("{}({m})", w::AI),
            None => w::AI.to_string(),
        }),
        "automation" => parts.push(w::AUTOMATION.to_string()),
        _ => {}
    }
    match external {
        Some(ExternalKind::Collected) => parts.push(w::COLLECTED.into()),
        Some(ExternalKind::Agent) => parts.push(w::AGENT.into()),
        Some(ExternalKind::Imported) => parts.push(w::IMPORTED.into()),
        Some(ExternalKind::Derived) => parts.push(w::DERIVED.into()),
        None => {}
    }
    // 등급은 사람이 쓴 글엔 안 매긴다(`authored`) — 단 바깥에서 온 글은 사람 이름이 찍혀 있어도 확인한 적 없으니 미확인.
    if kind != "human" || external.is_some() {
        parts.push(
            match k.trust.as_str() {
                "reviewed" => w::REVIEWED,
                "machine" => w::MACHINE,
                _ => w::UNVERIFIED,
            }
            .into(),
        );
    }
    if k.changed_since_verify {
        parts.push(w::CHANGED.into());
    } else if let Some(at) = k.verified_at.as_deref() {
        let edited = conn
            .query_row("SELECT 1 FROM sections WHERE note_id=?1 AND ai_origin IS NOT NULL AND updated_at > ?2 LIMIT 1", params![note_id, at], |_| Ok(()))
            .optional()
            .unwrap_or_else(|e| {
                crate::diag::warn("note_context", "ai_brief_failed", format!("ai_edited: {e}"));
                None
            })
            .is_some();
        if edited {
            parts.push(w::AI_EDITED.into());
        }
    }
    if k.lifecycle == "past" {
        parts.push(w::PAST.into());
    }
    if k.stale_after.as_deref().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).is_some_and(|s| now >= s) {
        parts.push(w::EXPIRED.into());
    }
    if parts.is_empty() {
        return None;
    }
    // 시점 — 작성·확인 중 나중 것. 수집 노트는 작성 기록이 없을 수 있어 수집 시각으로 받친다.
    let collected: Option<String> = conn.query_row("SELECT collected_at FROM notes WHERE id=?1", [note_id], |r| r.get(0)).ok().flatten();
    let basis = [k.generated_at.as_deref(), k.verified_at.as_deref()].into_iter().flatten().max().map(str::to_string).or(collected);
    if let Some(t) = basis.as_deref().and_then(|b| ago_text(b, now)) {
        parts.push(t);
    }
    Some(format!("{}{}", w::PREFIX, parts.join(w::SEP)))
}

/// 포인트 한 줄 요약의 상한 — 프롬프트 예산(챗 3,000B)이 빠듯해서 개수·값 길이를 못 박는다.
const POINTS_MAX: usize = 8;
const POINT_LABEL_MAX: usize = 20;
const POINT_VALUE_MAX: usize = 40;

fn clip(s: &str, max: usize) -> String {
    let one = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= max { one } else { format!("{}…", one.chars().take(max - 1).collect::<String>()) }
}

/// TS `findSpanClose`(src/lib/mdSerialize.ts)의 이식 — `from` 뒤에서 짝이 맞는 `</span>` 의 바이트 위치. 이스케이프·코드 span 은 건너뛴다.
fn find_span_close(src: &str, from: usize) -> Option<usize> {
    let b = src.as_bytes();
    let tag = |i: usize, t: &str| b.get(i..i + t.len()).is_some_and(|s| s.eq_ignore_ascii_case(t.as_bytes()));
    let ticks = |i: usize| b[i..].iter().take_while(|c| **c == b'`').count();
    let (mut depth, mut i) = (1usize, from);
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'`' => {
                let n = ticks(i);
                let (mut j, mut close) = (i + n, None);
                while j < b.len() {
                    if b[j] != b'`' {
                        j += 1;
                        continue;
                    }
                    let m = ticks(j);
                    if m == n {
                        close = Some(j);
                        break;
                    }
                    j += m;
                }
                i = close.map_or(i + n, |c| c + n);
            }
            b'<' if tag(i, "<span") && b.get(i + 5).is_some_and(|c| c.is_ascii_whitespace() || *c == b'>') => {
                depth += 1;
                i += 5;
            }
            b'<' if tag(i, "</span") => {
                let mut j = i + 6;
                while b.get(j).is_some_and(u8::is_ascii_whitespace) {
                    j += 1;
                }
                if b.get(j) != Some(&b'>') {
                    i += 1;
                    continue;
                }
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
                i = j + 1;
            }
            _ => i += 1,
        }
    }
    None
}

/// TS `findPointText` 의 이식(같은 순서) — 두 쪽이 `src/lib/pointValue.fixtures.json` 을 같이 읽는다. span 이 없거나 안 닫혔으면 None.
fn point_text(body: &str, pid: &str) -> Option<String> {
    use std::sync::LazyLock;
    static TAG: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"<[^>]+>").unwrap());
    static ESC: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"\\(.)").unwrap());
    static HL: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"==([^=\s][^=\n]*)==").unwrap());
    let open = format!("<span data-point=\"{}\">", pid.replace('&', "&amp;").replace('"', "&quot;"));
    let from = body.find(&open)? + open.len();
    let inner = &body[from..find_span_close(body, from)?];
    let s = TAG.replace_all(inner, "");
    let s = ESC.replace_all(&s, "$1");
    let s = HL.replace_all(&s, "$1").replace(['*', '_', '~', '`'], "");
    let s = s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&");
    Some(s.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// 섹션 본문만으로 읽는 포인트 값 — (종류 낱말, 값, 끊어졌나). **저장된** 값만 쓴다(시트 계산 값은 프런트 몫이라 `last`).
/// ponytail: 시트는 수식 엔진이 없어 "빈 칸 = 끊어짐"을 단일 셀의 원문으로만 본다(범위·빈 결과를 내는 수식은 `last` 를 그대로).
fn point_value(sec: Option<(String, String)>, pid: &str, label: &str) -> (&'static str, String, bool) {
    let Some((kind, body)) = sec else { return ("?", String::new(), true) };
    let find = |v: &serde_json::Value| v["points"].as_array().and_then(|a| a.iter().find(|p| p["id"] == pid)).cloned();
    let last = |p: &serde_json::Value| p["last"].as_str().unwrap_or("").to_string();
    let parse = |b: &str| {
        serde_json::from_str::<serde_json::Value>(b).unwrap_or_else(|e| {
            crate::diag::warn("points", "body_not_json", format!("line={} col={}", e.line(), e.column()));
            serde_json::Value::Null
        })
    };
    match kind.as_str() {
        "sheet" => {
            let v = parse(&body);
            match find(&v) {
                Some(p) => {
                    let emptied = p["a1"].as_str().is_some_and(|a1| {
                        !a1.contains(':') && !last(&p).is_empty() && v["cells"][a1]["raw"].as_str().unwrap_or("").is_empty()
                    });
                    ("시트", last(&p), p["a1"].is_null() || emptied)
                }
                None => ("시트", String::new(), true),
            }
        }
        "diagram" => {
            let v = parse(&body);
            match find(&v) {
                Some(p) => match v["nodes"].as_array().and_then(|n| n.iter().find(|n| n["id"] == p["node_id"])) {
                    Some(n) => ("관계도", n["label"].as_str().unwrap_or("").to_string(), false),
                    None => ("관계도", last(&p), true),
                },
                None => ("관계도", String::new(), true),
            }
        }
        "text" => match point_text(&body, pid) {
            Some(text) => ("글", text, false),
            None => ("글", String::new(), true),
        },
        _ => ("", label.to_string(), false),
    }
}

/// AI 가 보는 포인트 한 줄(예: `포인트: 매출(시트)=1,200; 결론(글)=끊어짐(마지막 …)`) — 챗 note_get·정돈·HTML 보고서 카탈로그가 **이 한 함수**를 읽는다.
/// 첨부 행(kind='bookmark', 포인트 앵커 `pt-`)만 — 페이지 앵커·형광펜·각주는 안 낸다. 최대 8개·라벨 20자·값 40자, 노트 글 전체는 담지 않는다.
/// None = 포인트 없음 · AI 제외 폴더(`ai_brief` 와 같은 관문) · 없는 노트. 없으면 아무것도 안 내서 프롬프트 예산을 아낀다.
pub fn ai_points(conn: &Connection, note_id: &str) -> Option<String> {
    // DB 오류는 "포인트 없음"과 같은 None 이 되므로 남긴다(함정 11).
    let warn = |e: &dyn std::fmt::Display| crate::diag::warn("points", "ai_points_query_failed", e.to_string());
    let folder: String = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [note_id], |r| r.get(0)).optional().map_err(|e| warn(&e)).ok()??;
    let excluded = crate::repo::ai::gate::is_ai_excluded(conn, &folder).map_err(|e| warn(&e)).unwrap_or(true);
    if excluded {
        return None;
    }
    let mut st = conn.prepare("SELECT name, url FROM attachments WHERE note_id=?1 AND kind='bookmark' AND url IS NOT NULL ORDER BY position, created_at").map_err(|e| warn(&e)).ok()?;
    let rows: Vec<(String, String)> = st.query_map([note_id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| warn(&e)).ok()?.filter_map(|r| r.map_err(|e| warn(&e)).ok()).collect();
    let mut items: Vec<String> = vec![];
    for (label, url) in rows {
        let Some((sid, pid)) = url.split_once("#pt-") else { continue };
        let sec = conn.query_row("SELECT kind, body_md FROM sections WHERE id=?1 AND note_id=?2", [sid, note_id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(|e| warn(&e)).ok().flatten();
        let (kind, value, broken) = point_value(sec, pid, &label);
        let shown = if !broken { clip(&value, POINT_VALUE_MAX) } else if value.trim().is_empty() { "끊어짐".to_string() } else { format!("끊어짐(마지막 {})", clip(&value, POINT_VALUE_MAX)) };
        items.push(if kind.is_empty() { format!("{}={shown}", clip(&label, POINT_LABEL_MAX)) } else { format!("{}({kind})={shown}", clip(&label, POINT_LABEL_MAX)) });
        if items.len() >= POINTS_MAX {
            break;
        }
    }
    (!items.is_empty()).then(|| format!("포인트: {}", items.join("; ")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::automation::note_trace::{act, put, Reason};

    /// 프런트(pointValue.test.ts)와 같은 표본 — 글·시트·관계도의 값·끊어짐 판정이 두 벌로 갈리지 않게.
    #[test]
    fn point_value_matches_the_shared_fixtures() {
        let all: serde_json::Value = serde_json::from_str(include_str!("../../../src/lib/pointValue.fixtures.json")).unwrap();
        for c in all["cases"].as_array().unwrap() {
            let s = |k: &str| c[k].as_str().unwrap_or("").to_string();
            let (_, value, broken) = point_value(Some((s("kind"), s("body"))), &s("id"), "라벨");
            let want = (s("value"), s("status") != "ok");
            assert_eq!((value, broken), want, "{}", s("name"));
        }
    }

    fn setup() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO workspaces(id, name, created_at) VALUES ('w','W','2026-01-01T00:00:00Z');
             INSERT INTO folders(id, workspace_id, name, created_at) VALUES ('f','w','F','2026-01-01T00:00:00Z');
             INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('a','f','A',2026,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
             INSERT INTO sections(id, note_id, name, body_md, position, updated_at) VALUES ('sa','a','S','hello',0,'2026-01-01T00:00:00Z');",
        )
        .unwrap();
        conn
    }

    #[test]
    fn human_note_is_plain_and_ai_view_has_header_only() {
        let conn = setup();
        let c = get(&conn, "a").unwrap();
        assert_eq!((c.origin.author_kind.as_str(), c.origin.external), ("human", None));
        assert!(c.signals.is_empty() && c.trace.is_empty() && !c.ai_excluded);
        let v = c.ai_view.unwrap();
        assert!(v.starts_with("---\ntype:") && v.ends_with("---") && v.contains("title: \"A\"") && !v.contains("hello"));
    }

    #[test]
    fn external_detection_collected_agent_imported() {
        let conn = setup();
        assert_eq!(knowledge::external_origin(&conn, "a").unwrap(), None);
        conn.execute("UPDATE notes SET collected_at='2026-02-01T00:00:00Z' WHERE id='a'", []).unwrap();
        assert_eq!(get(&conn, "a").unwrap().origin.external, Some(ExternalKind::Collected));
        conn.execute("UPDATE notes SET collected_at=NULL, taint='derived' WHERE id='a'", []).unwrap();
        assert_eq!(knowledge::external_origin(&conn, "a").unwrap(), Some(ExternalKind::Derived));
        conn.execute("UPDATE notes SET taint=NULL, region_set_by='import' WHERE id='a'", []).unwrap();
        assert_eq!(knowledge::external_origin(&conn, "a").unwrap(), Some(ExternalKind::Imported));
        conn.execute("INSERT INTO note_knowledge(note_id, generated_by, updated_at) VALUES ('a','agent:claude-code','x')", []).unwrap();
        conn.execute("UPDATE notes SET taint='collected' WHERE id='a'", []).unwrap();
        let c = get(&conn, "a").unwrap();
        assert_eq!((c.origin.author_kind.as_str(), c.origin.external), ("agent", Some(ExternalKind::Agent)));
    }

    #[test]
    fn trace_passthrough_undoable_and_signals() {
        let conn = setup();
        conn.execute("INSERT INTO automation_journal(run_id, seq, kind, note_id, at) VALUES ('r1', 0, 'move_note', 'a', '2026-12-01T00:00:00.000Z')", []).unwrap();
        put(&conn, "a", Some("gone"), Some("r1"), act::MOVED, Reason::AiClassified, None, "2026-12-01T00:00:00.000Z");
        put(&conn, "a", None, Some("r2"), act::FAILED, Reason::Failed3x, None, "2026-12-02T00:00:00.000Z");
        put(&conn, "a", None, None, act::SKIPPED, Reason::MoveRejected, None, "2026-12-03T00:00:00.000Z");
        conn.execute("UPDATE note_knowledge SET lifecycle='past' WHERE note_id='a'", []).ok();
        conn.execute("INSERT OR IGNORE INTO note_knowledge(note_id, lifecycle, stale_after, updated_at) VALUES ('a','past','2020-01-01T00:00:00Z','x')", []).unwrap();
        let c = get(&conn, "a").unwrap();
        assert_eq!(c.trace.iter().map(|t| (t.reason.as_str(), t.undoable)).collect::<Vec<_>>(), [("move_rejected", false), ("failed_3x", false), ("ai_classified", true)]);
        assert_eq!(c.trace[2].automation_name, None, "지워진 자동화는 이름 없음");
        let want = ["move_rejected", "failed_3x", "stale_expired", "lifecycle_past"];
        assert_eq!(c.signals, want);
    }

    fn t(s: &str) -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&chrono::Utc)
    }

    #[test]
    fn ago_text_buckets() {
        let now = t("2026-12-07T00:00:00Z");
        let a = |s: &str| ago_text(s, now);
        assert_eq!(a("2026-12-07T00:00:00Z").as_deref(), Some("오늘 기준"));
        assert_eq!(a("2027-01-01T00:00:00Z").as_deref(), Some("오늘 기준"));
        assert_eq!(a("2026-12-02T00:00:00.000Z").as_deref(), Some("5일 전 기준"));
        assert_eq!(a("2026-09-07T00:00:00Z").as_deref(), Some("3개월 전 기준"));
        assert_eq!(a("2024-12-07T00:00:00Z").as_deref(), Some("2년 전 기준"));
        assert_eq!(a("not a date"), None);
        assert_eq!(safe_model("gpt/4o <script>mini-2024.05_x:y"), "gpt4oscriptmini-2024.05_x:y".chars().take(24).collect::<String>());
    }

    #[test]
    fn ai_brief_plain_none_collected_ai_excluded_and_past() {
        let conn = setup();
        let now = t("2026-12-07T00:00:00Z");
        assert_eq!(ai_brief(&conn, "a", now), None, "사람 평범한 현행 글은 안 낸다");
        assert_eq!(ai_brief(&conn, "nope", now), None);
        conn.execute("UPDATE notes SET collected_at='2026-09-07T00:00:00Z' WHERE id='a'", []).unwrap();
        assert_eq!(ai_brief(&conn, "a", now).as_deref(), Some("출처: 외부 수집 · 미확인 · 3개월 전 기준"));
        // AI 작성 + 사람 검토 뒤 AI 가 다시 고침 + 지난 글 + 만료
        conn.execute("UPDATE notes SET collected_at=NULL WHERE id='a'", []).unwrap();
        conn.execute("INSERT INTO note_knowledge(note_id, generated_by, generated_at, lifecycle, stale_after, updated_at) VALUES ('a','brise/gpt-4o','2026-03-01T00:00:00.000Z','past','2026-06-01T00:00:00Z','x')", []).unwrap();
        conn.execute("INSERT INTO note_verifications(id, note_id, verified_by, at, content_hash, updated_at) VALUES ('v','a','human:local','2026-03-02T00:00:00.000Z', ?1, 'x')", [knowledge::content_hash(&conn, "a").unwrap()]).unwrap();
        conn.execute("UPDATE sections SET ai_origin='prompt', updated_at='2026-03-05T00:00:00.000Z' WHERE id='sa'", []).unwrap();
        let b = ai_brief(&conn, "a", now).unwrap();
        assert!(b.starts_with("출처: AI 작성(gpt-4o) · "), "{b}");
        for want in ["확인 뒤", "지난 글", "만료 지남", "9개월 전 기준"] {
            assert!(b.contains(want), "{want} in {b}");
        }
        assert!(b.len() <= 140, "{} bytes", b.len());
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id='f'", []).unwrap();
        assert_eq!(ai_brief(&conn, "a", now), None, "AI 제외 폴더는 아무것도 안 낸다");
    }

    #[test]
    fn ai_edit_after_verify_and_ai_excluded() {
        let conn = setup();
        conn.execute("INSERT INTO note_knowledge(note_id, generated_by, generated_at, updated_at) VALUES ('a','brise/m','2026-03-01T00:00:00.000Z','x')", []).unwrap();
        conn.execute("INSERT INTO note_verifications(id, note_id, verified_by, at, content_hash, updated_at) VALUES ('v','a','human:local','2026-03-02T00:00:00.000Z', ?1, 'x')", [knowledge::content_hash(&conn, "a").unwrap()]).unwrap();
        conn.execute("UPDATE sections SET ai_origin='prompt', updated_at='2026-03-01T00:00:00.000Z' WHERE id='sa'", []).unwrap();
        assert!(!get(&conn, "a").unwrap().verification.ai_edited_after_verify);
        conn.execute("UPDATE sections SET updated_at='2026-03-05T00:00:00.000Z' WHERE id='sa'", []).unwrap();
        let c = get(&conn, "a").unwrap();
        assert!(c.verification.ai_edited_after_verify && c.signals.contains(&"ai_edited_after_verify".to_string()));
        assert_eq!((c.origin.author_kind.as_str(), c.origin.model.as_deref()), ("ai", Some("m")));
        assert_eq!(c.freshness.basis_at.as_deref(), Some("2026-03-02T00:00:00.000Z"));
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id='f'", []).unwrap();
        let c = get(&conn, "a").unwrap();
        assert!(c.ai_excluded && c.ai_view.is_none());
    }

    #[test]
    fn ai_points_one_line_caps_values_and_respects_ai_exclusion() {
        let conn = setup();
        assert_eq!(ai_points(&conn, "a"), None, "포인트 없으면 아무것도");
        let sheet = r#"{"cells":{"B2":{"raw":"1200"}},"points":[{"id":"p1","a1":"B2","last":"1,200"},{"id":"p2","a1":null,"last":"옛값"}]}"#;
        let diagram = r#"{"nodes":[{"id":"n1","label":"결론"}],"points":[{"id":"p3","node_id":"n1","last":"x"},{"id":"p4","node_id":"gone","last":"지운 노드"}]}"#;
        let text = "앞 <span data-point=\"p5\">==긴 문장== ".to_string() + &"가".repeat(60) + "</span> 뒤";
        for (id, kind, body) in [("s1", "sheet", sheet.to_string()), ("s2", "diagram", diagram.to_string()), ("s3", "text", text)] {
            conn.execute("INSERT INTO sections(id, note_id, name, kind, body_md, position, updated_at) VALUES (?1,'a',?1,?2,?3,1,'2026-01-01T00:00:00Z')", params![id, kind, body]).unwrap();
        }
        let mut pos = 0;
        let mut add = |name: &str, url: &str| {
            pos += 1;
            conn.execute("INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES (?1,'a',?2,'bookmark',?3,?4,'2026-01-01T00:00:00Z')", params![format!("at{pos}"), name, url, pos]).unwrap();
        };
        add("매출", "s1#pt-p1");
        add("옛", "s1#pt-p2");
        add("결론", "s2#pt-p3");
        add("끊긴 노드", "s2#pt-p4");
        add("구절", "s3#pt-p5");
        add("페이지", "sa#h-1"); // 페이지 앵커는 안 낸다
        add("섹션 없음", "zz#pt-p9");
        let line = ai_points(&conn, "a").unwrap();
        assert!(line.starts_with("포인트: 매출(시트)=1,200; 옛(시트)=끊어짐(마지막 옛값); 결론(관계도)=결론; 끊긴 노드(관계도)=끊어짐(마지막 지운 노드); 구절(글)=긴 문장 가가"), "{line}");
        assert!(line.contains("…; 섹션 없음(?)=끊어짐"), "값 40자 말줄임: {line}");
        assert!(!line.contains("페이지"));
        // 최대 8개
        for i in 0..10 {
            add(&format!("추가{i}"), "s1#pt-p1");
        }
        assert_eq!(ai_points(&conn, "a").unwrap().matches("=").count(), POINTS_MAX);
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id='f'", []).unwrap();
        assert_eq!(ai_points(&conn, "a"), None, "AI 제외 폴더는 비운다");
    }
}
