// slot — 자동화가 섹션을 가리키는 한 가지 방법(PLAN-2026-11-19-slots §3·§4). 슬롯 = (노트, 키, 주인) → 섹션 하나, 표 = `automation_section_roles`.
// 쓰기 방식은 키가 정한다(`mode`) — 위치·이름·출처 표식으로 섹션을 고르는 코드는 이 길 밖에 남기지 않는다.
// 노트 안 유일성은 `note_id` 열 없이 `JOIN sections` 로 지킨다(섹션이 옮겨지는 길마다 맞출 불변식을 새로 만들지 않으려고).
use crate::error::{AppError, AppResult};
use crate::util::now_iso;
use rusqlite::{params, Connection, OptionalExtension};

fn dberr(e: rusqlite::Error) -> AppError {
    AppError::Db(e.to_string())
}

/// 위키 주제 노트 판정 키 — "역할 행이 있다"가 아니라 이 키의 행이 있어야 위키 주제다. SQL `IN (…)` 안에 넣는다: `format!("r.role IN ({WIKI_ROLES_SQL})")`.
pub const WIKI_ROLES_SQL: &str = "'summary','log'";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// 요약·목차 — 안 풀림 + 섹션 `ai_origin = automation:<주인>` 일 때만(사람이 고치면 출처가 지워져 멈춘다).
    Regenerate,
    /// 다듬기 — 안 풀림 + 주인이 쓰는 카드일 때. 사람이 고쳐도 계속 다듬는다.
    Polish,
    /// 기록 — 안 풀림 + 옛 본문이 새 본문의 접두일 때(덧붙이기만).
    Append,
    /// 지침 이름표 — 늘 거절.
    ReadOnly,
}

/// 키 → 쓰기 방식. 모르는 키는 ReadOnly. ponytail: 키가 열 개를 넘거나 사용자가 방식을 고르게 되면 열로 올린다.
pub fn mode(role: &str) -> Mode {
    match role {
        "summary" | "index" => Mode::Regenerate,
        "rewrite" => Mode::Polish,
        "log" => Mode::Append,
        _ => Mode::ReadOnly,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlotRef {
    pub section_id: String,
    pub role: String,
    pub owner: Option<String>,
    pub user_released: bool,
}

fn slot_row(r: &rusqlite::Row) -> rusqlite::Result<SlotRef> {
    Ok(SlotRef { section_id: r.get(0)?, role: r.get(1)?, owner: r.get(2)?, user_released: r.get::<_, i64>(3)? != 0 })
}

const SLOT_COLS: &str = "r.section_id, r.role, r.automation_id, r.user_released";

/// 살아 있는 섹션의 슬롯만(휴지통 섹션은 안 본다). 주인 `None` = NULL 주인.
pub fn find(conn: &Connection, note_id: &str, role: &str, owner: Option<&str>) -> AppResult<Option<SlotRef>> {
    conn.query_row(
        &format!(
            "SELECT {SLOT_COLS} FROM automation_section_roles r JOIN sections s ON s.id=r.section_id
             WHERE s.note_id=?1 AND r.role=?2 AND COALESCE(r.automation_id,'')=COALESCE(?3,'') ORDER BY s.position, s.id LIMIT 1"
        ),
        params![note_id, role, owner],
        slot_row,
    )
    .optional()
    .map_err(dberr)
}

/// 노트의 살아 있는 슬롯 전부(위치순) — 3단계 입력 머리용.
pub fn list(conn: &Connection, note_id: &str) -> AppResult<Vec<SlotRef>> {
    let mut stmt = conn
        .prepare(&format!("SELECT {SLOT_COLS} FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 ORDER BY s.position, s.id"))
        .map_err(dberr)?;
    let rows = stmt.query_map([note_id], slot_row).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// 없으면 섹션과 슬롯 행을 같은 트랜잭션에서 만든다 — 이름으로 다시 찾지 않는다(A6). 있으면 그대로(멱등). FTS 는 호출자 몫.
/// (PLAN §4 시그니처에 `body_md` 를 더했다 — 기록·목차는 만들 때 본문이 있다.)
#[allow(clippy::too_many_arguments)]
pub fn ensure(tx: &rusqlite::Transaction, note_id: &str, role: &str, owner: Option<&str>, name: &str, kind: &str, body_md: &str, ai_origin: &str) -> AppResult<SlotRef> {
    if let Some(s) = find(tx, note_id, role, owner)? {
        return Ok(s);
    }
    let sid = crate::repo::sections::append_section_tx(tx, note_id, Some(name), kind, body_md, ai_origin, &now_iso())?;
    tx.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, ?2, ?3)", params![sid, owner, role]).map_err(dberr)?;
    Ok(SlotRef { section_id: sid, role: role.into(), owner: owner.map(str::to_string), user_released: false })
}

/// 기존 섹션에 슬롯을 단다(rewrite 첫 실행). 같은 (노트, 키, 주인)이 이미 있으면 거절 — 단 이 섹션이 바로 그 슬롯이면 멱등.
pub fn claim(tx: &Connection, section_id: &str, role: &str, owner: Option<&str>) -> AppResult<()> {
    let note_id: String = tx
        .query_row("SELECT note_id FROM sections WHERE id=?1", [section_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?
        .ok_or_else(|| AppError::NotFound(format!("section not found: {section_id}")))?;
    if let Some(s) = find(tx, &note_id, role, owner)? {
        return if s.section_id == section_id { Ok(()) } else { Err(AppError::Conflict(format!("slot already taken: {role}"))) };
    }
    // 이 섹션이 이미 다른 슬롯이면 PK 충돌 — 한 섹션 = 슬롯 하나.
    tx.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, ?2, ?3)", params![section_id, owner, role])
        .map_err(|_| AppError::Conflict(format!("section already holds a slot: {section_id}")))?;
    Ok(())
}

/// 섹션 출처가 이 슬롯 주인의 표식(`automation:<주인>`)인가 — Regenerate 방식의 쓰기 조건 절반.
fn origin_matches(owner: Option<&str>, origin: Option<&str>) -> bool {
    owner.is_some_and(|o| origin.is_some_and(|g| g.strip_prefix("automation:") == Some(o)))
}

/// Regenerate 슬롯(요약·목차)을 AI 가 다시 쓸 수 있는가 — 안 풀림 + 출처가 주인 표식. `guard_write` 의 Regenerate 판정과 위키 `summary_editable` 이 이 한 함수를 나눠 쓴다
/// (둘이 갈리면 AI 가 요약을 쓰려다 매번 거절당하는데 화면엔 아무 표시도 없다).
pub fn regenerable(owner: Option<&str>, origin: Option<&str>, released: bool) -> bool {
    !released && origin_matches(owner, origin)
}

/// 사람이 넘겨받은(`user_released`) 슬롯인가 — 본문을 통째로 고쳐 쓰는 코드 소유 경로(기록 줄 표식·옛 줄 보관·병합 정렬)는 덧붙이기가 아니라
/// `guard_write` 의 Append 접두 검사를 못 지나므로, 이 한 가지(풀림)만 따로 막는다. 거절은 진단 로그에 남긴다.
pub fn is_released(conn: &Connection, section_id: &str) -> bool {
    let released = conn
        .query_row("SELECT user_released FROM automation_section_roles WHERE section_id=?1", [section_id], |r| r.get::<_, i64>(0))
        .optional()
        .ok()
        .flatten()
        .is_some_and(|v| v != 0);
    if released {
        crate::diag::warn("slot", "released", "section released by the user");
    }
    released
}

/// 자동화 쓰기 관문 하나(B2) — `writer` = 쓰는 자동화 id. 행이 없는 섹션은 슬롯이 아니라서 거절한다. 거절은 진단 로그에 남긴다(함정 11 — 본문·경로 없이).
pub fn guard_write(tx: &Connection, section_id: &str, old_body: &str, new_body: &str, writer: &str) -> AppResult<()> {
    let row: Option<(String, Option<String>, i64, Option<String>)> = tx
        .query_row(
            "SELECT r.role, r.automation_id, r.user_released, s.ai_origin FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE r.section_id=?1",
            [section_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(dberr)?;
    let reject = |code: &str, role: &str| -> AppResult<()> {
        crate::diag::warn("slot", code, format!("role={role}"));
        Err(AppError::Conflict(format!("slot write refused: {code}")))
    };
    let Some((role, owner, released, origin)) = row else { return reject("no_slot", "-") };
    if released != 0 {
        return reject("released", &role);
    }
    let ok = match mode(&role) {
        Mode::ReadOnly => false,
        Mode::Regenerate => owner.as_deref() == Some(writer) && origin_matches(owner.as_deref(), origin.as_deref()),
        Mode::Polish => owner.as_deref() == Some(writer),
        Mode::Append => new_body.starts_with(old_body),
    };
    if ok { Ok(()) } else { reject("mode_refused", &role) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (conn, 노트 id, 자동화 id 둘)
    fn setup() -> (Connection, String, String, String) {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let f = crate::repo::folders::create(&mut conn, "슬롯", Some(ws.clone()), None, None, None, None).unwrap().id;
        let note = crate::repo::notes::create(&mut conn, &f, Some("N".into()), Some(2026)).unwrap().note.id;
        let a = crate::repo::automation::runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let b = crate::repo::automation::runs::state_of(&conn, &ws, "wiki").unwrap().unwrap().id;
        (conn, note, a, b)
    }

    fn put(conn: &mut Connection, note: &str, role: &str, owner: Option<&str>, origin: Option<&str>, body: &str) -> String {
        let s = crate::repo::sections::create_with_body_and_kind_and_origin(conn, note, Some(role.into()), body.into(), None, origin.map(str::to_string)).unwrap().id;
        claim(conn, &s, role, owner).unwrap();
        s
    }

    fn rows(c: &Connection, s: &str) -> i64 {
        c.query_row("SELECT COUNT(*) FROM automation_section_roles WHERE section_id=?1", [s], |r| r.get(0)).unwrap()
    }

    #[test]
    fn mode_table_follows_the_plan() {
        for (k, m) in [("summary", Mode::Regenerate), ("index", Mode::Regenerate), ("rewrite", Mode::Polish), ("log", Mode::Append), ("intro", Mode::ReadOnly), ("act:분류", Mode::ReadOnly), ("???", Mode::ReadOnly)] {
            assert_eq!(mode(k), m, "{k}");
        }
    }

    #[test]
    fn ensure_is_idempotent_and_never_refinds_by_name() {
        let (mut conn, note, a, _) = setup();
        // 같은 이름의 사람 섹션이 앞에 있어도 그 섹션은 슬롯을 받지 않는다.
        let human = crate::repo::sections::create_with_body(&mut conn, &note, Some("기록".into()), "사람".into()).unwrap().id;
        let tx = conn.transaction().unwrap();
        let s1 = ensure(&tx, &note, "log", Some(&a), "기록", "text", "", &format!("automation:{a}")).unwrap();
        let s2 = ensure(&tx, &note, "log", Some(&a), "기록", "text", "", &format!("automation:{a}")).unwrap();
        tx.commit().unwrap();
        assert_eq!(s1, s2);
        assert_ne!(s1.section_id, human);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM automation_section_roles", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        assert_eq!(find(&conn, &note, "log", Some(&a)).unwrap().unwrap().section_id, s1.section_id);
        assert!(find(&conn, &note, "log", None).unwrap().is_none(), "주인이 다르면 다른 슬롯");
        assert_eq!(list(&conn, &note).unwrap().len(), 1);
    }

    #[test]
    fn claim_refuses_a_second_section_for_the_same_key_but_is_idempotent() {
        let (mut conn, note, a, _) = setup();
        let first = put(&mut conn, &note, "rewrite", Some(&a), None, "x");
        claim(&conn, &first, "rewrite", Some(&a)).expect("같은 섹션 재요청은 멱등");
        let other = crate::repo::sections::create_with_body(&mut conn, &note, Some("o".into()), "y".into()).unwrap().id;
        assert!(matches!(claim(&conn, &other, "rewrite", Some(&a)), Err(AppError::Conflict(_))));
        claim(&conn, &other, "intro", None).expect("키가 다르면 된다");
        assert!(claim(&conn, &other, "act:x", None).is_err(), "섹션 하나 = 슬롯 하나");
        // 휴지통으로 간 섹션은 슬롯 자리를 막지 않는다.
        crate::repo::sections::delete(&mut conn, &first).unwrap();
        let third = crate::repo::sections::create_with_body(&mut conn, &note, Some("t".into()), "z".into()).unwrap().id;
        claim(&conn, &third, "rewrite", Some(&a)).expect("살아 있는 슬롯이 없으면 단다");
    }

    #[test]
    fn guard_write_enforces_each_mode() {
        let (mut conn, note, a, b) = setup();
        let tag = format!("automation:{a}");
        // 슬롯 아님
        let plain = crate::repo::sections::create_with_body(&mut conn, &note, Some("p".into()), "x".into()).unwrap().id;
        assert!(guard_write(&conn, &plain, "x", "y", &a).is_err(), "행 없음");
        // Regenerate: 출처 일치만
        let sum = put(&mut conn, &note, "summary", Some(&a), Some(&tag), "s");
        guard_write(&conn, &sum, "s", "t", &a).unwrap();
        conn.execute("UPDATE sections SET ai_origin=NULL WHERE id=?1", [&sum]).unwrap();
        assert!(guard_write(&conn, &sum, "s", "t", &a).is_err(), "사람이 고쳐 출처가 지워짐");
        conn.execute("UPDATE sections SET ai_origin=?2 WHERE id=?1", params![sum, format!("automation:{b}")]).unwrap();
        assert!(guard_write(&conn, &sum, "s", "t", &a).is_err(), "다른 자동화 출처");
        let idx = put(&mut conn, &note, "index", Some(&a), Some(&tag), "i");
        guard_write(&conn, &idx, "i", "j", &a).unwrap();
        // Polish: 주인만
        let rw = put(&mut conn, &note, "rewrite", Some(&a), None, "r");
        guard_write(&conn, &rw, "r", "q", &a).unwrap();
        assert!(guard_write(&conn, &rw, "r", "q", &b).is_err(), "다른 카드");
        // Append: 접두 유지만
        let lg = put(&mut conn, &note, "log", Some(&a), Some(&tag), "l1\n");
        guard_write(&conn, &lg, "l1\n", "l1\nl2\n", &a).unwrap();
        assert!(guard_write(&conn, &lg, "l1\n", "다시 씀", &a).is_err(), "접두가 깨짐");
        // ReadOnly
        let intro = put(&mut conn, &note, "intro", None, None, "도입");
        assert!(guard_write(&conn, &intro, "도입", "도입!", &a).is_err());
        let act = put(&mut conn, &note, "act:분류", None, None, "분류");
        assert!(guard_write(&conn, &act, "분류", "분류!", &a).is_err());
        // 풀림은 모든 방식에서 거절
        for s in [&idx, &rw, &lg] {
            conn.execute("UPDATE automation_section_roles SET user_released=1 WHERE section_id=?1", [s]).unwrap();
        }
        assert!(guard_write(&conn, &idx, "i", "j", &a).is_err());
        assert!(guard_write(&conn, &rw, "r", "q", &a).is_err());
        assert!(guard_write(&conn, &lg, "l1\n", "l1\nl2\n", &a).is_err());
    }

    #[test]
    fn lifecycle_move_and_purge_drop_the_slot_but_delete_and_restore_keep_it() {
        let (mut conn, note, a, _) = setup();
        let f: String = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [&note], |r| r.get(0)).unwrap();
        let other = crate::repo::notes::create(&mut conn, &f, Some("O".into()), Some(2026)).unwrap().note.id;
        let _keep = crate::repo::sections::create_with_body(&mut conn, &note, Some("k".into()), "k".into()).unwrap().id;
        // 삭제 → 복구: 행 유지, 삭제 중엔 찾아지지 않음
        let s1 = put(&mut conn, &note, "rewrite", Some(&a), None, "r");
        crate::repo::sections::delete(&mut conn, &s1).unwrap();
        assert!(find(&conn, &note, "rewrite", Some(&a)).unwrap().is_none(), "휴지통 섹션은 슬롯으로 안 보인다");
        assert_eq!(rows(&conn, &s1), 1);
        crate::repo::sections::restore(&mut conn, &s1).unwrap();
        assert_eq!(find(&conn, &note, "rewrite", Some(&a)).unwrap().unwrap().section_id, s1);
        // 영구삭제: 행 삭제
        crate::repo::sections::delete(&mut conn, &s1).unwrap();
        crate::repo::sections::purge(&conn, &s1).unwrap();
        assert_eq!(rows(&conn, &s1), 0);
        // 이동: 행 삭제(Q1)
        let s2 = put(&mut conn, &note, "intro", None, None, "i");
        crate::repo::sections::move_to_note(&mut conn, &s2, &other).unwrap();
        assert_eq!(rows(&conn, &s2), 0);
        // 노트 영구삭제: 살아 있는 섹션·휴지통 섹션 몫 모두
        let s3 = put(&mut conn, &other, "intro", None, None, "i3");
        let s4 = put(&mut conn, &other, "act:x", None, None, "a4");
        crate::repo::sections::delete(&mut conn, &s4).unwrap();
        let dir = tempfile::tempdir().unwrap();
        crate::repo::notes::purge(&mut conn, dir.path(), &other).unwrap();
        assert_eq!((rows(&conn, &s3), rows(&conn, &s4)), (0, 0));
    }

    /// 지침 슬롯(주인 NULL — intro·act:*)만 단 노트는 위키 주제가 아니다 — load_released·signals·extend 가 안 잡고, index 슬롯은 release 신호로 안 풀린다.
    #[test]
    fn non_wiki_slots_are_not_mistaken_for_wiki_topics() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let wiki = crate::repo::automation::brain::wiki_folder_of(&conn, &ws).unwrap();
        let note = crate::repo::notes::create(&mut conn, &wiki, Some("지침".into()), Some(2026)).unwrap().note.id;
        let a = crate::repo::automation::runs::state_of(&conn, &ws, "wiki").unwrap().unwrap().id;
        let intro = put(&mut conn, &note, "intro", None, None, "i");
        let _act = put(&mut conn, &note, "act:x", None, None, "a");
        let idx = put(&mut conn, &note, "index", Some(&a), Some(&format!("automation:{a}")), "x");
        crate::repo::automation::signals::on_unlock(&conn, &note, &now_iso());
        let released = |s: &str| -> i64 { conn.query_row("SELECT user_released FROM automation_section_roles WHERE section_id=?1", [s], |r| r.get(0)).unwrap() };
        assert_eq!((released(&intro), released(&idx)), (0, 0), "위키 키 행이 없으니 아무것도 안 풀린다");
        // 억지로 풀려 있어도 위키 주제로 안 잡힌다
        conn.execute("UPDATE automation_section_roles SET user_released=1", []).unwrap();
        assert!(crate::automation::wiki::load_released(&conn, &ws).unwrap().is_empty());
        // 위키 키가 하나라도 있으면 잡힌다(대조군)
        put(&mut conn, &note, "summary", Some(&a), None, "s");
        conn.execute("UPDATE automation_section_roles SET user_released=1 WHERE role='summary'", []).unwrap();
        assert_eq!(crate::automation::wiki::load_released(&conn, &ws).unwrap().len(), 1);
    }

    /// 위키 노트에 summary 가 있을 때 release 신호는 summary·log 만 풀고 index·intro 는 둔다.
    #[test]
    fn release_signal_frees_only_wiki_roles() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let wiki = crate::repo::automation::brain::wiki_folder_of(&conn, &ws).unwrap();
        let note = crate::repo::notes::create(&mut conn, &wiki, Some("주제".into()), Some(2026)).unwrap().note.id;
        let a = crate::repo::automation::runs::state_of(&conn, &ws, "wiki").unwrap().unwrap().id;
        let sum = put(&mut conn, &note, "summary", Some(&a), None, "s");
        let idx = put(&mut conn, &note, "index", Some(&a), None, "x");
        let intro = put(&mut conn, &note, "intro", None, None, "i");
        crate::repo::automation::signals::on_unlock(&conn, &note, &now_iso());
        let released = |s: &str| -> i64 { conn.query_row("SELECT user_released FROM automation_section_roles WHERE section_id=?1", [s], |r| r.get(0)).unwrap() };
        assert_eq!((released(&sum), released(&idx), released(&intro)), (1, 0, 0));
    }

    /// 위키 `summary_editable` 은 쓰기 관문과 같은 판정이다 — 출처가 주인 표식이 아니면 "고칠 수 없음"으로 보인다(조용한 거절 반복이 아니라).
    #[test]
    fn summary_editable_follows_the_same_predicate_as_the_write_guard() {
        let (mut conn, note, a, b) = setup();
        let sum = put(&mut conn, &note, "summary", Some(&a), Some(&format!("automation:{a}")), "s");
        let editable = |c: &Connection| crate::automation::wiki::load_topic(c, &note).unwrap().unwrap().summary_editable;
        assert!(editable(&conn));
        conn.execute("UPDATE sections SET ai_origin=?2 WHERE id=?1", params![sum, format!("automation:{b}")]).unwrap();
        assert!(!editable(&conn), "다른 단계의 출처 — 쓰기 관문이 거절하므로 편집 가능으로 보이면 안 된다");
        assert!(guard_write(&conn, &sum, "s", "t", &a).is_err());
    }
}
