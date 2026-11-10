// repo/okf.rs — 바깥 에이전트 표면(PLAN-2026-11-02-knowledge-envelope K3). OKF v0.2 모양으로 한 단계씩 연다:
//   knowledge_index(범위 → 제목·한 줄 설명·하위 링크, SPEC §8 index.md 꼴) · knowledge_get(id → OKF 머리말 + 본문, render.rs `render_okf`) ·
//   knowledge_log(기간 → 날짜별 변경, SPEC §9 log.md 꼴) · knowledge_drop(원천에 새 노트 하나 — 유일한 쓰기).
// 경계: 현재 노트북만 · AI 제외 폴더(부모 상속 포함)와 그 노트는 응답에서 뺀다(R7) · 대체된 노트는 목록에서 숨기고 대체한 노트로.
// 쓰기는 받은편지함(원천)으로만 — 위키·다른 폴더 직접 쓰기 없음(정돈과 정책 표를 거친다). 에이전트별 하루 상한 DROP_DAILY_CAP.
use crate::error::{db as dberr, AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};

/// 에이전트(클라이언트 이름)당 하루 `knowledge_drop` 상한(R7, 상수).
pub const DROP_DAILY_CAP: i64 = 50;
/// 목록 한 번의 상한 — 넘으면 줄 끝에 "… 외 N개".
const INDEX_CAP: usize = 200;

/// 판정은 `gate::is_ai_excluded` 한 곳 — 여기는 오류도 "제외"로 접는 얇은 껍데기(밖으로 내보내는 목록이라 모르면 숨긴다).
fn ai_excluded_folder(conn: &Connection, folder_id: &str) -> bool {
    crate::repo::ai::gate::is_ai_excluded(conn, folder_id).unwrap_or(true)
}

fn folder_of_note(conn: &Connection, ws: &str, note_id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT n.folder_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1 AND n.deleted_at IS NULL AND f.workspace_id=?2",
        params![note_id, ws],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)?
    .ok_or_else(|| AppError::NotFound(format!("note not found: {note_id}")))
}

/// 노트 하나 — OKF 머리말 + 본문. 다른 노트북·휴지통·AI 제외 폴더 노트는 NOT_FOUND(있다는 사실도 내지 않는다).
pub fn get(conn: &Connection, ws: &str, note_id: &str) -> AppResult<String> {
    let folder = folder_of_note(conn, ws, note_id)?;
    if ai_excluded_folder(conn, &folder) {
        return Err(AppError::NotFound(format!("note not found: {note_id}")));
    }
    let detail = crate::repo::notes::note_detail(conn, note_id)?;
    crate::repo::transfer::render::render_okf(conn, &detail)
}

fn line_for(conn: &Connection, id: &str, title: &str) -> String {
    let desc = crate::repo::knowledge::description_of(conn, id).ok().flatten();
    let t = title.replace(['[', ']', '\n'], " ");
    match desc {
        Some(d) => format!("- [{t}](note://{id}) — {d}"),
        None => format!("- [{t}](note://{id})"),
    }
}

/// 한 단계 목차 — `folder_id` 없으면 노트북 최상위 폴더들(+ 세컨드 브레인 위키 목차), 있으면 그 폴더의 하위 폴더와 노트.
pub fn index(conn: &Connection, ws: &str, folder_id: Option<&str>) -> AppResult<String> {
    let mut out = String::new();
    let folders: Vec<(String, String, i64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT f.id, f.name, (SELECT COUNT(*) FROM notes n WHERE n.folder_id=f.id AND n.deleted_at IS NULL)
                 FROM folders f WHERE f.workspace_id=?1 AND f.parent_id IS ?2 ORDER BY f.name, f.id",
            )
            .map_err(dberr)?;
        let rows = stmt.query_map(params![ws, folder_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
        rows
    };
    match folder_id {
        None => {
            out.push_str("# 노트북 목차\n\n");
            if let Some(idx) = crate::repo::automation::brain::index_note_of(conn, ws) {
                out.push_str(&format!("- [세컨드 브레인 위키 목차](note://{idx})\n"));
            }
        }
        Some(f) => {
            let name: String = conn
                .query_row("SELECT name FROM folders WHERE id=?1 AND workspace_id=?2", params![f, ws], |r| r.get(0))
                .optional()
                .map_err(dberr)?
                .ok_or_else(|| AppError::NotFound(format!("folder not found: {f}")))?;
            if ai_excluded_folder(conn, f) {
                return Err(AppError::NotFound(format!("folder not found: {f}")));
            }
            out.push_str(&format!("# {name}\n\n"));
        }
    }
    for (id, name, n) in folders.iter().filter(|(id, ..)| !ai_excluded_folder(conn, id)) {
        out.push_str(&format!("- [{name}/](folder://{id}) — 노트 {n}개\n"));
    }
    if let Some(f) = folder_id {
        // 대체된 노트는 숨긴다 — 새 판이 그 자리에 있다(같은 폴더가 아니어도 새 판은 자기 폴더 목차에 있다).
        let mut stmt = conn
            .prepare(
                "SELECT n.id, n.title FROM notes n LEFT JOIN note_knowledge k ON k.note_id=n.id
                 WHERE n.folder_id=?1 AND n.deleted_at IS NULL
                   AND NOT (k.superseded_by IS NOT NULL AND EXISTS(SELECT 1 FROM notes s WHERE s.id=k.superseded_by AND s.deleted_at IS NULL))
                   AND COALESCE(k.kind_override, '') <> 'index_page'
                 ORDER BY n.updated_at DESC, n.id",
            )
            .map_err(dberr)?;
        let notes: Vec<(String, String)> = stmt.query_map([f], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        for (id, title) in notes.iter().take(INDEX_CAP) {
            out.push_str(&line_for(conn, id, title));
            out.push('\n');
        }
        if notes.len() > INDEX_CAP {
            out.push_str(&format!("- … 외 {}개(최근 갱신 순으로 {INDEX_CAP}개까지)\n", notes.len() - INDEX_CAP));
        }
    }
    Ok(out)
}

/// 기간 변경 기록 — `since`(포함)부터 `until`(제외, 없으면 지금까지) 날짜별로 만든·고친 노트. AI 제외 폴더 노트는 뺀다.
pub fn log(conn: &Connection, ws: &str, since: &str, until: Option<&str>) -> AppResult<String> {
    let mut stmt = conn
        .prepare(
            "SELECT n.id, n.title, n.folder_id, n.created_at, n.updated_at FROM notes n JOIN folders f ON f.id=n.folder_id
             WHERE f.workspace_id=?1 AND n.deleted_at IS NULL AND n.updated_at>=?2 AND (?3 IS NULL OR n.updated_at<?3)
             ORDER BY n.updated_at DESC, n.id LIMIT 1000",
        )
        .map_err(dberr)?;
    let rows: Vec<(String, String, String, String, String)> = stmt
        .query_map(params![ws, since, until], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let mut out = String::from("# 변경 기록\n");
    let mut day = String::new();
    let mut n = 0;
    for (id, title, folder, created, updated) in rows {
        if ai_excluded_folder(conn, &folder) {
            continue;
        }
        let d: String = updated.chars().take(10).collect();
        if d != day {
            out.push_str(&format!("\n## {d}\n\n"));
            day = d;
        }
        let what = if created >= since.to_string() && created.chars().take(10).eq(updated.chars().take(10)) { "만듦" } else { "고침" };
        out.push_str(&format!("{} · {what}\n", line_for(conn, &id, &title)));
        n += 1;
        if n >= INDEX_CAP {
            out.push_str("\n- … (기간을 좁혀 다시 물어 주세요)\n");
            break;
        }
    }
    Ok(out)
}

fn valid_client(client: &str) -> bool {
    !client.is_empty() && client.chars().count() <= 32 && client.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// 바깥 에이전트가 원천(받은편지함)에 새 노트 하나. 생성자 `agent:<client>`, 바깥 글이라 오염 표식(collected — 정돈이 격리 경로로 읽는다).
/// 에이전트별 하루(로컬 날짜) DROP_DAILY_CAP 건, 넘으면 VALIDATION. 반환 = 새 노트 id.
pub fn drop_note(conn: &mut Connection, ws: &str, client: &str, title: Option<&str>, body: &str, now: &str) -> AppResult<String> {
    if !valid_client(client) {
        return Err(AppError::Validation("client must be 1..=32 chars of [A-Za-z0-9._-]".into()));
    }
    let body = body.trim();
    if body.is_empty() {
        return Err(AppError::Validation("body is empty".into()));
    }
    let by = format!("agent:{client}");
    let today: String = chrono::DateTime::parse_from_rfc3339(now).map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default();
    let used: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM note_knowledge WHERE generated_by=?1 AND date(generated_at, 'localtime')=?2",
            params![by, today],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    if used >= DROP_DAILY_CAP {
        return Err(AppError::Validation(format!("daily drop limit reached for {by} ({DROP_DAILY_CAP})")));
    }
    let (id, _) = crate::repo::pet::create_inbox_note(conn, ws, None, title.map(str::trim).filter(|t| !t.is_empty()), body)?;
    crate::repo::notes::mark_tainted(conn, &id, "collected")?;
    crate::repo::knowledge::note_written(conn, &id, crate::repo::knowledge::Writer::Process(&by), now)?;
    Ok(id)
}

/// 보고서용 — 오늘 에이전트별 drop 건수(R7 "보고서에 에이전트별 건수").
pub fn drops_by_agent(conn: &Connection, ws: &str, since: &str) -> AppResult<Vec<(String, i64)>> {
    let mut stmt = conn
        .prepare(
            "SELECT k.generated_by, COUNT(*) FROM note_knowledge k JOIN notes n ON n.id=k.note_id JOIN folders f ON f.id=n.folder_id
             WHERE f.workspace_id=?1 AND k.generated_by LIKE 'agent:%' AND k.generated_at>=?2 GROUP BY 1 ORDER BY 2 DESC, 1",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map(params![ws, since], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (Connection, String) {
        crate::automation::report::tests::setup()
    }

    #[test]
    fn drop_lands_in_the_inbox_as_agent_text_and_is_capped_per_agent() {
        let (mut conn, ws) = setup();
        let now = "2026-11-03T10:00:00Z";
        let id = drop_note(&mut conn, &ws, "claude-code", Some("메모"), "에이전트가 남긴 글", now).unwrap();
        let k = crate::repo::knowledge::get(&conn, &id).unwrap();
        assert_eq!(k.generated_by, "agent:claude-code");
        let src: Option<String> = conn.query_row("SELECT f.auto_role FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(src.as_deref(), Some("source"), "원천(받은편지함)으로만");
        let taint: Option<String> = conn.query_row("SELECT taint FROM notes WHERE id=?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(taint.as_deref(), Some("collected"));
        for i in 1..DROP_DAILY_CAP {
            drop_note(&mut conn, &ws, "claude-code", None, &format!("글 {i}"), now).unwrap();
        }
        assert!(drop_note(&mut conn, &ws, "claude-code", None, "51번째", now).is_err(), "51번째 거절");
        assert!(drop_note(&mut conn, &ws, "other-agent", None, "다른 에이전트", now).is_ok(), "상한은 에이전트별");
        assert!(drop_note(&mut conn, &ws, "bad name!", None, "x", now).is_err());
        assert_eq!(drops_by_agent(&conn, &ws, "2026-11-01T00:00:00Z").unwrap()[0], ("agent:claude-code".to_string(), DROP_DAILY_CAP));
    }

    #[test]
    fn index_get_and_log_hide_ai_excluded_folders_and_other_notebooks() {
        let (mut conn, ws) = setup();
        let (open, shut) = ("f-open".to_string(), "f-shut".to_string());
        conn.execute("INSERT INTO folders(id, workspace_id, name, created_at) VALUES (?1, ?2, '열린 폴더', 'x'), (?3, ?2, '비공개', 'x')", params![open, ws, shut]).unwrap();
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&shut]).unwrap();
        let a = crate::repo::notes::create(&mut conn, &open, Some("공개 노트".into()), None).unwrap().note.id;
        let b = crate::repo::notes::create(&mut conn, &shut, Some("비밀 노트".into()), None).unwrap().note.id;
        crate::repo::knowledge::set_description(&conn, &a, "한 줄", "2026-01-01T00:00:00Z").unwrap();
        let top = index(&conn, &ws, None).unwrap();
        assert!(top.contains("열린 폴더") && !top.contains("비공개"), "{top}");
        let inner = index(&conn, &ws, Some(&open)).unwrap();
        assert!(inner.contains(&format!("[공개 노트](note://{a}) — 한 줄")), "{inner}");
        assert!(index(&conn, &ws, Some(&shut)).is_err());
        let doc = get(&conn, &ws, &a).unwrap();
        assert!(doc.starts_with("---\ntype: ") && doc.contains("title: \"공개 노트\"") && doc.contains("description: \"한 줄\"") && doc.contains("status: active"), "{doc}");
        assert!(get(&conn, &ws, &b).is_err(), "AI 제외 폴더 노트는 없는 것처럼");
        let other = crate::repo::workspaces::create(&mut conn, "남의 노트북").unwrap().id;
        assert!(get(&conn, &other, &a).is_err(), "다른 노트북 내용 0");
        let lg = log(&conn, &ws, "2000-01-01T00:00:00Z", None).unwrap();
        assert!(lg.contains("공개 노트") && !lg.contains("비밀 노트"), "{lg}");
    }
}
