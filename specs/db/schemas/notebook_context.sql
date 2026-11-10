-- 노트북 맥락(PLAN-2026-11-02-brain-longevity L4, GRILL R1b) — 세컨드 브레인과 무관한 노트북별 사람 소유 층.
-- 입력 섹션 셋: me(나와 내 일) · standards(결과물 기준) · ongoing(진행 중). "확정된 결정"은 칸이 아니라 결정 노트 모아 보기(읽기 전용).
-- 쓰기는 사람만(편집면·챗 "맥락에 추가") — repo/notebook_context.rs 한 관문. 챗·펫은 항상, 세컨드 브레인은 켜져 있을 때 읽는다.
-- 노트북 소유 사용자 데이터 — 번들에 실린다(repo/transfer), 동기화용 updated_at.
CREATE TABLE notebook_context (
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  section       TEXT NOT NULL CHECK (section IN ('me', 'standards', 'ongoing')),
  body          TEXT NOT NULL DEFAULT '',
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (workspace_id, section)
);

-- 이관(멱등 — INSERT OR IGNORE): 노트북 키 chat_memory([{text}] 배열)를 그 노트북의 "나와 내 일"로 한 번, 한 줄씩 "- 문장".
-- 브레인 켜짐과 무관하게 전 노트북. 뒤 DELETE 로 키를 비운다(RETIRED_KEYS — settings_schema.rs).
INSERT OR IGNORE INTO notebook_context(workspace_id, section, body, updated_at)
SELECT s.workspace_id, 'me', group_concat('- ' || trim(json_extract(j.value, '$.text')), char(10)), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM workspace_settings s, json_each(CASE WHEN json_valid(s.value) AND json_type(s.value) = 'array' THEN s.value ELSE '[]' END) j
WHERE s.key = 'chat_memory' AND trim(COALESCE(json_extract(j.value, '$.text'), '')) <> ''
  AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = s.workspace_id)
GROUP BY s.workspace_id;

DELETE FROM workspace_settings WHERE key = 'chat_memory';
DELETE FROM settings WHERE key = 'chat_memory';
