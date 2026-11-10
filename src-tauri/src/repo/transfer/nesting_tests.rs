// 하위 폴더(1단 중첩)의 내보내기·가져오기 — PLAN-2026-10-29-subfolders S3.
// 가져오기 경로마다 하나씩(replace·merge·add_notebook·hash_merge·duplicate_notebook) 왕복에서 parent_id 가 보존되는지,
// 중첩 위반이 가져오기를 멈추지 않는지(병합 두 경로·번들 안의 사슬), 구 번들이 파싱되는지, 폴더 단위 번들의 범위를 본다.
use super::bundle::{parents_first, sanitize_nesting, Bundle, FolderRow};
use super::export::{dump_folder, export_all, export_folder_bundle, export_workspace_bundle};
use super::import::{duplicate_notebook, import_bundle};
use crate::db::migrations;
use crate::repo::{folders, notes, workspaces};
use rusqlite::{params, Connection};
use std::collections::BTreeMap;
use std::path::Path;

struct Src {
    conn: Connection,
    data: tempfile::TempDir,
    ws: String,
    parent: String,
    child: String,
    lone: String,
}

fn fresh() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    migrations::run(&mut conn).unwrap();
    conn
}

/// 노트북 하나: 부모 ⊃ 자식, 혼자. 노트는 부모·자식·혼자에 하나씩.
fn source() -> Src {
    let mut conn = fresh();
    let ws = workspaces::create(&mut conn, "중첩원본").unwrap().id;
    let parent = folders::create(&conn, "부모", Some(ws.clone()), None, None, None, None).unwrap().id;
    let child = folders::create(&conn, "자식", Some(ws.clone()), None, None, None, Some(parent.clone())).unwrap().id;
    let lone = folders::create(&conn, "혼자", Some(ws.clone()), None, None, None, None).unwrap().id;
    notes::create(&mut conn, &parent, Some("부모 노트".into()), Some(2020)).unwrap();
    notes::create(&mut conn, &child, Some("자식 노트".into()), Some(2021)).unwrap();
    notes::create(&mut conn, &lone, Some("혼자 노트".into()), Some(2022)).unwrap();
    Src { conn, data: tempfile::tempdir().unwrap(), ws, parent, child, lone }
}

/// 노트북의 폴더 이름 → 부모 이름(없으면 None). id 가 다시 매겨지는 경로도 같은 잣대로 비교한다.
fn structure(conn: &Connection, ws: &str) -> BTreeMap<String, Option<String>> {
    let mut stmt = conn
        .prepare(
            "SELECT f.name, p.name FROM folders f LEFT JOIN folders p ON p.id = f.parent_id WHERE f.workspace_id = ?1 ORDER BY f.name",
        )
        .unwrap();
    stmt.query_map([ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

fn want_structure() -> BTreeMap<String, Option<String>> {
    let mut m = BTreeMap::new();
    m.insert("부모".to_string(), None);
    m.insert("자식".to_string(), Some("부모".to_string()));
    m.insert("혼자".to_string(), None);
    m
}

fn only_nested(m: BTreeMap<String, Option<String>>) -> BTreeMap<String, Option<String>> {
    m.into_iter().filter(|(k, _)| ["부모", "자식", "혼자"].contains(&k.as_str())).collect()
}

fn ws_id_by_name(conn: &Connection, name: &str) -> String {
    conn.query_row("SELECT id FROM workspaces WHERE name=?1", [name], |r| r.get(0)).unwrap()
}

fn parent_of(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row("SELECT parent_id FROM folders WHERE id=?1", [id], |r| r.get(0)).unwrap()
}

/// 진단 기록은 같은 feature·code 를 한 항목으로 접는다 — 경로마다 코드가 달라(import::resolve_parent 의 `code`) 이 테스트들이 서로 가리지 않는다.
/// diag 는 (source, feature, code, level) 로 60초 디듀프한다 — 메시지가 키가 아니라서, 병렬로 도는 다른 테스트가 같은 code 를 먼저
/// 남기면 이 테스트의 항목은 그 행의 count 만 올리고 폴더 id 가 든 메시지는 링에 없다(전체 실행에서만 나던 플레이크, 2026-11-02).
/// 그래서 code 만 본다 — 폴더 id 까지 맞추려면 diag 에 테스트 전용 캡처가 필요하다.
fn dropped_logged_for(code: &str, _folder_id: &str) -> bool {
    crate::diag::recent(2000).iter().any(|e| e.code == code)
}

#[test]
fn replace_round_trip_keeps_parent_id() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_all(&s.conn, s.data.path(), dest.path()).unwrap();
    let mut target = fresh();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "replace", None, false).unwrap();
    assert_eq!(parent_of(&target, &s.child), Some(s.parent.clone()), "replace 는 id 를 그대로 둔다");
    assert_eq!(parent_of(&target, &s.parent), None);
    assert_eq!(only_nested(structure(&target, &s.ws)), want_structure());
}

#[test]
fn merge_round_trip_keeps_parent_id() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_all(&s.conn, s.data.path(), dest.path()).unwrap();
    let mut target = fresh();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "merge", None, false).unwrap();
    assert_eq!(parent_of(&target, &s.child), Some(s.parent.clone()));
    assert_eq!(only_nested(structure(&target, &s.ws)), want_structure());
}

#[test]
fn add_notebook_round_trip_remaps_parent_id_with_the_folder_map() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&s.conn, s.data.path(), &s.ws, dest.path()).unwrap();
    let mut target = fresh();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "add_notebook", None, false).unwrap();
    let new_ws = ws_id_by_name(&target, "중첩원본");
    assert_ne!(new_ws, s.ws, "add_notebook 은 id 를 새로 매긴다");
    assert_eq!(only_nested(structure(&target, &new_ws)), want_structure());
    // 새 id 끼리 이어졌는가 — 옛 부모 id 를 가리키면 안 된다.
    let new_parent: String = target.query_row("SELECT id FROM folders WHERE workspace_id=?1 AND name='부모'", [&new_ws], |r| r.get(0)).unwrap();
    assert_ne!(new_parent, s.parent);
}

#[test]
fn hash_merge_round_trip_creates_subfolders_under_the_new_parent() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&s.conn, s.data.path(), &s.ws, dest.path()).unwrap();
    let mut target = fresh();
    let target_ws = workspaces::create(&mut target, "합칠 곳").unwrap().id;
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "hash_merge", Some(&target_ws), false).unwrap();
    assert_eq!(only_nested(structure(&target, &target_ws)), want_structure());
}

#[test]
fn duplicate_notebook_keeps_the_nesting() {
    let mut s = source();
    let new_ws = duplicate_notebook(&mut s.conn, s.data.path(), &s.ws, "복제본").unwrap();
    assert_eq!(only_nested(structure(&s.conn, &new_ws)), want_structure());
    assert_eq!(only_nested(structure(&s.conn, &s.ws)), want_structure(), "원본은 그대로");
}

#[test]
fn old_bundle_without_parent_id_parses_as_top_level() {
    let f: FolderRow = serde_json::from_str(r#"{"id":"f","workspace_id":"w","name":"n","position":0,"is_open":1,"created_at":"t"}"#).unwrap();
    assert_eq!(f.parent_id, None);
}

#[test]
fn dump_folder_of_a_parent_carries_subfolders_and_their_notes() {
    let s = source();
    let b: Bundle = dump_folder(&s.conn, &s.parent).unwrap();
    let mut names: Vec<&str> = b.folders.iter().map(|f| f.name.as_str()).collect();
    names.sort();
    assert_eq!(names, vec!["부모", "자식"]);
    assert_eq!(b.folders[0].id, s.parent, "고른 폴더가 맨 앞");
    let mut titles: Vec<&str> = b.notes.iter().map(|n| n.title.as_str()).collect();
    titles.sort();
    assert_eq!(titles, vec!["부모 노트", "자식 노트"], "혼자 노트는 안 간다");
    let child = b.folders.iter().find(|f| f.id == s.child).unwrap();
    assert_eq!(child.parent_id.as_deref(), Some(s.parent.as_str()));
}

#[test]
fn folder_bundle_of_only_a_subfolder_imports_at_top_level() {
    let s = source();
    let b = dump_folder(&s.conn, &s.child).unwrap();
    assert_eq!(b.folders.len(), 1);
    assert_eq!(b.folders[0].parent_id, None, "부모가 번들에 없으면 NULL");
    let dest = tempfile::tempdir().unwrap();
    let exp = export_folder_bundle(&s.conn, s.data.path(), &s.child, dest.path()).unwrap();
    let mut target = fresh();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "merge", None, false).unwrap();
    assert_eq!(parent_of(&target, &s.child), None);
    let n: i64 = target.query_row("SELECT COUNT(*) FROM notes WHERE title='자식 노트'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
}

/// 병합(replace_merge) — 들어오는 하위 폴더의 부모가 로컬에 이미 있는데 그 로컬 폴더가 하위 폴더다 → 트리거 ② 위반. 가져오기는 성공하고 최상위로 들어온다.
#[test]
fn merge_import_survives_a_nesting_conflict_and_logs_it() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_all(&s.conn, s.data.path(), dest.path()).unwrap();

    let mut target = fresh();
    target.execute("INSERT INTO workspaces(id, name, created_at) VALUES (?1, '중첩원본', '2026-01-01T00:00:00Z')", [&s.ws]).unwrap();
    let q = folders::create(&target, "로컬 최상위", Some(s.ws.clone()), None, None, None, None).unwrap().id;
    // 번들의 '부모' 와 같은 id 인데 로컬에서는 하위 폴더다.
    target
        .execute(
            "INSERT INTO folders(id, workspace_id, name, position, is_open, created_at, parent_id) VALUES (?1, ?2, '로컬에선 하위', 5, 1, '2026-01-01T00:00:00Z', ?3)",
            params![s.parent, s.ws, q],
        )
        .unwrap();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "merge", None, false).unwrap();

    assert_eq!(parent_of(&target, &s.parent), Some(q), "이미 있는 폴더는 건드리지 않는다");
    assert_eq!(parent_of(&target, &s.child), None, "깊이 2 가 될 하위 폴더는 최상위로");
    assert!(dropped_logged_for("merge_nesting_dropped", &s.child), "diag 에 남는다");
    let n: i64 = target.query_row("SELECT COUNT(*) FROM notes WHERE title='자식 노트'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1, "노트는 그대로 들어온다");
}

/// 해시 병합 — 폴더는 (로컬 부모, 이름)으로 맞춘다. 번들의 최상위 '부모' 는 이름만 같은 로컬 **하위** 폴더 '부모' 에 맞춰지지 않고 새 최상위가 되며,
/// '자식' 은 그 아래로 들어간다(예전엔 이름만 보고 로컬 하위 폴더에 맞춰 '자식' 이 깊이 2 가 돼 최상위로 떨어졌다).
#[test]
fn hash_merge_matches_folders_by_parent_and_name_not_name_alone() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&s.conn, s.data.path(), &s.ws, dest.path()).unwrap();

    let mut target = fresh();
    let target_ws = workspaces::create(&mut target, "합칠 곳").unwrap().id;
    let q = folders::create(&target, "로컬 최상위", Some(target_ws.clone()), None, None, None, None).unwrap().id;
    let local_sub = folders::create(&target, "부모", Some(target_ws.clone()), None, None, None, Some(q.clone())).unwrap().id;
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "hash_merge", Some(&target_ws), false).unwrap();

    let top_parent: String = target
        .query_row("SELECT id FROM folders WHERE workspace_id=?1 AND name='부모' AND parent_id IS NULL", [&target_ws], |r| r.get(0))
        .unwrap();
    assert_ne!(top_parent, local_sub);
    assert_eq!(parent_of(&target, &local_sub), Some(q), "로컬 하위 폴더는 그대로");
    let child: String = target.query_row("SELECT id FROM folders WHERE workspace_id=?1 AND name='자식'", [&target_ws], |r| r.get(0)).unwrap();
    assert_eq!(parent_of(&target, &child), Some(top_parent), "자식은 새 최상위 '부모' 아래로");
    let n: i64 = target.query_row("SELECT COUNT(*) FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.title='자식 노트'", [&target_ws], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
}

/// "업무/2024" 와 "개인/2024" — 이름이 같은 하위 폴더가 둘이어도 병합은 부모를 보고 제자리에 넣는다(한 폴더로 합치지 않는다).
#[test]
fn hash_merge_keeps_same_named_subfolders_under_different_parents_apart() {
    let mut src = fresh();
    let ws = workspaces::create(&mut src, "원본").unwrap().id;
    let work = folders::create(&src, "업무", Some(ws.clone()), None, None, None, None).unwrap().id;
    let home = folders::create(&src, "개인", Some(ws.clone()), None, None, None, None).unwrap().id;
    let w24 = folders::create(&src, "2024", Some(ws.clone()), None, None, None, Some(work)).unwrap().id;
    let h24 = folders::create(&src, "2024", Some(ws.clone()), None, None, None, Some(home)).unwrap().id;
    notes::create(&mut src, &w24, Some("업무 노트".into()), Some(2024)).unwrap();
    notes::create(&mut src, &h24, Some("개인 노트".into()), Some(2024)).unwrap();
    let data = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&src, data.path(), &ws, dest.path()).unwrap();

    // 같은 모양의 노트북에 병합(제목만 다른 노트라 둘 다 새로 들어간다) — 폴더는 하나도 늘지 않고 노트는 제 부모 밑으로.
    let mut target = fresh();
    let tws = workspaces::create(&mut target, "대상").unwrap().id;
    let tw = folders::create(&target, "업무", Some(tws.clone()), None, None, None, None).unwrap().id;
    let th = folders::create(&target, "개인", Some(tws.clone()), None, None, None, None).unwrap().id;
    folders::create(&target, "2024", Some(tws.clone()), None, None, None, Some(tw)).unwrap();
    folders::create(&target, "2024", Some(tws.clone()), None, None, None, Some(th)).unwrap();
    let before: i64 = target.query_row("SELECT COUNT(*) FROM folders WHERE workspace_id=?1", [&tws], |r| r.get(0)).unwrap();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "hash_merge", Some(&tws), false).unwrap();
    let after: i64 = target.query_row("SELECT COUNT(*) FROM folders WHERE workspace_id=?1", [&tws], |r| r.get(0)).unwrap();
    assert_eq!(after, before, "폴더가 새로 생기지 않는다");
    let parent_name_of = |title: &str| -> String {
        target
            .query_row(
                "SELECT p.name FROM notes n JOIN folders f ON f.id=n.folder_id JOIN folders p ON p.id=f.parent_id WHERE n.title=?1",
                [title],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert_eq!(parent_name_of("업무 노트"), "업무");
    assert_eq!(parent_name_of("개인 노트"), "개인");
}

/// 하위 폴더만 내보내면 부모 연결이 끊긴다 — 부모에게서 물려받던 제외 표식이 자식 행에 굳어 받는 쪽에서도 제외다.
#[test]
fn exporting_only_a_subfolder_bakes_the_parents_exclusions_into_it() {
    let s = source();
    s.conn.execute("UPDATE folders SET ai_excluded=1, search_excluded=1 WHERE id=?1", [&s.parent]).unwrap();
    let b = dump_folder(&s.conn, &s.child).unwrap();
    assert_eq!(b.folders[0].parent_id, None);
    assert!(b.folders[0].ai_excluded && b.folders[0].search_excluded, "상속 제외가 행에 굳는다");
    let dest = tempfile::tempdir().unwrap();
    let exp = export_folder_bundle(&s.conn, s.data.path(), &s.child, dest.path()).unwrap();
    let mut target = fresh();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "merge", None, false).unwrap();
    assert_eq!(folders::effective_exclusions(&target, &s.child).unwrap(), Some((true, true)));
    // 원본 DB 의 자식 행은 건드리지 않는다(상속은 읽을 때 접는다).
    let own: i64 = s.conn.query_row("SELECT ai_excluded FROM folders WHERE id=?1", [&s.child], |r| r.get(0)).unwrap();
    assert_eq!(own, 0);
}

/// 가져오기가 충돌로 부모 연결을 끊을 때도(resolve_parent) 그 부모의 제외 표식을 굳힌다.
#[test]
fn merge_nesting_conflict_bakes_the_dropped_parents_exclusions() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_all(&s.conn, s.data.path(), dest.path()).unwrap();
    let mut target = fresh();
    target.execute("INSERT INTO workspaces(id, name, created_at) VALUES (?1, '중첩원본', '2026-01-01T00:00:00Z')", [&s.ws]).unwrap();
    let q = folders::create(&target, "로컬 최상위", Some(s.ws.clone()), None, None, None, None).unwrap().id;
    target
        .execute(
            "INSERT INTO folders(id, workspace_id, name, position, is_open, created_at, parent_id, ai_excluded) VALUES (?1, ?2, '로컬에선 하위', 5, 1, '2026-01-01T00:00:00Z', ?3, 1)",
            params![s.parent, s.ws, q],
        )
        .unwrap();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "merge", None, false).unwrap();
    assert_eq!(parent_of(&target, &s.child), None);
    let ai: i64 = target.query_row("SELECT ai_excluded FROM folders WHERE id=?1", [&s.child], |r| r.get(0)).unwrap();
    assert_eq!(ai, 1, "끊긴 부모의 AI 제외가 자식 행에 굳는다");
}

/// AI 제외 부모 아래로 들어오는 역할 폴더는 역할을 잃는다(자기 칸은 0 이어도 유효값이 제외) — 세컨드 브레인이 조용히 멈추지 않게.
#[test]
fn a_role_folder_under_an_ai_excluded_parent_is_imported_without_its_role() {
    let s = source();
    s.conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&s.parent]).unwrap();
    s.conn.execute("UPDATE folders SET auto_role='material' WHERE id=?1", [&s.child]).unwrap();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&s.conn, s.data.path(), &s.ws, dest.path()).unwrap();
    for mode in ["replace", "add_notebook"] {
        let mut target = fresh();
        let tdata = tempfile::tempdir().unwrap();
        import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), mode, None, false).unwrap();
        let role: Option<String> = target.query_row("SELECT auto_role FROM folders WHERE name='자식'", [], |r| r.get(0)).unwrap();
        assert_eq!(role, None, "{mode}: 제외 부모 아래 역할은 버린다");
        let parent: Option<String> = target.query_row("SELECT parent_id FROM folders WHERE name='자식'", [], |r| r.get(0)).unwrap();
        assert!(parent.is_some(), "{mode}: 중첩은 그대로");
    }
    let mut target = fresh();
    let tws = workspaces::create(&mut target, "대상").unwrap().id;
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), Path::new(&exp.bundle_path), "hash_merge", Some(&tws), false).unwrap();
    let role: Option<String> = target.query_row("SELECT auto_role FROM folders WHERE workspace_id=?1 AND name='자식'", [&tws], |r| r.get(0)).unwrap();
    assert_eq!(role, None, "hash_merge: 제외 부모 아래 역할은 버린다");
}

/// 번들 안의 사슬(a→b→c)·자기 참조·부모 없음은 번들 단계에서 비워지고 가져오기가 성공한다(replace·merge·add_notebook·hash_merge 공통 관문).
#[test]
fn a_bundle_with_invalid_links_imports_without_failing() {
    let s = source();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&s.conn, s.data.path(), &s.ws, dest.path()).unwrap();
    let mut b: Bundle = serde_json::from_str(&std::fs::read_to_string(&exp.bundle_path).unwrap()).unwrap();
    // 부모 → 혼자 로 이어 사슬(자식→부모→혼자)을 만들고, 혼자는 자기 자신을 부모로 삼는다.
    for f in b.folders.iter_mut() {
        if f.name == "부모" {
            f.parent_id = Some(s.lone.clone());
        }
        if f.name == "혼자" {
            f.parent_id = Some(f.id.clone());
        }
    }
    let bad = tempfile::tempdir().unwrap();
    let bad_path = bad.path().join("brise-bundle.json");
    std::fs::write(&bad_path, serde_json::to_string(&b).unwrap()).unwrap();

    let mut target = fresh();
    let tdata = tempfile::tempdir().unwrap();
    import_bundle(&mut target, tdata.path(), &bad_path, "add_notebook", None, false).unwrap();
    let new_ws = ws_id_by_name(&target, "중첩원본");
    let got = only_nested(structure(&target, &new_ws));
    // 혼자(자기 참조)는 최상위로, 부모→혼자 는 혼자 가 원래 부모를 가진 것으로 읽혀 깊이 2 라 끊기고, 자식→부모 도 부모가 원래 부모를 가졌으니 끊긴다.
    assert_eq!((got["혼자"].clone(), got["부모"].clone(), got["자식"].clone()), (None, None, None));
}

#[test]
fn sanitize_nesting_cuts_the_deepest_link_and_parents_first_orders_inserts() {
    let row = |id: &str, ws: &str, parent: Option<&str>| FolderRow {
        id: id.into(),
        workspace_id: ws.into(),
        name: id.into(),
        position: 0,
        is_open: 1,
        created_at: "t".into(),
        color_hue: None,
        icon: None,
        rules: None,
        search_excluded: false,
        ai_excluded: false,
        parent_id: parent.map(String::from),
        auto_role: None,
    };
    // a(top) ← b ← c (깊이 2), d: 번들에 없는 부모, e: 다른 노트북의 부모, f: 자기 자신, g/h: 순환
    let mut fs = vec![
        row("c", "w", Some("b")),
        row("b", "w", Some("a")),
        row("a", "w", None),
        row("d", "w", Some("zz")),
        row("e", "w2", Some("a")),
        row("f", "w", Some("f")),
        row("g", "w", Some("h")),
        row("h", "w", Some("g")),
    ];
    let fixed = sanitize_nesting(&mut fs);
    let p = |id: &str| fs.iter().find(|f| f.id == id).unwrap().parent_id.clone();
    assert_eq!(p("b").as_deref(), Some("a"), "유효한 연결은 그대로");
    assert_eq!(p("c"), None, "사슬의 맨 아래 연결이 끊긴다");
    for id in ["d", "e", "f", "g", "h"] {
        assert_eq!(p(id), None, "{id}");
    }
    assert_eq!(fixed, 6);
    assert!(!fs.iter().find(|f| f.id == "c").unwrap().ai_excluded, "끊긴 부모가 제외가 아니면 굳힐 것도 없다");
    let order: Vec<&str> = parents_first(&fs).iter().map(|f| f.id.as_str()).collect();
    let pos = |id: &str| order.iter().position(|x| *x == id).unwrap();
    assert!(pos("a") < pos("b"), "부모가 먼저: {order:?}");
}

#[test]
fn sanitize_nesting_bakes_the_cut_parents_exclusions_into_the_child() {
    let row = |id: &str, parent: Option<&str>, ai: bool, search: bool| FolderRow {
        id: id.into(),
        workspace_id: "w".into(),
        name: id.into(),
        position: 0,
        is_open: 1,
        created_at: "t".into(),
        color_hue: None,
        icon: None,
        rules: None,
        search_excluded: search,
        ai_excluded: ai,
        parent_id: parent.map(String::from),
        auto_role: None,
    };
    // a ← b(AI·검색 제외) ← c: c→b 가 끊기며 b 의 표식이 c 에 굳는다. 유지되는 b→a 연결은 아무것도 굳히지 않는다.
    let mut fs = vec![row("a", None, false, false), row("b", Some("a"), true, true), row("c", Some("b"), false, false)];
    sanitize_nesting(&mut fs);
    let c = fs.iter().find(|f| f.id == "c").unwrap();
    assert_eq!((c.parent_id.clone(), c.ai_excluded, c.search_excluded), (None, true, true));
}
