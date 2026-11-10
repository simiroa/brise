-- v109 (2026-11-03): 로컬 판정기 그림자 모드 일별 일치율(PLAN-2026-11-02-token-economy E3).
-- 판정 종류별로 "로컬 판정이 원격 판정과 같았나"만 센다 — 본문·제목·노트 id 금지(숫자와 종류 이름뿐).
-- 기기 로컬 통계: 노트북 FK 없음, 동기화·내보내기 대상 아님(ai_usage_daily 와 같은 급).
-- kind: folder_choice | topic_assign | chat_front | relevance | nutrition (repo/ai/judge.rs JudgeKind).
-- agree/disagree 는 로컬 판정이 **답한** 건만, abstained 는 로컬이 확신 미달·판정 불가로 원격에 넘긴 건수.
CREATE TABLE ai_judge_shadow_daily (
  day       TEXT    NOT NULL,                 -- YYYY-MM-DD (로컬)
  kind      TEXT    NOT NULL,
  agree     INTEGER NOT NULL DEFAULT 0,
  disagree  INTEGER NOT NULL DEFAULT 0,
  abstained INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);
