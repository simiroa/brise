-- ⚠ 얼린 파일 — superseded by automation_v2.sql at V118. V99 가 include_str! 하므로 고치지 않는다(현재 모양은 automation_v2.sql).
-- 세컨드 브레인(자동화) 저장 계층 — 마이그레이션 V99 (docs/PLAN-2026-10-28-second-brain-M1.md §2 W3, PLAN-2026-10-08 §4).
--
-- 기기 로컬: 이 표들은 내보내기·번들에 싣지 않는다(PC 간 DB 동기화도 없다). 노트북 삭제는 FK CASCADE 로 함께 지운다.
-- 본문·제목·경로는 어디에도 저장하지 않는다(CLAUDE.md 함정 11) — 되돌리기 저널의 before_json 만 예외다(90일 만료).
--
-- 같은 마이그레이션이 기존 표에 칸을 더한다(아래 ALTER 는 migrations.rs V99_SQL 이 이 파일 앞에 붙인다):
--   folders.auto_role   TEXT NULL CHECK IN ('source','material','record','wiki') — 역할 폴더. NULL = 사용자 폴더.
--                       위키는 노트북당 하나 — 부분 UNIQUE 인덱스 idx_folders_one_wiki (+ repo::folders::set_auto_role 의 검사).
--   notes.taint         TEXT NULL CHECK IN ('collected','derived') — 수집에서 온 글 / 그것에서 파생된 글(W8).
--   activity_log.actor  TEXT NULL — 'user'|'remote'|'ai'|'automation:<id>'. NULL = 옛 행(사람으로 본다).

-- 자동화 정의. M1 은 코드가 노트북마다 두 개(정돈 tidy · 보고서 report)를 만든다(repo::automation::brain::ensure_definitions).
-- def_hash = 정의 전체의 SHA-256 — 코드가 바뀌면 달라져 행을 갱신하고, 같으면 건드리지 않는다(멱등).
CREATE TABLE automations (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK (kind IN ('tidy','report')),
  name              TEXT NOT NULL,
  instruction       TEXT NOT NULL DEFAULT '',
  trigger_json      TEXT NOT NULL DEFAULT '{}',
  actions_json      TEXT NOT NULL DEFAULT '[]',
  destinations_json TEXT NOT NULL DEFAULT '[]',
  options_json      TEXT NOT NULL DEFAULT '{}',
  model             TEXT NULL,
  def_hash          TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  UNIQUE (workspace_id, kind)
);

-- 실행 상태(기기 로컬). enabled=0 이면 워커가 건드리지 않는다. 끄기는 이 칸만 내린다 — 폴더·노트는 그대로.
CREATE TABLE automation_state (
  automation_id      TEXT PRIMARY KEY REFERENCES automations(id) ON DELETE CASCADE,
  enabled            INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  status             TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','failing','paused')),
  paused_reason      TEXT NULL,
  fail_count         INTEGER NOT NULL DEFAULT 0,
  next_try_at        TEXT NULL,
  running_since      TEXT NULL,
  last_run_at        TEXT NULL,
  schedule_watermark TEXT NULL
);

CREATE TABLE automation_runs (
  id            TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  trigger       TEXT NOT NULL CHECK (trigger IN ('schedule','manual')),
  started_at    TEXT NOT NULL,
  finished_at   TEXT NULL,
  status        TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','partial','failed','undone')),
  notes_scanned INTEGER NOT NULL DEFAULT 0,
  applied_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  ai_calls      INTEGER NOT NULL DEFAULT 0,
  model_used    TEXT NULL,
  redactions    INTEGER NOT NULL DEFAULT 0,
  error_code    TEXT NULL,
  execution_id  TEXT NULL,
  plan_json     TEXT NULL,
  report_json   TEXT NULL,
  expires_at    TEXT NULL
);
CREATE INDEX idx_automation_runs_auto ON automation_runs(automation_id, started_at);

-- 원장: 이 정의가 이미 본 노트. 내용 해시가 바뀌어도 다시 처리하지 않는다 — 단 원천 폴더로 옮기거나 되돌리면 행을 지워 다시 정돈한다(L1 ⓕ). 3회 실패 = dismissed.
CREATE TABLE automation_ledger (
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  note_id       TEXT NOT NULL,
  def_hash      TEXT NOT NULL,
  content_hash  TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed','baseline','dismissed','expired')),
  run_id        TEXT NULL,
  at            TEXT NOT NULL,
  PRIMARY KEY (automation_id, note_id)
);

-- 되돌리기 저널 — 모든 plan_apply 쓰기의 사전 이미지(90일). run_id 는 FK 가 아니다: 실행 행이 만료돼도 저널은 따로 센다.
CREATE TABLE automation_journal (
  run_id     TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  note_id    TEXT NULL,
  section_id TEXT NULL,
  before_json TEXT NULL,
  after_hash TEXT NULL,
  at         TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);
CREATE INDEX idx_automation_journal_note ON automation_journal(note_id, at);

-- 섹션 id 로 역할을 식별한다(이름 변경에 안전). user_released=1 이면 사람이 꺼내 갔거나 잠금을 푼 것 — 다시 쓰지 않는다(W6).
CREATE TABLE automation_section_roles (
  section_id    TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK (role IN ('summary','log')),
  user_released INTEGER NOT NULL DEFAULT 0 CHECK (user_released IN (0,1))
);

-- 개선 로그 — 사용 신호. 노트 본문·제목·경로 저장 금지(id·종류·숫자만). 보관 180일 또는 5만 행.
CREATE TABLE automation_events (
  id            TEXT PRIMARY KEY,
  at            TEXT NOT NULL,
  automation_id TEXT NULL,
  run_id        TEXT NULL,
  kind          TEXT NOT NULL,
  action_kind   TEXT NULL,
  outcome       TEXT NULL,
  note_id       TEXT NULL,
  data_json     TEXT NULL
);
CREATE INDEX idx_automation_events_at ON automation_events(at);
