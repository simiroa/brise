// repo/ai/plan/folder.rs — 폴더 정리 계획의 수집 → 프롬프트 → 모델 → 판정 → (병합 2차 패스) 전 과정(PLAN W2 `ai_plan_folder`).
// 수동 진입점(폴더 메뉴 3곳)과 세컨드 브레인 워커가 같은 길을 지난다. DB 락은 단계마다 짧게만 쥐고 모델 호출 중에는
// 놓는다(수집 요약이 선례 — `collect/summary.rs`).
use super::{
    apply_merge_draft, build_agent_plan_prompt, build_merge_draft_prompt, finalize, merge_source_ids, merge_sources_fit, AiPlan,
    FinalizeInput, FinalizeKind, NoteMeta, PlanActionType, SourceNote, DEFAULT_FOLDER_GUIDANCE, DEFAULT_MERGE_GUIDANCE,
};
use crate::error::{db as dberr, AppResult};
use crate::repo::ai::gate::{self, ActionKind, Role};
use crate::repo::ai::{self, Provider, TextTransport};
use crate::repo::note_query::{self, NoteQuery, NoteQuerySort};
use crate::repo::{folders, settings};
use parking_lot::Mutex;
use rusqlite::{Connection, OptionalExtension};
use std::collections::HashSet;

/// 폴더 한 개를 보는 노트 수 상한 — 페이지 없이 한 번에 무한정 끌어오지 않는다(docs/SCALABILITY.md).
/// 넘치면 `truncatedCount` 로 검토 화면에 드러난다(조용한 잘림이 이 상한이 막으려던 버그다).
pub const FOLDER_SCAN_CAP: i64 = 500;

#[derive(Debug, Clone, Default)]
pub struct FolderPlanRequest {
    pub folder_id: String,
    /// 있으면 폴더 정리 기본 지침 대신 이것이 간다(워커의 자동화 지시, 채팅 요청문).
    pub instruction: Option<String>,
    /// 모델에게 보여 줄 목적지 후보 폴더 id. `None` = 목적지 블록 없음(수동 폴더 정리의 기존 프롬프트 그대로).
    pub destinations: Option<Vec<String>>,
    /// 허용 동작 종류. 밖은 계획에서 빠지고 `dropped_action` 진단이 남는다. `None` = 제한 없음.
    pub allowed_kinds: Option<Vec<PlanActionType>>,
}

/// 모델 호출에 필요한 자격 — 호출자가 설정에서 해결해 넘긴다(워커는 노트북별로 다르다).
pub struct Creds {
    pub provider: Provider,
    pub endpoint: String,
    pub api_key: Option<String>,
    pub model: Option<String>,
    pub ai_enabled: bool,
}

#[derive(Debug, Clone)]
pub struct RoleFolder {
    pub id: String,
    pub name: String,
    pub role: Role,
    pub rules: Option<String>,
}

/// 이 노트북에서 자동화가 다룰 수 있는 폴더(`folder_role` 이 `Some`). `auto_role` 칸이 생기면(W3) 역할 폴더가
/// 같은 함수로 함께 잡힌다 — 지금은 `rules` 있는 사용자 폴더만 나온다.
pub fn role_folders(conn: &Connection, workspace_id: &str) -> AppResult<Vec<RoleFolder>> {
    let mut stmt = conn
        .prepare("SELECT id, name, rules FROM folders WHERE workspace_id=?1 ORDER BY position, name COLLATE NOCASE")
        .map_err(dberr)?;
    let rows = stmt
        .query_map([workspace_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let mut out = Vec::new();
    for (id, name, rules) in rows {
        if let Some(role) = gate::folder_role(conn, &id)? {
            out.push(RoleFolder { id, name, role, rules: rules.filter(|r| !r.trim().is_empty()) });
        }
    }
    Ok(out)
}

/// 목적지 후보 = 노트가 들어오거나 새로 만들어질 수 있는 역할 폴더(원천은 나가기만 하므로 빠진다).
pub fn destination_candidates(conn: &Connection, workspace_id: &str) -> AppResult<Vec<RoleFolder>> {
    Ok(role_folders(conn, workspace_id)?
        .into_iter()
        .filter(|f| {
            let role = Some(f.role);
            crate::automation::policy::role_allows(role, ActionKind::MoveIn) || crate::automation::policy::role_allows(role, ActionKind::CreateNote)
        })
        .collect())
}

pub struct Gathered {
    pub workspace_id: String,
    pub folder_name: String,
    pub notes: Vec<NoteMeta>,
    pub truncated: i64,
    context: String,
}

fn engine_instruction(conn: &Connection, id: &str, default: &str) -> String {
    // 사용자 재정의가 있으면(빈 문자열 포함) 그것이 이긴다 — TS `getEngineInstruction` 과 같은 규칙.
    settings::get_all(conn)
        .ok()
        .and_then(|s| s.get("ai_internal_instructions").and_then(|v| v.get(id)).and_then(|v| v.as_str()).map(str::to_string))
        .unwrap_or_else(|| default.to_string())
}

fn first_line(s: &str) -> &str {
    s.trim().lines().next().unwrap_or("")
}

/// 폴더의 노트를 모아 컨텍스트 블록까지 만든다. 폴더가 AI 제외거나 비었으면 None(모델을 부르지 않는다).
pub fn gather(conn: &Connection, req: &FolderPlanRequest) -> AppResult<Option<Gathered>> {
    let row: Option<(String, String, Option<String>)> = conn
        .query_row("SELECT workspace_id, name, rules FROM folders WHERE id=?1", [&req.folder_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()
        .map_err(dberr)?;
    let Some((workspace_id, folder_name, rules)) = row else {
        return Err(crate::error::AppError::NotFound(format!("folder not found: {}", req.folder_id)));
    };
    // 범위 = 고른 폴더 + 하위 폴더(0-6). AI 제외는 상속이라 부모가 제외면 빈 범위 — 모델을 부르지 않는다. 지침(rules)은 고른 폴더 것만 쓴다.
    let scope = crate::repo::folders::ai_scope(conn, &req.folder_id)?;
    if scope.is_empty() {
        return Ok(None);
    }
    let result = note_query::query(
        conn,
        NoteQuery {
            workspace_id: Some(workspace_id.clone()),
            folder_ids: Some(scope),
            sort: NoteQuerySort::UpdatedDesc,
            limit: Some(FOLDER_SCAN_CAP),
            ..Default::default()
        },
    )?;
    if result.notes.is_empty() {
        return Ok(None);
    }
    let tags = folders::note_tags_index(conn, Some(workspace_id.clone()))?;
    let truncated = (result.total - result.notes.len() as i64).max(0);
    let list = result
        .notes
        .iter()
        .map(|n| {
            let t = tags.get(&n.id).map(|t| t.join(",")).filter(|t| !t.is_empty()).unwrap_or_else(|| "—".to_string());
            format!("- [{}] \"{}\" (tags: {t})", n.id, n.title)
        })
        .collect::<Vec<_>>()
        .join("\n");
    let mut context = format!("폴더 이름: {folder_name}\n");
    if let Some(r) = rules.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        context.push_str(&format!("폴더 지침: {r}\n"));
    }
    context.push_str(&format!("평가한 노트 수: {}", result.notes.len()));
    if truncated > 0 {
        context.push_str(&format!(
            " (폴더 전체 {}개 중 상위 {}개만 스캔 — 나머지 {truncated}개는 이 검토에 포함되지 않았습니다)",
            result.notes.len() as i64 + truncated,
            result.notes.len()
        ));
    }
    context.push_str(&format!("\n노트 목록:\n{list}"));
    if let Some(ids) = req.destinations.as_ref() {
        let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let block = role_folders(conn, &workspace_id)?
            .into_iter()
            .filter(|f| wanted.is_empty() || wanted.contains(f.id.as_str()))
            .map(|f| {
                let guide = f.rules.as_deref().map(|r| format!(" 지침: {}", first_line(r))).unwrap_or_default();
                format!("- [{}] \"{}\" (역할: {}){guide}", f.id, f.name, f.role.label())
            })
            .collect::<Vec<_>>();
        if !block.is_empty() {
            context.push_str(&format!("\n\n목적지 후보 폴더:\n{}", block.join("\n")));
        }
    }
    let notes = result
        .notes
        .iter()
        .map(|n| NoteMeta { id: n.id.clone(), folder_id: n.folder_id.clone(), title: n.title.clone(), updated_at: n.updated_at.clone() })
        .collect();
    Ok(Some(Gathered { workspace_id, folder_name, notes, truncated, context }))
}

/// 병합 후보의 원본 전문 — 한 건이라도 못 읽으면 None(요약 기반 병합은 검토할 수 없다).
fn hydrate_sources(conn: &Connection, ids: &[String]) -> Option<Vec<SourceNote>> {
    let mut out = Vec::new();
    for id in ids {
        let title: String = conn.query_row("SELECT title FROM notes WHERE id=?1", [id], |r| r.get(0)).ok()?;
        let mut stmt = conn.prepare("SELECT body_md FROM sections WHERE note_id=?1 ORDER BY position").ok()?;
        let bodies = stmt.query_map([id], |r| r.get::<_, String>(0)).ok()?.collect::<Result<Vec<_>, _>>().ok()?;
        out.push(SourceNote { id: id.clone(), title, body_md: bodies.join("\n\n") });
    }
    Some(out)
}

/// 폴더 정리 계획 한 번 — 수집·1차 모델 호출·판정·(병합이 있으면) 2차 패스. 계획이 없으면 None.
pub async fn plan_folder<T: TextTransport>(
    db: &Mutex<Connection>,
    req: FolderPlanRequest,
    creds: Creds,
    transport: &T,
) -> AppResult<Option<AiPlan>> {
    let (gathered, guidance, merge_guidance) = {
        let conn = db.lock();
        let Some(g) = gather(&conn, &req)? else { return Ok(None) };
        let guidance = match req.instruction.as_deref().map(str::trim).filter(|i| !i.is_empty()) {
            Some(i) => i.to_string(),
            None => engine_instruction(&conn, "agent_folder", DEFAULT_FOLDER_GUIDANCE),
        };
        (g, guidance, engine_instruction(&conn, "agent_merge", DEFAULT_MERGE_GUIDANCE))
    };
    let call = |prompt: String| {
        ai::generate_from_prompt_inner(
            prompt,
            None,
            creds.provider.clone(),
            creds.endpoint.clone(),
            creds.api_key.clone(),
            creds.model.clone(),
            None,
            creds.ai_enabled,
            transport,
        )
    };
    let raw = call(build_agent_plan_prompt(&guidance, &gathered.context)).await?;

    let allowed: HashSet<String> = gathered.notes.iter().map(|n| n.id.clone()).collect();
    let base = finalize(FinalizeInput {
        raw: &raw,
        kind: FinalizeKind::Folder,
        allowed_note_ids: allowed.clone(),
        notes: gathered.notes.clone(),
        folder_id: Some(req.folder_id.clone()),
        workspace_id: Some(gathered.workspace_id.clone()),
        source_notes: vec![],
        allowed_kinds: req.allowed_kinds.clone(),
    });
    let Some(base) = base else { return Ok(None) };

    let merge_ids = merge_source_ids(&base);
    let mut plan = if merge_ids.is_empty() {
        Some(base)
    } else {
        // 모델 호출 전에 원본 전문을 읽고 상한을 본다(락은 읽는 동안만).
        let sources = hydrate_sources(&db.lock(), &merge_ids).filter(|s| merge_sources_fit(s));
        let draft_raw = match &sources {
            Some(s) => Some(call(build_merge_draft_prompt(&merge_guidance, s)).await.unwrap_or_default()),
            None => None,
        };
        apply_merge_draft(
            base,
            draft_raw.as_deref(),
            sources.as_deref(),
            &allowed,
            &gathered.notes,
            Some(&req.folder_id),
            Some(gathered.workspace_id.clone()),
        )
    };
    if let Some(p) = plan.as_mut() {
        if gathered.truncated > 0 {
            p.truncated_count = Some(gathered.truncated as f64);
        }
    }
    Ok(plan)
}
