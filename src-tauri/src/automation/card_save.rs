//! 카드 줄 저장(PLAN-2026-11-17 W2) — 액션 카드의 "언제"·단계 줄·알림 줄 글을 **한 트랜잭션에서** 저장 칸으로 바꿔 쓴다(`automation_card_save_lines` 한 IPC).
//! 변환은 `compile` 한 곳 — 카드 편집·모달 다듬기가 같은 길을 지나므로 줄과 실행 칸이 어긋날 수 없다(어긋난 채 들어온 카드는 검사 `nl_line_cols_mismatch` 가 막는다).
use super::compile::{compile_step, compile_when, RowCols, StepCols, Vocab, WhenVocab};
use super::nl_parser::{parse_line, LineParseResult};
use crate::error::{db as dberr, AppResult};
use crate::repo::automation::def::{self, Placement, SaveInput};
use crate::repo::automation::groups::{self, GroupDetail, GroupInput, StepRow};
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

#[derive(Debug, Clone)]
pub struct StepLineIn {
    /// 단계 행 id — 없으면 새 단계.
    pub id: Option<String>,
    /// None = 이 단계는 그대로 둔다(목록에는 있어 지워지지 않는다).
    pub line: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct CardLinesIn {
    pub group_id: String,
    /// "언제" 줄 글(None = 건드리지 않음).
    pub when: Option<String>,
    /// 단계 줄 전부(순서대로). 비어 있으면 단계는 건드리지 않는다. 목록에 없는 기존 단계(내장 출신 제외)는 지워진다.
    pub steps: Vec<StepLineIn>,
    /// 알림 줄 글(None = 건드리지 않음) — 알림을 읽는 마지막 단계의 `result.notify_text`.
    pub notify: Option<String>,
    /// false = 목록에 없는 단계를 지우지 않는다(한 줄만 고치는 카드 편집 저장 — 나머지는 `{id}` 만 싣거나 아예 안 싣는다).
    pub prune: bool,
    /// 상태 이름 → 키(조건 낱말 해석) — 못 풀면 그 줄의 조건은 저장된 그대로 둔다.
    pub status_keys: HashMap<String, String>,
}

pub fn row_cols(r: &StepRow) -> RowCols {
    RowCols { kind: r.kind.clone(), name: r.name.clone(), instruction: r.instruction.clone(), condition: r.condition.clone(), scope: r.scope.clone(), result: r.result.clone(), config: r.config.clone(), input_source: r.input_source.clone() }
}

/// 이 노트북의 폴더 어휘 — (id, 이름) 목록과 파서에 줄 이름·노트 제목.
pub struct Lexis {
    pub folders: Vec<(String, String)>,
    pub names: Vec<String>,
    pub titles: Vec<String>,
    pub locale: String,
}

/// 원천 폴더를 부르는 보통 이름(세 로케일, 옛 이름 포함) — 폴더 이름이 "Inbox" 여도 "‘정리 전’ 폴더의 …" 나 옛 "받은편지함 폴더의 …" 라고 적으면 그 폴더다(2026-11-17 감사, QA2 B4).
pub const INBOX_WORDS: [&str; 6] = ["정리 전", "Unsorted", "À trier", "받은편지함", "Inbox", "Boîte de réception"];

/// 원천 역할 폴더가 하나일 때, 아직 다른 폴더 이름이 아닌 `INBOX_WORDS` 를 그 폴더의 별명으로. 둘 이상이면 어느 쪽인지 몰라 별명 없음.
pub fn inbox_aliases(conn: &Connection, ws: &str, taken: &[String]) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare(concat!("SELECT id FROM folders WHERE workspace_id=?1 AND ai_excluded=0 AND auto_role='source' AND ", crate::repo::folders::not_excluded_by_parent!("", "ai_excluded"))).map_err(dberr)?;
    let src: Vec<String> = stmt.query_map([ws], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    let [id] = src.as_slice() else { return Ok(vec![]) };
    Ok(INBOX_WORDS.iter().filter(|w| !taken.iter().any(|n| n.trim().eq_ignore_ascii_case(w))).map(|w| (id.clone(), w.to_string())).collect())
}

pub fn lexis(conn: &Connection, ws: &str) -> AppResult<Lexis> {
    let mut stmt = conn.prepare(concat!("SELECT id, name FROM folders WHERE workspace_id=?1 AND ai_excluded=0 AND ", crate::repo::folders::not_excluded_by_parent!("", "ai_excluded"), " ORDER BY position, created_at")).map_err(dberr)?;
    let mut folders: Vec<(String, String)> = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    let taken: Vec<String> = folders.iter().map(|(_, n)| n.clone()).collect();
    folders.extend(inbox_aliases(conn, ws, &taken)?);
    let (_, titles) = crate::commands::automation::resolve_line_parse_vocab(conn, ws, Some(vec![]), None)?;
    let names = folders.iter().map(|(_, n)| n.clone()).collect();
    Ok(Lexis { folders, names, titles, locale: crate::repo::automation::passed::resolve_ui_lang(conn, ws) })
}

impl Lexis {
    pub fn parse(&self, role: &str, text: &str) -> LineParseResult {
        parse_line(role, text, &self.names, &self.titles, &self.locale)
    }
}

/// 한 줄 → 칸 — 줄 글을 이 어휘로 읽고 `compile_step`. 이전 글의 조건 판정도 같은 파서로.
pub fn compile_line(conn: &Connection, ws: &str, lx: &Lexis, status_keys: &HashMap<String, String>, row: Option<&RowCols>, line: &str) -> StepCols {
    let parsed = lx.parse("step", line);
    let resolve = |v: Option<&Value>| -> Vec<String> { crate::automation::roles::resolve_folders(conn, ws, v).unwrap_or_default() };
    let key = |n: &str| status_keys.get(n).cloned();
    let vocab = Vocab { folders: &lx.folders, locale: &lx.locale, resolve: &resolve, status_key: &key };
    let old_read = |old: &str| -> Option<Vec<Value>> { super::compile::conds_from_parse(lx.parse("step", old).step.as_ref()?, &vocab) };
    compile_step(row, line, Some(&parsed), &vocab, &old_read)
}

/// 알림 줄 글 → `notify_text` + 읽힌 채널이면 `notify` 도(줄 → 칸 변환은 여기 한 곳 — 예전엔 글만 남고 채널은 칩 메뉴만 바꿨다, 2026-11-17).
/// 못 읽은 글은 채널을 그대로 둔다(검사가 밑줄로 묻는다).
fn with_notify_text(lx: &Lexis, result: &Value, text: &str) -> Value {
    let mut m = result.as_object().cloned().unwrap_or_default();
    if text.trim().is_empty() {
        m.remove("notify_text");
    } else {
        m.insert("notify_text".into(), json!(text));
        if let Some(ch) = lx.parse("notify", text).notify.and_then(|n| n.channel) {
            m.insert("notify".into(), json!(ch));
        }
    }
    Value::Object(m)
}

/// 단계 한 행 쓰기 — 줄 저장·틀 저장이 같이 지난다. 칸이 그대로면 아무것도 안 하고, 유형이 바뀌면 같은 자리의 새 단계로 갈아 끼운다
/// (저장 관문은 단계의 유형을 바꾸지 않는다 — 이름·등급·순위·알림 유지, 실행 기록·원장은 새로 시작; 기본 세트 출신은 `step_kind_locked`), 아니면 제자리 고침. 새 행은 `i` 자리.
fn write_step(conn: &Connection, ws: &str, gid: &str, i: usize, existing: Option<&StepRow>, cols: StepCols, fresh: impl FnOnce() -> StepCols, now: &str) -> AppResult<()> {
    let Some(r) = existing else {
        let save_in = SaveInput { workspace_id: ws.into(), id: None, kind: cols.kind, name: cols.name, instruction: cols.instruction, condition: cols.condition, trigger_kind: "manual".into(), trigger: json!({}), scope: cols.scope, result: cols.result, config: cols.config, grade_overrides: json!({}), rank: 0, model: None };
        def::save_in(conn, &save_in, &Placement { group_id: Some(gid.into()), step_no: Some(i as i64), input_source: cols.input_source }, now)?;
        return Ok(());
    };
    let rc = row_cols(r);
    let same = cols.kind == rc.kind && cols.instruction == rc.instruction && cols.condition == rc.condition && cols.scope == rc.scope && cols.result == rc.result && cols.config == rc.config && cols.input_source.as_deref().is_none_or(|v| v == rc.input_source);
    if same {
        return Ok(());
    }
    if cols.kind != rc.kind {
        if r.builtin_key.is_some() {
            return Err(crate::error::AppError::Validation(format!("step_kind_locked: the step '{}' came with the default set — its verb cannot change", r.name)));
        }
        let mut fresh = fresh();
        for k in ["notify", "notify_text"] {
            if let (Some(v), Some(m)) = (r.result.get(k), fresh.result.as_object_mut()) {
                m.insert(k.into(), v.clone());
            }
        }
        // 새 단계를 먼저 놓고 옛 단계를 지운다(마지막 단계를 먼저 지우면 빈 그룹이 사라진다).
        let save_in = SaveInput { workspace_id: ws.into(), id: None, kind: fresh.kind, name: r.name.clone(), instruction: fresh.instruction, condition: fresh.condition, trigger_kind: "manual".into(), trigger: json!({}), scope: fresh.scope, result: fresh.result, config: fresh.config, grade_overrides: r.grade_overrides.clone(), rank: r.rank, model: None };
        def::save_in(conn, &save_in, &Placement { group_id: Some(gid.into()), step_no: Some(i as i64), input_source: fresh.input_source }, now)?;
        crate::automation::roles::delete(conn, &r.id)?;
        return Ok(());
    }
    let save_in = SaveInput { workspace_id: ws.into(), id: Some(r.id.clone()), kind: cols.kind, name: r.name.clone(), instruction: cols.instruction, condition: cols.condition, trigger_kind: r.trigger_kind.clone(), trigger: r.trigger.clone(), scope: cols.scope, result: cols.result, config: cols.config, grade_overrides: r.grade_overrides.clone(), rank: r.rank, model: None };
    def::save_in(conn, &save_in, &Placement { group_id: Some(gid.into()), step_no: None, input_source: cols.input_source }, now)?;
    Ok(())
}

pub fn save(conn: &Connection, inp: &CardLinesIn, now: &str) -> AppResult<GroupDetail> {
    let gd = groups::detail(conn, &inp.group_id)?;
    let ws = groups::group_ws(conn, &inp.group_id)?;
    let lx = lexis(conn, &ws)?;

    if let Some(text) = &inp.when {
        let old_text = gd.group.trigger.get("trigger_text").and_then(Value::as_str).unwrap_or_default();
        let parsed = lx.parse("when", text);
        let groups: Vec<(String, String)> = groups::list(conn, &ws)?.into_iter().filter(|g| g.id != inp.group_id).map(|g| (g.id, g.name)).collect();
        let wv = WhenVocab { folders: &lx.folders, groups: &groups };
        if let Some((kind, trigger)) = compile_when(&gd.group.trigger_kind, &gd.group.trigger, old_text, text, Some(&parsed), &wv) {
            if kind != gd.group.trigger_kind || trigger != gd.group.trigger {
                groups::save_group(conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(inp.group_id.clone()), name: gd.group.name.clone(), trigger_kind: kind, trigger, enabled: gd.group.enabled, rules: None }, now)?;
            }
        } else if text.trim() != old_text.trim() {
            // 못 읽은 글도 글은 남긴다(트리거는 그대로) — 지우면 사용자가 친 글이 동기화에 사라진다. 맞지 않음은 검사가 밑줄·●로 묻는다.
            let mut trigger = gd.group.trigger.clone();
            if let Some(m) = trigger.as_object_mut() {
                m.insert("trigger_text".into(), json!(text));
            }
            groups::save_group(conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(inp.group_id.clone()), name: gd.group.name.clone(), trigger_kind: gd.group.trigger_kind.clone(), trigger, enabled: gd.group.enabled, rules: None }, now)?;
        }
    }

    if !inp.steps.is_empty() {
        let rows: HashMap<&str, &StepRow> = gd.step_rows.iter().map(|r| (r.id.as_str(), r)).collect();
        // 알림 글은 알림을 읽는(질문 답변이 아닌) 단계 **전부**에 — 화면은 머리 단계의 값을 보이고(groupNotify) 칩 메뉴도 전부에 썼다. 마지막 하나에만 쓰면 고친 알림이 안 보였다.
        for (i, s) in inp.steps.iter().enumerate() {
            let existing = s.id.as_deref().and_then(|id| rows.get(id)).copied();
            if existing.is_some_and(|r| r.kind == "answer") {
                continue; // 질문 답변 단계의 칸은 프리셋이 정한다
            }
            let Some(line) = s.line.as_deref() else { continue };
            let rc = existing.map(row_cols);
            let mut cols = compile_line(conn, &ws, &lx, &inp.status_keys, rc.as_ref(), line);
            if let Some(text) = &inp.notify {
                cols.result = with_notify_text(&lx, &cols.result, text);
            }
            // 옛 유형의 칸(채울 칸·도착 칸 …)은 새 유형이 허용하지 않을 수 있다 — 유형이 바뀌면 줄만으로 새로 만든다.
            write_step(conn, &ws, &inp.group_id, i, existing, cols, || compile_line(conn, &ws, &lx, &inp.status_keys, None, line), now)?;
        }
        // 줄이 없어진 단계 — 사용자가 만든 단계만 지운다(기본 세트 출신은 줄이 비어도 남는다).
        let keep: Vec<&str> = inp.steps.iter().filter_map(|s| s.id.as_deref()).collect();
        for r in &gd.step_rows {
            if inp.prune && !keep.contains(&r.id.as_str()) && r.builtin_key.is_none() && r.kind != "answer" {
                crate::automation::roles::delete(conn, &r.id)?;
            }
        }
    } else if let Some(text) = &inp.notify {
        // 단계 줄 없이 알림 글만 — 알림을 읽는 단계 전부에(위와 같다).
        for r in gd.step_rows.iter().filter(|r| r.kind != "answer") {
            let save_in = SaveInput { workspace_id: ws.clone(), id: Some(r.id.clone()), kind: r.kind.clone(), name: r.name.clone(), instruction: r.instruction.clone(), condition: r.condition.clone(), trigger_kind: r.trigger_kind.clone(), trigger: r.trigger.clone(), scope: r.scope.clone(), result: with_notify_text(&lx, &r.result, text), config: r.config.clone(), grade_overrides: r.grade_overrides.clone(), rank: r.rank, model: None };
            def::save_in(conn, &save_in, &Placement { group_id: Some(inp.group_id.clone()), step_no: None, input_source: None }, now)?;
        }
    }
    groups::detail(conn, &inp.group_id)
}

/// [설정 초기화](2026-11-18 오너) — 카드를 기본 모양(`passed::default_def`)으로 되돌린다: 트리거·규칙(지침 문서 포함)·단계(칸·순서). 한 트랜잭션은 커맨드가.
/// 기본 모양에 있던 단계는 그 행을 다시 쓰고(지워졌으면 새로), 뒤에 더한 단계는 지운다. 알림 채널·AI 프로필은 상태라(사본에 없다) 지금 값을 둔다.
/// 되돌린 뒤엔 검사 필요(통과 사본은 그대로 — 예약은 이전 통과 버전으로 계속).
/// ponytail: 지운 기본 세트 단계는 새 행으로 돌아와 builtin_key 를 잃는다 — 기본 세트 표식이 필요해지면 def 의 builtin_key 로 되살리는 길을 더한다.
pub fn reset(conn: &Connection, gid: &str, now: &str) -> AppResult<GroupDetail> {
    let def = crate::repo::automation::passed::default_def(conn, gid)?.ok_or_else(|| crate::error::AppError::Validation("no_default: this action has no default yet — check and save it once".into()))?;
    let gd = groups::detail(conn, gid)?;
    let ws = groups::group_ws(conn, gid)?;
    let rules = groups::Rules::lenient(def.get("rules"));
    let mut rv = rules.to_value();
    rv["guide_notes"] = json!(rules.guide_notes);
    rv["reprocess_on_change"] = json!(rules.reprocess_on_change);
    let trigger_kind = def.get("trigger_kind").and_then(Value::as_str).unwrap_or(&gd.group.trigger_kind).to_string();
    let trigger = def.get("trigger").cloned().unwrap_or_else(|| json!({}));
    groups::save_group(conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(gid.into()), name: gd.group.name.clone(), trigger_kind, trigger, enabled: gd.group.enabled, rules: Some(rv) }, now)?;
    let rows: HashMap<&str, &StepRow> = gd.step_rows.iter().map(|r| (r.id.as_str(), r)).collect();
    let head_notify = gd.step_rows.iter().find_map(|r| r.result.get("notify").cloned()).unwrap_or_else(|| json!("silent"));
    let snap = def.get("steps").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut kept: Vec<String> = vec![];
    for (i, st) in snap.iter().enumerate() {
        let existing = st.get("id").and_then(Value::as_str).and_then(|id| rows.get(id)).copied();
        let s = |k: &str| st.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let mut result = st.get("result").cloned().unwrap_or_else(|| json!({}));
        if let Some(o) = result.as_object_mut() {
            o.insert("notify".into(), existing.and_then(|r| r.result.get("notify").cloned()).unwrap_or_else(|| head_notify.clone()));
        }
        let mut config = st.get("config").cloned().unwrap_or_else(|| json!({}));
        if let (Some(p), Some(o)) = (existing.and_then(|r| r.config.get("profile_id").cloned()), config.as_object_mut()) {
            o.insert("profile_id".into(), p);
        }
        let cols = StepCols { kind: s("kind"), name: s("name"), instruction: s("instruction"), condition: s("condition"), scope: st.get("scope").cloned().unwrap_or_else(|| json!({})), result, config, input_source: Some(s("input_source")).filter(|v| !v.is_empty()) };
        let fresh = cols.clone();
        write_step(conn, &ws, gid, i, existing, cols, || fresh, now)?;
        if let Some(r) = existing {
            kept.push(r.id.clone());
        }
    }
    // 기본 모양 뒤에 더한 단계 — 지운다(새로 놓은 단계는 gd 에 없어 남는다).
    for r in &gd.step_rows {
        if !kept.contains(&r.id) {
            crate::automation::roles::delete(conn, &r.id)?;
        }
    }
    // 순서 — 기본 모양 순서대로(남긴 행은 자리를 안 바꾸고 썼다).
    let now_rows = groups::detail(conn, gid)?.step_rows;
    for (i, id) in kept.iter().enumerate() {
        let want = snap.iter().position(|st| st.get("id").and_then(Value::as_str) == Some(id.as_str())).unwrap_or(i);
        if now_rows.iter().position(|r| &r.id == id) != Some(want) {
            groups::place(conn, id, gid, Some(want as i64))?;
        }
    }
    groups::detail(conn, gid)
}

/// 틀 한 단계(PLAN-2026-11-17-card-frame K2) — 칸 값만. `None` = 그 칸은 지금 행 그대로(패치 — 틀이 다루지 않는 조건·역할 범위·프로필·등급은 건드리지 않는다).
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct FrameStepIn {
    /// 단계 행 id — 없으면 새 단계(목록 자리에 놓인다).
    pub id: Option<String>,
    /// 동사 카탈로그 id(`wiki_add` · `wiki_update` · `wiki_rewrite` 는 kind `wiki` + 모드). 없으면 지금 유형.
    pub verb: Option<String>,
    /// 주어 폴더 참조(`f:<id>` · `r:<역할>`).
    pub folders: Option<Vec<String>>,
    /// 대상 조건(`scope.conds`) — Some([]) 면 지우고, None 이면 지금 행 그대로.
    pub conds: Option<Vec<Value>>,
    /// 어떤 노트 — `new` · `changed` · `all`(그 유형이 받을 때만).
    pub scope_mode: Option<String>,
    /// 둘 곳(동사가 담는 결과 칸 — move_to · into). 빈 목록 = 비움.
    pub dests: Option<Vec<String>>,
    /// 메타가 채울 칸(`META_FIELDS`).
    pub fields: Option<Vec<String>>,
    /// `prev` = 앞 결과로 · `folder`.
    pub input: Option<String>,
    /// "AI에게 덧붙일 말" — 파싱하지 않고 그 단계의 지침 칸(옮기기가 조건 칸을 쓰던 행이면 조건 칸)으로.
    pub memo: Option<String>,
    /// 옛 단계 지침(`config.guide_note_id`) 걷기 — 빈 글 = 걷기. 지침 문서는 카드(그룹 규칙 `guide_notes`)에 산다(2026-11-18 오너);
    /// 카드 목록을 저장할 때 화면이 이 칸으로 옛 단계 칸을 걷는다(정의 해시가 바르게 다시 매겨지도록 저장 관문을 지난다).
    pub guide: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct FrameWhen {
    pub trigger_kind: String,
    pub trigger: Value,
}

#[derive(Debug, Clone, Default)]
pub struct FrameIn {
    pub group_id: String,
    pub when: Option<FrameWhen>,
    /// 단계 칸 — 목록 순서 = 자리(새 단계의 자리). 목록에 없는 단계는 그대로(지우기는 따로 — 되돌리기 토스트 길).
    pub steps: Vec<FrameStepIn>,
    /// 알림 채널(`registry::NOTIFY`) — 알림을 읽는 단계 전부에.
    pub notify: Option<String>,
}

fn verb_kind(v: &str) -> (&str, Option<&'static str>) {
    match v {
        "wiki_add" => ("wiki", Some("add")),
        "wiki_update" => ("wiki", Some("update")),
        "wiki_rewrite" => ("wiki", Some("rewrite")),
        k => (k, None),
    }
}

/// 유형을 바꿀 때 남길 결과 칸 — 공통 칸 + 새 동사가 담는 둘 곳 칸(다른 둘 곳 칸은 빠진다).
fn result_keys(key: Option<&str>) -> Vec<&'static str> {
    super::registry::RESULT_FIELDS.iter().copied().filter(|k| !matches!(*k, "move_to" | "into") || Some(*k) == key).collect()
}

/// 틀 칸 → 저장 칸. 문장(`config.line`·`verb_word`)은 칸에서 매번 만들어 보이므로 고친 단계에서는 걷는다(F1 — 낡은 글이 칸과 어긋나 검사가 막지 않게).
/// 유형이 바뀌면 지금 행의 칸을 새 유형이 받는 칸만 남겨 잇는다(조건·프로필은 남고, 옛 둘 곳 칸은 빠진다).
fn frame_cols(row: Option<&StepRow>, s: &FrameStepIn, locale: &str, resolve: &dyn Fn(Option<&Value>) -> Vec<String>, head_notify: &str) -> AppResult<StepCols> {
    use super::compile::{new_step_name, result_field, text_field, with_refs};
    let invalid = |m: String| crate::error::AppError::Validation(m);
    let (kind, wiki_mode) = match (s.verb.as_deref(), row) {
        (Some(v), _) => {
            let (k, m) = verb_kind(v);
            (k.to_string(), m)
        }
        (None, Some(r)) => (r.kind.clone(), None),
        (None, None) => return Err(invalid("frame_verb_missing: a new step needs a verb".into())),
    };
    let spec = super::registry::kind(&kind).filter(|k| k.surface == "brain" && k.id != "answer").ok_or_else(|| invalid(format!("frame_verb_unknown: '{kind}' is not a step verb")))?;
    let changed_kind = row.is_none_or(|r| r.kind != kind);
    let keep = |v: Option<&Value>, allowed: &[&str]| -> Map<String, Value> {
        let mut m = v.and_then(Value::as_object).cloned().unwrap_or_default();
        if changed_kind {
            m.retain(|k, _| allowed.contains(&k.as_str()));
        }
        m
    };
    // 범위
    let mut scope_map = keep(row.map(|r| &r.scope), spec.scope_fields);
    if let Some(cs) = s.conds.as_ref().filter(|_| spec.scope_fields.contains(&"conds")) {
        if cs.is_empty() {
            scope_map.remove("conds");
        } else {
            scope_map.insert("conds".into(), json!(cs));
        }
    }
    let mut scope = Value::Object(scope_map);
    if let Some(refs) = s.folders.as_ref().filter(|_| spec.scope_fields.contains(&"folders")) {
        scope = with_refs(&scope, refs, resolve);
    }
    // 결과 — 둘 곳은 동사가 담는 칸 하나(move_to · into). 새 단계는 그 유형의 첫 결과 모양 + 카드의 알림.
    let key = result_field(&kind);
    let mut result = keep(row.map(|r| &r.result), &result_keys(key));
    if !result.get("where").and_then(Value::as_str).is_some_and(|w| spec.results.contains(&w)) {
        result.insert("where".into(), json!(spec.results.first().copied().unwrap_or("note_itself")));
    }
    if !result.contains_key("notify") {
        result.insert("notify".into(), json!(head_notify));
    }
    if let (Some(k), Some(dests)) = (key, s.dests.as_ref()) {
        let old = result.remove(k).unwrap_or_else(|| json!({}));
        if !dests.is_empty() {
            result.insert(k.into(), with_refs(&old, dests, resolve));
        } else if k == "move_to" {
            result.insert(k.into(), json!({}));
        }
    }
    // 설정 — 그 유형이 받는 칸만(레지스트리), 문장 칸은 걷는다.
    let takes = |k: &str| spec.config_fields.contains(&k);
    let mut config = keep(row.map(|r| &r.config), spec.config_fields);
    config.remove("line");
    config.remove("verb_word");
    if let Some(m) = wiki_mode {
        config.insert("wiki_mode".into(), json!(m));
    }
    if let Some(m) = s.scope_mode.as_ref().filter(|_| takes("scope_mode")) {
        if !["new", "changed", "all"].contains(&m.as_str()) {
            return Err(invalid(format!("frame_scope_mode: '{m}'")));
        }
        config.insert("scope_mode".into(), json!(m));
    }
    if kind == "meta" {
        if let Some(f) = s.fields.as_ref().filter(|f| !f.is_empty()) {
            config.insert("fields".into(), json!(f));
        }
        if !config.get("fields").and_then(Value::as_array).is_some_and(|a| !a.is_empty()) {
            config.insert("fields".into(), json!(["tags"]));
        }
    }
    if let Some(g) = s.guide.as_deref().map(str::trim).filter(|_| takes("guide_note_id")) {
        if g.is_empty() {
            config.remove("guide_note_id");
        } else {
            config.insert("guide_note_id".into(), json!(g));
        }
    }
    // 덧붙일 말
    let (mut instruction, mut condition) = row.map(|r| (r.instruction.clone(), r.condition.clone())).unwrap_or_default();
    if let Some(m) = &s.memo {
        if text_field(&instruction, &condition) == "instruction" {
            instruction = m.trim().to_string();
        } else {
            condition = m.trim().to_string();
        }
    }
    let name = row.map(|r| r.name.clone()).unwrap_or_else(|| new_step_name(&kind, locale));
    Ok(StepCols { kind, name, instruction, condition, scope, result: Value::Object(result), config: Value::Object(config), input_source: s.input.clone() })
}

/// 틀 저장 — 칸 값을 한 트랜잭션에서 저장 칸으로(줄 글을 거치지 않는다). 검증은 저장 관문(`def::save_in` · `groups::save_group`) 그대로.
pub fn save_frame(conn: &Connection, inp: &FrameIn, now: &str) -> AppResult<GroupDetail> {
    let gd = groups::detail(conn, &inp.group_id)?;
    let ws = groups::group_ws(conn, &inp.group_id)?;
    if let Some(w) = &inp.when {
        let mut trig = if w.trigger.is_object() { w.trigger.clone() } else { json!({}) };
        if let Some(m) = trig.as_object_mut() {
            m.remove("trigger_text");
        }
        super::compile::fill_repeat_start(&w.trigger_kind, &mut trig);
        if w.trigger_kind != gd.group.trigger_kind || trig != gd.group.trigger {
            groups::save_group(conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(inp.group_id.clone()), name: gd.group.name.clone(), trigger_kind: w.trigger_kind.clone(), trigger: trig, enabled: gd.group.enabled, rules: None }, now)?;
        }
    }
    if !inp.steps.is_empty() {
        let locale = crate::repo::automation::passed::resolve_ui_lang(conn, &ws);
        let resolve = |v: Option<&Value>| -> Vec<String> { crate::automation::roles::resolve_folders(conn, &ws, v).unwrap_or_default() };
        let head_notify = gd.step_rows.iter().find(|r| r.kind != "answer").and_then(|r| r.result.get("notify")).and_then(Value::as_str).unwrap_or("silent").to_string();
        let rows: HashMap<&str, &StepRow> = gd.step_rows.iter().map(|r| (r.id.as_str(), r)).collect();
        for (i, s) in inp.steps.iter().enumerate() {
            let existing = s.id.as_deref().and_then(|id| rows.get(id)).copied();
            if s.id.is_some() && existing.is_none() {
                return Err(crate::error::AppError::NotFound(format!("step {}", s.id.as_deref().unwrap_or_default())));
            }
            if existing.is_some_and(|r| r.kind == "answer") {
                continue; // 질문 답변 단계의 칸은 프리셋이 정한다
            }
            let cols = frame_cols(existing, s, &locale, &resolve, &head_notify)?;
            write_step(conn, &ws, &inp.group_id, i, existing, cols.clone(), || cols, now)?;
        }
    }
    if let Some(ch) = &inp.notify {
        if !super::registry::NOTIFY.contains(&ch.as_str()) {
            return Err(crate::error::AppError::Validation(format!("notify must be one of {:?}", super::registry::NOTIFY)));
        }
        for r in groups::detail(conn, &inp.group_id)?.step_rows.iter().filter(|r| r.kind != "answer") {
            let mut result = r.result.as_object().cloned().unwrap_or_default();
            result.remove("notify_text");
            result.insert("notify".into(), json!(ch));
            let result = Value::Object(result);
            if result == r.result {
                continue;
            }
            let save_in = SaveInput { workspace_id: ws.clone(), id: Some(r.id.clone()), kind: r.kind.clone(), name: r.name.clone(), instruction: r.instruction.clone(), condition: r.condition.clone(), trigger_kind: r.trigger_kind.clone(), trigger: r.trigger.clone(), scope: r.scope.clone(), result, config: r.config.clone(), grade_overrides: r.grade_overrides.clone(), rank: r.rank, model: None };
            def::save_in(conn, &save_in, &Placement { group_id: Some(inp.group_id.clone()), step_no: None, input_source: None }, now)?;
        }
    }
    groups::detail(conn, &inp.group_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::automation::brain::folder_with_role;

    fn frame(gid: &str) -> FrameIn {
        FrameIn { group_id: gid.into(), ..Default::default() }
    }
    fn step(id: Option<&str>) -> FrameStepIn {
        FrameStepIn { id: id.map(String::from), ..Default::default() }
    }

    /// K2 — 틀 저장은 패치다: 동사·둘 곳·덧붙일 말만 바뀌고 틀이 다루지 않는 조건은 남는다. 문장 칸은 걷고(검사 그물이 낡은 글로 막지 않게),
    /// 반복 트리거엔 시작일이 채워지며, 알림은 단계 전부에, 새 단계는 그 자리에 앞 결과를 받아 카드의 알림으로 생긴다.
    #[test]
    fn reset_returns_to_the_first_passed_shape_and_drops_later_steps() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let (mat, rec) = (folder_with_role(&conn, &ws, "material").unwrap().unwrap(), folder_with_role(&conn, &ws, "record").unwrap().unwrap());
        let gid = groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "초기화".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None, ..Default::default() }, "t0").unwrap();
        let sid = def::save(&conn, &SaveInput { workspace_id: ws.clone(), kind: "summarize".into(), name: "요약".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "folders": [mat] }), result: json!({ "where": "new_note", "notify": "report", "into": { "folders": [rec] } }), config: json!({ "scope_mode": "new" }), grade_overrides: json!({}), ..Default::default() }, "t0").unwrap();
        groups::place(&conn, &sid, &gid, Some(0)).unwrap();
        assert!(reset(&conn, &gid, "t0").is_err(), "통과 전엔 기본 모양이 없다");
        assert!(crate::repo::automation::passed::check(&conn, &gid, "t1").unwrap().ok);
        // 고친다: 새 행동 하나 + 동사 바꾸기 + 지침 문서
        let mut f = frame(&gid);
        f.steps = vec![FrameStepIn { verb: Some("rewrite".into()), ..step(Some(&sid)) }, FrameStepIn { verb: Some("summarize".into()), folders: Some(vec![format!("f:{rec}")]), dests: Some(vec![format!("f:{mat}")]), ..step(None) }];
        let d = save_frame(&conn, &f, "t2").unwrap();
        assert_eq!(d.step_rows.len(), 2);
        let guide = crate::repo::notes::create(&mut conn, &mat, Some("지침".into()), None).unwrap().note.id;
        groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), group_id: Some(gid.clone()), name: "초기화".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: Some(json!({ "guide_notes": [guide] })) }, "t2").unwrap();
        // 다시 통과해도 기본 모양은 처음 것 그대로
        assert!(crate::repo::automation::passed::check(&conn, &gid, "t3").unwrap().ok);
        let r = reset(&conn, &gid, "t4").unwrap();
        assert_eq!(r.step_rows.len(), 1, "뒤에 더한 행동은 지운다");
        assert_eq!(r.step_rows[0].kind, "summarize");
        assert_eq!(r.step_rows[0].result["notify"], json!("report"), "알림 채널은 지금 값");
        assert!(groups::rules_of(&conn, &gid).unwrap().guide_notes.is_empty(), "규칙도 기본으로");
        assert!(!crate::repo::automation::passed::status(&conn, &gid).unwrap().0, "되돌린 뒤엔 검사 필요");
    }

    #[test]
    fn frame_save_patches_the_slots_and_keeps_what_the_frame_does_not_own() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let (mat, rec) = (folder_with_role(&conn, &ws, "material").unwrap().unwrap(), folder_with_role(&conn, &ws, "record").unwrap().unwrap());
        let gid = groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "틀".into(), trigger_kind: "manual".into(), trigger: json!({ "trigger_text": "직접" }), enabled: false, rules: None, ..Default::default() }, "t0").unwrap();
        let tag = json!({ "field": "tag", "op": "has", "value": "급함" });
        let sid = def::save(&conn, &SaveInput { workspace_id: ws.clone(), kind: "meta".into(), name: "태그".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "folders": [mat], "conds": [tag] }), result: json!({ "where": "note_itself", "notify": "silent", "notify_text": "조용히" }), config: json!({ "fields": ["tags"], "scope_mode": "new", "line": "자료 폴더에 새로 온 노트에 태그를 단다", "verb_word": "태그를 단다" }), grade_overrides: json!({}), ..Default::default() }, "t0").unwrap();
        groups::place(&conn, &sid, &gid, Some(0)).unwrap();

        // 동사 바꾸기(메타 → 요약) + 둘 곳 + 덧붙일 말
        let mut f = frame(&gid);
        f.steps = vec![FrameStepIn { verb: Some("summarize".into()), dests: Some(vec![format!("f:{rec}")]), memo: Some(" 결론만 ".into()), ..step(Some(&sid)) }];
        let d = save_frame(&conn, &f, "t1").unwrap();
        let r = &d.step_rows[0];
        assert_eq!(r.kind, "summarize");
        assert_eq!(r.scope, json!({ "folders": [mat], "conds": [tag] }), "주어·조건은 그대로");
        assert_eq!(r.result["into"], json!({ "folders": [rec] }));
        assert_eq!(r.result["where"], json!("new_note"), "요약이 받는 결과 모양");
        assert_eq!(r.instruction, "결론만");
        assert_eq!(r.config.get("line"), None, "문장 칸은 걷는다");
        assert_eq!(r.config.get("fields"), None, "요약은 채울 칸을 받지 않는다(레지스트리)");
        assert_eq!(r.config["scope_mode"], json!("new"));
        let sid = r.id.clone();

        // 지침 문서 — 고르면 config.guide_note_id, 빈 글이면 연결을 끊는다(다른 설정 칸은 그대로).
        f = frame(&gid);
        f.steps = vec![FrameStepIn { guide: Some(" n-guide ".into()), ..step(Some(&sid)) }];
        let r = save_frame(&conn, &f, "t1b").unwrap().step_rows[0].clone();
        assert_eq!(r.config["guide_note_id"], json!("n-guide"));
        assert_eq!(r.config["scope_mode"], json!("new"));
        f.steps = vec![FrameStepIn { guide: Some(String::new()), ..step(Some(&sid)) }];
        let r = save_frame(&conn, &f, "t1c").unwrap().step_rows[0].clone();
        assert_eq!(r.config.get("guide_note_id"), None);

        // 반복 트리거 — 시작일이 없으면 오늘, 언제 글은 걷는다.
        f = frame(&gid);
        f.when = Some(FrameWhen { trigger_kind: "repeat".into(), trigger: json!({ "rrule": "FREQ=DAILY", "time": "09:00", "times": ["09:00"], "quiet": false, "trigger_text": "매일" }) });
        let d = save_frame(&conn, &f, "t2").unwrap();
        assert!(d.group.trigger["start"].as_str().is_some_and(|s| s.len() == 10), "{:?}", d.group.trigger);
        assert_eq!(d.group.trigger.get("trigger_text"), None);
        assert!(crate::repo::automation::def::validate_repeat(&d.group.trigger).is_ok());

        // 새 단계(앞 결과로 옮기기) + 알림 채널 — 알림은 단계 전부에, notify_text 는 걷는다.
        f = frame(&gid);
        f.steps = vec![step(Some(&sid)), FrameStepIn { verb: Some("move".into()), input: Some("prev".into()), dests: Some(vec![format!("f:{mat}")]), ..step(None) }];
        f.notify = Some("chat".into());
        let d = save_frame(&conn, &f, "t3").unwrap();
        assert_eq!(d.step_rows.len(), 2);
        let mv = &d.step_rows[1];
        assert_eq!((mv.kind.as_str(), mv.input_source.as_str()), ("move", "prev"));
        assert_eq!(mv.result["move_to"], json!({ "folders": [mat] }));
        for r in &d.step_rows {
            assert_eq!((r.result["notify"].as_str(), r.result.get("notify_text")), (Some("chat"), None), "{r:?}");
        }
        let issues = crate::repo::automation::passed::check(&conn, &gid, "t4").unwrap().issues;
        assert!(!issues.iter().any(|i| i.code.starts_with("nl_")), "칸만 있는 카드에 글 검사가 걸리지 않는다: {issues:?}");
    }

    /// K2 — 저장 관문 그대로: 원천과 다른 폴더 섞기(Y1)는 거절, 모르는 동사 거절, 같은 폴더를 가리키는 역할 범위는 id 로 못 박지 않는다,
    /// 유형을 바꾸면 새 유형이 받지 않는 칸(점검의 scope_mode)은 빠진다.
    #[test]
    fn frame_save_goes_through_the_save_gate() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let (src, mat) = (folder_with_role(&conn, &ws, "source").unwrap().unwrap(), folder_with_role(&conn, &ws, "material").unwrap().unwrap());
        let gid = groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "관문".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None, ..Default::default() }, "t0").unwrap();
        let sid = def::save(&conn, &SaveInput { workspace_id: ws.clone(), kind: "move".into(), name: "옮기기".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "roles": ["material"] }), result: json!({ "where": "note_itself", "notify": "silent", "move_to": { "roles": ["record"] } }), config: json!({ "scope_mode": "all" }), grade_overrides: json!({}), ..Default::default() }, "t0").unwrap();
        groups::place(&conn, &sid, &gid, Some(0)).unwrap();
        let one = |s: FrameStepIn| FrameIn { group_id: gid.clone(), steps: vec![s], ..Default::default() };

        let err = save_frame(&conn, &one(FrameStepIn { verb: Some("answer".into()), ..step(Some(&sid)) }), "t1").unwrap_err().to_string();
        assert!(err.contains("frame_verb_unknown"), "{err}");
        let err = save_frame(&conn, &FrameIn { group_id: gid.clone(), notify: Some("loud".into()), ..Default::default() }, "t1").unwrap_err().to_string();
        assert!(err.contains("notify"), "{err}");

        // 같은 폴더(자료 = material 역할) — 역할 범위 그대로.
        let d = save_frame(&conn, &one(FrameStepIn { folders: Some(vec![format!("f:{mat}")]), memo: Some("영수증".into()), ..step(Some(&sid)) }), "t2").unwrap();
        assert_eq!(d.step_rows[0].scope, json!({ "roles": ["material"] }));
        assert_eq!(d.step_rows[0].instruction, "영수증");

        // 원천 섞기(Y1)는 초안 저장은 받고 검사(전체 관문 — 한 곳)가 막는다. 틀은 메뉴에서 섞지 못하게 고른다.
        save_frame(&conn, &one(FrameStepIn { folders: Some(vec![format!("f:{src}"), format!("f:{mat}")]), ..step(Some(&sid)) }), "t1").unwrap();
        let rep = crate::repo::automation::passed::check(&conn, &gid, "t1").unwrap();
        assert!(!rep.ok && format!("{:?}", rep.issues).contains("not a mix"), "{:?}", rep.issues);
        // 옮기기 → 점검: 점검은 scope_mode·move_to 를 받지 않는다.
        let d = save_frame(&conn, &one(FrameStepIn { verb: Some("lint".into()), ..step(Some(&sid)) }), "t3").unwrap();
        let r = &d.step_rows[0];
        assert_eq!((r.kind.as_str(), r.config.get("scope_mode"), r.result.get("move_to")), ("lint", None, None), "{r:?}");
    }

    /// 원천 폴더 이름이 "Inbox" 여도 새 이름(정리 전·Unsorted·À trier)과 옛 이름(받은편지함·Inbox·Boîte de réception) 모두 그 폴더다(2026-11-17 감사, QA2 B4).
    #[test]
    fn inbox_word_names_the_source_folder_whatever_it_is_called() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let (src, mat) = (folder_with_role(&conn, &ws, "source").unwrap().unwrap(), folder_with_role(&conn, &ws, "material").unwrap().unwrap());
        conn.execute("UPDATE folders SET name='Inbox' WHERE id=?1", [&src]).unwrap();
        conn.execute("UPDATE folders SET name='자료' WHERE id=?1", [&mat]).unwrap();
        let lx = lexis(&conn, &ws).unwrap();
        for w in ["정리 전", "받은편지함"] {
            let line = format!("{w} 폴더의 새 노트를 요약해 자료 폴더에 둔다");
            let c = compile_line(&conn, &ws, &lx, &HashMap::new(), None, &line);
            assert_eq!(c.scope["folders"], json!([src]), "{line}: {c:?}");
        }
        let taken = vec!["Inbox".to_string(), "자료".to_string()];
        let aliases = inbox_aliases(&conn, &ws, &taken).unwrap();
        for w in ["정리 전", "Unsorted", "À trier", "받은편지함", "Boîte de réception"] {
            assert!(aliases.iter().any(|(id, word)| id == &src && word == w), "missing alias {w}: {aliases:?}");
        }
        assert!(INBOX_WORDS.contains(&"Inbox"));
        // ponytail: "받은편지함 새 노트를"(폴더·의 없는 맨 이름 주어)은 문법이 아직 못 읽는다 — 이름이 진짜 폴더여도 같다. 검사는 scope_empty 문구로 말한다.
    }

    /// W2 ②③④ + I7 — 줄이 칸을 만든다: 동사가 바뀌면 kind·결과 칸이 따라가고, 줄이 늘면 단계가 늘며(앞 결과 입력), 줄이 줄면 단계가 줄고, "언제" 글이 트리거를 바꾼다. 검사 그물은 어긋남이 없다고 본다.
    #[test]
    fn card_lines_compile_into_columns_and_follow_the_line_count() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let (mat, rec) = (folder_with_role(&conn, &ws, "material").unwrap().unwrap(), folder_with_role(&conn, &ws, "record").unwrap().unwrap());
        conn.execute("UPDATE folders SET name='자료' WHERE id=?1", [&mat]).unwrap();
        conn.execute("UPDATE folders SET name='기록' WHERE id=?1", [&rec]).unwrap();
        let gid = groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "줄 저장".into(), trigger_kind: "repeat".into(), trigger: json!({ "rrule": "FREQ=DAILY", "start": "2026-11-17", "time": "09:00", "trigger_text": "매일 09:00" }), enabled: true, rules: None, ..Default::default() }, "t0").unwrap();
        let sid = def::save(&conn, &SaveInput { workspace_id: ws.clone(), kind: "meta".into(), name: "태그".into(), trigger_kind: "manual".into(), trigger: json!({}), scope: json!({ "folders": [mat] }), result: json!({ "where": "note_itself", "notify": "silent" }), config: json!({ "fields": ["tags"], "scope_mode": "new", "line": "자료 폴더에 새로 온 노트에 태그를 단다", "verb_word": "태그를 단다" }), grade_overrides: json!({}), ..Default::default() }, "t0").unwrap();
        groups::place(&conn, &sid, &gid, Some(0)).unwrap();
        let first = "자료 폴더에 새로 온 노트에 태그를 단다".to_string();
        let mismatch = |g: &str| crate::repo::automation::passed::check(&conn, g, "t1").unwrap().issues.iter().any(|i| i.code == "nl_line_cols_mismatch");
        let one = |sid: &str, line: &str| CardLinesIn { prune: true, group_id: gid.clone(), steps: vec![StepLineIn { id: Some(sid.to_string()), line: Some(line.into()) }], ..Default::default() };

        // ② 다듬기가 동사를 바꾼 줄 → kind·둘 곳 칸이 따라 바뀐다(옛 동작: 줄만 바뀌고 칸은 그대로).
        let d = save(&conn, &one(&sid, "자료 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다"), "t2").unwrap();
        let r = &d.step_rows[0];
        let sid = r.id.clone(); // 유형이 바뀌면 같은 자리의 새 단계로 갈아 끼운다
        assert_eq!((r.kind.as_str(), r.result["into"]["folders"][0].as_str(), r.config["scope_mode"].as_str()), ("summarize", Some(rec.as_str()), Some("new")), "{r:?}");
        assert!(!mismatch(&gid), "줄과 칸이 맞는다");
        // 줄만 몰래 바뀐 행(칸은 그대로)은 그물이 잡는다.
        conn.execute("UPDATE automations SET config_json=json_set(config_json,'$.line','자료 폴더에 새로 온 노트에 태그를 단다') WHERE id=?1", [&sid]).unwrap();
        assert!(mismatch(&gid), "줄(태그)과 칸(요약)이 다르다");
        save(&conn, &one(&sid, "자료 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다"), "t3").unwrap();

        // ③ 한 줄 → 두 줄: 단계가 둘이 되고 둘째는 앞 단계 결과를 읽는다.
        let two = CardLinesIn { prune: true, group_id: gid.clone(), steps: vec![StepLineIn { id: Some(sid.clone()), line: Some("자료 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다".into()) }, StepLineIn { id: None, line: Some("이전 결과를 기록 폴더로 옮긴다".into()) }], ..Default::default() };
        let d = save(&conn, &two, "t4").unwrap();
        assert_eq!(d.step_rows.len(), 2);
        let second = &d.step_rows[1];
        assert_eq!((second.kind.as_str(), second.input_source.as_str(), second.result["move_to"]["folders"][0].as_str()), ("move", "prev", Some(rec.as_str())), "{second:?}");

        // ④ 두 줄 → 한 줄: 지워진 줄의 단계가 사라진다.
        let d = save(&conn, &one(&sid, "자료 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다"), "t5").unwrap();
        assert_eq!(d.step_rows.len(), 1);
        let _ = first;

        // I7 — "언제" 글: 숫자만 바뀌면 시각이, 모양이 바뀌면 반복 규칙이 따라 바뀐다.
        let d = save(&conn, &CardLinesIn { group_id: gid.clone(), when: Some("매일 14:30".into()), ..Default::default() }, "t6").unwrap();
        assert_eq!((d.group.trigger["time"].as_str(), d.group.trigger["trigger_text"].as_str()), (Some("14:30"), Some("매일 14:30")));
        let d = save(&conn, &CardLinesIn { group_id: gid.clone(), when: Some("매주 월요일 9시에".into()), ..Default::default() }, "t7").unwrap();
        assert_eq!((d.group.trigger["rrule"].as_str(), d.group.trigger["time"].as_str()), (Some("FREQ=WEEKLY;BYDAY=MO"), Some("09:00")), "{:?}", d.group.trigger);
    }

    /// 알림·언제 줄 글 — 알림 글은 읽힌 채널을 단계 전부의 result.notify 에(화면은 머리 값을 보인다), 못 읽은 언제 글도 글은 남는다(트리거 그대로).
    #[test]
    fn notify_text_sets_the_channel_on_every_step_and_unread_when_text_is_kept() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let rec = folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='기록' WHERE id=?1", [&rec]).unwrap();
        let gid = groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "알림".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None, ..Default::default() }, "t0").unwrap();
        let two = ["기록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "이전 결과에 프로젝트 이름으로 태그를 단다"];
        save(&conn, &CardLinesIn { prune: true, group_id: gid.clone(), steps: two.iter().map(|l| StepLineIn { id: None, line: Some((*l).into()) }).collect(), ..Default::default() }, "t1").unwrap();
        let d = save(&conn, &CardLinesIn { group_id: gid.clone(), notify: Some("챗 카드로 알린다".into()), ..Default::default() }, "t2").unwrap();
        for r in &d.step_rows {
            assert_eq!((r.result["notify"].as_str(), r.result["notify_text"].as_str()), (Some("chat"), Some("챗 카드로 알린다")), "{r:?}");
        }
        let d = save(&conn, &CardLinesIn { group_id: gid.clone(), when: Some("가끔 생각나면".into()), ..Default::default() }, "t3").unwrap();
        assert_eq!((d.group.trigger_kind.as_str(), d.group.trigger["trigger_text"].as_str()), ("manual", Some("가끔 생각나면")));
    }

    /// 2026-11-17 실기 QA — 새 위키 줄은 저장 관문이 늘 거절했다(scope.folders 를 실었다). 새 줄의 범위·결과는 종류가 허용하는 모양이어야 한다.
    #[test]
    fn new_wiki_and_summary_lines_save_in_their_kinds_shape() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let rec = folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='기록' WHERE id=?1", [&rec]).unwrap();
        let gid = groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "새 줄".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None, ..Default::default() }, "t0").unwrap();
        // 셋째: lint 는 config.scope_mode 를 받지 않는다(같은 날 "위키 폴더를 점검한다" 를 고치다 거절됨).
        let lines = ["기록 폴더에 새로 온 노트를 주제 노트에 추가한다", "기록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "기록 폴더에 새로 온 노트를 점검한다"];
        let d = save(&conn, &CardLinesIn { prune: true, group_id: gid, steps: lines.iter().map(|l| StepLineIn { id: None, line: Some((*l).into()) }).collect(), ..Default::default() }, "t1").unwrap();
        let (w, s) = (&d.step_rows[0], &d.step_rows[1]);
        assert_eq!((w.kind.as_str(), &w.scope, w.result["where"].as_str()), ("wiki", &json!({}), Some("new_note")), "{w:?}");
        assert_eq!((s.kind.as_str(), s.result["where"].as_str()), ("summarize", Some("new_note")), "{s:?}");
        assert_eq!((d.step_rows[2].kind.as_str(), d.step_rows[2].config.get("scope_mode")), ("lint", None), "{:?}", d.step_rows[2]);
    }

    #[test]
    fn save_frame_patches_and_clears_tidy_conds_and_rejects_invalid_conds() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let src = folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        let gid = groups::save_group(&conn, &GroupInput { workspace_id: ws.clone(), name: "정돈 조건".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None, ..Default::default() }, "t0").unwrap();
        let sid = def::save(&conn, &SaveInput { workspace_id: ws, kind: "tidy".into(), name: "분류".into(), trigger_kind: "arrive".into(), trigger: json!({}), scope: json!({ "folders": [src] }), result: json!({ "where": "note_itself", "notify": "report" }), config: json!({}), grade_overrides: json!({}), ..Default::default() }, "t0").unwrap();
        groups::place(&conn, &sid, &gid, Some(0)).unwrap();

        let conds = vec![json!({ "field": "type", "op": "is", "value": "clip" })];
        let mut f = frame(&gid);
        f.steps = vec![FrameStepIn { conds: Some(conds.clone()), ..step(Some(&sid)) }];
        let d = save_frame(&conn, &f, "t1").unwrap();
        assert_eq!(d.step_rows[0].scope["conds"], json!(conds));

        // conds 를 생략하면 기존 조건이 유지된다.
        let mut keep = frame(&gid);
        keep.steps = vec![FrameStepIn { memo: Some("짧게".into()), ..step(Some(&sid)) }];
        let d = save_frame(&conn, &keep, "t2").unwrap();
        assert_eq!(d.step_rows[0].scope["conds"], json!(conds));

        // 잘못된 조건은 저장 관문에서 거부된다.
        let mut bad = frame(&gid);
        bad.steps = vec![FrameStepIn { conds: Some(vec![json!({ "field": "bogus", "op": "is", "value": "x" })]), ..step(Some(&sid)) }];
        assert!(save_frame(&conn, &bad, "t3").is_err());

        // 빈 배열은 scope.conds 를 지운다.
        let mut clear = frame(&gid);
        clear.steps = vec![FrameStepIn { conds: Some(vec![]), ..step(Some(&sid)) }];
        let d = save_frame(&conn, &clear, "t4").unwrap();
        assert!(d.step_rows[0].scope.get("conds").is_none());
    }
}
