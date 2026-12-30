-- v132 (2026-11-21): AI 프로필별 일별 사용량(PLAN-2026-11-20-ai-profiles-first W2).
-- ai_usage_daily 의 PK(day, feature, tier, provider, model)에 프로필 칸을 더하면 표 재작성이라 따로 둔다(기존 표·쿼리 불변, 추가만).
-- 기기 로컬 통계: 노트북·프로필 FK 없음(프로필은 설정 JSON 에 산다), 동기화·내보내기 대상 아님. 본문·제목 금지(숫자와 이름표만).
-- 쓰는 곳은 call_log::finish 한 곳(ai_usage_daily 와 같은 지점·같은 규칙) — 관문이 프로필을 실은 호출(profile_id 있음)만.
-- 읽는 곳: 관문 프로필 하루 한도(오늘 calls 합) · ai_profile_usage(오늘·창·기능 상위 3).
-- 키 칸은 NOT NULL DEFAULT '' — ai_usage.sql 머리 주석과 같은 이유(NULL 이 upsert 를 깬다).
CREATE TABLE ai_usage_profile_daily (
  day             TEXT    NOT NULL,                 -- YYYY-MM-DD (로컬)
  profile_id      TEXT    NOT NULL,                 -- 해석된 프로필 id("main" 또는 ai_profiles[].id)
  feature         TEXT    NOT NULL DEFAULT '',      -- call_log op(없으면 caller), 모르면 ''
  calls           INTEGER NOT NULL DEFAULT 0,
  ok              INTEGER NOT NULL DEFAULT 0,
  err             INTEGER NOT NULL DEFAULT 0,       -- ok 가 아닌 전부(error·deadline·cancelled)
  tokens_in       INTEGER NOT NULL DEFAULT 0,
  tokens_out      INTEGER NOT NULL DEFAULT 0,
  estimated_calls INTEGER NOT NULL DEFAULT 0,       -- 토큰이 응답 usage 가 아니라 크기 추정인 호출 수
  ms_p50          INTEGER NULL,                     -- 스트리밍 추정(ai_usage_daily 와 같은 부호 기반 근사)
  PRIMARY KEY (day, profile_id, feature)
);
