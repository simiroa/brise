-- 노트 변화 트리거의 "본 모습" — 마이그레이션 V124 (docs/PLAN-2026-11-11-brain-settings-ai-profiles.md 5차 X2 트리거 계약).
--
-- **덧붙이기만**: 새 표 하나. automations·automation_groups 는 건드리지 않는다(재구성 = 단계·state·runs·ledger CASCADE 삭제).
-- 도착 트리거 `{event: edit|tag|status|moved}` 그룹이 지켜보는 폴더의 노트마다 마지막으로 본 지문(fp) 한 줄. 사람의 쓰기 길(태그·상태·폴더 이동)은
-- 활동 기록을 남기지 않아 원천이 없다 — 주기마다 지문을 다시 내어 이 표와 비교한다(`automation::roles::event_scan`).
--   edit   = 제목 + 섹션 updated_at 최댓값 · tag = 태그 이름(소문자, 정렬) JSON 배열 · status = 상태 키 · moved = 폴더 id.
-- note_id = '' 인 줄은 그룹의 지킴 표지(fp = 지켜보는 event, at = 마지막으로 훑은 시각) — 표지가 없거나 event 가 바뀌면 처음 훑기(지금 모습을 심기만, 소급 없음).
-- 자동화(브레인)의 쓰기는 되돌리기 저널(automation_journal)로 가려 흡수한다(이벤트 아님). 원장(automation_ledger)과 따로 두는 이유: 원장은 역할(행)마다이고
-- [지금 실행]의 범위 폴더 후보에서 원장 줄을 빼므로 지문을 거기 두면 수동 실행이 그 노트를 못 본다.
-- 기기 로컬: 내보내기·번들에 싣지 않는다. 가져오기(대체)로 사라지면 다음 주기가 처음 훑기로 다시 심는다(소급 없음). 그룹을 지우면 함께 지워진다.
CREATE TABLE automation_event_seen (
  group_id  TEXT NOT NULL REFERENCES automation_groups(id) ON DELETE CASCADE, -- 지켜보는 그룹(머리 단계의 트리거)
  note_id   TEXT NOT NULL,                                                   -- 노트('' = 그룹 표지). FK 없음 — 영구 삭제된 노트 줄은 다음 훑기가 지운다
  fp        TEXT NOT NULL,                                                   -- 마지막으로 본 지문(표지 줄은 event)
  at        TEXT NOT NULL,                                                   -- 그 지문을 본 시각
  PRIMARY KEY (group_id, note_id)
);
