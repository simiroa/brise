-- 마이그레이션 V131 (PLAN-2026-11-19-slots W1). 표 재구성 — automation_section_roles 를 "슬롯 표"로 넓힌다.
--
-- 바뀜: role CHECK 제거(자유 키 — summary·log·index·rewrite·intro·act:<이름>), automation_id NULL 허용(NULL = 이름표뿐, AI 는 읽기만).
--       FK(→ automations CASCADE)·section_id PK·user_released 는 그대로. 이 표를 가리키는 FK 는 없어 DROP 이 CASCADE 를 부르지 않는다.
-- 정리: 섹션이 살아 있지도 휴지통에도 없는 행(고아)과 없는 자동화를 가리키는 행(FK 위반 — 안 거르면 INSERT 가 부팅을 막는다)은 버린다.
--       같은 노트에 (키, 주인)이 겹치는 행은 살아 있는 섹션 중 옛 런타임이 쓰던 쪽만 남긴다 — 안 풀린 것 먼저, 같으면 position 이 뒤인 것(옛 `load_topic` 은 마지막 행을 덮어써 골랐다), 같으면 id 가 큰 것
--       (B1 의 log 2개·요약 2개가 여기서 정리된다). 휴지통 섹션의 행은 복구하면 다시 붙으므로 그대로 둔다.
-- 템플릿 DB 는 데이터 행이 0 이라 이 마이그레이션은 빈 표만 만든다(db::migrations::test_template 불변식).
CREATE TABLE automation_section_roles_v131 (
  section_id    TEXT PRIMARY KEY,                                                            -- 섹션
  automation_id TEXT NULL REFERENCES automations(id) ON DELETE CASCADE,                      -- 쓰는 주인(NULL = 이름표뿐)
  role          TEXT NOT NULL,                                                               -- 슬롯 키 — 쓰기 방식은 automation::slot::mode 가 정한다
  user_released INTEGER NOT NULL DEFAULT 0 CHECK (user_released IN (0,1))                    -- 사람이 넘겨받음
);
INSERT INTO automation_section_roles_v131(section_id, automation_id, role, user_released)
SELECT r.section_id, r.automation_id, r.role, r.user_released
FROM automation_section_roles r
WHERE (r.automation_id IS NULL OR r.automation_id IN (SELECT id FROM automations))
  AND (EXISTS (SELECT 1 FROM section_trash t WHERE t.id = r.section_id)
   OR EXISTS (
        SELECT 1 FROM sections s WHERE s.id = r.section_id
          AND NOT EXISTS (
            SELECT 1 FROM automation_section_roles r2 JOIN sections s2 ON s2.id = r2.section_id
            WHERE s2.note_id = s.note_id AND r2.role = r.role AND COALESCE(r2.automation_id,'') = COALESCE(r.automation_id,'')
              AND r2.section_id <> r.section_id
              AND (r2.user_released < r.user_released
                   OR (r2.user_released = r.user_released AND (s2.position > s.position OR (s2.position = s.position AND s2.id > s.id)))))));
DROP TABLE automation_section_roles;
ALTER TABLE automation_section_roles_v131 RENAME TO automation_section_roles;
