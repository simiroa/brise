// automation/answer.rs — 질문 답변(알려주기) 역할 `answer`(PLAN-2026-11-10-brain-roles W5, GRILL Q5). AI 프리셋을 **참조**(`config.preset_id` — 지침 글은 복사하지 않는다, 원본 하나)해
// 정해진 시각에(또는 [지금 실행]으로) 프롬프트 하나를 **챗 한 턴과 같은 엔진**(`commands::pet::pet_chat_turn`)으로 돌려, 답을 기록 폴더(없으면 받은편지함) 노트 하나로
// 남기고 챗에 배달 카드를 단다. 다른 노트는 고치지 않는다 — 턴은 칩만 내고(쓰기 0), 여기서 쓰는 것은 결과 노트 하나뿐이다.
//
// 예전의 프리셋 `schedule`(scheduled.rs)을 대체한다: 언제 = 역할의 `repeat` 트리거(`{rrule,time,start}` — 반복 판정은 다른 역할과 같은 `automation::repeat_due`
// = `due::rrule_latest_slot` + 워터마크, 두 번째 스케줄러는 없다), 마지막 결과 = `automation_runs`, 켜짐 = `automation_state.enabled`.
//
// 노트북: 엔진(`pet_chat_turn`)이 **활성 노트북**의 범위·게이트로 돌기 때문에 역할의 노트북이 활성일 때만 돈다 — 아니면 밀린 슬롯이 그대로 남아 돌아왔을 때 한 번(1회 따라잡기).
// ponytail: 노트북 고정 실행이 필요해지면 pet_chat_turn 에 workspace 재정의를 넣는다(지금은 설정 읽기·RAG 가 모두 활성 노트북 기준).
// 스위치: 행별 켜짐에 더해 **세컨드 브레인 스위치**(기기 일시정지 · 노트북 정돈 켜짐)에 묶인다 — 꺼지면 답변 역할도 멈춘다(GRILL-2026-11-11 Q1, 예전엔 브레인을 꺼도 돌았다).
// 판정은 워커(`automation::cycle`·`run_role`)가 한다 — 이 파일의 `run_role` 은 행 켜짐·노트북 활성만 본다.
use crate::commands::AppState;
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::automation::runs::{self, RunCounters};
use crate::repo::ai::{self, TextTransport, VisionTransport};
use crate::repo::pet;
use crate::repo::settings;
use crate::repo::web_search::WebTools;
use chrono::{Local, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub const PRESETS_KEY: &str = "ai_action_presets";
/// 결과 노트 섹션의 `ai_origin`.
pub const ORIGIN: &str = "scheduled_run";
/// 하루(로컬) 질문 답변 실행 상한 — 모든 역할·[지금 실행] 합계. 한 번 = 도구 루프 포함 최대 6회 호출(원격, W5)이라 60회/일 남짓이 천장.
/// ponytail: 상수 — 반복은 날짜 단위 rrule 이라 역할당 하루 1회가 보통이고, 실제 폭주 경로는 [지금 실행] 연타뿐이다.
/// `brain_daily_call_cap`(세컨드 브레인 정돈 호출 수, 노트북별·`ai_usage.action_type='automation'`)과 섞지 않는다.
pub const ANSWER_RUNS_PER_DAY: i64 = 10;
/// 결과 노트 본문 상한(출처 줄 제외).
const BODY_CHARS: usize = 8000;

/// 실행 한 번에 필요한 것 — 역할 + 참조한 프리셋에서 읽은 프롬프트.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    pub role_id: String,
    pub workspace_id: String,
    pub preset_id: String,
    /// 역할 이름(결과 노트 제목·카드 이름).
    pub name: String,
    pub prompt: String,
    pub allow_web: bool,
    /// 역할 `config.profile_id` > 프리셋 `profile_id`. None = 챗 설정(`chat_ai_profile`) → 기본 프로필.
    pub profile_id: Option<String>,
}

/// 저장된 프리셋 목록에서 id 로 찾은 프리셋의 프롬프트(없으면 None). 프롬프트가 비었거나 텍스트형이 아니면 못 돈다.
pub fn preset_prompt(presets: Option<&Value>, preset_id: &str) -> Option<String> {
    let p = presets?.as_array()?.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(preset_id))?;
    Some(p.get("prompt").and_then(Value::as_str)?.to_string()).filter(|s| !s.trim().is_empty())
}

/// 이 프리셋이 존재하고 질문 답변 역할이 참조할 수 있는가 — 저장 관문(`def::validate_user_kind`)이 쓴다. 텍스트형(`kind == "text"`, 지침 글을 챗 한 턴으로 돌리는 것)만.
pub fn preset_usable(presets: Option<&Value>, preset_id: &str) -> bool {
    presets
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(preset_id)))
        .is_some_and(|p| p.get("kind").and_then(Value::as_str) == Some("text") && p.get("prompt").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()))
}

/// 어느 노트북이든 답변 역할이 참조하는 프리셋 id 들.
pub fn referenced_preset_ids(conn: &Connection) -> AppResult<std::collections::HashSet<String>> {
    let mut stmt = conn.prepare("SELECT json_extract(config_json, '$.preset_id') FROM automations WHERE kind='answer'").map_err(dberr)?;
    let ids = stmt.query_map([], |r| r.get::<_, Option<String>>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(ids.into_iter().flatten().collect())
}

/// 원격이 보낸 새 프리셋 목록이 참조 중인 프리셋의 프롬프트를 바꾸거나 지우는가(0-B7).
pub fn changes_referenced(stored: Option<&Value>, incoming: &Value, referenced: &std::collections::HashSet<String>) -> bool {
    referenced.iter().any(|id| preset_prompt(stored, id) != preset_prompt(Some(incoming), id))
}

/// 켜진 답변 역할(이 노트북) 행들 — (id, 트리거 종류, 트리거 JSON). 그룹 머리면 그룹의 **통과 사본** 트리거(X1 — 예약은 통과 버전으로, 통과 버전이 없는 그룹은 예약 안 함)·그룹 켜짐,
/// 그룹 밖(옛 스키마 행)이면 행의 것. 그룹 안 단계(머리 아님)인 답변은 스스로 예약되지 않는다(V1a — 단계의 트리거 칸은 예약에 쓰이지 않는다).
pub fn enabled_roles(conn: &Connection, ws: &str) -> AppResult<Vec<(String, String, serde_json::Map<String, Value>)>> {
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.trigger_kind, a.trigger_json FROM automations a JOIN automation_state s ON s.automation_id=a.id
             WHERE a.workspace_id=?1 AND a.kind='answer' AND a.group_id IS NULL AND s.enabled=1 ORDER BY a.rank, a.created_at, a.id",
        )
        .map_err(dberr)?;
    let rows = stmt
        .query_map([ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let mut out: Vec<(String, String, serde_json::Map<String, Value>)> =
        rows.into_iter().map(|(id, tk, tj)| (id, tk, serde_json::from_str::<Value>(&tj).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default())).collect();
    for g in crate::repo::automation::passed::effective(conn, ws)?.into_iter().filter(|g| g.enabled) {
        if let Some(head) = g.steps.first().filter(|h| is_answer(conn, h)) {
            out.push((head.clone(), g.trigger_kind.clone(), g.trigger.as_object().cloned().unwrap_or_default()));
        }
    }
    Ok(out)
}

/// 이 자동화 행이 질문 답변 역할인가(워커의 큐 처리가 러너를 고른다).
pub fn is_answer(conn: &Connection, automation_id: &str) -> bool {
    conn.query_row("SELECT 1 FROM automations WHERE id=?1 AND kind='answer'", [automation_id], |_| Ok(())).optional().ok().flatten().is_some()
}

/// 역할 id → 실행 거리. 프리셋이 지워졌으면 `Err(NotFound)`.
/// 이 역할이 고른 AI 프로필(역할 > 프리셋, None = 챗 설정) — 워커가 턴 앞에서 전송기 증표를 얻을 때 쓴다(`automation::run_answer`).
pub(crate) fn role_profile(conn: &Connection, role_id: &str) -> Option<String> {
    load_job(conn, role_id).ok().and_then(|(j, _)| j.profile_id)
}

fn load_job(conn: &Connection, role_id: &str) -> AppResult<(Job, bool)> {
    let row: Option<(String, String, String, String, i64)> = conn
        .query_row(
            "SELECT a.workspace_id, a.name, a.config_json, a.kind, s.enabled FROM automations a JOIN automation_state s ON s.automation_id=a.id WHERE a.id=?1",
            [role_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(dberr)?;
    let (workspace_id, name, config, kind, enabled) = row.ok_or_else(|| AppError::NotFound(format!("role not found: {role_id}")))?;
    if kind != "answer" {
        return Err(AppError::Validation(format!("not an answer role: {role_id}")));
    }
    let mut config: Value = serde_json::from_str(&config).unwrap_or(Value::Null);
    let mut name = name;
    let mut checked_prompt: Option<String> = None;
    // 그룹 안이면 통과 사본의 정의로(X1) — AI 프로필(profile_id)은 상태라 지금 값을 둔다. 통과 사본에 없으면(검사 전) 돌지 않는다.
    let group: Option<String> = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [role_id], |r| r.get(0)).map_err(dberr)?;
    let mut agent_note = String::new();
    if group.is_some() {
        let snap = crate::repo::automation::passed::row_snaps(conn, &workspace_id)?.remove(role_id).ok_or_else(|| AppError::Validation("not_checked: this action has not passed the check yet".into()))?;
        // 그룹 규칙 "AI 에 늘 함께 줄 말"(Y 계약) — 정의와 같은 통과 사본의 값(레드팀 I1. 프롬프트 끝에, 따로 도는 단계와 같은 모양 `roles::agent_note_block`).
        agent_note = snap.rules.agent_note;
        let snap = snap.step;
        let profile = config.get("profile_id").cloned();
        config = snap.get("config").cloned().unwrap_or_else(|| json!({}));
        if let (Some(p), Some(o)) = (profile, config.as_object_mut()) {
            o.insert("profile_id".into(), p);
        }
        name = snap.get("name").and_then(Value::as_str).unwrap_or(&name).to_string();
        checked_prompt = snap.get("preset_prompt").and_then(Value::as_str).map(str::to_string);
    }
    let preset_id = config.get("preset_id").and_then(Value::as_str).unwrap_or_default().to_string();
    let all = settings::get_all(conn)?;
    let prompt = preset_prompt(all.get(PRESETS_KEY), &preset_id).ok_or_else(|| AppError::NotFound(format!("preset not found: {preset_id}")))?;
    // 그룹 안이면 통과 사본의 프롬프트 글(X2 리뷰 ⑥ — 검사 없이 고친 프리셋 글로 돌지 않는다). 프리셋 자체가 지워졌으면 위에서 멈춘다.
    let prompt = format!("{}{}", checked_prompt.filter(|p| !p.trim().is_empty()).unwrap_or(prompt), super::roles::agent_note_block(&agent_note));
    let allow_web = config.get("allow_web").and_then(Value::as_bool).unwrap_or(false);
    // 프로필: 역할 > 프리셋 > (None = 챗 설정 → 기본). 없는 id 는 해석기(`resolve_ai_creds`)가 기본으로 돌리며 diag 에 남긴다.
    let id_of = |v: &Value| v.get("profile_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let preset = all.get(PRESETS_KEY).and_then(Value::as_array).and_then(|a| a.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(preset_id.as_str())));
    let profile_id = id_of(&config).or_else(|| preset.and_then(id_of));
    Ok((Job { role_id: role_id.to_string(), workspace_id, preset_id, name, prompt, allow_web, profile_id }, enabled != 0))
}

// ── 실행 ───────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct RunOutcome {
    pub status: &'static str,
    pub note_id: Option<String>,
    pub reason: Option<String>,
}

/// 오늘(로컬) 배달된 예약 카드 수 — 상한 판정. 세션을 지우면 덜 센다(관대한 쪽).
fn runs_today(conn: &Connection) -> i64 {
    let start = Local::now().date_naive().and_hms_opt(0, 0, 0).and_then(|t| Local.from_local_datetime(&t).earliest());
    let since = start.map(|t| t.with_timezone(&chrono::Utc).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_default();
    conn.query_row(
        "SELECT COUNT(*) FROM pet_messages WHERE created_at >= ?1 AND json_valid(meta) AND json_extract(meta, '$.scheduled') IS NOT NULL",
        [since],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

fn md_label(s: &str) -> String {
    s.replace(['[', ']', '\n', '\r'], " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 결과 노트 본문 — 답(섹션 초안이면 그 본문) + 출처 줄(W3 `withSourceLine` 과 같은 모양: 근거 노트 `note://` · 웹 URL, 없으면 "근거 없음").
fn result_body(r: &pet::PetChatResult) -> String {
    let text = r.section_body.as_deref().filter(|b| !b.trim().is_empty()).unwrap_or(&r.reply);
    let mut body: String = text.trim().chars().take(BODY_CHARS).collect();
    let mut parts: Vec<String> = r.hits.iter().map(|h| format!("[{}](note://{})", md_label(&h.title), h.note_id)).collect();
    parts.extend(r.web_sources.iter().map(|w| format!("[{}]({})", md_label(&w.title), w.url)));
    let line = if parts.is_empty() { "근거 없음(모델 지식)".to_string() } else { parts.join(" · ") };
    body.push_str(&format!("\n\n> 출처: {line}\n"));
    body
}

/// 배달 카드가 들어갈 행.
enum Row<'a> {
    /// 이 턴의 어시스턴트 행(`PetChatResult.assistant_created_at`).
    Exact(Option<&'a str>),
    /// 실패한 턴 — 이 실행이 시작된 뒤(`since`) 그 노트북에 쓰인 마지막 실패 표시 어시스턴트 행.
    /// ponytail: 같은 순간 사용자가 사이드바에서 친 턴도 실패하면 그 행을 집을 수 있다 — pet_chat_turn 이 실패 행의 시각을 돌려주게 되면 Exact 로.
    FailedSince(&'a str),
    /// 턴을 돌리지 않았다(상한) — 새 줄.
    New,
}

/// 이 턴의 어시스턴트 행을 배달 카드로 바꾼다 — 칩(섹션·계획) 키를 떼어 결과가 열린 노트에 들어가는 길을 막고, 근거·웹 출처만 남긴다.
/// 행을 못 찾으면(턴이 사용자 행조차 못 썼다·세션이 지워졌다) 라이브 세션에 새 카드 한 줄.
fn deliver(conn: &Connection, ws: &str, row: Row<'_>, text: &str, card: Value) {
    let found: Option<(String, Option<String>)> = match row {
        Row::New | Row::Exact(None) => None,
        Row::Exact(Some(at)) => conn
            .query_row("SELECT created_at, meta FROM pet_messages WHERE workspace_id=?1 AND role='assistant' AND created_at=?2", [ws, at], |r| Ok((r.get(0)?, r.get(1)?)))
            .ok(),
        Row::FailedSince(since) => conn
            .query_row(
                "SELECT created_at, meta FROM pet_messages WHERE workspace_id=?1 AND role='assistant' AND created_at >= ?2
                   AND json_valid(meta) AND json_extract(meta, '$.failed') = 1 ORDER BY created_at DESC LIMIT 1",
                [ws, since],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok(),
    };
    let mut meta = json!({ "scheduled": card });
    let result = match found {
        Some((at, old)) => {
            let old: Value = old.as_deref().and_then(|m| serde_json::from_str(m).ok()).unwrap_or(Value::Null);
            // from_web* — 이 줄의 글은 대화 기록에 남는다. 표식을 떨어뜨리면 다음 턴이 바깥 글인 줄 모른다.
            for k in ["hits", "web_sources", "failed", "from_web", "from_web_inherited"] {
                if let Some(v) = old.get(k) {
                    meta[k] = v.clone();
                }
            }
            pet::normalize_pet_message_meta(Some(&meta.to_string())).and_then(|m| {
                conn.execute("UPDATE pet_messages SET meta=?1 WHERE workspace_id=?2 AND role='assistant' AND created_at=?3", params![m, ws, at]).map(|_| ()).map_err(crate::error::db)
            })
        }
        None => pet::ensure_live_session(conn, ws).and_then(|s| pet::append_message_to(conn, ws, &s, "assistant", text, Some(&meta.to_string())).map(|_| ())),
    };
    match result {
        Ok(()) => crate::events::publish_event("pet-chat-updated", json!({ "reason": "append" })),
        Err(e) => crate::diag::warn("scheduled_run", "delivery_failed", e.code().to_string()),
    }
}

/// 프리셋 프롬프트 + 결과 노트가 놓일 폴더(기록 폴더)의 지침 — Q17(`run::folder_rules_block`). 기록 폴더가 없으면(받은편지함으로 가는 경우) 붙일 것이 없다.
pub(crate) fn prompt_with_folder_rules(conn: &Connection, ws: &str, prompt: &str) -> String {
    let folder: Vec<String> = crate::repo::automation::brain::folder_with_role(conn, ws, "record").ok().flatten().into_iter().collect();
    format!("{prompt}{}", super::run::folder_rules_block(conn, "scheduled_run", &folder))
}

/// 프롬프트 하나를 지금 돌린다 — 챗 한 턴(사용자 행 = "예약 실행: 이름" + 프리셋 칩, 모델이 받는 글 = 프롬프트) → 결과 노트 → 배달 카드.
/// 쓰기 칩은 꺼서(allow_write=false) 보내고, 섹션 초안이 나와도 열린 노트가 아니라 결과 노트 본문이 된다.
pub async fn run_preset<T: TextTransport, V: VisionTransport, W: WebTools>(state: &AppState, p: &Job, text: &T, vision: &V, web: &W) -> RunOutcome {
    let date = crate::util::today_local_iso();
    let since = crate::util::now_iso();
    let ws = match pet::active_workspace(&state.db.lock()) {
        Ok(w) => w,
        Err(e) => {
            crate::diag::warn("scheduled_run", "no_workspace", e.code().to_string());
            return RunOutcome { status: "failed", note_id: None, reason: Some("internal_error".into()) };
        }
    };
    let card = |status: &str, note_id: Option<&str>, reason: Option<&str>| json!({ "preset_id": p.preset_id, "name": p.name, "note_id": note_id, "date": date, "status": status, "reason": reason });
    let fail_text = format!("예약 실행 실패: {}", p.name);
    if runs_today(&state.db.lock()) >= ANSWER_RUNS_PER_DAY {
        crate::diag::warn("scheduled_run", "daily_cap", format!("{ANSWER_RUNS_PER_DAY}"));
        deliver(&state.db.lock(), &ws, Row::New, &fail_text, card("failed", None, Some("daily_cap")));
        return RunOutcome { status: "failed", note_id: None, reason: Some("daily_cap".into()) };
    }
    let context = json!([{ "kind": "preset", "label": p.name }]).to_string();
    let prompt = prompt_with_folder_rules(&state.db.lock(), &ws, &p.prompt);
    let ctx = ai::call_log::CallCtx { op: Some("scheduled_run".into()), caller: Some("scheduled_run".into()), note_id: None, request_id: Some(uuid::Uuid::new_v4().to_string()) };
    // Box::pin — 턴 퓨처는 크다(W5: 디스패처 스레드 스택 오버플로 실측). 이 워커도 기본 스택 스레드다.
    let turn = Box::pin(crate::commands::pet::pet_chat_turn(
        prompt,
        Some(format!("예약 실행: {}", p.name)),
        Some(context),
        None,
        None,
        None,
        None,
        None,
        false,
        true,
        Some(fail_text.clone()),
        None,
        false,
        p.allow_web,
        state,
        text,
        vision,
        web,
    ));
    let res = ai::call_log::with_call_ctx(ctx, crate::commands::pet::with_role_profile(p.profile_id.clone(), turn)).await;
    let r = match res {
        Ok(r) => r,
        Err(e) => {
            crate::diag::warn("scheduled_run", "turn_failed", e.code().to_string());
            deliver(&state.db.lock(), &ws, Row::FailedSince(&since), &fail_text, card("failed", None, Some(e.code())));
            return RunOutcome { status: "failed", note_id: None, reason: Some(e.code().to_string()) };
        }
    };
    if r.action == "need_capability" {
        // 근거 없이 지어낼 수 없는 요청(신선도·웹 미설정) — 노트를 쓰지 않는다.
        let kind = r.capability.clone().unwrap_or_else(|| "realtime".into());
        crate::diag::warn("scheduled_run", "need_capability", kind.clone());
        deliver(&state.db.lock(), &ws, Row::Exact(r.assistant_created_at.as_deref()), &fail_text, card("failed", None, Some(&kind)));
        return RunOutcome { status: "failed", note_id: None, reason: Some(kind) };
    }
    let mut conn = state.db.lock();
    let written = (|| -> AppResult<String> {
        let folder = crate::repo::automation::brain::folder_with_role(&conn, &ws, "record")?;
        let (note_id, _) = pet::create_inbox_note(&mut conn, &ws, folder.as_deref(), Some(&format!("{date} {}", p.name)), &result_body(&r))?;
        conn.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", params![ORIGIN, note_id]).map_err(crate::error::db)?;
        Ok(note_id)
    })();
    match written {
        Ok(note_id) => {
            deliver(&conn, &ws, Row::Exact(r.assistant_created_at.as_deref()), &r.reply, card("ok", Some(&note_id), None));
            drop(conn);
            crate::events::publish(Some(&note_id), true);
            RunOutcome { status: "ok", note_id: Some(note_id), reason: None }
        }
        Err(e) => {
            crate::diag::warn("scheduled_run", "note_write_failed", e.code().to_string());
            deliver(&conn, &ws, Row::Exact(r.assistant_created_at.as_deref()), &fail_text, card("failed", None, Some(e.code())));
            RunOutcome { status: "failed", note_id: None, reason: Some(e.code().to_string()) }
        }
    }
}

/// 답변 역할 한 번(반복·수동 공통) — 실행 기록 + 자리 잡기(`runs`) → `run_preset` → 기록 닫기. 기록은 `state.db`(본 창과 같은 잠금)로 쓴다 — 엔진이 같은 잠금을 쥐므로
/// 한 문장 안에서 두 번 잠그지 않게 잠금 구간을 나눴다(잠금 하나를 쥔 채 `run_preset` 을 부르지 않는다). 반환: (성공 여부, 실행 id, 결과).
pub async fn run_role<T: TextTransport, V: VisionTransport, W: WebTools>(
    state: &AppState,
    role_id: &str,
    run_id: Option<&str>,
    trigger: &str,
    text: &T,
    vision: &V,
    web: &W,
) -> AppResult<(String, RunOutcome)> {
    let now = crate::util::now_iso();
    let started: AppResult<(Job, String)> = (|| {
        let conn = state.db.lock();
        let run_id = match run_id {
            Some(id) => id.to_string(),
            None => runs::create_run(&conn, role_id, trigger, false, &now)?,
        };
        let refuse = |code: &str, e: AppError| -> AppResult<(Job, String)> {
            runs::finish_run(&conn, &run_id, "failed", &RunCounters::default(), Some(code), &json!({ "dry_run": false, "role": "answer" }), None, &now)?;
            Err(e)
        };
        let (job, enabled) = match load_job(&conn, role_id) {
            Ok(j) => j,
            Err(e) => {
                let code = match &e {
                    AppError::NotFound(_) => "preset_missing",
                    AppError::Validation(m) if m.starts_with("not_checked") => "not_checked",
                    _ => "internal_error",
                };
                return refuse(code, e);
            }
        };
        if !enabled {
            return refuse("disabled", AppError::Validation("this role is off — turn it on first".into()));
        }
        // `?` 로 빠지면 이미 만든 run 행이 'running' 으로 남는다 — 오류도 refuse 로 닫는다.
        match pet::active_workspace(&conn) {
            Ok(ws) if ws == job.workspace_id => {}
            Ok(_) => return refuse("not_active_notebook", AppError::Validation("an answer role runs in the notebook that is open — switch to its notebook first".into())),
            Err(e) => return refuse("internal_error", e),
        }
        match runs::try_begin(&conn, role_id, &now) {
            Ok(true) => {}
            Ok(false) => return refuse("already_running", AppError::Validation("this role is already running".into())),
            Err(e) => return refuse("internal_error", e),
        }
        Ok((job, run_id))
    })();
    let (job, run_id) = started?;
    let out = run_preset(state, &job, text, vision, web).await;
    let end = crate::util::now_iso();
    let ok = out.status == "ok";
    let counters = RunCounters { applied_count: ok as i64, ai_calls: 1, ..Default::default() };
    let conn = state.db.lock();
    runs::finish_run(&conn, &run_id, out.status, &counters, out.reason.as_deref(), &json!({ "dry_run": false, "role": "answer", "note_id": out.note_id }), None, &end)?;
    runs::end_running(&conn, role_id, ok, trigger == "manual", &end)?;
    Ok((run_id, out))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::repo::ai::Provider;
    use crate::repo::automation::def::{self, SaveInput};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    pub(crate) struct Fake {
        reply: String,
        pub(crate) calls: Arc<AtomicUsize>,
        systems: Arc<parking_lot::Mutex<Vec<String>>>,
        /// 호출마다 받은 모델 id(프로필 해석이 챗 한 턴까지 닿았는지 본다).
        models: Arc<parking_lot::Mutex<Vec<Option<String>>>>,
    }
    impl TextTransport for Fake {
        async fn send_text(&self, _: Provider, _: String, _: Option<String>, model: Option<String>, system: String, _: String) -> AppResult<String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.systems.lock().push(system);
            self.models.lock().push(model);
            Ok(self.reply.clone())
        }
    }
    pub(crate) struct NoVision;
    impl VisionTransport for NoVision {
        async fn send_vision(&self, _: Provider, _: String, _: Option<String>, _: Option<String>, _: String, _: String, _: String, _: String) -> AppResult<String> {
            Err(AppError::Io("no vision".into()))
        }
    }
    pub(crate) struct NoWeb;
    impl WebTools for NoWeb {
        async fn search(&self, _: &crate::repo::web_search::WebSearchCfg, _: &str) -> AppResult<Vec<crate::repo::web_search::WebResult>> {
            panic!("network in test")
        }
        async fn read(&self, _: &str) -> AppResult<crate::repo::web_reader::ReaderContent> {
            panic!("network in test")
        }
    }

    pub(crate) fn fake(reply: &str) -> Fake {
        Fake { reply: reply.into(), calls: Arc::new(AtomicUsize::new(0)), systems: Arc::new(parking_lot::Mutex::new(vec![])), models: Arc::new(parking_lot::Mutex::new(vec![])) }
    }

    /// 파일 DB + 기존 노트 하나 + 프리셋 하나(예약 필드 없음) + 그 프리셋을 참조하는 켜진 답변 역할. brain = 기록 폴더를 만든다(브레인 스위치는 꺼진 채).
    pub(crate) fn setup(brain: bool, allow_web: bool) -> (tempfile::TempDir, AppState, String, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let ws = pet::active_workspace(&conn).unwrap();
        if brain {
            crate::repo::automation::brain::enable(&mut conn, &ws).unwrap();
            crate::repo::automation::brain::disable(&conn, &ws).unwrap(); // 스위치(brain_on)를 내려도 `run_role` 자체는 돈다 — 스위치 판정은 워커·수동 진입(`mod.rs`·`commands`)의 몫
        }
        let (other, _) = pet::create_inbox_note(&mut conn, &ws, None, Some("부산 여행 계획"), "해운대 숙소 예약").unwrap();
        let mut e = std::collections::BTreeMap::new();
        e.insert(PRESETS_KEY.to_string(), json!([{ "id": "p1", "name": "아침 정리", "prompt": "부산 여행 계획 정리해줘", "kind": "text", "isBuiltin": false, "hidden": false }]));
        settings::set(&mut conn, &e).unwrap();
        let input = SaveInput {
            workspace_id: ws.clone(),
            kind: "answer".into(),
            name: "아침 정리".into(),
            trigger_kind: "repeat".into(),
            trigger: json!({ "rrule": "FREQ=DAILY", "time": "08:00", "start": "2026-11-01" }),
            scope: json!({}),
            result: json!({ "where": "new_note", "notify": "chat" }),
            config: json!({ "preset_id": "p1", "allow_web": allow_web }),
            grade_overrides: json!({}),
            ..Default::default()
        };
        let role = def::save(&conn, &input, &crate::util::now_iso()).unwrap();
        crate::automation::roles::set_enabled(&conn, &role, true).unwrap();
        crate::automation::run::tests::pass_group_of(&conn, &role);
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        (dir, state, ws, other, role)
    }

    fn snapshot(state: &AppState, except: Option<&str>) -> Vec<(String, String, String)> {
        let conn = state.db.lock();
        let mut st = conn.prepare("SELECT n.id, n.updated_at, COALESCE(group_concat(s.body_md, '|'), '') FROM notes n LEFT JOIN sections s ON s.note_id=n.id GROUP BY n.id ORDER BY n.id").unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).filter(|(id, _, _): &(String, String, String)| Some(id.as_str()) != except).collect()
    }

    fn card(state: &AppState) -> Vec<(String, Value)> {
        let conn = state.db.lock();
        let mut st = conn.prepare("SELECT role, COALESCE(meta,'{}') FROM pet_messages ORDER BY created_at, role DESC").unwrap();
        st.query_map([], |r| Ok((r.get::<_, String>(0)?, serde_json::from_str(&r.get::<_, String>(1)?).unwrap()))).unwrap().map(Result::unwrap).collect()
    }

    fn job(state: &AppState, role: &str) -> Job {
        load_job(&state.db.lock(), role).unwrap().0
    }

    /// 0-B7 — 원격은 답변 역할이 참조하는 프리셋의 프롬프트를 고치거나 지울 수 없고, 참조하지 않는 프리셋은 자유롭다.
    /// Q17 — 결과 노트가 놓일 기록 폴더의 지침이 모델이 받는 프롬프트에 실린다(지침이 없으면 프롬프트 그대로).
    #[test]
    fn the_result_folders_rules_are_appended_to_the_prompt() {
        let (_d, state, ws, _role, _) = setup(true, false);
        let record = crate::repo::automation::brain::folder_with_role(&state.db.lock(), &ws, "record").unwrap().unwrap();
        state.db.lock().execute("UPDATE folders SET rules=NULL WHERE id=?1", [&record]).unwrap();
        assert_eq!(prompt_with_folder_rules(&state.db.lock(), &ws, "부산 여행"), "부산 여행");
        state.db.lock().execute("UPDATE folders SET rules='답은 세 줄로' WHERE id=?1", [&record]).unwrap();
        let p = prompt_with_folder_rules(&state.db.lock(), &ws, "부산 여행");
        assert!(p.starts_with("부산 여행") && p.contains("[폴더 지침]") && p.contains("답은 세 줄로"), "{p}");
    }

    /// 배달 카드로 바뀐 줄의 글은 대화 기록에 남는다 — 바깥 글 표식을 떨어뜨리면 다음 턴이 물려받지 못한다. 섹션·계획 칩 열쇠는 예전대로 뗀다.
    #[test]
    fn delivery_keeps_the_outside_text_mark() {
        let (_d, state, ws, _, _) = setup(false, false);
        let conn = state.db.lock();
        let m = pet::append_message(&conn, &ws, "assistant", "답", Some(r#"{"from_web":true,"section_title":"x"}"#)).unwrap();
        deliver(&conn, &ws, Row::Exact(Some(&m.created_at)), "답", json!({ "status": "ok" }));
        let rows = pet::recent_messages(&conn, &ws, 5).unwrap();
        let meta: Value = serde_json::from_str(rows[0].meta.as_deref().unwrap()).unwrap();
        assert_eq!((&meta["from_web"], meta.get("section_title")), (&json!(true), None));
        assert!(pet::context_refs::history_from_web(&rows));
    }

    #[test]
    fn remote_cannot_touch_a_referenced_presets_prompt() {
        let stored = json!([{ "id": "p1", "prompt": "a" }, { "id": "free", "prompt": "x" }]);
        let refs: std::collections::HashSet<String> = ["p1".to_string()].into();
        assert!(!changes_referenced(Some(&stored), &json!([{ "id": "p1", "prompt": "a", "name": "새 이름" }, { "id": "free", "prompt": "y" }]), &refs));
        assert!(changes_referenced(Some(&stored), &json!([{ "id": "p1", "prompt": "b" }, { "id": "free", "prompt": "x" }]), &refs), "프롬프트 변경");
        assert!(changes_referenced(Some(&stored), &json!([{ "id": "free", "prompt": "x" }]), &refs), "삭제");
        assert!(!changes_referenced(Some(&stored), &json!([]), &Default::default()), "참조 없으면 자유");
    }

    #[test]
    fn the_role_reads_the_prompt_from_the_preset_and_never_copies_it() {
        let (_d, state, _, _, role) = setup(false, false);
        let j = job(&state, &role);
        assert_eq!((j.preset_id.as_str(), j.prompt.as_str()), ("p1", "부산 여행 계획 정리해줘"));
        let (instruction, config): (String, String) = state.db.lock().query_row("SELECT instruction, config_json FROM automations WHERE id=?1", [&role], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert!(instruction.is_empty() && !config.contains("부산"), "지침 글 복사 금지: {config}");
        // 프리셋을 고치면 — 그룹 안 단계는 통과 사본의 글로 돌다가(X2 리뷰 ⑥: 검사 없이 고친 지침으로 안 돈다), [검사]를 통과하면 고친 글로(원본 하나).
        let mut e = std::collections::BTreeMap::new();
        e.insert(PRESETS_KEY.to_string(), json!([{ "id": "p1", "name": "아침 정리", "prompt": "고친 지시", "kind": "text", "isBuiltin": false, "hidden": false }]));
        settings::set(&mut state.db.lock(), &e).unwrap();
        let gid: Option<String> = state.db.lock().query_row("SELECT group_id FROM automations WHERE id=?1", [&role], |r| r.get(0)).unwrap();
        if let Some(gid) = gid.filter(|g| crate::repo::automation::passed::get(&state.db.lock(), g).unwrap().is_some()) {
            assert_eq!(job(&state, &role).prompt, "부산 여행 계획 정리해줘", "검사 전 = 통과 사본의 글");
            crate::repo::automation::passed::store(&state.db.lock(), &gid, "t").unwrap();
        }
        assert_eq!(job(&state, &role).prompt, "고친 지시");
        // 그룹 규칙 agent_note(Y 계약) — 통과 사본의 값이 프롬프트 끝에.
        let gid: String = state.db.lock().query_row("SELECT group_id FROM automations WHERE id=?1", [&role], |r| r.get::<_, Option<String>>(0)).unwrap().expect("answer role is grouped");
        state.db.lock().execute("UPDATE automation_groups SET rules_json=?2 WHERE id=?1", rusqlite::params![gid, json!({ "agent_note": "세 줄로" }).to_string()]).unwrap();
        assert_eq!(job(&state, &role).prompt, "고친 지시", "검사 전 = 통과 사본의 규칙(기본)");
        crate::repo::automation::passed::store(&state.db.lock(), &gid, "t").unwrap();
        let p = job(&state, &role).prompt;
        assert!(p.starts_with("고친 지시") && p.contains("[액션 지침]") && p.contains("세 줄로"), "{p}");
        state.db.lock().execute("UPDATE automation_groups SET rules_json='{}' WHERE id=?1", [&gid]).unwrap();
        crate::repo::automation::passed::store(&state.db.lock(), &gid, "t").unwrap();
        // 프로필: 역할 > 프리셋 > 없음.
        assert_eq!(job(&state, &role).profile_id, None);
        e.insert(PRESETS_KEY.to_string(), json!([{ "id": "p1", "name": "아침 정리", "prompt": "고친 지시", "kind": "text", "isBuiltin": false, "hidden": false, "profile_id": "pp" }]));
        settings::set(&mut state.db.lock(), &e).unwrap();
        assert_eq!(job(&state, &role).profile_id.as_deref(), Some("pp"));
        state.db.lock().execute("UPDATE automations SET config_json=json_set(config_json,'$.profile_id','rr') WHERE id=?1", [&role]).unwrap();
        assert_eq!(job(&state, &role).profile_id.as_deref(), Some("rr"), "역할이 프리셋을 이긴다");
        // 프리셋이 지워지면 못 돈다.
        e.insert(PRESETS_KEY.to_string(), json!([]));
        settings::set(&mut state.db.lock(), &e).unwrap();
        assert!(matches!(load_job(&state.db.lock(), &role), Err(AppError::NotFound(_))));
    }

    /// W2 — 역할의 AI 프로필이 task-local 을 거쳐 챗 한 턴의 모델까지 닿는다(역할 > 프리셋 > 챗 설정 > 기본). 프로필이 없으면 기본 모델.
    #[tokio::test]
    async fn the_role_profile_reaches_the_chat_turn_model() {
        let (_d, state, _ws, _other, role) = setup(true, false);
        let mut e = std::collections::BTreeMap::new();
        e.insert("ai_model".to_string(), json!("default-model"));
        e.insert("ai_profiles".to_string(), json!([
            { "id": "pr", "name": "프리셋용", "provider": "ollama", "endpoint": "", "api_key": "", "model": "preset-model" },
            { "id": "ro", "name": "역할용", "provider": "ollama", "endpoint": "", "api_key": "", "model": "role-model" },
        ]));
        settings::set(&mut state.db.lock(), &e).unwrap();
        let reply = r#"{"action":"create_section","title":"정리","text":"- 해운대 숙소 예약 확인"}"#;
        let (state_ref, role_ref) = (&state, role.as_str());
        let run_with = |text: Fake| async move {
            let (_, out) = run_role(state_ref, role_ref, None, "manual", &text, &NoVision, &NoWeb).await.unwrap();
            assert_eq!(out.status, "ok", "{out:?}");
            let models = text.models.lock().clone();
            models
        };
        assert_eq!(run_with(fake(reply)).await.first(), Some(&Some("default-model".to_string())), "프로필 없음 = 기본");
        e.insert(PRESETS_KEY.to_string(), json!([{ "id": "p1", "name": "아침 정리", "prompt": "부산 여행 계획 정리해줘", "kind": "text", "isBuiltin": false, "hidden": false, "profile_id": "pr" }]));
        settings::set(&mut state.db.lock(), &e).unwrap();
        assert_eq!(run_with(fake(reply)).await.first(), Some(&Some("preset-model".to_string())), "프리셋 프로필");
        state.db.lock().execute("UPDATE automations SET config_json=json_set(config_json,'$.profile_id','ro') WHERE id=?1", [&role]).unwrap();
        assert_eq!(run_with(fake(reply)).await.first(), Some(&Some("role-model".to_string())), "역할이 프리셋을 이긴다");
    }

    #[tokio::test]
    async fn a_run_writes_one_record_note_with_origin_and_a_delivery_card_and_touches_nothing_else() {
        let (_d, state, _ws, other, role) = setup(true, false);
        let before = snapshot(&state, None);
        let text = fake(r#"{"action":"create_section","title":"정리","text":"- 해운대 숙소 예약 확인"}"#);
        let (run_id, out) = run_role(&state, &role, None, "manual", &text, &NoVision, &NoWeb).await.unwrap();
        assert_eq!(out.status, "ok", "{out:?}");
        let note = out.note_id.clone().unwrap();
        let conn = state.db.lock();
        let (title, role_kind, origin, body): (String, Option<String>, String, String) = conn
            .query_row(
                "SELECT n.title, f.auto_role, s.ai_origin, s.body_md FROM notes n JOIN folders f ON f.id=n.folder_id JOIN sections s ON s.note_id=n.id WHERE n.id=?1",
                [&note],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        let today = crate::util::today_local_iso();
        assert_eq!((title.as_str(), role_kind.as_deref(), origin.as_str()), (format!("{today} 아침 정리").as_str(), Some("record"), ORIGIN));
        assert!(body.contains("해운대 숙소 예약 확인") && body.contains(&format!("(note://{other})")), "답 + 근거 출처 줄: {body}");
        // 실행 기록 — 한 줄, ok, 방금 쓴 노트.
        let (status, trigger, report): (String, String, String) = conn.query_row("SELECT status, trigger, report_json FROM automation_runs WHERE id=?1", [&run_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!((status.as_str(), trigger.as_str()), ("ok", "manual"));
        assert!(report.contains(&note), "{report}");
        drop(conn);
        assert_eq!(before, snapshot(&state, Some(&note)), "다른 노트는 그대로");
        let rows = card(&state);
        assert_eq!(rows.len(), 2, "사용자 행 + 카드 하나(행을 더 만들지 않는다): {rows:?}");
        assert_eq!(rows[0].1["display_text"], "예약 실행: 아침 정리");
        assert_eq!(rows[0].1["context"][0]["kind"], "preset");
        let c = &rows[1].1;
        assert_eq!((c["scheduled"]["status"].as_str(), c["scheduled"]["note_id"].as_str(), c["scheduled"]["preset_id"].as_str()), (Some("ok"), Some(note.as_str()), Some("p1")));
        assert!(c.get("section_body").is_none() && c.get("action").is_none(), "섹션 칩은 떼어 낸다: {c}");
    }

    #[tokio::test]
    async fn without_a_record_folder_the_note_goes_to_the_inbox() {
        let (_d, state, ws, _, role) = setup(false, false);
        let (_, out) = run_role(&state, &role, None, "manual", &fake(r#"{"action":"answer","text":"정리했어요"}"#), &NoVision, &NoWeb).await.unwrap();
        let inbox = crate::repo::folders::ensure_inbox_folder_id(&mut state.db.lock(), &ws).unwrap();
        let folder: String = state.db.lock().query_row("SELECT folder_id FROM notes WHERE id=?1", [out.note_id.unwrap()], |r| r.get(0)).unwrap();
        assert_eq!(folder, inbox);
    }

    #[tokio::test]
    async fn a_failed_turn_writes_no_note_a_failed_card_and_a_failed_run() {
        let (_d, state, _, _, role) = setup(true, false);
        let before = snapshot(&state, None);
        // 클라우드 프로바이더 + ai_enabled 없음 → 프라이버시 게이트에서 실패(모델 호출 없음).
        let mut e = std::collections::BTreeMap::new();
        e.insert("ai_provider".to_string(), json!("openai"));
        e.insert("ai_api_key".to_string(), json!("sk-test"));
        settings::set(&mut state.db.lock(), &e).unwrap();
        let text = fake("{}");
        let (run_id, out) = run_role(&state, &role, None, "manual", &text, &NoVision, &NoWeb).await.unwrap();
        assert_eq!((out.status, out.note_id.clone()), ("failed", None));
        assert_eq!(text.calls.load(Ordering::SeqCst), 0);
        assert_eq!(before, snapshot(&state, None), "노트 0");
        let rows = card(&state);
        let c = &rows.last().unwrap().1;
        assert_eq!((c["scheduled"]["status"].as_str(), c["failed"].as_bool()), (Some("failed"), Some(true)), "{rows:?}");
        assert_eq!(rows.len(), 2, "실패 행을 카드로 바꾼다(더하지 않는다)");
        let status: String = state.db.lock().query_row("SELECT status FROM automation_runs WHERE id=?1", [&run_id], |r| r.get(0)).unwrap();
        assert_eq!(status, "failed");
    }

    #[tokio::test]
    async fn web_tools_are_offered_only_when_the_role_allows_the_web() {
        let (_d, state, _, _, role) = setup(true, false);
        let text = fake(r#"{"action":"answer","text":"정리"}"#);
        run_role(&state, &role, None, "manual", &text, &NoVision, &NoWeb).await.unwrap();
        let sys = text.systems.lock().join("\n");
        assert!(sys.contains("[읽기 도구]") && !sys.contains("[웹 도구]") && !sys.contains("web_search"), "읽기 도구만");
        // 웹 허용 — 이 기기엔 검색 갈래가 없다(Ollama·키 없음) → 모델을 부르지 않고 기능 안내 = 실패 카드, 노트 0.
        let (_d2, state2, _, _, role2) = setup(true, true);
        let text2 = fake("{}");
        let (_, out) = run_role(&state2, &role2, None, "manual", &text2, &NoVision, &NoWeb).await.unwrap();
        assert_eq!((out.status, out.reason.as_deref()), ("failed", Some("search_unconfigured")));
        assert_eq!(text2.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn off_roles_missing_presets_and_other_notebooks_do_not_run_and_the_daily_cap_stops_it() {
        let (_d, state, ws, _, role) = setup(true, false);
        let text = fake(r#"{"action":"answer","text":"정리"}"#);
        // 꺼짐.
        crate::automation::roles::set_enabled(&state.db.lock(), &role, false).unwrap();
        assert!(run_role(&state, &role, None, "manual", &text, &NoVision, &NoWeb).await.is_err());
        crate::automation::roles::set_enabled(&state.db.lock(), &role, true).unwrap();
        // 다른 노트북이 활성 — 기다린다(워터마크는 호출자가 안 건드렸다).
        state.db.lock().execute("INSERT INTO workspaces(id, name, created_at) VALUES ('other','o','t')", []).unwrap();
        let mut e = std::collections::BTreeMap::new();
        e.insert("active_workspace_id".to_string(), json!("other"));
        settings::set(&mut state.db.lock(), &e).unwrap();
        assert!(matches!(run_role(&state, &role, None, "manual", &text, &NoVision, &NoWeb).await, Err(AppError::Validation(_))));
        assert_eq!(text.calls.load(Ordering::SeqCst), 0);
        e.insert("active_workspace_id".to_string(), json!(ws));
        settings::set(&mut state.db.lock(), &e).unwrap();
        // 하루 상한 — 마지막 하나는 모델을 부르지 않고 카드로 알린다.
        let mut ok = 0;
        let mut last = None;
        for _ in 0..ANSWER_RUNS_PER_DAY + 1 {
            let (_, out) = run_role(&state, &role, None, "manual", &text, &NoVision, &NoWeb).await.unwrap();
            ok += (out.status == "ok") as i64;
            last = Some(out);
        }
        assert_eq!(ok, ANSWER_RUNS_PER_DAY);
        assert_eq!(last.unwrap().reason.as_deref(), Some("daily_cap"));
        assert_eq!(card(&state).pop().unwrap().1["scheduled"]["reason"], "daily_cap", "상한도 카드로 알린다");
    }
}
