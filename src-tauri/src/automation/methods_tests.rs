// 방식 바꾸기(PLAN-2026-11-18-brain-methods M3) — 노트 0 손실 · 짝 행 재사용 · 이전 구조 · 내가 고친 설명 유지 · 카드 · 되돌리기.
use super::*;
use crate::repo::automation::brain;
use crate::repo::workspaces;

fn setup() -> (Connection, String) {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    crate::db::migrations::run(&mut conn).unwrap();
    let ws = workspaces::create(&mut conn, "방식 노트북").unwrap().id;
    brain::enable(&mut conn, &ws).unwrap();
    fit_guide_folder(&conn, &ws).unwrap(); // 앱에선 켜기 커맨드가 바로 뒤에 부른다
    (conn, ws)
}

fn n(conn: &Connection, sql: &str, p: &[&dyn rusqlite::ToSql]) -> i64 {
    conn.query_row(sql, p, |r| r.get(0)).unwrap()
}

fn note_in(conn: &Connection, folder: &str, id: &str) {
    conn.execute("INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES (?1, ?2, ?1, 2026, 't', 't')", params![id, folder]).unwrap();
}

fn name_of(conn: &Connection, id: &str) -> (String, Option<String>, Option<String>) {
    conn.query_row("SELECT name, auto_role, parent_id FROM folders WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
}

#[test]
fn catalog_parses_and_every_card_reference_is_a_skeleton_key() {
    let c = catalog();
    assert_eq!(c.methods.len(), 8, "기본 + 7");
    for (id, m) in &c.methods {
        let eff = effective(id, m, true);
        for card in &m.cards {
            for s in &card.steps {
                for k in s.from.iter().chain(s.to.iter()) {
                    assert!(k.starts_with('@') || eff.iter().any(|x| &x.0 == k), "{id}/{}: {k}", card.name);
                }
            }
        }
        for (p, _) in &m.subs {
            assert!(eff.iter().any(|x| &x.0 == p && x.3 == 1), "{id}: 하위 폴더는 하위 폴더를 받는 골격 밑에만 — {p}");
        }
    }
}

#[test]
fn existing_notebooks_start_as_basic_without_any_write() {
    let (conn, ws) = setup();
    let st = state(&conn, &ws).unwrap();
    assert_eq!(st.method, BASIC);
    assert_eq!(st.folders.keys().cloned().collect::<Vec<_>>(), vec!["g", "m", "r", "w"]);
    assert!(brain::notebook_string(&conn, &ws, STATE_KEY).is_none(), "읽기만으로 기본 — 이관 쓰기 없음");
}

/// 기본 → PARA: 자료 행이 3 자료로 다시 쓰이고(노트 그대로), 기록·위키는 층으로 남고, 새 골격·하위 폴더·지침 폴더·카드가 생기며 노트는 한 개도 안 움직인다.
/// 되돌리면 이름·성격·부모·카드 켜짐이 원래대로이고 새 폴더는 지워진다.
#[test]
fn basic_to_para_reuses_rows_moves_no_note_and_undo_restores() {
    let (mut conn, ws) = setup();
    let st = state(&conn, &ws).unwrap();
    let (m, r, w) = (st.folders["m"].clone(), st.folders["r"].clone(), st.folders["w"].clone());
    note_in(&conn, &m, "a");
    note_in(&conn, &r, "b");
    let notes_before: Vec<(String, String)> = {
        let mut s = conn.prepare("SELECT id, folder_id FROM notes ORDER BY id").unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<Result<_, _>>().unwrap()
    };
    let rows = preview(&conn, &ws, "para").unwrap().rows;
    assert_eq!(rows.iter().find(|x| x.folder_id == m).unwrap().suggested, "p3", "SAME: 자료 → 3 자료");
    assert_eq!(rows.iter().find(|x| x.folder_id == w).unwrap().suggested, "w", "PARA 엔 위키가 없어 위키 층");
    let tidy_groups = basic_groups(&conn, &ws).unwrap();
    // 미리 보기의 카드(P8) — apply 와 같은 규칙: PARA 카드 셋이 새로, 켜진 내장 분류가 멈춤.
    let pv = preview(&conn, &ws, "para").unwrap();
    assert_eq!(pv.cards_new, vec!["받은편지함 정리", "끝난 프로젝트 보관", "주간 리뷰"]);
    let on_tidy: Vec<String> = groups::list(&conn, &ws).unwrap().into_iter().filter(|g| g.enabled && tidy_groups.contains(&g.id)).map(|g| g.name).collect();
    assert_eq!(pv.cards_stop, on_tidy);
    assert!(pv.cards_keep.iter().all(|k| !on_tidy.contains(k)), "멈출 카드는 이어지는 쪽에 없다");

    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let after: Vec<(String, String)> = {
        let mut s = conn.prepare("SELECT id, folder_id FROM notes ORDER BY id").unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<Result<_, _>>().unwrap()
    };
    assert!(notes_before.iter().all(|n| after.contains(n)), "노트 0 이동(새로 생긴 건 지침 노트뿐)");
    assert_eq!(after.len(), notes_before.len() + 1, "PARA 지침 노트 한 장");
    assert_eq!(name_of(&conn, &m).0, "3 자료");
    assert_eq!(name_of(&conn, &m).1.as_deref(), Some("material"));
    assert_eq!(name_of(&conn, &w).1.as_deref(), Some("wiki"));
    let st2 = state(&conn, &ws).unwrap();
    assert_eq!(st2.method, "para");
    let p1 = st2.folders["p1"].clone();
    assert_eq!(name_of(&conn, &p1).1.as_deref(), Some("work"));
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM folders WHERE parent_id=?1 AND name='앱 출시'", &[&p1]), 1, "기본 하위 폴더");
    assert_eq!(name_of(&conn, &st2.folders["g"]).1.as_deref(), Some("guide"));
    assert_eq!(st2.groups.len(), 3, "PARA 카드 셋");
    for g in &tidy_groups {
        assert!(!groups::list(&conn, &ws).unwrap().iter().find(|x| &x.id == g).unwrap().enabled, "옛 분류 그룹은 꺼짐(안 지움)");
    }
    assert!(info(&conn, &ws).unwrap().undo.is_some());
    // 거꾸로(PARA → 기본) 미리 보기 — PARA 카드 셋이 멈추고, 꺼 둔 내장 분류가 다시 켜질 카드로.
    let back = preview(&conn, &ws, "basic").unwrap();
    assert_eq!(back.cards_stop.len(), 3);
    assert!(on_tidy.iter().all(|t| back.cards_new.contains(t)));

    undo(&mut conn, &ws).unwrap();
    assert_eq!(state(&conn, &ws).unwrap().method, BASIC);
    assert_eq!(name_of(&conn, &m).0, "자료");
    assert_eq!(name_of(&conn, &m).1.as_deref(), Some("material"));
    assert!(conn.query_row("SELECT 1 FROM folders WHERE id=?1", [&p1], |_| Ok(())).is_err(), "빈 새 폴더는 지운다");
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM automation_groups WHERE workspace_id=?1 AND name='주간 리뷰'", &[&ws]), 0, "새 카드 지움");
    for g in &tidy_groups {
        assert!(groups::list(&conn, &ws).unwrap().iter().find(|x| &x.id == g).unwrap().enabled, "옛 분류 그룹 다시 켜짐");
    }
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL", &[]), notes_before.len() as i64, "되돌려도 노트 그대로(지침 노트는 휴지통으로)");
    assert!(info(&conn, &ws).unwrap().undo.is_none());
}

/// PARA → 제텔카스텐: 짝 없는 1 프로젝트(하위 폴더 포함)는 「이전 구조 · PARA」 아래로(지우지 않음, 하위 폴더는 옆으로 펼침), 내가 고친 3 자료 설명은 남고,
/// 받은편지함 '임시' 상태가 생겨 메모 받기 카드의 분류 단계에 실린다. 위키 층은 색인으로.
#[test]
fn para_to_zettel_archives_unmatched_keeps_my_desc_and_adds_the_inbox_keep_status() {
    let (mut conn, ws) = setup();
    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let st = state(&conn, &ws).unwrap();
    let (p1, p3, w) = (st.folders["p1"].clone(), st.folders["p3"].clone(), st.folders["w"].clone());
    let sub = conn.query_row("SELECT id FROM folders WHERE parent_id=?1", [&p1], |r| r.get::<_, String>(0)).unwrap();
    note_in(&conn, &sub, "s");
    conn.execute("UPDATE folders SET rules='내 논문만' WHERE id=?1", [&p3]).unwrap();

    apply(&mut conn, &ws, "zettel", &HashMap::new(), true).unwrap();
    let st2 = state(&conn, &ws).unwrap();
    assert_eq!(st2.folders["z2"], p3, "3 자료 → 문헌 노트(행 재사용)");
    assert_eq!(conn.query_row("SELECT rules FROM folders WHERE id=?1", [&p3], |r| r.get::<_, String>(0)).unwrap(), "내 논문만", "내가 고친 설명은 내 것");
    assert_eq!(st2.folders["z4"], w, "위키 층 → 색인");
    let bucket = conn.query_row("SELECT id FROM folders WHERE name='이전 구조 · PARA'", [], |r| r.get::<_, String>(0)).unwrap();
    assert_eq!(name_of(&conn, &p1).2.as_deref(), Some(bucket.as_str()));
    assert_eq!(name_of(&conn, &p1).1.as_deref(), Some("archive"));
    assert_eq!(name_of(&conn, &sub).2.as_deref(), Some(bucket.as_str()), "하위 폴더는 이전 구조 옆으로(깊이 2 상한)");
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM notes WHERE folder_id=?1", &[&sub]), 1, "노트는 제자리");
    let keep: String = conn.query_row("SELECT id FROM workspace_statuses WHERE workspace_id=?1 AND name='임시'", [&ws], |r| r.get(0)).unwrap();
    let tidy_keep: String = conn
        .query_row("SELECT json_extract(config_json, '$.inbox_keep_status') FROM automations WHERE workspace_id=?1 AND kind='tidy' AND json_extract(config_json, '$.inbox_keep_status') IS NOT NULL", [&ws], |r| r.get(0))
        .unwrap();
    assert_eq!(tidy_keep, keep);
    // 짝 없는 폴더는 분류 목적지가 아니다(보관 성격 — 카드가 고른 목적지 밖).
    assert_eq!(crate::repo::ai::gate::folder_role(&conn, &p1).unwrap(), Some(crate::repo::ai::gate::Role::Archive));
}

/// 사용자가 두 옛 폴더를 한 자리로 짝지으면 첫 폴더를 다시 쓰고 둘째의 노트를 옮긴다 — 되돌리면 노트가 제자리로.
#[test]
fn two_folders_into_one_slot_move_notes_and_undo_moves_them_back() {
    let (mut conn, ws) = setup();
    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let st = state(&conn, &ws).unwrap();
    let (p1, p2) = (st.folders["p1"].clone(), st.folders["p2"].clone());
    note_in(&conn, &p2, "x");
    let map = HashMap::from([(p1.clone(), "g3".to_string()), (p2.clone(), "g3".to_string())]);
    apply(&mut conn, &ws, "gtd", &map, true).unwrap();
    let g3 = state(&conn, &ws).unwrap().folders["g3"].clone();
    assert_eq!(g3, p1);
    assert_eq!(conn.query_row("SELECT folder_id FROM notes WHERE id='x'", [], |r| r.get::<_, String>(0)).unwrap(), p1);
    undo(&mut conn, &ws).unwrap();
    assert_eq!(conn.query_row("SELECT folder_id FROM notes WHERE id='x'", [], |r| r.get::<_, String>(0)).unwrap(), p2);
    assert_eq!(state(&conn, &ws).unwrap().method, "para");
}

#[test]
fn every_method_applies_from_basic_and_its_cards_pass_the_check() {
    for id in catalog().methods.keys().filter(|k| *k != BASIC) {
        let (mut conn, ws) = setup();
        apply(&mut conn, &ws, id, &HashMap::new(), true).unwrap_or_else(|e| panic!("{id}: {e}"));
        let st = state(&conn, &ws).unwrap();
        for g in &st.groups {
            let rep = crate::repo::automation::passed::check(&conn, g, "t").unwrap();
            assert!(rep.ok, "{id} 카드 {g}: {:?}", rep.issues.iter().map(|i| i.code.as_str()).collect::<Vec<_>>());
        }
        undo(&mut conn, &ws).unwrap();
        assert_eq!(state(&conn, &ws).unwrap().method, BASIC, "{id}");
    }
}

/// M4 지침 한 곳: 켜기만 해도 묶음 안 지침 폴더에 기본 지침 노트가 있고, 방식을 바꾸면 그 방식 지침 노트(동작마다 섹션)가 생겨
/// 새 카드의 단계가 읽는다(`guide_note_id`). 내가 고친 동작 섹션은 다음 방식 지침 노트로 가져간다.
#[test]
fn guide_note_lives_in_the_guide_folder_has_act_sections_and_carries_my_edits() {
    let (mut conn, ws) = setup();
    let st = state(&conn, &ws).unwrap();
    let g = st.folders.get("g").cloned().expect("켜기가 지침 폴더를 만든다");
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM notes WHERE folder_id=?1 AND title=?2", &[&g, &crate::repo::automation::def::GUIDE_NOTE_TITLE]), 1, "기본 지침 노트는 지침 폴더에");

    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let st = state(&conn, &ws).unwrap();
    let guide = st.guide.clone().unwrap();
    assert_eq!(conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [&guide], |r| r.get::<_, String>(0)).unwrap(), g);
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM sections WHERE note_id=?1 AND name='요약할 때'", &[&guide]), 1, "동작 섹션");
    let readers = n(&conn, "SELECT COUNT(*) FROM automations WHERE group_id IN (SELECT value FROM json_each(?1)) AND json_extract(config_json, '$.guide_note_id')=?2", &[&serde_json::to_string(&st.groups).unwrap(), &guide]);
    assert!(readers >= 3, "분류·옮기기·요약 단계가 지침 노트를 읽는다: {readers}");

    conn.execute("UPDATE sections SET body_md='내 요약 규칙' WHERE note_id=?1 AND name='요약할 때'", [&guide]).unwrap();
    apply(&mut conn, &ws, "gtd", &HashMap::new(), true).unwrap();
    let gtd = state(&conn, &ws).unwrap().guide.unwrap();
    let body: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1 AND name='요약할 때'", [&gtd], |r| r.get(0)).unwrap();
    assert_eq!(body, "내 요약 규칙", "내가 고친 동작 지침을 가져간다");
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM notes WHERE id=?1 AND deleted_at IS NULL", &[&guide]), 1, "앞 방식 지침 노트는 지우지 않는다");
}

/// PLAN-2026-11-19-slots: 지침 노트 섹션은 슬롯(intro·act:<이름>)이 정체성이다 — 순서를 옮기고 이름을 바꿔도 내가 고친 동작을 다음 방식으로 가져가고, 소개는 가져가지 않는다.
#[test]
fn guide_note_slots_survive_reorder_and_rename_for_edited_acts() {
    let (mut conn, ws) = setup();
    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let guide = state(&conn, &ws).unwrap().guide.unwrap();
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 AND r.role='intro' AND r.automation_id IS NULL", &[&guide]), 1);
    assert_eq!(
        n(&conn, "SELECT COUNT(*) FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1 AND r.role LIKE 'act:%' AND r.automation_id IS NULL", &[&guide]),
        n(&conn, "SELECT COUNT(*) - 1 FROM sections WHERE note_id=?1", &[&guide]),
        "첫 섹션 빼고 전부 act 슬롯"
    );
    // 소개를 맨 뒤로, 고친 동작을 맨 앞으로, 이름까지 바꾼다.
    let intro: String = conn.query_row("SELECT s.id FROM sections s JOIN automation_section_roles r ON r.section_id=s.id WHERE s.note_id=?1 AND r.role='intro'", [&guide], |r| r.get(0)).unwrap();
    let act: String = conn.query_row("SELECT s.id FROM sections s WHERE s.note_id=?1 AND s.name='요약할 때'", [&guide], |r| r.get(0)).unwrap();
    conn.execute("UPDATE sections SET position=99 WHERE id=?1", [&intro]).unwrap();
    conn.execute("UPDATE sections SET position=0, name='내가 바꾼 이름', body_md='내 요약 규칙' WHERE id=?1", [&act]).unwrap();
    apply(&mut conn, &ws, "gtd", &HashMap::new(), true).unwrap();
    let gtd = state(&conn, &ws).unwrap().guide.unwrap();
    let body: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1 AND name='요약할 때'", [&gtd], |r| r.get(0)).unwrap();
    assert_eq!(body, "내 요약 규칙", "순서·이름이 바뀌어도 act 슬롯으로 고친 동작을 가져간다");
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM sections s LEFT JOIN automation_section_roles r ON r.section_id=s.id WHERE s.note_id=?1 AND r.section_id IS NULL", &[&gtd]), 0, "소개·옛 이름이 슬롯 없는 섹션으로 딸려오지 않았다");
}

/// 슬롯이 없는 옛 지침 노트는 다른 키(rewrite 등)의 슬롯이 한 섹션에 붙어도 옛 규칙(첫 섹션 빼고 전부)을 그대로 쓴다.
#[test]
fn legacy_guide_note_with_a_foreign_slot_still_uses_the_position_rule() {
    let (mut conn, ws) = setup();
    let g = state(&conn, &ws).unwrap().folders["g"].clone();
    let note = crate::repo::notes::create(&mut conn, &g, Some("옛 지침".into()), Some(2026)).unwrap().note.id;
    let a = crate::repo::sections::create_with_body(&mut conn, &note, Some("요약할 때".into()), "내 규칙".into()).unwrap().id;
    let _b = crate::repo::sections::create_with_body(&mut conn, &note, Some("분류할 때".into()), "다른 규칙".into()).unwrap().id;
    conn.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, NULL, 'rewrite')", [&a]).unwrap();
    let names: Vec<String> = guide_acts(&conn, &note).unwrap().into_iter().map(|x| x.0).collect();
    assert_eq!(names, ["요약할 때", "분류할 때"], "첫 섹션(소개)만 빠진다");
}

/// 데일리 노트의 분류는 일지(기록 성격)에도 넣는다 — `@cls` 는 기록 성격을 빼므로 카드가 직접 고른다(시안 PIPE). LYT 의 날짜도 같다.
#[test]
fn daily_and_lyt_classify_reach_their_record_folders() {
    for (method, key) in [("daily", "d1"), ("lyt", "a2")] {
        let (mut conn, ws) = setup();
        apply(&mut conn, &ws, method, &HashMap::new(), true).unwrap();
        let st = state(&conn, &ws).unwrap();
        let rec = st.folders[key].clone();
        let dests: String = conn
            .query_row("SELECT result_json FROM automations WHERE kind='tidy' AND group_id IN (SELECT value FROM json_each(?1))", [serde_json::to_string(&st.groups).unwrap()], |r| r.get(0))
            .unwrap();
        assert!(dests.contains(&rec), "{method}: 분류 목적지에 {key} — {dests}");
    }
}

/// 내 방식(PLAN-2026-11-18-method-presets W3) — PARA 를 복제하면 구조는 그대로 id 만 바뀌고, 고친 폴더 이름·하위 폴더·카드가 담긴다.
/// 기본으로 갔다가 내 방식으로 돌아오면 그 이름·하위 폴더·카드(폴더가 새 골격 id 를 가리킴)가 되살아난다. 다른 노트북은 그 방식을 모른다(P2).
#[test]
fn user_preset_clone_save_and_reapply() {
    let (mut conn, ws) = setup();
    assert!(matches!(save_preset(&mut conn, &ws, None, None), Err(AppError::Validation(_))), "기본은 담지 않는다");
    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let st = state(&conn, &ws).unwrap();
    let before = st.clone();
    conn.execute("UPDATE folders SET name='1 내 프로젝트' WHERE id=?1", [&st.folders["p1"]]).unwrap();
    folders::create(&conn, "부업", Some(ws.clone()), None, None, None, Some(st.folders["p1"].clone())).unwrap();

    let id = save_preset(&mut conn, &ws, None, Some("하기 줄")).unwrap();
    assert!(id.starts_with(USER));
    let st = state(&conn, &ws).unwrap();
    assert_eq!(st.method, id, "방식 상태가 내 방식을 가리킨다(BASIC 으로 떨어지지 않음)");
    assert_eq!((st.folders.clone(), st.groups.clone(), st.guide.clone()), (before.folders.clone(), before.groups.clone(), before.guide.clone()), "구조는 그대로");
    let inf = info(&conn, &ws).unwrap();
    assert_eq!(inf.presets.len(), 1);
    assert_eq!((inf.presets[0].name.as_str(), inf.presets[0].base.as_str(), inf.presets[0].use_line.as_str()), ("PARA 사본", "para", "하기 줄"));
    // 덮어쓰기 — 지금이 내 방식이면 새로 만들지 않는다.
    assert_eq!(save_preset(&mut conn, &ws, Some("내 PARA"), None).unwrap(), id);
    let inf = info(&conn, &ws).unwrap();
    assert_eq!((inf.presets.len(), inf.presets[0].name.as_str(), inf.presets[0].use_line.as_str()), (1, "내 PARA", "하기 줄"));
    assert!(matches!(delete_preset(&conn, &ws, &id), Err(AppError::Validation(_))), "지금 방식은 못 지운다");

    // 다른 노트북은 모른다(P2).
    let other = workspaces::create(&mut conn, "다른 노트북").unwrap().id;
    assert!(matches!(method_def(&conn, &other, &id), Err(AppError::Validation(_))));
    assert!(matches!(preview(&conn, &other, &id), Err(AppError::Validation(_))));

    // 기본으로 갔다가 내 방식으로 돌아오기.
    apply(&mut conn, &ws, BASIC, &HashMap::new(), true).unwrap();
    let pv = preview(&conn, &ws, &id).unwrap();
    assert_eq!(pv.cards_new.len(), 3, "내 방식 카드 셋");
    apply(&mut conn, &ws, &id, &HashMap::new(), true).unwrap();
    let st = state(&conn, &ws).unwrap();
    assert_eq!(st.method, id);
    assert_eq!(name_of(&conn, &st.folders["p1"]).0, "1 내 프로젝트");
    assert_eq!(n(&conn, "SELECT COUNT(*) FROM folders WHERE parent_id=?1 AND name='부업'", &[&st.folders["p1"]]), 1, "하위 폴더도");
    let names: Vec<String> = groups::list(&conn, &ws).unwrap().into_iter().filter(|g| st.groups.contains(&g.id) && g.enabled).map(|g| g.name).collect();
    assert_eq!(names.len(), 3);
    assert!(names.contains(&"끝난 프로젝트 보관".to_string()));
    // 카드의 폴더가 이 골격을 가리킨다(토큰이 풀렸다) — 옛 PARA 폴더 id 가 아니라 지금 p1.
    let g = groups::list(&conn, &ws).unwrap().into_iter().find(|g| st.groups.contains(&g.id) && g.name == "끝난 프로젝트 보관").unwrap();
    let def = crate::repo::automation::passed::live_def(&conn, &g.id).unwrap().to_string();
    assert!(def.contains(&st.folders["p1"]) && def.contains(&st.folders["p4"]), "{def}");
    assert!(!def.contains('⟪'), "남은 토큰 없음: {def}");
    for gid in &st.groups {
        assert!(crate::repo::automation::passed::check_with(&conn, gid, "t", false).unwrap().ok, "되살린 카드는 검사를 통과한다: {gid}");
    }

    // 지금 방식이 아니고 되돌리기 대상도 아니면 지울 수 있다.
    apply(&mut conn, &ws, "gtd", &HashMap::new(), true).unwrap();
    assert!(matches!(delete_preset(&conn, &ws, &id), Err(AppError::Validation(_))), "되돌리기가 돌아갈 방식");
    apply(&mut conn, &ws, "zettel", &HashMap::new(), true).unwrap();
    delete_preset(&conn, &ws, &id).unwrap();
    assert!(info(&conn, &ws).unwrap().presets.is_empty());
}

/// 업데이트 있음(W4 · P3) — 적용한 판보다 내장 판이 크면 info.update, [다시 적용] = 같은 방식 apply 가 옛 카드를 끄고 새 카드를 만든다(출처 칸 P7). 같은 판이면 아무것도 안 한다.
#[test]
fn newer_builtin_version_shows_update_and_reapply_replaces_cards() {
    let (mut conn, ws) = setup();
    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let st = state(&conn, &ws).unwrap();
    assert_eq!(st.version, catalog().methods["para"].version);
    assert_eq!(info(&conn, &ws).unwrap().update, None);
    for g in &st.groups {
        let (pid, pv): (Option<String>, Option<i64>) = conn.query_row("SELECT preset_id, preset_version FROM automation_groups WHERE id=?1", [g], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((pid.as_deref(), pv), (Some("builtin:para"), Some(catalog().methods["para"].version as i64)), "카드 출처");
    }
    // 같은 판 — 다시 적용해도 그대로.
    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    assert_eq!(state(&conn, &ws).unwrap().groups, st.groups);
    // 옛 판을 적용해 둔 노트북(판 0)처럼 — 업데이트가 보이고, 다시 적용하면 카드가 바뀐다.
    let mut old = st.clone();
    old.version = 0;
    put(&conn, &ws, STATE_KEY, &serde_json::to_string(&old).unwrap()).unwrap();
    assert_eq!(info(&conn, &ws).unwrap().update, Some(catalog().methods["para"].version));
    let pv = preview(&conn, &ws, "para").unwrap();
    assert_eq!(pv.cards_stop.len(), 3, "옛 판 카드가 멈춘다");
    let before_folders = st.folders.clone();
    apply(&mut conn, &ws, "para", &HashMap::new(), true).unwrap();
    let now = state(&conn, &ws).unwrap();
    assert_eq!(now.folders, before_folders, "골격 폴더는 같은 행");
    assert!(now.groups.iter().all(|g| !st.groups.contains(g)), "새 카드");
    assert_eq!(info(&conn, &ws).unwrap().update, None);
    let on = |g: &String| groups::list(&conn, &ws).unwrap().into_iter().find(|x| &x.id == g).unwrap().enabled;
    assert!(st.groups.iter().all(|g| !on(g)), "옛 카드는 꺼짐(지우지 않음)");
    undo(&mut conn, &ws).unwrap();
    assert_eq!(state(&conn, &ws).unwrap().groups, st.groups, "되돌리면 옛 카드");
}
