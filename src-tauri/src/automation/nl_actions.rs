// automation/nl_actions.rs — 자연어 액션 신규 동사(`summarize` · `rewrite`) 실행 엔진(W5).
//
// 공통 파이프라인(`roles.rs` 와 같은 자격 · 프라이버시 게이트 · 일일 상한 · 원격 리댁션 · `ai::record_usage` · `scope_mode` · 지침 노트 · 에이전트 노트):
// - `summarize`: 범위 각 노트마다 대상 폴더(`result.into`)에 요약 노트를 새로 만들고(`create_note`) 원본 링크(`link_notes`) + 저널/지식 봉투/원장 기록.
//   생성된 노트 ID 는 `automation_journal(create_note)` 를 통해 `runs::result_notes` / `roles::step_result` 로 다음 단계(`input_source='prev'`)에 이어진다.
// - `rewrite`: 범위 각 노트의 본문을 지침·지시에 따라 다시 쓰고(`update_section`) 실행 전 `body_md`·`ai_origin` 스냅샷과 실행 후 해시를 `journal::record` 로 남겨
//   `brain_run_undo` (`journal::undo`) 로 이전 판으로 정확히 복원된다.

use super::roles::{self, UserRole};
use super::run::{self, Env, Geocoder, RunOutcome};
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::{self, gate, plan_apply::{create_plan_note_tx, AiPlanActionPayload}, redact, TextTransport};
use crate::repo::automation::{brain, journal, runs::{self, RunCounters}};
use crate::repo::{activity, fts, knowledge, notes, sections};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

#[derive(Debug, Clone)]
struct Candidate {
    id: String,
    title: String,
    folder_id: String,
    folder_name: String,
    created_at: String,
    body: String,
    target_section_id: Option<String>,
    target_section_body: String,
    tainted: bool,
    content_hash: String,
}

fn note_hash(title: &str, body: &str) -> String {
    let mut h = Sha256::new();
    h.update(title.as_bytes());
    h.update(b"\x1f");
    h.update(body.as_bytes());
    hex::encode(h.finalize())
}

fn reject_checkbox(body: &str) -> bool {
    body.lines().any(|l| l.trim_start().starts_with("- [ ]"))
}

fn ensure_source_link(body: &str, title: &str, source_id: &str) -> String {
    let needle = format!("note://{source_id}");
    if body.contains(&needle) {
        return body.to_string();
    }
    let link = super::wiki::md_link(title, source_id);
    if body.trim_end().is_empty() {
        format!("출처: {link}")
    } else {
        format!("{}\n\n출처: {link}", body.trim_end())
    }
}

/// 지침을 못 읽어 돌지 않은 실행의 코드(레드팀 I3) — 오류 메시지 첫 토큰이자 실행 기록 코드.
pub(crate) const GUIDE_MISSING: &str = "guide_missing";

/// 단계가 읽는 지침 — 한 곳(모든 실행 경로가 여기로). 카드(그룹 규칙 `guide_notes`) + 옛 단계 칸 `config.guide_note_id`(방식이 단계마다 달던 것,
/// 카드 목록을 저장할 때 걷힌다 — `card_save::save_guides`)의 글을 **통과 사본에서** 읽는다(`passed::step_guides`). 겹침은 한 번, 여럿이면 제목 머리를 달아 잇고
/// 합친 길이를 `BODY_CAP` 으로 자른다. 하나라도 못 읽으면(휴지통·AI 제외·사본에 글 없음) `guide_missing` 오류 — 지침 없이 돌지 않는다. 빈 노트는 건너뛴다.
pub(crate) fn load_guide_body(conn: &Connection, ws: &str, step_id: &str, local: bool) -> AppResult<Option<String>> {
    let Some(mut parts) = crate::repo::automation::passed::step_guides(conn, ws, step_id)? else {
        return Err(AppError::Validation(format!("{GUIDE_MISSING}: a guide note of this action cannot be read")));
    };
    parts.retain(|(_, body)| !body.trim().is_empty());
    let raw = match parts.len() {
        0 => return Ok(None),
        1 => parts.remove(0).1,
        _ => parts.iter().map(|(title, body)| format!("## {title}\n{body}")).collect::<Vec<_>>().join("\n\n"),
    };
    let redacted = if local { raw } else { redact::redact(&raw).0 };
    Ok(Some(run::body_chars(&redacted, run::BODY_CAP)))
}

pub(crate) fn is_guide_missing(e: &AppError) -> bool {
    matches!(e, AppError::Validation(m) if m.starts_with(GUIDE_MISSING))
}

/// 지침을 못 읽는 실행을 거절한다(모델 호출 0, 입력·원장 그대로) — 자리 잡기 전에 부른다. 다른 거절과 달리 실패로 센다: 재시도 간격이 붙고 "실패 때만" 알림이 나간다.
/// `quiet` = 미리 보기·다시 나누기 — 실패 셈·알림을 건드리지 않는다(`run::close` 와 같은 규칙). 이미 도는 중이면 남의 자리도 건드리지 않는다.
pub(crate) fn refuse_guide_missing(conn: &Connection, ws: &str, step_id: &str, run_id: &str, trigger: &str, dry_run: bool, quiet: bool, now: &str) -> AppResult<RunOutcome> {
    runs::finish_run(conn, run_id, "failed", &RunCounters::default(), Some(GUIDE_MISSING), &json!({ "dry_run": dry_run }), None, now)?;
    let newly_paused = !quiet && runs::try_begin(conn, step_id, now)? && {
        let paused = runs::end_running(conn, step_id, false, trigger == "manual", now)?;
        super::report::notify_run(conn, ws, step_id, run_id);
        paused
    };
    Ok(RunOutcome { run_id: run_id.to_string(), status: "failed".into(), counters: RunCounters::default(), error_code: Some(GUIDE_MISSING.into()), newly_paused })
}

/// 지침 노트 하나의 **지금** (제목, 본문) — 없음·다른 노트북·휴지통·AI 제외 폴더면 None. 빈 노트는 빈 본문.
pub(crate) fn read_guide(conn: &Connection, ws: &str, note_id: &str) -> AppResult<Option<(String, String)>> {
    let row: Option<(String, String, Option<String>, String)> = conn
        .query_row(
            "SELECT f.workspace_id, n.folder_id, n.deleted_at, COALESCE(n.title,'') FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1",
            [note_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(dberr)?;
    let Some((note_ws, folder_id, deleted_at, title)) = row else { return Ok(None) };
    if note_ws != ws || deleted_at.is_some() || gate::is_ai_excluded(conn, &folder_id)? {
        return Ok(None);
    }
    Ok(Some((title, brain::tidy_body(conn, note_id)?)))
}

fn build_system_prompt(conn: &Connection, role: &UserRole, guide_body: Option<&str>) -> String {
    let mut s = if role.kind == "summarize" {
        String::from(
            "You summarize ONE note for a second brain workspace.\n\
             Return ONLY one JSON object: {\"title\": string, \"body_md\": string}.\n\
             - `title`: concise title for the summary note.\n\
             - `body_md`: clear, accurate markdown summary grounded only in the source note (no invented facts, no `- [ ]` task checkboxes).",
        )
    } else {
        String::from(
            "You rewrite ONE note's body in place according to the user's instructions.\n\
             Return ONLY one JSON object: {\"body_md\": string}.\n\
             - `body_md`: rewritten markdown body following the instructions and guide note, preserving factual content from the note (no `- [ ]` task checkboxes).",
        )
    };
    if !role.line.trim().is_empty() {
        s.push_str("\n\n[요청 문장]\n");
        s.push_str(role.line.trim());
    }
    if !role.instruction.trim().is_empty() {
        s.push_str("\n\n[지침]\n");
        s.push_str(role.instruction.trim());
    }
    let fixed: Vec<String> = role.move_to.iter().map(|(_, n)| format!("결과는 「{n}」 폴더에 둔다")).chain(std::iter::once("원본 노트의 사실만 쓴다".to_string())).collect();
    s.push_str(&run::guide_block(&fixed, guide_body));
    let agent_block = roles::agent_note_block(&role.rules.agent_note);
    if !agent_block.is_empty() {
        s.push_str("\n\n");
        s.push_str(&agent_block);
    }
    let mut folders = role.folders.clone();
    if let Some((dest_id, _)) = &role.move_to {
        folders.push(dest_id.clone());
    }
    let rules_block = run::folder_rules_block(conn, "brain", &folders);
    if !rules_block.is_empty() {
        s.push_str("\n\n");
        s.push_str(&rules_block);
    }
    s
}

enum ParsedReply {
    Summarize { title: String, body_md: String },
    Rewrite { body_md: String },
}

fn parse_reply(kind: &str, raw: &str, fallback_title: &str) -> Result<ParsedReply, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty_reply");
    }
    if trimmed.contains('{') {
        let Some(v) = ai::lenient_json(trimmed) else {
            return Err("invalid_json");
        };
        let body = v
            .get("body_md")
            .or_else(|| v.get("body"))
            .or_else(|| v.get("summary"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("missing_body_md")?
            .to_string();
        if kind == "summarize" {
            let title = v
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("요약: {fallback_title}"));
            return Ok(ParsedReply::Summarize { title, body_md: body });
        }
        return Ok(ParsedReply::Rewrite { body_md: body });
    }
    if kind == "summarize" {
        Ok(ParsedReply::Summarize {
            title: format!("요약: {fallback_title}"),
            body_md: trimmed.to_string(),
        })
    } else {
        Ok(ParsedReply::Rewrite {
            body_md: trimmed.to_string(),
        })
    }
}

fn collect_candidates(
    conn: &Connection,
    ws: &str,
    role: &UserRole,
    settle: i64,
    now: chrono::DateTime<chrono::Utc>,
    input: Option<&[String]>,
    arrive: bool,
    cap: usize,
) -> AppResult<Vec<Candidate>> {
    let (list, within) = match input {
        Some(ids) => (serde_json::to_string(ids).unwrap_or_else(|_| "[]".into()), "n.id"),
        None if arrive => (serde_json::to_string(&roles::watched(conn, ws, role)?).unwrap_or_else(|_| "[]".into()), "n.folder_id"),
        None if !role.scope_notes.is_empty() => (serde_json::to_string(&role.scope_notes).unwrap_or_else(|_| "[]".into()), "n.id"),
        None => (serde_json::to_string(&role.folders).unwrap_or_else(|_| "[]".into()), "n.folder_id"),
    };
    let sql = format!(
        "SELECT n.id, n.title, n.created_at, n.folder_id, f.name,
                COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), n.updated_at),
                n.taint
         FROM notes n JOIN folders f ON f.id=n.folder_id
         WHERE f.workspace_id=?1 AND f.ai_excluded=0 AND {inherit} AND n.deleted_at IS NULL AND n.archived_at IS NULL
           AND {within} IN (SELECT value FROM json_each(?2))
         ORDER BY n.created_at DESC, n.id",
        inherit = crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded")
    );
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, String, String, String, Option<String>)> = {
        let mut stmt = conn.prepare(&sql).map_err(dberr)?;
        let rows = stmt
            .query_map(params![ws, list], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };

    let scope_mode = role.scope_mode.as_deref().unwrap_or("new");
    let use_ledger = input.is_none() && scope_mode != "all";
    let mut out = vec![];
    for (id, title, created_at, folder_id, folder_name, last_edit, taint) in rows {
        if out.len() >= cap {
            break;
        }
        let unsettled = settle > 0 && input.is_none() && runs::parse_ts(&last_edit).is_some_and(|t| now - t < chrono::Duration::minutes(settle));
        if unsettled
            || !roles::has_scope_tag(conn, &id, &role.tags)?
            || !super::cond::sql_matches(conn, &role.conds, &id)?
            || !roles::rules_allow(conn, role, &id, input.is_none() && !arrive && role.scope_notes.is_empty())?
        {
            continue;
        }
        if role.kind == "rewrite" && taint.is_some() {
            continue;
        }
        // rewrite 는 섹션 하나를 고쳐 쓴다 — 입력·해시·쓰기가 모두 그 섹션(노트 전체를 읽고 한 섹션에 쓰면 다른 섹션이 중복되고,
        // 해시 기준이 갈려 섹션이 둘 이상인 노트는 매번 "바뀜"이 된다 — AUDIT-2026-11-19 A2). 대상 = 이 카드의 `rewrite` 슬롯(Q2: 재정렬·이름 변경·사람 손질 뒤에도 같은 섹션, Polish).
        // 슬롯이 아직 없으면(첫 실행) 슬롯 없는 첫 글 섹션을 고르되 **여기서는 달지 않는다**(후보 고르기는 시험 운행도 지나므로) — 쓰기 트랜잭션이 `claim` 한다.
        // 옛(슬롯 이전) 카드가 쓴 섹션(`ai_origin` = 이 카드)이 있으면 그것을 먼저 받아들인다. 내용 잠금 노트·풀린 슬롯·빈 칸이 없는 노트는 건너뛰고 기록한다(Q2).
        let (target_section_id, target_section_body) = if role.kind == "rewrite" {
            if conn.query_row("SELECT content_locked FROM notes WHERE id=?1", [&id], |r| r.get::<_, i64>(0)).map_err(dberr)? != 0 {
                crate::diag::warn("automation", "rewrite_note_locked", format!("rewrite {}", role.id));
                continue;
            }
            let sec: Option<(String, String)> = match super::slot::find(conn, &id, "rewrite", Some(&role.id))? {
                Some(slot) if slot.user_released => None,
                Some(slot) => conn.query_row("SELECT id, body_md FROM sections WHERE id=?1 AND kind='text'", [&slot.section_id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)?,
                None => conn
                    .query_row(
                        "SELECT s.id, s.body_md FROM sections s
                         WHERE s.note_id=?1 AND s.kind='text' AND s.id NOT IN (SELECT section_id FROM automation_section_roles)
                         ORDER BY s.ai_origin IS NOT ?2, s.position LIMIT 1",
                        params![id, format!("automation:{}", role.id)],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(dberr)?,
            };
            let Some((sid, sbody)) = sec else {
                crate::diag::warn("automation", "rewrite_no_free_section", format!("rewrite {}", role.id));
                continue;
            };
            (Some(sid), sbody)
        } else {
            (None, String::new())
        };
        let body = if role.kind == "rewrite" { target_section_body.clone() } else { brain::tidy_body(conn, &id)? };
        if body.trim().is_empty() {
            continue;
        }
        let chash = note_hash(&title, &body);
        if use_ledger {
            let prev_ledger: Option<(String, String)> = conn
                .query_row(
                    "SELECT content_hash, def_hash FROM automation_ledger WHERE automation_id=?1 AND note_id=?2",
                    params![role.id, id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(dberr)?;
            if let Some((prev_content, prev_def)) = prev_ledger {
                match scope_mode {
                    "changed" => {
                        let def_changed = role.rules.reprocess_on_change && prev_def != role.def_hash;
                        if prev_content == chash && !def_changed {
                            continue;
                        }
                    }
                    _ => continue,
                }
            }
        }
        out.push(Candidate {
            id,
            title,
            folder_id,
            folder_name,
            created_at,
            body,
            target_section_id,
            target_section_body,
            tainted: taint.is_some(),
            content_hash: chash,
        });
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
pub async fn run_with<T: TextTransport, G: Geocoder>(
    env: &Env<'_, T, G>,
    ws: &str,
    role_id: &str,
    run_id: Option<&str>,
    trigger: &str,
    prev: Option<Vec<String>>,
    dry_run: bool,
    limit: Option<usize>,
) -> AppResult<RunOutcome> {
    let now = (env.clock)();
    let (role, run_id, input, dest_folder_id, guide_body) = {
        let conn = env.db.lock();
        if !roles::load(&conn, ws, false)?.iter().any(|r| r.id == role_id) {
            return Err(AppError::NotFound(format!("role not found: {role_id}")));
        }
        let run_id = match run_id {
            Some(id) => id.to_string(),
            None => runs::create_run(&conn, role_id, trigger, dry_run, &now)?,
        };
        let enabled: bool = conn
            .query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [role_id], |r| r.get::<_, i64>(0))
            .map_err(dberr)?
            != 0;
        let refuse = |code: &str| -> AppResult<RunOutcome> {
            runs::finish_run(&conn, &run_id, "failed", &RunCounters::default(), Some(code), &json!({ "dry_run": dry_run }), None, &now)?;
            Ok(RunOutcome {
                run_id: run_id.clone(),
                status: "failed".into(),
                counters: RunCounters::default(),
                error_code: Some(code.into()),
                newly_paused: false,
            })
        };
        let Some(role) = roles::load_effective(&conn, ws, false)?.into_iter().find(|r| r.id == role_id) else {
            return refuse("not_checked");
        };
        if !matches!(role.kind.as_str(), "summarize" | "rewrite") {
            return refuse("unsupported_kind");
        }
        if !enabled {
            return refuse("disabled");
        }
        if !roles::notebook_on(&conn, ws)? {
            return refuse("brain_off");
        }
        if gate::policy_level_for(&conn, ws)? < gate::AiPolicyLevel::Organize {
            return refuse("policy_level");
        }
        let dest_folder_id = if role.kind == "summarize" {
            let Some((did, _)) = &role.move_to else {
                return refuse("no_dest_folder");
            };
            if gate::is_ai_excluded(&conn, did)? {
                return refuse("dest_excluded");
            }
            Some(did.clone())
        } else {
            None
        };
        let guide_body = match load_guide_body(&conn, ws, &role.id, run::is_local(env.creds)) {
            Err(e) if is_guide_missing(&e) => return refuse_guide_missing(&conn, ws, &role.id, &run_id, trigger, dry_run, dry_run, &now),
            g => g?,
        };
        if !dry_run && role.rules.reprocess_on_change {
            runs::release_changed(&conn, &role.id, &role.def_hash)?;
        }
        let event = roles::event_run(&role, trigger);
        let input = if event {
            let now_t = runs::parse_ts(&now).unwrap_or_else(chrono::Utc::now);
            let mut ids = roles::arrive_pending(&conn, ws, &role, now_t, roles::EVENT_INPUT_CAP)?;
            ids.truncate((role.rules.max_per_run as usize).max(roles::arrive_count(&role).unwrap_or(0)).min(roles::EVENT_INPUT_CAP));
            if !dry_run && roles::arrive_event(&role) != "new" {
                roles::mark_event_seen(&conn, &role, &ids, &now)?;
            }
            Some(ids)
        } else {
            prev.filter(|_| role.input_source == "prev").map(|mut ids| {
                let mut seen = HashSet::new();
                ids.retain(|id| seen.insert(id.clone()));
                ids.truncate(role.rules.max_per_run as usize);
                ids
            })
        };
        if input.as_ref().is_some_and(Vec::is_empty) {
            let rep = json!({ "dry_run": dry_run, "role": role.kind, "input": if event { "event" } else { "prev" }, "skipped": if event { "empty_event" } else { "empty_prev" } });
            runs::finish_run(&conn, &run_id, "ok", &RunCounters::default(), None, &rep, None, &now)?;
            return Ok(RunOutcome {
                run_id,
                status: "ok".into(),
                counters: RunCounters::default(),
                error_code: None,
                newly_paused: false,
            });
        }
        if !dry_run && !runs::try_begin(&conn, &role.id, &now)? {
            return refuse("already_running");
        }
        (role, run_id, input, dest_folder_id, guide_body)
    };

    let creds = env.creds;
    let local = run::is_local(creds);
    let mut c = RunCounters {
        model_used: Some(creds.model.clone().unwrap_or_else(|| "default".into())),
        ..Default::default()
    };
    let mut rep = json!({ "dry_run": dry_run, "role": role.kind });
    let per_run = limit.unwrap_or(role.rules.max_per_run.max(1) as usize).max(1);
    let settle = match trigger {
        "arrive" => roles::settle_min(&role),
        "manual" => 0,
        _ if !role.scope_notes.is_empty() => 0,
        _ => run::SETTLE_MIN,
    };

    let (cands, cap, used) = {
        let conn = env.db.lock();
        let now_t = runs::parse_ts(&(env.clock)()).unwrap_or_else(chrono::Utc::now);
        let cands = collect_candidates(&conn, ws, &role, settle, now_t, input.as_deref(), trigger == "arrive", per_run)?;
        let cap = ai::budget::cap(&conn)?;
        let used = ai::budget::used_today(&conn)?;
        (cands, cap, used)
    };
    c.notes_scanned = cands.len() as i64;

    if dry_run {
        rep["planned_notes"] = json!(cands.iter().map(|n| json!({ "id": n.id, "title": n.title })).collect::<Vec<_>>());
        if let Some(did) = &dest_folder_id {
            rep["dest_folder_id"] = json!(did);
        }
        runs::finish_run(&env.db.lock(), &run_id, "ok", &c, None, &rep, None, &(env.clock)())?;
        return Ok(RunOutcome {
            run_id,
            status: "ok".into(),
            counters: c,
            error_code: None,
            newly_paused: false,
        });
    }

    let mut error_code: Option<String> = None;
    let mut parse_errors = 0i64;
    let mut created_ids: Vec<String> = vec![];
    let mut rewritten_ids: Vec<String> = vec![];
    // E2 — 실행 도중 `?` 오류(DB·저장 관문)가 나도 run 이 `running` 으로 남지 않게 한 덩어리로 감싼다(`roles::run_batch_with` 의 `role_run_failed` 와 같은 닫기) — 아래에서 실패로 닫고 실패 셈을 올린다.
    let work: AppResult<()> = async {
    if ai::gateway::Gateway::check_privacy("brain:nl_action", &creds.provider, &creds.endpoint, creds.ai_enabled).is_err() {
        error_code = Some("ai_disabled".into());
    } else if !cands.is_empty() {
        let system = build_system_prompt(&env.db.lock(), &role, guide_body.as_deref());
        let model = role.model.clone().or_else(|| creds.model.clone());
        let budget = (cap - used).max(0) as usize;
        if budget == 0 {
            rep["note"] = json!("daily_cap_reached");
        }
        let allowed = run::Allowed::baseline(&env.db.lock(), ws, role_id, creds);
        for cand in cands.iter().take(budget) {
            // 노트 사이 — 스위치가 꺼졌으면 더 부르지도 쓰지도 않는다(레드팀 A2).
            if let Some(code) = run::switched_off(env, ws, role_id, &allowed) {
                rep["halted"] = json!(code);
                break;
            }
            let (body_for_ai, red_n) = if local { (cand.body.clone(), 0) } else { redact::redact(&cand.body) };
            c.redactions += red_n as i64;
            let title_for_ai = if local { cand.title.clone() } else { redact::redact(&cand.title).0 };
            let user_payload = json!({
                "note_id": cand.id,
                "title": title_for_ai,
                "folder": cand.folder_name,
                "created": run::local_ts(&cand.created_at).map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default(),
                "body": run::body_chars(&body_for_ai, run::BODY_CAP),
            });
            (env.beat)();
            let send = env.transport.send_text(
                creds.provider.clone(),
                creds.endpoint.clone(),
                creds.api_key.clone(),
                model.clone(),
                system.clone(),
                run::wrap_untrusted(&user_payload),
            );
            let sent = ai::gateway::Gateway::settled(env.db, ws, &run::provider_label(&creds.provider), "brain:nl_action", ai::call_log::with_call_ctx(run::brain_ctx("brain:nl_action"), send)).await; // 실패한 호출도 센다(Q5)
            let raw = match sent {
                Ok(r) => r,
                Err(e) => {
                    error_code = Some(format!("transport: {}", e.to_string().chars().take(160).collect::<String>()));
                    break;
                }
            };
            c.ai_calls += 1;
            let parsed = match parse_reply(&role.kind, &raw, &cand.title) {
                Ok(p) => p,
                Err(why) => {
                    parse_errors += 1;
                    c.skipped_count += 1;
                    crate::diag::warn("automation", "nl_action_parse_failed", format!("{}: {why}", role.id));
                    continue;
                }
            };

            let stamp = (env.clock)();
            let mut conn = env.db.lock();
            if gate::is_ai_excluded(&conn, &cand.folder_id)? {
                c.skipped_count += 1;
                continue;
            }
            match parsed {
                ParsedReply::Summarize { title, body_md } => {
                    let Some(dest_id) = dest_folder_id.as_deref() else { continue };
                    if gate::is_ai_excluded(&conn, dest_id)? || reject_checkbox(&body_md) {
                        parse_errors += 1;
                        c.skipped_count += 1;
                        continue;
                    }
                    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
                    let final_body = ensure_source_link(&body_md, &cand.title, &cand.id);
                    let summary_id = create_plan_note_tx(&tx, dest_id, Some(&title), &final_body, &stamp)?;
                    let origin = format!("automation:{}", role.id);
                    tx.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", params![origin, summary_id]).map_err(dberr)?;
                    let create_payload = AiPlanActionPayload {
                        folder_id: Some(dest_id.to_string()),
                        title: Some(title.clone()),
                        body_md: Some(final_body),
                        ..Default::default()
                    };
                    journal::record(&tx, &run_id, "create_note", &summary_id, &create_payload, json!({}), &stamp)?;

                    let link_payload = AiPlanActionPayload {
                        note_id: Some(summary_id.clone()),
                        to_note_id: Some(cand.id.clone()),
                        ..Default::default()
                    };
                    let link_pre = journal::snapshot(&tx, "link_notes", &link_payload)?;
                    knowledge::cite_note(&tx, &summary_id, &cand.id)?;
                    journal::record(&tx, &run_id, "link_notes", &summary_id, &link_payload, link_pre, &stamp)?;
                    knowledge::note_written(&tx, &summary_id, knowledge::Writer::Ai, &stamp)?;
                    if cand.tainted {
                        notes::mark_tainted(&tx, &summary_id, "derived")?;
                        crate::repo::automation::note_trace::mark(&tx, &summary_id, &role.id, &run_id, crate::repo::automation::note_trace::act::MARKED, crate::repo::automation::note_trace::Reason::TaintedDerived, &stamp);
                    }
                    activity::record_tx_as(&tx, ws, Some(&summary_id), activity::KIND_CREATE, &title, None, Some(&origin))?;
                    runs::ledger_mark(&tx, &role.id, &cand.id, &role.def_hash, &cand.content_hash, "processed", &run_id, &stamp)?;
                    crate::repo::automation::note_trace::put(&tx, &cand.id, Some(&role.id), Some(&run_id), crate::repo::automation::note_trace::act::CREATED, crate::repo::automation::note_trace::Reason::SummaryCreated, Some(&json!({ "summary_id": summary_id })), &stamp);
                    tx.commit().map_err(dberr)?;
                    crate::events::publish_with_origin("automation", Some(&summary_id), false);
                    created_ids.push(summary_id);
                    c.applied_count += 1;
                }
                ParsedReply::Rewrite { body_md } => {
                    let Some(sid) = cand.target_section_id.as_deref() else { continue };
                    if reject_checkbox(&body_md) {
                        parse_errors += 1;
                        c.skipped_count += 1;
                        continue;
                    }
                    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
                    // 모델을 부르는 동안 잠겼을 수 있다 — 후보 고르기의 잠금 검사는 쓰기 전에 낡는다.
                    if tx.query_row("SELECT content_locked FROM notes WHERE id=?1", [&cand.id], |r| r.get::<_, i64>(0)).map_err(dberr)? != 0 {
                        crate::diag::warn("automation", "rewrite_note_locked", format!("rewrite {}", role.id));
                        c.skipped_count += 1;
                        continue;
                    }
                    let current_body: Option<String> = tx
                        .query_row("SELECT body_md FROM sections WHERE id=?1", [sid], |r| r.get(0))
                        .optional()
                        .map_err(dberr)?;
                    if current_body.as_deref() != Some(cand.target_section_body.as_str()) {
                        c.skipped_count += 1;
                        continue;
                    }
                    let payload = AiPlanActionPayload {
                        note_id: Some(cand.id.clone()),
                        section_id: Some(sid.to_string()),
                        ..Default::default()
                    };
                    // 슬롯은 쓰기와 같은 트랜잭션에서 단다 — 쓰기가 실패하면 함께 사라진다. 다른 카드가 그새 같은 섹션을 가져갔으면(PK) 건너뛴다.
                    if super::slot::claim(&tx, sid, "rewrite", Some(&role.id)).is_err() || super::slot::guard_write(&tx, sid, &cand.target_section_body, &body_md, &role.id).is_err() {
                        c.skipped_count += 1;
                        continue;
                    }
                    let pre = journal::snapshot(&tx, "update_section", &payload)?;
                    sections::write_body_tx(&tx, &cand.id, sid, &body_md, &stamp)?;
                    let origin = format!("automation:{}", role.id);
                    tx.execute("UPDATE sections SET ai_origin=?1 WHERE id=?2", params![origin, sid]).map_err(dberr)?;
                    fts::fts_upsert(&tx, &cand.id)?;
                    knowledge::note_written(&tx, &cand.id, knowledge::Writer::Ai, &stamp)?;
                    activity::record_tx_as(&tx, ws, Some(&cand.id), activity::KIND_EDIT, &cand.title, None, Some(&origin))?;
                    journal::record(&tx, &run_id, "update_section", &cand.id, &payload, pre, &stamp)?;
                    let new_hash = note_hash(&cand.title, &body_md);
                    runs::ledger_mark(&tx, &role.id, &cand.id, &role.def_hash, &new_hash, "processed", &run_id, &stamp)?;
                    crate::repo::automation::note_trace::mark(&tx, &cand.id, &role.id, &run_id, crate::repo::automation::note_trace::act::REWRITTEN, crate::repo::automation::note_trace::Reason::NlRewritten, &stamp);
                    tx.commit().map_err(dberr)?;
                    crate::events::publish_with_origin("automation", Some(&cand.id), false);
                    rewritten_ids.push(cand.id.clone());
                    c.applied_count += 1;
                }
            }
        }
    }

        Ok(())
    }
    .await;
    if let Err(e) = work {
        crate::diag::error("automation", "nl_action_run_failed", format!("{e}"));
        error_code = Some("internal_error".into());
    }

    let ok = error_code.is_none() && parse_errors == 0;
    let status = if ok { "ok" } else if c.applied_count > 0 { "partial" } else { "failed" };
    let end = (env.clock)();
    let conn = env.db.lock();
    rep["notify"] = json!(super::report::group_notify(&conn, &role.id));
    if parse_errors > 0 {
        rep["parse_errors"] = json!(parse_errors);
    }
    if !created_ids.is_empty() {
        rep["created_note_ids"] = json!(created_ids);
    }
    if !rewritten_ids.is_empty() {
        rep["rewritten_note_ids"] = json!(rewritten_ids);
    }
    runs::finish_run(&conn, &run_id, status, &c, error_code.as_deref(), &rep, None, &end)?;
    let paused = runs::end_running(&conn, &role.id, ok, trigger == "manual", &end)?;
    super::report::notify_run(&conn, ws, &role.id, &run_id);
    Ok(RunOutcome {
        run_id,
        status: status.into(),
        counters: c,
        error_code,
        newly_paused: paused,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::run::tests::{later, local, rt, Fake, NoGeo};
    use crate::repo::automation::{def, groups, passed};
    use parking_lot::Mutex;

    fn mk_note(conn: &mut Connection, folder_id: &str, title: &str, body: &str) -> String {
        let id = notes::create(conn, folder_id, Some(title.into()), None).unwrap().note.id;
        let sid: String = conn.query_row("SELECT id FROM sections WHERE note_id=?1 ORDER BY position LIMIT 1", [&id], |r| r.get(0)).unwrap();
        conn.execute("UPDATE sections SET body_md=?1 WHERE id=?2", params![body, sid]).unwrap();
        id
    }

    fn mk_checked_role(conn: &Connection, ws: &str, mut inp: def::SaveInput) -> String {
        let gid = groups::save_group(
            conn,
            &groups::GroupInput {
                workspace_id: ws.to_string(),
                name: format!("g-{}", inp.name),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                enabled: true,
                rules: None,
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        inp.workspace_id = ws.to_string();
        inp.trigger_kind = "manual".into();
        inp.trigger = json!({});
        let id = def::save(conn, &inp, "2026-11-13T00:00:00Z").unwrap();
        groups::place(conn, &id, &gid, Some(0)).unwrap();
        roles::set_enabled(conn, &id, true).unwrap();
        assert!(passed::check(conn, &gid, "2026-11-13T01:00:00Z").unwrap().ok);
        id
    }

    /// W5 시나리오 1: `summarize` 실행 → 대상 폴더에 원본 링크가 든 요약 노트 생성 + `step_result` 연계 → `journal::undo` 로 생성 노트 삭제 복구.
    #[test]
    fn w5_summarize_creates_linked_summary_note_and_undo_removes_it() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let src_id = mk_note(&mut conn, &material, "주간 회의", "다음 주 화요일 출시 확정. 담당자는 민수.");

        let role_id = mk_checked_role(
            &conn,
            &ws,
            def::SaveInput {
                kind: "summarize".into(),
                name: "회의 요약".into(),
                instruction: "결론만 요약".into(),
                scope: json!({ "notes": [src_id] }),
                result: json!({ "into": { "folders": [record] } }),
                config: json!({ "line": "핵심 결론을 요약한다", "verb_word": "요약한다" }),
                grade_overrides: json!({}),
                ..Default::default()
            },
        );

        let fake = Fake::new(|_, _| Ok(json!({ "title": "주간 회의 요약", "body_md": "다음 주 화요일 출시 확정." }).to_string()));
        let db = Mutex::new(conn);
        let creds = local();
        let clock = later;
        let beat = || {};
        let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
        let out = rt().block_on(run_with(&env, &ws, &role_id, None, "manual", None, false, None)).unwrap();

        assert_eq!(out.status, "ok");
        assert_eq!(out.counters.applied_count, 1);
        assert_eq!(out.counters.ai_calls, 1);

        let chained = roles::step_result(&db.lock(), &ws, &role_id).unwrap();
        assert_eq!(chained.len(), 1, "생성된 요약 노트 id 가 다음 단계 prev 입력으로 이어진다");
        let created_id = &chained[0];

        {
            let conn = db.lock();
            let (folder_id, deleted_at): (String, Option<String>) =
                conn.query_row("SELECT folder_id, deleted_at FROM notes WHERE id=?1", [created_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            assert_eq!(folder_id, record);
            assert!(deleted_at.is_none());
            let body = brain::tidy_body(&conn, created_id).unwrap();
            assert!(body.contains("다음 주 화요일 출시 확정."));
            assert!(body.contains(&format!("note://{src_id}")));
            let origin: Option<String> = conn.query_row("SELECT ai_origin FROM sections WHERE note_id=?1 LIMIT 1", [created_id], |r| r.get(0)).unwrap();
            assert_eq!(origin.as_deref(), Some(format!("automation:{role_id}").as_str()));
            let link_cnt: i64 = conn
                .query_row("SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", params![created_id, src_id], |r| r.get(0))
                .unwrap();
            assert_eq!(link_cnt, 1);
        }

        journal::undo(&mut db.lock(), &out.run_id, None, "2026-11-13T02:00:00Z").unwrap();
        let deleted_after: Option<String> = db.lock().query_row("SELECT deleted_at FROM notes WHERE id=?1", [created_id], |r| r.get(0)).unwrap();
        assert!(deleted_after.is_some(), "되돌리기 후 생성된 요약 노트가 삭제(휴지통)되어야 한다");
    }

    /// W3 E2 — 요약 실행 도중 쓰기 실패(`?`)가 나도 run 이 `running` 으로 남지 않고 실패로 닫히며 실패 셈이 오른다.
    #[test]
    fn w3_write_failure_mid_run_closes_the_run_as_failed_and_counts_it() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let src_id = mk_note(&mut conn, &material, "주간 회의", "다음 주 화요일 출시 확정.");
        let role_id = mk_checked_role(&conn, &ws, def::SaveInput { kind: "summarize".into(), name: "회의 요약".into(), instruction: "결론만".into(), scope: json!({ "notes": [src_id] }), result: json!({ "into": { "folders": [record] } }), config: json!({ "line": "핵심 결론을 요약한다", "verb_word": "요약한다" }), grade_overrides: json!({}), ..Default::default() });
        conn.execute("CREATE TRIGGER no_ledger BEFORE INSERT ON automation_ledger BEGIN SELECT RAISE(ABORT, 'boom'); END", []).unwrap();
        let fake = Fake::new(|_, _| Ok(json!({ "title": "요약", "body_md": "출시 확정." }).to_string()));
        let db = Mutex::new(conn);
        let (creds, clock, beat) = (local(), later, || {});
        let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
        let out = rt().block_on(run_with(&env, &ws, &role_id, None, "manual", None, false, None)).unwrap();
        assert_eq!((out.status.as_str(), out.error_code.as_deref()), ("failed", Some("internal_error")));
        let (status, fails, running): (String, i64, Option<String>) = db.lock().query_row("SELECT status, fail_count, running_since FROM automation_state WHERE automation_id=?1", [&role_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!((status.as_str(), fails, running), ("failing", 1, None), "자리가 풀리고 실패 셈이 올랐다");
        let run_status: String = db.lock().query_row("SELECT status FROM automation_runs WHERE id=?1", [&out.run_id], |r| r.get(0)).unwrap();
        assert_eq!(run_status, "failed");
    }

    /// W5 시나리오 2: `rewrite` 실행(지침 노트/`config.line` 반영) → 본문 변경 확인 → `journal::undo` 로 이전 본문·`ai_origin` 정확 복구.
    #[test]
    fn w5_rewrite_uses_guide_and_line_and_undo_restores_exact_previous_body() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let guide_id = mk_note(&mut conn, &material, "작성 지침", "항목은 딱 두 줄 불릿으로만 쓴다.");
        let tgt_id = mk_note(&mut conn, &material, "거친 메모", "첫째 안건.\n둘째 안건.");

        let role_id = mk_checked_role(
            &conn,
            &ws,
            def::SaveInput {
                kind: "rewrite".into(),
                name: "메모 다듬기".into(),
                instruction: "깔끔하게".into(),
                scope: json!({ "notes": [tgt_id] }),
                result: json!({ "where": "note_itself" }),
                config: json!({
                    "guide_note_id": guide_id,
                    "line": "불릿 두 줄로 고쳐 쓴다",
                    "verb_word": "고쳐 쓴다"
                }),
                grade_overrides: json!({}),
                ..Default::default()
            },
        );

        let fake = Fake::new(|sys, _| {
            assert!(sys.contains("항목은 딱 두 줄 불릿으로만 쓴다."));
            assert!(sys.contains("불릿 두 줄로 고쳐 쓴다"));
            Ok(json!({ "body_md": "- 첫째 안건 정리\n- 둘째 안건 정리" }).to_string())
        });
        let db = Mutex::new(conn);
        let creds = local();
        let clock = later;
        let beat = || {};
        let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
        let out = rt().block_on(run_with(&env, &ws, &role_id, None, "manual", None, false, None)).unwrap();

        assert_eq!(out.status, "ok");
        assert_eq!(out.counters.applied_count, 1);
        {
            let conn = db.lock();
            assert_eq!(brain::tidy_body(&conn, &tgt_id).unwrap(), "- 첫째 안건 정리\n- 둘째 안건 정리");
            let origin: Option<String> = conn.query_row("SELECT ai_origin FROM sections WHERE note_id=?1 LIMIT 1", [&tgt_id], |r| r.get(0)).unwrap();
            assert_eq!(origin.as_deref(), Some(format!("automation:{role_id}").as_str()));
        }

        journal::undo(&mut db.lock(), &out.run_id, None, "2026-11-13T02:00:00Z").unwrap();
        {
            let conn = db.lock();
            assert_eq!(brain::tidy_body(&conn, &tgt_id).unwrap(), "첫째 안건.\n둘째 안건.");
            let origin: Option<String> = conn.query_row("SELECT ai_origin FROM sections WHERE note_id=?1 LIMIT 1", [&tgt_id], |r| r.get(0)).unwrap();
            assert_eq!(origin, None, "이전 ai_origin 도 정확히 복구된다");
        }
    }

    /// W5 시나리오 6: `dry_run` 은 DB/AI 쓰기 없이 계획만 반환하고, `scope_mode='changed'` 는 본문 변경 시에만 다시 실행한다.
    #[test]
    fn w5_dry_run_writes_nothing_and_scope_mode_changed_tracks_edits() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let n1 = mk_note(&mut conn, &material, "원본", "초기 내용");

        let sum_id = mk_checked_role(
            &conn,
            &ws,
            def::SaveInput {
                kind: "summarize".into(),
                name: "드라이런 요약".into(),
                scope: json!({ "notes": [n1] }),
                result: json!({ "into": { "folders": [record] } }),
                config: json!({}),
                grade_overrides: json!({}),
                ..Default::default()
            },
        );
        let rew_id = mk_checked_role(
            &conn,
            &ws,
            def::SaveInput {
                kind: "rewrite".into(),
                name: "변경 재실행".into(),
                scope: json!({ "notes": [n1] }),
                result: json!({ "where": "note_itself" }),
                config: json!({ "scope_mode": "changed" }),
                grade_overrides: json!({}),
                ..Default::default()
            },
        );

        let fake = Fake::new(|_, _| Ok(json!({ "body_md": "AI 1차 수정" }).to_string()));
        let db = Mutex::new(conn);
        let creds = local();
        let clock = later;
        let beat = || {};
        let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };

        let dry = rt().block_on(run_with(&env, &ws, &sum_id, None, "manual", None, true, None)).unwrap();
        assert_eq!(dry.status, "ok");
        assert_eq!(dry.counters.notes_scanned, 1);
        assert_eq!(dry.counters.applied_count, 0);
        assert_eq!(fake.calls(), 0, "dry_run 은 AI 호출이 없다");
        let rec_cnt: i64 = db.lock().query_row("SELECT COUNT(*) FROM notes WHERE folder_id=?1", [&record], |r| r.get(0)).unwrap();
        assert_eq!(rec_cnt, 0, "dry_run 은 노트를 생성하지 않는다");

        let r1 = rt().block_on(run_with(&env, &ws, &rew_id, None, "manual", None, false, None)).unwrap();
        assert_eq!(r1.counters.applied_count, 1);
        let r2 = rt().block_on(run_with(&env, &ws, &rew_id, None, "manual", None, false, None)).unwrap();
        assert_eq!(r2.counters.notes_scanned, 0, "바뀐 게 없으면 scope_mode='changed' 가 건너뛴다");

        {
            let conn = db.lock();
            let sid: String = conn.query_row("SELECT id FROM sections WHERE note_id=?1 LIMIT 1", [&n1], |r| r.get(0)).unwrap();
            conn.execute("UPDATE sections SET body_md='사용자가 고친 내용' WHERE id=?1", [&sid]).unwrap();
        }
        let r3 = rt().block_on(run_with(&env, &ws, &rew_id, None, "manual", None, false, None)).unwrap();
        assert_eq!(r3.counters.applied_count, 1, "본문이 바뀌면 다시 실행한다");
        // 원장은 다시 처리한 뒤 새 해시로 갱신된다 — 옛 해시가 남으면 매 실행 다시 쓴다(AUDIT-2026-11-19 A1).
        let r4 = rt().block_on(run_with(&env, &ws, &rew_id, None, "manual", None, false, None)).unwrap();
        assert_eq!(r4.counters.notes_scanned, 0, "다시 처리한 뒤엔 또 바뀔 때까지 건너뛴다");
    }

    /// A2·A3: 섹션이 여럿인 노트 — rewrite 는 한 섹션만 읽고·쓰고·해시하며, 재정렬해도 자기가 쓴 섹션을 고친다.
    #[test]
    fn rewrite_owns_one_section_across_reorder() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let n1 = mk_note(&mut conn, &material, "원본", "초기 내용");
        let human = crate::repo::sections::create_with_body_and_kind_and_origin(&mut conn, &n1, Some("메모".into()), "손으로 쓴 메모".into(), None, None).unwrap().id;
        let rew_id = mk_checked_role(
            &conn,
            &ws,
            def::SaveInput {
                kind: "rewrite".into(),
                name: "다중 섹션".into(),
                scope: json!({ "notes": [n1] }),
                result: json!({ "where": "note_itself" }),
                config: json!({ "scope_mode": "changed" }),
                grade_overrides: json!({}),
                ..Default::default()
            },
        );
        // 부를 때마다 다른 답 — 같은 답이면 새 해시가 옛 해시와 우연히 같아 원장 갱신 누락(A1)을 못 잡는다.
        let n = std::sync::atomic::AtomicUsize::new(0);
        let fake = Fake::new(move |_, _| Ok(json!({ "body_md": format!("AI 수정 {}", n.fetch_add(1, std::sync::atomic::Ordering::SeqCst)) }).to_string()));
        let db = Mutex::new(conn);
        let creds = local();
        let clock = later;
        let beat = || {};
        let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
        let run = || rt().block_on(run_with(&env, &ws, &rew_id, None, "manual", None, false, None)).unwrap();
        assert_eq!(run().counters.applied_count, 1);
        assert_eq!(run().counters.notes_scanned, 0, "섹션이 둘이어도 바뀐 게 없으면 건너뛴다");
        let body_of = |sid: &str| -> String { db.lock().query_row("SELECT body_md FROM sections WHERE id=?1", [sid], |r| r.get(0)).unwrap() };
        assert_eq!(body_of(&human), "손으로 쓴 메모", "다른 섹션은 그대로");
        // 손글 섹션을 맨 위로 올리고 AI 섹션을 고친다 → 다음 실행은 AI 섹션을 고쳐 쓴다(손글은 그대로).
        let ai_sid: String = db.lock().query_row("SELECT id FROM sections WHERE note_id=?1 AND id<>?2", params![n1, human], |r| r.get(0)).unwrap();
        crate::repo::sections::reorder(&mut db.lock(), &n1, &[human.clone(), ai_sid.clone()]).unwrap();
        db.lock().execute("UPDATE sections SET body_md='사용자가 고침' WHERE id=?1", [&ai_sid]).unwrap();
        assert_eq!(run().counters.applied_count, 1);
        assert_eq!(body_of(&ai_sid), "AI 수정 1");
        assert_eq!(body_of(&human), "손으로 쓴 메모", "재정렬해도 손글 섹션은 덮지 않는다");
        let sent = fake.seen.lock().last().map(|(_, u)| u.clone()).unwrap_or_default();
        assert!(!sent.contains("손으로 쓴 메모"), "입력도 대상 섹션만: {sent}");
        assert_eq!(run().counters.notes_scanned, 0, "다시 쓴 뒤 원장이 새 해시로 갱신된다(A1)");
    }

    /// Q2: rewrite 카드는 `rewrite` 슬롯으로 섹션을 잡는다 — 이름을 바꾸고 재정렬하고 사람이 고쳐도 같은 섹션, 둘째 카드는 이미 슬롯 잡힌 섹션을 건너뛰고(빈 칸 없으면 기록하고 건너뜀),
    /// 내용 잠금 노트는 쓰지 않는다.
    #[test]
    fn rewrite_slot_survives_rename_and_edit_second_card_and_lock_are_refused() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let n1 = mk_note(&mut conn, &material, "원본", "초기 내용");
        let mk = |conn: &Connection, name: &str| {
            mk_checked_role(conn, &ws, def::SaveInput { kind: "rewrite".into(), name: name.into(), scope: json!({ "notes": [n1] }), result: json!({ "where": "note_itself" }), config: json!({ "scope_mode": "all" }), grade_overrides: json!({}), ..Default::default() })
        };
        let (a, b) = (mk(&conn, "카드 A"), mk(&conn, "카드 B"));
        let n = std::sync::atomic::AtomicUsize::new(0);
        let fake = Fake::new(move |_, _| Ok(json!({ "body_md": format!("AI 수정 {}", n.fetch_add(1, std::sync::atomic::Ordering::SeqCst)) }).to_string()));
        let db = Mutex::new(conn);
        let creds = local();
        let clock = later;
        let beat = || {};
        let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
        let run = |id: &str| rt().block_on(run_with(&env, &ws, id, None, "manual", None, false, None)).unwrap().counters.applied_count;
        let sid: String = db.lock().query_row("SELECT id FROM sections WHERE note_id=?1", [&n1], |r| r.get(0)).unwrap();
        let body_of = |s: &str| -> String { db.lock().query_row("SELECT body_md FROM sections WHERE id=?1", [s], |r| r.get(0)).unwrap() };
        assert_eq!(run(&a), 1);
        assert_eq!(crate::automation::slot::find(&db.lock(), &n1, "rewrite", Some(&a)).unwrap().unwrap().section_id, sid, "첫 실행이 슬롯을 단다");
        // 이름 변경 + 사람 손질(출처 지움) 뒤에도 같은 섹션.
        db.lock().execute("UPDATE sections SET name='내가 바꾼 이름', body_md='사람이 고침', ai_origin=NULL WHERE id=?1", [&sid]).unwrap();
        assert_eq!(run(&a), 1);
        assert_eq!(body_of(&sid), "AI 수정 1");
        // 글 섹션이 하나뿐이고 그게 A 의 것 → 둘째 카드는 건너뛴다.
        assert_eq!(run(&b), 0);
        assert_eq!(body_of(&sid), "AI 수정 1");
        assert!(crate::automation::slot::find(&db.lock(), &n1, "rewrite", Some(&b)).unwrap().is_none());
        // 풀리면 A 도 멈춘다.
        db.lock().execute("UPDATE automation_section_roles SET user_released=1 WHERE section_id=?1", [&sid]).unwrap();
        assert_eq!(run(&a), 0);
        db.lock().execute("UPDATE automation_section_roles SET user_released=0 WHERE section_id=?1", [&sid]).unwrap();
        // 내용 잠금 노트는 쓰지 않는다.
        db.lock().execute("UPDATE notes SET content_locked=1 WHERE id=?1", [&n1]).unwrap();
        assert_eq!(run(&a), 0);
        assert_eq!(body_of(&sid), "AI 수정 1");
    }

    /// 모델을 부르는 동안 노트가 잠기면(후보 고르기의 잠금 검사는 이미 지났다) 쓰기 트랜잭션이 다시 확인해 막는다.
    #[test]
    fn rewrite_refuses_a_note_locked_during_the_model_call() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let n1 = mk_note(&mut conn, &material, "원본", "초기 내용");
        let rid = mk_checked_role(&conn, &ws, def::SaveInput { kind: "rewrite".into(), name: "잠금".into(), scope: json!({ "notes": [n1] }), result: json!({ "where": "note_itself" }), config: json!({ "scope_mode": "all" }), grade_overrides: json!({}), ..Default::default() });
        let db = std::sync::Arc::new(Mutex::new(conn));
        let db2 = db.clone();
        let n1c = n1.clone();
        let fake = Fake::new(move |_, _| {
            db2.lock().execute("UPDATE notes SET content_locked=1 WHERE id=?1", [&n1c]).unwrap();
            Ok(json!({ "body_md": "AI 수정" }).to_string())
        });
        let creds = local();
        let clock = later;
        let beat = || {};
        let env = Env { db: &*db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
        let out = rt().block_on(run_with(&env, &ws, &rid, None, "manual", None, false, None)).unwrap();
        assert_eq!(out.counters.applied_count, 0);
        let body: String = db.lock().query_row("SELECT body_md FROM sections WHERE note_id=?1", [&n1], |r| r.get(0)).unwrap();
        assert_eq!(body, "초기 내용");
    }

    /// 레드팀 P1(AUDIT-2026-11-30) — 부모 폴더에 건 AI 제외는 자식 폴더의 노트까지 막는다. 후보 SQL 이 자기 칸만 보면
    /// 자식 노트의 제목·본문이 전송된 뒤에야 사후 검사가 쓰기를 막았다. 카드를 만든 **뒤에** 부모를 제외한다(실제 순서).
    #[test]
    fn redteam_p1_inherited_ai_exclusion_blocks_summarize_before_any_model_call() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let record = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let p = crate::repo::folders::create(&conn, "비공개", Some(ws.clone()), None, None, None, None).unwrap().id;
        let c = crate::repo::folders::create(&conn, "비공개 하위", Some(ws.clone()), None, None, None, Some(p.clone())).unwrap().id;
        let secret = mk_note(&mut conn, &c, "비밀 회의", "숨길 본문");
        crate::repo::note_tags::set_tags(&mut conn, &secret, vec!["비밀태그".into()]).unwrap();
        let role_id = mk_checked_role(&conn, &ws, def::SaveInput { kind: "summarize".into(), name: "하위 요약".into(), instruction: "요약".into(), scope: json!({ "folders": [c] }), result: json!({ "into": { "folders": [record] } }), config: json!({ "line": "핵심을 요약한다", "verb_word": "요약한다" }), grade_overrides: json!({}), ..Default::default() });
        // 오래된 노트(최근 사람 편집 건너뛰기 규칙 밖) — 범위 폴더를 훑는 실제 경로를 탄다.
        conn.execute("UPDATE notes SET updated_at='2020-01-01T00:00:00Z' WHERE id=?1", [&secret]).unwrap();
        conn.execute("UPDATE sections SET updated_at='2020-01-01T00:00:00Z' WHERE note_id=?1", [&secret]).unwrap();
        crate::repo::folders::set_exclusions(&mut conn, &p, false, true).unwrap();

        assert!(!crate::automation::isolate::vocabulary(&conn, &ws).unwrap().iter().any(|t| t == "비밀태그"), "제외 폴더 노트의 태그는 어휘에 없다");
        assert!(crate::automation::run::source_folders_for(&conn, &ws, &json!({ "folders": [c] })).unwrap().is_empty(), "제외된 폴더는 읽을 폴더가 아니다");

        let fake = Fake::new(|_, _| Ok(json!({ "title": "요약", "body_md": "x" }).to_string()));
        let db = Mutex::new(conn);
        let (creds, clock, beat) = (local(), later, || {});
        let env = Env { db: &db, transport: &fake, geo: &NoGeo, creds: &creds, clock: &clock, beat: &beat };
        let out = rt().block_on(run_with(&env, &ws, &role_id, None, "manual", None, false, None)).unwrap();
        assert_eq!(out.status, "ok");
        assert_eq!(fake.calls(), 0, "상속 제외 폴더의 노트는 모델에 가지 않는다");
    }
}
