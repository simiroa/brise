-- 자동화(세컨드 브레인 "역할") 표 일가 v2 — 마이그레이션 V118 (docs/PLAN-2026-11-10-brain-roles.md §1·W1). automation.sql(V99) 을 대체한다.
--
-- 원칙(PLAN 0-A): 한 개념 = 한 표 · 조회·판정 값은 열, 유형별 세부만 JSON · 허용값은 DB 가 말한다(유형 표 FK·CHECK).
-- 데이터 보존 안 함(GRILL Q14, 단 되돌리기 저널은 예외 — 아래 저널 주석): 옛 일가를 자식부터 DROP 하고 다시 만든다 — 부모만 갈면 foreign_keys=ON 에서 CASCADE 가 자식을
-- 지우는 함정(V96 주석)을 아예 피한다. 기본 역할(정돈·보고서)은 부팅 때 코드가 다시 심는다(repo::automation::def::ensure_definitions).
-- 기기 로컬: 이 표들은 내보내기·번들에 싣지 않는다. 노트북 삭제는 FK CASCADE 로 함께 지운다. 본문·제목·경로는 저장하지 않는다
-- (CLAUDE.md 함정 11) — 되돌리기 저널의 before_json 만 예외다(90일 만료).
-- 표 밖 V99 칸(folders.auto_role · notes.taint · activity_log.actor)은 그대로다 — 의미는 automation.sql 머리 주석.
-- V122 가 덧붙인다(이 파일은 V118 이 그대로 돌리므로 DDL 을 여기 넣지 않는다): automation_groups 표 + automations.group_id · step_no · input_source —
-- 그룹 = 트리거·켜짐·순서의 실체, 이 표의 한 행 = 그룹 안 단계 하나. SSOT 는 automation_groups.sql.

DROP TABLE IF EXISTS automation_seeds;
DROP TABLE IF EXISTS automation_section_roles;
DROP TABLE IF EXISTS automation_ledger;
DROP TABLE IF EXISTS automation_runs;
DROP TABLE IF EXISTS automation_state;
DROP TABLE IF EXISTS automation_events;
DROP TABLE IF EXISTS automations;
DROP TABLE IF EXISTS automation_kinds;

-- 유형 표 = 코드 레지스트리(src-tauri/src/automation/registry.rs)의 거울. 부팅 때 동기화(멱등) — AI 는 이 표만 읽고 무엇이 가능한지 안다.
-- 마이그레이션이 지금 유형 둘을 미리 넣는다: 마이그레이션만 돈 DB(테스트·부팅 동기화 전)에서도 automations.kind FK 가 걸리게.
CREATE TABLE automation_kinds (
  id          TEXT PRIMARY KEY,                                                    -- 유형 id(레지스트리 키): 'tidy'·'report'·…
  surface     TEXT NOT NULL CHECK (surface IN ('collect','brain')),                -- 어느 화면·스위치 소속(브레인 일시정지는 'brain' 만 멈춘다)
  stage       TEXT NOT NULL CHECK (stage IN ('ingest','tidy','tend','notify')),    -- 칸: 들여오기·정돈·가꾸기·알려주기(GRILL Q3)
  description TEXT NOT NULL DEFAULT ''                                             -- 한 줄 설명(사람·AI 용, 레지스트리 SSOT)
);
INSERT INTO automation_kinds(id, surface, stage, description) VALUES
  ('tidy',   'brain', 'tidy',   'Classify source-folder notes, move them to role folders and fill tags/dates/region; tends wiki topics in the same run.'),
  ('report', 'brain', 'notify', 'Write a report note of what the brain did since the last report (code only, no model call).');

-- 역할 하나 = 한 행. surface 는 열로 두지 않는다 — kind 로 automation_kinds 에서 정해진다(두 곳에 적으면 어긋날 수 있다).
CREATE TABLE automations (
  id                   TEXT PRIMARY KEY,                                                       -- 자동화 id
  workspace_id         TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,              -- 소속 노트북
  kind                 TEXT NOT NULL REFERENCES automation_kinds(id),                          -- 유형(허용값 = automation_kinds)
  builtin_key          TEXT NULL,                                                              -- 코드가 심은 기본 역할의 열쇠('tidy'·'report'), 사용자 역할은 NULL
  name                 TEXT NOT NULL,                                                          -- 화면 이름
  instruction          TEXT NOT NULL DEFAULT '',                                               -- 지침 글(할 일) — 사용자 소유
  condition            TEXT NOT NULL DEFAULT '',                                               -- 조건 글(범위 안에서 내 것인가) — 사용자 소유
  trigger_kind         TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_kind IN ('arrive','repeat','after','manual')), -- 언제(repeat 의 실행 기록 trigger 는 'schedule')
  trigger_json         TEXT NOT NULL DEFAULT '{}',                                             -- 트리거 세부: arrive {settle_min} · repeat {setting}|{rrule,time} · after {after_id}
  scope_json           TEXT NOT NULL DEFAULT '{}',                                             -- 무엇을(SQL 로 거르는 범위): {roles:[], folders:[], tags:[], status:[], period, source}
  result_json          TEXT NOT NULL DEFAULT '{}',                                             -- 결과: {where, notify, move_to:{roles:[],folders:[]}}
  config_json          TEXT NOT NULL DEFAULT '{}',                                             -- 유형별 세부 설정(스키마는 레지스트리, 저장 때 검증)
  grade_overrides_json TEXT NOT NULL DEFAULT '{}',                                             -- 동작별 "더 조심" {policy 키: grade} — 조이기만(policy::grade 천장)
  trial_left           INTEGER NOT NULL DEFAULT 0 CHECK (trial_left >= 0),                     -- 시험 운행 남은 횟수(사용자 역할 3, 기본 역할 0)
  rank                 INTEGER NOT NULL DEFAULT 0,                                             -- 같은 범위 안 순위(작을수록 먼저, GRILL Q7)
  model                TEXT NULL,                                                              -- 모델 재정의(NULL = 앱 설정)
  def_hash             TEXT NOT NULL DEFAULT '',                                               -- 기본 역할의 코드 소유 필드 해시(사용자 역할은 '')
  created_at           TEXT NOT NULL,                                                          -- 만든 시각
  updated_at           TEXT NOT NULL                                                           -- 마지막 정의 변경 시각
);
CREATE UNIQUE INDEX idx_automations_builtin ON automations(workspace_id, builtin_key) WHERE builtin_key IS NOT NULL;
CREATE INDEX idx_automations_ws ON automations(workspace_id, rank);

-- 실행 상태(기기 로컬) — 행별 켜짐 = 역할 표의 줄 토글(정돈·보고서·사용자 역할 공통). 노트북 세컨드 브레인 스위치는 이 칸이 아니라 노트북 설정 `brain_on`
-- (GRILL-2026-11-11 Q11) — 끄면 줄 켜짐은 그대로 두고 러너가 그 노트북을 건너뛴다. 처음 켤 때만 기본 세트 줄을 켠다.
CREATE TABLE automation_state (
  automation_id      TEXT PRIMARY KEY REFERENCES automations(id) ON DELETE CASCADE,         -- 자동화
  enabled            INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),                   -- 이 역할이 도는가
  status             TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','failing','paused')),-- 건강 상태(R8)
  paused_reason      TEXT NULL,                                                             -- paused 이유 코드
  fail_count         INTEGER NOT NULL DEFAULT 0,                                            -- 연속 실패 수
  next_try_at        TEXT NULL,                                                             -- 재시도 대기 끝(R8)
  running_since      TEXT NULL,                                                             -- 실행 중 자리(R13, 10분 뒤 풀림)
  last_run_at        TEXT NULL,                                                             -- 마지막 실행 끝
  schedule_watermark TEXT NULL                                                              -- 마지막으로 처리한 예약 슬롯(로컬)
);

CREATE TABLE automation_runs (
  id            TEXT PRIMARY KEY,                                                            -- 실행 id(= plan_apply execution_id)
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,                 -- 자동화
  trigger       TEXT NOT NULL CHECK (trigger IN ('schedule','manual','arrive','after')),     -- 무엇이 돌렸나(repeat → 'schedule')
  started_at    TEXT NOT NULL,                                                               -- 시작
  finished_at   TEXT NULL,                                                                   -- 끝
  status        TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','partial','failed','undone')), -- 결과
  notes_scanned INTEGER NOT NULL DEFAULT 0,                                                  -- 본 노트 수
  applied_count INTEGER NOT NULL DEFAULT 0,                                                  -- 적용한 이동·메타 수
  skipped_count INTEGER NOT NULL DEFAULT 0,                                                  -- 건너뛴 수
  ai_calls      INTEGER NOT NULL DEFAULT 0,                                                  -- 모델 호출 수
  model_used    TEXT NULL,                                                                   -- 쓴 모델
  redactions    INTEGER NOT NULL DEFAULT 0,                                                  -- 가림 수
  error_code    TEXT NULL,                                                                   -- 실패 코드
  execution_id  TEXT NULL,                                                                   -- (예약) 외부 실행 id
  plan_json     TEXT NULL,                                                                   -- dry_run 계획(1년 뒤 비움)
  report_json   TEXT NULL,                                                                   -- 실행 보고(1년 뒤 비움)
  expires_at    TEXT NULL                                                                    -- (예약) 만료
);
CREATE INDEX idx_automation_runs_auto ON automation_runs(automation_id, started_at);

-- 원장: 이 역할이 이미 본 노트. 원천 폴더로 옮기거나 되돌리면 행을 지워 다시 정돈한다(L1 ⓕ). 3회 실패 = dismissed.
CREATE TABLE automation_ledger (
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,                  -- 자동화
  note_id       TEXT NOT NULL,                                                               -- 노트
  def_hash      TEXT NOT NULL,                                                               -- 처리 때의 정의 해시
  content_hash  TEXT NOT NULL DEFAULT '',                                                    -- 처리 때의 본문 해시
  status        TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed','baseline','dismissed','expired')), -- 처리 결과
  run_id        TEXT NULL,                                                                   -- 처리한 실행
  at            TEXT NOT NULL,                                                               -- 기록 시각
  PRIMARY KEY (automation_id, note_id)
);

-- 되돌리기 저널 — 모든 plan_apply 쓰기의 사전 이미지(90일). run_id 는 FK 가 아니다: 실행 행이 만료돼도 저널은 따로 센다. 열은 V99 와 같다.
-- **지우지 않는다**(리뷰 수정): 사람의 챗 계획 되돌리기(`chat_plan_undo`)·수동 AI 계획도 이 저널을 쓴다 — 자동화 표 일가를 갈아도 저널 행은 남긴다(IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS automation_journal (
  run_id      TEXT NOT NULL,                                                                 -- 실행(또는 수동 계획 execution_id)
  seq         INTEGER NOT NULL,                                                              -- 실행 안 순서
  kind        TEXT NOT NULL,                                                                 -- 동작 종류(move_note·set_meta·…)
  note_id     TEXT NULL,                                                                     -- 대상 노트
  section_id  TEXT NULL,                                                                     -- 대상 섹션
  before_json TEXT NULL,                                                                     -- 사전 이미지
  after_hash  TEXT NULL,                                                                     -- 쓴 직후 해시(충돌 판정)
  at          TEXT NOT NULL,                                                                 -- 쓴 시각
  PRIMARY KEY (run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_automation_journal_note ON automation_journal(note_id, at);

-- 섹션 id 로 위키 섹션 역할을 식별한다(이름 변경에 안전). user_released=1 이면 사람이 꺼내 갔다 — 다시 쓰지 않는다.
CREATE TABLE automation_section_roles (
  section_id    TEXT PRIMARY KEY,                                                            -- 섹션
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,                  -- 그 섹션을 가꾸는 자동화
  role          TEXT NOT NULL CHECK (role IN ('summary','log')),                             -- 요약(다시 씀) / 기록(덧붙이기만)
  user_released INTEGER NOT NULL DEFAULT 0 CHECK (user_released IN (0,1))                    -- 사람이 꺼내 감
);

-- 개선 로그 — 사용 신호. 본문·제목·경로 저장 금지(id·종류·숫자만). 보관 180일 또는 5만 행. automation_id 는 FK 가 아니다(행 만료와 무관).
CREATE TABLE automation_events (
  id            TEXT PRIMARY KEY,                                                            -- 이벤트 id
  at            TEXT NOT NULL,                                                               -- 시각
  automation_id TEXT NULL,                                                                   -- 자동화
  run_id        TEXT NULL,                                                                   -- 실행
  kind          TEXT NOT NULL,                                                               -- 이벤트 종류
  action_kind   TEXT NULL,                                                                   -- 관련 동작
  outcome       TEXT NULL,                                                                   -- 결과
  note_id       TEXT NULL,                                                                   -- 노트
  data_json     TEXT NULL                                                                    -- 숫자·id 만
);
CREATE INDEX idx_automation_events_at ON automation_events(at);

-- 위키 씨앗(V100 과 같은 열) — 같은 주제가 하나 더 올 때까지 기다리는 노트. hint_label 은 이 표에만(개선 로그 금지).
CREATE TABLE automation_seeds (
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,                  -- 자동화
  note_id       TEXT NOT NULL,                                                               -- 씨앗 노트
  hint_key      TEXT NOT NULL,                                                               -- 정규화 주제 키
  hint_label    TEXT NOT NULL,                                                               -- 주제 문구(짧은 파생)
  suspicious    INTEGER NOT NULL DEFAULT 0 CHECK (suspicious IN (0,1)),                      -- 지시문 의심
  at            TEXT NOT NULL,                                                               -- 기록 시각
  PRIMARY KEY (automation_id, note_id)
);
CREATE INDEX idx_automation_seeds_hint ON automation_seeds(automation_id, hint_key);
