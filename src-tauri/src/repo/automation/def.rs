// repo/automation/def.rs — 자동화(역할) 정의의 저장 계층(PLAN-2026-11-10-brain-roles W1). 유형·기본 역할 정의의 SSOT 는
// `automation::registry` 다 — 여기는 그것을 행으로 심고(`ensure_definitions`·`reseed_builtins`), 켜짐을 쓰고(`set_brain_enabled`),
// 사용자 저장을 검증한다(`save` — 레지스트리 허용값 · 등급은 조이기만 · 순환 거부).
//
// 필드 소유(0-B5): 기본 역할(builtin_key 있음)의 **코드 소유** = kind · name · trigger_kind · trigger_json · scope_json · result_json · config_json
// (`def_hash` 가 이것만 덮는다). **사용자 소유** = instruction · condition · grade_overrides_json · trial_left · rank · model · automation_state.enabled.
// 해시가 달라지면 `ensure_definitions` 는 코드 소유 칸만 갱신하고, `save` 는 기본 역할의 코드 소유 칸 편집을 거부한다 — 둘이 겹치지 않는다.
// 사용자 역할(builtin_key NULL)은 전 칸이 사용자 소유이고 def_hash 는 ''.
use crate::automation::registry::{self, KindSpec};
use crate::error::{db as dberr, AppError, AppResult};
use crate::util::new_id;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// 사용자가 만든 역할은 처음 3회 실행 결과를 제안 카드로만 낸다(GRILL Q8 시험 운행). 기본 역할은 0.
pub const TRIAL_RUNS: i64 = 3;

/// 린트(토큰 0): 화살표 그래프에서 **순환**을 거부한다. 제자리(자기 루프)는 순환이 아니다 — 요약 갱신처럼
/// 같은 곳을 다시 쓰는 동작이다(R6). 거부하면 순환 경로(`a → b → a`)를 돌려준다.
pub fn lint_no_cycles(edges: &[(&str, &str)]) -> Result<(), Vec<String>> {
    let mut graph: HashMap<&str, Vec<&str>> = HashMap::new();
    for (from, to) in edges.iter().filter(|(f, t)| f != t) {
        graph.entry(from).or_default().push(to);
    }
    fn visit<'a>(
        node: &'a str,
        graph: &HashMap<&'a str, Vec<&'a str>>,
        done: &mut HashSet<&'a str>,
        stack: &mut Vec<&'a str>,
    ) -> Option<Vec<String>> {
        if let Some(pos) = stack.iter().position(|n| *n == node) {
            let mut cycle: Vec<String> = stack[pos..].iter().map(|s| s.to_string()).collect();
            cycle.push(node.to_string());
            return Some(cycle);
        }
        if done.contains(node) {
            return None;
        }
        stack.push(node);
        for next in graph.get(node).into_iter().flatten() {
            if let Some(c) = visit(next, graph, done, stack) {
                return Some(c);
            }
        }
        stack.pop();
        done.insert(node);
        None
    }
    let mut done = HashSet::new();
    let mut nodes: Vec<&str> = graph.keys().copied().collect();
    nodes.sort_unstable();
    for n in nodes {
        if let Some(c) = visit(n, &graph, &mut done, &mut Vec::new()) {
            return Err(c);
        }
    }
    Ok(())
}

fn json_obj(raw: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(raw).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// 기본 역할끼리의 역할 수준 화살표(범위 역할 → 옮길 역할) — DB 없이 코드 정의만으로 거는 린트.
fn builtin_role_edges() -> Vec<(String, String)> {
    registry::builtins()
        .filter(|(k, _)| k.actions.contains(&"move_note"))
        .flat_map(|(_, b)| {
            let from = strings(json_obj(b.scope_json).get("roles"));
            let to = strings(json_obj(b.result_json).get("move_to").and_then(|m| m.get("roles")));
            from.iter().flat_map(|f| to.iter().map(move |t| (f.clone(), t.clone()))).collect::<Vec<_>>()
        })
        .collect()
}

/// 이 노트북에 기본 역할(레지스트리의 builtin 전부)과 상태 행을 보장한다. **멱등** — 같은 해시면 아무것도 쓰지 않고, 달라졌으면
/// **코드 소유 칸만** 갱신한다(사용자 소유 칸·켜짐·실행 기록은 그대로). 행은 `builtin_key` 로 찾는다(같은 kind 의 사용자 역할이 있어도 결정적).
/// 반환: (builtin_key, 자동화 id) 목록.
pub fn ensure_definitions(conn: &Connection, workspace_id: &str, now: &str) -> AppResult<Vec<(&'static str, String)>> {
    let owned = builtin_role_edges();
    let edges: Vec<(&str, &str)> = owned.iter().map(|(f, t)| (f.as_str(), t.as_str())).collect();
    lint_no_cycles(&edges).map_err(|cycle| AppError::Validation(format!("automation definitions form a cycle: {}", cycle.join(" → "))))?;

    let mut out = Vec::new();
    for (k, b) in registry::builtins() {
        let hash = b.hash(k.id);
        let existing: Option<(String, String)> = conn
            .query_row(
                "SELECT id, def_hash FROM automations WHERE workspace_id=?1 AND builtin_key=?2",
                params![workspace_id, b.key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(dberr)?;
        let id = match existing {
            Some((id, stored)) if stored == hash => id,
            Some((id, _)) => {
                conn.execute(
                    "UPDATE automations SET kind=?1, name=?2, trigger_kind=?3, trigger_json=?4, scope_json=?5, result_json=?6, config_json=?7, def_hash=?8, updated_at=?9 WHERE id=?10",
                    params![k.id, b.name, b.trigger_kind, b.trigger_json, b.scope_json, b.result_json, b.config_json, hash, now, id],
                )
                .map_err(dberr)?;
                id
            }
            None => {
                let id = new_id();
                conn.execute(
                    "INSERT INTO automations(id, workspace_id, kind, builtin_key, name, trigger_kind, trigger_json, scope_json, result_json, config_json, def_hash, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                    params![id, workspace_id, k.id, b.key, b.name, b.trigger_kind, b.trigger_json, b.scope_json, b.result_json, b.config_json, hash, now],
                )
                .map_err(dberr)?;
                id
            }
        };
        conn.execute("INSERT OR IGNORE INTO automation_state(automation_id) VALUES (?1)", [&id]).map_err(dberr)?;
        out.push((b.key, id));
    }
    Ok(out)
}

/// 부팅 때(lib.rs) — 레지스트리를 `automation_kinds` 로 동기화하고, 세컨드 브레인을 켠 적이 있는 노트북(역할 폴더가 있음 — 역할은
/// `brain_enable`·사용자 지정으로만 생긴다) 또는 이미 **브레인** 역할 행이 있는 노트북에 기본 역할을 보장한다(수집 소스 = 들여오기 역할만 있는 노트북은 아니다 — W6, 브레인 첫 켜기 카드가 그대로 보인다). 새로 심는 행은 **꺼진 채**다(V118 은 켜짐을 옮기지 않는다, Q14).
/// 반환: 손댄 노트북 수.
pub fn reseed_builtins(conn: &Connection, now: &str) -> AppResult<usize> {
    registry::sync_kinds(conn)?;
    let notebooks: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT f.workspace_id FROM folders f JOIN workspaces w ON w.id=f.workspace_id WHERE f.auto_role IS NOT NULL
                 UNION SELECT a.workspace_id FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE k.surface='brain' AND a.kind<>'answer' ORDER BY 1",
            )
            .map_err(dberr)?;
        let rows = stmt.query_map([], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    for ws in &notebooks {
        ensure_definitions(conn, ws, now)?;
    }
    Ok(notebooks.len())
}

/// 노트북 브레인 켜기/끄기 = 그 노트북 **brain 소속 기본 역할 행들의 행별 켜짐**을 한꺼번에 쓴다(0-B4 — 세 번째 스위치가 아니다). 수집 소속 행은 건드리지 않는다.
/// 사용자 역할(builtin_key NULL)의 켜짐은 사람이 준 값 그대로 둔다(W4 후속) — 끄면 멈추는 것은 러너가 기본 정돈 켜짐을 보고 건너뛰기 때문이다(`roles::notebook_on`).
pub fn set_brain_enabled(conn: &Connection, workspace_id: &str, enabled: bool) -> AppResult<()> {
    conn.execute(
        "UPDATE automation_state SET enabled=?1 WHERE automation_id IN
           (SELECT a.id FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id=?2 AND k.surface='brain' AND a.builtin_key IS NOT NULL)",
        params![enabled as i64, workspace_id],
    )
    .map_err(dberr)?;
    Ok(())
}

// ── 저장 관문(0-B6·0-B7, `automation_save`) ─────────────────────────────────────────────────────────────

/// `automation_save` 입력. JSON 칸은 객체여야 한다.
#[derive(Debug, Clone, Default)]
pub struct SaveInput {
    pub workspace_id: String,
    /// None = 새 사용자 역할.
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
    pub rank: i64,
    pub model: Option<String>,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::Validation(format!("automation_save: {}", msg.into()))
}

fn as_obj<'a>(v: &'a Value, label: &str) -> AppResult<&'a Map<String, Value>> {
    v.as_object().ok_or_else(|| invalid(format!("{label} must be an object")))
}

fn keys_within(m: &Map<String, Value>, allowed: &[&str], label: &str) -> AppResult<()> {
    match m.keys().find(|k| !allowed.contains(&k.as_str())) {
        Some(k) => Err(invalid(format!("{label}.{k} is not allowed for this kind"))),
        None => Ok(()),
    }
}

/// 유형이 허용하는 것만 담았는가(레지스트리 검증). 등급은 조이기만.
fn validate(spec: &KindSpec, inp: &SaveInput) -> AppResult<()> {
    if inp.name.trim().is_empty() {
        return Err(invalid("name is empty"));
    }
    if !spec.triggers.contains(&inp.trigger_kind.as_str()) {
        return Err(invalid(format!("trigger_kind '{}' is not allowed for kind '{}'", inp.trigger_kind, spec.id)));
    }
    as_obj(&inp.trigger, "trigger")?;
    keys_within(as_obj(&inp.scope, "scope")?, spec.scope_fields, "scope")?;
    keys_within(as_obj(&inp.config, "config")?, spec.config_fields, "config")?;
    let result = as_obj(&inp.result, "result")?;
    keys_within(result, &registry::RESULT_FIELDS, "result")?;
    if let Some(w) = result.get("where") {
        if !w.as_str().is_some_and(|w| spec.results.contains(&w)) {
            return Err(invalid(format!("result.where {w} is not allowed for kind '{}'", spec.id)));
        }
    }
    if let Some(n) = result.get("notify") {
        if !n.as_str().is_some_and(|n| registry::NOTIFY.contains(&n)) {
            return Err(invalid(format!("result.notify {n} is not one of {:?}", registry::NOTIFY)));
        }
    }
    if result.contains_key("move_to") && !spec.actions.contains(&"move_note") {
        return Err(invalid(format!("kind '{}' does not move notes", spec.id)));
    }
    for (key, g) in as_obj(&inp.grade_overrides, "grade_overrides")? {
        let Some((_, action)) = spec.graded.iter().find(|(k, _)| k == key) else {
            return Err(invalid(format!("grade_overrides.{key} is not an action of kind '{}'", spec.id)));
        };
        let wanted = g.as_str().and_then(registry::parse_grade).ok_or_else(|| invalid(format!("grade_overrides.{key}: unknown grade {g}")))?;
        if !registry::tightens(*action, wanted) {
            return Err(invalid(format!("grade_overrides.{key} can only be stricter than the built-in grade")));
        }
    }
    Ok(())
}

/// 사용자 역할 유형(`move`·`meta`, W4)의 모양 — 범위 폴더가 권한표(`policy::role_allows`)상 그 동작을 할 수 있는 곳인가.
/// 자동화는 원천에서만 꺼내고(MoveOut) 자료·기록·규칙으로만 넣으며(MoveIn), 메타는 자료·기록에서만 붙는다 — 저장 때 막지 않으면 실행마다 조용히 거부된다.
fn validate_user_kind(conn: &Connection, inp: &SaveInput) -> AppResult<()> {
    use crate::automation::policy::role_allows;
    use crate::automation::roles;
    use crate::repo::ai::gate::{ActionKind, Role};
    if inp.kind == "answer" {
        return validate_answer(conn, inp);
    }
    if registry::kind(&inp.kind).is_some_and(|k| k.surface == "collect") {
        return validate_fetch(inp);
    }
    if !matches!(inp.kind.as_str(), "move" | "meta") {
        return Ok(());
    }
    let scope = roles::resolve_folders(conn, &inp.workspace_id, Some(&inp.scope))?;
    if scope.is_empty() {
        return Err(invalid("scope must name at least one folder of this notebook"));
    }
    if inp.scope.get("tags").is_some_and(|t| !t.as_array().is_some_and(|a| a.iter().all(Value::is_string))) {
        return Err(invalid("scope.tags must be a list of tag names"));
    }
    let scope_roles = roles::folder_roles(conn, &scope)?;
    let all_source = scope_roles.iter().all(|r| *r == Some(Role::Source));
    if all_source && inp.trigger_kind != "arrive" {
        return Err(invalid("a role on the tidy source folder runs with tidy — trigger_kind must be 'arrive'"));
    }
    if let Some(m) = inp.trigger.get("settle_min") {
        if !m.as_i64().is_some_and(|m| (1..=1440).contains(&m)) {
            return Err(invalid("trigger.settle_min must be 1..=1440"));
        }
    }
    match inp.kind.as_str() {
        "move" => {
            if !all_source {
                return Err(invalid("a move role's scope must be the tidy source folder (automation only moves notes out of source folders)"));
            }
            let dest = roles::resolve_folders(conn, &inp.workspace_id, inp.result.get("move_to"))?;
            if dest.len() != 1 {
                return Err(invalid("result.move_to must name exactly one folder of this notebook"));
            }
            if !role_allows(roles::folder_roles(conn, &dest)?[0], ActionKind::MoveIn) {
                return Err(invalid("result.move_to must be a material, record or rules folder"));
            }
        }
        _ => {
            let all_meta = scope_roles.iter().all(|r| role_allows(*r, ActionKind::SetMeta));
            if !(all_source || all_meta) {
                return Err(invalid("a meta role's scope must be source folders or material/record folders, not a mix"));
            }
            let fields = inp.config.get("fields").and_then(Value::as_array).cloned().unwrap_or_default();
            if fields.is_empty() || !fields.iter().all(|f| f.as_str().is_some_and(|f| registry::META_FIELDS.contains(&f))) {
                return Err(invalid(format!("config.fields must be a non-empty subset of {:?}", registry::META_FIELDS)));
            }
            if inp.trigger_kind == "repeat" {
                validate_repeat(&inp.trigger)?;
            }
        }
    }
    Ok(())
}

/// `repeat` 트리거 `{rrule, time "HH:MM", start "YYYY-MM-DD"}` — 모든 사용자 역할이 같은 모양(슬롯 계산 `due::rrule_latest_slot`).
fn validate_repeat(trigger: &Value) -> AppResult<()> {
    let s = |k: &str| trigger.get(k).and_then(Value::as_str).unwrap_or_default();
    if crate::repo::schedule::rrule::parse(s("rrule")).is_err() || crate::repo::schedule::parse_hhmm_min(s("time")).is_none() || chrono::NaiveDate::parse_from_str(s("start"), "%Y-%m-%d").is_err() {
        return Err(invalid("a repeating role needs trigger.rrule, trigger.time (HH:MM) and trigger.start (YYYY-MM-DD)"));
    }
    Ok(())
}

/// 질문 답변 역할(`answer`, W5)의 모양 — 프리셋을 **id 로 참조**(없는 프리셋·텍스트형이 아닌 프리셋 거부), 글(지침·조건)은 프리셋에 있으니 역할엔 비어 있어야 한다
/// (둘 다 두면 어느 쪽이 진짜인지 모호해진다, 0-A1). 결과는 기록 폴더의 새 노트 + 챗 카드(`result.where = new_note`)로 고정 — 예전 예약이 배달하던 곳 그대로.
/// 원격 거부는 커맨드 층(`automation_save` http:false)이 먼저 본다 — 사람 없이 AI(유료일 수 있다, 웹 허용이면 바깥 검색까지)를 돌리는 스위치라 원격이 만들 수 없다(0-B7).
fn validate_answer(conn: &Connection, inp: &SaveInput) -> AppResult<()> {
    if !inp.instruction.trim().is_empty() || !inp.condition.trim().is_empty() {
        return Err(invalid("an answer role's text lives in its AI preset — instruction and condition must be empty"));
    }
    let preset_id = inp.config.get("preset_id").and_then(Value::as_str).unwrap_or_default();
    if !crate::automation::answer::preset_usable(crate::repo::settings::get_all(conn)?.get(crate::automation::answer::PRESETS_KEY), preset_id) {
        return Err(invalid("config.preset_id must name an existing text AI preset with a prompt"));
    }
    if inp.config.get("allow_web").is_some_and(|v| !v.is_boolean()) {
        return Err(invalid("config.allow_web must be true or false"));
    }
    if inp.result.get("where").is_some_and(|w| w.as_str() != Some("new_note")) {
        return Err(invalid("an answer role writes a new note"));
    }
    if inp.trigger_kind == "repeat" {
        validate_repeat(&inp.trigger)?;
    }
    Ok(())
}

/// 들여오기 역할(`fetch_*`, W6)의 모양 — 어댑터 설정은 `collect::config` 스키마(URL 의 SSRF·경로 순회 거부 포함)를 그대로 통과해야 하고,
/// 트리거는 이 유형 고유의 `{every_min: 15..}` | `{on_open: true}`, 결과는 새 노트(목적지 폴더 하나까지), 옵션은 참·거짓. 글(지침·조건)은 없다.
/// 어디서 저장하든(수집 화면 `collect_source_*` · `automation_save`) 이 한 지점을 지난다 — 러너가 실행 때 조용히 실패할 모양은 저장 때 막는다.
fn validate_fetch(inp: &SaveInput) -> AppResult<()> {
    if !inp.instruction.trim().is_empty() || !inp.condition.trim().is_empty() {
        return Err(invalid("a fetch role has no instruction or condition text"));
    }
    let adapter = inp.kind.strip_prefix(crate::repo::collect::KIND_PREFIX).unwrap_or(&inp.kind);
    let source = inp.config.get("source").filter(|v| v.is_object()).ok_or_else(|| invalid("config.source must be the adapter settings object"))?;
    crate::collect::config::parse(adapter, &source.to_string())?;
    for k in ["summary", "dry_run", "briefing"] {
        if inp.config.get(k).is_some_and(|v| !v.is_boolean()) {
            return Err(invalid(format!("config.{k} must be true or false")));
        }
    }
    let t = as_obj(&inp.trigger, "trigger")?;
    let ok_trigger = match (t.get("every_min"), t.get("on_open")) {
        (Some(m), None) => t.len() == 1 && m.as_i64().is_some_and(|m| m >= crate::repo::collect::MIN_INTERVAL_MINUTES),
        (None, Some(o)) => t.len() == 1 && o.as_bool() == Some(true),
        _ => false,
    };
    if !ok_trigger {
        return Err(invalid(format!("a fetch role repeats with trigger {{every_min: >= {}}} or {{on_open: true}}", crate::repo::collect::MIN_INTERVAL_MINUTES)));
    }
    if inp.result.get("where").is_some_and(|w| w.as_str() != Some("new_note")) {
        return Err(invalid("a fetch role writes new notes"));
    }
    if let Some(into) = inp.result.get("into") {
        let folders = into.get("folders").and_then(Value::as_array);
        if !folders.is_some_and(|f| f.len() <= 1 && f.iter().all(Value::is_string)) || into.as_object().is_some_and(|o| o.len() != 1) {
            return Err(invalid("result.into must be {folders: [one folder id]}"));
        }
    }
    Ok(())
}

/// 그래프에 들어갈 역할 한 행.
struct GraphRow {
    id: String,
    kind: String,
    trigger_kind: String,
    trigger: Map<String, Value>,
    scope: Map<String, Value>,
    result: Map<String, Value>,
}

/// 저장 린트(0-B6): 노트북 전체 역할 그래프의 순환 거부. 화살표 = ① 옮기는 유형의 범위 폴더 → 옮길 수 있는 **모든** 목적지 폴더
/// (AI 가 고르는 유형은 허용 목적지 전부), 역할 이름은 지금 그 역할의 폴더들로 풀어 한 이름 공간(`f:<폴더 id>`)에서 본다 · 범위가 비면 노트북 전체 폴더 ·
/// ② `after` 트리거(`a:<앞 역할>` → `a:<이 역할>`). 폴더 구조가 바뀌어 생기는 순환은 여기서 못 본다 — 실행 때 상한(`runs::guard_move_cap`)이 받친다.
fn lint_workspace_graph(conn: &Connection, ws: &str, candidate: GraphRow) -> AppResult<()> {
    let mut rows: Vec<GraphRow> = {
        let mut stmt = conn
            .prepare("SELECT id, kind, trigger_kind, trigger_json, scope_json, result_json FROM automations WHERE workspace_id=?1 AND id<>?2")
            .map_err(dberr)?;
        let rows = stmt
            .query_map(params![ws, candidate.id], |r| {
                Ok(GraphRow {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    trigger_kind: r.get(2)?,
                    trigger: json_obj(&r.get::<_, String>(3)?),
                    scope: json_obj(&r.get::<_, String>(4)?),
                    result: json_obj(&r.get::<_, String>(5)?),
                })
            })
            .map_err(dberr)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(dberr)?;
        rows
    };
    rows.push(candidate);
    let folders = crate::repo::ai::plan::folder::role_folders(conn, ws)?;
    let all: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM folders WHERE workspace_id=?1").map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let resolve = |m: Option<&Value>| -> Vec<String> {
        let roles = strings(m.and_then(|m| m.get("roles")));
        let mut out = strings(m.and_then(|m| m.get("folders")));
        out.extend(folders.iter().filter(|f| roles.iter().any(|r| r == f.role.label())).map(|f| f.id.clone()));
        out
    };
    let mut edges: Vec<(String, String)> = vec![];
    for row in &rows {
        if registry::kind(&row.kind).is_some_and(|k| k.actions.contains(&"move_note")) {
            let to = resolve(row.result.get("move_to"));
            let scoped = row.scope.contains_key("roles") || row.scope.contains_key("folders");
            let scope = Value::Object(row.scope.clone());
            let from = if scoped { resolve(Some(&scope)) } else { all.clone() };
            for f in &from {
                edges.extend(to.iter().map(|t| (format!("f:{f}"), format!("f:{t}"))));
            }
        }
        if row.trigger_kind == "after" {
            if let Some(prev) = row.trigger.get("after_id").and_then(Value::as_str) {
                edges.push((format!("a:{prev}"), format!("a:{}", row.id)));
            }
        }
    }
    let refs: Vec<(&str, &str)> = edges.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    lint_no_cycles(&refs).map_err(|cycle| invalid(format!("roles form a cycle: {}", cycle.join(" → "))))
}

/// 역할 저장(레지스트리 검증 → 기본 역할 잠금 → 순환 린트 → 쓰기). 원격 호출 거부는 커맨드 층(`commands::automation::automation_save`)이 먼저 본다.
/// 새 역할은 꺼진 채로 만든다(켜기는 W4 폼의 몫) · 시험 운행 `TRIAL_RUNS`. 반환: 자동화 id.
pub fn save(conn: &Connection, inp: &SaveInput, now: &str) -> AppResult<String> {
    let ws_exists = conn.query_row("SELECT 1 FROM workspaces WHERE id=?1", [&inp.workspace_id], |_| Ok(())).optional().map_err(dberr)?.is_some();
    if !ws_exists {
        return Err(AppError::NotFound(format!("workspace not found: {}", inp.workspace_id)));
    }
    let spec = registry::kind(&inp.kind).ok_or_else(|| invalid(format!("unknown kind '{}'", inp.kind)))?;
    if let Some(parent) = spec.part_of {
        return Err(invalid(format!("kind '{}' runs inside '{parent}' and cannot be saved as its own role", spec.id)));
    }
    // 유형은 바꿀 수 없다 — 바꾸면 시험 운행·기준선(새 역할 저장 때만 쓰는 것)을 건너뛴 채 다른 일을 하는 역할이 된다. 새 역할로 만든다.
    // 다른 검증보다 먼저 — 새 유형의 모양 오류가 진짜 이유를 가리지 않게.
    if let Some(id) = &inp.id {
        let kind: Option<String> = conn.query_row("SELECT kind FROM automations WHERE id=?1 AND workspace_id=?2", params![id, inp.workspace_id], |r| r.get(0)).optional().map_err(dberr)?;
        if let Some(kind) = kind.filter(|k| *k != inp.kind) {
            return Err(invalid(format!("a role's kind cannot change ('{kind}' → '{}') — make a new role instead", inp.kind)));
        }
    }
    validate(spec, inp)?;
    validate_user_kind(conn, inp)?;
    let trigger = as_obj(&inp.trigger, "trigger")?;
    if inp.trigger_kind == "after" {
        let prev = trigger.get("after_id").and_then(Value::as_str).ok_or_else(|| invalid("trigger.after_id is required for 'after'"))?;
        if inp.id.as_deref() == Some(prev) {
            return Err(invalid("roles form a cycle: a role cannot run after itself"));
        }
        // `after` 는 사용자 역할 사이에만(W3) — 기본 역할(정돈·보고서)은 코드 순서대로 돌고 남의 뒤에 달리지도, 남을 달고 가지도 않는다.
        let prev_builtin: Option<Option<String>> =
            conn.query_row("SELECT builtin_key FROM automations WHERE id=?1 AND workspace_id=?2", params![prev, inp.workspace_id], |r| r.get(0)).optional().map_err(dberr)?;
        match prev_builtin {
            None => return Err(invalid("trigger.after_id must be a role in this notebook")),
            Some(Some(_)) => return Err(invalid("'after' can only follow a role you made, not a built-in role")),
            Some(None) => {}
        }
    }
    let text = |v: &Value| v.to_string();
    #[allow(clippy::type_complexity)]
    let stored: Option<(Option<String>, String, String, String, String, String, String, String)> = match &inp.id {
        None => None,
        Some(id) => Some(
            conn.query_row(
                "SELECT builtin_key, kind, name, trigger_kind, trigger_json, scope_json, result_json, config_json FROM automations WHERE id=?1 AND workspace_id=?2",
                params![id, inp.workspace_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
            )
            .optional()
            .map_err(dberr)?
            .ok_or_else(|| AppError::NotFound(format!("automation not found: {id}")))?,
        ),
    };
    if let Some((Some(_), kind, name, tk, tj, sj, rj, cj)) = &stored {
        let parse = |s: &str| serde_json::from_str::<Value>(s).unwrap_or(Value::Null);
        let same = *kind == inp.kind && *name == inp.name && *tk == inp.trigger_kind && parse(tj) == inp.trigger && parse(sj) == inp.scope && parse(rj) == inp.result && parse(cj) == inp.config;
        if !same {
            return Err(invalid("built-in role: only instruction, condition, grade_overrides, rank and model can be changed"));
        }
    }
    let id = inp.id.clone().unwrap_or_else(new_id);
    // 새 유형(move·meta)은 부팅 동기화 전 DB(테스트·첫 저장)에서도 FK 가 걸리게 — 멱등 upsert 라 싸다.
    registry::sync_kinds(conn)?;
    lint_workspace_graph(
        conn,
        &inp.workspace_id,
        GraphRow { id: id.clone(), kind: inp.kind.clone(), trigger_kind: inp.trigger_kind.clone(), trigger: trigger.clone(), scope: as_obj(&inp.scope, "scope")?.clone(), result: as_obj(&inp.result, "result")?.clone() },
    )?;
    let model = inp.model.as_deref().map(str::trim).filter(|m| !m.is_empty());
    if stored.is_some() {
        conn.execute(
            "UPDATE automations SET kind=?1, name=?2, instruction=?3, condition=?4, trigger_kind=?5, trigger_json=?6, scope_json=?7, result_json=?8, config_json=?9,
                    grade_overrides_json=?10, rank=?11, model=?12, updated_at=?13 WHERE id=?14",
            params![inp.kind, inp.name, inp.instruction, inp.condition, inp.trigger_kind, text(&inp.trigger), text(&inp.scope), text(&inp.result), text(&inp.config), text(&inp.grade_overrides), inp.rank, model, now, id],
        )
        .map_err(dberr)?;
        // 범위가 넓어졌으면(폴더·태그) 새로 범위에 든 기존 노트는 기준선 — 고쳐 저장했다고 옛 노트를 몰래 처리하지 않는다(새 역할과 같은 기본).
        if let (Some((_, _, _, _, _, old_scope, ..)), true) = (&stored, matches!(inp.kind.as_str(), "move" | "meta")) {
            let old: Value = serde_json::from_str(old_scope).unwrap_or(Value::Null);
            crate::automation::roles::baseline_newly_in_scope(conn, &inp.workspace_id, &id, &old, &inp.scope, now)?;
        }
    } else {
        // 새 역할은 목록 맨 아래(가장 낮은 순위) — 순위는 화면에서 끌어서 바꾼다(`automation_reorder`).
        let rank: i64 = conn
            .query_row("SELECT COALESCE(MAX(rank) + 1, 0) FROM automations WHERE workspace_id=?1 AND builtin_key IS NULL", [&inp.workspace_id], |r| r.get(0))
            .map_err(dberr)?;
        conn.execute(
            "INSERT INTO automations(id, workspace_id, kind, builtin_key, name, instruction, condition, trigger_kind, trigger_json, scope_json, result_json, config_json,
                                     grade_overrides_json, trial_left, rank, model, def_hash, created_at, updated_at)
             VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, '', ?16, ?16)",
            params![id, inp.workspace_id, inp.kind, inp.name, inp.instruction, inp.condition, inp.trigger_kind, text(&inp.trigger), text(&inp.scope), text(&inp.result), text(&inp.config), text(&inp.grade_overrides), if inp.kind == "answer" || spec.surface == "collect" { 0 } else { TRIAL_RUNS }, rank, model, now],
        )
        .map_err(dberr)?;
        conn.execute("INSERT INTO automation_state(automation_id) VALUES (?1)", [&id]).map_err(dberr)?;
        // 기본: 범위 안 기존 노트는 건드리지 않고 새로 들어오는 노트만(W4) — [지금 한 번 돌리기]가 이 기준선을 지운다.
        if matches!(inp.kind.as_str(), "move" | "meta") {
            crate::automation::roles::write_baseline(conn, &inp.workspace_id, &id, &inp.scope, now)?;
        }
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::automation::runs;
    use serde_json::json;

    #[test]
    fn lint_rejects_two_and_three_cycles_with_the_path_but_allows_self_loops_and_chains() {
        assert_eq!(lint_no_cycles(&[("inbox", "insight"), ("insight", "inbox")]).unwrap_err(), vec!["inbox", "insight", "inbox"]);
        assert!(lint_no_cycles(&[("a", "b"), ("b", "c"), ("c", "a")]).is_err());
        assert!(lint_no_cycles(&[("wiki", "wiki")]).is_ok(), "제자리 동작은 순환이 아니다");
        assert!(lint_no_cycles(&[("a", "b"), ("b", "c"), ("a", "c")]).is_ok(), "끊긴·다이아몬드 그래프는 통과");
    }

    #[test]
    fn builtin_hash_is_deterministic_and_field_sensitive() {
        let tidy = registry::builtin("tidy");
        assert_eq!(tidy.hash("tidy"), tidy.hash("tidy"));
        assert_ne!(tidy.hash("tidy"), registry::builtin("report").hash("report"));
        let mut changed = tidy.clone();
        changed.scope_json = r#"{"roles":["material"]}"#;
        assert_ne!(changed.hash("tidy"), tidy.hash("tidy"));
    }

    /// 브레인이 켜진 노트북(받은편지함=원천, 자료·기록·위키).
    fn brain_db() -> (Connection, String) {
        crate::automation::report::tests::setup()
    }

    fn user_role(ws: &str, kind: &str) -> SaveInput {
        SaveInput {
            workspace_id: ws.into(),
            kind: kind.into(),
            name: "회의록은 기록으로".into(),
            trigger_kind: "manual".into(),
            trigger: json!({}),
            scope: json!({}),
            result: json!({}),
            config: json!({}),
            grade_overrides: json!({}),
            ..Default::default()
        }
    }

    fn folder(conn: &Connection, ws: &str, role: &str) -> String {
        crate::repo::automation::brain::folder_with_role(conn, ws, role).unwrap().unwrap()
    }

    /// 같은 kind 의 행이 둘이어도 기본 역할 조회는 builtin_key 로 결정적이다 — 사용자 tidy 역할이 기본 정돈을 가리지 않는다.
    #[test]
    fn builtin_lookup_is_deterministic_with_two_rows_of_the_same_kind() {
        let (conn, ws) = brain_db();
        let builtin = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        for _ in 0..3 {
            let id = save(&conn, &user_role(&ws, "tidy"), "2026-11-10T00:00:00Z").unwrap();
            assert_ne!(id, builtin);
            assert_eq!(runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id, builtin);
        }
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM automations WHERE workspace_id=?1 AND kind='tidy'", [&ws], |r| r.get(0)).unwrap();
        assert_eq!(n, 4);
        // 같은 노트북에 같은 builtin_key 는 둘이 될 수 없다(부분 UNIQUE).
        assert!(conn
            .execute("INSERT INTO automations(id, workspace_id, kind, builtin_key, name, created_at, updated_at) VALUES ('x', ?1, 'tidy', 'tidy', 'x', 't', 't')", [&ws])
            .is_err());
        // 다시 심어도 기본 역할은 하나, 사용자 행은 그대로.
        ensure_definitions(&conn, &ws, "2026-11-10T00:00:00Z").unwrap();
        assert_eq!(runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id, builtin);
    }

    /// 코드 정의가 바뀌어(해시 다름) 갱신돼도 사용자 소유 칸은 그대로다.
    #[test]
    fn def_hash_refresh_preserves_user_fields() {
        let (conn, ws) = brain_db();
        let id = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let b = registry::builtin("tidy");
        let mut inp = user_role(&ws, "tidy");
        inp.id = Some(id.clone());
        inp.name = b.name.into();
        inp.trigger_kind = b.trigger_kind.into();
        inp.trigger = serde_json::from_str(b.trigger_json).unwrap();
        inp.scope = serde_json::from_str(b.scope_json).unwrap();
        inp.result = serde_json::from_str(b.result_json).unwrap();
        inp.instruction = "영수증은 자료로".into();
        inp.condition = "업무 노트만".into();
        inp.grade_overrides = json!({ "add_meta": "approve" });
        inp.rank = 7;
        inp.model = Some("m".into());
        save(&conn, &inp, "2026-11-10T00:00:00Z").unwrap();
        conn.execute("UPDATE automations SET def_hash='stale', trial_left=2, scope_json='{}' WHERE id=?1", [&id]).unwrap();
        ensure_definitions(&conn, &ws, "2026-11-11T00:00:00Z").unwrap();
        let row: (String, String, String, i64, i64, Option<String>, String, String) = conn
            .query_row("SELECT instruction, condition, grade_overrides_json, trial_left, rank, model, scope_json, def_hash FROM automations WHERE id=?1", [&id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
            })
            .unwrap();
        assert_eq!((row.0.as_str(), row.1.as_str(), row.3, row.4, row.5.as_deref()), ("영수증은 자료로", "업무 노트만", 2, 7, Some("m")));
        assert_eq!(serde_json::from_str::<Value>(&row.2).unwrap(), json!({ "add_meta": "approve" }));
        assert_eq!(row.6, b.scope_json, "코드 소유 칸은 되돌아온다");
        assert_eq!(row.7, b.hash("tidy"));
        // 기본 역할의 코드 소유 칸은 저장 관문이 거부한다.
        inp.scope = json!({ "roles": ["material"] });
        assert!(save(&conn, &inp, "t").unwrap_err().to_string().contains("built-in role"));
    }

    #[test]
    fn grade_overrides_tighten_only() {
        let (conn, ws) = brain_db();
        let mut inp = user_role(&ws, "tidy");
        inp.grade_overrides = json!({ "add_meta": "approve", "move_source_to_role": "review" });
        save(&conn, &inp, "t").unwrap();
        inp.grade_overrides = json!({ "overwrite_human_meta": "auto" });
        assert!(save(&conn, &inp, "t").unwrap_err().to_string().contains("stricter"));
        inp.grade_overrides = json!({ "delete": "forbid" });
        assert!(save(&conn, &inp, "t").is_err(), "유형 목록 밖 동작");
        inp.grade_overrides = json!({ "add_meta": "sometimes" });
        assert!(save(&conn, &inp, "t").is_err(), "모르는 등급");
    }

    #[test]
    fn registry_rejects_triggers_results_and_fields_the_kind_does_not_allow() {
        let (conn, ws) = brain_db();
        let mut inp = user_role(&ws, "report");
        inp.trigger_kind = "arrive".into();
        assert!(save(&conn, &inp, "t").is_err(), "보고서는 arrive 불가");
        let mut inp = user_role(&ws, "report");
        inp.result = json!({ "move_to": { "roles": ["record"] } });
        assert!(save(&conn, &inp, "t").is_err(), "보고서는 옮기지 않는다");
        let mut inp = user_role(&ws, "tidy");
        inp.result = json!({ "where": "new_note" });
        assert!(save(&conn, &inp, "t").is_err());
        let mut inp = user_role(&ws, "tidy");
        inp.scope = json!({ "sql": "1=1" });
        assert!(save(&conn, &inp, "t").is_err());
        let mut inp = user_role(&ws, "nope");
        inp.kind = "nope".into();
        assert!(save(&conn, &inp, "t").is_err());
        let ok = user_role(&ws, "tidy");
        assert_eq!(conn.query_row("SELECT trial_left FROM automations WHERE id=?1", [save(&conn, &ok, "t").unwrap()], |r| r.get::<_, i64>(0)).unwrap(), TRIAL_RUNS);
    }

    /// 순환 세 가지 — 직접(기록 → 자료 + 자료 → 기록), 간접(기본 정돈 원천 → 자료/기록 + 자료 → 원천), `after`(서로 뒤에).
    #[test]
    fn cycles_are_rejected_direct_indirect_and_via_after() {
        let (conn, ws) = brain_db();
        let (material, record) = (folder(&conn, &ws, "material"), folder(&conn, &ws, "record"));
        let mover = |from: &str, to: &str| {
            let mut i = user_role(&ws, "tidy");
            i.scope = json!({ "folders": [from] });
            i.result = json!({ "move_to": { "folders": [to] } });
            i
        };
        // 한 방향은 괜찮다.
        save(&conn, &mover(&record, &material), "t").unwrap();
        // 직접: 자료 → 기록 이 더해지면 기록 ↔ 자료.
        assert!(save(&conn, &mover(&material, &record), "t").unwrap_err().to_string().contains("cycle"));
        // 간접: 기본 정돈(원천 → 자료·기록·규칙)이 있으니 자료 → 원천(역할 이름) 은 원천 → 자료 → 원천.
        let mut back = user_role(&ws, "tidy");
        back.scope = json!({ "roles": ["material"] });
        back.result = json!({ "move_to": { "roles": ["source"] } });
        assert!(save(&conn, &back, "t").unwrap_err().to_string().contains("cycle"));
        // after: C(A 뒤) · D(C 뒤) 저장 → C 를 D 뒤로 고치면 C → D → C. 자기 자신 뒤도 거부.
        let after = |id: Option<String>, prev: &str| {
            let mut i = user_role(&ws, "tidy");
            i.id = id;
            i.trigger_kind = "after".into();
            i.trigger = json!({ "after_id": prev });
            i
        };
        let a = save(&conn, &user_role(&ws, "report"), "t").unwrap();
        let c = save(&conn, &after(None, &a), "t").unwrap();
        let d = save(&conn, &after(None, &c), "t").unwrap();
        assert!(save(&conn, &after(Some(c.clone()), &d), "t").unwrap_err().to_string().contains("cycle"));
        assert!(save(&conn, &after(Some(c.clone()), &c), "t").unwrap_err().to_string().contains("cycle"), "자기 자신 뒤");
        assert!(save(&conn, &after(None, "elsewhere"), "t").is_err(), "다른 노트북·없는 역할 뒤");
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        assert!(save(&conn, &after(None, &tidy), "t").unwrap_err().to_string().contains("built-in"), "기본 역할 뒤에는 달 수 없다");
        let mut stage = user_role(&ws, "lint");
        stage.trigger_kind = "manual".into();
        assert!(save(&conn, &stage, "t").unwrap_err().to_string().contains("runs inside"), "정돈 안 단계는 역할로 저장 불가");
    }

    /// 0-B4 — 노트북 브레인 끄기는 brain 소속 행만 내린다. 수집 소속 행(시험용 유형)은 켜진 채이고, 워커 판정도 브레인 일시정지와 무관하다.
    #[test]
    fn brain_switch_leaves_collect_rows_running() {
        let (conn, ws) = brain_db();
        conn.execute("INSERT INTO automation_kinds(id, surface, stage) VALUES ('test_collect','collect','ingest')", []).unwrap();
        conn.execute("INSERT INTO automations(id, workspace_id, kind, name, created_at, updated_at) VALUES ('c', ?1, 'test_collect', 'rss', 't', 't')", [&ws]).unwrap();
        conn.execute("INSERT INTO automation_state(automation_id, enabled) VALUES ('c', 1)", []).unwrap();
        crate::repo::automation::brain::disable(&conn, &ws).unwrap();
        assert!(!crate::repo::automation::brain::is_enabled(&conn, &ws).unwrap());
        let on: i64 = conn.query_row("SELECT enabled FROM automation_state WHERE automation_id='c'", [], |r| r.get(0)).unwrap();
        assert_eq!(on, 1, "수집 행은 브레인 스위치와 무관");
        assert_eq!(runs::enabled_workspaces(&conn, "collect").unwrap(), vec![ws.clone()]);
        assert!(runs::enabled_workspaces(&conn, "brain").unwrap().is_empty());
        assert!(crate::automation::should_run("collect", true, true), "브레인 일시정지 중에도 수집 행은 돈다");
        assert!(!crate::automation::should_run("brain", true, true));
        assert!(!crate::automation::should_run("collect", false, false), "행별 켜짐이 먼저");
        // 다시 켜기도 brain 행만.
        conn.execute("UPDATE automation_state SET enabled=0 WHERE automation_id='c'", []).unwrap();
        set_brain_enabled(&conn, &ws, true).unwrap();
        assert_eq!(conn.query_row("SELECT enabled FROM automation_state WHERE automation_id='c'", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert!(crate::repo::automation::brain::is_enabled(&conn, &ws).unwrap());
    }

    /// W4 — 옮기기·메타 역할은 권한표가 허락하는 모양만 저장된다(실행마다 조용히 거부되지 않게).
    #[test]
    fn user_role_kinds_must_fit_the_permission_table() {
        let (conn, ws) = brain_db();
        let (material, record, wiki) = (folder(&conn, &ws, "material"), folder(&conn, &ws, "record"), folder(&conn, &ws, "wiki"));
        let mv = |scope: Value, to: Value| {
            let mut i = user_role(&ws, "move");
            i.trigger_kind = "arrive".into();
            i.scope = scope;
            i.result = json!({ "where": "note_itself", "move_to": to });
            i
        };
        save(&conn, &mv(json!({ "roles": ["source"] }), json!({ "folders": [record] })), "t").unwrap();
        let err = |i: &SaveInput| save(&conn, i, "t").unwrap_err().to_string();
        assert!(err(&mv(json!({ "folders": [material] }), json!({ "folders": [record] }))).contains("source"), "옮기기는 원천에서만");
        assert!(err(&mv(json!({ "roles": ["source"] }), json!({ "folders": [wiki] }))).contains("material, record or rules"));
        assert!(err(&mv(json!({ "roles": ["source"] }), json!({ "folders": [record, material] }))).contains("exactly one"));
        assert!(err(&mv(json!({}), json!({ "folders": [record] }))).contains("at least one folder"));
        let mut manual = mv(json!({ "roles": ["source"] }), json!({ "folders": [record] }));
        manual.trigger_kind = "manual".into();
        assert!(save(&conn, &manual, "t").is_err(), "옮기기는 정돈과 함께만(arrive)");

        let meta = |scope: Value, fields: Value, trigger: &str| {
            let mut i = user_role(&ws, "meta");
            i.trigger_kind = trigger.into();
            i.scope = scope;
            i.config = json!({ "fields": fields });
            i
        };
        save(&conn, &meta(json!({ "roles": ["source"] }), json!(["date"]), "arrive"), "t").unwrap();
        save(&conn, &meta(json!({ "folders": [material, record] }), json!(["tags", "status"]), "manual"), "t").unwrap();
        assert!(err(&meta(json!({ "roles": ["source", "material"] }), json!(["date"]), "arrive")).contains("not a mix"));
        assert!(err(&meta(json!({ "folders": [wiki] }), json!(["date"]), "manual")).contains("not a mix"), "위키에는 메타가 안 붙는다");
        assert!(err(&meta(json!({ "roles": ["material"] }), json!([]), "manual")).contains("config.fields"));
        assert!(err(&meta(json!({ "roles": ["material"] }), json!(["title"]), "manual")).contains("config.fields"));
        assert!(err(&meta(json!({ "roles": ["source"] }), json!(["date"]), "manual")).contains("runs with tidy"));
        let mut rep = meta(json!({ "roles": ["material"] }), json!(["date"]), "repeat");
        assert!(err(&rep).contains("rrule"));
        rep.trigger = json!({ "rrule": "FREQ=DAILY", "time": "07:30", "start": "2026-11-10" });
        save(&conn, &rep, "t").unwrap();
        // 새 역할은 맨 아래 순위로.
        let ranks: Vec<i64> = conn.prepare("SELECT rank FROM automations WHERE workspace_id=?1 AND builtin_key IS NULL ORDER BY rank").unwrap().query_map([&ws], |r| r.get(0)).unwrap().map(|x| x.unwrap()).collect();
        assert_eq!(ranks, vec![0, 1, 2, 3]);
    }

    /// W5 — 질문 답변 역할: 프리셋 id 를 참조(없음·텍스트형 아님·글 복사 금지), 트리거는 반복(올바른 rrule)·수동만, 시험 운행 없음, 글 둘은 비어야 한다.
    #[test]
    fn answer_role_references_an_existing_text_preset_and_never_copies_its_prompt() {
        let (conn, ws) = brain_db();
        let set_presets = |v: Value| {
            conn.execute("INSERT INTO settings(key, value) VALUES ('ai_action_presets', ?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [v.to_string()]).unwrap();
        };
        let answer = |preset: &str, trigger_kind: &str| {
            let mut i = user_role(&ws, "answer");
            i.name = "아침 정리".into();
            i.trigger_kind = trigger_kind.into();
            i.trigger = if trigger_kind == "repeat" { json!({ "rrule": "FREQ=DAILY", "time": "08:00", "start": "2026-11-10" }) } else { json!({}) };
            i.result = json!({ "where": "new_note", "notify": "chat" });
            i.config = json!({ "preset_id": preset });
            i
        };
        let err = |i: &SaveInput| save(&conn, i, "t").unwrap_err().to_string();
        assert!(err(&answer("p1", "repeat")).contains("preset"), "프리셋이 아직 없다");
        set_presets(json!([
            { "id": "p1", "name": "n", "prompt": "정리해줘", "kind": "text", "isBuiltin": false, "hidden": false },
            { "id": "meta", "name": "m", "prompt": "x", "kind": "metadata", "isBuiltin": false, "hidden": false },
            { "id": "empty", "name": "e", "prompt": "  ", "kind": "text", "isBuiltin": false, "hidden": false }
        ]));
        assert!(err(&answer("meta", "repeat")).contains("text AI preset"), "텍스트형만");
        assert!(err(&answer("empty", "repeat")).contains("text AI preset"));
        assert!(err(&answer("nope", "repeat")).contains("text AI preset"));
        let mut copied = answer("p1", "repeat");
        copied.instruction = "정리해줘".into();
        assert!(err(&copied).contains("instruction and condition must be empty"), "지침 글 복사 금지");
        let mut after = answer("p1", "repeat");
        after.trigger_kind = "after".into();
        after.trigger = json!({ "after_id": "x" });
        assert!(err(&after).contains("trigger_kind"), "반복·수동만");
        let mut bad_rule = answer("p1", "repeat");
        bad_rule.trigger = json!({ "rrule": "every day", "time": "08:00", "start": "2026-11-10" });
        assert!(err(&bad_rule).contains("rrule"));
        let mut scoped = answer("p1", "repeat");
        scoped.scope = json!({ "roles": ["source"] });
        assert!(err(&scoped).contains("scope"), "범위 칸 없음");
        let mut web = answer("p1", "repeat");
        web.config = json!({ "preset_id": "p1", "allow_web": "yes" });
        assert!(err(&web).contains("allow_web"));
        let mut other_where = answer("p1", "repeat");
        other_where.result = json!({ "where": "note_itself" });
        assert!(err(&other_where).contains("result.where"));

        let id = save(&conn, &answer("p1", "repeat"), "t").unwrap();
        let (kind, trial, instruction, config): (String, i64, String, String) =
            conn.query_row("SELECT kind, trial_left, instruction, config_json FROM automations WHERE id=?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap();
        assert_eq!((kind.as_str(), trial, instruction.as_str()), ("answer", 0, ""));
        assert_eq!(serde_json::from_str::<Value>(&config).unwrap(), json!({ "preset_id": "p1" }), "참조만 저장한다");
        let on: i64 = conn.query_row("SELECT enabled FROM automation_state WHERE automation_id=?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(on, 0, "꺼진 채 만든다");
        save(&conn, &answer("p1", "manual"), "t").unwrap();
        let kinds: Vec<String> = conn.prepare("SELECT id FROM automation_kinds ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().map(|x| x.unwrap()).collect();
        assert!(kinds.contains(&"answer".to_string()), "유형 표에 보인다: {kinds:?}");
    }

    /// 리뷰 수정 — 고칠 때 유형은 못 바꾼다(시험 운행·기준선 건너뛰기 방지), 범위가 넓어지면 새로 든 기존 노트만 기준선.
    #[test]
    fn editing_a_role_keeps_its_kind_and_baselines_notes_newly_in_scope() {
        let (mut conn, ws) = brain_db();
        let (material, record) = (folder(&conn, &ws, "material"), folder(&conn, &ws, "record"));
        let mut inp = user_role(&ws, "meta");
        inp.scope = json!({ "folders": [material] });
        inp.config = json!({ "fields": ["tags"] });
        let id = save(&conn, &inp, "t").unwrap();
        let fresh = crate::repo::notes::create(&mut conn, &material, Some("저장 뒤 자료".into()), None).unwrap().note.id;
        let rec = crate::repo::notes::create(&mut conn, &record, Some("기록 노트".into()), None).unwrap().note.id;
        let mut edit = inp.clone();
        edit.id = Some(id.clone());
        edit.kind = "move".into();
        assert!(save(&conn, &edit, "t").unwrap_err().to_string().contains("kind cannot change"));
        edit.kind = "meta".into();
        edit.scope = json!({ "folders": [material, record] });
        save(&conn, &edit, "t").unwrap();
        let status = |n: &str| conn.query_row("SELECT status FROM automation_ledger WHERE automation_id=?1 AND note_id=?2", params![id, n], |r| r.get::<_, String>(0)).optional().unwrap();
        assert_eq!(status(&rec).as_deref(), Some("baseline"), "새로 범위에 든 기존 노트");
        assert_eq!(status(&fresh), None, "옛 범위의 아직 안 본 노트는 그대로 후보");
    }

    /// 리뷰 수정 — 질문 답변 역할만 있는 노트북은 기본 역할을 심지 않는다(처음 켜기 카드가 남는다, brain.rs status 와 같은 판정).
    #[test]
    fn reseed_skips_notebooks_with_only_answer_roles() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        registry::sync_kinds(&conn).unwrap();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('w','n','t')", []).unwrap();
        conn.execute("INSERT INTO automations(id, workspace_id, kind, name, created_at, updated_at) VALUES ('q','w','answer','질문','t','t')", []).unwrap();
        reseed_builtins(&conn, "2026-11-10T00:00:00Z").unwrap();
        assert_eq!(crate::repo::automation::brain::status(&conn, "w").unwrap().roles, 0);
    }
}
