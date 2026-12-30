// repo/automation/def.rs — 자동화(역할·단계) 정의의 저장 계층(PLAN-2026-11-10-brain-roles W1 → GRILL-2026-11-11 7차 Z). 유형의 SSOT 는
// `automation::registry` 다 — 여기는 노트북의 기본 세트를 **처음 한 번만** 심고(`seed_defaults`, Z2), 켜짐을 쓰고(`set_brain_enabled`),
// 저장을 검증한다(`save` — 레지스트리 허용값 · 등급은 조이기만 · 순환 거부).
//
// 7차(Z1·Z2): 코드 소유 칸·재주장(0-B5, def_hash)은 없다 — 기본 정돈·보고서도 모든 칸이 사용자 소유이고 유효성은 검사(통과 버전)만 판정한다.
// `builtin_key` 는 "기본 세트에서 왔다"는 **출신 표시**로만 남는다(조회 열쇠·잠금 아님). def_hash 칸은 '' 로 둔다(옛 칸, 읽는 곳 없음).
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

/// 노트북 설정 — 기본 세트를 깐 적이 있다("1"). 한 번 깔면 다시 깔지 않는다(지운 기본 카드는 되살아나지 않는다, Z2).
pub const SEEDED_KEY: &str = "brain_seeded";

/// 기본 세트의 예약 — 매일 03:00(옛 `brain_tidy_at` 기본값). 시작일은 월요일·1일(2025-12-01)이라 매주·매월 규칙으로 바꿔도 옛 슬롯(월요일·1일)과 맞는다.
pub const DEFAULT_REPEAT: &str = r#"{"rrule":"FREQ=DAILY","time":"03:00","start":"2025-12-01"}"#;

/// 기본 세트의 단계 하나 — (유형, 이름, 행 트리거 종류, 범위, 결과).
type SeedStep = (&'static str, &'static str, &'static str, &'static str, &'static str);

/// 기본 세트(GRILL 7차 Z2·Z5 → 2026-11-13 LLM 위키) — 그룹 둘. 위키 가꾸기 = 분류 → 주제 노트 업데이트 → 위키 점검(들이기·점검), 위키 보고서 = 보고서 하나(기록). 폴더는 역할로 적는다(노트북마다 그 역할의 폴더로 풀린다).
/// 분류 단계의 행 트리거는 'arrive'(원천 범위면 저장 관문이 그렇게 맞춘다 — 다시 저장해도 해시가 그대로), 나머지는 'manual'. 언제는 그룹 트리거가 정한다.
pub const DEFAULT_GROUPS: [(&str, &[SeedStep]); 2] = [
    (
        "위키 가꾸기",
        &[
            ("tidy", "분류", "arrive", r#"{"roles":["source"]}"#, r#"{"where":"note_itself","notify":"report","move_to":{"roles":["material","record","rules"]}}"#),
            ("wiki", "주제 노트 업데이트", "manual", "{}", r#"{"where":"new_note","notify":"report","into":{"roles":["wiki"]}}"#),
            ("lint", "위키 점검", "manual", r#"{"roles":["wiki"]}"#, r#"{"notify":"report"}"#),
        ],
    ),
    ("위키 보고서", &[("report", "보고서", "manual", "{}", r#"{"where":"new_note","notify":"chat","into":{"roles":["record"]}}"#)]),
];

/// 기본 지침 노트(LLM 위키의 "스키마" 층, Karpathy gist) — 처음 켤 때 위키 폴더에 한 번 만든다. 사람이 고치는 노트다(잠금·AI 표식 없음).
pub const GUIDE_NOTE_TITLE: &str = "위키 운영 지침";
pub const GUIDE_NOTE_BODY: &str = include_str!("../../../../specs/brain/defaults/wiki-guide.ko.md");

/// 기본 세트 단계의 자연어 줄과 지침(PLAN-2026-11-13 §1.3 정규형) — 유형별. `{source}`·`{wiki}` 는 그 역할 폴더의 지금 이름, `{guide}` 는 지침 노트 제목.
/// 지침은 LLM 위키의 들이기·점검·기록 규칙을 단계 몫으로 나눈 것이다(전체 규칙은 지침 노트).
/// ponytail: 줄은 한국어 정규형만 있다 — 단어집이 `ui_lang` 을 따르므로 ko 가 아닌 노트북에는 줄을 깔지 않고(예전처럼 구조로 그린다) 지침만 깐다. 업그레이드 = 로케일별 정규형 표.
pub const SEED_TEXT: [(&str, &str, &str); 4] = [
    (
        "tidy",
        "{source} 폴더의 노트를 분류한다",
        "원본은 사실 그대로의 출처다 — 본문을 고치거나 요약으로 바꾸지 않는다. 자료(모은 글·수집한 글)와 기록(일어난 일·결정·회의) 중 맞는 폴더를 고르고, 날짜·태그 같은 메타데이터만 더한다.",
    ),
    (
        "wiki",
        "이전 결과로 「{guide}」대로 주제 노트를 업데이트한다",
        "새로 들어온 노트와 관련된 주제 노트를 모두 찾아 요약을 지금 근거에 맞게 다시 쓰고 기록에 한 줄을 더한다. 옛 내용과 엇갈리면 둘 다 남기고 어긋남을 밝히며, 모르는 것은 열린 질문으로 둔다. 관련 주제끼리 링크를 잇는다.",
    ),
    (
        "lint",
        "{wiki} 폴더를 점검한다",
        "외톨이 주제, 출처가 사라진 기록 줄, 깨진 링크, 제목이 겹치는 주제, 새 판으로 대체된 출처를 찾아 표시한다. 오래 인용되지 않은 자료는 보관을 제안하고, 노트 자체는 그대로 둔다.",
    ),
    (
        "report",
        "",
        "무엇을 들였고 어느 주제가 바뀌었는지, 점검에서 무엇이 나왔는지 적는다. 다음에 알아볼 질문이나 더 찾아볼 자료가 보이면 함께 적는다.",
    ),
];

/// 기본 단계 한 줄의 지침과 설정(줄·위키 모드) — 처음 켜기(`seed_defaults`)와 기존 노트북 올리기(`brain::upgrade_llm_wiki_defaults`)가 같은 글을 쓴다.
/// 줄은 넣을 폴더 이름이 다 풀릴 때만(못 풀면 예전처럼 구조로 그린다 — 반쯤 빈 줄을 깔지 않는다), ko 노트북만.
pub fn default_step_text(conn: &Connection, workspace_id: &str, kind: &str) -> (&'static str, Map<String, Value>) {
    let ko = super::passed::resolve_ui_lang(conn, workspace_id) == "ko";
    let role_name = |role: &str| -> Option<String> {
        let id = super::brain::folder_with_role(conn, workspace_id, role).ok().flatten()?;
        conn.query_row("SELECT name FROM folders WHERE id=?1", [&id], |r| r.get(0)).optional().ok().flatten()
    };
    let (line_tpl, instruction) = SEED_TEXT.iter().find(|(k, ..)| *k == kind).map(|(_, l, i)| (*l, *i)).unwrap_or(("", ""));
    let mut config = Map::new();
    if kind == "wiki" {
        config.insert("wiki_mode".into(), Value::from("update"));
    }
    let line = line_tpl.replace("{guide}", GUIDE_NOTE_TITLE);
    let line = if line.contains("{source}") {
        role_name("source").map(|s| line.replace("{source}", &s))
    } else if line.contains("{wiki}") {
        role_name("wiki").map(|w| line.replace("{wiki}", &w))
    } else {
        Some(line)
    };
    if let Some(l) = line.filter(|l| ko && !l.is_empty()) {
        config.insert("line".into(), Value::from(l));
    }
    (instruction, config)
}

/// 기본 세트를 깐 적이 있나(노트북 설정 `brain_seeded`).
pub fn is_seeded(conn: &Connection, workspace_id: &str) -> AppResult<bool> {
    Ok(crate::repo::settings::notebook_setting_raw(conn, workspace_id, SEEDED_KEY)?.and_then(|v| v.as_str().map(|s| !s.is_empty())).unwrap_or(false))
}

pub(crate) fn mark_seeded(conn: &Connection, workspace_id: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO workspace_settings(workspace_id, key, value) VALUES (?1, ?2, '\"1\"') ON CONFLICT(workspace_id, key) DO UPDATE SET value=excluded.value",
        params![workspace_id, SEEDED_KEY],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 기본 세트를 **처음 한 번만** 깐다(Z2) — 부팅 재심기·재주장은 없다. 이미 깔았으면 None(지운 기본 카드는 되살리지 않는다 — [액션 추가]의 예시로 다시 만든다).
/// 깔면 그룹 둘(꺼진 채 · 지금 정의가 곧 통과 버전 — E4 "기본은 통과로 시작") + 단계 행(`builtin_key` = 유형 id, 출신 표시) + 상태 행. 반환: (유형, 자동화 id) 목록.
/// 부르는 곳: 세컨드 브레인 처음 켜기(`brain::enable_tx` — 역할 폴더를 만든 뒤라 분류·위키 폴더가 있다) · 위키 섹션을 실어 온 가져오기.
pub fn seed_defaults(conn: &Connection, workspace_id: &str, now: &str) -> AppResult<Option<Vec<(&'static str, String)>>> {
    if is_seeded(conn, workspace_id)? {
        return Ok(None);
    }
    registry::sync_kinds(conn)?;
    let mut out = vec![];
    for (gi, (name, steps)) in DEFAULT_GROUPS.iter().enumerate() {
        let gid = super::groups::insert_seed_group(conn, workspace_id, name, DEFAULT_REPEAT, gi == 0, now)?;
        for (no, (kind, step_name, tk, scope, result)) in steps.iter().enumerate() {
            let id = new_id();
            let (instruction, config) = default_step_text(conn, workspace_id, kind);
            conn.execute(
                "INSERT INTO automations(id, workspace_id, kind, builtin_key, name, instruction, trigger_kind, trigger_json, scope_json, result_json, config_json, def_hash, group_id, step_no, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, '{}', ?7, ?8, ?9, '', ?10, ?11, ?12, ?12)",
                params![id, workspace_id, kind, step_name, instruction, tk, scope, result, Value::Object(config).to_string(), gid, no as i64, now],
            )
            .map_err(dberr)?;
            conn.execute("INSERT OR IGNORE INTO automation_state(automation_id) VALUES (?1)", [&id]).map_err(dberr)?;
            out.push((*kind, id));
        }
        // 옛 스키마(V123 전 — 이관 시험·V122 이관 안 길)엔 통과 표가 없다: V123 이 지금 정의로 심는다.
        if conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_group_passed')", [], |r| r.get::<_, bool>(0)).map_err(dberr)? {
            super::passed::store(conn, &gid, now)?;
        }
    }
    mark_seeded(conn, workspace_id)?;
    Ok(Some(out))
}

/// 처음 켤 때의 **기본 세트 줄 켜짐** — 그 노트북 brain 소속 기본 역할 행들의 켜짐을 한꺼번에 쓴다. 수집 소속 행은 건드리지 않는다.
/// 노트북 스위치(`brain_on`, Q11)는 따로다(`brain::set_brain_on`) — 끄기는 플래그만 내리고 이 함수를 쓰지 않는다. 사용자 역할(builtin_key NULL)의 켜짐은 사람이 준 값 그대로.
pub fn set_brain_enabled(conn: &Connection, workspace_id: &str, enabled: bool) -> AppResult<()> {
    conn.execute(
        "UPDATE automation_state SET enabled=?1 WHERE automation_id IN
           (SELECT a.id FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id=?2 AND k.surface='brain' AND a.builtin_key IS NOT NULL)",
        params![enabled as i64, workspace_id],
    )
    .map_err(dberr)?;
    // 내장 줄이 머리인 그룹의 켜짐도 같이(그룹 켜짐 = 예약 스위치, V1a). 옛 스키마(V122 전)에서는 그룹이 없다.
    if conn.query_row("SELECT EXISTS (SELECT 1 FROM pragma_table_info('automations') WHERE name='group_id')", [], |r| r.get::<_, bool>(0)).map_err(dberr)? {
        conn.execute(
            "UPDATE automation_groups SET enabled=?1 WHERE id IN
               (SELECT a.group_id FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id=?2 AND k.surface='brain' AND a.builtin_key IS NOT NULL AND a.step_no=0)",
            params![enabled as i64, workspace_id],
        )
        .map_err(dberr)?;
    }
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
/// `full` = 검사(드라이런)까지 — 저장은 `false`(7차 Z1 오너 피드백 "편집은 자유": 덜 채운 정의도 저장된다, 유효성은 검사만 판정하고 예약·실행은 통과 버전만 쓴다).
/// 저장이 끝까지 막는 것 = 데이터 모델을 깨는 것(모르는 칸·객체 아님·표 CHECK 밖 트리거 종류) + 통과 사본 밖 **상태 칸**(알림·등급 — 엔진이 지금 값을 읽어 검사를 비껴간다).
fn validate(spec: &KindSpec, inp: &SaveInput, full: bool) -> AppResult<()> {
    if !super::groups::TRIGGERS.contains(&inp.trigger_kind.as_str()) {
        return Err(invalid(format!("trigger_kind must be one of {:?}", super::groups::TRIGGERS)));
    }
    if full && inp.name.trim().is_empty() {
        return Err(invalid("name is empty"));
    }
    if full && !spec.triggers.contains(&inp.trigger_kind.as_str()) {
        return Err(invalid(format!("trigger_kind '{}' is not allowed for kind '{}'", inp.trigger_kind, spec.id)));
    }
    as_obj(&inp.trigger, "trigger")?;
    let scope = as_obj(&inp.scope, "scope")?;
    keys_within(scope, spec.scope_fields, "scope")?;
    crate::automation::cond::parse(&inp.scope).map_err(invalid)?;
    if let Some(notes) = scope.get("notes") {
        if !notes.as_array().is_some_and(|a| a.iter().all(|v| v.as_str().is_some_and(|s| !s.is_empty()))) {
            return Err(invalid("scope.notes must be a list of non-empty note ids"));
        }
    }
    let config = as_obj(&inp.config, "config")?;
    keys_within(config, spec.config_fields, "config")?;
    if let Some(m) = config.get("scope_mode") {
        if !m.as_str().is_some_and(|s| matches!(s, "new" | "changed" | "all")) {
            return Err(invalid("config.scope_mode must be 'new', 'changed', or 'all'"));
        }
    }
    if let Some(w) = config.get("wiki_mode") {
        if !w.as_str().is_some_and(|s| matches!(s, "add" | "update" | "rewrite")) {
            return Err(invalid("config.wiki_mode must be 'add', 'update', or 'rewrite'"));
        }
    }
    for key in ["guide_note_id", "line", "verb_word"] {
        if let Some(v) = config.get(key) {
            if !v.is_string() {
                return Err(invalid(format!("config.{key} must be a string")));
            }
        }
    }
    let result = as_obj(&inp.result, "result")?;
    keys_within(result, &registry::RESULT_FIELDS, "result")?;
    if let Some(nt) = result.get("notify_text") {
        if !nt.is_string() {
            return Err(invalid("result.notify_text must be a string"));
        }
    }
    if let Some(w) = result.get("where").filter(|_| full) {
        if !w.as_str().is_some_and(|w| spec.results.contains(&w)) {
            return Err(invalid(format!("result.where {w} is not allowed for kind '{}'", spec.id)));
        }
    }
    if let Some(n) = result.get("notify") {
        if !n.as_str().is_some_and(|n| registry::NOTIFY.contains(&n)) {
            return Err(invalid(format!("result.notify {n} is not one of {:?}", registry::NOTIFY)));
        }
    }
    if full && result.contains_key("move_to") && !spec.actions.contains(&"move_note") {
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

/// `config.profile_id`(AI 프로필, PLAN-2026-11-11 W2) — 문자열이어야 하고 `check_profile` 을 통과해야 한다.
fn validate_profile(conn: &Connection, inp: &SaveInput) -> AppResult<()> {
    let Some(v) = inp.config.get("profile_id") else { return Ok(()) };
    check_profile(conn, &inp.workspace_id, v.as_str().ok_or_else(|| invalid("config.profile_id must be a string"))?)
}

/// 이 노트북이 외부 전송을 막았으면(`ai_enabled` 꺼짐 = 기존 프라이버시 관문) 클라우드 프로필은 못 고른다. 실행 때도 같은 관문(`privacy_gate_ok`)이 막지만 저장 때 먼저 알린다.
/// 빈 id(= 기본)·모르는 id(다른 기기에서 온 값)는 막지 않는다 — 실행이 기본으로 돌리고 표에 표시한다.
fn check_profile(conn: &Connection, workspace_id: &str, id: &str) -> AppResult<()> {
    use crate::repo::ai;
    if id.is_empty() {
        return Ok(());
    }
    let settings = crate::repo::settings::get_all(conn)?;
    let known = id == ai::MAIN_AI_PROFILE || settings.get("ai_profiles").and_then(Value::as_array).is_some_and(|a| a.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(id)));
    if !known {
        return Ok(());
    }
    // 호출 없는 사전 판정 — 관문의 probe(1~2단계; 사다리는 실행이 본다). 거절 진단은 probe_* 코드.
    use ai::gateway::{AiRefusal, AiRequest, Budget, ContextUse, Deadline, Gateway, Level, ProfileSel, Refuse};
    let req = AiRequest {
        feature: "brain:profile_pick",
        workspace_id,
        profile: ProfileSel::Id(id),
        level: Level::Exempt("profile pick only checks where notes would go; the run checks the ladder"),
        budget: Budget::Exempt("no call"),
        context: ContextUse::None,
        deadline: Deadline::Interactive,
        refuse: Refuse::Err,
        require_enabled: false,
    };
    match Gateway::probe(conn, &req) {
        Ok(()) => Ok(()),
        Err(AiRefusal::PrivacyBlocked) => Err(invalid("this notebook does not send notes to external AI — pick a local AI profile")),
        Err(AiRefusal::ProviderInvalid(m)) => Err(crate::error::AppError::Validation(m)),
        Err(r) => Err(r.into_app_error(ai::gateway::Surface::Automation)),
    }
}

/// 줄의 AI 프로필만 바꾼다(`config.profile_id`). "" = 기본으로 되돌림. 프로필을 받는 유형(`config_fields` 에 `profile_id`)만.
/// 통과 사본은 이 칸을 싣지 않는다(상태) — 바꿔도 "검사 필요"가 되지 않는 좁은 길.
pub fn set_profile(conn: &Connection, id: &str, profile_id: &str) -> AppResult<()> {
    let row: Option<(String, String)> = conn.query_row("SELECT workspace_id, kind FROM automations WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)?;
    let (ws, kind) = row.ok_or_else(|| AppError::NotFound(format!("automation not found: {id}")))?;
    if !registry::kind(&kind).is_some_and(|k| k.config_fields.contains(&"profile_id")) {
        return Err(invalid(format!("kind '{kind}' does not use an AI profile")));
    }
    if profile_id.len() > 32 {
        return Err(invalid("profile id is too long"));
    }
    check_profile(conn, &ws, profile_id)?;
    if profile_id.is_empty() {
        conn.execute("UPDATE automations SET config_json=json_remove(config_json,'$.profile_id') WHERE id=?1", [id]).map_err(dberr)?;
    } else {
        conn.execute("UPDATE automations SET config_json=json_set(config_json,'$.profile_id',?2) WHERE id=?1", params![id, profile_id]).map_err(dberr)?;
    }
    Ok(())
}

/// 줄의 알림 유무만 바꾼다 — `result.notify`(`registry::NOTIFY`). 통과 사본이 싣지 않는 칸이라 "검사 필요"를 만들지 않는 좁은 길.
pub fn set_notify(conn: &Connection, id: &str, notify: &str) -> AppResult<()> {
    if !registry::NOTIFY.contains(&notify) {
        return Err(invalid(format!("notify {notify} is not one of {:?}", registry::NOTIFY)));
    }
    if matches!(notify, "fail" | "approve") && conn.query_row("SELECT 1 FROM automations WHERE id=?1 AND kind='answer'", [id], |_| Ok(())).optional().map_err(dberr)?.is_some() {
        return Err(invalid("an answer role is delivered as a chat turn — notify 'fail'/'approve' does not apply"));
    }
    let n = conn.execute("UPDATE automations SET result_json=json_set(result_json,'$.notify',?2) WHERE id=?1", params![id, notify]).map_err(dberr)?;
    if n == 0 {
        return Err(AppError::NotFound(format!("automation not found: {id}")));
    }
    Ok(())
}

/// 사용자 역할 유형(`move`·`meta`, W4)의 모양 — 범위 폴더가 권한표(`policy::role_allows`)상 그 동작을 할 수 있는 곳인가.
/// 자동화는 세컨드 브레인 폴더(위키 빼고)에서 꺼내고(MoveOut, 6차 H3) 자료·기록·규칙으로만 넣으며(MoveIn), 메타는 자료·기록에서만 붙는다 — 저장 때 막지 않으면 실행마다 조용히 거부된다.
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
    if !matches!(inp.kind.as_str(), "move" | "meta" | "summarize" | "rewrite") {
        return Ok(());
    }
    let scope = roles::resolve_folders(conn, &inp.workspace_id, Some(&inp.scope))?;
    // 가져오기가 못 맞춘 폴더(`group_io`)는 이름 표로 남는다 — 그 칸만 "폴더가 하나는 있어야"를 늦춘다(꺼진·검사 전 그룹이고 검사가 missing_folder 로 막는다).
    let missing = |v: &Value| -> AppResult<bool> {
        match v.get("missing_folders") {
            None => Ok(false),
            Some(m) if m.as_array().is_some_and(|a| !a.is_empty() && a.iter().all(Value::is_string)) => Ok(true),
            Some(_) => Err(invalid("missing_folders must be a non-empty list of folder names")),
        }
    };
    let (scope_missing, dest_missing) = (missing(&inp.scope)?, missing(&inp.result)?);
    let notes_scope = inp.scope.get("notes").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
    let input_prev = inp.id.as_deref().is_some_and(|id| {
        conn.query_row("SELECT input_source FROM automations WHERE id=?1", [id], |r| r.get::<_, String>(0))
            .ok()
            .as_deref()
            == Some("prev")
    });
    if !input_prev && scope.is_empty() && !scope_missing && !notes_scope {
        // `scope_empty:` 토큰 = 화면 문구(`roles.rn_scope_empty`) — 영문 그대로는 "저장 규칙에 맞지 않아요" 일반 문구로만 보였다(2026-11-17 감사).
        return Err(invalid("scope_empty: scope must name at least one folder of this notebook"));
    }
    if inp.scope.get("tags").is_some_and(|t| !t.as_array().is_some_and(|a| a.iter().all(Value::is_string))) {
        return Err(invalid("scope.tags must be a list of tag names"));
    }
    let scope_roles = roles::folder_roles(conn, &scope)?;
    let all_source = !scope_roles.is_empty() && scope_roles.iter().all(|r| *r == Some(Role::Source));
    let any_source = scope_roles.iter().any(|r| *r == Some(Role::Source));
    if matches!(inp.kind.as_str(), "move" | "meta") && all_source && inp.trigger_kind != "arrive" {
        return Err(invalid("a role on the tidy source folder runs with tidy — trigger_kind must be 'arrive'"));
    }
    if let Some(m) = inp.trigger.get("settle_min") {
        if !m.as_i64().is_some_and(|m| (1..=1440).contains(&m)) {
            return Err(invalid("trigger.settle_min must be 1..=1440"));
        }
    }
    match inp.kind.as_str() {
        "move" => {
            // 6차 H3: 세컨드 브레인 폴더 어디서든(원천만이던 규칙 폐지). 원천과 다른 폴더를 섞으면 반은 정돈에 실리고 반은 따로 돈다 — 메타와 같이 거부.
            if any_source && !all_source {
                return Err(invalid("a move role's scope must be source folders or other second-brain folders, not a mix"));
            }
            if !scope_roles.iter().all(|r| role_allows(*r, ActionKind::MoveOut)) {
                return Err(invalid("move_out_folder: a move role can take notes out of source, material, record or rules folders only (not the wiki)"));
            }
            if inp.trigger_kind == "repeat" {
                validate_repeat(&inp.trigger)?;
            }
            let dest = roles::resolve_folders(conn, &inp.workspace_id, inp.result.get("move_to"))?;
            if dest.is_empty() && dest_missing {
                return Ok(());
            }
            if dest.len() != 1 {
                return Err(invalid("result.move_to must name exactly one folder of this notebook"));
            }
            if !role_allows(roles::folder_roles(conn, &dest)?[0], ActionKind::MoveIn) {
                return Err(invalid("result.move_to must be a material, record or rules folder"));
            }
        }
        "summarize" => {
            if inp.trigger_kind == "repeat" {
                validate_repeat(&inp.trigger)?;
            }
            let dest = roles::resolve_folders(conn, &inp.workspace_id, inp.result.get("into"))?;
            if dest.is_empty() && !dest_missing {
                return Err(invalid("result.into must name at least one folder of this notebook"));
            }
        }
        "rewrite" => {
            if inp.trigger_kind == "repeat" {
                validate_repeat(&inp.trigger)?;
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

/// `repeat` 트리거 `{rrule, time?, times?[], start, interval_hours?, quiet?}`(X2) — 모든 사용자 역할·그룹이 같은 모양(슬롯 계산 `due::repeat_latest_slot`).
/// 시각은 `time` · `times`(HH:MM 1..=24개) · `interval_hours`(1..=23 — 24 는 하루 한 번이라 `time` 으로) 중 하나 이상. 있는 칸은 모양이 맞아야 한다.
pub(crate) fn validate_repeat(trigger: &Value) -> AppResult<()> {
    use crate::repo::schedule::parse_hhmm_min;
    let s = |k: &str| trigger.get(k).and_then(Value::as_str).unwrap_or_default();
    let base = crate::repo::schedule::rrule::parse(s("rrule")).is_ok() && chrono::NaiveDate::parse_from_str(s("start"), "%Y-%m-%d").is_ok();
    let time_ok = trigger.get("time").is_none_or(|t| t.as_str().and_then(parse_hhmm_min).is_some());
    let times_ok = trigger.get("times").is_none_or(|t| t.as_array().is_some_and(|a| (1..=24).contains(&a.len()) && a.iter().all(|x| x.as_str().and_then(parse_hhmm_min).is_some())));
    let interval_ok = trigger.get("interval_hours").is_none_or(|h| h.as_i64().is_some_and(|h| (1..=23).contains(&h)));
    let quiet_ok = trigger.get("quiet").is_none_or(Value::is_boolean);
    let has_when = ["time", "times", "interval_hours"].iter().any(|k| trigger.get(*k).is_some());
    if !(base && time_ok && times_ok && interval_ok && quiet_ok && has_when) {
        return Err(invalid(
            "a repeating role needs trigger.rrule, trigger.start (YYYY-MM-DD) and one of trigger.time (HH:MM), trigger.times ([HH:MM], 1..=24) or trigger.interval_hours (1..=23); trigger.quiet is true/false",
        ));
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
    if inp.result.get("notify").and_then(Value::as_str).is_some_and(|n| matches!(n, "fail" | "approve")) {
        return Err(invalid("an answer role is delivered as a chat turn — notify 'fail'/'approve' does not apply"));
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
    let rows: Vec<GraphRow> = {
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
    // 이 행이 지금 저장돼 있는 모습(있으면) — 그 행이 이미 내던 간선은 "새로 만드는 순환"이 아니다(다시 저장만 해도 막히지 않게).
    let stored: Option<GraphRow> = conn
        .query_row("SELECT id, kind, trigger_kind, trigger_json, scope_json, result_json FROM automations WHERE id=?1 AND workspace_id=?2", params![candidate.id, ws], |r| {
            Ok(GraphRow { id: r.get(0)?, kind: r.get(1)?, trigger_kind: r.get(2)?, trigger: json_obj(&r.get::<_, String>(3)?), scope: json_obj(&r.get::<_, String>(4)?), result: json_obj(&r.get::<_, String>(5)?) })
        })
        .optional()
        .map_err(dberr)?;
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
    let edges_of = |row: &GraphRow| -> Vec<(String, String)> {
        let mut edges = vec![];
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
        edges
    };
    // 이 저장이 **새로 만드는** 순환만 거부한다(X2 리뷰): 이미 서 있는 순환(이관·SQL·폴더 역할 변경이 남긴 것)은 [검사]의 folder_ping_pong·trigger_cycle 몫이라,
    // 그것 때문에 같은 노트북의 무관한 저장(고쳐서 순환을 푸는 저장 포함)이 막히지 않게. 새 간선 a→b 가 순환을 닫음 = 그래프에서 b 가 a 에 닿는다.
    let old: Vec<(String, String)> = stored.as_ref().map(&edges_of).unwrap_or_default();
    let mine = edges_of(&candidate);
    let mut graph: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
    for (a, b) in rows.iter().flat_map(&edges_of).chain(mine.iter().cloned()) {
        graph.entry(a).or_default().push(b);
    }
    for (a, b) in mine.iter().filter(|e| !old.contains(e) && e.0 != e.1) {
        // b → … → a 를 찾는다(부모를 따라 경로를 낸다).
        let mut parent: std::collections::HashMap<&str, &str> = std::collections::HashMap::new();
        let mut queue = std::collections::VecDeque::from([b.as_str()]);
        while let Some(n) = queue.pop_front() {
            if n == a.as_str() {
                let mut path = vec![a.clone()];
                let mut cur = a.as_str();
                while cur != b {
                    cur = parent[cur];
                    path.push(cur.to_string());
                }
                path.reverse();
                path.insert(0, a.clone());
                return Err(invalid(format!("roles form a cycle: {}", path.join(" → "))));
            }
            for next in graph.get(n).into_iter().flatten() {
                if next != b && !parent.contains_key(next.as_str()) {
                    parent.insert(next, n);
                    queue.push_back(next);
                }
            }
        }
    }
    Ok(())
}

/// 저장 관문에서 통과한 것 — `save` 의 쓰기 반쪽이 쓴다. `stored` = 고치는 행의 지금 범위(scope_json).
struct Checked {
    id: String,
    stored: Option<String>,
}

/// 저장 관문 **전부**(쓰기 없음) — `save` 와 드라이런(`check`, 시작·추가 제안 모달 W4)이 이 한 함수를 지난다. 규칙의 두 번째 사본 금지.
pub fn check(conn: &Connection, inp: &SaveInput) -> AppResult<()> {
    gate(conn, inp, true).map(|_| ())
}

/// `full` = 검사 드라이런(모든 규칙) · `false` = 저장(데이터 모델·상태 칸만 — `validate` 머리 주석). 수집 행(`fetch_*`)은 검사·통과 버전이 없어 저장이 끝까지 본다.
fn gate(conn: &Connection, inp: &SaveInput, full: bool) -> AppResult<Checked> {
    let ws_exists = conn.query_row("SELECT 1 FROM workspaces WHERE id=?1", [&inp.workspace_id], |_| Ok(())).optional().map_err(dberr)?.is_some();
    if !ws_exists {
        return Err(AppError::NotFound(format!("workspace not found: {}", inp.workspace_id)));
    }
    let spec = registry::kind(&inp.kind).ok_or_else(|| invalid(format!("unknown kind '{}'", inp.kind)))?;
    // 유형은 바꿀 수 없다 — 바꾸면 시험 운행·기준선(새 역할 저장 때만 쓰는 것)을 건너뛴 채 다른 일을 하는 역할이 된다. 새 역할로 만든다.
    // 다른 검증보다 먼저 — 새 유형의 모양 오류가 진짜 이유를 가리지 않게.
    if let Some(id) = &inp.id {
        let kind: Option<String> = conn.query_row("SELECT kind FROM automations WHERE id=?1 AND workspace_id=?2", params![id, inp.workspace_id], |r| r.get(0)).optional().map_err(dberr)?;
        if let Some(kind) = kind.filter(|k| *k != inp.kind) {
            return Err(invalid(format!("a role's kind cannot change ('{kind}' → '{}') — make a new role instead", inp.kind)));
        }
    }
    let full = full || spec.surface == "collect" || inp.kind == "answer"; // 질문 답변: answer_tick 이 지금 행을 읽는다(통과 사본 밖) — 저장이 지킨다
    validate(spec, inp, full)?;
    validate_profile(conn, inp)?;
    if full {
        validate_user_kind(conn, inp)?;
    }
    let trigger = as_obj(&inp.trigger, "trigger")?;
    if full && inp.trigger_kind == "after" {
        let prev = trigger.get("after_id").and_then(Value::as_str).ok_or_else(|| invalid("trigger.after_id is required for 'after'"))?;
        if inp.id.as_deref() == Some(prev) {
            return Err(invalid("roles form a cycle: a role cannot run after itself"));
        }
        let exists = conn.query_row("SELECT 1 FROM automations WHERE id=?1 AND workspace_id=?2", params![prev, inp.workspace_id], |_| Ok(())).optional().map_err(dberr)?.is_some();
        if !exists {
            return Err(invalid("trigger.after_id must be a role in this notebook"));
        }
    }
    let stored: Option<String> = match &inp.id {
        None => None,
        Some(id) => Some(
            conn.query_row("SELECT scope_json FROM automations WHERE id=?1 AND workspace_id=?2", params![id, inp.workspace_id], |r| r.get(0))
                .optional()
                .map_err(dberr)?
                .ok_or_else(|| AppError::NotFound(format!("automation not found: {id}")))?,
        ),
    };
    let id = inp.id.clone().unwrap_or_else(new_id);
    if full {
        lint_workspace_graph(
            conn,
            &inp.workspace_id,
            GraphRow { id: id.clone(), kind: inp.kind.clone(), trigger_kind: inp.trigger_kind.clone(), trigger: trigger.clone(), scope: as_obj(&inp.scope, "scope")?.clone(), result: as_obj(&inp.result, "result")?.clone() },
        )?;
    }
    Ok(Checked { id, stored })
}

/// 역할 저장(관문 `gate` → 쓰기). 원격 호출 거부는 커맨드 층(`commands::automation::automation_save`)이 먼저 본다.
/// 새 역할은 꺼진 채로 만든다(켜기는 W4 폼의 몫) · 시험 운행 `TRIAL_RUNS`. 반환: 자동화 id.
pub fn save(conn: &Connection, inp: &SaveInput, now: &str) -> AppResult<String> {
    save_in(conn, inp, &Placement::default(), now)
}

/// 저장 그룹 안 자리(V1a, `automation_save` 의 group_id·step_no·input_source). 비면 새 행은 `groups::adopt`(평평한 칸에서 자리 — 옛 화면·제안 적용 길), 고치는 행은 제자리.
#[derive(Debug, Clone, Default)]
pub struct Placement {
    pub group_id: Option<String>,
    pub step_no: Option<i64>,
    /// 'prev' | 'folder'. None = 새 행 'folder' · 고칠 때 그대로.
    pub input_source: Option<String>,
}

/// `save` + 그룹 자리. group_id 를 주면 단계 행의 트리거는 무의미하므로 덮어쓴다 — 정돈 원천 범위면 'arrive'(관문 규칙), 아니면 'manual', 둘 다 `{}`.
/// 예약은 그룹 트리거가 정한다(automation/mod.rs). 기본 세트에서 온 줄도 같다(7차 — 코드 소유 칸 없음).
pub fn save_in(conn: &Connection, inp: &SaveInput, place: &Placement, now: &str) -> AppResult<String> {
    if let Some(s) = place.input_source.as_deref() {
        if !matches!(s, "prev" | "folder") {
            return Err(invalid("input_source must be 'prev' or 'folder'"));
        }
    }
    let cleaned = clear_missing(conn, inp)?;
    let inp = &cleaned;
    let forced;
    let inp = match &place.group_id {
        Some(gid) => {
            if super::groups::group_ws(conn, gid)? != inp.workspace_id {
                return Err(invalid("group_id belongs to another notebook"));
            }
            let rides = crate::automation::roles::rides_tidy(conn, &inp.workspace_id, &inp.scope)?;
            forced = SaveInput { trigger_kind: if rides { "arrive" } else { "manual" }.into(), trigger: Value::Object(Map::new()), ..inp.clone() };
            &forced
        }
        _ => inp,
    };
    let is_new = inp.id.is_none();
    let id = save_row(conn, inp, now)?;
    if let Some(s) = place.input_source.as_deref() {
        conn.execute("UPDATE automations SET input_source=?2 WHERE id=?1", params![id, s]).map_err(dberr)?;
    }
    match &place.group_id {
        Some(gid) => {
            super::groups::place(conn, &id, gid, place.step_no)?;
        }
        None if is_new => super::groups::adopt(conn, &id, now)?,
        None => {}
    }
    Ok(id)
}

/// 가져오기 빈칸 표(`missing_folders`, `group_io`)는 그 칸이 폴더를 얻으면 서버가 지운다 — 화면이 범위·결과 객체를 펼쳐 폴더만 바꿔 보내도 표가 남아
/// [검사]가 영영 `missing_folder` 로 막히지 않게.
fn clear_missing(conn: &Connection, inp: &SaveInput) -> AppResult<SaveInput> {
    let mut out = inp.clone();
    if !crate::automation::roles::resolve_folders(conn, &inp.workspace_id, Some(&inp.scope))?.is_empty() {
        if let Some(o) = out.scope.as_object_mut() {
            o.remove("missing_folders");
        }
    }
    let mut dest = vec![];
    for k in ["move_to", "into"] {
        dest.extend(crate::automation::roles::resolve_folders(conn, &inp.workspace_id, inp.result.get(k))?);
    }
    if !dest.is_empty() {
        if let Some(o) = out.result.as_object_mut() {
            o.remove("missing_folders");
        }
    }
    Ok(out)
}

fn save_row(conn: &Connection, inp: &SaveInput, now: &str) -> AppResult<String> {
    let Checked { id, stored } = gate(conn, inp, false)?;
    let text = |v: &Value| v.to_string();
    // 새 유형(move·meta)은 부팅 동기화 전 DB(테스트·첫 저장)에서도 FK 가 걸리게 — 멱등 upsert 라 싸다.
    registry::sync_kinds(conn)?;
    let model = inp.model.as_deref().map(str::trim).filter(|m| !m.is_empty());
    if stored.is_some() {
        conn.execute(
            "UPDATE automations SET kind=?1, name=?2, instruction=?3, condition=?4, trigger_kind=?5, trigger_json=?6, scope_json=?7, result_json=?8, config_json=?9,
                    grade_overrides_json=?10, rank=?11, model=?12, updated_at=?13 WHERE id=?14",
            params![inp.kind, inp.name, inp.instruction, inp.condition, inp.trigger_kind, text(&inp.trigger), text(&inp.scope), text(&inp.result), text(&inp.config), text(&inp.grade_overrides), inp.rank, model, now, id],
        )
        .map_err(dberr)?;
        // 범위가 넓어졌으면(폴더·태그) 새로 범위에 든 기존 노트는 기준선 — 고쳐 저장했다고 옛 노트를 몰래 처리하지 않는다(새 역할과 같은 기본).
        if let (Some(old_scope), true) = (&stored, matches!(inp.kind.as_str(), "move" | "meta")) {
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
            params![id, inp.workspace_id, inp.kind, inp.name, inp.instruction, inp.condition, inp.trigger_kind, text(&inp.trigger), text(&inp.scope), text(&inp.result), text(&inp.config), text(&inp.grade_overrides), if matches!(inp.kind.as_str(), "move" | "meta") { TRIAL_RUNS } else { 0 }, rank, model, now],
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
        // 기본 세트는 처음 한 번만(Z2) — 다시 불러도 깔지 않는다.
        assert!(seed_defaults(&conn, &ws, "2026-11-10T00:00:00Z").unwrap().is_none());
        assert_eq!(runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id, builtin);
    }

    /// 7차 Z1·Z2 — 기본 정돈의 **모든 칸**을 고칠 수 있고(코드 소유 칸 없음), 다시 심지 않으니 고친 값이 그대로 남는다. 지우면 되살아나지 않는다.
    #[test]
    fn default_rows_are_fully_editable_and_never_reclaimed_or_reseeded() {
        let (conn, ws) = brain_db();
        let id = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let mut inp = passed_input(&conn, &ws, &id);
        let material = folder(&conn, &ws, "material");
        inp.name = "받은 노트 분류".into();
        inp.scope = json!({ "roles": ["source"] });
        inp.result = json!({ "where": "note_itself", "move_to": { "folders": [material] } });
        inp.instruction = "영수증은 자료로".into();
        save(&conn, &inp, "2026-11-10T00:00:00Z").unwrap();
        assert!(seed_defaults(&conn, &ws, "2026-11-11T00:00:00Z").unwrap().is_none(), "부팅·켜기가 다시 심지 않는다");
        let (name, result, hash): (String, String, String) = conn.query_row("SELECT name, result_json, def_hash FROM automations WHERE id=?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(name, "받은 노트 분류");
        assert_eq!(serde_json::from_str::<Value>(&result).unwrap()["move_to"]["folders"][0], json!(material), "고친 칸이 그대로");
        assert_eq!(hash, "", "코드 소유 해시 없음");
        let gid: String = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [&id], |r| r.get(0)).unwrap();
        super::super::groups::delete_group(&conn, &gid).unwrap();
        assert!(seed_defaults(&conn, &ws, "t").unwrap().is_none());
        assert!(runs::state_of(&conn, &ws, "tidy").unwrap().is_none(), "지운 기본 카드는 되살아나지 않는다");
    }

    /// 저장된 행 그대로의 저장 입력.
    fn passed_input(conn: &Connection, ws: &str, id: &str) -> SaveInput {
        conn.query_row("SELECT kind, name, trigger_kind, trigger_json, scope_json, result_json, config_json FROM automations WHERE id=?1", [id], |r| {
            let p = |i: usize| -> rusqlite::Result<Value> { Ok(serde_json::from_str(&r.get::<_, String>(i)?).unwrap()) };
            Ok(SaveInput { workspace_id: ws.into(), id: Some(id.into()), kind: r.get(0)?, name: r.get(1)?, trigger_kind: r.get(2)?, trigger: p(3)?, scope: p(4)?, result: p(5)?, config: p(6)?, grade_overrides: json!({}), ..Default::default() })
        })
        .unwrap()
    }

    #[test]
    fn grade_overrides_tighten_only() {
        let (conn, ws) = brain_db();
        let mut inp = user_role(&ws, "tidy");
        inp.grade_overrides = json!({ "add_meta": "approve", "move_source_to_role": "review" });
        save(&conn, &inp, "t").unwrap();
        inp.grade_overrides = json!({ "overwrite_human_meta": "auto" });
        assert!(check(&conn, &inp).unwrap_err().to_string().contains("stricter"));
        inp.grade_overrides = json!({ "delete": "forbid" });
        assert!(check(&conn, &inp).is_err(), "유형 목록 밖 동작");
        inp.grade_overrides = json!({ "add_meta": "sometimes" });
        assert!(check(&conn, &inp).is_err(), "모르는 등급");
    }

    #[test]
    fn registry_rejects_triggers_results_and_fields_the_kind_does_not_allow() {
        let (conn, ws) = brain_db();
        let mut inp = user_role(&ws, "answer");
        inp.trigger_kind = "arrive".into();
        assert!(check(&conn, &inp).is_err(), "질문 답변은 arrive 불가");
        let mut inp = user_role(&ws, "report");
        inp.result = json!({ "move_to": { "roles": ["record"] } });
        assert!(check(&conn, &inp).is_err(), "보고서는 옮기지 않는다");
        let mut inp = user_role(&ws, "tidy");
        inp.result = json!({ "where": "new_note" });
        assert!(check(&conn, &inp).is_err());
        let mut inp = user_role(&ws, "tidy");
        inp.scope = json!({ "sql": "1=1" });
        assert!(check(&conn, &inp).is_err());
        let mut inp = user_role(&ws, "nope");
        inp.kind = "nope".into();
        assert!(check(&conn, &inp).is_err());
        let ok = user_role(&ws, "tidy");
        assert_eq!(conn.query_row("SELECT trial_left FROM automations WHERE id=?1", [save(&conn, &ok, "t").unwrap()], |r| r.get::<_, i64>(0)).unwrap(), 0, "시험 운행은 옮기기·메타만");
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
        assert!(check(&conn, &mover(&material, &record)).unwrap_err().to_string().contains("cycle"));
        // 간접: 기본 정돈(원천 → 자료·기록·규칙)이 있으니 자료 → 원천(역할 이름) 은 원천 → 자료 → 원천.
        let mut back = user_role(&ws, "tidy");
        back.scope = json!({ "roles": ["material"] });
        back.result = json!({ "move_to": { "roles": ["source"] } });
        assert!(check(&conn, &back).unwrap_err().to_string().contains("cycle"));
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
        assert!(check(&conn, &after(Some(c.clone()), &d)).unwrap_err().to_string().contains("cycle"));
        assert!(check(&conn, &after(Some(c.clone()), &c)).unwrap_err().to_string().contains("cycle"), "자기 자신 뒤");
        assert!(check(&conn, &after(None, "elsewhere")).is_err(), "다른 노트북·없는 역할 뒤");
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        assert!(save(&conn, &after(None, &tidy), "t").is_ok(), "7차: 기본 줄도 보통 줄(뒤에 달 수 있다)");
        let mut stage = user_role(&ws, "lint");
        stage.trigger_kind = "manual".into();
        stage.scope = json!({ "roles": ["wiki"] });
        assert!(save(&conn, &stage, "t").is_ok(), "7차 Z5: 위키 점검도 보통 단계로 저장된다");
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
        assert!(!crate::repo::automation::brain::is_enabled(&conn, &ws).unwrap(), "줄 켜짐은 노트북 스위치(brain_on)가 아니다");
        crate::repo::automation::brain::set_brain_on(&conn, &ws, true).unwrap();
        assert!(crate::repo::automation::brain::is_enabled(&conn, &ws).unwrap());
        assert_eq!(runs::enabled_workspaces(&conn, "brain").unwrap(), vec![ws.clone()]);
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
        let err = |i: &SaveInput| check(&conn, i).unwrap_err().to_string();
        // 6차 H3: 원천 밖(자료·기록·규칙)에서도 꺼낸다 — 위키는 안 된다 · 원천과 섞으면 안 된다.
        let mut from_material = mv(json!({ "folders": [material] }), json!({ "folders": [record] }));
        from_material.trigger_kind = "manual".into();
        save(&conn, &from_material, "t").unwrap();
        assert!(err(&mv(json!({ "folders": [wiki] }), json!({ "folders": [record] }))).contains("move_out_folder"), "위키에서는 꺼내지 않는다");
        assert!(err(&mv(json!({ "roles": ["source", "material"] }), json!({ "folders": [record] }))).contains("not a mix"));
        assert!(err(&mv(json!({ "roles": ["source"] }), json!({ "folders": [wiki] }))).contains("material, record or rules"));
        assert!(err(&mv(json!({ "roles": ["source"] }), json!({ "folders": [record, material] }))).contains("exactly one"));
        assert!(err(&mv(json!({}), json!({ "folders": [record] }))).contains("scope_empty: "), "화면 문구 토큰(roles.rn_scope_empty)");
        let mut manual = mv(json!({ "roles": ["source"] }), json!({ "folders": [record] }));
        manual.trigger_kind = "manual".into();
        assert!(check(&conn, &manual).is_err(), "옮기기는 정돈과 함께만(arrive)");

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
        assert_eq!(ranks, vec![0, 1, 2, 3, 4], "자료 → 기록 옮기기(6차 H3) 포함");
    }

    /// W2 — `config.profile_id`: 문자열만 · 클라우드 프로필은 외부 전송을 막은 노트북에서 못 고른다 · 로컬 프로필은 언제나 · 모르는 id 는 통과 ·
    /// 내장 정돈 줄의 프로필은 전용 길(`set_profile`)로 바뀌고, 정의가 바뀌어 재심어도 남는다.
    #[test]
    fn role_ai_profile_is_validated_and_survives_reseeding_on_builtin_rows() {
        let (mut conn, ws) = brain_db();
        let mut e = std::collections::BTreeMap::new();
        e.insert("ai_profiles".to_string(), json!([{ "id": "cloud", "name": "클라우드", "provider": "openai", "endpoint": "", "api_key": "sk-x", "model": "m" }, { "id": "loc", "name": "로컬", "provider": "ollama", "endpoint": "", "api_key": "", "model": "q" }]));
        crate::repo::settings::set(&mut conn, &e).unwrap();
        let with = |id: Value| {
            let mut i = user_role(&ws, "meta");
            i.scope = json!({ "roles": ["material"] });
            i.config = json!({ "fields": ["tags"], "profile_id": id });
            i
        };
        let err = |i: &SaveInput| save(&conn, i, "t").unwrap_err().to_string();
        assert!(err(&with(json!(5))).contains("string"));
        // 이 노트북은 외부 전송을 켠 적이 없다(ai_enabled 기본 꺼짐) → 클라우드 프로필 거부, 로컬·기본·모르는 id 는 통과.
        assert!(err(&with(json!("cloud"))).contains("external AI"));
        save(&conn, &with(json!("loc")), "t").unwrap();
        save(&conn, &with(json!("")), "t").unwrap();
        save(&conn, &with(json!("elsewhere")), "t").unwrap();
        // 내장 정돈 줄 — 전용 길(`set_profile`)로 바꾼다. `save` 는 여전히 config 편집을 거부한다.
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        set_profile(&conn, &tidy, "loc").unwrap();
        assert!(set_profile(&conn, &tidy, "cloud").unwrap_err().to_string().contains("external AI"));
        let report = runs::state_of(&conn, &ws, "report").unwrap().unwrap().id;
        assert!(set_profile(&conn, &report, "loc").is_err(), "보고서는 모델을 안 부른다");
        let parse = |s: &str| serde_json::from_str::<Value>(s).unwrap();
        assert!(seed_defaults(&conn, &ws, "t2").unwrap().is_none());
        let cfg: String = conn.query_row("SELECT config_json FROM automations WHERE id=?1", [&tidy], |r| r.get(0)).unwrap();
        assert_eq!(parse(&cfg)["profile_id"], "loc", "고른 프로필이 남는다");
        set_profile(&conn, &tidy, "").unwrap();
        let cfg: String = conn.query_row("SELECT config_json FROM automations WHERE id=?1", [&tidy], |r| r.get(0)).unwrap();
        assert!(parse(&cfg).get("profile_id").is_none());
    }

    /// W5(2차) — 기본 줄의 알림 유무(`result.notify`): 전용 길로 바뀌고, 모르는 값은 거부, 다시 심지 않으니 남는다. 보고서 줄의 silent 는 챗 배달을 끈다.
    #[test]
    fn builtin_notify_is_set_by_the_narrow_path_and_survives() {
        let (conn, ws) = brain_db();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let res = |id: &str| -> Value { serde_json::from_str(&conn.query_row::<String, _, _>("SELECT result_json FROM automations WHERE id=?1", [id], |r| r.get(0)).unwrap()).unwrap() };
        assert!(set_notify(&conn, &tidy, "loud").is_err());
        assert!(matches!(set_notify(&conn, "nope", "silent"), Err(AppError::NotFound(_))));
        set_notify(&conn, &tidy, "silent").unwrap();
        assert_eq!(res(&tidy)["notify"], "silent");
        assert!(seed_defaults(&conn, &ws, "t2").unwrap().is_none());
        assert_eq!(res(&tidy)["notify"], "silent");
        assert!(res(&tidy).get("move_to").is_some());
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
        assert!(check(&conn, &edit).unwrap_err().to_string().contains("kind cannot change"));
        edit.kind = "meta".into();
        edit.scope = json!({ "folders": [material, record] });
        save(&conn, &edit, "t").unwrap();
        let status = |n: &str| conn.query_row("SELECT status FROM automation_ledger WHERE automation_id=?1 AND note_id=?2", params![id, n], |r| r.get::<_, String>(0)).optional().unwrap();
        assert_eq!(status(&rec).as_deref(), Some("baseline"), "새로 범위에 든 기존 노트");
        assert_eq!(status(&fresh), None, "옛 범위의 아직 안 본 노트는 그대로 후보");
    }

    /// 리뷰 수정 — 질문 답변 역할만 있는 노트북에 부팅이 기본 역할을 심지 않는다(7차 Z2: 부팅 재심기가 없다).
    #[test]
    fn boot_skips_notebooks_with_only_answer_roles() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        registry::sync_kinds(&conn).unwrap();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('w','n','t')", []).unwrap();
        conn.execute("INSERT INTO automations(id, workspace_id, kind, name, created_at, updated_at) VALUES ('q','w','answer','질문','t','t')", []).unwrap();
        registry::sync_kinds(&conn).unwrap();
        assert_eq!(crate::repo::automation::brain::status(&conn, "w").unwrap().roles, 0);
    }

    /// W3 (§2.2 저장 칸) — 자연어 액션의 새 config 키·scope.notes·result.notify_text 가 저장/조회에서 조용히 떨어지지 않고 잘못된 값은 거부된다.
    #[test]
    fn nl_storage_fields_roundtrip_and_validate() {
        let (conn, ws) = brain_db();
        let record = folder(&conn, &ws, "record");
        let mut inp = user_role(&ws, "자연어 옮기기");
        inp.kind = "move".into();
        inp.trigger_kind = "manual".into();
        inp.scope = json!({ "notes": ["note-1", "note-2"] });
        inp.result = json!({ "where": "note_itself", "move_to": { "folders": [record] }, "notify": "chat", "notify_text": "끝나고 챗으로 알려준다" });
        inp.config = json!({
            "scope_mode": "changed",
            "guide_note_id": "guide-note-1",
            "line": "「회의록」 노트를 「지침」대로 기록 폴더로 옮긴다",
            "verb_word": "옮긴다"
        });
        let id = save(&conn, &inp, "t").unwrap();
        let (s_json, r_json, c_json): (String, String, String) = conn
            .query_row("SELECT scope_json, result_json, config_json FROM automations WHERE id=?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        let s: Value = serde_json::from_str(&s_json).unwrap();
        let r: Value = serde_json::from_str(&r_json).unwrap();
        let c: Value = serde_json::from_str(&c_json).unwrap();
        assert_eq!(s["notes"], json!(["note-1", "note-2"]));
        assert_eq!(r["notify_text"], json!("끝나고 챗으로 알려준다"));
        assert_eq!(c["scope_mode"], json!("changed"));
        assert_eq!(c["guide_note_id"], json!("guide-note-1"));
        assert_eq!(c["line"], json!("「회의록」 노트를 「지침」대로 기록 폴더로 옮긴다"));
        assert_eq!(c["verb_word"], json!("옮긴다"));

        let mut bad = inp.clone();
        bad.config = json!({ "scope_mode": "everything" });
        assert!(check(&conn, &bad).is_err());

        let mut bad_notes = inp;
        bad_notes.scope = json!({ "notes": [123] });
        assert!(check(&conn, &bad_notes).is_err());
    }

    /// W5 — `summarize` · `rewrite` 저장 왕복 시 새 scope/config/result/input_source 키가 유실되지 않는다.
    #[test]
    fn w5_summarize_and_rewrite_roundtrip_and_validate() {
        let (conn, ws) = brain_db();
        let record = folder(&conn, &ws, "record");

        let mut sum = user_role(&ws, "노트 요약");
        sum.kind = "summarize".into();
        sum.trigger_kind = "manual".into();
        sum.scope = json!({ "notes": ["src-1", "src-2"] });
        sum.result = json!({ "into": { "folders": [record] }, "notify": "chat", "notify_text": "요약 완료" });
        sum.config = json!({
            "profile_id": "prof-1",
            "scope_mode": "changed",
            "guide_note_id": "guide-1",
            "line": "핵심만 3줄로 요약한다",
            "verb_word": "요약한다"
        });
        let sid = save(&conn, &sum, "t").unwrap();
        let (s_json, r_json, c_json): (String, String, String) = conn
            .query_row("SELECT scope_json, result_json, config_json FROM automations WHERE id=?1", [&sid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        let s: Value = serde_json::from_str(&s_json).unwrap();
        let r: Value = serde_json::from_str(&r_json).unwrap();
        let c: Value = serde_json::from_str(&c_json).unwrap();
        assert_eq!(s["notes"], json!(["src-1", "src-2"]));
        assert_eq!(r["into"]["folders"], json!([record]));
        assert_eq!(r["notify_text"], json!("요약 완료"));
        assert_eq!(c["profile_id"], json!("prof-1"));
        assert_eq!(c["scope_mode"], json!("changed"));
        assert_eq!(c["guide_note_id"], json!("guide-1"));
        assert_eq!(c["line"], json!("핵심만 3줄로 요약한다"));
        assert_eq!(c["verb_word"], json!("요약한다"));

        let mut missing_into = sum;
        missing_into.id = None;
        missing_into.result = json!({});
        assert!(check(&conn, &missing_into).is_err(), "summarize without result.into must fail");

        let gid = crate::repo::automation::groups::save_group(
            &conn,
            &crate::repo::automation::groups::GroupInput {
                workspace_id: ws.clone(),
                name: "요약→다시쓰기".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                enabled: true,
                rules: None,
                ..Default::default()
            },
            "t",
        )
        .unwrap();
        crate::repo::automation::groups::place(&conn, &sid, &gid, Some(0)).unwrap();

        let mut rew = user_role(&ws, "본문 다듬기");
        rew.kind = "rewrite".into();
        rew.trigger_kind = "manual".into();
        rew.scope = json!({});
        rew.result = json!({ "where": "note_itself" });
        rew.config = json!({
            "scope_mode": "all",
            "guide_note_id": "guide-2",
            "line": "표 형식으로 고쳐 쓴다",
            "verb_word": "고쳐 쓴다"
        });
        let rid = save_in(&conn, &rew, &Placement { group_id: Some(gid.clone()), step_no: Some(1), input_source: Some("prev".into()) }, "t").unwrap();
        let (rc_json, r_input_src): (String, String) = conn
            .query_row("SELECT config_json, input_source FROM automations WHERE id=?1", [&rid], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        let rc: Value = serde_json::from_str(&rc_json).unwrap();
        assert_eq!(r_input_src, "prev");
        assert_eq!(rc["scope_mode"], json!("all"));
        assert_eq!(rc["guide_note_id"], json!("guide-2"));
        assert_eq!(rc["line"], json!("표 형식으로 고쳐 쓴다"));
        assert_eq!(rc["verb_word"], json!("고쳐 쓴다"));

        // `input_source='prev'` 인 rewrite 단계는 scope={} 이어도 save_in + passed::check 를 통과한다.
        let gid2 = crate::repo::automation::groups::save_group(
            &conn,
            &crate::repo::automation::groups::GroupInput {
                workspace_id: ws.clone(),
                name: "요약→다시쓰기2".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                enabled: true,
                rules: None,
                ..Default::default()
            },
            "t",
        )
        .unwrap();
        let mut s2 = user_role(&ws, "요약");
        s2.kind = "summarize".into();
        s2.scope = json!({ "notes": ["src-1"] });
        s2.result = json!({ "into": { "folders": [record] } });
        save_in(&conn, &s2, &Placement { group_id: Some(gid2.clone()), step_no: Some(0), input_source: None }, "t").unwrap();
        let mut r2 = user_role(&ws, "다시쓰기");
        r2.kind = "rewrite".into();
        r2.scope = json!({});
        r2.result = json!({ "where": "note_itself" });
        save_in(&conn, &r2, &Placement { group_id: Some(gid2.clone()), step_no: Some(1), input_source: Some("prev".into()) }, "t").unwrap();
        let rep = crate::repo::automation::passed::check(&conn, &gid2, "t2").unwrap();
        assert!(rep.ok, "prev 단계의 빈 scope 는 검사를 통과해야 한다: {:?}", rep.issues);
    }
}
