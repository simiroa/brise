-- 지식 봉투(PLAN-2026-11-02-knowledge-envelope K1) — 노트의 출처·생성·확인·수명·한 줄 설명. OKF v0.2 의 type·description·
-- status·stale_after·generated·verified·sources 를 DB 칸으로(노트 본문에 YAML 없음). 읽기·쓰기는 전부 repo/knowledge.rs 를 지난다.
-- 세 표 모두 노트 소유 사용자 데이터 — 번들에 실린다(repo/transfer), 동기화용 updated_at.

-- 노트와 1:1, 행이 없으면 기본값(generated_by 는 섹션 ai_origin 에서 계산). `lifecycle` 은 칸반 `notes.status` 와 다른 축(수명).
CREATE TABLE note_knowledge (
  note_id        TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  kind_override  TEXT NULL,              -- 사람이 종류를 직접 지정했을 때만(R8). 평소 종류는 읽을 때 계산
  description    TEXT NULL,              -- 한 줄 설명(장기 유지 L7)
  lifecycle      TEXT NULL CHECK (lifecycle IN ('draft', 'current', 'past')), -- NULL = current
  superseded_by  TEXT NULL REFERENCES notes(id) ON DELETE SET NULL,          -- 대체한 노트(최종본, R7)
  stale_after    TEXT NULL,              -- 만료 시점(ISO 8601 UTC, 장기 유지 L8)
  generated_by   TEXT NULL,              -- human:local · brise/<모델> · process:<이름> · agent:<클라이언트>
  generated_at   TEXT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_note_knowledge_superseded ON note_knowledge(superseded_by) WHERE superseded_by IS NOT NULL;

-- 확인 기록(OKF verified[]). 등급 = 없음 → 미확인 · process:/brise/ 만 → 기계 확인 · human: → 사람 검토됨.
-- content_hash = 확인 당시 확인 대상(위키 주제는 요약 섹션만, 그 밖은 전체 본문)의 해시 — 지금 해시와 다르면 "확인 뒤 바뀜".
-- 칸 이름은 계획서의 `by` 대신 verified_by(SQL 예약어 회피).
CREATE TABLE note_verifications (
  id            TEXT PRIMARY KEY,
  note_id       TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  verified_by   TEXT NOT NULL,
  at            TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_note_verifications_note ON note_verifications(note_id, at);

-- 출처(OKF sources[]). key = 노트 안에서 안정된 출처 열쇠(각주 라벨, K4) — note:// 출처는 대상 노트 id, URL 은 해시 앞 12자.
-- note:// 행은 내부 링크 첨부(attachments kind='internal')와 한 경로로 넣고 뺀다(knowledge::cite_note · attachments::remove).
CREATE TABLE note_citations (
  id             TEXT PRIMARY KEY,
  note_id        TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  key            TEXT NOT NULL,
  resource       TEXT NOT NULL,          -- note://<id> · http(s) URL · file:<attachment_id>
  title          TEXT NULL,
  author         TEXT NULL,
  last_modified  TEXT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (note_id, key)
);

-- 백필(멱등 — INSERT OR IGNORE). generated_by: 섹션에 ai_origin 이 있으면 brise/unknown, 없으면 human:local.
INSERT OR IGNORE INTO note_knowledge(note_id, generated_by, generated_at, updated_at)
SELECT n.id,
       CASE WHEN EXISTS (SELECT 1 FROM sections s WHERE s.note_id = n.id AND s.ai_origin IS NOT NULL) THEN 'brise/unknown' ELSE 'human:local' END,
       n.created_at, n.updated_at
FROM notes n;

-- 위키 주제(기록 역할 섹션이 있는 노트)의 내부 링크 = 기록 줄의 note:// 인용 → 출처(열쇠 = 대상 노트 id).
INSERT OR IGNORE INTO note_citations(id, note_id, key, resource, title, created_at, updated_at)
SELECT lower(hex(randomblob(16))), a.note_id, a.url, 'note://' || a.url, a.name, a.created_at, a.created_at
FROM attachments a
WHERE a.kind = 'internal' AND a.url IS NOT NULL
  AND EXISTS (SELECT 1 FROM sections s JOIN automation_section_roles r ON r.section_id = s.id WHERE s.note_id = a.note_id AND r.role = 'log');

-- 수집 노트의 원본 URL — 수집이 본문 끝에 붙이는 `[출처](<url>)` 줄(collect::ingest_item_whole)에서. 열쇠 = 'collected'(노트당 하나).
INSERT OR IGNORE INTO note_citations(id, note_id, key, resource, created_at, updated_at)
SELECT lower(hex(randomblob(16))), x.note_id, 'collected', x.url, x.created_at, x.created_at
FROM (
  SELECT s.note_id, n.created_at,
         substr(s.body_md, instr(s.body_md, '[출처](') + 5, instr(substr(s.body_md, instr(s.body_md, '[출처](') + 5), ')') - 1) AS url
  FROM sections s JOIN notes n ON n.id = s.note_id
  WHERE n.collected_at IS NOT NULL AND instr(s.body_md, '[출처](') > 0
  GROUP BY s.note_id
) x
WHERE x.url LIKE 'http%';
