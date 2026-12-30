// repo/automation/group_io.rs — 액션(그룹) 가져오기·내보내기(PLAN-2026-11-11 6차 Y 계약 · PLAN-2026-11-13 §2.2).
//
// 내보내기 = `{ v: 2, name, trigger_kind, trigger, trigger_text, rules, notify, notify_text, steps: [...], noteBodies: { ... } }` 한 JSON — id·통과 기록·켜짐·AI 프로필은 없다(이 기기의 상태).
// 폴더는 **이름**으로 싣는다(다른 노트북에서 다시 맞춘다): 범위·결과의 `folders: [id]` → `folder_names: [이름]`, 트리거 `folder` → `folder_name`,
// "다른 액션 끝나면" `after_group_id` → `after_group_name`. 역할 이름(`roles: ["material"]`)은 노트북과 무관해 그대로.
// 지침 노트(`guide_note_id` / `config.line` 의 `「제목」`)는 `guide_note_title` + `noteBodies: { 제목: 본문 }` 으로 싣고, 가져올 때 같은 제목 노트가 없을 때만 새로 만든다(중복 생성 없음).
// 가져오기 = v1 · v2 모두 호환, 새 그룹(꺼짐·검사 전) + 단계마다 **같은 저장 관문**(`def::save_in`, 기준선 포함). 못 맞춘 폴더는 빈칸으로 두고 이름을 돌려준다 —
// 빈칸은 `missing_folders`(범위·결과)·`missing_folder`(트리거) 표로 남아 저장 관문이 "폴더가 하나는 있어야" 규칙만 그 칸에 한해 늦추고,
// [검사]가 `missing_folder` 로 막는다(사람이 폴더를 고르면 표가 빠진다). 내장 그룹(정돈·보고서)은 내보내지 않는다(코드 정의).
use crate::error::{db as dberr, AppError, AppResult};
use crate::util::new_id;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};

pub const VERSION: i64 = 2;
pub const VERSION_V1: i64 = 1;

fn invalid(cmd: &str, msg: impl Into<String>) -> AppError {
    AppError::Validation(format!("{cmd}: {}", msg.into()))
}

fn folder_name(conn: &Connection, id: &str) -> AppResult<Option<String>> {
    conn.query_row("SELECT name FROM folders WHERE id=?1", [id], |r| r.get(0)).optional().map_err(dberr)
}

/// `{folders:[id]}` → `{folder_names:[이름]}`(없는 폴더는 빠진다). 다른 칸은 그대로.
fn names_out(conn: &Connection, m: &mut Map<String, Value>) -> AppResult<()> {
    if let Some(Value::Array(ids)) = m.remove("folders") {
        let mut names = vec![];
        for id in ids.iter().filter_map(Value::as_str) {
            if let Some(n) = folder_name(conn, id)? {
                names.push(Value::String(n));
            }
        }
        m.insert("folder_names".into(), Value::Array(names));
    }
    m.remove("missing_folders");
    Ok(())
}

fn note_title_in_ws(conn: &Connection, ws: &str, note_id: &str) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT n.title FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.id=?2 AND n.deleted_at IS NULL",
        params![ws, note_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)
}

fn active_note_by_title(conn: &Connection, ws: &str, title: &str) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT n.id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND trim(n.title)=trim(?2) AND n.deleted_at IS NULL AND n.archived_at IS NULL ORDER BY n.updated_at DESC, n.id LIMIT 1",
        params![ws, title],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)
}

fn extract_bracket_note_titles(line: &str) -> Vec<String> {
    let mut out = vec![];
    let mut rest = line;
    while let Some(start) = rest.find('「') {
        let after = &rest[start + '「'.len_utf8()..];
        let Some(end) = after.find('」') else { break };
        let title = after[..end].trim();
        if !title.is_empty() && !out.iter().any(|t| t == title) {
            out.push(title.to_string());
        }
        rest = &after[end + '」'.len_utf8()..];
    }
    out
}

fn export_note_body_by_id(conn: &Connection, note_id: &str) -> AppResult<String> {
    super::brain::tidy_body(conn, note_id)
}

fn default_guide_folder(conn: &Connection, ws: &str) -> AppResult<Option<String>> {
    if let Some(id) = super::brain::folder_with_role(conn, ws, "material")? {
        return Ok(Some(id));
    }
    if let Some(id) = super::brain::folder_with_role(conn, ws, "record")? {
        return Ok(Some(id));
    }
    conn.query_row(
        "SELECT id FROM folders WHERE workspace_id=?1 ORDER BY position, created_at, id LIMIT 1",
        [ws],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)
}

fn ensure_guide_note(conn: &Connection, ws: &str, title: &str, body_md: &str, now: &str) -> AppResult<Option<String>> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if let Some(existing) = active_note_by_title(conn, ws, trimmed)? {
        return Ok(Some(existing));
    }
    let Some(folder_id) = default_guide_folder(conn, ws)? else {
        return Ok(None);
    };
    let note_id = new_id();
    let date_id = new_id();
    let sec_id = new_id();
    conn.execute(
        "INSERT INTO notes(id, folder_id, title, year, month, day, is_favorite, exported_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, 1900, NULL, NULL, 0, NULL, ?4, ?4)",
        params![note_id, folder_id, trimmed, now],
    )
    .map_err(dberr)?;
    conn.execute(
        "INSERT INTO note_dates(id, note_id, position, year, remind, created_at)
         VALUES (?1, ?2, 0, 1900, 0, ?3)",
        params![date_id, note_id, now],
    )
    .map_err(dberr)?;
    conn.execute(
        "INSERT INTO sections(id, note_id, name, body_md, position, updated_at)
         VALUES (?1, ?2, 'Overview', ?3, 0, ?4)",
        params![sec_id, note_id, body_md, now],
    )
    .map_err(dberr)?;
    Ok(Some(note_id))
}

pub fn export(conn: &Connection, gid: &str) -> AppResult<String> {
    let ws = super::groups::group_ws(conn, gid)?;
    let g = super::groups::detail(conn, gid)?;
    let mut trigger = g.group.trigger.as_object().cloned().unwrap_or_default();
    trigger.remove("missing_folder");
    if let Some(f) = trigger.remove("folder").and_then(|v| v.as_str().map(str::to_string)) {
        if let Some(n) = folder_name(conn, &f)? {
            trigger.insert("folder_name".into(), json!(n));
        }
    }
    if let Some(a) = trigger.remove("after_group_id").and_then(|v| v.as_str().map(str::to_string)) {
        let name: Option<String> = conn.query_row("SELECT name FROM automation_groups WHERE id=?1", [&a], |r| r.get(0)).optional().map_err(dberr)?;
        trigger.insert("after_group_name".into(), json!(name));
    }
    let trigger_text = trigger.get("trigger_text").and_then(Value::as_str).map(str::to_string);
    let mut note_bodies: BTreeMap<String, String> = BTreeMap::new();
    let mut notify_text: Option<String> = None;
    let mut steps = vec![];
    for s in &g.step_rows {
        let (grades, model): (String, Option<String>) =
            conn.query_row("SELECT grade_overrides_json, model FROM automations WHERE id=?1", [&s.id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?;
        let mut scope = s.scope.as_object().cloned().unwrap_or_default();
        names_out(conn, &mut scope)?;
        let mut result = s.result.as_object().cloned().unwrap_or_default();
        result.remove("notify");
        result.remove("missing_folders");
        if let Some(nt) = result.get("notify_text").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()) {
            notify_text = Some(nt.to_string());
        }
        for k in ["move_to", "into"] {
            if let Some(Value::Object(m)) = result.get_mut(k) {
                names_out(conn, m)?;
            }
        }
        let mut config = s.config.as_object().cloned().unwrap_or_default();
        config.remove("profile_id"); // AI 프로필 = 이 기기의 상태
        if let Some(note_id) = config.remove("guide_note_id").and_then(|v| v.as_str().map(str::to_string)) {
            if let Some(title) = note_title_in_ws(conn, &ws, &note_id)? {
                config.insert("guide_note_title".into(), json!(title));
                let body = export_note_body_by_id(conn, &note_id)?;
                note_bodies.insert(title, body);
            }
        }
        if let Some(line) = config.get("line").and_then(Value::as_str) {
            for title in extract_bracket_note_titles(line) {
                if !note_bodies.contains_key(&title) {
                    if let Some(note_id) = active_note_by_title(conn, &ws, &title)? {
                        let body = export_note_body_by_id(conn, &note_id)?;
                        note_bodies.insert(title, body);
                    }
                }
            }
        }
        steps.push(json!({
            "kind": s.kind, "name": s.name, "instruction": s.instruction, "condition": s.condition,
            "scope": scope, "result": result, "config": config, "input_source": s.input_source,
            "grade_overrides": serde_json::from_str::<Value>(&grades).unwrap_or_else(|_| json!({})), "model": model,
        }));
    }
    let notify = g.step_rows.first().and_then(|s| s.notify.clone());
    let mut out = json!({
        "v": VERSION,
        "name": g.group.name,
        "trigger_kind": g.group.trigger_kind,
        "trigger": trigger,
        "rules": g.group.rules,
        "notify": notify,
        "steps": steps,
    });
    if let Some(obj) = out.as_object_mut() {
        if let Some(tt) = trigger_text {
            obj.insert("trigger_text".into(), json!(tt));
        }
        if let Some(nt) = notify_text {
            obj.insert("notify_text".into(), json!(nt));
        }
        if !note_bodies.is_empty() {
            obj.insert("noteBodies".into(), json!(note_bodies));
        }
    }
    serde_json::to_string_pretty(&out).map_err(|e| AppError::Io(e.to_string()))
}

/// 이 노트북에서 이름이 같은 폴더(앞뒤 공백 무시, 위치 순 첫 것).
pub(crate) fn folder_by_name(conn: &Connection, ws: &str, name: &str) -> AppResult<Option<String>> {
    conn.query_row("SELECT id FROM folders WHERE workspace_id=?1 AND trim(name)=trim(?2) ORDER BY position, created_at, id LIMIT 1", params![ws, name], |r| r.get(0))
        .optional()
        .map_err(dberr)
}

/// `{folder_names:[이름]}` → `{folders:[id]}` + 못 맞춘 이름은 `missing_folders`(그리고 `missing` 에 더한다).
fn names_in(conn: &Connection, ws: &str, m: &mut Map<String, Value>, missing: &mut Vec<String>) -> AppResult<()> {
    let Some(names) = m.remove("folder_names") else { return Ok(()) };
    let (mut ids, mut miss) = (vec![], vec![]);
    for n in names.as_array().into_iter().flatten().filter_map(Value::as_str) {
        match folder_by_name(conn, ws, n)? {
            Some(id) => ids.push(json!(id)),
            None => miss.push(json!(n)),
        }
    }
    m.insert("folders".into(), Value::Array(ids));
    if !miss.is_empty() {
        missing.extend(miss.iter().filter_map(|v| v.as_str().map(str::to_string)));
        m.insert("missing_folders".into(), Value::Array(miss));
    }
    Ok(())
}

/// 가져오기 — 반환: (새 그룹 id, 못 맞춘 폴더 이름(중복 없이, 나온 순서)).
pub fn import(conn: &Connection, ws: &str, raw: &str, now: &str) -> AppResult<(String, Vec<String>)> {
    import_into(conn, ws, raw, now, None)
}

/// 양식 덮어쓰기(시안 J putForm) — 이 카드(`gid`)의 트리거·단계·규칙을 양식대로 바꾼다. 카드 id·이름·켜짐은 그대로.
/// 같은 자리의 단계 행은 제자리에서 고친다(실행 기록·되돌리기 보존), 남는 옛 단계만 지운다. 통과본은 건드리지 않는다 —
/// 다시 검사할 때까지 예약은 이전 통과본으로 돈다(Z 계약: 고치면 검사 필요).
pub fn import_replace(conn: &Connection, ws: &str, gid: &str, raw: &str, now: &str) -> AppResult<(String, Vec<String>)> {
    import_into(conn, ws, raw, now, Some(gid))
}

fn import_into(conn: &Connection, ws: &str, raw: &str, now: &str, target: Option<&str>) -> AppResult<(String, Vec<String>)> {
    const CMD: &str = "automation_group_import";
    let v: Value = serde_json::from_str(raw).map_err(|e| invalid(CMD, format!("not_json: {e}")))?;
    let o = v.as_object().ok_or_else(|| invalid(CMD, "not_json: the file must be one JSON object"))?;
    let ver = o.get("v").and_then(Value::as_i64);
    if !matches!(ver, Some(VERSION_V1) | Some(VERSION)) {
        return Err(invalid(CMD, format!("unknown_version: this file is version {} — only {VERSION_V1} or {VERSION} can be read", o.get("v").map(Value::to_string).unwrap_or_else(|| "?".into()))));
    }
    let s = |k: &str| o.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    let mut missing: Vec<String> = vec![];
    let mut trigger_kind = s("trigger_kind");
    let mut trigger = o.get("trigger").and_then(Value::as_object).cloned().unwrap_or_default();
    if !trigger.contains_key("trigger_text") {
        if let Some(tt) = o.get("trigger_text").and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty()) {
            trigger.insert("trigger_text".into(), json!(tt));
        }
    }
    if let Some(n) = trigger.remove("folder_name").and_then(|v| v.as_str().map(str::to_string)) {
        match folder_by_name(conn, ws, &n)? {
            Some(id) => {
                trigger.insert("folder".into(), json!(id));
            }
            None => {
                missing.push(n.clone());
                trigger.insert("missing_folder".into(), json!(n));
            }
        }
    }
    if let Some(n) = trigger.remove("after_group_name") {
        // "다른 액션 끝나면" — 같은 이름의 액션이 이 노트북에 있으면 그 뒤로, 없으면 직접 실행(꺼진 채라 사람이 다시 고른다).
        let id: Option<String> = match n.as_str() {
            Some(n) => conn.query_row("SELECT id FROM automation_groups WHERE workspace_id=?1 AND name=?2 ORDER BY rank, id LIMIT 1", params![ws, n], |r| r.get(0)).optional().map_err(dberr)?,
            None => None,
        };
        match id {
            Some(id) => {
                trigger.insert("after_group_id".into(), json!(id));
            }
            None => {
                trigger_kind = "manual".into();
                trigger = Map::new();
            }
        }
    }
    let mut guide_ids_by_title: HashMap<String, String> = HashMap::new();
    if let Some(bodies) = o.get("noteBodies").and_then(Value::as_object) {
        for (title, body_val) in bodies {
            let body_md = body_val.as_str().unwrap_or_default();
            if let Some(nid) = ensure_guide_note(conn, ws, title, body_md, now)? {
                guide_ids_by_title.insert(title.trim().to_string(), nid);
            }
        }
    }
    let rules = o.get("rules").filter(|v| !v.is_null()).cloned();
    let step_count = o.get("steps").and_then(Value::as_array).map_or(0, Vec::len);
    // 덮어쓰기: 카드가 이 노트북 것인지 · 양식에 단계가 있는지(빈 카드로 덮지 않는다) 먼저. 그룹 머리 저장은 단계를 고친 뒤(머리 유형 검사가 새 머리를 보게).
    let (gid, old_steps, keep): (String, Vec<(String, String)>, Option<(String, bool)>) = match target {
        Some(g) => {
            if super::groups::group_ws(conn, g)? != ws {
                return Err(invalid(CMD, "the action belongs to another notebook"));
            }
            if step_count == 0 {
                return Err(invalid(CMD, "no_steps: the form has no steps to put in this action"));
            }
            let mut stmt = conn.prepare("SELECT id, kind FROM automations WHERE group_id=?1 ORDER BY step_no").map_err(dberr)?;
            let old: Vec<(String, String)> = stmt.query_map([g], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
            let (name, on): (String, i64) = conn.query_row("SELECT name, enabled FROM automation_groups WHERE id=?1", [g], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?;
            (g.to_string(), old, Some((name, on != 0)))
        }
        None => {
            let gid = super::groups::save_group(
                conn,
                &super::groups::GroupInput {
                    workspace_id: ws.to_string(),
                    group_id: None,
                    name: s("name"),
                    trigger_kind: trigger_kind.clone(),
                    trigger: Value::Object(trigger.clone()),
                    enabled: false,
                    rules: rules.clone(),
                },
                now,
            )?;
            (gid, vec![], None)
        }
    };
    let notify = o.get("notify").and_then(Value::as_str).map(str::to_string);
    let top_notify_text = o.get("notify_text").and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty()).map(str::to_string);
    let step_list: Vec<&Value> = o.get("steps").and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
    let step_len = step_list.len();
    let mut final_ids: Vec<String> = Vec::with_capacity(step_len);
    for (i, st) in step_list.into_iter().enumerate() {
        let so = st.as_object().ok_or_else(|| invalid(CMD, format!("steps[{i}] must be an object")))?;
        let t = |k: &str| so.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let mut scope = so.get("scope").and_then(Value::as_object).cloned().unwrap_or_default();
        names_in(conn, ws, &mut scope, &mut missing)?;
        let mut result = so.get("result").and_then(Value::as_object).cloned().unwrap_or_default();
        result.remove("notify");
        if i + 1 == step_len && !result.contains_key("notify_text") {
            if let Some(ref nt) = top_notify_text {
                result.insert("notify_text".into(), json!(nt));
            }
        }
        let mut res_missing = vec![];
        for k in ["move_to", "into"] {
            if let Some(Value::Object(m)) = result.get_mut(k) {
                names_in(conn, ws, m, &mut res_missing)?;
                m.remove("missing_folders");
            }
        }
        if !res_missing.is_empty() {
            result.insert("missing_folders".into(), json!(res_missing));
            missing.extend(res_missing);
        }
        let mut config = so.get("config").and_then(Value::as_object).cloned().unwrap_or_default();
        let guide_title = config.remove("guide_note_title").and_then(|v| v.as_str().map(str::to_string));
        if let Some(title) = guide_title {
            if let Some(nid) = guide_ids_by_title.get(title.trim()).cloned().or_else(|| active_note_by_title(conn, ws, &title).ok().flatten()) {
                config.insert("guide_note_id".into(), json!(nid));
            }
        } else if !config.contains_key("guide_note_id") {
            if let Some(line) = config.get("line").and_then(Value::as_str) {
                for title in extract_bracket_note_titles(line) {
                    if let Some(nid) = guide_ids_by_title.get(title.as_str()) {
                        config.insert("guide_note_id".into(), json!(nid));
                        break;
                    }
                }
            }
        }
        // 줄이 이긴다(W2 I6) — 양식의 줄과 칸이 다르면 줄을 읽어 칸을 맞춘다(같은 변환 `compile`). 줄이 유형을 바꾸는 양식은 칸을 그대로 두고 검사 `nl_line_cols_mismatch` 가 막는다.
        let (mut scope, mut result, mut config, mut instruction, mut condition) = (scope, result, config, t("instruction"), t("condition"));
        if let (Some(line), true) = (config.get("line").and_then(Value::as_str).filter(|l| !l.trim().is_empty()).map(String::from), t("kind") != "answer") {
            let lx = crate::automation::card_save::lexis(conn, ws)?;
            let row = crate::automation::compile::RowCols { kind: t("kind"), name: t("name"), instruction: instruction.clone(), condition: condition.clone(), scope: Value::Object(scope.clone()), result: Value::Object(result.clone()), config: Value::Object(config.clone()), input_source: "folder".into() };
            let cols = crate::automation::card_save::compile_line(conn, ws, &lx, &HashMap::new(), Some(&row), &line);
            if cols.kind == t("kind") {
                let obj = |v: Value| v.as_object().cloned().unwrap_or_default();
                (scope, result, config, instruction, condition) = (obj(cols.scope), obj(cols.result), obj(cols.config), cols.instruction, cols.condition);
            }
        }
        let inp = super::def::SaveInput {
            workspace_id: ws.to_string(),
            // 같은 자리·같은 유형의 옛 단계만 제자리에서 고친다 — 유형이 바뀐 행에 기본 세트 출신 표시(builtin_key)가 남지 않게.
            id: old_steps.get(i).filter(|(_, k)| *k == t("kind")).map(|(id, _)| id.clone()),
            kind: t("kind"),
            name: t("name"),
            instruction,
            condition,
            trigger_kind: "manual".into(), // 그룹 안 단계 — save_in 이 실림 여부로 다시 정한다
            trigger: json!({}),
            scope: Value::Object(scope),
            result: Value::Object(result),
            config: Value::Object(config),
            grade_overrides: so.get("grade_overrides").filter(|c| c.is_object()).cloned().unwrap_or_else(|| json!({})),
            rank: 0,
            model: so.get("model").and_then(Value::as_str).map(str::to_string),
        };
        let place = super::def::Placement { group_id: Some(gid.clone()), step_no: None, input_source: Some(so.get("input_source").and_then(Value::as_str).unwrap_or("folder").to_string()) };
        let id = super::def::save_in(conn, &inp, &place, now).map_err(|e| match e {
            AppError::Validation(m) => AppError::Validation(format!("{m} (steps[{i}])")),
            other => other,
        })?;
        if let Some(n) = notify.as_deref() {
            super::def::set_notify(conn, &id, n)?;
        }
        final_ids.push(id);
    }
    if let Some((name, on)) = keep {
        for (id, _) in old_steps.iter().filter(|(id, _)| !final_ids.contains(id)) {
            crate::automation::roles::delete(conn, id)?;
        }
        // 양식 순서대로 다시 앉힌다(새로 만든 단계는 뒤에 붙었다).
        for (i, id) in final_ids.iter().enumerate() {
            super::groups::place(conn, id, &gid, Some(i as i64))?;
        }
        super::groups::save_group(
            conn,
            &super::groups::GroupInput { workspace_id: ws.to_string(), group_id: Some(gid.clone()), name, trigger_kind, trigger: Value::Object(trigger), enabled: on, rules },
            now,
        )?;
    }
    let mut seen = std::collections::HashSet::new();
    missing.retain(|n| seen.insert(n.clone()));
    Ok((gid, missing))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::automation::{def, groups, passed};

    fn step(conn: &Connection, ws: &str, gid: &str, kind: &str, scope: Value, result: Value, config: Value) -> String {
        let inp = def::SaveInput {
            workspace_id: ws.into(),
            kind: kind.into(),
            name: format!("{kind} 단계"),
            instruction: "할 일".into(),
            trigger_kind: "manual".into(),
            trigger: json!({}),
            scope,
            result,
            config,
            grade_overrides: json!({}),
            ..Default::default()
        };
        def::save_in(conn, &inp, &def::Placement { group_id: Some(gid.into()), step_no: None, input_source: None }, "t").unwrap()
    }

    /// 양식 덮어쓰기(오너 2026-11-13) — 카드 id·이름·켜짐은 그대로, 같은 자리·같은 유형 단계는 제자리(id 유지), 유형이 바뀐 자리는 새 행, 남는 옛 단계는 지운다.
    /// 통과본은 그대로 남아(예약은 이전 통과본) 지금 정의는 검사 필요. 빈 양식·다른 노트북 카드는 거부.
    #[test]
    fn import_replace_overwrites_the_card_in_place_and_keeps_its_identity() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = crate::repo::automation::brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        // 덮을 카드: meta → move → meta(3단계), 켜짐, 통과.
        let target = groups::save_group(&conn, &groups::GroupInput { workspace_id: ws.clone(), group_id: None, name: "내 카드".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None }, "t").unwrap();
        let m0 = step(&conn, &ws, &target, "meta", json!({ "folders": [material] }), json!({}), json!({ "fields": ["tags"] }));
        let mv = step(&conn, &ws, &target, "move", json!({ "folders": [material] }), json!({ "where": "note_itself", "move_to": { "folders": [record] } }), json!({}));
        let m2 = step(&conn, &ws, &target, "meta", json!({ "folders": [record] }), json!({}), json!({ "fields": ["tags"] }));
        assert!(passed::check(&conn, &target, "t").unwrap().ok);
        let (before_snap, _, _) = passed::get(&conn, &target).unwrap().unwrap();
        // 양식: meta → meta(2단계, 둘째 자리 유형이 move→meta 로 바뀜).
        let src = groups::save_group(&conn, &groups::GroupInput { workspace_id: ws.clone(), group_id: None, name: "양식 원본".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None }, "t").unwrap();
        step(&conn, &ws, &src, "meta", json!({ "folders": [record] }), json!({}), json!({ "fields": ["tags"] }));
        step(&conn, &ws, &src, "meta", json!({ "folders": [material] }), json!({}), json!({ "fields": ["tags"] }));
        let form = export(&conn, &src).unwrap();
        let (gid, miss) = import_replace(&conn, &ws, &target, &form, "t2").unwrap();
        assert_eq!(gid, target, "같은 카드");
        assert!(miss.is_empty());
        let d = groups::detail(&conn, &target).unwrap();
        assert_eq!(d.group.name, "내 카드", "이름은 카드의 것");
        assert_eq!(d.step_rows.len(), 2);
        assert_eq!(d.step_rows[0].id, m0, "같은 자리·같은 유형 = 제자리(실행 기록 보존)");
        assert_ne!(d.step_rows[1].id, mv, "유형이 바뀐 자리는 새 행");
        assert_eq!(d.step_rows[0].scope["folders"], json!([record]), "양식 값으로 바뀌었다");
        let alive = |id: &str| conn.query_row("SELECT COUNT(*) FROM automations WHERE id=?1", [id], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((alive(&mv), alive(&m2)), (0, 0), "남는 옛 단계는 지운다");
        let (after_snap, _, _) = passed::get(&conn, &target).unwrap().unwrap();
        assert_eq!(after_snap, before_snap, "통과본은 그대로(다시 검사 전까지 이전 통과본으로 돈다)");
        assert!(!d.passed, "지금 정의는 검사 필요");
        // 빈 양식은 거부 — 카드를 비우지 않는다.
        let mut ev: Value = serde_json::from_str(&form).unwrap();
        ev["steps"] = json!([]);
        let empty = ev.to_string();
        assert!(import_replace(&conn, &ws, &target, &empty, "t3").is_err());
        assert_eq!(groups::detail(&conn, &target).unwrap().step_rows.len(), 2);
    }

    #[test]
    fn export_then_import_matches_folders_by_name_and_lands_off_and_unchecked() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = crate::repo::automation::brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let gid = groups::save_group(&conn, &groups::GroupInput { workspace_id: ws.clone(), group_id: None, name: "주간 정리".into(), trigger_kind: "arrive".into(), trigger: json!({ "folder": material, "settle_min": 5 }), enabled: true, rules: Some(json!({ "max_per_run": 20, "agent_note": "짧게" })) }, "t").unwrap();
        let meta = step(&conn, &ws, &gid, "meta", json!({ "folders": [material], "conds": [{ "field": "tag", "op": "not", "value": "x" }] }), json!({}), json!({ "fields": ["tags"] }));
        step(&conn, &ws, &gid, "move", json!({ "folders": [material] }), json!({ "where": "note_itself", "move_to": { "folders": [record] } }), json!({}));
        def::set_notify(&conn, &meta, "fail").unwrap();
        assert!(passed::check(&conn, &gid, "t").unwrap().ok);
        let out = export(&conn, &gid).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["v"], 2);
        assert!(!out.contains(&material) && !out.contains(&gid), "id 는 싣지 않는다");
        assert_eq!(v["trigger"]["folder_name"], "자료");
        assert_eq!(v["steps"][1]["result"]["move_to"]["folder_names"], json!(["기록"]));
        assert_eq!((v["notify"].as_str(), v["rules"]["max_per_run"].as_i64()), (Some("fail"), Some(20)));
        // 같은 노트북에 가져오기 — 이름이 맞는다.
        let (g2, miss) = import(&conn, &ws, &out, "t2").unwrap();
        assert!(miss.is_empty(), "{miss:?}");
        let d = groups::detail(&conn, &g2).unwrap();
        assert!(!d.group.enabled && !d.passed && d.passed_at.is_none(), "꺼짐·검사 전");
        assert_eq!(d.group.trigger["folder"], json!(material));
        assert_eq!(d.group.rules["agent_note"], "짧게");
        assert_eq!(d.step_rows.len(), 2);
        assert_eq!(d.step_rows[1].result["move_to"]["folders"], json!([record]));
        assert_eq!(d.step_rows[0].notify.as_deref(), Some("fail"));
        assert_eq!(d.step_rows[0].scope["conds"], json!([{ "field": "tag", "op": "not", "value": "x" }]));
        assert!(passed::check(&conn, &g2, "t3").unwrap().ok, "그대로 검사를 통과할 수 있다");
        // 못 맞춘 폴더 — 빈칸 + 이름을 돌려주고, 검사가 막는다.
        let renamed = out.replace("\"기록\"", "\"없는 폴더\"").replace("\"자료\"", "\"자료 2\"");
        let (g3, miss) = import(&conn, &ws, &renamed, "t4").unwrap();
        assert_eq!(miss, vec!["자료 2".to_string(), "없는 폴더".to_string()]);
        let d = groups::detail(&conn, &g3).unwrap();
        assert!(d.step_rows[0].scope_folders.is_empty() && d.step_rows[1].dest_folders.is_empty(), "빈칸");
        let r = passed::check(&conn, &g3, "t5").unwrap();
        assert!(!r.ok && r.issues.iter().filter(|i| i.code == "missing_folder").count() >= 3, "{:?}", r.issues);
        // 사람이 폴더를 고르면 표가 빠진다 — 화면이 표가 든 객체를 펼쳐 폴더만 바꿔 보내도(서버가 지운다).
        for (i, s) in d.step_rows.iter().enumerate() {
            let mut scope = s.scope.clone();
            scope["folders"] = json!([material]);
            let mut result = s.result.clone();
            if i == 1 {
                result["move_to"]["folders"] = json!([record]);
            }
            let inp = def::SaveInput { workspace_id: ws.clone(), id: Some(s.id.clone()), kind: s.kind.clone(), name: s.name.clone(), instruction: s.instruction.clone(), condition: s.condition.clone(), trigger_kind: "manual".into(), trigger: json!({}), scope, result, config: s.config.clone(), grade_overrides: json!({}), ..Default::default() };
            def::save_in(&conn, &inp, &def::Placement { group_id: Some(g3.clone()), ..Default::default() }, "t6").unwrap();
        }
        let mut trig = d.group.trigger.clone();
        trig["folder"] = json!(material);
        groups::save_group(&conn, &groups::GroupInput { workspace_id: ws.clone(), group_id: Some(g3.clone()), name: d.group.name.clone(), trigger_kind: d.group.trigger_kind.clone(), trigger: trig, enabled: false, rules: None }, "t6").unwrap();
        let r = passed::check(&conn, &g3, "t7").unwrap();
        assert!(r.ok, "{:?}", r.issues);
        // 모르는 판 · 내장 그룹.
        assert!(import(&conn, &ws, &out.replace("\"v\": 2", "\"v\": 99"), "t").unwrap_err().to_string().contains("unknown_version:"));
        assert!(import(&conn, &ws, "[]", "t").unwrap_err().to_string().contains("not_json:"));
        // 7차: 기본 액션도 내보낸다(잠금 없음) — 분류·위키·점검 단계 그대로.
        let tidy = groups::kind_group(&conn, &ws, "tidy").unwrap().unwrap();
        let t: Value = serde_json::from_str(&export(&conn, &tidy).unwrap()).unwrap();
        assert_eq!(t["steps"].as_array().unwrap().iter().map(|s| s["kind"].as_str().unwrap()).collect::<Vec<_>>(), ["tidy", "wiki", "lint"]);
        // 7차 "편집은 자유": 틀린 단계도 들어오고(검사 전) [검사]가 gate 로 막는다.
        let bad = out.replace("\"tags\"", "\"title\"");
        let (g4, _) = import(&conn, &ws, &bad, "t").unwrap();
        let r = passed::check(&conn, &g4, "t8").unwrap();
        assert!(!r.ok && r.issues.iter().any(|i| i.code == "gate" && i.params["message"].as_str().unwrap_or("").contains("config.fields")), "{:?}", r.issues);
    }

    #[test]
    fn v2_roundtrip_carries_nl_lines_note_bodies_without_duplicates_and_v1_still_imports() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = crate::repo::automation::brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();

        let guide = crate::repo::notes::create(&mut conn, &material, Some("요약규칙".to_string()), None).unwrap();
        crate::repo::sections::create_with_body(&mut conn, &guide.note.id, Some("Rule".into()), "3줄 핵심만 적는다".into()).unwrap();

        let gid = groups::save_group(
            &conn,
            &groups::GroupInput {
                workspace_id: ws.clone(),
                group_id: None,
                name: "NL 요약".into(),
                trigger_kind: "repeat".into(),
                trigger: json!({ "rrule": "FREQ=DAILY", "time": "09:00", "trigger_text": "매일 아침 9시에" }),
                enabled: false,
                rules: None,
            },
            "t",
        )
        .unwrap();
        let line = "자료 폴더 노트를 「요약규칙」대로 요약한다".to_string();
        step(
            &conn,
            &ws,
            &gid,
            "summarize",
            json!({ "folders": [material] }),
            json!({ "into": { "folders": [record] }, "notify_text": "채팅으로 알린다" }),
            json!({ "guide_note_id": guide.note.id, "line": line }),
        );

        let exported = export(&conn, &gid).unwrap();
        let v: Value = serde_json::from_str(&exported).unwrap();
        assert_eq!(v["v"], 2);
        assert_eq!(v["trigger_text"], "매일 아침 9시에");
        assert_eq!(v["notify_text"], "채팅으로 알린다");
        assert_eq!(v["steps"][0]["config"]["line"], line);
        assert_eq!(v["steps"][0]["config"]["guide_note_title"], "요약규칙");
        assert!(!exported.contains(&guide.note.id), "지침 노트 UUID 는 싣지 않는다");
        assert!(v["noteBodies"]["요약규칙"].as_str().unwrap_or("").contains("3줄 핵심만 적는다"));

        // 같은 노트북에 다시 가져오면 기존 지침 노트를 재사용하고 중복 생성하지 않는다.
        let (reimported, miss_same) = import(&conn, &ws, &exported, "t2").unwrap();
        assert!(miss_same.is_empty());
        let same_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.title='요약규칙' AND n.deleted_at IS NULL", [&ws], |r| r.get(0))
            .unwrap();
        assert_eq!(same_count, 1);
        let d_same = groups::detail(&conn, &reimported).unwrap();
        assert_eq!(d_same.group.trigger["trigger_text"], "매일 아침 9시에");
        assert_eq!(d_same.step_rows[0].config["line"], line);
        assert_eq!(d_same.step_rows[0].config["guide_note_id"], guide.note.id);
        assert_eq!(d_same.step_rows[0].result["notify_text"], "채팅으로 알린다");

        // 새 노트북(지침 노트 없음)에 가져오면 noteBodies 로 지침 노트를 만들고 연결한다.
        let (conn2, ws2) = crate::automation::report::tests::setup();
        let (imported_ws2, _) = import(&conn2, &ws2, &exported, "t3").unwrap();
        let d_ws2 = groups::detail(&conn2, &imported_ws2).unwrap();
        let new_gid_note = d_ws2.step_rows[0].config["guide_note_id"].as_str().unwrap().to_string();
        assert_ne!(new_gid_note, guide.note.id);
        let body2 = crate::repo::automation::brain::tidy_body(&conn2, &new_gid_note).unwrap();
        assert!(body2.contains("3줄 핵심만 적는다"), "{body2}");

        // v1 양식도 그대로 가져올 수 있어야 한다.
        let v1 = json!({
            "v": 1,
            "name": "옛 양식",
            "trigger_kind": "manual",
            "trigger": {},
            "rules": null,
            "notify": null,
            "steps": [{
                "kind": "move",
                "name": "옮기기",
                "instruction": "",
                "condition": "",
                "scope": { "folder_names": ["자료"] },
                "result": { "where": "note_itself", "move_to": { "folder_names": ["기록"] } },
                "config": {},
                "input_source": "folder",
                "grade_overrides": {},
                "model": null
            }]
        })
        .to_string();
        let (g_v1, miss_v1) = import(&conn, &ws, &v1, "t4").unwrap();
        assert!(miss_v1.is_empty(), "{miss_v1:?}");
        assert_eq!(groups::detail(&conn, &g_v1).unwrap().step_rows.len(), 1);
    }

    /// W2 ⑤ — 가져온 양식의 줄과 칸이 다르면 줄이 이긴다(옛 동작: 칸을 그대로 믿어 줄만 다른 카드가 생겼다).
    #[test]
    fn import_lets_the_line_win_over_disagreeing_columns() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let record = crate::repo::automation::brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='자료' WHERE id=?1", [&material]).unwrap();
        conn.execute("UPDATE folders SET name='기록' WHERE id=?1", [&record]).unwrap();
        let gid = groups::save_group(&conn, &groups::GroupInput { workspace_id: ws.clone(), group_id: None, name: "줄이 이긴다".into(), trigger_kind: "manual".into(), trigger: json!({}), enabled: false, rules: None }, "t").unwrap();
        step(&conn, &ws, &gid, "summarize", json!({ "folders": [material] }), json!({ "into": { "folders": [record] } }), json!({ "line": "자료 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "scope_mode": "new" }));
        let mut v: Value = serde_json::from_str(&export(&conn, &gid).unwrap()).unwrap();
        // 줄만 둘 곳을 「자료」로 바꾼 양식 — 칸(into)은 그대로 기록.
        v["steps"][0]["config"]["line"] = json!("자료 폴더에 새로 온 노트를 요약해 자료 폴더에 둔다");
        let (imported, _) = import(&conn, &ws, &v.to_string(), "t2").unwrap();
        let d = groups::detail(&conn, &imported).unwrap();
        assert_eq!(d.step_rows[0].result["into"]["folders"][0].as_str(), Some(material.as_str()), "{:?}", d.step_rows[0].result);
    }
}
