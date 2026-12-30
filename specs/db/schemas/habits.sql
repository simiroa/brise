-- Habits (PLAN-2026-09-30-briefing.md §3, D1): 브리핑의 "오늘의 습관". 시간 없이 날짜별로 체크한다.
--
-- timeline_routines(매주 같은 시각의 배경 블록)·routine_completions(노트-연결 반복 체크)와는 별개 —
-- 건드리지 않는다. workspace_id 는 = 노트북.
--
-- weekday_mask: 비트 0=월 .. 비트 6=일(timeline_routines 와 같은 ISO 순서). 127 = 매일.
-- habit_checks.day: 로컬일 'YYYY-MM-DD' (UTC 집계 금지). 행이 있으면 done, 없으면 미완 — 체크 해제는 행 삭제.
-- archived_at: 보관(목록·집계에서 제외, 체크 이력은 보존). 삭제는 CASCADE 로 체크까지 지운다.

CREATE TABLE habits (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  icon         TEXT NULL,
  hue          INTEGER NULL,
  weekday_mask INTEGER NOT NULL DEFAULT 127 CHECK (weekday_mask BETWEEN 1 AND 127),
  position     INTEGER NOT NULL DEFAULT 0,
  archived_at  TEXT NULL,
  created_at   TEXT NOT NULL
);

CREATE INDEX idx_habits_workspace ON habits(workspace_id, position);

CREATE TABLE habit_checks (
  habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  day      TEXT NOT NULL,
  done_at  TEXT NOT NULL,
  PRIMARY KEY (habit_id, day)
);

-- 이후 ALTER (migrations.rs — CREATE TABLE 은 v89 그대로, notes.sql 과 같은 패턴):
--   v91: ALTER TABLE habits ADD COLUMN time_of_day TEXT NOT NULL DEFAULT 'any' CHECK (time_of_day IN ('any','morning','evening'));  -- 브리핑 시간대 그룹
--   v104: ALTER TABLE habits ADD COLUMN target_per_week INTEGER NULL CHECK (target_per_week BETWEEN 1 AND 7);  -- 주 N회(요일 마스크 안에서 센다)
--         ALTER TABLE habits ADD COLUMN ends_on TEXT NULL;  -- 기한 로컬일 'YYYY-MM-DD'(그날 포함), null = 무기한 (GRILL-2026-11-03 H4)
--   v105: ALTER TABLE habits ADD COLUMN target_per_month INTEGER NULL CHECK (target_per_month BETWEEN 1 AND 31);  -- 월 N회(F4), 주 N회와 배타
--   v106: ALTER TABLE habits ADD COLUMN remind_at TEXT NULL;  -- 알림 시각 'HH:MM'(로컬), null = 알림 없음(F8)
--   v111: ALTER TABLE habits ADD COLUMN kind TEXT NOT NULL DEFAULT 'habit' CHECK (kind IN ('habit','dday'));  -- 'dday' = 제목 + 목표일(ends_on), 체크 없음
--   v112: ALTER TABLE habits ADD COLUMN count_target INTEGER NULL CHECK (count_target BETWEEN 1 AND 99); count_dir TEXT NULL CHECK (count_dir IN ('min','max')); count_unit TEXT NULL;
--         ALTER TABLE habit_checks ADD COLUMN count INTEGER NOT NULL DEFAULT 1;  -- 횟수형(하루 N회 이상/이하): count>0 인 날만 행, 기존 체크 행 = 1
--   v113: ALTER TABLE habits ADD COLUMN count_period TEXT NULL CHECK (count_period IN ('week','month'));  -- 기간 상한(count_target 이 그 기간 합계의 상한, count_dir='max' 와 함께)
--         ALTER TABLE habits ADD COLUMN remind_days_before TEXT NULL;  -- D-day 알림 며칠 전 CSV "2,1,0"(null = 당일만)
--   v114: ALTER TABLE habits ADD COLUMN starts_on TEXT NULL;  -- 유효 시작일 'YYYY-MM-DD', NULL = 만든 날(기존 동작)
--   v115: ALTER TABLE habits ADD COLUMN updated_at TEXT NULL; ALTER TABLE habit_checks ADD COLUMN updated_at TEXT NULL;  -- 동기화 준비(G1). 삭제·체크 해제는 repo/habits.rs 가 deleted_rows 에 묘비를 남긴다(docs/SYNC.md §10)
--   v135: CREATE TABLE habit_skips(habit_id → habits CASCADE, day 'YYYY-MM-DD', created_at, updated_at, PK(habit_id, day));  -- "오늘 건너뛰기"(PLAN-2026-12-02 B3).
--         건너뛴 날은 쉬는 요일처럼 할 일이 아니다 — 분모·연속·due_today 에서 빠진다. 날마다 하는 습관만, 이 기기의 오늘만. 체크를 쓰면 지워진다. 삭제는 묘비 "{habit_id}:{day}".
