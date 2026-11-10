-- 질문 답변(알려주기) 역할 `answer` — 마이그레이션 V119 (docs/PLAN-2026-11-10-brain-roles.md W5, GRILL Q5). 표 모양은 automation_v2.sql 그대로(열 추가·변경 없음).
--
-- 하는 일 둘:
--  1) 유형 표에 'answer' 를 미리 넣는다 — 마이그레이션만 돈 DB(테스트·부팅 동기화 전)에서도 automations.kind FK 가 걸리게(V118 이 tidy·report 를 넣은 것과 같은 이유).
--     코드 레지스트리(automation/registry.rs)가 SSOT 이고 부팅 때 `sync_kinds` 가 같은 글로 맞춘다.
--  2) (Rust, `migrate_v119`) AI 프리셋의 예약 필드 `ai_action_presets[].schedule` 을 역할로 옮기고 프리셋에서 지운다 — 같은 개념이 두 곳에 남지 않게(0-A1).
--     · 소속 노트북: 프리셋 `schedule.workspace_id` 가 있고 실재하면 그 노트북. 없으면(예전엔 "지금 활성 노트북"에서 돌았다) 설정 `active_workspace_id` 가 가리키는 노트북,
--       그것도 없으면 만든 순서 첫 노트북. 노트북이 하나도 없으면 옮길 곳이 없어 건너뛴다(예약만 사라진다 — 프리셋은 남는다).
--     · 역할 = kind 'answer', trigger repeat {rrule,time,start}, config {preset_id, allow_web}, result {where:new_note, notify:chat}. 지침 글은 복사하지 않는다(프리셋 id 참조).
--     · 켜짐 = 예약의 enabled. 마지막 실행 시각(last_run_at)은 로컬 슬롯 워터마크로 옮겨 앱이 꺼져 있던 동안 놓친 슬롯이 한 번 따라잡히게 한다(없으면 소급 없음).
--     · 지난 결과(last_status·last_note_id)는 옮기지 않는다 — 실행 기록(automation_runs)이 새로 쌓인다(데이터 보존은 비목표, GRILL Q14).
INSERT OR IGNORE INTO automation_kinds(id, surface, stage, description) VALUES
  ('answer', 'brain', 'notify', 'Answer role: on a schedule (or on demand) run one AI preset as a chat turn and leave the answer as a record note plus a chat card. References the preset by id (config.preset_id); never copies its prompt.');
