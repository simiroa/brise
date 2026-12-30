-- 노트별 정돈 이력의 "왜" — 마이그레이션 V139 (docs/PLAN-2026-12-06-note-context.md §2.5 D1, 웨이브 1).
-- 세컨드 브레인 엔진이 노트를 조치했거나 건너뛴 **판정 이유**를 노트당 짧은 닫힌 집합 코드(repo/automation/note_trace.rs 의 `Reason`)로 남긴다.
-- 기기 로컬 진단 표다 — 번들·동기화·내보내기에 싣지 않는다(repo/transfer 는 표를 이름으로 골라 싣는 방식이라 자동 제외).
-- ids·코드·숫자만: 노트 제목·본문·경로 금지(data_json 도 숫자·id 만).
-- 보관: 90일, 노트당 최근 20줄(하루 한 번 automation::housekeeping 이 expire). 같은 노트의 직전 줄과 (automation_id, action, reason) 이 같으면
-- 새 줄을 넣지 않고 at 을 갱신하며 n 을 올린다(미루기·건너뜀은 실행마다 되풀이되므로).
-- automation_id 는 FK 가 아니다 — 자동화 정의가 지워져도 이력은 남는다. 노트가 지워지면 CASCADE.
CREATE TABLE note_trace (
  id            TEXT PRIMARY KEY,
  note_id       TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  at            TEXT NOT NULL,
  run_id        TEXT NULL,
  automation_id TEXT NULL,
  action        TEXT NOT NULL,
  reason        TEXT NOT NULL,
  n             INTEGER NOT NULL DEFAULT 1,
  data_json     TEXT NULL
);
CREATE INDEX idx_note_trace_note_at ON note_trace(note_id, at);
