-- 자동화 그룹(액션) — 마이그레이션 V122 (docs/PLAN-2026-11-11-brain-settings-ai-profiles.md 4차 V2, GRILL E2·E4·Q7, Q13′ "계산" 대체).
--
-- **덧붙이기만**: automations 를 재구성하지 않는다 — foreign_keys=ON 에서 재구성 = state·runs·ledger 가 CASCADE 로 지워진다(V96·V118 함정).
-- 새 표 하나 + automations 에 칸 셋. `automations` 한 행 = 단계 하나(run.rs·roles.rs 가 실행하는 단위 그대로).
-- 그룹 = 언제(트리거)·켜짐·순서를 가진 실체, 단계 = 그룹 안 step_no 순서. 예약은 그룹이 정한다(automation/mod.rs).
-- 단계 행의 trigger_kind/trigger_json 은 **그대로 둔다**: 그룹 안 단계는 "그룹 안에서 돈다"(= 'manual' 의미)지만, V1 화면 전까지 프런트(roleGroups)·
-- 저장 관문(lint_workspace_graph)·지우기 가드(roles::delete)·기본 역할 def_hash 가 이 칸을 읽는다. 단계의 "완료 후"(after_id) 성공 판정도 V4 전까지 이 칸이다.
-- 이관(Rust, `repo::automation::groups::sync`, SQL 뒤에 돈다) = 화면이 계산하던 그룹 그대로(roleGroups.ts 규칙, 같은 픽스처의 Rust 시험):
--   정돈 그룹 = 정돈 행 + 실려 가는 역할 + 그 뒤 "완료 후" 사슬 · 사용자 최상위 역할 = 자기 그룹 + "완료 후" 사슬(부모 먼저, 깊이 무관) · 보고서 = 자기 그룹 ·
--   앞 역할이 없거나 고리 = 최상위 그룹 · **꺼진 자식** = 그 아래 사슬째 "직접 실행" 단독 그룹(꺼진 채, Q7).
-- 그룹 이름·트리거·켜짐은 머리 단계(step_no 0)에서 온다. ponytail: V2 동안 그룹은 평평한 칸(after_id·rides·켜짐·rank)에서 다시 맞춰진다(`sync` — 목록·전체 실행·
-- 엔진 주기마다, 바뀐 것만 쓴다). V1 화면이 그룹을 직접 쓰게 되면 sync 의 다시 맞추기를 걷어내고 이 표가 유일한 원천이 된다.
-- 기기 로컬: 내보내기·번들에 싣지 않는다(automations 와 같다). 노트북 삭제는 FK CASCADE. 수집 소속 행(fetch_*)은 그룹 밖(group_id NULL) — 자기 스레드가 예약한다.
-- 그룹을 지우면 그 단계 행도 지워진다(CASCADE → state·runs·ledger 까지) — 그래서 sync 는 행을 UPDATE 로만 옮기고 **빈 그룹만** 지운다.
CREATE TABLE automation_groups (
  id             TEXT PRIMARY KEY,                                                                -- 그룹 id
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,                      -- 소속 노트북
  name           TEXT NOT NULL,                                                                   -- 화면 이름(이관 = 머리 단계 이름)
  trigger_kind   TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_kind IN ('arrive','repeat','after','manual')), -- 언제(automations 와 같은 허용값)
  trigger_json   TEXT NOT NULL DEFAULT '{}',                                                      -- 트리거 세부(automations.trigger_json 과 같은 모양)
  rank           INTEGER NOT NULL DEFAULT 0,                                                      -- 그룹 순서(작을수록 먼저): 정돈 → 사용자 → 보고서
  enabled        INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),                             -- 그룹이 도는가(예약 판정이 읽는다)
  preset_id      TEXT NULL,                                                                       -- 출처 프리셋 id(P2, 복사본의 출처 한 칸 — V7)
  preset_version INTEGER NULL,                                                                    -- 출처 프리셋 버전(P2′ 배지 — V7)
  created_at     TEXT NOT NULL,                                                                   -- 만든 시각
  updated_at     TEXT NOT NULL                                                                    -- 마지막 변경 시각
);
CREATE INDEX idx_automation_groups_ws ON automation_groups(workspace_id, rank);

-- REFERENCES 가 붙은 ADD COLUMN 은 기본값이 NULL 이어야 한다(SQLite 규칙) — group_id 는 NULL 허용이라 그대로 된다.
ALTER TABLE automations ADD COLUMN group_id TEXT NULL REFERENCES automation_groups(id) ON DELETE CASCADE;    -- 소속 그룹(NULL = 그룹 밖: 수집 행)
ALTER TABLE automations ADD COLUMN step_no INTEGER NOT NULL DEFAULT 0;                                        -- 그룹 안 순서(0 = 머리)
ALTER TABLE automations ADD COLUMN input_source TEXT NOT NULL DEFAULT 'folder' CHECK (input_source IN ('prev','folder')); -- 입력: 앞 단계 결과 / 자기 폴더(V4 가 읽는다, 이관은 전부 'folder' = 지금 동작)
CREATE INDEX idx_automations_group ON automations(group_id, step_no);
