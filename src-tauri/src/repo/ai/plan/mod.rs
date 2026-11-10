// repo/ai/plan — 에이전트 계획 엔진(PLAN-2026-10-08 W2). 예전엔 TS(`stores/aiAgentActions.ts`)에 있던
// 파서·정규화·목적지 정규화·적용 범위·병합 2차 판정을 Rust 한 곳으로 모았다. 수동 진입점 5곳(분할·채우기·폴더·
// 병합 쌍·노트북)과 세컨드 브레인 워커가 **같은 판정**을 지난다 — 모델 출력은 이 모듈을 거쳐야 계획이 된다.
//
// 계획의 JSON 모양은 TS `AiPlan`(lib/aiAgentBridge.ts)과 같다(camelCase) — 검토 모달이 그대로 읽는다.
// 모델에 가는 문장의 앱 고정 절반(골격·데이터 경계·출력 계약)은 W0 파일이 SSOT 이고 TS 도 같은 파일을 읽는다.
pub mod folder;

use crate::diag;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

pub const MAX_ACTIONS: usize = 20;
pub const MAX_TITLE_CHARS: usize = 80;
pub const MAX_DESCRIPTION_CHARS: usize = 500;
pub const MAX_BODY_CHARS: usize = 32_000;
pub const MAX_ID_CHARS: usize = 128;
pub const MAX_SOURCE_NOTES: usize = 8;
/// 병합 2차 패스는 일부러 작게 둔다 — 병합 초안은 원본 전문을 근거로 해야 한다(요약 기반 병합은 검토할 수 없다).
pub const MERGE_DRAFT_MAX_SOURCES: usize = 8;
pub const MERGE_DRAFT_MAX_BODY_CHARS: usize = 32_000;

pub const SCHEMA_SKELETON: &str = include_str!("../../../../../specs/ai/prompts/agent/plan-schema.json");
pub const DATA_BOUNDARY_CONTRACT: &str = include_str!("../../../../../specs/ai/prompts/agent/data-boundary.md");
pub const OUTPUT_CONTRACT: &str = include_str!("../../../../../specs/ai/prompts/agent/output-contract.md");
pub const DEFAULT_FOLDER_GUIDANCE: &str = include_str!("../../../../../specs/ai/prompts/agent/folder.md");
pub const DEFAULT_MERGE_GUIDANCE: &str = include_str!("../../../../../specs/ai/prompts/agent/merge.md");
pub const UNTRUSTED_DATA_OPEN: &str = "<untrusted_data>";
pub const UNTRUSTED_DATA_CLOSE: &str = "</untrusted_data>";

/// 모델 프롬프트 전체: 편집 가능한 지침 + 격리된 노트 데이터 + 고정 빈 골격.
pub fn build_agent_plan_prompt(guidance: &str, context_block: &str) -> String {
    format!(
        "{}\n\n{DATA_BOUNDARY_CONTRACT}\n{UNTRUSTED_DATA_OPEN}\n{context_block}\n{UNTRUSTED_DATA_CLOSE}\n\n{OUTPUT_CONTRACT}\n{SCHEMA_SKELETON}",
        guidance.trim()
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanActionType {
    CreateNote,
    UpdateNote,
    DeleteNote,
    MergeNotes,
}

impl PlanActionType {
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "create_note" => Self::CreateNote,
            "update_note" => Self::UpdateNote,
            "delete_note" => Self::DeleteNote,
            "merge_notes" => Self::MergeNotes,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceNote {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body_md: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_note_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_md: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<String>,
    /// 앱이 채운 검토용 원본 — 모델 JSON 에서는 절대 받지 않는다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_notes: Option<Vec<SourceNote>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanAction {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: PlanActionType,
    pub description: String,
    pub payload: PlanPayload,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyScope {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    pub note_revisions: BTreeMap<String, String>,
    pub note_folder_ids: BTreeMap<String, String>,
    pub folder_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPlan {
    pub title: String,
    pub summary: String,
    pub actions: Vec<PlanAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apply_scope: Option<ApplyScope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated_count: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filtered_out_of_scope_count: Option<usize>,
}

/// 계획 작성에 쓴 노트의 메타 — 앱이 DB/화면에서 채운 값(모델 출력 아님). `NoteSummary` 를 그대로 넘겨도 된다.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct NoteMeta {
    pub id: String,
    pub folder_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub updated_at: String,
}

fn chars(s: &str) -> usize {
    s.chars().count()
}

// ── 파서 ───────────────────────────────────────────────────────────────────────────────────

fn fence_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)^```(?:json)?[ \t]*\r?\n?(.*?)\r?\n?```$").unwrap())
}

/// 모델 출력 → 계획. 펜스 JSON·앞뒤 산문·잘린 객체를 견딘다. 전부 실패하면 None(절대 패닉하지 않는다).
/// `allowed` 가 있으면 그 밖의 노트 id 를 참조하는 동작은 버린다(결정적 주입 경계, `normalize_plan`).
pub fn parse_plan(raw: &str, allowed: Option<&HashSet<String>>) -> Option<AiPlan> {
    if raw.trim().is_empty() {
        return None;
    }
    let mut text = raw.trim().to_string();
    if let Some(c) = fence_re().captures(&text) {
        text = c[1].trim().to_string();
    }
    let (start, end) = (text.find('{')?, text.rfind('}')?);
    if end < start {
        return None;
    }
    let slice = &text[start..=end];
    let parsed: Value = match serde_json::from_str(slice) {
        Ok(v) => v,
        Err(_) => {
            // 부분 JSON: 끝에서부터 마지막으로 완결된 중괄호까지 줄여 가며 다시 읽는다.
            let recovered = slice
                .char_indices()
                .rev()
                .filter(|(i, c)| *c == '}' && *i > 20)
                .find_map(|(i, _)| serde_json::from_str::<Value>(&slice[..=i]).ok())?;
            recovered
        }
    };
    normalize_plan(&parsed, allowed)
}

fn valid_model_id(v: &Option<String>) -> bool {
    v.as_deref().is_some_and(|s| !s.trim().is_empty() && chars(s) <= MAX_ID_CHARS)
}

fn payload_within_limits(kind: PlanActionType, p: &PlanPayload) -> bool {
    if p.title.as_deref().is_some_and(|t| chars(t) > MAX_TITLE_CHARS) { return false; }
    if p.body_md.as_deref().is_some_and(|b| chars(b) > MAX_BODY_CHARS) { return false; }
    if p.note_id.is_some() && !valid_model_id(&p.note_id) { return false; }
    if p.folder_id.is_some() && !valid_model_id(&p.folder_id) { return false; }
    let has_body = p.body_md.as_deref().is_some_and(|b| !b.trim().is_empty());
    match kind {
        PlanActionType::CreateNote => has_body,
        PlanActionType::UpdateNote => valid_model_id(&p.note_id) && (p.title.is_some() || has_body),
        PlanActionType::DeleteNote => valid_model_id(&p.note_id),
        PlanActionType::MergeNotes => {
            let Some(s) = p.source_note_ids.as_ref() else { return false };
            s.len() >= 2
                && s.len() <= MAX_SOURCE_NOTES
                && s.iter().all(|id| valid_model_id(&Some(id.clone())))
                && s.iter().collect::<HashSet<_>>().len() == s.len()
                && has_body
        }
    }
}

/// create_note 는 노트 참조가 없어 항상 통과. 허용 집합 밖 id 를 **참조하는** 동작은 버린다.
fn within_allowed_scope(kind: PlanActionType, p: &PlanPayload, allowed: &HashSet<String>) -> bool {
    match kind {
        PlanActionType::CreateNote => true,
        // noteId 가 없는 건 스키마/실행 문제지 주입 경로가 아니다 — 뒤의 실패로 남긴다.
        PlanActionType::UpdateNote | PlanActionType::DeleteNote => p.note_id.as_ref().is_none_or(|id| allowed.contains(id)),
        PlanActionType::MergeNotes => p.source_note_ids.as_ref().is_none_or(|s| s.iter().all(|id| allowed.contains(id))),
    }
}

fn str_field(rec: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    rec.get(key).and_then(Value::as_str).map(str::to_string)
}

/// 알 수 없는 JSON 을 계획으로 다듬는다 — 잘못된 동작은 버리고, 하나도 안 남으면 None.
pub fn normalize_plan(parsed: &Value, allowed: Option<&HashSet<String>>) -> Option<AiPlan> {
    let obj = parsed.as_object()?;
    let title = obj.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let summary = obj.get("summary").and_then(Value::as_str).unwrap_or("").to_string();
    let raw_actions = obj.get("actions")?.as_array()?;
    if chars(&title) > MAX_TITLE_CHARS || raw_actions.len() > MAX_ACTIONS {
        return None;
    }
    let mut actions = Vec::new();
    // `id` 는 UI 정체성이자 실행 영수증 키다 — 첫 등장만 남긴다(중복 id 는 체크박스 하나가 여러 쓰기를 뜻하게 한다).
    let mut used_ids = HashSet::new();
    let mut filtered_out_of_scope = 0usize;
    for (i, a) in raw_actions.iter().enumerate() {
        let Some(rec) = a.as_object() else { continue };
        let Some(kind) = rec.get("type").and_then(Value::as_str).and_then(PlanActionType::parse) else { continue };
        let description = rec.get("description").and_then(Value::as_str).unwrap_or("").to_string();
        if chars(&description) > MAX_DESCRIPTION_CHARS {
            continue;
        }
        let empty = serde_json::Map::new();
        let pr = rec.get("payload").and_then(Value::as_object).unwrap_or(&empty);
        let mut payload = PlanPayload {
            note_id: str_field(pr, "noteId"),
            title: str_field(pr, "title"),
            body_md: str_field(pr, "bodyMd"),
            folder_id: str_field(pr, "folderId"),
            ..Default::default()
        };
        if let Some(arr) = pr.get("sourceNoteIds").and_then(Value::as_array) {
            let ids: Option<Vec<String>> = arr.iter().map(|x| x.as_str().map(str::to_string)).collect();
            let Some(ids) = ids else { continue };
            payload.source_note_ids = Some(ids);
        }
        if !payload_within_limits(kind, &payload) {
            continue;
        }
        if allowed.is_some_and(|set| !within_allowed_scope(kind, &payload, set)) {
            filtered_out_of_scope += 1;
            continue;
        }
        let id = rec.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
            .unwrap_or_else(|| format!("act-{}", i + 1));
        if !used_ids.insert(id.clone()) {
            continue;
        }
        actions.push(PlanAction { id, kind, description, payload });
    }
    if actions.is_empty() {
        return None;
    }
    Some(AiPlan {
        title,
        summary,
        actions,
        apply_scope: None,
        truncated_count: obj.get("truncatedCount").and_then(Value::as_f64).filter(|n| n.is_finite()),
        filtered_out_of_scope_count: (filtered_out_of_scope > 0).then_some(filtered_out_of_scope),
    })
}

// ── 후처리 ─────────────────────────────────────────────────────────────────────────────────

/// 분할 계획은 원본 노트의 처분을 밝혀야 한다. 모델이 create_note 만 냈으면 "원본 유지" update_note 를 덧붙여
/// 검토 표에 처분(유지 = update_note / 휴지통 = delete_note)이 보이게 한다.
pub fn ensure_split_original_disposition(mut plan: AiPlan, original_note_id: &str, original_title: &str) -> AiPlan {
    let touches = plan.actions.iter().any(|a| {
        matches!(a.kind, PlanActionType::DeleteNote | PlanActionType::UpdateNote) && a.payload.note_id.as_deref() == Some(original_note_id)
    });
    if touches {
        return plan;
    }
    plan.actions.push(PlanAction {
        id: "act-original-disposition".to_string(),
        kind: PlanActionType::UpdateNote,
        // 검토 행에 보일 한국어 설명 — 모델 지시가 아니다.
        description: "원본 노트를 유지합니다. (삭제를 원할 경우 휴지통 액션을 직접 선택하세요)".to_string(),
        payload: PlanPayload { note_id: Some(original_note_id.to_string()), title: Some(original_title.to_string()), ..Default::default() },
    });
    plan
}

/// 모델은 목적지를 제안할 수 있어도 **소유하지 않는다**. 범위가 정해진 계획은 호출자가 목적지를 정하고, 노트북 단위
/// 병합은 원본이 모두 같은 폴더일 때만 허용한다(없거나 지어낸 folderId 가 조용히 Inbox 쓰기가 되는 것 방지).
pub fn canonicalize_destinations(mut plan: AiPlan, notes: &HashMap<String, NoteMeta>, scoped_folder: Option<&str>) -> AiPlan {
    plan.actions = plan
        .actions
        .into_iter()
        .filter_map(|mut action| match action.kind {
            PlanActionType::CreateNote => {
                action.payload.folder_id = Some(scoped_folder?.to_string());
                Some(action)
            }
            PlanActionType::MergeNotes => {
                let sources = action.payload.source_note_ids.clone().unwrap_or_default();
                if sources.len() < 2 {
                    return None;
                }
                let folders: Vec<&str> = sources.iter().filter_map(|id| notes.get(id).map(|n| n.folder_id.as_str())).collect();
                let canonical = scoped_folder
                    .map(str::to_string)
                    .or_else(|| (!folders.is_empty() && folders.iter().all(|f| *f == folders[0])).then(|| folders[0].to_string()))?;
                action.payload.folder_id = Some(canonical);
                Some(action)
            }
            _ => Some(action),
        })
        .collect();
    plan
}

/// 승인된 계획을 앱이 검토한 정확한 노트 리비전·폴더에 묶는다(앱 파생 데이터 — 모델 JSON 이 아니다).
/// 백엔드가 쓰기 전에 다시 확인한다. `workspace_id` 를 채워 두면 호출자가 따로 조회하지 않아도 된다.
pub fn attach_apply_scope(mut plan: AiPlan, notes: &[NoteMeta], workspace_id: Option<String>) -> AiPlan {
    let by_id: HashMap<&str, &NoteMeta> = notes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut referenced: Vec<&str> = Vec::new();
    let mut folder_ids: HashSet<String> = HashSet::new();
    for a in &plan.actions {
        if let Some(id) = a.payload.note_id.as_deref() { referenced.push(id); }
        for id in a.payload.source_note_ids.iter().flatten() { referenced.push(id); }
        if let Some(f) = a.payload.folder_id.as_deref() { folder_ids.insert(f.to_string()); }
    }
    let mut scope = ApplyScope { workspace_id, ..Default::default() };
    for id in referenced {
        let Some(note) = by_id.get(id) else { continue };
        scope.note_revisions.insert(id.to_string(), note.updated_at.clone());
        scope.note_folder_ids.insert(id.to_string(), note.folder_id.clone());
        folder_ids.insert(note.folder_id.clone());
    }
    let mut folders: Vec<String> = folder_ids.into_iter().collect();
    folders.sort();
    scope.folder_ids = folders;
    plan.apply_scope = Some(scope);
    plan
}

/// 허용된 동작 종류 밖은 계획에서 **빼고** 진단에 남긴다(실패가 아니다 — M1 §0 밖 동작). 하나도 안 남으면 None.
pub fn restrict_kinds(mut plan: AiPlan, allowed: Option<&[PlanActionType]>) -> Option<AiPlan> {
    let Some(allowed) = allowed else { return Some(plan) };
    let before = plan.actions.len();
    plan.actions.retain(|a| allowed.contains(&a.kind));
    let dropped = before - plan.actions.len();
    if dropped > 0 {
        diag::warn("automation", "dropped_action", format!("{dropped} action(s) outside the allowed kinds were dropped from the plan"));
    }
    (!plan.actions.is_empty()).then_some(plan)
}

// ── finalize: 수동 진입점 5곳이 같은 판정을 지난다 ────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FinalizeKind {
    /// 노트 분할 — 원본 처분을 밝힌다.
    Split,
    /// 채팅 "이 노트에 반영" — 원본 노트의 update_note 만 남긴다.
    Fill,
    /// 폴더 정리 — 목적지는 그 폴더.
    Folder,
    /// 노트북 재편 — 병합은 원본이 한 폴더일 때만.
    Workspace,
    /// 펫이 감지한 두 노트의 병합 제안 — `source_notes` 를 검토용으로 붙인다.
    MergePair,
}

pub struct FinalizeInput<'a> {
    pub raw: &'a str,
    pub kind: FinalizeKind,
    pub allowed_note_ids: HashSet<String>,
    pub notes: Vec<NoteMeta>,
    /// 목적지 폴더(분할·채우기는 원본 노트의 폴더가 기본).
    pub folder_id: Option<String>,
    pub workspace_id: Option<String>,
    pub source_notes: Vec<SourceNote>,
    pub allowed_kinds: Option<Vec<PlanActionType>>,
}

/// 원시 모델 출력 → 검토 가능한 계획(범위 묶음까지). 실패는 None.
pub fn finalize(input: FinalizeInput<'_>) -> Option<AiPlan> {
    let notes_by_id: HashMap<String, NoteMeta> = input.notes.iter().map(|n| (n.id.clone(), n.clone())).collect();
    let first = input.notes.first();
    let plan = parse_plan(input.raw, Some(&input.allowed_note_ids))?;
    let plan = restrict_kinds(plan, input.allowed_kinds.as_deref())?;
    let ws = input.workspace_id.clone();
    match input.kind {
        FinalizeKind::Split => {
            let original = first?;
            let scoped = input.folder_id.as_deref().unwrap_or(&original.folder_id);
            let canonical = canonicalize_destinations(plan, &notes_by_id, Some(scoped));
            if canonical.actions.is_empty() {
                return None;
            }
            let plan = ensure_split_original_disposition(canonical, &original.id, &original.title);
            Some(attach_apply_scope(plan, std::slice::from_ref(original), ws))
        }
        FinalizeKind::Fill => {
            let original = first?;
            let mut plan = plan;
            plan.actions.retain(|a| a.kind == PlanActionType::UpdateNote && a.payload.note_id.as_deref() == Some(&original.id));
            if plan.actions.is_empty() {
                return None;
            }
            let scoped = input.folder_id.as_deref().unwrap_or(&original.folder_id);
            let plan = canonicalize_destinations(plan, &notes_by_id, Some(scoped));
            Some(attach_apply_scope(plan, std::slice::from_ref(original), ws))
        }
        FinalizeKind::Folder | FinalizeKind::Workspace => {
            let scoped = (input.kind == FinalizeKind::Folder).then_some(input.folder_id.as_deref()).flatten();
            let plan = canonicalize_destinations(plan, &notes_by_id, scoped);
            (!plan.actions.is_empty()).then(|| attach_apply_scope(plan, &input.notes, ws))
        }
        FinalizeKind::MergePair => {
            let scoped = input.folder_id.as_deref().or(first.map(|n| n.folder_id.as_str()));
            let mut plan = canonicalize_destinations(plan, &notes_by_id, scoped);
            let sources: HashMap<&str, &SourceNote> = input.source_notes.iter().map(|s| (s.id.as_str(), s)).collect();
            for a in &mut plan.actions {
                if a.kind == PlanActionType::MergeNotes {
                    a.payload.source_notes = Some(
                        a.payload.source_note_ids.iter().flatten().filter_map(|id| sources.get(id.as_str()).map(|s| (*s).clone())).collect(),
                    );
                }
            }
            Some(attach_apply_scope(plan, &input.notes, ws))
        }
    }
}

// ── 병합 2차 패스(판정부) ──────────────────────────────────────────────────────────────────────

/// 2차 패스 프롬프트 — 원본 전문을 근거로 merge_notes 만 쓰게 한다.
pub fn build_merge_draft_prompt(guidance: &str, sources: &[SourceNote]) -> String {
    let context = sources
        .iter()
        .map(|s| {
            let title = if s.title.is_empty() { "(제목 없음)" } else { s.title.as_str() };
            format!("노트 id: {}\n제목: {title}\n전체 본문:\n{}", s.id, s.body_md)
        })
        .collect::<Vec<_>>()
        .join("\n\n---\n\n");
    build_agent_plan_prompt(
        &format!("{guidance}\n\n[2단계 병합 초안] 아래에 제공된 전체 본문을 근거로 merge_notes만 작성하세요. sourceNoteIds는 제공된 ID만 사용하고, bodyMd에는 병합 결과 전문을 반드시 넣으세요."),
        &context,
    )
}

/// 1차 계획의 병합 후보에 쓸 원본 id(중복 제거, 등장 순).
pub fn merge_source_ids(plan: &AiPlan) -> Vec<String> {
    let mut seen = HashSet::new();
    plan.actions
        .iter()
        .filter(|a| a.kind == PlanActionType::MergeNotes)
        .flat_map(|a| a.payload.source_note_ids.iter().flatten().cloned())
        .filter(|id| seen.insert(id.clone()))
        .collect()
}

/// 원본 전문이 2차 패스에 쓸 만한가 — 개수·분량 상한을 넘으면 병합을 계획에 남기지 않는다(자르지 않는다).
pub fn merge_sources_fit(sources: &[SourceNote]) -> bool {
    sources.len() <= MERGE_DRAFT_MAX_SOURCES && sources.iter().map(|s| chars(&s.body_md)).sum::<usize>() <= MERGE_DRAFT_MAX_BODY_CHARS
}

/// 1차 계획에서 요약 단계 병합을 빼고, 2차 초안(`draft_raw`)에서 **정확한 원본으로 검증된** 병합만 되살린다.
/// 초안을 못 얻었거나(None) 원본 수집이 실패했으면(`sources` None) 병합은 모두 빠진다.
pub fn apply_merge_draft(
    base: AiPlan,
    draft_raw: Option<&str>,
    sources: Option<&[SourceNote]>,
    allowed: &HashSet<String>,
    notes: &[NoteMeta],
    scoped_folder: Option<&str>,
    workspace_id: Option<String>,
) -> Option<AiPlan> {
    let mut plan = base;
    let non_merges: Vec<PlanAction> = plan.actions.iter().filter(|a| a.kind != PlanActionType::MergeNotes).cloned().collect();
    let mut merges = Vec::new();
    if let (Some(raw), Some(sources)) = (draft_raw, sources) {
        let by_id: HashMap<&str, &SourceNote> = sources.iter().map(|s| (s.id.as_str(), s)).collect();
        if let Some(drafted) = parse_plan(raw, Some(allowed)) {
            let notes_by_id: HashMap<String, NoteMeta> = notes.iter().map(|n| (n.id.clone(), n.clone())).collect();
            let canonical = canonicalize_destinations(drafted, &notes_by_id, scoped_folder);
            for mut a in canonical.actions {
                let exact = a.kind == PlanActionType::MergeNotes
                    && a.payload.body_md.as_deref().is_some_and(|b| !b.trim().is_empty())
                    && a.payload.source_note_ids.iter().flatten().all(|id| by_id.contains_key(id.as_str()));
                if exact {
                    a.payload.source_notes = Some(a.payload.source_note_ids.iter().flatten().filter_map(|id| by_id.get(id.as_str()).map(|s| (*s).clone())).collect());
                    merges.push(a);
                }
            }
        }
    }
    plan.actions = non_merges.into_iter().chain(merges).collect();
    (!plan.actions.is_empty()).then(|| attach_apply_scope(plan, notes, workspace_id))
}

#[cfg(test)]
mod tests;
