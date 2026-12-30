-- 마이그레이션 V127 (docs/GRILL-2026-11-11-brain-settings-ai-profiles.md 7차 Z1~Z5 · PLAN-2026-11-11 "Z 계약"). **덧붙이기만** — 표 재구성 없음
-- (automations 재구성 = foreign_keys=ON 에서 state·runs·ledger CASCADE 삭제, V96·V118 함정).
--
-- ① 유형 표에 위키 가꾸기·위키 점검(이제 행을 가지는 보통 단계 — 예전엔 정돈 실행 안 고정 단계라 행이 없었다). 설명은 부팅 동기화(`registry::sync_kinds`)가 맞춘다.
-- ② automation_topic_hints — 분류 단계(`tidy`)가 남기고 위키 가꾸기 단계(`wiki`)가 소비하는 주제 힌트(노트마다 한 줄, 다시 분류되면 덮는다).
--    예전엔 한 실행 안 메모리(topic_hint 묶음)였다 — 단계가 갈라져 어느 카드의 위키 단계든 읽게 표로 둔다. 위키 단계가 다룬 노트는 **그 단계의 원장**에 든다
--    (원장은 단계 행 단위, Z4) — 그래서 힌트는 지우지 않는다(위키 단계가 둘이면 둘 다 본다). hint_label 은 automation_seeds 와 같은 부류(짧은 파생 문구) — 개선 로그·보고서 JSON 금지.
--    오염 노트(tainted=1)는 키가 비고(분류가 주제를 정하지 않는다, D1) 위키 단계가 격리 캐시(automation_isolation)의 라벨로 기존 주제에서 고른다.
--    source_id = 남긴 분류 단계(FK 아님 — 단계를 지워도 힌트는 남아 다른 위키 단계가 쓴다). 기기 로컬: 내보내기·번들에 싣지 않는다. 노트북 삭제는 CASCADE.
--    지운(영구 삭제) 노트의 줄은 읽을 때 거른다. ponytail: 정리 없음 — 노트 수만큼만 자란다(노트마다 한 줄).
-- ③ Rust 이관(migrate_v127, SQL 뒤): 정돈 그룹 = 분류(옛 정돈 행 그대로 — id·원장·실행 기록·상태·워터마크가 이어진다) + 위키 가꾸기 + 위키 점검(위키 폴더가 있던 노트북만,
--    분류 바로 뒤 — 옛 실행 순서 분류 → 위키 → 점검 → 실린 역할·완료 후 사슬), 보고서 그룹 = 보고서 단계. 그룹 트리거 ← 설정 `brain_tidy_*`·`brain_report_*`(한 번 옮기고 은퇴).
--    옛 정돈의 씨앗·섹션 역할·위키 섹션 표식(ai_origin)은 위키 가꾸기 단계로. def_hash 비움(코드 소유 칸 폐지) · 원장 def_hash 비움(정의 모름 — reprocess_on_change 가 과거를 다시 과금하지 않게).
--    통과 상태였던 그룹은 새 모양(모든 칸) 사본으로 다시 심고 통과 시각 유지. 노트북 설정 `brain_seeded` = 기본 세트를 깐 적 있음(다시 깔지 않는다, Z2). 한 번 돈 뒤엔 동결.
-- ④ 표 변경 없는 칸(문서): automation_groups.rules_json 에 `reprocess_on_change`(bool, 기본 false — V126 의 네 칸 옆, 관문 groups::Rules::parse) — 켜면 단계 실행이
--    시작할 때 그 단계 원장에서 "다른 정의 해시로 처리한(processed)" 줄을 풀어 다시 본다(runs::release_changed, 해시 '' 줄 제외). 켜졌을 때만 통과 사본에 실린다(기본 그룹 해시 그대로).
--    automation_ledger.def_hash = 이제 그 단계의 실행 정의 해시(passed::step_hash, 통과 사본의 단계 칸) — 옛 값(코드 소유 정의 해시)은 이 이관이 비웠다.
INSERT OR IGNORE INTO automation_kinds(id, surface, stage, description) VALUES
  ('wiki', 'brain', 'tend', ''),
  ('lint', 'brain', 'tend', '');

CREATE TABLE automation_topic_hints (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,       -- 노트북
  note_id      TEXT NOT NULL,                                                  -- 노트(FK 없음 — 영구 삭제된 줄은 읽을 때 거른다)
  hint_key     TEXT NOT NULL DEFAULT '',                                       -- 정규화 주제 키('' = 오염 노트, 위키 단계가 고른다)
  hint_label   TEXT NOT NULL DEFAULT '',                                       -- 주제 문구(짧은 파생)
  suspicious   INTEGER NOT NULL DEFAULT 0 CHECK (suspicious IN (0,1)),          -- 지시문 의심
  tainted      INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0,1)),             -- 오염 노트(격리 추출만)
  source_id    TEXT NOT NULL,                                                  -- 남긴 분류 단계
  run_id       TEXT NULL,                                                      -- 남긴 실행
  at           TEXT NOT NULL,                                                  -- 남긴 시각
  PRIMARY KEY (workspace_id, note_id)
);
CREATE INDEX idx_automation_topic_hints_at ON automation_topic_hints(workspace_id, at);
