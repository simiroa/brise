// repo/automation/signals.rs — 사람의 덮어쓰기 신호(PLAN-2026-10-08 §6 "연결점", M1 W6). 개선 로그(`automation_events`)에 id·종류만 남긴다
// (본문·제목 금지). 전부 **모든 호출자가 지나는 한 지점**에서 부르고, 직전 표식이 자동화일 때만 조회한다(평소 비용 0).
//   override_edit  — AI 가 쓴 섹션(`ai_origin = automation:<id>`)을 사람이 7일 안에 고쳐 출처가 지워지는 순간   (repo::sections::update_checked)
//   override_move  — 자동화가 옮긴 노트를 사람이 7일 안에 다른 곳으로 옮김                                      (repo::notes::update)
//   override_tag   — 자동화가 단 태그를 사람이 7일 안에 뺌                                                     (repo::note_tags::replace_note_tags)
//   release        — 사람이 위키 주제 노트를 위키 폴더 밖으로 꺼내 감 → 그 노트의 섹션 역할 `user_released=1`      (repo::notes::update)
//   unlock         — 사람이 위키 노트의 내용잠금을 풂 → `user_released=1`                                       (repo::notes::toggle_content_lock)
//   ledger_release — 사람이 노트를 원천 폴더로 옮김 → 원장 줄 삭제(다음 실행이 다시 정돈, L1 ⓕ)                    (repo::notes::update)
// `user_released=1` 인 섹션은 `plan_apply` 가 다시 쓰지 않고, 같은 주제는 새로 만들지 않는다(꺼낸 노트로 링크만).
use super::runs::{self, parse_ts};
use chrono::Duration;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

pub const OVERRIDE_WINDOW_DAYS: i64 = 7;

fn within_window(at: &str, now: &str) -> bool {
    matches!((parse_ts(at), parse_ts(now)), (Some(a), Some(n)) if n - a <= Duration::days(OVERRIDE_WINDOW_DAYS))
}

fn automation_of_run(conn: &Connection, run_id: &str) -> Option<String> {
    conn.query_row("SELECT automation_id FROM automation_runs WHERE id=?1", [run_id], |r| r.get(0)).optional().ok().flatten()
}

/// 사람이 섹션 본문을 고쳐 `ai_origin` 이 지워졌다. `prev_origin`/`prev_updated` 는 쓰기 **직전** 값.
pub fn on_section_authored(conn: &Connection, note_id: &str, prev_origin: &str, prev_updated: Option<&str>, now: &str) {
    let Some(aid) = prev_origin.strip_prefix("automation:") else { return };
    if prev_updated.is_some_and(|u| within_window(u, now)) {
        runs::log_event(conn, aid, None, "override_edit", None, None, Some(note_id), None, now);
    }
}

fn last_journal(conn: &Connection, note_id: &str, kind: &str) -> Option<(String, Value, String)> {
    let (run, before, at): (String, String, String) = conn
        .query_row(
            "SELECT run_id, before_json, at FROM automation_journal WHERE note_id=?1 AND kind=?2 ORDER BY at DESC, seq DESC LIMIT 1",
            params![note_id, kind],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    Some((run, serde_json::from_str(&before).ok()?, at))
}

/// 사람이 노트를 다른 폴더로 옮겼다(`old` → `new`).
pub fn on_note_moved(conn: &Connection, note_id: &str, old_folder: &str, new_folder: &str, now: &str) {
    if old_folder == new_folder {
        return;
    }
    // ① 자동화가 거기 둔 노트를 되옮김
    if let Some((run, v, at)) = last_journal(conn, note_id, "move_note") {
        if v["post"]["folder_id"].as_str() == Some(old_folder) && within_window(&at, now) {
            if let Some(aid) = automation_of_run(conn, &run) {
                // 교정 열쇠 move:<자동화가 꺼낸 폴더>:<사람이 옮긴 폴더>(L10 ① — 3회면 받는 폴더 지침 제안). 폴더 id 만, 제목·본문 없음.
                let from = v["pre"]["folder_id"].as_str().unwrap_or("");
                let data = serde_json::json!({ "key": format!("move:{from}:{new_folder}"), "from": from, "to": new_folder });
                runs::log_event(conn, &aid, Some(&run), "override_move", Some("move_note"), None, Some(note_id), Some(&data), now);
            }
        }
    }
    // ② 위키 주제 노트를 위키 폴더 밖으로 꺼냄 → 그 노트의 섹션을 풀어 준다.
    let was_wiki: bool = conn.query_row("SELECT auto_role='wiki' FROM folders WHERE id=?1", [old_folder], |r| r.get::<_, Option<bool>>(0)).ok().flatten().unwrap_or(false);
    if was_wiki {
        release_note(conn, note_id, "release", now);
    }
    // ③ 원천(받은편지함)으로 옮겼다 → 원장에서 빼 다음 실행이 다시 정돈한다(L1 ⓕ, 3회 실패로 `dismissed` 된 노트도 이걸로 풀린다).
    if let Err(e) = runs::ledger_release_if_source(conn, note_id, new_folder, now) {
        crate::diag::warn("automation", "ledger_release_failed", e.code().to_string());
    }
}

/// 이 노트의 섹션 역할 행을 풀어 준다(`user_released=1`) + 개선 로그. 역할 행이 없으면(사람이 만든 노트) 아무것도 안 한다.
fn release_note(conn: &Connection, note_id: &str, event: &str, now: &str) {
    let wiki = crate::automation::slot::WIKI_ROLES_SQL;
    let aid: Option<String> = conn
        .query_row(
            &format!("SELECT r.automation_id FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 AND r.user_released=0 AND r.role IN ({wiki}) LIMIT 1"),
            [note_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let Some(aid) = aid else { return };
    let _ = conn.execute(
        &format!("UPDATE automation_section_roles SET user_released=1 WHERE role IN ({wiki}) AND section_id IN (SELECT id FROM sections WHERE note_id=?1)"),
        [note_id],
    );
    runs::log_event(conn, &aid, None, event, None, None, Some(note_id), None, now);
}

/// 사람이 내용잠금을 풀었다.
pub fn on_unlock(conn: &Connection, note_id: &str, now: &str) {
    release_note(conn, note_id, "unlock", now);
}

/// 사람이 태그를 뺐다(`removed` = 이름들).
pub fn on_tags_removed(conn: &Connection, note_id: &str, removed: &[String], now: &str) {
    if removed.is_empty() {
        return;
    }
    let Some((run, v, at)) = last_journal(conn, note_id, "set_meta") else { return };
    if !within_window(&at, now) {
        return;
    }
    let names = |x: &Value| -> Vec<String> { x.as_array().map(|a| a.iter().filter_map(|t| t.as_str().map(|s| s.to_lowercase())).collect()).unwrap_or_default() };
    let (pre, post) = (names(&v["pre"]["tags"]), names(&v["post"]["tags"]));
    let added: Vec<&String> = post.iter().filter(|t| !pre.contains(t)).collect();
    if removed.iter().any(|r| added.contains(&&r.to_lowercase())) {
        if let Some(aid) = automation_of_run(conn, &run) {
            runs::log_event(conn, &aid, Some(&run), "override_tag", Some("set_meta"), None, Some(note_id), None, now);
        }
    }
}
