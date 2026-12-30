// repo: folders + folder_list 트리 데이터 — commands/notes.yaml 의 folder_* 커맨드
use crate::error::{db as dberr, AppError, AppResult};
use crate::models::{Folder, NoteSummary};
use crate::repo::note_summary_row::{map_summary_base, summary_cols};
use crate::util::{new_id, now_iso};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;

/// 제외 표식의 **상속** 술어 한 곳(PLAN-2026-10-29-subfolders 0-7) — 유효값 = 자기 OR 부모 OR 조부모(세컨드 브레인 묶음 안은 깊이 2, V128).
/// SQL 문자열 리터럴로 펼치는 매크로라 `concat!`/`format!` 어느 쪽에도 들어간다. `$p` 는 `folders` 행의 별칭 접두(`""` 또는 `"f."`),
/// `$flag` 는 `"search_excluded"` | `"ai_excluded"`. 쓰는 쪽은 자기 칸을 먼저 본다: `… AND {flag} = 0 AND <이 술어>`.
/// 지침(`rules`)은 상속하지 않는다 — 그건 이 술어가 아니라 각 호출자가 자기 폴더 것만 읽는다.
macro_rules! not_excluded_by_parent {
    ($p:literal, $flag:literal) => {
        concat!(
            // JOIN 없이 — 검색 SQL 은 계획기가 고를 조인 순서가 없어야 한다(search.rs R9). 중첩 IN 이라 깊이 2 까지 그대로 산다.
            "(", $p, "parent_id IS NULL OR ", $p, "parent_id NOT IN (SELECT id FROM folders WHERE ", $flag, " = 1 OR parent_id IN (SELECT id FROM folders WHERE ",
            $flag, " = 1)))"
        )
    };
}
pub(crate) use not_excluded_by_parent;

#[derive(Debug, Serialize)]
pub struct FolderList {
    pub folders: Vec<Folder>,
    pub notes_by_folder: HashMap<String, Vec<NoteSummary>>,
}

/// 활성 워크스페이스 id — settings.active_workspace_id → 없으면 첫 워크스페이스.
pub fn active_workspace_id(conn: &Connection) -> AppResult<String> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key='active_workspace_id'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(dberr)?;
    if let Some(json) = stored {
        if let Ok(serde_json::Value::String(id)) = serde_json::from_str::<serde_json::Value>(&json) {
            if !id.is_empty() {
                // 존재 검증
                let exists: bool = conn
                    .query_row("SELECT 1 FROM workspaces WHERE id=?1", [&id], |_| Ok(true))
                    .optional()
                    .map_err(dberr)?
                    .unwrap_or(false);
                if exists {
                    return Ok(id);
                }
            }
        }
    }
    conn.query_row(
        &format!("SELECT id FROM workspaces ORDER BY {} LIMIT 1", crate::repo::workspaces::ORDER),
        [],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map_err(dberr)?
    .ok_or_else(|| AppError::NotFound("no workspace".to_string()))
}

/// 폴더 하나의 유효 제외 표식 `(검색, AI)` — 자기 OR 부모. 폴더가 없으면 `None`. 행 단위 호출자(게이트·계획·수동 정돈)가 쓴다.
/// 집합을 거르는 쿼리는 [`not_excluded_by_parent!`] 를 쓴다(같은 정의).
pub fn effective_exclusions(conn: &Connection, folder_id: &str) -> AppResult<Option<(bool, bool)>> {
    conn.query_row(
        "SELECT f.search_excluded OR COALESCE(p.search_excluded, 0) OR COALESCE(g.search_excluded, 0), f.ai_excluded OR COALESCE(p.ai_excluded, 0) OR COALESCE(g.ai_excluded, 0)
         FROM folders f LEFT JOIN folders p ON p.id = f.parent_id LEFT JOIN folders g ON g.id = p.parent_id WHERE f.id = ?1",
        [folder_id],
        |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, i64>(1)? != 0)),
    )
    .optional()
    .map_err(dberr)
}

/// 사용자가 고른 폴더 범위 = 고른 폴더 + 그 하위 폴더(PLAN-2026-10-29-subfolders 0-6). 입력 순서를 지키고 중복을 뺀다. **하위 폴더를 펼치는 SQL 은 여기 한 곳**이다 —
/// `note_query(include_children)`·폴더 정돈 스캔이 이 함수를 지난다. 트리 적재는 부르지 않는다(트리는 하위 폴더를 따로 펼친다).
pub fn with_children(conn: &Connection, ids: &[String]) -> AppResult<Vec<String>> {
    let mut out: Vec<String> = Vec::with_capacity(ids.len());
    for id in ids {
        if !out.contains(id) {
            out.push(id.clone());
        }
    }
    // SQLite 바인드 상한(기본 32766)과 거리를 둔다 — 한 번에 500개씩.
    for chunk in ids.chunks(500) {
        // 하위 폴더와 그 하위 폴더(묶음 안 깊이 2, V128) — 같은 자리표시를 두 번 쓴다(?1..?N).
        let ph = (1..=chunk.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(",");
        let mut stmt = conn
            .prepare(&format!(
                "SELECT c.id FROM folders c LEFT JOIN folders p ON p.id = c.parent_id WHERE c.parent_id IN ({ph}) OR p.parent_id IN ({ph}) ORDER BY c.position, c.created_at"
            ))
            .map_err(dberr)?;
        let kids: Vec<String> = stmt
            .query_map(rusqlite::params_from_iter(chunk.iter()), |r| r.get(0))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        for k in kids {
            if !out.contains(&k) {
                out.push(k);
            }
        }
    }
    Ok(out)
}

/// 폴더 정돈이 읽을 범위 — [`with_children`] 에서 **AI 제외(유효값)인 폴더를 뺀** 것. 부모가 AI 제외면 하위 폴더도 전부 빠져 빈 목록이다.
pub fn ai_scope(conn: &Connection, folder_id: &str) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    for id in with_children(conn, &[folder_id.to_string()])? {
        if effective_exclusions(conn, &id)?.is_some_and(|(_, ai)| !ai) {
            out.push(id);
        }
    }
    Ok(out)
}

/// 폴더 행 SELECT 한 곳 — `load_folder`·`folder_rows` 가 함께 쓴다. `effective_*` 는 [`effective_exclusions`] 와 같은 식(자기 OR 부모)이라
/// 프런트가 상속을 다시 계산하지 않는다.
const FOLDER_SELECT: &str = "SELECT f.id, f.workspace_id, f.name, f.position, f.is_open, f.color_hue, f.icon, f.rules,
        f.search_excluded, f.ai_excluded, f.auto_role, f.parent_id,
        (SELECT COUNT(*) FROM notes n WHERE n.folder_id = f.id),
        COALESCE((SELECT json_extract(bs.value, '$') FROM workspace_settings bs WHERE bs.workspace_id = f.workspace_id AND bs.key = 'brain_folder_id') = f.id, 0),
        f.search_excluded OR COALESCE(p.search_excluded, 0) OR COALESCE(g.search_excluded, 0), f.ai_excluded OR COALESCE(p.ai_excluded, 0) OR COALESCE(g.ai_excluded, 0)
     FROM folders f LEFT JOIN folders p ON p.id = f.parent_id LEFT JOIN folders g ON g.id = p.parent_id";

fn map_folder(r: &rusqlite::Row) -> rusqlite::Result<Folder> {
    Ok(Folder {
        id: r.get(0)?,
        workspace_id: r.get(1)?,
        name: r.get(2)?,
        position: r.get(3)?,
        is_open: r.get::<_, i64>(4)? != 0,
        color_hue: r.get(5)?,
        icon: r.get(6)?,
        rules: r.get(7)?,
        search_excluded: r.get::<_, i64>(8)? != 0,
        ai_excluded: r.get::<_, i64>(9)? != 0,
        auto_role: r.get(10)?,
        parent_id: r.get(11)?,
        note_count: r.get(12)?,
        brain_bundle: r.get::<_, i64>(13)? != 0,
        effective_search_excluded: r.get::<_, i64>(14)? != 0,
        effective_ai_excluded: r.get::<_, i64>(15)? != 0,
    })
}

fn load_folder(conn: &Connection, id: &str) -> AppResult<Folder> {
    conn.query_row(&format!("{FOLDER_SELECT} WHERE f.id = ?1"), [id], map_folder)
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| AppError::NotFound(format!("folder not found: {id}")))
}

/// 트리용 경량 요약 (docs/SCALABILITY.md Phase 1 B안).
///
/// `tag_names` / `has_image` 는 **채우지 않는다** (`[]` / `false`). 태그 필터·칩 카운트는
/// [`note_tags_index`] 로, 단일 노트의 이미지 여부는 `attachments::has_image_for_note` 로,
/// 검색/related 처럼 무거운 필드가 진짜로 필요한 경로는 `notes::note_summaries_map` 배치로
/// 가져온다. 예전에 여기서 워크스페이스 전체 태그 조인 + attachments 스캔을 매 loadTree 마다
/// 지불해 100k 에서 ~1.8s 가 나왔다.
/// Scale: 기동 첫 페인트용 — 폴더 행과 노트 개수만. 노트 행은 한 건도 실어 보내지 않는다.
/// 10만 노트 실측에서 이 쿼리는 9.5ms (커버링 인덱스 idx_notes_folder 로 카운트) 인 반면,
/// list() 는 10만 요약을 만들어 내느라 727ms + 직렬화 324ms(25MB) 가 든다 — 그 비용은 반환
/// 행 수에 정비례하므로 첫 페인트가 코퍼스에 묶이지 않으려면 아예 보내지 않는 수밖에 없다.
/// 노트 본문 목록은 첫 페인트 이후 list() 로 이어서 받는다(프론트 loadTree 참고).
pub fn list_meta(conn: &Connection, workspace_id: Option<String>) -> AppResult<FolderList> {
    let ws = match workspace_id {
        Some(w) => w,
        None => active_workspace_id(conn)?,
    };
    let folders = folder_rows(conn, &ws)?;
    // 폴더별 빈 목록으로 채운다 — 프론트가 키 존재를 전제로 하는 자리를 그대로 유지하려는 것.
    let mut notes_by_folder: HashMap<String, Vec<NoteSummary>> = HashMap::new();
    for folder in &folders {
        notes_by_folder.insert(folder.id.clone(), Vec::new());
    }
    Ok(FolderList {
        folders,
        notes_by_folder,
    })
}

/// 폴더 행 + 노트 개수. list() 와 list_meta() 가 공유한다.
/// W7-f: 이 note_count 서브쿼리는 deleted_at 도 걸지 않는 기존 동작(휴지통 노트도 세는 것으로
/// 보임) — 그 기존 관례를 건드리지 않고 archived_at 도 나란히 안 건다. list()의 notes_by_folder
/// (트리에 실제로 그리는 목록)만 두 컬럼 모두 필터한다.
fn folder_rows(conn: &Connection, ws: &str) -> AppResult<Vec<Folder>> {
    let mut stmt = conn
        .prepare(&format!("{FOLDER_SELECT} WHERE f.workspace_id = ?1 ORDER BY f.position, f.created_at"))
        .map_err(dberr)?;
    let out: Vec<Folder> = stmt.query_map([ws], map_folder).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    Ok(out)
}

pub fn list(conn: &Connection, workspace_id: Option<String>) -> AppResult<FolderList> {
    let ws = match workspace_id {
        Some(w) => w,
        None => active_workspace_id(conn)?,
    };
    let folders = folder_rows(conn, &ws)?;

    // Trash: 휴지통 노트는 트리에서 숨긴다. 경량 필드만 SELECT — 태그/이미지 조인 없음.
    // W7-f: 아카이브 노트도 트리에서 숨긴다("보이지 않지만 찾으면 나온다" — search_notes는 계속
    // 반환).
    let cols = summary_cols("n");
    let mut notes_stmt = conn.prepare(&format!(
        "SELECT {cols}
         FROM notes n JOIN folders f ON f.id=n.folder_id
         WHERE f.workspace_id=?1 AND n.deleted_at IS NULL AND n.archived_at IS NULL
         ORDER BY n.folder_id, n.year, n.created_at"
    )).map_err(dberr)?;

    let mut notes_by_folder: HashMap<String, Vec<NoteSummary>> = HashMap::new();
    for folder in &folders {
        notes_by_folder.insert(folder.id.clone(), Vec::new());
    }

    let notes_rows = notes_stmt.query_map([&ws], map_summary_base).map_err(dberr)?;

    for row in notes_rows {
        // 경량 트리 경로 — 파생 필드(has_image/tag_names/region_names)는 map_summary_base 가
        // 비워 둔 그대로 둔다. models.rs 주석대로 note_query/note_summaries_map 만 채운다.
        let summary = row.map_err(dberr)?;
        notes_by_folder.entry(summary.folder_id.clone()).or_default().push(summary);
    }

    Ok(FolderList {
        folders,
        notes_by_folder,
    })
}

/// 워크스페이스 노트 → 태그명 목록. `folder_list` 경량 로드 후 태그 필터/칩용으로 별도 호출.
/// 휴지통 노트는 제외. 각 노트 내부 태그 순서는 `t.name COLLATE NOCASE` 오름차순
/// (`notes::note_summary` / `note_summaries_map` 과 동일).
/// W7-f: 아카이브 노트는 일부러 제외하지 않는다 — 유일한 소비처(folder_list 트리 하이드레이션)는
/// 애초에 아카이브 노트를 보여준 적이 없어 무해하다. 단, note_query.rs:134 주석대로 이 함수는
/// note_query 의 태그 하이드레이션에도 쓰이므로, 나중에 `include_archived=true` 축을 실제로
/// 소비하는 화면이 생기면 그 화면에서 아카이브 노트의 태그가 비어 보일 수 있다(휴지통 노트도
/// 이미 같은 제약).
pub fn note_tags_index(
    conn: &Connection,
    workspace_id: Option<String>,
) -> AppResult<HashMap<String, Vec<String>>> {
    let ws = match workspace_id {
        Some(w) => w,
        None => active_workspace_id(conn)?,
    };
    let mut tags_stmt = conn
        .prepare(
            "SELECT nt.note_id, t.name FROM note_tags nt
             JOIN tags t ON t.id = nt.tag_id
             JOIN notes n ON n.id = nt.note_id
             JOIN folders f ON f.id = n.folder_id
             WHERE f.workspace_id = ?1 AND n.deleted_at IS NULL
             ORDER BY t.name COLLATE NOCASE",
        )
        .map_err(dberr)?;
    let mut note_tags: HashMap<String, Vec<String>> = HashMap::new();
    let tags_rows = tags_stmt
        .query_map([&ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(dberr)?;
    for row in tags_rows {
        let (note_id, tag_name) = row.map_err(dberr)?;
        note_tags.entry(note_id).or_default().push(tag_name);
    }
    Ok(note_tags)
}

/// `parent_id` = 하위 폴더로 만들 때의 부모(깊이 1·같은 노트북 — DB 트리거가 지키고 위반은 VALIDATION).
pub fn create(
    conn: &Connection,
    name: &str,
    workspace_id: Option<String>,
    color_hue: Option<i64>,
    icon: Option<String>,
    rules: Option<String>,
    parent_id: Option<String>,
) -> AppResult<Folder> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("folder name is empty".to_string()));
    }
    if let Some(h) = color_hue {
        if !(0..=359).contains(&h) {
            return Err(AppError::Validation(format!(
                "color_hue out of range (0..359): {h}"
            )));
        }
    }
    let icon = normalize_folder_icon(icon);
    let rules = normalize_folder_rules(rules)?;
    let ws = match workspace_id {
        Some(w) => w,
        None => active_workspace_id(conn)?,
    };
    guard_brain_bundle(conn, &ws, None, parent_id.as_deref())?;
    let next_pos: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM folders WHERE workspace_id=?1",
            [&ws],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    let id = new_id();
    conn.execute(
        "INSERT INTO folders(id, workspace_id, name, position, is_open, created_at, color_hue, icon, rules, parent_id)
         VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9)",
        params![id, ws, name, next_pos, now_iso(), color_hue, icon, rules, parent_id],
    )
    .map_err(dberr)?;
    load_folder(conn, &id)
}

fn normalize_folder_icon(icon: Option<String>) -> Option<String> {
    icon.and_then(|s| {
        let t = s.trim();
        if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        }
    })
}

/// 동기화(beta) 모바일 POST /api/v1/notes 전용 — 데스크톱 stores/notes.ts::ensureInboxId 의 서버측
/// 대응(같은 규약: settings 키 `inbox_<workspace_id>`에 폴더 id 영속, 없거나 가리키는 폴더가 이미
/// 지워졌으면 "Inbox" 폴더를 새로 만들어 채운다). 데스크톱이 켜져 있는 동안 모바일에서 노트를
/// 만들 수 있어야 하므로 프론트 IPC 왕복 없이 같은 결과를 Rust 쪽에서 재현한다 — 새 코드 경로가
/// 아니라 같은 규약의 서버측 미러.
pub fn ensure_inbox_folder_id(conn: &mut Connection, workspace_id: &str) -> AppResult<String> {
    let settings = crate::repo::settings::get_all(conn)?;
    let key = format!("inbox_{workspace_id}");
    if let Some(id) = settings.get(&key).and_then(|v| v.as_str()) {
        let exists: bool = conn
            .query_row("SELECT 1 FROM folders WHERE id=?1", [id], |_| Ok(true))
            .optional()
            .map_err(dberr)?
            .unwrap_or(false);
        if exists {
            return Ok(id.to_string());
        }
    }
    let folder = create(conn, "Inbox", Some(workspace_id.to_string()), None, None, None, None)?;
    let mut entries = std::collections::BTreeMap::new();
    entries.insert(key, serde_json::Value::String(folder.id.clone()));
    crate::repo::settings::set(conn, &entries)?;
    Ok(folder.id)
}

/// 이름으로 찾거나 없으면 만든다 — `ensure_inbox_folder_id`와 같은 자세지만 settings 키가 아니라
/// **정확한 이름 일치**로 찾는다(PLAN-2026-09-04-local-import §W7: 로컬 가져오기 1클릭 등록이
/// "수집 — AI 대화"/"수집 — 브라우징" 같은 평평한 고정 폴더를 재사용/생성하는 데 쓴다). 폴더에는
/// deleted_at이 없으므로(specs/db/schemas/folders.sql) 소프트 삭제 필터는 필요 없다 — 같은
/// 워크스페이스에 그 이름의 폴더가 있으면 그대로, 없으면 새로 만든다.
pub fn ensure_named_folder_id(conn: &mut Connection, workspace_id: &str, name: &str) -> AppResult<String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM folders WHERE workspace_id=?1 AND name=?2 ORDER BY created_at LIMIT 1",
            params![workspace_id, name],
            |r| r.get(0),
        )
        .optional()
        .map_err(dberr)?;
    if let Some(id) = existing {
        return Ok(id);
    }
    let folder = create(conn, name, Some(workspace_id.to_string()), None, None, None, None)?;
    // 새로 만드는 수집 폴더는 검색에서 기본 제외한다("수집 — AI 대화"/"수집 — 브라우징"이 하루치
    // 방문/프롬프트 노트를 계속 append하는 소음성 폴더라 일반 검색 결과를 채우면 소음이 된다) —
    // 기존 폴더(위 existing 분기)는 절대 건드리지 않는다: 사용자가 폴더 UI에서 직접 검색 포함으로
    // 되돌렸다면 이후 이 함수가 다시 찾아써도 그 선택을 존중해야 한다.
    // AI 대화 폴더는 사용자가 AI 에게 한 말(비밀·사생활이 섞이기 쉽다)이라 AI 에서도 기본 제외한다(R12) — 정돈·분류·플랜 후보에서 빠진다.
    // 기존 폴더는 위 existing 분기에서 이미 반환했으므로 사용자가 푼 선택은 건드리지 않는다.
    let ai_excluded = name == crate::collect::detect::PROMPTS_FOLDER_NAME;
    set_exclusions(conn, &folder.id, true, ai_excluded)?;
    Ok(folder.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap(); // 프로덕션과 같게 — 노트북 삭제 CASCADE·FK 검증
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute(
            "INSERT INTO workspaces(id, name, created_at) VALUES ('ws1', 'ws', ?1)",
            params![now_iso()],
        )
        .unwrap();
        conn
    }

    #[test]
    fn ensure_named_folder_id_finds_by_exact_name_or_creates_it() {
        let mut conn = test_conn();
        let id1 = ensure_named_folder_id(&mut conn, "ws1", "수집 — AI 대화").unwrap();
        let (name, search_excluded): (String, i64) = conn
            .query_row("SELECT name, search_excluded FROM folders WHERE id=?1", [&id1], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(name, "수집 — AI 대화");
        assert_eq!(search_excluded, 1, "a newly created collect folder starts search-excluded");
        let ai_excluded: i64 = conn.query_row("SELECT ai_excluded FROM folders WHERE id=?1", [&id1], |r| r.get(0)).unwrap();
        assert_eq!(ai_excluded, 1, "R12: the AI-chat collect folder starts AI-excluded");

        let id2 = ensure_named_folder_id(&mut conn, "ws1", "수집 — AI 대화").unwrap();
        assert_eq!(id1, id2, "an existing folder with the exact name must be reused, not duplicated");

        let id3 = ensure_named_folder_id(&mut conn, "ws1", "수집 — 브라우징").unwrap();
        assert_ne!(id1, id3, "a different name creates a different folder");
        let browsing_ai: i64 = conn.query_row("SELECT ai_excluded FROM folders WHERE id=?1", [&id3], |r| r.get(0)).unwrap();
        assert_eq!(browsing_ai, 0, "other collect folders are not AI-excluded by default");
    }

    /// 사용자가 폴더 UI에서 검색 포함으로 되돌린 뒤(§search_excluded 기본값 결정), 같은 이름으로
    /// ensure_named_folder_id가 다시 호출돼도(예: 프리셋 재실행) 그 선택을 덮어쓰지 않는다.
    #[test]
    fn ensure_named_folder_id_does_not_re_exclude_a_folder_the_user_re_included_in_search() {
        let mut conn = test_conn();
        let id = ensure_named_folder_id(&mut conn, "ws1", "수집 — AI 대화").unwrap();
        set_exclusions(&mut conn, &id, false, false).unwrap();

        let id2 = ensure_named_folder_id(&mut conn, "ws1", "수집 — AI 대화").unwrap();
        assert_eq!(id, id2);
        let search_excluded: i64 =
            conn.query_row("SELECT search_excluded FROM folders WHERE id=?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(search_excluded, 0, "an existing folder found by name must not be re-excluded");
    }

    // ── 하위 폴더(1단 중첩, PLAN-2026-10-29-subfolders S1) ──

    fn mk(conn: &Connection, name: &str, parent: Option<&str>) -> Folder {
        create(conn, name, Some("ws1".into()), None, None, None, parent.map(String::from)).unwrap()
    }

    fn nesting_err(r: AppResult<Folder>) -> String {
        match r {
            Err(AppError::Validation(m)) => {
                assert!(m.contains("folder_nesting:"), "트리거 위반은 folder_nesting: 접두를 단 VALIDATION 이다: {m}");
                m
            }
            other => panic!("VALIDATION(folder_nesting) 이어야 한다: {other:?}"),
        }
    }

    #[test]
    fn create_with_parent_makes_a_subfolder_and_lists_carry_parent_id() {
        let conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        assert_eq!(p.parent_id, None);
        assert_eq!(c.parent_id.as_deref(), Some(p.id.as_str()));
        for list in [list(&conn, Some("ws1".into())).unwrap(), list_meta(&conn, Some("ws1".into())).unwrap()] {
            let got = list.folders.iter().find(|f| f.id == c.id).unwrap();
            assert_eq!(got.parent_id.as_deref(), Some(p.id.as_str()));
            assert_eq!(list.folders.iter().find(|f| f.id == p.id).unwrap().parent_id, None);
        }
    }

    #[test]
    fn siblings_come_out_in_position_order() {
        let conn = test_conn();
        let p = mk(&conn, "부모", None);
        let a = mk(&conn, "a", Some(&p.id));
        let b = mk(&conn, "b", Some(&p.id));
        conn.execute("UPDATE folders SET position=100 WHERE id=?1", [&a.id]).unwrap();
        conn.execute("UPDATE folders SET position=5 WHERE id=?1", [&b.id]).unwrap();
        let names: Vec<String> = list_meta(&conn, Some("ws1".into()))
            .unwrap()
            .folders
            .into_iter()
            .filter(|f| f.parent_id.as_deref() == Some(p.id.as_str()))
            .map(|f| f.name)
            .collect();
        assert_eq!(names, vec!["b", "a"]);
    }

    /// 트리거 ① — 자기 자신이 부모일 수 없다(INSERT 로도 UPDATE 로도).
    #[test]
    fn nesting_rule_1_a_folder_cannot_be_its_own_parent() {
        let conn = test_conn();
        let f = mk(&conn, "혼자", None);
        nesting_err(set_parent(&conn, &f.id, Some(&f.id)));
        let e = conn
            .execute("INSERT INTO folders(id, workspace_id, name, position, created_at, parent_id) VALUES ('self1','ws1','x',0,'t','self1')", [])
            .unwrap_err();
        assert!(e.to_string().contains("folder_nesting:"));
        assert_eq!(load_folder(&conn, &f.id).unwrap().parent_id, None);
    }

    /// 트리거 ② — 부모는 최상위여야 한다(깊이 1).
    #[test]
    fn nesting_rule_2_depth_is_one() {
        let conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        let other = mk(&conn, "다른", None);
        nesting_err(create(&conn, "손자", Some("ws1".into()), None, None, None, Some(c.id.clone())));
        nesting_err(set_parent(&conn, &other.id, Some(&c.id)));
        assert_eq!(load_folder(&conn, &other.id).unwrap().parent_id, None);
    }

    /// 트리거 ③ — 다른 노트북의 폴더는 부모가 될 수 없다.
    #[test]
    fn nesting_rule_3_parent_must_be_in_the_same_notebook() {
        let conn = test_conn();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('ws2','b',?1)", params![now_iso()]).unwrap();
        let foreign = create(&conn, "남의 폴더", Some("ws2".into()), None, None, None, None).unwrap();
        let mine = mk(&conn, "내 폴더", None);
        nesting_err(create(&conn, "x", Some("ws1".into()), None, None, None, Some(foreign.id.clone())));
        nesting_err(set_parent(&conn, &mine.id, Some(&foreign.id)));
        // 노트북을 바꾸는 UPDATE 도 같은 규칙에 걸린다.
        let child = mk(&conn, "자식", Some(&mine.id));
        let e = conn.execute("UPDATE folders SET workspace_id='ws2' WHERE id=?1", [&child.id]).unwrap_err();
        assert!(e.to_string().contains("folder_nesting:"));
        assert_eq!(load_folder(&conn, &child.id).unwrap().workspace_id, "ws1");
    }

    /// 트리거 ④ — 자식이 있는 폴더는 남의 자식이 될 수 없다.
    #[test]
    fn nesting_rule_4_a_folder_with_subfolders_cannot_become_a_subfolder() {
        let conn = test_conn();
        let p = mk(&conn, "부모", None);
        mk(&conn, "자식", Some(&p.id));
        let other = mk(&conn, "다른", None);
        nesting_err(set_parent(&conn, &p.id, Some(&other.id)));
        assert_eq!(load_folder(&conn, &p.id).unwrap().parent_id, None);
    }

    #[test]
    fn nesting_violations_never_leave_a_row_behind() {
        let conn = test_conn();
        let before: i64 = conn.query_row("SELECT COUNT(*) FROM folders", [], |r| r.get(0)).unwrap();
        nesting_err(create(&conn, "유령", Some("ws1".into()), None, None, None, Some("no-such".into())));
        let after: i64 = conn.query_row("SELECT COUNT(*) FROM folders", [], |r| r.get(0)).unwrap();
        assert_eq!(before, after);
    }

    #[test]
    fn set_parent_moves_in_and_out_and_stamps_updated_at() {
        let conn = test_conn();
        let p = mk(&conn, "부모", None);
        let f = mk(&conn, "폴더", None);
        conn.execute("UPDATE folders SET updated_at='2000-01-01T00:00:00Z' WHERE id=?1", [&f.id]).unwrap();

        let moved = set_parent(&conn, &f.id, Some(&p.id)).unwrap();
        assert_eq!(moved.parent_id.as_deref(), Some(p.id.as_str()));
        let stamp: String = conn.query_row("SELECT updated_at FROM folders WHERE id=?1", [&f.id], |r| r.get(0)).unwrap();
        assert_ne!(stamp, "2000-01-01T00:00:00Z", "parent_id 변경은 updated_at 을 찍는다(동기화가 이 칸으로 본다)");

        conn.execute("UPDATE folders SET updated_at='2000-01-01T00:00:00Z' WHERE id=?1", [&f.id]).unwrap();
        let out = set_parent(&conn, &f.id, None).unwrap();
        assert_eq!(out.parent_id, None);
        let stamp: String = conn.query_row("SELECT updated_at FROM folders WHERE id=?1", [&f.id], |r| r.get(0)).unwrap();
        assert_ne!(stamp, "2000-01-01T00:00:00Z");

        // 같은 부모로 다시 부르면 아무것도 안 바꾼다.
        conn.execute("UPDATE folders SET updated_at='2000-01-01T00:00:00Z' WHERE id=?1", [&f.id]).unwrap();
        set_parent(&conn, &f.id, None).unwrap();
        let stamp: String = conn.query_row("SELECT updated_at FROM folders WHERE id=?1", [&f.id], |r| r.get(0)).unwrap();
        assert_eq!(stamp, "2000-01-01T00:00:00Z");
    }

    #[test]
    fn set_parent_on_a_missing_folder_is_not_found() {
        let conn = test_conn();
        assert!(matches!(set_parent(&conn, "nope", None), Err(AppError::NotFound(_))));
    }

    #[test]
    fn delete_refuses_a_folder_that_has_subfolders_and_leaves_its_notes() {
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        conn.execute(
            "INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('n1', ?1, 't', 2026, 't', 't')",
            [&p.id],
        )
        .unwrap();
        let tmp = std::env::temp_dir();
        match delete(&mut conn, &tmp, &p.id) {
            Err(AppError::Validation(m)) => assert!(m.contains("subfolders"), "{m}"),
            other => panic!("VALIDATION 이어야 한다: {other:?}"),
        }
        let notes: i64 = conn.query_row("SELECT COUNT(*) FROM notes WHERE id='n1'", [], |r| r.get(0)).unwrap();
        assert_eq!(notes, 1, "거부는 노트를 지우기 전에 일어난다");
        // 하위 폴더를 비우면(밖으로 빼면) 지워진다.
        set_parent(&conn, &c.id, None).unwrap();
        assert_eq!(delete(&mut conn, &tmp, &p.id).unwrap(), 1);
    }

    #[test]
    fn deleting_a_subfolder_leaves_the_parent_and_deleting_the_notebook_removes_both() {
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        delete(&mut conn, &std::env::temp_dir(), &c.id).unwrap();
        assert!(load_folder(&conn, &p.id).is_ok());
        mk(&conn, "자식2", Some(&p.id));
        conn.execute("DELETE FROM workspaces WHERE id='ws1'", []).unwrap();
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM folders WHERE workspace_id='ws1'", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0, "노트북 통째 삭제는 부모·자식을 한 문장에서 함께 지운다");
    }

    // ── S2: 범위·상속 (PLAN-2026-10-29-subfolders 0-6·0-7) ──

    fn note_in(conn: &mut Connection, folder: &str, title: &str) -> String {
        crate::repo::notes::create(conn, folder, Some(title.into()), Some(2026)).unwrap().note.id
    }

    #[test]
    fn with_children_expands_one_level_keeps_order_and_dedupes() {
        let conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c1 = mk(&conn, "c1", Some(&p.id));
        let c2 = mk(&conn, "c2", Some(&p.id));
        let lone = mk(&conn, "혼자", None);
        assert_eq!(with_children(&conn, &[p.id.clone()]).unwrap(), vec![p.id.clone(), c1.id.clone(), c2.id.clone()]);
        assert_eq!(with_children(&conn, &[c1.id.clone()]).unwrap(), vec![c1.id.clone()], "하위 폴더를 고르면 자기뿐");
        assert_eq!(
            with_children(&conn, &[lone.id.clone(), p.id.clone(), c1.id.clone()]).unwrap(),
            vec![lone.id.clone(), p.id.clone(), c1.id.clone(), c2.id.clone()],
            "입력 순서 유지 · 이미 든 폴더는 한 번만"
        );
        assert!(with_children(&conn, &[]).unwrap().is_empty());
    }

    #[test]
    fn exclusions_are_inherited_from_the_parent_but_rules_are_not() {
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        assert_eq!(effective_exclusions(&conn, &c.id).unwrap(), Some((false, false)));
        set_exclusions(&mut conn, &p.id, true, true).unwrap();
        assert_eq!(effective_exclusions(&conn, &c.id).unwrap(), Some((true, true)), "자기 OR 부모");
        assert!(!load_folder(&conn, &c.id).unwrap().ai_excluded, "상속은 읽을 때 접는다 — 자식 행의 칸은 그대로");
        // 화면이 상속을 다시 계산하지 않게 folder_list 행이 유효값을 싣는다.
        let row = list_meta(&conn, Some("ws1".into())).unwrap().folders.into_iter().find(|f| f.id == c.id).unwrap();
        assert!(row.effective_ai_excluded && row.effective_search_excluded && !row.ai_excluded);
        // 하위만 제외면 부모는 그대로.
        set_exclusions(&mut conn, &p.id, false, false).unwrap();
        set_exclusions(&mut conn, &c.id, true, true).unwrap();
        assert_eq!(effective_exclusions(&conn, &p.id).unwrap(), Some((false, false)));
        assert_eq!(effective_exclusions(&conn, "nope").unwrap(), None);
        // 지침은 상속하지 않는다 — 부모의 rules 로 자식이 Rules 역할이 되지 않는다.
        set_exclusions(&mut conn, &c.id, false, false).unwrap();
        set_rules(&mut conn, &p.id, Some("부모 지침".into())).unwrap();
        use crate::repo::ai::gate::{folder_role, Role};
        assert_eq!(folder_role(&conn, &p.id).unwrap(), Some(Role::Rules));
        assert_eq!(folder_role(&conn, &c.id).unwrap(), None);
    }

    #[test]
    fn ai_gate_denies_the_whole_subtree_of_an_ai_excluded_parent() {
        use crate::repo::ai::gate::{folder_allows, folder_role, is_ai_excluded, ActionKind};
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        set_rules(&mut conn, &c.id, Some("자식 지침".into())).unwrap();
        assert!(folder_allows(&conn, &c.id, ActionKind::MoveIn).unwrap());
        set_exclusions(&mut conn, &p.id, false, true).unwrap();
        assert!(is_ai_excluded(&conn, &c.id).unwrap());
        assert_eq!(folder_role(&conn, &c.id).unwrap(), None);
        assert!(!folder_allows(&conn, &c.id, ActionKind::MoveIn).unwrap());
        // 부모 제외 아래의 하위 폴더에는 역할도 줄 수 없다.
        let e = set_auto_role(&conn, &c.id, Some("material")).unwrap_err();
        assert!(matches!(e, AppError::Validation(_)));
    }

    /// AI 제외 판정의 한 관문(감사 2026-11-09 D5) — 폴더를 못 찾으면 제외(프라이버시 쪽), 그리고 집합 SQL(`TIDY_ELIGIBLE_SQL`)이 같은 정의를 쓴다.
    #[test]
    fn ai_exclusion_gate_treats_a_missing_folder_as_excluded_and_matches_the_tidy_sql() {
        use crate::repo::ai::gate::is_ai_excluded;
        let mut conn = test_conn();
        assert!(is_ai_excluded(&conn, "no-such-folder").unwrap(), "없는 폴더 = 제외");
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        let x = mk(&conn, "평범", None);
        let (np, nc, nx) = (note_in(&mut conn, &p.id, "p"), note_in(&mut conn, &c.id, "c"), note_in(&mut conn, &x.id, "x"));
        set_exclusions(&mut conn, &p.id, false, true).unwrap();
        let mut eligible: Vec<String> = conn
            .prepare(&format!("SELECT n.id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE {}", crate::repo::automation::brain::TIDY_ELIGIBLE_SQL))
            .unwrap()
            .query_map(params!["ws1", "no-automation"], |r| r.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        eligible.sort();
        assert_eq!(eligible, vec![nx.clone()], "부모가 제외면 자식 노트도 정돈 대상이 아니다");
        for (folder, note) in [(&p.id, &np), (&c.id, &nc), (&x.id, &nx)] {
            assert_eq!(!is_ai_excluded(&conn, folder).unwrap(), eligible.contains(note), "SQL 판정과 함수 판정이 같다");
        }
    }

    /// 부모 AI 제외가 역할 폴더를 조용히 멈추지 않는다 — 켜기·옮기기(set_parent·move_to) 모두 `folder_ai_role:` VALIDATION.
    #[test]
    fn ai_exclusion_and_role_folders_reject_each_other_in_every_direction() {
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        set_auto_role(&conn, &c.id, Some("source")).unwrap();
        let ai_role = |r: AppResult<Folder>| matches!(r, Err(AppError::Validation(m)) if m.starts_with("folder_ai_role:"));
        assert!(ai_role(set_exclusions(&mut conn, &p.id, false, true)), "하위 역할 폴더가 있는 부모");
        assert!(ai_role(set_exclusions(&mut conn, &c.id, false, true)), "역할 폴더 자신");
        set_exclusions(&mut conn, &p.id, true, false).unwrap(); // 검색만은 된다
        // 역할 폴더를 AI 제외 폴더 아래로 넣기.
        set_parent(&conn, &c.id, None).unwrap();
        let x = mk(&conn, "제외", None);
        set_exclusions(&mut conn, &x.id, false, true).unwrap();
        assert!(ai_role(set_parent(&conn, &c.id, Some(&x.id))));
        assert!(ai_role(move_to(&mut conn, &c.id, Some(&x.id), None)));
        assert_eq!(load_folder(&conn, &c.id).unwrap().parent_id, None);
        // 이미 제외+역할인 옛 데이터도 검색 칸은 바꿀 수 있다(켤 때만 본다).
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&c.id]).unwrap();
        set_exclusions(&mut conn, &c.id, true, true).unwrap();
    }

    #[test]
    fn search_skips_subfolders_of_a_search_excluded_parent_only() {
        use crate::repo::search::{search, FULL_SPAN_FROM, FULL_SPAN_TO};
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        let np = note_in(&mut conn, &p.id, "하위상속마커 부모노트");
        let nc = note_in(&mut conn, &c.id, "하위상속마커 자식노트");
        let ids = |conn: &Connection| -> Vec<String> {
            search(conn, "하위상속마커", Some(FULL_SPAN_FROM), Some(FULL_SPAN_TO), Some("ws1".into()), None)
                .unwrap()
                .results
                .into_iter()
                .map(|n| n.id)
                .collect()
        };
        let all = ids(&conn);
        assert!(all.contains(&np) && all.contains(&nc));
        set_exclusions(&mut conn, &p.id, true, false).unwrap();
        let got = ids(&conn);
        assert!(!got.contains(&np) && !got.contains(&nc), "부모를 검색 제외하면 하위 노트도 빠진다");
        // 하위만 제외면 부모는 그대로.
        set_exclusions(&mut conn, &p.id, false, false).unwrap();
        set_exclusions(&mut conn, &c.id, true, false).unwrap();
        let got = ids(&conn);
        assert!(got.contains(&np) && !got.contains(&nc));
    }

    #[test]
    fn question_search_and_quote_pool_follow_the_same_inheritance() {
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        let nc = note_in(&mut conn, &c.id, "부산 여행 준비");
        conn.execute(
            "UPDATE sections SET body_md = ?1 WHERE note_id = ?2",
            params!["부산 여행 준비물을 정리한 긴 문장이다 읽을 수 있다", nc],
        )
        .unwrap();
        let hits = |conn: &Connection| crate::repo::question_search::question_hits(conn, "ws1", "부산 여행", 10).unwrap();
        assert!(hits(&conn).iter().any(|n| n.id == nc));
        assert!(crate::repo::briefing::note_quote(&conn, "ws1", None).unwrap().is_some());
        set_exclusions(&mut conn, &p.id, true, false).unwrap();
        assert!(hits(&conn).iter().all(|n| n.id != nc), "부모 검색 제외 → 질문 근거에서도 빠진다");
        assert!(crate::repo::briefing::note_quote(&conn, "ws1", None).unwrap().is_none(), "브리핑 인용도 같은 선");
    }

    #[test]
    fn note_query_expands_children_only_when_asked() {
        use crate::repo::note_query::{query, NoteQuery};
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c = mk(&conn, "자식", Some(&p.id));
        let np = note_in(&mut conn, &p.id, "부모 노트");
        let nc = note_in(&mut conn, &c.id, "자식 노트");
        let q = |folder_ids: Vec<String>, include_children: bool, limit: Option<i64>| NoteQuery {
            workspace_id: Some("ws1".into()),
            folder_ids: Some(folder_ids),
            include_children,
            limit,
            ..Default::default()
        };
        let ids_of = |conn: &Connection, include_children: bool, folder: &str| -> Vec<String> {
            query(conn, q(vec![folder.into()], include_children, None)).unwrap().notes.into_iter().map(|n| n.id).collect()
        };
        // 트리 적재와 같은 호출(기본)은 하위 노트를 섞지 않는다 — 회귀 방지.
        assert_eq!(ids_of(&conn, false, &p.id), vec![np.clone()]);
        let both = ids_of(&conn, true, &p.id);
        assert!(both.contains(&np) && both.contains(&nc) && both.len() == 2);
        assert_eq!(ids_of(&conn, true, &c.id), vec![nc.clone()], "하위 폴더를 고르면 자기 노트뿐");
        let total = query(&conn, q(vec![p.id.clone()], true, Some(0))).unwrap().total;
        assert_eq!(total, 2, "limit 0 의 total 도 펼친 범위로 센다");
        assert_eq!(query(&conn, q(vec![], true, None)).unwrap().total, 0, "folder_ids 가 비면 펼쳐도 빈 결과");
    }

    #[test]
    fn folder_organize_scope_includes_subfolders_and_drops_ai_excluded_ones() {
        use crate::repo::ai::plan::folder::{gather, FolderPlanRequest};
        let mut conn = test_conn();
        let p = mk(&conn, "부모", None);
        let c1 = mk(&conn, "열린 자식", Some(&p.id));
        let c2 = mk(&conn, "닫힌 자식", Some(&p.id));
        let (np, n1, n2) = (note_in(&mut conn, &p.id, "p"), note_in(&mut conn, &c1.id, "c1"), note_in(&mut conn, &c2.id, "c2"));
        let req = |id: &str| FolderPlanRequest { folder_id: id.into(), instruction: None, destinations: None, allowed_kinds: None };
        let ids = |conn: &Connection, id: &str| -> Option<Vec<String>> {
            gather(conn, &req(id)).unwrap().map(|g| {
                let mut v: Vec<String> = g.notes.into_iter().map(|n| n.id).collect();
                v.sort();
                v
            })
        };
        let sorted = |mut v: Vec<String>| {
            v.sort();
            Some(v)
        };
        assert_eq!(ids(&conn, &p.id), sorted(vec![np.clone(), n1.clone(), n2.clone()]));
        // 하위만 AI 제외 → 그 노트만 빠진다.
        set_exclusions(&mut conn, &c2.id, false, true).unwrap();
        assert_eq!(ids(&conn, &p.id), sorted(vec![np.clone(), n1.clone()]));
        // 부모가 AI 제외 → 하위까지 전부 빠져 모델을 부르지 않는다(None). 하위 폴더를 직접 골라도 마찬가지.
        set_exclusions(&mut conn, &p.id, false, true).unwrap();
        assert_eq!(ids(&conn, &p.id), None);
        assert_eq!(ids(&conn, &c1.id), None);
    }

    #[test]
    fn a_role_folder_still_cannot_be_deleted_even_without_subfolders() {
        let mut conn = test_conn();
        let f = mk(&conn, "역할", None);
        set_auto_role(&conn, &f.id, Some("source")).unwrap();
        assert!(matches!(delete(&mut conn, &std::env::temp_dir(), &f.id), Err(AppError::Validation(_))));
    }

    // ── folder_move: 끌어 옮기기 + 노트북 전체 트리 순서 재번호 ──

    /// (id, parent_id, position) — position 순.
    fn tree(conn: &Connection) -> Vec<(String, Option<String>, i64)> {
        let mut stmt = conn.prepare("SELECT name, parent_id, position FROM folders WHERE workspace_id='ws1' ORDER BY position").unwrap();
        let names: HashMap<String, String> = {
            let mut s = conn.prepare("SELECT id, name FROM folders").unwrap();
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|x| x.unwrap()).collect()
        };
        stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get(2)?)))
            .unwrap()
            .map(|x| x.unwrap())
            .map(|(n, p, pos)| (n, p.map(|p| names[&p].clone()), pos))
            .collect()
    }
    fn names(conn: &Connection) -> Vec<String> {
        tree(conn).into_iter().map(|(n, _, _)| n).collect()
    }
    fn stamp_all_old(conn: &Connection) {
        conn.execute("UPDATE folders SET updated_at='2000-01-01T00:00:00Z'", []).unwrap();
    }
    fn stamp(conn: &Connection, id: &str) -> String {
        conn.query_row("SELECT updated_at FROM folders WHERE id=?1", [id], |r| r.get(0)).unwrap()
    }

    #[test]
    fn move_reorders_top_level_and_renumbers_tree_ordered_0_to_n() {
        let mut conn = test_conn();
        let a = mk(&conn, "A", None);
        let b = mk(&conn, "B", None);
        let c = mk(&conn, "C", None);
        let a1 = mk(&conn, "a1", Some(&a.id)); // position = 3 (노트북 최댓값+1) — 트리 순서가 아니다
        move_to(&mut conn, &c.id, None, Some(&a.id)).unwrap();
        assert_eq!(names(&conn), ["C", "A", "a1", "B"], "부모 바로 뒤에 하위 폴더");
        let pos: Vec<i64> = tree(&conn).into_iter().map(|(_, _, p)| p).collect();
        assert_eq!(pos, [0, 1, 2, 3]);
        let _ = (b, a1);
    }

    #[test]
    fn move_into_a_parent_before_a_child_and_out_to_top_level_before_x() {
        let mut conn = test_conn();
        let p = mk(&conn, "P", None);
        let c1 = mk(&conn, "c1", Some(&p.id));
        let x = mk(&conn, "X", None);
        let f = mk(&conn, "F", None);
        let moved = move_to(&mut conn, &f.id, Some(&p.id), Some(&c1.id)).unwrap();
        assert_eq!(moved.parent_id.as_deref(), Some(p.id.as_str()));
        assert_eq!(names(&conn), ["P", "F", "c1", "X"]);

        let out = move_to(&mut conn, &c1.id, None, Some(&p.id)).unwrap();
        assert_eq!(out.parent_id, None);
        assert_eq!(names(&conn), ["c1", "P", "F", "X"]);

        // before_id = None → 새 형제들 맨 뒤
        move_to(&mut conn, &c1.id, Some(&p.id), None).unwrap();
        assert_eq!(names(&conn), ["P", "F", "c1", "X"]);
        let _ = x;
    }

    #[test]
    fn move_rejects_a_before_id_that_is_not_a_sibling_or_is_itself() {
        let mut conn = test_conn();
        let p = mk(&conn, "P", None);
        let c1 = mk(&conn, "c1", Some(&p.id));
        let f = mk(&conn, "F", None);
        let before = names(&conn);
        // c1 은 최상위 형제가 아니다
        assert!(matches!(move_to(&mut conn, &f.id, None, Some(&c1.id)), Err(AppError::Validation(_))));
        // 없는 id
        assert!(matches!(move_to(&mut conn, &f.id, Some(&p.id), Some("nope")), Err(AppError::Validation(_))));
        assert!(matches!(move_to(&mut conn, &f.id, None, Some(&f.id)), Err(AppError::Validation(_))));
        assert_eq!(names(&conn), before);
        assert_eq!(load_folder(&conn, &f.id).unwrap().parent_id, None, "거부는 부모 변경도 되감는다");
    }

    #[test]
    fn move_nesting_violation_is_validation_and_rolls_back() {
        let mut conn = test_conn();
        let p = mk(&conn, "P", None);
        let c1 = mk(&conn, "c1", Some(&p.id));
        let q = mk(&conn, "Q", None);
        let before = tree(&conn);
        nesting_err(move_to(&mut conn, &p.id, Some(&q.id), None)); // 자식 있는 폴더를 안으로
        nesting_err(move_to(&mut conn, &q.id, Some(&c1.id), None)); // 깊이 2
        assert_eq!(tree(&conn), before);
        assert!(matches!(move_to(&mut conn, "nope", None, None), Err(AppError::NotFound(_))));
    }

    #[test]
    fn move_stamps_updated_at_only_on_rows_whose_position_or_parent_changed() {
        let mut conn = test_conn();
        let a = mk(&conn, "A", None);
        let b = mk(&conn, "B", None);
        let c = mk(&conn, "C", None);
        let d = mk(&conn, "D", None);
        stamp_all_old(&conn);
        move_to(&mut conn, &c.id, None, Some(&b.id)).unwrap(); // A C B D
        assert_eq!(names(&conn), ["A", "C", "B", "D"]);
        assert_eq!(stamp(&conn, &a.id), "2000-01-01T00:00:00Z");
        assert_eq!(stamp(&conn, &d.id), "2000-01-01T00:00:00Z");
        assert_ne!(stamp(&conn, &b.id), "2000-01-01T00:00:00Z");
        assert_ne!(stamp(&conn, &c.id), "2000-01-01T00:00:00Z");
    }

    #[test]
    fn move_to_the_same_place_is_a_no_op_even_with_gapped_positions() {
        let mut conn = test_conn();
        let a = mk(&conn, "A", None);
        let b = mk(&conn, "B", None);
        let c = mk(&conn, "C", None);
        conn.execute("UPDATE folders SET position=5 WHERE id=?1", [&b.id]).unwrap();
        conn.execute("UPDATE folders SET position=9 WHERE id=?1", [&c.id]).unwrap();
        stamp_all_old(&conn);
        move_to(&mut conn, &b.id, None, Some(&c.id)).unwrap(); // 이미 C 앞
        move_to(&mut conn, &c.id, None, None).unwrap(); // 이미 맨 뒤
        let pos: Vec<i64> = tree(&conn).into_iter().map(|(_, _, p)| p).collect();
        assert_eq!(pos, [0, 5, 9], "제자리면 재번호도 하지 않는다");
        for f in [&a, &b, &c] {
            assert_eq!(stamp(&conn, &f.id), "2000-01-01T00:00:00Z");
        }
    }
}

pub fn rename(conn: &mut Connection, id: &str, name: &str) -> AppResult<Folder> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("folder name is empty".to_string()));
    }
    let n = conn
        .execute(
            "UPDATE folders SET name=?1, updated_at=?2 WHERE id=?3",
            params![name, now_iso(), id],
        )
        .map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("folder not found: {id}")));
    }
    load_folder(conn, id)
}

pub fn set_open(conn: &mut Connection, id: &str, is_open: bool) -> AppResult<bool> {
    let n = conn
        .execute(
            "UPDATE folders SET is_open=?1, updated_at=?2 WHERE id=?3",
            params![is_open as i64, now_iso(), id],
        )
        .map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("folder not found: {id}")));
    }
    Ok(true)
}

/// 폴더 아이콘 색상 설정 — `color_hue`가 `None`이면 리셋(커스텀 색상 제거).
/// `Some`이면 0..359 범위여야 한다(DB CHECK 와 동일 규칙을 커맨드 레이어에서도 검증해
/// DB 에러 대신 명확한 VALIDATION 을 반환).
pub fn set_color(conn: &mut Connection, id: &str, color_hue: Option<i64>) -> AppResult<Folder> {
    if let Some(h) = color_hue {
        if !(0..=359).contains(&h) {
            return Err(AppError::Validation(format!(
                "color_hue out of range (0..359): {h}"
            )));
        }
    }
    let n = conn
        .execute(
            "UPDATE folders SET color_hue=?1, updated_at=?2 WHERE id=?3",
            params![color_hue, now_iso(), id],
        )
        .map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("folder not found: {id}")));
    }
    load_folder(conn, id)
}

/// 세컨드 브레인 묶음 잠금(2026-10-29 결정, PLAN-2026-10-29-subfolders 0-10) — 묶음 폴더(노트북 포인터 `brain_folder_id`)에는 자료·기록·위키 역할 폴더만
/// 들어가고, 묶음 안의 그 폴더들은 밖으로 나가지 못한다. 부모를 정하는 모든 경로(create·set_parent·move_to)가 여기를 지난다 — 화면(드래그·메뉴·모달·모바일)
/// 은 같은 규칙으로 그 동작을 숨길 뿐이다. 켜기(`brain::fit_bundle`)는 역할 폴더를 **넣는** 쪽이라 통과한다. 묶음 안 형제끼리 순서 바꾸기는 부모가 안 바뀌어 여기 오지 않는다.
fn guard_brain_bundle(conn: &Connection, ws: &str, folder: Option<&Folder>, new_parent: Option<&str>) -> AppResult<()> {
    let bundle: Option<String> = conn
        .query_row(
            "SELECT json_extract(value, '$') FROM workspace_settings WHERE workspace_id=?1 AND key='brain_folder_id'",
            [ws],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(dberr)?
        .flatten()
        .filter(|s| !s.is_empty());
    let Some(bundle) = bundle else { return Ok(()) };
    let cur_parent = folder.and_then(|f| f.parent_id.as_deref());
    let role = folder.and_then(|f| f.auto_role.as_deref());
    let role_folder = role.is_some_and(|r| BUNDLE_ROLES.contains(&r));
    if role_folder && cur_parent == Some(bundle.as_str()) && new_parent != Some(bundle.as_str()) {
        return Err(AppError::Validation("brain_bundle_locked: role folders stay inside the Second Brain folder".to_string()));
    }
    if !role_folder && new_parent == Some(bundle.as_str()) && cur_parent != Some(bundle.as_str()) {
        return Err(AppError::Validation("brain_bundle_locked: only skeleton folders go inside the Second Brain folder".to_string()));
    }
    // 묶음 안 폴더의 하위 폴더(깊이 2, M2) — 받는 쪽은 작업·자료 폴더만, 들어가는 쪽은 역할 없는 폴더만. 깊이 자체는 트리거가 지킨다.
    if let Some(p) = new_parent.filter(|p| *p != bundle && cur_parent != Some(*p)) {
        let (grand, prole): (Option<String>, Option<String>) =
            conn.query_row("SELECT parent_id, auto_role FROM folders WHERE id=?1", [p], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)?.unwrap_or((None, None));
        if grand.as_deref() == Some(bundle.as_str()) && (!matches!(prole.as_deref(), Some("work" | "material")) || role.is_some()) {
            return Err(AppError::Validation("brain_bundle_locked: only plain subfolders go inside work/material folders".to_string()));
        }
    }
    Ok(())
}

/// `folders.auto_role` 이 가질 수 있는 값(V128 CHECK 과 같다) — 원천·자료·기록·위키 + 성격 작업·지침·보관(PLAN-2026-11-18-brain-methods M2).
pub const AUTO_ROLES: [&str; 7] = ["source", "material", "record", "wiki", "work", "guide", "archive"];
/// 세컨드 브레인 묶음 안에 들어가는 골격 폴더의 역할(원천만 밖). 들어가면 잠긴다(밖으로 못 나간다).
pub const BUNDLE_ROLES: [&str; 6] = ["material", "record", "wiki", "work", "guide", "archive"];

/// 부모를 바꾸는 경로(set_parent·move_to)가 지나는 한 곳 — 묶음 잠금 + 역할 폴더를 AI 제외 부모 아래로 넣지 않기. 넣으면 상속(자기 OR 부모)으로
/// 역할이 조용히 멈춘다(`set_auto_role` 이 제외 폴더에 역할을 거부하는 것과 같은 규칙의 반대 방향).
fn guard_parent_change(conn: &Connection, folder: &Folder, new_parent: Option<&str>) -> AppResult<()> {
    guard_brain_bundle(conn, &folder.workspace_id, Some(folder), new_parent)?;
    if let (Some(_), Some(p)) = (folder.auto_role.as_deref(), new_parent) {
        if effective_exclusions(conn, p)?.is_some_and(|(_, ai)| ai) {
            return Err(AppError::Validation("folder_ai_role: a role folder cannot go under a folder excluded from AI".to_string()));
        }
    }
    Ok(())
}

/// 폴더를 다른 폴더의 하위 폴더로 옮기거나(`Some`) 최상위로 뺀다(`None`). 규칙(깊이 1·같은 노트북·자식 있는 폴더는 불가)은 DB 트리거가
/// 지키고 위반은 VALIDATION(`folder_nesting:`). 부모가 바뀌면 새 형제들 맨 뒤로 보낸다(position = 노트북 최댓값 + 1 — create 와 같다).
pub fn set_parent(conn: &Connection, id: &str, parent_id: Option<&str>) -> AppResult<Folder> {
    let current = load_folder(conn, id)?;
    if current.parent_id.as_deref() == parent_id {
        return Ok(current);
    }
    guard_parent_change(conn, &current, parent_id)?;
    let next_pos: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM folders WHERE workspace_id=?1",
            [&current.workspace_id],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    conn.execute(
        "UPDATE folders SET parent_id=?1, position=?2, updated_at=?3 WHERE id=?4",
        params![parent_id, next_pos, now_iso(), id],
    )
    .map_err(dberr)?;
    load_folder(conn, id)
}

/// 트리에서 끌어 옮기기 — 부모를 바꾸고(`parent_id`, 트리거가 검사) 새 형제들 중 `before_id` 앞(`None` = 맨 뒤)에 놓는다. 한 트랜잭션.
/// `position` 은 노트북 전역이라(create·set_parent = 노트북 최댓값 + 1, 여러 소비처가 폴더를 position 하나로 평평하게 정렬한다) 옮긴 뒤
/// 노트북 전체를 **트리 순서**(최상위 순서대로, 각 부모 바로 뒤에 그 하위 폴더들)로 0..N 다시 매긴다. `updated_at` 은 position·부모가 실제로
/// 바뀐 행에만 찍는다(폴더 동기화가 이 칸을 본다). 트리 순서가 그대로면 아무것도 쓰지 않는다.
pub fn move_to(conn: &mut Connection, id: &str, parent_id: Option<&str>, before_id: Option<&str>) -> AppResult<Folder> {
    if before_id == Some(id) {
        return Err(AppError::Validation("folder_move: before_id is the folder itself".to_string()));
    }
    let tx = conn.transaction().map_err(dberr)?;
    let current = load_folder(&tx, id)?;
    let rows: Vec<(String, Option<String>, i64)> = {
        let mut stmt = tx
            .prepare("SELECT id, parent_id, position FROM folders WHERE workspace_id=?1 ORDER BY position, created_at")
            .map_err(dberr)?;
        let it = stmt
            .query_map([&current.workspace_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(dberr)?;
        it.collect::<Result<_, _>>().map_err(dberr)?
    };
    if let Some(b) = before_id {
        if !rows.iter().any(|(rid, rp, _)| rid == b && rp.as_deref() == parent_id) {
            return Err(AppError::Validation(format!("folder_move: before_id {b} is not a sibling under the target parent")));
        }
    }
    // 트리 순서로 펼친다. moved = Some((부모, before)) 면 id 를 빼고 그 자리에 끼운다.
    let flatten = |moved: Option<(Option<&str>, Option<&str>)>| -> Vec<String> {
        let skip = |rid: &str| moved.is_some() && rid == id;
        let mut top: Vec<&str> = rows.iter().filter(|(rid, p, _)| p.is_none() && !skip(rid)).map(|(rid, _, _)| rid.as_str()).collect();
        let mut kids: HashMap<&str, Vec<&str>> = HashMap::new();
        for (rid, p, _) in &rows {
            if let Some(p) = p.as_deref() {
                if !skip(rid) {
                    kids.entry(p).or_default().push(rid.as_str());
                }
            }
        }
        if let Some((parent, before)) = moved {
            let list = match parent {
                None => &mut top,
                Some(p) => kids.entry(p).or_default(),
            };
            let at = before.and_then(|b| list.iter().position(|x| *x == b)).unwrap_or(list.len());
            list.insert(at, id);
        }
        let mut out = Vec::with_capacity(rows.len());
        // 묶음 안은 깊이 2(V128) — 손주까지 각 부모 바로 뒤에.
        for t in top {
            out.push(t.to_string());
            for k in kids.get(t).map(|v| v.as_slice()).unwrap_or(&[]) {
                out.push(k.to_string());
                for g in kids.get(k).map(|v| v.as_slice()).unwrap_or(&[]) {
                    out.push(g.to_string());
                }
            }
        }
        out
    };
    let parent_changed = current.parent_id.as_deref() != parent_id;
    if parent_changed {
        guard_parent_change(&tx, &current, parent_id)?;
    }
    let order = flatten(Some((parent_id, before_id)));
    if !parent_changed && order == flatten(None) {
        return Ok(current);
    }
    let now = now_iso();
    if parent_changed {
        // 트리거(BEFORE UPDATE OF parent_id)가 여기서 깊이·노트북·자식 규칙을 검사한다 — 위반이면 VALIDATION 으로 끝나고 tx 는 되감긴다.
        tx.execute("UPDATE folders SET parent_id=?1, updated_at=?2 WHERE id=?3", params![parent_id, now, id])
            .map_err(dberr)?;
    }
    let old_pos: HashMap<&str, i64> = rows.iter().map(|(rid, _, pos)| (rid.as_str(), *pos)).collect();
    {
        let mut upd = tx.prepare("UPDATE folders SET position=?1, updated_at=?2 WHERE id=?3").map_err(dberr)?;
        for (i, fid) in order.iter().enumerate() {
            if old_pos.get(fid.as_str()) != Some(&(i as i64)) {
                upd.execute(params![i as i64, now, fid]).map_err(dberr)?;
            }
        }
    }
    tx.commit().map_err(dberr)?;
    load_folder(conn, id)
}

pub const FOLDER_RULES_CAP: usize = 4096;

pub fn set_rules(conn: &mut Connection, id: &str, rules: Option<String>) -> AppResult<Folder> {
    let rules = normalize_folder_rules(rules)?;
    let n = conn
        .execute(
            "UPDATE folders SET rules=?1, updated_at=?2 WHERE id=?3",
            params![rules, now_iso(), id],
        )
        .map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("folder not found: {id}")));
    }
    load_folder(conn, id)
}

/// 역할 폴더 설정/해제(세컨드 브레인 M1 §0). 위키는 노트북당 하나 — 다른 폴더가 이미 위키면 VALIDATION.
/// AI 제외 폴더에는 역할을 줄 수 없다(자동화가 어차피 건드리지 못하므로 켜 놓고 조용히 아무것도 안 하는 상태가 된다).
/// 이 함수는 **칸만** 바꾼다 — `rules` 템플릿은 `brain_enable` 이 채운다.
pub fn set_auto_role(conn: &Connection, folder_id: &str, role: Option<&str>) -> AppResult<Folder> {
    if let Some(r) = role {
        if !AUTO_ROLES.contains(&r) {
            return Err(AppError::Validation(format!("invalid folder role: {r}")));
        }
    }
    let ws: String = conn
        .query_row("SELECT workspace_id FROM folders WHERE id=?1", [folder_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| AppError::NotFound(format!("folder not found: {folder_id}")))?;
    // 부모가 AI 제외면 하위 폴더도 제외다(유효값) — 자동화가 어차피 건드리지 못한다.
    let ai_excluded = effective_exclusions(conn, folder_id)?.is_some_and(|(_, ai)| ai);
    if role.is_some() && ai_excluded {
        return Err(AppError::Validation("folder_ai_role: a folder excluded from AI cannot have a role".to_string()));
    }
    if role == Some("wiki") {
        let other: Option<String> = conn
            .query_row(
                "SELECT id FROM folders WHERE workspace_id=?1 AND auto_role='wiki' AND id<>?2 LIMIT 1",
                params![ws, folder_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(dberr)?;
        if other.is_some() {
            return Err(AppError::Validation("folder_wiki_taken: this notebook already has a wiki folder".to_string()));
        }
    }
    conn.execute(
        "UPDATE folders SET auto_role=?1, updated_at=?2 WHERE id=?3",
        params![role, now_iso(), folder_id],
    )
    .map_err(dberr)?;
    load_folder(conn, folder_id)
}

pub fn set_exclusions(
    conn: &mut Connection,
    id: &str,
    search_excluded: bool,
    ai_excluded: bool,
) -> AppResult<Folder> {
    // AI 제외를 **켤 때만** 본다 — 이미 제외+역할인 옛 데이터도 검색 칸은 계속 바꿀 수 있어야 한다. 자기나 하위 폴더에 역할이 있으면 거부
    // (켜면 상속으로 역할이 조용히 멈춘다 — set_auto_role 과 같은 규칙의 반대 방향).
    let was_ai: Option<bool> = conn
        .query_row("SELECT ai_excluded FROM folders WHERE id=?1", [id], |r| Ok(r.get::<_, i64>(0)? != 0))
        .optional()
        .map_err(dberr)?;
    if ai_excluded && was_ai == Some(false) {
        let has_role: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE (id=?1 OR parent_id=?1) AND auto_role IS NOT NULL)",
                [id],
                |r| r.get(0),
            )
            .map_err(dberr)?;
        if has_role {
            return Err(AppError::Validation("folder_ai_role: a folder with a role (or role subfolders) cannot be excluded from AI".to_string()));
        }
    }
    let n = conn
        .execute(
            "UPDATE folders SET search_excluded=?1, ai_excluded=?2, updated_at=?3 WHERE id=?4",
            params![search_excluded as i64, ai_excluded as i64, now_iso(), id],
        )
        .map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("folder not found: {id}")));
    }
    load_folder(conn, id)
}

fn normalize_folder_rules(rules: Option<String>) -> AppResult<Option<String>> {
    let Some(raw) = rules else { return Ok(None) };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > FOLDER_RULES_CAP {
        return Err(AppError::Validation(format!(
            "folder rules exceed {FOLDER_RULES_CAP} characters"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn set_icon(conn: &mut Connection, id: &str, icon: Option<String>) -> AppResult<Folder> {
    let icon = normalize_folder_icon(icon);
    let n = conn
        .execute(
            "UPDATE folders SET icon=?1, updated_at=?2 WHERE id=?3",
            params![icon, now_iso(), id],
        )
        .map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("folder not found: {id}")));
    }
    load_folder(conn, id)
}

#[derive(Debug, Serialize)]
pub struct FolderFilesResult {
    pub notes: Vec<NoteFiles>,
    pub total_bytes: i64,
}

#[derive(Debug, Serialize)]
pub struct NoteFiles {
    pub note_id: String,
    pub title: String,
    pub attachments: Vec<crate::models::Attachment>,
}

pub fn files(conn: &Connection, folder_id: &str) -> AppResult<FolderFilesResult> {
    // Trash: 휴지통 노트의 첨부는 폴더 파일 뷰(총 용량 집계 포함)에서 제외한다.
    let mut stmt = conn.prepare("SELECT id, title FROM notes WHERE folder_id=?1 AND deleted_at IS NULL ORDER BY year, created_at").map_err(dberr)?;
    let note_rows: Vec<(String, String)> = stmt
        .query_map([folder_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    drop(stmt);

    // N+1 제거: 노트당 load_for_note 대신 폴더 전체 첨부를 한 번에 배치 로드한다.
    let note_ids: Vec<String> = note_rows.iter().map(|(id, _)| id.clone()).collect();
    let mut atts_map = crate::repo::attachments::load_for_ids(conn, &note_ids)?;

    let mut notes = Vec::new();
    let mut total_bytes = 0;
    for (note_id, title) in note_rows {
        let attachments = atts_map.remove(&note_id).unwrap_or_default();
        for a in &attachments {
            total_bytes += a.size_bytes.unwrap_or(0);
        }
        notes.push(NoteFiles {
            note_id,
            title,
            attachments,
        });
    }

    Ok(FolderFilesResult { notes, total_bytes })
}

pub fn delete(conn: &mut Connection, data_dir: &std::path::Path, folder_id: &str) -> AppResult<usize> {
    // 역할 폴더(세컨드 브레인)는 지울 수 없다 — 지우면 자동화가 가리키는 자료·기록·위키가 사라진다. 지우려면 먼저 역할을 푼다.
    let role: Option<String> = conn
        .query_row("SELECT auto_role FROM folders WHERE id=?1", [folder_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .flatten();
    if let Some(role) = role {
        return Err(AppError::Validation(format!("folder has the '{role}' role and cannot be deleted; remove the role first")));
    }
    // 하위 폴더가 있으면 지울 수 없다 — 먼저 비우거나 밖으로 뺀다. DB 의 FK(ON DELETE 없음)도 같은 결론이지만 notes::purge 가 먼저 돌고
    // 나서 실패하면 안 되니 여기서 먼저 막는다(PLAN-2026-10-29-subfolders 0-5).
    let has_children: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id=?1)", [folder_id], |r| r.get(0))
        .map_err(dberr)?;
    if has_children {
        return Err(AppError::Validation("folder has subfolders and cannot be deleted; empty or move them out first".to_string()));
    }
    let mut stmt = conn.prepare("SELECT id FROM notes WHERE folder_id=?1").map_err(dberr)?;
    let note_ids: Vec<String> = stmt
        .query_map([folder_id], |r| r.get(0))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    drop(stmt);

    let count = note_ids.len();
    for id in &note_ids {
        crate::repo::notes::purge(conn, data_dir, id)?;
    }
    conn.execute("DELETE FROM folders WHERE id=?1", [folder_id]).map_err(dberr)?;
    Ok(count)
}
