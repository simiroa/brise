// repo/knowledge.rs — 지식 봉투의 관문(PLAN-2026-11-02-knowledge-envelope K1). 봉투(`note_knowledge`)·확인(`note_verifications`)·
// 출처(`note_citations`) 읽기·쓰기는 전부 여기를 지난다(specs/db/schemas/knowledge.sql).
//
// 생성 기록(`generated_by/at`)은 따로 쓰는 경로가 없다 — 섹션 본문이 쓰이는 자리(repo/sections.rs·plan_apply 의 새 노트)가
// `note_written` 을 같은 트랜잭션에서 부른다. 노트 단위 요약일 뿐 섹션 `ai_origin`(편집 보호)은 그대로다.
// 신뢰 등급은 AI·에이전트·프로세스가 만든 노트에만 매긴다 — 사람이 쓴 노트는 확인 없이 사람 작성 기준(R7).
use crate::error::{db as dberr, AppError, AppResult};
use crate::util::{new_id, now_iso};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

pub const HUMAN: &str = "human:local";
/// 모델 설정이 비었을 때(와 백필)의 AI 생성자.
pub const AI_UNKNOWN: &str = "brise/unknown";
pub const COLLECT: &str = "process:collect";
pub const REPORT: &str = "process:report";

/// 이 쓰기의 행위자.
#[derive(Debug, Clone, Copy)]
pub enum Writer<'a> {
    /// 사람 편집 — AI 섹션이 하나도 안 남았을 때만 `human:local` 이 된다.
    Human,
    /// 앱 AI — `brise/<모델 id>`.
    Ai,
    /// `process:<이름>` 등 코드가 쓴 것.
    Process(&'a str),
}

/// 앱 AI 의 생성자 이름 — 설정의 모델(`ai_model`, 워커·챗·AI 메뉴가 호출에 쓰는 같은 값, `ai::read_ai_creds`). 비면 `brise/unknown`.
/// ponytail: 호출 순간의 실제 응답 모델(폴백 모델 포함)이 아니라 쓰는 순간의 설정값이다 — 폴백으로 답한 글은 기본 모델로 찍힌다.
///   응답 모델까지 맞추려면 호출 결과(call_log 의 answered_model)를 쓰기 경로까지 넘겨야 한다.
fn ai_writer(conn: &Connection) -> String {
    crate::repo::ai::read_ai_creds(conn).model.map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).map(|m| format!("brise/{m}")).unwrap_or_else(|| AI_UNKNOWN.to_string())
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteKnowledge {
    pub note_id: String,
    /// decision · topic · record · material · note (사람이 지정했으면 그 값).
    pub kind: String,
    pub description: Option<String>,
    /// draft · current · past.
    pub lifecycle: String,
    pub superseded_by: Option<String>,
    pub superseded_by_title: Option<String>,
    pub stale_after: Option<String>,
    pub generated_by: String,
    pub generated_at: Option<String>,
    /// authored(사람 작성 — 등급 대상 아님) · unverified · machine · reviewed.
    pub trust: String,
    pub verified_at: Option<String>,
    /// 마지막 확인 뒤 확인 대상이 바뀌었는가.
    pub changed_since_verify: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteCitation {
    pub id: String,
    pub key: String,
    pub resource: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub last_modified: Option<String>,
    pub created_at: String,
}

fn has_ai_section(conn: &Connection, note_id: &str) -> AppResult<bool> {
    Ok(conn
        .query_row("SELECT 1 FROM sections WHERE note_id=?1 AND ai_origin IS NOT NULL LIMIT 1", [note_id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some())
}

/// 행이 없을 때의 생성자 — 백필과 같은 규칙.
fn default_generated_by(conn: &Connection, note_id: &str) -> AppResult<&'static str> {
    Ok(if has_ai_section(conn, note_id)? { AI_UNKNOWN } else { HUMAN })
}

/// 본문이 쓰였다 — 노트 단위 생성자를 다시 계산한다.
/// 규칙: AI·프로세스 쓰기 → 그 행위자 · 사람 편집 → AI 섹션이 하나도 안 남았으면 `human:local`, 남았으면 이전 값 유지.
pub(crate) fn note_written(conn: &Connection, note_id: &str, writer: Writer<'_>, now: &str) -> AppResult<()> {
    let current: Option<Option<String>> = conn
        .query_row("SELECT generated_by FROM note_knowledge WHERE note_id=?1", [note_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?;
    let next: String = match writer {
        Writer::Ai => ai_writer(conn),
        Writer::Process(p) => p.to_string(),
        Writer::Human if !has_ai_section(conn, note_id)? => HUMAN.to_string(),
        Writer::Human => match current.clone().flatten() {
            Some(prev) => prev,
            None => AI_UNKNOWN.to_string(),
        },
    };
    if current.clone().flatten().as_deref() != Some(next.as_str()) {
        conn.execute(
            "INSERT INTO note_knowledge(note_id, generated_by, generated_at, updated_at) VALUES (?1, ?2, ?3, ?3)
             ON CONFLICT(note_id) DO UPDATE SET generated_by=excluded.generated_by, generated_at=excluded.generated_at, updated_at=excluded.updated_at",
            params![note_id, next, now],
        )
        .map_err(dberr)?;
    }
    if matches!(writer, Writer::Ai) {
        extend_stale_after(conn, note_id, now)?;
    }
    Ok(())
}

/// 만료 기본값(L8) — 마지막 갱신 + 이만큼. 위키 주제에만(요약·기록 역할이 있는 노트).
pub const STALE_AFTER_DAYS: i64 = 180;

fn parse_ts(s: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&chrono::Utc))
}

/// AI 가 위키 주제를 갱신했다 — 만료 시점을 `갱신 + 180일` 로 미룬다. 이미 더 늦으면(사용자가 길게 잡았으면) 그대로.
/// ponytail: 사용자가 기본보다 **짧게** 잡은 만료는 다음 갱신이 다시 늘린다 — "사용자 지정" 표시 칸이 생기면 그때 구분한다.
fn extend_stale_after(conn: &Connection, note_id: &str, now: &str) -> AppResult<()> {
    let topic = conn
        .query_row(&format!("SELECT 1 FROM sections s JOIN automation_section_roles r ON r.section_id=s.id WHERE s.note_id=?1 AND r.role IN ({}) LIMIT 1", crate::automation::slot::WIKI_ROLES_SQL), [note_id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some();
    let Some(now_t) = parse_ts(now) else { return Ok(()) };
    if !topic {
        return Ok(());
    }
    let target = now_t + chrono::Duration::days(STALE_AFTER_DAYS);
    let cur: Option<String> = conn.query_row("SELECT stale_after FROM note_knowledge WHERE note_id=?1", [note_id], |r| r.get(0)).optional().map_err(dberr)?.flatten();
    if cur.as_deref().and_then(parse_ts).is_some_and(|c| c >= target) {
        return Ok(());
    }
    let v = target.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    conn.execute(
        "INSERT INTO note_knowledge(note_id, stale_after, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(note_id) DO UPDATE SET stale_after=excluded.stale_after, updated_at=excluded.updated_at",
        params![note_id, v, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 종류를 코드가 지정한다(R8 kind_override) — 지금은 위키 목차 쪽 노트 표시(L9 `index_page`)만.
pub(crate) fn set_kind_override(conn: &Connection, note_id: &str, kind: &str, now: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO note_knowledge(note_id, kind_override, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(note_id) DO UPDATE SET kind_override=excluded.kind_override, updated_at=excluded.updated_at",
        params![note_id, kind, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 한 줄 설명(L7) — 없으면 None.
pub fn description_of(conn: &Connection, note_id: &str) -> AppResult<Option<String>> {
    Ok(conn.query_row("SELECT description FROM note_knowledge WHERE note_id=?1", [note_id], |r| r.get(0)).optional().map_err(dberr)?.flatten())
}

/// 한 줄 설명 쓰기(L7) — 지식 호출이 요약과 함께 갱신한다(AI 가 가꾸는 주제만, 호출자가 판정). 같으면 쓰지 않는다.
pub(crate) fn set_description(conn: &Connection, note_id: &str, description: &str, now: &str) -> AppResult<()> {
    let d = description.trim();
    if d.is_empty() || description_of(conn, note_id)?.as_deref() == Some(d) {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO note_knowledge(note_id, description, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(note_id) DO UPDATE SET description=excluded.description, updated_at=excluded.updated_at",
        params![note_id, d, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 지난 노트인가(L8) — 수명이 지난이거나 만료 시점이 지났다. 목차 "지난 주제"·트리 흐림·근거 순위가 이 한 판정을 쓴다.
pub fn is_past(conn: &Connection, note_id: &str) -> AppResult<bool> {
    let row: Option<(Option<String>, Option<String>)> =
        conn.query_row("SELECT lifecycle, stale_after FROM note_knowledge WHERE note_id=?1", [note_id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)?;
    let Some((lifecycle, stale)) = row else { return Ok(false) };
    Ok(lifecycle.as_deref() == Some("past") || stale.as_deref().and_then(parse_ts).is_some_and(|s| chrono::Utc::now() >= s))
}

/// 확인 대상의 해시 — 위키 주제(요약 역할 섹션이 있는 노트)는 요약만(매일 붙는 기록 줄은 확인을 무효로 만들지 않는다, R7),
/// 그 밖 노트는 모든 섹션 본문.
pub fn content_hash(conn: &Connection, note_id: &str) -> AppResult<String> {
    use sha2::{Digest, Sha256};
    let summary: Option<String> = conn
        .query_row(
            "SELECT s.body_md FROM sections s JOIN automation_section_roles r ON r.section_id=s.id WHERE s.note_id=?1 AND r.role='summary' ORDER BY s.position LIMIT 1",
            [note_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(dberr)?;
    let text = match summary {
        Some(s) => s,
        None => {
            let mut stmt = conn.prepare("SELECT body_md FROM sections WHERE note_id=?1 ORDER BY position, id").map_err(dberr)?;
            let bodies = stmt.query_map([note_id], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
            bodies.join("\n\u{1e}\n")
        }
    };
    Ok(hex::encode(Sha256::digest(text.as_bytes())))
}

fn require_live_note(conn: &Connection, note_id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT f.workspace_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1 AND n.deleted_at IS NULL",
        [note_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)?
    .ok_or_else(|| AppError::NotFound(format!("note not found: {note_id}")))
}

/// 봉투 하나 — 행이 없으면 기본값으로 채운다.
pub fn get(conn: &Connection, note_id: &str) -> AppResult<NoteKnowledge> {
    require_live_note(conn, note_id)?;
    type Row = (Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>);
    let row: Option<Row> = conn
        .query_row(
            "SELECT kind_override, description, lifecycle, superseded_by, stale_after, generated_by, generated_at FROM note_knowledge WHERE note_id=?1",
            [note_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()
        .map_err(dberr)?;
    let (kind_override, description, lifecycle, superseded_by, stale_after, generated_by, generated_at) = row.unwrap_or_default();
    let generated_by = match generated_by {
        Some(g) => g,
        None => default_generated_by(conn, note_id)?.to_string(),
    };
    let kind = match kind_override {
        Some(k) => k,
        None => computed_kind(conn, note_id)?,
    };
    let superseded_by_title: Option<String> = match &superseded_by {
        Some(id) => conn.query_row("SELECT title FROM notes WHERE id=?1 AND deleted_at IS NULL", [id], |r| r.get(0)).optional().map_err(dberr)?,
        None => None,
    };
    let (trust, verified_at, changed) = trust_of(conn, note_id, &generated_by)?;
    Ok(NoteKnowledge {
        note_id: note_id.to_string(),
        kind,
        description,
        lifecycle: lifecycle.unwrap_or_else(|| "current".to_string()),
        superseded_by: superseded_by_title.as_ref().and(superseded_by),
        superseded_by_title,
        stale_after,
        generated_by,
        generated_at,
        trust: trust.to_string(),
        verified_at,
        changed_since_verify: changed,
    })
}

/// 종류(읽을 때 계산) — 결정 표시 → 결정, 폴더 역할 → 주제/기록/자료, 그 밖 → 노트.
/// ponytail: 섹션 구성 → 종류 이름 표(계획 §5 열린 것)는 아직 없다 — 그 밖은 전부 `note`.
fn computed_kind(conn: &Connection, note_id: &str) -> AppResult<String> {
    let decision = conn
        .query_row("SELECT 1 FROM sections WHERE note_id=?1 AND ai_origin='chat_decision' LIMIT 1", [note_id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some();
    if decision {
        return Ok("decision".into());
    }
    let role: Option<String> = conn
        .query_row("SELECT f.auto_role FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", [note_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .flatten();
    Ok(match role.as_deref() {
        Some("wiki") => "topic",
        Some("record") => "record",
        Some("material") => "material",
        _ => "note",
    }
    .into())
}

/// 이 노트북의 현재 결정 노트(종류 = 결정 · 수명이 지난 아님 · 휴지통 아님) — (id, 제목), 최근 것 먼저.
/// 종류 판정은 `computed_kind` 와 같은 규칙(사람이 종류를 직접 지정했으면 그 값)이다. 노트북 맥락의 "확정된 결정"(L4)이 쓴다.
pub fn current_decisions(conn: &Connection, workspace_id: &str) -> AppResult<Vec<(String, String)>> {
    current_decisions_in(conn, workspace_id, None)
}

/// [`current_decisions`] 를 폴더 id 집합(`Some`)으로 좁힌 것 — 이어서 보기(브리핑 W3)가 고른 폴더와 하위 폴더만 본다. `None` = 노트북 전체.
pub fn current_decisions_in(conn: &Connection, workspace_id: &str, scope: Option<&[String]>) -> AppResult<Vec<(String, String)>> {
    let scope_json = scope.map(|s| serde_json::to_string(s).unwrap_or_else(|_| "[]".into()));
    let mut stmt = conn
        .prepare(
            "SELECT n.id, n.title FROM notes n JOIN folders f ON f.id=n.folder_id LEFT JOIN note_knowledge k ON k.note_id=n.id
             WHERE f.workspace_id=?1 AND n.deleted_at IS NULL AND COALESCE(k.lifecycle, 'current') <> 'past'
               AND (?2 IS NULL OR n.folder_id IN (SELECT value FROM json_each(?2)))
               AND (k.kind_override='decision' OR (k.kind_override IS NULL AND EXISTS (SELECT 1 FROM sections s WHERE s.note_id=n.id AND s.ai_origin='chat_decision')))
             ORDER BY n.updated_at DESC, n.id",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map(params![workspace_id, scope_json], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// (등급, 마지막 확인 시각, 확인 뒤 바뀜). 사람 작성 노트는 `authored` — 확인 기록이 있어도 등급을 매기지 않는다.
fn trust_of(conn: &Connection, note_id: &str, generated_by: &str) -> AppResult<(&'static str, Option<String>, bool)> {
    if generated_by.starts_with("human:") {
        return Ok(("authored", None, false));
    }
    let mut stmt = conn.prepare("SELECT verified_by, at, content_hash FROM note_verifications WHERE note_id=?1 ORDER BY at DESC, id DESC").map_err(dberr)?;
    let rows = stmt
        .query_map([note_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let human = rows.iter().find(|(by, _, _)| by.starts_with("human:"));
    let best = human.or_else(|| rows.iter().find(|(by, _, _)| by.starts_with("process:") || by.starts_with("brise/")));
    let Some((by, at, hash)) = best else { return Ok(("unverified", None, false)) };
    let grade = if by.starts_with("human:") { "reviewed" } else { "machine" };
    Ok((grade, Some(at.clone()), *hash != content_hash(conn, note_id)?))
}

/// 외부에서 온 글인가 — 자동 판정(입력 칸 없음). 노트 맥락 패널·보고서가 같은 값을 읽는 **한 함수**.
/// 우선순위: 에이전트(`generated_by` agent: — 바깥 에이전트 메모는 taint=collected 도 달고 있어 먼저 가른다) → 수집(`collected_at`·taint=collected) → 가져오기(태그·날짜·지역·상태의 출처가 import) → 파생(taint=derived).
/// ponytail: 가져오기는 전용 표식이 없어 `*_set_by='import'` 로 추정한다(번들 가져오기가 태그를 항상 import 로 넣는다) — 태그·날짜·지역·상태가 전혀 없는 가져온 노트는 못 잡는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExternalKind {
    Collected,
    Agent,
    Imported,
    Derived,
}

pub fn external_origin(conn: &Connection, note_id: &str) -> AppResult<Option<ExternalKind>> {
    let (collected, taint, imported): (bool, Option<String>, bool) = conn
        .query_row(
            "SELECT n.collected_at IS NOT NULL, n.taint,
                    n.date_set_by='import' OR n.region_set_by='import' OR n.status_set_by='import'
                    OR EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id=n.id AND t.set_by='import')
             FROM notes n WHERE n.id=?1",
            [note_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(dberr)?;
    let by: Option<String> = conn.query_row("SELECT generated_by FROM note_knowledge WHERE note_id=?1", [note_id], |r| r.get(0)).optional().map_err(dberr)?.flatten();
    if by.is_some_and(|b| b.starts_with("agent:")) {
        return Ok(Some(ExternalKind::Agent));
    }
    if collected || taint.as_deref() == Some("collected") {
        return Ok(Some(ExternalKind::Collected));
    }
    if imported {
        return Ok(Some(ExternalKind::Imported));
    }
    Ok((taint.as_deref() == Some("derived")).then_some(ExternalKind::Derived))
}

/// 위키 주제(요약 역할 섹션이 있는 이 노트북 노트)의 신뢰 — (미확인 수, 사람 검토 뒤 바뀐 주제들(id, 제목)).
/// 보고서 "미확인 주제 N"·"확인 뒤 바뀜"(장기 유지 L2 ⓔ). 사람이 쓴 주제는 등급 대상이 아니라 빠진다.
pub fn topic_trust(conn: &Connection, workspace_id: &str) -> AppResult<(usize, Vec<(String, String)>)> {
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT n.id, n.title FROM automation_section_roles r JOIN sections s ON s.id=r.section_id JOIN notes n ON n.id=s.note_id
             JOIN folders f ON f.id=n.folder_id WHERE r.role='summary' AND n.deleted_at IS NULL AND f.workspace_id=?1 ORDER BY n.title, n.id",
        )
        .map_err(dberr)?;
    let topics = stmt.query_map([workspace_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    let (mut unverified, mut changed) = (0, vec![]);
    for (id, title) in topics {
        let k = get(conn, &id)?;
        match k.trust.as_str() {
            "unverified" | "machine" => unverified += 1,
            "reviewed" if k.changed_since_verify => changed.push((id, title)),
            _ => {}
        }
    }
    Ok((unverified, changed))
}

/// 사람 검토됨 찍기(`verified=true`) / 지우기. 승인 등급(장기 유지 §1 "주제 확인") — 사람 행동(UI)만 부른다.
pub fn set_human_verified(conn: &Connection, note_id: &str, verified: bool) -> AppResult<NoteKnowledge> {
    require_live_note(conn, note_id)?;
    let now = now_iso();
    let mut stmt = conn.prepare("SELECT id FROM note_verifications WHERE note_id=?1 AND verified_by LIKE 'human:%'").map_err(dberr)?;
    let old: Vec<String> = stmt.query_map([note_id], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    for id in &old {
        conn.execute("DELETE FROM note_verifications WHERE id=?1", [id]).map_err(dberr)?;
        crate::repo::tombstone::record_tombstone(conn, "note_verifications", id)?;
    }
    if verified {
        conn.execute(
            "INSERT INTO note_verifications(id, note_id, verified_by, at, content_hash, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?4)",
            params![new_id(), note_id, HUMAN, now, content_hash(conn, note_id)?],
        )
        .map_err(dberr)?;
    }
    get(conn, note_id)
}

/// 수명 바꾸기 — `lifecycle` None = current. `superseded_by` 는 "지난"일 때만, 같은 노트북의 다른 살아 있는 노트.
pub fn set_lifecycle(conn: &Connection, note_id: &str, lifecycle: Option<&str>, superseded_by: Option<&str>) -> AppResult<NoteKnowledge> {
    let ws = require_live_note(conn, note_id)?;
    let lifecycle = lifecycle.filter(|l| *l != "current");
    if let Some(l) = lifecycle {
        if !matches!(l, "draft" | "past") {
            return Err(AppError::Validation(format!("invalid lifecycle: {l} (draft|current|past)")));
        }
    }
    let superseded_by = superseded_by.map(str::trim).filter(|s| !s.is_empty());
    if let Some(to) = superseded_by {
        if lifecycle != Some("past") {
            return Err(AppError::Validation("superseded_by requires lifecycle 'past'".into()));
        }
        if to == note_id {
            return Err(AppError::Validation("a note cannot supersede itself".into()));
        }
        if require_live_note(conn, to)? != ws {
            return Err(AppError::Validation("superseded_by must be a note in the same notebook".into()));
        }
    }
    let now = now_iso();
    let gen = default_generated_by(conn, note_id)?;
    conn.execute(
        "INSERT INTO note_knowledge(note_id, lifecycle, superseded_by, generated_by, generated_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(note_id) DO UPDATE SET lifecycle=excluded.lifecycle, superseded_by=excluded.superseded_by, updated_at=excluded.updated_at",
        params![note_id, lifecycle, superseded_by, gen, now],
    )
    .map_err(dberr)?;
    get(conn, note_id)
}

/// 만료 시점 바꾸기(L8, 승인 등급 — 사람만). RFC 3339 시각. 비우기는 지원하지 않는다(다음 AI 갱신이 기본값을 다시 넣는다).
pub fn set_stale_after(conn: &Connection, note_id: &str, stale_after: &str) -> AppResult<NoteKnowledge> {
    require_live_note(conn, note_id)?;
    let t = parse_ts(stale_after).ok_or_else(|| AppError::Validation(format!("stale_after must be an RFC 3339 timestamp: {stale_after}")))?;
    let now = now_iso();
    conn.execute(
        "INSERT INTO note_knowledge(note_id, stale_after, generated_by, generated_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT(note_id) DO UPDATE SET stale_after=excluded.stale_after, updated_at=excluded.updated_at",
        params![note_id, t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true), default_generated_by(conn, note_id)?, now],
    )
    .map_err(dberr)?;
    get(conn, note_id)
}

pub fn citations(conn: &Connection, note_id: &str) -> AppResult<Vec<NoteCitation>> {
    require_live_note(conn, note_id)?;
    let mut stmt = conn
        .prepare("SELECT id, key, resource, title, author, last_modified, created_at FROM note_citations WHERE note_id=?1 ORDER BY created_at, key")
        .map_err(dberr)?;
    let rows = stmt
        .query_map([note_id], |r| {
            Ok(NoteCitation { id: r.get(0)?, key: r.get(1)?, resource: r.get(2)?, title: r.get(3)?, author: r.get(4)?, last_modified: r.get(5)?, created_at: r.get(6)? })
        })
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(rows)
}

/// `note://` 출처 하나 = 출처 행 + 내부 링크 첨부(백링크·관계도가 보는 것). 둘 다 이미 있으면 아무것도 안 한다.
/// 반대 방향(첨부 삭제 → 출처 삭제)은 `attachments::remove` 가 `uncite_note` 로.
pub(crate) fn cite_note(conn: &Connection, note_id: &str, to_note_id: &str) -> AppResult<()> {
    let title: String = conn.query_row("SELECT title FROM notes WHERE id=?1", [to_note_id], |r| r.get(0)).map_err(dberr)?;
    let name = if title.trim().is_empty() { crate::util::UNTITLED_NOTE } else { title.trim() };
    let linked = conn
        .query_row("SELECT 1 FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", params![note_id, to_note_id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some();
    if !linked {
        crate::repo::attachments::add_internal(conn, note_id, to_note_id, name)?;
    }
    let now = now_iso();
    conn.execute(
        "INSERT OR IGNORE INTO note_citations(id, note_id, key, resource, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![new_id(), note_id, to_note_id, format!("note://{to_note_id}"), name, now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 내부 링크 첨부가 지워졌다 — 같은 대상의 `note://` 출처도 뺀다(백링크 수와 출처 수가 같이 움직인다).
pub(crate) fn uncite_note(conn: &Connection, note_id: &str, to_note_id: &str) -> AppResult<()> {
    let ids: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM note_citations WHERE note_id=?1 AND resource=?2").map_err(dberr)?;
        let rows = stmt.query_map(params![note_id, format!("note://{to_note_id}")], |r| r.get(0)).map_err(dberr)?.collect::<Result<Vec<String>, _>>().map_err(dberr)?;
        rows
    };
    for id in ids {
        conn.execute("DELETE FROM note_citations WHERE id=?1", [&id]).map_err(dberr)?;
        crate::repo::tombstone::record_tombstone(conn, "note_citations", &id)?;
    }
    Ok(())
}

/// 바깥 URL 출처(수집) — 같은 자원이 이미 있으면 그대로. 열쇠 = 자원 해시 앞 12자(백필 행은 'collected').
pub(crate) fn cite_url(conn: &Connection, note_id: &str, url: &str, title: Option<&str>, last_modified: Option<&str>) -> AppResult<()> {
    use sha2::{Digest, Sha256};
    let exists = conn
        .query_row("SELECT 1 FROM note_citations WHERE note_id=?1 AND resource=?2", params![note_id, url], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some();
    if exists {
        return Ok(());
    }
    let key: String = hex::encode(Sha256::digest(url.as_bytes())).chars().take(12).collect();
    let now = now_iso();
    conn.execute(
        "INSERT OR IGNORE INTO note_citations(id, note_id, key, resource, title, last_modified, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![new_id(), note_id, key, url, title, last_modified, now],
    )
    .map_err(dberr)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO workspaces(id, name, created_at) VALUES ('w','W','2026-01-01T00:00:00Z');
             INSERT INTO folders(id, workspace_id, name, created_at) VALUES ('f','w','F','2026-01-01T00:00:00Z');
             INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('a','f','A',2026,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
               ('b','f','B',2026,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
             INSERT INTO sections(id, note_id, name, body_md, position, updated_at) VALUES ('sa','a','S','hello',0,'2026-01-01T00:00:00Z');",
        )
        .unwrap();
        conn
    }

    #[test]
    fn missing_row_defaults_to_human_and_ai_write_then_human_cleanup_flips_back() {
        let conn = setup();
        assert_eq!(get(&conn, "a").unwrap().generated_by, HUMAN);
        assert_eq!(get(&conn, "a").unwrap().trust, "authored");
        conn.execute("UPDATE sections SET ai_origin='prompt' WHERE id='sa'", []).unwrap();
        note_written(&conn, "a", Writer::Ai, "t1").unwrap();
        let k = get(&conn, "a").unwrap();
        assert_eq!((k.generated_by.as_str(), k.generated_at.as_deref(), k.trust.as_str()), (AI_UNKNOWN, Some("t1"), "unverified"));
        // 사람이 고쳤지만 AI 섹션이 남았다 → 그대로.
        note_written(&conn, "a", Writer::Human, "t2").unwrap();
        assert_eq!(get(&conn, "a").unwrap().generated_at.as_deref(), Some("t1"));
        // AI 섹션이 사람 글이 됐다 → 사람 작성.
        conn.execute("UPDATE sections SET ai_origin=NULL WHERE id='sa'", []).unwrap();
        note_written(&conn, "a", Writer::Human, "t3").unwrap();
        assert_eq!(get(&conn, "a").unwrap().generated_by, HUMAN);
    }

    /// AI 생성자 = 설정의 모델 id(워커·챗이 호출에 쓰는 값). 비면 brise/unknown.
    #[test]
    fn ai_writer_records_the_configured_model_id() {
        let conn = setup();
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('ai_model', '\"gpt-test\"')", []).unwrap();
        note_written(&conn, "a", Writer::Ai, "t1").unwrap();
        assert_eq!(get(&conn, "a").unwrap().generated_by, "brise/gpt-test");
        note_written(&conn, "a", Writer::Process(REPORT), "t2").unwrap();
        assert_eq!(get(&conn, "a").unwrap().generated_by, REPORT);
    }

    #[test]
    fn human_review_then_body_change_marks_changed_since_verify() {
        let conn = setup();
        note_written(&conn, "a", Writer::Ai, "t1").unwrap();
        let k = set_human_verified(&conn, "a", true).unwrap();
        assert_eq!((k.trust.as_str(), k.changed_since_verify), ("reviewed", false));
        conn.execute("UPDATE sections SET body_md='changed' WHERE id='sa'", []).unwrap();
        let k = get(&conn, "a").unwrap();
        assert_eq!((k.trust.as_str(), k.changed_since_verify), ("reviewed", true), "확인은 유지, 확인 뒤 바뀜");
        assert_eq!(set_human_verified(&conn, "a", false).unwrap().trust, "unverified");
    }

    /// 위키 주제는 요약만 확인 대상 — 기록 줄이 붙어도 확인이 무효가 되지 않는다.
    #[test]
    fn wiki_topic_log_append_keeps_the_review() {
        let conn = setup();
        conn.execute_batch(
            "INSERT INTO automations(id, workspace_id, kind, name, def_hash, created_at, updated_at) VALUES ('t','w','tidy','tidy','h','x','x');
             INSERT INTO sections(id, note_id, name, body_md, position, updated_at, ai_origin) VALUES ('sum','b','요약','요약 본문',0,'x','automation:t'),('log','b','기록','- 01-01 → x',1,'x','automation:t');
             INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES ('sum','t','summary'),('log','t','log');",
        )
        .unwrap();
        note_written(&conn, "b", Writer::Ai, "t1").unwrap();
        set_human_verified(&conn, "b", true).unwrap();
        conn.execute("UPDATE sections SET body_md=body_md || char(10) || '- 01-02 → y' WHERE id='log'", []).unwrap();
        assert!(!get(&conn, "b").unwrap().changed_since_verify);
        conn.execute("UPDATE sections SET body_md='새 요약' WHERE id='sum'", []).unwrap();
        assert!(get(&conn, "b").unwrap().changed_since_verify);
    }

    #[test]
    fn lifecycle_past_with_superseding_note_and_its_validation() {
        let conn = setup();
        let k = set_lifecycle(&conn, "a", Some("past"), Some("b")).unwrap();
        assert_eq!((k.lifecycle.as_str(), k.superseded_by.as_deref(), k.superseded_by_title.as_deref()), ("past", Some("b"), Some("B")));
        // 트리 행의 지난 표시(note_summary_row 의 SQL 식)도 같은 판정(L8).
        assert!(crate::repo::notes::note_summary(&conn, "a").unwrap().past && is_past(&conn, "a").unwrap());
        assert!(!crate::repo::notes::note_summary(&conn, "b").unwrap().past);
        assert!(set_lifecycle(&conn, "a", Some("draft"), Some("b")).is_err(), "대체는 지난일 때만");
        assert!(set_lifecycle(&conn, "a", Some("past"), Some("a")).is_err());
        assert!(set_lifecycle(&conn, "a", Some("bogus"), None).is_err());
        let k = set_lifecycle(&conn, "a", None, None).unwrap();
        assert_eq!((k.lifecycle.as_str(), k.superseded_by), ("current", None));
        // 대체한 노트가 휴지통에 가면 링크 줄을 그리지 않는다.
        set_lifecycle(&conn, "a", Some("past"), Some("b")).unwrap();
        conn.execute("UPDATE notes SET deleted_at='x' WHERE id='b'", []).unwrap();
        assert_eq!(get(&conn, "a").unwrap().superseded_by, None);
    }

    #[test]
    fn note_citation_and_internal_link_move_together() {
        let conn = setup();
        cite_note(&conn, "a", "b").unwrap();
        cite_note(&conn, "a", "b").unwrap();
        let links = |c: &Connection| c.query_row("SELECT COUNT(*) FROM attachments WHERE note_id='a' AND kind='internal'", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((links(&conn), citations(&conn, "a").unwrap().len()), (1, 1));
        assert_eq!(citations(&conn, "a").unwrap()[0].resource, "note://b");
        uncite_note(&conn, "a", "b").unwrap();
        assert_eq!(citations(&conn, "a").unwrap().len(), 0);
    }

    /// V107 백필은 멱등 — 두 번 돌려도 같은 결과(생성자 계산·위키 주제 note:// 출처·수집 URL 출처).
    #[test]
    fn backfill_is_idempotent() {
        let conn = setup();
        conn.execute_batch(
            "INSERT INTO automations(id, workspace_id, kind, name, def_hash, created_at, updated_at) VALUES ('t','w','tidy','tidy','h','x','x');
             INSERT INTO notes(id, folder_id, title, year, created_at, updated_at, collected_at) VALUES ('c','f','C',2026,'x','x','x');
             INSERT INTO sections(id, note_id, name, body_md, position, updated_at) VALUES ('sc','c','S','본문

---
[출처](https://e.com/a)',0,'x');
             INSERT INTO sections(id, note_id, name, body_md, position, updated_at, ai_origin) VALUES ('lb','b','기록','- 01-01 → [A](note://a)',0,'x','automation:t');
             INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES ('lb','t','log');
             INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES ('at','b','A','internal','a',0,'x');
             DELETE FROM note_knowledge;",
        )
        .unwrap();
        let backfill = &crate::db::migrations::V107_SQL[crate::db::migrations::V107_SQL.find("-- 백필").unwrap()..];
        let snap = |c: &Connection| -> Vec<String> {
            let mut st = c.prepare("SELECT note_id || '|' || generated_by FROM note_knowledge UNION ALL SELECT note_id || '|' || key || '|' || resource FROM note_citations ORDER BY 1").unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        conn.execute_batch(backfill).unwrap();
        let once = snap(&conn);
        conn.execute_batch(backfill).unwrap();
        assert_eq!(snap(&conn), once);
        assert!(once.contains(&"b|brise/unknown".to_string()) && once.contains(&"a|human:local".to_string()), "{once:?}");
        assert!(once.contains(&"b|a|note://a".to_string()) && once.contains(&"c|collected|https://e.com/a".to_string()), "{once:?}");
    }

    #[test]
    fn url_citation_is_idempotent_per_resource() {
        let conn = setup();
        cite_url(&conn, "a", "https://e.com/x", Some("X"), None).unwrap();
        cite_url(&conn, "a", "https://e.com/x", Some("X"), None).unwrap();
        let c = citations(&conn, "a").unwrap();
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].key.len(), 12);
    }
}
