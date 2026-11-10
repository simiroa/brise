// 세컨드 브레인 역할·포인터의 내보내기·가져오기 — 2026-10-29 개정(PLAN-2026-10-28-second-brain-M1 §4).
// 역할(folders.auto_role)과 포인터 세 키(wiki_folder_id·wiki_index_note_id·brain_folder_id)가 왕복하고, 가져온 노트북에서 켜기를 눌러도
// 묶음 폴더·역할 폴더·목차 노트가 한 벌 더 생기지 않는지, 이미 역할이 있는 노트북에 병합할 때 역할이 두 벌이 되지 않는지 본다.
use super::bundle::FolderRow;
use super::export::export_workspace_bundle;
use super::import::{duplicate_notebook, import_bundle};
use crate::db::migrations;
use crate::repo::automation::brain;
use crate::repo::{folders, workspaces};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

fn fresh() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    migrations::run(&mut conn).unwrap();
    conn
}

fn pointer(conn: &Connection, ws: &str, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT json_extract(value,'$') FROM workspace_settings WHERE workspace_id=?1 AND key=?2",
        [ws, key],
        |r| r.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
}

fn metas(conn: &Connection, ws: &str) -> Vec<crate::models::Folder> {
    folders::list_meta(conn, Some(ws.to_string())).unwrap().folders
}

fn role_count(conn: &Connection, ws: &str, role: &str) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM folders WHERE workspace_id=?1 AND auto_role=?2", [ws, role], |r| r.get(0)).unwrap()
}

fn note_count(conn: &Connection, ws: &str) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1", [ws], |r| r.get(0)).unwrap()
}

/// 켠 노트북 하나를 내보낸 번들. (원본 연결, 번들 경로, 임시 폴더들)
fn enabled_bundle() -> (Connection, String, PathBuf, Vec<tempfile::TempDir>) {
    let mut conn = fresh();
    let ws = workspaces::create(&mut conn, "브레인").unwrap().id;
    brain::enable(&mut conn, &ws).unwrap();
    let data = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&conn, data.path(), &ws, dest.path()).unwrap();
    (conn, ws, PathBuf::from(exp.bundle_path), vec![data, dest])
}

fn workspace_ids(conn: &Connection) -> Vec<String> {
    conn.prepare("SELECT id FROM workspaces").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
}

/// add_notebook 으로 들어온 노트북 — 빈 DB 에도 기본 노트북이 있으므로 가져오기 전 목록과 비교한다.
fn new_workspace(conn: &Connection, before: &[String]) -> String {
    workspace_ids(conn).into_iter().find(|w| !before.contains(w)).expect("new notebook")
}

/// 가져온 노트북이 묶음·역할·포인터를 갖고, 켜기가 아무것도 새로 만들지 않는다.
fn assert_recognized_and_enable_is_noop(conn: &mut Connection, ws: &str) {
    let fs = metas(conn, ws);
    let bundles: Vec<_> = fs.iter().filter(|f| f.brain_bundle).collect();
    assert_eq!(bundles.len(), 1, "묶음 폴더로 인식된다(brain_folder_id 가 옮겨졌다)");
    for role in ["material", "record", "wiki"] {
        let f = fs.iter().find(|f| f.auto_role.as_deref() == Some(role)).unwrap_or_else(|| panic!("{role} 역할이 실려 왔다"));
        assert_eq!(f.parent_id.as_deref(), Some(bundles[0].id.as_str()), "{role} 은 묶음 아래");
    }
    let wiki = fs.iter().find(|f| f.auto_role.as_deref() == Some("wiki")).unwrap().id.clone();
    assert_eq!(pointer(conn, ws, "wiki_folder_id").as_deref(), Some(wiki.as_str()));
    let index = pointer(conn, ws, "wiki_index_note_id").expect("목차 포인터");
    let folders_before = fs.len();
    let notes_before = note_count(conn, ws);

    let r = brain::enable(conn, ws).unwrap();
    assert!(r.created_folder_ids.is_empty(), "역할 폴더를 새로 만들지 않는다");
    assert_eq!(r.wiki_folder_id, wiki);
    assert_eq!(r.wiki_index_note_id, index, "목차 노트를 새로 만들지 않는다");
    let after = metas(conn, ws);
    assert_eq!(after.iter().filter(|f| f.brain_bundle).count(), 1, "묶음 폴더 하나");
    // 켜기는 받은편지함(원천)만 더할 수 있다 — 원본에서도 켜기가 만든 것이라 번들에 실려 왔으면 그것도 그대로다.
    assert!(after.len() <= folders_before + 1, "폴더가 한 벌 더 생기지 않는다: {folders_before} → {}", after.len());
    assert_eq!(note_count(conn, ws), notes_before, "노트도 늘지 않는다");
    for role in ["material", "record", "wiki"] {
        assert_eq!(role_count(conn, ws, role), 1, "{role} 한 벌");
    }
}

#[test]
fn add_notebook_carries_roles_and_remapped_pointers_and_enable_adds_nothing() {
    let (_src, src_ws, bundle, _keep) = enabled_bundle();
    let mut dst = fresh();
    let data = tempfile::tempdir().unwrap();
    let before = workspace_ids(&dst);
    import_bundle(&mut dst, data.path(), &bundle, "add_notebook", None, false).unwrap();
    let ws = new_workspace(&dst, &before);
    assert_ne!(ws, src_ws);
    let wiki = pointer(&dst, &ws, "wiki_folder_id").unwrap();
    let src_wiki = pointer(&_src, &src_ws, "wiki_folder_id").unwrap();
    assert_ne!(wiki, src_wiki, "add_notebook 은 새 id — 포인터도 새 id 로 옮겨진다");
    assert_recognized_and_enable_is_noop(&mut dst, &ws);
}

#[test]
fn replace_keeps_roles_and_pointers_and_enable_adds_nothing() {
    let (_src, ws, bundle, _keep) = enabled_bundle();
    let mut dst = fresh();
    let data = tempfile::tempdir().unwrap();
    import_bundle(&mut dst, data.path(), &bundle, "replace", None, false).unwrap();
    assert_eq!(pointer(&dst, &ws, "brain_folder_id"), pointer(&_src, &ws, "brain_folder_id"), "replace 는 id 그대로");
    assert_recognized_and_enable_is_noop(&mut dst, &ws);
}

#[test]
fn duplicate_notebook_carries_the_bundle_too() {
    let (mut conn, ws, _bundle, keep) = enabled_bundle();
    let new_ws = duplicate_notebook(&mut conn, keep[0].path(), &ws, "사본").unwrap();
    assert_recognized_and_enable_is_noop(&mut conn, &new_ws);
}

/// 이미 켠 노트북에 같은 노트북을 병합 — 역할은 두 벌이 되지 않고, 있던 포인터는 그대로다.
#[test]
fn merging_into_an_enabled_notebook_does_not_duplicate_roles_or_overwrite_pointers() {
    let (_src, _src_ws, bundle, _keep) = enabled_bundle();
    let mut dst = fresh();
    let target = workspaces::create(&mut dst, "켠 노트북").unwrap().id;
    brain::enable(&mut dst, &target).unwrap();
    let pointers: Vec<Option<String>> = crate::repo::automation::WIKI_POINTER_KEYS.iter().map(|k| pointer(&dst, &target, k)).collect();
    let data = tempfile::tempdir().unwrap();
    import_bundle(&mut dst, data.path(), &bundle, "hash_merge", Some(&target), false).unwrap();
    for role in ["material", "record", "wiki"] {
        assert_eq!(role_count(&dst, &target, role), 1, "{role} 한 벌");
    }
    let after: Vec<Option<String>> = crate::repo::automation::WIKI_POINTER_KEYS.iter().map(|k| pointer(&dst, &target, k)).collect();
    assert_eq!(after, pointers, "있던 포인터는 덮지 않는다");
    let r = brain::enable(&mut dst, &target).unwrap();
    assert!(r.created_folder_ids.is_empty());
    assert_eq!(metas(&dst, &target).iter().filter(|f| f.brain_bundle).count(), 1);
}

/// hash_merge 가 이름으로 못 맞춘 역할 폴더를 새로 만들 때 — 대상에 이미 그 역할이 있으면 역할 없이 들어온다(위키 UNIQUE 로 멈추지 않는다).
#[test]
fn hash_merge_drops_a_role_the_target_already_has() {
    let (_src, _src_ws, bundle_path, _keep) = enabled_bundle();
    // 번들의 역할 폴더 이름을 바꿔 이름 맞춤을 피한다.
    let raw = std::fs::read_to_string(&bundle_path).unwrap();
    let mut b: serde_json::Value = serde_json::from_str(&raw).unwrap();
    for f in b["folders"].as_array_mut().unwrap() {
        let n = f["name"].as_str().unwrap().to_string();
        f["name"] = serde_json::Value::String(format!("{n} (들어옴)"));
    }
    std::fs::write(&bundle_path, serde_json::to_string(&b).unwrap()).unwrap();

    let mut dst = fresh();
    let target = workspaces::create(&mut dst, "켠 노트북").unwrap().id;
    brain::enable(&mut dst, &target).unwrap();
    let data = tempfile::tempdir().unwrap();
    import_bundle(&mut dst, data.path(), &bundle_path, "hash_merge", Some(&target), false).unwrap();
    for role in ["material", "record", "wiki"] {
        assert_eq!(role_count(&dst, &target, role), 1, "{role} 한 벌");
    }
    let plain: i64 = dst
        .query_row("SELECT COUNT(*) FROM folders WHERE workspace_id=?1 AND name LIKE '%(들어옴)' AND auto_role IS NULL", [&target], |r| r.get(0))
        .unwrap();
    assert!(plain >= 3, "들어온 역할 폴더는 일반 폴더로 들어온다");
}

/// 켜지 않은 노트북에 병합 — 역할과 포인터가 들어와서 켜기가 한 벌 더 만들지 않는다.
#[test]
fn hash_merge_into_a_plain_notebook_carries_the_bundle() {
    let (_src, _src_ws, bundle, _keep) = enabled_bundle();
    let mut dst = fresh();
    let target = workspaces::create(&mut dst, "빈 노트북").unwrap().id;
    let data = tempfile::tempdir().unwrap();
    import_bundle(&mut dst, data.path(), &bundle, "hash_merge", Some(&target), false).unwrap();
    assert_recognized_and_enable_is_noop(&mut dst, &target);
}

/// 구 번들(auto_role 칸 없음)도 읽히고, 역할 없는 폴더를 가리키는 포인터는 버려진다.
#[test]
fn old_bundle_without_auto_role_imports_and_drops_dangling_pointers() {
    let (_src, _ws, bundle_path, _keep) = enabled_bundle();
    let raw = std::fs::read_to_string(&bundle_path).unwrap();
    let mut b: serde_json::Value = serde_json::from_str(&raw).unwrap();
    for f in b["folders"].as_array_mut().unwrap() {
        f.as_object_mut().unwrap().remove("auto_role");
    }
    std::fs::write(&bundle_path, serde_json::to_string(&b).unwrap()).unwrap();
    let f: FolderRow = serde_json::from_value(b["folders"][0].clone()).unwrap();
    assert_eq!(f.auto_role, None);

    let mut dst = fresh();
    let data = tempfile::tempdir().unwrap();
    let before = workspace_ids(&dst);
    import_bundle(&mut dst, data.path(), Path::new(&bundle_path), "add_notebook", None, false).unwrap();
    let ws = new_workspace(&dst, &before);
    assert_eq!(pointer(&dst, &ws, "wiki_folder_id"), None, "역할 없는 폴더는 위키 포인터를 받지 못한다");
    // 묶음 폴더 자체는 역할 없는 최상위 폴더라 포인터가 산다 — 켜기가 그것을 재사용한다.
    assert!(pointer(&dst, &ws, "brain_folder_id").is_some());
    // 목차 노트는 살아 있는 노트라 포인터가 산다 — 켜기가 새 위키 폴더를 만들어도 목차는 재사용한다.
    assert!(pointer(&dst, &ws, "wiki_index_note_id").is_some());
}

/// 잘못된 역할 값·번들 안의 두 번째 위키는 가져오기를 멈추지 않고 역할만 버린다.
#[test]
fn invalid_role_and_second_wiki_in_bundle_are_dropped_not_fatal() {
    let (_src, _ws, bundle_path, _keep) = enabled_bundle();
    let raw = std::fs::read_to_string(&bundle_path).unwrap();
    let mut b: serde_json::Value = serde_json::from_str(&raw).unwrap();
    for f in b["folders"].as_array_mut().unwrap() {
        match f["auto_role"].as_str() {
            Some("material") => f["auto_role"] = "boss".into(),
            Some("record") => f["auto_role"] = "wiki".into(),
            _ => {}
        }
    }
    std::fs::write(&bundle_path, serde_json::to_string(&b).unwrap()).unwrap();
    let mut dst = fresh();
    let data = tempfile::tempdir().unwrap();
    let before = workspace_ids(&dst);
    import_bundle(&mut dst, data.path(), &bundle_path, "add_notebook", None, false).unwrap();
    let ws = new_workspace(&dst, &before);
    assert_eq!(role_count(&dst, &ws, "wiki"), 1);
    let bad: i64 = dst.query_row("SELECT COUNT(*) FROM folders WHERE auto_role NOT IN ('source','material','record','wiki')", [], |r| r.get(0)).unwrap();
    assert_eq!(bad, 0);
}

/// 켠 노트북에 주제 노트(요약·기록 역할, AI 출처)와 오염된 수집 노트를 하나씩 심고 내보낸다. (원본, 번들 경로, 임시 폴더들)
fn bundle_with_topic_and_taint() -> (Connection, String, PathBuf, Vec<tempfile::TempDir>) {
    let mut conn = fresh();
    let ws = workspaces::create(&mut conn, "브레인").unwrap().id;
    brain::enable(&mut conn, &ws).unwrap();
    let wiki = pointer(&conn, &ws, "wiki_folder_id").unwrap();
    let tidy: String = conn.query_row("SELECT id FROM automations WHERE workspace_id=?1 AND builtin_key='tidy'", [&ws], |r| r.get(0)).unwrap();
    let origin = format!("automation:{tidy}");
    conn.execute_batch(&format!(
        "INSERT INTO notes(id, folder_id, title, year, created_at, updated_at, content_locked) VALUES ('topic', '{wiki}', '주제', 2026, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', 1);
         INSERT INTO sections(id, note_id, name, body_md, position, ai_origin) VALUES ('t-sum', 'topic', '요약', '요약 본문', 0, '{origin}'), ('t-log', 'topic', '기록', '', 1, '{origin}');
         INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES ('t-sum', '{tidy}', 'summary'), ('t-log', '{tidy}', 'log');
         INSERT INTO notes(id, folder_id, title, year, created_at, updated_at, taint) VALUES ('web', '{wiki}', '수집', 2026, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', 'collected');
         INSERT INTO sections(id, note_id, name, body_md, position) VALUES ('w-s', 'web', '', '웹 글', 0);"
    ))
    .unwrap();
    // 지식 봉투(K1) — 주제는 수집 노트로 대체됨·사람 검토됨·note:// 출처 하나.
    crate::repo::knowledge::note_written(&conn, "topic", crate::repo::knowledge::Writer::Ai, "2026-10-01T00:00:00.000Z").unwrap();
    crate::repo::knowledge::set_lifecycle(&conn, "topic", Some("past"), Some("web")).unwrap();
    crate::repo::knowledge::set_human_verified(&conn, "topic", true).unwrap();
    crate::repo::knowledge::cite_note(&conn, "topic", "web").unwrap();
    // 노트북 맥락(L4) — 노트북과 함께 실려 간다.
    crate::repo::notebook_context::set(&conn, &ws, "me", "디자이너다").unwrap();
    // 습관·D-day — 체크 이력과 보관된 습관, D-day(체크 없음)가 같이 실려 간다.
    use crate::repo::habits::{self, Goal};
    let run = habits::create(&conn, &ws, "달리기", None, None, 127, None, Goal { starts_on: Some("2026-08-01"), ..Goal::default() }).unwrap();
    habits::check(&conn, &run.id, "2026-10-01", true).unwrap();
    habits::check(&conn, &run.id, "2026-10-02", true).unwrap();
    let old = habits::create(&conn, &ws, "옛 습관", None, None, 127, None, Goal { starts_on: Some("2026-08-01"), ..Goal::default() }).unwrap();
    habits::check(&conn, &old.id, "2026-09-01", true).unwrap();
    conn.execute("UPDATE habits SET archived_at='2026-09-30T00:00:00.000Z' WHERE id=?1", [&old.id]).unwrap();
    habits::create(&conn, &ws, "시험", None, None, 127, None, Goal { kind: Some("dday"), ends_on: Some("2026-12-31"), ..Goal::default() }).unwrap();
    // 위키 주제 별명(L7).
    crate::automation::wiki::add_alias(&conn, "topic", "주제 별명", "2026-10-01T00:00:00.000Z").unwrap();
    let data = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let exp = export_workspace_bundle(&conn, data.path(), &ws, dest.path()).unwrap();
    (conn, ws, PathBuf::from(exp.bundle_path), vec![data, dest])
}

/// 받은 노트북에서 오염 표식·잠금·섹션 역할(받는 쪽 정돈 정의 id)·AI 출처가 살아 있어 위키가 그 주제 노트를 계속 갱신한다.
fn assert_topic_and_taint_survive(conn: &Connection, ws: &str) {
    let by_title = |t: &str| -> String {
        conn.query_row("SELECT n.id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.title=?2", [ws, t], |r| r.get(0)).unwrap()
    };
    let web = by_title("수집");
    let taint: Option<String> = conn.query_row("SELECT taint FROM notes WHERE id=?1", [&web], |r| r.get(0)).unwrap();
    assert_eq!(taint.as_deref(), Some("collected"), "오염 표식이 실려 온다(W8 격리를 건너뛰지 않는다)");
    let topic = by_title("주제");
    let locked: i64 = conn.query_row("SELECT content_locked FROM notes WHERE id=?1", [&topic], |r| r.get(0)).unwrap();
    assert_eq!(locked, 1, "주제 노트의 잠금이 실려 온다");
    let tidy: String = conn.query_row("SELECT id FROM automations WHERE workspace_id=?1 AND builtin_key='tidy'", [ws], |r| r.get(0)).unwrap();
    let owners: Vec<String> = conn
        .prepare("SELECT r.automation_id FROM automation_section_roles r JOIN sections s ON s.id=r.section_id WHERE s.note_id=?1")
        .unwrap()
        .query_map([&topic], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(owners, vec![tidy.clone(), tidy], "역할 두 줄이 받는 노트북의 정돈 정의에 달린다");
    let wiki = crate::repo::automation::brain::wiki_folder_of(conn, ws).unwrap();
    let t = crate::automation::wiki::load_topics(conn, &wiki, None).unwrap().into_iter().find(|t| t.id == topic).unwrap();
    assert!(t.has_roles && t.summary_editable && t.log_section.is_some(), "주제 노트로 인식되고 요약을 다시 쓸 수 있다");
    // 지식 봉투 세 표 — 노트 id 가 받는 쪽 id 로 옮겨진다(대체한 노트·note:// 출처 대상까지).
    let k = crate::repo::knowledge::get(conn, &topic).unwrap();
    assert_eq!((k.lifecycle.as_str(), k.superseded_by.as_deref(), k.trust.as_str(), k.changed_since_verify), ("past", Some(web.as_str()), "reviewed", false));
    let c = crate::repo::knowledge::citations(conn, &topic).unwrap();
    assert_eq!(c.iter().map(|c| (c.key.clone(), c.resource.clone())).collect::<Vec<_>>(), vec![(web.clone(), format!("note://{web}"))]);
    let me = crate::repo::notebook_context::get(conn, ws).unwrap().sections.into_iter().find(|s| s.section == "me").unwrap().body;
    assert_eq!(me, "디자이너다", "노트북 맥락이 받는 노트북으로");
    // 습관: 이름·종류·기한과 체크(보관된 것 포함)가 받는 노트북으로.
    let hs: Vec<(String, String, Option<String>, bool, i64)> = conn
        .prepare("SELECT h.title, h.kind, h.ends_on, h.archived_at IS NOT NULL, (SELECT COUNT(*) FROM habit_checks c WHERE c.habit_id=h.id) FROM habits h WHERE h.workspace_id=?1 ORDER BY h.title")
        .unwrap()
        .query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(
        hs,
        vec![
            ("달리기".to_string(), "habit".to_string(), None, false, 2),
            ("시험".to_string(), "dday".to_string(), Some("2026-12-31".to_string()), false, 0),
            ("옛 습관".to_string(), "habit".to_string(), None, true, 1),
        ]
    );
    let t = crate::automation::wiki::load_topic(conn, &topic).unwrap().unwrap();
    assert!(t.matches(&crate::automation::run::norm_title("주제 별명")), "별명이 받는 쪽 주제로");
}

#[test]
fn transfer_carries_taint_lock_and_section_roles_on_every_import_path() {
    let (mut src, src_ws, bundle, keep) = bundle_with_topic_and_taint();
    // add_notebook — 새 id
    let mut dst = fresh();
    let data = tempfile::tempdir().unwrap();
    let before = workspace_ids(&dst);
    import_bundle(&mut dst, data.path(), &bundle, "add_notebook", None, false).unwrap();
    assert_topic_and_taint_survive(&dst, &new_workspace(&dst, &before));
    // replace — id 그대로, 자동화 표는 wipe 의 CASCADE 로 사라진 뒤 다시 만들어진다
    let mut dst = fresh();
    import_bundle(&mut dst, data.path(), &bundle, "replace", None, false).unwrap();
    assert_topic_and_taint_survive(&dst, &src_ws);
    // merge — id 그대로, 빈 DB
    let mut dst = fresh();
    import_bundle(&mut dst, data.path(), &bundle, "merge", None, false).unwrap();
    assert_topic_and_taint_survive(&dst, &src_ws);
    // hash_merge — 켜지 않은 노트북에 새 섹션 id 로
    let mut dst = fresh();
    let target = workspaces::create(&mut dst, "빈 노트북").unwrap().id;
    import_bundle(&mut dst, data.path(), &bundle, "hash_merge", Some(&target), false).unwrap();
    assert_topic_and_taint_survive(&dst, &target);
    // duplicate_notebook — 같은 DB 안에서 사본은 원본이 아닌 사본의 정돈 정의를 가리킨다
    let copy = duplicate_notebook(&mut src, keep[0].path(), &src_ws, "사본").unwrap();
    assert_topic_and_taint_survive(&src, &copy);
}

#[test]
fn hash_merge_update_in_place_moves_roles_to_the_new_sections_and_keeps_local_taint() {
    let (_src, _src_ws, bundle, _keep) = bundle_with_topic_and_taint();
    let mut dst = fresh();
    let target = workspaces::create(&mut dst, "빈 노트북").unwrap().id;
    let data = tempfile::tempdir().unwrap();
    import_bundle(&mut dst, data.path(), &bundle, "hash_merge", Some(&target), false).unwrap();
    // 본문을 바꿔 해시가 달라지게 하고, 같은 제목으로 제자리 갱신
    dst.execute("UPDATE sections SET body_md='로컬에서 고침' WHERE body_md='요약 본문'", []).unwrap();
    import_bundle(&mut dst, data.path(), &bundle, "hash_merge", Some(&target), true).unwrap();
    let edited: i64 = dst.query_row("SELECT COUNT(*) FROM sections WHERE body_md='로컬에서 고침'", [], |r| r.get(0)).unwrap();
    assert_eq!(edited, 0, "제자리 갱신이 실제로 일어나 섹션이 갈아끼워졌다");
    assert_topic_and_taint_survive(&dst, &target);
    let orphans: i64 = dst
        .query_row("SELECT COUNT(*) FROM automation_section_roles WHERE section_id NOT IN (SELECT id FROM sections)", [], |r| r.get(0))
        .unwrap();
    assert_eq!(orphans, 0, "갈아끼운 옛 섹션의 역할이 고아로 남지 않는다");
}

#[test]
fn old_bundle_without_new_fields_still_imports() {
    let (_src, _ws, bundle_path, _keep) = bundle_with_topic_and_taint();
    let raw = std::fs::read_to_string(&bundle_path).unwrap();
    let mut b: serde_json::Value = serde_json::from_str(&raw).unwrap();
    b.as_object_mut().unwrap().remove("section_roles");
    b.as_object_mut().unwrap().remove("habits");
    for n in b["notes"].as_array_mut().unwrap() {
        n.as_object_mut().unwrap().remove("taint");
        n.as_object_mut().unwrap().remove("content_locked");
    }
    for s in b["sections"].as_array_mut().unwrap() {
        s.as_object_mut().unwrap().remove("kind");
        s.as_object_mut().unwrap().remove("ai_origin");
    }
    std::fs::write(&bundle_path, serde_json::to_string(&b).unwrap()).unwrap();
    let mut dst = fresh();
    let data = tempfile::tempdir().unwrap();
    import_bundle(&mut dst, data.path(), &bundle_path, "add_notebook", None, false).unwrap();
    let roles: i64 = dst.query_row("SELECT COUNT(*) FROM automation_section_roles", [], |r| r.get(0)).unwrap();
    assert_eq!(roles, 0);
}
