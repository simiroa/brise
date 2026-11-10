-- v103 (2026-11-03): AI 효율 장부 일별 집계(PLAN-2026-11-02-token-economy E0 ②).
-- 원본 ai-calls.jsonl 은 2세대 회전으로 사라지지만 이 표는 영구(작다 — 하루 기능×모델 몇 줄).
-- 기기 로컬 통계: 노트북 FK 없음, 동기화·내보내기 대상 아님. 본문·제목 금지(숫자와 이름표만).
-- 키 칸은 전부 NOT NULL DEFAULT '' — SQLite UNIQUE/PK 는 NULL 을 서로 다른 값으로 봐서,
-- 기능 이름이 비는 배경 호출이 upsert 대신 매번 새 행이 되는 것을 막는다.
-- tier: T0 = 코드가 거름(0 토큰), T1 = 로컬 판정, T2 = 모델 호출(logged_call). T0/T1 은 provider/model 빈칸.
-- ms_p50 은 정확한 중앙값이 아니라 upsert 로 갱신하는 스트리밍 추정(이상치 한 건에 끌려가지 않는 부호 기반 근사).
-- 비용은 저장하지 않는다 — 조회 때 단가표(내장 + 사용자 수정)로 곱해서 단가를 고치면 과거분도 다시 계산된다.
CREATE TABLE ai_usage_daily (
  day             TEXT    NOT NULL,                 -- YYYY-MM-DD (로컬)
  feature         TEXT    NOT NULL DEFAULT '',      -- call_log op(없으면 caller), 모르면 ''
  tier            TEXT    NOT NULL DEFAULT 'T2' CHECK (tier IN ('T0','T1','T2')),
  provider        TEXT    NOT NULL DEFAULT '',
  model           TEXT    NOT NULL DEFAULT '',      -- 실제로 답한 모델(폴백이면 폴백 모델)
  calls           INTEGER NOT NULL DEFAULT 0,
  ok              INTEGER NOT NULL DEFAULT 0,
  err             INTEGER NOT NULL DEFAULT 0,       -- ok 가 아닌 전부(error·deadline·cancelled)
  tokens_in       INTEGER NOT NULL DEFAULT 0,
  tokens_out      INTEGER NOT NULL DEFAULT 0,
  estimated_calls INTEGER NOT NULL DEFAULT 0,       -- 토큰이 응답 usage 가 아니라 크기 추정인 호출 수
  ms_p50          INTEGER NULL,
  PRIMARY KEY (day, feature, tier, provider, model)
);
