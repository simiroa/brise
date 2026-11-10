-- 위키 주제 별명(PLAN-2026-11-02-brain-longevity L7) — 코드 소유 표. 병합된 주제의 옛 제목과 등록 별명이 여기 산다.
-- 주제 일치(wiki.rs `Topic::matches`)가 제목 키와 함께 별명 키도 본다. 주제 노트 소유 — 번들에 실린다(Bundle.knowledge.aliases).
CREATE TABLE automation_topic_aliases (
  topic_note_id  TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  alias          TEXT NOT NULL,
  alias_key      TEXT NOT NULL,          -- norm_title(alias)
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (topic_note_id, alias_key)
);
CREATE INDEX idx_topic_aliases_key ON automation_topic_aliases(alias_key);
