-- 폴더 성격 + 묶음 안 깊이 2 — 마이그레이션 V128 (docs/PLAN-2026-11-18-brain-methods.md M2, 오너 2026-11-18 ①ⓐ·③).
--
-- ① folders.auto_role 에 성격 셋을 더한다 — 'work'(작업: AI 옮기기·태그) · 'guide'(지침: 사람 것, AI 읽기만) · 'archive'(보관: 옮겨 받기만).
--    지침은 'rules' 가 아니라 'guide' 다 — 'rules' 는 이미 "지침 글이 있는 사용자 폴더" 역할(gate::Role::Rules, 옮겨 받기 허용)의 이름이라 겹치면
--    분류가 지침 폴더로 노트를 옮기기 시작한다.
--    CHECK 를 바꾸려고 표를 다시 만들지 않는다: 마이그레이션은 트랜잭션 안이라 foreign_keys 를 끌 수 없고, `DROP TABLE folders` 는 암묵 DELETE 라
--    notes(ON DELETE CASCADE)가 통째로 지워진다. 대신 열 바꿔치기 — 새 열 추가 · 복사 · 옛 열 DROP COLUMN(표를 지우지 않는다) · 이름 바꾸기.
--    DROP COLUMN 은 부분 인덱스 WHERE 에 쓰인 열을 거부하므로 위키 하나 인덱스를 먼저 내리고 끝에 다시 만든다. 열은 물리적으로 맨 뒤로 가지만
--    모든 읽기·쓰기가 열 이름을 쓴다(FOLDER_SELECT·FOLDER_COLS·가져오기 INSERT).
--
-- ② 깊이: 세컨드 브레인 묶음(노트북 설정 `brain_folder_id`) **안에서만** 깊이 2 — 묶음의 하위 폴더가 자기 하위 폴더를 가질 수 있다. 그 밖은 깊이 1 그대로.
--    트리거 ②(부모는 최상위)는 부모의 부모가 그 노트북의 묶음이고 묶음이 최상위일 때만 풀리고, ④(자식 있는 폴더는 남의 자식이 못 된다)는 새 부모가
--    묶음일 때만 풀린다 — 그래서 깊이 3 은 여전히 불가능하다. 어느 폴더가 묶음 안 하위 폴더를 받을 수 있는지(작업·자료만)는 저장소의
--    `folders::guard_brain_bundle` 이 정한다(트리거는 깊이 불변식만).
DROP INDEX idx_folders_one_wiki;
ALTER TABLE folders ADD COLUMN auto_role_v128 TEXT NULL
  CHECK (auto_role_v128 IS NULL OR auto_role_v128 IN ('source','material','record','wiki','work','guide','archive'));
UPDATE folders SET auto_role_v128 = auto_role;
ALTER TABLE folders DROP COLUMN auto_role;
ALTER TABLE folders RENAME COLUMN auto_role_v128 TO auto_role;
CREATE UNIQUE INDEX idx_folders_one_wiki ON folders(workspace_id) WHERE auto_role = 'wiki';

DROP TRIGGER trg_folders_nesting_ins;
DROP TRIGGER trg_folders_nesting_upd;

CREATE TRIGGER trg_folders_nesting_ins BEFORE INSERT ON folders
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'folder_nesting: a folder cannot be its own parent')
    WHERE NEW.parent_id = NEW.id;
  SELECT RAISE(ABORT, 'folder_nesting: parent folder not found')
    WHERE NOT EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id);
  SELECT RAISE(ABORT, 'folder_nesting: parent folder is already a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.parent_id IS NOT NULL
      AND NOT (p.parent_id IS (SELECT json_extract(s.value, '$') FROM workspace_settings s WHERE s.workspace_id = NEW.workspace_id AND s.key = 'brain_folder_id')
               AND EXISTS (SELECT 1 FROM folders b WHERE b.id = p.parent_id AND b.parent_id IS NULL)));
  SELECT RAISE(ABORT, 'folder_nesting: parent folder belongs to another notebook')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.workspace_id <> NEW.workspace_id);
  SELECT RAISE(ABORT, 'folder_nesting: a folder with subfolders cannot become a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = NEW.id)
      AND NEW.parent_id IS NOT (SELECT json_extract(s.value, '$') FROM workspace_settings s WHERE s.workspace_id = NEW.workspace_id AND s.key = 'brain_folder_id');
END;

CREATE TRIGGER trg_folders_nesting_upd BEFORE UPDATE OF parent_id, workspace_id ON folders
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'folder_nesting: a folder cannot be its own parent')
    WHERE NEW.parent_id = NEW.id;
  SELECT RAISE(ABORT, 'folder_nesting: parent folder not found')
    WHERE NOT EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id);
  SELECT RAISE(ABORT, 'folder_nesting: parent folder is already a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.parent_id IS NOT NULL
      AND NOT (p.parent_id IS (SELECT json_extract(s.value, '$') FROM workspace_settings s WHERE s.workspace_id = NEW.workspace_id AND s.key = 'brain_folder_id')
               AND EXISTS (SELECT 1 FROM folders b WHERE b.id = p.parent_id AND b.parent_id IS NULL)));
  SELECT RAISE(ABORT, 'folder_nesting: parent folder belongs to another notebook')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.workspace_id <> NEW.workspace_id);
  SELECT RAISE(ABORT, 'folder_nesting: a folder with subfolders cannot become a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = NEW.id)
      AND NEW.parent_id IS NOT (SELECT json_extract(s.value, '$') FROM workspace_settings s WHERE s.workspace_id = NEW.workspace_id AND s.key = 'brain_folder_id');
END;
