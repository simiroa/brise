// automation/merge.rs — 위키 주제 병합(PLAN-2026-11-02-brain-longevity L7, GRILL Q8·R4, 2026-11-03 오너 결정).
//
// 후보 쌍 = ① 제목 표기만 다름(norm_title 이 같다) ② 한쪽 제목이 다른 쪽의 등록 별명 ③ 지식 모델이 낸 중복(`duplicate_topics`).
// 남는 쪽 = 기록 줄이 더 많은 주제(같으면 먼저 만든 쪽). 병합 = 다른 쪽 기록 줄을 원래 날짜 그대로 남는 쪽 기록에 합쳐 날짜순 정렬 ·
// 내부 링크(LinkNotes)·별명을 남는 쪽으로 · 옛 제목은 별명 · 다른 쪽은 휴지통. 저널로 되돌리기(update_section·link_notes·alias_add·delete_note).
// **자동**(정책 SureMerge + Trash 예외 ai_topic_sure_merge)은 두 주제 모두 AI 가 만들고 사람이 손대지 않았을 때만, ③ 은 거기에 작은 쪽이
// 기록 3줄 이하일 때만. 그 밖(꺼낸 주제·사람 검토됨·사람이 고친 주제·둘 다 큼)은 보고서 모달의 [합치기] 칩(승인, `brain_topic_merge`).
use super::policy::{self, Action, Ctx, Grade};
use super::wiki::{self, Topic, LOG_SECTION};
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::plan_apply::AiPlanActionPayload;
use crate::repo::automation::journal;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;

/// 모델 중복(③)을 자동으로 합치는 작은 쪽의 기록 줄 상한.
pub const SMALL_TOPIC_LINES: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MergeSuggestion {
    pub keep_id: String,
    pub keep_title: String,
    pub drop_id: String,
    pub drop_title: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reason {
    SameTitle,
    Alias,
    Model,
}

/// AI 가 만들고 사람이 손대지 않은 주제인가 — 역할 행이 있고 · 모든 섹션이 AI 글이고 · 꺼내 가지 않았고 · 잠금이 그대로고 · 사람 검토됨이 아니다.
fn untouched_ai_topic(conn: &Connection, t: &Topic) -> AppResult<bool> {
    if !t.has_roles {
        return Ok(false);
    }
    let human_section: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sections WHERE note_id=?1 AND ai_origin IS NULL)", [&t.id], |r| r.get(0)).map_err(dberr)?;
    let released: bool = conn
        .query_row(&format!("SELECT EXISTS(SELECT 1 FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 AND r.user_released=1 AND r.role IN ({}))", super::slot::WIKI_ROLES_SQL), [&t.id], |r| r.get(0))
        .map_err(dberr)?;
    let locked: bool = conn.query_row("SELECT content_locked=1 FROM notes WHERE id=?1", [&t.id], |r| r.get(0)).map_err(dberr)?;
    let reviewed = crate::repo::knowledge::get(conn, &t.id)?.trust == "reviewed";
    Ok(!human_section && !released && locked && !reviewed)
}

fn candidate_pairs(topics: &[Topic], model: &[(String, String)]) -> Vec<(usize, usize, Reason)> {
    let mut out = vec![];
    for i in 0..topics.len() {
        for j in (i + 1)..topics.len() {
            let (a, b) = (&topics[i], &topics[j]);
            if a.key == b.key {
                out.push((i, j, Reason::SameTitle));
            } else if a.alias_keys.contains(&b.key) || b.alias_keys.contains(&a.key) {
                out.push((i, j, Reason::Alias));
            }
        }
    }
    for (x, y) in model {
        let find = |title: &str| topics.iter().position(|t| t.matches(&super::run::norm_title(title)));
        if let (Some(i), Some(j)) = (find(x), find(y)) {
            if i != j && !out.iter().any(|(a, b, _)| (*a, *b) == (i.min(j), i.max(j))) {
                out.push((i.min(j), i.max(j), Reason::Model));
            }
        }
    }
    out
}

/// 한 번의 병합 판정·실행(정돈 실행 끝, 모델 호출 없음). 반환 = (자동으로 합친 (남은, 사라진) 쌍, 승인 칩으로 물을 제안).
pub fn merge_pass(conn: &mut Connection, run_id: &str, automation_id: &str, wiki_folder: &str, index_note: Option<&str>, model_pairs: &[(String, String)], now: &str) -> AppResult<(Vec<(String, String)>, Vec<MergeSuggestion>)> {
    let topics = wiki::load_topics(conn, wiki_folder, index_note)?;
    let mut done: HashSet<String> = HashSet::new();
    let (mut merged, mut suggestions) = (vec![], vec![]);
    for (i, j, reason) in candidate_pairs(&topics, model_pairs) {
        let (a, b) = (&topics[i], &topics[j]);
        if done.contains(&a.id) || done.contains(&b.id) {
            continue;
        }
        // 남는 쪽 = 기록 줄이 더 많은 주제, 같으면 먼저 만든 쪽(load_topics 는 created_at 순).
        let (keep, drop) = if b.logged_ids().len() > a.logged_ids().len() { (b, a) } else { (a, b) };
        let sure = untouched_ai_topic(conn, keep)? && untouched_ai_topic(conn, drop)? && (reason != Reason::Model || drop.logged_ids().len() <= SMALL_TOPIC_LINES);
        let auto = sure
            && policy::grade(Action::SureMerge, &Ctx::default()) == Grade::Auto
            && policy::grade(Action::Trash, &Ctx { ai_topic_sure_merge: true, ..Default::default() }) == Grade::Auto;
        if auto {
            merge_topics(conn, run_id, Some(&format!("automation:{automation_id}")), &keep.id, &drop.id, now)?;
            merged.push((keep.id.clone(), drop.id.clone()));
        } else if policy::grade(Action::UnsureMerge, &Ctx::default()) == Grade::Approve {
            suggestions.push(MergeSuggestion { keep_id: keep.id.clone(), keep_title: keep.title.clone(), drop_id: drop.id.clone(), drop_title: drop.title.clone() });
        }
        done.insert(a.id.clone());
        done.insert(b.id.clone());
    }
    Ok((merged, suggestions))
}

/// 기록 줄의 정렬 열쇠 — YYYY-MM-DD 는 그대로, 옛 MM-DD 는 출처 노트가 만들어진 해를 붙인다.
fn sort_key(conn: &Connection, line: &str) -> String {
    let Some(m) = wiki::log_line_re().captures(line.trim()) else { return String::new() };
    if m[1].len() == 10 {
        return m[1].to_string();
    }
    let year: Option<String> = conn.query_row("SELECT substr(created_at, 1, 4) FROM notes WHERE id=?1", [&m[3]], |r| r.get(0)).optional().ok().flatten();
    format!("{}-{}", year.unwrap_or_else(|| "0000".into()), &m[1])
}

/// 두 주제를 하나로(자동·승인 공통 관문). `keep` 의 기록 섹션에 `drop` 의 기록·지난 기록 줄을 합쳐 날짜순, 내부 링크·별명을 옮기고,
/// 옛 제목을 별명으로, `drop` 은 휴지통. 전부 저널 `run_id` 아래 — 되돌리기로 원상.
pub fn merge_topics(conn: &mut Connection, run_id: &str, actor: Option<&str>, keep_id: &str, drop_id: &str, now: &str) -> AppResult<()> {
    if keep_id == drop_id {
        return Err(AppError::Validation("cannot merge a topic into itself".into()));
    }
    let keep = wiki::load_topic(conn, keep_id)?.ok_or_else(|| AppError::NotFound(format!("topic not found: {keep_id}")))?;
    let drop = wiki::load_topic(conn, drop_id)?.ok_or_else(|| AppError::NotFound(format!("topic not found: {drop_id}")))?;
    let drop_lines: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT s.body_md FROM sections s LEFT JOIN automation_section_roles r ON r.section_id=s.id
                 WHERE s.note_id=?1 AND (r.role='log' OR s.name LIKE '% ' || ?2) ORDER BY s.position",
            )
            .map_err(dberr)?;
        let bodies = stmt.query_map(params![drop_id, wiki::PAST_LOG_SUFFIX], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
        bodies.iter().flat_map(|b| b.lines().filter(|l| wiki::log_line_re().is_match(l.trim())).map(str::to_string).collect::<Vec<_>>()).collect()
    };
    if keep.log_section.as_ref().is_some_and(|(sid, _)| super::slot::is_released(conn, sid)) {
        return Err(AppError::Conflict("merge: the keep topic's log section was released by the user".into()));
    }
    let have: HashSet<String> = keep.logged_ids().into_iter().collect();
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(dberr)?;
    // ① 기록 — 남는 쪽 줄 + 아직 없는 출처의 줄, 날짜순(안정 정렬 — 같은 날은 원래 순서). 기록 줄 아닌 줄은 위에 그대로.
    let fresh: Vec<String> = drop_lines.into_iter().filter(|l| wiki::log_line_re().captures(l.trim()).is_some_and(|m| !have.contains(&m[3]))).collect();
    if !fresh.is_empty() {
        match &keep.log_section {
            Some((sid, body)) => {
                let (entries, other): (Vec<&str>, Vec<&str>) = body.lines().partition(|l| wiki::log_line_re().is_match(l.trim()));
                let mut all: Vec<String> = entries.into_iter().map(str::to_string).chain(fresh).collect();
                all.sort_by_cached_key(|l| sort_key(&tx, l));
                let next = other.into_iter().map(str::to_string).chain(all).collect::<Vec<_>>().join("\n");
                let origin: Option<String> = tx.query_row("SELECT ai_origin FROM sections WHERE id=?1", [sid], |r| r.get(0)).map_err(dberr)?;
                crate::repo::sections::write_body_tx(&tx, keep_id, sid, &next, now)?;
                journal::record(&tx, run_id, "update_section", keep_id, &AiPlanActionPayload { section_id: Some(sid.clone()), ..Default::default() }, json!({ "body_md": body, "ai_origin": origin }), now)?;
            }
            None => {
                let mut all = fresh;
                all.sort_by_cached_key(|l| sort_key(&tx, l));
                let tidy: Option<String> = tx
                    .query_row(&format!("SELECT r.automation_id FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 AND r.role IN ({}) LIMIT 1", super::slot::WIKI_ROLES_SQL), [keep_id], |r| r.get(0))
                    .optional()
                    .map_err(dberr)?;
                let tag = tidy.as_deref().map(|t| format!("automation:{t}")).unwrap_or_else(|| "automation".into());
                let body = all.join("\n");
                match &tidy {
                    Some(t) => {
                        super::slot::ensure(&tx, keep_id, "log", Some(t), LOG_SECTION, "text", &body, &tag)?;
                    }
                    None => {
                        crate::repo::sections::append_text_tx(&tx, keep_id, Some(LOG_SECTION), &body, &tag, now)?;
                    }
                }
                journal::record(&tx, run_id, "append_section", keep_id, &AiPlanActionPayload::default(), json!({}), now)?;
            }
        }
    }
    // ② 내부 링크(LinkNotes) — 사라지는 쪽이 이은 노트를 남는 쪽도 잇는다(note:// 출처와 한 경로, K1).
    let targets: Vec<String> = {
        let mut stmt = tx.prepare("SELECT url FROM attachments WHERE note_id=?1 AND kind='internal' AND url IS NOT NULL").map_err(dberr)?;
        let rows = stmt.query_map([drop_id], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
        rows
    };
    for to in targets.into_iter().filter(|t| t != keep_id) {
        let live = tx.query_row("SELECT 1 FROM notes WHERE id=?1", [&to], |_| Ok(())).optional().map_err(dberr)?.is_some();
        let linked = tx.query_row("SELECT 1 FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", params![keep_id, to], |_| Ok(())).optional().map_err(dberr)?.is_some();
        if live && !linked {
            crate::repo::knowledge::cite_note(&tx, keep_id, &to)?;
            journal::record(&tx, run_id, "link_notes", keep_id, &AiPlanActionPayload { to_note_id: Some(to.clone()), ..Default::default() }, json!({}), now)?;
        }
    }
    // ③ 별명 — 옛 제목 + 옛 별명을 남는 쪽으로.
    let mut added: Vec<String> = vec![];
    for alias in std::iter::once(drop.title.clone()).chain(wiki::aliases_of(&tx, drop_id)?.into_iter().map(|(a, _)| a)) {
        if wiki::add_alias(&tx, keep_id, &alias, now)? {
            added.push(super::run::norm_title(&alias));
        }
    }
    if !added.is_empty() {
        journal::record_raw(&tx, run_id, "alias_add", keep_id, json!({ "alias_keys": added }), now)?;
    }
    crate::repo::fts::fts_upsert(&tx, keep_id)?;
    tx.commit().map_err(dberr)?;
    // ④ 사라지는 쪽은 휴지통(삭제 아님 — 되돌리기·휴지통 복구 둘 다 된다).
    // 저널 없이 휴지통에 남지 않게 — 기록이 실패하면 되돌린다(함정 9, 분류의 빈 노트 휴지통과 같은 복원 — W3 E4). 휴지통 자체가 실패하면 합치기는 끝났고 노트가 남는다:
    // 다음 실행이 같은 합치기를 다시 한다(남는 쪽 기록은 출처 id 로 중복이 걸러진다 — 멱등).
    crate::repo::notes::delete_as(conn, drop_id, actor)?;
    if let Err(e) = journal::record_trash(conn, run_id, drop_id, now) {
        let _ = crate::repo::notes::restore(conn, drop_id); // silent-ok: 복원 실패는 원 오류가 이미 위로 간다 — 휴지통 30일 복구가 안전망
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::automation::{brain, runs};

    struct W {
        conn: Connection,
        wiki: String,
        tidy: String,
        material: String,
    }

    fn setup() -> W {
        let (conn, ws) = crate::automation::report::tests::setup();
        let wiki = brain::wiki_folder_of(&conn, &ws).unwrap();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        W { conn, wiki, tidy, material }
    }

    fn source(w: &mut W, title: &str, created: &str) -> String {
        let id = crate::repo::notes::create(&mut w.conn, &w.material, Some(title.into()), None).unwrap().note.id;
        w.conn.execute("UPDATE notes SET created_at=?1 WHERE id=?2", params![created, id]).unwrap();
        id
    }

    /// AI 주제 하나 — 요약·기록 역할, 잠금, 기록 줄은 (날짜, 출처) 목록.
    fn topic(w: &mut W, title: &str, lines: &[(&str, &str)]) -> String {
        let id = crate::repo::notes::create(&mut w.conn, &w.wiki, Some(title.into()), None).unwrap().note.id;
        let origin = format!("automation:{}", w.tidy);
        w.conn.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", params![origin, id]).unwrap();
        let sum: String = w.conn.query_row("SELECT id FROM sections WHERE note_id=?1", [&id], |r| r.get(0)).unwrap();
        let body = lines.iter().map(|(d, s)| wiki::log_line(d, None, "t", s)).collect::<Vec<_>>().join("\n");
        let log = crate::repo::sections::create_with_body_and_kind_and_origin(&mut w.conn, &id, Some(LOG_SECTION.into()), body, None, Some(origin)).unwrap().id;
        for (s, r) in [(&sum, "summary"), (&log, "log")] {
            w.conn.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, ?2, ?3)", params![s, w.tidy, r]).unwrap();
        }
        w.conn.execute("UPDATE notes SET content_locked=1 WHERE id=?1", [&id]).unwrap();
        id
    }

    fn log_of(w: &W, id: &str) -> String {
        w.conn.query_row("SELECT s.body_md FROM sections s JOIN automation_section_roles r ON r.section_id=s.id WHERE s.note_id=?1 AND r.role='log'", [id], |r| r.get(0)).unwrap()
    }

    fn trashed(w: &W, id: &str) -> bool {
        w.conn.query_row("SELECT deleted_at IS NOT NULL FROM notes WHERE id=?1", [id], |r| r.get(0)).unwrap()
    }

    /// "러닝"(2줄)·"달리기"(20줄) + 모델 중복 → 자동 병합: 달리기가 남고 러닝 줄이 날짜순으로 합쳐지고, 러닝은 휴지통·별명, 되돌리기로 원상.
    #[test]
    fn model_duplicate_with_a_small_side_merges_automatically_and_undo_restores() {
        let mut w = setup();
        let small: Vec<String> = (0..2).map(|i| source(&mut w, &format!("r{i}"), "2026-01-01T00:00:00Z")).collect();
        let big: Vec<String> = (0..20).map(|i| source(&mut w, &format!("d{i}"), "2026-01-01T00:00:00Z")).collect();
        let run_lines: Vec<(&str, &str)> = vec![("2026-03-15", small[0].as_str()), ("2026-05-01", small[1].as_str())];
        let dal_lines: Vec<(String, &str)> = big.iter().enumerate().map(|(i, s)| (format!("2026-{:02}-01", (i % 12) + 1), s.as_str())).collect();
        let dal_ref: Vec<(&str, &str)> = dal_lines.iter().map(|(d, s)| (d.as_str(), *s)).collect();
        let running = topic(&mut w, "러닝", &run_lines);
        let dal = topic(&mut w, "달리기", &dal_ref);
        crate::repo::knowledge::cite_note(&w.conn, &running, &small[0]).unwrap();
        let before = log_of(&w, &dal);
        let run = runs::create_run(&w.conn, &w.tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();
        let (merged, sugg) = merge_pass(&mut w.conn, &run, &w.tidy.clone(), &w.wiki.clone(), None, &[("러닝".into(), "달리기".into())], "2026-11-03T00:00:00Z").unwrap();
        assert_eq!((merged, sugg.len()), (vec![(dal.clone(), running.clone())], 0));
        let after = log_of(&w, &dal);
        assert_eq!(after.lines().count(), 22);
        let dates: Vec<String> = after.lines().map(|l| wiki::log_line_re().captures(l).unwrap()[1].to_string()).collect();
        let mut sorted = dates.clone();
        sorted.sort();
        assert_eq!(dates, sorted, "날짜순");
        assert!(trashed(&w, &running));
        // 자동 병합의 휴지통 활동 행은 자동화 주체로 남는다(사람 활동 목록에서 빠짐).
        let actor: Option<String> = w.conn.query_row("SELECT actor FROM activity_log WHERE note_id=?1 AND kind='delete'", [&running], |r| r.get(0)).unwrap();
        assert_eq!(actor, Some(format!("automation:{}", w.tidy)));
        let t = wiki::load_topic(&w.conn, &dal).unwrap().unwrap();
        assert!(t.matches(&super::super::run::norm_title("러닝")), "옛 제목은 별명");
        let linked: i64 = w.conn.query_row("SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", params![dal, small[0]], |r| r.get(0)).unwrap();
        assert_eq!(linked, 1, "링크도 남는 쪽으로");

        journal::undo(&mut w.conn, &run, None, "2026-11-03T01:00:00Z").unwrap();
        assert!(!trashed(&w, &running));
        assert_eq!(log_of(&w, &dal), before);
        assert!(!wiki::load_topic(&w.conn, &dal).unwrap().unwrap().matches(&super::super::run::norm_title("러닝")));
    }

    /// W3 E4 — 합친 뒤 휴지통 저널 기록이 실패하면 사라질 쪽 노트를 복원한다(저널 없는 휴지통 금지 — 되돌리기가 모르는 삭제가 남지 않게).
    #[test]
    fn w3_merge_restores_the_dropped_note_when_the_trash_journal_fails() {
        let mut w = setup();
        let srcs: Vec<String> = (0..3).map(|i| source(&mut w, &format!("s{i}"), "2026-01-01T00:00:00Z")).collect();
        let keep = topic(&mut w, "달리기", &[("2026-01-01", srcs[0].as_str()), ("2026-01-02", srcs[1].as_str())]);
        let drop = topic(&mut w, "러닝", &[("2026-02-01", srcs[2].as_str())]);
        w.conn.execute("CREATE TRIGGER no_trash_journal BEFORE INSERT ON automation_journal WHEN NEW.kind='delete_note' BEGIN SELECT RAISE(ABORT, 'boom'); END", []).unwrap();
        let run = runs::create_run(&w.conn, &w.tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();
        let r = merge_topics(&mut w.conn, &run, Some("automation:t"), &keep, &drop, "2026-11-03T00:00:00Z");
        assert!(r.is_err(), "저널 실패는 오류로 올라온다");
        assert!(!trashed(&w, &drop), "휴지통에 저널 없이 남지 않는다 — 복원");
    }

    /// 둘 다 크면(모델 중복) 제안만 · 꺼낸 주제·사람 검토됨 주제는 병합 0(제안만) · 같은 제목 표기는 크기와 무관하게 자동.
    #[test]
    fn large_released_or_reviewed_topics_are_only_suggested() {
        let mut w = setup();
        let srcs: Vec<String> = (0..10).map(|i| source(&mut w, &format!("s{i}"), "2026-01-01T00:00:00Z")).collect();
        let lines = |r: std::ops::Range<usize>| srcs[r].iter().map(|s| ("2026-01-01", s.as_str())).collect::<Vec<_>>();
        let a = topic(&mut w, "수면", &lines(0..5));
        let b = topic(&mut w, "잠", &lines(5..10));
        let run = runs::create_run(&w.conn, &w.tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();
        let (m, s) = merge_pass(&mut w.conn, &run, &w.tidy.clone(), &w.wiki.clone(), None, &[("수면".into(), "잠".into())], "2026-11-03T00:00:00Z").unwrap();
        assert!(m.is_empty());
        assert_eq!(s.iter().map(|x| (x.keep_id.clone(), x.drop_id.clone())).collect::<Vec<_>>(), vec![(a.clone(), b.clone())]);

        let c = topic(&mut w, "커피", &lines(0..1));
        let d = topic(&mut w, "커피 ", &lines(1..2));
        w.conn.execute("UPDATE automation_section_roles SET user_released=1 WHERE section_id IN (SELECT id FROM sections WHERE note_id=?1)", [&d]).unwrap();
        let (m, s) = merge_pass(&mut w.conn, &run, &w.tidy.clone(), &w.wiki.clone(), None, &[], "2026-11-03T00:00:00Z").unwrap();
        assert!(m.is_empty() && !trashed(&w, &d), "꺼낸 주제는 병합 0");
        assert!(s.iter().any(|x| [x.keep_id.as_str(), x.drop_id.as_str()].contains(&d.as_str())));
        let _ = c;

        let e = topic(&mut w, "독서", &lines(2..3));
        let f = topic(&mut w, "독서!", &lines(3..4));
        crate::repo::knowledge::set_human_verified(&w.conn, &f, true).unwrap();
        let (m, _) = merge_pass(&mut w.conn, &run, &w.tidy.clone(), &w.wiki.clone(), None, &[], "2026-11-03T00:00:00Z").unwrap();
        assert!(!m.iter().any(|(k, dr)| [k, dr].contains(&&f)), "사람 검토됨 주제는 자동 병합 대상 아님");
        let _ = e;
    }

    /// 별명으로 등록된 제목은 같은 주제 — 자동 병합.
    #[test]
    fn a_registered_alias_merges_automatically() {
        let mut w = setup();
        let s1 = source(&mut w, "a", "2026-01-01T00:00:00Z");
        let s2 = source(&mut w, "b", "2026-01-01T00:00:00Z");
        let keep = topic(&mut w, "달리기", &[("2026-01-02", s1.as_str()), ("2026-01-03", s2.as_str())]);
        wiki::add_alias(&w.conn, &keep, "조깅", "2026-01-01T00:00:00Z").unwrap();
        let s3 = source(&mut w, "c", "2026-01-01T00:00:00Z");
        let drop = topic(&mut w, "조깅", &[("2026-01-04", s3.as_str())]);
        let run = runs::create_run(&w.conn, &w.tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();
        let (m, _) = merge_pass(&mut w.conn, &run, &w.tidy.clone(), &w.wiki.clone(), None, &[], "2026-11-03T00:00:00Z").unwrap();
        assert_eq!(m, vec![(keep, drop.clone())]);
        assert!(trashed(&w, &drop));
    }
}
