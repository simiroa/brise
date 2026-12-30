// automation/lint.rs — 정돈마다 도는 위키 점검(PLAN-2026-11-02-brain-longevity L8). 모델 호출 없음, SQL·문자열만.
//
// ① `mark_log_lines` — 코드 소유 유지보수 경로(L6 `archive_old_log` 와 같은 길, plan_apply 밖): 기록 줄이 인용한 노트가
//    · 영구 삭제됐으면(행 없음 — 휴지통은 그대로) 줄 끝 " · 출처 없음" + 그 노트로 가는 내부 링크 첨부·출처 행 정리
//    · 대체됐으면(지식 봉투 `superseded_by`, K1) 줄 끝 " · 대체됨 → [새 판](note://…)"
//    줄은 지우지 않는다(사람 글 수정 없음·변경 흔적). 표식 붙은 줄은 지식 모델 입력에서 빠진다(wiki.rs `LogEntry::retired`).
//    저널(update_section)에 남아 되돌리기로 원상.
// ② `lint` — 보고서 "점검" 칸의 숫자: 고아 주제·출처 없음 줄·깨진 note:// 링크·제목 중복·만료 씨앗, 그리고 보관 제안(1년 넘게 인용 없는 자료).
use super::wiki::{self, NO_SOURCE_MARK, SUPERSEDED_MARK};
use crate::error::{db as dberr, AppResult};
use crate::repo::ai::plan_apply::AiPlanActionPayload;
use crate::repo::automation::journal;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;

/// 보관 제안 문턱 — 이만큼 지나도록 어디서도 인용되지 않은 자료(L8). 열람 기록은 없다(이벤트에 use_open 없음).
pub const ARCHIVE_AFTER_DAYS: i64 = 365;

fn note_state(conn: &Connection, id: &str) -> AppResult<Option<Option<(String, String)>>> {
    // None = 행 없음(영구 삭제) · Some(None) = 살아 있고 대체 없음 · Some(Some((id, title))) = 살아 있는 새 판으로 대체됨.
    let exists = conn.query_row("SELECT 1 FROM notes WHERE id=?1", [id], |_| Ok(())).optional().map_err(dberr)?.is_some();
    if !exists {
        return Ok(None);
    }
    let sup: Option<(String, String)> = conn
        .query_row(
            "SELECT n.id, n.title FROM note_knowledge k JOIN notes n ON n.id=k.superseded_by WHERE k.note_id=?1 AND n.deleted_at IS NULL",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(dberr)?;
    Ok(Some(sup))
}

/// 한 줄에 붙일 표식 — 없으면 None(이미 붙었거나 붙일 일 없음).
fn mark_for(line: &str, state: &Option<Option<(String, String)>>) -> Option<String> {
    if line.contains(NO_SOURCE_MARK) || line.contains(SUPERSEDED_MARK) {
        return None;
    }
    match state {
        None => Some(NO_SOURCE_MARK.to_string()),
        Some(Some((id, title))) => Some(format!("{SUPERSEDED_MARK} → {}", wiki::md_link(title, id))),
        Some(None) => None,
    }
}

/// 위키 폴더의 모든 주제 노트 — 기록·지난 기록 섹션의 줄에 표식을 붙인다. 반환 = (출처 없음, 대체됨) 붙인 줄 수.
pub fn mark_log_lines(conn: &mut Connection, run_id: &str, wiki_folder: &str, now: &str) -> AppResult<(usize, usize)> {
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.note_id, s.body_md, s.ai_origin FROM sections s JOIN notes n ON n.id=s.note_id
             LEFT JOIN automation_section_roles r ON r.section_id=s.id
             WHERE n.folder_id=?1 AND n.deleted_at IS NULL AND COALESCE(r.user_released, 0)=0 AND (r.role='log' OR s.name LIKE '% ' || ?2)",
        )
        .map_err(dberr)?;
    let sections = stmt
        .query_map(rusqlite::params![wiki_folder, wiki::PAST_LOG_SUFFIX], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?)))
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    drop(stmt);
    let mut cache: HashMap<String, Option<Option<(String, String)>>> = HashMap::new();
    let (mut gone, mut superseded) = (0, 0);
    let mut sup_by: Vec<String> = vec![]; // 한 섹션에서 대체로 표식된 줄의 대체 노트 id — 커밋 뒤 이유 코드로
    for (sid, note_id, body, origin) in sections {
        let mut changed = false;
        let mut dead: Vec<String> = vec![];
        sup_by.clear();
        let lines: Vec<String> = body
            .lines()
            .map(|line| {
                let Some(m) = wiki::log_line_re().captures(line.trim()) else { return line.to_string() };
                let src = m[3].to_string();
                if !cache.contains_key(&src) {
                    let st = note_state(conn, &src).unwrap_or(Some(None));
                    cache.insert(src.clone(), st);
                }
                let st = &cache[&src];
                match mark_for(line, st) {
                    Some(mark) => {
                        changed = true;
                        if st.is_none() {
                            gone += 1;
                            dead.push(src);
                        } else {
                            superseded += 1;
                            if let Some(Some((by, _))) = st {
                                sup_by.push(by.clone());
                            }
                        }
                        format!("{}{mark}", line.trim_end())
                    }
                    None => line.to_string(),
                }
            })
            .collect();
        if !changed {
            continue;
        }
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(dberr)?;
        crate::repo::sections::write_body_tx(&tx, &note_id, &sid, &lines.join("\n"), now)?;
        let p = AiPlanActionPayload { section_id: Some(sid.clone()), ..Default::default() };
        journal::record(&tx, run_id, "update_section", &note_id, &p, json!({ "body_md": body, "ai_origin": origin }), now)?;
        for d in &dead {
            // 죽은 출처로 가는 내부 링크 첨부 — 백링크·관계도에 유령 선이 남지 않게. 출처 행도 같이(K1 한 경로).
            tx.execute("DELETE FROM attachments WHERE note_id=?1 AND kind='internal' AND url=?2", rusqlite::params![note_id, d]).map_err(dberr)?;
            crate::repo::knowledge::uncite_note(&tx, &note_id, d)?;
        }
        crate::repo::fts::fts_upsert(&tx, &note_id)?;
        tx.commit().map_err(dberr)?;
        for d in &dead {
            crate::repo::automation::note_trace::put(conn, &note_id, None, Some(run_id), crate::repo::automation::note_trace::act::MARKED, crate::repo::automation::note_trace::Reason::SourceDeleted, Some(&json!({ "source": d })), now);
        }
        for by in &sup_by {
            crate::repo::automation::note_trace::put(conn, &note_id, None, Some(run_id), crate::repo::automation::note_trace::act::MARKED, crate::repo::automation::note_trace::Reason::SupersededBy, Some(&json!({ "by": by })), now);
        }
    }
    Ok((gone, superseded))
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Lint {
    /// 근거 줄이 하나도 없는 AI 주제.
    pub orphan_topics: Vec<(String, String)>,
    /// "출처 없음" 표식이 붙은 기록 줄 수.
    pub no_source_lines: usize,
    /// 요약에 있는 note:// 링크 중 노트가 없는(휴지통·삭제) 것이 있는 주제.
    pub broken_links: Vec<(String, String)>,
    /// 제목 표기(norm_title)가 같은 주제 — 둘째부터.
    pub duplicate_titles: Vec<(String, String)>,
    /// 목차에서 빠진(90일 지난) 씨앗 수.
    pub expired_seeds: usize,
    /// 1년 넘게 어디서도 인용되지 않은 자료 노트 — 보관 제안(승인 등급).
    pub archive_candidates: Vec<(String, String)>,
}

impl Lint {
    pub fn is_clean(&self) -> bool {
        self.orphan_topics.is_empty() && self.no_source_lines == 0 && self.broken_links.is_empty() && self.duplicate_titles.is_empty() && self.expired_seeds == 0 && self.archive_candidates.is_empty()
    }

    pub fn to_json(&self) -> Value {
        json!({ "orphan_topics": self.orphan_topics.len(), "no_source_lines": self.no_source_lines, "broken_links": self.broken_links.len(), "duplicate_titles": self.duplicate_titles.len(), "expired_seeds": self.expired_seeds, "archive_candidates": self.archive_candidates.len() })
    }
}

fn note_link_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"note://([0-9A-Za-z_-]+)").unwrap())
}

pub fn lint(conn: &Connection, workspace_id: &str, now: &str) -> AppResult<Lint> {
    let mut out = Lint::default();
    let Some(wiki_folder) = crate::repo::automation::brain::wiki_folder_of(conn, workspace_id) else { return Ok(out) };
    let index = crate::repo::automation::brain::index_note_of(conn, workspace_id);
    let topics = wiki::load_topics(conn, &wiki_folder, index.as_deref())?;
    let mut seen: HashMap<String, ()> = HashMap::new();
    let live = |id: &str| -> bool { conn.query_row("SELECT 1 FROM notes WHERE id=?1 AND deleted_at IS NULL", [id], |_| Ok(())).optional().ok().flatten().is_some() };
    for t in topics.iter().filter(|t| t.has_roles) {
        if t.logged_ids().is_empty() {
            out.orphan_topics.push((t.id.clone(), t.title.clone()));
        }
        out.no_source_lines += t.log.iter().filter(|l| l.retired && !live(&l.source_id)).count();
        if let Some((_, summary)) = &t.summary_section {
            if note_link_re().captures_iter(summary).any(|m| !live(&m[1])) {
                out.broken_links.push((t.id.clone(), t.title.clone()));
            }
        }
        if seen.insert(t.key.clone(), ()).is_some() {
            out.duplicate_titles.push((t.id.clone(), t.title.clone()));
        }
    }
    let now_t = crate::repo::automation::runs::parse_ts(now);
    // 씨앗은 위키 가꾸기 단계 것(7차 Z5) — 첫 위키 단계, 없으면 분류 단계(씨앗 0 — 보관 제안만 센다).
    let owner = match crate::repo::automation::runs::state_of(conn, workspace_id, "wiki")? {
        Some(s) => Some(s),
        None => crate::repo::automation::runs::state_of(conn, workspace_id, "tidy")?,
    };
    if let (Some(now_t), Some(tidy)) = (now_t, owner) {
        out.expired_seeds = wiki::load_seeds(conn, &tidy.id)?.iter().filter(|s| crate::repo::automation::runs::parse_ts(&s.at).is_some_and(|at| at < now_t - chrono::Duration::days(wiki::SEED_INDEX_DAYS))).count();
        let archive_cut = (now_t - chrono::Duration::days(ARCHIVE_AFTER_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let mut stmt = conn
            .prepare(
                "SELECT n.id, n.title FROM notes n JOIN folders f ON f.id=n.folder_id
                 WHERE f.workspace_id=?1 AND f.auto_role='material' AND n.deleted_at IS NULL AND n.archived_at IS NULL AND n.updated_at < ?2
                   AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.kind='internal' AND a.url=n.id)
                   AND NOT EXISTS (SELECT 1 FROM note_citations c WHERE c.resource='note://' || n.id)
                 ORDER BY n.updated_at, n.id LIMIT 50",
            )
            .map_err(dberr)?;
        out.archive_candidates = stmt
            .query_map(rusqlite::params![workspace_id, archive_cut], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(dberr)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(dberr)?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::automation::{brain, runs};
    use rusqlite::params;

    fn note_in(conn: &mut Connection, folder: &str, title: &str) -> String {
        crate::repo::notes::create(conn, folder, Some(title.into()), None).unwrap().note.id
    }

    /// (conn, ws, 위키 폴더, 정돈 정의 id)
    fn setup() -> (Connection, String, String, String) {
        let (conn, ws) = crate::automation::report::tests::setup();
        let wiki = brain::wiki_folder_of(&conn, &ws).unwrap();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        (conn, ws, wiki, tidy)
    }

    fn topic(conn: &mut Connection, wiki: &str, tidy: &str, title: &str, log: &str) -> (String, String) {
        let id = note_in(conn, wiki, title);
        let sum = crate::repo::sections::create_with_body_and_kind_and_origin(conn, &id, Some("요약".into()), "요약".into(), None, Some(format!("automation:{tidy}"))).unwrap().id;
        let lg = crate::repo::sections::create_with_body_and_kind_and_origin(conn, &id, Some("기록".into()), log.into(), None, Some(format!("automation:{tidy}"))).unwrap().id;
        for (s, r) in [(&sum, "summary"), (&lg, "log")] {
            conn.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, ?2, ?3)", params![s, tidy, r]).unwrap();
        }
        (id, lg)
    }

    fn body(conn: &Connection, sid: &str) -> String {
        conn.query_row("SELECT body_md FROM sections WHERE id=?1", [sid], |r| r.get(0)).unwrap()
    }

    /// 대체된 출처 → "· 대체됨 → 새 판", 영구 삭제된 출처 → "· 출처 없음" + 링크 첨부 정리, 휴지통 출처는 그대로.
    /// 두 번째 실행은 아무것도 안 하고, 표식 줄은 모델 입력에서 빠지며, 되돌리기로 원상.
    #[test]
    fn marks_superseded_and_deleted_sources_once_keeps_lines_and_undo_restores() {
        let (mut conn, ws, wiki, tidy) = setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let live = note_in(&mut conn, &material, "살아 있음");
        let old = note_in(&mut conn, &material, "옛 결정");
        let new = note_in(&mut conn, &material, "새 결정");
        let trashed = note_in(&mut conn, &material, "휴지통");
        crate::repo::knowledge::set_lifecycle(&conn, &old, Some("past"), Some(&new)).unwrap();
        conn.execute("UPDATE notes SET deleted_at='2026-11-01T00:00:00Z' WHERE id=?1", [&trashed]).unwrap();
        let lines = [live.as_str(), old.as_str(), "gone-id", trashed.as_str()].iter().map(|id| wiki::log_line("2026-10-01", None, "t", id)).collect::<Vec<_>>().join("\n");
        let (t, lg) = topic(&mut conn, &wiki, &tidy, "주제", &lines);
        conn.execute("INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES ('att-gone', ?1, 'x', 'internal', 'gone-id', 0, 'x')", [&t]).unwrap();
        let run = runs::create_run(&conn, &tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();

        assert_eq!(mark_log_lines(&mut conn, &run, &wiki, "2026-11-03T00:00:00Z").unwrap(), (1, 1));
        let b = body(&conn, &lg);
        let got: Vec<&str> = b.lines().collect();
        assert_eq!(got.len(), 4, "줄은 보존");
        assert!(!got[0].contains(NO_SOURCE_MARK) && !got[0].contains(SUPERSEDED_MARK));
        assert!(got[1].ends_with(&format!("{SUPERSEDED_MARK} → [새 결정](note://{new})")), "{b}");
        assert!(got[2].ends_with(NO_SOURCE_MARK), "{b}");
        assert!(!got[3].contains(NO_SOURCE_MARK), "휴지통 출처는 무변화");
        let links: i64 = conn.query_row("SELECT COUNT(*) FROM attachments WHERE note_id=?1 AND url='gone-id'", [&t], |r| r.get(0)).unwrap();
        assert_eq!(links, 0, "죽은 출처 링크 첨부는 정리");
        let topic_now = wiki::load_topic(&conn, &t).unwrap().unwrap();
        assert_eq!(topic_now.log.iter().filter(|l| l.retired).count(), 2);
        assert_eq!(topic_now.logged_ids().len(), 4, "다시 기록 막기는 그대로");

        assert_eq!(mark_log_lines(&mut conn, &run, &wiki, "2026-11-03T00:01:00Z").unwrap(), (0, 0), "두 번째는 없음");
        crate::repo::automation::journal::undo(&mut conn, &run, None, "2026-11-03T01:00:00Z").unwrap();
        assert_eq!(body(&conn, &lg), lines);
    }

    /// A7 — 사람이 꺼내 간(user_released) 기록 섹션은 점검이 표식을 붙이지 않는다.
    #[test]
    fn released_log_section_is_not_marked() {
        let (mut conn, ws, wiki, tidy) = setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let _ = note_in(&mut conn, &material, "자료");
        let lines = wiki::log_line("2026-10-01", None, "t", "gone-id");
        let (_, lg) = topic(&mut conn, &wiki, &tidy, "주제", &lines);
        conn.execute("UPDATE automation_section_roles SET user_released=1 WHERE section_id=?1", [&lg]).unwrap();
        let run = runs::create_run(&conn, &tidy, "schedule", false, "2026-11-03T00:00:00Z").unwrap();
        assert_eq!(mark_log_lines(&mut conn, &run, &wiki, "2026-11-03T00:00:00Z").unwrap(), (0, 0));
        assert_eq!(body(&conn, &lg), lines);
    }

    #[test]
    fn lint_counts_orphans_duplicates_broken_links_and_suggests_archiving_uncited_old_material() {
        let (mut conn, ws, wiki, tidy) = setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let cited_old = note_in(&mut conn, &material, "인용된 옛 자료");
        let uncited_old = note_in(&mut conn, &material, "잊힌 옛 자료");
        let uncited_new = note_in(&mut conn, &material, "새 자료");
        for id in [&cited_old, &uncited_old] {
            conn.execute("UPDATE notes SET updated_at='2024-01-01T00:00:00Z' WHERE id=?1", [id]).unwrap();
        }
        let (a, _) = topic(&mut conn, &wiki, &tidy, "러닝", &wiki::log_line("2026-10-01", None, "t", &cited_old));
        crate::repo::knowledge::cite_note(&conn, &a, &cited_old).unwrap();
        topic(&mut conn, &wiki, &tidy, "러닝 ", ""); // 같은 제목 표기 + 근거 없음
        conn.execute("UPDATE sections SET body_md='요약 [x](note://missing-note)' WHERE note_id=?1 AND name='요약'", [&a]).unwrap();
        let l = lint(&conn, &ws, "2026-11-03T00:00:00Z").unwrap();
        assert_eq!(l.orphan_topics.len(), 1);
        assert_eq!(l.duplicate_titles.len(), 1);
        assert_eq!(l.broken_links.iter().map(|x| x.0.clone()).collect::<Vec<_>>(), vec![a.clone()]);
        let arch: Vec<String> = l.archive_candidates.iter().map(|x| x.0.clone()).collect();
        assert!(arch.contains(&uncited_old) && !arch.contains(&cited_old) && !arch.contains(&uncited_new), "{arch:?}");
    }

    /// 만료 시점 — AI 갱신마다 갱신+180일, 사용자가 더 길게(1년) 잡은 값은 181일째 갱신에도 그대로. 사람 노트엔 없음.
    #[test]
    fn stale_after_defaults_to_180_days_and_keeps_a_longer_user_value() {
        let (mut conn, _ws, wiki, tidy) = setup();
        let (t, _) = topic(&mut conn, &wiki, &tidy, "주제", "");
        crate::repo::knowledge::note_written(&conn, &t, crate::repo::knowledge::Writer::Ai, "2026-01-01T00:00:00Z").unwrap();
        assert_eq!(crate::repo::knowledge::get(&conn, &t).unwrap().stale_after.as_deref(), Some("2026-06-30T00:00:00Z"));
        crate::repo::knowledge::set_stale_after(&conn, &t, "2027-01-01T00:00:00Z").unwrap();
        crate::repo::knowledge::note_written(&conn, &t, crate::repo::knowledge::Writer::Ai, "2026-07-01T00:00:00Z").unwrap();
        assert_eq!(crate::repo::knowledge::get(&conn, &t).unwrap().stale_after.as_deref(), Some("2027-01-01T00:00:00Z"));
        let plain = note_in(&mut conn, &wiki, "사람 노트");
        crate::repo::knowledge::note_written(&conn, &plain, crate::repo::knowledge::Writer::Ai, "2026-01-01T00:00:00Z").unwrap();
        assert_eq!(crate::repo::knowledge::get(&conn, &plain).unwrap().stale_after, None);
    }

    /// 지난 주제(수명 지난 또는 만료 지남)는 목차의 "지난 주제" 구역으로.
    #[test]
    fn past_topics_go_under_the_past_heading_in_the_index() {
        let (mut conn, _ws, wiki, tidy) = setup();
        let (cur, _) = topic(&mut conn, &wiki, &tidy, "현재 주제", "");
        let (old, _) = topic(&mut conn, &wiki, &tidy, "옛 주제", "");
        let (exp, _) = topic(&mut conn, &wiki, &tidy, "만료 주제", "");
        crate::repo::knowledge::set_lifecycle(&conn, &old, Some("past"), None).unwrap();
        crate::repo::knowledge::set_stale_after(&conn, &exp, "2020-01-01T00:00:00Z").unwrap();
        let topics = wiki::load_topics(&conn, &wiki, None).unwrap();
        let body = wiki::index_body(&topics, &[]);
        let (head, tail) = body.split_once(wiki::PAST_TOPICS_HEADING).expect("지난 주제 구역");
        assert!(head.contains(&format!("note://{cur}")) && !head.contains(&format!("note://{old}")));
        assert!(tail.contains(&format!("note://{old}")) && tail.contains(&format!("note://{exp}")));
    }
}
