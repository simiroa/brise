-- 하위 폴더(폴더 1단 중첩) — 마이그레이션 V102 (docs/PLAN-2026-10-29-subfolders.md §1).
--
-- folders.parent_id: 부모 폴더. NULL = 최상위. ON DELETE 절을 일부러 두지 않는다(NO ACTION) — 자식이 있는 폴더의 단건 DELETE 는 FK 위반으로
-- 실패한다(repo::folders::delete 가 먼저 VALIDATION 으로 거부한다). CASCADE 는 notes::purge 를 건너뛰어 첨부 파일이 고아가 되고, SET NULL 은
-- 사용자가 지웠다고 믿은 구조를 트리에 되살린다. 노트북 통째 삭제(workspaces CASCADE)는 한 문장 안에서 부모·자식이 함께 지워져 안전하다.
--
-- 불변식은 **트리거가 유일한 관문**이다 — 가져오기 5경로·migrate/*·dev_seed·collect 가 folders 에 직접 INSERT 하므로 저장소 함수에만 검사를
-- 두면 우회된다. 위반은 RAISE(ABORT, 'folder_nesting: …') — error::db 가 이 접두를 AppError::Validation 으로 바꾼다.
--   ① 자기 자신이 부모일 수 없다
--   ② 부모는 최상위여야 한다(깊이 1)
--   ③ 부모는 같은 노트북(workspace_id)이어야 한다
--   ④ 자식이 있는 폴더는 남의 자식이 될 수 없다
-- 부모 행이 없는 경우도 같은 접두로 거절한다(FK 와 같은 결론이지만 사용자에게 읽히는 메시지).
ALTER TABLE folders ADD COLUMN parent_id TEXT NULL REFERENCES folders(id);
CREATE INDEX idx_folders_parent ON folders(parent_id) WHERE parent_id IS NOT NULL;

CREATE TRIGGER trg_folders_nesting_ins BEFORE INSERT ON folders
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'folder_nesting: a folder cannot be its own parent')
    WHERE NEW.parent_id = NEW.id;
  SELECT RAISE(ABORT, 'folder_nesting: parent folder not found')
    WHERE NOT EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id);
  SELECT RAISE(ABORT, 'folder_nesting: parent folder is already a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.parent_id IS NOT NULL);
  SELECT RAISE(ABORT, 'folder_nesting: parent folder belongs to another notebook')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.workspace_id <> NEW.workspace_id);
  SELECT RAISE(ABORT, 'folder_nesting: a folder with subfolders cannot become a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = NEW.id);
END;

CREATE TRIGGER trg_folders_nesting_upd BEFORE UPDATE OF parent_id, workspace_id ON folders
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'folder_nesting: a folder cannot be its own parent')
    WHERE NEW.parent_id = NEW.id;
  SELECT RAISE(ABORT, 'folder_nesting: parent folder not found')
    WHERE NOT EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id);
  SELECT RAISE(ABORT, 'folder_nesting: parent folder is already a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.parent_id IS NOT NULL);
  SELECT RAISE(ABORT, 'folder_nesting: parent folder belongs to another notebook')
    WHERE EXISTS (SELECT 1 FROM folders p WHERE p.id = NEW.parent_id AND p.workspace_id <> NEW.workspace_id);
  SELECT RAISE(ABORT, 'folder_nesting: a folder with subfolders cannot become a subfolder')
    WHERE EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = NEW.id);
END;
