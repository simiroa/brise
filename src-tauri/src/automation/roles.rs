// automation/roles.rs — 사용자 역할(`move`·`meta`)의 러너(PLAN-2026-11-10-brain-roles W4, GRILL Q7·Q8·Q9·Q10·Q12).
//
// ① **정돈에 실리는 역할**(범위 = 정돈 원천 폴더): 정돈 분류 호출 **한 번**에 후보로 합친다(역할마다 AI 호출 없음 — 로컬 모델 45초 단일 호출 전제).
//    시스템 프롬프트 끝에 [역할] 목록(순위순, `prompt_block`), 노트 입력에 그 노트에 해당하는 역할 키(`note.roles`, `eligible` — 범위 태그·원장으로 거름).
//    모델은 위에서부터 처음 맞는 역할 하나를 `role` 로 고른다 — "내 것 아님"은 다음 역할로, 아무것도 아니면 기본 정돈이 평소대로 한다
//    (기본 정돈은 언제나 마지막 받침, 순위는 사용자 역할끼리만). 적용은 run.rs ④ — 옮기기 역할은 자기 목적지·등급·행위자로 이동을 대신하고,
//    메타 역할은 정돈이 고른 폴더에서 자기 칸(`config.fields`)을 정돈 메타 위에 겹쳐 쓴다(권한표상 메타는 자료·기록 폴더에서만 붙는다).
//    옮기기 역할의 범위가 원천이면 여기로 온다(6차 H3 부터 원천 밖 범위의 옮기기는 ② 처럼 따로 돈다 — `apply_move`).
// ② **따로 도는 역할**(범위 = 자료·기록(·규칙) 폴더, `meta`·`move`): `run_batch` — 같은 입력 빌더(`classify_input::build`)로 노트 30개당 호출 한 번.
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
    /// 'prev'(앞 단계 결과 묶음만) | 'folder'(자기 범위 폴더). 정돈에 실려 가는 역할은 정돈 후보를 그대로 받아 무시된다.
    pub input_source: String,
    /// 단계 조건(`scope.conds`, Y 계약) — 앱이 거른다(`cond`). 빈 목록 = 조건 없음.
    pub conds: Vec<super::cond::Cond>,
    /// 그 그룹의 에이전트 규칙(통과 사본 값, Y 계약). 그룹 밖 행은 기본값.
    pub rules: crate::repo::automation::groups::Rules,
    /// 이 역할이 머리인(통과 사본 기준) 그룹 — 있으면 `trigger`·`trigger_kind` 는 그 그룹의 트리거다(X2: 도착의 정착·변화·개수는 그룹 값이 실행까지).
    pub head_of: Option<String>,
    /// 실행 정의 해시(통과 사본의 이 단계 칸, `passed::hash`) — 원장 `def_hash`(7차 Z4 `reprocess_on_change`). 통과 사본 밖이면 ''(= 모름, 다시 보지 않는다).
    pub def_hash: String,
    /// NL 액션용 범위 노트 id 목록(`scope.notes`).
    pub scope_notes: Vec<String>,
    /// NL 액션용 범위 모드(`config.scope_mode`: "new" | "changed" | "all").
    pub scope_mode: Option<String>,
    /// NL 액션용 원래 한 줄(`config.line`).
    pub line: String,
}

pub(crate) fn obj(raw: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(raw).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

pub(crate) fn strs(v: Option<&Value>) -> Vec<String> {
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

/// 이 범위면 정돈 분류 호출에 실려 도는가(범위 폴더가 전부 정돈 원천) — `list`·`load` 와 같은 판정(그룹 계산이 쓴다).
pub fn rides_tidy(conn: &Connection, ws: &str, scope: &Value) -> AppResult<bool> {
    Ok(rides(&folder_roles(conn, &resolve_folders(conn, ws, Some(scope))?)?))
}

/// 노트북 브레인이 켜져 있나 = 노트북 플래그 `brain_on`(Q11 — 정돈 행과 분리). 사용자 역할·답변 역할은 자기 켜짐과 별개로 이게 꺼져 있으면 멈춘다.
pub fn notebook_on(conn: &Connection, ws: &str) -> AppResult<bool> {
    crate::repo::automation::brain::is_enabled(conn, ws)
}

/// 사용자 역할 행의 정의 칸(실행에 쓰는 것) — 지금 행이든 통과 사본이든 같은 모양으로 `to_role` 에 들어간다.
struct RoleDef {
    id: String,
    kind: String,
    name: String,
    condition: String,
    instruction: String,
    trigger_kind: String,
    trigger: String,
    scope: String,
    result: String,
    config: String,
    model: Option<String>,
    input_source: String,
    trial_left: i64,
    group_id: Option<String>,
    head_of: Option<String>,
    def_hash: String,
}

impl RoleDef {
    /// 통과 사본의 단계 칸으로 덮는다(`passed::row_defs`). 시험 운행 횟수·그룹은 상태라 그대로.
    fn overlay(&mut self, d: &Value) {
        let txt = |k: &str| d.get(k).and_then(Value::as_str).map(str::to_string);
        let js = |k: &str| d.get(k).map(Value::to_string);
        if let Some(k) = txt("kind") {
            self.kind = k;
        }
        self.name = txt("name").unwrap_or_default();
        self.condition = txt("condition").unwrap_or_default();
        self.instruction = txt("instruction").unwrap_or_default();
        self.trigger_kind = txt("trigger_kind").unwrap_or_else(|| "manual".into());
        self.input_source = txt("input_source").unwrap_or_else(|| "folder".into());
        self.model = txt("model");
        for (slot, k) in [(&mut self.trigger, "trigger"), (&mut self.scope, "scope"), (&mut self.result, "result"), (&mut self.config, "config")] {
            *slot = js(k).unwrap_or_else(|| "{}".into());
        }
    }
}

fn load_defs(conn: &Connection, ws: &str, enabled_only: bool) -> AppResult<Vec<RoleDef>> {
    // V122 이전 스키마(옛 스키마 시험·이관 중 길)엔 그룹 칸이 없다 — 그룹 밖 행으로 읽는다(`groups::has_groups` 와 같은 다리).
    let cols = if crate::repo::automation::groups::has_groups(conn)? { "a.input_source, a.group_id" } else { "'folder', NULL" };
    let mut stmt = conn
        .prepare(&format!(
            "SELECT a.id, a.kind, a.name, a.condition, a.instruction, a.trigger_kind, a.trigger_json, a.scope_json, a.result_json, a.config_json, a.trial_left, a.model,
                    {cols}
             FROM automations a JOIN automation_state s ON s.automation_id=a.id
             WHERE a.workspace_id=?1 AND a.builtin_key IS NULL AND a.kind IN ('move','meta','summarize','rewrite') AND (s.enabled=1 OR ?2=0)
             ORDER BY a.rank, a.created_at, a.id"
        ))
        .map_err(dberr)?;
    let rows = stmt
        .query_map(params![ws, enabled_only as i64], |r| {
            Ok(RoleDef {
                id: r.get(0)?,
                kind: r.get(1)?,
                name: r.get(2)?,
                condition: r.get(3)?,
                instruction: r.get(4)?,
                trigger_kind: r.get(5)?,
                trigger: r.get(6)?,
                scope: r.get(7)?,
                result: r.get(8)?,
                config: r.get(9)?,
                trial_left: r.get(10)?,
                model: r.get(11)?,
                input_source: r.get(12)?,
                group_id: r.get(13)?,
                head_of: None,
                def_hash: String::new(),
            })
        })
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(rows)
}

fn to_roles(conn: &Connection, ws: &str, defs: Vec<RoleDef>) -> AppResult<Vec<UserRole>> {
    let mut out = vec![];
    for (i, d) in defs.into_iter().enumerate() {
        let scope = Value::Object(obj(&d.scope));
        let folders = resolve_folders(conn, ws, Some(&scope))?;
        let rides_tidy = matches!(d.kind.as_str(), "move" | "meta") && rides(&folder_roles(conn, &folders)?);
        let res_obj = obj(&d.result);
        let dest_val = if d.kind == "summarize" {
            res_obj.get("into").or_else(|| res_obj.get("move_to"))
        } else {
            res_obj.get("move_to")
        };
        let move_to = match resolve_folders(conn, ws, dest_val)?.into_iter().next() {
            Some(f) => conn.query_row("SELECT name FROM folders WHERE id=?1", [&f], |r| r.get::<_, String>(0)).optional().map_err(dberr)?.map(|n| (f, n)),
            None => None,
        };
        let cfg = obj(&d.config);
        let cfg_str = |k: &str| cfg.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        out.push(UserRole {
            id: d.id,
            key: format!("r{}", i + 1),
            kind: d.kind,
            name: d.name,
            condition: d.condition,
            instruction: d.instruction,
            folders,
            tags: strs(scope.get("tags")),
            move_to,
            fields: strs(cfg.get("fields")),
            trial_left: d.trial_left,
            trigger_kind: d.trigger_kind,
            trigger: obj(&d.trigger),
            model: d.model.filter(|m| !m.trim().is_empty()),
            rides_tidy,
            input_source: d.input_source,
            conds: super::cond::of_scope(&scope),
            rules: Default::default(),
            head_of: d.head_of,
            def_hash: d.def_hash,
            scope_notes: strs(scope.get("notes")),
            scope_mode: cfg_str("scope_mode"),
            line: cfg_str("line").unwrap_or_default(),
        });
    }
    Ok(out)
}

/// 이 노트북의 사용자 역할(옮기기·메타), 순위 순서 — **지금 행 그대로**(커맨드 층 확인용). `enabled_only` 면 켜진 것만. 실행은 `load_effective`.
pub fn load(conn: &Connection, ws: &str, enabled_only: bool) -> AppResult<Vec<UserRole>> {
    to_roles(conn, ws, load_defs(conn, ws, enabled_only)?)
}

/// 실행에 쓰는 사용자 역할(X1, GRILL S5) — 그룹 안 단계는 **그 그룹의 검사 통과 사본**의 정의로(`passed::row_defs`), 통과 사본에 없는 단계(새로 넣고 검사 전)는 빠진다.
/// 그룹 밖 행(옛 스키마로 넣은 행)은 지금 행 그대로. 예약·전체 실행·[지금 실행]·정돈에 실리는 역할이 모두 이 길을 지난다.
pub fn load_effective(conn: &Connection, ws: &str, enabled_only: bool) -> AppResult<Vec<UserRole>> {
    let defs_all = load_defs(conn, ws, enabled_only)?;
    if defs_all.iter().all(|d| d.group_id.is_none()) {
        return to_roles(conn, ws, defs_all); // 그룹 안 행이 없다(옛 스키마 포함) — 덮을 것 없음
    }
    let mut passed = crate::repo::automation::passed::row_snaps(conn, ws)?;
    // 머리 단계 → (그룹, 통과 사본의 그룹 트리거). 도착 트리거의 정착·노트 변화·지켜볼 폴더·개수는 그룹 값이 판정과 실행 **둘 다**에 닿는다(X2 — 예전 mod.rs ponytail:
    // 판정은 행 트리거 10분만 봤다). 행 트리거 칸은 그룹 안에서 쓰이지 않으므로 머리의 것을 그룹 트리거로 덮는다.
    let mut effective = crate::repo::automation::passed::effective(conn, ws)?;
    // 사본 둘이 같은 단계를 머리로 들면(옮기고 한쪽만 다시 검사) 단계 정의가 온 사본의 트리거가 이긴다(레드팀 I1) — 그 그룹을 뒤에 둬 마지막에 덮는다.
    effective.sort_by_key(|g| g.steps.first().and_then(|h| passed.get(h)).is_some_and(|s| s.gid == g.id));
    let heads: std::collections::HashMap<String, (String, String, Value)> =
        effective.into_iter().filter_map(|g| Some((g.steps.first()?.clone(), (g.id, g.trigger_kind, g.trigger)))).collect();
    // 단계 → 규칙 — 정의와 같은 사본의 것(머리만이 아니라 모든 단계, 규칙은 그룹 단위).
    let mut member = std::collections::HashMap::new();
    let mut defs = vec![];
    for mut d in defs_all {
        if d.group_id.is_some() {
            let Some(snap) = passed.remove(&d.id) else { continue };
            d.overlay(&snap.step);
            d.def_hash = crate::repo::automation::passed::hash(&snap.step);
            member.insert(d.id.clone(), snap.rules);
            if let Some((gid, tk, trigger)) = heads.get(&d.id) {
                d.trigger_kind = tk.clone();
                d.trigger = trigger.to_string();
                d.head_of = Some(gid.clone());
            }
        }
        defs.push(d);
    }
    let mut out = to_roles(conn, ws, defs)?;
    for r in &mut out {
        if let Some(rules) = member.remove(&r.id) {
            r.rules = rules;
        }
    }
    Ok(out)
}

/// 분류 호출에 실을 역할 — 켜진 것 중 범위가 정돈 원천인 것, 키를 순위대로 다시 매긴다. 7차 Z5: `classify` 단계를 주면 **그 단계와 같은 그룹**의 것만
/// (실림 = 같은 그룹 — 분류 단계가 여럿이어도 한 역할은 한 분류에만 실린다). None = 노트북의 첫 분류 그룹(옛 길·화면용).
pub fn load_riding(conn: &Connection, ws: &str, classify: Option<&str>) -> AppResult<Vec<UserRole>> {
    // 순서 = 그 그룹 안 step_no(V1a — 그룹이 원천, 이관은 순위 순서 그대로였다).
    let tidy = match classify {
        Some(id) => conn.query_row("SELECT group_id FROM automations WHERE id=?1", [id], |r| r.get::<_, Option<String>>(0)).optional().map_err(dberr)?.flatten(),
        None => crate::repo::automation::groups::kind_group(conn, ws, "tidy").ok().flatten(),
    };
    let mut riding: Vec<UserRole> = load_effective(conn, ws, true)?.into_iter().filter(|r| r.rides_tidy).collect();
    let mut place = std::collections::HashMap::new();
    if let Some(tidy) = &tidy {
        let mut stmt = conn.prepare("SELECT id, step_no FROM automations WHERE group_id=?1").map_err(dberr)?;
        for row in stmt.query_map([tidy], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))).map_err(dberr)? {
            let (id, no) = row.map_err(dberr)?;
            place.insert(id, no);
        }
    }
    if let (Some(_), Some(mine)) = (classify, &tidy) {
        // 다른 그룹(다른 분류 단계)의 역할은 거기 실린다. 분류가 없는 그룹에 놓인 역할(빈 채 시작한 뒤 기본 세트가 깔린 경우 등)은 노트북의 첫 분류 그룹에 실린다.
        let first = crate::repo::automation::groups::kind_group(conn, ws, "tidy")?;
        let orphan = |id: &str| -> AppResult<bool> {
            let g: Option<String> = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [id], |r| r.get(0)).optional().map_err(dberr)?.flatten();
            Ok(first.as_ref() == Some(mine) && !g.as_ref().is_some_and(|g| crate::repo::automation::groups::group_has_kind(conn, g, "tidy").unwrap_or(false)))
        };
        let mut keep = vec![];
        for r in riding {
            if place.contains_key(&r.id) || orphan(&r.id)? {
                keep.push(r);
            }
        }
        riding = keep;
    }
    riding.sort_by_key(|r| place.get(&r.id).copied().unwrap_or(i64::MAX)); // 안정 정렬 — 같으면 순위 순서
    Ok(riding
        .into_iter()
        .enumerate()
        .map(|(i, mut r)| {
            r.key = format!("r{}", i + 1);
            r
        })
        .collect())
}

pub(crate) fn has_scope_tag(conn: &Connection, note_id: &str, tags: &[String]) -> AppResult<bool> {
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
        if r.folders.iter().any(|f| f == folder_id) && has_scope_tag(conn, note_id, &r.tags)? && !in_ledger(conn, &r.id, note_id)? && super::cond::matches(conn, &r.conds, note_id, None)? {
            out.push(r.key.clone());
        }
    }
    Ok(out)
}

/// 원장에 "봤다" — 이 노트에 해당했던 역할 전부(고른 역할 · 위에서 "내 것 아님"이라 한 역할 · 고른 역할 아래로 내려가지 않은 역할).
pub fn mark_seen(conn: &Connection, roles: &[UserRole], keys: &[String], note_id: &str, content_hash: &str, run_id: &str, now: &str) -> AppResult<()> {
    for r in roles.iter().filter(|r| keys.contains(&r.key)) {
        runs::ledger_put_as(conn, &r.id, note_id, &r.def_hash, content_hash, "processed", run_id, now)?;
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
    if !meta_guard::fit_to_folder(conn, folder_id, note_id, &mut p)? {
        runs::log_event(conn, &role.id, Some(run_id), "skipped", Some("set_meta"), Some("folder_role"), Some(note_id), None, &now);
        crate::repo::automation::note_trace::mark(conn, note_id, &role.id, run_id, crate::repo::automation::note_trace::act::SKIPPED, crate::repo::automation::note_trace::Reason::FolderRole, &now);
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
            crate::repo::automation::note_trace::mark(conn, note_id, &role.id, run_id, crate::repo::automation::note_trace::act::SKIPPED, crate::repo::automation::note_trace::Reason::StatusInvalid, &now);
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
        crate::repo::automation::note_trace::mark(conn, note_id, &role.id, run_id, crate::repo::automation::note_trace::act::FAILED, crate::repo::automation::note_trace::Reason::MetaRejected, &now);
    }
    Ok(ok)
}

/// 따로 도는 옮기기 역할의 이동 한 번(6차 H3 — 원천 밖 범위). 순서: 이미 목적지면 그대로 → 등급(행의 "더 조심" = 이동 조이기)·시험 운행이면 제안 카드
/// (같은 role_trial 경로 — 확인하면 적용) → 아니면 plan_apply(폴더 권한 MoveOut·MoveIn·이동 상한 `guard_move_cap` 이 그 안에서). 반환: 바로 옮겼나.
#[allow(clippy::too_many_arguments)]
pub fn apply_move(conn: &mut Connection, ws: &str, role: &UserRole, run_id: &str, note_id: &str, folder_id: &str, clock: Clock<'_>) -> AppResult<bool> {
    let now = clock();
    let Some((dest, _)) = role.move_to.as_ref().filter(|(d, _)| d != folder_id) else { return Ok(false) };
    let action = json!({ "action_id": format!("role-move-{}-{note_id}", role.id), "kind": "move_note", "payload": { "note_id": note_id, "folder_id": dest } });
    let careful = Grades::load(conn, &role.id)?.of("move_source_to_role", policy::Action::MoveSourceToRole) != policy::Grade::Auto;
    if role.trial_left > 0 || careful {
        propose_trial(conn, ws, role, run_id, note_id, &[folder_id.to_string(), dest.clone()], vec![action], &now)?;
        return Ok(false);
    }
    let r = run::exec(conn, ws, &Actor::Automation(role.id.clone()), run_id, &[note_id.to_string()], &[folder_id.to_string(), dest.clone()], vec![action], clock)?;
    let ok = r.first().is_some_and(|x| x.status == AiPlanActionStatus::Applied);
    if !ok {
        runs::log_event(conn, &role.id, Some(run_id), "action_failed", Some("move_note"), Some("rejected"), Some(note_id), None, &now);
        crate::repo::automation::note_trace::mark(conn, note_id, &role.id, run_id, crate::repo::automation::note_trace::act::FAILED, crate::repo::automation::note_trace::Reason::MoveRejected, &now);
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
    // 시험 운행 중이면 role_trial, 아니면 행의 "더 조심" 등급이 적용 대신 제안으로 돌린 것.
    let why = if role.trial_left > 0 { crate::repo::automation::note_trace::Reason::RoleTrial } else { crate::repo::automation::note_trace::Reason::GradeReview };
    crate::repo::automation::note_trace::mark(conn, note_id, &role.id, run_id, crate::repo::automation::note_trace::act::DEFERRED, why, now);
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

pub(crate) fn scope_note_ids(conn: &Connection, ws: &str, folders: &[String], tags: &[String]) -> AppResult<Vec<String>> {
    let list = serde_json::to_string(folders).unwrap_or_else(|_| "[]".into());
    let mut stmt = conn
        .prepare(concat!(
            "SELECT n.id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.folder_id IN (SELECT value FROM json_each(?2))
               AND f.ai_excluded=0 AND ",
            crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"),
            " AND n.deleted_at IS NULL AND n.archived_at IS NULL"
        ))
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
        let k = conn
            .execute(
                "INSERT INTO automation_ledger(automation_id, note_id, def_hash, content_hash, status, run_id, at) VALUES (?1, ?2, '', '', 'baseline', NULL, ?3)
                 ON CONFLICT(automation_id, note_id) DO NOTHING",
                params![automation_id, id, now],
            )
            .map_err(dberr)?;
        if k > 0 {
            crate::repo::automation::note_trace::mark(conn, &id, automation_id, "", crate::repo::automation::note_trace::act::BASELINE, crate::repo::automation::note_trace::Reason::Baseline, now);
        }
        n += k;
    }
    Ok(n)
}

/// 역할을 고쳐 범위가 넓어졌을 때 — 옛 범위 밖이었고 새 범위 안인 노트만 기준선(옛 범위의 아직 안 본 노트는 그대로 후보). 반환: 넣은 줄 수.
pub fn baseline_newly_in_scope(conn: &Connection, ws: &str, automation_id: &str, old: &Value, new: &Value, now: &str) -> AppResult<usize> {
    let ids = |s: &Value| -> AppResult<HashSet<String>> { Ok(scope_note_ids(conn, ws, &resolve_folders(conn, ws, Some(s))?, &strs(s.get("tags")))?.into_iter().collect()) };
    let before = ids(old)?;
    let mut n = 0;
    for id in ids(new)?.difference(&before) {
        let k = conn
            .execute(
                "INSERT INTO automation_ledger(automation_id, note_id, def_hash, content_hash, status, run_id, at) VALUES (?1, ?2, '', '', 'baseline', NULL, ?3)
                 ON CONFLICT(automation_id, note_id) DO NOTHING",
                params![automation_id, id, now],
            )
            .map_err(dberr)?;
        if k > 0 {
            crate::repo::automation::note_trace::mark(conn, id, automation_id, "", crate::repo::automation::note_trace::act::BASELINE, crate::repo::automation::note_trace::Reason::Baseline, now);
        }
        n += k;
    }
    Ok(n)
}

/// [지금 한 번 돌리기] — 기준선을 지워 범위 안 기존 노트도 대상이 되게. 반환: 지운 줄 수.
pub fn clear_baseline(conn: &Connection, automation_id: &str) -> AppResult<usize> {
    let ids: Vec<String> = {
        let mut st = conn.prepare("SELECT note_id FROM automation_ledger WHERE automation_id=?1 AND status='baseline'").map_err(dberr)?;
        let rows = st.query_map([automation_id], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let n = conn.execute("DELETE FROM automation_ledger WHERE automation_id=?1 AND status='baseline'", [automation_id]).map_err(dberr)?;
    let now = crate::util::now_iso();
    for id in &ids {
        crate::repo::automation::note_trace::mark(conn, id, automation_id, "", crate::repo::automation::note_trace::act::RELEASED, crate::repo::automation::note_trace::Reason::BaselineCleared, &now);
    }
    Ok(n)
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
    /// 읽는 폴더(범위) — 표의 폴더 칸(PLAN-2026-11-11 W5). 위치 순.
    pub scope_folders: Vec<FolderRef>,
    /// 결과가 닿는 폴더 — 옮기기는 목적지, 질문 답변·새 노트는 결과 노트가 놓이는 곳(기록 폴더), 그 외 비어 있다.
    pub dest_folders: Vec<FolderRef>,
}

/// 폴더 한 곳 — 화면이 이름을 그리고 id 로 폴더 정책을 연다.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FolderRef {
    pub id: String,
    pub name: String,
}

/// 폴더 id → (id, 이름) — 없는 폴더는 빠진다.
pub fn folder_refs(conn: &Connection, ids: &[String]) -> AppResult<Vec<FolderRef>> {
    let mut out = vec![];
    for id in ids {
        if let Some(name) = conn.query_row("SELECT name FROM folders WHERE id=?1", [id], |r| r.get::<_, String>(0)).optional().map_err(dberr)? {
            out.push(FolderRef { id: id.clone(), name });
        }
    }
    Ok(out)
}

/// 결과가 닿는 폴더 — `move_to` 가 있으면 그것, 없으면 `into`, 새 노트를 쓰는데 `into` 가 없으면(질문 답변) 기록 폴더(엔진이 그 폴더에 쓴다).
pub fn output_folders(conn: &Connection, ws: &str, result: &Value) -> AppResult<Vec<FolderRef>> {
    for key in ["move_to", "into"] {
        if result.get(key).is_some() {
            return folder_refs(conn, &resolve_folders(conn, ws, result.get(key))?);
        }
    }
    if result.get("where").and_then(Value::as_str) == Some("new_note") {
        return folder_refs(conn, &resolve_folders(conn, ws, Some(&json!({ "roles": ["record"] })))?);
    }
    Ok(vec![])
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
                 WHERE a.workspace_id=?1 AND a.builtin_key IS NULL AND a.kind IN ('move','meta','answer','summarize','rewrite') ORDER BY a.rank, a.created_at, a.id",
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
        let scope_ids = resolve_folders(conn, ws, Some(&scope))?;
        let rides_tidy = matches!(kind.as_str(), "move" | "meta") && rides(&folder_roles(conn, &scope_ids)?);
        let result = parse(&result);
        let (scope_folders, dest_folders) = (folder_refs(conn, &scope_ids)?, output_folders(conn, ws, &result)?);
        out.push(RoleRow { id, kind, name, instruction, condition, trigger_kind, trigger: parse(&trigger), scope, result, config: parse(&config), grade_overrides: parse(&grades), trial_left, rank, enabled: enabled != 0, rides_tidy, scope_folders, dest_folders });
    }
    Ok(out)
}

fn user_role_ws(conn: &Connection, id: &str) -> AppResult<String> {
    let row: Option<(String, Option<String>)> =
        conn.query_row("SELECT workspace_id, builtin_key FROM automations WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)?;
    match row {
        None => Err(AppError::NotFound(format!("automation not found: {id}"))),
        Some((ws, _)) => Ok(ws),
    }
}

/// 줄 켜짐 — 사용자 역할과 brain 소속 내장 줄(정돈·보고서·위키…) 공통(Q11). 수집 소속 줄은 수집 화면이 따로 쓴다(`repo::collect`) — 여기서 거부.
pub fn set_enabled(conn: &Connection, id: &str, enabled: bool) -> AppResult<()> {
    let row: Option<(Option<String>, String)> = conn
        .query_row("SELECT a.builtin_key, k.surface FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(dberr)?;
    match row {
        None => return Err(AppError::NotFound(format!("automation not found: {id}"))),
        Some((Some(_), surface)) if surface != "brain" => return Err(AppError::Validation("collect rows are switched from the collect screen".to_string())),
        Some(_) => {}
    }
    // 머리 행이면 그 그룹의 켜짐(V1a — 그룹 켜짐이 예약 스위치). 머리 아닌 단계는 행만 = 내부 보류(화면은 노출하지 않는다).
    let head_of: Option<String> = conn.query_row("SELECT group_id FROM automations WHERE id=?1 AND step_no=0", [id], |r| r.get::<_, Option<String>>(0)).optional().map_err(dberr)?.flatten();
    if let Some(gid) = &head_of {
        // 꺼진 그룹을 켜기 전에 폴더 왕복만 다시 본다(쓰기 전에 — 거절이면 아무것도 안 바뀐다).
        let was_on: bool = conn.query_row("SELECT enabled FROM automation_groups WHERE id=?1", [gid], |r| r.get::<_, i64>(0)).map_err(dberr)? != 0;
        if enabled && !was_on {
            crate::repo::automation::passed::refuse_ping_pong_on_enable(conn, gid)?;
        }
    }
    conn.execute("UPDATE automation_state SET enabled=?1 WHERE automation_id=?2", params![enabled as i64, id]).map_err(dberr)?;
    if let Some(gid) = head_of {
        crate::repo::automation::groups::set_enabled(conn, &gid, enabled)?;
    }
    Ok(())
}

/// 지우기 — 다른 역할이 이 역할 뒤에 달려 있으면 거부(달린 역할이 조용히 영영 안 돌게 되므로). 대기 중인 시험 운행 제안은 함께 치운다.
pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    user_role_ws(conn, id)?; // 없는 행 = NOT_FOUND
    // 뒤에 달린 그룹 밖 행이 있어도 지운다(7차 오너 피드백) — 그 행은 앞 역할이 없어 돌 차례가 오지 않고, 다시 저장하면 검사(gate)가 걸린다.
    conn.execute(
        "UPDATE suggestions SET status='dismissed', updated_at=?1 WHERE kind=?2 AND status='pending' AND json_extract(payload,'$.automation_id')=?3",
        params![crate::util::now_iso(), KIND_ROLE_TRIAL, id],
    )
    .map_err(dberr)?;
    let group: Option<String> = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [id], |r| r.get(0)).map_err(dberr)?;
    conn.execute("DELETE FROM automations WHERE id=?1", [id]).map_err(dberr)?;
    // 그룹은 빈틈없이 다시 번호(머리를 지웠으면 다음 단계가 머리), 비면 지운다.
    if let Some(gid) = group {
        crate::repo::automation::groups::compact(conn, &gid)?;
    }
    Ok(())
}

/// 순위 다시 매기기(끌어서 놓기) — 받은 순서대로 0, 1, 2…. 이 노트북의 사용자 역할만 바뀐다.
/// 저장 그룹(V1a)에도 닿게 한다 — 옛 표(RolesCard)의 끌기가 V1b 전까지 뜻을 잃지 않게: ① 이 역할들이 머리인 그룹끼리 지금 차지한 순위 자리를 받은 순서로 나눠 갖고
/// (정돈·보고서 자리는 그대로) ② 정돈 그룹 안 실려 가는 단계끼리도 자기 자리를 받은 순서로(정돈 분류 후보 순서 = 정돈 그룹 step_no, `load_riding`).
pub fn reorder(conn: &Connection, ws: &str, ids: &[String]) -> AppResult<()> {
    for (i, id) in ids.iter().enumerate() {
        conn.execute("UPDATE automations SET rank=?1 WHERE id=?2 AND workspace_id=?3", params![i as i64, id, ws]).map_err(dberr)?;
    }
    let pick = |sql: &str| -> AppResult<Vec<(String, String, i64)>> {
        let mut out = vec![];
        for id in ids {
            if let Some(r) = conn.query_row(sql, params![id, ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().map_err(dberr)? {
                out.push(r);
            }
        }
        Ok(out)
    };
    // ① (그룹 id, 그룹 id, 순위)
    let heads = pick("SELECT g.id, g.id, g.rank FROM automations a JOIN automation_groups g ON g.id=a.group_id WHERE a.id=?1 AND a.workspace_id=?2 AND a.step_no=0")?;
    let mut slots: Vec<i64> = heads.iter().map(|h| h.2).collect();
    slots.sort_unstable();
    for ((gid, _, _), rank) in heads.iter().zip(slots) {
        conn.execute("UPDATE automation_groups SET rank=?1 WHERE id=?2", params![rank, gid]).map_err(dberr)?;
    }
    // ② (행 id, 그룹 id, step_no) — 정돈 그룹의 실려 가는 단계만.
    let tidy = crate::repo::automation::groups::kind_group(conn, ws, "tidy")?;
    if let Some(tidy) = tidy {
        let riding: Vec<(String, String, i64)> = pick("SELECT id, group_id, step_no FROM automations WHERE id=?1 AND workspace_id=?2 AND step_no>0")?
            .into_iter()
            .filter(|(id, g, _)| *g == tidy && load_one_rides(conn, ws, id).unwrap_or(false))
            .collect();
        let mut slots: Vec<i64> = riding.iter().map(|r| r.2).collect();
        slots.sort_unstable();
        for ((id, _, _), no) in riding.iter().zip(slots) {
            conn.execute("UPDATE automations SET step_no=?1 WHERE id=?2", params![no, id]).map_err(dberr)?;
        }
    }
    Ok(())
}

fn load_one_rides(conn: &Connection, ws: &str, id: &str) -> AppResult<bool> {
    let scope: String = conn.query_row("SELECT scope_json FROM automations WHERE id=?1", [id], |r| r.get(0)).map_err(dberr)?;
    rides_tidy(conn, ws, &serde_json::from_str::<Value>(&scope).unwrap_or(Value::Null))
}

// ── 따로 도는 역할(자료·기록 범위의 메타) ──────────────────────────────────────────────────

/// 언제 = 들어오면 — 정착 시간(분). `trigger.settle_min` 0..=1440(0 = 바로 — 그룹 트리거만 0 을 받는다, 행 관문은 1..), 없으면 기본 10분.
pub fn settle_min(role: &UserRole) -> i64 {
    role.trigger.get("settle_min").and_then(Value::as_i64).filter(|m| (0..=1440).contains(m)).unwrap_or(DEFAULT_SETTLE_MIN)
}

/// 도착 트리거의 노트 변화 종류(X2) — 그룹 머리만(`head_of`), 그 밖·없음·모르는 값 = `new`(지금 동작).
pub fn arrive_event(role: &UserRole) -> &str {
    role.trigger
        .get("event")
        .and_then(Value::as_str)
        .filter(|e| role.head_of.is_some() && crate::repo::automation::groups::ARRIVE_EVENTS.contains(e))
        .unwrap_or("new")
}

/// 개수 문턱(X2 `count`, 2..=500) — 조건을 만족한 노트가 이만큼 쌓이면 한 번. 그룹 머리만.
pub fn arrive_count(role: &UserRole) -> Option<usize> {
    role.trigger.get("count").and_then(Value::as_i64).filter(|c| role.head_of.is_some() && (2..=500).contains(c)).map(|c| c as usize)
}

/// 도착 트리거가 지켜보는 폴더 — 그룹 트리거 `folder` 가 있으면 그 폴더(범위를 **대신**한다, 지워졌으면 비어 아무것도 안 켜진다), 없으면 범위 폴더.
pub(crate) fn watched(conn: &Connection, ws: &str, role: &UserRole) -> AppResult<Vec<String>> {
    match role.trigger.get("folder").and_then(Value::as_str).filter(|_| role.head_of.is_some()) {
        Some(f) => resolve_folders(conn, ws, Some(&json!({ "folders": [f] }))),
        None => Ok(role.folders.clone()),
    }
}

/// 노트 변화·개수 실행 한 번에 넘기는 노트 수 상한 = `count` 상한. ponytail: 넘친 노트는 다음 주기에(변화는 넘긴 것만 본 것으로 찍는다, 새 노트는 원장 밖에 남는다).
pub const EVENT_INPUT_CAP: usize = 500;

/// 노트 변화가 묶음 실행 입력이 되는가 — 그룹 머리의 도착 실행이고 종류가 new 가 아니거나 개수 문턱이 있다(그 묶음 전부가 입력).
pub(crate) fn event_run(role: &UserRole, trigger: &str) -> bool {
    trigger == "arrive" && (arrive_event(role) != "new" || arrive_count(role).is_some())
}

/// 빈 본문 새 노트를 원장에 넣기까지 기다리는 시간(분) — 막 만들어 아직 쓰는 중인 노트를 "빈 노트"로 영영 지나치지 않게(정착 0 이어도).
/// ponytail: 고정 30분 — 그 뒤에도 비어 있으면 처리한 것으로 본다(나중에 본문이 생겨도 이 역할은 다시 안 본다, 위 주석).
const EMPTY_HOLD_MIN: i64 = 30;

/// 지금 돌 차례인 노트(정착·범위 태그·조건 통과) — `new` = 묶음 후보(원장 밖, 최대 `cap`), 그 밖 = 노트 변화(`event_scan`).
pub(crate) fn arrive_pending(conn: &Connection, ws: &str, role: &UserRole, now: chrono::DateTime<chrono::Utc>, cap: usize) -> AppResult<Vec<String>> {
    if arrive_event(role) == "new" {
        return Ok(batch_candidates(conn, ws, role, settle_min(role), now, &HashSet::new(), None, true, cap)?.into_iter().map(|c| c.id).collect());
    }
    event_scan(conn, ws, role, now)
}

// ── 노트 변화 트리거(X2 — edit·tag·status·moved) ─────────────────────────────────────────────
// 사람의 태그·상태·폴더 쓰기는 활동 기록(activity_log)을 남기지 않고, 편집 기록도 7일·2000행 상한이라 원천이 못 된다 — 그래서 주기마다 지켜보는 폴더의
// 지문을 내어 그룹별 본 모습(`automation_event_seen`, V124)과 비교한다. 지문: edit = 제목 + 섹션 updated_at 최댓값 · tag = 태그(소문자 정렬) · status · moved = 폴더.
// 규칙: ① 처음 훑기(표지 없음·event 바뀜)는 심기만(소급 없음) ② 그대로면 아무것도 안 쓴다 ③ 바뀌었는데 그 사이 브레인 자동화의 같은 종류 쓰기가 **아직 서 있으면**
// (저널 사후 해시 == 지금, `journal::automation_write_stands`) 흡수 — 자동화가 바꾼 것은 이벤트가 아니다(자기 실행 포함, 루프 없음) ④ tag 는 붙은 것만(떼기는 흡수)
// ⑤ moved = 본 모습이 없는 노트가 지난 훑기보다 **먼저** 만들어졌다(그 사이 들어왔다 — 새로 만든 노트는 new 의 몫이라 심기만) ⑥ 정착 전이면 쓰지 않고 다음에
// ⑦ 범위 태그·조건에 안 맞으면 본 것으로(소비) ⑧ 지켜보는 폴더를 떠난 노트의 줄은 지운다(다시 들어오면 moved).
// 실행은 돌 차례 노트를 **실행 직전에** 본 것으로 찍는다(`mark_event_seen` — 반복의 워터마크 먼저와 같은 자세: 실패해도 같은 변화를 틱마다 다시 돌리지 않는다).
// 자동화가 **만든** 노트는 보지 않는다(`NOT_AUTOMATION_MADE_SQL`, X1 도착 규칙과 같은 원천).
// ponytail: ③ 은 노트 단위 — 한 틱 사이에 사람과 자동화가 같은 종류를 함께 바꾸고 자동화 쓰기가 남아 있으면 사람 변화도 흡수된다. 칸 단위가 필요하면 저널 사전 이미지와 비교.
// ponytail: 복원(휴지통·보관 해제)·AI 제외 해제로 다시 보이는 노트도 moved 로 본다(지켜보는 폴더에 "들어왔다").

fn fp_sql(event: &str) -> &'static str {
    match event {
        "edit" => "n.title || char(31) || COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), '')",
        "tag" => "(SELECT json_group_array(x) FROM (SELECT lower(t.name) AS x FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=n.id ORDER BY 1))",
        "status" => "COALESCE(n.status, '')",
        _ => "n.folder_id",
    }
}

/// 정착 대기 중 처음 감지한 **사람** 변화의 표 — 본 모습 칸에 이 머리말 + 그 전 모습을 둔다. 한 번 사람 변화로 잡히면 그 뒤 자동화 쓰기가 와도 흡수하지 않고
/// 확정 이벤트로 남는다(정착·문턱을 기다리는 동안 자동화가 같은 칸을 써 사람 변화를 지우지 않게). 본 것으로 찍으면(`mark_event_seen`) 지워진다.
const PENDING: &str = "\u{1}pending:";

fn tag_added(old: &str, new: &str) -> bool {
    let set = |s: &str| serde_json::from_str::<Vec<String>>(s).unwrap_or_default();
    let before = set(old);
    set(new).iter().any(|t| !before.contains(t))
}

fn put_seen(conn: &Connection, gid: &str, note_id: &str, fp: &str, at: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO automation_event_seen(group_id, note_id, fp, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(group_id, note_id) DO UPDATE SET fp=excluded.fp, at=excluded.at",
        params![gid, note_id, fp, at],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 노트 변화 훑기 — 돌 차례인 노트 id(정착·범위 태그·조건 통과, 아직 본 것으로 안 찍음). 그룹 머리가 아니거나 `new` 면 빈 목록. 규칙은 위 주석.
pub fn event_scan(conn: &Connection, ws: &str, role: &UserRole, now: chrono::DateTime<chrono::Utc>) -> AppResult<Vec<String>> {
    use crate::repo::automation::brain::TIDY_ELIGIBLE_SQL as AI_OK;
    let event = arrive_event(role);
    let Some(gid) = role.head_of.as_deref().filter(|_| event != "new") else { return Ok(vec![]) };
    let stamp = now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mark: Option<(String, String)> = conn
        .query_row("SELECT fp, at FROM automation_event_seen WHERE group_id=?1 AND note_id=''", [gid], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(dberr)?;
    // 표지 = event + 지켜보는 폴더(정렬) — 폴더가 바뀌면(통과 사본의 트리거·범위) 처음 훑기로 다시 심는다: 새로 지켜보게 된 폴더의 기존 노트를 "옮겨짐"으로 소급하지 않게.
    let mut watch = watched(conn, ws, role)?;
    watch.sort();
    let folders = serde_json::to_string(&watch).unwrap_or_else(|_| "[]".into());
    let mark_fp = format!("{event}|{folders}");
    let first = mark.as_ref().is_none_or(|(e, _)| *e != mark_fp);
    if first {
        conn.execute("DELETE FROM automation_event_seen WHERE group_id=?1", [gid]).map_err(dberr)?;
    }
    let last_scan = mark.map(|m| m.1).filter(|_| !first);
    let sql = format!(
        "SELECT n.id, n.created_at, {fp}, MAX(n.updated_at, COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), '')), e.fp, e.at
         FROM notes n JOIN folders f ON f.id=n.folder_id LEFT JOIN automation_event_seen e ON e.group_id=?3 AND e.note_id=n.id
         WHERE {AI_OK} AND n.folder_id IN (SELECT value FROM json_each(?4)) AND {NOT_AUTOMATION_MADE_SQL}",
        fp = fp_sql(event)
    );
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, String, Option<String>, Option<String>)> = {
        let mut stmt = conn.prepare(&sql).map_err(dberr)?;
        // ?2 = 원장 주인 없음('') — TIDY_ELIGIBLE_SQL 의 원장 거름을 끈다(변화는 원장과 무관).
        let rows = stmt
            .query_map(params![ws, "", gid, folders], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let settle = chrono::Duration::minutes(settle_min(role));
    let (mut pending, mut present) = (vec![], vec![]);
    for (id, created, fp, last_edit, seen_fp, seen_at) in rows {
        present.push(id.clone());
        let held = !first && seen_fp.as_deref().is_some_and(|f| f.starts_with(PENDING));
        let changed = match &seen_fp {
            _ if first => false,
            _ if held => true,
            Some(old) if *old == fp => continue,
            Some(old) => event != "tag" || tag_added(old, &fp),
            None => event == "moved" && last_scan.as_deref().is_some_and(|t| created.as_str() < t),
        };
        let since = seen_at.as_deref().or(last_scan.as_deref()).unwrap_or_default();
        // 흡수는 처음 감지할 때만 본다 — 이미 사람 변화로 잡힌 줄(`held`)은 그 뒤 자동화 쓰기가 와도 이벤트로 남는다.
        if changed && (held || !crate::repo::automation::journal::automation_write_stands(conn, &id, event, since)?) {
            if !held {
                put_seen(conn, gid, &id, &format!("{PENDING}{}", seen_fp.as_deref().unwrap_or_default()), &stamp)?;
            }
            if settle > chrono::Duration::zero() && runs::parse_ts(&last_edit).is_some_and(|t| now - t < settle) {
                continue; // 정착 전 — 다음 훑기에(사람 변화 표는 남아 있다)
            }
            if has_scope_tag(conn, &id, &role.tags)? && super::cond::matches(conn, &role.conds, &id, None)? {
                pending.push(id);
                continue;
            }
        }
        put_seen(conn, gid, &id, &fp, &stamp)?;
    }
    conn.execute(
        "DELETE FROM automation_event_seen WHERE group_id=?1 AND note_id<>'' AND note_id NOT IN (SELECT value FROM json_each(?2))",
        params![gid, serde_json::to_string(&present).unwrap_or_else(|_| "[]".into())],
    )
    .map_err(dberr)?;
    put_seen(conn, gid, "", &mark_fp, &stamp)?;
    Ok(pending)
}

/// 돌 차례 노트를 본 것으로(지금 지문) — 실행 직전에.
pub(crate) fn mark_event_seen(conn: &Connection, role: &UserRole, ids: &[String], at: &str) -> AppResult<()> {
    let Some(gid) = role.head_of.as_deref() else { return Ok(()) };
    conn.execute(
        &format!(
            "INSERT INTO automation_event_seen(group_id, note_id, fp, at) SELECT ?1, n.id, {}, ?3 FROM notes n WHERE n.id IN (SELECT value FROM json_each(?2))
             ON CONFLICT(group_id, note_id) DO UPDATE SET fp=excluded.fp, at=excluded.at",
            fp_sql(arrive_event(role))
        ),
        params![gid, serde_json::to_string(ids).unwrap_or_else(|_| "[]".into()), at],
    )
    .map_err(dberr)?;
    Ok(())
}

struct BatchCand {
    id: String,
    title: String,
    created_at: String,
    folder_id: String,
    body: String,
}

/// 자동화가 **만든** 노트(plan_apply 로 쓴 보고서·위키 주제 = 자동화 실행 아래 `create_note` 저널, 질문 답변 결과 노트 = 섹션 `ai_origin`)는 도착 트리거를 켜지 않는다(GRILL S6 엔진 규칙 —
/// 검사로 못 피함). ponytail: 자동화가 **옮긴** 노트는 막지 않는다 — 정돈이 자료·기록에 넣는 것이 그 폴더 도착 액션의 본래 입력이다. 6차 H3 부터 원천 밖에서도
/// 옮기므로(A→B 액션 뒤 B 도착 액션) 왕복·고리는 [검사] folder_ping_pong(두 폴더)·저장 린트(`def::lint_workspace_graph`, 폴더 고리 전부)·이동 상한(`runs::guard_move_cap`)이 막는다.
/// 옮긴 노트까지 막아야 하면 저널 `move_note` 최신 행으로 거른다.
/// 수집(들여오기, surface='collect')이 만든 노트는 막지 않는다 — 바깥에서 들어온 글이 곧 도착이다(그 노트를 읽는 "자료에 새 노트 오면" 액션이 그대로 켜진다).
const NOT_AUTOMATION_MADE_SQL: &str = "NOT EXISTS (SELECT 1 FROM automation_journal j JOIN automation_runs r ON r.id=j.run_id JOIN automations a ON a.id=r.automation_id
                     JOIN automation_kinds k ON k.id=a.kind WHERE j.note_id=n.id AND j.kind='create_note' AND k.surface='brain')
     AND NOT EXISTS (SELECT 1 FROM sections s WHERE s.note_id=n.id AND s.ai_origin='scheduled_run')";

/// 그룹 규칙(Y 계약)이 이 노트를 보게 두나 — ① `skip_recent_human_days`(`scan` = 범위 폴더 전체를 훑는 입력일 때만 — 반복·수동·뒤에 이어 자기 폴더를 훑는 단계):
///    최근 N일 안에 **사람이** 고쳤으면 건너뜀. 도착(새 노트·노트 변화)으로 온 노트와 앞 단계 결과(prev)는 제외 — 갓 들어온 노트를 7일 막지 않게.
/// ② `skip_after_failures`: 이 단계에서 N번 연속 실패했으면 건너뜀. 건너뛴 노트는 원장에 넣지 않는다(시간이 지나면·사람이 고치면 다시 후보).
pub(crate) fn rules_allow(conn: &Connection, role: &UserRole, note_id: &str, scan: bool) -> AppResult<bool> {
    let r = &role.rules;
    if r.skip_recent_human_days > 0 && scan && human_edited_within(conn, note_id, r.skip_recent_human_days)? {
        return Ok(false);
    }
    if r.skip_after_failures > 0 && failed_streak(conn, &role.id, note_id)? >= r.skip_after_failures {
        return Ok(false);
    }
    Ok(true)
}

/// 최근 `days` 일 안에 사람이 고쳤나 — 마지막 고친 시각(노트·섹션 updated_at 중 늦은 것)이 창 안이고, 그 시각이 이 노트에 대한 **브레인 자동화의 마지막 쓰기**
/// (저널, surface='brain' — 노트 변화 트리거의 흡수와 같은 원천 `journal::automation_write_stands`)보다 뒤(5초 여유)다. 자동화의 옮기기·메타·본문 쓰기는
/// updated_at 을 당기지만 같은 순간 저널을 남기므로 사람 편집으로 세지 않는다.
/// ponytail: 창 안에서 사람이 고친 뒤 자동화가 또 썼으면 사람 편집이 가려진다(마지막 시각만 본다) — 칸 단위가 필요하면 저널 사전 이미지·activity_log 행위자와 비교.
pub(crate) fn human_edited_within(conn: &Connection, note_id: &str, days: i64) -> AppResult<bool> {
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    conn.query_row(
        "SELECT julianday(e.at) >= julianday(?2) AND julianday(e.at) > COALESCE(julianday(
                (SELECT MAX(j.at) FROM automation_journal j JOIN automation_runs r ON r.id=j.run_id JOIN automations a ON a.id=r.automation_id
                   JOIN automation_kinds k ON k.id=a.kind WHERE k.surface='brain' AND j.note_id=?1)) + 5.0/86400, 0)
         FROM (SELECT MAX(n.updated_at, COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), '')) AS at FROM notes n WHERE n.id=?1) e",
        params![note_id, cutoff],
        |r| r.get::<_, Option<bool>>(0),
    )
    .optional()
    .map_err(dberr)
    .map(|v| v.flatten().unwrap_or(false))
}

/// 이 단계에서 이 노트의 연속 실패 수 — 마지막 성공(이 단계 실행의 저널 쓰기) 뒤의 실패 기록(`invalid_output`·`action_failed`, 노트 단위).
pub(crate) fn failed_streak(conn: &Connection, automation_id: &str, note_id: &str) -> AppResult<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM automation_events e WHERE e.automation_id=?1 AND e.note_id=?2 AND e.kind IN ('invalid_output','action_failed')
           AND e.at > COALESCE((SELECT MAX(j.at) FROM automation_journal j JOIN automation_runs r ON r.id=j.run_id WHERE r.automation_id=?1 AND j.note_id=?2), '')",
        params![automation_id, note_id],
        |r| r.get(0),
    )
    .map_err(dberr)
}

/// 묶음 후보 — 범위 폴더 안 · 원장 밖 · 정착(`settle`) · 범위 태그 · 본문 있음 · 바깥 글 표식 없음. 빈 노트·바깥 글은 원장에 넣어 다시 읽지 않는다
/// (틱마다 같은 노트를 다시 읽지 않게, ponytail: 나중에 본문이 생겨도 이 역할은 다시 안 본다 — 필요하면 내용 해시로 풀기).
/// `input` = 앞 단계 결과 묶음(`prev`, X1): 범위 폴더 대신 그 노트만 · **원장·정착은 안 본다**(앞 단계가 방금 쓴 노트라 정착 전이고, 그 단계가 이번에 내보낸 것이 곧 새 입력이다) —
/// AI 허용·휴지통·보관·범위 태그·본문·바깥 글 거름은 그대로. `arrive` = 도착 트리거 판정 — 자동화가 만든 노트는 뺀다(위).
#[allow(clippy::too_many_arguments)]
fn batch_candidates(conn: &Connection, ws: &str, role: &UserRole, settle: i64, now: chrono::DateTime<chrono::Utc>, skip: &HashSet<String>, input: Option<&[String]>, arrive: bool, cap: usize) -> AppResult<Vec<BatchCand>> {
    use crate::repo::automation::brain::TIDY_ELIGIBLE_SQL as AI_OK;
    let (list, within) = match input {
        Some(ids) => (serde_json::to_string(ids).unwrap_or_else(|_| "[]".into()), "n.id"),
        // 도착 판정은 지켜보는 폴더(그룹 트리거 `folder`가 있으면 그것, X2).
        None if arrive => (serde_json::to_string(&watched(conn, ws, role)?).unwrap_or_else(|_| "[]".into()), "n.folder_id"),
        None if !role.scope_notes.is_empty() => (serde_json::to_string(&role.scope_notes).unwrap_or_else(|_| "[]".into()), "n.id"),
        None => (serde_json::to_string(&role.folders).unwrap_or_else(|_| "[]".into()), "n.folder_id"),
    };
    let made = if arrive { format!(" AND {NOT_AUTOMATION_MADE_SQL}") } else { String::new() };
    let sql = format!(
        "SELECT n.id, n.title, n.created_at, n.folder_id, COALESCE((SELECT MAX(s.updated_at) FROM sections s WHERE s.note_id=n.id), n.updated_at), n.taint
         FROM notes n JOIN folders f ON f.id=n.folder_id WHERE {AI_OK} AND {within} IN (SELECT value FROM json_each(?3)){made} ORDER BY n.created_at DESC, n.id"
    );
    // prev: 원장 칸(?2)에 없는 자동화 id('')를 넣어 원장 거름을 끈다(TIDY_ELIGIBLE_SQL 의 NOT EXISTS ledger 가 늘 참).
    let ledger_owner = if input.is_some() { "" } else { role.id.as_str() };
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, String, String, Option<String>)> = {
        let mut stmt = conn.prepare(&sql).map_err(dberr)?;
        let rows = stmt
            .query_map(params![ws, ledger_owner, list], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let stamp = crate::util::now_iso();
    let mut out = vec![];
    for (id, title, created_at, folder_id, last_edit, taint) in rows {
        if out.len() >= cap {
            break;
        }
        let unsettled = input.is_none() && runs::parse_ts(&last_edit).is_some_and(|t| now - t < chrono::Duration::minutes(settle));
        // 단계 조건(X2)의 SQL 쪽은 본문을 읽기 전에 — 안 맞으면 원장에 넣지 않는다(시간이 지나면 맞게 되는 조건이 있다).
        if skip.contains(&id) || unsettled || !has_scope_tag(conn, &id, &role.tags)? || !super::cond::sql_matches(conn, &role.conds, &id)? || !rules_allow(conn, role, &id, input.is_none() && !arrive)? {
            continue;
        }
        if taint.is_some() {
            runs::ledger_put_as(conn, &role.id, &id, "", "", "processed", "", &stamp)?;
            crate::repo::automation::note_trace::mark(conn, &id, &role.id, "", crate::repo::automation::note_trace::act::SKIPPED, crate::repo::automation::note_trace::Reason::TaintedIsolated, &stamp);
            continue;
        }
        let body = crate::repo::automation::brain::tidy_body(conn, &id)?;
        if !crate::repo::automation::brain::has_tidy_body(&body) {
            // 빈 본문 — 막 만든 노트면 보류(원장 밖, 다음 틱에 다시), `EMPTY_HOLD_MIN` 이 지나도 비었으면 그때 처리한 것으로.
            if runs::parse_ts(&created_at).is_none_or(|t| now - t >= chrono::Duration::minutes(EMPTY_HOLD_MIN)) {
                runs::ledger_put_as(conn, &role.id, &id, "", "", "processed", "", &stamp)?;
                crate::repo::automation::note_trace::mark(conn, &id, &role.id, "", crate::repo::automation::note_trace::act::SKIPPED, crate::repo::automation::note_trace::Reason::EmptyBody, &stamp);
            }
            continue;
        }
        if !super::cond::body_ok(&role.conds, &body) {
            continue;
        }
        out.push(BatchCand { id, title, created_at, folder_id, body });
    }
    Ok(out)
}

/// 들어오면 트리거 판정 — 지금 돌 노트가 `count`(없으면 1)개 이상인가(실행과 같은 후보 함수, 모델 호출 없음). 노트 변화는 이 판정이 훑기를 한다(`event_scan`).
pub fn has_candidates(conn: &Connection, ws: &str, role: &UserRole) -> AppResult<bool> {
    // 기기 하루 상한에 닿았으면 돌 차례가 아니다 — 실행이 상한에서 0호출로 끝나고 틱마다 다시 판정·실행 기록을 만들지 않게(실행 쪽 상한 검사와 같은 값).
    if crate::repo::ai::budget::used_today(conn)? >= crate::repo::ai::budget::cap(conn)? {
        return Ok(false);
    }
    let now = runs::parse_ts(&crate::util::now_iso()).unwrap_or_else(chrono::Utc::now);
    let need = arrive_count(role).unwrap_or(1);
    // ponytail: 새 노트 개수 문턱은 문턱까지 본문을 읽는다(빈 노트 거름) — 문턱이 크고 노트가 덜 쌓였으면 틱마다 그만큼. 느리면 SQL 개수로 먼저 거른다.
    Ok(arrive_pending(conn, ws, role, now, need)?.len() >= need)
}

const BATCH_PROMPT: &str = include_str!("../../../specs/ai/prompts/automation/roles.md");

/// 묶음 응답 한 줄.
fn parse_batch(raw: &str, keys: &[String]) -> Result<Vec<(String, bool, MetaOut)>, String> {
    let v = ai::lenient_json(raw).ok_or("not_json")?;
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

/// 따로 도는 역할 한 번 — 묶음(30개)마다 호출 한 번, 그룹 규칙 "한 번에 최대"(`Rules::max_per_run`)까지. 실패는 `Err` 대신 실행 기록 `failed`(정돈과 같은 자세).
pub async fn run_batch<T: TextTransport, G: Geocoder>(env: &Env<'_, T, G>, ws: &str, role_id: &str, run_id: Option<&str>, trigger: &str) -> AppResult<RunOutcome> {
    run_batch_with(env, ws, role_id, run_id, trigger, None).await
}

/// `run_batch` + 앞 단계 결과 묶음(`prev`, X1). 이 단계의 입력이 'prev' 이고 `prev` 가 있으면 그 노트만 본다(범위 폴더 무시 — 앞 단계가 고른 노트가 곧 대상),
/// 비어 있으면 모델을 부르지 않고 `ok` + `report.skipped = "empty_prev"` 로 닫는다(사슬은 이어진다 — 실행 기록 상태에 'skipped' 가 없고 그 표는 재구성하지 않는다).
/// 'folder' 이거나 `prev` 가 없으면(머리·수동 단독 실행) 범위 폴더 그대로. 정의는 통과 사본(`load_effective`) — 통과 사본에 없는 단계는 `not_checked` 로 거부.
pub async fn run_batch_with<T: TextTransport, G: Geocoder>(env: &Env<'_, T, G>, ws: &str, role_id: &str, run_id: Option<&str>, trigger: &str, prev: Option<Vec<String>>) -> AppResult<RunOutcome> {
    let now = (env.clock)();
    let (role, run_id, input, guide) = {
        let conn = env.db.lock();
        if !load(&conn, ws, false)?.iter().any(|r| r.id == role_id) {
            return Err(AppError::NotFound(format!("role not found: {role_id}")));
        }
        let run_id = match run_id {
            Some(id) => id.to_string(),
            None => runs::create_run(&conn, role_id, trigger, false, &now)?,
        };
        let enabled: bool = conn.query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [role_id], |r| r.get::<_, i64>(0)).map_err(dberr)? != 0;
        let refuse = |code: &str| -> AppResult<RunOutcome> {
            runs::finish_run(&conn, &run_id, "failed", &RunCounters::default(), Some(code), &json!({ "dry_run": false }), None, &now)?;
            Ok(RunOutcome { run_id: run_id.clone(), status: "failed".into(), counters: RunCounters::default(), error_code: Some(code.into()), newly_paused: false })
        };
        let Some(role) = load_effective(&conn, ws, false)?.into_iter().find(|r| r.id == role_id) else {
            return refuse("not_checked"); // 그룹에 넣고 아직 [정리·검사]를 통과하지 않은 단계
        };
        if !enabled {
            return refuse("disabled");
        }
        if !notebook_on(&conn, ws)? {
            return refuse("brain_off");
        }
        if role.rides_tidy {
            return refuse("rides_tidy"); // 호출자가 정돈 실행을 넣어야 했다(`queue_head`)
        }
        let guide = match super::nl_actions::load_guide_body(&conn, ws, &role.id, run::is_local(env.creds)) {
            Err(e) if super::nl_actions::is_guide_missing(&e) => return super::nl_actions::refuse_guide_missing(&conn, ws, &role.id, &run_id, trigger, false, false, &now),
            g => g?,
        };
        // 7차 Z4 — 정의가 바뀐 뒤 이미 본 노트도 다시 볼까(그룹 규칙, 기본 끔).
        if role.rules.reprocess_on_change {
            runs::release_changed(&conn, &role.id, &role.def_hash)?;
        }
        // 노트 변화·개수 문턱(X2) — 돌 차례 노트 묶음 전부가 입력이다(입력 칸 'prev' 와 무관). 변화는 실행 **전에** 본 것으로 찍는다(`event_scan` 머리 주석).
        let event = event_run(&role, trigger);
        let input = if event {
            let now_t = runs::parse_ts(&now).unwrap_or_else(chrono::Utc::now);
            let mut ids = arrive_pending(&conn, ws, &role, now_t, EVENT_INPUT_CAP)?;
            // 그룹 규칙 "한 번에 최대"(개수 문턱보다 작으면 문턱까지 — 문턱 묶음이 쪼개져 다시 문턱을 기다리지 않게). 넘친 변화는 본 것으로 안 찍혀 다음 실행에.
            ids.truncate((role.rules.max_per_run as usize).max(arrive_count(&role).unwrap_or(0)).min(EVENT_INPUT_CAP));
            if arrive_event(&role) != "new" {
                mark_event_seen(&conn, &role, &ids, &now)?;
            }
            Some(ids)
        } else {
            prev.filter(|_| role.input_source == "prev").map(|mut ids| {
                let mut seen = HashSet::new();
                ids.retain(|id| seen.insert(id.clone())); // 한 실행에서 노트 하나는 단계마다 한 번(S6)
                // ponytail: 앞 단계 결과가 "한 번에 최대"를 넘으면 넘친 노트는 이 단계를 건너뛴다(앞 단계 결과는 한 번 넘기는 묶음) — 이어 받아야 하면 걸음이 남은 묶음을 들고 다닌다.
                ids.truncate(role.rules.max_per_run as usize);
                ids
            })
        };
        if input.as_ref().is_some_and(Vec::is_empty) {
            let rep = if event {
                json!({ "dry_run": false, "role": role.kind, "input": "event", "skipped": "empty_event" })
            } else {
                json!({ "dry_run": false, "role": role.kind, "input": "prev", "skipped": "empty_prev" })
            };
            runs::finish_run(&conn, &run_id, "ok", &RunCounters::default(), None, &rep, None, &now)?;
            return Ok(RunOutcome { run_id: run_id.clone(), status: "ok".into(), counters: RunCounters::default(), error_code: None, newly_paused: false });
        }
        if !runs::try_begin(&conn, &role.id, &now)? {
            return refuse("already_running");
        }
        (role, run_id, input, guide)
    };
    let creds = env.creds;
    let local = run::is_local(creds);
    let mut c = RunCounters { model_used: Some(creds.model.clone().unwrap_or_else(|| "default".into())), ..Default::default() };
    let mut rep = json!({ "dry_run": false, "role": role.kind });
    let event = event_run(&role, trigger);
    if let Some(ids) = &input {
        rep["input"] = json!(if event { "event" } else { "prev" });
        rep["input_notes"] = json!(ids.len());
    }
    // 한 실행이 보는 노트 수 = 그룹 규칙 "한 번에 최대"(Y 계약, 기본 50) — 묶음 입력(노트 변화·개수)은 위에서 이미 그만큼으로 잘랐다. 하루 상한은 그대로 막는다.
    let per_run = match &input {
        Some(ids) if event => ids.len().max(1),
        _ => role.rules.max_per_run.max(1) as usize,
    };
    let max_batches = per_run.div_ceil(run::BATCH_NOTES).max(1);
    let mut error_code: Option<String> = None;
    let mut fault: Option<AppError> = None;
    if ai::gateway::Gateway::check_privacy("brain:role", &creds.provider, &creds.endpoint, creds.ai_enabled).is_err() {
        error_code = Some("ai_disabled".into());
    }
    let system = {
        let conn = env.db.lock();
        system_prompt(&conn, &role, guide.as_deref())
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut batches = 0usize;
    let allowed = run::Allowed::baseline(&env.db.lock(), ws, &role.id, creds);
    while error_code.is_none() && batches < max_batches {
        let step: AppResult<bool> = async {
            // 역할 묶음 사이 — 스위치가 꺼졌으면 더 부르지 않는다(레드팀 A2).
            if let Some(code) = run::switched_off(env, ws, &role.id, &allowed) {
                rep["halted"] = json!(code);
                return Ok(false);
            }
            let day = chrono::Local::now().format("%Y-%m-%d").to_string();
            let room = per_run.saturating_sub(seen.len()).min(run::BATCH_NOTES);
            let (cands, cap, used, vocab, model) = {
                let conn = env.db.lock();
                let now_t = runs::parse_ts(&(env.clock)()).unwrap_or_else(chrono::Utc::now);
                // 수동·반복·뒤에 = 정착만 짧게(쓰는 중 불가침, R5), 들어오면 = 역할의 정착 시간.
                let settle = if trigger == "arrive" { settle_min(&role) } else { run::SETTLE_MIN };
                let cands = if room == 0 { vec![] } else { batch_candidates(&conn, ws, &role, settle, now_t, &seen, input.as_deref(), trigger == "arrive", room)? };
                let cap = ai::budget::cap(&conn)?;
                let used = ai::budget::used_on(&conn, &day)?;
                let vocab: Vec<String> = super::isolate::vocabulary(&conn, ws)?.into_iter().filter(|l| l.as_str() != super::isolate::OTHER_LABEL).map(|l| if local { l } else { redact::redact(&l).0 }).collect();
                let model = role.model.clone().or_else(|| creds.model.clone());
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
            // 기기 하루 상한이 이 표를 센다 — 실패한 호출도(Q5).
            let sent = ai::gateway::Gateway::settled(env.db, ws, &run::provider_label(&creds.provider), "brain:role", ai::call_log::with_call_ctx(run::brain_ctx("brain:role"), send)).await;
            let raw = match sent {
                Ok(r) => r,
                Err(e) => {
                    error_code = Some(format!("transport: {}", e.to_string().chars().take(160).collect::<String>()));
                    return Ok(false);
                }
            };
            c.ai_calls += 1;
            let mut conn = env.db.lock();
            let stamp = (env.clock)();
            let parsed = match parse_batch(&raw, &keys) {
                Ok(p) => p,
                Err(why) => {
                    // 응답 모양이 틀렸다 — 이 묶음은 원장 dismissed(틱마다 같은 호출을 되풀이하지 않게) + 노트마다 기록(규칙 "연속 실패" 가 노트 단위로 센다).
                    for cand in &cands {
                        runs::log_event(&conn, &role.id, Some(&run_id), "invalid_output", Some("role"), Some(&why), Some(&cand.id), None, &stamp);
                        runs::ledger_put_as(&conn, &role.id, &cand.id, &role.def_hash, "", "dismissed", &run_id, &stamp)?;
                        crate::repo::automation::note_trace::mark(&conn, &cand.id, &role.id, &run_id, crate::repo::automation::note_trace::act::FAILED, crate::repo::automation::note_trace::Reason::InvalidOutput, &stamp);
                    }
                    c.skipped_count += cands.len() as i64;
                    return Ok(true);
                }
            };
            for (k, cand) in keys.iter().zip(&cands) {
                if let Some((_, matched, out)) = parsed.iter().find(|(pk, ..)| pk == k) {
                    if *matched {
                        let applied = if role.kind == "move" {
                            apply_move(&mut conn, ws, &role, &run_id, &cand.id, &cand.folder_id, env.clock)?
                        } else {
                            let mut out = out.clone();
                            out.date = super::date_evidence::supported(out.date.take(), &format!("{}\n{}", cand.title, cand.body));
                            let p = meta_payload(&cand.id, &out, &role.fields);
                            apply_meta(&mut conn, ws, &role, &run_id, &cand.id, &cand.folder_id, p, env.clock)?
                        };
                        if applied {
                            c.applied_count += 1;
                            crate::repo::automation::note_trace::mark(&conn, &cand.id, &role.id, &run_id, if role.kind == "move" { crate::repo::automation::note_trace::act::MOVED } else { crate::repo::automation::note_trace::act::META_SET }, crate::repo::automation::note_trace::Reason::RoleMatched, &stamp);
                        }
                    } else {
                        crate::repo::automation::note_trace::mark(&conn, &cand.id, &role.id, &run_id, crate::repo::automation::note_trace::act::SKIPPED, crate::repo::automation::note_trace::Reason::RoleNoMatch, &stamp);
                    }
                } else {
                    c.skipped_count += 1;
                    crate::repo::automation::note_trace::mark(&conn, &cand.id, &role.id, &run_id, crate::repo::automation::note_trace::act::SKIPPED, crate::repo::automation::note_trace::Reason::MissingInReply, &stamp);
                }
                runs::ledger_put_as(&conn, &role.id, &cand.id, &role.def_hash, "", "processed", &run_id, &stamp)?;
            }
            Ok(cands.len() == room && seen.len() < per_run)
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
    // 이 실행 때의 알림 값 — 보고서가 "report" 로 끝난 실행만 싣는다(나중에 값을 바꿔도 지난 실행의 뜻은 그대로).
    // 그룹 안 단계의 알림 = 그 그룹 머리 단계의 값(X2 — 알림은 그룹 단위, 화면이 모든 단계에 같은 값을 쓴다).
    rep["notify"] = json!(super::report::group_notify(&conn, &role.id));
    if let Some(e) = fault {
        crate::diag::error("automation", "role_run_failed", format!("{e}"));
        error_code = Some("internal_error".into());
    }
    let ok = error_code.is_none();
    let status = if ok { "ok" } else if c.applied_count > 0 { "partial" } else { "failed" };
    runs::finish_run(&conn, &run_id, status, &c, error_code.as_deref(), &rep, None, &end)?;
    let paused = runs::end_running(&conn, &role.id, ok, trigger == "manual", &end)?;
    super::report::notify_run(&conn, ws, &role.id, &run_id);
    Ok(RunOutcome { run_id, status: status.into(), counters: c, error_code, newly_paused: paused })
}

/// 앞 단계의 결과 묶음(X1 `prev`) — 그 단계의 마지막으로 끝난 실행(`runs::result_notes`). 정돈 단계·정돈에 실려 가는 단계는 정돈 실행의 것(실린 역할은 자기 실행 기록이 없다 —
/// 정돈 분류 호출 안에서 돈다). ponytail: "마지막 실행" — 엔진은 앞 단계가 **이번 주기에** 돌았을 때만 다음 단계를 부르고 워커가 하나라 그 실행이다.
/// 주기 사이로 넘겨야 하면 걸음(walk)이 단계 → 실행 id 를 들고 다닌다.
pub fn step_result(conn: &Connection, ws: &str, step_id: &str) -> AppResult<Vec<String>> {
    let (kind, scope, gid): (String, String, Option<String>) =
        conn.query_row("SELECT kind, scope_json, group_id FROM automations WHERE id=?1", [step_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(dberr)?;
    let rides = matches!(kind.as_str(), "move" | "meta") && rides_tidy(conn, ws, &Value::Object(obj(&scope)))?;
    // 실린 역할 = 같은 그룹의 분류 단계 실행(7차 Z5).
    let classify: Option<String> = match (&gid, rides) {
        (Some(g), true) => conn.query_row("SELECT id FROM automations WHERE group_id=?1 AND kind='tidy' ORDER BY step_no LIMIT 1", [g], |r| r.get(0)).optional().map_err(dberr)?,
        _ => None,
    };
    let (target, is_tidy) = match classify {
        Some(t) => (t, true),
        None => (step_id.to_string(), kind == "tidy"),
    };
    match runs::latest_finished_run(conn, &target)? {
        Some(run) => runs::result_notes(conn, &run, !is_tidy),
        None => Ok(vec![]),
    }
}

/// 따로 도는 역할의 시스템 프롬프트 — 묶음 지침 + 역할 한 줄 + 읽는(범위)·쓰는(옮길 곳) 폴더의 지침(Q17, `run::folder_rules_block`).
fn system_prompt(conn: &Connection, role: &UserRole, guide: Option<&str>) -> String {
    let ids: Vec<String> = role.folders.iter().cloned().chain(role.move_to.iter().map(|(id, _)| id.clone())).collect();
    // 방식 지침 노트(M4) — 옮기기·태그 단계도 읽는다. 카드 칸(옮길 곳·채울 칸)이 [고정 조건]으로 앞선다.
    let fixed: Vec<String> = match (role.kind.as_str(), &role.move_to) {
        ("move", Some((_, n))) => vec![format!("맞는 노트만 「{n}」 폴더로 옮긴다")],
        _ => vec![format!("채울 칸: {}", role.fields.iter().map(|f| field_label(f)).collect::<Vec<_>>().join("·"))],
    };
    format!(
        "{}{}{}{}{}",
        super::load_prompt(BATCH_PROMPT).trim_end(),
        role_block(role),
        agent_note_block(&role.rules.agent_note),
        run::folder_rules_block(conn, "automation", &ids),
        run::guide_block(&fixed, guide)
    )
}

/// 그룹 규칙 "AI 에 늘 함께 줄 말"(Y 계약 agent_note) — 사람 글이라 폴더 지침처럼 시스템 쪽에 들여쓴다. 비면 빈 문자열.
/// 따로 도는 단계(`system_prompt`)와 정돈 분류(정돈 그룹의 규칙, run.rs 가 [역할] 블록 옆에)가 같은 모양을 쓴다.
pub fn agent_note_block(note: &str) -> String {
    let t = note.trim();
    if t.is_empty() {
        return String::new();
    }
    let capped: String = t.chars().take(crate::repo::automation::groups::AGENT_NOTE_MAX).collect();
    format!("

[액션 지침]
사용자가 이 액션에 늘 함께 주는 말이다(위 규칙·출력 형식이 앞선다).
{}
", run::indent_rules(&capped))
}

/// 묶음 프롬프트 끝의 역할 한 줄(정돈의 [역할] 블록과 같은 글 모양).
fn role_block(role: &UserRole) -> String {
    let what = match (role.kind.as_str(), &role.move_to) {
        ("move", Some((_, n))) => format!("옮기기 → {n}"),
        _ => format!("메타 붙이기: {}", role.fields.iter().map(|f| field_label(f)).collect::<Vec<_>>().join("·")),
    };
    let mut s = format!("

[역할]
- {} ({what})
", role.name.trim());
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

    /// Q17 — 따로 도는 역할의 프롬프트에 범위 폴더·옮길 폴더의 지침이 실린다(없는 폴더는 조용히 빠지고, 지침 없는 폴더는 줄이 없다).
    #[test]
    fn standalone_role_prompt_carries_the_scope_and_destination_folder_rules() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = crate::repo::automation::brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        conn.execute("UPDATE folders SET rules='자료 폴더 지침 한 줄' WHERE id=?1", [&material]).unwrap();
        conn.execute("UPDATE folders SET rules='기록 폴더 지침 한 줄' WHERE id=?1", [&record]).unwrap();
        let role = UserRole {
            id: "r".into(),
            key: "r1".into(),
            kind: "meta".into(),
            name: "태그".into(),
            condition: String::new(),
            instruction: String::new(),
            folders: vec![material.clone()],
            tags: vec![],
            move_to: Some((record.clone(), "기록".into())),
            fields: vec!["tags".into()],
            trial_left: 0,
            trigger_kind: "manual".into(),
            trigger: Map::new(),
            model: None,
            rides_tidy: false,
            input_source: "folder".into(),
            conds: vec![],
            rules: Default::default(),
            head_of: None,
            def_hash: String::new(),
            scope_notes: vec![],
            scope_mode: None,
            line: String::new(),
        };
        let sys = system_prompt(&conn, &role, None);
        assert!(sys.contains("[폴더 지침]") && sys.contains("자료 폴더 지침 한 줄") && sys.contains("기록 폴더 지침 한 줄"), "{sys}");
        conn.execute("UPDATE folders SET rules=NULL WHERE id IN (?1, ?2)", [&material, &record]).unwrap();
        assert!(!system_prompt(&conn, &role, None).contains("[폴더 지침]"), "지침이 없으면 블록도 없다");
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
            input_source: "folder".into(),
            conds: vec![],
            rules: Default::default(),
            head_of: None,
            def_hash: String::new(),
            scope_notes: vec![],
            scope_mode: None,
            line: String::new(),
        };
        let b = prompt_block(&[r("r1", "move", "회의록은 기록으로"), r("r2", "meta", "마감 → 날짜")]);
        let (a, z) = (b.find("- r1: 회의록은 기록으로 (옮기기 → 기록)").unwrap(), b.find("- r2: 마감 → 날짜 (메타 붙이기: 태그·날짜)").unwrap());
        assert!(a < z, "순위 순서");
        assert!(b.contains("        회의록이면") && b.contains("\"role\""));
    }

    /// W3 (§3 엔진 확인) — `roles::scope_note_ids` 와 `TIDY_ELIGIBLE_SQL` 은 `sections.ai_origin LIKE 'automation:%'` 노트를 빼지 않는다.
    /// 따라서 같은 폴더에 결과를 두면 되풀이가 생기므로 `passed::check` 의 `nl_loop` (●) 규칙이 이를 차단해야 한다.
    #[test]
    fn ai_origin_notes_remain_in_scope_scan_so_nl_loop_guards_same_folder() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let src = crate::repo::automation::brain::folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        let mat = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='자료' WHERE id=?1", [&mat]).unwrap();

        let ai_mat_note = crate::repo::notes::create(&mut conn, &mat, Some("AI 요약 노트".into()), None).unwrap().note.id;
        conn.execute("UPDATE sections SET ai_origin='automation:summarize' WHERE note_id=?1", [&ai_mat_note]).unwrap();
        let ids = scope_note_ids(&conn, &ws, &[mat.clone()], &[]).unwrap();
        assert!(ids.contains(&ai_mat_note), "일반 폴더 스캔(scope_note_ids)은 sections.ai_origin LIKE 'automation:%' 노트를 거르지 않는다");

        let ai_src_note = crate::repo::notes::create(&mut conn, &src, Some("AI 원천 노트".into()), None).unwrap().note.id;
        conn.execute("UPDATE sections SET ai_origin='automation:report' WHERE note_id=?1", [&ai_src_note]).unwrap();
        let eligible: Vec<String> = conn
            .prepare(&format!("SELECT n.id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE {} AND f.auto_role='source'", crate::repo::automation::brain::TIDY_ELIGIBLE_SQL))
            .unwrap()
            .query_map(rusqlite::params![&ws, "none"], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(eligible.contains(&ai_src_note), "TIDY_ELIGIBLE_SQL 도 sections.ai_origin='automation:%' 를 거르지 않는다");

        // 같은 폴더 결과를 둔 자연어 액션은 시스템 검사 nl_loop (●) 로 차단된다.
        let gid = crate::repo::automation::groups::save_group(
            &conn,
            &crate::repo::automation::groups::GroupInput {
                workspace_id: ws.clone(),
                name: "같은 폴더 루프".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                enabled: false,
                rules: None,
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        let sid = crate::repo::automation::def::save(
            &conn,
            &crate::repo::automation::def::SaveInput {
                workspace_id: ws,
                kind: "move".into(),
                name: "루프".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                scope: json!({ "folders": [mat] }),
                result: json!({ "where": "note_itself", "move_to": { "folders": [mat] } }),
                config: json!({ "line": "「자료」 폴더의 노트를 「자료」 폴더로 옮긴다" }),
                grade_overrides: json!({}),
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        crate::repo::automation::groups::place(&conn, &sid, &gid, Some(0)).unwrap();
        let rep = crate::repo::automation::passed::check(&conn, &gid, "2026-11-13T01:00:00Z").unwrap();
        assert!(rep.issues.iter().any(|i| i.code == "nl_loop"), "{rep:?}");
    }

    /// W1 ④ 그물 — `config.line` 만 다른 동사로 바뀌고 kind·result 는 그대로인 행(다듬기·가져오기·옛 저장 길)은 검사 ● `nl_line_cols_mismatch` — 어느 길로 들어와도 통과본이 못 된다.
    #[test]
    fn line_that_disagrees_with_the_row_columns_fails_the_check() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let mat = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='자료' WHERE id=?1", [&mat]).unwrap();
        let gid = crate::repo::automation::groups::save_group(
            &conn,
            &crate::repo::automation::groups::GroupInput { workspace_id: ws.clone(), name: "그물".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: true, rules: None, ..Default::default() },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        let sid = crate::repo::automation::def::save(
            &conn,
            &crate::repo::automation::def::SaveInput {
                workspace_id: ws.clone(),
                kind: "meta".into(),
                name: "태그 붙이기".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                scope: json!({ "folders": [mat] }),
                instruction: "핵심 키워드만 태그".into(),
                result: json!({ "where": "note_itself" }),
                config: json!({ "fields": ["tags"], "scope_mode": "new", "line": "「자료」 폴더의 노트에 태그를 단다", "verb_word": "단다" }),
                grade_overrides: json!({}),
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        crate::repo::automation::groups::place(&conn, &sid, &gid, Some(0)).unwrap();
        assert!(crate::repo::automation::passed::check(&conn, &gid, "2026-11-13T01:00:00Z").unwrap().ok, "줄과 칸이 맞으면 통과");
        // 줄만 "옮긴다" 로 — kind 는 meta 그대로.
        let cfg = json!({ "fields": ["tags"], "scope_mode": "new", "line": "「자료」 폴더의 노트를 「자료」 폴더로 옮긴다", "verb_word": "옮긴다" });
        conn.execute("UPDATE automations SET config_json=?2 WHERE id=?1", rusqlite::params![sid, cfg.to_string()]).unwrap();
        let rep = crate::repo::automation::passed::check(&conn, &gid, "2026-11-13T02:00:00Z").unwrap();
        assert!(!rep.ok && rep.issues.iter().any(|i| i.code == "nl_line_cols_mismatch" && i.step_id.as_deref() == Some(sid.as_str())), "{rep:?}");
    }

    /// W3 (§1.6 실행이 줄 글을 다시 파싱하지 않음) — 통과 뒤 DB 의 `config.line` 을 다른 동사·폴더로 변조해도
    /// `load_effective` 와 `system_prompt` 는 오직 통과본의 구조 필드만 따른다.
    #[test]
    fn runtime_reads_pinned_structure_and_never_reparses_config_line() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let mat = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='자료' WHERE id=?1", [&mat]).unwrap();
        let gid = crate::repo::automation::groups::save_group(
            &conn,
            &crate::repo::automation::groups::GroupInput {
                workspace_id: ws.clone(),
                name: "고정 액션".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                enabled: true,
                rules: None,
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        let sid = crate::repo::automation::def::save(
            &conn,
            &crate::repo::automation::def::SaveInput {
                workspace_id: ws.clone(),
                kind: "meta".into(),
                name: "태그 붙이기".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                scope: json!({ "folders": [mat] }),
                instruction: "핵심 키워드만 태그".into(),
                result: json!({ "where": "note_itself" }),
                config: json!({
                    "fields": ["tags"],
                    "scope_mode": "new",
                    "line": "「자료」 폴더의 노트에 태그를 단다",
                    "verb_word": "단다"
                }),
                grade_overrides: json!({}),
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        crate::repo::automation::groups::place(&conn, &sid, &gid, Some(0)).unwrap();
        set_enabled(&conn, &sid, true).unwrap();
        assert!(crate::repo::automation::passed::check(&conn, &gid, "2026-11-13T01:00:00Z").unwrap().ok);

        // 실행 전 DB 의 config.line 과 kind 를 다른 동작으로 인위 변조(검사 재통과 없음)
        conn.execute(
            "UPDATE automations SET kind='move', config_json=?2 WHERE id=?1",
            rusqlite::params![sid, json!({ "fields": ["status"], "line": "「위키」 폴더의 노트를 「기록」 폴더로 옮긴다" }).to_string()],
        )
        .unwrap();

        let eff = load_effective(&conn, &ws, true).unwrap();
        let role = eff.iter().find(|r| r.id == sid).unwrap();
        assert_eq!(role.kind, "meta", "런타임은 통과본의 구조 kind 만 따른다");
        assert_eq!(role.folders, vec![mat]);
        assert_eq!(role.fields, vec!["tags"]);
        assert_eq!(role.move_to, None);
        let sys = system_prompt(&conn, role, None);
        let rb = role_block(role);
        assert!(sys.contains("메타 붙이기: 태그") && sys.contains("핵심 키워드만 태그"));
        assert!(!rb.contains("위키") && !rb.contains("옮기기"));
    }
}
