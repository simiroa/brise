// 방식 파일(W5) — 다른 노트북으로: 묶음 밖 폴더는 이름(없으면 성격)으로 짝짓고, 못 맞추면 빈칸 표 → 적용은 되고 [검사]가 막는다.
use super::*;
use crate::automation::methods::{apply, fit_guide_folder, save_preset, state};
use crate::repo::automation::{groups, passed};
use crate::repo::{folders, workspaces};
use std::collections::HashMap;

fn notebook(conn: &mut Connection, name: &str) -> String {
    let ws = workspaces::create(conn, name).unwrap().id;
    brain::enable(conn, &ws).unwrap();
    fit_guide_folder(conn, &ws).unwrap();
    ws
}

fn card(conn: &Connection, ws: &str, name: &str) -> String {
    let st = state(conn, ws).unwrap();
    groups::list(conn, ws).unwrap().into_iter().find(|g| st.groups.contains(&g.id) && g.name == name).unwrap().id
}

#[test]
fn method_file_moves_to_another_notebook_matching_outside_folders_by_name() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    crate::db::migrations::run(&mut conn).unwrap();
    let a = notebook(&mut conn, "A");
    apply(&mut conn, &a, "para", &HashMap::new(), true).unwrap();
    // 「끝난 프로젝트 보관」이 묶음 밖 폴더 X 로 옮기게 고친다.
    let x_a = folders::create(&conn, "X", Some(a.clone()), None, None, Some("끝난 것".into()), None).unwrap().id;
    let p4 = state(&conn, &a).unwrap().folders["p4"].clone();
    let gid = card(&conn, &a, "끝난 프로젝트 보관");
    conn.execute("UPDATE automations SET result_json=replace(result_json, ?1, ?2) WHERE group_id=?3", params![p4, x_a, gid]).unwrap();
    let mine = save_preset(&mut conn, &a, Some("내 PARA"), Some("하기")).unwrap();

    let raw = export(&conn, &a, &mine).unwrap();
    assert!(raw.contains("⟪f:0⟫") && raw.contains("\"X\"") && !raw.contains(&x_a), "묶음 밖 폴더는 이름으로: {raw}");
    assert!(matches!(export(&conn, &a, "para"), Err(AppError::Validation(_))), "내장은 안 내보낸다");

    // X 가 있는 노트북 — 짝지어지고, 적용하면 그 X 로 옮긴다.
    let b = notebook(&mut conn, "B");
    let x_b = folders::create(&conn, "X", Some(b.clone()), None, None, Some("끝난 것".into()), None).unwrap().id;
    let got = import(&conn, &b, &raw).unwrap();
    assert_eq!((got.name.as_str(), got.unmatched_folders.len()), ("내 PARA", 0));
    assert_eq!(import(&conn, &b, &raw).unwrap().name, "내 PARA 2", "같은 이름이면 번호");
    apply(&mut conn, &b, &got.method, &HashMap::new(), true).unwrap();
    let g = card(&conn, &b, "끝난 프로젝트 보관");
    let def = passed::live_def(&conn, &g).unwrap().to_string();
    assert!(def.contains(&x_b) && !def.contains('⟪'), "{def}");
    let rep = passed::check_with(&conn, &g, "t", false).unwrap();
    assert!(rep.ok, "{:?}", rep.issues.iter().map(|i| (&i.code, &i.params)).collect::<Vec<_>>());

    // X 가 없는 노트북 — 가져오기·적용은 되고, 그 카드만 [검사]가 missing_folder 로 막는다.
    let c = notebook(&mut conn, "C");
    let got = import(&conn, &c, &raw).unwrap();
    assert_eq!(got.unmatched_folders, vec!["X".to_string()]);
    apply(&mut conn, &c, &got.method, &HashMap::new(), true).unwrap();
    let g = card(&conn, &c, "끝난 프로젝트 보관");
    let rep = passed::check_with(&conn, &g, "t", false).unwrap();
    assert!(!rep.ok && rep.issues.iter().any(|i| i.code == "missing_folder"), "{:?}", rep.issues.iter().map(|i| &i.code).collect::<Vec<_>>());

    // 깨진·새 판 파일.
    let mut nv: Value = serde_json::from_str(&raw).unwrap();
    nv["v"] = json!(2);
    let newer = nv.to_string();
    assert!(matches!(import(&conn, &c, &newer), Err(AppError::Validation(m)) if m.starts_with("brain_method_file_newer")));
    assert!(matches!(import(&conn, &c, "{}"), Err(AppError::Validation(m)) if m.starts_with("brain_method_file_bad")));
    let stray = raw.replacen("⟪k:p1⟫", "⟪k:nope⟫", 1);
    assert!(matches!(import(&conn, &c, &stray), Err(AppError::Validation(m)) if m.contains("unknown token")));
}
