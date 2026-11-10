// automation/roles.rs — 사용자 역할(`move`·`meta`)의 러너(PLAN-2026-11-10-brain-roles W4, GRILL Q7·Q8·Q9·Q10·Q12).
//
// ① **정돈에 실리는 역할**(범위 = 정돈 원천 폴더): 정돈 분류 호출 **한 번**에 후보로 합친다(역할마다 AI 호출 없음 — 로컬 모델 45초 단일 호출 전제).
//    시스템 프롬프트 끝에 [역할] 목록(순위순, `prompt_block`), 노트 입력에 그 노트에 해당하는 역할 키(`note.roles`, `eligible` — 범위 태그·원장으로 거름).
//    모델은 위에서부터 처음 맞는 역할 하나를 `role` 로 고른다 — "내 것 아님"은 다음 역할로, 아무것도 아니면 기본 정돈이 평소대로 한다
//    (기본 정돈은 언제나 마지막 받침, 순위는 사용자 역할끼리만). 적용은 run.rs ④ — 옮기기 역할은 자기 목적지·등급·행위자로 이동을 대신하고,
//    메타 역할은 정돈이 고른 폴더에서 자기 칸(`config.fields`)을 정돈 메타 위에 겹쳐 쓴다(권한표상 메타는 자료·기록 폴더에서만 붙는다).
//    옮기기 역할은 권한표상 원천에서만 꺼낼 수 있어(`policy::role_allows` MoveOut) 언제나 여기로 온다.
// ② **따로 도는 역할**(범위 = 자료·기록 폴더, `meta` 만): `run_batch` — 같은 입력 빌더(`classify_input::build`)로 노트 30개당 호출 한 번.
//    언제 = 들어오면(정착 `settle_min`) · 반복(rrule + 시각, 예약 실행과 같은 슬롯 계산) · 다른 역할 뒤(같은 워커 주기) · 수동([지금 실행]).
// 시험 운행(`trial_left > 0`, GRILL Q8): 적용 대신 제안(suggestions kind='role_trial') — 브리프 제안 덱에서 [확인]하면 그 결과를 적용하고(같은 실행·
//    같은 행위자라 저널·되돌리기·이동 상한이 그대로) trial_left 를 하나 줄인다. 0 이 되면 등급표대로 돈다.
// 원장: 역할마다 자기 원장 — 저장 때 범위 안 기존 노트는 `baseline`(기본: 새로 들어오는 노트만), [지금 한 번 돌리기]가 baseline 을 지운다.
use super::run::{self, DateOut, Env, Geocoder, RunOutcome};
use super::{classify_input, meta_guard, policy};
use crate::automation::registry::{self, Grades};
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::gate::{self, ActionKind, Role};
use crate::repo::ai::plan_apply::{Actor, AiPlanActionStatus, Clock};
use crate::repo::ai::{self, redact, TextTransport};
use crate::repo::automation::runs::{self, RunCounters};
use crate::util::new_id;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

/// 프롬프트에 싣는 조건·지침 글 상한(글자) — 폴더 지침 한 칸(`run::RULES_PER_FOLDER`)과 같다.
pub const TEXT_CAP: usize = run::RULES_PER_FOLDER;
/// `arrive` 의 기본 정착 시간(분, GRILL Q10 "예: 10분").
pub const DEFAULT_SETTLE_MIN: i64 = 10;
/// 한 실행에서 잇는 묶음 수 상한 — 밀린 노트가 많아도 한 번에 하루 상한을 다 먹지 않게. ponytail: 고정값, 실사용에서 모자라면 설정으로.
const MAX_BATCHES_PER_RUN: usize = 5;
pub const KIND_ROLE_TRIAL: &str = "role_trial";

/// 노트북의 사용자 역할 한 행 — 실행에 쓰는 모양으로 풀어 둔 것.
#[derive(Debug, Clone)]
pub struct UserRole {
    pub id: String,
    /// 프롬프트 속 키(`r1`…, 순위 순서). 정돈에 실리는 역할끼리만 매긴다(`load_riding`).
    pub key: String,
    pub kind: String,
    pub name: String,
    pub condition: String,
    pub instruction: String,
    /// 범위 폴더(역할 이름은 지금 그 역할의 폴더로 풀었다).
    pub folders: Vec<String>,
    /// 범위 태그 — 하나라도 달린 노트만(비면 전부).
    pub tags: Vec<String>,
    /// `move` 만 — (목적지 폴더 id, 이름).
    pub move_to: Option<(String, String)>,
    /// `meta` 만 — 채우는 칸(`registry::META_FIELDS` 부분집합).
    pub fields: Vec<String>,
    pub trial_left: i64,
    pub trigger_kind: String,
    pub trigger: Map<String, Value>,
    pub model: Option<String>,
    /// 범위가 전부 정돈 원천 → 정돈 분류 호출에 실린다.
    pub rides_tidy: bool,
}

fn obj(raw: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(raw).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn strs(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// 범위(또는 목적지) 객체 → 이 노트북의 폴더 id(위치 순). `roles` 는 지금 그 역할의 폴더들, `folders` 는 이 노트북 것만. 없는 폴더는 빠진다.
pub fn resolve_folders(conn: &Connection, ws: &str, m: Option<&Value>) -> AppResult<Vec<String>> {
    let roles = serde_json::to_string(&strs(m.and_then(|m| m.get("roles")))).unwrap_or_else(|_| "[]".into());
    let ids = serde_json::to_string(&strs(m.and_then(|m| m.get("folders")))).unwrap_or_else(|_| "[]".into());
    let mut stmt = conn
        .prepare(
            "SELECT id FROM folders WHERE workspace_id=?1 AND (id IN (SELECT value FROM json_each(?2)) OR auto_role IN (SELECT value FROM json_each(?3)))
             ORDER BY position, created_at, id",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map(params![ws, ids, roles], |r| r.get(0)).map_err(dberr)?.collect::<Result<Vec<String>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 폴더들의 역할(AI 제외면 None).
pub fn folder_roles(conn: &Connection, folders: &[String]) -> AppResult<Vec<Option<Role>>> {
    folders.iter().map(|f| gate::folder_role(conn, f)).collect()
}

fn rides(roles: &[Option<Role>]) -> bool {
    !roles.is_empty() && roles.iter().all(|r| *r == Some(Role::Source))
}

/// 노트북 브레인이 켜져 있나 = 기본 정돈 행이 있고 켜짐(W4 후속). 노트북 브레인 스위치는 기본 역할 행만 쓰므로(`def::set_brain_enabled`),
/// 사용자 역할은 자기 켜짐과 별개로 이게 꺼져 있으면 멈춘다 — 빈 채로 시작해 정돈 행이 없는 노트북도 멈춤(정돈에 실리는 역할은 원래 정돈이 돌아야 돈다).
pub fn notebook_on(conn: &Connection, ws: &str) -> AppResult<bool> {
    Ok(runs::state_of(conn, ws, "tidy")?.is_some_and(|s| s.enabled))
}

/// 이 노트북의 사용자 역할(옮기기·메타), 순위 순서. `enabled_only` 면 켜진 것만.
pub fn load(conn: &Connection, ws: &str, enabled_only: bool) -> AppResult<Vec<UserRole>> {
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, String, String, String, String, String, String, String, i64, Option<String>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT a.id, a.kind, a.name, a.condition, a.instruction, a.trigger_kind, a.trigger_json, a.scope_json, a.result_json, a.config_json, a.trial_left, a.model
                 FROM automations a JOIN automation_state s ON s.automation_id=a.id
                 WHERE a.workspace_id=?1 AND a.builtin_key IS NULL AND a.kind IN ('move','meta') AND (s.enabled=1 OR ?2=0)
                 ORDER BY a.rank, a.created_at, a.id",
            )
            .map_err(dberr)?;
        let rows = stmt
            .query_map(params![ws, enabled_only as i64], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?))
            })
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let mut out = vec![];
    for (i, (id, kind, name, condition, instruction, trigger_kind, trigger, scope, result, config, trial_left, model)) in rows.into_iter().enumerate() {
        let scope = Value::Object(obj(&scope));
        let folders = resolve_folders(conn, ws, Some(&scope))?;
        let rides_tidy = rides(&folder_roles(conn, &folders)?);
        let move_to = match resolve_folders(conn, ws, obj(&result).get("move_to"))?.into_iter().next() {
            Some(f) => conn.query_row("SELECT name FROM folders WHERE id=?1", [&f], |r| r.get::<_, String>(0)).optional().map_err(dberr)?.map(|n| (f, n)),
            None => None,
        };
        out.push(UserRole {
            id,
            key: format!("r{}", i + 1),
            kind,
            name,
            condition,
            instruction,
            folders,
            tags: strs(scope.get("tags")),
            move_to,
            fields: strs(obj(&config).get("fields")),
            trial_left,
            trigger_kind,
            trigger: obj(&trigger),
            model: model.filter(|m| !m.trim().is_empty()),
            rides_tidy,
        });
    }
    Ok(out)
}

/// 정돈 분류 호출에 실을 역할 — 켜진 것 중 범위가 정돈 원천인 것, 키를 순위대로 다시 매긴다.
pub fn load_riding(conn: &Connection, ws: &str) -> AppResult<Vec<UserRole>> {
    Ok(load(conn, ws, true)?
        .into_iter()
        .filter(|r| r.rides_tidy)
        .enumerate()
        .map(|(i, mut r)| {
            r.key = format!("r{}", i + 1);
            r
        })
        .collect())
}

fn has_scope_tag(conn: &Connection, note_id: &str, tags: &[String]) -> AppResult<bool> {
    if tags.is_empty() {
        return Ok(true);
    }
    let list = serde_json::to_string(tags).unwrap_or_else(|_| "[]".into());
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=?1 AND lower(t.name) IN (SELECT lower(value) FROM json_each(?2)))",
        params![note_id, list],
        |r| r.get(0),
    )
    .map_err(dberr)
}

fn in_ledger(conn: &Connection, automation_id: &str, note_id: &str) -> AppResult<bool> {
    Ok(conn
        .query_row("SELECT 1 FROM automation_ledger WHERE automation_id=?1 AND note_id=?2", params![automation_id, note_id], |_| Ok(()))
        .optional()
        .map_err(dberr)?
        .is_some())
}

/// 이 노트에 해당하는 역할 키 — 범위 폴더 안 · 범위 태그 하나 이상(있으면) · 그 역할의 원장 밖(기준선 포함). 순위 순서.
pub fn eligible(conn: &Connection, roles: &[UserRole], note_id: &str, folder_id: &str) -> AppResult<Vec<String>> {
    let mut out = vec![];
    for r in roles {
        if r.folders.iter().any(|f| f == folder_id) && has_scope_tag(conn, note_id, &r.tags)? && !in_ledger(conn, &r.id, note_id)? {
            out.push(r.key.clone());
        }
    }
    Ok(out)
}

/// 원장에 "봤다" — 이 노트에 해당했던 역할 전부(고른 역할 · 위에서 "내 것 아님"이라 한 역할 · 고른 역할 아래로 내려가지 않은 역할).
pub fn mark_seen(conn: &Connection, roles: &[UserRole], keys: &[String], note_id: &str, content_hash: &str, run_id: &str, now: &str) -> AppResult<()> {
    for r in roles.iter().filter(|r| keys.contains(&r.key)) {
        runs::ledger_put_as(conn, &r.id, note_id, "", content_hash, "processed", run_id, now)?;
    }
    Ok(())
}

fn capped(s: &str) -> String {
    let t = s.trim();
    let mut out: String = t.chars().take(TEXT_CAP).collect();
    if t.chars().count() > TEXT_CAP {
        out.push('…');
    }
    out
}

fn field_label(f: &str) -> &'static str {
    match f {
        "tags" => "태그",
        "status" => "상태",
        "date" => "날짜",
        "region" => "지역",
        _ => "?",
    }
}

/// 정돈 분류 시스템 프롬프트 끝에 붙이는 [역할] 블록 — 코드가 붙인다(사용자가 고친 분류 프롬프트에도 닿게, `notebook_context` 와 같은 자리).
/// 조건·지침은 사람 글이라 폴더 지침처럼 시스템 쪽에 들여쓴다.
pub fn prompt_block(roles: &[UserRole]) -> String {
    let mut s = String::from("\n\n[역할]\n사용자가 만든 역할이다. 위에서부터 순위 순서다. 노트 입력의 note.roles 에 든 key 만 고를 수 있다.\n");
    for r in roles {
        let what = match (r.kind.as_str(), &r.move_to) {
            ("move", Some((_, n))) => format!("옮기기 → {n}"),
            _ => format!("메타 붙이기: {}", r.fields.iter().map(|f| field_label(f)).collect::<Vec<_>>().join("·")),
        };
        s.push_str(&format!("- {}: {} ({what})\n", r.key, r.name.trim()));
        if !r.condition.trim().is_empty() {
            s.push_str(&format!("    조건:\n{}\n", run::indent_rules(&run::indent_rules(&capped(&r.condition)))));
        }
        if !r.instruction.trim().is_empty() {
            s.push_str(&format!("    할 일:\n{}\n", run::indent_rules(&run::indent_rules(&capped(&r.instruction)))));
        }
    }
    s.push_str(
        "note.roles 의 역할 중 조건에 맞는 것이 있으면 위에서부터 처음 맞는 하나의 key 를 \"role\" 에 쓴다. 맞는 것이 없거나 note.roles 가 비었으면 \"role\": null — 그 노트는 평소대로 정리한다.\n\
         옮기기 역할을 고르면 folder 는 쓰이지 않는다(역할의 목적지로 간다). 메타 붙이기 역할을 고르면 그 역할의 할 일대로 tags·date·region 을 채우고, \
         상태를 정하라고 하면 \"status\" 에 상태 키(in_progress·done 등)를, 아니면 null 을 쓴다.\n\
         이 블록이 있을 때는 출력 객체에 \"role\" 과 \"status\" 키를 더한다.",
    );
    s
}

/// 모델이 채운 메타 값(분류 응답 · 묶음 응답 공통).
#[derive(Debug, Clone, Default)]
pub struct MetaOut {
    pub tags: Vec<String>,
    pub status: Option<String>,
    pub date: Option<DateOut>,
    pub region: Option<String>,
}

/// 역할의 칸만 담은 `set_meta` 페이로드(날짜는 연도가 있을 때만, 시각은 HH:MM 으로).
pub fn meta_payload(note_id: &str, out: &MetaOut, fields: &[String]) -> Value {
    let has = |f: &str| fields.iter().any(|x| x == f);
    let mut p = json!({ "note_id": note_id });
    if has("tags") && !out.tags.is_empty() {
        p["tags"] = json!(out.tags);
    }
    if has("date") {
        if let Some(d) = out.date.as_ref().filter(|d| d.year.is_some()) {
            p["year"] = json!(d.year);
            if let Some(m) = d.month {
                p["month"] = json!(m);
            }
            if let Some(dd) = d.day {
                p["day"] = json!(dd);
            }
            if let Some(t) = d.time.as_deref().and_then(run::normalize_time) {
                p["start_time"] = json!(t);
            }
        }
    }
    if has("region") {
        if let Some(r) = &out.region {
            p["region"] = json!(r);
        }
    }
    if has("status") {
        if let Some(s) = &out.status {
            p["status"] = json!(s);
        }
    }
    p
}

/// 확인 필요·덮어쓰기 제안이 걸리는 자동화 — 기본 정돈(브리프 덱의 확인 필요 목록이 정돈 이벤트를 읽는다). 정돈 행이 없으면 역할 자신.
fn review_owner(conn: &Connection, ws: &str, role_id: &str) -> AppResult<String> {
    Ok(runs::state_of(conn, ws, "tidy")?.map(|s| s.id).unwrap_or_else(|| role_id.to_string()))
}

/// 역할의 메타 한 번(정돈에 실린 역할 · 따로 도는 역할 공용). 순서: 등급(행의 "더 조심") → 폴더 권한(메타·상태) → 사람 값 보호(meta_guard) →
/// 시험 운행이거나 "더 조심"(행의 add_meta 조이기)이면 제안 카드(같은 role_trial 경로 — 확인하면 적용), 아니면 plan_apply. 반환: 바로 적용했나.
#[allow(clippy::too_many_arguments)]
pub fn apply_meta(conn: &mut Connection, ws: &str, role: &UserRole, run_id: &str, note_id: &str, folder_id: &str, mut p: Value, clock: Clock<'_>) -> AppResult<bool> {
    let now = clock();
    // "더 조심" = 건너뛰지 않고 묻는다 — 아래에서 적용 대신 제안 카드로.
    let careful = Grades::load(conn, &role.id)?.of("add_meta", policy::Action::AddMeta) != policy::Grade::Auto;
    if !gate::folder_allows(conn, folder_id, ActionKind::SetMeta)? {
        runs::log_event(conn, &role.id, Some(run_id), "skipped", Some("set_meta"), Some("folder_role"), Some(note_id), None, &now);
        return Ok(false);
    }
    if let Some(status) = p.get("status").and_then(Value::as_str).map(str::to_string) {
        // 상태는 기록 폴더에서만(권한표) · 이 노트북의 상태 키만 — 안 되면 상태만 빼고 나머지는 붙인다(한 칸 때문에 태그·날짜까지 잃지 않게).
        let ok = gate::folder_allows(conn, folder_id, ActionKind::SetStatus)? && crate::repo::taxonomy::validate_status_for_workspace(conn, ws, &Some(status)).is_ok();
        if !ok {
            if let Some(o) = p.as_object_mut() {
                o.remove("status");
            }
            runs::log_event(conn, &role.id, Some(run_id), "skipped", Some("set_meta"), Some("status"), Some(note_id), None, &now);
        }
    }
    // ponytail: 사람 값 덮어쓰기는 코드 천장(승인)으로만 제안한다 — 행의 overwrite_human_meta 조이기(review·forbid)는 아직 이 지점에 안 닿는다(W3 남김과 같다).
    let owner = review_owner(conn, ws, &role.id)?;
    meta_guard::guard_human_meta(conn, ws, &owner, run_id, note_id, &mut p, &now)?;
    if p.as_object().is_none_or(|o| o.len() <= 1) {
        return Ok(false);
    }
    let action = json!({ "action_id": format!("role-meta-{}-{note_id}", role.id), "kind": "set_meta", "payload": p });
    if role.trial_left > 0 || careful {
        propose_trial(conn, ws, role, run_id, note_id, &[folder_id.to_string()], vec![action], &now)?;
        return Ok(false);
    }
    let r = run::exec(conn, ws, &Actor::Automation(role.id.clone()), run_id, &[note_id.to_string()], &[folder_id.to_string()], vec![action], clock)?;
    let ok = r.first().is_some_and(|x| x.status == AiPlanActionStatus::Applied);
    if !ok {
        runs::log_event(conn, &role.id, Some(run_id), "action_failed", Some("set_meta"), Some("rejected"), Some(note_id), None, &now);
    }
    Ok(ok)
}

// ── 시험 운행(GRILL Q8) ───────────────────────────────────────────────────────────────────

/// 시험 운행 결과 한 건을 제안으로 — 같은 역할·같은 노트의 대기 제안이 있으면 갈아 끼운다(카드가 쌓이지 않게).
/// payload = {automation_id, run_id, folder_ids, actions} — 수락 때 그대로 plan_apply 에 넣는다(행위자 = 그 역할, 실행 = 이 실행).
#[allow(clippy::too_many_arguments)]
pub fn propose_trial(conn: &Connection, ws: &str, role: &UserRole, run_id: &str, note_id: &str, folder_ids: &[String], actions: Vec<Value>, now: &str) -> AppResult<()> {
    let payload = json!({ "automation_id": role.id, "run_id": run_id, "folder_ids": folder_ids, "actions": actions }).to_string();
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM suggestions WHERE kind=?1 AND note_id=?2 AND status='pending' AND json_extract(payload,'$.automation_id')=?3 LIMIT 1",
            params![KIND_ROLE_TRIAL, note_id, role.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(dberr)?;
    match existing {
        Some(id) => conn.execute("UPDATE suggestions SET payload=?1, updated_at=?2 WHERE id=?3", params![payload, now, id]),
        None => conn.execute(
            "INSERT INTO suggestions (id, workspace_id, kind, note_id, related_note_id, payload, score, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5, 1.0, 'pending', ?6, ?6)",
            params![new_id(), ws, KIND_ROLE_TRIAL, note_id, payload, now],
        ),
    }
    .map_err(dberr)?;
    runs::log_event(conn, &role.id, Some(run_id), "trial_proposed", None, None, Some(note_id), None, now);
    Ok(())
}

/// 브리프 제안 덱의 시험 운행 카드 한 장의 속.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct TrialItem {
    pub suggestion_id: String,
    pub role_name: String,
    /// 옮기기면 목적지 폴더 이름.
    pub move_to: Option<String>,
    /// 메타면 붙일 칸(`tags`·`status`·`date`·`region` 중 페이로드에 든 것).
    pub fields: Vec<String>,
}

/// 대기 중인 시험 운행 제안(노트 id, 노트 제목, 카드 속), 최근 것 먼저. 역할이 지워졌거나 노트가 휴지통이면 빠진다.
pub fn pending_trials(conn: &Connection, ws: &str) -> AppResult<Vec<(String, String, TrialItem)>> {
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.note_id, n.title, a.name, s.payload FROM suggestions s JOIN notes n ON n.id=s.note_id
             JOIN automations a ON a.id=json_extract(s.payload,'$.automation_id')
             WHERE s.workspace_id=?1 AND s.kind=?2 AND s.status='pending' AND n.deleted_at IS NULL ORDER BY s.updated_at DESC LIMIT 100",
        )
        .map_err(dberr)?;
    let rows = stmt
        .query_map(params![ws, KIND_ROLE_TRIAL], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let mut out = vec![];
    for (sid, note_id, title, role_name, payload) in rows {
        let p = payload.and_then(|p| serde_json::from_str::<Value>(&p).ok()).unwrap_or(Value::Null);
        let mut item = TrialItem { suggestion_id: sid, role_name, ..Default::default() };
        for a in p["actions"].as_array().into_iter().flatten() {
            match a["kind"].as_str() {
                Some("move_note") => {
                    if let Some(f) = a["payload"]["folder_id"].as_str() {
                        item.move_to = conn.query_row("SELECT name FROM folders WHERE id=?1", [f], |r| r.get(0)).optional().map_err(dberr)?;
                    }
                }
                Some("set_meta") => {
                    for f in registry::META_FIELDS {
                        let key = if f == "date" { "year" } else { f };
                        if a["payload"].get(key).is_some() && !item.fields.iter().any(|x| x == f) {
                            item.fields.push(f.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
        out.push((note_id, title, item));
    }
    Ok(out)
}

/// [확인] — 제안을 그 역할·그 실행으로 적용하고 trial_left 를 하나 줄인다(0 아래로 안 감). 첫 동작이 적용되지 않으면 Conflict(카드는 남는다).
/// 이미 accepted 면 아무것도 안 하고 성공. 돌려주는 값 = 노트 id.
pub fn trial_accept(conn: &mut Connection, id: &str) -> AppResult<String> {
    let row: Option<(String, String, String, Option<String>, String)> = conn
        .query_row("SELECT kind, status, note_id, payload, COALESCE(workspace_id,'') FROM suggestions WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .optional()
        .map_err(dberr)?;
    let (kind, status, note_id, payload, ws) = row.ok_or_else(|| AppError::NotFound(format!("suggestion not found: {id}")))?;
    if kind != KIND_ROLE_TRIAL {
        return Err(AppError::Validation("not a role_trial suggestion".to_string()));
    }
    if status == "accepted" {
        return Ok(note_id);
    }
    if status != "pending" {
        return Err(AppError::Conflict(format!("suggestion is already {status}")));
    }
    let p: Value = serde_json::from_str(payload.as_deref().unwrap_or("{}")).map_err(|e| AppError::Validation(format!("bad role_trial payload: {e}")))?;
    let aid = p["automation_id"].as_str().unwrap_or_default().to_string();
    let exists = conn.query_row("SELECT 1 FROM automations WHERE id=?1", [&aid], |_| Ok(())).optional().map_err(dberr)?.is_some();
    if !exists {
        return Err(AppError::NotFound("the role of this trial result was deleted".to_string()));
    }
    let run_id = p["run_id"].as_str().unwrap_or_default().to_string();
    let actions: Vec<Value> = p["actions"].as_array().cloned().unwrap_or_default();
    let mut folders = strs(p.get("folder_ids"));
    let cur: String = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [&note_id], |r| r.get(0)).map_err(dberr)?;
    folders.push(cur);
    let now = || crate::util::now_iso();
    let res = run::exec(conn, &ws, &Actor::Automation(aid.clone()), &run_id, std::slice::from_ref(&note_id), &folders, actions, &now)?;
    if !res.first().is_some_and(|r| r.status == AiPlanActionStatus::Applied) {
        return Err(AppError::Conflict("the trial result could not be applied (the note changed since)".to_string()));
    }
    conn.execute("UPDATE automations SET trial_left=MAX(trial_left-1, 0) WHERE id=?1", [&aid]).map_err(dberr)?;
    crate::repo::suggestions::set_status(conn, id, "accepted")?;
    runs::log_event(conn, &aid, Some(&run_id), "trial_accepted", None, None, Some(&note_id), None, &now());
    Ok(note_id)
}

// ── 저장 화면 보조(범위 미리보기 · 목록) ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ScopePreview {
    /// 지금 범위 안 노트 수(휴지통·보관·AI 제외 빼고, 범위 태그 반영).
    pub notes: i64,
    /// 그 노트를 지금 한 번 돌리면 드는 예상 모델 호출 — 정돈에 실리는 역할은 0(정돈 분류 호출에 실린다), 따로 도는 역할은 묶음 수.
    pub calls: i64,
    pub rides_tidy: bool,
}

fn scope_note_ids(conn: &Connection, ws: &str, folders: &[String], tags: &[String]) -> AppResult<Vec<String>> {
    let list = serde_json::to_string(folders).unwrap_or_else(|_| "[]".into());
    let mut stmt = conn
        .prepare(
            "SELECT n.id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.folder_id IN (SELECT value FROM json_each(?2))
               AND f.ai_excluded=0 AND n.deleted_at IS NULL AND n.archived_at IS NULL",
        )
        .map_err(dberr)?;
    let ids = stmt.query_map(params![ws, list], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    let mut out = vec![];
    for id in ids {
        if has_scope_tag(conn, &id, tags)? {
            out.push(id);
        }
    }
    Ok(out)
}

pub fn preview(conn: &Connection, ws: &str, scope: &Value) -> AppResult<ScopePreview> {
    let folders = resolve_folders(conn, ws, Some(scope))?;
    let rides_tidy = rides(&folder_roles(conn, &folders)?);
    let n = scope_note_ids(conn, ws, &folders, &strs(scope.get("tags")))?.len() as i64;
    let calls = if rides_tidy { 0 } else { (n + run::BATCH_NOTES as i64 - 1) / run::BATCH_NOTES as i64 };
    Ok(ScopePreview { notes: n, calls, rides_tidy })
}

/// 새 역할 저장 때 — 범위 안 지금 노트를 원장 `baseline` 으로(기본: 새로 들어오는 노트만, GRILL 가치 검수). [지금 한 번 돌리기]가 지운다.
pub fn write_baseline(conn: &Connection, ws: &str, automation_id: &str, scope: &Value, now: &str) -> AppResult<usize> {
    let folders = resolve_folders(conn, ws, Some(scope))?;
    let mut n = 0;
    for id in scope_note_ids(conn, ws, &folders, &[])? {
        n += conn
            .execute(
                "INSERT INTO automation_ledger(automation_id, note_id, def_hash, content_hash, status, run_id, at) VALUES (?1, ?2, '', '', 'baseline', NULL, ?3)
                 ON CONFLICT(automation_id, note_id) DO NOTHING",
                params![automation_id, id, now],
            )
            .map_err(dberr)?;
    }
    Ok(n)
}

/// 역할을 고쳐 범위가 넓어졌을 때 — 옛 범위 밖이었고 새 범위 안인 노트만 기준선(옛 범위의 아직 안 본 노트는 그대로 후보). 반환: 넣은 줄 수.
pub fn baseline_newly_in_scope(conn: &Connection, ws: &str, automation_id: &str, old: &Value, new: &Value, now: &str) -> AppResult<usize> {
    let ids = |s: &Value| -> AppResult<HashSet<String>> { Ok(scope_note_ids(conn, ws, &resolve_folders(conn, ws, Some(s))?, &strs(s.get("tags")))?.into_iter().collect()) };
    let before = ids(old)?;
    let mut n = 0;
    for id in ids(new)?.difference(&before) {
        n += conn
            .execute(
                "INSERT INTO automation_ledger(automation_id, note_id, def_hash, content_hash, status, run_id, at) VALUES (?1, ?2, '', '', 'baseline', NULL, ?3)
                 ON CONFLICT(automation_id, note_id) DO NOTHING",
                params![automation_id, id, now],
            )
            .map_err(dberr)?;
    }
    Ok(n)
}

/// [지금 한 번 돌리기] — 기준선을 지워 범위 안 기존 노트도 대상이 되게. 반환: 지운 줄 수.
pub fn clear_baseline(conn: &Connection, automation_id: &str) -> AppResult<usize> {
    conn.execute("DELETE FROM automation_ledger WHERE automation_id=?1 AND status='baseline'", [automation_id]).map_err(dberr)
}

/// 역할 목록 한 줄(화면용) — 저장된 칸 그대로 + 켜짐·시험 운행·정돈에 실리는지.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RoleRow {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub instruction: String,
    pub condition: String,
    pub trigger_kind: String,
    pub trigger: Value,
    pub scope: Value,
    pub result: Value,
    pub config: Value,
    pub grade_overrides: Value,
    pub trial_left: i64,
    pub rank: i64,
    pub enabled: bool,
    pub rides_tidy: bool,
}

/// 화면 목록 — 옮기기·메타·질문 답변(`answer`, W5) 모두. 러너용 `load` 는 옮기기·메타만이다(질문 답변은 `automation::answer` 가 자기 러너).
pub fn list(conn: &Connection, ws: &str) -> AppResult<Vec<RoleRow>> {
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, String, String, String, String, String, String, String, String, i64, i64, i64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT a.id, a.kind, a.name, a.instruction, a.condition, a.trigger_kind, a.trigger_json, a.scope_json, a.result_json, a.config_json, a.grade_overrides_json,
                        a.trial_left, a.rank, s.enabled
                 FROM automations a JOIN automation_state s ON s.automation_id=a.id
                 WHERE a.workspace_id=?1 AND a.builtin_key IS NULL AND a.kind IN ('move','meta','answer') ORDER BY a.rank, a.created_at, a.id",
            )
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?, r.get(12)?, r.get(13)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let parse = |s: &str| Value::Object(obj(s));
    let mut out = vec![];
    for (id, kind, name, instruction, condition, trigger_kind, trigger, scope, result, config, grades, trial_left, rank, enabled) in rows {
        let scope = parse(&scope);
        let rides_tidy = rides(&folder_roles(conn, &resolve_folders(conn, ws, Some(&scope))?)?);
        out.push(RoleRow { id, kind, name, instruction, condition, trigger_kind, trigger: parse(&trigger), scope, result: parse(&result), config: parse(&config), grade_overrides: parse(&grades), trial_left, rank, enabled: enabled != 0, rides_tidy });
    }
    Ok(out)
}

fn user_role_ws(conn: &Connection, id: &str) -> AppResult<String> {
    let row: Option<(String, Option<String>)> =
        conn.query_row("SELECT workspace_id, builtin_key FROM automations WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)?;
    match row {
        None => Err(AppError::NotFound(format!("automation not found: {id}"))),
        Some((_, Some(_))) => Err(AppError::Validation("built-in roles are switched with the brain toggle, not one by one".to_string())),
        Some((ws, None)) => Ok(ws),
    }
}

pub fn set_enabled(conn: &Connection, id: &str, enabled: bool) -> AppResult<()> {
    user_role_ws(conn, id)?;
    conn.execute("UPDATE automation_state SET enabled=?1 WHERE automation_id=?2", params![enabled as i64, id]).map_err(dberr)?;
    Ok(())
}

/// 지우기 — 다른 역할이 이 역할 뒤에 달려 있으면 거부(달린 역할이 조용히 영영 안 돌게 되므로). 대기 중인 시험 운행 제안은 함께 치운다.
pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let ws = user_role_ws(conn, id)?;
    let dependents: i64 = conn
        .query_row("SELECT COUNT(*) FROM automations WHERE workspace_id=?1 AND trigger_kind='after' AND json_extract(trigger_json,'$.after_id')=?2", params![ws, id], |r| r.get(0))
        .map_err(dberr)?;
    if dependents > 0 {
        return Err(AppError::Validation("another role runs after this one — change or delete that role first".to_string()));
    }
    conn.execute(
        "UPDATE suggestions SET status='dismissed', updated_at=?1 WHERE kind=?2 AND status='pending' AND json_extract(payload,'$.automation_id')=?3",
        params![crate::util::now_iso(), KIND_ROLE_TRIAL, id],
    )
    .map_err(dberr)?;
    conn.execute("DELETE FROM automations WHERE id=?1 AND builtin_key IS NULL", [id]).map_err(dberr)?;
    Ok(())
}

/// 순위 다시 매기기(끌어서 놓기) — 받은 순서대로 0, 1, 2…. 이 노트북의 사용자 역할만 바뀐다.
pub fn reorder(conn: &Connection, ws: &str, ids: &[String]) -> AppResult<()> {
    for (i, id) in ids.iter().enumerate() {
        conn.execute("UPDATE automations SET rank=?1 WHERE id=?2 AND workspace_id=?3 AND builtin_key IS NULL", params![i as i64, id, ws]).map_err(dberr)?;
    }
    Ok(())
}

// ── 따로 도는 역할(자료·기록 범위의 메타) ──────────────────────────────────────────────────

/// 언제 = 들어오면 — 정착 시간(분). `trigger.settle_min` 1..=1440, 없으면 기본 10분.
pub fn settle_min(role: &UserRole) -> i64 {
    role.trigger.get("settle_min").and_then(Value::as_i64).filter(|m| (1..=1440).contains(m)).unwrap_or(DEFAULT_SETTLE_MIN)
}

struct BatchCand {
    id: String,
    title: String,
    created_at: String,
    folder_id: String,
    body: String,
}

/// 묶음 후보 — 범위 폴더 안 · 원장 밖 · 정착(`settle`) · 범위 태그 · 본문 있음 · 바깥 글 표식 없음. 빈 노트·바깥 글은 원장에 넣어 다시 읽지 않는다
/// (틱마다 같은 노트를 다시 읽지 않게, ponytail: 나중에 본문이 생겨도 이 역할은 다시 안 본다 — 필요하면 내용 해시로 풀기).
fn batch_candidates(conn: &Connection, ws: &str, role: &UserRole, settle: i64, now: chrono::DateTime<chrono::Utc>, skip: &HashSet<String>) -> AppResult<Vec<BatchCand>> {
    use crate::repo::automation::brain::TIDY_ELIGIBLE_SQL as AI_OK;
    let list = serde_json::to_string(&role.folders).unwrap_or_else(|_| "[]".into());
    let sql = format!(
        "SELECT n.id, n.title, n.created_at, n.folder_id, COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), n.updated_at), n.taint
         FROM notes n JOIN folders f ON f.id=n.folder_id WHERE {AI_OK} AND n.folder_id IN (SELECT value FROM json_each(?3)) ORDER BY n.created_at DESC, n.id"
    );
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, String, String, Option<String>)> = {
        let mut stmt = conn.prepare(&sql).map_err(dberr)?;
        let rows = stmt
            .query_map(params![ws, role.id, list], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let stamp = crate::util::now_iso();
    let mut out = vec![];
    for (id, title, created_at, folder_id, last_edit, taint) in rows {
        if out.len() >= run::BATCH_NOTES {
            break;
        }
        if skip.contains(&id) || runs::parse_ts(&last_edit).is_some_and(|t| now - t < chrono::Duration::minutes(settle)) || !has_scope_tag(conn, &id, &role.tags)? {
            continue;
        }
        let body = crate::repo::automation::brain::tidy_body(conn, &id)?;
        if taint.is_some() || !crate::repo::automation::brain::has_tidy_body(&body) {
            runs::ledger_put_as(conn, &role.id, &id, "", "", "processed", "", &stamp)?;
            continue;
        }
        out.push(BatchCand { id, title, created_at, folder_id, body });
    }
    Ok(out)
}

/// 들어오면 트리거 판정 — 지금 돌 후보가 있나(같은 후보 함수, 모델 호출 없음).
pub fn has_candidates(conn: &Connection, ws: &str, role: &UserRole) -> AppResult<bool> {
    let now = runs::parse_ts(&crate::util::now_iso()).unwrap_or_else(chrono::Utc::now);
    Ok(!batch_candidates(conn, ws, role, settle_min(role), now, &HashSet::new())?.is_empty())
}

const BATCH_PROMPT: &str = include_str!("../../../specs/ai/prompts/automation/roles.md");

/// 묶음 응답 한 줄.
fn parse_batch(raw: &str, keys: &[String]) -> Result<Vec<(String, bool, MetaOut)>, String> {
    let v = run::lenient_json(raw).ok_or("not_json")?;
    let arr = v.get("results").and_then(Value::as_array).ok_or("results_missing")?;
    let mut out = vec![];
    for item in arr {
        let Some(key) = item.get("id").and_then(Value::as_str).filter(|k| keys.iter().any(|x| x == k)) else { continue };
        let matched = item.get("match").and_then(Value::as_bool).unwrap_or(false);
        let tags = item.get("tags").and_then(Value::as_array).map(|a| a.iter().filter_map(|t| t.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).take(4).collect()).unwrap_or_default();
        let opt = |k: &str| item.get(k).and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let date = run::parse_date(item.get("date")).unwrap_or(None);
        out.push((key.to_string(), matched, MetaOut { tags, status: opt("status"), date, region: opt("region") }));
    }
    Ok(out)
}

/// 따로 도는 역할 한 번 — 묶음(30개)마다 호출 한 번, 최대 `MAX_BATCHES_PER_RUN` 묶음. 실패는 `Err` 대신 실행 기록 `failed`(정돈과 같은 자세).
pub async fn run_batch<T: TextTransport, G: Geocoder>(env: &Env<'_, T, G>, ws: &str, role_id: &str, run_id: Option<&str>, trigger: &str) -> AppResult<RunOutcome> {
    let now = (env.clock)();
    let (role, run_id) = {
        let conn = env.db.lock();
        let role = load(&conn, ws, false)?.into_iter().find(|r| r.id == role_id).ok_or_else(|| AppError::NotFound(format!("role not found: {role_id}")))?;
        let run_id = match run_id {
            Some(id) => id.to_string(),
            None => runs::create_run(&conn, &role.id, trigger, false, &now)?,
        };
        let enabled: bool = conn.query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [&role.id], |r| r.get::<_, i64>(0)).map_err(dberr)? != 0;
        let refuse = |code: &str| -> AppResult<RunOutcome> {
            runs::finish_run(&conn, &run_id, "failed", &RunCounters::default(), Some(code), &json!({ "dry_run": false }), None, &now)?;
            Ok(RunOutcome { run_id: run_id.clone(), status: "failed".into(), counters: RunCounters::default(), error_code: Some(code.into()), newly_paused: false })
        };
        if !enabled {
            return refuse("disabled");
        }
        if !notebook_on(&conn, ws)? {
            return refuse("brain_off");
        }
        if role.rides_tidy {
            return refuse("rides_tidy"); // 호출자가 정돈 실행을 넣어야 했다(`brain_run_now`)
        }
        if !runs::try_begin(&conn, &role.id, &now)? {
            return refuse("already_running");
        }
        (role, run_id)
    };
    let creds = env.creds;
    let local = run::is_local(creds);
    let mut c = RunCounters { model_used: Some(creds.model.clone().unwrap_or_else(|| "default".into())), ..Default::default() };
    let mut rep = json!({ "dry_run": false, "role": role.kind });
    let mut error_code: Option<String> = None;
    let mut fault: Option<AppError> = None;
    if !ai::privacy_gate_ok(&creds.provider, &creds.endpoint, creds.ai_enabled) {
        error_code = Some("ai_disabled".into());
    }
    let system = format!("{}{}", super::load_prompt(BATCH_PROMPT).trim_end(), role_block(&role));
    let mut seen: HashSet<String> = HashSet::new();
    let mut batches = 0usize;
    while error_code.is_none() && batches < MAX_BATCHES_PER_RUN {
        let step: AppResult<bool> = async {
            let day = chrono::Local::now().format("%Y-%m-%d").to_string();
            let (cands, cap, used, vocab, model) = {
                let conn = env.db.lock();
                let now_t = runs::parse_ts(&(env.clock)()).unwrap_or_else(chrono::Utc::now);
                // 수동·반복·뒤에 = 정착만 짧게(쓰는 중 불가침, R5), 들어오면 = 역할의 정착 시간.
                let settle = if trigger == "arrive" { settle_min(&role) } else { run::SETTLE_MIN };
                let cands = batch_candidates(&conn, ws, &role, settle, now_t, &seen)?;
                let cap = crate::repo::settings::get_all(&conn)?.get("brain_daily_call_cap").and_then(Value::as_i64).unwrap_or(200);
                let used = runs::calls_today(&conn, &day)?;
                let vocab: Vec<String> = super::isolate::vocabulary(&conn, ws)?.into_iter().filter(|l| l.as_str() != super::isolate::OTHER_LABEL).map(|l| if local { l } else { redact::redact(&l).0 }).collect();
                let model = role.model.clone().or_else(|| run::light_model(&conn, creds));
                (cands, cap, used, vocab, model)
            };
            if cands.is_empty() {
                return Ok(false);
            }
            if used >= cap {
                rep["note"] = json!("daily_cap_reached");
                return Ok(false);
            }
            seen.extend(cands.iter().map(|c| c.id.clone()));
            let keys: Vec<String> = (1..=cands.len()).map(|i| format!("n{i}")).collect();
            let mut notes = vec![];
            for (k, cand) in keys.iter().zip(&cands) {
                let (body, red_n) = if local { (cand.body.clone(), 0) } else { redact::redact(&cand.body) };
                c.redactions += red_n as i64;
                let title = if local { cand.title.clone() } else { redact::redact(&cand.title).0 };
                let state = classify_input::load_state(&env.db.lock(), &cand.id)?.for_model(local);
                let created = run::local_ts(&cand.created_at).map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default();
                let body = run::body_chars(&body, run::BODY_CAP);
                let one = classify_input::build(&classify_input::NoteInput { id: k, title: &title, created: &created, body: &body, state: &state, placement: None, vocabulary: None, roles: None });
                notes.push(one["note"].clone());
            }
            c.notes_scanned += cands.len() as i64;
            let user = run::wrap_untrusted(&json!({ "notes": notes, "workspace_tag_vocabulary": vocab }));
            (env.beat)();
            let send = env.transport.send_text(creds.provider.clone(), creds.endpoint.clone(), creds.api_key.clone(), model, system.clone(), user);
            let raw = match ai::call_log::with_call_ctx(run::brain_ctx("brain:role"), send).await {
                Ok(r) => r,
                Err(e) => {
                    error_code = Some(format!("transport: {}", e.to_string().chars().take(160).collect::<String>()));
                    return Ok(false);
                }
            };
            c.ai_calls += 1;
            let mut conn = env.db.lock();
            // 기기 하루 상한이 이 표를 센다 — 못 남기면 호출이 안 세어진 채 상한이 풀린다(함정 11).
            if let Err(e) = ai::record_usage(&conn, ws, "automation", &run::provider_label(&creds.provider)) {
                crate::diag::warn("automation", "usage_record_failed", format!("role {}: {e}", role.id));
            }
            let stamp = (env.clock)();
            let parsed = match parse_batch(&raw, &keys) {
                Ok(p) => p,
                Err(why) => {
                    // 응답 모양이 틀렸다 — 이 묶음은 원장 dismissed(틱마다 같은 호출을 되풀이하지 않게) + 기록.
                    runs::log_event(&conn, &role.id, Some(&run_id), "invalid_output", Some("role"), Some(&why), None, None, &stamp);
                    for cand in &cands {
                        runs::ledger_put_as(&conn, &role.id, &cand.id, "", "", "dismissed", &run_id, &stamp)?;
                    }
                    c.skipped_count += cands.len() as i64;
                    return Ok(true);
                }
            };
            for (k, cand) in keys.iter().zip(&cands) {
                if let Some((_, matched, out)) = parsed.iter().find(|(pk, ..)| pk == k) {
                    if *matched {
                        let p = meta_payload(&cand.id, out, &role.fields);
                        if apply_meta(&mut conn, ws, &role, &run_id, &cand.id, &cand.folder_id, p, env.clock)? {
                            c.applied_count += 1;
                        }
                    }
                } else {
                    c.skipped_count += 1;
                }
                runs::ledger_put_as(&conn, &role.id, &cand.id, "", "", "processed", &run_id, &stamp)?;
            }
            Ok(cands.len() == run::BATCH_NOTES)
        }
        .await;
        batches += 1;
        match step {
            Ok(true) => {}
            Ok(false) => break,
            Err(e) => {
                fault = Some(e);
                break;
            }
        }
    }
    let end = (env.clock)();
    let conn = env.db.lock();
    rep["batches"] = json!(batches);
    if let Some(e) = fault {
        crate::diag::error("automation", "role_run_failed", format!("{e}"));
        error_code = Some("internal_error".into());
    }
    let ok = error_code.is_none();
    let status = if ok { "ok" } else if c.applied_count > 0 { "partial" } else { "failed" };
    runs::finish_run(&conn, &run_id, status, &c, error_code.as_deref(), &rep, None, &end)?;
    let paused = runs::end_running(&conn, &role.id, ok, trigger == "manual", &end)?;
    Ok(RunOutcome { run_id, status: status.into(), counters: c, error_code, newly_paused: paused })
}

/// 묶음 프롬프트 끝의 역할 한 줄(정돈의 [역할] 블록과 같은 글 모양).
fn role_block(role: &UserRole) -> String {
    let mut s = format!("\n\n[역할]\n- {} (메타 붙이기: {})\n", role.name.trim(), role.fields.iter().map(|f| field_label(f)).collect::<Vec<_>>().join("·"));
    if !role.condition.trim().is_empty() {
        s.push_str(&format!("    조건:\n{}\n", run::indent_rules(&run::indent_rules(&capped(&role.condition)))));
    }
    if !role.instruction.trim().is_empty() {
        s.push_str(&format!("    할 일:\n{}\n", run::indent_rules(&run::indent_rules(&capped(&role.instruction)))));
    }
    s
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn meta_payload_keeps_only_the_roles_fields() {
        let out = MetaOut {
            tags: vec!["회의".into()],
            status: Some("done".into()),
            date: Some(DateOut { year: Some(2026), month: Some(11), day: Some(20), time: Some("9:30".into()) }),
            region: Some("서울".into()),
        };
        let p = meta_payload("n", &out, &["date".into()]);
        assert_eq!(p, json!({ "note_id": "n", "year": 2026, "month": 11, "day": 20, "start_time": "09:30" }));
        let p = meta_payload("n", &out, &["tags".into(), "status".into()]);
        assert_eq!(p, json!({ "note_id": "n", "tags": ["회의"], "status": "done" }));
        let none = meta_payload("n", &MetaOut { date: Some(DateOut { month: Some(3), ..Default::default() }), ..Default::default() }, &["date".into()]);
        assert_eq!(none, json!({ "note_id": "n" }), "연도 없는 날짜는 쓰지 않는다");
    }

    #[test]
    fn batch_reply_parses_only_known_keys() {
        let keys = vec!["n1".to_string(), "n2".to_string()];
        let raw = r#"앞말 {"results":[{"id":"n1","match":true,"tags":["a"],"date":{"year":2026,"month":1,"day":2,"time":null},"status":null,"region":null},{"id":"n9","match":true},{"id":"n2","match":false}]}"#;
        let p = parse_batch(raw, &keys).unwrap();
        assert_eq!(p.len(), 2, "모르는 키(n9)는 버린다");
        assert!(p[0].1 && p[0].2.date.as_ref().unwrap().day == Some(2));
        assert!(!p[1].1);
        assert!(parse_batch("nope", &keys).is_err());
    }

    #[test]
    fn prompt_block_lists_roles_in_rank_order_with_condition_and_instruction() {
        let r = |key: &str, kind: &str, name: &str| UserRole {
            id: key.into(),
            key: key.into(),
            kind: kind.into(),
            name: name.into(),
            condition: "회의록이면".into(),
            instruction: "참석자를 태그로".into(),
            folders: vec![],
            tags: vec![],
            move_to: (kind == "move").then(|| ("f".into(), "기록".into())),
            fields: if kind == "meta" { vec!["tags".into(), "date".into()] } else { vec![] },
            trial_left: 0,
            trigger_kind: "arrive".into(),
            trigger: Map::new(),
            model: None,
            rides_tidy: true,
        };
        let b = prompt_block(&[r("r1", "move", "회의록은 기록으로"), r("r2", "meta", "마감 → 날짜")]);
        let (a, z) = (b.find("- r1: 회의록은 기록으로 (옮기기 → 기록)").unwrap(), b.find("- r2: 마감 → 날짜 (메타 붙이기: 태그·날짜)").unwrap());
        assert!(a < z, "순위 순서");
        assert!(b.contains("        회의록이면") && b.contains("\"role\""));
    }
}
