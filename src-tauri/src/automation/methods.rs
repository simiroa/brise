//! 세컨드 브레인 방식(골격) — PLAN-2026-11-18-brain-methods M3. 데이터 = `specs/brain/methods.json`(시안의 M·SAME 을 엔진 모양으로).
//!
//! 방식 = 「세컨드 브레인」 묶음 안의 골격(B1): 폴더(성격·들어오는 것) + 하위 폴더 + 카드. 지금 방식은 노트북 설정 `brain_method`
//! (JSON 문자열 `MethodState` — 방식 · 골격 키 → 폴더 id · 이 방식이 만든 카드 그룹). 없으면 **기본**(자료·기록·위키, 오너 2026-11-18 ④ — 데이터 이동 없음).
//!
//! 바꾸기(`apply`) = 한 트랜잭션, **노트 0 이동이 기본**: 짝(SAME 표 또는 사용자가 고른 짝)이 있는 옛 골격 폴더는 **그 행을 다시 쓴다**(이름·성격·설명만 바뀐다 —
//! id·노트·하위 폴더 그대로). 짝 없는 옛 폴더는 「이전 구조 · 옛 방식」(보관 성격) 아래로 — 지우지 않는다(B3). 한 새 자리에 옛 폴더가 둘 이상 짝지어지면
//! 첫 폴더를 다시 쓰고 나머지의 노트를 그리로 옮긴다(되돌리기가 제자리로 돌린다). 사용자가 고친 들어오는 것(옛 방식 설명과 다른 `rules`)은 그대로 둔다.
//! 위키 폴더는 노트북에 하나뿐이고 목차·포인터·위키 단계가 기대므로 늘 위키 자리로 간다(새 방식에 위키가 없으면 "위키 층"으로 남는다).
//! 카드: 옛 방식 카드는 끄고(지우지 않는다) 새 방식 카드를 K2 틀 저장 관문(`card_save::save_frame`)으로 만든 뒤 [검사]한다(걸리면 검사 필요로 남고 진단에 남긴다).
//! 기본 방식의 카드 = 내장 기본 세트의 분류 그룹(`위키 가꾸기`) — 기본에서 떠나면 끄고, 돌아오면 켠다. 보고서 그룹은 모든 방식의 보고 층이라 건드리지 않는다.
//!
//! 되돌리기(`undo`) = 바꾸기 직전 스냅숏(묶음 안 폴더 행 · 그룹 켜짐 · 옛 상태 · 옮긴 노트)으로. 새로 만든 폴더는 비었으면 지우고, 그 사이 노트가 들어왔으면 남긴다.
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::automation::{brain, groups};
use crate::repo::folders;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

const RAW: &str = include_str!("../../../specs/brain/methods.json");
const MATERIAL_RULES: &str = include_str!("../../../specs/ai/prompts/automation/roles/material.md");
const RECORD_RULES: &str = include_str!("../../../specs/ai/prompts/automation/roles/record.md");
const WIKI_RULES: &str = include_str!("../../../specs/ai/prompts/automation/roles/wiki.md");
const STATE_KEY: &str = "brain_method";
const UNDO_KEY: &str = "brain_method_undo";
pub const BASIC: &str = "basic";
const ARCHIVE: &str = "archive";

/// 골격 한 칸 — [키, 이름, 성격, 하위 폴더 받음, 들어오는 것, 분류 대상 아님].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Skel(pub String, pub String, pub String, pub u8, pub String, pub u8);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CardStep {
    pub verb: String,
    #[serde(default)]
    pub from: Vec<String>,
    #[serde(default)]
    pub to: Vec<String>,
    #[serde(default)]
    pub conds: Vec<Value>,
    #[serde(default)]
    pub memo: String,
    #[serde(default)]
    pub input: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Card {
    pub name: String,
    pub when: Value,
    #[serde(default)]
    pub inbox_keep: bool,
    pub steps: Vec<CardStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Method {
    pub name: String,
    /// 판 번호(P3) — 내장은 methods.json, 내 방식은 저장할 때의 출발 판.
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub what: String,
    pub skel: Vec<Skel>,
    #[serde(default)]
    pub subs: Vec<(String, String)>,
    /// 동작 지침(동작 이름 → 글) — 지침 노트의 동작 섹션(M4).
    #[serde(default)]
    pub acts: BTreeMap<String, String>,
    #[serde(default)]
    pub cards: Vec<Card>,
    /// 받은편지함에 남길 때 붙이는 상태 이름(제텔카스텐 '임시').
    #[serde(default)]
    pub inbox_keep: Option<String>,
    /// 내 방식만(W3) — 출발한 내장 방식 id(SAME 표를 이 id 로 본다).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// 내 방식만 — 사용법 「하기」 줄(내장은 i18n `brain.bp_do_<id>`).
    #[serde(default, rename = "use", skip_serializing_if = "String::is_empty")]
    pub use_line: String,
    /// 내 방식만 — 카드 `{name, def}`(def = 통과 사본 모양, 묶음 폴더 id 는 토큰 — [`tokenize`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub defs: Vec<Value>,
}

/// 내 방식 id 머리 — 방식 상태의 `method` = "user:<brain_presets.id>".
pub const USER: &str = "user:";

/// 방식 정의 — 내장(methods.json) 또는 이 노트북의 내 방식(`brain_presets`, P2: 다른 노트북 것은 없다). 모르면 VALIDATION.
pub fn method_def(conn: &Connection, ws: &str, id: &str) -> AppResult<Method> {
    if let Some(m) = catalog().methods.get(id) {
        return Ok(m.clone());
    }
    let unknown = || AppError::Validation(format!("brain_method_unknown: {id}"));
    let pid = id.strip_prefix(USER).ok_or_else(unknown)?;
    let body: String = conn.query_row("SELECT body_json FROM brain_presets WHERE id=?1 AND workspace_id=?2", params![pid, ws], |r| r.get(0)).optional().map_err(dberr)?.ok_or_else(unknown)?;
    serde_json::from_str(&body).map_err(|e| AppError::Validation(format!("brain_preset_bad_body: {e}")))
}

/// SAME 표를 볼 방식 id — 내 방식은 출발한 내장 방식.
fn base_of<'a>(id: &'a str, m: &'a Method) -> &'a str {
    m.base.as_deref().unwrap_or(id)
}

#[derive(Debug, Deserialize)]
pub struct Catalog {
    pub layers: HashMap<String, Skel>,
    pub methods: BTreeMap<String, Method>,
    pub same: HashMap<String, HashMap<String, String>>,
}

pub fn catalog() -> &'static Catalog {
    static C: OnceLock<Catalog> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(RAW).expect("specs/brain/methods.json"))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct MethodState {
    pub method: String,
    /// 골격 키 → 폴더 id.
    pub folders: BTreeMap<String, String>,
    /// 이 방식이 만든 카드 그룹.
    #[serde(default)]
    pub groups: Vec<String>,
    /// 이 방식의 지침 노트(지침 폴더 안, 동작마다 섹션 — M4).
    #[serde(default)]
    pub guide: Option<String>,
    /// 적용한 방식의 판(PLAN-2026-11-18-method-presets P3·W4) — 내장 방식 판이 이보다 크면 "업데이트 있음". W4 전 상태는 1(그때 모든 판이 1).
    #[serde(default = "first_version")]
    pub version: u32,
}

fn first_version() -> u32 {
    1
}

/// 화면이 보는 지금 방식 — 방식 id 와 되돌리기 가능 여부.
#[derive(Debug, Clone, Serialize)]
pub struct MethodInfo {
    pub method: String,
    pub undo: Option<String>,
    /// 지금 내장 방식의 새 판(P3) — 적용한 판보다 크면 그 판, 아니면 None. 자동 적용 없음 — 화면이 [다시 적용]을 보인다.
    pub update: Option<u32>,
    /// 이 노트북의 내 방식(W3) — 세그먼트에 내장 뒤로 붙는다.
    pub presets: Vec<PresetInfo>,
}

/// 내 방식 한 줄 — id 는 방식 id 그대로("user:<uuid>").
#[derive(Debug, Clone, Serialize)]
pub struct PresetInfo {
    pub id: String,
    pub name: String,
    pub base: String,
    #[serde(rename = "use")]
    pub use_line: String,
}

/// 바꾸기 대화의 한 줄 — 지금 골격 폴더 하나와 새 방식에서 갈 자리(새 골격 키 또는 "archive" = 이전 구조).
#[derive(Debug, Clone, Serialize)]
pub struct MapRow {
    pub folder_id: String,
    pub name: String,
    pub key: String,
    pub suggested: String,
    /// 위키는 늘 위키 자리 — 화면은 고를 거리를 주지 않는다.
    pub fixed: bool,
}

/// 바꾸기 미리 보기(PLAN-2026-11-18-method-presets P8) — 폴더 줄 + 카드가 어떻게 되는지. 확인 창(P5)이 이 숫자로 말한다.
#[derive(Debug, Clone, Serialize)]
pub struct MethodPreview {
    pub rows: Vec<MapRow>,
    /// 새로 생기거나(새 방식 카드) 다시 켜질(기본으로 돌아올 때 내장 분류) 카드 이름.
    pub cards_new: Vec<String>,
    /// 지금 켜져 있는데 멈출 옛 방식 카드 이름.
    pub cards_stop: Vec<String>,
    /// 방식과 무관해 그대로 이어지는 켜진 카드(내가 만든 카드) 이름.
    pub cards_keep: Vec<String>,
}

fn put(conn: &Connection, ws: &str, key: &str, v: &str) -> AppResult<()> {
    brain::put_notebook_setting(conn, ws, key, v)
}

fn get_json<T: for<'de> Deserialize<'de>>(conn: &Connection, ws: &str, key: &str) -> Option<T> {
    brain::notebook_string(conn, ws, key).and_then(|s| serde_json::from_str(&s).ok())
}

fn bundle_of(conn: &Connection, ws: &str) -> Option<String> {
    brain::notebook_string(conn, ws, "brain_folder_id").filter(|id| conn.query_row("SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2", params![id, ws], |_| Ok(())).is_ok())
}

/// 묶음 바로 아래 폴더 (id, 역할) — 위치 순.
fn bundle_children(conn: &Connection, bundle: &str) -> AppResult<Vec<(String, Option<String>)>> {
    let mut stmt = conn.prepare("SELECT id, auto_role FROM folders WHERE parent_id=?1 ORDER BY position, created_at").map_err(dberr)?;
    let rows = stmt.query_map([bundle], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 지금 방식. 저장된 상태가 없으면 기본(묶음 안 자료·기록·위키 = m·r·w, 지침 폴더 = g). 사라진 폴더 id 는 뺀다.
pub fn state(conn: &Connection, ws: &str) -> AppResult<MethodState> {
    let exists = |id: &str| conn.query_row("SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2", params![id, ws], |_| Ok(())).is_ok();
    if let Some(mut st) = get_json::<MethodState>(conn, ws, STATE_KEY).filter(|s| method_def(conn, ws, &s.method).is_ok()) {
        st.folders.retain(|_, id| exists(id));
        return Ok(st);
    }
    let mut st = MethodState { method: BASIC.into(), ..Default::default() };
    if let Some(bundle) = bundle_of(conn, ws) {
        for (id, role) in bundle_children(conn, &bundle)? {
            let key = match role.as_deref() {
                Some("material") => "m",
                Some("record") => "r",
                Some("wiki") => "w",
                Some("guide") => "g",
                _ => continue,
            };
            st.folders.entry(key.into()).or_insert(id);
        }
    }
    Ok(st)
}

pub fn info(conn: &Connection, ws: &str) -> AppResult<MethodInfo> {
    let undo = get_json::<Value>(conn, ws, UNDO_KEY).and_then(|v| v.get("method").and_then(Value::as_str).map(str::to_string));
    let mut stmt = conn.prepare("SELECT id, name, base_id, body_json FROM brain_presets WHERE workspace_id=?1 ORDER BY created_at, id").map_err(dberr)?;
    let presets = stmt
        .query_map([ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?
        .into_iter()
        .map(|(id, name, base, body)| {
            let use_line = serde_json::from_str::<Method>(&body).map(|m| m.use_line).unwrap_or_default();
            PresetInfo { id: format!("{USER}{id}"), name, base, use_line }
        })
        .collect();
    let st = state(conn, ws)?;
    // ponytail: 내 방식은 판 비교 없음 — 저장이 곧 그 노트북의 적용이라(P6) 어긋날 일이 없다. 출발 내장 방식의 새 판 알림이 필요해지면 base_version 과 비교한다.
    let update = catalog().methods.get(&st.method).map(|m| m.version).filter(|v| *v > st.version);
    Ok(MethodInfo { method: st.method, undo, update, presets })
}

/// 새 방식의 실제 골격 — 방식 골격 + 보고 층(기록 r, 없으면) + 위키 층(방식에 위키가 없고 노트북에 위키가 있으면) + 지침(g).
fn effective(method: &str, m: &Method, had_wiki: bool) -> Vec<Skel> {
    let c = catalog();
    let mut out = m.skel.clone();
    if method == BASIC {
        out.push(c.layers["r"].clone());
        out.push(c.layers["w"].clone());
    } else {
        if !out.iter().any(|s| s.0 == "r") {
            out.push(c.layers["r"].clone());
        }
        if had_wiki && !out.iter().any(|s| s.2 == "wiki") {
            out.push(c.layers["w"].clone());
        }
    }
    out.push(c.layers["g"].clone());
    out
}

/// 그 방식에서 그 키의 들어오는 것 — 기본의 자료와 층의 기록·위키는 역할 지침 파일(켜기가 깔던 글 그대로).
fn desc_of(method: &str, s: &Skel) -> String {
    match (method, s.0.as_str()) {
        (BASIC, "m") => MATERIAL_RULES.trim().to_string(),
        (_, "r") => RECORD_RULES.trim().to_string(),
        (_, "w") => WIKI_RULES.trim().to_string(),
        _ => s.4.clone(),
    }
}

/// 옛 폴더의 새 자리 제안 — 같은 키 → 그 키, SAME 표 → 그 키, 위키 → 새 위키 자리, 그 밖 → 이전 구조.
fn suggest(old_key: &str, is_wiki: bool, base: &str, eff: &[Skel]) -> String {
    let has = |k: &str| eff.iter().any(|s| s.0 == k);
    if has(old_key) {
        return old_key.into();
    }
    if is_wiki {
        if let Some(w) = eff.iter().find(|s| s.2 == "wiki") {
            return w.0.clone();
        }
    }
    match catalog().same.get(old_key).and_then(|m| m.get(base)) {
        Some(k) if has(k) => k.clone(),
        _ => ARCHIVE.into(),
    }
}

fn role_of(conn: &Connection, id: &str) -> AppResult<Option<String>> {
    conn.query_row("SELECT auto_role FROM folders WHERE id=?1", [id], |r| r.get(0)).map_err(dberr)
}

/// 바꾸기 대화의 줄 — 지금 골격 폴더마다 새 자리 제안.
pub fn preview(conn: &Connection, ws: &str, method: &str) -> AppResult<MethodPreview> {
    let m = method_def(conn, ws, method)?;
    let st = state(conn, ws)?;
    let had_wiki = st.folders.values().any(|id| role_of(conn, id).ok().flatten().as_deref() == Some("wiki"));
    let eff = effective(method, &m, had_wiki);
    let mut out = vec![];
    for (key, id) in &st.folders {
        let (name, role): (String, Option<String>) = conn.query_row("SELECT name, auto_role FROM folders WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?;
        let wiki = role.as_deref() == Some("wiki");
        out.push(MapRow { folder_id: id.clone(), name, key: key.clone(), suggested: suggest(key, wiki, base_of(method, &m), &eff), fixed: wiki || key == "g" || key == "r" });
    }
    // 카드 — apply ⑦ 과 같은 규칙(old_groups): 옛 방식 카드는 끄고, 새 방식 카드는 만들고, 기본으로 오면 내장 분류를 켠다. 나머지는 손대지 않는다.
    let all = groups::list(conn, ws)?;
    let olds = old_groups(conn, ws, &st)?;
    let basics = if method == BASIC { basic_groups(conn, ws)? } else { vec![] };
    let cards_stop = all.iter().filter(|g| g.enabled && olds.contains(&g.id) && !basics.contains(&g.id)).map(|g| g.name.clone()).collect();
    let cards_keep = all.iter().filter(|g| g.enabled && !olds.contains(&g.id) && !basics.contains(&g.id)).map(|g| g.name.clone()).collect();
    let def_names = m.defs.iter().filter_map(|d| d.get("name").and_then(Value::as_str).map(str::to_string));
    let cards_new = m.cards.iter().map(|c| c.name.clone()).chain(def_names).chain(all.iter().filter(|g| !g.enabled && basics.contains(&g.id)).map(|g| g.name.clone())).collect();
    Ok(MethodPreview { rows: out, cards_new, cards_stop, cards_keep })
}

/// 이 바꾸기가 끌 옛 방식 카드 — 기본이면 내장 분류 그룹, 아니면 그 방식이 만든 그룹. preview 와 apply 가 같이 쓴다.
fn old_groups(conn: &Connection, ws: &str, st: &MethodState) -> AppResult<Vec<String>> {
    if st.method == BASIC {
        basic_groups(conn, ws)
    } else {
        Ok(st.groups.clone())
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct FolderSnap {
    id: String,
    name: String,
    rules: Option<String>,
    auto_role: Option<String>,
    parent_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct UndoRec {
    method: String,
    before: Option<String>,
    folders: Vec<FolderSnap>,
    created_folders: Vec<String>,
    created_groups: Vec<String>,
    group_enabled: Vec<(String, bool)>,
    /// (노트, 원래 폴더) — 여러 옛 폴더가 한 자리로 짝지어져 옮긴 노트.
    moved_notes: Vec<(String, String)>,
    /// 이 바꾸기가 만든 지침 노트 — 되돌리면 휴지통으로.
    #[serde(default)]
    created_notes: Vec<String>,
}

/// 지침 노트에 그 단계가 읽을 칸을 다는 유형(레지스트리 `config_fields` 에 `guide_note_id` 가 있는 것).
fn takes_guide(kind: &str) -> bool {
    super::registry::kind(kind).is_some_and(|k| k.config_fields.contains(&"guide_note_id"))
}

/// 방식 지침 노트(M4 — "지침 한 곳") — 지침 폴더 안 한 장, 동작 지침마다 섹션(섹션 이름 = 동작, 본문 = 지침). 같은 제목이 이미 있으면 그 노트(내가 고친 글 그대로).
/// `carry` = 앞 방식 지침 노트에서 내가 고친 동작 섹션(앞 방식 글과 다른 것) — 같은 이름이면 새 글을 내 글로, 없는 이름이면 덧붙인다. 반환: (노트 id, 새로 만들었나).
fn ensure_guide_note(tx: &rusqlite::Transaction<'_>, gfolder: &str, method: &str, m: &Method, carry: &[(String, String)], now: &str) -> AppResult<(String, bool)> {
    let title = if method == BASIC { crate::repo::automation::def::GUIDE_NOTE_TITLE.to_string() } else { format!("{} 지침", m.name) };
    if let Some(id) = tx.query_row("SELECT id FROM notes WHERE folder_id=?1 AND title=?2 AND deleted_at IS NULL LIMIT 1", params![gfolder, title], |r| r.get::<_, String>(0)).optional().map_err(dberr)? {
        return Ok((id, false));
    }
    let intro = if method == BASIC { crate::repo::automation::def::GUIDE_NOTE_BODY.to_string() } else { format!("{} — {}

동작마다 아래 섹션이 그 동작의 지침이다. 카드에서 정한 칸(폴더·조건·둘 곳)이 이 글보다 앞선다.", m.name, m.what) };
    // 노트 생성 한 경로(날짜 행·출처·FTS) — 첫 섹션 = 소개, 그 뒤 동작마다 섹션.
    let id = crate::repo::ai::plan_apply::create_plan_note_tx(tx, gfolder, Some(&title), &intro, now)?;
    // 슬롯(PLAN-2026-11-19-slots): 첫 섹션 = `intro`, 동작 섹션 = `act:<처음 이름>` — 주인 NULL(AI 는 읽기만). 사람이 섹션 이름을 바꾸거나 순서를 옮겨도 정체성이 남는다.
    let first: String = tx.query_row("SELECT id FROM sections WHERE note_id=?1 ORDER BY position LIMIT 1", [&id], |r| r.get(0)).map_err(dberr)?;
    super::slot::claim(tx, &first, "intro", None)?;
    let mut acts: Vec<(String, String)> = m.acts.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    for (name, body) in carry {
        match acts.iter_mut().find(|(k, _)| k == name) {
            Some(slot) => slot.1 = body.clone(),
            None => acts.push((name.clone(), body.clone())),
        }
    }
    for (i, (name, body)) in acts.into_iter().enumerate() {
        let sid = crate::util::new_id();
        tx.execute("INSERT INTO sections(id, note_id, name, body_md, position, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![sid, id, name, body, i as i64 + 1, now]).map_err(dberr)?;
        super::slot::claim(tx, &sid, &format!("act:{name}"), None)?;
    }
    crate::repo::fts::fts_upsert(tx, &id)?;
    Ok((id, true))
}

/// 지침 노트의 동작 섹션들 (동작 이름, 본문) — 위치·섹션 이름이 아니라 슬롯 키(`act:<처음 이름>`)로 고른다(순서를 옮기거나 이름을 바꿔도 안전).
/// 슬롯이 하나라도 있는 노트면 `act:*` 슬롯 + 슬롯 없는 섹션(사람이 더한 칸 — 이름 그대로, Q3)이고 `intro` 는 뺀다.
/// 슬롯이 아예 없는 옛 지침 노트는 옛 규칙(첫 섹션 빼고 전부, 이름 = 섹션 이름) 그대로 — ponytail: 옛 노트를 한 번 받아들여(claim) 슬롯을 달 수도 있지만 위치로 intro 를 짐작해야 해서 안 한다.
fn guide_acts(conn: &Connection, guide: &str) -> AppResult<Vec<(String, String)>> {
    let slotted: i64 = conn.query_row("SELECT COUNT(*) FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 AND (r.role='intro' OR r.role LIKE 'act:%')", [guide], |r| r.get(0)).map_err(dberr)?;
    let sql = if slotted == 0 {
        "SELECT name, body_md FROM sections WHERE note_id=?1 AND position>0 ORDER BY position"
    } else {
        "SELECT COALESCE(substr(r.role, 5), s.name), s.body_md FROM sections s LEFT JOIN automation_section_roles r ON r.section_id=s.id
         WHERE s.note_id=?1 AND (r.role IS NULL OR r.role LIKE 'act:%') ORDER BY s.position"
    };
    let mut stmt = conn.prepare(sql).map_err(dberr)?;
    let rows = stmt.query_map([guide], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 앞 방식 지침 노트의 섹션 중 내가 고친 것 — 그 방식 동작 지침 글과 다르거나 그 방식에 없는 이름(소개 제외).
fn edited_acts(tx: &Connection, guide: &str, m: &Method) -> AppResult<Vec<(String, String)>> {
    let acts = &m.acts;
    Ok(guide_acts(tx, guide)?.into_iter().filter(|(n, b)| acts.get(n).map(|t| t.trim()) != Some(b.trim()) && !b.trim().is_empty()).collect())
}

fn subtree(conn: &Connection, bundle: &str) -> AppResult<Vec<FolderSnap>> {
    let mut stmt = conn
        .prepare(
            "SELECT f.id, f.name, f.rules, f.auto_role, f.parent_id FROM folders f LEFT JOIN folders p ON p.id = f.parent_id
             WHERE f.parent_id = ?1 OR p.parent_id = ?1 ORDER BY f.position, f.created_at",
        )
        .map_err(dberr)?;
    let rows = stmt
        .query_map([bundle], |r| Ok(FolderSnap { id: r.get(0)?, name: r.get(1)?, rules: r.get(2)?, auto_role: r.get(3)?, parent_id: r.get(4)? }))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(rows)
}

/// 엔진이 묶음 구조를 직접 고친다(같은 트랜잭션) — 저장소 잠금(`guard_brain_bundle`)은 사람 경로의 규칙이고, 깊이 불변식은 트리거가 그대로 지킨다.
fn set_row(conn: &Connection, id: &str, name: &str, rules: Option<&str>, role: Option<&str>, now: &str) -> AppResult<()> {
    conn.execute("UPDATE folders SET name=?1, rules=?2, auto_role=?3, updated_at=?4 WHERE id=?5", params![name, rules, role, now, id]).map_err(dberr)?;
    Ok(())
}

fn set_parent_raw(conn: &Connection, id: &str, parent: Option<&str>, now: &str) -> AppResult<()> {
    conn.execute("UPDATE folders SET parent_id=?1, updated_at=?2 WHERE id=?3", params![parent, now, id]).map_err(dberr)?;
    Ok(())
}

fn new_folder(conn: &Connection, ws: &str, name: &str, rules: Option<&str>, role: Option<&str>, parent: &str, now: &str) -> AppResult<String> {
    let id = folders::create(conn, name, Some(ws.to_string()), None, None, None, None)?.id;
    set_row(conn, &id, name, rules, role, now)?;
    set_parent_raw(conn, &id, Some(parent), now)?;
    Ok(id)
}

fn children(conn: &Connection, id: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT id FROM folders WHERE parent_id=?1 ORDER BY position, created_at").map_err(dberr)?;
    let rows = stmt.query_map([id], |r| r.get(0)).map_err(dberr)?.collect::<Result<Vec<String>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 기본 방식의 카드 = 내장 기본 세트의 분류 그룹(머리 단계 `builtin_key='tidy'`).
fn basic_groups(conn: &Connection, ws: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT DISTINCT group_id FROM automations WHERE workspace_id=?1 AND builtin_key='tidy' AND group_id IS NOT NULL").map_err(dberr)?;
    let rows = stmt.query_map([ws], |r| r.get(0)).map_err(dberr)?.collect::<Result<Vec<String>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 받은편지함 '임시' 같은 상태 — 이름이 같은 노트북 상태가 있으면 그것, 없으면 만든다. 반환: 상태 키(= 상태 id).
fn ensure_status(conn: &Connection, ws: &str, name: &str, now: &str) -> AppResult<String> {
    if let Some(id) = conn.query_row("SELECT id FROM workspace_statuses WHERE workspace_id=?1 AND name=?2 COLLATE NOCASE", params![ws, name], |r| r.get(0)).optional().map_err(dberr)? {
        return Ok(id);
    }
    let id = crate::util::new_id();
    let pos: i64 = conn.query_row("SELECT COALESCE(MAX(position)+1, 0) FROM workspace_statuses WHERE workspace_id=?1", [ws], |r| r.get(0)).map_err(dberr)?;
    conn.execute("INSERT INTO workspace_statuses(id, workspace_id, name, position, created_at) VALUES (?1,?2,?3,?4,?5)", params![id, ws, name, pos, now]).map_err(dberr)?;
    Ok(id)
}

/// 카드 하나 — 새 그룹 + 틀 저장(동사·주어·둘 곳·덧붙일 말) + 조건·받은편지함 남김 칸. 반환: 그룹 id.
fn make_card(conn: &Connection, ws: &str, card: &Card, keys: &BTreeMap<String, String>, cls: &[String], keep: Option<&str>, guide: Option<&str>, now: &str) -> AppResult<String> {
    use super::card_save::{save_frame, FrameIn, FrameStepIn, FrameWhen};
    let mut trig = card.when.clone();
    let kind = trig.as_object_mut().and_then(|m| m.remove("kind")).and_then(|v| v.as_str().map(str::to_string)).unwrap_or_else(|| "manual".into());
    if let Some(f) = trig.get("folder").and_then(Value::as_str).and_then(|k| keys.get(k)).cloned() {
        trig["folder"] = json!(f);
    }
    if kind == "repeat" {
        trig.as_object_mut().map(|m| m.entry("quiet").or_insert(json!(false)));
    }
    let gid = groups::save_group(conn, &groups::GroupInput { workspace_id: ws.into(), group_id: None, name: card.name.clone(), trigger_kind: kind.clone(), trigger: json!({}), enabled: true, rules: None }, now)?;
    let refs = |list: &[String]| -> Vec<String> {
        list.iter()
            .flat_map(|k| match k.as_str() {
                "@inbox" => vec!["r:source".to_string()],
                "@cls" => cls.iter().map(|id| format!("f:{id}")).collect(),
                k => keys.get(k).map(|id| vec![format!("f:{id}")]).unwrap_or_default(),
            })
            .collect()
    };
    let steps: Vec<FrameStepIn> = card
        .steps
        .iter()
        .map(|s| FrameStepIn {
            verb: Some(s.verb.clone()),
            folders: (!s.from.is_empty()).then(|| refs(&s.from)),
            dests: (!s.to.is_empty()).then(|| refs(&s.to)),
            memo: (!s.memo.is_empty()).then(|| s.memo.clone()),
            input: s.input.clone(),
            ..Default::default()
        })
        .collect();
    let d = save_frame(conn, &FrameIn { group_id: gid.clone(), when: Some(FrameWhen { trigger_kind: kind, trigger: trig }), steps, notify: None }, now)?;
    // 틀이 다루지 않는 칸 — 조건(`scope.conds`)과 받은편지함 남김 상태(`config.inbox_keep_status`). 저장 관문(`def::save_in`)을 그대로 지난다.
    for (row, s) in d.step_rows.iter().zip(card.steps.iter()) {
        let conds: Vec<Value> = s
            .conds
            .iter()
            .map(|c| {
                let mut c = c.clone();
                if c.get("value").and_then(Value::as_str) == Some("@keep") {
                    c["value"] = json!(keep.unwrap_or_default());
                }
                c
            })
            .collect();
        let keep_here = card.inbox_keep && s.verb == "tidy" && keep.is_some();
        let guide_here = guide.filter(|_| takes_guide(&row.kind));
        if conds.is_empty() && !keep_here && guide_here.is_none() {
            continue;
        }
        let mut scope = row.scope.clone();
        if !conds.is_empty() {
            scope["conds"] = json!(conds);
        }
        let mut config = row.config.clone();
        if keep_here {
            config["inbox_keep_status"] = json!(keep);
        }
        if let Some(g) = guide_here {
            // 방식 지침 노트 — 분류·옮기기·태그도 읽는다(M4). 카드 칸이 [고정 조건]으로 앞선다(프롬프트 쪽 `run::guide_block`).
            config["guide_note_id"] = json!(g);
        }
        let inp = crate::repo::automation::def::SaveInput {
            workspace_id: ws.into(),
            id: Some(row.id.clone()),
            kind: row.kind.clone(),
            name: row.name.clone(),
            instruction: row.instruction.clone(),
            condition: row.condition.clone(),
            trigger_kind: row.trigger_kind.clone(),
            trigger: row.trigger.clone(),
            scope,
            result: row.result.clone(),
            config,
            grade_overrides: row.grade_overrides.clone(),
            rank: row.rank,
            model: None,
        };
        crate::repo::automation::def::save_in(conn, &inp, &crate::repo::automation::def::Placement { group_id: Some(gid.clone()), step_no: None, input_source: None }, now)?;
    }
    Ok(gid)
}

/// 지침 한 곳(M4) — 묶음 안 지침 폴더(성격 guide)를 보장하고, 묶음 바로 아래 놓인 기본 지침 노트(`위키 운영 지침`, 켜기·기본값 업그레이드가 만든다)를 그리로 옮긴다.
/// 켜기와 부팅 맞춤이 지난다(방식을 한 번도 안 바꾼 "기본" 노트북도 지침 폴더를 갖게). 반환: 무엇이든 바꿨나.
pub fn fit_guide_folder(conn: &Connection, ws: &str) -> AppResult<bool> {
    let Some(bundle) = bundle_of(conn, ws) else { return Ok(false) };
    // V128 전 스키마에는 성격 값이 없다 — 건너뛴다(부팅 맞춤이 마이그레이션 뒤 다시 본다).
    let natures: bool = conn.query_row("SELECT instr(sql, 'guide') > 0 FROM sqlite_master WHERE type='table' AND name='folders'", [], |r| r.get(0)).map_err(dberr)?;
    if !natures {
        return Ok(false);
    }
    let now = crate::util::now_iso();
    let mut changed = false;
    let g = match bundle_children(conn, &bundle)?.into_iter().find(|(_, r)| r.as_deref() == Some("guide")) {
        Some((id, _)) => id,
        None => {
            let l = &catalog().layers["g"];
            changed = true;
            new_folder(conn, ws, &l.1, Some(&l.4), Some("guide"), &bundle, &now)?
        }
    };
    let moved = conn
        .execute("UPDATE notes SET folder_id=?1, updated_at=?2 WHERE folder_id=?3 AND title=?4 AND deleted_at IS NULL", params![g, now, bundle, crate::repo::automation::def::GUIDE_NOTE_TITLE])
        .map_err(dberr)?;
    Ok(changed || moved > 0)
}

/// 부팅 맞춤 — 묶음이 있는 노트북마다 [`fit_guide_folder`]. 반환: 맞춘 노트북 수.
pub fn fit_guide_all(conn: &Connection) -> AppResult<usize> {
    let notebooks: Vec<String> = {
        let mut stmt = conn.prepare("SELECT workspace_id FROM workspace_settings WHERE key='brain_folder_id' AND value<>'\"\"'").map_err(dberr)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
        rows
    };
    let mut n = 0;
    for ws in notebooks {
        // 부팅 경로의 연결은 공유(&) 라 new_unchecked — 이 시점엔 다른 트랜잭션이 열려 있지 않다(`brain::fit_legacy_bundles` 와 같다).
        let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(dberr)?;
        if fit_guide_folder(&tx, &ws)? {
            n += 1;
        }
        tx.commit().map_err(dberr)?;
    }
    Ok(n)
}

/// 방식 바꾸기 — 위 모듈 주석. `map` = 옛 폴더 id → 새 골격 키 | "archive"(빠진 폴더는 제안대로).
pub fn apply(conn: &mut Connection, ws: &str, method: &str, map: &HashMap<String, String>, keep_acts: bool) -> AppResult<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
    let tmpl = &method_def(&tx, ws, method)?;
    let now = crate::util::now_iso();
    let bundle = bundle_of(&tx, ws).ok_or_else(|| AppError::Validation("brain_method_no_bundle: turn the Second Brain on first".into()))?;
    let st = state(&tx, ws)?;
    // 같은 방식은 새 판일 때만 다시 적용(P3 — "업데이트 있음 → 다시 적용"). 옛 카드는 끄고 새 판 카드를 만든다(되돌리기 가능).
    // ponytail: 다시 적용할 땐 옛 판 설명을 모른다 — 옛 판 그대로인 들어오는 것도 "내가 고친 것"으로 보고 남긴다. 판별이 필요해지면 판마다 설명을 싣는다.
    if st.method == method && st.version >= tmpl.version {
        return Ok(());
    }
    let old = &method_def(&tx, ws, &st.method)?;
    let snap = subtree(&tx, &bundle)?;
    let enabled_before: HashMap<String, bool> = groups::list(&tx, ws)?.into_iter().map(|g| (g.id, g.enabled)).collect();
    let had_wiki = st.folders.values().any(|id| role_of(&tx, id).ok().flatten().as_deref() == Some("wiki"));
    let eff = effective(method, tmpl, had_wiki);
    let old_eff = effective(&st.method, old, had_wiki);
    let old_desc = |key: &str| old_eff.iter().find(|s| s.0 == key).map(|s| desc_of(&st.method, s));

    // ① 옛 폴더 → 새 자리
    let mut assign: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new(); // 새 키 → [(옛 키, 옛 id)]
    let mut archived: Vec<String> = vec![];
    for (okey, oid) in &st.folders {
        let wiki = role_of(&tx, oid)?.as_deref() == Some("wiki");
        let fixed = wiki || okey == "g" || okey == "r";
        let target = match map.get(oid) {
            Some(t) if !fixed && (t == ARCHIVE || eff.iter().any(|s| &s.0 == t)) => t.clone(),
            Some(t) if !fixed => return Err(AppError::Validation(format!("brain_method_bad_target: {t}"))),
            _ => suggest(okey, wiki, base_of(method, tmpl), &eff),
        };
        if target == ARCHIVE {
            archived.push(oid.clone());
        } else {
            assign.entry(target).or_default().push((okey.clone(), oid.clone()));
        }
    }
    // ② 역할을 먼저 모두 푼다 — 위키 하나 인덱스가 바꾸는 도중에 걸리지 않게.
    for oid in st.folders.values() {
        tx.execute("UPDATE folders SET auto_role=NULL WHERE id=?1", [oid]).map_err(dberr)?;
    }
    // ③ 새 골격 — 짝이 있으면 그 행을 다시 쓰고, 없으면 만든다.
    let mut keys: BTreeMap<String, String> = BTreeMap::new();
    let mut created: Vec<String> = vec![];
    let mut moved_notes: Vec<(String, String)> = vec![];
    for s in &eff {
        let desc = desc_of(method, s);
        let rules_new = (!desc.trim().is_empty()).then_some(desc.as_str());
        let id = match assign.get(&s.0).and_then(|v| v.first()) {
            Some((okey, oid)) => {
                if tx.query_row("SELECT parent_id IS NOT ?1 FROM folders WHERE id=?2", params![bundle, oid], |r| r.get::<_, bool>(0)).map_err(dberr)? {
                    set_parent_raw(&tx, oid, Some(&bundle), &now)?;
                }
                let cur: Option<String> = tx.query_row("SELECT rules FROM folders WHERE id=?1", [oid], |r| r.get(0)).map_err(dberr)?;
                // 내가 고친 들어오는 것은 내 것(B3) — 옛 방식 설명 그대로일 때만 새 설명으로.
                let mine = cur.as_deref().map(str::trim).filter(|r| !r.is_empty()).filter(|r| old_desc(okey).as_deref().map(str::trim) != Some(*r));
                let rules = mine.map(str::to_string).or(rules_new.map(str::to_string));
                set_row(&tx, oid, &s.1, rules.as_deref(), Some(&s.2), &now)?;
                oid.clone()
            }
            None => {
                let id = new_folder(&tx, ws, &s.1, rules_new, Some(&s.2), &bundle, &now)?;
                created.push(id.clone());
                id
            }
        };
        keys.insert(s.0.clone(), id.clone());
        // 같은 자리로 짝지어진 나머지 옛 폴더 — 노트는 이 폴더로, 하위 폴더는 받을 수 있으면 이 폴더로, 빈 옛 폴더는 이전 구조로.
        for (_, extra) in assign.get(&s.0).map(|v| &v[1..]).unwrap_or(&[]) {
            let notes: Vec<String> = {
                let mut stmt = tx.prepare("SELECT id FROM notes WHERE folder_id=?1").map_err(dberr)?;
                let rows = stmt.query_map([extra], |r| r.get(0)).map_err(dberr)?.collect::<Result<Vec<String>, _>>().map_err(dberr)?;
                rows
            };
            for n in notes {
                tx.execute("UPDATE notes SET folder_id=?1, updated_at=?2 WHERE id=?3", params![id, now, n]).map_err(dberr)?;
                moved_notes.push((n, extra.clone()));
            }
            if matches!(s.2.as_str(), "work" | "material") {
                for k in children(&tx, extra)? {
                    set_parent_raw(&tx, &k, Some(&id), &now)?;
                }
            }
            archived.push(extra.clone());
        }
    }
    // ④ 이전 구조 · 옛 방식 — 짝 없는 옛 폴더(와 그 하위 폴더)를 보관 성격으로 그 아래에. 깊이 2 상한이라 하위 폴더는 옆으로 펼친다.
    if !archived.is_empty() {
        let bucket = new_folder(&tx, ws, &format!("이전 구조 · {}", old.name), Some("방식을 바꾸며 짝이 없던 폴더 — 지우지 않음"), Some(ARCHIVE), &bundle, &now)?;
        created.push(bucket.clone());
        for oid in &archived {
            for k in children(&tx, oid)? {
                tx.execute("UPDATE folders SET auto_role='archive' WHERE id=?1", [&k]).map_err(dberr)?;
                set_parent_raw(&tx, &k, Some(&bucket), &now)?;
            }
            tx.execute("UPDATE folders SET auto_role='archive' WHERE id=?1", [oid]).map_err(dberr)?;
            set_parent_raw(&tx, oid, Some(&bucket), &now)?;
        }
    }
    // ⑤ 방식의 기본 하위 폴더(없을 때만).
    for (pkey, name) in &tmpl.subs {
        let Some(p) = keys.get(pkey) else { continue };
        let exists = tx.query_row("SELECT 1 FROM folders WHERE parent_id=?1 AND name=?2", params![p, name], |_| Ok(())).optional().map_err(dberr)?.is_some();
        if !exists {
            let id = folders::create(&tx, name, Some(ws.to_string()), None, None, None, Some(p.clone()))?.id;
            created.push(id);
        }
    }
    // ⑥ 위키 포인터 — 위키 행은 다시 쓰이므로 대개 그대로다. 위키가 새로 생겼으면 가리킨다.
    if let Some(w) = eff.iter().find(|s| s.2 == "wiki").and_then(|s| keys.get(&s.0)) {
        if brain::notebook_string(&tx, ws, "wiki_folder_id").as_deref() != Some(w.as_str()) {
            put(&tx, ws, "wiki_folder_id", w)?;
        }
    }
    // ⑦ 카드 — 옛 방식 카드 끄기, 새 방식 카드 만들기(기본으로 돌아오면 내장 분류 그룹을 켠다).
    let old_groups = old_groups(&tx, ws, &st)?;
    // 되돌리기가 되돌릴 켜짐 = 이 바꾸기가 건드리는 그룹(끄는 옛 카드 + 기본으로 돌아올 때 켜는 내장 분류 그룹)뿐.
    let touched_groups: Vec<String> = old_groups.iter().cloned().chain(if method == BASIC { basic_groups(&tx, ws)? } else { vec![] }).collect();
    let group_enabled: Vec<(String, bool)> = touched_groups.iter().filter_map(|g| enabled_before.get(g).map(|on| (g.clone(), *on))).collect();
    for g in &old_groups {
        if groups::group_ws(&tx, g).is_ok() {
            groups::set_enabled(&tx, g, false)?;
        }
    }
    // 지침 한 곳(M4) — 지침 폴더의 방식 지침 노트. 내가 고친 동작 지침은 고르면 가져간다(B3).
    let carry = match (&st.guide, keep_acts) {
        (Some(g), true) if tx.query_row("SELECT 1 FROM notes WHERE id=?1 AND deleted_at IS NULL", [g], |_| Ok(())).is_ok() => edited_acts(&tx, g, old)?,
        _ => vec![],
    };
    let (guide, guide_new) = ensure_guide_note(&tx, &keys["g"], method, tmpl, &carry, &now)?;
    let created_notes: Vec<String> = if guide_new { vec![guide.clone()] } else { vec![] };
    let keep = match &tmpl.inbox_keep {
        Some(name) => Some(ensure_status(&tx, ws, name, &now)?),
        None => None,
    };
    let cls: Vec<String> = eff.iter().filter(|s| s.5 == 0 && !matches!(s.2.as_str(), "guide" | "record" | "wiki" | "archive")).filter_map(|s| keys.get(&s.0).cloned()).collect();
    let mut created_groups = vec![];
    for card in &tmpl.cards {
        created_groups.push(make_card(&tx, ws, card, &keys, &cls, keep.as_deref(), Some(&guide), &now)?);
    }
    // 내 방식의 카드(W3) — 토큰을 이 노트북의 새 폴더 id 로 바꿔 [설정 초기화]와 같은 길(card_save::reset)로 단계를 되살린다.
    if !tmpl.defs.is_empty() {
        let toks = tokens(&tx, &keys, &tmpl.subs, Some(&guide))?;
        for d in &tmpl.defs {
            created_groups.push(card_from_def(&tx, ws, d, &toks, &now)?);
        }
    }
    if method == BASIC {
        for g in basic_groups(&tx, ws)? {
            groups::set_enabled(&tx, &g, true)?;
        }
    }
    // [검사] — 통과하면 예약된다(제안 적용과 같은 길). 걸리면 검사 필요로 남는다(함정 11).
    for gid in &created_groups {
        let rep = crate::repo::automation::passed::check(&tx, gid, &now)?;
        if !rep.ok {
            let codes: Vec<&str> = rep.issues.iter().map(|i| i.code.as_str()).collect();
            crate::diag::warn("automation", "method_card_check_failed", format!("method {method} group {gid}: {}", codes.join(",")));
        }
    }
    // 카드 출처(P7) — automation_groups.preset_id·preset_version. 내장 = "builtin:<id>", 내 방식 = "user:<uuid>".
    let origin = if method.starts_with(USER) { method.to_string() } else { format!("builtin:{method}") };
    for gid in &created_groups {
        tx.execute("UPDATE automation_groups SET preset_id=?1, preset_version=?2 WHERE id=?3", params![origin, tmpl.version, gid]).map_err(dberr)?;
    }
    let undo = UndoRec { method: st.method.clone(), before: brain::notebook_string(&tx, ws, STATE_KEY), folders: snap, created_folders: created, created_groups: created_groups.clone(), group_enabled, moved_notes, created_notes };
    let next = MethodState { method: method.into(), folders: keys, groups: created_groups, guide: Some(guide), version: tmpl.version };
    put(&tx, ws, STATE_KEY, &serde_json::to_string(&next).unwrap_or_default())?;
    put(&tx, ws, UNDO_KEY, &serde_json::to_string(&undo).unwrap_or_default())?;
    tx.commit().map_err(dberr)
}

/// 묶음 폴더 id ↔ 토큰 — 골격 키 `⟪k:키⟫`, 하위 폴더 `⟪s:번호⟫`(subs 순서), 지침 노트 `⟪guide⟫`. 반환: (id, 토큰) 목록.
/// ponytail: 문자열 치환 — id 는 uuid 라 겹치지 않는다. 카드가 묶음 밖 폴더·노트를 가리키면 그 id 그대로 남는다(같은 노트북 안이라 유효, P2).
fn tokens(conn: &Connection, keys: &BTreeMap<String, String>, subs: &[(String, String)], guide: Option<&str>) -> AppResult<Vec<(String, String)>> {
    let mut out: Vec<(String, String)> = keys.iter().map(|(k, id)| (id.clone(), format!("⟪k:{k}⟫"))).collect();
    for (i, (pkey, name)) in subs.iter().enumerate() {
        let Some(p) = keys.get(pkey) else { continue };
        if let Some(id) = conn.query_row("SELECT id FROM folders WHERE parent_id=?1 AND name=?2", params![p, name], |r| r.get::<_, String>(0)).optional().map_err(dberr)? {
            out.push((id, format!("⟪s:{i}⟫")));
        }
    }
    if let Some(g) = guide {
        out.push((g.to_string(), "⟪guide⟫".into()));
    }
    Ok(out)
}

/// 카드 하나를 정의에서 — 새 그룹(켜짐) + 기본 모양 = 이 정의 + [설정 초기화](`card_save::reset`)로 단계. 검사는 부르는 쪽. 반환: 그룹 id.
fn card_from_def(conn: &Connection, ws: &str, d: &Value, toks: &[(String, String)], now: &str) -> AppResult<String> {
    let mut raw = d.get("def").map(Value::to_string).unwrap_or_else(|| "{}".into());
    for (id, tok) in toks {
        raw = raw.replace(tok.as_str(), id);
    }
    let def: Value = serde_json::from_str(&raw).map_err(|e| AppError::Validation(format!("brain_preset_bad_body: {e}")))?;
    let name = d.get("name").and_then(Value::as_str).unwrap_or("카드").to_string();
    let tk = def.get("trigger_kind").and_then(Value::as_str).unwrap_or("manual").to_string();
    let gid = groups::save_group(conn, &groups::GroupInput { workspace_id: ws.into(), group_id: None, name, trigger_kind: tk, trigger: def.get("trigger").cloned().unwrap_or_else(|| json!({})), enabled: true, rules: None }, now)?;
    conn.execute("UPDATE automation_groups SET default_def=?2 WHERE id=?1", params![gid, def.to_string()]).map_err(dberr)?;
    super::card_save::reset(conn, &gid, now)?;
    Ok(gid)
}

/// [복제해서 고치기]·[지금 구성을 방식으로 저장](P4) — 지금 구성을 내 방식으로 남긴다. 구조는 이미 그 모양이라 바꾸기(apply)를 돌지 않고
/// 방식 상태의 id 만 바꾼다(폴더·카드·지침 노트 그대로, 되돌리기 기록 없음). 지금이 내장이면 새 내 방식(`name`), 내 방식이면 그 방식을 덮어쓴다.
/// `use_line` = 사용법 「하기」 줄 — 내장 줄은 프런트 i18n 에 있어 화면이 넘긴다(없으면 지금 방식의 줄). 반환: 방식 id("user:<uuid>").
/// ponytail: 기본(basic)은 막는다 — 기본의 카드는 내장 분류 그룹(코드 정의)이라 카드로 담을 수 없다. 필요해지면 기본 골격만 담는 길을 더한다.
pub fn save_preset(conn: &mut Connection, ws: &str, name: Option<&str>, use_line: Option<&str>) -> AppResult<String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
    let now = crate::util::now_iso();
    let mut st = state(&tx, ws)?;
    if st.method == BASIC {
        return Err(AppError::Validation("brain_preset_basic: switch to a method first".into()));
    }
    let cur = method_def(&tx, ws, &st.method)?;
    let base = base_of(&st.method, &cur).to_string();
    // 골격 — 방식의 칸마다 지금 폴더(이름·성격·들어오는 것). 층(기록·위키 층·지침)은 effective 가 다시 붙인다.
    let mut skel = vec![];
    for s in &cur.skel {
        let Some(id) = st.folders.get(&s.0) else { continue };
        let (name, role, rules): (String, Option<String>, Option<String>) = tx.query_row("SELECT name, auto_role, rules FROM folders WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(dberr)?;
        skel.push(Skel(s.0.clone(), name, role.unwrap_or_else(|| s.2.clone()), s.3, rules.unwrap_or_default(), s.5));
    }
    let mut subs = vec![];
    for s in &skel {
        for k in children(&tx, &st.folders[&s.0])? {
            let n: String = tx.query_row("SELECT name FROM folders WHERE id=?1", [&k], |r| r.get(0)).map_err(dberr)?;
            subs.push((s.0.clone(), n));
        }
    }
    let acts: BTreeMap<String, String> = match &st.guide {
        Some(g) => guide_acts(&tx, g)?.into_iter().collect(),
        None => cur.acts.clone(),
    };
    let toks = tokens(&tx, &st.folders, &subs, st.guide.as_deref())?;
    let mut defs = vec![];
    for g in groups::list(&tx, ws)?.into_iter().filter(|g| st.groups.contains(&g.id)) {
        let mut live = crate::repo::automation::passed::live_def(&tx, &g.id)?;
        live.as_object_mut().map(|o| o.remove("guides")); // 지침 글은 방식이 자기 자리(동작 섹션)에 따로 담는다 — 두 벌 저장하지 않는다
        let mut raw = live.to_string();
        for (id, tok) in &toks {
            raw = raw.replace(id.as_str(), tok);
        }
        let mut def: Value = serde_json::from_str(&raw).map_err(|e| AppError::Validation(format!("brain_preset_bad_body: {e}")))?;
        for step in def["steps"].as_array_mut().into_iter().flatten() {
            step.as_object_mut().map(|o| o.remove("id")); // 단계 행 id = 이 노트북의 상태 — 적용하면 새 행
        }
        defs.push(json!({ "name": g.name, "def": def }));
    }
    let user = st.method.strip_prefix(USER).map(str::to_string);
    let pname = match (&user, name.map(str::trim).filter(|n| !n.is_empty())) {
        (_, Some(n)) => n.to_string(),
        (Some(_), None) => cur.name.clone(),
        (None, None) => format!("{} 사본", cur.name),
    };
    let body = Method { name: pname.clone(), version: cur.version, what: cur.what.clone(), skel, subs, acts, cards: vec![], inbox_keep: cur.inbox_keep.clone(), base: Some(base.clone()), use_line: use_line.map(|u| u.trim().to_string()).unwrap_or_else(|| cur.use_line.clone()), defs };
    let body_json = serde_json::to_string(&body).map_err(|e| AppError::Io(e.to_string()))?;
    let pid = match user {
        Some(pid) => {
            tx.execute("UPDATE brain_presets SET name=?1, body_json=?2, updated_at=?3 WHERE id=?4 AND workspace_id=?5", params![pname, body_json, now, pid, ws]).map_err(dberr)?;
            pid
        }
        None => {
            let pid = crate::util::new_id();
            tx.execute(
                "INSERT INTO brain_presets(id, workspace_id, name, base_id, base_version, body_json, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?7)",
                params![pid, ws, pname, base, cur.version, body_json, now],
            )
            .map_err(dberr)?;
            pid
        }
    };
    st.method = format!("{USER}{pid}");
    put(&tx, ws, STATE_KEY, &serde_json::to_string(&st).unwrap_or_default())?;
    tx.commit().map_err(dberr)?;
    Ok(st.method)
}

/// 내 방식 지우기 — 지금 방식이거나 되돌리기가 돌아갈 방식이면 막는다(상태가 허공을 가리키지 않게).
pub fn delete_preset(conn: &Connection, ws: &str, method: &str) -> AppResult<()> {
    method_def(conn, ws, method)?;
    let pid = method.strip_prefix(USER).ok_or_else(|| AppError::Validation(format!("brain_preset_builtin: {method}")))?;
    let inf = info(conn, ws)?;
    if inf.method == method || inf.undo.as_deref() == Some(method) {
        return Err(AppError::Validation("brain_preset_in_use: switch away (and past its undo) first".into()));
    }
    conn.execute("DELETE FROM brain_presets WHERE id=?1 AND workspace_id=?2", params![pid, ws]).map_err(dberr)?;
    Ok(())
}

/// 마지막 바꾸기를 되돌린다 — 위 모듈 주석. 되돌릴 것이 없으면 VALIDATION.
pub fn undo(conn: &mut Connection, ws: &str) -> AppResult<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
    let rec: UndoRec = get_json(&tx, ws, UNDO_KEY).ok_or_else(|| AppError::Validation("brain_method_no_undo".into()))?;
    let now = crate::util::now_iso();
    for g in &rec.created_groups {
        if groups::group_ws(&tx, g).is_ok() {
            groups::delete_group(&tx, g)?;
        }
    }
    for (g, on) in &rec.group_enabled {
        if groups::group_ws(&tx, g).is_ok() {
            groups::set_enabled(&tx, g, *on)?;
        }
    }
    for n in &rec.created_notes {
        // 바꾸기가 만든 지침 노트 — 지우지 않고 휴지통으로(사람이 그 사이 고쳤을 수 있다).
        tx.execute("UPDATE notes SET deleted_at=?1 WHERE id=?2 AND deleted_at IS NULL", params![now, n]).map_err(dberr)?;
    }
    for (note, folder) in &rec.moved_notes {
        tx.execute("UPDATE notes SET folder_id=?1, updated_at=?2 WHERE id=?3 AND EXISTS (SELECT 1 FROM folders WHERE id=?1)", params![folder, now, note]).map_err(dberr)?;
    }
    // 풀기 → 되살리기 → 부모 잇기(부모부터). 새로 만든 폴더 밑의 폴더도 같이 푼다(지울 수 있게).
    let touched: Vec<&str> = rec.folders.iter().map(|f| f.id.as_str()).chain(rec.created_folders.iter().map(String::as_str)).collect();
    for id in &touched {
        tx.execute("UPDATE folders SET parent_id=NULL, auto_role=NULL WHERE parent_id=?1 OR id=?1", [id]).map_err(dberr)?;
    }
    for f in &rec.folders {
        tx.execute("UPDATE folders SET name=?1, rules=?2, auto_role=?3, updated_at=?4 WHERE id=?5", params![f.name, f.rules, f.auto_role, now, f.id]).map_err(dberr)?;
    }
    let depth1: Vec<&FolderSnap> = rec.folders.iter().filter(|f| !rec.folders.iter().any(|p| Some(&p.id) == f.parent_id.as_ref())).collect();
    for f in depth1.iter().copied().chain(rec.folders.iter().filter(|f| rec.folders.iter().any(|p| Some(&p.id) == f.parent_id.as_ref()))) {
        set_parent_raw(&tx, &f.id, f.parent_id.as_deref(), &now)?;
    }
    for id in &rec.created_folders {
        let empty = tx.query_row("SELECT NOT EXISTS (SELECT 1 FROM notes WHERE folder_id=?1) AND NOT EXISTS (SELECT 1 FROM folders WHERE parent_id=?1)", [id], |r| r.get::<_, bool>(0)).map_err(dberr)?;
        if empty {
            tx.execute("DELETE FROM folders WHERE id=?1", [id]).map_err(dberr)?;
        } else {
            crate::diag::warn("automation", "method_undo_kept_folder", format!("folder {id}: notes arrived after the switch — kept at top level"));
        }
    }
    match &rec.before {
        Some(s) => put(&tx, ws, STATE_KEY, s)?,
        None => {
            tx.execute("DELETE FROM workspace_settings WHERE workspace_id=?1 AND key=?2", params![ws, STATE_KEY]).map_err(dberr)?;
        }
    }
    tx.execute("DELETE FROM workspace_settings WHERE workspace_id=?1 AND key=?2", params![ws, UNDO_KEY]).map_err(dberr)?;
    tx.commit().map_err(dberr)
}

#[cfg(test)]
#[path = "methods_tests.rs"]
mod tests;
