-- 마이그레이션 V126 (PLAN-2026-11-11 6차 Y 계약 · GRILL H4·H5·E1). **덧붙이기만** — 표 재구성 없음(재구성 = 단계·state·runs·ledger CASCADE 삭제).
--
-- ① 그룹 에이전트 규칙: automation_groups.rules_json — {skip_recent_human_days 0..365(기본 7, 0=끔), max_per_run 1..500(기본 50),
--    skip_after_failures 0..10(기본 3, 0=끔), agent_note ≤1000자}. 빠진 칸 = 기본값('{}' = 전부 기본). 관문 = repo::automation::groups::Rules::parse.
--    실행 정의라 통과 버전(automation_group_passed.def_json)에 든다 — 기본값과 다를 때만 "rules" 칸으로(그래서 이 이관은 사본 해시를 바꾸지 않는다).
-- ② 열람 기록(E1): notes.last_opened_at — 편집기에서 3초 넘게 띄운 마지막 시각(note_mark_opened). updated_at 은 건드리지 않는다.
--    동기화 규칙 = 최댓값 합치기(note_mark_opened 가 MAX 로 쓴다 — 원격 호출도 같은 길). 내보내기·번들에는 싣지 않는다(bundle::note_cols 에 없음, 사생활).
--    조건 field 'opened' 가 읽는다(없으면 고친 날로 대신 — 검사 info opened_fallback).
-- ③ Rust 이관(migrate_v126, SQL 뒤): 단계 scope_json 의 5차 `cond`(8종) → 일반형 `conds` (automation::cond::migrate_scope) — 행과 통과 사본에 같은 변환,
--    사본은 해시를 다시 내고 통과 시각은 그대로(통과였던 그룹은 통과로, 검사 필요였던 그룹은 그대로). 한 번 돈 뒤엔 동결.
ALTER TABLE automation_groups ADD COLUMN rules_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE notes ADD COLUMN last_opened_at TEXT NULL;
