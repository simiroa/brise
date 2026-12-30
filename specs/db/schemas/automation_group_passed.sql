-- 검사 통과 버전(액션 = 그룹) — 마이그레이션 V123 (docs/PLAN-2026-11-11-brain-settings-ai-profiles.md 5차 X1, GRILL S5·E4·M7).
--
-- **덧붙이기만**: 새 표 하나. automations·automation_groups 는 건드리지 않는다(재구성 = 단계·state·runs·ledger CASCADE 삭제, V96·V118 함정).
-- 그룹 하나에 한 줄 = 마지막으로 [정리·검사](automation_group_check)를 통과한 정의 사본. 예약 실행(엔진 주기·전체 실행)과 [지금 실행](brain_run_group)은
-- **이 사본으로만** 돈다 — 고친 뒤 검사 전이면 예약은 이전 통과 버전으로 계속, 사본이 없으면(새로 만든 그룹) 예약하지 않는다.
-- def_json = { v, trigger_kind, trigger, steps:[{id, kind, builtin_key, name, instruction, condition, trigger_kind, trigger, scope, result, config, model, input_source}] }
--   (`repo::automation::passed::live_def` — result.notify·config.profile_id 는 빼고 언제나 지금 값을 읽는다: 알림·AI 프로필만 바꿔서는 다시 검사할 필요가 없다.
--    내장 단계는 id·kind·builtin_key 만 — 코드 소유 칸이라 앱 갱신이 "검사 필요"를 만들지 않는다.)
--    V127 부터 내장 단계도 모든 칸. 기본값과 다른 규칙은 `rules`, 지침 노트는 **글까지** `guides: { 노트 id: { title, body } }`(V141, PLAN-2026-11-30 T3) —
--    지침을 고치면 "검사 필요"이고 예약은 검사한 글로 돈다. 사본에 글이 없거나 노트가 지금 없으면(휴지통·AI 제외) 실행이 `guide_missing` 으로 거절한다.
-- def_hash = def_json 의 sha256 — 화면의 "통과/검사 필요"(AutomationGroup.passed)는 지금 정의의 해시와 비교한다.
-- 이관(Rust `migrate_v123`, SQL 뒤): 지금 있는 그룹 전부에 지금 정의를 통과 버전으로 심는다(오늘 돌고 있는 것을 멈추지 않는다, E4).
-- 기기 로컬: 내보내기·번들에 싣지 않는다(automation_groups 와 같다). 그룹을 지우면 함께 지워진다(CASCADE — 이 표만 지워진다).
CREATE TABLE automation_group_passed (
  group_id   TEXT PRIMARY KEY REFERENCES automation_groups(id) ON DELETE CASCADE, -- 그룹
  def_json   TEXT NOT NULL,                                                      -- 통과한 정의 사본(위 모양)
  def_hash   TEXT NOT NULL,                                                      -- def_json 의 sha256
  passed_at  TEXT NOT NULL                                                       -- 통과 시각
);
