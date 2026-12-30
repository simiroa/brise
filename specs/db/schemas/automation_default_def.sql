-- 마이그레이션 V129 (2026-11-18 오너 "기본값을 기억해야지"). **덧붙이기만** — 표 재구성 없음(재구성 = 단계·state·runs·ledger CASCADE 삭제).
--
-- automation_groups.default_def — 카드의 기본 모양(통과 사본과 같은 모양, `passed::live_def`). [설정 초기화]가 이 모양으로 되돌린다(`card_save::reset`).
--   정하는 곳은 한 곳 `passed::store`(통과 사본을 쓰는 모든 길 — 검사 통과·켜기·방식 바꾸기·기본 세트): 비어 있을 때만, 그 전 통과 사본이 있으면 그것(가장 이른 모양),
--   없으면 이번 통과 모양으로 굳힌다. 그래서 방식·기본 세트가 만든 카드는 만들어진 모양, 직접 만든 카드는 처음 통과한 모양이 기본값이다.
--   NULL 인 옛 카드는 [설정 초기화]가 지금 통과 사본으로 대신한다. 실행 정의가 아니라 해시·동기화 판정과 무관하다.
ALTER TABLE automation_groups ADD COLUMN default_def TEXT NULL;
