//! 시작·추가 제안 모달(PLAN-2026-11-11 W4 · GRILL Q3′·Q4·Q5) — 역할 정의 목록을 AI 에게 다듬게 하고(`propose`), 목록을 드라이런하고(`dry_run`),
//! 한 트랜잭션으로 적용한다(`apply`). 드라이런과 적용은 **같은 함수**(`run_list`)를 지난다 — 드라이런은 그 트랜잭션을 되돌릴 뿐이다.
//! 그래서 저장 관문(`def::save`)·켜기 준비(`brain::enable_tx`)·지우기(`roles::delete`)의 규칙이 두 벌로 갈라질 수 없다.
//! 시작 모드의 드라이런도 켜기 준비(원천·자료·기록 폴더)를 먼저 깐 세계에서 보므로 `{"roles":["source"]}` 범위 역할이 통과한다.
//!
//! 목록 한 줄(`ProposedRole`) = 내장 줄(`builtin`: "tidy"·"report" — 목록에 있음 = 켬, 빠짐 = 끔) 또는 사용자 역할(`automation_save` 와 같은 칸).
//! 사용자 역할: id 가 지금 이 노트북의 역할이면 고치기, 아니면 새로(켜진 채로 — 모달 목록은 "이대로 돌 것"이다). 지금 역할인데 목록에 없으면 지운다.
use crate::automation::{registry, roles, run};
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::{self, redact, TextTransport};
use crate::repo::automation::{brain, def};
use parking_lot::Mutex;
use rusqlite::{Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// 제안 한 번에 받는 줄 수 상한 · 글 칸 상한(모델이 길게 늘어놓아도 화면·저장이 버티게).
const MAX_ROWS: usize = 20;
const MAX_TEXT: usize = 2000;
/// 요청 문장 상한.
pub const MAX_REQUEST: usize = 2000;
/// 사용자가 제안으로 만들 수 있는 유형 — 들여오기(수집)는 수집 화면, 정돈 안 단계(`part_of`)는 행이 없다.
const USER_KINDS: [&str; 3] = ["move", "meta", "answer"];

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProposedRole {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub builtin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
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
}

#[derive(Debug, Clone, Serialize)]
pub struct ProposalRow {
    pub def: ProposedRole,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// "new" | "changed" | "same" — 보낸 목록(`current_defs`) 대비.
    pub status: &'static str,
}

fn clip(s: &str) -> String {
    s.chars().take(MAX_TEXT).collect()
}

fn obj_or_empty(v: &Value) -> Value {
    if v.is_object() {
        v.clone()
    } else {
        json!({})
    }
}

/// 모델·화면이 보낸 줄을 저장 모양으로 고른다 — 빠진 칸은 빈 값, 글은 상한, 내장 줄은 열쇠만.
fn normalize(mut d: ProposedRole) -> ProposedRole {
    if let Some(b) = d.builtin.take().map(|b| b.trim().to_string()).filter(|b| !b.is_empty()) {
        return ProposedRole { builtin: Some(b), ..Default::default() };
    }
    d.id = d.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    d.kind = d.kind.trim().to_string();
    d.name = clip(d.name.trim());
    d.instruction = clip(&d.instruction);
    d.condition = clip(&d.condition);
    d.trigger_kind = d.trigger_kind.trim().to_string();
    for v in [&mut d.trigger, &mut d.scope, &mut d.result, &mut d.config, &mut d.grade_overrides] {
        *v = obj_or_empty(v);
    }
    for v in [&mut d.scope, &mut d.result] {
        v.as_object_mut().map(|o| o.remove("missing_folders")); // 가져오기 빈칸 표는 앱 전용(`group_io`)
    }
    d
}

fn input(ws: &str, d: &ProposedRole, id: Option<String>, rank: i64) -> def::SaveInput {
    def::SaveInput {
        workspace_id: ws.to_string(),
        id,
        kind: d.kind.clone(),
        name: d.name.clone(),
        instruction: d.instruction.clone(),
        condition: d.condition.clone(),
        trigger_kind: d.trigger_kind.clone(),
        trigger: d.trigger.clone(),
        scope: d.scope.clone(),
        result: d.result.clone(),
        config: d.config.clone(),
        grade_overrides: d.grade_overrides.clone(),
        rank,
        model: None,
    }
}

/// 드라이런·적용의 한 몸. `dry` 면 줄마다 사유를 모으고 트랜잭션을 되돌린다, 아니면 첫 실패에서 멈추고(전부 되돌림) 커밋한다.
/// `start` = 처음 켜기(켜기 준비를 먼저 깐다). 시작인데 목록이 비면 플래그만 켠다([빈 채로 시작] — 폴더·줄 0).
fn run_list(conn: &mut Connection, ws: &str, defs: &[ProposedRole], start: bool, dry: bool) -> AppResult<Vec<Option<String>>> {
    let defs: Vec<ProposedRole> = defs.iter().cloned().map(normalize).collect();
    let mut tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
    let mut reasons = vec![None; defs.len()];
    if start && defs.is_empty() {
        if tx.query_row("SELECT 1 FROM workspaces WHERE id=?1", [ws], |_| Ok(())).is_err() {
            return Err(AppError::NotFound(format!("workspace not found: {ws}")));
        }
        brain::set_brain_on(&tx, ws, true)?;
    } else {
        // 처음 켜기 — 또는 [빈 채로 시작]한 노트북의 첫 [추가](역할 폴더·내장 행이 아직 없다)도 같은 준비를 깐다.
        let unprepared = !crate::repo::automation::def::is_seeded(&tx, ws)?;
        // 처음 시작 전 그룹 정의 — 이번 시작이 만들거나 바꾼 그룹만 '직접'으로 세운다(손대지 않은 기존 그룹의 일정은 그대로, W5).
        let pre_start = if start { def_hashes(&tx, ws)? } else { Default::default() };
        if start || unprepared {
            brain::enable_tx(&tx, ws)?;
        }
        let current: Vec<String> = roles::list(&tx, ws)?.into_iter().map(|r| r.id).collect();
        // 적용 전 그룹 정의 해시 — 끝에서 정의가 실제로 바뀐 그룹만 [정리·검사]한다(X2 리뷰 ⑧: 손대지 않은 그룹의 검사 전 수정을 통과로 바꾸지 않게).
        let before = def_hashes(&tx, ws)?;
        let kept: Vec<&str> = defs.iter().filter(|d| d.builtin.is_none()).filter_map(|d| d.id.as_deref()).collect();
        // [+ 액션 추가](start=false)는 더하기만 — 목록에 없는 역할을 지우거나 내장 줄을 끄지 않는다(2026-11-17 감사: 미리 채운 줄의 × 가 카드를 지웠다). 지우기·끄기는 카드에서.
        // 지우기(시작 모드만) — 지울 역할끼리 `after` 로 달려 있을 수 있어 진전이 없을 때까지 돈다(`roles::delete` 는 쓰기 전에 거부한다).
        let mut doomed: Vec<String> = if start { current.iter().filter(|id| !kept.contains(&id.as_str())).cloned().collect() } else { vec![] };
        while !doomed.is_empty() {
            let before = doomed.len();
            let mut last = None;
            doomed.retain(|id| match roles::delete(&tx, id) {
                Ok(()) => false,
                Err(e) => {
                    last = Some(e);
                    true
                }
            });
            if doomed.len() == before {
                return Err(last.unwrap_or_else(|| AppError::Validation("roles could not be removed".into())));
            }
        }
        // 기본 세트 줄 켜짐 — 목록에 있음 = 켬(그룹 머리만 — 머리 아닌 단계의 행 켜짐은 내부 보류다). 행은 켜기 준비가 처음 한 번 깐다(지웠으면 없다, Z2).
        let rows: Vec<(String, String)> = {
            let mut stmt = tx
                .prepare("SELECT a.id, a.builtin_key FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id=?1 AND a.builtin_key IS NOT NULL AND a.step_no=0 AND k.surface='brain'")
                .map_err(dberr)?;
            let rows = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
            rows
        };
        for (i, d) in defs.iter().enumerate() {
            if let Some(b) = &d.builtin {
                if !rows.iter().any(|(_, k)| k == b) {
                    let why = AppError::Validation(format!("'{b}' is not a built-in role of this notebook"));
                    if !dry {
                        return Err(why);
                    }
                    reasons[i] = Some(why.to_string());
                }
            }
        }
        for (id, key) in &rows {
            let listed = defs.iter().any(|d| d.builtin.as_deref() == Some(key.as_str()));
            if start || listed {
                roles::set_enabled(&tx, id, listed)?;
            }
        }
        // 사용자 역할 — 시작 모드는 목록 순서 = 순위. 추가 모드는 목록이 새 줄·고친 줄뿐이라 그 자리로 매기면 남은 역할과 순위가 겹친다 —
        // 고친 줄은 제 순위 그대로(새 줄은 `def::save` 가 늘 맨 뒤에 둔다) — 같은 폴더의 AI 판단 순서가 몰래 바뀌지 않게.
        // 줄마다 세이브포인트: 드라이런은 실패한 줄만 되돌리고 뒤 줄은 앞 줄이 놓인 세계에서 본다(순환 린트).
        for (i, d) in defs.iter().enumerate().filter(|(_, d)| d.builtin.is_none()) {
            let id = d.id.clone().filter(|id| current.contains(id));
            let rank = match (&id, start) {
                (Some(id), false) => tx.query_row("SELECT rank FROM automations WHERE id=?1", [id], |r| r.get(0)).map_err(dberr)?,
                _ => i as i64,
            };
            let sp = tx.savepoint().map_err(dberr)?;
            // 모달의 범위는 사용자 역할(옮기기·메타·질문 답변)뿐 — 다른 유형은 저장 관문을 통과해도 이 목록에서 보이지도 지워지지도 않는다.
            let res = if !USER_KINDS.contains(&d.kind.as_str()) {
                Err(AppError::Validation(format!("kind '{}' cannot be added here (one of {USER_KINDS:?})", d.kind)))
            } else {
                // 화면에 없는 칸(옛 `model`)은 저장된 값 그대로 — 다시 저장한다고 지우지 않는다.
                let mut inp = input(ws, d, id.clone(), rank);
                if let Some(id) = &id {
                    inp.model = sp.query_row("SELECT model FROM automations WHERE id=?1", [id], |r| r.get(0)).map_err(dberr)?;
                }
                // AI 제안 줄은 전부 맞아야 들어온다(줄마다 이유를 화면에 보인다) — 사람 편집과 달리 덜 채운 정의를 받지 않는다(검사 관문 드라이런 먼저).
                def::check(&sp, &inp).and_then(|_| def::save(&sp, &inp, &crate::util::now_iso())).and_then(|saved| {
                    if id.is_none() {
                        roles::set_enabled(&sp, &saved, true)
                    } else {
                        Ok(())
                    }
                })
            };
            match res {
                Ok(()) => sp.commit().map_err(dberr)?,
                Err(e) if dry => reasons[i] = Some(e.to_string()),
                Err(e) => return Err(e),
            }
        }
        if start && !dry {
            hold_note_changing_groups(&tx, ws, &pre_start)?;
        }
        if !dry {
            // 모달의 줄은 줄마다 저장 관문을 지났다(드라이런 = 검사 ④) — 정의가 **실제로 바뀐** 그룹(새 그룹·단계가 붙거나 빠진 그룹, 실린 역할이 붙은 정돈 그룹 포함)만
            // 같은 [정리·검사]를 돌려 통과하면 통과 버전이 된다(X1, GRILL S5·E4: "시작"으로 고른 액션이 검사 버튼 전까지 멈춰 있지 않게). 걸리면 검사 필요로 남는다(적용은 되돌리지 않는다).
            let mut touched = vec![];
            for g in crate::repo::automation::groups::list(&tx, ws)? {
                let now_hash = crate::repo::automation::passed::hash(&crate::repo::automation::passed::live_def(&tx, &g.id)?);
                if before.get(&g.id) != Some(&now_hash) {
                    touched.push(g.id);
                }
            }
            let now = crate::util::now_iso();
            for gid in &touched {
                {
                    let rep = crate::repo::automation::passed::check(&tx, gid, &now)?;
                    if !rep.ok {
                        // 고른 액션이 검사에 걸려 예약되지 않는다 — 조용히 멈추지 않게 남긴다(함정 11). 화면은 그룹의 passed=false 로 "검사 필요"를 보인다.
                        let codes: Vec<&str> = rep.issues.iter().map(|i| i.code.as_str()).collect();
                        crate::diag::warn("automation", "apply_check_failed", format!("group {gid}: {}", codes.join(",")));
                    }
                }
            }
        }
    }
    if dry {
        tx.rollback().map_err(dberr)?;
    } else {
        tx.commit().map_err(dberr)?;
    }
    Ok(reasons)
}

/// 그룹 id → 살아 있는 정의 해시.
fn def_hashes(conn: &Connection, ws: &str) -> AppResult<std::collections::HashMap<String, String>> {
    let mut m = std::collections::HashMap::new();
    for g in crate::repo::automation::groups::list(conn, ws)? {
        m.insert(g.id.clone(), crate::repo::automation::passed::hash(&crate::repo::automation::passed::live_def(conn, &g.id)?));
    }
    Ok(m)
}

/// 처음 시작(PLAN-2026-12-14 W5·W2 순서) — 이번 시작이 만들거나 바꾼 그룹 중 노트를 바꾸는 그룹(보고서·질문 답변 밖)의 들어오면·반복을 '직접'으로 둔다.
/// 그래야 변경 미리보기·자동 정돈 동의 전에 예약·도착 실행이 먼저 돌지 않는다(받은편지함 범위 역할은 `arrive` 로 강제되고, 쌓인 정착 노트에 다음 틱에 참이다).
/// 동의 = 그룹에 다시 '언제'를 주는 것(카드 저장 + 검사) — 새 플래그·설정 키 없음. 정의가 바뀌었으니 아래 [정리·검사]가 '직접'인 채로 다시 통과시킨다.
fn hold_note_changing_groups(tx: &rusqlite::Transaction<'_>, ws: &str, pre_start: &std::collections::HashMap<String, String>) -> AppResult<()> {
    let now = def_hashes(tx, ws)?;
    for g in crate::repo::automation::groups::list(tx, ws)? {
        if !matches!(g.trigger_kind.as_str(), "arrive" | "repeat") || pre_start.get(&g.id) == now.get(&g.id) {
            continue;
        }
        let head: String = match g.steps.first() {
            Some(id) => tx.query_row("SELECT kind FROM automations WHERE id=?1", [id], |r| r.get(0)).map_err(dberr)?,
            None => continue,
        };
        if matches!(head.as_str(), "report" | "answer") {
            continue;
        }
        let input = crate::repo::automation::groups::GroupInput { workspace_id: ws.to_string(), group_id: Some(g.id.clone()), name: g.name.clone(), trigger_kind: "manual".into(), trigger: json!({}), enabled: g.enabled, rules: None };
        crate::repo::automation::groups::save_group(tx, &input, &crate::util::now_iso())?;
    }
    Ok(())
}

/// 목록 드라이런 — 저장 0. 줄마다 실패 사유(`def::save` 가 낼 그 문장).
pub fn dry_run(conn: &mut Connection, ws: &str, defs: &[ProposedRole], start: bool) -> AppResult<Vec<Option<String>>> {
    run_list(conn, ws, defs, start, true)
}

/// [이대로 시작]·[적용] — 한 트랜잭션. 한 줄이라도 관문에 걸리면 아무것도 쓰지 않는다.
pub fn apply(conn: &mut Connection, ws: &str, defs: &[ProposedRole], start: bool) -> AppResult<()> {
    run_list(conn, ws, defs, start, false).map(|_| ())
}

/// 보낸 목록 대비 상태.
fn status_of(d: &ProposedRole, before: &[ProposedRole]) -> &'static str {
    let prev = match (&d.builtin, &d.id) {
        (Some(b), _) => before.iter().find(|p| p.builtin.as_ref() == Some(b)),
        (None, Some(id)) => before.iter().find(|p| p.builtin.is_none() && p.id.as_ref() == Some(id)),
        (None, None) => None,
    };
    match prev {
        None => "new",
        Some(p) if *p == *d => "same",
        Some(_) => "changed",
    }
}

/// 모델 답 → 줄 목록. `{"roles":[...]}` 또는 줄 배열. 읽을 수 없는 줄은 건너뛴다(diag), 남의 id 는 새 줄로.
pub(crate) fn parse_rows(raw: &Value, before: &[ProposedRole]) -> Vec<ProposedRole> {
    let items = raw.get("roles").and_then(Value::as_array).or_else(|| raw.as_array()).cloned().unwrap_or_default();
    let mut out = vec![];
    for item in items.into_iter().take(MAX_ROWS) {
        // 남긴 줄(지금 목록의 id)은 그 줄 위에 모델이 보낸 칸만 덮는다 — 빠뜨린 칸(등급 조이기·AI 프로필·지침)이 기본값으로 지워지지 않게.
        let prev = item.get("id").and_then(Value::as_str).and_then(|id| before.iter().find(|p| p.builtin.is_none() && p.id.as_deref() == Some(id)));
        let item = match (prev.and_then(|p| serde_json::to_value(p).ok()), item) {
            (Some(Value::Object(mut base)), Value::Object(over)) => {
                base.extend(over);
                Value::Object(base)
            }
            (_, item) => item,
        };
        match serde_json::from_value::<ProposedRole>(item) {
            Ok(d) => {
                let mut d = normalize(d);
                if d.id.as_ref().is_some_and(|id| !before.iter().any(|p| p.id.as_ref() == Some(id))) {
                    d.id = None;
                }
                out.push(d);
            }
            Err(e) => crate::diag::warn("automation", "proposal_row_unreadable", format!("{e}")),
        }
    }
    out
}

/// 드라이런 결과를 줄마다 붙인다.
pub fn rows_with_status(conn: &mut Connection, ws: &str, defs: Vec<ProposedRole>, before: &[ProposedRole], start: bool) -> AppResult<Vec<ProposalRow>> {
    let reasons = dry_run(conn, ws, &defs, start)?;
    Ok(defs
        .into_iter()
        .zip(reasons)
        .map(|(d, reason)| {
            let status = status_of(&d, before);
            ProposalRow { ok: reason.is_none(), reason, status, def: d }
        })
        .collect())
}

const SYSTEM_PROMPT: &str = r#"You design the automation roles of a note app's "second brain" for one notebook. The user tells you what they want; you return the FULL new list of roles as JSON — nothing else.
Return {"roles":[ ... ]}. Each item is ONE of:
- a built-in row: {"builtin":"tidy"} (tidy: AI sorts inbox notes into role folders and fills tags/dates) or {"builtin":"report"} (a periodic report note). Listed = on, left out = off.
- a user role: {"id"?, "kind", "name", "instruction", "condition", "trigger_kind", "trigger", "scope", "result", "config"}.
  Keep "id" on roles you keep or edit from the current list; omit "id" for new roles. Never invent ids.
Kinds (only these):
- "move": when a note meets "condition" (plain words), move it. Inbox notes: trigger_kind "arrive", trigger {}, scope {"roles":["source"]}. Notes already in material/record/rules folders: scope of those folders with trigger_kind "manual" or "repeat". result {"where":"note_itself","move_to":{"folders":[<one folder id of role material/record/rules>]}} or {"move_to":{"roles":["record"]}}.
- "meta": fill note fields. config {"fields":[subset of "tags","status","date","region"]}. scope {"roles":["source"]} with trigger_kind "arrive", or scope of material/record folders ({"roles":["material"]} or {"folders":[ids]}) with trigger_kind "manual" or "repeat" (trigger {"rrule":"FREQ=DAILY","time":"HH:MM","start":"YYYY-MM-DD"}). "instruction" says how to fill.
- "answer": run one AI preset on a schedule and leave the answer as a note. config {"preset_id":<id from presets>}, instruction "" and condition "", trigger_kind "repeat" (trigger as above) or "manual", result {"where":"new_note"}.
"name" is a short label in the user's language. Use only folder ids and preset ids given below. If something cannot be expressed with these kinds, keep the closest row anyway — the app will mark what it cannot do. Keep rows the user did not ask to change exactly as they are."#;

/// 모델에 주는 맥락 — 폴더(id·이름·역할)·프리셋(id·이름)·지금 목록·요청. 클라우드면 이름·요청을 가린다(정돈과 같은 `redact`).
fn user_text(conn: &Connection, ws: &str, current: &[ProposedRole], request: &str, local: bool) -> AppResult<String> {
    let hide = |s: &str| if local { s.to_string() } else { redact::redact(s).0 };
    let folders: Vec<Value> = {
        let mut stmt = conn.prepare(concat!("SELECT id, name, COALESCE(auto_role,'') FROM folders WHERE workspace_id=?1 AND ai_excluded=0 AND ", crate::repo::folders::not_excluded_by_parent!("", "ai_excluded"), " ORDER BY position, created_at")).map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
            .map_err(dberr)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(dberr)?;
        rows.into_iter().map(|(id, name, role)| json!({ "id": id, "name": hide(&name), "role": role })).collect()
    };
    let settings = crate::repo::settings::get_all(conn)?;
    let presets: Vec<Value> = settings
        .get(crate::automation::answer::PRESETS_KEY)
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter(|p| crate::automation::answer::preset_usable(settings.get(crate::automation::answer::PRESETS_KEY), p.get("id").and_then(Value::as_str).unwrap_or_default()))
                .map(|p| json!({ "id": p.get("id"), "name": hide(p.get("name").and_then(Value::as_str).unwrap_or_default()) }))
                .collect()
        })
        .unwrap_or_default();
    // `missing_folders` = 가져오기 빈칸 표(앱 전용) — 모델에 보이지 않는다(늦춘 관문을 모델이 쓰지 않게).
    let kinds: Vec<Value> = USER_KINDS
        .iter()
        .filter_map(|k| registry::kind(k))
        .map(|k| json!({ "id": k.id, "triggers": k.triggers, "scope_fields": k.scope_fields.iter().filter(|f| **f != "missing_folders").collect::<Vec<_>>(), "config_fields": k.config_fields }))
        .collect();
    Ok(json!({
        "today": crate::util::today_local_iso(),
        "kinds": kinds,
        "folders": folders,
        "presets": presets,
        "current_roles": current,
        "request": hide(request),
    })
    .to_string())
}

/// 제안 한 번 — 자격·하루 상한 읽기(짧은 잠금) → 모델(잠금 없음) → 사용량 기록 + 드라이런. 실패(꺼진 AI·정책·상한·모델 오류)는 에러로 — 화면은 입력칸 아래에 보이고 목록은 그대로.
pub async fn propose<T: TextTransport>(db: &Mutex<Connection>, ws: &str, current: Vec<ProposedRole>, request: &str, start: bool, transport: &T) -> AppResult<Vec<ProposalRow>> {
    let request = request.trim();
    if request.is_empty() || request.chars().count() > MAX_REQUEST {
        return Err(AppError::Validation(format!("request must be 1..={MAX_REQUEST} characters")));
    }
    let current: Vec<ProposedRole> = current.into_iter().map(normalize).collect();
    let (creds, text) = {
        let conn = db.lock();
        // 제안 1회 = 자동화 호출 1회(같은 장부·같은 하루 상한, GRILL Q5) — 관문이 자격·프라이버시·사다리·한도를 한 번에.
        let creds = super::admit_tidy(&conn, ws, "brain:propose_roles")?;
        let text = user_text(&conn, ws, &current, request, run::is_local(&creds))?;
        (creds, text)
    };
    let provider_name = run::provider_label(&creds.provider);
    let raw = ai::gateway::Gateway::settled(db, ws, &provider_name, "brain:propose_roles", transport.send_text(creds.provider, creds.endpoint, creds.api_key, creds.model, SYSTEM_PROMPT.to_string(), text)).await?; // 실패한 호출도 센다(Q5)
    let mut conn = db.lock();
    let parsed = ai::parse_json_object_lenient(&raw)?;
    let rows = parse_rows(&parsed, &current);
    if rows.is_empty() && !parsed.get("roles").is_some_and(Value::is_array) {
        return Err(AppError::Io("the AI answer had no role list".into()));
    }
    rows_with_status(&mut conn, ws, rows, &current, start)
}

// ── 프롬프트 변환(6차 Y 계약 · GRILL H5 ①) ─────────────────────────────────────────────────────────────
// `automation_group_draft { group_id, prompt }` — 액션 하나(그룹)를 자연어로 고친 모양을 AI 1회로 받아 **저장하지 않고** 돌려준다. 같은 장부·같은 하루 상한·
// 같은 AI 프로필(정돈 줄)·같은 관문 드라이런(`def::check`, `groups::validate_trigger`)을 지난다 — 화면이 미리 보이고 [적용] = 기존 저장 커맨드들.
// 관문에 걸린 줄은 빠지지 않고 `notes` 에 이유가 붙는다(`gate: steps[i] …`·`trigger: …`, 그 뒤에 모델이 쓴 메모).

/// 변환된 단계 한 줄 — `id` = 고치는 기존 단계(이 그룹의 것만), None = 새 줄. 응답에 없는 기존 id = 지울 단계.
/// 계약 칸(id·kind·scope·result·instruction·input_source) + 저장에 필요한 name·condition·config(덧붙임).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DraftStep {
    pub id: Option<String>,
    pub kind: String,
    pub name: String,
    pub instruction: String,
    pub condition: String,
    pub scope: Value,
    pub result: Value,
    pub config: Value,
    pub input_source: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GroupDraft {
    pub trigger_kind: String,
    pub trigger: Value,
    pub steps: Vec<DraftStep>,
    pub notify: Option<String>,
    pub notes: Vec<String>,
}

const DRAFT_PROMPT: &str = r#"You rewrite ONE automation ("action") of a note app's second brain from the user's plain words. Return ONE JSON object — nothing else:
{"trigger_kind": "...", "trigger": {...}, "steps": [ {"id"?, "kind", "name", "instruction", "condition", "scope", "result", "config", "input_source"} ], "notify": "...", "notes": ["..."]}
Triggers (trigger_kind → trigger):
- "arrive": {"event": "new"|"edit"|"tag"|"status"|"moved", "folder"?: <folder id to watch>, "settle_min"?: 0..1440, "count"?: 2..500}
- "repeat": {"rrule": "FREQ=DAILY" | "FREQ=WEEKLY;BYDAY=MO,TU,...", "start": "YYYY-MM-DD", "time"?: "HH:MM", "times"?: ["HH:MM", ...], "interval_hours"?: 1..23}
- "after": {"after_group_id": <id of another action>, "on"?: "done"|"ok"|"fail"} · "manual": {}
Steps run top to bottom. Kinds:
- "meta": fill fields. config {"fields": [subset of "tags","status","date","region"]}; "instruction" says how.
- "move": move matching notes. result {"where":"note_itself","move_to":{"folders":[<one folder id>]}} (a material/record/rules folder).
- "answer": run one AI preset; config {"preset_id": <id>}, instruction and condition "", result {"where":"new_note"}; only as the first step.
scope = where a step reads: {"roles":["material"]} or {"folders":[<ids>]} (never the wiki), plus optional "tags": [names] and "conds": [ ... ] (all must hold):
  dates {"field": "created"|"edited"|"opened"|"event", "op": "before"|"within"|"after", "n": 1..3650, "unit"?: "day"|"week"|"month", "from"?: "today"|"event"|"created"}
  {"field":"tag","op":"has"|"not","value":name} · {"field":"type","op":"is"|"not","value":"clip"|"voice"|"image"} · {"field":"link_in","op":"none"} or {"field":"link_in","op":"atleast","n":N}
  {"field":"status","op":"is"|"not","value":key} · {"field":"favorite","op":"is"|"not"} · {"field":"title","op":"has"|"not","value":text} · {"field":"length","op":"lt"|"gt","n":lines}
input_source: "folder" (read the scope) or "prev" (only the notes the step above changed — never on the first step).
notify: "chat"|"report"|"silent"|"fail"|"approve". "condition" = plain words the AI judges per note.
Keep "id" on steps you keep or edit (ids from the current action only); omit it for new steps; leave out steps to delete. Never invent ids.
Use only the folder ids, preset ids and action ids given. "notes": short remarks in the user's language about anything you could not express. Keep what the user did not ask to change."#;

fn draft_text(conn: &Connection, ws: &str, cur: &crate::repo::automation::groups::GroupDetail, prompt: &str, local: bool) -> AppResult<String> {
    let hide = |s: &str| if local { s.to_string() } else { redact::redact(s).0 };
    let base: Value = serde_json::from_str(&user_text(conn, ws, &[], "", local)?).unwrap_or_else(|_| json!({}));
    let steps: Vec<Value> = cur
        .step_rows
        .iter()
        .map(|s| json!({ "id": s.id, "kind": s.kind, "name": hide(&s.name), "instruction": hide(&s.instruction), "condition": hide(&s.condition), "scope": s.scope, "result": s.result, "config": s.config, "input_source": s.input_source }))
        .collect();
    let actions: Vec<Value> = crate::repo::automation::groups::list(conn, ws)?.into_iter().filter(|g| g.id != cur.group.id).map(|g| json!({ "id": g.id, "name": hide(&g.name) })).collect();
    Ok(json!({
        "today": base["today"], "folders": base["folders"], "presets": base["presets"], "other_actions": actions,
        "current": { "name": hide(&cur.group.name), "trigger_kind": cur.group.trigger_kind, "trigger": cur.group.trigger, "notify": cur.step_rows.first().and_then(|s| s.notify.clone()), "steps": steps },
        "request": hide(prompt),
    })
    .to_string())
}

/// 모델 답 → 계약 모양. 기존 id 는 이 그룹 것이고 유형이 같을 때만 남긴다(다르면 새 줄 — 유형은 바꿀 수 없다, `def::gate`). 남긴 줄은 모델이 빠뜨린 칸을 지금 값으로.
fn normalize_draft(raw: &Value, cur: &crate::repo::automation::groups::GroupDetail) -> GroupDraft {
    let txt = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(|s| clip(s.trim()));
    let obj = |v: Option<&Value>| v.filter(|x| x.is_object()).cloned();
    let trigger_kind = txt(raw, "trigger_kind").filter(|k| crate::repo::automation::groups::TRIGGERS.contains(&k.as_str())).unwrap_or_else(|| cur.group.trigger_kind.clone());
    let trigger = obj(raw.get("trigger")).unwrap_or_else(|| if trigger_kind == cur.group.trigger_kind { cur.group.trigger.clone() } else { json!({}) });
    let notify = match txt(raw, "notify") {
        Some(n) if registry::NOTIFY.contains(&n.as_str()) => Some(n),
        _ => cur.step_rows.first().and_then(|s| s.notify.clone()),
    };
    let mut steps = vec![];
    for item in raw.get("steps").and_then(Value::as_array).into_iter().flatten().take(MAX_ROWS) {
        let kind = txt(item, "kind").unwrap_or_default();
        let prev = item.get("id").and_then(Value::as_str).and_then(|id| cur.step_rows.iter().find(|s| s.id == id && s.builtin_key.is_none() && s.kind == kind));
        let pick = |k: &str, cur_v: Option<&str>| txt(item, k).or_else(|| cur_v.map(str::to_string)).unwrap_or_default();
        let pick_obj = |k: &str, cur_v: Option<&Value>| obj(item.get(k)).or_else(|| cur_v.cloned()).unwrap_or_else(|| json!({}));
        let input_source = txt(item, "input_source").filter(|s| matches!(s.as_str(), "prev" | "folder")).or_else(|| prev.map(|p| p.input_source.clone())).unwrap_or_else(|| "folder".into());
        let (mut scope, mut result) = (pick_obj("scope", prev.map(|p| &p.scope)), pick_obj("result", prev.map(|p| &p.result)));
        for v in [&mut scope, &mut result] {
            v.as_object_mut().map(|o| o.remove("missing_folders")); // 가져오기 빈칸 표는 앱 전용(`group_io`)
        }
        steps.push(DraftStep {
            id: prev.map(|p| p.id.clone()),
            name: pick("name", prev.map(|p| p.name.as_str())),
            instruction: pick("instruction", prev.map(|p| p.instruction.as_str())),
            condition: pick("condition", prev.map(|p| p.condition.as_str())),
            scope,
            result,
            config: pick_obj("config", prev.map(|p| &p.config)),
            input_source,
            kind,
        });
    }
    let notes = raw.get("notes").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(|s| s.trim().chars().take(300).collect::<String>()).filter(|s| !s.is_empty()).take(10).collect();
    GroupDraft { trigger_kind, trigger, steps, notify, notes }
}

/// 관문 드라이런(쓰기 없음) — 트리거(`groups::validate_trigger`)·단계마다 `def::check`(그룹 안 단계와 같은 트리거 덮기 — `def::save_in`). 이유는 notes 앞에.
fn check_draft(conn: &Connection, ws: &str, gid: &str, d: &mut GroupDraft) -> AppResult<()> {
    let mut why = vec![];
    if let Err(m) = crate::repo::automation::groups::validate_trigger(conn, ws, Some(gid), &d.trigger_kind, &d.trigger) {
        why.push(format!("trigger: {m}"));
    }
    for (i, st) in d.steps.iter().enumerate() {
        if !USER_KINDS.contains(&st.kind.as_str()) {
            why.push(format!("gate: steps[{i}] kind '{}' is not one of {USER_KINDS:?}", st.kind));
            continue;
        }
        if i == 0 && st.input_source == "prev" {
            why.push(format!("gate: steps[{i}] prev_on_first_step"));
        }
        let rides = roles::rides_tidy(conn, ws, &st.scope)?;
        let inp = def::SaveInput {
            workspace_id: ws.to_string(),
            id: st.id.clone(),
            kind: st.kind.clone(),
            name: st.name.clone(),
            instruction: st.instruction.clone(),
            condition: st.condition.clone(),
            trigger_kind: if rides { "arrive" } else { "manual" }.into(),
            trigger: json!({}),
            scope: st.scope.clone(),
            result: st.result.clone(),
            config: st.config.clone(),
            grade_overrides: json!({}),
            rank: 0,
            model: None,
        };
        if let Err(e) = def::check(conn, &inp) {
            why.push(format!("gate: steps[{i}] {e}"));
        }
    }
    why.append(&mut d.notes);
    d.notes = why;
    Ok(())
}

/// 프롬프트 변환 한 번 — 저장 0, 모델 호출 1(자동화 사용량 1). 7차: 기본 세트에서 온 액션도 같은 길(잠긴 줄 없음).
pub async fn draft<T: TextTransport>(db: &Mutex<Connection>, gid: &str, prompt: &str, transport: &T) -> AppResult<GroupDraft> {
    let prompt = prompt.trim();
    if prompt.is_empty() || prompt.chars().count() > MAX_REQUEST {
        return Err(AppError::Validation(format!("automation_group_draft: prompt must be 1..={MAX_REQUEST} characters")));
    }
    let (creds, text, cur, ws) = {
        let conn = db.lock();
        let cur = crate::repo::automation::groups::detail(&conn, gid)?;
        let ws = crate::repo::automation::groups::group_ws(&conn, gid)?;
        let creds = super::admit_tidy(&conn, &ws, "brain:draft_steps")?;
        let text = draft_text(&conn, &ws, &cur, prompt, run::is_local(&creds))?;
        (creds, text, cur, ws)
    };
    let provider_name = run::provider_label(&creds.provider);
    let raw = ai::gateway::Gateway::settled(db, &ws, &provider_name, "brain:draft_steps", transport.send_text(creds.provider, creds.endpoint, creds.api_key, creds.model, DRAFT_PROMPT.to_string(), text)).await?; // 실패한 호출도 센다(Q5)
    let conn = db.lock();
    let parsed = ai::parse_json_object_lenient(&raw)?;
    if !parsed.get("steps").is_some_and(Value::is_array) {
        return Err(AppError::Io("the AI answer had no step list".into()));
    }
    let mut d = normalize_draft(&parsed, &cur);
    check_draft(&conn, &ws, gid, &mut d)?;
    Ok(d)
}

/// 시작 모드 목록의 기본값(기본 세트) — 화면이 이것을 첫 목록으로 그린다. 기본 세트 그룹의 머리 유형(`def::DEFAULT_GROUPS`).
pub fn default_set() -> Vec<ProposedRole> {
    crate::repo::automation::def::DEFAULT_GROUPS.iter().filter_map(|(_, steps)| steps.first()).map(|(kind, ..)| ProposedRole { builtin: Some(kind.to_string()), ..Default::default() }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::automation::runs;
    use crate::repo::workspaces;

    fn fresh() -> (Connection, String) {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let ws = workspaces::create(&mut conn, "제안 노트북").unwrap().id;
        (conn, ws)
    }

    fn move_to_record() -> ProposedRole {
        ProposedRole {
            kind: "move".into(),
            name: "회의록은 기록으로".into(),
            condition: "회의록".into(),
            trigger_kind: "arrive".into(),
            scope: json!({ "roles": ["source"] }),
            result: json!({ "where": "note_itself", "move_to": { "roles": ["record"] } }),
            ..Default::default()
        }
    }

    fn enabled_count(conn: &Connection, ws: &str) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM automations a JOIN automation_state s ON s.automation_id=a.id WHERE a.workspace_id=?1 AND s.enabled=1", [ws], |r| r.get(0)).unwrap()
    }

    #[test]
    fn dry_run_reports_the_same_reason_save_gives() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let mut bad = move_to_record();
        bad.trigger_kind = "manual".into();
        let bad = normalize(bad);
        // 7차: 사람 저장(`def::save`)은 덜 채운 정의도 받는다 — 제안 적용·드라이런은 검사 관문(`def::check`)을 지난다.
        let want = def::check(&conn, &input(&ws, &bad, None, 0)).unwrap_err().to_string();
        let reasons = dry_run(&mut conn, &ws, &[normalize(bad.clone())], false).unwrap();
        assert_eq!(reasons, vec![Some(want.clone())], "드라이런 이유 = 검사 관문 이유");
        assert_eq!(roles::list(&conn, &ws).unwrap().len(), 0, "드라이런은 저장 0");
    }

    #[test]
    fn start_dry_run_sees_folders_enable_would_create_and_writes_nothing() {
        let (mut conn, ws) = fresh();
        let list = vec![ProposedRole { builtin: Some("tidy".into()), ..Default::default() }, move_to_record()];
        assert_eq!(dry_run(&mut conn, &ws, &list, true).unwrap(), vec![None, None]);
        assert!(!brain::is_enabled(&conn, &ws).unwrap());
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM folders WHERE workspace_id=?1 AND auto_role IS NOT NULL", [&ws], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "시작 드라이런은 폴더도 안 남긴다");
    }

    #[test]
    fn apply_is_all_or_nothing() {
        let (mut conn, ws) = fresh();
        let mut bad = move_to_record();
        bad.trigger_kind = "manual".into();
        assert!(apply(&mut conn, &ws, &[move_to_record(), bad], true).is_err());
        assert!(!brain::is_enabled(&conn, &ws).unwrap());
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM automations WHERE workspace_id=?1", [&ws], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn start_applies_the_chosen_rows_on_and_leaves_removed_builtins_off() {
        let (mut conn, ws) = fresh();
        apply(&mut conn, &ws, &[ProposedRole { builtin: Some("report".into()), ..Default::default() }, move_to_record()], true).unwrap();
        assert!(brain::is_enabled(&conn, &ws).unwrap());
        assert!(!runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().enabled, "× 로 뺀 정돈은 꺼짐");
        assert!(runs::state_of(&conn, &ws, "report").unwrap().unwrap().enabled);
        let roles = roles::list(&conn, &ws).unwrap();
        assert_eq!((roles.len(), roles[0].enabled), (1, true), "새 역할은 켜진 채");
    }

    #[test]
    fn start_empty_sets_the_flag_only() {
        let (mut conn, ws) = fresh();
        apply(&mut conn, &ws, &[], true).unwrap();
        assert!(brain::is_enabled(&conn, &ws).unwrap());
        assert_eq!(enabled_count(&conn, &ws), 0);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM folders WHERE workspace_id=?1 AND auto_role IS NOT NULL", [&ws], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn add_mode_updates_kept_and_never_removes_or_disables_the_rest() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        apply(&mut conn, &ws, &[ProposedRole { builtin: Some("tidy".into()), ..Default::default() }, move_to_record(), { let mut m = move_to_record(); m.name = "둘째".into(); m.condition = "영수증".into(); m }], false).unwrap();
        let rows = roles::list(&conn, &ws).unwrap();
        assert_eq!(rows.len(), 2);
        roles::set_enabled(&conn, &rows[0].id, false).unwrap();
        let mut kept = move_to_record();
        kept.id = Some(rows[0].id.clone());
        kept.name = "고친 이름".into();
        apply(&mut conn, &ws, &[kept], false).unwrap();
        let after = roles::list(&conn, &ws).unwrap();
        assert_eq!((after.len(), after[0].name.as_str(), after[0].enabled), (2, "고친 이름", false), "빠진 역할은 남는다 — 추가는 더하기만");
        assert!(runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().enabled, "목록에서 빠진 내장 줄도 그대로 켜짐");
        apply(&mut conn, &ws, &[], false).unwrap();
        assert_eq!(roles::list(&conn, &ws).unwrap().len(), 2, "빈 목록 적용도 아무것도 지우지 않는다");
        // 순위 — 추가 모드는 새 줄·고친 줄만 오므로 목록 자리로 매기지 않는다: 고친 줄은 제 순위, 새 줄은 맨 뒤.
        let ranks = |c: &Connection| roles::list(c, &ws).unwrap().into_iter().map(|r| (r.id, r.rank)).collect::<std::collections::HashMap<_, _>>();
        let before = ranks(&conn);
        let second = roles::list(&conn, &ws).unwrap()[1].clone();
        let mut edited = move_to_record();
        edited.id = Some(second.id.clone());
        edited.name = "둘째 고침".into();
        let mut fresh_row = move_to_record();
        fresh_row.name = "새 줄".into();
        apply(&mut conn, &ws, &[edited, fresh_row], false).unwrap(); // 고친 줄이 목록 첫 자리여도
        let after = ranks(&conn);
        assert_eq!(after[&second.id], before[&second.id], "고친 줄은 제 순위");
        let max_before = *before.values().max().unwrap();
        assert!(after.iter().any(|(id, r)| !before.contains_key(id) && *r > max_before), "새 줄은 맨 뒤: {after:?}");
    }

    #[test]
    fn first_add_after_starting_empty_prepares_folders_like_start() {
        let (mut conn, ws) = fresh();
        apply(&mut conn, &ws, &[], true).unwrap();
        apply(&mut conn, &ws, &[move_to_record()], false).unwrap();
        assert_eq!(roles::list(&conn, &ws).unwrap().len(), 1);
    }

    #[test]
    fn other_kinds_are_refused_and_kept_rows_keep_omitted_fields() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let tidy_like = ProposedRole { kind: "report".into(), name: "보고".into(), trigger_kind: "manual".into(), ..Default::default() };
        assert!(dry_run(&mut conn, &ws, &[tidy_like], false).unwrap()[0].as_deref().unwrap().contains("cannot be added here"));
        let mut kept = move_to_record();
        kept.id = Some("r1".into());
        kept.grade_overrides = json!({ "move_source_to_role": "review" });
        let raw = json!({ "roles": [{ "id": "r1", "name": "새 이름" }] });
        let rows = parse_rows(&raw, &[kept.clone()]);
        assert_eq!((rows[0].name.as_str(), &rows[0].grade_overrides, rows[0].kind.as_str()), ("새 이름", &kept.grade_overrides, "move"));
    }

    struct Fake(String);
    impl TextTransport for Fake {
        async fn send_text(&self, _: ai::Provider, _: String, _: Option<String>, _: Option<String>, _: String, _: String) -> AppResult<String> {
            Ok(self.0.clone())
        }
    }

    #[test]
    fn propose_parses_marks_status_and_counts_one_call() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        // 로컬 Ollama — 정돈이 도는 노트북과 같은 관문(`creds_for`·`privacy_gate_ok`).
        let entries = [("ai_provider", json!("ollama")), ("ai_endpoint", json!("http://localhost:11434"))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        crate::repo::settings::set(&mut conn, &entries).unwrap();
        let db = Mutex::new(conn);
        let before = default_set();
        let answer = r#"```json
{"roles":[{"builtin":"report"},{"kind":"move","name":"회의록","condition":"회의록","trigger_kind":"arrive","scope":{"roles":["source"]},"result":{"where":"note_itself","move_to":{"roles":["record"]}}},{"kind":"move","name":"틀림","trigger_kind":"manual","scope":{"roles":["source"]},"result":{"move_to":{"roles":["record"]}}},{"id":"not-mine","kind":"meta"}]}
```"#;
        let rows = tauri::async_runtime::block_on(propose(&db, &ws, before, "회의록은 기록으로 보내 줘", false, &Fake(answer.into())));
        let rows = match rows {
            Ok(r) => r,
            Err(e) => panic!("propose failed: {e}"),
        };
        assert_eq!(rows.len(), 4);
        assert_eq!((rows[0].status, rows[0].ok), ("same", true));
        assert_eq!((rows[1].status, rows[1].ok), ("new", true));
        assert!(!rows[2].ok && rows[2].reason.as_deref().unwrap().contains("trigger_kind"));
        assert_eq!(rows[3].def.id, None, "남의 id 는 새 줄로");
        let conn = db.lock();
        assert_eq!(runs::calls_today(&conn, &crate::util::today_local_iso()).unwrap(), 1, "제안 1회 = 호출 1회");
        assert_eq!(roles::list(&conn, &ws).unwrap().len(), 0, "제안은 저장 0");
    }

    #[test]
    fn draft_normalizes_the_answer_dry_runs_it_and_writes_nothing() {
        use crate::repo::automation::{def as d, groups};
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let entries = [("ai_provider", json!("ollama")), ("ai_endpoint", json!("http://localhost:11434"))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        crate::repo::settings::set(&mut conn, &entries).unwrap();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let gid = groups::save_group(&conn, &groups::GroupInput { workspace_id: ws.clone(), group_id: None, name: "정리".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: true, rules: None }, "t").unwrap();
        let inp = d::SaveInput { workspace_id: ws.clone(), kind: "meta".into(), name: "태그".into(), instruction: "태그".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "folders": [material] }), result: json!({}), config: json!({ "fields": ["tags"] }), grade_overrides: json!({}), ..Default::default() };
        let keep = d::save_in(&conn, &inp, &d::Placement { group_id: Some(gid.clone()), ..Default::default() }, "t").unwrap();
        let before: String = conn.query_row("SELECT scope_json FROM automations WHERE id=?1", [&keep], |r| r.get(0)).unwrap();
        let db = Mutex::new(conn);
        let answer = json!({
            "trigger_kind": "repeat", "trigger": { "rrule": "FREQ=DAILY", "start": "2026-11-12", "time": "09:00" },
            "steps": [
                { "id": keep, "kind": "meta", "scope": { "folders": [material], "conds": [{ "field": "edited", "op": "before", "n": 30 }] } },
                { "kind": "move", "name": "기록으로", "scope": { "folders": [material] }, "result": { "where": "note_itself", "move_to": { "folders": [record] } }, "input_source": "prev" },
                { "id": "someone-else", "kind": "meta", "name": "틀림", "scope": { "folders": [material] }, "config": { "fields": ["title"] } }
            ],
            "notify": "fail", "notes": ["주말은 뺐어요"]
        })
        .to_string();
        let out = tauri::async_runtime::block_on(draft(&db, &gid, "매일 아침 9시에, 한 달 넘게 안 고친 노트에 태그 달고 기록으로", &Fake(answer))).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((out.trigger_kind.as_str(), out.notify.as_deref()), ("repeat", Some("fail")));
        assert_eq!(out.steps.len(), 3);
        assert_eq!((out.steps[0].id.as_deref(), out.steps[0].name.as_str(), out.steps[0].config.clone()), (Some(keep.as_str()), "태그", json!({ "fields": ["tags"] })), "남긴 줄은 빠진 칸을 지금 값으로");
        assert_eq!((out.steps[1].id.clone(), out.steps[1].input_source.as_str()), (None, "prev"));
        assert_eq!(out.steps[2].id, None, "남의 id 는 새 줄로");
        assert!(out.notes.iter().any(|n| n.starts_with("gate: steps[2]") && n.contains("config.fields")), "{:?}", out.notes);
        assert!(!out.notes.iter().any(|n| n.starts_with("gate: steps[0]") || n.starts_with("gate: steps[1]") || n.starts_with("trigger:")), "{:?}", out.notes);
        assert_eq!(out.notes.last().map(String::as_str), Some("주말은 뺐어요"));
        let conn = db.lock();
        let after: String = conn.query_row("SELECT scope_json FROM automations WHERE id=?1", [&keep], |r| r.get(0)).unwrap();
        assert_eq!(before, after, "저장 0");
        assert_eq!(groups::detail(&conn, &gid).unwrap().step_rows.len(), 1);
        assert_eq!(runs::calls_today(&conn, &crate::util::today_local_iso()).unwrap(), 1, "AI 1회 = 사용량 1");
        drop(conn);
        // 단계 목록이 없는 답 = 오류(화면은 입력칸 아래에) · 모양이 틀린 트리거는 notes 로.
        assert!(tauri::async_runtime::block_on(draft(&db, &gid, "x", &Fake("{\"oops\":1}".into()))).is_err());
        let bad = json!({ "trigger_kind": "arrive", "trigger": { "event": "nope" }, "steps": [] }).to_string();
        let out = tauri::async_runtime::block_on(draft(&db, &gid, "x", &Fake(bad))).unwrap();
        assert!(out.notes.iter().any(|n| n.starts_with("trigger:")), "{:?}", out.notes);
        let tidy = groups::kind_group(&db.lock(), &ws, "tidy").unwrap().unwrap();
        // 7차: 기본 액션도 같은 길(잠금 없음) — 답에 단계 목록이 없어 실패할 뿐 `builtin_group:` 거절은 없다.
        let e = tauri::async_runtime::block_on(draft(&db, &tidy, "x", &Fake("{}".into()))).unwrap_err().to_string();
        assert!(!e.contains("builtin_group:") && e.contains("step list"), "{e}");
    }

    #[test]
    fn propose_works_on_a_never_started_notebook_in_start_mode() {
        let (mut conn, ws) = fresh();
        let entries = [("ai_provider", json!("ollama")), ("ai_endpoint", json!("http://localhost:11434"))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        crate::repo::settings::set(&mut conn, &entries).unwrap();
        let db = Mutex::new(conn);
        let answer = r#"{"roles":[{"builtin":"tidy"},{"kind":"move","name":"회의록","condition":"회의록","trigger_kind":"arrive","scope":{"roles":["source"]},"result":{"where":"note_itself","move_to":{"roles":["record"]}}}]}"#;
        let rows = tauri::async_runtime::block_on(propose(&db, &ws, default_set(), "회의록은 기록으로", true, &Fake(answer.into()))).unwrap_or_else(|e| panic!("{e}"));
        assert!(rows.iter().all(|r| r.ok), "{rows:?}");
        assert!(!brain::is_enabled(&db.lock(), &ws).unwrap(), "제안은 켜지 않는다");
    }
}
