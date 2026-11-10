// 출처 기록(PLAN-2026-11-10-brain-roles 0-A4, specs/db/schemas/provenance.sql). 값 열을 쓰는 비-사람 경로는 쓴 직후 여기 `stamp_*` 를 부른다.
// 사람 쓰기는 아무것도 안 해도 된다 — 트리거가 'human' 으로 되돌린다(값이 바뀌었는데 출처만 옛것인 거짓을 DB 가 막는다).
use crate::error::{db as dberr, AppResult};
use rusqlite::{params, Connection};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetBy {
    Human,
    Ai,
    Automation,
    Collect,
    Import,
    Default,
}

impl SetBy {
    pub fn as_str(self) -> &'static str {
        match self {
            SetBy::Human => "human",
            SetBy::Ai => "ai",
            SetBy::Automation => "automation",
            SetBy::Collect => "collect",
            SetBy::Import => "import",
            SetBy::Default => "default",
        }
    }
}

/// 정돈이 덮어써도 되는 출처 — 사람·가져오기·수집·승인된 AI 계획이 넣은 값은 제안으로만 바꾼다.
pub fn automation_may_overwrite(set_by: &str) -> bool {
    matches!(set_by, "default" | "automation")
}

pub fn stamp_date(conn: &Connection, note_id: &str, by: SetBy) -> AppResult<()> {
    conn.execute("UPDATE notes SET date_set_by=?1 WHERE id=?2", params![by.as_str(), note_id]).map(|_| ()).map_err(dberr)
}

pub fn stamp_region(conn: &Connection, note_id: &str, by: SetBy) -> AppResult<()> {
    conn.execute("UPDATE notes SET region_set_by=?1 WHERE id=?2", params![by.as_str(), note_id]).map(|_| ()).map_err(dberr)
}

pub fn stamp_status(conn: &Connection, note_id: &str, by: SetBy) -> AppResult<()> {
    conn.execute("UPDATE notes SET status_set_by=?1 WHERE id=?2", params![by.as_str(), note_id]).map(|_| ()).map_err(dberr)
}

/// 날짜·지역·상태 세 열을 한꺼번에(가져오기 — 번들이 값을 들고 온 노트).
pub fn stamp_all(conn: &Connection, note_id: &str, by: SetBy) -> AppResult<()> {
    conn.execute(
        "UPDATE notes SET date_set_by=?1, region_set_by=?1, status_set_by=?1 WHERE id=?2",
        params![by.as_str(), note_id],
    )
    .map(|_| ())
    .map_err(dberr)
}

/// 노트의 현재 출처 셋 — (날짜, 지역, 상태).
pub fn of_note(conn: &Connection, note_id: &str) -> AppResult<(String, String, String)> {
    conn.query_row("SELECT date_set_by, region_set_by, status_set_by FROM notes WHERE id=?1", [note_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(dberr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::{note_tags, notes};

    fn setup() -> (Connection, String) {
        let (conn, _) = crate::automation::report::tests::setup();
        let folder: String = conn.query_row("SELECT id FROM folders LIMIT 1", [], |r| r.get(0)).unwrap();
        (conn, folder)
    }

    fn by(conn: &Connection, id: &str) -> (String, String, String) {
        of_note(conn, id).unwrap()
    }

    /// 생성 직후 출처 = default(날짜를 아무도 안 정함), 연도를 직접 주면 human. 사람이 고치면 human 으로 되돌아가고 비-사람 쓰기가 덮어 찍는다.
    #[test]
    fn creation_is_default_and_human_edits_win_over_a_stamp() {
        let (mut conn, folder) = setup();
        let a = notes::create_today_default(&mut conn, &folder, Some("a".into()), None, None, None).unwrap().note.id;
        let b = notes::create(&mut conn, &folder, Some("b".into()), None).unwrap().note.id; // year 1900 기본
        let c = notes::create(&mut conn, &folder, Some("c".into()), Some(2020)).unwrap().note.id;
        assert_eq!(by(&conn, &a).0, "default");
        assert_eq!(by(&conn, &b).0, "default");
        assert_eq!(by(&conn, &c).0, "human");
        // 사람이 날짜를 고친다 → human.
        let date_id: String = conn.query_row("SELECT id FROM note_dates WHERE note_id=?1 AND position=0", [&a], |r| r.get(0)).unwrap();
        conn.execute("UPDATE note_dates SET year=1999 WHERE id=?1", [&date_id]).unwrap();
        assert_eq!(by(&conn, &a).0, "human");
        // 같은 값을 다시 써도(투영 등) 출처는 그대로, 비-사람 경로가 값을 쓴 뒤 stamp 하면 그 출처.
        stamp_date(&conn, &a, SetBy::Automation).unwrap();
        conn.execute("UPDATE note_dates SET year=1999 WHERE id=?1", [&date_id]).unwrap();
        assert_eq!(by(&conn, &a).0, "automation", "값이 안 바뀐 쓰기는 출처를 건드리지 않는다");
        // 지역·상태도 사람이 바꾸면 human.
        stamp_region(&conn, &a, SetBy::Import).unwrap();
        stamp_status(&conn, &a, SetBy::Ai).unwrap();
        conn.execute("UPDATE notes SET region='서울', status='done' WHERE id=?1", [&a]).unwrap();
        let s = by(&conn, &a);
        assert_eq!((s.1.as_str(), s.2.as_str()), ("human", "human"));
    }

    /// 태그 목록을 통째로 다시 저장해도 이미 붙어 있던 연결의 출처는 유지되고, 새로 붙는 것만 새 출처.
    #[test]
    fn tag_set_by_survives_a_full_replace() {
        let (mut conn, folder) = setup();
        let id = notes::create(&mut conn, &folder, Some("t".into()), Some(2020)).unwrap().note.id;
        note_tags::set_tags(&mut conn, &id, vec!["사람태그".into()]).unwrap();
        {
            let tx = conn.transaction().unwrap();
            note_tags::replace_note_tags_as(&tx, &id, &["사람태그".into(), "자동태그".into()], SetBy::Automation).unwrap();
            tx.commit().unwrap();
        }
        let src = |conn: &Connection, name: &str| -> String { conn.query_row("SELECT nt.set_by FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=?1 AND t.name=?2", [&id, name], |r| r.get(0)).unwrap() };
        assert_eq!((src(&conn, "사람태그").as_str(), src(&conn, "자동태그").as_str()), ("human", "automation"));
        // 사람이 다시 저장해도 자동 태그의 출처는 그대로.
        note_tags::set_tags(&mut conn, &id, vec!["사람태그".into(), "자동태그".into()]).unwrap();
        assert_eq!(src(&conn, "자동태그"), "automation");
    }

    #[test]
    fn only_default_and_automation_values_may_be_overwritten() {
        for (v, ok) in [("default", true), ("automation", true), ("human", false), ("ai", false), ("collect", false), ("import", false)] {
            assert_eq!(automation_may_overwrite(v), ok, "{v}");
        }
    }
}
