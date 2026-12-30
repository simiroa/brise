// repo/automation — 세컨드 브레인(자동화) 저장 계층과 켜기/끄기(PLAN-2026-10-28-second-brain-M1 §2 W3).
//   def.rs   — 자동화(역할) 정의: 기본 역할 심기(레지스트리 automation/registry.rs) · 켜짐 · 저장 관문(레지스트리 검증·조이기만·순환 거부).
//   brain.rs — 켜기(역할 폴더·rules 템플릿·정의·위키 목차를 한 트랜잭션) · 끄기 · 상태.
//   groups.rs — 그룹(V122): 트리거·켜짐·순서의 실체, 행 = 단계. 화면 계산 규칙(roleGroups.ts) 그대로 이관·동기화.
//   passed.rs — 검사 통과 버전(V123): [정리·검사] 규칙 + 통과 사본. 예약·[지금 실행]은 사본으로 돈다.
// 표 SSOT = specs/db/schemas/automation_v2.sql (마이그레이션 V118 — V99 의 automation.sql 을 대체). 워커·저널·되돌리기는 W4·W6.
pub mod brain;
pub mod chat_signals;
pub mod decisions;
pub mod def;
pub mod group_io;
pub mod groups;
pub mod journal;
pub mod note_trace;
pub mod passed;
pub mod signals;
pub mod runs;

/// 노트북 키 중 **그대로 옮기면 안 되는 포인터** — 위키 폴더·목차 노트·세컨드 브레인 묶음 폴더 id. 옮겨 간 노트북에서는 대상이 새 id 라
/// 값을 그대로 복사하면 끊긴다. 노트북 설정 복사는 비우고, 가져오기는 `transfer::import::carry_brain_pointers` 가 id 맵으로 바꿔 끼운 뒤
/// 대상이 맞는지(위키 역할·최상위 무역할·살아 있는 노트) 확인해 싣는다(2026-10-29, PLAN-2026-10-29-subfolders 0-11 — 역할 칸도 함께 실려 간다).
pub const WIKI_POINTER_KEYS: [&str; 3] = ["wiki_folder_id", "wiki_index_note_id", "brain_folder_id"];

pub fn is_wiki_pointer_key(key: &str) -> bool {
    WIKI_POINTER_KEYS.contains(&key)
}

#[cfg(test)]
mod bundle_tests;

#[cfg(test)]
mod tests {
    use crate::db::migrations::{apply, migrations, V99_SQL};
    use rusqlite::Connection;

    fn db_at_v98() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        let upto98: Vec<(i64, &str)> = migrations().into_iter().filter(|(v, _)| *v <= 98).collect();
        apply(&mut conn, &upto98).unwrap();
        conn
    }

    /// V99 는 칸 추가만 한다 — 기존 폴더·노트·활동 행은 그대로이고 새 칸은 NULL. CHECK·부분 UNIQUE 가 걸린다.
    #[test]
    fn v99_adds_columns_without_touching_existing_rows_and_enforces_constraints() {
        let mut conn = db_at_v98();
        conn.execute_batch(
            "INSERT INTO workspaces(id, name, created_at) VALUES ('w1','n','t');
             INSERT INTO workspaces(id, name, created_at) VALUES ('w2','n2','t');
             INSERT INTO folders(id, workspace_id, name, position, is_open, created_at) VALUES ('f1','w1','a',0,1,'t');
             INSERT INTO folders(id, workspace_id, name, position, is_open, created_at) VALUES ('f2','w1','b',1,1,'t');
             INSERT INTO folders(id, workspace_id, name, position, is_open, created_at) VALUES ('f3','w2','c',0,1,'t');
             INSERT INTO activity_log(id, workspace_id, kind, summary, created_at) VALUES ('a1','w1','create','x','t');",
        )
        .unwrap();
        apply(&mut conn, &[(99, V99_SQL)]).unwrap();

        let (role, actor): (Option<String>, Option<String>) = (
            conn.query_row("SELECT auto_role FROM folders WHERE id='f1'", [], |r| r.get(0)).unwrap(),
            conn.query_row("SELECT actor FROM activity_log WHERE id='a1'", [], |r| r.get(0)).unwrap(),
        );
        assert_eq!((role, actor), (None, None), "기존 행은 새 칸이 NULL");
        assert!(conn.execute("UPDATE folders SET auto_role='boss' WHERE id='f1'", []).is_err(), "역할 CHECK");
        conn.execute("UPDATE folders SET auto_role='wiki' WHERE id='f1'", []).unwrap();
        assert!(conn.execute("UPDATE folders SET auto_role='wiki' WHERE id='f2'", []).is_err(), "노트북당 위키 하나");
        conn.execute("UPDATE folders SET auto_role='wiki' WHERE id='f3'", []).unwrap();
        conn.execute("UPDATE folders SET auto_role='material' WHERE id='f2'", []).unwrap(); // 위키 밖 역할은 여럿 가능
    }

    #[test]
    fn v99_tables_exist_and_cascade_with_the_notebook() {
        let mut conn = db_at_v98();
        apply(&mut conn, &[(99, V99_SQL)]).unwrap();
        conn.execute_batch(
            "INSERT INTO workspaces(id, name, created_at) VALUES ('w1','n','t');
             INSERT INTO automations(id, workspace_id, kind, name, def_hash, created_at, updated_at) VALUES ('a','w1','tidy','정돈','h','t','t');
             INSERT INTO automation_state(automation_id) VALUES ('a');
             INSERT INTO automation_runs(id, automation_id, trigger, started_at) VALUES ('r','a','manual','t');
             INSERT INTO automation_ledger(automation_id, note_id, def_hash, at) VALUES ('a','n1','h','t');
             INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES ('s','a','log');",
        )
        .unwrap();
        assert!(conn.execute("INSERT INTO automations(id, workspace_id, kind, name, def_hash, created_at, updated_at) VALUES ('b','w1','tidy','x','h','t','t')", []).is_err(), "노트북당 종류별 하나");
        assert!(conn.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES ('s2','a','boss')", []).is_err());
        conn.execute("DELETE FROM workspaces WHERE id='w1'", []).unwrap();
        for t in ["automations", "automation_state", "automation_runs", "automation_ledger", "automation_section_roles"] {
            let n: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0, "{t} 는 노트북과 함께 지워진다");
        }
    }
}
