// 세컨드 브레인 묶음 폴더 — PLAN-2026-10-29-subfolders S6. 켜기가 "세컨드 브레인" 폴더를 찾거나 만들고 자료·기록·위키를 그 아래로 옮기는 규칙
// (0-3 포인터 · 0-4 원천·수집 폴더는 제자리 · 0-5 삭제 막힘 · 0-9 멱등/재켜기) 과 끊긴 포인터(함정 7).
use super::brain;
use crate::db::migrations;
use crate::repo::{folders, workspaces};
use rusqlite::{params, Connection};

fn setup() -> (Connection, String) {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    migrations::run(&mut conn).unwrap();
    let ws = workspaces::create(&mut conn, "묶음 노트북").unwrap().id;
    (conn, ws)
}

fn all(conn: &Connection, ws: &str) -> Vec<crate::models::Folder> {
    folders::list_meta(conn, Some(ws.to_string())).unwrap().folders
}

fn by_role<'a>(fs: &'a [crate::models::Folder], role: &str) -> &'a crate::models::Folder {
    fs.iter().find(|f| f.auto_role.as_deref() == Some(role)).unwrap_or_else(|| panic!("no {role} folder"))
}

/// 잠금(0-10) 때문에 앱 경로로는 역할 폴더를 묶음 밖으로 뺄 수 없다 — 잠금 전 데이터·옛 모양을 흉내 낼 때만 직접 쓴다.
fn force_top(conn: &Connection, id: &str) {
    conn.execute("UPDATE folders SET parent_id=NULL WHERE id=?1", [id]).unwrap();
}

fn bundles(fs: &[crate::models::Folder]) -> Vec<&crate::models::Folder> {
    fs.iter().filter(|f| f.brain_bundle).collect()
}

#[test]
fn enable_makes_the_bundle_folder_and_nests_material_record_wiki_but_not_source() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let fs = all(&conn, &ws);
    let b = bundles(&fs);
    assert_eq!(b.len(), 1, "묶음 폴더는 하나");
    let bundle = b[0];
    assert_eq!(bundle.name, "세컨드 브레인");
    assert_eq!(bundle.parent_id, None, "묶음 폴더는 최상위");
    assert_eq!(bundle.auto_role, None, "역할도 지침도 없는 일반 폴더");
    assert_eq!(bundle.rules, None);
    for role in ["material", "record", "wiki"] {
        assert_eq!(by_role(&fs, role).parent_id.as_deref(), Some(bundle.id.as_str()), "{role} 는 묶음 아래");
    }
    assert_eq!(by_role(&fs, "source").parent_id, None, "원천(받은편지함)은 제자리");
    // 포인터는 노트북 설정에 산다.
    let ptr: String = conn
        .query_row("SELECT value FROM workspace_settings WHERE workspace_id=?1 AND key='brain_folder_id'", [&ws], |r| r.get(0))
        .unwrap();
    assert_eq!(ptr, format!("\"{}\"", bundle.id));
}

#[test]
fn enabling_twice_is_idempotent() {
    let (mut conn, ws) = setup();
    let first = brain::enable(&mut conn, &ws).unwrap();
    let before: Vec<(String, Option<String>)> = all(&conn, &ws).into_iter().map(|f| (f.id, f.parent_id)).collect();
    let second = brain::enable(&mut conn, &ws).unwrap();
    let after: Vec<(String, Option<String>)> = all(&conn, &ws).into_iter().map(|f| (f.id, f.parent_id)).collect();
    assert_eq!(before, after, "폴더도 부모 관계도 그대로");
    assert!(second.created_folder_ids.is_empty(), "두 번째 켜기는 아무것도 만들지 않는다");
    assert_eq!(bundles(&all(&conn, &ws)).len(), 1);
    assert_eq!(first.wiki_folder_id, second.wiki_folder_id);
}

#[test]
fn disabling_leaves_the_folders_where_they_are() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let before: Vec<(String, Option<String>)> = all(&conn, &ws).into_iter().map(|f| (f.id, f.parent_id)).collect();
    brain::disable(&mut conn, &ws).unwrap();
    let after: Vec<(String, Option<String>)> = all(&conn, &ws).into_iter().map(|f| (f.id, f.parent_id)).collect();
    assert_eq!(before, after);
}

/// 개발 DB 에 이미 켜 둔 노트북(역할 폴더가 최상위에 있다)도 다시 켜면 묶음 아래로 맞춰진다(0-9).
#[test]
fn re_enabling_pulls_existing_top_level_role_folders_under_the_bundle() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let rec = by_role(&all(&conn, &ws), "record").id.clone();
    force_top(&conn, &rec); // 옛 모양: 최상위
    assert_eq!(folders::list_meta(&conn, Some(ws.clone())).unwrap().folders.iter().find(|f| f.id == rec).unwrap().parent_id, None);
    brain::enable(&mut conn, &ws).unwrap();
    let fs = all(&conn, &ws);
    let bundle = bundles(&fs)[0].id.clone();
    assert_eq!(fs.iter().find(|f| f.id == rec).unwrap().parent_id.as_deref(), Some(bundle.as_str()));
    assert_eq!(bundles(&fs).len(), 1, "새 묶음을 또 만들지 않는다(포인터 재사용)");
}

/// 수집 폴더는 자료 역할을 받아도 사용자가 둔 자리에 그대로 둔다(0-4) — 그리고 자료 폴더가 따로 만들어진다.
#[test]
fn a_collect_target_folder_gets_the_material_role_but_stays_put() {
    let (mut conn, ws) = setup();
    let collected = folders::create(&conn, "수집함", Some(ws.clone()), None, None, None, None).unwrap().id;
    let now = crate::util::now_iso();
    conn.execute(
        "INSERT INTO automations(id, workspace_id, kind, name, trigger_kind, result_json, created_at, updated_at) VALUES ('s1', ?1, 'fetch_rss', 'r', 'repeat', json_object('where','new_note','into', json_object('folders', json_array(?3))), ?2, ?2)",
        params![ws, now, collected],
    )
    .unwrap();
    brain::enable(&mut conn, &ws).unwrap();
    brain::enable(&mut conn, &ws).unwrap(); // 재켜기에도 안 움직인다
    let fs = all(&conn, &ws);
    let c = fs.iter().find(|f| f.id == collected).unwrap();
    assert_eq!(c.auto_role.as_deref(), Some("material"));
    assert_eq!(c.parent_id, None, "수집 폴더는 제자리");
    // 자료 역할은 수집 폴더가 이미 가지고 있어 따로 만들지 않고, 기록·위키만 묶음에 든다.
    let bundle = bundles(&fs)[0];
    assert_eq!(fs.iter().filter(|f| f.parent_id.as_deref() == Some(bundle.id.as_str())).count(), 2);
}

#[test]
fn the_bundle_folder_cannot_be_deleted_while_it_holds_role_folders() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let bundle = bundles(&all(&conn, &ws))[0].id.clone();
    let tmp = std::env::temp_dir();
    assert!(matches!(folders::delete(&mut conn, &tmp, &bundle), Err(crate::error::AppError::Validation(_))));
}

/// 함정 7: 묶음 폴더를 (비운 뒤) 지우면 포인터가 끊긴다 — 트리는 없는 포인터를 무시(어느 폴더도 brain_bundle 이 아님)하고, 다시 켜면 새로 만든다.
#[test]
fn a_dangling_pointer_is_ignored_and_enable_recreates_the_bundle() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let fs = all(&conn, &ws);
    let old = bundles(&fs)[0].id.clone();
    // 역할 폴더를 전부 밖으로 빼고 묶음을 지운다.
    for role in ["material", "record", "wiki"] {
        force_top(&conn, &by_role(&fs, role).id);
    }
    folders::delete(&mut conn, &std::env::temp_dir(), &old).unwrap();
    assert!(bundles(&all(&conn, &ws)).is_empty(), "끊긴 포인터는 어느 폴더도 묶음으로 만들지 않는다");
    brain::enable(&mut conn, &ws).unwrap();
    let fs = all(&conn, &ws);
    let new = bundles(&fs);
    assert_eq!(new.len(), 1);
    assert_ne!(new[0].id, old);
    assert_eq!(by_role(&fs, "wiki").parent_id.as_deref(), Some(new[0].id.as_str()));
}

/// 사용자가 묶음 폴더를 다른 폴더 안으로 옮겨 버리면(하위 폴더가 됨) 자식을 받을 수 없다 — 포인터를 죽은 것으로 보고 새로 만든다.
#[test]
fn a_bundle_that_became_a_subfolder_is_replaced() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let fs = all(&conn, &ws);
    let old = bundles(&fs)[0].id.clone();
    let rec = by_role(&fs, "record").id.clone();
    let other = folders::create(&conn, "다른", Some(ws.clone()), None, None, None, None).unwrap().id;
    // 묶음 폴더는 자식이 있어 하위 폴더가 될 수 없다 — 먼저 비운 뒤 옮기고, 기록을 최상위로 빼 둔다.
    for role in ["material", "record", "wiki"] {
        force_top(&conn, &by_role(&fs, role).id);
    }
    folders::set_parent(&conn, &old, Some(&other)).unwrap();
    brain::enable(&mut conn, &ws).unwrap();
    let fs2 = all(&conn, &ws);
    let now = bundles(&fs2);
    assert_eq!(now.len(), 1);
    assert_ne!(now[0].id, old, "하위 폴더가 된 옛 묶음은 쓰지 않는다");
    assert_eq!(now[0].parent_id, None);
    assert_eq!(fs2.iter().find(|f| f.id == rec).unwrap().parent_id.as_deref(), Some(now[0].id.as_str()));
}

#[test]
fn the_pointer_is_cleared_like_the_wiki_pointers_when_settings_are_copied_to_another_notebook() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let other = workspaces::create(&mut conn, "복사본").unwrap().id;
    crate::repo::settings::copy_notebook_settings(&conn, &ws, &other).unwrap();
    for key in ["wiki_folder_id", "wiki_index_note_id", "brain_folder_id"] {
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspace_settings WHERE workspace_id=?1 AND key=?2", params![other, key], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0, "{key} 는 복사하지 않는다");
    }
    assert!(crate::repo::automation::is_wiki_pointer_key("brain_folder_id"));
}

/// S6 전에 켜 둔 노트북 흉내 — 켠 뒤 묶음을 풀고 포인터를 비운다.
fn make_legacy(conn: &mut Connection, ws: &str) {
    brain::enable(conn, ws).unwrap();
    let fs = all(conn, ws);
    let bundle = bundles(&fs)[0].id.clone();
    for f in fs.iter().filter(|f| f.parent_id.as_deref() == Some(bundle.as_str())) {
        force_top(conn, &f.id);
    }
    conn.execute("DELETE FROM folders WHERE id=?1", [&bundle]).unwrap();
    conn.execute("UPDATE workspace_settings SET value='\"\"' WHERE workspace_id=?1 AND key='brain_folder_id'", [ws]).unwrap();
}

#[test]
fn boot_fit_bundles_a_notebook_enabled_before_s6_once_and_then_leaves_it_alone() {
    let (mut conn, ws) = setup();
    make_legacy(&mut conn, &ws);
    assert!(bundles(&all(&conn, &ws)).is_empty());
    assert_eq!(brain::fit_legacy_bundles(&conn).unwrap(), 1);
    let fs = all(&conn, &ws);
    let bundle = bundles(&fs)[0].id.clone();
    for role in ["material", "record", "wiki"] {
        assert_eq!(by_role(&fs, role).parent_id.as_deref(), Some(bundle.as_str()), "{role} 는 묶음 아래");
    }
    // 잠금 전 데이터에서 위키가 밖에 있다 — 다음 부팅은 되돌리지 않는다(포인터가 찍혀 있다).
    force_top(&conn, &by_role(&fs, "wiki").id);
    assert_eq!(brain::fit_legacy_bundles(&conn).unwrap(), 0);
    assert_eq!(by_role(&all(&conn, &ws), "wiki").parent_id, None);
}

#[test]
fn boot_fit_skips_disabled_notebooks() {
    let (mut conn, ws) = setup();
    make_legacy(&mut conn, &ws);
    brain::disable(&mut conn, &ws).unwrap();
    assert_eq!(brain::fit_legacy_bundles(&conn).unwrap(), 0);
    assert!(bundles(&all(&conn, &ws)).is_empty());
}

/// 묶음 잠금(0-10) — 역할 폴더는 묶음 밖으로 못 나가고, 일반 폴더는 묶음 안으로 못 들어간다. 묶음 안 형제 순서는 바꿀 수 있다.
#[test]
fn bundle_locks_role_folders_in_and_other_folders_out() {
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let fs = all(&conn, &ws);
    let bundle = bundles(&fs)[0].id.clone();
    let wiki = by_role(&fs, "wiki").id.clone();
    let record = by_role(&fs, "record").id.clone();
    let locked = |r: crate::error::AppResult<crate::models::Folder>| matches!(r, Err(crate::error::AppError::Validation(m)) if m.starts_with("brain_bundle_locked"));
    assert!(locked(folders::set_parent(&conn, &wiki, None)), "메뉴로 빼기 거부");
    assert!(locked(folders::move_to(&mut conn, &wiki, None, None)), "드래그로 빼기 거부");
    let mine = folders::create(&conn, "내 폴더", Some(ws.clone()), None, None, None, None).unwrap().id;
    assert!(locked(folders::set_parent(&conn, &mine, Some(&bundle))), "일반 폴더 넣기 거부");
    assert!(locked(folders::move_to(&mut conn, &mine, Some(&bundle), None)));
    assert!(locked(folders::create(&conn, "x", Some(ws.clone()), None, None, None, Some(bundle.clone()))), "묶음 안에 새 폴더 거부");
    // 묶음 안 순서 바꾸기는 된다.
    folders::move_to(&mut conn, &wiki, Some(&bundle), Some(&record)).unwrap();
    assert_eq!(by_role(&all(&conn, &ws), "wiki").parent_id.as_deref(), Some(bundle.as_str()));
    // 다시 켜도(fit_bundle) 막히지 않는다.
    brain::enable(&mut conn, &ws).unwrap();
}

/// M2(PLAN-2026-11-18-brain-methods): 묶음 안 작업·자료 폴더는 하위 폴더를 받는다(깊이 2) — 그 하위 폴더는 부모 성격을 물려받아 분류 목적지가 되고
/// 자기 지침이 "들어오는 것"으로 실린다. 기록·지침 폴더 밑, 역할 폴더, 깊이 3 은 거부. 지침 폴더는 어떤 동작도 받지 않는다.
#[test]
fn bundle_subfolders_inherit_the_parent_nature_and_become_classify_destinations() {
    use crate::automation::policy::role_allows;
    use crate::repo::ai::gate::{self, ActionKind, Role};
    let (mut conn, ws) = setup();
    brain::enable(&mut conn, &ws).unwrap();
    let fs = all(&conn, &ws);
    let bundle = bundles(&fs)[0].id.clone();
    let material = by_role(&fs, "material").id.clone();
    let record = by_role(&fs, "record").id.clone();
    let locked = |r: crate::error::AppResult<crate::models::Folder>| matches!(r, Err(crate::error::AppError::Validation(m)) if m.starts_with("brain_bundle_locked") || m.contains("folder_nesting:"));

    // 작업 폴더(골격) — 최상위에서 성격을 받고 묶음으로 들어간다(방식 적용 경로와 같다).
    let work = folders::create(&conn, "1 프로젝트", Some(ws.clone()), None, None, Some("마감이 있는 일".into()), None).unwrap().id;
    folders::set_auto_role(&conn, &work, Some("work")).unwrap();
    folders::set_parent(&conn, &work, Some(&bundle)).unwrap();
    let sub = folders::create(&conn, "앱 출시", Some(ws.clone()), None, None, Some("앱 출시 준비·발표".into()), Some(work.clone())).unwrap().id;
    let msub = folders::create(&conn, "논문", Some(ws.clone()), None, None, None, Some(material.clone())).unwrap().id;
    assert_eq!(gate::folder_role(&conn, &sub).unwrap(), Some(Role::Work), "작업 폴더의 하위 폴더 = 작업");
    assert_eq!(gate::folder_role(&conn, &msub).unwrap(), Some(Role::Material), "지침 없어도 자료 성격을 물려받는다");
    assert!(gate::folder_allows(&conn, &sub, ActionKind::MoveIn).unwrap());
    let dests = crate::repo::ai::plan::folder::destination_candidates(&conn, &ws).unwrap();
    let d = dests.iter().find(|d| d.id == sub).expect("하위 폴더가 분류 목적지");
    assert_eq!(d.rules.as_deref(), Some("앱 출시 준비·발표"), "하위 폴더 설명 = 분류 기준");

    assert!(locked(folders::create(&conn, "x", Some(ws.clone()), None, None, None, Some(record.clone()))), "기록 폴더는 하위 폴더를 받지 않는다");
    assert!(locked(folders::create(&conn, "y", Some(ws.clone()), None, None, None, Some(sub.clone()))), "깊이 3 불가");
    let other_role = folders::create(&conn, "z", Some(ws.clone()), None, None, None, None).unwrap().id;
    folders::set_auto_role(&conn, &other_role, Some("archive")).unwrap();
    assert!(locked(folders::set_parent(&conn, &other_role, Some(&work))), "역할 폴더는 하위 폴더로 못 들어간다");
    // 하위 폴더는 묶음 밖으로 꺼낼 수 있다(잠금은 골격 폴더만) — 꺼내면 상속이 끊긴다.
    folders::set_parent(&conn, &msub, None).unwrap();
    assert_eq!(gate::folder_role(&conn, &msub).unwrap(), None);
    // 지침 성격은 읽기만.
    for k in [ActionKind::MoveIn, ActionKind::MoveOut, ActionKind::SetMeta, ActionKind::UpdateSection] {
        assert!(!role_allows(Some(Role::Guide), k));
    }
    // 하위 폴더의 하위가 있는 작업 폴더도 노트북 범위 펼치기에 다 잡힌다(손주까지).
    let scope = folders::with_children(&conn, &[bundle.clone()]).unwrap();
    assert!(scope.contains(&sub), "묶음 범위 = 손주 포함");
    // AI 제외는 조부모에서도 내려온다.
    conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&bundle]).unwrap();
    assert!(gate::is_ai_excluded(&conn, &sub).unwrap());
}
