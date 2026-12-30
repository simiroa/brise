//! 가져오기가 노트·섹션 id 를 새로 발급할 때 본문 속 참조(note:// · 관계도 link)가 새 id 를 따라가는지.
//! 한 관문 `import::rewrite_section_refs` 의 회귀 테스트 — 복제(add_notebook)·병합(hash_merge) 두 경로.
//! (docs/research/obsidian-vs-brise-2026-11-09.md B1·B1b)

use super::export::export_workspace_bundle;
use super::import::{duplicate_notebook, import_bundle};
use crate::db::migrations;
use crate::repo::workspaces;
use rusqlite::Connection;
use std::path::PathBuf;

const T: &str = "2026-10-01T00:00:00.000Z";

fn fresh() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    migrations::run(&mut conn).unwrap();
    conn
}

/// 노트 A("A 노트"), 노트 B("B 노트"). B 에는 A 를 가리키는 글 링크 섹션과 관계도 섹션이 있다.
fn source() -> (Connection, String) {
    let mut conn = fresh();
    let ws = workspaces::create(&mut conn, "원본").unwrap().id;
    let diagram = r#"{"v":2,"nodes":[{"id":"n1","label":"A","link":{"noteId":"note-a","sectionId":"sec-a"}}]}"#;
    conn.execute_batch(&format!(
        "INSERT INTO folders(id, workspace_id, name, position, is_open, created_at) VALUES ('f1', '{ws}', 'F', 0, 1, '{T}');
         INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('note-a', 'f1', 'A 노트', 2026, '{T}', '{T}');
         INSERT INTO notes(id, folder_id, title, year, created_at, updated_at) VALUES ('note-b', 'f1', 'B 노트', 2026, '{T}', '{T}');
         INSERT INTO note_dates(id, note_id, position, year, remind, created_at) VALUES ('d-a', 'note-a', 0, 2026, 0, '{T}'), ('d-b', 'note-b', 0, 2026, 0, '{T}');
         INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('sec-a', 'note-a', '', 'A 본문', 0, 'text');
         INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('sec-b', 'note-b', '', '[A](note://note-a)', 0, 'text');
         INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('sec-d', 'note-b', '관계', '{}', 1, 'diagram');",
        diagram.replace('\'', "''")
    ))
    .unwrap();
    (conn, ws)
}

fn note_id(conn: &Connection, ws: &str, title: &str) -> String {
    conn.query_row(
        "SELECT n.id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.title=?2",
        [ws, title],
        |r| r.get(0),
    )
    .unwrap()
}

fn body(conn: &Connection, note: &str, kind: &str) -> String {
    conn.query_row("SELECT body_md FROM sections WHERE note_id=?1 AND kind=?2", [note, kind], |r| r.get(0)).unwrap()
}

fn section_id(conn: &Connection, note: &str) -> String {
    conn.query_row("SELECT id FROM sections WHERE note_id=?1 AND kind='text'", [note], |r| r.get(0)).unwrap()
}

fn link(diagram: &str) -> (String, String) {
    let v: serde_json::Value = serde_json::from_str(diagram).unwrap();
    let l = &v["nodes"][0]["link"];
    (l["noteId"].as_str().unwrap().to_string(), l["sectionId"].as_str().unwrap().to_string())
}

#[test]
fn duplicate_notebook_remaps_diagram_links_to_the_copy() {
    let (mut conn, ws) = source();
    let data = tempfile::tempdir().unwrap();
    let copy = duplicate_notebook(&mut conn, data.path(), &ws, "사본").unwrap();
    let (a, b) = (note_id(&conn, &copy, "A 노트"), note_id(&conn, &copy, "B 노트"));
    assert_ne!(a, "note-a");
    let (n, s) = link(&body(&conn, &b, "diagram"));
    assert_eq!(n, a, "관계도 링크가 복제본의 노트를 가리킨다");
    assert_eq!(s, section_id(&conn, &a), "관계도 sectionId 도 복제본 섹션");
    assert_eq!(body(&conn, &b, "text"), format!("[A](note://{a})"));
}

fn merge_into_fresh(src: &Connection, ws: &str, update_existing: bool) -> (Connection, String) {
    let data = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(src, data.path(), ws, dest.path()).unwrap();
    let mut dst = fresh();
    let target = workspaces::create(&mut dst, "대상").unwrap().id;
    import_bundle(&mut dst, data.path(), &PathBuf::from(exp.bundle_path), "hash_merge", Some(&target), update_existing).unwrap();
    (dst, target)
}

#[test]
fn hash_merge_remaps_text_links_and_diagram_links_to_the_new_notes() {
    let (src, ws) = source();
    let (dst, target) = merge_into_fresh(&src, &ws, false);
    let (a, b) = (note_id(&dst, &target, "A 노트"), note_id(&dst, &target, "B 노트"));
    assert_ne!(a, "note-a");
    assert_eq!(body(&dst, &b, "text"), format!("[A](note://{a})"), "글 링크가 새 DB 의 노트를 가리킨다");
    let (n, s) = link(&body(&dst, &b, "diagram"));
    assert_eq!(n, a, "관계도 + hash_merge: 링크가 새 노트");
    assert_eq!(s, section_id(&dst, &a));
}

#[test]
fn hash_merge_update_in_place_also_remaps_links() {
    let (src, ws) = source();
    let data = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&src, data.path(), &ws, dest.path()).unwrap();
    let bundle = PathBuf::from(exp.bundle_path);
    let mut dst = fresh();
    let target = workspaces::create(&mut dst, "대상").unwrap().id;
    import_bundle(&mut dst, data.path(), &bundle, "hash_merge", Some(&target), false).unwrap();
    // 로컬에서 본문을 바꿔 해시를 어긋나게 한 뒤 제자리 갱신으로 다시 병합 — 새로 심긴 섹션도 같은 관문을 지난다.
    dst.execute("UPDATE sections SET body_md='로컬 수정' WHERE kind='text' AND body_md LIKE '%note://%'", []).unwrap();
    import_bundle(&mut dst, data.path(), &bundle, "hash_merge", Some(&target), true).unwrap();
    let (a, b) = (note_id(&dst, &target, "A 노트"), note_id(&dst, &target, "B 노트"));
    assert_eq!(body(&dst, &b, "text"), format!("[A](note://{a})"));
    assert_eq!(link(&body(&dst, &b, "diagram")).0, a);
}

/// 노트 A 에 페이지 섹션(`att:att-1` 이미지)과 그 첨부 한 줄.
fn with_page_image(conn: &Connection) {
    conn.execute_batch(&format!(
        "INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('sec-p', 'note-a', '', '<img src=\"att:att-1\">', 1, 'page');
         INSERT INTO attachments(id, note_id, name, kind, rel_path, position, created_at) VALUES ('att-1', 'note-a', 'i.png', 'image', 'note-a/i.png', 0, '{T}');"
    ))
    .unwrap();
}

fn page_att(conn: &Connection, note: &str) -> (String, String) {
    let b = body(conn, note, "page");
    let att: String = conn.query_row("SELECT id FROM attachments WHERE note_id=?1", [note], |r| r.get(0)).unwrap();
    (b, att)
}

#[test]
fn page_att_refs_follow_the_new_attachment_ids_on_duplicate_and_merge() {
    let (mut conn, ws) = source();
    with_page_image(&conn);
    let data = tempfile::tempdir().unwrap();
    let copy = duplicate_notebook(&mut conn, data.path(), &ws, "사본").unwrap();
    let a = note_id(&conn, &copy, "A 노트");
    let (b, att) = page_att(&conn, &a);
    assert_ne!(att, "att-1");
    assert_eq!(b, format!("<img src=\"att:{att}\">"), "복제: 페이지 본문 att: 가 새 첨부 id");

    let (dst, target) = merge_into_fresh(&conn, &ws, false);
    let a = note_id(&dst, &target, "A 노트");
    let (b, att) = page_att(&dst, &a);
    assert_eq!(b, format!("<img src=\"att:{att}\">"), "병합: 페이지 본문 att: 가 새 첨부 id");
}

#[test]
fn refs_outside_the_bundle_are_left_alone() {
    use std::collections::HashMap;
    let none = HashMap::new();
    let d = r#"{"v":2,"nodes":[{"id":"n1","link":{"noteId":"elsewhere"}}]}"#;
    assert_eq!(super::import::rewrite_section_refs("diagram", d, &none, &none, &none), d);
}
