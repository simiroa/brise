// repo/automation/passed.rs — 검사 통과 버전(V123, PLAN-2026-11-11 5차 X1, GRILL S5·S6·E4). 표 SSOT = specs/db/schemas/automation_group_passed.sql.
//
// 그룹(액션) 하나에 통과 사본 하나. **예약 실행과 [지금 실행]은 언제나 사본으로 돈다** — [지금 실행](brain_run_group)은 지금 정의 == 사본일 때만 받으므로
// "고친 뒤 미통과면 예약은 이전 통과 버전" 과 "통과해야 실행" 이 한 읽기 길(`effective`·`row_defs`)로 모인다. 정의를 직접 읽는 곳은 검사(`check`)와
// 단계 정의 읽기(`step_source` — 통과 사본 / 그룹 밖 지금 행 / 검사 전)와 지금 정의 해시 비교뿐이다. 켜짐·순위·시험 운행 횟수·워터마크·알림·AI 프로필·등급 조이기는 **상태**라 사본에 없다(언제나 지금 값).
// 등급은 저장 관문이 "내장 천장보다 엄격하게만" 받으므로 지금 값을 읽어도 사본보다 느슨해질 수 없다.
use crate::error::{db as dberr, AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

/// 사본 모양 판. 모양을 바꾸면(칸 추가 등) 지금 정의 해시가 모든 사본과 달라져 전부 "검사 필요"가 된다 — 올리면서 다시 심을지(마이그레이션) 함께 정할 것.
pub const DEF_VERSION: i64 = 1;

fn parse(s: &str) -> Value {
    serde_json::from_str::<Value>(s).ok().filter(Value::is_object).unwrap_or_else(|| json!({}))
}

/// 지금 정의(사본과 같은 모양). 키 순서는 serde_json 기본(BTreeMap)이라 정렬된다 — 해시가 DB 문자열 모양에 흔들리지 않는다.
/// 질문 답변 단계는 참조하는 프리셋의 **프롬프트 글**(`preset_prompt`, 설정 `ai_action_presets`)까지 — 사람 없이 도는 지침이라 바꾸면 다시 검사(X2 리뷰).
/// 이 칸은 답변 단계에만 붙어 다른 그룹의 해시는 그대로다. 그 전 사본(V123 이관·X1/X2 검사)은 V125 가 같은 지금 정의면 새 모양으로 다시 심는다(`upgrade_answer_snapshots`).
/// 7차 Z1: 모든 단계의 **모든 칸**을 싣는다(기본 세트에서 온 단계도 — 옛 "내장 단계는 id·kind 만" 예외 폐지).
/// 지침 노트는 **글까지** 싣는다(`guides`, 레드팀 I3) — 검사한 그 글로 돌고, 고치면 "검사 필요". 지침이 없으면 칸도 없다(다른 그룹의 해시는 그대로).
/// 단계 칸이 아니라 그룹 칸인 이유: `step_hash` 가 바뀌면 `reprocess_on_change` 카드가 이미 본 노트를 전부 다시 본다.
pub fn live_def(conn: &Connection, gid: &str) -> AppResult<Value> {
    let mut def = def_of(conn, gid, true, false)?;
    let ws = super::groups::group_ws(conn, gid)?;
    put_guides(conn, &ws, &mut def)?;
    Ok(def)
}

/// 정의가 가리키는 지침 노트 id — 그룹 규칙 `guide_notes` + 단계 칸 `config.guide_note_id`(옛 자리). 겹침은 한 번.
fn def_guide_ids(def: &Value) -> Vec<String> {
    let mut ids = def_rules(def).guide_notes;
    for s in def["steps"].as_array().into_iter().flatten() {
        ids.extend(step_guide(s));
    }
    let mut seen = std::collections::HashSet::new();
    ids.retain(|i| seen.insert(i.clone()));
    ids
}

fn step_guide(step: &Value) -> Option<String> {
    step["config"]["guide_note_id"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// `def.guides` = { 노트 id: { title, body } } — 지금 읽을 수 있는 지침의 글(`BODY_CAP` 까지). 못 읽는 노트는 뺀다 = 실행이 `guide_missing` 으로 거절한다.
fn put_guides(conn: &Connection, ws: &str, def: &mut Value) -> AppResult<()> {
    let mut guides = serde_json::Map::new();
    for id in def_guide_ids(def) {
        if let Some((title, body)) = crate::automation::nl_actions::read_guide(conn, ws, &id)? {
            guides.insert(id, json!({ "title": title, "body": crate::automation::run::body_chars(&body, crate::automation::run::BODY_CAP) }));
        }
    }
    if !guides.is_empty() {
        def["guides"] = Value::Object(guides);
    }
    Ok(())
}

/// V141 — 모든 사본에 **그 사본이 가리키는** 지침의 지금 글을 채우고 해시를 다시 낸다(통과 시각 그대로). 지금 정의에도 같은 글이 실리므로
/// 통과였던 그룹은 통과로, "검사 필요"였던 그룹은 그대로 남는다(`migrate_conds_v126` 과 같은 결). 반환: 바꾼 사본 수.
pub(crate) fn fill_guides_v141(conn: &Connection) -> AppResult<usize> {
    let rows: Vec<(String, String, String, String)> = {
        let mut stmt = conn
            .prepare("SELECT p.group_id, g.workspace_id, p.def_json, p.passed_at FROM automation_group_passed p JOIN automation_groups g ON g.id=p.group_id")
            .map_err(dberr)?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let mut n = 0;
    for (gid, ws, raw, at) in rows {
        let mut def = parse(&raw);
        put_guides(conn, &ws, &mut def)?;
        if def.get("guides").is_some() {
            put(conn, &gid, &def, &at)?;
            n += 1;
        }
    }
    Ok(n)
}

/// V127 이전 모양(내장 단계 = id·kind·builtin_key 만) — 이관이 "통과 상태였나"를 그 시점 모양으로 비교할 때만(동결).
pub(crate) fn def_v126(conn: &Connection, gid: &str) -> AppResult<Value> {
    def_of(conn, gid, true, true)
}

/// `with_preset` = 답변 단계에 프리셋 글을 싣는가(false = V123 시점 모양 — 이관 동결·V125 비교용).
/// `builtin_stub` = V127 이전 모양(내장 단계는 자리만) — 옛 이관(V123·V125)과 V127 의 비교가 그 시점 모양을 재현한다.
fn def_of(conn: &Connection, gid: &str, with_preset: bool, builtin_stub: bool) -> AppResult<Value> {
    let presets = if with_preset { crate::repo::settings::get_all(conn)?.remove(crate::automation::answer::PRESETS_KEY) } else { None };
    let (tk, tj): (String, String) = conn
        .query_row("SELECT trigger_kind, trigger_json FROM automation_groups WHERE id=?1", [gid], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| AppError::NotFound(format!("automation group not found: {gid}")))?;
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, builtin_key, name, instruction, condition, trigger_kind, trigger_json, scope_json, result_json, config_json, model, input_source
             FROM automations WHERE group_id=?1 ORDER BY step_no, id",
        )
        .map_err(dberr)?;
    let steps = stmt
        .query_map([gid], |r| {
            let builtin: Option<String> = r.get(2)?;
            let (id, kind): (String, String) = (r.get(0)?, r.get(1)?);
            if builtin.is_some() && builtin_stub {
                // V127 이전 모양: 내장 단계 = 코드 소유 칸이라 자리만 남겼다.
                return Ok(json!({ "id": id, "kind": kind, "builtin_key": builtin }));
            }
            let mut result = parse(&r.get::<_, String>(9)?);
            let mut config = parse(&r.get::<_, String>(10)?);
            // 알림·AI 프로필은 상태로 본다(언제나 지금 값) — 바꿔도 다시 검사할 필요 없다.
            result.as_object_mut().map(|o| o.remove("notify"));
            config.as_object_mut().map(|o| o.remove("profile_id"));
            let preset = (with_preset && kind == "answer").then(|| crate::automation::answer::preset_prompt(presets.as_ref(), config["preset_id"].as_str().unwrap_or_default()));
            let instruction: String = r.get(4)?;
            let scope = parse(&r.get::<_, String>(8)?);
            let line = config.get("line").and_then(Value::as_str).map(str::to_string);
            let notify_text = result.get("notify_text").and_then(Value::as_str).map(str::to_string);
            let mut step = json!({
                "id": id, "kind": kind, "builtin_key": builtin,
                "name": r.get::<_, String>(3)?, "instruction": instruction, "condition": r.get::<_, String>(5)?,
                "trigger_kind": r.get::<_, String>(6)?, "trigger": parse(&r.get::<_, String>(7)?), "scope": scope,
                "result": result, "config": config, "model": r.get::<_, Option<String>>(11)?, "input_source": r.get::<_, String>(12)?,
            });
            // §1.6 해석 고정(W3): 자연어 줄이 있는 단계에만 compiled + sig 를 실어, 기존 비자연어 그룹 해시 호환을 깨지 않는다.
            if let Some(ref line_text) = line.filter(|s| !s.trim().is_empty()) {
                let wiki_mode = config.get("wiki_mode").and_then(Value::as_str);
                let verb_id = match (kind.as_str(), wiki_mode) {
                    ("wiki", Some("add")) => "wiki_add",
                    ("wiki", Some("rewrite")) => "wiki_rewrite",
                    ("wiki", _) => "wiki_update",
                    _ => kind.as_str(),
                };
                let dest = result
                    .get("move_to")
                    .or_else(|| result.get("into"))
                    .or_else(|| result.get("where"))
                    .cloned();
                step["compiled"] = json!({
                    "verb_id": verb_id,
                    "kind": kind,
                    "wiki_mode": wiki_mode,
                    "scope_mode": config.get("scope_mode").and_then(Value::as_str),
                    "guide_note_id": config.get("guide_note_id").and_then(Value::as_str),
                    "instruction": instruction,
                    "dest": dest,
                    "verb_word": config.get("verb_word").and_then(Value::as_str),
                });
                step["sig"] = json!(crate::automation::nl_parser::shape_signature("step", line_text));
            }
            if let Some(ref nt) = notify_text.filter(|s| !s.trim().is_empty()) {
                step["notify_sig"] = json!(crate::automation::nl_parser::shape_signature("notify", nt));
            }
            if let Some(text) = preset {
                step["preset_prompt"] = json!(text);
            }
            Ok(step)
        })
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let trigger = parse(&tj);
    let trigger_sig = trigger
        .get("trigger_text")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(|s| crate::automation::nl_parser::shape_signature("when", s));
    let mut def = json!({ "v": DEF_VERSION, "trigger_kind": tk, "trigger": trigger, "steps": steps });
    if let Some(sig) = trigger_sig {
        def["trigger_sig"] = json!(sig);
    }
    // 에이전트 규칙(Y 계약) — 기본값과 다를 때만 싣는다: V126 전 사본의 해시가 그대로라 기본 규칙 그룹은 "검사 필요"가 되지 않는다. 사본에 없음 = 기본값.
    let rules = super::groups::rules_of(conn, gid)?;
    if rules != super::groups::Rules::default() {
        def["rules"] = rules.to_value();
    }
    Ok(def)
}

/// 사본의 규칙(없으면 기본값) — 엔진이 읽는 값.
pub fn def_rules(def: &Value) -> super::groups::Rules {
    super::groups::Rules::lenient(def.get("rules"))
}

/// V126 — 모든 사본의 단계 `scope.cond` → `scope.conds`(`cond::migrate_scope`, 행 이관과 같은 함수) 후 해시를 다시 내고 통과 시각은 그대로.
/// 같은 변환이 행과 사본에 똑같이 닿으므로 통과 상태였던 그룹은 통과로, "검사 필요"였던 그룹은 그대로 남는다(V125 처럼 비교할 필요 없음). 반환: 바꾼 사본 수.
pub(crate) fn migrate_conds_v126(conn: &Connection) -> AppResult<usize> {
    let rows: Vec<(String, String, String)> = {
        let mut stmt = conn.prepare("SELECT group_id, def_json, passed_at FROM automation_group_passed").map_err(dberr)?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let mut n = 0;
    for (gid, raw, at) in rows {
        let mut def = parse(&raw);
        let mut changed = false;
        for st in def["steps"].as_array_mut().into_iter().flatten() {
            if let Some(scope) = st.get_mut("scope").and_then(Value::as_object_mut) {
                changed |= crate::automation::cond::migrate_scope(scope);
            }
        }
        if changed {
            put(conn, &gid, &def, &at)?;
            n += 1;
        }
    }
    Ok(n)
}

pub fn hash(def: &Value) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(def.to_string().as_bytes()))
}

/// 지금 정의를 통과 버전으로 저장(검사 통과 · 내장 그룹 생성). 반환: 통과 시각.
pub fn store(conn: &Connection, gid: &str, now: &str) -> AppResult<String> {
    // 기본 모양(V129) — 통과 사본을 쓰는 한 곳에서 한 번만 굳힌다: 그 전 통과 사본(가장 이른 모양)이 있으면 그것, 없으면 이번 모양.
    let def = live_def(conn, gid)?;
    // V129 전 스키마(옛 이관이 부르는 store)에는 칸이 없다 — 그땐 굳히지 않는다.
    let unset: bool = conn.query_row("SELECT default_def IS NULL FROM automation_groups WHERE id=?1", [gid], |r| r.get(0)).optional().ok().flatten().unwrap_or(false);
    if unset {
        let first = get(conn, gid)?.map(|(d, ..)| d).unwrap_or_else(|| def.clone());
        conn.execute("UPDATE automation_groups SET default_def=?2 WHERE id=?1", params![gid, first.to_string()]).map_err(dberr)?;
    }
    put(conn, gid, &def, now)
}

/// [설정 초기화]가 되돌릴 모양 — 굳힌 기본 모양, 없으면(V129 전 카드) 지금 통과 사본. 둘 다 없으면 None.
pub fn default_def(conn: &Connection, gid: &str) -> AppResult<Option<Value>> {
    let saved: Option<String> = conn.query_row("SELECT default_def FROM automation_groups WHERE id=?1", [gid], |r| r.get(0)).optional().map_err(dberr)?.flatten();
    Ok(match saved {
        Some(s) => Some(parse(&s)),
        None => get(conn, gid)?.map(|(d, ..)| d),
    })
}

/// V123 이관 전용 — V123 시점 모양으로 동결(뒤 판에서 `live_def` 가 칸을 늘려도 그 이관의 결과는 그대로, 늘린 칸은 그 판의 이관이 다시 심는다).
pub(crate) fn store_v123(conn: &Connection, gid: &str, now: &str) -> AppResult<String> {
    put(conn, gid, &def_of(conn, gid, false, true)?, now)
}

/// V125 — 사본이 "프리셋 글 없는 모양의 지금 정의"와 같으면(= 통과 상태였다) 새 모양으로 다시 심는다(통과 시각 유지). 다르면(고친 뒤 검사 전) 그대로 — 검사 필요는 검사 필요로.
pub(crate) fn upgrade_answer_snapshots(conn: &Connection) -> AppResult<usize> {
    let rows: Vec<(String, String, String)> = {
        let mut stmt = conn.prepare("SELECT group_id, def_hash, passed_at FROM automation_group_passed").map_err(dberr)?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let mut n = 0;
    for (gid, h, at) in rows {
        let (old, new) = (def_of(conn, &gid, false, true)?, def_of(conn, &gid, true, true)?);
        if h == hash(&old) && hash(&new) != h {
            put(conn, &gid, &new, &at)?;
            n += 1;
        }
    }
    Ok(n)
}

fn put(conn: &Connection, gid: &str, def: &Value, now: &str) -> AppResult<String> {
    conn.execute(
        "INSERT INTO automation_group_passed(group_id, def_json, def_hash, passed_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(group_id) DO UPDATE SET def_json=excluded.def_json, def_hash=excluded.def_hash, passed_at=excluded.passed_at",
        params![gid, def.to_string(), hash(def), now],
    )
    .map_err(dberr)?;
    Ok(now.to_string())
}

/// 통과 사본(정의, 해시, 통과 시각).
pub fn get(conn: &Connection, gid: &str) -> AppResult<Option<(Value, String, String)>> {
    conn.query_row("SELECT def_json, def_hash, passed_at FROM automation_group_passed WHERE group_id=?1", [gid], |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?)))
        .optional()
        .map_err(dberr)
        .map(|o| o.map(|(d, h, a)| (parse(&d), h, a)))
}

/// (지금 정의 == 통과 버전, 통과 시각). 사본이 없으면 (false, None).
pub fn status(conn: &Connection, gid: &str) -> AppResult<(bool, Option<String>)> {
    match get(conn, gid)? {
        None => Ok((false, None)),
        Some((_, h, at)) => Ok((hash(&live_def(conn, gid)?) == h, Some(at))),
    }
}

/// V127 — 사본이 "V127 이전 모양의 지금 정의"와 같았던 그룹(= 통과 상태)만 새 모양(모든 칸)으로 다시 심는다(통과 시각 유지). `was` = 이관 전 통과 판정.
pub(crate) fn restore_as_passed(conn: &Connection, gid: &str) -> AppResult<()> {
    if let Some((_, _, at)) = get(conn, gid)? {
        put(conn, gid, &live_def(conn, gid)?, &at)?;
    }
    Ok(())
}

/// 이관 전 판정 — 사본 해시 == V127 이전 모양의 지금 정의.
pub(crate) fn passed_v126(conn: &Connection, gid: &str) -> AppResult<bool> {
    Ok(match get(conn, gid)? {
        Some((_, h, _)) => hash(&def_v126(conn, gid)?) == h,
        None => false,
    })
}

/// 단계의 실행 정의 해시 — 원장 `def_hash`(7차 Z4 `reprocess_on_change` 의 비교 기준). 그룹 안 단계는 통과 사본의 그 단계 칸, 그 밖은 지금 행.
pub fn step_hash(conn: &Connection, ws: &str, step_id: &str) -> AppResult<String> {
    if let Some(s) = row_defs(conn, ws)?.remove(step_id) {
        return Ok(hash(&s));
    }
    let v: Value = conn
        .query_row("SELECT kind, instruction, condition, scope_json, result_json, config_json FROM automations WHERE id=?1", [step_id], |r| {
            Ok(json!({ "kind": r.get::<_, String>(0)?, "instruction": r.get::<_, String>(1)?, "condition": r.get::<_, String>(2)?,
                "scope": parse(&r.get::<_, String>(3)?), "result": parse(&r.get::<_, String>(4)?), "config": parse(&r.get::<_, String>(5)?) }))
        })
        .map_err(dberr)?;
    Ok(hash(&v))
}

/// 단계의 규칙 — **그 단계 정의가 온 사본의 것**(`row_snaps`, 레드팀 I1: 다른 그룹으로 옮기고 검사 전이면 옛 그룹의 정의와 옛 그룹의 규칙이 함께 간다). 사본이 없으면(검사 전·그룹 밖) 기본값 — 어차피 돌지 않거나 규칙이 없다.
pub fn step_rules(conn: &Connection, step_id: &str) -> AppResult<super::groups::Rules> {
    Ok(step_snap(conn, step_id)?.map(|s| s.rules).unwrap_or_default())
}

fn step_snap(conn: &Connection, step_id: &str) -> AppResult<Option<RowSnap>> {
    let ws: Option<String> = conn.query_row("SELECT workspace_id FROM automations WHERE id=?1", [step_id], |r| r.get(0)).optional().map_err(dberr)?;
    Ok(match ws {
        Some(ws) => row_snaps(conn, &ws)?.remove(step_id),
        None => None,
    })
}

/// 단계가 읽을 지침 (제목, 본문) — 사본의 글. 노트가 지금 없거나(휴지통·다른 노트북) AI 제외 폴더에 있거나 사본에 글이 없으면 `None` = 돌지 않는다(`guide_missing`).
/// 그룹 밖 행은 사본이 없어 지금 글을 읽는다(같은 거절).
pub fn step_guides(conn: &Connection, ws: &str, step_id: &str) -> AppResult<Option<Vec<(String, String)>>> {
    let (ids, frozen) = match step_snap(conn, step_id)? {
        Some(s) => {
            let mut ids = s.rules.guide_notes;
            ids.extend(step_guide(&s.step).filter(|g| !ids.contains(g)));
            (ids, Some(s.guides))
        }
        None => {
            let config: Option<String> = conn.query_row("SELECT config_json FROM automations WHERE id=?1", [step_id], |r| r.get(0)).optional().map_err(dberr)?;
            (step_guide(&json!({ "config": parse(&config.unwrap_or_default()) })).into_iter().collect(), None)
        }
    };
    let mut out = vec![];
    for id in &ids {
        let now = crate::automation::nl_actions::read_guide(conn, ws, id)?;
        let text = match &frozen {
            None => now,
            Some(g) => now.and(g.get(id)).map(|g| (g["title"].as_str().unwrap_or_default().to_string(), g["body"].as_str().unwrap_or_default().to_string())),
        };
        let Some(text) = text else {
            crate::diag::warn("automation", "guide_note_missing", format!("step {step_id}: guide {id}"));
            return Ok(None);
        };
        out.push(text);
    }
    Ok(Some(out))
}

/// 엔진이 예약하는 그룹(rank 순서) — 통과 사본이 있는 그룹만, 트리거·단계 순서는 **사본의 것**(켜짐·이름·순위는 지금 값).
pub fn effective(conn: &Connection, ws: &str) -> AppResult<Vec<super::groups::Group>> {
    let mut out = vec![];
    for mut g in super::groups::list(conn, ws)? {
        let Some((def, ..)) = get(conn, &g.id)? else { continue };
        g.trigger_kind = def["trigger_kind"].as_str().unwrap_or("manual").to_string();
        g.trigger = def.get("trigger").cloned().unwrap_or_else(|| json!({}));
        g.steps = def["steps"].as_array().into_iter().flatten().filter_map(|s| s["id"].as_str().map(str::to_string)).collect();
        g.rules = def_rules(&def).to_value();
        out.push(g);
    }
    Ok(out)
}

/// 단계 행 → 실행에 쓸 정의(사본의 단계 칸). 그룹 밖 행(수집·옛 스키마 행)은 맵에 없다 = 지금 행 그대로.
/// 그룹 안인데 맵에 없는 행 = **통과하지 않은 단계**(새로 넣고 아직 검사 안 함) — 엔진이 돌리지 않는다.
/// 한 행이 사본 둘에 들면(그룹을 옮기고 한쪽만 다시 검사) 지금 그 행이 든 그룹의 사본이 이긴다.
pub fn row_defs(conn: &Connection, ws: &str) -> AppResult<HashMap<String, Value>> {
    Ok(row_snaps(conn, ws)?.into_iter().map(|(id, s)| (id, s.step)).collect())
}

/// 단계 하나가 실행 때 쓰는 사본 한 벌 — 정의·규칙·지침 글이 **같은 사본**에서 나온다(레드팀 I1).
pub struct RowSnap {
    /// 이 사본의 그룹(지금 단계가 든 그룹과 다를 수 있다 — 옮기고 검사 전).
    pub gid: String,
    pub step: Value,
    pub rules: super::groups::Rules,
    /// `def.guides` — { 노트 id: { title, body } }.
    guides: std::sync::Arc<Value>,
}

/// `row_defs` 의 바탕 — 단계 행 → 사본 한 벌(고르는 규칙은 `row_defs` 주석).
pub fn row_snaps(conn: &Connection, ws: &str) -> AppResult<HashMap<String, RowSnap>> {
    let live: HashMap<String, String> = {
        let mut stmt = conn.prepare("SELECT id, group_id FROM automations WHERE workspace_id=?1 AND group_id IS NOT NULL").map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let snaps: Vec<(String, Value)> = {
        let mut stmt = conn
            .prepare("SELECT p.group_id, p.def_json FROM automation_group_passed p JOIN automation_groups g ON g.id=p.group_id WHERE g.workspace_id=?1 ORDER BY g.rank, g.id")
            .map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
        rows.into_iter().map(|(g, d)| (g, parse(&d))).collect()
    };
    let mut out = HashMap::new();
    let snaps: Vec<_> = snaps.into_iter().map(|(gid, mut def)| (gid, std::sync::Arc::new(def["guides"].take()), def_rules(&def), def)).collect();
    for own_group_first in [true, false] {
        for (gid, guides, rules, def) in &snaps {
            for s in def["steps"].as_array().into_iter().flatten() {
                let Some(id) = s["id"].as_str() else { continue };
                if (live.get(id) == Some(gid)) == own_group_first && live.contains_key(id) {
                    out.entry(id.to_string()).or_insert_with(|| RowSnap { gid: gid.clone(), step: s.clone(), rules: rules.clone(), guides: guides.clone() });
                }
            }
        }
    }
    Ok(out)
}

/// 단계 하나의 실행 정의 출처 — **엔진이 단계 정의를 읽는 유일한 길**(`step_source`). 그룹 밖 = 지금 행, 그룹 안 = 통과 사본의 칸, 그룹 안인데 사본에 없음 = 검사 전.
#[derive(Debug, Clone, PartialEq)]
pub enum StepSource {
    /// 통과 사본의 단계 칸(`def_of` 모양).
    Passed(Value),
    /// 그룹 밖 행(수집·옛 스키마 행) — 지금 행 그대로.
    Live,
    /// 그룹에 넣고 아직 [정리·검사]를 통과하지 않은 단계 — 돌리지 않는다(`not_checked`).
    NotChecked,
}

pub fn step_source(conn: &Connection, ws: &str, step_id: &str) -> AppResult<StepSource> {
    if let Some(def) = row_defs(conn, ws)?.remove(step_id) {
        return Ok(StepSource::Passed(def));
    }
    let in_group: bool = conn.query_row("SELECT group_id IS NOT NULL FROM automations WHERE id=?1", [step_id], |r| r.get(0)).optional().map_err(dberr)?.unwrap_or(false);
    Ok(if in_group { StepSource::NotChecked } else { StepSource::Live })
}

/// 그룹 [지금 실행](`brain_run_group`)이 받을 수 있나 — (노트북, 머리 단계). 꺼짐(`group_off`)·노트북 스위치 꺼짐·**지금 정의 ≠ 통과 버전**(`group_not_checked`)·
/// 빈 그룹(`group_empty`)은 VALIDATION(메시지 첫 토큰이 화면이 고르는 코드). 통과 버전 == 지금 정의라 실행 정의도 곧 통과 버전이다.
pub fn runnable_head(conn: &Connection, gid: &str) -> AppResult<(String, String)> {
    let ws = super::groups::group_ws(conn, gid)?;
    let g = super::groups::list(conn, &ws)?.into_iter().find(|g| g.id == gid).ok_or_else(|| AppError::NotFound(format!("automation group not found: {gid}")))?;
    if !g.enabled {
        return Err(AppError::Validation("group_off: this action is off — turn it on first".into()));
    }
    if !crate::automation::roles::notebook_on(conn, &ws)? {
        return Err(AppError::Validation("brain_off: roles are paused while the second brain is off for this notebook — turn it on first".into()));
    }
    if !status(conn, gid)?.0 {
        return Err(AppError::Validation("group_not_checked: this action changed since its last check — run the check first".into()));
    }
    let head = g.steps.first().cloned().ok_or_else(|| AppError::Validation("group_empty: this action has no steps".into()))?;
    // 큐에 넣은 뒤 워커가 조용히 거부할 것들을 미리 — 화면이 고르는 토큰으로(X2 리뷰 ⑩).
    if !crate::repo::settings::get_all(conn)?.get("brain_enabled").and_then(Value::as_bool).unwrap_or(false) {
        return Err(AppError::Validation("brain_paused: the second brain is paused on this device — turn it on first".into()));
    }
    let (kind, on): (String, bool) = conn
        .query_row("SELECT a.kind, s.enabled FROM automations a JOIN automation_state s ON s.automation_id=a.id WHERE a.id=?1", [&head], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)))
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| AppError::Validation("step_missing: the first step of this action no longer exists".into()))?;
    if !on {
        return Err(AppError::Validation("step_off: the first step of this action is off".into()));
    }
    if kind == "answer" && crate::repo::pet::active_workspace(conn)? != ws {
        return Err(AppError::Validation("answer_other_notebook: an answer action runs in the notebook that is open — switch to its notebook first".into()));
    }
    Ok((ws, head))
}

// ── 검사(S6) ─────────────────────────────────────────────────────────────────────────────

/// 검사 결과 한 줄 — `code` 는 화면이 문구로 바꾸는 고정 snake_case, `params` 엔 id·짧은 값만(노트 본문 없음).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Issue {
    pub step_id: Option<String>,
    pub code: String,
    pub params: Value,
}

fn issue(step: Option<&str>, code: &str, params: Value) -> Issue {
    Issue { step_id: step.map(str::to_string), code: code.into(), params }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CheckReport {
    pub ok: bool,
    pub issues: Vec<Issue>,
    pub warnings: Vec<Issue>,
    /// 알림(통과·주의와 무관, Y 계약 덧붙이기): `opened_fallback{since}` — 'opened' 조건, 열람 기록이 없는 노트는 고친 날로 대신 본다(기록은 `since` 부터).
    pub infos: Vec<Issue>,
    /// 통과 시각 — 이번에 통과했으면 지금, 실패했으면 이전 통과 시각(실패는 이전 통과 버전을 덮지 않는다), 없으면 null.
    pub passed_at: Option<String>,
}

/// 루프 규칙이 보는 단계 한 줄.
#[derive(Debug, Clone, Default)]
pub struct StepInfo {
    pub id: String,
    /// 단계 유형 — 새 검사(위키·원천·기록 폴더 없음, 7차 Z5)가 본다.
    pub kind: String,
    pub rides_tidy: bool,
    pub input_source: String,
    /// 지침·조건 글(위험 낱말 검사).
    pub text: String,
    pub scope_folders: Vec<String>,
    /// 노트를 옮기는 단계의 목적지(옮기지 않으면 비어 있다).
    pub move_to: Vec<String>,
    /// 결과가 닿는 폴더(옮길 곳·새 노트가 놓이는 곳) — 자기 도착 경고.
    pub out_folders: Vec<String>,
    /// 메타 단계가 채우는 칸(`config.fields` — tags·status…) — 태그·상태 변화 트리거의 자기 도착 경고(X2).
    pub writes: Vec<String>,
    /// 하는 일의 지문(유형·입력·범위·결과·설정·지침 — 알림·문장 칸 빼고) — 같은 일을 두 번 하는 단계·카드를 잡는다(2026-11-18 오너). 빈 글 = 비교 안 함.
    pub sig: String,
}

#[derive(Debug, Clone, Default)]
pub struct GroupInfo {
    pub id: String,
    pub enabled: bool,
    pub trigger_kind: String,
    pub after_group: Option<String>,
    /// 도착 트리거가 지켜보는 폴더 — `trigger.folder` 가 있으면 그것, 없으면 머리 단계 범위(X2 계약: 고른 폴더가 범위를 **대신**한다).
    pub arrive_folders: Vec<String>,
    /// 도착 트리거의 노트 변화 종류(`trigger.event`, 없으면 new).
    pub arrive_event: String,
    pub steps: Vec<StepInfo>,
}

/// 지침 글의 지우기 낱말(S6 ② — "@휴지통" 행동을 쓰라고 안내). ponytail: 낱말 목록 — 오탐이 많으면 형태소로.
const DESTRUCTIVE: [&str; 4] = ["지워", "지우", "삭제", "delete"];

/// 규칙 ①②③(드라이런 ④ 는 `check` 가 DB 로). `others` = 이 노트북의 다른 그룹 전부(꺼진 것 포함 — 순환은 꺼져도, 왕복은 켜진 것만 본다).
pub fn rules(me: &GroupInfo, others: &[GroupInfo]) -> (Vec<Issue>, Vec<Issue>) {
    let (mut issues, mut warnings) = (vec![], vec![]);
    if me.steps.is_empty() {
        issues.push(issue(None, "empty_group", json!({})));
    }
    let has_classify = me.steps.iter().any(|s| s.kind == "tidy");
    for (i, s) in me.steps.iter().enumerate() {
        // 7차 Z5 — 원천 범위 옮기기·메타는 같은 그룹 분류 단계 호출에 실린다: 분류 없는 그룹이면 돌 길이 없다(단계 옮기기는 자유, 검사가 막는다).
        if s.rides_tidy && !has_classify {
            issues.push(issue(Some(&s.id), "riding_without_classify", json!({})));
        }
        if s.input_source == "prev" {
            if i == 0 {
                issues.push(issue(Some(&s.id), "prev_on_first_step", json!({})));
            } else if s.rides_tidy {
                warnings.push(issue(Some(&s.id), "prev_ignored_riding", json!({})));
            }
        }
        let low = s.text.to_lowercase();
        if let Some(w) = DESTRUCTIVE.iter().find(|w| low.contains(**w)) {
            issues.push(issue(Some(&s.id), "destructive_words", json!({ "word": w })));
        }
    }
    // ③ 트리거 사슬 순환 — "다른 그룹 끝나면" 화살표(앞 → 뒤). 저장 관문도 막지만 이관된 고리는 남아 있을 수 있다.
    let edges: Vec<(String, String)> = std::iter::once(me).chain(others).filter_map(|g| g.after_group.clone().map(|a| (a, g.id.clone()))).collect();
    let refs: Vec<(&str, &str)> = edges.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    if let Err(path) = super::def::lint_no_cycles(&refs) {
        if path.iter().any(|p| *p == me.id) {
            issues.push(issue(None, "trigger_cycle", json!({ "path": path })));
        }
    }
    // ③ 폴더 왕복 — 켜진 그룹 전부(+ 이 그룹)의 옮기는 방향에 서로 반대 간선. 이 그룹의 간선이 낀 것만(남의 왕복으로 이 그룹을 막지 않는다).
    let moves = |g: &GroupInfo| -> Vec<(String, String, String, String)> {
        g.steps.iter().flat_map(|s| s.scope_folders.iter().flat_map(move |f| s.move_to.iter().filter(move |t| *t != f).map(move |t| (g.id.clone(), s.id.clone(), f.clone(), t.clone())))).collect()
    };
    let mine = moves(me);
    let all: Vec<_> = mine.iter().cloned().chain(others.iter().filter(|g| g.enabled).flat_map(moves)).collect();
    for (_, sid, f, t) in &mine {
        if let Some((og, osid, ..)) = all.iter().find(|(_, _, f2, t2)| f2 == t && t2 == f) {
            issues.push(issue(Some(sid), "folder_ping_pong", json!({ "from": f, "to": t, "other_group_id": og, "other_step_id": osid })));
        }
    }
    // ⑥ 같은 일 두 번(2026-11-18 QA: 같은 요약 12개) — 한 카드 안 똑같은 단계는 막고(●), 다른 카드와 단계·트리거가 통째로 같으면 알린다(○).
    for (i, s) in me.steps.iter().enumerate() {
        if let Some(j) = me.steps[..i].iter().position(|p| !s.sig.is_empty() && p.sig == s.sig) {
            issues.push(issue(Some(&s.id), "dup_step", json!({ "count": j + 1 })));
        }
        // 옮기기인데 갈 곳이 모두 읽는 폴더 안 — 노트가 제자리에 있다(헛돈다).
        if !s.move_to.is_empty() && s.move_to.iter().all(|t| s.scope_folders.contains(t)) {
            warnings.push(issue(Some(&s.id), "move_in_place", json!({ "folder_id": s.move_to[0] })));
        }
    }
    fn shape(g: &GroupInfo) -> Vec<&str> {
        g.steps.iter().map(|s| s.sig.as_str()).collect()
    }
    if !me.steps.is_empty() {
        if let Some(o) = others.iter().find(|o| o.trigger_kind == me.trigger_kind && o.arrive_folders == me.arrive_folders && o.after_group == me.after_group && shape(o) == shape(me)) {
            warnings.push(issue(None, "dup_group", json!({ "other_group_id": o.id })));
        }
    }
    // ③ 자기 도착 — 도착 트리거인데 이 그룹의 결과가 지켜보는 폴더로 간다(경고: 엔진이 자동화가 만든·바꾼 노트로는 도착 트리거를 켜지 않는다).
    // X2: 태그·상태 변화 트리거면 지켜보는 폴더에서 그 칸을 채우는 메타 단계도 같은 경고(`event` 로 구분 — 자기 쓰기는 트리거를 켜지 않아 기대한 연쇄가 안 생긴다).
    if me.trigger_kind == "arrive" {
        let field = match me.arrive_event.as_str() {
            "tag" => Some("tags"),
            "status" => Some("status"),
            _ => None,
        };
        for s in &me.steps {
            if let Some(f) = s.out_folders.iter().find(|f| me.arrive_folders.contains(f)) {
                warnings.push(issue(Some(&s.id), "self_arrive", json!({ "folder_id": f, "event": me.arrive_event })));
            } else if let Some(f) = field.filter(|w| s.writes.iter().any(|x| x == w)).and_then(|_| s.scope_folders.iter().find(|f| me.arrive_folders.contains(f))) {
                warnings.push(issue(Some(&s.id), "self_arrive", json!({ "folder_id": f, "event": me.arrive_event })));
            }
        }
    }
    (issues, warnings)
}

fn group_info(conn: &Connection, ws: &str, g: &super::groups::Group) -> AppResult<GroupInfo> {
    use crate::automation::roles::{output_folders, resolve_folders, rides_tidy};
    let mut steps = vec![];
    for id in &g.steps {
        #[allow(clippy::type_complexity)]
        let (kind, instruction, condition, scope, result, input_source, config): (String, String, String, String, String, String, String) = conn
            .query_row(
                "SELECT kind, instruction, condition, scope_json, result_json, input_source, config_json FROM automations WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .map_err(dberr)?;
        let (scope, result) = (parse(&scope), parse(&result));
        let moves = crate::automation::registry::kind(&kind).is_some_and(|k| k.actions.contains(&"move_note"));
        let scope_folders = resolve_folders(conn, ws, Some(&scope))?;
        let move_to = if moves { resolve_folders(conn, ws, result.get("move_to"))? } else { vec![] };
        // 질문 답변 단계의 지침 글은 프리셋에 있다 — 위험 낱말 검사도 그 글을 본다.
        let preset = if kind == "answer" {
            crate::automation::answer::preset_prompt(crate::repo::settings::get_all(conn)?.get(crate::automation::answer::PRESETS_KEY), parse(&config)["preset_id"].as_str().unwrap_or_default()).unwrap_or_default()
        } else {
            String::new()
        };
        // 하는 일의 지문 — 알림(채널·글)과 만들어 보이는 문장 칸은 빼고 비교한다(같은 일인데 글만 다른 것도 같다).
        let sig = {
            let mut r = result.clone();
            let mut c = parse(&config);
            for (v, ks) in [(&mut r, &["notify", "notify_text"][..]), (&mut c, &["line", "verb_word"][..])] {
                if let Some(o) = v.as_object_mut() {
                    for k in ks {
                        o.remove(*k);
                    }
                }
            }
            json!([kind, input_source, scope, r, c, instruction.trim(), condition.trim()]).to_string()
        };
        steps.push(StepInfo {
            id: id.clone(),
            sig,
            rides_tidy: matches!(kind.as_str(), "move" | "meta") && rides_tidy(conn, ws, &scope)?,
            input_source,
            text: format!("{instruction}\n{condition}\n{preset}"),
            out_folders: output_folders(conn, ws, &result)?.into_iter().map(|f| f.id).collect(),
            scope_folders,
            move_to,
            writes: if kind == "meta" { parse(&config)["fields"].as_array().into_iter().flatten().filter_map(|f| f.as_str().map(str::to_string)).collect() } else { vec![] },
            kind,
        });
    }
    let arrive_folders = match g.trigger.get("folder").and_then(Value::as_str).filter(|_| g.trigger_kind == "arrive") {
        Some(f) => {
            // 지켜볼 폴더가 머리 단계의 실제 입력이다(범위를 대신한다) — 왕복·자기 도착 규칙도 그 폴더에서 출발한다.
            if let Some(head) = steps.first_mut() {
                head.scope_folders = vec![f.to_string()];
            }
            vec![f.to_string()]
        }
        None => steps.first().map(|s| s.scope_folders.clone()).unwrap_or_default(),
    };
    let arrive_event = g.trigger.get("event").and_then(Value::as_str).unwrap_or("new").to_string();
    let after_group = (g.trigger_kind == "after").then(|| g.trigger.get("after_group_id").and_then(Value::as_str).map(str::to_string)).flatten();
    Ok(GroupInfo { id: g.id.clone(), enabled: g.enabled, trigger_kind: g.trigger_kind.clone(), after_group, arrive_folders, arrive_event, steps })
}

/// [정리·검사] — 규칙 ①②③ + 단계마다 저장 관문 드라이런(④, `def::check` — 쓰기 없음) + 폴더 규칙(⑤, 7차 Z5). 통과하면 지금 정의를 통과 버전으로 저장한다.
/// 실패는 이전 통과 버전을 그대로 둔다(예약은 그것으로 계속). 7차: 기본 세트에서 온 단계도 같은 검사(예외 없음).
pub fn check(conn: &Connection, gid: &str, now: &str) -> AppResult<CheckReport> {
    check_with(conn, gid, now, true)
}

/// `save=false` = 미리 보기(화면의 자동 검사): 같은 규칙으로 판정만 하고 통과 버전은 건드리지 않는다 — 예약에 올리는 건 사용자가 ✓ 를 누를 때뿐(2026-11-12 오너 결정).
pub fn check_with(conn: &Connection, gid: &str, now: &str, save: bool) -> AppResult<CheckReport> {
    let ws = super::groups::group_ws(conn, gid)?;
    let all = super::groups::list(conn, &ws)?;
    let mut infos = vec![];
    for g in &all {
        infos.push(group_info(conn, &ws, g)?);
    }
    let me = infos.iter().find(|g| g.id == gid).cloned().ok_or_else(|| AppError::NotFound(format!("automation group not found: {gid}")))?;
    let others: Vec<GroupInfo> = infos.into_iter().filter(|g| g.id != gid).collect();
    let (mut issues, mut warnings) = rules(&me, &others);
    // 그룹 트리거 모양(X2) — 저장 관문과 같은 함수(7차: 기본 정돈·보고서도).
    {
        let g = all.iter().find(|g| g.id == gid).expect("me is in the list");
        if let Err(m) = super::groups::validate_trigger(conn, &ws, Some(gid), &g.trigger_kind, &g.trigger) {
            issues.push(issue(None, "gate", json!({ "error": "VALIDATION", "on": "trigger", "message": m.chars().take(300).collect::<String>() })));
        }
        check_nl_group(conn, &ws, g, &me, &mut issues, &mut warnings)?;
    }
    // ⑤ 폴더 규칙(7차 Z5) — 단계가 쓸 폴더가 이 노트북에 있어야 한다(실행 때 조용히 비는 대신 검사가 막는다). 판정 함수는 실행과 같다.
    for s in &me.steps {
        let (scope, result): (String, String) = conn.query_row("SELECT scope_json, result_json FROM automations WHERE id=?1", [&s.id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?;
        let (scope, result) = (parse(&scope), parse(&result));
        // 분류는 원천(받은편지함) 폴더의 노트만 — 원천이 아닌 폴더만 적은 줄은 "원천 없음" 대신 그 폴더 이름으로 말한다(2026-11-17 감사: Culture 를 적었는데 "원천 폴더가 없어요").
        let code = match s.kind.as_str() {
            "tidy" if crate::automation::run::source_folders_for(conn, &ws, &scope)?.is_empty() => Some("source_folder_missing"),
            "wiki" if crate::automation::run::wiki_folder_for(conn, &ws, result.get("into"))?.is_none() => Some("wiki_folder_missing"),
            "lint" if crate::automation::run::wiki_folder_for(conn, &ws, Some(&scope))?.is_none() => Some("wiki_folder_missing"),
            "report" if crate::automation::report::report_folder(conn, &ws, &result)?.is_none() => Some("record_folder_missing"),
            _ => None,
        };
        if let Some(code) = code {
            issues.push(issue(Some(&s.id), code, json!({})));
        }
        // 콕 집어 고른 읽을 폴더가 AI 제외(부모 상속 포함)면 조용히 노트 0개다(T1 뒤의 동작, §6.1) — 무엇을 풀어야 하는지 폴더 이름으로 말한다.
        for f in scope["folders"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            let mine = conn.query_row("SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2", params![f, ws], |_| Ok(())).optional().map_err(dberr)?.is_some();
            if mine && crate::repo::ai::gate::is_ai_excluded(conn, f)? {
                issues.push(issue(Some(&s.id), "scope_excluded", json!({ "folder_id": f })));
            }
        }
    }
    // ⑥ 지침 노트(레드팀 I3·J6) — 못 읽는 지침은 실행이 거절하고, 수집한 글·AI 가 쓴 글은 지침이 될 수 없다. 저장 관문을 안 지난 것(가져오기·방식·옛 단계 칸·뒤늦은 표식)도 여기서 걸린다.
    for id in def_guide_ids(&def_of(conn, gid, true, false)?) {
        match crate::automation::nl_actions::read_guide(conn, &ws, &id)? {
            None => issues.push(issue(None, "guide_missing", json!({ "note_id": id }))),
            Some((title, _)) if guide_untrusted(conn, &id)? => issues.push(issue(None, "guide_untrusted", json!({ "note_id": id, "name": title }))),
            Some(_) => {}
        }
    }
    // 가져오기가 못 맞춘 폴더(빈칸 표, `group_io`) — 사람이 폴더를 고를 때까지 통과 못 한다.
    if let Some(n) = all.iter().find(|g| g.id == gid).and_then(|g| g.trigger.get("missing_folder")).and_then(Value::as_str) {
        issues.push(issue(None, "missing_folder", json!({ "name": n })));
    }
    for s in &me.steps {
        let inp = save_input(conn, &ws, &s.id)?;
        for n in [&inp.scope, &inp.result].into_iter().flat_map(|v| v["missing_folders"].as_array().cloned().unwrap_or_default()) {
            issues.push(issue(Some(&s.id), "missing_folder", json!({ "name": n })));
        }
        if let Err(e) = super::def::check(conn, &inp) {
            issues.push(issue(Some(&s.id), "gate", json!({ "error": e.code(), "message": e.to_string().chars().take(300).collect::<String>() })));
        }
    }
    let mut infos = vec![];
    for s in &me.steps {
        let scope: String = conn.query_row("SELECT scope_json FROM automations WHERE id=?1", [&s.id], |r| r.get(0)).map_err(dberr)?;
        if crate::automation::cond::parse(&parse(&scope)).is_ok_and(|c| crate::automation::cond::uses_opened(&c)) {
            infos.push(issue(Some(&s.id), "opened_fallback", json!({ "since": opened_since(conn)? })));
        }
    }
    let ok = issues.is_empty();
    let passed_at = if ok && save {
        let before = get(conn, gid)?.map(|(d, ..)| d);
        let at = store(conn, gid, now)?;
        baseline_new_watch(conn, &ws, before.as_ref(), &live_def(conn, gid)?, now)?;
        Some(at)
    } else {
        get(conn, gid)?.map(|(_, _, at)| at)
    };
    Ok(CheckReport { ok, issues, warnings, infos, passed_at })
}

/// 지침으로 쓸 수 없는 노트(레드팀 J6) — 바깥에서 온 글이나 그걸 인용한 글(`taint`), 위키 폴더의 노트, 섹션이 전부 자동화가 쓴 노트. 지침은 AI 에게 내리는 지시라 AI·바깥 글이 되먹이면 안 된다.
pub fn guide_untrusted(conn: &Connection, note_id: &str) -> AppResult<bool> {
    let row: Option<(bool, String, bool)> = conn
        .query_row(
            "SELECT n.taint IS NOT NULL, n.folder_id,
                    EXISTS (SELECT 1 FROM sections s WHERE s.note_id=n.id) AND NOT EXISTS (SELECT 1 FROM sections s WHERE s.note_id=n.id AND COALESCE(s.ai_origin,'') NOT LIKE 'automation:%')
             FROM notes n WHERE n.id=?1",
            [note_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(dberr)?;
    let Some((tainted, folder, by_ai)) = row else { return Ok(false) };
    Ok(tainted || by_ai || crate::repo::ai::gate::folder_role(conn, &folder)? == Some(crate::repo::ai::gate::Role::Wiki))
}

/// 저장 관문 — **새로 다는** 지침만 본다. 이미 달려 있던 것(규칙·옛 단계 칸)은 다른 칸 저장을 막지 않고 [검사]가 짚는다.
pub(super) fn refuse_untrusted_guides(conn: &Connection, gid: Option<&str>, ids: &[String]) -> Result<(), AppError> {
    let had = match gid {
        Some(g) => def_guide_ids(&def_of(conn, g, true, false)?),
        None => vec![],
    };
    for id in ids.iter().filter(|i| !had.contains(i)) {
        if guide_untrusted(conn, id)? {
            return Err(AppError::Validation("automation_group_save: guide_untrusted: a collected or AI-written note cannot be a guide".into()));
        }
    }
    Ok(())
}

/// 열람 기록이 쌓이기 시작한 날(V126 이 적용된 날, YYYY-MM-DD) — 없으면 null(새 DB 의 첫 부팅 전 등).
fn opened_since(conn: &Connection) -> AppResult<Option<String>> {
    let at: Option<String> = conn.query_row("SELECT applied_at FROM schema_migrations WHERE version=126", [], |r| r.get(0)).optional().map_err(dberr)?;
    Ok(at.and_then(|a| crate::repo::automation::runs::parse_ts(&a)).map(|t| t.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()))
}

pub(crate) fn resolve_ui_lang(conn: &Connection, ws: &str) -> String {
    if let Ok(Some(Value::String(s))) = crate::repo::settings::notebook_setting_raw(conn, ws, "ui_lang") {
        return s;
    }
    if let Ok(Some(raw)) = conn.query_row("SELECT value FROM settings WHERE key='ui_lang'", [], |r| r.get::<_, String>(0)).optional() {
        if let Ok(Value::String(s)) = serde_json::from_str::<Value>(&raw) {
            return s;
        }
    }
    "ko".into()
}

/// §3 자연어 액션 시스템 검사 13종(`nl_*`) — `config.line` / `trigger.trigger_text` / `result.notify_text` 가 있을 때만 검사한다.
fn check_nl_group(conn: &Connection, ws: &str, g: &super::groups::Group, me: &GroupInfo, issues: &mut Vec<Issue>, warnings: &mut Vec<Issue>) -> AppResult<()> {
    use crate::automation::{nl_parser, roles};
    let has_trigger_nl = g.trigger.get("trigger_text").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
    let mut step_rows: Vec<(String, String, String, Value, Value, Value)> = vec![];
    for s in &me.steps {
        let (kind, instruction, scope_raw, result_raw, config_raw): (String, String, String, String, String) = conn
            .query_row(
                "SELECT kind, instruction, scope_json, result_json, config_json FROM automations WHERE id=?1",
                [&s.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(dberr)?;
        step_rows.push((s.id.clone(), kind, instruction, parse(&scope_raw), parse(&result_raw), parse(&config_raw)));
    }
    let has_step_nl = step_rows.iter().any(|(_, _, _, _, r, c)| {
        c.get("line").is_some()
            || r.get("notify_text").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
    });
    if !has_trigger_nl && !has_step_nl {
        return Ok(());
    }

    let locale = resolve_ui_lang(conn, ws);
    let mut folders: Vec<(String, String, Option<String>)> = {
        let mut stmt = conn
            .prepare("SELECT id, name, auto_role FROM folders WHERE workspace_id=?1")
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    // 원천 폴더의 보통 이름(받은편지함·Inbox …) — 저장 변환(`card_save::lexis`)과 같은 어휘.
    let taken: Vec<String> = folders.iter().map(|(_, n, _)| n.clone()).collect();
    folders.extend(crate::automation::card_save::inbox_aliases(conn, ws, &taken)?.into_iter().map(|(id, w)| (id, w, Some("source".to_string()))));
    let folder_names: Vec<String> = folders.iter().map(|(_, n, _)| n.clone()).collect();
    let note_titles: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT n.title FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.deleted_at IS NULL AND n.archived_at IS NULL")
            .map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };

    if let Some(tt) = g.trigger.get("trigger_text").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        if tt.contains('‹') || tt.contains('›') {
            issues.push(issue(None, "nl_hole", json!({ "holes": ["‹…›"] })));
        }
        let wr = nl_parser::parse_line("when", tt, &folder_names, &note_titles, &locale);
        if let Some(w) = wr.when {
            for unk in w.unknown {
                issues.push(issue(None, "nl_unknown", json!({ "word": unk })));
            }
        }
    }

    let folder_by_name = |name: &str| -> Option<&(String, String, Option<String>)> { folders.iter().find(|(_, n, _)| n == name) };
    let folder_role_by_id = |id: &str| -> Option<&str> { folders.iter().find(|(fid, _, _)| fid == id).and_then(|(_, _, r)| r.as_deref()) };

    let frequent_trigger = g.trigger_kind == "arrive"
        || (g.trigger_kind == "repeat"
            && !g.trigger.get("rrule").and_then(Value::as_str).unwrap_or("").contains("FREQ=MONTHLY")
            && !g.trigger.get("rrule").and_then(Value::as_str).unwrap_or("").contains("FREQ=YEARLY"));

    for (sid, kind, instruction, scope, result, config) in step_rows {
        if let Some(nt) = result.get("notify_text").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
            if nt.contains('‹') || nt.contains('›') {
                issues.push(issue(Some(&sid), "nl_hole", json!({ "holes": ["‹…›"] })));
            }
            let nr = nl_parser::parse_line("notify", nt, &folder_names, &note_titles, &locale);
            if let Some(n) = nr.notify {
                for unk in n.unknown {
                    issues.push(issue(Some(&sid), "nl_unknown", json!({ "word": unk })));
                }
            }
        }
        let Some(line) = config.get("line").and_then(Value::as_str) else { continue };
        let parsed = nl_parser::parse_line("step", line, &folder_names, &note_titles, &locale);
        let Some(sp) = parsed.step.clone() else { continue };

        let verb_id: String = sp
            .verb
            .as_ref()
            .map(|v| v.id.clone())
            .unwrap_or_else(|| match (kind.as_str(), config.get("wiki_mode").and_then(Value::as_str)) {
                ("wiki", Some("add")) => "wiki_add".into(),
                ("wiki", Some("rewrite")) => "wiki_rewrite".into(),
                ("wiki", _) => "wiki_update".into(),
                _ => kind.clone(),
            });
        let effective_kind = sp.verb.as_ref().map(|v| v.kind.as_str()).unwrap_or(kind.as_str());

        // 그물(W1 I4·I6 → W2) — 줄이 말하는 것(동사·읽을 폴더·둘 곳·범위 말·조건)과 이 행의 실행 칸이 다르면 ●. 실행은 줄이 아니라 칸을 읽으므로, 줄만 바뀐 카드
        // (다듬기·가져오기·옛 저장 길)가 어느 길로 들어와도 통과본이 못 된다. 판정은 변환(`compile`)과 같은 칸을 본다. 줄이 동사를 못 읽은 단계는 `nl_no_verb` 가 막는다.
        {
            let row = crate::automation::compile::RowCols { kind: kind.clone(), name: String::new(), instruction: instruction.clone(), condition: String::new(), scope: scope.clone(), result: result.clone(), config: config.clone(), input_source: "folder".into() };
            let fpairs: Vec<(String, String)> = folders.iter().map(|(id, n, _)| (id.clone(), n.clone())).collect();
            let resolve = |v: Option<&Value>| -> Vec<String> { roles::resolve_folders(conn, ws, v).unwrap_or_default() };
            let no_status = |_: &str| -> Option<String> { None };
            let vocab = crate::automation::compile::Vocab { folders: &fpairs, locale: &locale, resolve: &resolve, status_key: &no_status };
            let diff = crate::automation::compile::mismatches(&row, &parsed, &vocab);
            if !diff.is_empty() {
                issues.push(issue(Some(&sid), "nl_line_cols_mismatch", json!({ "diff": diff })));
            }
        }
        let mut read_ids = roles::resolve_folders(conn, ws, Some(&scope))?;
        if let Some(sub) = &sp.subject {
            if sub.kind == "folder" {
                if let Some((fid, _, _)) = sub.name.as_deref().and_then(&folder_by_name) {
                    if !read_ids.contains(fid) {
                        read_ids.push(fid.clone());
                    }
                }
            }
        }
        let mut dest_ids: Vec<String> = roles::output_folders(conn, ws, &result)?.into_iter().map(|f| f.id).collect();
        if let Some(dest) = &sp.dest {
            if dest.kind == "folder" {
                if let Some((fid, _, _)) = dest.name.as_deref().and_then(&folder_by_name) {
                    if !dest_ids.contains(fid) {
                        dest_ids.push(fid.clone());
                    }
                }
            }
        }

        let db_has_dest = match verb_id.as_str() {
            "move" => !roles::resolve_folders(conn, ws, result.get("move_to"))?.is_empty(),
            "summarize" | "report" => !roles::resolve_folders(conn, ws, result.get("into"))?.is_empty(),
            _ => false,
        };
        let has_missing_dest = result.get("missing_folders").is_some();
        let has_guide = !config.get("guide_note_id").and_then(Value::as_str).unwrap_or("").trim().is_empty() || sp.guide.is_some();
        let has_instr = !instruction.trim().is_empty() || sp.instruction.as_deref().is_some_and(|x| !x.trim().is_empty());
        let scope_all = config.get("scope_mode").and_then(Value::as_str) == Some("all") || sp.scope_mode.as_deref() == Some("all");
        let uses_ai = !matches!(verb_id.as_str(), "move" | "lint");
        let note_count = if frequent_trigger && scope_all && uses_ai && !read_ids.is_empty() {
            let folder_json = serde_json::to_string(&read_ids).unwrap_or_else(|_| "[]".into());
            conn.query_row(
                concat!(
                    "SELECT COUNT(*) FROM notes n JOIN folders f ON f.id=n.folder_id
                 WHERE f.workspace_id=?1 AND n.folder_id IN (SELECT value FROM json_each(?2))
                   AND f.ai_excluded=0 AND ",
                    crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"),
                    " AND n.deleted_at IS NULL AND n.archived_at IS NULL"
                ),
                params![ws, folder_json],
                |r| r.get(0),
            )
            .map_err(dberr)?
        } else {
            0
        };

        let ctx = NlStepCheckCtx {
            line,
            sp: &sp,
            verb_id: &verb_id,
            effective_kind,
            read_ids: &read_ids,
            dest_ids: &dest_ids,
            arrive_folders: &me.arrive_folders,
            trigger_kind: &g.trigger_kind,
            frequent_trigger,
            reads_wiki: read_ids.iter().any(|id| folder_role_by_id(id) == Some("wiki")),
            has_db_dest: db_has_dest,
            has_missing_dest,
            has_guide_or_instr: has_guide || has_instr,
            scope_all,
            note_count,
        };
        let (step_issues, step_warnings, _) = evaluate_nl_step_rules(&ctx);
        for (code, p) in step_issues {
            issues.push(issue(Some(&sid), code, p));
        }
        for (code, p) in step_warnings {
            warnings.push(issue(Some(&sid), code, p));
        }
    }
    Ok(())
}

struct NlStepCheckCtx<'a> {
    line: &'a str,
    sp: &'a crate::automation::nl_parser::StepParse,
    verb_id: &'a str,
    effective_kind: &'a str,
    read_ids: &'a [String],
    dest_ids: &'a [String],
    arrive_folders: &'a [String],
    trigger_kind: &'a str,
    frequent_trigger: bool,
    reads_wiki: bool,
    has_db_dest: bool,
    has_missing_dest: bool,
    has_guide_or_instr: bool,
    scope_all: bool,
    note_count: i64,
}

/// §3 자연어 단계 검사 13종(`nl_*`) 공통 판정 — DB 그룹(`check_nl_group`)과 미저장 카드(`inspect_nl_card`)가 함께 쓴다.
fn evaluate_nl_step_rules(ctx: &NlStepCheckCtx<'_>) -> (Vec<(&'static str, Value)>, Vec<(&'static str, Value)>, bool) {
    let sp = ctx.sp;
    let mut step_issues: Vec<(&'static str, Value)> = vec![];
    let mut step_warnings: Vec<(&'static str, Value)> = vec![];

    if !sp.holes.is_empty() || ctx.line.contains('‹') || ctx.line.contains('›') {
        step_issues.push(("nl_hole", json!({ "holes": sp.holes })));
    }
    if sp.guide_is_folder {
        step_issues.push(("nl_guide_is_folder", json!({ "name": sp.guide })));
    }
    if !sp.extra_verbs.is_empty() || sp.has_connective {
        step_issues.push((
            "nl_multi_verb",
            json!({ "word": sp.extra_verbs.first().map(|v| v.word.as_str()).unwrap_or("") }),
        ));
    }
    if sp.verb.is_none() {
        step_issues.push((
            "nl_no_verb",
            json!({ "word": sp.ambiguous_verb.as_deref().unwrap_or("") }),
        ));
    }
    for unk in &sp.unknown {
        step_issues.push(("nl_unknown", json!({ "word": unk })));
    }
    if let Some(vw) = sp.vague_words.first() {
        step_issues.push(("nl_vague_end", json!({ "word": vw })));
    }

    let bad_subject = match ctx.verb_id {
        "tidy" => sp.subject.as_ref().is_some_and(|s| s.kind == "note") || ctx.reads_wiki,
        "lint" => sp.subject.as_ref().is_some_and(|s| s.kind == "note"),
        "move" => ctx.reads_wiki,
        _ if ctx.effective_kind == "wiki" => ctx.reads_wiki,
        _ => false,
    };
    if bad_subject {
        step_issues.push(("nl_bad_subject", json!({ "verb": ctx.verb_id })));
    }

    if matches!(ctx.verb_id, "summarize" | "move" | "report")
        && !ctx.has_db_dest
        && sp.dest.is_none()
        && !ctx.has_missing_dest
    {
        step_issues.push(("nl_dest_required", json!({ "verb": ctx.verb_id })));
    }

    let dest_is_same_place = sp.dest.as_ref().is_some_and(|d| d.kind == "same_place");
    let same_folder_dest = ctx.read_ids.iter().any(|r| ctx.dest_ids.contains(r))
        || (dest_is_same_place && matches!(ctx.verb_id, "summarize" | "report" | "move" | "tidy"));
    let arrive_same_dest = ctx.trigger_kind == "arrive"
        && (ctx.arrive_folders.iter().any(|f| ctx.dest_ids.contains(f)) || (dest_is_same_place && !ctx.arrive_folders.is_empty()));
    let arrive_rewrite = ctx.trigger_kind == "arrive" && ctx.verb_id == "rewrite";
    let is_loop = same_folder_dest || arrive_same_dest || arrive_rewrite;
    if is_loop {
        step_issues.push(("nl_loop", json!({ "verb": ctx.verb_id })));
    }

    if matches!(ctx.verb_id, "summarize" | "rewrite" | "wiki_update" | "wiki_rewrite") && !ctx.has_guide_or_instr {
        step_warnings.push(("nl_no_guide", json!({ "verb": ctx.verb_id })));
    }
    if let Some(v) = sp.verb.as_ref().filter(|v| v.ambiguous_synonym) {
        step_warnings.push(("nl_ambiguous_synonym", json!({ "word": v.word, "canonical": v.canonical })));
    }
    if matches!(ctx.verb_id, "wiki_rewrite" | "rewrite") {
        step_warnings.push(("nl_rewrite_caution", json!({ "verb": ctx.verb_id })));
    }

    let uses_ai = !matches!(ctx.verb_id, "move" | "lint");
    if ctx.frequent_trigger && ctx.scope_all && uses_ai && ctx.note_count >= 50 {
        step_warnings.push(("nl_token_heavy", json!({ "count": ctx.note_count })));
    }

    (step_issues, step_warnings, is_loop)
}

/// §3 미저장 자연어 카드의 한 문제 — W4 AI 다듬기 프롬프트 `system.problems` 및 생략 게이트용.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct NlSystemProblem {
    /// "error" (●) | "warning" (○)
    pub level: String,
    pub code: String,
    /// "t" | "n" | "0".."k"
    pub line: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub params: Value,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct NlCardCheck {
    pub problems: Vec<NlSystemProblem>,
    pub has_errors: bool,
    pub loop_steps: Vec<usize>,
}

fn describe_nl_problem(code: &str, line: &str, params: &Value) -> String {
    let line_label = match line {
        "t" => "1번 줄(언제)".to_string(),
        "n" => "마지막 줄(알림)".to_string(),
        idx => format!("{}번 줄", idx.parse::<usize>().map(|n| n + 2).unwrap_or(2)),
    };
    match code {
        "nl_hole" => format!("빈칸: {line_label} — 빈칸을 채워야 해요"),
        "nl_unknown" => {
            let w = params.get("word").and_then(Value::as_str).unwrap_or("");
            format!("글: {line_label} — 「{w}」 자리를 못 잡았어요")
        }
        "nl_guide_is_folder" => format!("지침: {line_label} — 지침은 폴더가 아니라 노트만 지정할 수 있어요"),
        "nl_multi_verb" => {
            let w = params.get("word").and_then(Value::as_str).unwrap_or("");
            format!("한 줄에 일이 여럿: {line_label} — 동사가 둘 이상이거나 이어져 있어요({w})")
        }
        "nl_no_verb" => {
            let w = params.get("word").and_then(Value::as_str).unwrap_or("");
            if w.is_empty() {
                format!("동사: {line_label} — 무엇을 할지 못 알아봤어요")
            } else {
                format!("동사: {line_label} — 「{w}」는 뜻이 여럿이에요")
            }
        }
        "nl_vague_end" => {
            let w = params.get("word").and_then(Value::as_str).unwrap_or("");
            format!("끝: {line_label} — 「{w}」는 AI가 언제 끝났는지 정할 수 없어요")
        }
        "nl_bad_subject" => format!("대상이 안 맞음: {line_label} — 동사가 그 대상을 받지 않아요"),
        "nl_dest_required" => format!("둘 곳: {line_label} — 결과 위치가 없어요"),
        "nl_loop" => format!("되풀이: {line_label} — 읽은 폴더에 결과를 다시 둬요"),
        "nl_no_guide" => format!("지침 없음: {line_label} — 지침 노트가 없으면 매번 모양이 달라질 수 있어요"),
        "nl_ambiguous_synonym" => {
            let w = params.get("word").and_then(Value::as_str).unwrap_or("");
            format!("모호한 유사어: {line_label} — '{w}'는 안전한 쪽(업데이트)으로 읽었어요")
        }
        "nl_rewrite_caution" => format!("주의: {line_label} — 기존 요약·기록이 바뀔 수 있어요"),
        "nl_token_heavy" => {
            let n = params.get("count").and_then(Value::as_i64).unwrap_or(0);
            format!("토큰: {line_label} — 자주 도는데 노트 {n}개를 전부 읽어요")
        }
        "nl_mixed_when" => format!("섞인 말: {line_label} — '언제' 표현이 단계 줄에 섞여 있어요"),
        "nl_mixed_notify" => format!("섞인 말: {line_label} — '알림' 표현이 단계 줄에 섞여 있어요"),
        _ => format!("{code}: {line_label}"),
    }
}

/// §3 미저장 카드(언제·단계들·알림)를 W3 규칙과 같은 기준으로 검사해 `system.problems` 목록을 만든다.
pub fn inspect_nl_card(
    when: &str,
    steps: &[String],
    notify: &str,
    folders: &[(String, String, Option<String>)],
    note_titles: &[String],
    folder_note_counts: &HashMap<String, i64>,
    locale: &str,
) -> NlCardCheck {
    use crate::automation::nl_parser;
    let folder_names: Vec<String> = folders.iter().map(|(_, n, _)| n.clone()).collect();
    let folder_by_name = |name: &str| folders.iter().find(|(_, n, _)| n == name);
    let mut problems: Vec<NlSystemProblem> = vec![];
    let mut loop_steps: Vec<usize> = vec![];

    let mut push_p = |level: &str, code: &str, line: String, params: Value| {
        let message = describe_nl_problem(code, &line, &params);
        problems.push(NlSystemProblem {
            level: level.to_string(),
            code: code.to_string(),
            line,
            message,
            params,
        });
    };

    let mut trigger_kind = String::from("manual");
    let mut frequent_trigger = false;
    if !when.trim().is_empty() {
        if when.contains('‹') || when.contains('›') {
            push_p("error", "nl_hole", "t".into(), json!({ "holes": ["‹…›"] }));
        }
        let wr = nl_parser::parse_line("when", when, &folder_names, note_titles, locale);
        if let Some(w) = wr.when {
            if let Some(tk) = &w.trigger_kind {
                trigger_kind = tk.clone();
            }
            frequent_trigger = trigger_kind == "arrive"
                || (trigger_kind == "repeat" && w.freq.as_deref() != Some("monthly"));
            for unk in w.unknown {
                push_p("error", "nl_unknown", "t".into(), json!({ "word": unk }));
            }
        }
    }

    // `arrive` 트리거는 첫 단계의 대상 폴더를 지켜보는 폴더로 본다(group_info 와 동일).
    let mut arrive_folders: Vec<String> = vec![];
    if trigger_kind == "arrive" {
        if let Some(first) = steps.first() {
            let parsed = nl_parser::parse_line("step", first, &folder_names, note_titles, locale);
            if let Some(sp) = parsed.step {
                if let Some(sub) = sp.subject.filter(|s| s.kind == "folder") {
                    if let Some((fid, _, _)) = sub.name.as_deref().and_then(folder_by_name) {
                        arrive_folders.push(fid.clone());
                    }
                }
            }
        }
    }

    for (idx, line) in steps.iter().enumerate() {
        let line_key = idx.to_string();
        let parsed = nl_parser::parse_line("step", line, &folder_names, note_titles, locale);
        let Some(sp) = parsed.step.clone() else { continue };

        let verb_id = sp.verb.as_ref().map(|v| v.id.as_str()).unwrap_or("");
        let effective_kind = sp.verb.as_ref().map(|v| v.kind.as_str()).unwrap_or("");

        let mut read_ids: Vec<String> = vec![];
        let mut reads_wiki = false;
        if let Some(sub) = &sp.subject {
            if sub.kind == "folder" {
                if let Some((fid, _, role)) = sub.name.as_deref().and_then(folder_by_name) {
                    read_ids.push(fid.clone());
                    reads_wiki = role.as_deref() == Some("wiki");
                }
            }
        }
        let mut dest_ids: Vec<String> = vec![];
        if let Some(dest) = &sp.dest {
            if dest.kind == "folder" {
                if let Some((fid, _, _)) = dest.name.as_deref().and_then(folder_by_name) {
                    dest_ids.push(fid.clone());
                }
            }
        }

        let note_count: i64 = read_ids.iter().filter_map(|fid| folder_note_counts.get(fid)).sum();
        let ctx = NlStepCheckCtx {
            line,
            sp: &sp,
            verb_id,
            effective_kind,
            read_ids: &read_ids,
            dest_ids: &dest_ids,
            arrive_folders: &arrive_folders,
            trigger_kind: &trigger_kind,
            frequent_trigger,
            reads_wiki,
            has_db_dest: false,
            has_missing_dest: false,
            has_guide_or_instr: sp.guide.is_some() || sp.instruction.as_deref().is_some_and(|x| !x.trim().is_empty()),
            scope_all: sp.scope_mode.as_deref() == Some("all"),
            note_count,
        };
        let (step_issues, step_warnings, is_loop) = evaluate_nl_step_rules(&ctx);
        if is_loop {
            loop_steps.push(idx);
        }
        for (code, p) in step_issues {
            push_p("error", code, line_key.clone(), p);
        }
        for (code, p) in step_warnings {
            push_p("warning", code, line_key.clone(), p);
        }
        if let Some(mw) = sp.mixed_when {
            push_p("warning", "nl_mixed_when", line_key.clone(), json!({ "text": mw }));
        }
        if let Some(mn) = sp.mixed_notify {
            push_p("warning", "nl_mixed_notify", line_key, json!({ "text": mn }));
        }
    }

    if !notify.trim().is_empty() {
        if notify.contains('‹') || notify.contains('›') {
            push_p("error", "nl_hole", "n".into(), json!({ "holes": ["‹…›"] }));
        }
        let nr = nl_parser::parse_line("notify", notify, &folder_names, note_titles, locale);
        if let Some(n) = nr.notify {
            for unk in n.unknown {
                push_p("error", "nl_unknown", "n".into(), json!({ "word": unk }));
            }
        }
    }

    let has_errors = problems.iter().any(|p| p.level == "error");
    NlCardCheck { problems, has_errors, loop_steps }
}

/// §1.6 숫자만 바뀐 수정: 지금 글의 `shape_signature` 가 마지막 통과본(`sig`/`trigger_sig`/`notify_sig`)과 모두 일치하고
/// 숫자 범위·트리거 검증을 통과할 때만, `nl_parser::parse_line` 재파싱이나 AI 호출 없이 숫자 칸만 갱신하고 통과본을 바로 이어 쓴다.
/// 반환: `true` = 숫자만 갱신해 통과 상태 유지, `false` = 통과본 없음·서명 불일치·잘못된 숫자(일반 검사 필요).
pub fn update_numeric_only(conn: &Connection, gid: &str, now: &str) -> AppResult<bool> {
    use crate::automation::nl_parser;
    let Some((old_def, _, _)) = get(conn, gid)? else {
        return Ok(false);
    };
    // 지침 글·규칙이 바뀌었으면 숫자만 바뀐 것이 아니다 — 검사를 지나야 한다(레드팀 I3).
    let live = live_def(conn, gid)?;
    if live.get("guides") != old_def.get("guides") || live.get("rules") != old_def.get("rules") {
        return Ok(false);
    }
    let ws = super::groups::group_ws(conn, gid)?;
    let (cur_tk, cur_tj): (String, String) = conn
        .query_row("SELECT trigger_kind, trigger_json FROM automation_groups WHERE id=?1", [gid], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(dberr)?;
    if cur_tk.as_str() != old_def["trigger_kind"].as_str().unwrap_or_default() {
        return Ok(false);
    }
    let cur_trigger = parse(&cur_tj);

    let new_trigger = {
        let old_tt = old_def["trigger"].get("trigger_text").and_then(Value::as_str);
        let new_tt = cur_trigger.get("trigger_text").and_then(Value::as_str);
        if old_tt != new_tt {
            let (Some(o_tt), Some(n_tt)) = (old_tt, new_tt) else {
                return Ok(false);
            };
            if nl_parser::shape_signature("when", o_tt) != nl_parser::shape_signature("when", n_tt) {
                return Ok(false);
            }
            let mut patched = old_def["trigger"].clone();
            if nl_parser::patch_when_trigger_numbers(&mut patched, o_tt, n_tt).is_err() {
                return Ok(false);
            }
            if super::groups::validate_trigger(conn, &ws, Some(gid), &cur_tk, &patched).is_err() {
                return Ok(false);
            }
            Some(patched)
        } else {
            None
        }
    };

    let cur_steps: Vec<(String, String, String, String, Value, Value, Value, Option<String>, String)> = {
        let mut stmt = conn
            .prepare("SELECT id, kind, instruction, condition, scope_json, result_json, config_json, model, input_source FROM automations WHERE group_id=?1 ORDER BY step_no, id")
            .map_err(dberr)?;
        let rows = stmt
            .query_map([gid], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    parse(&r.get::<_, String>(4)?),
                    parse(&r.get::<_, String>(5)?),
                    parse(&r.get::<_, String>(6)?),
                    r.get(7)?,
                    r.get(8)?,
                ))
            })
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let Some(old_steps) = old_def["steps"].as_array() else {
        return Ok(false);
    };
    if cur_steps.len() != old_steps.len() {
        return Ok(false);
    }

    let mut step_patches: Vec<(String, String, Value, Value)> = vec![];
    for ((sid, kind, cur_instr, cur_cond, cur_scope, mut cur_res, mut cur_cfg, cur_model, cur_input_src), old_step) in
        cur_steps.into_iter().zip(old_steps.iter())
    {
        if Some(kind.as_str()) != old_step["kind"].as_str()
            || cur_cond != old_step["condition"].as_str().unwrap_or_default()
            || cur_scope != old_step["scope"]
            || cur_model.as_deref() != old_step["model"].as_str()
            || cur_input_src != old_step["input_source"].as_str().unwrap_or_default()
        {
            return Ok(false);
        }
        // 상태 칸(`notify`, `profile_id`)과 숫자 수정 대상(`line`, `notify_text`)을 뺀 나머지 구조가 바뀌었으면 거절한다.
        let mut cur_res_cmp = cur_res.clone();
        cur_res_cmp.as_object_mut().map(|o| {
            o.remove("notify");
            o.remove("notify_text");
        });
        let mut old_res_cmp = old_step["result"].clone();
        old_res_cmp.as_object_mut().map(|o| {
            o.remove("notify");
            o.remove("notify_text");
        });
        if cur_res_cmp != old_res_cmp {
            return Ok(false);
        }
        let mut cur_cfg_cmp = cur_cfg.clone();
        cur_cfg_cmp.as_object_mut().map(|o| {
            o.remove("profile_id");
            o.remove("line");
        });
        let mut old_cfg_cmp = old_step["config"].clone();
        old_cfg_cmp.as_object_mut().map(|o| {
            o.remove("profile_id");
            o.remove("line");
        });
        if cur_cfg_cmp != old_cfg_cmp {
            return Ok(false);
        }
        let mut next_instr = old_step["instruction"].as_str().unwrap_or_default().to_string();
        if cur_instr != next_instr {
            return Ok(false);
        }
        let mut dirty = false;

        let old_line = old_step["config"].get("line").and_then(Value::as_str);
        let new_line = cur_cfg.get("line").and_then(Value::as_str).map(str::to_string);
        if old_line != new_line.as_deref() {
            let (Some(o_line), Some(n_line)) = (old_line, new_line.as_deref()) else {
                return Ok(false);
            };
            if nl_parser::shape_signature("step", o_line) != nl_parser::shape_signature("step", n_line) {
                return Ok(false);
            }
            next_instr = nl_parser::patch_step_instruction_numbers(o_line, n_line, &next_instr);
            if let Some(obj) = cur_cfg.as_object_mut() {
                obj.insert("line".into(), json!(n_line));
            }
            dirty = true;
        }

        let old_nt = old_step["result"].get("notify_text").and_then(Value::as_str);
        let new_nt = cur_res.get("notify_text").and_then(Value::as_str).map(str::to_string);
        if old_nt != new_nt.as_deref() {
            let (Some(o_nt), Some(n_nt)) = (old_nt, new_nt.as_deref()) else {
                return Ok(false);
            };
            if nl_parser::shape_signature("notify", o_nt) != nl_parser::shape_signature("notify", n_nt) {
                return Ok(false);
            }
            if let Some(obj) = cur_res.as_object_mut() {
                obj.insert("notify_text".into(), json!(n_nt));
            }
            dirty = true;
        }

        if dirty {
            step_patches.push((sid, next_instr, cur_res, cur_cfg));
        }
    }

    if let Some(patched_tr) = new_trigger {
        conn.execute(
            "UPDATE automation_groups SET trigger_json=?2, updated_at=?3 WHERE id=?1",
            params![gid, patched_tr.to_string(), now],
        )
        .map_err(dberr)?;
    }
    for (sid, instr, res, cfg) in step_patches {
        conn.execute(
            "UPDATE automations SET instruction=?2, result_json=?3, config_json=?4, updated_at=?5 WHERE id=?1",
            params![sid, instr, res.to_string(), cfg.to_string(), now],
        )
        .map_err(dberr)?;
    }
    store(conn, gid, now)?;
    Ok(true)
}

/// 사본 하나의 도착 트리거가 지켜보는 폴더(정렬) — `trigger.folder` 가 있으면 그것, 없으면 머리 단계 범위. 도착이 아니면 None.
fn watch_of(conn: &Connection, ws: &str, def: &Value) -> AppResult<Option<Vec<String>>> {
    if def["trigger_kind"] != "arrive" {
        return Ok(None);
    }
    let mut v = match def["trigger"]["folder"].as_str() {
        Some(f) => crate::automation::roles::resolve_folders(conn, ws, Some(&json!({ "folders": [f] })))?,
        None => crate::automation::roles::resolve_folders(conn, ws, def["steps"][0].get("scope"))?,
    };
    v.sort();
    Ok(Some(v))
}

/// 검사 통과로 **실효** 지켜볼 폴더가 바뀌는 순간(X2 리뷰 ①) — 새 노트 도착(event new·count)이면 새로 지켜보게 된 폴더의 지금 노트를 머리 단계 원장 기준선으로(소급 0).
/// 통과 시점에 심는 이유: 예약은 통과 사본으로 돌므로 저장만 하고 검사 전이면 옛 폴더를 계속 본다 — 바뀌는 순간은 통과뿐이다(저장 때 심으면 그 사이 새로 온 노트를 빠뜨리지 않고, 통과 때 심으면 소급이 없다).
/// 노트 변화 종류(edit·tag·status·moved)는 훑기 표지가 폴더를 담아 처음 훑기로 다시 심는다(`roles::event_scan`). 범위 자체가 넓어진 것은 저장 관문이 이미 심는다(`baseline_newly_in_scope`).
fn baseline_new_watch(conn: &Connection, ws: &str, before: Option<&Value>, after: &Value, now: &str) -> AppResult<()> {
    let Some(new) = watch_of(conn, ws, after)? else { return Ok(()) };
    // 기준선은 옮기기·메타 머리에만(분류는 원천의 지금 노트도 정돈한다 — 예전 내장 정돈과 같다).
    let (Some(head), true) = (after["steps"][0]["id"].as_str(), matches!(after["steps"][0]["kind"].as_str(), Some("move" | "meta"))) else { return Ok(()) };
    if after["trigger"]["event"].as_str().is_some_and(|e| e != "new") {
        return Ok(());
    }
    // 이전 실효 폴더 — 이전 사본이 도착이면 그것, 아니면 머리 범위(새 역할 저장 때 범위는 기준선을 받았다).
    let old = match before.map(|b| watch_of(conn, ws, b)).transpose()?.flatten() {
        Some(o) => o,
        None => crate::automation::roles::resolve_folders(conn, ws, after["steps"][0].get("scope"))?,
    };
    let newly: Vec<&String> = new.iter().filter(|f| !old.contains(f)).collect();
    if !newly.is_empty() {
        crate::automation::roles::write_baseline(conn, ws, head, &json!({ "folders": newly }), now)?;
    }
    Ok(())
}

/// 켜기(꺼짐 → 켜짐) 전 폴더 왕복만 다시 본다(X2 리뷰 ⑨) — 꺼진 그룹끼리 따로 검사를 통과한 뒤 둘 다 켜면 검사를 비껴간다.
/// 왕복이면 VALIDATION `folder_ping_pong:` — 화면은 그 토큰으로 문구를 고른다. 켜는 길(사용자 행 켜기·그룹 저장)이 부른다.
pub fn refuse_ping_pong_on_enable(conn: &Connection, gid: &str) -> AppResult<()> {
    let ws = super::groups::group_ws(conn, gid)?;
    let mut infos = vec![];
    for g in super::groups::list(conn, &ws)? {
        infos.push(group_info(conn, &ws, &g)?);
    }
    let Some(mut me) = infos.iter().find(|g| g.id == gid).cloned() else { return Ok(()) };
    me.enabled = true;
    let others: Vec<GroupInfo> = infos.into_iter().filter(|g| g.id != gid).collect();
    if let Some(i) = rules(&me, &others).0.into_iter().find(|i| i.code == "folder_ping_pong") {
        return Err(AppError::Validation(format!("folder_ping_pong: turning this on would move notes back and forth with another action ({})", i.params)));
    }
    Ok(())
}

/// 저장된 단계 행 그대로의 저장 입력(드라이런용).
fn save_input(conn: &Connection, ws: &str, id: &str) -> AppResult<super::def::SaveInput> {
    conn.query_row(
        "SELECT kind, name, instruction, condition, trigger_kind, trigger_json, scope_json, result_json, config_json, grade_overrides_json, rank, model FROM automations WHERE id=?1",
        [id],
        |r| {
            Ok(super::def::SaveInput {
                workspace_id: ws.to_string(),
                id: Some(id.to_string()),
                kind: r.get(0)?,
                name: r.get(1)?,
                instruction: r.get(2)?,
                condition: r.get(3)?,
                trigger_kind: r.get(4)?,
                trigger: parse(&r.get::<_, String>(5)?),
                scope: parse(&r.get::<_, String>(6)?),
                result: parse(&r.get::<_, String>(7)?),
                config: parse(&r.get::<_, String>(8)?),
                grade_overrides: parse(&r.get::<_, String>(9)?),
                rank: r.get(10)?,
                model: r.get(11)?,
            })
        },
    )
    .map_err(dberr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::roles;
    use crate::repo::automation::{brain, def, groups};

    fn step(id: &str, scope: &[&str], to: &[&str]) -> StepInfo {
        StepInfo { id: id.into(), input_source: "folder".into(), scope_folders: scope.iter().map(|s| s.to_string()).collect(), move_to: to.iter().map(|s| s.to_string()).collect(), ..Default::default() }
    }
    fn group(id: &str, steps: Vec<StepInfo>) -> GroupInfo {
        GroupInfo { id: id.into(), enabled: true, trigger_kind: "manual".into(), steps, ..Default::default() }
    }
    fn codes(v: &[Issue]) -> Vec<&str> {
        v.iter().map(|i| i.code.as_str()).collect()
    }

    /// ⑥ 같은 일 두 번(2026-11-18) — 한 카드 안 똑같은 단계 = 막음(앞 단계 번호), 갈 곳이 모두 읽는 폴더면 헛돎(알림), 다른 카드와 통째로 같으면 알림. 지문이 비면 안 본다.
    #[test]
    fn duplicate_steps_block_in_place_moves_and_twin_cards_warn() {
        let sig = |id: &str, s: &str| StepInfo { sig: s.into(), ..step(id, &["src"], &[]) };
        let me = group("A", vec![sig("a1", "x"), sig("a2", "y"), sig("a3", "x"), sig("a4", "x")]);
        let (issues, _) = rules(&me, &[]);
        assert_eq!(codes(&issues), ["dup_step", "dup_step"]);
        assert_eq!((issues[0].step_id.as_deref(), &issues[0].params["count"]), (Some("a3"), &json!(1)), "처음 나온 단계 번호");
        assert!(rules(&group("A", vec![sig("a1", ""), sig("a2", "")]), &[]).0.is_empty(), "지문 없음 = 비교 안 함");
        let (_, w) = rules(&group("A", vec![step("m1", &["src", "rec"], &["rec"])]), &[]);
        assert_eq!(codes(&w), ["move_in_place"]);
        assert!(rules(&group("A", vec![step("m1", &["src"], &["rec"])]), &[]).1.is_empty());
        let twin = group("B", vec![sig("b1", "x"), sig("b2", "y")]);
        let mine = group("A", vec![sig("a1", "x"), sig("a2", "y")]);
        let (_, w) = rules(&mine, &[twin.clone()]);
        assert_eq!((codes(&w), &w[0].params["other_group_id"]), (vec!["dup_group"], &json!("B")));
        let other_trigger = GroupInfo { trigger_kind: "repeat".into(), ..twin };
        assert!(rules(&mine, &[other_trigger]).1.is_empty(), "트리거가 다르면 다른 일");
    }

    /// S6 ③ 폴더 왕복 — 켜진 그룹(자기 포함)에 반대 간선이면 실패, 꺼진 그룹의 반대 간선은 안 본다, 이 그룹이 안 낀 왕복으로는 막지 않는다.
    #[test]
    fn ping_pong_fails_against_enabled_groups_and_the_same_group_only() {
        let me = group("A", vec![step("a1", &["src"], &["rec"])]);
        let back = group("B", vec![step("b1", &["rec"], &["src"])]);
        let (issues, _) = rules(&me, &[back.clone()]);
        assert_eq!(codes(&issues), ["folder_ping_pong"]);
        assert_eq!(issues[0].step_id.as_deref(), Some("a1"));
        assert_eq!(issues[0].params["other_group_id"], "B");
        let off = GroupInfo { enabled: false, ..back.clone() };
        assert!(rules(&me, &[off]).0.is_empty(), "꺼진 그룹은 왕복에 안 센다");
        let both = group("A", vec![step("a1", &["src"], &["rec"]), step("a2", &["rec"], &["src"])]);
        assert_eq!(codes(&rules(&both, &[]).0), ["folder_ping_pong", "folder_ping_pong"], "한 그룹 안 왕복");
        let x = group("X", vec![step("x1", &["m"], &["n"])]);
        let y = group("Y", vec![step("y1", &["n"], &["m"])]);
        assert!(rules(&me, &[x, y]).0.is_empty(), "남의 왕복으로 이 그룹을 막지 않는다");
    }

    /// S6 ③ 트리거 사슬 순환(이 그룹이 낀 것만) · ① 첫 단계 prev · 빈 그룹 · ② 지우기 낱말 · 경고: 실린 단계 prev · 자기 도착.
    #[test]
    fn cycle_structure_risk_and_warning_rules() {
        let a = GroupInfo { after_group: Some("B".into()), ..group("A", vec![step("a1", &[], &[])]) };
        let b = GroupInfo { after_group: Some("A".into()), ..group("B", vec![step("b1", &[], &[])]) };
        let (issues, _) = rules(&a, &[b]);
        assert_eq!(codes(&issues), ["trigger_cycle"]);
        assert!(codes(&rules(&group("E", vec![]), &[]).0).contains(&"empty_group"));
        let mut first = step("p", &[], &[]);
        first.input_source = "prev".into();
        let mut riding = step("r", &[], &[]);
        riding.input_source = "prev".into();
        riding.rides_tidy = true;
        let mut risky = step("d", &[], &[]);
        risky.text = "오래된 건 다 지워줘".into();
        let (issues, warnings) = rules(&group("G", vec![first, riding, risky]), &[]);
        assert_eq!(codes(&issues), ["prev_on_first_step", "riding_without_classify", "destructive_words"], "분류 없는 그룹의 실린 역할(7차)");
        assert_eq!(issues[2].params["word"], "지워");
        assert_eq!(codes(&warnings), ["prev_ignored_riding"]);
        let mut out = step("o", &["rec"], &[]);
        out.out_folders = vec!["rec".into()];
        let arrive = GroupInfo { trigger_kind: "arrive".into(), arrive_folders: vec!["rec".into()], ..group("R", vec![out]) };
        let (issues, warnings) = rules(&arrive, &[]);
        assert!(issues.is_empty() && codes(&warnings) == ["self_arrive"], "자기 도착은 경고만");
        // X2 — 태그 변화 트리거인데 이 그룹의 메타 단계가 지켜보는 폴더에서 태그를 채운다(자기 쓰기는 트리거를 켜지 않는다) → 같은 경고, event 로 구분.
        let mut tagger = step("t", &["rec"], &[]);
        tagger.writes = vec!["tags".into()];
        let tag_event = GroupInfo { trigger_kind: "arrive".into(), arrive_folders: vec!["rec".into()], arrive_event: "tag".into(), ..group("T", vec![tagger.clone()]) };
        let (issues, warnings) = rules(&tag_event, &[]);
        assert!(issues.is_empty() && codes(&warnings) == ["self_arrive"]);
        assert_eq!(warnings[0].params, json!({ "folder_id": "rec", "event": "tag" }));
        let status_event = GroupInfo { arrive_event: "status".into(), ..tag_event };
        assert!(rules(&status_event, &[]).1.is_empty(), "태그를 쓰는 단계는 상태 변화 트리거와 무관");
    }

    /// X2 — [검사]가 그룹 트리거 모양도 본다(저장 관문과 같은 함수): 틀린 모양 = gate(단계 없음) · `folder` 는 범위를 대신해 자기 도착 경고의 기준이 된다.
    #[test]
    fn check_validates_the_group_trigger_and_uses_the_chosen_watch_folder() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let id = def::save(&conn, &meta_input(&ws, "태그", "material"), "2026-11-12T00:00:00Z").unwrap();
        let gid = group_of(&conn, &id);
        conn.execute("UPDATE automation_groups SET trigger_kind='arrive', trigger_json=?2 WHERE id=?1", rusqlite::params![gid, json!({ "event": "deleted" }).to_string()]).unwrap();
        let rep = check(&conn, &gid, "2026-11-12T01:00:00Z").unwrap();
        assert!(!rep.ok && rep.issues.iter().any(|i| i.code == "gate" && i.step_id.is_none()), "{rep:?}");
        let record = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        conn.execute("UPDATE automation_groups SET trigger_json=?2 WHERE id=?1", rusqlite::params![gid, json!({ "event": "new", "folder": record, "count": 5 }).to_string()]).unwrap();
        assert!(check(&conn, &gid, "2026-11-12T02:00:00Z").unwrap().ok);
        let infos = group_info(&conn, &ws, &groups::list(&conn, &ws).unwrap().into_iter().find(|g| g.id == gid).unwrap()).unwrap();
        assert_eq!(infos.arrive_folders, [record], "지켜볼 폴더가 범위를 대신한다");
    }

    fn meta_input(ws: &str, name: &str, role: &str) -> def::SaveInput {
        def::SaveInput {
            workspace_id: ws.into(),
            kind: "meta".into(),
            name: name.into(),
            instruction: "태그를 붙여".into(),
            trigger_kind: "manual".into(),
            trigger: json!({}),
            scope: json!({ "roles": [role] }),
            result: json!({}),
            config: json!({ "fields": ["tags"] }),
            grade_overrides: json!({}),
            ..Default::default()
        }
    }
    fn group_of(conn: &Connection, id: &str) -> String {
        conn.query_row("SELECT group_id FROM automations WHERE id=?1", [id], |r| r.get(0)).unwrap()
    }
    fn detail(conn: &Connection, gid: &str) -> groups::GroupDetail {
        groups::detail(conn, gid).unwrap()
    }

    /// S5 — 내장 그룹은 만들 때 통과 · 새 사용자 그룹은 통과 버전이 없어 예약 안 됨(effective·load_effective 에서 빠짐) → 검사 통과 → 들어옴.
    /// 고친 뒤(검사 전) = passed false, 예약·실행은 이전 통과 버전(옛 지침) · 실패한 검사는 이전 통과 버전을 덮지 않는다 · 다시 통과하면 새 정의.
    #[test]
    fn scheduling_uses_the_passed_version_and_never_an_unchecked_new_group() {
        let (conn, ws) = crate::automation::report::tests::setup();
        for key in ["tidy", "report"] {
            let gid = groups::kind_group(&conn, &ws, key).unwrap().unwrap();
            assert!(detail(&conn, &gid).passed, "내장 그룹 {key} 는 만들 때 통과");
        }
        let id = def::save(&conn, &meta_input(&ws, "태그", "material"), "2026-11-12T00:00:00Z").unwrap();
        roles::set_enabled(&conn, &id, true).unwrap();
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('brain_enabled', 'true')", []).unwrap(); // [지금 실행]은 기기 일시정지면 brain_paused
        let gid = group_of(&conn, &id);
        let d = detail(&conn, &gid);
        assert!(!d.passed && d.passed_at.is_none());
        assert!(!effective(&conn, &ws).unwrap().iter().any(|g| g.id == gid), "통과 버전 없음 → 예약 안 함");
        assert!(!roles::load_effective(&conn, &ws, true).unwrap().iter().any(|r| r.id == id));
        assert!(runnable_head(&conn, &gid).unwrap_err().to_string().contains("group_not_checked"));
        let rep = check(&conn, &gid, "2026-11-12T01:00:00Z").unwrap();
        assert!(rep.ok, "{rep:?}");
        assert_eq!(rep.passed_at.as_deref(), Some("2026-11-12T01:00:00Z"));
        assert!(detail(&conn, &gid).passed);
        assert!(effective(&conn, &ws).unwrap().iter().any(|g| g.id == gid));
        assert_eq!(runnable_head(&conn, &gid).unwrap(), (ws.clone(), id.clone()));
        // 검사 없이 고침 — 예약은 통과 버전(옛 지침)으로.
        conn.execute("UPDATE automations SET instruction='새 지침' WHERE id=?1", [&id]).unwrap();
        assert!(!detail(&conn, &gid).passed, "검사 필요");
        let instr = |c: &Connection| roles::load_effective(c, &ws, true).unwrap().into_iter().find(|r| r.id == id).unwrap().instruction;
        assert_eq!(instr(&conn), "태그를 붙여", "예약은 통과 버전");
        assert!(runnable_head(&conn, &gid).unwrap_err().to_string().contains("group_not_checked"), "고친 뒤엔 [지금 실행] 막힘");
        // 알림·AI 프로필만 바꾸면 다시 검사할 필요 없다.
        conn.execute("UPDATE automations SET instruction='태그를 붙여' WHERE id=?1", [&id]).unwrap();
        def::set_notify(&conn, &id, "chat").unwrap();
        assert!(detail(&conn, &gid).passed, "알림은 상태");
        // 실패한 검사 — 이전 통과 버전 그대로.
        conn.execute("UPDATE automations SET instruction='다 삭제해' WHERE id=?1", [&id]).unwrap();
        let bad = check(&conn, &gid, "2026-11-12T02:00:00Z").unwrap();
        assert!(!bad.ok && codes(&bad.issues) == ["destructive_words"]);
        assert_eq!(bad.passed_at.as_deref(), Some("2026-11-12T01:00:00Z"));
        assert_eq!(instr(&conn), "태그를 붙여");
        conn.execute("UPDATE automations SET instruction='새 지침' WHERE id=?1", [&id]).unwrap();
        assert!(check(&conn, &gid, "2026-11-12T03:00:00Z").unwrap().ok);
        assert_eq!(instr(&conn), "새 지침", "다시 통과 → 새 정의");
    }

    /// 통과한 그룹에 새 단계를 넣고 검사 전이면 그 단계는 돌지 않는다(사본의 단계 순서 · 사본에 없는 행은 빠짐). 저장 관문에 걸리는 단계 = gate.
    #[test]
    fn a_step_added_after_the_check_does_not_run_and_gate_failures_are_issues() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let a = def::save(&conn, &meta_input(&ws, "첫째", "material"), "2026-11-12T00:00:00Z").unwrap();
        roles::set_enabled(&conn, &a, true).unwrap();
        let gid = group_of(&conn, &a);
        assert!(check(&conn, &gid, "2026-11-12T01:00:00Z").unwrap().ok);
        let b = def::save_in(&conn, &meta_input(&ws, "둘째", "material"), &def::Placement { group_id: Some(gid.clone()), ..Default::default() }, "2026-11-12T00:00:00Z").unwrap();
        assert_eq!(detail(&conn, &gid).group.steps, [a.clone(), b.clone()]);
        let eff = effective(&conn, &ws).unwrap().into_iter().find(|g| g.id == gid).unwrap();
        assert_eq!(eff.steps, [a.clone()], "사본의 단계만");
        assert!(!roles::load_effective(&conn, &ws, false).unwrap().iter().any(|r| r.id == b));
        conn.execute("UPDATE automations SET config_json='{\"fields\":[]}' WHERE id=?1", [&b]).unwrap();
        let rep = check(&conn, &gid, "2026-11-12T02:00:00Z").unwrap();
        assert_eq!(codes(&rep.issues), ["gate"]);
        assert_eq!(rep.issues[0].step_id.as_deref(), Some(b.as_str()));
    }

    /// 미리 보기 검사(화면 자동 검사, save=false)는 통과해도 통과 버전을 만들지도 바꾸지도 않는다 — 예약은 ✓ 를 누를 때만(2026-11-12).
    #[test]
    fn dry_check_never_stores_a_passed_version() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let a = def::save(&conn, &meta_input(&ws, "첫째", "material"), "2026-11-12T00:00:00Z").unwrap();
        let gid = group_of(&conn, &a);
        let rep = check_with(&conn, &gid, "2026-11-12T01:00:00Z", false).unwrap();
        assert!(rep.ok && rep.passed_at.is_none(), "{rep:?}");
        assert!(get(&conn, &gid).unwrap().is_none(), "새 그룹은 여전히 통과 기록 없음");
        assert!(check(&conn, &gid, "2026-11-12T02:00:00Z").unwrap().ok);
        conn.execute("UPDATE automations SET instruction='바뀐 지침' WHERE id=?1", [&a]).unwrap();
        let rep = check_with(&conn, &gid, "2026-11-12T03:00:00Z", false).unwrap();
        assert!(rep.ok);
        assert_eq!(rep.passed_at.as_deref(), Some("2026-11-12T02:00:00Z"), "이전 통과 시각 그대로");
        assert!(!status(&conn, &gid).unwrap().0, "고친 정의는 아직 통과 버전이 아니다");
    }

    /// 루프 규칙이 DB 에서도 닿는다 — 저장 관문이 못 만드는 반대 옮기기(SQL 로 심음) · 이관이 남긴 그룹 after 고리.
    #[test]
    fn check_finds_ping_pong_and_trigger_cycles_in_the_notebook() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let record = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let mv = |name: &str| {
            let inp = def::SaveInput {
                workspace_id: ws.clone(),
                kind: "move".into(),
                name: name.into(),
                trigger_kind: "arrive".into(),
                trigger: json!({}),
                scope: json!({ "roles": ["source"] }),
                result: json!({ "where": "note_itself", "move_to": { "folders": [record] } }),
                config: json!({}),
                grade_overrides: json!({}),
                ..Default::default()
            };
            def::save(&conn, &inp, "2026-11-12T00:00:00Z").unwrap()
        };
        let there = mv("기록으로");
        let back = def::save(&conn, &meta_input(&ws, "되돌림", "material"), "2026-11-12T00:00:00Z").unwrap();
        roles::set_enabled(&conn, &back, true).unwrap();
        let src = brain::folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        conn.execute(
            "UPDATE automations SET kind='move', scope_json=?2, result_json=?3 WHERE id=?1",
            rusqlite::params![back, json!({ "folders": [record] }).to_string(), json!({ "move_to": { "folders": [src] } }).to_string()],
        )
        .unwrap();
        let rep = check(&conn, &group_of(&conn, &there), "2026-11-12T01:00:00Z").unwrap();
        assert!(codes(&rep.issues).contains(&"folder_ping_pong"), "{rep:?}");
        // 그룹 after 고리(저장 관문이 막지만 이관이 남길 수 있다).
        let (g1, g2) = (groups::kind_group(&conn, &ws, "report").unwrap().unwrap(), group_of(&conn, &back));
        conn.execute("UPDATE automation_groups SET trigger_kind='after', trigger_json=?2 WHERE id=?1", rusqlite::params![g2, json!({ "after_group_id": g1 }).to_string()]).unwrap();
        conn.execute("UPDATE automation_groups SET trigger_kind='after', trigger_json=?2 WHERE id=?1", rusqlite::params![g1, json!({ "after_group_id": g2 }).to_string()]).unwrap();
        assert!(codes(&check(&conn, &g2, "2026-11-12T01:00:00Z").unwrap().issues).contains(&"trigger_cycle"));
    }

    /// V123 이관 — V122 까지 돈 DB 의 그룹 전부가 지금 정의로 통과 버전을 받는다(오늘 도는 것을 멈추지 않는다, E4).
    #[test]
    fn v123_gives_every_existing_group_a_passed_version() {
        use crate::db::migrations::{apply, migrations};
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let upto: Vec<(i64, &str)> = migrations().into_iter().filter(|(v, _)| *v <= 122).collect();
        apply(&mut conn, &upto).unwrap();
        let ws = crate::repo::workspaces::create(&mut conn, "옛 노트북").unwrap().id;
        brain::enable(&mut conn, &ws).unwrap();
        let id = def::save(&conn, &meta_input(&ws, "옛 역할", "material"), "2026-11-12T00:00:00Z").unwrap();
        roles::set_enabled(&conn, &id, true).unwrap();
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM automation_groups WHERE workspace_id=?1", [&ws], |r| r.get(0)).unwrap();
        assert!(n >= 3, "정돈·보고서·사용자 그룹");
        crate::db::migrations::run(&mut conn).unwrap();
        let passed: i64 = conn.query_row("SELECT COUNT(*) FROM automation_group_passed", [], |r| r.get(0)).unwrap();
        assert_eq!(passed, n);
        assert!(groups::list_detailed(&conn, &ws).unwrap().iter().all(|g| g.passed && g.passed_at.is_some()));
        assert!(roles::load_effective(&conn, &ws, true).unwrap().iter().any(|r| r.id == id), "이관된 역할은 계속 돈다");
    }

    fn make_nl_group(
        conn: &Connection,
        ws: &str,
        trigger_kind: &str,
        trigger: Value,
        kind: &str,
        instruction: &str,
        scope: Value,
        result: Value,
        config: Value,
    ) -> (String, String) {
        let gid = groups::save_group(
            conn,
            &groups::GroupInput {
                workspace_id: ws.into(),
                name: "자연어 액션".into(),
                trigger_kind: trigger_kind.into(),
                trigger,
                enabled: false,
                rules: None,
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        let sid = def::save(
            conn,
            &def::SaveInput {
                workspace_id: ws.into(),
                kind: kind.into(),
                name: "단계".into(),
                trigger_kind: "manual".into(),
                trigger: json!({}),
                scope,
                instruction: instruction.into(),
                result,
                config,
                grade_overrides: json!({}),
                ..Default::default()
            },
            "2026-11-13T00:00:00Z",
        )
        .unwrap();
        groups::place(conn, &sid, &gid, Some(0)).unwrap();
        (gid, sid)
    }

    /// W3 (§3 시스템 검사 13종) — 모든 ● (9종) · ○ (4종) 규칙마다 음성과 양성 검사를 검증한다.
    #[test]
    fn nl_system_check_covers_all_13_rules_with_negative_and_positive_cases() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let mat = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let rec = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let wiki = brain::folder_with_role(&conn, &ws, "wiki").unwrap().unwrap();
        let rule_folder = "rule_folder_id".to_string();
        conn.execute(
            "INSERT INTO folders(id, workspace_id, name, auto_role, created_at) VALUES (?1, ?2, '규칙', NULL, 't')",
            rusqlite::params![&rule_folder, &ws],
        )
        .unwrap();
        conn.execute("UPDATE folders SET name='회의' WHERE id=?1", [&mat]).unwrap();
        conn.execute("UPDATE folders SET name='기록' WHERE id=?1", [&rec]).unwrap();
        conn.execute("UPDATE folders SET name='위키' WHERE id=?1", [&wiki]).unwrap();

        let guide_id = crate::repo::notes::create(&mut conn, &rule_folder, Some("요약규칙".into()), None).unwrap().note.id;
        let _meeting_note = crate::repo::notes::create(&mut conn, &mat, Some("주간회의노트".into()), None).unwrap().note.id;
        let repeat_tr = json!({ "rrule": "FREQ=DAILY", "start": "2026-11-13", "time": "09:00", "trigger_text": "매일 09:00" });

        // 0. 양성 기준선(move + 지침/위치 완비) → 문제 0, 경고 0
        let (gid_ok, _) = make_nl_group(
            &conn,
            &ws,
            "repeat",
            repeat_tr.clone(),
            "move",
            "결정사항만",
            json!({ "folders": [mat] }),
            json!({ "where": "note_itself", "move_to": { "folders": [rec] } }),
            json!({ "line": "「회의」 폴더의 노트를 「기록」 폴더로 옮긴다", "verb_word": "옮긴다" }),
        );
        let rep_ok = check(&conn, &gid_ok, "2026-11-13T01:00:00Z").unwrap();
        assert!(rep_ok.ok && rep_ok.issues.is_empty() && rep_ok.warnings.is_empty(), "{rep_ok:?}");

        // 1. nl_no_verb ● (동사 없음)
        let (g, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "meta", "",
            json!({ "folders": [mat] }), json!({ "where": "note_itself" }),
            json!({ "fields": ["tags"], "line": "「회의」 폴더의 노트를 정리해줘" }),
        );
        assert!(codes(&check(&conn, &g, "t").unwrap().issues).contains(&"nl_no_verb"));

        // 2. nl_multi_verb ● (한 줄에 일이 여럿)
        let (g, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "meta", "",
            json!({ "folders": [mat] }), json!({ "where": "note_itself" }),
            json!({ "fields": ["tags"], "line": "「회의」 폴더의 노트를 요약해서 「기록」에 두고 태그를 단다" }),
        );
        assert!(codes(&check(&conn, &g, "t").unwrap().issues).contains(&"nl_multi_verb"));

        // 3. nl_hole ● (빈칸 ‹…›)
        let (g, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "move", "",
            json!({ "folders": [mat] }), json!({ "where": "note_itself", "move_to": { "folders": [rec] } }),
            json!({ "line": "「회의」 폴더의 노트를 ‹폴더›로 옮긴다" }),
        );
        assert!(codes(&check(&conn, &g, "t").unwrap().issues).contains(&"nl_hole"));

        // 4. nl_unknown ● (못 알아본 말)
        let (g, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "move", "",
            json!({ "folders": [mat] }), json!({ "where": "note_itself", "move_to": { "folders": [rec] } }),
            json!({ "line": "없는폴더 폴더의 노트를 「기록」 폴더로 옮긴다" }),
        );
        assert!(codes(&check(&conn, &g, "t").unwrap().issues).contains(&"nl_unknown"));

        // 5. nl_guide_is_folder ● (지침 자리에 폴더)
        let (g, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "meta", "",
            json!({ "folders": [mat] }), json!({ "where": "note_itself" }),
            json!({ "fields": ["tags"], "line": "회의 폴더에 새로 온 노트를 「규칙」대로 태그를 단다" }),
        );
        assert!(codes(&check(&conn, &g, "t").unwrap().issues).contains(&"nl_guide_is_folder"));

        // 6. nl_bad_subject ● (노트를 분류 / 위키 폴더 자체를 위키 재료로)
        let (g_tidy_note, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "tidy", "",
            json!({ "notes": [_meeting_note] }), json!({ "where": "note_itself", "move_to": { "folders": [rec] } }),
            json!({ "line": "「주간회의노트」를 분류한다" }),
        );
        assert!(codes(&check(&conn, &g_tidy_note, "t").unwrap().issues).contains(&"nl_bad_subject"));
        let (g_wiki_self, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "wiki", "요약",
            json!({}), json!({ "where": "new_note", "into": { "folders": [wiki] } }),
            json!({ "wiki_mode": "update", "line": "위키 폴더에 새로 온 노트로 주제 노트를 업데이트한다" }),
        );
        assert!(codes(&check(&conn, &g_wiki_self, "t").unwrap().issues).contains(&"nl_bad_subject"));

        // 7. nl_dest_required ● (결과 위치 필수: 요약·옮기기·보고서)
        let (g, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "report", "",
            json!({}), json!({ "where": "new_note" }),
            json!({ "line": "회의 폴더에 새로 온 노트를 보고서로 묶는다" }),
        );
        assert!(codes(&check(&conn, &g, "t").unwrap().issues).contains(&"nl_dest_required"));

        // 8. nl_loop ● (세 가지 모두: 읽은 폴더=결과 폴더 / arrive+지켜보는 폴더=결과 폴더 / arrive+다시 쓰기)
        let (g_same, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "move", "",
            json!({ "folders": [mat] }), json!({ "where": "note_itself", "move_to": { "folders": [mat] } }),
            json!({ "line": "회의 폴더에 새로 온 노트를 회의 폴더로 옮긴다" }),
        );
        assert!(codes(&check(&conn, &g_same, "t").unwrap().issues).contains(&"nl_loop"));
        let (g_arr_dest, _) = make_nl_group(
            &conn, &ws, "arrive", json!({ "folder": mat }), "report", "",
            json!({}), json!({ "where": "new_note", "into": { "folders": [mat] } }),
            json!({ "line": "기록 폴더에 새로 온 노트를 회의 폴더로 보고서로 묶는다" }),
        );
        assert!(codes(&check(&conn, &g_arr_dest, "t").unwrap().issues).contains(&"nl_loop"));
        let (g_arr_rw, _) = make_nl_group(
            &conn, &ws, "arrive", json!({ "folder": mat }), "meta", "고쳐",
            json!({ "folders": [mat] }), json!({ "where": "note_itself" }),
            json!({ "fields": ["tags"], "line": "회의 폴더에 새로 온 노트를 「요약규칙」대로 다시 쓴다" }),
        );
        assert!(codes(&check(&conn, &g_arr_rw, "t").unwrap().issues).contains(&"nl_loop"));

        // 9. nl_vague_end ● (끝이 안 보이는 말)
        let (g, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "meta", "",
            json!({ "folders": [mat] }), json!({ "where": "note_itself" }),
            json!({ "fields": ["tags"], "line": "회의 폴더에 새로 온 노트에 완벽하게 태그를 단다" }),
        );
        assert!(codes(&check(&conn, &g, "t").unwrap().issues).contains(&"nl_vague_end"));

        // 10. nl_no_guide ○ (지침·지시 없음) vs 지침 있을 때 ○ 없음
        let (g_ng, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "wiki", "",
            json!({}), json!({ "where": "new_note", "into": { "folders": [wiki] } }),
            json!({ "wiki_mode": "update", "line": "회의 폴더에 새로 온 노트로 주제 노트를 업데이트한다" }),
        );
        assert!(codes(&check(&conn, &g_ng, "t").unwrap().warnings).contains(&"nl_no_guide"));
        let (g_has_guide, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "wiki", "",
            json!({}), json!({ "where": "new_note", "into": { "folders": [wiki] } }),
            json!({ "wiki_mode": "update", "guide_note_id": guide_id, "line": "회의 폴더에 새로 온 노트를 「요약규칙」대로 주제 노트를 업데이트한다" }),
        );
        assert!(!codes(&check(&conn, &g_has_guide, "t").unwrap().warnings).contains(&"nl_no_guide"));

        // 11. nl_ambiguous_synonym ○ (모호한 유사어)
        let (g_amb, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "wiki", "정리",
            json!({}), json!({ "where": "new_note", "into": { "folders": [wiki] } }),
            json!({ "wiki_mode": "update", "line": "회의 폴더에 새로 온 노트를 「요약규칙」대로 위키에 정리한다" }),
        );
        assert!(codes(&check(&conn, &g_amb, "t").unwrap().warnings).contains(&"nl_ambiguous_synonym"));
        assert!(!codes(&rep_ok.warnings).contains(&"nl_ambiguous_synonym"));

        // 12. nl_rewrite_caution ○ (기존 내용 변경: wiki_rewrite) vs wiki_add ○ 없음
        let (g_rwc, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "wiki", "합치기",
            json!({}), json!({ "where": "new_note", "into": { "folders": [wiki] } }),
            json!({ "wiki_mode": "rewrite", "line": "회의 폴더에 새로 온 노트를 「요약규칙」대로 주제 노트를 새로 정리한다" }),
        );
        assert!(codes(&check(&conn, &g_rwc, "t").unwrap().warnings).contains(&"nl_rewrite_caution"));
        let (g_wadd, _) = make_nl_group(
            &conn, &ws, "manual", json!({}), "wiki", "",
            json!({}), json!({ "where": "new_note", "into": { "folders": [wiki] } }),
            json!({ "wiki_mode": "add", "line": "회의 폴더에 새로 온 노트를 주제 노트에 추가한다" }),
        );
        assert!(!codes(&check(&conn, &g_wadd, "t").unwrap().warnings).contains(&"nl_rewrite_caution"));

        // 13. nl_token_heavy ○ (자주 도는 액션 + scope_mode=all + 노트 ≥ 50개) vs < 50개일 때 미발생
        assert!(!codes(&rep_ok.warnings).contains(&"nl_token_heavy"));
        for i in 0..50 {
            crate::repo::notes::create(&mut conn, &mat, Some(format!("대량노트{i}")), None).unwrap();
        }
        let (g_heavy, _) = make_nl_group(
            &conn, &ws, "repeat", repeat_tr, "meta", "핵심 태그",
            json!({ "folders": [mat] }), json!({ "where": "note_itself" }),
            json!({ "fields": ["tags"], "scope_mode": "all", "line": "회의 폴더의 모든 노트에 핵심 태그를 단다" }),
        );
        assert!(codes(&check(&conn, &g_heavy, "t").unwrap().warnings).contains(&"nl_token_heavy"));
    }

    /// W3 (§1.6 해석 고정 + 숫자만 바뀐 수정) — 통과본에 compiled + sig 가 저장되고, 숫자만 고치면 재파싱 없이 통과본만 갱신된다.
    #[test]
    fn passed_snapshot_pins_compiled_and_sig_and_supports_numeric_only_update() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let mat = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let rec = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='회의' WHERE id=?1", [&mat]).unwrap();
        conn.execute("UPDATE folders SET name='기록' WHERE id=?1", [&rec]).unwrap();

        let guide = crate::repo::notes::create(&mut conn, &rec, Some("지침".into()), None).unwrap().note.id;
        let (gid, sid) = make_nl_group(
            &conn,
            &ws,
            "repeat",
            json!({ "rrule": "FREQ=DAILY", "start": "2026-11-13", "time": "09:00", "trigger_text": "매일 09:00" }),
            "meta",
            "3줄로 핵심 태그",
            json!({ "folders": [mat] }),
            json!({ "where": "note_itself", "notify": "chat", "notify_text": "실행이 끝나면 챗에" }),
            json!({
                "fields": ["tags"],
                "scope_mode": "new",
                "guide_note_id": guide,
                "line": "「회의」 폴더의 새 노트에 3줄로 태그를 단다",
                "verb_word": "단다"
            }),
        );
        let rep = check(&conn, &gid, "2026-11-13T01:00:00Z").unwrap();
        assert!(rep.ok, "{rep:?}");
        let (snap, _, _) = get(&conn, &gid).unwrap().unwrap();
        assert_eq!(snap["trigger_sig"], "when:매일 #:#");
        assert_eq!(snap["steps"][0]["sig"], "step:「회의」 폴더의 새 노트에 #줄로 태그를 단다");
        assert_eq!(snap["steps"][0]["compiled"]["verb_id"], "meta");
        assert_eq!(snap["steps"][0]["compiled"]["scope_mode"], "new");
        assert_eq!(snap["steps"][0]["compiled"]["guide_note_id"], guide.as_str());
        assert_eq!(snap["steps"][0]["compiled"]["verb_word"], "단다");

        // 숫자만 바꾼 수정 ("매일 09:00" -> "매일 14:00", "3줄로" -> "5줄로")
        conn.execute(
            "UPDATE automation_groups SET trigger_json=?2 WHERE id=?1",
            params![gid, json!({ "rrule": "FREQ=DAILY", "start": "2026-11-13", "time": "09:00", "trigger_text": "매일 14:00" }).to_string()],
        )
        .unwrap();
        conn.execute(
            "UPDATE automations SET config_json=?2 WHERE id=?1",
            params![
                sid,
                json!({
                    "fields": ["tags"],
                    "scope_mode": "new",
                    "guide_note_id": guide,
                    "line": "「회의」 폴더의 새 노트에 5줄로 태그를 단다",
                    "verb_word": "단다"
                })
                .to_string()
            ],
        )
        .unwrap();
        assert!(!status(&conn, &gid).unwrap().0, "갱신 전엔 아직 통과 상태 아님");
        assert!(update_numeric_only(&conn, &gid, "2026-11-13T02:00:00Z").unwrap());
        assert_eq!(status(&conn, &gid).unwrap(), (true, Some("2026-11-13T02:00:00Z".into())));

        let updated = groups::detail(&conn, &gid).unwrap();
        assert_eq!(updated.group.trigger["time"], "14:00");
        assert_eq!(updated.step_rows[0].instruction, "5줄로 핵심 태그");
        let (snap2, _, _) = get(&conn, &gid).unwrap().unwrap();
        assert_eq!(snap2["steps"][0]["compiled"]["verb_id"], "meta");
        assert_eq!(snap2["steps"][0]["compiled"]["instruction"], "5줄로 핵심 태그");

        // 지침 글이 바뀌었으면 숫자만 바뀐 게 아니다.
        conn.execute("UPDATE sections SET body_md='새 지침' WHERE note_id=?1", [&guide]).unwrap();
        assert!(!update_numeric_only(&conn, &gid, "2026-11-13T03:00:00Z").unwrap());
        conn.execute("UPDATE sections SET body_md='' WHERE note_id=?1", [&guide]).unwrap();

        // 잘못된 숫자(25:00) 또는 글 모양 변경은 update_numeric_only 가 거절한다.
        conn.execute(
            "UPDATE automation_groups SET trigger_json=?2 WHERE id=?1",
            params![gid, json!({ "rrule": "FREQ=DAILY", "start": "2026-11-13", "time": "14:00", "trigger_text": "매일 25:00" }).to_string()],
        )
        .unwrap();
        assert!(!update_numeric_only(&conn, &gid, "2026-11-13T03:00:00Z").unwrap());

        conn.execute(
            "UPDATE automation_groups SET trigger_json=?2 WHERE id=?1",
            params![gid, json!({ "rrule": "FREQ=DAILY", "start": "2026-11-13", "time": "14:00", "trigger_text": "매주 월요일 9시에" }).to_string()],
        )
        .unwrap();
        assert!(!update_numeric_only(&conn, &gid, "2026-11-13T03:00:00Z").unwrap());
    }
}
