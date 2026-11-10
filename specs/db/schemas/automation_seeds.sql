-- ⚠ 얼린 파일 — superseded by automation_v2.sql at V118. V100 이 include_str! 하므로 고치지 않는다.
-- 위키 "씨앗" — 같은 주제(topic_hint)가 아직 노트 하나뿐이라 주제 노트를 만들지 않은 것(GRILL-2026-10-28 Q8 "씨앗 2개 규칙").
-- 마이그레이션 V100. 같은 정규화 hint 가 하나 더 오면 씨앗과 합쳐 주제 노트를 만들고 이 행들을 지운다.
-- hint_label 은 본문에서 파생된 짧은 문구라 **개선 로그(automation_events)에는 넣지 않는다** — 이 표에만 둔다(목차의 "씨앗" 칸이 보여 준다).
-- suspicious: 분류가 지시문 의심으로 표시한 노트 — 나중에 합쳐질 때도 본문 없이 링크만 간다.
CREATE TABLE IF NOT EXISTS automation_seeds (
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  note_id       TEXT NOT NULL,
  hint_key      TEXT NOT NULL,
  hint_label    TEXT NOT NULL,
  suspicious    INTEGER NOT NULL DEFAULT 0 CHECK (suspicious IN (0,1)),
  at            TEXT NOT NULL,
  PRIMARY KEY (automation_id, note_id)
);
CREATE INDEX IF NOT EXISTS idx_automation_seeds_hint ON automation_seeds(automation_id, hint_key);
