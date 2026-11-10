// automation/wiki.rs — 위키 주제 노트(요약 + 기록)와 목차 노트(PLAN-2026-10-28-second-brain-M1 §2 W4, PLAN-2026-10-08 R9).
//
// 주제 노트 = `요약`(AI 가 다시 쓴다) + `기록`(덧붙이기만). 섹션 역할은 `automation_section_roles` 의 섹션 id 로 안다(이름을 바꿔도 안전).
// 기록 줄 = `- MM-DD "인용" → [제목](note://<id>)` — 인용은 **정리된 원문의 실제 부분 문자열**일 때만 남기고(아니면 링크만),
// 의심 노트는 인용 없이 링크만. 본문 링크만으로는 백링크·관계도 선이 안 생기므로(`kind='internal'` 첨부에서만 생긴다)
// 줄에 인용한 원본마다 `LinkNotes` 도 함께 등록한다(GRILL Q8). 목차 노트는 **코드가** 쓴다.
use super::run::{exec, norm_title, wrap_untrusted, Env, Geocoder};
use crate::error::{db as dberr, AppResult};
use crate::repo::ai::plan_apply::{Actor, AiPlanActionStatus};
use crate::repo::ai::{self, TextTransport};
use crate::repo::automation::runs::{self, RunCounters};
use chrono::{DateTime, Local};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const SUMMARY_SECTION: &str = "요약";
pub const LOG_SECTION: &str = "기록";
/// 지난 기록 섹션 이름 꼬리 — `"{YYYY} 지난 기록"`(L6). 역할 표(`automation_section_roles`)의 CHECK 가 summary·log 뿐이라 이름으로 안다.
/// ponytail: 사람이 이 섹션 이름을 바꾸면 그 섹션의 id 는 logged_ids 에서 빠져 같은 노트가 다시 기록될 수 있다 — 역할 칸을 늘리는 마이그레이션이 업그레이드 경로.
pub const PAST_LOG_SUFFIX: &str = "지난 기록";
/// 기록 섹션에 남기는 최근 줄 수 — 넘친 줄은 지난 기록으로 옮기고, 모델에는 이만큼만 간다(L6).
pub const LOG_KEEP: usize = 40;
/// 분류·지식 호출에 싣는 기존 주제 제목 수 상한 — 최근 갱신 순(L6).
pub const TOPIC_TITLE_CAP: usize = 80;
/// 기록 줄 끝 표식(L8, 코드 소유 유지보수 경로가 덧붙인다 — 줄은 지우지 않는다). 표식이 붙은 줄은 모델 입력·근거에서 빠진다.
pub const NO_SOURCE_MARK: &str = " · 출처 없음";
pub const SUPERSEDED_MARK: &str = " · 대체됨";
/// 목차의 지난 주제 구역 제목(L8).
pub const PAST_TOPICS_HEADING: &str = "지난 주제";
/// 씨앗이 목차에 남는 날 수(L8).
pub const SEED_INDEX_DAYS: i64 = 90;
/// 한 줄 설명 글자 상한(L7).
pub const DESCRIPTION_MAX_CHARS: usize = 120;
/// 목차 한 장의 주제 줄 수 — 넘으면 목차 쪽(하위 목차 노트)으로 나누고 상위엔 쪽 링크만(L9, OKF index.md 의 한 단계씩 열기).
pub const INDEX_PAGE_ROWS: usize = 100;
/// 하위 목차 노트 표시(지식 봉투 kind_override) — 주제 목록에서 빠진다.
pub const INDEX_PAGE_KIND: &str = "index_page";
const SUMMARY_PLACEHOLDER: &str = "(요약 준비 중)";

#[derive(Debug, Clone)]
pub struct LogEntry {
    pub date: String,
    pub quote: Option<String>,
    pub source_id: String,
    /// 출처 없음·대체됨 표식이 붙은 줄(L8) — 모델 입력에서 뺀다.
    pub retired: bool,
}

#[derive(Debug, Clone)]
pub struct Topic {
    pub id: String,
    pub title: String,
    pub key: String,
    pub summary_section: Option<(String, String)>,
    /// 요약을 AI 가 다시 써도 되는가 — 역할 행이 있고, AI 가 쓴 섹션(`ai_origin`)이며, 사람이 꺼내 가지 않았다.
    pub summary_editable: bool,
    pub log_section: Option<(String, String)>,
    pub log: Vec<LogEntry>,
    /// 지난 기록 섹션들에 옮겨진 줄의 출처 id — 모델에는 안 가지만 다시 기록하지 않으려고 센다(레드팀 #10).
    pub past_ids: Vec<String>,
    /// 역할 행이 있는 노트인가 — 없으면 사람이 만든 노트라 링크만 건다.
    pub has_roles: bool,
    pub updated_at: String,
    /// 지난 주제 — 수명이 지난이거나 만료 시점이 지났다(L8, 지식 봉투 K1). 목차에서 아래 구역.
    pub past: bool,
    /// 별명 키(norm_title) — 병합된 옛 제목·등록 별명(L7, automation_topic_aliases).
    pub alias_keys: Vec<String>,
    /// 별명 표시 이름(목차 줄, L9) — alias_keys 와 같은 순서.
    pub aliases: Vec<String>,
    /// 한 줄 설명(L7, 지식 봉투 note_knowledge.description).
    pub description: Option<String>,
}

impl Topic {
    /// 이 주제인가 — 제목 키 또는 별명 키(L7). 주제 일치는 전부 이 한 곳을 지난다.
    pub fn matches(&self, key: &str) -> bool {
        self.key == key || self.alias_keys.iter().any(|a| a == key)
    }

    pub fn logged_ids(&self) -> Vec<String> {
        self.log.iter().map(|l| l.source_id.clone()).chain(self.past_ids.iter().cloned()).collect()
    }
}

pub struct SourceNote {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub suspicious: bool,
    /// 모델에 보낸 본문(가림·상한 뒤).
    pub sent_body: String,
    pub original_body: String,
    /// 오염 노트 — 판단 입력에 원문 대신 라벨만 가고, 기록 인용은 격리 추출의 검증된 인용을 코드가 직접 쓴다(W8).
    pub tainted: bool,
    pub labels: Vec<String>,
    pub isolated_quote: Option<String>,
}

#[derive(Debug, Default)]
pub struct WikiStats {
    pub created: usize,
    pub updated: usize,
    pub log_lines: usize,
    pub links: usize,
    pub dropped_ids: usize,
    pub non_verbatim: usize,
    pub dup_appends: usize,
    pub summary_kept: usize,
    pub invalid: usize,
    /// 이번 실행에 씨앗으로 남긴 노트 수.
    pub seeded: usize,
    /// 꺼낸 주제로 건 링크 수.
    pub released_links: usize,
    /// 실행 안에서 액션 id 가 겹치지 않게 하는 순번 — 같은 id 에 다른 페이로드는 CONFLICT 라 실행 전체가 죽는다.
    pub seq: usize,
    /// 모델이 낸 기존 주제 중복 쌍(제목, L7) — 병합 단계로 넘긴다.
    pub dup_topics: Vec<(String, String)>,
}

impl WikiStats {
    pub fn to_json(&self) -> Value {
        json!({ "created": self.created, "updated": self.updated, "log_lines": self.log_lines, "links": self.links, "dropped_ids": self.dropped_ids, "non_verbatim": self.non_verbatim, "dup_appends": self.dup_appends, "summary_kept": self.summary_kept, "invalid": self.invalid, "seeded": self.seeded, "released_links": self.released_links })
    }
}

/// 씨앗 — 같은 주제가 하나 더 올 때까지 기다리는 노트(`automation_seeds`).
#[derive(Debug, Clone)]
pub struct Seed {
    pub hint_key: String,
    pub hint_label: String,
    pub note_id: String,
    pub title: String,
    pub suspicious: bool,
    /// 씨앗이 된 시각 — 목차는 SEED_INDEX_DAYS 안의 것만 보인다(L8).
    pub at: String,
}

/// 이 자동화의 살아 있는(휴지통 아닌) 씨앗들 — hint, 노트 id 순. 지금 (부모 상속 포함) AI 제외 폴더에 있는 노트는 뺀다
/// — 씨앗이 된 뒤 폴더가 제외되면 그 본문이 주제 노트 모델 호출로 새지 않게.
pub fn load_seeds(conn: &Connection, automation_id: &str) -> AppResult<Vec<Seed>> {
    let mut stmt = conn
        .prepare(concat!(
            "SELECT s.hint_key, s.hint_label, s.note_id, n.title, s.suspicious, s.at FROM automation_seeds s
             JOIN notes n ON n.id = s.note_id AND n.deleted_at IS NULL
             JOIN folders f ON f.id = n.folder_id AND f.ai_excluded = 0 AND ",
            crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"),
            " WHERE s.automation_id=?1 ORDER BY s.hint_key, s.note_id"
        ))
        .map_err(dberr)?;
    let rows = stmt
        .query_map([automation_id], |r| Ok(Seed { hint_key: r.get(0)?, hint_label: r.get(1)?, note_id: r.get(2)?, title: r.get(3)?, suspicious: r.get::<_, i64>(4)? != 0, at: r.get(5)? }))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(rows)
}

pub fn put_seed(conn: &Connection, run_id: &str, automation_id: &str, note_id: &str, hint_key: &str, hint_label: &str, suspicious: bool, now: &str) -> AppResult<()> {
    crate::repo::automation::journal::record_raw(conn, run_id, "seed_put", note_id, json!({ "automation_id": automation_id }), now)?;
    conn.execute(
        "INSERT INTO automation_seeds(automation_id, note_id, hint_key, hint_label, suspicious, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(automation_id, note_id) DO UPDATE SET hint_key=excluded.hint_key, hint_label=excluded.hint_label, suspicious=excluded.suspicious",
        params![automation_id, note_id, hint_key, hint_label, suspicious as i64, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 주제 노트가 생겼거나 기존 주제에 합쳐졌다 — 그 hint 의 씨앗을 지운다.
pub fn delete_seeds(conn: &Connection, run_id: &str, automation_id: &str, hint_key: &str, now: &str) -> AppResult<()> {
    // 되돌리기가 씨앗을 되살릴 수 있도록 지우는 줄마다 저널에 남긴다.
    for s in load_seeds(conn, automation_id)?.into_iter().filter(|s| s.hint_key == hint_key) {
        crate::repo::automation::journal::record_raw(
            conn,
            run_id,
            "seed_delete",
            &s.note_id,
            json!({ "automation_id": automation_id, "hint_key": s.hint_key, "hint_label": s.hint_label, "suspicious": s.suspicious as i64 }),
            now,
        )?;
    }
    conn.execute("DELETE FROM automation_seeds WHERE automation_id=?1 AND hint_key=?2", params![automation_id, hint_key]).map_err(dberr)?;
    Ok(())
}

pub(crate) fn log_line_re() -> &'static Regex {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    // 날짜 = YYYY-MM-DD(L6 이후 작성기) 또는 MM-DD(옛 줄 — 다시 쓰지 않는다).
    RE.get_or_init(|| Regex::new(r#"^-\s*(\d{4}-\d{2}-\d{2}|\d{2}-\d{2})\s*(?:"([^"]*)"\s*)?→\s*\[[^\]]*\]\(note://([^)\s]+)\)"#).unwrap())
}

/// 기록 줄의 날짜(YYYY-MM-DD) — 모델이 준 날짜가 YYYY-MM-DD 면 그대로, MM-DD 면 출처 노트가 만들어진 해를 붙이고, 그 밖은 출처 노트 날짜.
fn log_date(model_date: &str, source_created_at: &str) -> String {
    let b = model_date.as_bytes();
    let is_md = |x: &[u8]| x.len() == 5 && x[2] == b'-' && x.iter().enumerate().all(|(i, c)| i == 2 || c.is_ascii_digit());
    if b.len() == 10 && b[4] == b'-' && b[0..4].iter().all(u8::is_ascii_digit) && is_md(&b[5..]) {
        return model_date.to_string();
    }
    let created = ymd(source_created_at);
    if is_md(b) && created.len() == 10 {
        return format!("{}-{model_date}", &created[..4]);
    }
    created
}

fn ymd(ts: &str) -> String {
    runs::parse_ts(ts).map(|d| DateTime::<Local>::from(d).format("%Y-%m-%d").to_string()).unwrap_or_default()
}

/// 기록 한 줄. 인용이 없으면 날짜 + 링크만.
pub fn log_line(date: &str, quote: Option<&str>, title: &str, id: &str) -> String {
    let title: String = title.replace(['[', ']', '\n', '\r'], " ");
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title = if title.is_empty() { "(제목 없음)".to_string() } else { title };
    match quote {
        Some(q) => {
            let q = q.split_whitespace().collect::<Vec<_>>().join(" ").replace('"', "'");
            format!("- {date} \"{q}\" → [{title}](note://{id})")
        }
        None => format!("- {date} → [{title}](note://{id})"),
    }
}

pub fn load_topic(conn: &Connection, note_id: &str) -> AppResult<Option<Topic>> {
    let Some((title, updated_at)) = conn
        .query_row("SELECT title, updated_at FROM notes WHERE id=?1 AND deleted_at IS NULL", [note_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .optional()
        .map_err(dberr)?
    else {
        return Ok(None);
    };
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.body_md, s.ai_origin, r.role, COALESCE(r.user_released, 0), s.name
             FROM sections s LEFT JOIN automation_section_roles r ON r.section_id = s.id WHERE s.note_id=?1 ORDER BY s.position",
        )
        .map_err(dberr)?;
    let rows = stmt
        .query_map([note_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, i64>(4)?, r.get::<_, String>(5)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let mut t = Topic { id: note_id.to_string(), title: title.clone(), key: norm_title(&title), summary_section: None, summary_editable: false, log_section: None, log: vec![], past_ids: vec![], has_roles: false, updated_at, past: crate::repo::knowledge::is_past(conn, note_id)?, alias_keys: vec![], aliases: vec![], description: crate::repo::knowledge::description_of(conn, note_id)? };
    for (alias, key) in aliases_of(conn, note_id)? {
        t.aliases.push(alias);
        t.alias_keys.push(key);
    }
    for (sid, body, origin, role, released, name) in rows {
        match role.as_deref() {
            Some("summary") => {
                t.has_roles = true;
                t.summary_editable = super::policy::summary_rewritable(origin.is_some(), released != 0);
                t.summary_section = Some((sid, body));
            }
            Some("log") => {
                t.has_roles = true;
                for line in body.lines() {
                    if let Some(m) = log_line_re().captures(line.trim()) {
                        let retired = line.contains(NO_SOURCE_MARK) || line.contains(SUPERSEDED_MARK);
                        t.log.push(LogEntry { date: m[1].to_string(), quote: m.get(2).map(|q| q.as_str().to_string()), source_id: m[3].to_string(), retired });
                    }
                }
                t.log_section = Some((sid, body));
            }
            None if is_past_log_name(&name) => {
                t.past_ids.extend(body.lines().filter_map(|l| log_line_re().captures(l.trim()).map(|m| m[3].to_string())));
            }
            _ => {}
        }
    }
    Ok(Some(t))
}

/// 사람이 위키 밖으로 꺼내 가거나 잠금을 푼 주제 노트들(`user_released=1`) — (노트 id, 제목). 같은 주제는 새로 만들지 않고 이 노트로 링크만 잇는다.
pub fn load_released(conn: &Connection, workspace_id: &str) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT n.id, n.title FROM automation_section_roles r
             JOIN sections s ON s.id = r.section_id JOIN notes n ON n.id = s.note_id JOIN folders f ON f.id = n.folder_id
             WHERE r.user_released=1 AND n.deleted_at IS NULL AND f.workspace_id=?1 ORDER BY n.id",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map([workspace_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 위키 폴더의 주제 노트들(목차 노트 제외).
pub fn load_topics(conn: &Connection, wiki_folder: &str, index_note: Option<&str>) -> AppResult<Vec<Topic>> {
    // 목차 쪽 노트(L9 — 지식 봉투 kind_override='index_page')는 주제가 아니다.
    let mut stmt = conn
        .prepare("SELECT id FROM notes WHERE folder_id=?1 AND deleted_at IS NULL AND id NOT IN (SELECT note_id FROM note_knowledge WHERE kind_override=?2) ORDER BY created_at, id")
        .map_err(dberr)?;
    let ids = stmt.query_map(params![wiki_folder, INDEX_PAGE_KIND], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    let mut out = vec![];
    for id in ids.into_iter().filter(|i| Some(i.as_str()) != index_note) {
        if let Some(t) = load_topic(conn, &id)? {
            out.push(t);
        }
    }
    Ok(out)
}

fn register_role(conn: &Connection, section_id: &str, automation_id: &str, role: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, ?2, ?3)
         ON CONFLICT(section_id) DO UPDATE SET automation_id=excluded.automation_id, role=excluded.role",
        params![section_id, automation_id, role],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 부팅 수리(PLAN-2026-11-10-brain-roles W1 후속) — V118 이 `automation_section_roles` 를 비워 기존 주제 노트가 "사람 노트"로 보이는 것을 바로잡는다.
/// 노트북마다 위키 역할 폴더의 노트(목차 제외) 중 **AI 가 만든 흔적**(섹션 `ai_origin` 이 `automation:` 로 시작)이 있고 역할 행이 하나도 없는 것만:
/// 이름이 `요약`·`기록` 인 첫 섹션에 summary·log 역할을 지금 기본 정돈 id 로 단다. 옛 자동화 id 를 가리키는 `ai_origin` 은 새 id 로 바꾼다.
/// 사람 글 보호: 사람이 고친 섹션은 `ai_origin` 이 이미 지워져 있어(sections::update_checked) 요약은 다시 쓰기 대상이 아니고(`summary_rewritable`),
/// 기록은 덧붙이기만(L2 ⓐ, guard_wiki_section). 내용 잠금이 풀린 노트(사람이 풂 = `unlock` 신호)는 `user_released=1`. 멱등. 반환: 역할을 단 노트 수.
pub fn adopt_orphan_topics(conn: &Connection) -> AppResult<usize> {
    let mut stmt = conn
        .prepare(
            "SELECT n.id, n.content_locked, a.id FROM notes n JOIN folders f ON f.id=n.folder_id
             JOIN automations a ON a.workspace_id=f.workspace_id AND a.builtin_key='tidy'
             WHERE f.auto_role='wiki' AND n.deleted_at IS NULL
               AND n.id NOT IN (SELECT note_id FROM note_knowledge WHERE kind_override=?1)
               AND n.id NOT IN (SELECT json_extract(ws.value, '$') FROM workspace_settings ws WHERE ws.key='wiki_index_note_id' AND ws.workspace_id=f.workspace_id)
               AND EXISTS (SELECT 1 FROM sections s WHERE s.note_id=n.id AND s.ai_origin LIKE 'automation:%')
               AND NOT EXISTS (SELECT 1 FROM sections s JOIN automation_section_roles r ON r.section_id=s.id WHERE s.note_id=n.id)
             ORDER BY n.id",
        )
        .map_err(dberr)?;
    let notes = stmt
        .query_map([INDEX_PAGE_KIND], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0, r.get::<_, String>(2)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let mut adopted = 0;
    for (note, locked, tidy) in &notes {
        let mut any = false;
        for (name, role) in [(SUMMARY_SECTION, "summary"), (LOG_SECTION, "log")] {
            if let Some(sid) = section_by_name(conn, note, name) {
                conn.execute(
                    "INSERT OR IGNORE INTO automation_section_roles(section_id, automation_id, role, user_released) VALUES (?1, ?2, ?3, ?4)",
                    params![sid, tidy, role, (!locked) as i64],
                )
                .map_err(dberr)?;
                any = true;
            }
        }
        if any {
            conn.execute(
                "UPDATE sections SET ai_origin=?1 WHERE note_id=?2 AND ai_origin LIKE 'automation:%' AND substr(ai_origin, 12) NOT IN (SELECT id FROM automations)",
                params![format!("automation:{tidy}"), note],
            )
            .map_err(dberr)?;
            adopted += 1;
        }
    }
    // 목차 노트도 옛 id 를 가리키면 새 id 로(역할 행은 원래 없다 — 코드가 매 실행 다시 쓴다).
    conn.execute(
        "UPDATE sections SET ai_origin='automation:' || (SELECT a.id FROM automations a JOIN folders f ON f.workspace_id=a.workspace_id JOIN notes n ON n.folder_id=f.id
                                                       WHERE n.id=sections.note_id AND a.builtin_key='tidy')
         WHERE ai_origin LIKE 'automation:%' AND substr(ai_origin, 12) NOT IN (SELECT id FROM automations)
           AND note_id IN (SELECT json_extract(value, '$') FROM workspace_settings WHERE key='wiki_index_note_id')
           AND EXISTS (SELECT 1 FROM automations a JOIN folders f ON f.workspace_id=a.workspace_id JOIN notes n ON n.folder_id=f.id WHERE n.id=sections.note_id AND a.builtin_key='tidy')",
        [],
    )
    .map_err(dberr)?;
    Ok(adopted)
}

fn section_by_name(conn: &Connection, note_id: &str, name: &str) -> Option<String> {
    conn.query_row("SELECT id FROM sections WHERE note_id=?1 AND name=?2 ORDER BY position LIMIT 1", params![note_id, name], |r| r.get(0)).ok()
}

fn section_token(conn: &Connection, section_id: &str) -> Option<String> {
    conn.query_row("SELECT updated_at FROM sections WHERE id=?1", [section_id], |r| r.get(0)).ok()
}

/// 모델 출력 → 검증된 주제 갱신안들. 모양이 어긋나면 None.
struct TopicOut {
    topic: String,
    title: String,
    summary: Option<String>,
    /// 한 줄 설명(L7) — 지식 호출이 요약과 함께 갱신. 목차·검색 미리보기·하위 목차가 같은 값을 쓴다.
    description: Option<String>,
    log_append: Vec<(String, Option<String>, String)>,
    related: Vec<String>,
    links: Vec<String>,
}

/// 지식 출력의 `duplicate_topics`(L7) — 같은 주제로 보이는 기존 주제 제목 쌍. 모양이 어긋난 항목은 버린다.
fn parse_duplicate_topics(raw: &str) -> Vec<(String, String)> {
    let t = raw.trim();
    let Some(v) = t.find('{').zip(t.rfind('}')).and_then(|(a, b)| t.get(a..=b)).and_then(|j| serde_json::from_str::<Value>(j).ok()) else { return vec![] };
    v.get("duplicate_topics")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|p| {
                    let p = p.as_array()?;
                    Some((p.first()?.as_str()?.trim().to_string(), p.get(1)?.as_str()?.trim().to_string()))
                })
                .filter(|(x, y)| !x.is_empty() && !y.is_empty() && norm_title(x) != norm_title(y))
                .collect()
        })
        .unwrap_or_default()
}

fn parse_knowledge(raw: &str) -> Option<Vec<TopicOut>> {
    let t = raw.trim();
    let (a, b) = (t.find('{')?, t.rfind('}')?);
    let v: Value = serde_json::from_str(t.get(a..=b)?).ok()?;
    let obj = v.as_object()?;
    if obj.keys().any(|k| k != "topic_notes" && k != "duplicates" && k != "duplicate_topics") {
        return None;
    }
    let strs = |v: Option<&Value>| -> Vec<String> { v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default() };
    let mut out = vec![];
    for tn in obj.get("topic_notes")?.as_array()? {
        let o = tn.as_object()?;
        let topic = o.get("topic").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let title = o.get("title").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).unwrap_or_else(|| topic.clone());
        if title.is_empty() {
            continue;
        }
        let log_append = o
            .get("log_append")?
            .as_array()?
            .iter()
            .filter_map(|e| {
                let e = e.as_object()?;
                let sid = e.get("source_id")?.as_str()?.to_string();
                Some((e.get("date").and_then(Value::as_str).unwrap_or("").to_string(), e.get("quote").and_then(Value::as_str).map(str::to_string), sid))
            })
            .collect();
        out.push(TopicOut {
            topic,
            title,
            summary: o.get("summary").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
            description: o.get("description").and_then(Value::as_str).map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|s| !s.is_empty()).map(|s| s.chars().take(DESCRIPTION_MAX_CHARS).collect()),
            log_append,
            related: strs(o.get("related_topics")),
            links: strs(o.get("links")),
        });
    }
    Some(out)
}

/// 지식 호출의 시스템 프롬프트 = 지침(덮어쓰기 가능) + 위키 폴더 지침 전문(L3). 자리표시자가 아니라 코드가 덧붙인다 —
/// 덮어쓴 프롬프트에 자리표시자가 없어도 지침이 빠지지 않게. 지침은 사람 글이라 신뢰 영역(시스템)에, 노트는 user 울타리에.
fn knowledge_system(conn: &Connection, wiki_folder: &str) -> String {
    let mut system = super::prompt_or_override(conn, "automation_knowledge", include_str!("../../../specs/ai/prompts/automation/knowledge.md"));
    let rules: Option<String> = conn.query_row("SELECT rules FROM folders WHERE id=?1", [wiki_folder], |r| r.get::<_, Option<String>>(0)).optional().unwrap_or_else(|e| {
        crate::diag::warn("brain", "wiki_rules_failed", format!("{e}"));
        None
    }).flatten();
    if let Some(r) = super::run::capped_rules("brain", &[rules.as_deref()]).pop().flatten() {
        system.push_str(&format!("\n\n[위키 폴더 지침] 사용자가 이 폴더에 적어 둔 지침이다. 위 [규칙]과 출력 형식 안에서 따른다.\n{}", super::run::indent_rules(&r)));
    }
    // 노트북 맥락(L4) — 세컨드 브레인이 켜져 있을 때(지금 정돈 중) 지식 호출도 읽는다.
    let ws: Option<String> = conn.query_row("SELECT workspace_id FROM folders WHERE id=?1", [wiki_folder], |r| r.get(0)).optional().ok().flatten();
    if let Some(ctx) = ws.and_then(|ws| crate::repo::notebook_context::prompt_block(conn, &ws)) {
        system.push_str("\n\n");
        system.push_str(&ctx);
    }
    system
}

/// 주제 묶음 하나: 모델 1회 → 검증 → 주제 노트 생성/갱신 → 링크. `Ok(Err(code))` 는 전송 실패(실행을 멈춘다).
#[allow(clippy::too_many_arguments)]
pub async fn run_cluster<T: TextTransport, G: Geocoder>(
    env: &Env<'_, T, G>,
    ws: &str,
    automation_id: &str,
    run_id: &str,
    wiki_folder: &str,
    label: &str,
    notes: &[SourceNote],
    existing: &mut Vec<Topic>,
    c: &mut RunCounters,
    stats: &mut WikiStats,
) -> AppResult<Result<bool, String>> {
    let key = norm_title(label);
    let mut matched = existing.iter().find(|t| t.matches(&key)).cloned();
    // 넘친 기록 줄은 모델을 부르기 전에 지난 기록으로(L6) — 모델 입력이 최근 LOG_KEEP 줄이 되고, 옮긴 줄의 id 는 logged_ids 에 남는다.
    if let Some(m) = matched.as_ref().filter(|m| m.has_roles && m.log.len() > LOG_KEEP) {
        let mut conn = env.db.lock();
        if archive_old_log(&mut conn, run_id, automation_id, m, &(env.clock)())? > 0 {
            if let Some(fresh) = load_topic(&conn, &m.id)? {
                if let Some(slot) = existing.iter_mut().find(|t| t.id == fresh.id) {
                    *slot = fresh.clone();
                }
                matched = Some(fresh);
            }
        }
    }
    let mut known: Vec<String> = recent_titles(existing);
    known.extend(matched.iter().map(|m| m.title.clone()).chain(std::iter::once(label.to_string())));
    known.sort();
    known.dedup();
    let input = json!({
        "topic_label": matched.as_ref().map(|t| t.title.clone()).unwrap_or_else(|| label.to_string()),
        "existing": matched.as_ref().map(|t| json!({
            "title": t.title,
            "summary": t.summary_section.as_ref().map(|s| s.1.clone()).unwrap_or_default(),
            "summary_editable": t.summary_editable,
            "logged_ids": t.logged_ids(),
            // 최근 LOG_KEEP 줄만(L6) — 다시 기록 막기는 logged_ids(전체 id)가 한다.
            "log": recent_log_json(t),
        })),
        "known_topics": known,
        "notes": notes.iter().map(|n| if n.tainted {
            // 오염 노트: id·잘린 제목·라벨뿐 — 원문도 요약도 판단에 가지 않는다(W8).
            json!({ "id": n.id, "title": n.title.chars().take(40).collect::<String>(), "created": ymd(&n.created_at), "suspicious": n.suspicious, "body": Value::Null, "labels": n.labels })
        } else {
            json!({ "id": n.id, "title": n.title, "created": ymd(&n.created_at), "suspicious": n.suspicious, "body": if n.suspicious { Value::Null } else { json!(n.sent_body) } })
        }).collect::<Vec<_>>(),
    });
    // 오염 노트만 모인 묶음 — 판단 모델은 볼 게 없다(원문도 요약도 못 본다). 기존 주제에 기록 줄만 덧붙이고 모델은 부르지 않는다.
    let all_tainted = !notes.is_empty() && notes.iter().all(|n| n.tainted);
    let outs = if all_tainted && matched.is_some() {
        let m = matched.as_ref().unwrap();
        Some(vec![TopicOut {
            topic: label.to_string(),
            title: m.title.clone(),
            summary: None,
            description: None,
            log_append: notes.iter().map(|n| (String::new(), None, n.id.clone())).collect(),
            related: vec![],
            links: vec![],
        }])
    } else {
        let system = knowledge_system(&env.db.lock(), wiki_folder);
        (env.beat)();
        let reply = env.transport.send_text(env.creds.provider.clone(), env.creds.endpoint.clone(), env.creds.api_key.clone(), env.creds.model.clone(), system, wrap_untrusted(&input)).await;
        let raw = match reply {
            Ok(r) => r,
            Err(e) => return Ok(Err(format!("transport: {}", e.to_string().chars().take(160).collect::<String>()))),
        };
        // 성공한 호출만 센다(R8).
        c.ai_calls += 1;
        let provider = serde_json::to_value(&env.creds.provider).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        let _ = ai::record_usage(&env.db.lock(), ws, "automation", &provider);
        // 모델이 본 기존 주제 중복(L7) — 병합 단계(merge.rs)가 이번 실행 끝에 판정한다.
        stats.dup_topics.extend(parse_duplicate_topics(&raw));
        parse_knowledge(&raw)
    };
    let Some(outs) = outs else {
        stats.invalid += 1;
        runs::log_event(&env.db.lock(), automation_id, Some(run_id), "invalid_output", Some("knowledge"), Some("bad_shape"), None, None, &(env.clock)());
        return Ok(Ok(false));
    };

    let by_id: HashMap<&str, &SourceNote> = notes.iter().map(|n| (n.id.as_str(), n)).collect();
    let actor = Actor::Automation(automation_id.to_string());
    let single = outs.len() == 1;
    for tn in outs {
        let mut target: Option<Topic> = existing.iter().find(|t| t.matches(&norm_title(&tn.title)) || t.matches(&norm_title(&tn.topic))).cloned();
        if target.is_none() && single {
            target = matched.clone();
        }
        let already: HashSet<String> = target.as_ref().map(|t| t.logged_ids().into_iter().collect()).unwrap_or_default();
        // 기록 줄 — 없는 id 는 버리고, 이미 기록된 노트는 다시 안 붙이고, 인용은 부분 문자열일 때만.
        let mut lines = vec![];
        let mut sources_logged: Vec<String> = vec![];
        for (date, quote, sid) in &tn.log_append {
            let Some(src) = by_id.get(sid.as_str()) else {
                stats.dropped_ids += 1;
                continue;
            };
            if already.contains(sid) || sources_logged.contains(sid) {
                stats.dup_appends += 1;
                continue;
            }
            let mut q = quote.as_deref().map(str::trim).filter(|q| !q.is_empty()).map(str::to_string);
            if src.tainted {
                // 오염 노트의 인용은 판단 모델이 아니라 격리 추출이 낸 것(입력의 부분 문자열로 이미 검증됨) — 모델의 인용은 쓰지 않는다.
                q = if src.suspicious { None } else { src.isolated_quote.clone() };
            }
            if src.suspicious {
                q = None;
            }
            if let (Some(text), false) = (q.as_deref(), src.tainted) {
                if !src.sent_body.contains(text) && !src.original_body.contains(text) {
                    stats.non_verbatim += 1;
                    q = None;
                }
            }
            let d = log_date(date, &src.created_at);
            lines.push(log_line(&d, q.as_deref(), &src.title, sid));
            sources_logged.push(sid.clone());
        }
        let mut link_ids: Vec<String> = sources_logged.clone();
        for l in &tn.links {
            if by_id.contains_key(l.as_str()) && !link_ids.contains(l) {
                link_ids.push(l.clone());
            } else if !by_id.contains_key(l.as_str()) {
                stats.dropped_ids += 1;
            }
        }
        if target.is_none() && lines.is_empty() && link_ids.is_empty() && tn.summary.is_none() {
            continue;
        }

        // 요약 문장의 `[^id]`(모델이 이번 근거 노트 id 로 쓴 출처, K4)는 저장 직전 인용 섬으로 — 이번에 링크·출처로 남는 노트(link_ids)의 id 만
        // 인정하고, 모르는 열쇠는 글자째 버린다(diag). 사람이 쓴 `[^…]` 는 여기를 지나지 않는다(모델 출력만).
        let tn = {
            let mut tn = tn;
            if let Some(sm) = tn.summary.take() {
                let allowed: HashSet<&str> = link_ids.iter().map(String::as_str).collect();
                let (text, dropped) = cite_islands(&sm, &allowed);
                if dropped > 0 {
                    crate::diag::warn("automation", "cite_unknown_key", format!("{dropped} citation key(s) dropped from a summary"));
                }
                tn.summary = Some(text);
            }
            tn
        };
        stats.seq += 1;
        let sq = stats.seq;
        let mut conn = env.db.lock();
        let topic_id = match target {
            Some(t) if !t.has_roles => t.id, // 사람이 만든 노트 — 링크만
            Some(t) => {
                let mut wrote = false;
                if let (Some(s), Some((sid, _)), true) = (tn.summary.as_deref(), t.summary_section.as_ref(), t.summary_editable) {
                    if let Some(token) = section_token(&conn, sid) {
                        let r = exec(&mut conn, ws, &actor, run_id, std::slice::from_ref(&t.id), &[wiki_folder.to_string()], vec![json!({ "action_id": format!("sum-{}-{sq}", t.id), "kind": "update_section", "payload": { "note_id": t.id, "section_id": sid, "body_md": s, "expected_updated_at": token } })], env.clock)?;
                        wrote |= r.first().is_some_and(|x| x.status == AiPlanActionStatus::Applied);
                    }
                } else if tn.summary.is_some() {
                    stats.summary_kept += 1;
                }
                if !lines.is_empty() {
                    let text = lines.join("\n");
                    let r = match &t.log_section {
                        Some((lid, _)) => exec(&mut conn, ws, &actor, run_id, std::slice::from_ref(&t.id), &[wiki_folder.to_string()], vec![json!({ "action_id": format!("log-{}-{sq}", t.id), "kind": "append_to_section", "payload": { "note_id": t.id, "section_id": lid, "text": text } })], env.clock)?,
                        None => {
                            let r = exec(&mut conn, ws, &actor, run_id, std::slice::from_ref(&t.id), &[wiki_folder.to_string()], vec![json!({ "action_id": format!("log-new-{}-{sq}", t.id), "kind": "append_section", "payload": { "note_id": t.id, "section_name": LOG_SECTION, "body_md": text } })], env.clock)?;
                            if let Some(sid) = section_by_name(&conn, &t.id, LOG_SECTION) {
                                register_role(&conn, &sid, automation_id, "log")?;
                            }
                            r
                        }
                    };
                    if r.first().is_some_and(|x| x.status == AiPlanActionStatus::Applied) {
                        stats.log_lines += lines.len();
                        wrote = true;
                    }
                }
                if wrote {
                    stats.updated += 1;
                }
                t.id
            }
            None => {
                let body = tn.summary.clone().unwrap_or_else(|| SUMMARY_PLACEHOLDER.to_string());
                let r = exec(&mut conn, ws, &actor, run_id, &[], &[wiki_folder.to_string()], vec![json!({ "action_id": format!("new-{sq}"), "kind": "create_note", "payload": { "folder_id": wiki_folder, "title": tn.title, "body_md": body, "section_name": SUMMARY_SECTION } })], env.clock)?;
                let Some(note_id) = r.first().filter(|x| x.status == AiPlanActionStatus::Applied).and_then(|x| x.note_id.clone()) else {
                    runs::log_event(&conn, automation_id, Some(run_id), "action_failed", Some("create_note"), Some("rejected"), None, None, &(env.clock)());
                    continue;
                };
                if let Some(sid) = section_by_name(&conn, &note_id, SUMMARY_SECTION) {
                    register_role(&conn, &sid, automation_id, "summary")?;
                }
                if !lines.is_empty() {
                    let r = exec(&mut conn, ws, &actor, run_id, std::slice::from_ref(&note_id), &[wiki_folder.to_string()], vec![json!({ "action_id": format!("log-new-{note_id}-{sq}"), "kind": "append_section", "payload": { "note_id": note_id, "section_name": LOG_SECTION, "body_md": lines.join("\n") } })], env.clock)?;
                    if let Some(sid) = section_by_name(&conn, &note_id, LOG_SECTION) {
                        register_role(&conn, &sid, automation_id, "log")?;
                    }
                    if r.first().is_some_and(|x| x.status == AiPlanActionStatus::Applied) {
                        stats.log_lines += lines.len();
                    }
                }
                stats.created += 1;
                note_id
            }
        };
        // 한 줄 설명(L7) — AI 가 가꾸는 주제에만(사람이 만든 노트엔 쓰지 않는다). 요약과 같은 호출이 갱신한다.
        if let Some(d) = tn.description.as_deref() {
            let ours = existing.iter().find(|t| t.id == topic_id).map(|t| t.has_roles).unwrap_or(true);
            if ours {
                crate::repo::knowledge::set_description(&conn, &topic_id, d, &(env.clock)())?;
            }
        }
        // 링크: 인용한 원본마다 + 모델이 건 관련 노트 + 존재가 확인된 관련 주제.
        let mut to_link: Vec<String> = link_ids;
        for r in &tn.related {
            if let Some(t) = existing.iter().find(|t| t.matches(&norm_title(r)) && t.id != topic_id) {
                to_link.push(t.id.clone());
            }
        }
        for to in to_link {
            let r = exec(&mut conn, ws, &actor, run_id, &[topic_id.clone(), to.clone()], &[wiki_folder.to_string()], vec![json!({ "action_id": format!("lnk-{topic_id}-{to}-{sq}"), "kind": "link_notes", "payload": { "note_id": topic_id, "to_note_id": to } })], env.clock)?;
            if r.first().is_some_and(|x| x.status == AiPlanActionStatus::Applied) {
                stats.links += 1;
            }
        }
        // 다음 묶음이 새 상태를 보도록 다시 읽는다.
        if let Some(fresh) = load_topic(&conn, &topic_id)? {
            match existing.iter_mut().find(|t| t.id == fresh.id) {
                Some(slot) => *slot = fresh,
                None => existing.push(fresh),
            }
        }
    }
    Ok(Ok(true))
}

/// 모델에 가는 기록 — 표식 없는 줄의 최근 LOG_KEEP 개(L6·L8).
fn recent_log_json(t: &Topic) -> Vec<Value> {
    let live: Vec<&LogEntry> = t.log.iter().filter(|l| !l.retired).collect();
    live[live.len().saturating_sub(LOG_KEEP)..].iter().map(|l| json!({ "date": l.date, "quote": l.quote, "source_id": l.source_id })).collect()
}

/// 모델이 쓴 `[^key]` → `<span data-cite="key"></span>`(K4). `allowed` 에 있는 열쇠만 섬이 되고, 그 밖은 글자째 버린다(반환: 버린 수).
/// 정의 줄(`[^key]: …`)은 모델이 쓰지 않는다 — 있으면 그 줄은 지운다(내보내기가 정의를 만든다).
pub fn cite_islands(text: &str, allowed: &HashSet<&str>) -> (String, usize) {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"\[\^([0-9A-Za-z_-]{1,64})\]").unwrap());
    let mut dropped = 0;
    let kept: Vec<&str> = text.lines().filter(|l| !l.trim_start().starts_with("[^") || !l.contains("]:")).collect();
    let body = kept.join("\n");
    let out = re.replace_all(&body, |c: &regex::Captures| {
        if allowed.contains(&c[1]) {
            format!("<span data-cite=\"{}\"></span>", &c[1])
        } else {
            dropped += 1;
            String::new()
        }
    });
    (out.into_owned(), dropped)
}

/// 주제 노트의 별명들 — (별명, 키), 키 순(L7).
pub fn aliases_of(conn: &Connection, note_id: &str) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT alias, alias_key FROM automation_topic_aliases WHERE topic_note_id=?1 ORDER BY alias_key").map_err(dberr)?;
    let rows = stmt.query_map([note_id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 별명 하나 더하기 — 자기 제목과 같은 키면 넣지 않는다. 반환 = 새로 들어갔는가.
pub fn add_alias(conn: &Connection, note_id: &str, alias: &str, now: &str) -> AppResult<bool> {
    let alias = alias.split_whitespace().collect::<Vec<_>>().join(" ");
    let key = norm_title(&alias);
    let own: Option<String> = conn.query_row("SELECT title FROM notes WHERE id=?1", [note_id], |r| r.get(0)).optional().map_err(dberr)?;
    if key.is_empty() || own.is_some_and(|t| norm_title(&t) == key) {
        return Ok(false);
    }
    let n = conn
        .execute(
            "INSERT OR IGNORE INTO automation_topic_aliases(topic_note_id, alias, alias_key, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            params![note_id, alias, key, now],
        )
        .map_err(dberr)?;
    Ok(n > 0)
}

fn is_past_log_name(name: &str) -> bool {
    name.strip_suffix(PAST_LOG_SUFFIX).map(str::trim).is_some_and(|y| y.len() == 4 && y.bytes().all(|c| c.is_ascii_digit()))
}

/// 분류·지식 호출에 싣는 기존 주제 제목 — 최근 갱신 순 TOPIC_TITLE_CAP 개(L6). 넘치면 진단에 개수만.
pub fn recent_titles(topics: &[Topic]) -> Vec<String> {
    let mut sorted: Vec<&Topic> = topics.iter().collect();
    sorted.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
    if sorted.len() > TOPIC_TITLE_CAP {
        crate::diag::warn("automation", "topic_titles_capped", format!("{} of {}", TOPIC_TITLE_CAP, sorted.len()));
    }
    sorted.into_iter().take(TOPIC_TITLE_CAP).map(|t| t.title.clone()).collect()
}

/// 코드 소유 유지보수 경로(L6, plan_apply 밖 — 기록 섹션을 줄이는 쓰기는 `guard_wiki_section` 의 append-only 에 막히므로).
/// 기록 섹션의 기록 줄이 LOG_KEEP 를 넘으면 오래된 줄(위쪽)을 연도별 `"{YYYY} 지난 기록"` 섹션 끝으로 옮긴다 — 글자 손실 0,
/// 줄은 다시 쓰지 않고 그대로 옮긴다. 연도 = 줄 날짜, MM-DD 옛 줄이면 출처 노트가 만들어진 해(없으면 주제 노트의 해).
/// 저널(update_section·append_section)에 남아 되돌리기로 원상. 반환 = 옮긴 줄 수.
pub fn archive_old_log(conn: &mut Connection, run_id: &str, automation_id: &str, topic: &Topic, now: &str) -> AppResult<usize> {
    use crate::repo::ai::plan_apply::AiPlanActionPayload;
    use crate::repo::automation::journal;
    let Some((log_sid, _)) = &topic.log_section else { return Ok(0) };
    let (body, origin): (String, Option<String>) = conn.query_row("SELECT body_md, ai_origin FROM sections WHERE id=?1", [log_sid], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?;
    let lines: Vec<&str> = body.lines().collect();
    let entry_rows: Vec<usize> = lines.iter().enumerate().filter(|(_, l)| log_line_re().is_match(l.trim())).map(|(i, _)| i).collect();
    if entry_rows.len() <= LOG_KEEP {
        return Ok(0);
    }
    let moving: HashSet<usize> = entry_rows[..entry_rows.len() - LOG_KEEP].iter().copied().collect();
    let year_of_note = |id: &str| -> Option<String> {
        conn.query_row("SELECT created_at FROM notes WHERE id=?1", [id], |r| r.get::<_, String>(0)).ok().map(|c| ymd(&c)).filter(|d| d.len() == 10).map(|d| d[..4].to_string())
    };
    let fallback_year = year_of_note(&topic.id).unwrap_or_else(|| now.chars().take(4).collect());
    let mut by_year: std::collections::BTreeMap<String, Vec<&str>> = Default::default();
    for &i in &entry_rows[..entry_rows.len() - LOG_KEEP] {
        let line = lines[i];
        let m = log_line_re().captures(line.trim()).expect("matched above");
        let year = if m[1].len() == 10 { m[1][..4].to_string() } else { year_of_note(&m[3]).unwrap_or_else(|| fallback_year.clone()) };
        by_year.entry(year).or_default().push(line);
    }
    let kept: String = lines.iter().enumerate().filter(|(i, _)| !moving.contains(i)).map(|(_, l)| *l).collect::<Vec<_>>().join("\n");
    let tag = format!("automation:{automation_id}");
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(dberr)?;
    for (year, moved) in &by_year {
        let name = format!("{year} {PAST_LOG_SUFFIX}");
        let text = moved.join("\n");
        let existing: Option<(String, String, Option<String>)> = tx
            .query_row("SELECT id, body_md, ai_origin FROM sections WHERE note_id=?1 AND name=?2 ORDER BY position LIMIT 1", params![topic.id, name], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()
            .map_err(dberr)?;
        match existing {
            Some((sid, prev, prev_origin)) => {
                let sep = if prev.is_empty() || prev.ends_with('\n') { "" } else { "\n" };
                crate::repo::sections::write_body_tx(&tx, &topic.id, &sid, &format!("{prev}{sep}{text}"), now)?;
                let p = AiPlanActionPayload { section_id: Some(sid), ..Default::default() };
                journal::record(&tx, run_id, "update_section", &topic.id, &p, json!({ "body_md": prev, "ai_origin": prev_origin }), now)?;
            }
            None => {
                crate::repo::sections::append_text_tx(&tx, &topic.id, Some(&name), &text, &tag, now)?;
                journal::record(&tx, run_id, "append_section", &topic.id, &AiPlanActionPayload::default(), json!({}), now)?;
            }
        }
    }
    crate::repo::sections::write_body_tx(&tx, &topic.id, log_sid, &kept, now)?;
    let p = AiPlanActionPayload { section_id: Some(log_sid.clone()), ..Default::default() };
    journal::record(&tx, run_id, "update_section", &topic.id, &p, json!({ "body_md": body, "ai_origin": origin }), now)?;
    crate::repo::fts::fts_upsert(&tx, &topic.id)?;
    tx.commit().map_err(dberr)?;
    Ok(moving.len())
}

/// 목차 본문 — 결정적이다(같은 위키 상태면 같은 글). 제목순.
pub fn index_body(topics: &[Topic], seeds: &[Seed]) -> String {
    let mut sorted: Vec<&Topic> = topics.iter().collect();
    sorted.sort_by(|a, b| a.key.cmp(&b.key).then(a.id.cmp(&b.id)));
    let mut out = format!("위키 목차 — 주제 {}개\n", sorted.len());
    if !sorted.is_empty() {
        out.push('\n');
    }
    let seed_rows: Vec<String> = {
        let mut s: Vec<&Seed> = seeds.iter().collect();
        s.sort_by(|a, b| a.hint_key.cmp(&b.hint_key).then(a.note_id.cmp(&b.note_id)));
        s.iter().map(|s| format!("- {} — {}", s.hint_label.split_whitespace().collect::<Vec<_>>().join(" "), md_link(&s.title, &s.note_id))).collect()
    };
    let row = |t: &&Topic| {
        // 한 줄 설명(L7)이 있으면 그것, 없으면 요약 첫 줄.
        let first = t.description.as_deref().unwrap_or_else(|| t.summary_section.as_ref().map(|s| s.1.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("")).unwrap_or(""));
        let first: String = first.chars().take(60).collect();
        let first = if first.is_empty() { "(요약 없음)".to_string() } else { first };
        let title = t.title.replace(['[', ']'], " ");
        // 별명이 있으면 줄 끝에(L9 — 별명으로 물어도 목차에서 찾게).
        let aliases = if t.aliases.is_empty() { String::new() } else { format!(" · 별명 {}", t.aliases.join(", ")) };
        format!("- [{}](note://{}) — {first} · 기록 {}줄 · {}{aliases}", title.split_whitespace().collect::<Vec<_>>().join(" "), t.id, t.log.len() + t.past_ids.len(), ymd(&t.updated_at))
    };
    // 지난 주제(수명 지난 또는 만료 시점 지남, L8) — 아래 구역으로 따로. 목록 안 흐림 대신 위치로 읽힌다(R7).
    let current: Vec<String> = sorted.iter().filter(|t| !t.past).map(row).collect();
    let past: Vec<String> = sorted.iter().filter(|t| t.past).map(row).collect();
    let mut rows = current;
    if !past.is_empty() {
        if !rows.is_empty() {
            rows.push(String::new());
        }
        rows.push(PAST_TOPICS_HEADING.to_string());
        rows.extend(past);
    }
    out.push_str(&rows.join("\n"));
    if !seed_rows.is_empty() {
        out.push_str(if rows.is_empty() { "\n" } else { "\n\n" });
        out.push_str("씨앗 — 같은 주제가 하나 더 모이면 주제 노트가 됩니다\n");
        out.push_str(&seed_rows.join("\n"));
    }
    out
}

pub(super) fn md_link(title: &str, id: &str) -> String {
    let t = title.replace(['[', ']', '\n', '\r'], " ");
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    format!("[{}](note://{id})", if t.is_empty() { "(제목 없음)" } else { t.as_str() })
}

/// 목차 노트를 다시 쓴다. 본문이 같으면 쓰지 않는다. 반환: 썼는가.
pub fn refresh_index(conn: &mut Connection, ws: &str, automation_id: &str, run_id: &str, wiki_folder: &str, index_note: &str, clock: crate::repo::ai::plan_apply::Clock<'_>) -> AppResult<bool> {
    let topics = load_topics(conn, wiki_folder, Some(index_note))?;
    // 90일 지난 씨앗은 목차에서 빠진다(L8) — 씨앗 자체는 그대로(주제가 되면 그때 쓰인다).
    let cutoff = runs::parse_ts(&clock()).map(|t| t - chrono::Duration::days(SEED_INDEX_DAYS));
    let seeds: Vec<Seed> = load_seeds(conn, automation_id)?.into_iter().filter(|s| match (cutoff, runs::parse_ts(&s.at)) {
        (Some(c), Some(at)) => at >= c,
        _ => true,
    }).collect();
    let actor = Actor::Automation(automation_id.to_string());
    if topics.len() <= INDEX_PAGE_ROWS {
        return write_index_note(conn, ws, &actor, run_id, wiki_folder, index_note, &index_body(&topics, &seeds), clock);
    }
    // 100 줄이 넘으면 제목순으로 쪽을 나눈다(L9): 쪽 노트마다 그 쪽 주제 줄, 상위 목차엔 쪽 링크 + 처음·끝 제목 + 씨앗.
    let mut sorted: Vec<Topic> = topics;
    sorted.sort_by(|a, b| a.key.cmp(&b.key).then(a.id.cmp(&b.id)));
    let chunks: Vec<&[Topic]> = sorted.chunks(INDEX_PAGE_ROWS).collect();
    let mut pages: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT n.id FROM notes n JOIN note_knowledge k ON k.note_id=n.id WHERE n.folder_id=?1 AND n.deleted_at IS NULL AND k.kind_override=?2 ORDER BY n.title, n.id")
            .map_err(dberr)?;
        let rows = stmt.query_map(params![wiki_folder, INDEX_PAGE_KIND], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
        rows
    };
    while pages.len() < chunks.len() {
        let n = pages.len() + 1;
        let r = exec(conn, ws, &actor, run_id, &[], &[wiki_folder.to_string()], vec![json!({ "action_id": format!("idx-page-new-{n}"), "kind": "create_note", "payload": { "folder_id": wiki_folder, "title": format!("위키 목차 {n:02}"), "body_md": "", "section_name": "목차" } })], clock)?;
        let Some(id) = r.first().filter(|x| x.status == AiPlanActionStatus::Applied).and_then(|x| x.note_id.clone()) else { return Ok(false) };
        crate::repo::knowledge::set_kind_override(conn, &id, INDEX_PAGE_KIND, &clock())?;
        pages.push(id);
    }
    let mut changed = false;
    let mut top = format!("위키 목차 — 주제 {}개 · {}쪽\n\n", sorted.len(), chunks.len());
    for (i, chunk) in chunks.iter().enumerate() {
        changed |= write_index_note(conn, ws, &actor, run_id, wiki_folder, &pages[i], &index_body(chunk, &[]), clock)?;
        let (first, last) = (chunk.first().map(|t| t.title.as_str()).unwrap_or(""), chunk.last().map(|t| t.title.as_str()).unwrap_or(""));
        top.push_str(&format!("- {} — {first} … {last}\n", md_link(&format!("위키 목차 {:02}", i + 1), &pages[i])));
    }
    // ponytail: 주제가 줄어 남는 쪽 노트는 그대로 둔다(빈 쪽이 생기면 다음 성장 때 다시 쓴다) — 정리가 필요해지면 휴지통 예외를 정책 표에 더한다.
    let seed_part = index_body(&[], &seeds);
    if let Some(i) = seed_part.find("씨앗") {
        top.push('\n');
        top.push_str(&seed_part[i..]);
    }
    changed |= write_index_note(conn, ws, &actor, run_id, wiki_folder, index_note, top.trim_end(), clock)?;
    Ok(changed)
}

/// 목차(또는 목차 쪽) 노트의 첫 텍스트 섹션을 다시 쓴다 — 같으면 쓰지 않는다. 반환: 썼는가.
fn write_index_note(conn: &mut Connection, ws: &str, actor: &Actor, run_id: &str, wiki_folder: &str, note_id: &str, body: &str, clock: crate::repo::ai::plan_apply::Clock<'_>) -> AppResult<bool> {
    let section: Option<(String, String, String)> = conn
        .query_row("SELECT id, body_md, COALESCE(updated_at, '') FROM sections WHERE note_id=?1 AND kind='text' ORDER BY position LIMIT 1", [note_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()
        .map_err(dberr)?;
    let Some((sid, current, token)) = section else { return Ok(false) };
    if current == body {
        return Ok(false);
    }
    let r = exec(conn, ws, actor, run_id, &[note_id.to_string()], &[wiki_folder.to_string()], vec![json!({ "action_id": format!("idx-{note_id}"), "kind": "update_section", "payload": { "note_id": note_id, "section_id": sid, "body_md": body, "expected_updated_at": token } })], clock)?;
    Ok(r.first().is_some_and(|x| x.status == AiPlanActionStatus::Applied))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// L6 — 위키 노트에 기록 섹션(역할 log)을 단다. 반환 (주제 노트 id, 기록 섹션 id, 정돈 정의 id).
    fn topic_with_log(conn: &mut Connection, ws: &str, body: &str) -> (String, String, String) {
        let tidy = runs::state_of(conn, ws, "tidy").unwrap().unwrap().id;
        let wiki = crate::repo::automation::brain::wiki_folder_of(conn, ws).unwrap();
        let note = crate::repo::notes::create(conn, &wiki, Some("러닝".into()), None).unwrap().note.id;
        let log = crate::repo::sections::create_with_body_and_kind_and_origin(conn, &note, Some(LOG_SECTION.into()), body.into(), None, Some(format!("automation:{tidy}"))).unwrap().id;
        conn.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, ?2, 'log')", params![log, tidy]).unwrap();
        (note, log, tidy)
    }

    #[test]
    fn l6_log_date_keeps_full_dates_and_gives_month_day_the_source_year() {
        assert_eq!(log_date("2025-03-04", "2026-01-01T00:00:00Z"), "2025-03-04");
        assert_eq!(log_date("03-04", "2024-06-01T12:00:00Z"), "2024-03-04");
        assert_eq!(log_date("bogus", "2024-06-01T12:00:00Z"), "2024-06-01");
        assert!(log_line("2026-11-03", None, "t", "x").starts_with("- 2026-11-03 → "));
    }

    /// YYYY 줄 100개 재파싱 → logged_ids 100, 옛 MM-DD 줄도 그대로 파싱된다.
    #[test]
    fn l6_parser_reads_full_and_old_dates() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let mut lines: Vec<String> = (0..100).map(|i| log_line("2026-01-02", Some("q"), "t", &format!("n{i}"))).collect();
        lines.push("- 10-01 → [옛](note://old)".into());
        let (note, _, _) = topic_with_log(&mut conn, &ws, &lines.join("\n"));
        let t = load_topic(&conn, &note).unwrap().unwrap();
        assert_eq!(t.logged_ids().len(), 101);
        assert_eq!(t.log.last().unwrap().date, "10-01");
    }

    /// 기록 45줄 → 40줄 남고 5줄이 "YYYY 지난 기록"으로, 글자 손실 0, logged_ids 그대로, 되돌리기로 원상. 40줄 이하면 아무것도 안 한다.
    #[test]
    fn l6_overflowing_log_lines_move_to_past_sections_without_loss_and_undo_restores() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let mut lines: Vec<String> = (0..3).map(|i| log_line("2024-05-01", None, "t", &format!("a{i}"))).collect();
        lines.extend((0..2).map(|i| log_line("2025-05-01", None, "t", &format!("b{i}"))));
        lines.extend((0..40).map(|i| log_line("2026-05-01", None, "t", &format!("c{i}"))));
        let original = lines.join("\n");
        let (note, log, tidy) = topic_with_log(&mut conn, &ws, &original);
        let run = runs::create_run(&conn, &tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();
        let t = load_topic(&conn, &note).unwrap().unwrap();
        assert_eq!(archive_old_log(&mut conn, &run, &tidy, &t, "2026-11-03T00:00:00Z").unwrap(), 5);
        let body = |c: &Connection, sid: &str| -> String { c.query_row("SELECT body_md FROM sections WHERE id=?1", [sid], |r| r.get(0)).unwrap() };
        assert_eq!(body(&conn, &log).lines().count(), 40);
        let past: Vec<(String, String)> = conn
            .prepare("SELECT name, body_md FROM sections WHERE note_id=?1 AND name LIKE '% 지난 기록' ORDER BY name")
            .unwrap()
            .query_map([&note], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(past.iter().map(|(n, b)| (n.as_str(), b.lines().count())).collect::<Vec<_>>(), vec![("2024 지난 기록", 3), ("2025 지난 기록", 2)]);
        let mut all: Vec<String> = past.iter().flat_map(|(_, b)| b.lines().map(str::to_string)).chain(body(&conn, &log).lines().map(str::to_string)).collect();
        all.sort();
        let mut want: Vec<String> = lines.clone();
        want.sort();
        assert_eq!(all, want, "글자 손실 0");
        let after = load_topic(&conn, &note).unwrap().unwrap();
        assert_eq!((after.log.len(), after.logged_ids().len()), (40, 45));
        assert_eq!(archive_old_log(&mut conn, &run, &tidy, &after, "2026-11-03T00:00:00Z").unwrap(), 0, "40줄이면 그대로");
        crate::repo::automation::journal::undo(&mut conn, &run, None, "2026-11-03T01:00:00Z").unwrap();
        assert_eq!(body(&conn, &log), original, "되돌리기로 원상");
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM sections WHERE note_id=?1 AND name LIKE '% 지난 기록'", [&note], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn l6_recent_titles_cap_keeps_the_most_recently_updated() {
        let mk = |i: usize| Topic { id: format!("t{i}"), title: format!("주제{i}"), key: String::new(), summary_section: None, summary_editable: false, log_section: None, log: vec![], past_ids: vec![], has_roles: true, updated_at: format!("2026-01-01T00:00:{:02}Z", i % 60), past: false, alias_keys: vec![], aliases: vec![], description: None };
        let topics: Vec<Topic> = (0..TOPIC_TITLE_CAP + 5).map(mk).collect();
        let got = recent_titles(&topics);
        assert_eq!(got.len(), TOPIC_TITLE_CAP);
        assert!(got.contains(&"주제59".to_string()));
    }

    /// L3 — 지식 호출의 시스템 프롬프트에 위키 폴더 지침 전문이 붙는다. 덮어쓴 프롬프트(자리표시자 없음)에도.
    #[test]
    fn l3_knowledge_system_carries_the_wiki_folder_rules_in_full() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let wiki = crate::repo::automation::brain::wiki_folder_of(&conn, &ws).unwrap();
        let rules: String = conn.query_row("SELECT rules FROM folders WHERE id=?1", [&wiki], |r| r.get(0)).unwrap();
        let last = rules.trim().lines().last().unwrap().to_string();
        assert_ne!(rules.trim().lines().next().unwrap(), last, "여러 줄 지침");
        let sys = knowledge_system(&conn, &wiki);
        assert!(sys.contains("[위키 폴더 지침]") && sys.contains(&format!("    {last}")), "마지막 줄까지 전문:
{sys}");
        let mut e = std::collections::BTreeMap::new();
        e.insert("ai_internal_instructions".to_string(), json!({ "automation_knowledge": "덮어쓴 지식 지침" }));
        crate::repo::settings::set(&mut conn, &e).unwrap();
        let sys = knowledge_system(&conn, &wiki);
        assert!(sys.starts_with("덮어쓴 지식 지침") && sys.contains(&format!("    {last}")));
        // 음성: 지침이 없으면 블록도 없다.
        conn.execute("UPDATE folders SET rules=NULL WHERE id=?1", [&wiki]).unwrap();
        assert!(!knowledge_system(&conn, &wiki).contains("[위키 폴더 지침]"));
    }

    #[test]
    fn log_lines_have_a_date_an_optional_quote_and_an_id_based_link() {
        assert_eq!(log_line("10-02", Some("폰 안 가져가기"), "메모 [1]", "n02"), "- 10-02 \"폰 안 가져가기\" → [메모 1](note://n02)");
        assert_eq!(log_line("10-02", None, "", "n02"), "- 10-02 → [(제목 없음)](note://n02)");
        assert!(log_line_re().is_match(&log_line("10-02", Some("q"), "t", "abc-1")));
        assert!(log_line_re().is_match(&log_line("10-02", None, "t", "abc-1")));
    }

    /// L9 — 주제 150개 → 목차 쪽 2장 + 상위(쪽 링크만), 쪽 노트는 주제가 아니다, 다시 돌리면 그대로. 별명은 줄 끝에.
    #[test]
    fn l9_index_splits_into_pages_past_100_topics() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let wiki = crate::repo::automation::brain::wiki_folder_of(&conn, &ws).unwrap();
        let index = crate::repo::automation::brain::index_note_of(&conn, &ws).unwrap();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        for i in 0..150 {
            crate::repo::notes::create(&mut conn, &wiki, Some(format!("주제{i:03}")), None).unwrap();
        }
        let first: String = conn.query_row("SELECT id FROM notes WHERE title='주제000'", [], |r| r.get(0)).unwrap();
        add_alias(&conn, &first, "첫 주제", "2026-01-01T00:00:00Z").unwrap();
        let run = runs::create_run(&conn, &tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();
        let clock = || "2026-11-03T00:00:00Z".to_string();
        assert!(refresh_index(&mut conn, &ws, &tidy, &run, &wiki, &index, &clock).unwrap());
        let body_of = |c: &Connection, id: &str| -> String { c.query_row("SELECT body_md FROM sections WHERE note_id=?1 AND kind='text' ORDER BY position LIMIT 1", [id], |r| r.get(0)).unwrap() };
        let top = body_of(&conn, &index);
        assert!(top.starts_with("위키 목차 — 주제 150개 · 2쪽"), "{top}");
        assert_eq!(top.matches("note://").count(), 2, "상위엔 쪽 링크만: {top}");
        let pages: Vec<String> = conn
            .prepare("SELECT note_id FROM note_knowledge WHERE kind_override='index_page' ORDER BY note_id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(pages.len(), 2);
        let rows: usize = pages.iter().map(|p| body_of(&conn, p).lines().filter(|l| l.starts_with("- [")).count()).sum();
        assert_eq!(rows, 150);
        assert!(pages.iter().any(|p| body_of(&conn, p).contains("· 별명 첫 주제")));
        assert_eq!(load_topics(&conn, &wiki, Some(&index)).unwrap().len(), 150, "쪽 노트는 주제가 아니다");
        assert!(!refresh_index(&mut conn, &ws, &tidy, &run, &wiki, &index, &clock).unwrap(), "같으면 쓰지 않는다");
    }

    /// K4 — 모델의 `[^id]` 는 인정된 열쇠만 섬이 되고 나머지는 글자째 버려진다. 정의 줄은 지운다. 사용자 글은 이 함수를 지나지 않는다.
    #[test]
    fn k4_model_footnotes_become_islands_only_for_known_keys() {
        let allowed: HashSet<&str> = ["n1"].into_iter().collect();
        let (out, dropped) = cite_islands("7시간이 좋다[^n1]. 다른 근거[^zzz].\n[^n1]: 모델이 쓴 정의", &allowed);
        assert_eq!(out, "7시간이 좋다<span data-cite=\"n1\"></span>. 다른 근거.");
        assert_eq!(dropped, 1);
        assert_eq!(cite_islands("각주 없음", &allowed), ("각주 없음".to_string(), 0));
    }

    /// L7 — 한 줄 설명은 공백을 펴고 상한까지, 기존 주제 중복 쌍은 모양이 맞는 것만(같은 키 쌍은 버린다).
    #[test]
    fn l7_description_and_duplicate_topics_are_parsed() {
        let raw = r#"{"topic_notes": [{"topic":"a","title":"A","summary":"s","description":"  달리기   기록  ","log_append":[],"related_topics":[],"links":[]}], "duplicates": [], "duplicate_topics": [["러닝","달리기"],["x"],["수면","수면 "]]}"#;
        let outs = parse_knowledge(raw).unwrap();
        assert_eq!(outs[0].description.as_deref(), Some("달리기 기록"));
        assert_eq!(parse_duplicate_topics(raw), vec![("러닝".to_string(), "달리기".to_string())]);
        assert!(parse_duplicate_topics(r#"{"topic_notes": []}"#).is_empty());
    }

    #[test]
    fn knowledge_output_with_unknown_keys_or_missing_arrays_is_rejected() {
        assert!(parse_knowledge(r#"{"topic_notes": [{"topic":"a","title":"A","summary":"s","log_append":[],"related_topics":[],"links":[]}], "duplicates": []}"#).is_some());
        assert!(parse_knowledge(r#"{"topic_notes": [], "evil": 1}"#).is_none());
        assert!(parse_knowledge(r#"{"topic_notes": [{"title":"A"}]}"#).is_none(), "log_append 배열 없음");
        assert!(parse_knowledge("죄송합니다").is_none());
    }

    fn topic(id: &str, title: &str, summary: &str, log: usize) -> Topic {
        Topic {
            id: id.into(),
            title: title.into(),
            key: norm_title(title),
            summary_section: Some(("s".into(), summary.into())),
            summary_editable: true,
            log_section: None,
            past_ids: vec![],
            log: (0..log).map(|i| LogEntry { date: "10-01".into(), quote: None, source_id: format!("n{i}"), retired: false }).collect(),
            has_roles: true,
            updated_at: "2026-10-28T03:00:00Z".into(),
            past: false,
            alias_keys: vec![],
            aliases: vec![],
            description: None,
        }
    }

    /// 목차 결정성 — 입력 순서가 달라도 같은 글이고, 제목순이다.
    #[test]
    fn index_body_is_deterministic_and_sorted_by_title() {
        let (a, b) = (topic("a1", "러닝", "달리기 기록\n둘째 줄", 2), topic("b1", "독서", "", 0));
        let one = index_body(&[a.clone(), b.clone()], &[]);
        assert_eq!(one, index_body(&[b, a], &[]));
        assert!(one.starts_with("위키 목차 — 주제 2개\n\n- [독서](note://b1) — (요약 없음) · 기록 0줄"));
        assert!(one.contains("- [러닝](note://a1) — 달리기 기록 · 기록 2줄"));
        assert_eq!(index_body(&[], &[]), "위키 목차 — 주제 0개\n");
        let seed = Seed { hint_key: "수면".into(), hint_label: "수면 습관".into(), note_id: "n1".into(), title: "낮잠".into(), suspicious: false, at: "2026-10-28T00:00:00Z".into() };
        assert_eq!(index_body(&[], &[seed]), "위키 목차 — 주제 0개\n\n씨앗 — 같은 주제가 하나 더 모이면 주제 노트가 됩니다\n- 수면 습관 — [낮잠](note://n1)");
    }
}
