-- 격리 추출 캐시(M1 W8, PLAN-2026-10-08 W8 "content_hash 캐시") — 마이그레이션 V101.
-- 오염 노트 하나당 격리 모델 호출은 1회: 같은 노트·같은 내용·같은 어휘/목적지(content_hash)면 이전 출력을 다시 쓴다(실패한 실행의 재시도,
-- dry_run 뒤 진짜 실행). 출력은 고정 스키마 JSON(요약·라벨·목적지·의심 여부·검증된 인용) — 30일 뒤 지운다. 개선 로그가 아니라 이 표에만 둔다.
CREATE TABLE IF NOT EXISTS automation_isolation (
  note_id      TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL,
  output_json  TEXT NOT NULL,
  at           TEXT NOT NULL
);
