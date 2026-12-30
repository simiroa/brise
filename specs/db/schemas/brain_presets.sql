-- 마이그레이션 V130 (PLAN-2026-11-18-method-presets W3). **덧붙이기만** — 새 표 하나.
--
-- 내 정리 방식(프리셋) — 노트북 안에만 산다(P2). body_json = specs/brain/methods.json 한 방식과 같은 모양(`automation::methods::Method`)
--   + `use`(사용법 「하기」 줄) + `base`(내장 방식 id — SAME 표·판 비교) + `defs`(카드: `{name, def}`, def = 통과 사본 모양 `passed::live_def`,
--   묶음 폴더 id 는 `⟪k:키⟫`·`⟪s:번호⟫`·`⟪guide⟫` 토큰 — 적용 때 그 노트북의 새 id 로 바꾼다).
-- 지금 적용된 방식은 노트북 설정 brain_method 의 `method` = "user:<id>".
-- 기기 로컬: 방식 상태(brain_method)·카드(automations 일가)와 같은 쪽 — 번들·동기화에 싣지 않는다. 다른 노트북·기기로는 내보내기 파일(W5)로만.
-- 가져오기(대체)는 automations 일가처럼 떠 두었다 되살린다(replace_merge FAMILY). 노트북을 지우면 함께 지워진다.
CREATE TABLE brain_presets (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, -- 소속 노트북(P2)
  name          TEXT NOT NULL,
  base_id       TEXT NOT NULL,          -- 출발한 내장 방식 id
  base_version  INTEGER NOT NULL,       -- 그때 내장 방식의 판(W4 "업데이트 있음")
  body_json     TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_brain_presets_ws ON brain_presets(workspace_id);
