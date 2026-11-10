// 로컬 판정기 학습 데이터 도구(PLAN-2026-11-02-token-economy E5) — 모델·네트워크 없이 도는 부분만.
// ① 합성 데이터 생성 프롬프트 만들기(원격 모델에 넣는 건 사람이 약관 확인 뒤 직접) ② 받은 JSONL 검증·중복 제거·학습/평가 분할.
// 앱에는 들어가지 않는다(파이썬·학습 엔진과 같은 급, 오너 PC 전용). 본문은 합성이므로 실제 노트가 아니다.
import { createHash } from 'node:crypto';

export const KINDS = ['folder_choice', 'topic_assign', 'chat_front', 'relevance', 'nutrition'];

// 판정 종류별 질문 모양 — repo/ai/judge.rs JudgeKind 와 이름이 같아야 한다.
export const SPECS = {
  folder_choice: { what: '메모를 어느 역할 폴더(자료/기록/위키 주제 등)로 보낼지 고르기', choices: ['자료', '기록', '보관', '무시'] },
  topic_assign: { what: '메모가 기존 주제 노트 중 어디에 속하는지, 아니면 새 주제인지 고르기', choices: ['기존 주제 A', '기존 주제 B', '새 주제'] },
  chat_front: { what: '챗 발화가 결정 저장 / 기억 제안 / 실시간 정보 필요 / 해당 없음 중 무엇인지 고르기', choices: ['결정', '기억', '실시간', '해당 없음'] },
  relevance: { what: '수집 항목이 사용자의 관심사와 관련 있는지(예/아니오)', choices: ['관련 있음', '관련 없음'] },
  nutrition: { what: '메모가 정리 후보인지(영양가 낮음) 아닌지', choices: ['보존', '정리 후보'] },
};

/** 종류별 생성 프롬프트 — 파편적인 한국어 메모를 라벨과 함께 JSONL 로 달라고 요청한다. */
export function buildPrompt(kind, n = 50) {
  const s = SPECS[kind];
  if (!s) throw new Error(`unknown kind: ${kind}`);
  return [
    `Brise 노트 앱의 판정 질문 하나를 위한 한국어 학습 예시 ${n}개를 만들어라.`,
    `질문: ${s.what}`,
    `선택지: ${s.choices.map((c, i) => `${i}=${c}`).join(', ')}`,
    '실제 사람이 급히 적은 파편적인 메모처럼(끊긴 문장, 줄임말, 오타, 영어 섞임 포함) 다양하게. 개인정보·실제 인물·실제 계정은 쓰지 마라.',
    '선택지마다 비슷한 수가 되게, 경계가 애매한 예시도 20% 섞어라.',
    '출력은 한 줄에 JSON 하나(JSONL)만: {"kind":"' + kind + '","text":"...","label":<선택지 번호>}',
  ].join('\n');
}

/** JSONL 한 줄 → 검증된 예시. 잘못되면 { error }. */
export function parseLine(line) {
  let o;
  try { o = JSON.parse(line); } catch { return { error: 'json' }; }
  const s = SPECS[o?.kind];
  if (!s) return { error: 'kind' };
  if (typeof o.text !== 'string' || o.text.trim().length === 0 || o.text.length > 4000) return { error: 'text' };
  if (!Number.isInteger(o.label) || o.label < 0 || o.label >= s.choices.length) return { error: 'label' };
  return { ok: { kind: o.kind, text: o.text.trim(), label: o.label } };
}

const hash = (s) => createHash('sha256').update(s).digest();

/**
 * JSONL 전체 → 중복 제거(종류+본문) 후 학습/평가 분할. 분할은 해시 기반이라 같은 본문은 언제나 같은 쪽 —
 * 데이터를 늘려 다시 돌려도 평가 세트가 학습으로 새지 않는다. evalPct = 평가 비율(%).
 */
export function prepare(text, evalPct = 10) {
  const seen = new Set();
  const out = { train: [], eval: [], rejected: { json: 0, kind: 0, text: 0, label: 0, duplicate: 0 } };
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const r = parseLine(line);
    if (r.error) { out.rejected[r.error]++; continue; }
    const key = `${r.ok.kind}\u0000${r.ok.text}`;
    if (seen.has(key)) { out.rejected.duplicate++; continue; }
    seen.add(key);
    (hash(key)[0] % 100 < evalPct ? out.eval : out.train).push(r.ok);
  }
  return out;
}

/** 종류별 라벨 분포 — 한쪽으로 쏠렸는지 눈으로 보려고. */
export function labelCounts(rows) {
  const c = {};
  for (const r of rows) { c[r.kind] ??= Array(SPECS[r.kind].choices.length).fill(0); c[r.kind][r.label]++; }
  return c;
}
