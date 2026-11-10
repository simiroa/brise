-- 출처(provenance) — migration v117 (PLAN-2026-11-10-brain-roles 0-A4, W0). 자동화가 쓸 수 있는 메타(날짜·지역·상태·태그)마다
-- "이 값은 누가 넣었나"를 값 옆 열에 남긴다(AI 가 DB 를 읽을 때 추측하지 않게). 저널(90일 만료)과 무관하게 남는 사실이다.
-- 허용값: human(사람이 직접) · ai(사람이 검토·승인한 AI 계획) · automation(세컨드 브레인 워커) · collect(수집기) · import(가져오기·복원) ·
--         default(노트 생성 때 시스템이 채운 기본값 — 날짜 미지정 1900/오늘). 열 DEFAULT 'human' = 아직 출처를 안 찍는 쓰기 경로는 사람 값으로 보호한다.
-- 정돈은 default·automation 값만 덮어쓴다. 그 밖(human·ai·collect·import)을 바꾸려면 제안(suggestions kind='meta_overwrite')으로만 한다.
-- 기록 방식: 값 열을 건드리는 쓰기는 트리거가 먼저 'human' 으로 되돌리고(UPDATE 가 값을 바꿨는데 출처가 옛것이면 거짓이므로),
-- 사람이 아닌 쓰기 경로(repo/provenance.rs 의 stamp_*)가 쓴 직후 제자리에 자기 출처를 덮어 찍는다.
ALTER TABLE notes ADD COLUMN date_set_by   TEXT NOT NULL DEFAULT 'human' CHECK (date_set_by   IN ('human','ai','automation','collect','import','default'));
  -- 대표 날짜(note_dates position 0: 연·월·일·시각·종료일)를 마지막으로 쓴 쪽
ALTER TABLE notes ADD COLUMN region_set_by TEXT NOT NULL DEFAULT 'human' CHECK (region_set_by IN ('human','ai','automation','collect','import','default'));
  -- notes.region(+좌표)을 마지막으로 쓴 쪽
ALTER TABLE notes ADD COLUMN status_set_by TEXT NOT NULL DEFAULT 'human' CHECK (status_set_by IN ('human','ai','automation','collect','import','default'));
  -- notes.status 를 마지막으로 쓴 쪽
ALTER TABLE note_tags ADD COLUMN set_by    TEXT NOT NULL DEFAULT 'human' CHECK (set_by           IN ('human','ai','automation','collect','import','default'));
  -- 이 (노트, 태그) 연결을 처음 붙인 쪽 — 태그 목록을 통째로 다시 저장해도 이미 붙어 있던 연결의 출처는 유지된다
-- 백필: 기존 행은 'human'(보호) — 단, 아직 정돈 전인 원천(받은편지함) 폴더 노트의 날짜와 1900 자리표시는 'default'.
-- 원천 노트 날짜는 대부분 생성 기본값이라 'human' 으로 두면 첫 정돈이 노트마다 덮어쓰기 제안을 쏟아낸다(오너 Q14: 기존 데이터 보존은 비목표).
UPDATE notes SET date_set_by = 'default'
 WHERE year = 1900 OR folder_id IN (SELECT id FROM folders WHERE auto_role = 'source');
CREATE TRIGGER trg_note_dates_primary_ins AFTER INSERT ON note_dates WHEN NEW.position = 0
BEGIN UPDATE notes SET date_set_by = 'human' WHERE id = NEW.note_id; END;
CREATE TRIGGER trg_note_dates_primary_upd AFTER UPDATE ON note_dates
  WHEN NEW.position = 0 AND (OLD.position <> 0 OR OLD.year IS NOT NEW.year OR OLD.month IS NOT NEW.month OR OLD.day IS NOT NEW.day
       OR OLD.end_year IS NOT NEW.end_year OR OLD.end_month IS NOT NEW.end_month OR OLD.end_day IS NOT NEW.end_day
       OR OLD.start_time IS NOT NEW.start_time OR OLD.end_time IS NOT NEW.end_time)
BEGIN UPDATE notes SET date_set_by = 'human' WHERE id = NEW.note_id; END;
CREATE TRIGGER trg_notes_region_set_by AFTER UPDATE OF region ON notes WHEN OLD.region IS NOT NEW.region
BEGIN UPDATE notes SET region_set_by = 'human' WHERE id = NEW.id; END;
CREATE TRIGGER trg_notes_status_set_by AFTER UPDATE OF status ON notes WHEN OLD.status IS NOT NEW.status
BEGIN UPDATE notes SET status_set_by = 'human' WHERE id = NEW.id; END;
