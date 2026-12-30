//! 방식 파일(PLAN-2026-11-18-method-presets W5) — 내 방식을 `{ kind: "brise.method", v: 1, body, folders }` 한 JSON 으로 내보내고 다른 노트북·기기에서 가져온다.
//!
//! body = `brain_presets.body_json` 그대로(`Method`) — 묶음 폴더·지침 노트는 이미 토큰(`⟪k:키⟫`·`⟪s:번호⟫`·`⟪guide⟫`)이라 적용할 때 새 골격으로 풀린다.
//! 묶음 **밖** 폴더(카드가 가리키는 다른 폴더)만 id 가 남아 있어서, 내보낼 때 `⟪f:번호⟫` + `folders: [{name, role}]` 표로 바꾼다.
//! 가져오기는 그 표를 이 노트북 폴더와 짝짓는다 — 이름(group_io 와 같은 규칙: 앞뒤 공백 무시·위치 순 첫 것), 없으면 성격. 못 맞춘 폴더는
//! group_io 와 같은 빈칸 표(`missing_folders`·`missing_folder`)로 남아 적용 뒤 [검사]가 막는다(사람이 폴더를 고르면 표가 빠진다).
//! 가져오기 = 이 노트북에 새 내 방식 한 줄만 — 적용하지 않는다(세그먼트에서 골라 미리 보기·확인 창을 지난다, P5).
//! ponytail: 답변 단계의 `preset_id`(답변 프리셋)·묶음 밖 노트 id 는 그대로 싣는다 — 다른 기기에선 빈 값으로 풀린다. 필요해지면 group_io 의 noteBodies 처럼 글을 싣는다.
use super::methods::{catalog, method_def, Method, USER};
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::automation::{brain, group_io};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

const KIND: &str = "brise.method";
const VERSION: i64 = 1;
/// 단계 안의 폴더 목록 칸(통과 사본 모양). 범위는 `scope.missing_folders`, 결과 둘은 `result.missing_folders` 로 빈칸을 남긴다(group_io 와 같다).
const LISTS: [(&str, &str); 3] = [("/scope/folders", "/scope"), ("/result/move_to/folders", "/result"), ("/result/into/folders", "/result")];

fn bad(msg: impl Into<String>) -> AppError {
    AppError::Validation(format!("brain_method_file_bad: {}", msg.into()))
}

/// 내 방식 → 파일 글. 내장 방식은 코드에 있어 내보내지 않는다(복제해서 내 방식으로 만든 뒤).
pub fn export(conn: &Connection, ws: &str, method: &str) -> AppResult<String> {
    if !method.starts_with(USER) {
        return Err(AppError::Validation(format!("brain_preset_builtin: {method}")));
    }
    let mut body = method_def(conn, ws, method)?;
    let mut refs: Vec<(String, Option<String>)> = vec![];
    for d in &mut body.defs {
        if let Some(def) = d.get_mut("def") {
            refs_out(conn, def, &mut refs)?;
        }
    }
    let folders: Vec<Value> = refs.into_iter().map(|(name, role)| json!({ "name": name, "role": role })).collect();
    serde_json::to_string_pretty(&json!({ "kind": KIND, "v": VERSION, "body": body, "folders": folders })).map_err(|e| AppError::Io(e.to_string()))
}

/// 폴더 id → `⟪f:번호⟫`(표에 이름·성격). 토큰은 그대로, 없는 폴더는 None(빠진다).
fn tok_out(conn: &Connection, id: &str, refs: &mut Vec<(String, Option<String>)>) -> AppResult<Option<String>> {
    if id.starts_with('⟪') {
        return Ok(Some(id.into()));
    }
    let Some(r) = conn.query_row("SELECT name, auto_role FROM folders WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(dberr)? else {
        return Ok(None);
    };
    let i = refs.iter().position(|x| *x == r).unwrap_or_else(|| {
        refs.push(r);
        refs.len() - 1
    });
    Ok(Some(format!("⟪f:{i}⟫")))
}

fn refs_out(conn: &Connection, def: &mut Value, refs: &mut Vec<(String, Option<String>)>) -> AppResult<()> {
    if let Some(t) = def.get_mut("trigger").and_then(Value::as_object_mut) {
        if let Some(f) = t.get("folder").and_then(Value::as_str).map(str::to_string) {
            match tok_out(conn, &f, refs)? {
                Some(tok) => t.insert("folder".into(), json!(tok)),
                None => t.remove("folder"),
            };
        }
        // ponytail: "다른 액션 끝나면"은 그 노트북의 카드 id 라 옮길 수 없다 — 직접 실행으로 싣는다(가져온 뒤 사람이 다시 고른다).
        if t.remove("after_group_id").is_some() {
            t.clear();
            def["trigger_kind"] = json!("manual");
        }
    }
    for step in def.get_mut("steps").and_then(Value::as_array_mut).into_iter().flatten() {
        for (list, _) in LISTS {
            if let Some(Value::Array(a)) = step.pointer_mut(list) {
                let mut out = vec![];
                for id in a.iter().filter_map(Value::as_str) {
                    if let Some(tok) = tok_out(conn, id, refs)? {
                        out.push(json!(tok));
                    }
                }
                *a = out;
            }
        }
    }
    Ok(())
}

#[derive(Debug, serde::Serialize)]
pub struct Imported {
    /// 새 내 방식 id("user:<uuid>").
    pub method: String,
    pub name: String,
    /// 이 노트북에서 못 맞춘 폴더 이름 — 그 카드는 적용 뒤 [검사]에서 폴더를 고르라고 막힌다.
    pub unmatched_folders: Vec<String>,
}

/// 파일 글 → 이 노트북의 새 내 방식(적용 안 함). 깨진 파일은 VALIDATION `brain_method_file_bad`, 새 판 파일은 `brain_method_file_newer`.
pub fn import(conn: &Connection, ws: &str, raw: &str) -> AppResult<Imported> {
    let v: Value = serde_json::from_str(raw).map_err(|e| bad(format!("not_json: {e}")))?;
    if v.get("kind").and_then(Value::as_str) != Some(KIND) {
        return Err(bad("not a Brise method file"));
    }
    match v.get("v").and_then(Value::as_i64) {
        Some(VERSION) => {}
        Some(n) if n > VERSION => return Err(AppError::Validation(format!("brain_method_file_newer: made by a newer version of Brise (v{n})"))),
        _ => return Err(bad("unknown version")),
    }
    let mut body: Method = serde_json::from_value(v.get("body").cloned().unwrap_or(Value::Null)).map_err(|e| bad(format!("body: {e}")))?;
    let base = body.base.clone().filter(|b| catalog().methods.contains_key(b)).ok_or_else(|| bad("unknown base method"))?;
    // 표 → 이 노트북 폴더: 이름, 없으면 성격.
    let mut ids: Vec<Result<String, String>> = vec![];
    for r in v.get("folders").and_then(Value::as_array).into_iter().flatten() {
        let name = r.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
        let by_role = match r.get("role").and_then(Value::as_str) {
            Some(role) => brain::folder_with_role(conn, ws, role)?,
            None => None,
        };
        ids.push(group_io::folder_by_name(conn, ws, &name)?.or(by_role).ok_or(name));
    }
    let mut unmatched: Vec<String> = vec![];
    for d in &mut body.defs {
        if let Some(def) = d.get_mut("def") {
            refs_in(def, &ids, &mut unmatched)?;
        }
        // 골격 키 = 방식 골격 + 층(기록·위키·지침 — 적용이 붙인다).
        // ponytail: 위키 층(⟪k:w⟫)은 그 노트북에 위키가 있을 때만 생긴다 — 없는 노트북에 적용하면 그 카드에서 적용이 실패한다(한 트랜잭션이라 아무것도 안 바뀜).
        let keys: Vec<&str> = body.skel.iter().map(|s| s.0.as_str()).chain(catalog().layers.keys().map(String::as_str)).collect();
        check_tokens(&d.to_string(), &keys, body.subs.len())?;
    }
    unmatched.sort();
    unmatched.dedup();
    // 같은 이름이 이미 있으면 뒤에 번호.
    let taken = |n: &str| -> AppResult<bool> { conn.query_row("SELECT 1 FROM brain_presets WHERE workspace_id=?1 AND name=?2", params![ws, n], |_| Ok(())).optional().map(|o| o.is_some()).map_err(dberr) };
    let stem = body.name.trim().to_string();
    let mut name = stem.clone();
    let mut k = 2;
    while taken(&name)? {
        name = format!("{stem} {k}");
        k += 1;
    }
    body.name = name.clone();
    let pid = crate::util::new_id();
    let now = crate::util::now_iso();
    let body_json = serde_json::to_string(&body).map_err(|e| AppError::Io(e.to_string()))?;
    conn.execute(
        "INSERT INTO brain_presets(id, workspace_id, name, base_id, base_version, body_json, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?7)",
        params![pid, ws, name, base, body.version, body_json, now],
    )
    .map_err(dberr)?;
    Ok(Imported { method: format!("{USER}{pid}"), name, unmatched_folders: unmatched })
}

/// `⟪f:번호⟫` → 이 노트북 폴더 id. 못 맞춘 것은 목록에서 빼고 빈칸 표에 이름을 남긴다.
fn refs_in(def: &mut Value, ids: &[Result<String, String>], unmatched: &mut Vec<String>) -> AppResult<()> {
    let look = |s: &str| -> Option<&Result<String, String>> { s.strip_prefix("⟪f:")?.strip_suffix('⟫')?.parse::<usize>().ok().and_then(|i| ids.get(i)) };
    if let Some(t) = def.get_mut("trigger").and_then(Value::as_object_mut) {
        if let Some(f) = t.get("folder").and_then(Value::as_str).map(str::to_string) {
            match look(&f) {
                Some(Ok(id)) => {
                    t.insert("folder".into(), json!(id));
                }
                Some(Err(name)) => {
                    t.remove("folder");
                    t.insert("missing_folder".into(), json!(name));
                    unmatched.push(name.clone());
                }
                None => {}
            }
        }
    }
    for step in def.get_mut("steps").and_then(Value::as_array_mut).into_iter().flatten() {
        for (list, holder) in LISTS {
            let mut miss = vec![];
            if let Some(Value::Array(a)) = step.pointer_mut(list) {
                let mut out = vec![];
                for s in a.iter() {
                    match s.as_str().and_then(|s| look(s)) {
                        Some(Ok(id)) => out.push(json!(id)),
                        Some(Err(name)) => miss.push(name.clone()),
                        None => out.push(s.clone()),
                    }
                }
                *a = out;
            }
            if !miss.is_empty() {
                unmatched.extend(miss.iter().cloned());
                if let Some(Value::Object(h)) = step.pointer_mut(holder) {
                    let e = h.entry("missing_folders").or_insert_with(|| json!([]));
                    if let Value::Array(m) = e {
                        m.extend(miss.into_iter().map(Value::from));
                    }
                }
            }
        }
    }
    Ok(())
}

/// 남은 토큰이 모두 풀릴 수 있는지 — 골격 키·하위 폴더 번호·지침만. 아니면 적용 때 토큰 글자가 폴더 칸에 남는다.
fn check_tokens(raw: &str, keys: &[&str], subs: usize) -> AppResult<()> {
    for part in raw.split('⟪').skip(1) {
        let tok = part.split('⟫').next().unwrap_or_default();
        let ok = tok == "guide" || tok.strip_prefix("k:").is_some_and(|k| keys.contains(&k)) || tok.strip_prefix("s:").and_then(|n| n.parse::<usize>().ok()).is_some_and(|n| n < subs);
        if !ok {
            return Err(bad(format!("unknown token ⟪{tok}⟫")));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "method_io_tests.rs"]
mod tests;
