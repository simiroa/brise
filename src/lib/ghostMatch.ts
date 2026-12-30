/**
 * 입력창 문장 제안의 일치 판정(chat-answer-ui W11) — 친 글이 후보 문장의 앞부분인가. 순수 함수, 모델 호출 없음.
 *
 * 글은 여백을 하나로 접어 견주고(앞 여백은 버림) 대소문자를 가리지 않는다. 받을 때 친 글은 **친 그대로** 두고 나머지만 잇는다.
 * 한글 조합 중이면 마지막 음절을 자모로 견준다 — "이ㅂ"·"입"(받침이 다음 음절 초성으로 넘어갈 글자)도 "이번"의 앞이다. 이때는 받으면서 그 음절을
 * 후보의 음절로 바꿔 넣는다(`drop` 1).
 */
export interface GhostHit {
  /** 받을 때 지울 끝 글자 수(0 또는 1 — 조합 중이던 음절). */
  drop: 0 | 1;
  /** 받을 때 넣을 글. */
  insert: string;
  /** 지금 화면에 보이는 글 뒤에 흐리게 그릴 글. */
  rest: string;
  /** 후보 전문(알림·비교용). */
  full: string;
}

export const GHOST_MIN_CHARS = 2;
export const GHOST_MAX_CHARS = 80;

/** 후보로 쓸 수 있는 한 줄 — 여백 정리, 길이 상한. 아니면 null. */
export function ghostLine(raw: string): string | null {
  if (/[\r\n]/.test(raw.trim())) return null;
  const one = raw.replace(/\s+/g, " ").trim();
  const n = [...one].length;
  return n >= GHOST_MIN_CHARS && n <= GHOST_MAX_CHARS ? one : null;
}

const CHO = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"];
const JUNG = [..."ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ"];
const JONG = ["", ..."ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"];
/** 두 번에 나눠 치는 모음 — 앞 모음까지 친 상태가 겹모음의 앞이다. */
const VOWELS: Record<string, string> = { ㅘ: "ㅗ", ㅙ: "ㅗ", ㅚ: "ㅗ", ㅝ: "ㅜ", ㅞ: "ㅜ", ㅟ: "ㅜ", ㅢ: "ㅡ" };
/** 겹받침 = 앞 받침 + 뒤 자음(다음 음절로 넘어갈 수 있다). */
const CLUSTERS: Record<string, [string, string]> = {
  ㄳ: ["ㄱ", "ㅅ"], ㄵ: ["ㄴ", "ㅈ"], ㄶ: ["ㄴ", "ㅎ"], ㄺ: ["ㄹ", "ㄱ"], ㄻ: ["ㄹ", "ㅁ"], ㄼ: ["ㄹ", "ㅂ"],
  ㄽ: ["ㄹ", "ㅅ"], ㄾ: ["ㄹ", "ㅌ"], ㄿ: ["ㄹ", "ㅍ"], ㅀ: ["ㄹ", "ㅎ"], ㅄ: ["ㅂ", "ㅅ"],
};

interface Syllable {
  cho: string;
  jung: string;
  jong: string;
}

function split(ch: string | undefined): Syllable | null {
  const code = (ch?.codePointAt(0) ?? 0) - 0xac00;
  if (code < 0 || code > 11171) return null;
  return { cho: CHO[Math.floor(code / 588)], jung: JUNG[Math.floor((code % 588) / 28)], jong: JONG[code % 28] };
}

const fold = (s: string) => s.toLowerCase();

/**
 * 조합 중인 글자 `typed` 가 후보의 `a`(와 그 다음 `b`)로 가는 길에 있나. 반환 = 이 글자가 덮는 후보 글자 수(1 또는 2), 아니면 0.
 * 2 = 받침이 다음 음절의 초성이 될 글자("입" → "이번").
 */
export function composingCovers(typed: string, a: string | undefined, b: string | undefined): 0 | 1 | 2 {
  const x = split(a);
  if (!x) return 0;
  if (CHO.includes(typed)) return x.cho === typed ? 1 : 0; // 초성만 친 상태
  const s = split(typed);
  if (!s || s.cho !== x.cho) return 0;
  if (s.jung !== x.jung) return !s.jong && VOWELS[x.jung] === s.jung ? 1 : 0; // ㅗ 를 치고 ㅏ 를 칠 참
  if (!s.jong) return 1;
  if (s.jong === x.jong || CLUSTERS[x.jong]?.[0] === s.jong) return 1;
  // 받침이 다음 음절로 넘어갈 글자 — 홑받침("입"→"이번")이거나 겹받침의 뒤("읺"→"인하").
  const y = split(b);
  if (!y) return 0;
  if (!x.jong && y.cho === s.jong) return 2;
  const pair = CLUSTERS[s.jong];
  return pair && pair[0] === x.jong && pair[1] === y.cho ? 2 : 0;
}

/** 친 글(있는 그대로)과 후보 한 줄(`ghostLine` 을 지난 것). `composing` = 마지막 글자가 조합 중. `min` = 떠 있는 제안을 이어 칠 때만 1. */
export function matchGhost(typed: string, candidate: string, composing: boolean, min = GHOST_MIN_CHARS): GhostHit | null {
  const t = typed.replace(/\s+/g, " ").replace(/^ /, "");
  if ([...t.trim()].length < min) return null;
  const n = t.length;
  if (fold(candidate.slice(0, n)) === fold(t)) {
    const rest = candidate.slice(n);
    return rest ? { drop: 0, insert: rest, rest, full: candidate } : null;
  }
  if (!composing) return null;
  const head = t.slice(0, -1);
  if (fold(candidate.slice(0, n - 1)) !== fold(head)) return null;
  const covers = composingCovers(t.slice(-1), candidate[n - 1], candidate[n]);
  if (!covers) return null;
  const insert = candidate.slice(n - 1);
  const rest = candidate.slice(n - 1 + covers);
  return rest ? { drop: 1, insert, rest, full: candidate } : null;
}

/** 후보를 순서대로 — 첫 일치 하나. */
export function firstGhost(typed: string, candidates: Iterable<string>, composing: boolean): GhostHit | null {
  for (const c of candidates) {
    const hit = matchGhost(typed, c, composing);
    if (hit) return hit;
  }
  return null;
}
