//! 줄 → 실행 칸 변환(PLAN-2026-11-17 W2, 오너 결정 4) — **줄 글을 단계 행의 칸(kind·scope·result·config·instruction)으로 바꾸는 유일한 곳**.
//!
//! 원래 프런트 `actionModel.ts::stepSavePayload/newStepPayload` 가 하던 일을 그대로 옮겼다(암묵 규칙 포함): 줄에 없는 칸은 지금 행 값 유지 · 폴더 이름 → id ·
//! 동사 → kind · 둘 곳 → `move_to`/`into`(동사별 칸) · 범위 말 → `scope_mode` · 조건은 읽은 것으로 덮되 파서가 못 읽은(계약 밖) 조건은 지키기.
//! 호출자: 카드 저장(`automation_card_save_lines`) · 모달 다듬기(같은 IPC) · 가져오기(`group_io`) · 검사(`passed::check_nl_group` 의 `nl_line_cols_mismatch`).
//! 파서는 `nl_parser` 한 곳 — 여기는 파서 출력(`StepParse`)을 칸으로 옮기는 순수 함수만 둔다(DB·IPC 없음).
//!
//! 칩 문서 줄(`line.toks`, 줄 글 없이 낱말 칩으로 만든 옛 행)은 이 변환 밖이다 — 줄 글(`config.line`)이 없는 행이라 검사도 보지 않는다.
use super::nl_parser::{LineParseResult, StepParse};
use serde_json::{json, Map, Value};

/// 지금 행의 칸(새 줄이면 `None`).
#[derive(Debug, Clone, PartialEq)]
pub struct RowCols {
    pub kind: String,
    pub name: String,
    pub instruction: String,
    pub condition: String,
    pub scope: Value,
    pub result: Value,
    pub config: Value,
    pub input_source: String,
}

/// 줄에서 만든 저장 칸.
#[derive(Debug, Clone, PartialEq)]
pub struct StepCols {
    pub kind: String,
    pub name: String,
    pub instruction: String,
    pub condition: String,
    pub scope: Value,
    pub result: Value,
    pub config: Value,
    /// `None` = 줄이 정하지 않았다(새 행 기본 'folder', 고칠 때 그대로).
    pub input_source: Option<String>,
}

/// 폴더 이름 → id 와 상태 이름 → 키(못 풀면 None — 조건을 읽지 못한 줄로 본다) — 부르는 쪽이 준다.
pub struct Vocab<'a> {
    pub folders: &'a [(String, String)],
    /// 화면 언어 — 새 단계 이름(옮기기·메타)만 로케일을 따른다.
    pub locale: &'a str,
    /// 칸(`scope`·`move_to`·`into`)이 가리키는 폴더 id 들 — 역할 이름(`roles`)까지 푼다(검사 그물용).
    pub resolve: &'a dyn Fn(Option<&Value>) -> Vec<String>,
    pub status_key: &'a dyn Fn(&str) -> Option<String>,
}

fn obj(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}

/// 폴더 이름(여럿이면 "자료·기록", D3) → id 들. 하나라도 못 풀면 None(줄이 폴더를 말하지 않은 것으로 — 저장된 칸 유지).
fn folder_id(vocab: &Vocab, name: Option<&str>) -> Option<Vec<String>> {
    name?.split('·').map(|n| vocab.folders.iter().find(|(_, f)| f.trim() == n.trim()).map(|(id, _)| id.clone())).collect()
}

/// 칸이 가리키는 폴더(역할 이름까지 푼)가 줄이 말한 폴더와 같은가 — 같으면 칸을 그대로 둔다(역할 범위 `roles` 를 폴더 id 로 못 박지 않게:
/// 메뉴·되돌리기가 화면 문장을 다시 저장해도 "정리할 폴더 = source 역할" 같은 칸이 그대로 남는다, D4).
fn same_folders(vocab: &Vocab, v: Option<&Value>, ids: &[String]) -> bool {
    let mut have = (vocab.resolve)(v);
    let mut want = ids.to_vec();
    have.sort();
    have.dedup();
    want.sort();
    want.dedup();
    !want.is_empty() && have == want
}

/// 칸의 폴더 참조를 줄이 말한 폴더로 — 옛 `folders`·`roles` 는 걷어 낸다.
fn set_folder(base: &Value, ids: &[String]) -> Value {
    let mut m = obj(base);
    m.remove("roles");
    m.insert("folders".into(), json!(ids));
    Value::Object(m)
}

/// 틀의 폴더 참조(`f:<id>` · `r:<역할>`, 화면 `refsOf` 와 같은 모양) → `{folders, roles}`.
pub(crate) fn refs_value(refs: &[String]) -> Value {
    let pick = |p: &str| -> Vec<String> { refs.iter().filter_map(|r| r.strip_prefix(p)).filter(|x| !x.is_empty()).map(String::from).collect() };
    let (folders, roles) = (pick("f:"), pick("r:"));
    let mut m = Map::new();
    if !roles.is_empty() {
        m.insert("roles".into(), json!(roles));
    }
    if !folders.is_empty() {
        m.insert("folders".into(), json!(folders));
    }
    Value::Object(m)
}

/// 칸의 폴더 참조를 틀이 고른 참조로 — 가리키는 폴더가 같으면 그대로(역할 범위를 id 로 못 박지 않는다), 다르면 옛 참조·못 맞춘 이름 표를 걷고 새 참조. 나머지 칸(조건 등)은 그대로.
pub(crate) fn with_refs(base: &Value, refs: &[String], resolve: &dyn Fn(Option<&Value>) -> Vec<String>) -> Value {
    let want = refs_value(refs);
    let (mut have, mut ids) = (resolve(Some(base)), resolve(Some(&want)));
    have.sort();
    have.dedup();
    ids.sort();
    ids.dedup();
    if !ids.is_empty() && have == ids {
        return base.clone();
    }
    let mut m = obj(base);
    for k in ["roles", "folders", "missing_folders"] {
        m.remove(k);
    }
    m.extend(obj(&want));
    Value::Object(m)
}

/// 반복 트리거의 시작일 — 있던 값을 지키고 없으면 오늘. 빠지면 검사(`validate_repeat`)가 영영 실패한다(2026-11-17 감사) — 줄 저장·틀 저장이 같이 쓴다.
pub(crate) fn fill_repeat_start(kind: &str, trig: &mut Value) {
    if kind != "repeat" {
        return;
    }
    if let Some(m) = trig.as_object_mut() {
        if !m.get("start").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
            m.insert("start".into(), json!(chrono::Local::now().format("%Y-%m-%d").to_string()));
        }
    }
}

/// 동사가 도착 폴더를 담는 `result` 칸 — `specs/brain/verb-catalog.yaml` 의 resultFields 첫 칸.
pub fn result_field(kind: &str) -> Option<&'static str> {
    match kind {
        "move" | "tidy" => Some("move_to"),
        "summarize" | "wiki" | "report" => Some("into"),
        _ => None,
    }
}

/// 조건 한 개가 계약 안 칸(낱말로 그릴 수 있는)인가 — `condModel.isKnownField`.
fn known_field(c: &Value) -> bool {
    c.get("field").and_then(Value::as_str).is_some_and(|f| super::cond::FIELDS.contains(&f))
}

fn conds_of(scope: &Value) -> Vec<Value> {
    scope.get("conds").and_then(Value::as_array).map(|a| a.iter().filter(|c| c.get("field").and_then(Value::as_str).is_some()).cloned().collect()).unwrap_or_default()
}

/// 파서가 읽은 조건 — 상태 이름을 키로 풀고, 하나라도 못 풀면 `None`(= 읽지 못한 줄, 저장된 조건을 그대로 둔다).
pub(crate) fn conds_from_parse(sp: &StepParse, vocab: &Vocab) -> Option<Vec<Value>> {
    let mut out = vec![];
    for c in &sp.conds {
        if c.get("field").and_then(Value::as_str) == Some("status") {
            let key = (vocab.status_key)(c.get("value").and_then(Value::as_str).unwrap_or_default())?;
            let mut c = c.clone();
            c["value"] = json!(key);
            out.push(c);
        } else {
            out.push(c.clone());
        }
    }
    Some(out)
}

/// 조건 — 파서가 읽은 것으로 덮되 **조용히 지우지 않는다**. 읽은 조건이 없을 때 저장된 계약 안 조건을 지우는 것은 "이전 글은 그 조건을 말했는데 새 글은 안 말할 때"뿐이다
/// (옛 TS 는 조건 문장을 글에서 찾았다 — 글이 문장을 그리지 못하는 Rust 는 **이전 글을 같은 파서로 읽어** 같은 판정을 한다: 이전 글이 조건을 읽혔다 = 글에 있었다).
fn next_conds(row: Option<&RowCols>, line: &str, read: Option<Vec<Value>>, old_read: &dyn Fn(&str) -> Option<Vec<Value>>) -> Vec<Value> {
    let saved = row.map(|r| conds_of(&r.scope)).unwrap_or_default();
    let Some(read) = read else { return saved };
    if read.is_empty() {
        let known: Vec<&Value> = saved.iter().filter(|c| known_field(c)).collect();
        let old_line = row.and_then(|r| r.config.get("line")).and_then(Value::as_str).unwrap_or_default();
        let was_in_text = !old_line.is_empty() && old_read(old_line).is_some_and(|o| !o.is_empty());
        if known.is_empty() || !was_in_text || line == old_line {
            return saved;
        }
    }
    let mut out = read;
    out.extend(saved.into_iter().filter(|c| !known_field(c)));
    out
}

fn with_conds(scope: Value, conds: &[Value]) -> Value {
    let mut m = obj(&scope);
    m.remove("cond");
    m.remove("conds");
    if !conds.is_empty() {
        m.insert("conds".into(), Value::Array(conds.to_vec()));
    }
    Value::Object(m)
}

/// 글 칸 — 지침이 있거나 조건도 비었으면 지침, 아니면 조건(옮기기는 조건이 매칭 규칙).
pub fn text_field(instruction: &str, condition: &str) -> &'static str {
    if !instruction.trim().is_empty() || condition.trim().is_empty() {
        "instruction"
    } else {
        "condition"
    }
}

/// 줄 글의 동사·둘 곳·범위가 이 단계에 만드는 칸. `row` = 지금 행(새 줄이면 None), `parsed` = 이 줄을 파서가 읽은 것.
pub fn compile_step(row: Option<&RowCols>, line: &str, parsed: Option<&LineParseResult>, vocab: &Vocab, old_read: &dyn Fn(&str) -> Option<Vec<Value>>) -> StepCols {
    let sp = parsed.and_then(|p| p.step.as_ref());
    let verb = sp.and_then(|s| s.verb.as_ref());
    let kind = match (verb, row) {
        (Some(v), _) => v.kind.clone(),
        (None, Some(r)) if r.kind != "answer" => r.kind.clone(),
        _ => "move".to_string(),
    };
    let scope_ref = sp.and_then(|s| s.subject.as_ref()).filter(|s| s.kind == "folder").and_then(|s| folder_id(vocab, s.name.as_deref()));
    let dest_ref = sp.and_then(|s| s.dest.as_ref()).filter(|d| d.kind == "folder").and_then(|d| folder_id(vocab, d.name.as_deref()));
    let wiki_mode = verb.and_then(|v| v.wiki_mode.clone());
    let base_scope = row.map(|r| r.scope.clone()).unwrap_or_else(|| json!({}));
    let base_result = row.map(|r| r.result.clone()).unwrap_or_else(|| json!({}));
    let base_config = row.map(|r| r.config.clone()).unwrap_or_else(|| json!({}));

    // 범위 — 범위에 폴더 칸이 없는 종류(wiki·report: 위키 폴더·기록 폴더가 정한다)는 줄의 폴더·조건을 싣지 않는다.
    // 새 줄도 같다 — 예전엔 새 줄에만 읽은 폴더를 실어 저장 관문(`scope.folders is not allowed`)이 늘 거절했다.
    let spec = super::registry::kind(&kind);
    let keep_scope = spec.is_some_and(|s| !s.scope_fields.contains(&"folders"));
    let scope_base = match &scope_ref {
        Some(id) if !keep_scope && !(row.is_some() && same_folders(vocab, Some(&base_scope), id)) => set_folder(&base_scope, id),
        _ => base_scope.clone(),
    };
    let scope = if keep_scope {
        scope_base
    } else {
        // 동사를 못 읽은 줄은 조건도 읽지 못한 것으로 본다(저장된 조건을 그대로 둔다 — 조용히 지우지 않는다).
        let read = sp.filter(|s| s.verb.is_some()).and_then(|s| conds_from_parse(s, vocab));
        let next = if row.is_none() { read.unwrap_or_default() } else { next_conds(row, line, read, old_read) };
        if row.is_some() && next == conds_of(&base_scope) {
            scope_base
        } else {
            with_conds(scope_base, &next)
        }
    };

    // 결과 — 줄이 둘 곳 폴더를 말했을 때만 동사별 칸에 쓴다. 새 줄은 기본 모양({where, notify})부터.
    let key = result_field(&kind);
    let result = if row.is_none() {
        // where = 그 종류가 허용하는 첫 결과(summarize·wiki·report = new_note) — note_itself 고정이면 검사(full) 관문이 거절한다.
        let where_ = spec.and_then(|s| s.results.first().copied()).unwrap_or("note_itself");
        let mut m: Map<String, Value> = [("where".to_string(), json!(where_)), ("notify".to_string(), json!("silent"))].into_iter().collect();
        match (key, &dest_ref) {
            (Some("move_to"), d) => {
                m.insert("move_to".into(), d.as_ref().map(|id| set_folder(&json!({}), id)).unwrap_or_else(|| json!({})));
            }
            (Some("into"), Some(id)) => {
                m.insert("into".into(), set_folder(&json!({}), id));
            }
            _ => {}
        }
        Value::Object(m)
    } else if let Some(id) = &dest_ref {
        let mut rest = obj(&base_result);
        let old_move = rest.remove("move_to").unwrap_or(Value::Null);
        let old_into = rest.remove("into").unwrap_or(Value::Null);
        let keep = |old: &Value| if same_folders(vocab, Some(old), id) { old.clone() } else { set_folder(old, id) };
        match key {
            Some("move_to") => {
                rest.insert("move_to".into(), keep(&old_move));
            }
            Some("into") => {
                rest.insert("into".into(), keep(&old_into));
            }
            _ => {}
        }
        Value::Object(rest)
    } else {
        base_result
    };

    // 설정 — 줄 글과 읽은 동사 낱말·위키 모드·범위 말. 메타는 채울 칸 기본 tags.
    // 그 종류가 받는 칸만 싣는다(lint 는 scope_mode 가 없다 — "위키 폴더를 점검한다" 를 고치면 저장 관문이 거절했다, 2026-11-17 실기 QA).
    let takes = |k: &str| spec.is_none_or(|s| s.config_fields.contains(&k));
    let mut config = obj(&base_config);
    config.insert("line".into(), json!(line));
    if let Some(w) = verb.map(|v| v.word.as_str()).filter(|w| !w.is_empty() && takes("verb_word")) {
        config.insert("verb_word".into(), json!(w));
    }
    if let Some(m) = wiki_mode.as_ref().filter(|_| takes("wiki_mode")) {
        config.insert("wiki_mode".into(), json!(m));
    }
    if let Some(m) = sp.and_then(|s| s.scope_mode.as_ref()).filter(|_| takes("scope_mode")) {
        config.insert("scope_mode".into(), json!(m));
    }
    if kind == "meta" {
        let has = config.get("fields").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
        if !has {
            config.insert("fields".into(), json!(["tags"]));
        }
    }

    // 글 칸 — 파서가 읽은 지시가 있으면 그것, 없으면 지금 글 그대로(옛 TS 는 글 칸이 조건일 때 지침 칸의 값을 덮어 조건을 비웠다 — 의도적 차이).
    let (cur_instr, cur_cond) = row.map(|r| (r.instruction.as_str(), r.condition.as_str())).unwrap_or(("", ""));
    let field = text_field(cur_instr, cur_cond);
    let parsed_instr = sp.and_then(|s| s.instruction.clone());
    let (instruction, condition) = match (row, parsed_instr) {
        (None, p) => (p.unwrap_or_else(|| clean_text(line)), String::new()),
        (Some(_), Some(p)) => {
            if field == "instruction" {
                (p, cur_cond.to_string())
            } else {
                (cur_instr.to_string(), p)
            }
        }
        (Some(_), None) => (cur_instr.to_string(), cur_cond.to_string()),
    };
    let input_source = match sp.and_then(|s| s.subject.as_ref()) {
        Some(s) if s.kind == "prev" => Some("prev".to_string()),
        _ => None,
    };
    let name = row.map(|r| r.name.clone()).unwrap_or_else(|| new_step_name(&kind, vocab.locale));
    StepCols { kind, name, instruction, condition, scope, result, config: Value::Object(config), input_source }
}

/// 줄 글 → 지침 후보(앞 "· " 와 공백 제거 — 편집기 문단 글).
fn clean_text(line: &str) -> String {
    line.trim_start().trim_start_matches('·').trim().to_string()
}

/// 새 단계 이름 — 옮기기·메타는 화면 이름(`roles.detail_move`·`detail_meta`), 그 밖은 kind 그대로(옛 `actionLabel` 과 같다).
pub(crate) fn new_step_name(kind: &str, locale: &str) -> String {
    let (mv, meta) = match locale {
        "en" => ("Relocate", "Tags · properties"),
        "fr" => ("Relocaliser", "Étiquettes · propriétés"),
        _ => ("옮기기", "태그·속성"),
    };
    match kind {
        "move" => mv.into(),
        "meta" => meta.into(),
        k => k.into(),
    }
}

/// "언제" 줄 → (trigger_kind, trigger). 숫자만 바뀐 글은 기존 숫자 패치(`patch_when_trigger_numbers`), 모양이 바뀌면 파서가 읽은 값으로 다시 만든다(반복·도착·직접).
/// "끝나면"(after)은 앞 액션 id 가 글에 없어 지금 트리거를 그대로 두고 글만 갱신한다(None = 바꿀 것 없음).
/// 언제 줄이 가리키는 이름 → id — 지켜볼 폴더 · 앞 액션.
pub struct WhenVocab<'a> {
    pub folders: &'a [(String, String)],
    pub groups: &'a [(String, String)],
}

pub fn compile_when(old_kind: &str, old_trigger: &Value, old_text: &str, text: &str, parsed: Option<&LineParseResult>, vocab: &WhenVocab) -> Option<(String, Value)> {
    let (kind, mut trig) = compile_when_shape(old_kind, old_trigger, old_text, text, parsed, vocab)?;
    fill_repeat_start(&kind, &mut trig);
    Some((kind, trig))
}

fn compile_when_shape(old_kind: &str, old_trigger: &Value, old_text: &str, text: &str, parsed: Option<&LineParseResult>, vocab: &WhenVocab) -> Option<(String, Value)> {
    if old_text == text {
        return None;
    }
    let mut trig = if old_trigger.is_object() { old_trigger.clone() } else { json!({}) };
    if !old_text.is_empty() && super::nl_parser::patch_when_trigger_numbers(&mut trig, old_text, text).is_ok() {
        return Some((old_kind.to_string(), trig));
    }
    let mut m = obj(&trig);
    m.insert("trigger_text".into(), json!(text));
    // 파서가 읽지 못한 글은 글만 갱신한다(스케줄은 지금 그대로 — 검사가 `nl_unknown` 으로 말한다).
    let Some(w) = parsed.and_then(|p| p.when.as_ref()) else { return Some((old_kind.to_string(), Value::Object(m))) };
    let kind = w.trigger_kind.clone().unwrap_or_else(|| old_kind.to_string());
    let id_of = |list: &[(String, String)], name: Option<&String>| -> Option<String> { let n = name?.trim(); list.iter().find(|(_, x)| x.trim() == n).map(|(id, _)| id.clone()) };
    // 모양이 바뀌면 그 모양의 칸만 남긴다(글 · 시작일은 그대로) — 예전 칸(쌓이면 개수 · 시각 여럿)이 새 모양에 남지 않게.
    if kind != old_kind {
        m.retain(|k, _| k == "trigger_text" || k == "start");
    }
    match kind.as_str() {
        "repeat" => {
            for k in ["rrule", "time", "times", "interval_hours", "quiet"] {
                m.remove(k);
            }
            if let Some(h) = w.interval_hours {
                m.insert("rrule".into(), json!("FREQ=DAILY"));
                m.insert("interval_hours".into(), json!(h));
                m.insert("quiet".into(), json!(w.quiet.unwrap_or(true)));
            } else {
                let rrule = match w.freq.as_deref() {
                    Some("weekday") => "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR".to_string(),
                    Some("weekend") => "FREQ=WEEKLY;BYDAY=SA,SU".to_string(),
                    Some("weekly") if !w.days.is_empty() => {
                        let codes: Vec<&str> = w.days.iter().filter_map(|d| day_code(d)).collect();
                        if codes.is_empty() { "FREQ=WEEKLY".to_string() } else { format!("FREQ=WEEKLY;BYDAY={}", codes.join(",")) }
                    }
                    Some("monthly") => match (w.month_end, w.month_day) {
                        (true, _) => "FREQ=MONTHLY;BYMONTHDAY=-1".to_string(),
                        (_, Some(d)) => format!("FREQ=MONTHLY;BYMONTHDAY={d}"),
                        _ => "FREQ=MONTHLY".to_string(),
                    },
                    _ => "FREQ=DAILY".to_string(),
                };
                m.insert("rrule".into(), json!(rrule));
                let times: Vec<String> = if w.times.is_empty() { w.time.iter().cloned().collect() } else { w.times.clone() };
                if !times.is_empty() {
                    let mut sorted = times;
                    sorted.sort();
                    sorted.dedup();
                    m.insert("time".into(), json!(sorted[0]));
                    m.insert("times".into(), json!(sorted));
                    // 직접 고른 시각은 조용한 시간에 밀리지 않는다(화면 `trigToSave` 와 같은 규칙).
                    m.insert("quiet".into(), json!(false));
                }
            }
        }
        "arrive" => {
            for k in ["event", "settle_min", "count", "folder"] {
                m.remove(k);
            }
            m.insert("event".into(), json!(w.event.clone().unwrap_or_else(|| "new".into())));
            if let Some(n) = w.count {
                m.insert("count".into(), json!(n));
            } else if let Some(d) = w.delay_min {
                m.insert("settle_min".into(), json!(d));
            }
            if let Some(id) = id_of(vocab.folders, w.folder.as_ref()) {
                m.insert("folder".into(), json!(id));
            }
        }
        "after" => {
            if let Some(id) = id_of(vocab.groups, w.after_action.as_ref()) {
                m.insert("after_group_id".into(), json!(id));
            }
            m.insert("on".into(), json!(w.after_on.clone().unwrap_or_else(|| "done".into())));
        }
        _ => {}
    }
    Some((kind, Value::Object(m)))
}

fn day_code(d: &str) -> Option<&'static str> {
    Some(match d {
        "mon" => "MO",
        "tue" => "TU",
        "wed" => "WE",
        "thu" => "TH",
        "fri" => "FR",
        "sat" => "SA",
        "sun" => "SU",
        _ => return None,
    })
}

/// 검사 그물용 — 줄이 만든 칸과 지금 행이 어긋나는 곳(비면 맞다). 줄이 동사를 못 읽은 단계는 `nl_no_verb` 가 따로 막는다.
/// 보는 칸: kind · wiki_mode · 읽을 폴더 · 둘 곳 · scope_mode · 조건(상태 이름을 못 푼 조건은 건너뛴다).
pub fn mismatches(row: &RowCols, parsed: &LineParseResult, vocab: &Vocab) -> Vec<&'static str> {
    let Some(sp) = parsed.step.as_ref() else { return vec![] };
    let Some(verb) = sp.verb.as_ref() else { return vec![] };
    let mut out = vec![];
    let row_verb = match (row.kind.as_str(), row.config.get("wiki_mode").and_then(Value::as_str)) {
        ("wiki", Some("add")) => "wiki_add",
        ("wiki", Some("rewrite")) => "wiki_rewrite",
        ("wiki", _) => "wiki_update",
        (k, _) => k,
    };
    if verb.id != row_verb {
        out.push("verb");
    }
    let subject_ids = sp.subject.as_ref().filter(|s| s.kind == "folder").and_then(|s| folder_id(vocab, s.name.as_deref()));
    let in_place = matches!(verb.kind.as_str(), "wiki" | "report");
    if let (Some(k), Some(ids)) = (result_field(&verb.kind), sp.dest.as_ref().filter(|d| d.kind == "folder").and_then(|d| folder_id(vocab, d.name.as_deref()))) {
        let have = (vocab.resolve)(row.result.get(k));
        if ids.iter().any(|id| !have.contains(id)) {
            out.push("dest");
        }
    }
    if let Some(ids) = subject_ids.filter(|_| !in_place) {
        let have = (vocab.resolve)(Some(&row.scope));
        if ids.iter().any(|id| !have.contains(id)) {
            out.push("scope");
        }
    }
    if let (Some(m), Some(cur)) = (sp.scope_mode.as_deref(), row.config.get("scope_mode").and_then(Value::as_str)) {
        if m != cur {
            out.push("scope_mode");
        }
    }
    if verb.kind != "wiki" && verb.kind != "report" {
        if let Some(read) = conds_from_parse(sp, vocab) {
            // 줄이 읽은 조건이 저장된 계약 안 조건과 다르면 — 줄에서 읽힌 것이 없는데 저장된 것이 있는 경우는 "글이 말하지 않는 조건"(메뉴로 단 것)이라 어긋남이 아니다.
            if !read.is_empty() {
                let saved: Vec<Value> = conds_of(&row.scope).into_iter().filter(known_field).collect();
                if read != saved {
                    out.push("conds");
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::nl_parser::parse_line;

    const FIXTURE: &str = include_str!("../../../specs/fixtures/brain-compile-step.json");

    fn fixture() -> Value {
        serde_json::from_str(FIXTURE).unwrap()
    }

    fn row_of(v: &Value) -> RowCols {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        RowCols { kind: s("kind"), name: s("name"), instruction: s("instruction"), condition: s("condition"), scope: v["scope"].clone(), result: v["result"].clone(), config: v["config"].clone(), input_source: s("input_source") }
    }

    fn cols_json(c: &StepCols) -> Value {
        json!({ "kind": c.kind, "name": c.name, "instruction": c.instruction, "condition": c.condition, "scope": c.scope, "result": c.result, "config": c.config, "input_source": c.input_source })
    }

    fn run_case(fx: &Value, c: &Value) -> Value {
        let folders: Vec<(String, String)> = fx["folders"].as_array().unwrap().iter().map(|f| (f["id"].as_str().unwrap().into(), f["name"].as_str().unwrap().into())).collect();
        let names: Vec<String> = folders.iter().map(|(_, n)| n.clone()).collect();
        let key = |n: &str| Some(n.to_string());
        let resolve = |v: Option<&Value>| -> Vec<String> { v.and_then(|v| v.get("folders")).and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default() };
        let vocab = Vocab { folders: &folders, locale: "en", resolve: &resolve, status_key: &key };
        let parsed: Option<LineParseResult> = serde_json::from_value(c["parsed"].clone()).ok();
        let row = if c["row"].is_null() { None } else { Some(row_of(&c["row"])) };
        let old_read = |old: &str| -> Option<Vec<Value>> {
            let p = parse_line("step", old, &names, &[], "ko");
            conds_from_parse(p.step.as_ref()?, &vocab)
        };
        let cols = compile_step(row.as_ref(), c["line"].as_str().unwrap(), parsed.as_ref(), &vocab, &old_read);
        // 옛 TS 는 입력을 정하지 않은 줄에 input_source 를 싣지 않았다(null) — Rust 도 None 이다.
        let mut j = cols_json(&cols);
        j["input_source"] = cols.input_source.clone().map(Value::from).unwrap_or(Value::Null);
        j
    }

    /// 특성 고정 — 옛 프런트 변환(골든)과 같은 칸을 낸다. 의도적으로 다른 곳은 픽스처의 `rust_expected`(+ `why`)가 말한다.
    // ── 조건 규칙(옛 actionModel.test.ts "글 줄의 조건" 을 옮김 — 조용히 지우지 않는다) ──
    fn tag() -> Value {
        json!({ "field": "tag", "op": "has", "value": "급함" })
    }
    fn old_cond() -> Value {
        json!({ "field": "created", "op": "before", "n": 7, "unit": "day", "from": "today" })
    }
    fn future() -> Value {
        json!({ "field": "future", "op": "x" })
    }
    fn cond_row(line: &str) -> RowCols {
        RowCols { kind: "move".into(), name: "m".into(), instruction: String::new(), condition: String::new(), scope: json!({ "folders": ["fa"], "conds": [tag(), future()] }), result: json!({}), config: json!({ "line": line }), input_source: "folder".into() }
    }
    /// 조건만 읽은 파서 출력(동사는 옮기기 — 동사 없는 줄은 조건을 못 읽은 줄이다).
    fn parse_with(raw: &str, conds: Vec<Value>, verb: bool) -> LineParseResult {
        let mut p = parse_line("step", "아무 말이나", &[], &[], "ko");
        p.raw = raw.into();
        let sp = p.step.as_mut().expect("step role always has a StepParse");
        sp.conds = conds;
        if verb {
            sp.verb = parse_line("step", "자료 폴더를 요약한다", &["자료".into()], &[], "ko").step.and_then(|s| s.verb);
        }
        p
    }
    fn scope_of(row: &RowCols, line: &str, parsed: &LineParseResult, old: Option<Vec<Value>>, status: bool) -> Value {
        let folders = vec![("fa".to_string(), "자료".to_string())];
        let resolve = |_: Option<&Value>| -> Vec<String> { vec![] };
        let key = |n: &str| if status && n == "진행 중" { Some("in_progress".to_string()) } else { None };
        let vocab = Vocab { folders: &folders, locale: "ko", resolve: &resolve, status_key: &key };
        let old_read = move |_: &str| old.clone();
        compile_step(Some(row), line, Some(parsed), &vocab, &old_read).scope
    }

    #[test]
    fn conditions_follow_the_line_but_never_vanish_silently() {
        let saved = "자료 폴더의 「급함」 태그가 있는 노트를 기록 폴더로 옮긴다";
        let row = cond_row(saved);
        // 글을 고치면 읽은 조건으로 바꾸고, 계약 밖 모양은 그대로 둔다.
        let raw = "자료 폴더의 만든 날 7일 넘게 지난 노트를 기록 폴더로 옮긴다";
        assert_eq!(scope_of(&row, raw, &parse_with(raw, vec![old_cond()], true), None, false), json!({ "folders": ["fa"], "conds": [old_cond(), future()] }));
        // 글에서 조건 문장을 지우면(이전 글은 조건이 읽혔다) 조건이 빠진다.
        let raw = "자료 폴더의 노트를 기록 폴더로 옮긴다";
        assert_eq!(scope_of(&row, raw, &parse_with(raw, vec![], true), Some(vec![tag()]), false), json!({ "folders": ["fa"], "conds": [future()] }));
        // 못 읽었으면 저장된 조건 그대로 — 동사를 못 읽음 · 글이 저장된 글 그대로 · 모르는 상태 이름.
        let keep = json!({ "folders": ["fa"], "conds": [tag(), future()] });
        let edited = "자료 폴더의 「급함」 태그가 있는 노트를 기록 폴더로 옮겨";
        assert_eq!(scope_of(&row, edited, &parse_with(edited, vec![], false), Some(vec![tag()]), false), keep);
        assert_eq!(scope_of(&row, saved, &parse_with(saved, vec![], true), Some(vec![tag()]), false), keep);
        let st = "자료 폴더의 칸반이 「없는 상태」인 노트를 기록 폴더로 옮긴다";
        assert_eq!(scope_of(&row, st, &parse_with(st, vec![json!({ "field": "status", "op": "is", "value": "없는 상태" })], true), None, true), keep);
        // 글에 한 번도 안 보인 조건(이전 글에서 읽히지 않았다 — 넣을 자리가 없는 글 · en/fr)은 글을 고쳐도 지우지 않는다.
        let prev = cond_row("이전 결과를 요약해");
        let raw = "이전 결과를 꼼꼼히 요약해";
        assert_eq!(scope_of(&prev, raw, &parse_with(raw, vec![], true), None, false), keep);
        // 칸반 상태는 이름 → 키로 저장한다.
        let raw = "자료 폴더의 칸반이 「진행 중」인 노트를 기록 폴더로 옮긴다";
        let got = scope_of(&row, raw, &parse_with(raw, vec![json!({ "field": "status", "op": "is", "value": "진행 중" })], true), None, true);
        assert_eq!(got, json!({ "folders": ["fa"], "conds": [{ "field": "status", "op": "is", "value": "in_progress" }, future()] }));
    }

    /// 역할 범위는 줄이 같은 폴더를 말하는 한 그대로 — 화면 문장을 다시 저장해도(메뉴·되돌리기) `roles` 가 폴더 id 로 못 박히지 않는다(D4).
    #[test]
    fn role_scopes_survive_a_line_that_names_the_same_folders() {
        let folders = vec![("fi".to_string(), "받은편지함".to_string()), ("fa".to_string(), "자료".to_string()), ("fb".to_string(), "기록".to_string())];
        let names: Vec<String> = folders.iter().map(|(_, n)| n.clone()).collect();
        let resolve = |v: Option<&Value>| -> Vec<String> {
            let v = v.cloned().unwrap_or(json!({}));
            let mut out: Vec<String> = v.get("folders").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
            for r in v.get("roles").and_then(Value::as_array).into_iter().flatten() {
                out.extend(match r.as_str() { Some("source") => vec!["fi".to_string()], Some("material") => vec!["fa".to_string()], Some("record") => vec!["fb".to_string()], _ => vec![] });
            }
            out
        };
        let key = |n: &str| Some(n.to_string());
        let vocab = Vocab { folders: &folders, locale: "ko", resolve: &resolve, status_key: &key };
        let row = RowCols { kind: "tidy".into(), name: "분류".into(), instruction: String::new(), condition: String::new(), scope: json!({ "roles": ["source"] }), result: json!({ "move_to": { "roles": ["material", "record"] } }), config: json!({}), input_source: "folder".into() };
        let same = "받은편지함 폴더의 노트를 자료·기록 폴더로 분류한다";
        let p = parse_line("step", same, &names, &[], "ko");
        let cols = compile_step(Some(&row), same, Some(&p), &vocab, &|_| None);
        assert_eq!(cols.scope, json!({ "roles": ["source"] }));
        assert_eq!(cols.result["move_to"], json!({ "roles": ["material", "record"] }));
        // 다른 폴더를 말하면 그 폴더로 바뀐다.
        let other = "자료 폴더의 노트를 기록 폴더로 분류한다";
        let p = parse_line("step", other, &names, &[], "ko");
        let cols = compile_step(Some(&row), other, Some(&p), &vocab, &|_| None);
        assert_eq!(cols.scope, json!({ "folders": ["fa"] }));
        assert_eq!(cols.result["move_to"], json!({ "folders": ["fb"] }));
    }

    /// 한 번 쓰는 도구 — 후보 줄의 파서 출력을 JSON 으로 뽑는다(`DUMP_LINES` 줄 목록 → `DUMP_OUT`, 특성 고정 픽스처 만들 때).
    #[test]
    #[ignore]
    fn dump_candidate_parses() {
        let folders: Vec<String> = ["자료", "기록", "위키", "받은편지함"].iter().map(|s| s.to_string()).collect();
        let lines = std::fs::read_to_string(std::env::var("DUMP_LINES").unwrap()).unwrap();
        let out: Vec<Value> = lines.lines().filter(|l| !l.trim().is_empty()).map(|l| json!({ "line": l, "parsed": parse_line("step", l, &folders, &[], "ko") })).collect();
        std::fs::write(std::env::var("DUMP_OUT").unwrap(), serde_json::to_string_pretty(&out).unwrap()).unwrap();
    }

    #[test]
    fn compile_step_matches_the_old_frontend_conversion() {
        let fx = fixture();
        let mut bad = vec![];
        for c in fx["cases"].as_array().unwrap() {
            let want = if c.get("rust_expected").is_some() { &c["rust_expected"] } else { &c["expected"] };
            let got = run_case(&fx, c);
            if &got != want {
                let keys: Vec<&str> = ["kind", "name", "instruction", "condition", "scope", "result", "config", "input_source"].into_iter().filter(|k| got[k] != want[k]).collect();
                bad.push(format!("{} → {:?}: got {} / want {}", c["name"], keys, keys.iter().map(|k| got[k].to_string()).collect::<Vec<_>>().join(" ; "), keys.iter().map(|k| want[k].to_string()).collect::<Vec<_>>().join(" ; ")));
            }
        }
        assert!(bad.is_empty(), "
{}", bad.join("
"));
    }

    /// 픽스처의 parsed 는 이 파서가 지금 내는 출력이다(주입한 조건·파싱 전 케이스 제외) — 파서가 바뀌면 여기서 먼저 걸린다.
    #[test]
    fn fixture_parses_are_what_the_parser_produces() {
        let fx = fixture();
        let names: Vec<String> = fx["folders"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect();
        for c in fx["cases"].as_array().unwrap() {
            if c["parsed"].is_null() || c["parsed"]["step"]["conds"].as_array().is_some_and(|a| !a.is_empty()) {
                continue;
            }
            let p = parse_line("step", c["line"].as_str().unwrap(), &names, &[], "ko");
            let fixture_parsed: LineParseResult = serde_json::from_value(c["parsed"].clone()).unwrap();
            assert_eq!(p, fixture_parsed, "case: {}", c["name"]);
        }
    }
}
