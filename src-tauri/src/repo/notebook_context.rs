// repo/notebook_context.rs — 노트북 맥락(PLAN-2026-11-02-brain-longevity L4, GRILL R1b·R9)의 관문. 읽기·쓰기는 전부 여기를 지난다
// (specs/db/schemas/notebook_context.sql). 사람만 쓴다 — 편집면(노트북 맥락 모달)의 `set` 과 챗 "맥락에 추가"의 `append` 두 길뿐.
// "확정된 결정"은 입력 칸이 아니라 결정 노트 모아 보기(지식 봉투 kind=decision · 수명이 지난 아님, knowledge::current_decisions).
use crate::error::{db as dberr, AppError, AppResult};
use crate::util::now_iso;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

/// 입력 섹션 — (저장 키, 프롬프트 제목).
pub const SECTIONS: [(&str, &str); 3] = [("me", "나와 내 일"), ("standards", "결과물 기준"), ("ongoing", "진행 중")];
/// 섹션 하나의 글자 상한(쓰기 거부). 폴더 지침(`normalize_folder_rules`)과 같은 크기.
pub const SECTION_MAX_CHARS: usize = 4096;
/// 프롬프트에 넣는 맥락 총량 상한 — 넘치면 자르고 진단(함정 11).
pub const PROMPT_CAP_CHARS: usize = 2000;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ContextSection {
    pub section: String,
    pub body: String,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NamedRef {
    pub id: String,
    pub name: String,
}

/// "AI 가 기억하는 것" 한 화면(R9)의 재료 — 편집 칸 셋 + 읽기 전용 모아 보기 셋.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NotebookContext {
    pub workspace_id: String,
    pub sections: Vec<ContextSection>,
    /// 현재 결정 노트(결정 · 수명이 지난 아님) — 누르면 그 노트.
    pub decisions: Vec<NamedRef>,
    /// 지침이 있는 폴더 — 누르면 폴더 설정.
    pub rule_folders: Vec<NamedRef>,
    /// 세컨드 브레인 위키 목차 노트(켜져 있을 때만).
    pub wiki_index_note_id: Option<String>,
}

fn require_section(section: &str) -> AppResult<()> {
    if SECTIONS.iter().any(|(k, _)| *k == section) {
        Ok(())
    } else {
        Err(AppError::Validation(format!("invalid notebook context section: {section} (me|standards|ongoing)")))
    }
}

fn require_workspace(conn: &Connection, workspace_id: &str) -> AppResult<()> {
    conn.query_row("SELECT 1 FROM workspaces WHERE id=?1", [workspace_id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| AppError::NotFound(format!("notebook not found: {workspace_id}")))
}

fn sections(conn: &Connection, workspace_id: &str) -> AppResult<Vec<ContextSection>> {
    let mut out = vec![];
    for (key, _) in SECTIONS {
        let row: Option<(String, String)> = conn
            .query_row("SELECT body, updated_at FROM notebook_context WHERE workspace_id=?1 AND section=?2", params![workspace_id, key], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(dberr)?;
        out.push(match row {
            Some((body, at)) => ContextSection { section: key.into(), body, updated_at: Some(at) },
            None => ContextSection { section: key.into(), body: String::new(), updated_at: None },
        });
    }
    Ok(out)
}

pub fn get(conn: &Connection, workspace_id: &str) -> AppResult<NotebookContext> {
    require_workspace(conn, workspace_id)?;
    let decisions = crate::repo::knowledge::current_decisions(conn, workspace_id)?.into_iter().map(|(id, name)| NamedRef { id, name }).collect();
    let mut stmt = conn
        .prepare("SELECT id, name FROM folders WHERE workspace_id=?1 AND rules IS NOT NULL AND trim(rules) <> '' ORDER BY name, id")
        .map_err(dberr)?;
    let rule_folders = stmt
        .query_map([workspace_id], |r| Ok(NamedRef { id: r.get(0)?, name: r.get(1)? }))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(NotebookContext {
        workspace_id: workspace_id.to_string(),
        sections: sections(conn, workspace_id)?,
        decisions,
        rule_folders,
        wiki_index_note_id: crate::repo::automation::brain::index_note_of(conn, workspace_id),
    })
}

fn write(conn: &Connection, workspace_id: &str, section: &str, body: &str) -> AppResult<()> {
    if body.chars().count() > SECTION_MAX_CHARS {
        return Err(AppError::Validation(format!("notebook context section is longer than {SECTION_MAX_CHARS} characters")));
    }
    conn.execute(
        "INSERT INTO notebook_context(workspace_id, section, body, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(workspace_id, section) DO UPDATE SET body=excluded.body, updated_at=excluded.updated_at",
        params![workspace_id, section, body, now_iso()],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 편집면 저장 — 섹션 본문 통째로.
pub fn set(conn: &Connection, workspace_id: &str, section: &str, body: &str) -> AppResult<NotebookContext> {
    require_section(section)?;
    require_workspace(conn, workspace_id)?;
    write(conn, workspace_id, section, body.trim_end())?;
    get(conn, workspace_id)
}

/// 챗 "맥락에 추가" — 한 줄을 섹션 끝에 `- 문장` 으로. 같은 줄이 이미 있으면 그대로(멱등).
pub fn append(conn: &Connection, workspace_id: &str, section: &str, text: &str) -> AppResult<NotebookContext> {
    require_section(section)?;
    require_workspace(conn, workspace_id)?;
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return Err(AppError::Validation("notebook context line is empty".into()));
    }
    let line = format!("- {}", line.trim_start_matches("- "));
    let cur = sections(conn, workspace_id)?.into_iter().find(|s| s.section == section).map(|s| s.body).unwrap_or_default();
    if !cur.lines().any(|l| l.trim() == line) {
        let next = if cur.trim().is_empty() { line } else { format!("{}\n{line}", cur.trim_end()) };
        write(conn, workspace_id, section, &next)?;
    }
    get(conn, workspace_id)
}

/// 프롬프트 한 덩이 — 비면 None. 사람이 쓴 지침이라 시스템 쪽(신뢰 영역)에 싣는다. 총량 PROMPT_CAP_CHARS 를 넘으면 자르고 `diag::warn`.
///
/// **`ai_enabled` 를 여기서 보지 않는다** — 호출 전에 AI 관문의 프라이버시 판정(`privacy_gate_ok`: 루프백 Ollama 는
/// `ai_enabled` 없이도 통과)을 거친 호출만 이 블록을 받는다(PLAN-2026-11-14 W5/Q2: 같은 조건). 그래서 로컬 모델은
/// `ai_enabled` 가 꺼져 있어도 맥락을 받는다(데이터가 기기를 떠나지 않는다). 판정 없이 부르면 안 된다 — `Gateway::admit` 의 5단계를 쓴다.
pub(crate) fn prompt_block(conn: &Connection, workspace_id: &str) -> Option<String> {
    let secs = match sections(conn, workspace_id) {
        Ok(s) => s,
        Err(e) => {
            crate::diag::warn("notebook_context", "read_failed", format!("{e}"));
            return None;
        }
    };
    let mut parts: Vec<String> = SECTIONS
        .iter()
        .zip(secs)
        .filter(|(_, s)| !s.body.trim().is_empty())
        .map(|((_, title), s)| format!("## {title}\n{}", s.body.trim()))
        .collect();
    let decisions = crate::repo::knowledge::current_decisions(conn, workspace_id).unwrap_or_default();
    if !decisions.is_empty() {
        parts.push(format!("## 확정된 결정\n{}", decisions.iter().map(|(_, t)| format!("- {t}")).collect::<Vec<_>>().join("\n")));
    }
    if parts.is_empty() {
        return None;
    }
    let body = parts.join("\n\n");
    let total = body.chars().count();
    let body = if total > PROMPT_CAP_CHARS {
        crate::diag::warn("notebook_context", "prompt_capped", format!("{PROMPT_CAP_CHARS} of {total} chars"));
        body.chars().take(PROMPT_CAP_CHARS).collect::<String>()
    } else {
        body
    };
    Some(format!("[노트북 맥락] 사용자가 이 노트북에 대해 직접 적어 둔 것이다. 답과 정리에 반영한다.\n{body}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (Connection, String) {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let ws = crate::repo::workspaces::create(&mut conn, "맥락").unwrap().id;
        conn.execute("INSERT OR REPLACE INTO workspace_settings(workspace_id, key, value) VALUES (?1, 'ai_enabled', 'true')", [&ws]).unwrap();
        (conn, ws)
    }

    #[test]
    fn set_append_and_prompt_block_with_cap_and_no_own_ai_gate() {
        let (conn, ws) = setup();
        assert_eq!(prompt_block(&conn, &ws), None, "비면 없음");
        set(&conn, &ws, "me", "디자이너다").unwrap();
        append(&conn, &ws, "ongoing", "A병원 리뉴얼").unwrap();
        let k = append(&conn, &ws, "ongoing", "A병원 리뉴얼").unwrap();
        assert_eq!(k.sections.iter().find(|s| s.section == "ongoing").unwrap().body, "- A병원 리뉴얼", "같은 줄은 한 번");
        let block = prompt_block(&conn, &ws).unwrap();
        assert!(block.contains("## 나와 내 일\n디자이너다") && block.contains("## 진행 중\n- A병원 리뉴얼") && !block.contains("결과물 기준"), "{block}");
        set(&conn, &ws, "standards", &"가".repeat(SECTION_MAX_CHARS)).unwrap();
        assert!(prompt_block(&conn, &ws).unwrap().chars().count() < PROMPT_CAP_CHARS + 100, "총량 상한");
        assert!(set(&conn, &ws, "standards", &"가".repeat(SECTION_MAX_CHARS + 1)).is_err());
        assert!(set(&conn, &ws, "bogus", "x").is_err());
        conn.execute("UPDATE workspace_settings SET value='false' WHERE workspace_id=?1 AND key='ai_enabled'", [&ws]).unwrap();
        assert!(prompt_block(&conn, &ws).is_some(), "판정은 관문의 몫 — 이 함수는 ai_enabled 를 다시 보지 않는다(Q2)");
    }

    /// 두 노트북의 맥락은 섞이지 않는다.
    #[test]
    fn notebooks_do_not_mix() {
        let (mut conn, a) = setup();
        let b = crate::repo::workspaces::create(&mut conn, "다른").unwrap().id;
        set(&conn, &a, "me", "A 의 나").unwrap();
        assert!(get(&conn, &b).unwrap().sections.iter().all(|s| s.body.is_empty()));
    }

    /// V108 이관 — 노트북마다 chat_memory 문장이 "나와 내 일"로, 키는 비워진다. 두 번 돌려도 같다.
    #[test]
    fn v108_moves_chat_memory_per_notebook_idempotently() {
        let (mut conn, a) = setup();
        let b = crate::repo::workspaces::create(&mut conn, "다른").unwrap().id;
        conn.execute("DELETE FROM notebook_context", []).unwrap();
        conn.execute("INSERT OR REPLACE INTO workspace_settings(workspace_id, key, value) VALUES (?1, 'chat_memory', ?2)", params![a, r#"[{"id":"1","text":"고양이를 좋아한다"},{"id":"2","text":"  "},{"id":"3","text":"서울 산다"}]"#]).unwrap();
        conn.execute("INSERT OR REPLACE INTO workspace_settings(workspace_id, key, value) VALUES (?1, 'chat_memory', 'not json')", [&b]).unwrap();
        let sql = crate::db::migrations::V108_SQL;
        let migrate = &sql[sql.find("-- 이관").unwrap()..];
        conn.execute_batch(migrate).unwrap();
        conn.execute_batch(migrate).unwrap();
        let me = |ws: &str| get(&conn, ws).unwrap().sections.into_iter().find(|s| s.section == "me").unwrap().body;
        assert_eq!(me(&a), "- 고양이를 좋아한다\n- 서울 산다");
        assert_eq!(me(&b), "", "깨진 값은 건너뛴다");
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM workspace_settings WHERE key='chat_memory'", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }
}
