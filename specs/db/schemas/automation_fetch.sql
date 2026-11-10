-- 수집 → 들여오기 역할 `fetch_*` — 마이그레이션 V120 (docs/PLAN-2026-11-10-brain-roles.md W6, GRILL Q3·Q4). 표 모양은 automation_v2.sql 그대로(열 추가·변경 없음).
-- collect_sources(V40·V60·V92·V96)를 대체한다 — 한 개념 한 표(0-A1): 수집 소스 = automations 의 surface='collect' 행. 화면은 따로(설정 › 수집, GRILL Q4).
--
-- 하는 일:
--  1) 유형 표에 어댑터마다 하나씩 `fetch_<어댑터>` 를 미리 넣는다(V118·V119 와 같은 이유 — 부팅 동기화 전에도 kind FK 가 걸리게). SSOT 는 automation/registry.rs.
--  2) collect_sources 행 → automations 행 + automation_state 행. **id 를 그대로 쓴다** — notes.origin_source_id(브리핑 "새 항목"·지식 출처)와 seen 행이 다시 매기지 않고 이어진다.
--     · kind = 'fetch_' || 옛 kind. 모르는 kind(어댑터 없음)는 옮기지 않는다(유형 FK).
--     · trigger_kind = 'repeat'(들여오기 유형의 고유 트리거, 수집 스레드가 판정 — repo::collect::is_due):
--         trigger_json {"on_open":true}  = 옛 interval_minutes 0("창을 열 때", 부팅마다 한 번)
--         trigger_json {"every_min":N}   = 옛 interval_minutes(없으면 config.interval_minutes, 없으면 60), 하한 15분.
--       rrule 이 없으니 브레인 반복 스케줄러(automation::repeat_due)는 이 행을 보지 않는다 — 그쪽은 move·meta·answer 만 읽는다.
--     · config_json = {"source": <어댑터 설정 원본(collect::config 스키마, interval_minutes 는 트리거로 옮겨 뺌)>, "summary": bool, "dry_run": bool, "briefing": bool}
--         source   — 어댑터가 그대로 파싱하는 설정(deny_unknown_fields 라 옵션과 섞지 않는다)
--         summary  — 옛 post_process='summary'(가져오는 순간의 요약, 들여오기 유형의 할 일 옵션). 'suggest' 는 폐지(정돈이 맡는다) → false.
--         dry_run  — 미리보기 전용 소스(러너·지금 실행 거부, 드라이런만). briefing — 브리핑 "최근 수집 노트"에 보이기(옛 show_in_briefing).
--         ponytail: dry_run·briefing 은 수집 유형에만 있는 칸이라 열이 아니라 유형별 JSON(0-A2) — 둘을 거르는 조회는 수집 목록·브리핑 둘뿐(json_extract).
--     · result_json = {"where":"new_note","notify":"silent"} + 목적지 폴더가 있으면 "into":{"folders":[id]}(없으면 받은편지함).
--     · model = 옛 post_process_model(요약 모델 재정의). trial_left 0(시험 운행 없음 — 쓰는 건 들여온 노트뿐이고 되돌리기가 받친다).
--     · state: enabled = 옛 enabled, last_run_at = 옛 last_run_at. last_status·last_error 는 옮기지 않는다 — 이제 실행 기록(automation_runs)의 마지막 행이 말한다(Q14).
--  3) collect_seen 을 부모 = automations 로 다시 만든다(엔진 상태 — "이 역할이 이미 들여온 항목"). 열 이름 source_id → automation_id.
--     순서: 새 seen 만들기 → 옮기기 → 옛 seen DROP → collect_sources DROP → 이름 바꾸기(옛 부모를 지울 때 새 자식이 CASCADE 로 지워지지 않게, V96 주석).
--  4) 수집 후처리 제안(suggestions kind='collect_post_process')의 대기 행을 지운다 — 만드는 쪽('suggest')이 없어져 카드만 남는다.
--  5) automation_journal.surface 열 — 수집이 쓴 저널 줄 표시(아래).
INSERT OR IGNORE INTO automation_kinds(id, surface, stage, description) VALUES
  ('fetch_rss',             'collect', 'ingest', 'Fetch role: poll an RSS/Atom feed (YouTube channel feeds get subtitles) and write each new item as a note.'),
  ('fetch_web',             'collect', 'ingest', 'Fetch role: read one web page and write its text as a note.'),
  ('fetch_youtube',         'collect', 'ingest', 'Fetch role: fetch one YouTube video''s subtitles with yt-dlp and write them as a note.'),
  ('fetch_claude_prompts',  'collect', 'ingest', 'Fetch role: append the prompts typed in local Claude Code sessions to one note per project and day.'),
  ('fetch_codex_prompts',   'collect', 'ingest', 'Fetch role: append the prompts typed in local Codex CLI sessions to one note per project and day.'),
  ('fetch_browser_history', 'collect', 'ingest', 'Fetch role: append visited pages from a local Chromium browser history to one note per day (Windows).');

INSERT INTO automations(id, workspace_id, kind, builtin_key, name, trigger_kind, trigger_json, scope_json, result_json, config_json, trial_left, rank, model, def_hash, created_at, updated_at)
  SELECT cs.id, cs.workspace_id, 'fetch_' || cs.kind, NULL, cs.name, 'repeat',
         CASE WHEN cs.interval_minutes = 0 THEN json_object('on_open', json('true'))
              ELSE json_object('every_min', MAX(15, CAST(COALESCE(cs.interval_minutes,
                     CASE WHEN json_valid(cs.config) THEN json_extract(cs.config, '$.interval_minutes') END, 60) AS INTEGER))) END,
         '{}',
         CASE WHEN cs.target_folder_id IS NOT NULL THEN json_object('where', 'new_note', 'notify', 'silent', 'into', json_object('folders', json_array(cs.target_folder_id)))
              ELSE json_object('where', 'new_note', 'notify', 'silent') END,
         json_object('source', CASE WHEN json_valid(cs.config) AND json_type(cs.config) = 'object' THEN json(json_remove(cs.config, '$.interval_minutes')) ELSE json('{}') END,
                     'summary', json(CASE WHEN cs.post_process = 'summary' THEN 'true' ELSE 'false' END),
                     'dry_run', json(CASE WHEN cs.dry_run <> 0 THEN 'true' ELSE 'false' END),
                     'briefing', json(CASE WHEN cs.show_in_briefing <> 0 THEN 'true' ELSE 'false' END)),
         0, 0, NULLIF(TRIM(COALESCE(cs.post_process_model, '')), ''), '', cs.created_at, cs.updated_at
  FROM collect_sources cs
  WHERE cs.workspace_id IN (SELECT id FROM workspaces)
    AND ('fetch_' || cs.kind) IN (SELECT id FROM automation_kinds WHERE surface = 'collect');

INSERT INTO automation_state(automation_id, enabled, last_run_at)
  SELECT cs.id, CASE WHEN cs.enabled <> 0 THEN 1 ELSE 0 END, cs.last_run_at
  FROM collect_sources cs WHERE cs.id IN (SELECT id FROM automations);

CREATE TABLE collect_seen_v120 (
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,  -- 들여오기 역할(automations.kind = fetch_*)
  guid          TEXT NOT NULL,                                               -- 어댑터가 정한 항목(또는 하루치 노트의 줄) 열쇠
  PRIMARY KEY (automation_id, guid)
);
INSERT INTO collect_seen_v120(automation_id, guid)
  SELECT source_id, guid FROM collect_seen WHERE source_id IN (SELECT id FROM automations);
DROP TABLE collect_seen;
DROP TABLE collect_sources;
ALTER TABLE collect_seen_v120 RENAME TO collect_seen;

DELETE FROM suggestions WHERE kind = 'collect_post_process' AND status = 'pending';

-- 저널 줄의 소속 — 'collect' = 들여오기 역할이 쓴 줄(들인 노트·덧붙인 줄·요약 블록), NULL = 브레인 실행·수동/챗 AI 계획.
-- 실행 행(automation_runs)은 소스를 지우면 CASCADE 로 사라지지만 저널 줄은 90일 남는다 — 노트별 "AI가 바꿈" 목록이 수집 줄을 거를 때 실행 행에 기대지 않게 줄에 적는다.
ALTER TABLE automation_journal ADD COLUMN surface TEXT NULL CHECK (surface IS NULL OR surface = 'collect');
