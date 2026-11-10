// TS 픽스처(stores/aiAgentActions.test.ts)를 Rust 로 이식 — 같은 입력 → 같은 플랜.
use super::*;
use serde_json::json;

fn plan_json(actions: Value) -> String {
    json!({ "title": "T", "summary": "S", "actions": actions }).to_string()
}

fn create(id: &str) -> Value {
    json!({ "id": id, "type": "create_note", "description": "d", "payload": { "title": "N", "bodyMd": "b" } })
}

fn ids(list: &[&str]) -> HashSet<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn meta(id: &str, folder: &str) -> NoteMeta {
    NoteMeta { id: id.into(), folder_id: folder.into(), title: format!("{id} title"), updated_at: format!("rev-{id}") }
}

// ── parse_plan / normalize_plan ───────────────────────────────────────────────────────────────

#[test]
fn parses_clean_json_plan() {
    let plan = parse_plan(&plan_json(json!([create("a1")])), None).unwrap();
    assert_eq!(plan.title, "T");
    assert_eq!(plan.actions.len(), 1);
    assert_eq!(plan.actions[0].kind, PlanActionType::CreateNote);
}

#[test]
fn parses_fenced_json_and_prose_wrapped_json() {
    let body = plan_json(json!([create("a1")]));
    assert!(parse_plan(&format!("```json\n{body}\n```"), None).is_some());
    assert!(parse_plan(&format!("```\n{body}\n```"), None).is_some());
    assert!(parse_plan(&format!("여기 계획입니다.\n{body}\n이상입니다."), None).is_some());
}

#[test]
fn returns_none_for_broken_or_empty_output() {
    assert!(parse_plan("not json at all", None).is_none());
    assert!(parse_plan("{ broken", None).is_none());
    assert!(parse_plan("   ", None).is_none());
}

#[test]
fn recovers_partial_json_when_trailing_garbage_breaks_parse() {
    let good = plan_json(json!([create("a1")]));
    let raw = format!("{good} trailing }} garbage {{ \"x\": ");
    let plan = parse_plan(&raw, None).expect("recovered");
    assert_eq!(plan.actions.len(), 1);
}

#[test]
fn drops_invalid_action_types_and_assigns_missing_ids() {
    let raw = plan_json(json!([
        { "type": "explode", "description": "", "payload": {} },
        { "type": "create_note", "description": "", "payload": { "bodyMd": "b" } },
    ]));
    let plan = parse_plan(&raw, None).unwrap();
    assert_eq!(plan.actions.len(), 1);
    assert_eq!(plan.actions[0].id, "act-2");
}

#[test]
fn keeps_only_the_first_of_duplicate_action_ids() {
    let plan = parse_plan(&plan_json(json!([create("dup"), create("dup")])), None).unwrap();
    assert_eq!(plan.actions.len(), 1);
}

#[test]
fn rejects_plans_above_the_action_limit() {
    let many: Vec<Value> = (0..=MAX_ACTIONS).map(|i| create(&format!("a{i}"))).collect();
    assert!(parse_plan(&plan_json(Value::Array(many)), None).is_none());
}

#[test]
fn drops_oversized_title_description_body_and_ids() {
    let long = |n: usize| "x".repeat(n);
    let raw = plan_json(json!([
        { "id": "t", "type": "create_note", "description": "", "payload": { "title": long(MAX_TITLE_CHARS + 1), "bodyMd": "b" } },
        { "id": "d", "type": "create_note", "description": long(MAX_DESCRIPTION_CHARS + 1), "payload": { "bodyMd": "b" } },
        { "id": "b", "type": "create_note", "description": "", "payload": { "bodyMd": long(MAX_BODY_CHARS + 1) } },
        { "id": "n", "type": "delete_note", "description": "", "payload": { "noteId": long(MAX_ID_CHARS + 1) } },
        create("ok"),
    ]));
    let plan = parse_plan(&raw, None).unwrap();
    assert_eq!(plan.actions.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["ok"]);
}

#[test]
fn rejects_malformed_destructive_payloads() {
    let raw = plan_json(json!([
        { "id": "m1", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a"], "bodyMd": "b" } },
        { "id": "m2", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "a"], "bodyMd": "b" } },
        { "id": "m3", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "b"] } },
        { "id": "d1", "type": "delete_note", "description": "", "payload": {} },
        { "id": "u1", "type": "update_note", "description": "", "payload": { "noteId": "a" } },
    ]));
    assert!(parse_plan(&raw, None).is_none());
}

#[test]
fn drops_actions_that_reference_ids_outside_the_allowed_set() {
    let raw = plan_json(json!([
        create("c"),
        { "id": "in", "type": "delete_note", "description": "", "payload": { "noteId": "a" } },
        { "id": "out", "type": "delete_note", "description": "", "payload": { "noteId": "zzz" } },
        { "id": "mix", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "zzz"], "bodyMd": "b" } },
    ]));
    let plan = parse_plan(&raw, Some(&ids(&["a", "b"]))).unwrap();
    assert_eq!(plan.actions.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["c", "in"]);
    assert_eq!(plan.filtered_out_of_scope_count, Some(2));
}

#[test]
fn returns_none_when_every_action_is_out_of_scope() {
    let raw = plan_json(json!([{ "id": "x", "type": "delete_note", "description": "", "payload": { "noteId": "zzz" } }]));
    assert!(parse_plan(&raw, Some(&ids(&["a"]))).is_none());
}

// ── prompt ────────────────────────────────────────────────────────────────────────────────────

#[test]
fn prompt_wraps_context_in_untrusted_delimiters_with_the_fixed_contract_and_empty_skeleton() {
    let p = build_agent_plan_prompt("  지침  ", "CTX");
    assert!(p.starts_with("지침\n\n"));
    assert!(p.contains(&format!("{DATA_BOUNDARY_CONTRACT}\n{UNTRUSTED_DATA_OPEN}\nCTX\n{UNTRUSTED_DATA_CLOSE}")));
    assert!(p.ends_with(SCHEMA_SKELETON));
    assert!(!SCHEMA_SKELETON.contains("Topic 1"), "골격은 값이 빈 형태여야 한다");
}

// ── 후처리 ────────────────────────────────────────────────────────────────────────────────────

fn one_create_plan() -> AiPlan {
    parse_plan(&plan_json(json!([create("c1")])), None).unwrap()
}

#[test]
fn split_appends_a_keep_original_action_when_the_model_only_creates_notes() {
    let plan = ensure_split_original_disposition(one_create_plan(), "orig", "원본");
    let last = plan.actions.last().unwrap();
    assert_eq!((last.kind, last.payload.note_id.as_deref()), (PlanActionType::UpdateNote, Some("orig")));
    assert_eq!(last.payload.title.as_deref(), Some("원본"));
}

#[test]
fn split_does_not_duplicate_a_disposition_the_model_already_gave() {
    let raw = plan_json(json!([create("c1"), { "id": "d", "type": "delete_note", "description": "", "payload": { "noteId": "orig" } }]));
    let plan = parse_plan(&raw, None).unwrap();
    let n = plan.actions.len();
    assert_eq!(ensure_split_original_disposition(plan, "orig", "원본").actions.len(), n);
}

#[test]
fn destinations_are_overwritten_not_trusted() {
    let raw = plan_json(json!([{ "id": "c", "type": "create_note", "description": "", "payload": { "bodyMd": "b", "folderId": "model-invented" } }]));
    let plan = canonicalize_destinations(parse_plan(&raw, None).unwrap(), &HashMap::new(), Some("scoped"));
    assert_eq!(plan.actions[0].payload.folder_id.as_deref(), Some("scoped"));
}

#[test]
fn workspace_create_and_cross_folder_merge_never_become_an_inbox_write() {
    let raw = plan_json(json!([
        create("c"),
        { "id": "m", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "b"], "bodyMd": "b" } },
        { "id": "same", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "c2"], "bodyMd": "b" } },
    ]));
    let notes: HashMap<String, NoteMeta> = [meta("a", "f1"), meta("b", "f2"), meta("c2", "f1")].into_iter().map(|n| (n.id.clone(), n)).collect();
    let plan = canonicalize_destinations(parse_plan(&raw, None).unwrap(), &notes, None);
    assert_eq!(plan.actions.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["same"], "범위 없는 create 와 폴더가 갈린 병합은 빠진다");
    assert_eq!(plan.actions[0].payload.folder_id.as_deref(), Some("f1"));
}

#[test]
fn apply_scope_captures_only_the_notes_and_folders_executable_actions_reference() {
    let raw = plan_json(json!([
        { "id": "u", "type": "update_note", "description": "", "payload": { "noteId": "a", "title": "t" } },
        { "id": "c", "type": "create_note", "description": "", "payload": { "bodyMd": "b", "folderId": "dest" } },
    ]));
    let plan = attach_apply_scope(parse_plan(&raw, None).unwrap(), &[meta("a", "f1"), meta("unused", "f9")], Some("ws".into()));
    let scope = plan.apply_scope.unwrap();
    assert_eq!(scope.workspace_id.as_deref(), Some("ws"));
    assert_eq!(scope.note_revisions.keys().collect::<Vec<_>>(), vec!["a"]);
    assert_eq!(scope.note_revisions["a"], "rev-a");
    assert_eq!(scope.folder_ids, vec!["dest", "f1"]);
}

#[test]
fn restrict_kinds_drops_actions_outside_the_allowed_set_and_none_when_nothing_is_left() {
    let raw = plan_json(json!([create("c"), { "id": "d", "type": "delete_note", "description": "", "payload": { "noteId": "a" } }]));
    let plan = parse_plan(&raw, None).unwrap();
    let kept = restrict_kinds(plan.clone(), Some(&[PlanActionType::CreateNote])).unwrap();
    assert_eq!(kept.actions.len(), 1);
    assert!(restrict_kinds(plan.clone(), Some(&[PlanActionType::MergeNotes])).is_none());
    assert_eq!(restrict_kinds(plan, None).unwrap().actions.len(), 2);
}

// ── finalize ──────────────────────────────────────────────────────────────────────────────────

fn finalize_input<'a>(raw: &'a str, kind: FinalizeKind, notes: Vec<NoteMeta>) -> FinalizeInput<'a> {
    FinalizeInput {
        raw,
        kind,
        allowed_note_ids: notes.iter().map(|n| n.id.clone()).collect(),
        notes,
        folder_id: None,
        workspace_id: Some("ws".into()),
        source_notes: vec![],
        allowed_kinds: None,
    }
}

#[test]
fn finalize_split_adds_original_disposition_and_scopes_to_the_original() {
    let raw = plan_json(json!([create("c1")]));
    let plan = finalize(finalize_input(&raw, FinalizeKind::Split, vec![meta("orig", "f1")])).unwrap();
    assert_eq!(plan.actions[0].payload.folder_id.as_deref(), Some("f1"));
    assert_eq!(plan.actions.last().unwrap().id, "act-original-disposition");
    assert_eq!(plan.apply_scope.unwrap().note_revisions["orig"], "rev-orig");
}

#[test]
fn finalize_fill_keeps_only_update_note_for_the_scoped_note() {
    let raw = plan_json(json!([
        create("c"),
        { "id": "u", "type": "update_note", "description": "", "payload": { "noteId": "orig", "bodyMd": "새 본문" } },
        { "id": "d", "type": "delete_note", "description": "", "payload": { "noteId": "orig" } },
    ]));
    let plan = finalize(finalize_input(&raw, FinalizeKind::Fill, vec![meta("orig", "f1")])).unwrap();
    assert_eq!(plan.actions.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["u"]);
    let only_delete = plan_json(json!([{ "id": "d", "type": "delete_note", "description": "", "payload": { "noteId": "orig" } }]));
    assert!(finalize(finalize_input(&only_delete, FinalizeKind::Fill, vec![meta("orig", "f1")])).is_none());
}

#[test]
fn finalize_merge_pair_scopes_to_the_pair_and_attaches_the_app_loaded_sources() {
    let raw = plan_json(json!([
        { "id": "m", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "b"], "title": "합", "bodyMd": "합본" } },
        { "id": "x", "type": "delete_note", "description": "", "payload": { "noteId": "other" } },
    ]));
    let mut input = finalize_input(&raw, FinalizeKind::MergePair, vec![meta("a", "f1"), meta("b", "f1")]);
    input.source_notes = vec![
        SourceNote { id: "a".into(), title: "A".into(), body_md: "본문A".into() },
        SourceNote { id: "b".into(), title: "B".into(), body_md: "본문B".into() },
    ];
    let plan = finalize(input).unwrap();
    assert_eq!(plan.actions.len(), 1, "쌍 밖 노트를 참조하는 동작은 버려진다");
    assert_eq!(plan.actions[0].payload.folder_id.as_deref(), Some("f1"));
    assert_eq!(plan.actions[0].payload.source_notes.as_ref().unwrap().len(), 2);
    assert_eq!(plan.filtered_out_of_scope_count, Some(1));
}

#[test]
fn finalize_returns_none_when_the_model_gave_nothing_usable() {
    assert!(finalize(finalize_input("죄송합니다", FinalizeKind::Folder, vec![meta("a", "f1")])).is_none());
}

#[test]
fn finalize_with_allowed_kinds_drops_out_of_envelope_actions() {
    let raw = plan_json(json!([create("c"), { "id": "d", "type": "delete_note", "description": "", "payload": { "noteId": "a" } }]));
    let mut input = finalize_input(&raw, FinalizeKind::Folder, vec![meta("a", "f1")]);
    input.folder_id = Some("f1".into());
    input.allowed_kinds = Some(vec![PlanActionType::CreateNote]);
    let plan = finalize(input).unwrap();
    assert_eq!(plan.actions.len(), 1);
}

// ── 병합 2차 패스 ───────────────────────────────────────────────────────────────────────────────

fn merge_candidate_plan() -> AiPlan {
    parse_plan(
        &plan_json(json!([
            create("keep"),
            { "id": "m", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "b"], "title": "요약 단계", "bodyMd": "요약" } },
        ])),
        None,
    )
    .unwrap()
}

fn sources() -> Vec<SourceNote> {
    vec![
        SourceNote { id: "a".into(), title: "A".into(), body_md: "전문 A".into() },
        SourceNote { id: "b".into(), title: "B".into(), body_md: "전문 B".into() },
    ]
}

#[test]
fn merge_draft_replaces_summary_stage_merges_with_exact_ones() {
    let draft = plan_json(json!([{ "id": "dm", "type": "merge_notes", "description": "", "payload": { "sourceNoteIds": ["a", "b"], "title": "합본", "bodyMd": "전문 A 전문 B" } }]));
    let notes = vec![meta("a", "f1"), meta("b", "f1")];
    let plan = apply_merge_draft(merge_candidate_plan(), Some(&draft), Some(&sources()), &ids(&["a", "b"]), &notes, Some("f1"), None).unwrap();
    let merge = plan.actions.iter().find(|a| a.kind == PlanActionType::MergeNotes).unwrap();
    assert_eq!(merge.id, "dm");
    assert_eq!(merge.payload.source_notes.as_ref().unwrap()[0].body_md, "전문 A");
    assert!(plan.actions.iter().any(|a| a.id == "keep"));
}

#[test]
fn merge_draft_failures_leave_no_merge_in_the_plan() {
    let notes = vec![meta("a", "f1"), meta("b", "f1")];
    for (draft, src) in [(None, Some(sources())), (Some("엉뚱한 응답".to_string()), Some(sources())), (Some("x".to_string()), None)] {
        let plan = apply_merge_draft(merge_candidate_plan(), draft.as_deref(), src.as_deref(), &ids(&["a", "b"]), &notes, Some("f1"), None).unwrap();
        assert!(plan.actions.iter().all(|a| a.kind != PlanActionType::MergeNotes));
        assert_eq!(plan.actions.len(), 1);
    }
}

#[test]
fn merge_sources_over_the_limits_do_not_fit() {
    let big = SourceNote { id: "a".into(), title: String::new(), body_md: "x".repeat(MERGE_DRAFT_MAX_BODY_CHARS + 1) };
    assert!(!merge_sources_fit(&[big]));
    let many: Vec<SourceNote> = (0..=MERGE_DRAFT_MAX_SOURCES).map(|i| SourceNote { id: i.to_string(), title: String::new(), body_md: String::new() }).collect();
    assert!(!merge_sources_fit(&many));
    assert!(merge_sources_fit(&sources()));
}
