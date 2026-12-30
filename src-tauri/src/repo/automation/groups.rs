// repo/automation/groups.rs — 자동화 그룹(V122, PLAN-2026-11-11 4차 V2). 그룹 = 트리거·켜짐·순서를 가진 실체, `automations` 한 행 = 그 안 단계 하나.
//
// `plan` = 화면이 계산하던 그룹(src/components/brain/roleGroups.ts)을 그대로 옮긴 순수 함수 — 같은 픽스처의 시험이 아래에 있다.
// 단계 순서 = 깊이 우선(부모 먼저) = 화면 줄 순서. 꺼진 자식은 그 아래 사슬째 "직접 실행" 단독 그룹(꺼진 채, GRILL Q7).
// `sync` = 저장된 평평한 칸(after_id·rides·켜짐·rank)에서 그룹을 다시 맞춘다 — 행은 UPDATE 로만 옮기고 **빈 그룹만** 지운다
// (group_id 는 ON DELETE CASCADE — 단계가 든 그룹을 지우면 state·runs·ledger 까지 지워진다).
// V1a(PLAN-2026-11-11 4차 V1) 부터 **저장 그룹이 원천** — `sync` 는 V122 이관만 부른다(읽는 곳은 다시 맞추지 않는다). 새 행의 길(def::save ·
// brain_apply_roles · ensure_definitions · 가져오기)은 `adopt`/`place` 로 그룹을 받고, 그룹은 아래 "V1a" 절의 함수로만 쓴다.
use crate::error::{db as dberr, AppResult};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// 그룹 계산의 입력 한 줄 — 정돈·보고서(내장)와 사용자 역할(옮기기·메타·질문 답변). 사용자 역할은 순위 순서로 준다.
#[derive(Debug, Clone)]
pub struct Node {
    pub id: String,
    /// 내장 줄 열쇠('tidy'·'report'), 사용자 역할은 None.
    pub builtin: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub rides_tidy: bool,
    pub trigger_kind: String,
    pub trigger_json: String,
}

impl Node {
    fn after_id(&self) -> Option<String> {
        serde_json::from_str::<Value>(&self.trigger_json).ok()?.get("after_id")?.as_str().map(str::to_string)
    }
}

/// 계산된 그룹 하나 — `steps` 는 입력 줄 번호(0 = 머리), `split` = 꺼진 자식이 떨어져 나온 "직접 실행" 단독 그룹.
#[derive(Debug, Clone, PartialEq)]
pub struct Planned {
    pub steps: Vec<usize>,
    pub split: bool,
}

struct Planner<'a> {
    nodes: &'a [Node],
    kids: Vec<Vec<usize>>,
    seen: Vec<bool>,
    out: Vec<Planned>,
}

impl Planner<'_> {
    fn walk(&mut self, i: usize, steps: &mut Vec<usize>, splits: &mut Vec<usize>) {
        if self.seen[i] {
            return;
        }
        self.seen[i] = true;
        steps.push(i);
        for k in self.kids[i].clone() {
            if self.seen[k] {
                continue;
            }
            if self.nodes[k].enabled {
                self.walk(k, steps, splits);
            } else {
                splits.push(k); // Q7: 꺼진 단계 → 사슬째 단독 그룹
            }
        }
    }

    fn emit(&mut self, i: usize, split: bool) {
        let (mut steps, mut splits) = (vec![], vec![]);
        self.walk(i, &mut steps, &mut splits);
        if steps.is_empty() {
            return;
        }
        self.out.push(Planned { steps, split });
        for s in splits {
            self.emit(s, true);
        }
    }
}

/// 동결: V122 이관(`migrate_v122`)이 이 함수를 부른다 — 고치면 V121 이하 DB 의 V122 결과가 바뀐다. V1 은 새 함수로 갈라 쓸 것.
/// roleGroups.ts 와 같은 규칙: 정돈(+ 실려 가는 역할 + 그 뒤 사슬) → 사용자 최상위(순위순, + 사슬) → 보고서 → 고리라 어디서도 닿지 않은 역할(최상위).
/// 자식 = 정돈에 실려 감(정돈 줄이 있을 때만) · "완료 후"(앞 역할이 목록에 있고 자기 자신이 아님, 실려 가지 않음). 떨어져 나온 그룹은 원래 그룹 바로 뒤.
pub fn plan(nodes: &[Node]) -> Vec<Planned> {
    let pos = |key: &str| nodes.iter().position(|n| n.builtin.as_deref() == Some(key));
    let (tidy, report) = (pos("tidy"), pos("report"));
    let users: Vec<usize> = (0..nodes.len()).filter(|&i| nodes[i].builtin.is_none()).collect();
    let index: HashMap<&str, usize> = users.iter().map(|&i| (nodes[i].id.as_str(), i)).collect();
    let after_parent = |i: usize| -> Option<usize> {
        let n = &nodes[i];
        if n.rides_tidy || n.trigger_kind != "after" {
            return None;
        }
        n.after_id().filter(|a| *a != n.id).and_then(|a| index.get(a.as_str()).copied())
    };
    let rides_child = |i: usize| tidy.is_some() && nodes[i].rides_tidy;
    let mut kids = vec![vec![]; nodes.len()];
    for &u in &users {
        if rides_child(u) {
            kids[tidy.unwrap()].push(u);
        } else if let Some(p) = after_parent(u) {
            kids[p].push(u);
        }
    }
    let mut p = Planner { nodes, kids, seen: vec![false; nodes.len()], out: vec![] };
    if let Some(t) = tidy {
        p.emit(t, false);
    }
    for &u in &users {
        if !rides_child(u) && after_parent(u).is_none() && !p.seen[u] {
            p.emit(u, false);
        }
    }
    if let Some(r) = report {
        p.emit(r, false);
    }
    for &u in &users {
        if !p.seen[u] {
            p.emit(u, false);
        }
    }
    p.out
}

/// 이 노트북의 그룹 계산 입력 — 내장 줄(정돈·보고서)과 사용자 역할(`roles::list` 와 같은 범위·순서).
fn load_nodes(conn: &Connection, ws: &str) -> AppResult<Vec<Node>> {
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, Option<String>, String, i64, String, String, String)> = {
        let mut stmt = conn
            .prepare(
                "SELECT a.id, a.builtin_key, a.name, s.enabled, a.trigger_kind, a.trigger_json, a.scope_json
                 FROM automations a JOIN automation_state s ON s.automation_id=a.id JOIN automation_kinds k ON k.id=a.kind
                 WHERE a.workspace_id=?1 AND k.surface='brain'
                   AND (a.builtin_key IN ('tidy','report') OR (a.builtin_key IS NULL AND a.kind IN ('move','meta','answer')))
                 ORDER BY a.rank, a.created_at, a.id",
            )
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let mut out = vec![];
    for (id, builtin, name, enabled, trigger_kind, trigger_json, scope) in rows {
        let rides_tidy = builtin.is_none() && crate::automation::roles::rides_tidy(conn, ws, &serde_json::from_str::<Value>(&scope).unwrap_or(Value::Null))?;
        out.push(Node { id, builtin, name, enabled: enabled != 0, rides_tidy, trigger_kind, trigger_json });
    }
    Ok(out)
}

/// 동결: V122 이관(`migrate_v122`)이 이 함수를 부른다 — 고치면 V121 이하 DB 의 V122 결과가 바뀐다. V1 은 새 함수로 갈라 쓸 것.
/// 저장된 칸에서 이 노트북의 그룹을 다시 맞춘다(멱등 — 바뀐 것만 쓴다). 그룹 id 는 같은 머리 단계면 유지(출처 프리셋 칸이 남는다).
/// 머리 = 이름·트리거·켜짐의 원천, 떨어져 나온 그룹은 트리거 'manual'. rank = 화면 순서(정돈 0 … 보고서 뒤).
pub fn sync(conn: &Connection, ws: &str, now: &str) -> AppResult<()> {
    let nodes = load_nodes(conn, ws)?;
    let planned = plan(&nodes);
    let by_head: HashMap<String, String> = {
        let mut stmt = conn.prepare("SELECT id, group_id FROM automations WHERE workspace_id=?1 AND group_id IS NOT NULL AND step_no=0").map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let mut used = HashSet::new();
    for (rank, g) in planned.iter().enumerate() {
        let head = &nodes[g.steps[0]];
        let gid = by_head.get(&head.id).filter(|id| used.insert((*id).clone())).cloned().unwrap_or_else(|| {
            let id = crate::util::new_id();
            used.insert(id.clone());
            id
        });
        let (tk, tj) = if g.split { ("manual", "{}") } else { (head.trigger_kind.as_str(), head.trigger_json.as_str()) };
        conn.execute(
            "INSERT INTO automation_groups(id, workspace_id, name, trigger_kind, trigger_json, rank, enabled, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, trigger_kind=excluded.trigger_kind, trigger_json=excluded.trigger_json, rank=excluded.rank,
               enabled=excluded.enabled, updated_at=excluded.updated_at
             WHERE name IS NOT excluded.name OR trigger_kind IS NOT excluded.trigger_kind OR trigger_json IS NOT excluded.trigger_json
               OR rank IS NOT excluded.rank OR enabled IS NOT excluded.enabled",
            params![gid, ws, head.name, tk, tj, rank as i64, head.enabled as i64, now],
        )
        .map_err(dberr)?;
        for (no, &i) in g.steps.iter().enumerate() {
            conn.execute(
                "UPDATE automations SET group_id=?1, step_no=?2 WHERE id=?3 AND (group_id IS NOT ?1 OR step_no IS NOT ?2)",
                params![gid, no as i64, nodes[i].id],
            )
            .map_err(dberr)?;
        }
    }
    conn.execute("DELETE FROM automation_groups WHERE workspace_id=?1 AND id NOT IN (SELECT group_id FROM automations WHERE group_id IS NOT NULL)", [ws]).map_err(dberr)?;
    Ok(())
}

/// 그룹 한 장(화면·엔진용) — `steps` = 단계 자동화 id, step_no 순서.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub trigger_kind: String,
    pub trigger: Value,
    pub rank: i64,
    pub enabled: bool,
    pub preset_id: Option<String>,
    pub preset_version: Option<i64>,
    pub steps: Vec<String>,
    /// 에이전트 규칙(`rules_json`, Y 계약) — 언제나 네 칸 다(빠진 칸은 기본값, `Rules`). 엔진은 통과 사본의 값(`passed::effective`).
    pub rules: Value,
}

// ── 에이전트 규칙(6차 Y 계약 · GRILL H5 ③) ──────────────────────────────────────────────────────────────
/// 그룹 `rules_json`. 실행 정의라 통과 버전에 든다 — 기본값과 다를 때만 사본에 싣는다(`passed::live_def`): V126 전 사본의 해시가 그대로라 "검사 필요"가 생기지 않는다.
/// 원본 불변은 엔진 상수(설정 아님). 집행 지점 = `roles::run_batch_with`(따로 도는 단계)와 정돈 분류 프롬프트(`roles::prompt_block` 옆, agent_note 만).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rules {
    /// 0 = 끔. 이 날수 안에 사람이 고친 노트는 건너뛴다 — 범위 폴더를 훑는 입력에만(도착으로 온 노트·앞 단계 결과·정돈은 제외, 정착이 "쓰는 중"을 맡는다).
    pub skip_recent_human_days: i64,
    /// 한 단계 실행이 보는 노트 수 상한(넘는 건 다음 실행으로).
    pub max_per_run: i64,
    /// 0 = 끔. 이 단계에서 연속 N번 실패한 노트는 건너뛴다.
    pub skip_after_failures: i64,
    /// 그 그룹 단계의 AI 프롬프트에 붙는 말(≤1000자).
    pub agent_note: String,
    /// 7차 Z4 — 단계 정의가 바뀐 뒤 이미 본(처리한) 노트를 다시 볼까. 기본 끔 = 새로 들어오거나 아직 안 본 노트만(원장은 단계 행 단위).
    /// 켜면 각 단계 실행이 시작할 때 다른 정의 해시로 처리한 원장 줄을 푼다(`runs::release_changed`).
    pub reprocess_on_change: bool,
    /// 이 액션이 읽는 지침 노트 id(2026-11-18 오너: 행동마다가 아니라 카드에 하나 또는 여럿) — 엔진은 `nl_actions::load_guide_body` 한 곳에서 읽는다.
    pub guide_notes: Vec<String>,
}

impl Default for Rules {
    fn default() -> Self {
        Rules { skip_recent_human_days: 7, max_per_run: 50, skip_after_failures: 3, agent_note: String::new(), reprocess_on_change: false, guide_notes: vec![] }
    }
}

pub const AGENT_NOTE_MAX: usize = 1000;
/// 카드 하나의 지침 문서 수 상한 — 본문은 합쳐서 `run::BODY_CAP` 안에 든다.
pub const GUIDE_NOTES_MAX: usize = 5;

impl Rules {
    /// 저장 관문 — 모르는 칸·범위 밖은 거부. 빠진 칸은 `base`(지금 값 또는 기본값) 그대로.
    pub fn parse(v: &Value, base: &Rules) -> Result<Rules, String> {
        let o = v.as_object().ok_or("rules must be an object")?;
        if let Some(k) = o.keys().find(|k| !["skip_recent_human_days", "max_per_run", "skip_after_failures", "agent_note", "reprocess_on_change", "guide_notes"].contains(&k.as_str())) {
            return Err(format!("rules.{k} is not a rule"));
        }
        let int = |k: &str, lo: i64, hi: i64, cur: i64| -> Result<i64, String> {
            match o.get(k) {
                None => Ok(cur),
                Some(x) => x.as_i64().filter(|n| (lo..=hi).contains(n)).ok_or(format!("rules.{k} must be {lo}..={hi}")),
            }
        };
        let agent_note = match o.get("agent_note") {
            None => base.agent_note.clone(),
            Some(x) => {
                let t = x.as_str().ok_or("rules.agent_note must be text")?.trim().to_string();
                if t.chars().count() > AGENT_NOTE_MAX {
                    return Err(format!("rules.agent_note must be at most {AGENT_NOTE_MAX} characters"));
                }
                t
            }
        };
        let reprocess_on_change = match o.get("reprocess_on_change") {
            None => base.reprocess_on_change,
            Some(x) => x.as_bool().ok_or("rules.reprocess_on_change must be true or false")?,
        };
        let guide_notes = match o.get("guide_notes") {
            None => base.guide_notes.clone(),
            Some(x) => {
                let mut out: Vec<String> = vec![];
                for id in x.as_array().ok_or("rules.guide_notes must be a list")? {
                    let id = id.as_str().ok_or("rules.guide_notes must be note ids")?.trim();
                    if !id.is_empty() && !out.iter().any(|o| o == id) {
                        out.push(id.to_string());
                    }
                }
                if out.len() > GUIDE_NOTES_MAX {
                    return Err(format!("rules.guide_notes must be at most {GUIDE_NOTES_MAX}"));
                }
                out
            }
        };
        Ok(Rules {
            skip_recent_human_days: int("skip_recent_human_days", 0, 365, base.skip_recent_human_days)?,
            max_per_run: int("max_per_run", 1, 500, base.max_per_run)?,
            skip_after_failures: int("skip_after_failures", 0, 10, base.skip_after_failures)?,
            agent_note,
            reprocess_on_change,
            guide_notes,
        })
    }

    /// 읽기 쪽(DB·사본) — 틀린 칸은 기본값(관문을 지난 값만 저장되므로 이관된 옛 값뿐).
    pub fn lenient(v: Option<&Value>) -> Rules {
        let d = Rules::default();
        let Some(o) = v.and_then(Value::as_object) else { return d };
        let mut r = d.clone();
        for (k, slot, lo, hi) in [("skip_recent_human_days", &mut r.skip_recent_human_days, 0, 365), ("max_per_run", &mut r.max_per_run, 1, 500), ("skip_after_failures", &mut r.skip_after_failures, 0, 10)] {
            if let Some(n) = o.get(k).and_then(Value::as_i64).filter(|n| (lo..=hi).contains(n)) {
                *slot = n;
            }
        }
        if let Some(t) = o.get("agent_note").and_then(Value::as_str) {
            r.agent_note = t.chars().take(AGENT_NOTE_MAX).collect();
        }
        r.reprocess_on_change = o.get("reprocess_on_change").and_then(Value::as_bool).unwrap_or(false);
        r.guide_notes = o.get("guide_notes").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).take(GUIDE_NOTES_MAX).collect()).unwrap_or_default();
        r
    }

    /// `reprocess_on_change` 는 켜졌을 때만 싣는다 — 7차 전 사본(네 칸)의 해시가 그대로라 규칙을 고친 그룹도 "검사 필요"가 되지 않는다.
    pub fn to_value(&self) -> Value {
        let mut v = serde_json::json!({
            "skip_recent_human_days": self.skip_recent_human_days,
            "max_per_run": self.max_per_run,
            "skip_after_failures": self.skip_after_failures,
            "agent_note": self.agent_note,
        });
        if self.reprocess_on_change {
            v["reprocess_on_change"] = Value::Bool(true);
        }
        // 지침 문서도 있을 때만 — 지침 없는 그룹의 사본 해시가 그대로다.
        if !self.guide_notes.is_empty() {
            v["guide_notes"] = serde_json::json!(self.guide_notes);
        }
        v
    }
}

/// `rules_json` 칸이 있는 스키마인가(V126) — V122~V125 이관 안에서 도는 호출자(`list`·`passed::def_of`)가 옛 스키마에서 깨지지 않게.
pub(crate) fn has_rules(conn: &Connection) -> AppResult<bool> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM pragma_table_info('automation_groups') WHERE name='rules_json')", [], |r| r.get(0)).map_err(dberr)
}

/// 그룹 하나의 지금 규칙(DB 값, 빠진 칸 기본값).
pub fn rules_of(conn: &Connection, gid: &str) -> AppResult<Rules> {
    use rusqlite::OptionalExtension;
    if !has_rules(conn)? {
        return Ok(Rules::default());
    }
    let raw: Option<String> = conn.query_row("SELECT rules_json FROM automation_groups WHERE id=?1", [gid], |r| r.get(0)).optional().map_err(dberr)?;
    Ok(Rules::lenient(raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()).as_ref()))
}

/// 이 노트북의 그룹, rank 순서. 부르는 쪽이 먼저 `sync` 한다.
pub fn list(conn: &Connection, ws: &str) -> AppResult<Vec<Group>> {
    let rules_col = if has_rules(conn)? { "rules_json" } else { "'{}'" };
    let mut stmt = conn
        .prepare(&format!("SELECT id, name, trigger_kind, trigger_json, rank, enabled, preset_id, preset_version, {rules_col} FROM automation_groups WHERE workspace_id=?1 ORDER BY rank, created_at, id"))
        .map_err(dberr)?;
    let mut groups: Vec<Group> = stmt
        .query_map([ws], |r| {
            Ok(Group {
                id: r.get(0)?,
                name: r.get(1)?,
                trigger_kind: r.get(2)?,
                trigger: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or_else(|_| serde_json::json!({})),
                rank: r.get(4)?,
                enabled: r.get::<_, i64>(5)? != 0,
                preset_id: r.get(6)?,
                preset_version: r.get(7)?,
                steps: vec![],
                rules: Rules::lenient(serde_json::from_str::<Value>(&r.get::<_, String>(8)?).ok().as_ref()).to_value(),
            })
        })
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let mut stmt = conn.prepare("SELECT group_id, id FROM automations WHERE workspace_id=?1 AND group_id IS NOT NULL ORDER BY step_no, id").map_err(dberr)?;
    let members: Vec<(String, String)> = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    let at: HashMap<String, usize> = groups.iter().enumerate().map(|(i, g)| (g.id.clone(), i)).collect();
    for (gid, id) in members {
        if let Some(&i) = at.get(&gid) {
            groups[i].steps.push(id);
        }
    }
    Ok(groups)
}

/// 이 행이 머리인 그룹의 켜짐 — 머리가 아니거나 그룹 밖이면 None(부르는 쪽이 행 켜짐으로 떨어진다).
pub fn head_enabled(conn: &Connection, automation_id: &str) -> AppResult<Option<bool>> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT g.enabled FROM automations a JOIN automation_groups g ON g.id=a.group_id WHERE a.id=?1 AND a.step_no=0",
        [automation_id],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map(|v| v.map(|e| e != 0))
    .map_err(dberr)
}

// ── V1a: 저장 그룹이 원천(PLAN-2026-11-11 4차 V1) ─────────────────────────────────────────────────────────────
// 위 `plan`·`sync` 는 V122 이관 전용으로 동결 — 읽는 곳(목록·전체 실행·엔진)은 더 이상 다시 맞추지 않는다. 그룹은 아래 함수로만 쓴다.
// 불변식: ① 그룹에 드는 행(`GROUPED`) 은 언제나 그룹이 있다(새 행의 모든 길이 `adopt`/`place` 를 지난다) · ② step_no 는 0 부터 빈틈없이 ·
// ③ 머리(step 0) 행의 `automation_state.enabled` = 그룹 켜짐(`set_enabled` 가 함께 쓴다 — 엔진의 행 켜짐 검사가 그대로 맞는다), 머리 아닌 단계의 행 켜짐 0 =
// 내부 보류(화면은 노출하지 않는다) · ④ 정돈에 실려 가는 역할(범위가 전부 원천, `roles::rides_tidy`)은 정돈 그룹에만 · ⑤ 내장 단계(정돈·보고서)는 자기 그룹의 step 0,
// 보고서 그룹엔 다른 단계가 들지 않는다 · ⑥ 질문 답변 역할은 자기 그룹의 머리(엔진이 머리 답변만 예약한다).
// "실려 감"은 여전히 범위가 정한다(실행 불변) — ④ 가 그룹 자리와 실행을 같게 묶는다. 폴더 역할을 바꿔 범위의 실림이 뒤집히면 자리는 다음 저장까지 낡는다(보고서 위험).

/// 그룹에 드는 행 — brain 단계 유형 전부(분류·위키 가꾸기·위키 점검·보고서·옮기기·메타·요약·다시쓰기·질문 답변). 수집 행은 그룹 밖(자기 스레드가 예약). 7차: 출신(builtin_key)과 무관.
const GROUPED: &str = "(a.kind IN ('tidy','wiki','lint','report','move','meta','summarize','rewrite','answer'))";

/// 그룹 트리거 허용값(표 CHECK 와 같다). `after` = `{ after_group_id }`(다른 **그룹** 이 끝나면).
pub const TRIGGERS: [&str; 4] = ["arrive", "repeat", "after", "manual"];

fn invalid(cmd: &str, msg: impl Into<String>) -> crate::error::AppError {
    crate::error::AppError::Validation(format!("{cmd}: {}", msg.into()))
}

/// 그룹 표가 있는 스키마인가 — V122 이전 스키마에서 도는 호출자(V121 이관의 `ensure_definitions`, 옛 스키마 시험)를 위해서만.
/// ponytail: 열 하나 조회 — 새 행마다 한 번이라 싸다. 옛 스키마 호출자가 사라지면 걷어낸다.
pub(crate) fn has_groups(conn: &Connection) -> AppResult<bool> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM pragma_table_info('automations') WHERE name='group_id')", [], |r| r.get(0)).map_err(dberr)
}

/// 그룹의 노트북 — 없으면 NOT_FOUND.
pub fn group_ws(conn: &Connection, gid: &str) -> AppResult<String> {
    use rusqlite::OptionalExtension;
    conn.query_row("SELECT workspace_id FROM automation_groups WHERE id=?1", [gid], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| crate::error::AppError::NotFound(format!("automation group not found: {gid}")))
}

/// 그룹 단계 id, step_no 순서.
fn steps_of(conn: &Connection, gid: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT id FROM automations WHERE group_id=?1 ORDER BY step_no, id").map_err(dberr)?;
    let rows = stmt.query_map([gid], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 이 노트북에서 `kind` 단계(예: 분류 'tidy')가 처음 나오는 그룹 — 그룹 순서·단계 순서로 첫 번째. 7차: 출신(builtin_key)이 아니라 유형으로 찾는다
/// (기본 카드를 지우고 새로 만들어도 같은 길). 없으면 None.
pub fn kind_group(conn: &Connection, ws: &str, kind: &str) -> AppResult<Option<String>> {
    use rusqlite::OptionalExtension;
    Ok(conn
        .query_row(
            "SELECT a.group_id FROM automations a JOIN automation_groups g ON g.id=a.group_id WHERE a.workspace_id=?1 AND a.kind=?2 ORDER BY g.rank, g.id, a.step_no LIMIT 1",
            params![ws, kind],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(dberr)?
        .flatten())
}

/// 그룹에 `kind` 단계가 있나.
pub fn group_has_kind(conn: &Connection, gid: &str, kind: &str) -> AppResult<bool> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM automations WHERE group_id=?1 AND kind=?2)", params![gid, kind], |r| r.get(0)).map_err(dberr)
}

/// 순서대로 다시 번호(0..) — 머리 행의 켜짐을 그룹 켜짐에 맞춘다(불변식 ③). 머리에서 밀려난 행은 보류가 아니라 켜짐(그룹이 스위치) —
/// 안 풀면 꺼진 그룹의 옛 머리가 머리 아닌 단계로 내려가며 조용히 보류된다.
fn write_order(conn: &Connection, gid: &str, ids: &[String]) -> AppResult<()> {
    use rusqlite::OptionalExtension;
    let old_head: Option<String> = conn.query_row("SELECT id FROM automations WHERE group_id=?1 AND step_no=0", [gid], |r| r.get(0)).optional().map_err(dberr)?;
    if let Some(old) = old_head.filter(|o| ids.first() != Some(o) && ids.contains(o)) {
        conn.execute("UPDATE automation_state SET enabled=1 WHERE automation_id=?1", [&old]).map_err(dberr)?;
    }
    for (no, id) in ids.iter().enumerate() {
        conn.execute("UPDATE automations SET group_id=?1, step_no=?2 WHERE id=?3 AND (group_id IS NOT ?1 OR step_no IS NOT ?2)", params![gid, no as i64, id]).map_err(dberr)?;
    }
    conn.execute(
        "UPDATE automation_state SET enabled=(SELECT enabled FROM automation_groups WHERE id=?1)
         WHERE automation_id=(SELECT id FROM automations WHERE group_id=?1 AND step_no=0)",
        [gid],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 빈틈없이 다시 번호 — 단계가 하나도 없으면 그룹을 지운다(빈 그룹이라 CASCADE 로 사라지는 행이 없다). 반환: 지웠나.
pub fn compact(conn: &Connection, gid: &str) -> AppResult<bool> {
    let ids = steps_of(conn, gid)?;
    if ids.is_empty() {
        // 다른 그룹이 "이 그룹 끝나면"으로 달려 있으면 빈 채로 둔다(지우면 그 그룹이 조용히 영영 안 돈다 — `delete_group` 이 거부하는 것과 같은 경우).
        let referenced: bool = conn
            .query_row("SELECT EXISTS (SELECT 1 FROM automation_groups WHERE trigger_kind='after' AND json_extract(trigger_json,'$.after_group_id')=?1)", [gid], |r| r.get(0))
            .map_err(dberr)?;
        if referenced {
            return Ok(false);
        }
        conn.execute("DELETE FROM automation_groups WHERE id=?1", [gid]).map_err(dberr)?;
        return Ok(true);
    }
    write_order(conn, gid, &ids)?;
    Ok(false)
}

/// 새 그룹 순위 — `front` 면 맨 앞, 아니면 맨 뒤. 단 맨 뒤 그룹의 머리가 보고서면 그 앞에 끼운다(보고서가 하루 일을 모으는 자리 — 7차에도 기본 순서만, 끌어 바꿀 수 있다).
fn new_rank(conn: &Connection, ws: &str, front: bool) -> AppResult<i64> {
    let (min, max): (Option<i64>, Option<i64>) = conn.query_row("SELECT MIN(rank), MAX(rank) FROM automation_groups WHERE workspace_id=?1", [ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?;
    if front {
        return Ok(min.map_or(0, |m| m - 1));
    }
    let Some(max) = max else { return Ok(0) };
    use rusqlite::OptionalExtension;
    let last_report: Option<(String, i64)> = conn
        .query_row(
            "SELECT g.id, g.rank FROM automation_groups g JOIN automations a ON a.group_id=g.id AND a.step_no=0 AND a.kind='report' WHERE g.workspace_id=?1 AND g.rank=?2 LIMIT 1",
            params![ws, max],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(dberr)?;
    if let Some((report, r)) = last_report {
        let others_after: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM automation_groups WHERE workspace_id=?1 AND id<>?2 AND rank>=?3)", params![ws, report, r], |r| r.get(0)).map_err(dberr)?;
        if !others_after {
            conn.execute("UPDATE automation_groups SET rank=rank+1 WHERE id=?1", [&report]).map_err(dberr)?;
            return Ok(r);
        }
    }
    Ok(max + 1)
}

/// 기본 세트의 그룹 하나(`def::seed_defaults`) — 꺼진 채, 반복 트리거. 정돈은 맨 앞, 그 밖은 맨 뒤.
pub(crate) fn insert_seed_group(conn: &Connection, ws: &str, name: &str, repeat: &str, front: bool, now: &str) -> AppResult<String> {
    let rank = new_rank(conn, ws, front)?;
    insert_group(conn, ws, name, "repeat", repeat, false, rank, now)
}

fn insert_group(conn: &Connection, ws: &str, name: &str, tk: &str, tj: &str, enabled: bool, rank: i64, now: &str) -> AppResult<String> {
    let id = crate::util::new_id();
    conn.execute(
        "INSERT INTO automation_groups(id, workspace_id, name, trigger_kind, trigger_json, rank, enabled, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![id, ws, name, tk, tj, rank, enabled as i64, now],
    )
    .map_err(dberr)?;
    Ok(id)
}

/// 그룹 켜짐 = 그 단계들의 유일한 스위치. 머리 행의 켜짐도 함께 쓴다(불변식 ③ — 엔진·[지금 실행] 이 행 켜짐을 본다).
pub fn set_enabled(conn: &Connection, gid: &str, on: bool) -> AppResult<()> {
    conn.execute("UPDATE automation_groups SET enabled=?2 WHERE id=?1 AND enabled IS NOT ?2", params![gid, on as i64]).map_err(dberr)?;
    conn.execute("UPDATE automation_state SET enabled=?2 WHERE automation_id=(SELECT id FROM automations WHERE group_id=?1 AND step_no=0)", params![gid, on as i64]).map_err(dberr)?;
    Ok(())
}

/// 그룹이 없는 행 하나에 자리를 준다(새 행의 길 — `def::save`·`ensure_definitions`·가져오기). 그룹에 드는 행이 아니거나 이미 그룹이 있으면 그대로.
/// 자리 = 이관과 같은 규칙을 그 행 하나에: 정돈 → 맨 앞 새 그룹 · 보고서 → 맨 뒤 새 그룹 · 실려 가는 역할 → 정돈 그룹 끝 · "완료 후"(앞 역할이 그룹에 있음) → 그 그룹 끝 ·
/// 나머지 → 새 그룹(이름·트리거·켜짐 = 행). ponytail: 평평한 칸(after_id·범위)에서 자리를 읽는 다리 — V1b 화면이 `group_id` 를 주면 이 길을 안 지난다.
/// 고칠 때(행이 이미 그룹에 있음)는 다시 놓지 않는다 — 옛 표(RolesCard)에서 트리거·after 를 고쳐도 그룹은 그대로다(V1b 가 같이 나간다).
pub fn adopt(conn: &Connection, id: &str, now: &str) -> AppResult<()> {
    use rusqlite::OptionalExtension;
    if !has_groups(conn)? {
        return Ok(());
    }
    #[allow(clippy::type_complexity)]
    let row: Option<(String, String, String, String, String, String, i64)> = conn
        .query_row(
            &format!(
                "SELECT a.workspace_id, a.kind, a.name, a.trigger_kind, a.trigger_json, a.scope_json, COALESCE(s.enabled, 0)
                 FROM automations a LEFT JOIN automation_state s ON s.automation_id=a.id JOIN automation_kinds k ON k.id=a.kind
                 WHERE a.id=?1 AND a.group_id IS NULL AND k.surface='brain' AND {GROUPED}"
            ),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()
        .map_err(dberr)?;
    let Some((ws, kind, name, tk, tj, scope, enabled)) = row else { return Ok(()) };
    let append = |gid: &str| -> AppResult<()> {
        let mut ids = steps_of(conn, gid)?;
        ids.push(id.to_string());
        write_order(conn, gid, &ids)
    };
    if matches!(kind.as_str(), "move" | "meta") {
        // 원천 범위 옮기기·메타 = 분류 단계에 실려 간다(같은 그룹, 7차 Z5).
        let rides = crate::automation::roles::rides_tidy(conn, &ws, &serde_json::from_str::<Value>(&scope).unwrap_or(Value::Null))?;
        if let Some(tidy) = kind_group(conn, &ws, "tidy")?.filter(|_| rides) {
            return append(&tidy);
        }
        let parent = (tk == "after").then(|| serde_json::from_str::<Value>(&tj).ok()?.get("after_id")?.as_str().map(str::to_string)).flatten().filter(|p| p != id);
        let parent_group: Option<String> = match parent {
            Some(p) => conn.query_row("SELECT group_id FROM automations WHERE id=?1 AND workspace_id=?2", params![p, ws], |r| r.get::<_, Option<String>>(0)).optional().map_err(dberr)?.flatten(),
            None => None,
        };
        if let Some(g) = parent_group {
            return append(&g);
        }
    }
    // 그룹 트리거 = 행 트리거(옛 평평한 칸) — 행의 'after'(after_id = 행)·원천 'arrive' 는 그룹 트리거의 뜻이 아니라 'manual'.
    let (tk, tj) = if tk == "after" || (tk == "arrive" && kind == "tidy") { ("manual".to_string(), "{}".to_string()) } else { (tk, tj) };
    let rank = new_rank(conn, &ws, kind == "tidy")?;
    let gid = insert_group(conn, &ws, &name, &tk, &tj, enabled != 0, rank, now)?;
    write_order(conn, &gid, &[id.to_string()])?;
    Ok(())
}

/// 노트북의 그룹 없는 행 전부에 `adopt`(순위 순서) — 가져오기 복원 뒤 남은 어긋남을 메운다.
pub fn adopt_orphans(conn: &Connection, ws: &str, now: &str) -> AppResult<usize> {
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT a.id FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id=?1 AND a.group_id IS NULL AND k.surface='brain' AND {GROUPED}
                 ORDER BY a.kind='tidy' DESC, a.kind='report', a.rank, a.created_at, a.id"
            ))
            .map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    for id in &ids {
        adopt(conn, id, now)?;
    }
    Ok(ids.len())
}

/// 단계 옮기기(`automation_step_move` · `automation_save` 의 group_id) — 같은 그룹 안 순서 바꾸기 또는 다른 그룹으로. 양쪽 다 빈틈없이 다시 번호.
/// `step_no` None = 이미 그 그룹이면 제자리, 아니면 끝. 범위 밖 번호는 끝(또는 내장 그룹이면 1)으로 붙인다. 반환: 비어서 지운 원래 그룹 id.
pub fn place(conn: &Connection, id: &str, gid: &str, step_no: Option<i64>) -> AppResult<Option<String>> {
    use rusqlite::OptionalExtension;
    const CMD: &str = "automation_step_move";
    let row: Option<(String, String, Option<String>, String, i64)> = conn
        .query_row(
            &format!("SELECT a.workspace_id, a.kind, a.group_id, a.scope_json, a.step_no FROM automations a WHERE a.id=?1 AND {GROUPED}"),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(dberr)?;
    let (ws, kind, from, _scope, cur_no) = row.ok_or_else(|| crate::error::AppError::NotFound(format!("automation step not found: {id}")))?;
    if group_ws(conn, gid)? != ws {
        return Err(invalid(CMD, "the action belongs to another notebook"));
    }
    let same = from.as_deref() == Some(gid);
    if kind == "answer" && !(same && step_no.is_none_or(|n| n == 0) && cur_no == 0) {
        return Err(invalid(CMD, "an answer role runs as its own action and cannot be moved into another one"));
    }
    // 질문 답변이 머리인 그룹도 머리 자리(0)는 그 답변 것(불변식 ⑥ — 밀려나면 다시는 예약되지 않는다).
    let answer_head: bool = conn
        .query_row("SELECT EXISTS (SELECT 1 FROM automations WHERE group_id=?1 AND step_no=0 AND kind='answer' AND id<>?2)", params![gid, id], |r| r.get(0))
        .map_err(dberr)?;
    // 원천 범위 옮기기·메타가 분류 단계 없는 그룹에 놓이는 것은 [검사]가 막는다(`riding_without_classify`) — 옮기기 자체는 자유(7차 오너 피드백).
    let mut ids = steps_of(conn, gid)?;
    if same && step_no.is_none() {
        return Ok(None);
    }
    ids.retain(|x| x != id);
    let min = if answer_head { 1 } else { 0 };
    let at = step_no.unwrap_or(ids.len() as i64).clamp(min, ids.len() as i64) as usize;
    ids.insert(at, id.to_string());
    // 머리가 아니게 된 행은 보류를 풀고(그룹이 스위치), 머리가 된 행은 그룹 켜짐을 받는다(write_order).
    if at > 0 {
        conn.execute("UPDATE automation_state SET enabled=1 WHERE automation_id=?1", [id]).map_err(dberr)?;
    }
    write_order(conn, gid, &ids)?;
    match from.filter(|f| f != gid) {
        Some(f) => Ok(compact(conn, &f)?.then_some(f)),
        None => Ok(None),
    }
}

/// `automation_group_save` 입력.
#[derive(Debug, Clone, Default)]
pub struct GroupInput {
    pub workspace_id: String,
    pub group_id: Option<String>,
    pub name: String,
    pub trigger_kind: String,
    pub trigger: Value,
    pub enabled: bool,
    /// 에이전트 규칙 — None = 그대로(새 그룹은 기본값). 준 칸만 바뀐다(`Rules::parse`).
    pub rules: Option<Value>,
}

/// 도착 트리거의 노트 변화 종류(X2) — 없으면 `new`(지금 동작).
pub const ARRIVE_EVENTS: [&str; 5] = ["new", "edit", "tag", "status", "moved"];
/// 다른 그룹 끝나면의 결과 조건(X2) — 없으면 `ok`(지금 동작). `fail` = 앞 액션이 failed·partial.
pub const AFTER_ON: [&str; 3] = ["done", "ok", "fail"];

/// 사용자 그룹 트리거의 모양(X2 계약) — 저장(`save_group`)과 [검사](`passed::check`)가 이 한 곳을 지난다. 순환(after)은 저장이 따로 본다(검사는 `trigger_cycle` 규칙).
/// repeat = `def::validate_repeat` · arrive = `{event?, folder?: 이 노트북 폴더 id, settle_min?: 0..=1440, count?: 2..=500}` ·
/// after = `{after_group_id: 이 노트북의 다른 그룹, on?: done|ok|fail}`. 반환 Err = 사람이 읽는 이유(커맨드 접두는 부르는 쪽).
pub fn validate_trigger(conn: &Connection, ws: &str, group_id: Option<&str>, kind: &str, trigger: &Value) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    let t = trigger.as_object().ok_or("trigger must be an object")?;
    let db = |e: rusqlite::Error| e.to_string();
    match kind {
        "repeat" => crate::repo::automation::def::validate_repeat(trigger).map_err(|_| {
            "a repeating action needs trigger.rrule, trigger.start (YYYY-MM-DD) and one of trigger.time (HH:MM), trigger.times ([HH:MM], 1..=24) or trigger.interval_hours (1..=23); trigger.quiet is true/false".to_string()
        })?,
        "arrive" => {
            if t.get("settle_min").is_some_and(|m| !m.as_i64().is_some_and(|m| (0..=1440).contains(&m))) {
                return Err("trigger.settle_min must be 0..=1440".into());
            }
            if t.get("event").is_some_and(|e| !e.as_str().is_some_and(|e| ARRIVE_EVENTS.contains(&e))) {
                return Err(format!("trigger.event must be one of {ARRIVE_EVENTS:?}"));
            }
            if t.get("count").is_some_and(|c| !c.as_i64().is_some_and(|c| (2..=500).contains(&c))) {
                return Err("trigger.count must be 2..=500".into());
            }
            if let Some(f) = t.get("folder") {
                let f = f.as_str().ok_or("trigger.folder must be a folder id")?;
                let mine = conn.query_row("SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2", params![f, ws], |_| Ok(())).optional().map_err(db)?.is_some();
                if !mine {
                    return Err("trigger.folder must be a folder of this notebook".into());
                }
            }
        }
        "after" => {
            let prev = t.get("after_group_id").and_then(Value::as_str).ok_or("trigger.after_group_id is required for 'after'")?;
            if group_id == Some(prev) {
                return Err("actions form a cycle: an action cannot run after itself".into());
            }
            if conn.query_row("SELECT workspace_id FROM automation_groups WHERE id=?1", [prev], |r| r.get::<_, String>(0)).optional().map_err(db)?.as_deref() != Some(ws) {
                return Err("trigger.after_group_id must be an action in this notebook".into());
            }
            if t.get("on").is_some_and(|o| !o.as_str().is_some_and(|o| AFTER_ON.contains(&o))) {
                return Err(format!("trigger.on must be one of {AFTER_ON:?}"));
            }
        }
        _ => {}
    }
    Ok(())
}

/// 그룹 만들기·고치기. 트리거 검사: `validate_trigger`(X2 계약) · after 는 순환 거부 · 질문 답변이 머리면 repeat·manual 만.
/// 7차 Z3: 기본 정돈·보고서의 실행 시각도 이 그룹 트리거가 소유한다(설정 `brain_tidy_*`·`brain_report_*` 은 V127 이 옮기고 은퇴). 반환: 그룹 id.
pub fn save_group(conn: &Connection, inp: &GroupInput, now: &str) -> AppResult<String> {
    use rusqlite::OptionalExtension;
    const CMD: &str = "automation_group_save";
    let ws_exists = conn.query_row("SELECT 1 FROM workspaces WHERE id=?1", [&inp.workspace_id], |_| Ok(())).optional().map_err(dberr)?.is_some();
    if !ws_exists {
        return Err(crate::error::AppError::NotFound(format!("workspace not found: {}", inp.workspace_id)));
    }
    let name = inp.name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(invalid(CMD, "name must be 1..=200 characters"));
    }
    if !TRIGGERS.contains(&inp.trigger_kind.as_str()) {
        return Err(invalid(CMD, format!("trigger_kind must be one of {TRIGGERS:?}")));
    }
    inp.trigger.as_object().ok_or_else(|| invalid(CMD, "trigger must be an object"))?;
    if let Some(gid) = &inp.group_id {
        if group_ws(conn, gid)? != inp.workspace_id {
            return Err(invalid(CMD, "the action belongs to another notebook"));
        }
        let head_kind: Option<String> = conn.query_row("SELECT kind FROM automations WHERE group_id=?1 AND step_no=0", [gid], |r| r.get(0)).optional().map_err(dberr)?;
        if head_kind.as_deref() == Some("answer") && !matches!(inp.trigger_kind.as_str(), "repeat" | "manual") {
            return Err(invalid(CMD, "an answer action runs on a schedule or by hand"));
        }
    }
    // 트리거 모양·"끝나면" 사슬 순환은 [검사]가 판정한다(7차 오너 피드백 "편집은 자유" — passed::check 의 gate·trigger_cycle). 예약은 통과 버전만 쓴다.
    let rules = match &inp.rules {
        None => None,
        Some(v) => {
            let base = match &inp.group_id {
                Some(gid) => rules_of(conn, gid)?,
                None => Rules::default(),
            };
            let r = Rules::parse(v, &base).map_err(|m| invalid(CMD, m))?;
            super::passed::refuse_untrusted_guides(conn, inp.group_id.as_deref(), &r.guide_notes)?;
            Some(r)
        }
    };
    // 가져오기 빈칸 표(`trigger.missing_folder`)는 지켜볼 폴더를 고르면 지운다(`def::clear_missing` 과 같은 이유).
    let mut trigger_v = inp.trigger.clone();
    if trigger_v.get("folder").is_some() {
        if let Some(o) = trigger_v.as_object_mut() {
            o.remove("missing_folder");
        }
    }
    let tj = trigger_v.to_string();
    let was_on: bool = match &inp.group_id {
        Some(gid) => conn.query_row("SELECT enabled FROM automation_groups WHERE id=?1", [gid], |r| r.get::<_, i64>(0)).map_err(dberr)? != 0,
        None => false,
    };
    let gid = match &inp.group_id {
        Some(gid) => {
            conn.execute(
                "UPDATE automation_groups SET name=?2, trigger_kind=?3, trigger_json=?4, updated_at=?5 WHERE id=?1",
                params![gid, name, inp.trigger_kind, tj, now],
            )
            .map_err(dberr)?;
            gid.clone()
        }
        None => {
            let rank = new_rank(conn, &inp.workspace_id, false)?;
            insert_group(conn, &inp.workspace_id, name, &inp.trigger_kind, &tj, inp.enabled, rank, now)?
        }
    };
    if let Some(r) = rules {
        conn.execute("UPDATE automation_groups SET rules_json=?2 WHERE id=?1", params![gid, r.to_value().to_string()]).map_err(dberr)?;
    }
    // 꺼진 그룹을 켤 때 폴더 왕복만 다시 본다(새 그룹은 단계가 없어 왕복이 없다). ponytail: 이름·트리거는 위에서 이미 썼다 — 거절이면 켜짐만 그대로(커맨드 층 트랜잭션이 없으면 남는다).
    if inp.enabled && inp.group_id.is_some() && !was_on {
        super::passed::refuse_ping_pong_on_enable(conn, &gid)?;
    }
    set_enabled(conn, &gid, inp.enabled)?;
    Ok(gid)
}

/// 그룹 순서(끌어서 놓기) — 받은 순서대로 rank 0, 1, 2…(이 노트북의 그룹만, 빠진 그룹은 그대로).
pub fn reorder(conn: &Connection, ws: &str, ids: &[String]) -> AppResult<()> {
    for (i, id) in ids.iter().enumerate() {
        conn.execute("UPDATE automation_groups SET rank=?1 WHERE id=?2 AND workspace_id=?3", params![i as i64, id, ws]).map_err(dberr)?;
    }
    Ok(())
}

/// 그룹 지우기 — 단계 행까지(그 행의 상태·실행 기록·원장은 FK 로 함께). 내장 단계가 든 그룹 · 다른 그룹이 이 그룹 뒤에 달림 → 거부.
/// 대기 중인 시험 운행 제안은 dismissed. 반환: 지운 단계 id(step_no 순서).
pub fn delete_group(conn: &Connection, gid: &str) -> AppResult<Vec<String>> {
    group_ws(conn, gid)?; // 없는 그룹 = NOT_FOUND
    // 뒤에 달린 그룹이 있어도 지운다(7차 오너 피드백 "등록한 걸 못 지움") — 그 그룹은 [검사]에서 "after_group_id must be an action in this notebook"(gate)로 걸린다.
    // 예약은 통과 사본으로 돌므로 앞 그룹이 사라진 "끝나면" 그룹은 다시 검사할 때까지 돌 차례가 오지 않는다(walk_groups: 앞 그룹 결과가 없다).
    let ids = steps_of(conn, gid)?;
    for id in &ids {
        conn.execute(
            "UPDATE suggestions SET status='dismissed', updated_at=?1 WHERE kind=?2 AND status='pending' AND json_extract(payload,'$.automation_id')=?3",
            params![crate::util::now_iso(), crate::automation::roles::KIND_ROLE_TRIAL, id],
        )
        .map_err(dberr)?;
    }
    conn.execute("DELETE FROM automations WHERE group_id=?1", [gid]).map_err(dberr)?;
    conn.execute("DELETE FROM automation_groups WHERE id=?1", [gid]).map_err(dberr)?;
    Ok(ids)
}

/// 그룹 안 단계 한 줄(화면용) — 그 단계 행의 저장값 그대로 + 폴더 이름.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StepRow {
    pub id: String,
    pub step_no: i64,
    pub kind: String,
    pub builtin_key: Option<String>,
    pub name: String,
    pub instruction: String,
    pub condition: String,
    pub scope: Value,
    pub result: Value,
    pub config: Value,
    /// `result.notify`, 없으면 내장 기본값(정돈 report · 보고서 chat) · 사용자 단계는 None.
    pub notify: Option<String>,
    /// 'prev'(앞 단계 결과 묶음만) | 'folder'(자기 폴더). 엔진이 읽는다(X1) — `roles::run_batch` 의 입력.
    pub input_source: String,
    /// 머리 아닌 단계의 행 켜짐이 꺼짐(내부 보류 — 화면은 그룹 켜짐만 노출). 머리는 언제나 false.
    pub held: bool,
    /// 범위가 전부 정돈 원천 → 정돈 분류 호출에 실려 돈다(정돈 그룹에만 놓인다).
    pub rides_tidy: bool,
    pub trial_left: i64,
    /// 저장 기반(정돈 계열 단계는 `automation_list.roles` 에 없다) — 화면이 고쳐 저장할 때 등급·트리거·순서를 잃지 않게 그대로 돌려준다(2026-11-13).
    pub grade_overrides: Value,
    pub trigger_kind: String,
    pub trigger: Value,
    pub rank: i64,
    pub scope_folders: Vec<crate::automation::roles::FolderRef>,
    pub dest_folders: Vec<crate::automation::roles::FolderRef>,
}

/// 그룹 한 장 + 단계 줄(`automation_list`·그룹 커맨드의 반환).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GroupDetail {
    #[serde(flatten)]
    pub group: Group,
    pub step_rows: Vec<StepRow>,
    /// 지금 정의 == 마지막 통과 버전(`passed::status`). false = "검사 필요"(예약은 이전 통과 버전으로, 통과 버전이 없으면 예약 안 함).
    pub passed: bool,
    /// 마지막 통과 시각(없으면 null — 아직 한 번도 통과하지 않음).
    pub passed_at: Option<String>,
}

/// 이 노트북의 그룹(rank 순서) + 단계 줄. 엔진은 가벼운 `list` 를 쓴다.
pub fn list_detailed(conn: &Connection, ws: &str) -> AppResult<Vec<GroupDetail>> {
    use crate::automation::roles::{folder_refs, output_folders, resolve_folders, rides_tidy};
    #[allow(clippy::type_complexity)]
    let rows: Vec<((String, String, i64, String, Option<String>, String, String, String, String, String, String, String, i64, i64), (String, String, String, i64))> = {
        let mut stmt = conn
            .prepare(
                "SELECT a.id, a.group_id, a.step_no, a.kind, a.builtin_key, a.name, a.instruction, a.condition, a.scope_json, a.result_json, a.config_json, a.input_source,
                        COALESCE(s.enabled, 0), a.trial_left, a.grade_overrides_json, a.trigger_kind, a.trigger_json, a.rank
                 FROM automations a LEFT JOIN automation_state s ON s.automation_id=a.id WHERE a.workspace_id=?1 AND a.group_id IS NOT NULL ORDER BY a.step_no, a.id",
            )
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok(((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?, r.get(12)?, r.get(13)?), (r.get(14)?, r.get(15)?, r.get(16)?, r.get(17)?))))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let mut out = vec![];
    for group in list(conn, ws)? {
        let (passed, passed_at) = super::passed::status(conn, &group.id)?;
        out.push(GroupDetail { group, step_rows: vec![], passed, passed_at });
    }
    let at: HashMap<String, usize> = out.iter().enumerate().map(|(i, g)| (g.group.id.clone(), i)).collect();
    let parse = |s: &str| serde_json::from_str::<Value>(s).ok().filter(Value::is_object).unwrap_or_else(|| serde_json::json!({}));
    for ((id, gid, step_no, kind, builtin_key, name, instruction, condition, scope, result, config, input_source, enabled, trial_left), (grades, trigger_kind, trigger, rank)) in rows {
        let Some(&i) = at.get(&gid) else { continue };
        let (scope, result) = (parse(&scope), parse(&result));
        let notify = result.get("notify").and_then(Value::as_str).map(str::to_string).or_else(|| crate::automation::report::default_notify(&kind).map(str::to_string));
        let rides = matches!(kind.as_str(), "move" | "meta") && rides_tidy(conn, ws, &scope)?;
        out[i].step_rows.push(StepRow {
            scope_folders: folder_refs(conn, &resolve_folders(conn, ws, Some(&scope))?)?,
            dest_folders: output_folders(conn, ws, &result)?,
            id,
            step_no,
            kind,
            builtin_key,
            name,
            instruction,
            condition,
            scope,
            result,
            config: parse(&config),
            notify,
            input_source,
            held: step_no > 0 && enabled == 0,
            rides_tidy: rides,
            trial_left,
            grade_overrides: parse(&grades),
            trigger_kind,
            trigger: parse(&trigger),
            rank,
        });
    }
    Ok(out)
}

/// 한 그룹(그룹 커맨드의 반환).
pub fn detail(conn: &Connection, gid: &str) -> AppResult<GroupDetail> {
    let ws = group_ws(conn, gid)?;
    list_detailed(conn, &ws)?.into_iter().find(|g| g.group.id == gid).ok_or_else(|| crate::error::AppError::NotFound(format!("automation group not found: {gid}")))
}

#[cfg(test)]
mod tests {
    /// 카드 지침 문서(guide_notes) — 다듬어(공백·겹침) 저장, 상한·모양은 관문이 거부, 비면 사본에 싣지 않는다(해시 그대로), 읽기는 관대하게.
    #[test]
    fn rules_guide_notes_round_trip() {
        use super::{Rules, GUIDE_NOTES_MAX};
        use serde_json::json;
        let base = Rules::default();
        let r = Rules::parse(&json!({ "guide_notes": [" a ", "b", "a", ""] }), &base).unwrap();
        assert_eq!(r.guide_notes, vec!["a", "b"]);
        assert_eq!(r.to_value()["guide_notes"], json!(["a", "b"]));
        assert_eq!(Rules::lenient(Some(&r.to_value())), r);
        assert!(base.to_value().get("guide_notes").is_none(), "없으면 싣지 않는다");
        assert_eq!(Rules::parse(&json!({ "agent_note": "x" }), &r).unwrap().guide_notes, vec!["a", "b"], "안 준 칸은 그대로");
        let many: Vec<String> = (0..=GUIDE_NOTES_MAX).map(|i| format!("n{i}")).collect();
        assert!(Rules::parse(&json!({ "guide_notes": many }), &base).is_err());
        assert!(Rules::parse(&json!({ "guide_notes": "a" }), &base).is_err());
        assert!(Rules::parse(&json!({ "guide_notes": [1] }), &base).is_err());
    }

    use super::*;

    // roleGroups.test.ts 의 픽스처를 그대로 — 화면이 계산하던 그룹과 저장 그룹이 같음을 증명한다(V2 이관 동등성).
    fn role(id: &str) -> Node {
        Node { id: id.into(), builtin: None, name: id.into(), enabled: true, rides_tidy: false, trigger_kind: "manual".into(), trigger_json: "{}".into() }
    }
    fn after(id: &str, parent: &str) -> Node {
        Node { trigger_kind: "after".into(), trigger_json: serde_json::json!({ "after_id": parent }).to_string(), ..role(id) }
    }
    fn riding(id: &str) -> Node {
        Node { rides_tidy: true, trigger_kind: "arrive".into(), ..role(id) }
    }
    fn off(n: Node) -> Node {
        Node { enabled: false, ..n }
    }
    fn builtin(key: &str, id: &str) -> Node {
        Node { builtin: Some(key.into()), trigger_kind: "repeat".into(), ..role(id) }
    }
    /// 그룹마다 "머리,단계…" 와 떨어져 나왔으면 "!" — `tidy`·`report` 는 T·R 로 둔다.
    fn shape(nodes: Vec<Node>) -> Vec<String> {
        plan(&nodes).iter().map(|g| format!("{}{}", if g.split { "!" } else { "" }, g.steps.iter().map(|&i| nodes[i].id.as_str()).collect::<Vec<_>>().join(","))).collect()
    }
    fn with_builtins(mut users: Vec<Node>) -> Vec<Node> {
        users.insert(0, builtin("tidy", "T"));
        users.push(builtin("report", "R"));
        users
    }

    #[test]
    fn tidy_then_user_top_level_then_report_and_riding_roles_are_tidy_steps() {
        assert_eq!(shape(with_builtins(vec![riding("a"), Node { trigger_kind: "repeat".into(), ..role("b") }])), ["T,a", "b", "R"]);
    }

    #[test]
    fn after_chains_are_parent_first_steps_of_one_group_at_any_depth() {
        let nodes = vec![Node { trigger_kind: "repeat".into(), ..role("p") }, after("c1", "p"), after("c2", "c1"), after("c3", "c2")];
        assert_eq!(shape(nodes), ["p,c1,c2,c3"]);
        // 순위상 손자가 앞서도 부모 먼저(옛 order_after 와 같은 성질, 깊이 우선).
        assert_eq!(shape(vec![after("c", "b"), role("a"), after("b", "a"), after("d", "a")]), ["a,b,c,d"]);
    }

    #[test]
    fn a_role_after_a_riding_role_is_a_step_of_the_tidy_group() {
        assert_eq!(shape(with_builtins(vec![riding("a"), after("x", "a")])), ["T,a,x", "R"]);
    }

    #[test]
    fn an_off_parent_keeps_its_children_but_an_off_child_splits_into_a_manual_group_with_its_chain() {
        assert_eq!(shape(vec![off(Node { trigger_kind: "repeat".into(), ..role("p") }), after("c", "p")]), ["p,c"]);
        let tidy_off = vec![off(builtin("tidy", "T")), riding("a")];
        assert_eq!(shape(tidy_off), ["T,a"]);
        // Q7: 꺼진 자식은 그 아래 사슬째 "직접 실행" 단독 그룹 — 원래 그룹 바로 뒤.
        assert_eq!(shape(vec![role("p"), off(after("c", "p")), after("g", "c"), role("q")]), ["p", "!c,g", "q"]);
        assert_eq!(shape(with_builtins(vec![riding("a"), off(riding("x"))])), ["T,a", "!x", "R"]);
    }

    #[test]
    fn a_missing_parent_or_a_loop_stays_top_level() {
        assert_eq!(shape(vec![after("a", "gone")]), ["a"]);
        assert_eq!(shape(vec![after("a", "b"), after("b", "a")]), ["a,b"], "고리는 숨기지 않는다 — 둘 다 들어 있다");
        assert_eq!(shape(vec![after("a", "a")]), ["a"], "자기 자신 뒤 = 최상위");
    }

    #[test]
    fn without_a_tidy_row_riding_roles_are_top_level() {
        assert_eq!(shape(vec![riding("a")]), ["a"]);
    }

    /// roleGroups.test 의 W7 칩 픽스처: 정돈(실린 a, 꺼진 실린 x) · b → c(답변) · 보고서. 꺼진 x 는 단독 그룹으로(Q7 — 화면은 "꺼짐" 칩이었다).
    #[test]
    fn the_w7_chip_fixture_maps_to_stored_groups() {
        let nodes = with_builtins(vec![riding("a"), off(riding("x")), Node { trigger_kind: "repeat".into(), ..role("b") }, after("c", "b")]);
        assert_eq!(shape(nodes), ["T,a", "!x", "b,c", "R"]);
    }
}

/// V1a 저장 그룹 원천 — 커맨드 규칙·불변식(새 행마다 그룹 · 빈틈없는 step_no · 머리 켜짐 = 그룹 켜짐 · 지우기 경계).
#[cfg(test)]
mod store_tests {
    use super::*;
    use crate::automation::proposal::ProposedRole;
    use crate::automation::roles;
    use crate::repo::automation::def::{self, Placement, SaveInput};
    use crate::repo::automation::runs;
    use serde_json::json;

    /// 배치 규칙 시험 — 기본 정돈 그룹의 위키 가꾸기·점검 단계(7차 Z5)는 빼고 본다(분류·보고서·사용자 단계의 자리만이 관심사). 그룹 다시 번호는 `compact`.
    fn setup() -> (Connection, String) {
        let (conn, ws) = crate::automation::report::tests::setup();
        let g = kind_group(&conn, &ws, "tidy").unwrap().unwrap();
        conn.execute("DELETE FROM automations WHERE workspace_id=?1 AND kind IN ('wiki','lint')", [&ws]).unwrap();
        compact(&conn, &g).unwrap();
        crate::repo::automation::passed::store(&conn, &g, "t").unwrap();
        (conn, ws)
    }

    fn meta(ws: &str, name: &str, scope_role: &str, trigger_kind: &str, trigger: Value) -> SaveInput {
        SaveInput {
            workspace_id: ws.into(),
            kind: "meta".into(),
            name: name.into(),
            trigger_kind: trigger_kind.into(),
            trigger,
            scope: json!({ "roles": [scope_role] }),
            result: json!({}),
            config: json!({ "fields": ["tags"] }),
            grade_overrides: json!({}),
            ..Default::default()
        }
    }

    fn proposed(i: &SaveInput, id: Option<&str>) -> ProposedRole {
        ProposedRole {
            builtin: None,
            id: id.map(str::to_string),
            kind: i.kind.clone(),
            name: i.name.clone(),
            instruction: String::new(),
            condition: String::new(),
            trigger_kind: i.trigger_kind.clone(),
            trigger: i.trigger.clone(),
            scope: i.scope.clone(),
            result: i.result.clone(),
            config: i.config.clone(),
            grade_overrides: json!({}),
        }
    }

    fn save(conn: &Connection, inp: &SaveInput) -> String {
        def::save(conn, inp, "2026-11-11T00:00:00Z").unwrap()
    }

    fn steps(conn: &Connection, ws: &str) -> Vec<Vec<String>> {
        list(conn, ws).unwrap().into_iter().map(|g| g.steps).collect()
    }

    fn group_of(conn: &Connection, id: &str) -> String {
        conn.query_row("SELECT group_id FROM automations WHERE id=?1", [id], |r| r.get(0)).unwrap()
    }

    fn enabled(conn: &Connection, id: &str) -> bool {
        conn.query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [id], |r| r.get::<_, i64>(0)).unwrap() != 0
    }

    fn group_on(conn: &Connection, gid: &str) -> bool {
        conn.query_row("SELECT enabled FROM automation_groups WHERE id=?1", [gid], |r| r.get::<_, i64>(0)).unwrap() != 0
    }

    fn exists(conn: &Connection, gid: &str) -> bool {
        conn.query_row("SELECT 1 FROM automation_groups WHERE id=?1", [gid], |_| Ok(())).is_ok()
    }

    /// 불변식 ①②③ — 그룹에 드는 행 전부 그룹 있음 · step_no 빈틈없음 · 머리 행 켜짐 = 그룹 켜짐.
    pub(crate) fn assert_invariants(conn: &Connection) {
        let one = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(one(&format!("SELECT COUNT(*) FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.group_id IS NULL AND k.surface='brain' AND {GROUPED}")), 0, "그룹 없는 행");
        assert_eq!(
            one("SELECT COUNT(*) FROM automation_groups g WHERE (SELECT COUNT(*) FROM automations a WHERE a.group_id=g.id) <> COALESCE((SELECT MAX(step_no)+1 FROM automations a WHERE a.group_id=g.id), 0)
                   OR (SELECT COUNT(DISTINCT step_no) FROM automations a WHERE a.group_id=g.id) <> (SELECT COUNT(*) FROM automations a WHERE a.group_id=g.id)"),
            0,
            "step_no 빈틈"
        );
        assert_eq!(
            one("SELECT COUNT(*) FROM automation_groups g JOIN automations a ON a.group_id=g.id AND a.step_no=0 JOIN automation_state s ON s.automation_id=a.id WHERE s.enabled<>g.enabled"),
            0,
            "머리 행 켜짐 ≠ 그룹 켜짐"
        );
    }

    #[test]
    fn every_insert_path_gives_a_new_row_a_group_in_screen_order() {
        let (mut conn, ws) = setup();
        let (tidy, report) = (runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id, runs::state_of(&conn, &ws, "report").unwrap().unwrap().id);
        assert_eq!(steps(&conn, &ws), [vec![tidy.clone()], vec![report.clone()]], "ensure_definitions: 정돈 앞 · 보고서 뒤");
        // def::save(group_id 없음) — 옛 칸에서 자리: 따로 도는 역할 = 새 그룹(보고서 앞) · "완료 후" = 앞 역할 그룹 끝 · 원천 범위 = 정돈 그룹 끝.
        let rep = json!({ "rrule": "FREQ=DAILY", "time": "07:00", "start": "2026-11-01" });
        let (pi, ri) = (meta(&ws, "부모", "material", "repeat", rep), meta(&ws, "실림", "source", "arrive", json!({})));
        let p = save(&conn, &pi);
        let ci = meta(&ws, "자식", "material", "after", json!({ "after_id": p }));
        let c = save(&conn, &ci);
        let r = save(&conn, &ri);
        assert_eq!(steps(&conn, &ws), [vec![tidy.clone(), r.clone()], vec![p.clone(), c.clone()], vec![report.clone()]]);
        let pg = list(&conn, &ws).unwrap()[1].clone();
        assert_eq!((pg.name.as_str(), pg.trigger_kind.as_str(), pg.enabled), ("부모", "repeat", false), "새 그룹 = 그 행의 이름·트리거·켜짐(새 역할은 꺼진 채)");
        // 제안 적용(brain_apply_roles) — 목록에 없는 내장 줄은 꺼지고(그룹째), 새 역할은 켜진 채 새 그룹(보고서 앞).
        let mut defs = vec![proposed(&pi, Some(&p)), proposed(&ci, Some(&c)), proposed(&ri, Some(&r)), proposed(&meta(&ws, "제안", "record", "manual", json!({})), None)];
        defs.insert(0, ProposedRole { builtin: Some("tidy".into()), kind: "tidy".into(), ..proposed(&pi, None) });
        // 빠진 줄을 끄는 건 시작 모드뿐(추가 모드는 더하기만, 2026-11-17).
        crate::automation::proposal::apply(&mut conn, &ws, &defs, true).unwrap();
        let g = list(&conn, &ws).unwrap();
        assert_eq!(g.iter().map(|g| g.name.as_str()).collect::<Vec<_>>()[1..3], ["부모", "제안"]);
        assert_eq!(g[3].steps, [report.clone()]);
        assert!(g[2].enabled, "제안 적용의 새 역할 = 켜진 새 그룹");
        assert!(g[0].enabled && !g[3].enabled, "정돈은 목록에 있음 = 켬, 보고서는 빠짐 = 끔 — 머리 켜짐 = 그룹 켜짐");
        // 기본 세트(7차 Z2 — 처음 한 번) — 그룹 둘(정돈 앞 · 보고서 뒤).
        let ws2 = crate::repo::workspaces::create(&mut conn, "둘째").unwrap().id;
        let f = crate::repo::folders::create(&conn, "받은편지함", Some(ws2.clone()), None, None, None, None).unwrap().id;
        conn.execute("UPDATE folders SET auto_role='source' WHERE id=?1", [&f]).unwrap();
        def::seed_defaults(&conn, &ws2, "2026-11-11T00:00:00Z").unwrap();
        let keys: Vec<Option<String>> = steps(&conn, &ws2).iter().map(|s| conn.query_row("SELECT builtin_key FROM automations WHERE id=?1", [&s[0]], |r| r.get(0)).unwrap()).collect();
        assert_eq!(keys, [Some("tidy".to_string()), Some("report".to_string())]);
        assert_invariants(&conn);
    }

    #[test]
    fn group_save_creates_updates_and_rejects_cycles_and_builtin_schedule_edits() {
        let (conn, ws) = setup();
        let tidy_g = kind_group(&conn, &ws, "tidy").unwrap().unwrap();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let report = runs::state_of(&conn, &ws, "report").unwrap().unwrap().id;
        let g = |id: Option<&str>, name: &str, tk: &str, trigger: Value, enabled: bool| GroupInput {
            workspace_id: ws.clone(),
            group_id: id.map(str::to_string),
            name: name.into(),
            trigger_kind: tk.into(),
            trigger,
            enabled,
            rules: None,
        };
        // "정돈 끝나면" 그룹 — 정돈 그룹도 after 대상이다.
        let weekly = save_group(&conn, &g(None, " 주간 정리 ", "after", json!({ "after_group_id": tidy_g }), true), "t").unwrap();
        let d = detail(&conn, &weekly).unwrap();
        assert_eq!((d.group.name.as_str(), d.group.enabled, d.step_rows.len()), ("주간 정리", true, 0), "빈 그룹, 이름 다듬음");
        assert_eq!(steps(&conn, &ws).last().unwrap(), &vec![report.clone()], "새 그룹은 보고서 앞");
        let next = save_group(&conn, &g(None, "그다음", "after", json!({ "after_group_id": weekly }), false), "t").unwrap();
        // 7차 "편집은 자유": 순환·자기 자신 뒤도 저장은 되고, [검사]가 trigger_cycle·gate 로 막는다(예약은 통과 버전만).
        save_group(&conn, &g(Some(&weekly), "주간 정리", "after", json!({ "after_group_id": next }), true), "t").unwrap();
        let codes = |gid: &str| crate::repo::automation::passed::check(&conn, gid, "t").unwrap().issues.into_iter().map(|i| i.code).collect::<Vec<_>>();
        assert!(codes(&weekly).contains(&"trigger_cycle".to_string()));
        save_group(&conn, &g(Some(&weekly), "주간 정리", "after", json!({ "after_group_id": weekly }), true), "t").unwrap();
        let self_issue = crate::repo::automation::passed::check(&conn, &weekly, "t").unwrap().issues;
        assert!(self_issue.iter().any(|i| i.code == "gate" && i.params["message"].as_str().unwrap_or("").contains("itself")), "{self_issue:?}");
        save_group(&conn, &g(Some(&weekly), "주간 정리", "after", json!({ "after_group_id": tidy_g }), true), "t").unwrap();
        for (tk, trigger) in [("after", json!({ "after_group_id": "gone" })), ("after", json!({})), ("repeat", json!({ "rrule": "nope" })), ("cron", json!({})), ("arrive", json!({ "settle_min": 1441 }))] {
            // 7차 "편집은 자유": 모르는 종류(표 CHECK 밖)만 저장이 막고, 틀린 모양은 저장되어 [검사]의 gate(`validate_trigger`)가 막는다.
            if TRIGGERS.contains(&tk) {
                save_group(&conn, &g(Some(&weekly), "x", tk, trigger.clone(), true), "t").unwrap_or_else(|e| panic!("{tk} {trigger}: {e}"));
                assert!(validate_trigger(&conn, &ws, Some(&weekly), tk, &trigger).is_err(), "{tk} {trigger}");
            } else {
                assert!(save_group(&conn, &g(Some(&weekly), "x", tk, trigger.clone(), true), "t").is_err(), "{tk} {trigger}");
            }
        }
        // X2 계약 — 받는 모양과 거부하는 모양.
        let folder: String = conn.query_row("SELECT id FROM folders WHERE workspace_id=?1 LIMIT 1", [&ws], |r| r.get(0)).unwrap();
        for (tk, trigger) in [
            ("arrive", json!({ "settle_min": 0 })),
            ("arrive", json!({ "event": "moved", "folder": folder, "settle_min": 5 })),
            ("arrive", json!({ "event": "new", "count": 10 })),
            ("repeat", json!({ "rrule": "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "time": "09:00", "times": ["09:00", "18:00"], "start": "2026-11-01" })),
            ("repeat", json!({ "rrule": "FREQ=DAILY", "interval_hours": 3, "quiet": true, "start": "2026-11-01" })),
            ("after", json!({ "after_group_id": tidy_g, "on": "fail" })),
        ] {
            save_group(&conn, &g(Some(&weekly), "x", tk, trigger.clone(), true), "t").unwrap_or_else(|e| panic!("{tk} {trigger}: {e}"));
        }
        for (tk, trigger) in [
            ("arrive", json!({ "event": "deleted" })),
            ("arrive", json!({ "count": 1 })),
            ("arrive", json!({ "count": 501 })),
            ("arrive", json!({ "folder": "not-a-folder" })),
            ("repeat", json!({ "rrule": "FREQ=DAILY", "start": "2026-11-01" })),
            ("repeat", json!({ "rrule": "FREQ=DAILY", "times": ["25:00"], "start": "2026-11-01" })),
            ("repeat", json!({ "rrule": "FREQ=DAILY", "interval_hours": 0, "start": "2026-11-01" })),
            ("repeat", json!({ "rrule": "FREQ=DAILY", "interval_hours": 24, "start": "2026-11-01" })),
            ("repeat", json!({ "rrule": "FREQ=DAILY", "times": ["09:00"], "quiet": "yes", "start": "2026-11-01" })),
            ("after", json!({ "after_group_id": tidy_g, "on": "maybe" })),
        ] {
            // 7차 "편집은 자유": 모르는 종류(표 CHECK 밖)만 저장이 막고, 틀린 모양은 저장되어 [검사]의 gate(`validate_trigger`)가 막는다.
            if TRIGGERS.contains(&tk) {
                save_group(&conn, &g(Some(&weekly), "x", tk, trigger.clone(), true), "t").unwrap_or_else(|e| panic!("{tk} {trigger}: {e}"));
                assert!(validate_trigger(&conn, &ws, Some(&weekly), tk, &trigger).is_err(), "{tk} {trigger}");
            } else {
                assert!(save_group(&conn, &g(Some(&weekly), "x", tk, trigger.clone(), true), "t").is_err(), "{tk} {trigger}");
            }
        }
        assert!(save_group(&conn, &g(Some(&weekly), "  ", "manual", json!({}), true), "t").is_err(), "빈 이름");
        save_group(&conn, &g(Some(&weekly), "매주", "repeat", json!({ "rrule": "FREQ=DAILY", "time": "09:00", "start": "2026-11-01" }), false), "t").unwrap();
        let w = detail(&conn, &weekly).unwrap().group;
        assert_eq!((w.name.as_str(), w.trigger_kind.as_str(), w.enabled), ("매주", "repeat", false));
        // 기본 그룹(7차 Z3): 트리거도 이 그룹 것 — 고칠 수 있다. 머리 행 켜짐도 그룹 켜짐을 따라간다.
        save_group(&conn, &g(Some(&tidy_g), "정돈", "manual", json!({}), true), "t").unwrap();
        assert_eq!(detail(&conn, &tidy_g).unwrap().group.trigger_kind, "manual");
        let t = detail(&conn, &tidy_g).unwrap().group;
        save_group(&conn, &g(Some(&tidy_g), "받은편지함 정리", &t.trigger_kind, t.trigger.clone(), false), "t").unwrap();
        assert!(!group_on(&conn, &tidy_g) && !enabled(&conn, &tidy), "그룹 켜짐 = 머리 행 켜짐");
        assert_eq!(detail(&conn, &tidy_g).unwrap().group.name, "받은편지함 정리");
        reorder(&conn, &ws, &[next.clone(), weekly.clone()]).unwrap();
        let order: Vec<String> = list(&conn, &ws).unwrap().into_iter().map(|g| g.id).filter(|id| *id == next || *id == weekly).collect();
        assert_eq!(order, [next, weekly], "받은 순서대로");
        assert_invariants(&conn);
    }

    #[test]
    fn step_move_renumbers_both_groups_and_keeps_the_placement_rules() {
        let (conn, ws) = setup();
        let rep = || json!({ "rrule": "FREQ=DAILY", "time": "07:00", "start": "2026-11-01" });
        let p = save(&conn, &meta(&ws, "부모", "material", "repeat", rep()));
        let c1 = save(&conn, &meta(&ws, "자식1", "material", "after", json!({ "after_id": p })));
        let c2 = save(&conn, &meta(&ws, "자식2", "material", "after", json!({ "after_id": c1 })));
        let q = save(&conn, &meta(&ws, "따로", "record", "repeat", rep()));
        let riding = save(&conn, &meta(&ws, "실림", "source", "arrive", json!({})));
        roles::set_enabled(&conn, &q, true).unwrap(); // Q 켬, P 는 꺼진 채
        let (pg, qg, tg) = (group_of(&conn, &p), group_of(&conn, &q), kind_group(&conn, &ws, "tidy").unwrap().unwrap());
        let st = |g: &str| steps_of(&conn, g).unwrap();
        assert_eq!(place(&conn, &c2, &pg, Some(1)).unwrap(), None, "같은 그룹 안 순서");
        assert_eq!(st(&pg), [p.clone(), c2.clone(), c1.clone()]);
        // 다른 그룹 머리로 — 꺼진 P 에서 왔어도 켜진 Q 의 머리 → 켜짐, 밀려난 q 는 보류 아님.
        place(&conn, &c1, &qg, Some(0)).unwrap();
        assert_eq!((st(&pg), st(&qg)), (vec![p.clone(), c2.clone()], vec![c1.clone(), q.clone()]));
        assert!(enabled(&conn, &c1) && enabled(&conn, &q));
        // 범위 밖 번호는 끝으로 · 원래 그룹이 비면 지운다(빈 그룹이라 지워지는 행 없음).
        place(&conn, &c2, &qg, Some(99)).unwrap();
        assert_eq!(place(&conn, &p, &qg, Some(1)).unwrap(), Some(pg.clone()), "P 가 비어 지워졌다");
        assert_eq!(st(&qg), [c1.clone(), p.clone(), q.clone(), c2.clone()]);
        assert!(!exists(&conn, &pg));
        assert!(enabled(&conn, &p), "꺼진 그룹의 머리였던 p 는 머리 아닌 단계가 되며 보류가 풀린다");
        // 규칙(7차 Z1·Z5): 기본 단계도 어디로든 옮긴다 · 보고서 그룹에도 넣는다 · 실린 역할은 분류 단계가 있는 그룹에만 · 같은 그룹 생략 = 제자리.
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let rg = kind_group(&conn, &ws, "report").unwrap().unwrap();
        assert!(place(&conn, &tidy, &tg, Some(1)).is_ok(), "분류 단계도 순서를 바꾼다");
        assert_eq!(st(&tg), [riding.clone(), tidy.clone()]);
        place(&conn, &tidy, &tg, Some(0)).unwrap();
        // 실린 역할을 분류 없는 그룹으로 옮기는 것도 자유 — 검사가 riding_without_classify 로 막는다.
        place(&conn, &riding, &qg, Some(0)).unwrap();
        assert!(crate::repo::automation::passed::check(&conn, &qg, "t").unwrap().issues.iter().any(|i| i.code == "riding_without_classify"));
        place(&conn, &riding, &tg, Some(0)).unwrap();
        place(&conn, &tidy, &tg, Some(0)).unwrap();
        place(&conn, &q, &tg, Some(0)).unwrap();
        assert_eq!(st(&tg), [q.clone(), tidy.clone(), riding.clone()], "기본 그룹의 머리 자리도 고정이 아니다");
        place(&conn, &riding, &tg, Some(1)).unwrap();
        assert_eq!(st(&tg), [q.clone(), riding.clone(), tidy.clone()]);
        place(&conn, &q, &rg, Some(1)).unwrap();
        assert_eq!(st(&rg).len(), 2, "보고서 그룹도 보통 그룹");
        place(&conn, &q, &tg, Some(2)).unwrap();
        assert_eq!(st(&tg), [riding.clone(), tidy.clone(), q.clone()]);
        assert_eq!(place(&conn, &riding, &tg, None).unwrap(), None);
        assert_eq!(st(&tg)[0], riding, "step_no 생략 + 같은 그룹 = 제자리");
        assert!(place(&conn, &q, "gone", Some(0)).is_err());
        // automation_save(group_id): 새 행이 그 그룹 단계로, 단계 행 트리거는 'manual' {} 로 덮어쓴다 · input_source 저장.
        let inp = meta(&ws, "새 단계", "material", "repeat", rep());
        let id = def::save_in(&conn, &inp, &Placement { group_id: Some(qg.clone()), step_no: Some(1), input_source: Some("prev".into()) }, "t").unwrap();
        assert_eq!(st(&qg)[1], id);
        let row: (String, String, String) = conn.query_row("SELECT trigger_kind, trigger_json, input_source FROM automations WHERE id=?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!((row.0.as_str(), row.1.as_str(), row.2.as_str()), ("manual", "{}", "prev"));
        assert_eq!(detail(&conn, &qg).unwrap().step_rows.iter().find(|s| s.id == id).unwrap().input_source, "prev");
        assert!(def::save_in(&conn, &inp, &Placement { input_source: Some("elsewhere".into()), ..Default::default() }, "t").is_err());
        // 옛 길(group_id 없음)로 고쳐도 제자리.
        let again = SaveInput { id: Some(id.clone()), trigger_kind: "manual".into(), trigger: json!({}), ..inp };
        def::save(&conn, &again, "t").unwrap();
        assert_eq!(st(&qg)[1], id);
        assert_invariants(&conn);
    }

    #[test]
    fn group_delete_takes_its_steps_only_and_refuses_builtins_and_dependents() {
        let (conn, ws) = setup();
        let p = save(&conn, &meta(&ws, "부모", "material", "manual", json!({})));
        let c = save(&conn, &meta(&ws, "자식", "material", "after", json!({ "after_id": p })));
        let q = save(&conn, &meta(&ws, "따로", "record", "manual", json!({})));
        let (pg, qg) = (group_of(&conn, &p), group_of(&conn, &q));
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        for (run, id) in [("r1", &p), ("r2", &c), ("r3", &q), ("r4", &tidy)] {
            conn.execute("INSERT INTO automation_runs(id, automation_id, trigger, started_at) VALUES (?1, ?2, 'manual', 't')", params![run, id]).unwrap();
            conn.execute("INSERT INTO automation_ledger(automation_id, note_id, def_hash, at) VALUES (?1, 'n', 'h', 't')", [id]).unwrap();
        }
        let after_p = save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "뒤".into(), trigger_kind: "after".into(), trigger: json!({ "after_group_id": pg }), enabled: true, ..Default::default() }, "t").unwrap();
        assert_eq!(delete_group(&conn, &after_p).unwrap(), Vec::<String>::new(), "빈 그룹 지우기");
        // 뒤에 달린 그룹이 있어도 지운다(7차) — 남은 그룹은 검사가 잡는다.
        let after_p = save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "뒤".into(), trigger_kind: "after".into(), trigger: json!({ "after_group_id": pg }), enabled: true, ..Default::default() }, "t").unwrap();
        let count = |sql: &str, id: &str| conn.query_row(sql, [id], |r| r.get::<_, i64>(0)).unwrap();
        let states = || conn.query_row("SELECT COUNT(*) FROM automation_state", [], |r| r.get::<_, i64>(0)).unwrap();
        let before = states();
        assert_eq!(delete_group(&conn, &pg).unwrap(), [p.clone(), c.clone()]);
        for id in [&p, &c] {
            let left = count("SELECT COUNT(*) FROM automations WHERE id=?1", id) + count("SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1", id) + count("SELECT COUNT(*) FROM automation_ledger WHERE automation_id=?1", id);
            assert_eq!(left, 0, "단계 행과 그 실행·원장은 함께");
        }
        for id in [&q, &tidy] {
            assert_eq!((count("SELECT COUNT(*) FROM automation_runs WHERE automation_id=?1", id), count("SELECT COUNT(*) FROM automation_ledger WHERE automation_id=?1", id)), (1, 1), "다른 그룹의 실행·원장은 그대로");
        }
        assert_eq!(states(), before - 2);
        assert_eq!(steps_of(&conn, &qg).unwrap(), [q.clone()]);
        assert!(delete_group(&conn, &pg).is_err(), "이미 지움 → NOT_FOUND");
        assert!(crate::repo::automation::passed::check(&conn, &after_p, "t").unwrap().issues.iter().any(|i| i.code == "gate"), "앞 그룹이 사라진 '끝나면'");
        // 단계 하나 지우기(automation_delete)는 그룹을 다시 번호, 비면 그룹도 지운다.
        roles::delete(&conn, &q).unwrap();
        assert!(!exists(&conn, &qg));
        assert_invariants(&conn);
    }

    /// 머리 자리 보호 · 사슬 가운데 지우기 · 뒤에 달린 빈 그룹 보존.
    #[test]
    fn answer_heads_middle_deletes_and_referenced_empty_groups() {
        let (conn, ws) = setup();
        let p = save(&conn, &meta(&ws, "부모", "material", "manual", json!({})));
        let c1 = save(&conn, &meta(&ws, "자식1", "material", "after", json!({ "after_id": p })));
        let c2 = save(&conn, &meta(&ws, "자식2", "material", "after", json!({ "after_id": c1 })));
        let pg = group_of(&conn, &p);
        // 이관 모양 사슬(행 after_id 가 남음)의 가운데를 지워도 거부하지 않는다 — 그룹 안 after_id 는 예약에 쓰이지 않는다.
        roles::delete(&conn, &c1).unwrap();
        assert_eq!(steps_of(&conn, &pg).unwrap(), [p.clone(), c2.clone()]);
        // 질문 답변 머리 그룹: 0 번에 넣어도 1 번으로(답변이 머리에서 밀려나면 다시는 예약되지 않는다).
        let a = save(&conn, &meta(&ws, "답변", "record", "manual", json!({})));
        let ag = group_of(&conn, &a);
        conn.execute("UPDATE automations SET kind='answer' WHERE id=?1", [&a]).unwrap();
        place(&conn, &c2, &ag, Some(0)).unwrap();
        assert_eq!(steps_of(&conn, &ag).unwrap(), [a.clone(), c2.clone()]);
        assert!(place(&conn, &a, &pg, Some(0)).is_err(), "답변은 자기 그룹 머리에 고정");
        // 다른 그룹이 "끝나면"으로 달린 그룹은 마지막 단계가 빠져도 빈 채로 남는다.
        save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "뒤".into(), trigger_kind: "after".into(), trigger: json!({ "after_group_id": pg }), enabled: true, ..Default::default() }, "t").unwrap();
        assert_eq!(place(&conn, &p, &ag, Some(2)).unwrap(), None);
        assert!(exists(&conn, &pg) && steps_of(&conn, &pg).unwrap().is_empty());
        assert_invariants(&conn);
    }

    /// 옛 표의 끌기(automation_reorder) 다리 — 머리인 그룹끼리 순위 자리를 바꾸고(정돈·보고서 자리는 그대로), 정돈 그룹 안 실린 단계 순서 = 정돈 분류 후보 순서.
    #[test]
    fn the_old_row_reorder_moves_head_groups_and_riding_steps() {
        let (conn, ws) = setup();
        let a = save(&conn, &meta(&ws, "가", "material", "manual", json!({})));
        let b = save(&conn, &meta(&ws, "나", "record", "manual", json!({})));
        let r1 = save(&conn, &meta(&ws, "실림1", "source", "arrive", json!({})));
        let r2 = save(&conn, &meta(&ws, "실림2", "source", "arrive", json!({})));
        for id in [&r1, &r2] {
            roles::set_enabled(&conn, id, true).unwrap();
        }
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let report = runs::state_of(&conn, &ws, "report").unwrap().unwrap().id;
        roles::reorder(&conn, &ws, &[b.clone(), r2.clone(), a.clone(), r1.clone()]).unwrap();
        assert_eq!(steps(&conn, &ws), [vec![tidy, r2.clone(), r1.clone()], vec![b], vec![a], vec![report]]);
        crate::repo::automation::passed::store(&conn, &kind_group(&conn, &ws, "tidy").unwrap().unwrap(), "t").unwrap(); // 실린 단계는 정돈 그룹 통과 버전으로 돈다(X1)
        let keys: Vec<String> = roles::load_riding(&conn, &ws, None).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(keys, [r2, r1], "정돈 분류 후보 순서 = 정돈 그룹 step_no");
        assert_invariants(&conn);
    }

    #[test]
    fn the_head_switch_is_the_group_switch_and_a_non_head_switch_is_a_hold() {
        let (conn, ws) = setup();
        let p = save(&conn, &meta(&ws, "부모", "material", "manual", json!({})));
        let c = save(&conn, &meta(&ws, "자식", "material", "after", json!({ "after_id": p })));
        let pg = group_of(&conn, &p);
        roles::set_enabled(&conn, &p, true).unwrap();
        assert!(group_on(&conn, &pg));
        roles::set_enabled(&conn, &c, false).unwrap();
        assert!(group_on(&conn, &pg), "머리 아닌 단계는 그룹을 끄지 않는다");
        assert!(detail(&conn, &pg).unwrap().step_rows[1].held, "내부 보류");
        def::set_brain_enabled(&conn, &ws, true).unwrap();
        assert!(group_on(&conn, &kind_group(&conn, &ws, "tidy").unwrap().unwrap()) && group_on(&conn, &kind_group(&conn, &ws, "report").unwrap().unwrap()));
        def::set_brain_enabled(&conn, &ws, false).unwrap();
        assert!(!group_on(&conn, &kind_group(&conn, &ws, "tidy").unwrap().unwrap()));
        assert_invariants(&conn);
    }

    /// W3 (§2.2 저장 칸) — trigger_json.trigger_text 와 단계의 result_json.notify_text · NL config 키가 그룹 저장/조회를 왕복한다.
    #[test]
    fn nl_trigger_text_and_notify_text_roundtrip_via_group_detail() {
        let (conn, ws) = setup();
        let gid = save_group(
            &conn,
            &GroupInput {
                workspace_id: ws.clone(),
                group_id: None,
                name: "자연어 그룹".into(),
                trigger_kind: "repeat".into(),
                trigger: json!({ "rrule": "FREQ=DAILY", "start": "2026-11-13", "time": "09:00", "trigger_text": "매일 아침 9시에" }),
                enabled: false,
                rules: None,
            },
            "t",
        )
        .unwrap();
        let mut step = def::SaveInput {
            id: None,
            workspace_id: ws.clone(),
            kind: "meta".into(),
            name: "태그".into(),
            trigger_kind: "manual".into(),
            trigger: json!({}),
            scope: json!({ "notes": ["n1"] }),
            condition: String::new(),
            instruction: "핵심 태그".into(),
            result: json!({ "where": "note_itself", "notify": "chat", "notify_text": "끝나고 챗으로 알려준다" }),
            config: json!({ "fields": ["tags"], "scope_mode": "all", "guide_note_id": "g1", "line": "「메모」 노트에 태그를 단다", "verb_word": "단다" }),
            grade_overrides: json!({}),
            rank: 0,
            model: None,
        };
        step.result = json!({ "where": "note_itself", "notify": "chat", "notify_text": "끝나고 챗으로 알려준다" });
        let sid = def::save(&conn, &step, "t").unwrap();
        place(&conn, &sid, &gid, Some(0)).unwrap();
        let det = detail(&conn, &gid).unwrap();
        assert_eq!(det.group.trigger["trigger_text"], json!("매일 아침 9시에"));
        assert_eq!(det.step_rows.len(), 1);
        assert_eq!(det.step_rows[0].result["notify_text"], json!("끝나고 챗으로 알려준다"));
        assert_eq!(det.step_rows[0].config["line"], json!("「메모」 노트에 태그를 단다"));
        assert_eq!(det.step_rows[0].scope["notes"], json!(["n1"]));
    }
}
