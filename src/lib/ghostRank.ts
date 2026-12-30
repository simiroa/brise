import { useSettingsStore } from "../stores/settings";
import { ghostLine } from "./ghostMatch";

/**
 * 입력창 문장 제안의 순서 학습(chat-answer-ui W12) — 보낸 글·받은 제안은 위로, Esc 로 지운 제안은 아래로. 모델 없음, 이 기기에만(localStorage).
 * **문장은 저장하지 않는다** — 노트북+문장의 해시와 점수뿐이라 지운 대화의 글이 남지 않고, 여기서 새 후보가 생기지도 않는다(순서만 바꾼다).
 */
const KEY = "brise.ghostRank.v1";
const MAX = 300;
const DAY = 86_400_000;
/** 점수가 반으로 주는 날수 — 오래 안 쓴 문장은 다시 최근순으로 돌아간다. */
const HALF_DAYS = 30;
/** 이 밑이면 맨 아래 — 최근에 세 번쯤 지운 것(두 번까지는 실수로 본다). */
const DEMOTED = -2.5;

export const GHOST_USED = 1;
export const GHOST_DISMISSED = -1;

type Row = [score: number, at: number];

function read(): Record<string, Row> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const ok = (e: [string, unknown]): e is [string, Row] => Array.isArray(e[1]) && Number.isFinite(e[1][0]) && Number.isFinite(e[1][1]);
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(ok));
  } catch {
    return {}; // silent-ok: 깨진 기록은 없는 것과 같다 — 순서가 최근순으로 돌아갈 뿐이다.
  }
}

/** cyrb53 — 53비트면 300개에서 충돌을 볼 일이 없다. */
function hash(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const keyOf = (line: string) => hash(`${useSettingsStore.getState().activeWorkspaceId}\n${line.toLowerCase()}`);
const decayed = (r: Row, at: number) => r[0] * 0.5 ** (Math.max(0, at - r[1]) / DAY / HALF_DAYS);

/** 썼다(`GHOST_USED`)·지웠다(`GHOST_DISMISSED`). 문장 제안이 꺼져 있으면 아무것도 쌓지 않는다. */
export function noteGhost(text: string, delta: number): void {
  if (!useSettingsStore.getState().chatGhostSuggest) return;
  const line = ghostLine(text);
  if (!line) return;
  const at = Date.now();
  const all = read();
  const k = keyOf(line);
  all[k] = [(all[k] ? decayed(all[k], at) : 0) + delta, at];
  const kept = Object.entries(all)
    .sort((x, y) => y[1][1] - x[1][1])
    .slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // silent-ok: 저장소가 막혀도 제안은 최근순으로 뜬다.
  }
}

/**
 * 묶음 순서 → 묶음 안은 점수순(같으면 받은 순서) → 여러 번 지운 것은 맨 뒤.
 * `first` = 첫 묶음에서 빈 입력에 띄울 것. 여러 번 지운 것은 더 내려갈 자리가 없어 뺀다.
 */
export function rankGhosts(groups: readonly (readonly string[])[]): { all: string[]; first: string | null } {
  const rows = read();
  const at = Date.now();
  const score = (s: string) => {
    const r = rows[keyOf(s)];
    return r ? decayed(r, at) : 0;
  };
  const up: string[] = [];
  const down: string[] = [];
  let first: string | null = null;
  groups.forEach((g, i) => {
    const sorted = g.map((s) => ({ s, n: score(s) })).sort((x, y) => y.n - x.n);
    if (i === 0) first = sorted.find((x) => x.n > DEMOTED)?.s ?? null;
    for (const x of sorted) (x.n > DEMOTED ? up : down).push(x.s);
  });
  return { all: [...up, ...down], first };
}
