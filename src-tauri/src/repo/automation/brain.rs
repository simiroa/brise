// repo/automation/brain.rs — 세컨드 브레인 켜기·끄기·상태(PLAN-2026-10-28-second-brain-M1 §2 W3).
//
// 켜기 = **한 트랜잭션**: 원천·자료·기록·위키 역할 폴더(없는 것만 만든다) + rules 템플릿 + 위키 포인터와 목차 노트 + 정의 두 개.
// 멱등이다 — 두 번 켜도 폴더는 한 벌이고, 끈 뒤 다시 켜면 기존 폴더를 쓴다. 끄기는 정의의 켜짐 칸만 내린다.
// 기기 설정 `brain_enabled`(워커 관문)는 여기서 쓰지 않는다 — 호출한 화면이 성공한 뒤 낙관적 갱신으로 쓴다(함정 9).
use super::def;
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::{folders, settings};
use crate::util::now_iso;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;

const MATERIAL_RULES: &str = include_str!("../../../../specs/ai/prompts/automation/roles/material.md");
const RECORD_RULES: &str = include_str!("../../../../specs/ai/prompts/automation/roles/record.md");
const WIKI_RULES: &str = include_str!("../../../../specs/ai/prompts/automation/roles/wiki.md");

/// 새로 만드는 역할 폴더 이름 — 데이터라 번역하지 않는다(사용자가 바꿀 수 있다). 목차 노트 제목도 같다.
const MATERIAL_NAME: &str = "자료";
const RECORD_NAME: &str = "기록";
const WIKI_NAME: &str = "위키";
/// 자료·기록·위키를 한데 담는 묶음 폴더(역할도 지침도 없는 일반 폴더 — PLAN-2026-10-29-subfolders 0-3). 원천(받은편지함)은 안에 넣지 않는다.
const BRAIN_FOLDER_NAME: &str = "세컨드 브레인";
const INDEX_NOTE_TITLE: &str = "목차";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BrainEnableResult {
    pub wiki_folder_id: String,
    pub wiki_index_note_id: String,
    /// 이번 호출이 **새로 만든** 폴더 id(재호출이면 비어 있다).
    pub created_folder_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BrainStatus {
    /// 이 노트북의 정의가 켜져 있는가(`brain_enable` 이 올리고 `brain_disable` 이 내린다).
    pub enabled: bool,
    pub wiki_folder_id: Option<String>,
    pub wiki_index_note_id: Option<String>,
    pub last_tidy_at: Option<String>,
    /// 원천 폴더에서 아직 정돈하지 않은 노트 수(원장에 없는 것).
    pub pending: i64,
    /// 위키 폴더의 주제 노트 수(목차 노트 제외).
    pub topics: i64,
    /// 오늘 **이 기기 전체(모든 노트북 합계)** 의 자동화 모델 호출 수와 하루 상한(기기 설정 `brain_daily_call_cap`) — 상한 판정과 같은 값(L1 ⓔ).
    pub calls_today: i64,
    pub call_cap: i64,
    /// 최근 14일 정돈한 노트 하나에 든 원격 호출 — 분류(`brain:classify`) + 위키 쓰기(`brain:knowledge`) 호출 ÷ 정돈이 처리한 노트(기기 전체). 분류는 여러 노트를 한 호출에
    /// 실으므로 1보다 작을 수 있다. 기록이 없으면 None(예상 호출 수는 하한으로).
    pub calls_per_note: Option<f64>,
    /// 이 노트북의 brain 소속 역할 행 수(켜짐과 무관). 0 이면 역할 표가 빈 상태를 보인다(처음 켜기는 시작 제안 모달, PLAN-2026-11-11 W4).
    pub roles: i64,
}

pub(crate) fn put_notebook_setting(tx: &Connection, ws: &str, key: &str, value: &str) -> AppResult<()> {
    let json = serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string());
    tx.execute(
        "INSERT INTO workspace_settings(workspace_id, key, value) VALUES (?1, ?2, ?3)
         ON CONFLICT(workspace_id, key) DO UPDATE SET value = excluded.value",
        params![ws, key, json],
    )
    .map_err(dberr)?;
    Ok(())
}

pub(crate) fn notebook_string(conn: &Connection, ws: &str, key: &str) -> Option<String> {
    settings::notebook_setting_raw(conn, ws, key)
        .ok()
        .flatten()
        .and_then(|v| v.as_str().map(str::to_string))
        .filter(|s| !s.is_empty())
}

pub fn folder_with_role(tx: &Connection, ws: &str, role: &str) -> AppResult<Option<String>> {
    tx.query_row(
        "SELECT id FROM folders WHERE workspace_id=?1 AND auto_role=?2 ORDER BY position, created_at LIMIT 1",
        params![ws, role],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)
}

/// 역할을 줄 수 있는 폴더인가 — 이미 역할이 있거나 AI 제외면 아니다.
fn assignable(tx: &Connection, folder_id: &str) -> bool {
    let free: bool = tx.query_row("SELECT auto_role IS NULL FROM folders WHERE id=?1", [folder_id], |r| r.get(0)).unwrap_or(false);
    free && folders::effective_exclusions(tx, folder_id).ok().flatten().is_some_and(|(_, ai)| !ai)
}

fn create_role_folder(tx: &Transaction<'_>, ws: &str, name: &str, role: &str, rules: &str) -> AppResult<String> {
    let id = folders::create(tx, name, Some(ws.to_string()), None, None, Some(rules.trim().to_string()), None)?.id;
    folders::set_auto_role(tx, &id, Some(role))?;
    Ok(id)
}

/// 묶음 폴더("세컨드 브레인")를 찾거나 만들고 자료·기록·위키 역할 폴더를 그 아래 하위 폴더로 옮긴다. 멱등이다(0-9: 이미 켜 둔 노트북도 다시 켜면 맞춰진다).
/// 옮기는 것은 **자료·기록·위키 역할이고 · 최상위이고 · 하위 폴더가 없고 · 수집 폴더가 아닌** 폴더뿐이다 — 원천(받은편지함)과 수집 폴더는 사용자가 둔 자리에 그대로
/// 둔다(0-4). 포인터(`brain_folder_id`)가 살아 있는 최상위 일반 폴더를 가리키면 재사용, 아니면(끊김·하위 폴더로 옮겨짐·역할을 가짐 — 함정 7) 새로 만든다.
/// 옮길 폴더가 없으면 아무것도 만들지 않는다. 묶음 폴더는 `created_folder_ids`(역할 폴더 목록)에 싣지 않는다 — 그 칸의 의미(만든 역할 폴더)를 지킨다.
fn fit_bundle(tx: &Transaction<'_>, ws: &str, collect_targets: &[String]) -> AppResult<()> {
    let movable: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT id FROM folders f
                 WHERE workspace_id=?1 AND auto_role IN ('material','record','wiki') AND parent_id IS NULL
                   AND NOT EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = f.id)
                 ORDER BY position, created_at",
            )
            .map_err(dberr)?;
        let rows: Vec<String> = stmt.query_map([ws], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows.into_iter().filter(|id| !collect_targets.contains(id)).collect()
    };
    if movable.is_empty() {
        return Ok(());
    }
    let alive = notebook_string(tx, ws, "brain_folder_id").filter(|id| {
        tx.query_row(
            "SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2 AND parent_id IS NULL AND auto_role IS NULL",
            params![id, ws],
            |_| Ok(true),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(false)
    });
    let bundle = match alive {
        Some(id) => id,
        None => folders::create(tx, BRAIN_FOLDER_NAME, Some(ws.to_string()), None, None, None, None)?.id,
    };
    for id in &movable {
        folders::set_parent(tx, id, Some(&bundle))?;
    }
    put_notebook_setting(tx, ws, "brain_folder_id", &bundle)
}

/// 수집 소스(들여오기 역할, W6)의 목적지 폴더(수집 폴더) id — 켜기와 부팅 맞춤이 같이 쓴다. 목적지 = result_json.into.folders[0].
fn collect_targets(tx: &Connection, ws: &str) -> AppResult<Vec<String>> {
    let mut stmt = tx
        .prepare(
            "SELECT DISTINCT json_extract(a.result_json, '$.into.folders[0]') FROM automations a JOIN automation_kinds k ON k.id=a.kind
             WHERE a.workspace_id=?1 AND k.surface='collect' AND json_extract(a.result_json, '$.into.folders[0]') IS NOT NULL",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map([ws], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 부팅 때 — 묶음 폴더(S6)가 생기기 전에 켜 둔 노트북을 한 번 맞춘다. 켜져 있고 포인터(`brain_folder_id`)가 **비어 있는** 노트북만 본다:
/// 한 번 맞춘(포인터가 찍힌) 노트북은 다시 손대지 않아 사용자가 일부러 꺼낸 역할 폴더를 되돌리지 않고, 끊긴 포인터도 여기서 새 묶음을 만들지 않는다(다시 켜기의 몫).
/// ponytail: 켤 때 옮길 폴더가 하나도 없었던 노트북은 포인터가 비어 남아 부팅마다 다시 본다 — 그 뒤 꺼낸 역할 폴더를 다시 넣을 수 있다. 실제로 걸리면 "맞춤 완료" 노트북 키로.
/// ponytail: 폴더는 동기화되므로 두 기기가 동기화 전에 각자 부팅하면 묶음 폴더가 둘 생길 수 있다(켜기를 기기마다 누를 때와 같은 천장).
pub fn fit_legacy_bundles(conn: &Connection) -> AppResult<usize> {
    let notebooks: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT DISTINCT workspace_id FROM workspace_settings WHERE key='brain_on' AND value<>'\"\"'")
            .map_err(dberr)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let mut fitted = 0;
    for ws in notebooks {
        if notebook_string(conn, &ws, "brain_folder_id").is_some() {
            continue;
        }
        // 부팅 경로의 연결은 공유(&) 라 new_unchecked — 이 시점엔 다른 트랜잭션이 열려 있지 않다.
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(dberr)?;
        let targets = collect_targets(&tx, &ws)?;
        fit_bundle(&tx, &ws, &targets)?;
        tx.commit().map_err(dberr)?;
        if notebook_string(conn, &ws, "brain_folder_id").is_some() {
            fitted += 1;
        }
    }
    Ok(fitted)
}

/// 받은편지함 폴더 id — `inbox_<ws>` 규약(`folders::ensure_inbox_folder_id`)을 **같은 트랜잭션 안에서** 따른다. 없으면 만든다.
fn inbox_folder(tx: &Transaction<'_>, ws: &str) -> AppResult<String> {
    let key = format!("inbox_{ws}");
    let stored: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key=?1", [&key], |r| r.get::<_, String>(0))
        .optional()
        .map_err(dberr)?
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.as_str().map(str::to_string));
    if let Some(id) = stored {
        let exists: bool = tx.query_row("SELECT 1 FROM folders WHERE id=?1", [&id], |_| Ok(true)).optional().map_err(dberr)?.unwrap_or(false);
        if exists {
            return Ok(id);
        }
    }
    let id = folders::create(tx, "Inbox", Some(ws.to_string()), None, None, None, None)?.id;
    tx.execute(
        "INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, serde_json::to_string(&id).unwrap_or_default()],
    )
    .map_err(dberr)?;
    Ok(id)
}

/// 원천 폴더 보장 — 이미 있으면 그대로, 없으면 받은편지함을 원천으로(AI 제외거나 이미 다른 역할이면 건너뛴다). 켜기와 역할 폼(빈 채로 시작한
/// 노트북에서 받은편지함 범위 역할을 만들 때, W4 후속)이 같은 한 걸음을 쓴다. 반환: 원천 폴더 id(못 정했으면 None).
pub fn ensure_source_folder(tx: &Transaction<'_>, workspace_id: &str) -> AppResult<Option<String>> {
    if let Some(id) = folder_with_role(tx, workspace_id, "source")? {
        return Ok(Some(id));
    }
    let inbox = inbox_folder(tx, workspace_id)?;
    if assignable(tx, &inbox) {
        folders::set_auto_role(tx, &inbox, Some("source"))?;
        return Ok(Some(inbox));
    }
    Ok(None)
}

/// 세컨드 브레인을 켠다. 위 모듈 주석 참고.
pub fn enable(conn: &mut Connection, workspace_id: &str) -> AppResult<BrainEnableResult> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(dberr)?;
    let (result, first) = enable_tx(&tx, workspace_id)?;
    // 처음 켜기(플래그가 한 번도 안 쓰임)만 기본 세트 줄을 켠다 — 끄고 다시 켤 땐 줄 켜짐을 보존해 이어 간다(Q11).
    if first {
        def::set_brain_enabled(&tx, workspace_id, true)?;
    }
    tx.commit().map_err(dberr)?;
    Ok(result)
}

/// 켜기의 준비 한 걸음(트랜잭션 안, 커밋은 호출자) — 폴더·정의·목차 노트 + 플래그 `brain_on` 켬. **줄 켜짐은 건드리지 않는다** —
/// `enable` 은 처음이면 기본 세트를 켜고, 시작 모달의 적용(`proposal::apply`)은 고른 목록대로 켠다. 반환: (결과, 처음 켜기였나).
pub fn enable_tx(tx: &Transaction<'_>, workspace_id: &str) -> AppResult<(BrainEnableResult, bool)> {
    let exists: bool = tx.query_row("SELECT 1 FROM workspaces WHERE id=?1", [workspace_id], |_| Ok(true)).optional().map_err(dberr)?.unwrap_or(false);
    if !exists {
        return Err(AppError::NotFound(format!("workspace not found: {workspace_id}")));
    }
    let now = now_iso();
    let mut created = Vec::new();

    ensure_source_folder(tx, workspace_id)?;
    // 수집 폴더(수집 소스의 목적지)는 자료 역할을 자동으로 받는다 — 거기 쌓이는 글이 정돈 대상이 아니라 자료다.
    let collect_targets = collect_targets(tx, workspace_id)?;
    for folder in &collect_targets {
        if assignable(tx, &folder) {
            folders::set_auto_role(tx, &folder, Some("material"))?;
        }
    }
    // 자료·기록·위키: 그 역할의 폴더가 하나도 없을 때만 만든다(역할을 가진 어떤 폴더든 만족한다).
    for (role, name, rules) in [("material", MATERIAL_NAME, MATERIAL_RULES), ("record", RECORD_NAME, RECORD_RULES), ("wiki", WIKI_NAME, WIKI_RULES)] {
        if folder_with_role(tx, workspace_id, role)?.is_none() {
            created.push(create_role_folder(tx, workspace_id, name, role, rules)?);
        }
    }
    let wiki = folder_with_role(tx, workspace_id, "wiki")?.ok_or_else(|| AppError::Db("wiki folder missing after enable".to_string()))?;
    // 자료·기록·위키를 "세컨드 브레인" 묶음 폴더 아래로(수집 폴더는 자료 역할을 받아도 제자리 — 0-4).
    fit_bundle(tx, workspace_id, &collect_targets)?;

    // 기본 세트는 처음 한 번만(7차 Z2) — 이미 깔았으면(지운 기본 카드 포함) 그대로.
    if let Some(seeded) = def::seed_defaults(tx, workspace_id, &now)? {
        // 처음 설정(위키 폴더를 이번에 만든 때)에만 지침 노트를 만든다 — 가져온·옮겨 온 노트북의 켜기는 노트를 더하지 않는다.
        if let (Some((_, wiki_step)), true) = (seeded.iter().find(|(k, _)| *k == "wiki"), created.contains(&wiki)) {
            attach_guide_note(tx, workspace_id, wiki_step, &now)?;
        }
    }
    let first = settings::notebook_setting_raw(tx, workspace_id, "brain_on").ok().flatten().is_none();
    set_brain_on(tx, workspace_id, true)?;
    // 목차는 위키 가꾸기 단계가 쓴다 — 그 단계의 표식(없으면 빈 표식, 단계가 생기면 부팅 수리 `adopt_orphan_topics` 가 맞춘다).
    let tidy_id = super::runs::state_of(tx, workspace_id, "wiki")?.map(|s| s.id).unwrap_or_default();

    // 목차 노트: 포인터가 살아 있는(휴지통 아닌) 노트를 가리키면 재사용, 아니면 위키 폴더에 새로 만든다.
    let existing_index = notebook_string(tx, workspace_id, "wiki_index_note_id").filter(|id| {
        tx.query_row("SELECT 1 FROM notes WHERE id=?1 AND deleted_at IS NULL", [id], |_| Ok(true)).optional().ok().flatten().unwrap_or(false)
    });
    let index_id = match existing_index {
        Some(id) => id,
        None => {
            let id = crate::repo::ai::plan_apply::create_plan_note_tx(tx, &wiki, Some(INDEX_NOTE_TITLE), "", &now)?;
            // 목차는 코드가 매 실행 끝에 다시 쓴다(W4) — AI 글 표식을 달아 사람 글로 오인되지 않게 한다.
            tx.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", params![format!("automation:{tidy_id}"), id]).map_err(dberr)?;
            tx.execute("UPDATE notes SET content_locked=1 WHERE id=?1", [&id]).map_err(dberr)?;
            id
        }
    };
    put_notebook_setting(tx, workspace_id, "wiki_folder_id", &wiki)?;
    put_notebook_setting(tx, workspace_id, "wiki_index_note_id", &index_id)?;
    Ok((BrainEnableResult { wiki_folder_id: wiki, wiki_index_note_id: index_id, created_folder_ids: created }, first))
}

/// LLM 위키의 스키마 층 — 위키 단계가 읽는 지침 노트를 "세컨드 브레인" 묶음 폴더에 만들고 그 단계의 `config.guide_note_id` 로 잇는다(사람이 고친다: 잠금·AI 표식 없음).
/// 자리가 묶음 폴더인 이유: 위키 폴더에 두면 위키 노트를 세는 곳(목차·주제 수·입양)에 섞인다. 묶음 폴더가 없으면 아무것도 안 한다(단계 지침만으로 간다).
/// 지침을 붙인 그룹이 통과 상태였으면 통과본을 다시 심는다(기본은 통과로 시작, E4 — 옛 스키마엔 통과 표가 없다). 반환: 만들었나.
fn attach_guide_note(tx: &Transaction<'_>, workspace_id: &str, wiki_step: &str, now: &str) -> AppResult<bool> {
    let Some(bundle) = notebook_string(tx, workspace_id, "brain_folder_id").filter(|id| tx.query_row("SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2", params![id, workspace_id], |_| Ok(())).is_ok()) else {
        return Ok(false);
    };
    let gid: String = tx.query_row("SELECT group_id FROM automations WHERE id=?1", [wiki_step], |r| r.get(0)).map_err(dberr)?;
    let has_passed_table = tx.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_group_passed')", [], |r| r.get::<_, bool>(0)).map_err(dberr)?;
    let was_passed = has_passed_table && super::passed::get(tx, &gid)?.is_some_and(|(_, h, _)| h == super::passed::hash(&super::passed::live_def(tx, &gid).unwrap_or_default()));
    let guide = crate::repo::ai::plan_apply::create_plan_note_tx(tx, &bundle, Some(def::GUIDE_NOTE_TITLE), def::GUIDE_NOTE_BODY, now)?;
    tx.execute("UPDATE automations SET config_json=json_set(config_json, '$.guide_note_id', ?1) WHERE id=?2", params![guide, wiki_step]).map_err(dberr)?;
    if was_passed {
        super::passed::store(tx, &gid, now)?;
    }
    Ok(true)
}

/// 기본 세트 업그레이드(2026-11-13, 오너: "정돈·보고서를 LLM 위키 기본설정으로 대체") — 이 판 전에 켠 노트북의 **손대지 않은** 기본 카드를 새 기본값으로 올린다.
/// 노트북마다 한 번(`brain_defaults_v` = "llm_wiki_1"). 손대지 않음 = 기본 출신 단계의 지침·줄이 둘 다 비어 있음 — 사람이 고친 단계는 그대로 둔다.
/// 올리는 것: 단계 지침·줄·위키 모드(`def::default_step_text`) · 위키 단계의 지침 노트(묶음 폴더) · 옛 이름 그대로인 카드 이름(정돈→위키 가꾸기, 보고서→위키 보고서) · 그 단계 이름(위키 가꾸기→주제 노트 업데이트).
/// 통과 상태였던 그룹은 새 정의로 통과본을 다시 심는다(기본은 통과로 시작, E4) — 검사 필요였던 그룹은 그대로 검사 필요. 반환: 올린 노트북 수.
pub fn upgrade_llm_wiki_defaults(conn: &Connection) -> AppResult<usize> {
    const MARK: &str = "brain_defaults_v";
    let notebooks: Vec<String> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT DISTINCT s.workspace_id FROM workspace_settings s WHERE s.key='{}' AND s.value<>'\"\"'
                   AND NOT EXISTS (SELECT 1 FROM workspace_settings m WHERE m.workspace_id=s.workspace_id AND m.key='{MARK}')",
                def::SEEDED_KEY
            ))
            .map_err(dberr)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let has_passed_table = conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_group_passed')", [], |r| r.get::<_, bool>(0)).map_err(dberr)?;
    let now = now_iso();
    let mut upgraded = 0;
    for ws in notebooks {
        // 부팅 경로의 연결은 공유(&) 라 new_unchecked — 이 시점엔 다른 트랜잭션이 열려 있지 않다(`fit_legacy_bundles` 와 같다).
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(dberr)?;
        let steps: Vec<(String, String, String, String, String)> = {
            let mut stmt = tx
                .prepare("SELECT id, kind, group_id, name, config_json FROM automations WHERE workspace_id=?1 AND builtin_key IN ('tidy','wiki','lint','report') AND group_id IS NOT NULL AND TRIM(instruction)='' AND json_extract(config_json, '$.line') IS NULL")
                .map_err(dberr)?;
            let rows = stmt.query_map([&ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
            rows
        };
        let mut groups: Vec<String> = steps.iter().map(|s| s.2.clone()).collect();
        groups.sort();
        groups.dedup();
        let passed_before: Vec<String> = if has_passed_table {
            let mut v = vec![];
            for g in &groups {
                if super::passed::get(&tx, g)?.is_some_and(|(_, h, _)| h == super::passed::hash(&super::passed::live_def(&tx, g).unwrap_or_default())) {
                    v.push(g.clone());
                }
            }
            v
        } else {
            vec![]
        };
        let mut wiki_step = None;
        for (id, kind, _, name, config_raw) in &steps {
            let (instruction, add) = def::default_step_text(&tx, &ws, kind);
            let mut config = serde_json::from_str::<serde_json::Value>(config_raw).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default();
            for (k, v) in add {
                config.entry(k).or_insert(v);
            }
            let name = if kind == "wiki" && name == "위키 가꾸기" { "주제 노트 업데이트" } else { name.as_str() };
            tx.execute("UPDATE automations SET instruction=?2, config_json=?3, name=?4 WHERE id=?1", params![id, instruction, serde_json::Value::Object(config).to_string(), name]).map_err(dberr)?;
            if kind == "wiki" && !config_raw.contains("guide_note_id") {
                wiki_step = Some(id.clone());
            }
        }
        for g in &groups {
            tx.execute("UPDATE automation_groups SET name=CASE name WHEN '정돈' THEN '위키 가꾸기' WHEN '보고서' THEN '위키 보고서' ELSE name END WHERE id=?1", [g]).map_err(dberr)?;
        }
        if let Some(w) = &wiki_step {
            attach_guide_note(&tx, &ws, w, &now)?;
        }
        for g in &passed_before {
            super::passed::store(&tx, g, &now)?;
        }
        tx.execute(&format!("INSERT INTO workspace_settings(workspace_id, key, value) VALUES (?1, '{MARK}', '\"llm_wiki_1\"') ON CONFLICT(workspace_id, key) DO UPDATE SET value=excluded.value"), [&ws]).map_err(dberr)?;
        tx.commit().map_err(dberr)?;
        if !steps.is_empty() {
            upgraded += 1;
        }
    }
    Ok(upgraded)
}

/// 이 노트북의 위키 폴더 id — 설정 포인터가 살아 있는 위키 역할 폴더를 가리킬 때만(아니면 역할로 찾는다).
/// 위키 폴더가 (부모 상속 포함) AI 제외면 없는 것으로 본다 — 자동화가 제외 폴더에 쓰지 않는다.
pub fn wiki_folder_of(conn: &Connection, ws: &str) -> Option<String> {
    folder_with_role(conn, ws, "wiki").ok().flatten().filter(|id| !crate::repo::ai::gate::is_ai_excluded(conn, id).unwrap_or(true))
}

/// 이 노트북의 목차 노트 id — 포인터가 살아 있는(휴지통 아닌) 노트를 가리킬 때만.
pub fn index_note_of(conn: &Connection, ws: &str) -> Option<String> {
    notebook_string(conn, ws, "wiki_index_note_id")
        .filter(|id| conn.query_row("SELECT 1 FROM notes WHERE id=?1 AND deleted_at IS NULL", [id], |_| Ok(true)).optional().ok().flatten().unwrap_or(false))
}

/// 끈다 — 노트북 플래그 `brain_on` 만 내린다(Q11). 줄(행)별 켜짐은 그대로 보존돼 다시 켜면 이어진다(수집 소속 행·폴더·노트·원장·실행 기록도 그대로).
pub fn disable(conn: &Connection, workspace_id: &str) -> AppResult<()> {
    set_brain_on(conn, workspace_id, false)
}

/// 노트북 브레인 스위치(Q11) — 노트북 설정 `brain_on`("1" = 켬, 빈 값 = 끔). 스키마 변경 없음.
pub fn set_brain_on(conn: &Connection, workspace_id: &str, on: bool) -> AppResult<()> {
    put_notebook_setting(conn, workspace_id, "brain_on", if on { "1" } else { "" })
}

/// 정돈 후보의 공통 조건 — 파라미터 ?1 = 노트북, ?2 = 정돈 자동화 id. 대기 수와 후보 수집이 같은 기준을 쓴다.
pub(crate) const TIDY_ELIGIBLE_SQL: &str = concat!(
    "f.workspace_id=?1 AND f.ai_excluded=0 AND ",
    crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"),
    "
        AND n.deleted_at IS NULL AND n.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM automation_ledger l WHERE l.automation_id=?2 AND l.note_id=n.id)"
);

/// 정돈이 읽는 노트 본문 — 모든 섹션, 시트는 TSV(FTS 와 같은 행 상한)·관계도는 요소 글자. 모델에 갈 때는 BODY_CAP 으로 또 잘린다.
pub(crate) fn tidy_body(conn: &Connection, note_id: &str) -> AppResult<String> {
    // 공용 note_body_text(FTS·검색과 공유)는 건드리지 않고 여기서 섹션별로 읽어, 시작 예시 표지(`starter`)가 붙은 관계도는 뺀다.
    let ids = [note_id.to_string()];
    let secs = crate::repo::sections::load_for_ids(conn, &ids)?.remove(note_id).unwrap_or_default();
    Ok(secs
        .iter()
        .filter(|s| !(s.kind == "diagram" && is_starter_diagram(&s.body_md)))
        .map(|s| crate::repo::sheet::section_text(&s.body_md, &s.kind, Some(crate::repo::sheet::FTS_MAX_ROWS)))
        .collect::<Vec<_>>()
        .join("

"))
}

/// 손대지 않은 시작 템플릿 관계도 — 저장 JSON 에 비지 않은 `starter` 가 있다(프런트가 첫 편집에서 지운다).
fn is_starter_diagram(body_md: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body_md).ok().and_then(|v| v.get("starter").and_then(|x| x.as_str()).map(|x| !x.is_empty())).unwrap_or(false)
}

pub(crate) fn has_tidy_body(body: &str) -> bool {
    !body.replace("<p></p>", "").trim().is_empty()
}

/// 이 노트북의 세컨드 브레인이 켜져 있나 = 노트북 플래그 `brain_on`(Q11 — 정돈 행과 분리, 줄 켜짐과 별개) — `status` · 러너 · 브리프 제안 덱(`report::proposals`)이 같은 판정을 쓴다.
/// 기기의 브레인 일시정지(`brain_enabled`)는 여기서 보지 않는다 — 그건 워커 관문(`automation::should_run`)이다.
pub fn is_enabled(conn: &Connection, workspace_id: &str) -> AppResult<bool> {
    Ok(notebook_string(conn, workspace_id, "brain_on").is_some())
}

pub fn status(conn: &Connection, workspace_id: &str) -> AppResult<BrainStatus> {
    let enabled = is_enabled(conn, workspace_id)?;
    let wiki_folder_id = notebook_string(conn, workspace_id, "wiki_folder_id");
    let wiki_index_note_id = notebook_string(conn, workspace_id, "wiki_index_note_id");
    let (tidy_id, last_tidy_at, live_scope): (Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT a.id, s.last_run_at, a.scope_json
             FROM automations a
             LEFT JOIN automation_state s ON s.automation_id=a.id
             LEFT JOIN automation_groups g ON g.id=a.group_id
             WHERE a.workspace_id=?1 AND a.kind='tidy'
             ORDER BY COALESCE(g.enabled, s.enabled, 0) DESC, a.builtin_key IS NULL, a.created_at, a.id
             LIMIT 1",
            [workspace_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(dberr)?
        .unwrap_or((None, None, None));
    let (tidy_conds, tidy_sources): (Vec<crate::automation::cond::Cond>, Option<Vec<String>>) = match tidy_id.as_deref() {
        Some(tid) => {
            let scope = match super::passed::step_source(conn, workspace_id, tid)? {
                super::passed::StepSource::Passed(def) => def.get("scope").filter(|v| v.is_object()).cloned().unwrap_or_else(|| serde_json::json!({})),
                super::passed::StepSource::Live | super::passed::StepSource::NotChecked => live_scope
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
                    .filter(serde_json::Value::is_object)
                    .unwrap_or_else(|| serde_json::json!({})),
            };
            let restricted = scope.get("roles").is_some() || scope.get("folders").is_some();
            let srcs = if restricted {
                Some(crate::automation::run::source_folders_for(conn, workspace_id, &scope)?)
            } else {
                None
            };
            (crate::automation::cond::of_scope(&scope), srcs)
        }
        None => (vec![], None),
    };
    // 대기 = 정돈이 실제로 집을 노트(run.rs collect_candidates 와 같은 기준: 원천 폴더 + scope.conds). 글이 있으면 SQL 로 끝나고, 없는 노트만 시트·관계도를 읽어 본다.
    // ponytail: 글 없는 대기 노트마다 조회 한 번 — 그런 노트가 수천 개면 원장 쪽 표시로 옮긴다.
    let waiting: Vec<(String, String, bool)> = conn
        .prepare(&format!(
            "SELECT n.id, n.folder_id, EXISTS (SELECT 1 FROM sections s WHERE s.note_id=n.id AND s.kind='text' AND TRIM(REPLACE(s.body_md, '<p></p>', ''), ' '||char(9,10,13))<>'')
             FROM notes n JOIN folders f ON f.id=n.folder_id WHERE {TIDY_ELIGIBLE_SQL} AND f.auto_role='source'"
        ))
        .map_err(dberr)?
        .query_map(params![workspace_id, tidy_id.unwrap_or_default()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let mut pending = 0i64;
    for (id, folder_id, has_text) in &waiting {
        if let Some(allowed) = &tidy_sources {
            if !allowed.contains(folder_id) {
                continue;
            }
        }
        if !crate::automation::cond::matches(conn, &tidy_conds, id, None)? {
            continue;
        }
        if *has_text || has_tidy_body(&tidy_body(conn, id)?) {
            pending += 1;
        }
    }
    let topics: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM notes n JOIN folders f ON f.id=n.folder_id
             WHERE f.workspace_id=?1 AND f.auto_role='wiki' AND n.deleted_at IS NULL AND n.id <> ?2",
            params![workspace_id, wiki_index_note_id.clone().unwrap_or_default()],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    let calls_today = crate::repo::ai::budget::used_today(conn)?;
    let call_cap = crate::repo::ai::budget::cap(conn)?;
    let calls: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(calls), 0) FROM ai_usage_daily WHERE tier='T2' AND feature IN ('brain:classify','brain:knowledge') AND day >= date('now', '-14 day')",
            [],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    let tidied: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM automation_ledger l JOIN automations a ON a.id=l.automation_id WHERE a.kind='tidy' AND l.status='processed' AND date(l.at) >= date('now', '-14 day')",
            [],
            |r| r.get(0),
        )
        .map_err(dberr)?;
    let calls_per_note = (calls > 0 && tidied > 0).then(|| calls as f64 / tidied as f64);
    let roles: i64 = conn
        .query_row("SELECT COUNT(*) FROM automations a JOIN automation_kinds k ON k.id=a.kind WHERE a.workspace_id=?1 AND k.surface='brain' AND a.kind<>'answer'", [workspace_id], |r| r.get(0))
        .map_err(dberr)?;
    Ok(BrainStatus { enabled, wiki_folder_id, wiki_index_note_id, last_tidy_at, pending, topics, calls_today, call_cap, calls_per_note, roles })
}

/// 세컨드 브레인이 한 일의 숫자 — 숫자만, 본문·제목 없음. **이 한 구조가 전부다**: `brain_digest` 응답·보고서 report JSON(`counts`)·
/// 브리프 변경 검토 머리·챗 보고 카드·챗 상태 줄이 같은 칩(`BrainSummaryChips`)으로 그린다(PLAN-2026-11-09 S3).
/// 앞 다섯(material·record·topics·links)은 `since` 이후의 일, 뒤 셋(pending·needs_review·unverified)은 지금 값이다.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BrainSummary {
    pub material: i64,
    pub record: i64,
    pub topics: i64,
    pub links: i64,
    pub pending: i64,
    pub needs_review: i64,
    pub unverified: i64,
}

/// `since`(RFC3339) 이후 저널에서 센다 — 자료·기록으로 옮겨진 노트 수, 갱신된 주제 노트 수(목차 제외), 이어진 연결 수.
/// 그리고 지금 값: 정리 대기 노트 수, 확인 필요 수(아직 안 풀린 것 전부), 사람 검토 안 된 AI 주제 수.
pub fn summary(conn: &Connection, workspace_id: &str, since: &str) -> AppResult<BrainSummary> {
    let since_t = super::runs::parse_ts(since).ok_or_else(|| AppError::Validation("since must be an RFC 3339 timestamp".to_string()))?;
    // 한 쿼리 — 예전엔 90일치 전 행을 읽고 행마다 폴더·노트 조회를 따로 불렀다(N+1). 이제 (1) 관심 종류만, (2) `at` 하한을 SQL 로 내려 창 밖 행은 읽지도 않고,
    // (3) 이동 목적지 폴더 역할·위키 소속은 상관 부질의로 같은 문장 안에서 푼다. `before_json` 이 망가진 줄은 json_valid 로 걸러 목적지 없음으로 친다(옛 `.ok()` 와 같다).
    // `at` 하한은 **하루 여유**를 둔 거친 문자열 비교다 — 저장 표기가 `Z`/`+09:00` 으로 섞여도 놓치지 않게 — 정확한 판정은 아래 Rust 의 시각 비교가 그대로 한다.
    let coarse = (since_t - chrono::Duration::days(1)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut stmt = conn
        .prepare(
            "SELECT j.kind, j.note_id, j.at,
                    CASE WHEN j.kind='move_note' AND json_valid(j.before_json)
                         THEN (SELECT f.auto_role FROM folders f WHERE f.id = json_extract(j.before_json, '$.post.folder_id')) END,
                    CASE WHEN j.kind <> 'move_note'
                         THEN COALESCE((SELECT f.auto_role='wiki' FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=j.note_id), 0) END
             FROM automation_journal j
             JOIN automation_runs r ON r.id = j.run_id JOIN automations a ON a.id = r.automation_id JOIN automation_kinds k ON k.id = a.kind
             WHERE a.workspace_id=?1 AND k.surface='brain' AND j.note_id IS NOT NULL AND j.at >= ?2
               AND j.kind IN ('move_note','create_note','append_to_section','update_section','append_section','link_notes')",
        )
        .map_err(dberr)?;
    let rows = stmt
        .query_map(params![workspace_id, coarse], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, Option<bool>>(4)?.unwrap_or(false)))
        })
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    let index = index_note_of(conn, workspace_id);
    let (mut material, mut record) = (std::collections::HashSet::new(), std::collections::HashSet::new());
    let mut topics = std::collections::HashSet::new();
    let mut links = 0i64;
    for (kind, note, at, dest_role, in_wiki) in rows {
        if !super::runs::parse_ts(&at).is_some_and(|t| t >= since_t) {
            continue;
        }
        if kind == "move_note" {
            match dest_role.as_deref() {
                Some("material") => { material.insert(note); }
                Some("record") => { record.insert(note); }
                _ => {}
            }
        } else if kind == "link_notes" {
            links += 1;
        } else if in_wiki && Some(note.as_str()) != index.as_deref() {
            topics.insert(note);
        }
    }
    let pending = status(conn, workspace_id)?.pending;
    let needs_review = crate::automation::report::pending_review(conn, workspace_id, &crate::util::now_iso())?.len() as i64;
    let unverified = crate::repo::knowledge::topic_trust(conn, workspace_id)?.0 as i64;
    Ok(BrainSummary { material: material.len() as i64, record: record.len() as i64, topics: topics.len() as i64, links, pending, needs_review, unverified })
}

#[cfg(test)]
mod digest_tests {
    use super::*;
    use chrono::{Duration, SecondsFormat, Utc};

    /// W13 4a 이전의 `digest` 그대로(90일치 전 행 읽기 + 행마다 쿼리) — 새 구현과 같은 답을 내는지 대조하는 기준이다.
    fn digest_reference(conn: &Connection, workspace_id: &str, since: &str) -> AppResult<BrainSummary> {
        let since_t = super::super::runs::parse_ts(since).ok_or_else(|| AppError::Validation("since".to_string()))?;
        let mut stmt = conn
            .prepare(
                "SELECT j.kind, j.note_id, j.before_json, j.at FROM automation_journal j
                 JOIN automation_runs r ON r.id = j.run_id JOIN automations a ON a.id = r.automation_id
                 WHERE a.workspace_id=?1 AND j.note_id IS NOT NULL",
            )
            .map_err(dberr)?;
        let rows = stmt
            .query_map([workspace_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?)))
            .map_err(dberr)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(dberr)?;
        let index = index_note_of(conn, workspace_id);
        let (mut material, mut record) = (std::collections::HashSet::new(), std::collections::HashSet::new());
        let mut topics = std::collections::HashSet::new();
        let mut links = 0i64;
        for (kind, note, before, at) in rows {
            if !super::super::runs::parse_ts(&at).is_some_and(|t| t >= since_t) {
                continue;
            }
            match kind.as_str() {
                "move_note" => {
                    let dest = before.and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok()).and_then(|v| v["post"]["folder_id"].as_str().map(str::to_string));
                    let role: Option<String> = dest.and_then(|f| conn.query_row("SELECT auto_role FROM folders WHERE id=?1", [f], |r| r.get(0)).ok().flatten());
                    match role.as_deref() {
                        Some("material") => { material.insert(note); }
                        Some("record") => { record.insert(note); }
                        _ => {}
                    }
                }
                "link_notes" => links += 1,
                "create_note" | "append_to_section" | "update_section" | "append_section" if Some(note.as_str()) != index.as_deref() => {
                    let in_wiki: bool = conn
                        .query_row("SELECT f.auto_role='wiki' FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", [&note], |r| r.get::<_, Option<bool>>(0))
                        .ok()
                        .flatten()
                        .unwrap_or(false);
                    if in_wiki {
                        topics.insert(note);
                    }
                }
                _ => {}
            }
        }
        let pending = status(conn, workspace_id)?.pending;
        Ok(BrainSummary { material: material.len() as i64, record: record.len() as i64, topics: topics.len() as i64, links, pending, needs_review: 0, unverified: 0 })
    }

    fn iso(d: chrono::DateTime<Utc>) -> String {
        d.to_rfc3339_opts(SecondsFormat::Millis, true)
    }

    /// 폴더 4개(자료·기록·위키·일반)와 노트 `n`개(위키 폴더 4/5, 나머지 일반)를 깐 DB. 색인 노트는 "idx".
    fn seeded(n: usize, journal_rows: usize) -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let t = "2026-01-01T00:00:00Z";
        conn.execute_batch(&format!(
            "INSERT INTO workspaces(id, name, created_at) VALUES ('w','W','{t}');
             INSERT INTO folders(id, workspace_id, name, created_at, auto_role) VALUES ('mat','w','자료','{t}','material'),('rec','w','기록','{t}','record'),('wiki','w','위키','{t}','wiki');
             INSERT INTO folders(id, workspace_id, name, created_at) VALUES ('plain','w','일반','{t}');
             INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('idx','wiki','목차',2026,'{t}','{t}');
             INSERT INTO automations(id, workspace_id, kind, name, def_hash, created_at, updated_at) VALUES ('a','w','tidy','정돈','h','{t}','{t}');
             INSERT INTO automation_runs(id, automation_id, trigger, started_at) VALUES ('r','a','manual','{t}');
             INSERT INTO workspace_settings(workspace_id, key, value) VALUES ('w','wiki_index_note_id','\"idx\"');"
        ))
        .unwrap();
        let tx = conn.transaction().unwrap();
        for i in 0..n {
            let folder = if i % 5 < 4 { "wiki" } else { "plain" };
            tx.execute("INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES (?1,?2,'n',2026,?3,?3)", params![format!("n{i}"), folder, t]).unwrap();
        }
        let now = Utc::now();
        for i in 0..journal_rows {
            // 20분 간격 → 하루 72줄. 일부는 +09:00 표기·망가진 before_json 으로 섞는다.
            let at_dt = now - Duration::minutes((i as i64) * 20);
            let at = if i % 7 == 0 {
                at_dt.with_timezone(&chrono::FixedOffset::east_opt(9 * 3600).unwrap()).to_rfc3339_opts(SecondsFormat::Millis, false)
            } else {
                iso(at_dt)
            };
            let note = if i % 11 == 0 { "idx".to_string() } else { format!("n{}", i % n.max(1)) };
            let (kind, before) = match i % 6 {
                0 => ("move_note", format!("{{\"pre\":{{}},\"post\":{{\"folder_id\":\"{}\"}}}}", if i % 4 == 0 { "mat" } else { "rec" })),
                1 => ("move_note", "not json".to_string()),
                2 => ("create_note", "{}".to_string()),
                3 => ("update_section", "{}".to_string()),
                4 => ("append_section", "{}".to_string()),
                _ => ("link_notes", "{}".to_string()),
            };
            tx.execute(
                "INSERT INTO automation_journal(run_id, seq, kind, note_id, section_id, before_json, after_hash, at) VALUES ('r', ?1, ?2, ?3, NULL, ?4, '', ?5)",
                params![i as i64, kind, note, before, at],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        conn
    }

    /// 새 구현이 옛 구현과 같은 답을 낸다 — 창 경계 안팎·표기가 다른 타임스탬프·망가진 JSON·색인 노트 포함.
    #[test]
    fn digest_matches_the_reference_over_mixed_journal() {
        let conn = seeded(40, 900);
        let now = Utc::now();
        for hours in [1i64, 6, 24, 24 * 5, 24 * 60] {
            let since = iso(now - Duration::hours(hours));
            let (a, b) = (summary(&conn, "w", &since).unwrap(), digest_reference(&conn, "w", &since).unwrap());
            assert_eq!(a, b, "since = {hours}h");
        }
        // 대조군이 전부 0 이면 동치 검사가 공허하다.
        let all = summary(&conn, "w", &iso(now - Duration::hours(24 * 60))).unwrap();
        assert!(all.material > 0 && all.record > 0 && all.topics > 0 && all.links > 0, "{all:?}");
    }

    #[test]
    fn starter_marked_diagram_is_not_a_tidy_candidate() {
        let conn = seeded(0, 0);
        let t = "2026-01-01T00:00:00Z";
        conn.execute_batch(&format!(
            "INSERT INTO folders(id, workspace_id, name, created_at, auto_role) VALUES ('src','w','수집','{t}','source');
             INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('d','src','t',2026,'{t}','{t}');"
        ))
        .unwrap();
        let ins = |body: &str| {
            conn.execute("DELETE FROM sections WHERE note_id='d'", []).unwrap();
            conn.execute("INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('s','d','',?1,0,'diagram')", [body]).unwrap();
        };
        ins(r#"{"v":2,"starter":"concept","nodes":[{"id":"a","label":"개념 A"}],"edges":[]}"#);
        assert!(!has_tidy_body(&tidy_body(&conn, "d").unwrap()));
        assert_eq!(status(&conn, "w").unwrap().pending, 0);
        ins(r#"{"v":2,"nodes":[{"id":"a","label":"개념 A"}],"edges":[]}"#);
        assert!(has_tidy_body(&tidy_body(&conn, "d").unwrap()));
        assert_eq!(status(&conn, "w").unwrap().pending, 1);
    }

    #[test]
    fn digest_rejects_a_bad_since() {
        let conn = seeded(3, 5);
        assert!(summary(&conn, "w", "yesterday").is_err());
    }

    /// 측정용 — `cargo test --lib --release digest_timing -- --ignored --nocapture`. 저널 90일치(약 6천 줄)에서 하루 창.
    #[test]
    #[ignore]
    fn digest_timing_on_a_ninety_day_journal() {
        let conn = seeded(500, 6480);
        let since = iso(Utc::now() - Duration::hours(24));
        let time = |f: &dyn Fn() -> BrainSummary| {
            f(); // 워밍업
            let mut v: Vec<f64> = (0..9).map(|_| { let t = std::time::Instant::now(); f(); t.elapsed().as_secs_f64() * 1e3 }).collect();
            v.sort_by(|a, b| a.partial_cmp(b).unwrap());
            v[v.len() / 2]
        };
        let new_ms = time(&|| summary(&conn, "w", &since).unwrap());
        let ref_ms = time(&|| digest_reference(&conn, "w", &since).unwrap());
        println!("DIGEST-TIMING rows=6480 window=24h digest_ms={new_ms:.2} reference_ms={ref_ms:.2}");
    }
}

#[cfg(test)]
mod default_set_tests {
    use super::*;
    use serde_json::Value;

    /// LLM 위키 기본 세트 — 처음 켜면 지침 노트가 생기고, 기본 단계마다 줄·지침이 깔리며, 그룹마다 검사에 그대로 통과한다(막는 문제 0 · "지침 없음"·"못 알아본 말" 0).
    #[test]
    fn first_enable_seeds_llm_wiki_lines_guide_note_and_every_group_passes_check() {
        let (conn, ws) = crate::automation::report::tests::setup();
        let steps: Vec<(String, String, String, String)> = conn
            .prepare("SELECT kind, instruction, config_json, group_id FROM automations WHERE workspace_id=?1 AND builtin_key IS NOT NULL AND kind IN ('tidy','wiki','lint','report')")
            .unwrap()
            .query_map([&ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(|x| x.unwrap())
            .collect();
        assert_eq!(steps.len(), 4, "{steps:?}");
        for (kind, instruction, config, _) in &steps {
            assert!(!instruction.trim().is_empty(), "{kind}: 지침이 비었다");
            let c: Value = serde_json::from_str(config).unwrap();
            if kind != "report" {
                assert!(c.get("line").and_then(Value::as_str).is_some_and(|l| !l.is_empty()), "{kind}: 줄이 없다 {c}");
            }
        }
        let wiki_cfg: Value = serde_json::from_str(&steps.iter().find(|s| s.0 == "wiki").unwrap().2).unwrap();
        assert_eq!(wiki_cfg["wiki_mode"], "update");
        let guide = wiki_cfg["guide_note_id"].as_str().expect("guide_note_id").to_string();
        let title: String = conn.query_row("SELECT title FROM notes WHERE id=?1", [&guide], |r| r.get(0)).unwrap();
        assert_eq!(title, def::GUIDE_NOTE_TITLE);
        let (wiki_step, wiki_gid): (String, String) = conn
            .query_row("SELECT id, group_id FROM automations WHERE workspace_id=?1 AND kind='wiki' AND builtin_key IS NOT NULL LIMIT 1", [&ws], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        let body = crate::automation::nl_actions::load_guide_body(&conn, &ws, &wiki_step, true).unwrap().expect("지침 본문을 읽는다");
        assert!(body.contains("세 층"), "{body}");
        // 카드(그룹 규칙 guide_notes)의 지침도 같은 한 곳에서 읽힌다 — 단계 칸과 겹치면 한 번만(제목 머리 없이).
        let old_rules: String = conn.query_row("SELECT rules_json FROM automation_groups WHERE id=?1", [&wiki_gid], |r| r.get(0)).unwrap();
        conn.execute("UPDATE automation_groups SET rules_json=?2 WHERE id=?1", [&wiki_gid, &serde_json::json!({ "guide_notes": [guide] }).to_string()]).unwrap();
        // 엔진은 통과본의 규칙을 읽는다(agent_note 와 같다) — 검사를 지나야 닿는다.
        assert!(super::super::passed::check(&conn, &wiki_gid, "2026-11-13T00:00:00Z").unwrap().ok);
        let from_card = crate::automation::nl_actions::load_guide_body(&conn, &ws, &wiki_step, true).unwrap().expect("카드 지침을 읽는다");
        assert!(from_card.contains("세 층") && !from_card.starts_with("## "), "{from_card}");
        assert_eq!(from_card, body, "단계 칸과 카드에 같은 노트가 달리면 한 번만");
        conn.execute("UPDATE automation_groups SET rules_json=?2 WHERE id=?1", [&wiki_gid, &old_rules]).unwrap();

        for g in super::super::groups::list(&conn, &ws).unwrap() {
            let rep = super::super::passed::check(&conn, &g.id, "2026-11-13T00:00:00Z").unwrap();
            assert!(rep.ok, "{}: {:?}", g.name, rep.issues);
            let bad: Vec<&str> = rep.warnings.iter().map(|w| w.code.as_str()).filter(|c| matches!(*c, "nl_no_guide" | "nl_unknown")).collect();
            assert!(bad.is_empty(), "{}: {bad:?}", g.name);
        }
        // 켜자마자 통과본에 해석이 고정돼 있다(§1.6 — 실행은 줄을 다시 읽지 않는다). 검사 전 상태(seed 의 store)로 본다.
        let wiki_gid = &steps.iter().find(|s| s.0 == "wiki").unwrap().3;
        let (snap, _, _) = super::super::passed::get(&conn, wiki_gid).unwrap().unwrap();
        let compiled: Vec<&Value> = snap["steps"].as_array().unwrap().iter().filter_map(|s| s.get("compiled")).collect();
        assert!(compiled.iter().any(|c| c["verb_id"] == "wiki_update" && c["guide_note_id"] == guide.as_str()), "{snap}");
        // 지침 노트는 위키 폴더 밖(묶음 폴더)이라 주제로 세지 않는다.
        assert_eq!(status(&conn, &ws).unwrap().topics, 0);
    }

    /// 이 판 전에 켠 노트북(정돈·보고서, 지침·줄 없음, 통과) → 부팅 업그레이드가 LLM 위키 기본값으로 올리고 통과는 유지. 사람이 고친 단계는 그대로, 두 번 돌려도 같다.
    #[test]
    fn boot_upgrade_moves_untouched_old_defaults_to_llm_wiki_and_keeps_passed() {
        let (conn, ws) = crate::automation::report::tests::setup();
        // 옛 모양으로 되돌린다: 지침·줄·지침 노트 없음, 옛 이름, 업그레이드 표식 없음, 지금 정의로 통과.
        conn.execute("UPDATE automations SET instruction='', config_json='{}' WHERE workspace_id=?1 AND builtin_key IS NOT NULL", [&ws]).unwrap();
        conn.execute("UPDATE automations SET name='위키 가꾸기' WHERE workspace_id=?1 AND builtin_key='wiki'", [&ws]).unwrap();
        conn.execute("UPDATE automations SET instruction='내가 쓴 지침' WHERE workspace_id=?1 AND builtin_key='lint'", [&ws]).unwrap(); // 사람이 고친 단계
        conn.execute("UPDATE automation_groups SET name=CASE name WHEN '위키 가꾸기' THEN '정돈' ELSE '보고서' END WHERE workspace_id=?1", [&ws]).unwrap();
        conn.execute("DELETE FROM notes WHERE title=?1", [def::GUIDE_NOTE_TITLE]).unwrap();
        let gids: Vec<String> = conn.prepare("SELECT id FROM automation_groups WHERE workspace_id=?1").unwrap().query_map([&ws], |r| r.get(0)).unwrap().map(|x| x.unwrap()).collect();
        for g in &gids {
            super::super::passed::store(&conn, g, "t0").unwrap();
        }
        assert_eq!(upgrade_llm_wiki_defaults(&conn).unwrap(), 1);
        let names: Vec<String> = conn.prepare("SELECT name FROM automation_groups WHERE workspace_id=?1 ORDER BY rank").unwrap().query_map([&ws], |r| r.get(0)).unwrap().map(|x| x.unwrap()).collect();
        assert_eq!(names, vec!["위키 가꾸기", "위키 보고서"]);
        let (wname, wcfg): (String, String) = conn.query_row("SELECT name, config_json FROM automations WHERE workspace_id=?1 AND builtin_key='wiki'", [&ws], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(wname, "주제 노트 업데이트");
        let wcfg: Value = serde_json::from_str(&wcfg).unwrap();
        assert!(wcfg["line"].as_str().is_some_and(|l| l.contains("주제 노트를 업데이트한다")), "{wcfg}");
        let guide = wcfg["guide_note_id"].as_str().expect("지침 노트가 생겼다").to_string();
        let gtitle: String = conn.query_row("SELECT title FROM notes WHERE id=?1", [&guide], |r| r.get(0)).unwrap();
        assert_eq!(gtitle, def::GUIDE_NOTE_TITLE);
        let lint_inst: String = conn.query_row("SELECT instruction FROM automations WHERE workspace_id=?1 AND builtin_key='lint'", [&ws], |r| r.get(0)).unwrap();
        assert_eq!(lint_inst, "내가 쓴 지침", "사람이 고친 단계는 그대로");
        for g in &gids {
            let d = super::super::groups::detail(&conn, g).unwrap();
            assert!(d.passed, "통과였던 그룹은 새 정의로 통과 유지: {}", d.group.name);
            assert!(super::super::passed::check(&conn, g, "t1").unwrap().ok, "{}", d.group.name);
        }
        // 한 번만.
        assert_eq!(upgrade_llm_wiki_defaults(&conn).unwrap(), 0);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM notes WHERE title=?1 AND deleted_at IS NULL", [def::GUIDE_NOTE_TITLE], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }

    #[test]
    fn status_pending_reflects_tidy_scope_conds() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let src = folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        let clip = crate::automation::run::tests::note(&mut conn, &src, "웹 글", "클립 본문");
        let _plain = crate::automation::run::tests::note(&mut conn, &src, "메모", "일반 본문");
        conn.execute("UPDATE notes SET origin_source_id='src-1' WHERE id=?1", [&clip]).unwrap();
        assert_eq!(status(&conn, &ws).unwrap().pending, 2);

        let (tidy_id, gid): (String, String) = conn
            .query_row("SELECT id, group_id FROM automations WHERE workspace_id=?1 AND kind='tidy' LIMIT 1", [&ws], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        conn.execute(
            "UPDATE automations SET scope_json=?1 WHERE id=?2",
            params![r#"{"roles":["source"],"conds":[{"field":"type","op":"is","value":"clip"}]}"#, tidy_id],
        )
        .unwrap();
        assert!(super::super::passed::check(&conn, &gid, "t1").unwrap().ok);
        assert_eq!(status(&conn, &ws).unwrap().pending, 1);
    }
}
