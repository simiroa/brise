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

/// 바깥 에이전트가 앱 미실행 시 남기는 오프라인 대기열 디렉토리(`data_dir/agent-drop/*.json`).
pub const OFFLINE_DROP_DIR: &str = "agent-drop";
const OFFLINE_DROP_MAX_BYTES: u64 = 256 * 1024;
const OFFLINE_DROP_MAX_FILES: usize = 100;
const OFFLINE_DROP_MAX_FAILED: usize = 50;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct OfflineDropSummary {
    pub ingested: usize,
    pub deferred: usize,
    pub rejected: usize,
}

#[derive(serde::Deserialize)]
struct OfflineDropPayload {
    client: String,
    body: String,
    #[serde(default)]
    title: Option<String>,
}

fn quarantine_drop_file(drop_dir: &std::path::Path, file_path: &std::path::Path, reason: &str) {
    crate::diag::warn("okf", "offline_drop_rejected", reason.to_string());
    let failed_dir = drop_dir.join("failed");
    if std::fs::create_dir_all(&failed_dir).is_ok() {
        // 실패 파일이 무한히 쌓이지 않게 상한 초과분은 삭제한다.
        if let Ok(rd) = std::fs::read_dir(&failed_dir) {
            let count = rd.filter_map(Result::ok).count();
            if count >= OFFLINE_DROP_MAX_FAILED {
                let _ = std::fs::remove_file(file_path);
                return;
            }
        }
        if let Some(name) = file_path.file_name() {
            if std::fs::rename(file_path, failed_dir.join(name)).is_ok() {
                return;
            }
        }
    }
    let _ = std::fs::remove_file(file_path);
}

/// 흡수 중 표시 — 노트를 만들기 **전에** `x.json` 을 이 이름으로 바꾼다. 이름을 못 바꾸면(잠김·권한) 노트도 만들지 않으므로
/// 파일이 안 지워지는 환경에서 같은 메모가 흡수마다 늘지 않는다.
const CLAIM_SUFFIX: &str = ".ingesting";

/// 지난번에 흡수 중 이름으로 남은 파일 — 노트가 이미 있으면 지우기만 다시 하고, 없으면(노트를 만들기 전에 죽음) 대기열로 되돌린다.
fn recover_claims(conn: &Connection, claims: &[std::path::PathBuf]) {
    for path in claims {
        let payload = std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str::<OfflineDropPayload>(&s).ok());
        let landed = payload.is_some_and(|p| {
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM note_knowledge k JOIN sections s ON s.note_id=k.note_id WHERE k.generated_by=?1 AND s.body_md=?2)",
                params![format!("agent:{}", p.client), p.body.trim()],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(true) // 확인할 수 없으면 되돌리지 않는다 — 다음 부팅에 다시 본다(중복보다 지연)
        });
        let done = if landed { std::fs::remove_file(path) } else { std::fs::rename(path, path.with_extension("")) };
        if let Err(e) = done {
            crate::diag::warn("okf", "offline_drop_cleanup_failed", format!("{e}"));
        }
    }
}

/// 앱이 꺼져 있던 동안 바깥 에이전트가 `data_dir/agent-drop/*.json` 에 남긴 메모를 부팅 시 흡수한다.
/// 기존 `drop_note` 관문을 그대로 타므로 에이전트 이름 검증·일일 50건 상한·오염 표식(`collected`)·FTS 색인이 100% 동일하다.
pub fn ingest_offline_drops(conn: &mut Connection, data_dir: &std::path::Path) -> OfflineDropSummary {
    let mut summary = OfflineDropSummary::default();
    let drop_dir = data_dir.join(OFFLINE_DROP_DIR);
    let list = |ext: &str| -> Vec<std::path::PathBuf> {
        let Ok(rd) = std::fs::read_dir(&drop_dir) else { return vec![] };
        let mut v: Vec<_> = rd
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some(ext) && std::fs::symlink_metadata(p).map(|m| m.is_file()).unwrap_or(false))
            .collect();
        v.sort();
        v
    };
    recover_claims(conn, &list(&CLAIM_SUFFIX[1..]));
    let files = list("json");
    if files.is_empty() {
        return summary;
    }

    let ws = match crate::repo::folders::active_workspace_id(conn) {
        Ok(w) => w,
        Err(e) => {
            crate::diag::warn("okf", "offline_drop_no_workspace", format!("{e}"));
            summary.deferred = files.len();
            return summary;
        }
    };

    let now = crate::util::now_iso();
    // 오늘 몫을 다 쓴 에이전트 — 그 파일은 남겨 두고 한 번에 처리할 몫(OFFLINE_DROP_MAX_FILES)에도 세지 않는다(남의 메모를 막지 않게).
    let mut capped: std::collections::HashSet<String> = Default::default();
    // ponytail: 밀린 파일도 부팅마다 한 번씩 읽는다(에이전트 이름이 파일 안에 있다). 수천 개로 불면 파일 이름에 에이전트를 넣는다.
    for path in files {
        if summary.ingested + summary.rejected >= OFFLINE_DROP_MAX_FILES {
            break;
        }
        let len = match std::fs::symlink_metadata(&path) {
            Ok(m) if m.is_file() => m.len(),
            _ => continue,
        };
        if len > OFFLINE_DROP_MAX_BYTES {
            quarantine_drop_file(&drop_dir, &path, "payload exceeds max size");
            summary.rejected += 1;
            continue;
        }
        let raw = match std::fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) if e.kind() != std::io::ErrorKind::InvalidData => {
                // 잠김 등 일시 오류 — 버리지 않고 다음에 다시.
                crate::diag::warn("okf", "offline_drop_transient", format!("{e}"));
                summary.deferred += 1;
                continue;
            }
            Err(_) => {
                quarantine_drop_file(&drop_dir, &path, "invalid utf-8");
                summary.rejected += 1;
                continue;
            }
        };
        let payload: OfflineDropPayload = match serde_json::from_str(&raw) {
            Ok(p) => p,
            Err(_) => {
                quarantine_drop_file(&drop_dir, &path, "malformed json");
                summary.rejected += 1;
                continue;
            }
        };
        if capped.contains(&payload.client) {
            summary.deferred += 1;
            continue;
        }
        let mut claim = path.clone().into_os_string();
        claim.push(CLAIM_SUFFIX);
        let claim = std::path::PathBuf::from(claim);
        if let Err(e) = std::fs::rename(&path, &claim) {
            crate::diag::warn("okf", "offline_drop_claim_failed", format!("{e}"));
            summary.deferred += 1;
            continue;
        }
        let res = drop_note(conn, &ws, &payload.client, payload.title.as_deref(), &payload.body, &now);
        if res.is_ok() {
            if let Err(e) = std::fs::remove_file(&claim) {
                crate::diag::warn("okf", "offline_drop_cleanup_failed", format!("{e}"));
            }
            summary.ingested += 1;
            continue;
        }
        if let Err(e) = std::fs::rename(&claim, &path) {
            crate::diag::warn("okf", "offline_drop_cleanup_failed", format!("{e}")); // 다음 부팅의 recover_claims 가 되돌린다
        }
        match res {
            Err(AppError::Validation(msg)) if msg.contains("daily drop limit reached") => {
                crate::diag::warn("okf", "offline_drop_deferred_cap", msg);
                capped.insert(payload.client);
                summary.deferred += 1;
            }
            Err(AppError::Validation(msg)) => {
                quarantine_drop_file(&drop_dir, &path, &msg);
                summary.rejected += 1;
            }
            Err(e) => {
                crate::diag::warn("okf", "offline_drop_transient", format!("{e}"));
                summary.deferred += 1;
            }
            Ok(_) => {}
        }
    }

    summary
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

    #[test]
    fn offline_drops_ingest_in_order_quarantine_bad_and_defer_over_cap() {
        let (mut conn, ws) = setup();
        let dir = tempfile::tempdir().unwrap();
        let drop_dir = dir.path().join(OFFLINE_DROP_DIR);
        std::fs::create_dir_all(&drop_dir).unwrap();

        // 유효 파일 2개 + .tmp 무시 + 깨진 JSON 1개 + 잘못된 client 1개
        std::fs::write(drop_dir.join("001.json"), r#"{"v":1,"client":"antigravity","title":"첫 메모","body":"오프라인 내용 1"}"#).unwrap();
        std::fs::write(drop_dir.join("002.json.tmp"), r#"{"client":"antigravity","body":"쓰는 중"}"#).unwrap();
        std::fs::write(drop_dir.join("003.json"), "{broken json").unwrap();
        std::fs::write(drop_dir.join("004.json"), r#"{"v":1,"client":"bad name!","body":"거절 대상"}"#).unwrap();
        std::fs::write(drop_dir.join("005.json"), r#"{"v":1,"client":"claude-code","body":"오프라인 내용 2"}"#).unwrap();

        let s = ingest_offline_drops(&mut conn, dir.path());
        assert_eq!(s, OfflineDropSummary { ingested: 2, deferred: 0, rejected: 2 });
        assert!(!drop_dir.join("001.json").exists());
        assert!(drop_dir.join("002.json.tmp").exists(), ".tmp 는 건드리지 않는다");
        assert!(drop_dir.join("failed").join("003.json").exists());
        assert!(drop_dir.join("failed").join("004.json").exists());
        assert!(!drop_dir.join("005.json").exists());

        let agents: Vec<String> = {
            let mut stmt = conn.prepare("SELECT generated_by FROM note_knowledge WHERE generated_by LIKE 'agent:%' ORDER BY generated_by").unwrap();
            stmt.query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap()
        };
        assert_eq!(agents, vec!["agent:antigravity", "agent:claude-code"]);

        // 일일 상한(50)에 도달한 에이전트의 파일은 버리지 않고 다음 날을 위해 남겨 둔다.
        let now = crate::util::now_iso();
        for i in 1..DROP_DAILY_CAP {
            drop_note(&mut conn, &ws, "antigravity", None, &format!("cap {i}"), &now).unwrap();
        }
        std::fs::write(drop_dir.join("006.json"), r#"{"v":1,"client":"antigravity","body":"51번째 대기"}"#).unwrap();
        let s2 = ingest_offline_drops(&mut conn, dir.path());
        assert_eq!(s2, OfflineDropSummary { ingested: 0, deferred: 1, rejected: 0 });
        assert!(drop_dir.join("006.json").exists(), "상한 초과는 삭제·격리하지 않고 보류한다");
    }

    /// 상한을 넘긴 에이전트의 밀린 파일이 100개를 넘어도 뒤에 있는 다른 에이전트의 메모는 바로 들어온다.
    #[test]
    fn a_backlogged_agent_does_not_block_the_others() {
        let (mut conn, _) = setup();
        let dir = tempfile::tempdir().unwrap();
        let drop_dir = dir.path().join(OFFLINE_DROP_DIR);
        std::fs::create_dir_all(&drop_dir).unwrap();
        for i in 0..(DROP_DAILY_CAP as usize + OFFLINE_DROP_MAX_FILES + 5) {
            std::fs::write(drop_dir.join(format!("a{i:04}.json")), format!(r#"{{"client":"noisy","body":"메모 {i}"}}"#)).unwrap();
        }
        std::fs::write(drop_dir.join("z.json"), r#"{"client":"quiet","body":"조용한 메모"}"#).unwrap();
        let s = ingest_offline_drops(&mut conn, dir.path());
        assert_eq!(s, OfflineDropSummary { ingested: DROP_DAILY_CAP as usize + 1, deferred: OFFLINE_DROP_MAX_FILES + 5, rejected: 0 });
        assert!(!drop_dir.join("z.json").exists());
    }

    fn agent_notes(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM note_knowledge WHERE generated_by LIKE 'agent:%'", [], |r| r.get(0)).unwrap()
    }

    /// 흡수 뒤 지우기에 실패해 남은 파일은 다시 노트가 되지 않고, 노트를 만들기 전에 죽은 파일은 되살아난다.
    #[test]
    fn leftover_claims_are_cleaned_or_restored_without_duplicates() {
        let (mut conn, ws) = setup();
        let dir = tempfile::tempdir().unwrap();
        let drop_dir = dir.path().join(OFFLINE_DROP_DIR);
        std::fs::create_dir_all(&drop_dir).unwrap();
        drop_note(&mut conn, &ws, "bot", None, "이미 들어온 글", &crate::util::now_iso()).unwrap();
        std::fs::write(drop_dir.join("1.json.ingesting"), r#"{"client":"bot","body":"이미 들어온 글\n"}"#).unwrap();
        std::fs::write(drop_dir.join("2.json.ingesting"), r#"{"client":"bot","body":"아직 안 들어온 글"}"#).unwrap();
        assert_eq!(ingest_offline_drops(&mut conn, dir.path()).ingested, 1);
        assert_eq!(ingest_offline_drops(&mut conn, dir.path()), OfflineDropSummary::default());
        assert_eq!(agent_notes(&conn), 2);
        assert_eq!(std::fs::read_dir(&drop_dir).unwrap().count(), 0);
    }

    /// 다른 프로그램이 파일을 붙잡아 지울 수 없는 동안에는 노트를 만들지 않고, 풀리면 한 번만 만든다.
    #[cfg(windows)]
    #[test]
    fn a_file_that_cannot_be_removed_never_multiplies() {
        use std::os::windows::fs::OpenOptionsExt;
        let (mut conn, _) = setup();
        let dir = tempfile::tempdir().unwrap();
        let drop_dir = dir.path().join(OFFLINE_DROP_DIR);
        std::fs::create_dir_all(&drop_dir).unwrap();
        let p = drop_dir.join("1.json");
        std::fs::write(&p, r#"{"client":"bot","body":"잠긴 메모"}"#).unwrap();
        let hold = std::fs::OpenOptions::new().read(true).share_mode(0x1).open(&p).unwrap(); // 읽기만 공유 — 이름 바꾸기·삭제 불가
        for _ in 0..3 {
            assert_eq!(ingest_offline_drops(&mut conn, dir.path()), OfflineDropSummary { ingested: 0, deferred: 1, rejected: 0 });
        }
        assert_eq!(agent_notes(&conn), 0);
        drop(hold);
        assert_eq!(ingest_offline_drops(&mut conn, dir.path()).ingested, 1);
        assert_eq!(agent_notes(&conn), 1);
    }
}
