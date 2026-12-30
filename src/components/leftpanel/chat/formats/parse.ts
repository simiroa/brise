import { parseText } from "../../../diagram/text";
import type { DiagramV2 } from "../../../diagram/model";
import { KO_WEEKDAY_RRULE } from "../../../../lib/nlDate/ko";
import type { TurnNote } from "./turnContext";

/**
 * 답변 양식 블록의 파서·검증(PLAN-2026-10-30 W8). 순수 함수 — 필수 항목이 없거나 깨졌으면 `null`이고,
 * 호출자(FormatBlock)는 그때 코드 블록 그대로 두고 `reportFallback` 으로 남긴다.
 */

export const FORMAT_LANGS = ["diagram", "places", "dates", "compare", "notes"] as const;
export type FormatLang = (typeof FORMAT_LANGS)[number];

export function isFormatLang(lang: string | undefined): lang is FormatLang {
  return !!lang && (FORMAT_LANGS as readonly string[]).includes(lang);
}

/** 관계도 — AI 텍스트 문법(diagram/text.ts). 노드 2개 이상이어야 관계도다. */
export function parseDiagramBlock(code: string): DiagramV2 | null {
  const res = parseText(code.replace(/\s+$/, ""));
  if (!res.ok || res.diagram.nodes.length < 2) return null;
  return res.diagram;
}

export interface PlaceRow {
  name: string;
  memo?: string;
}

export const MAX_PLACES = 8;

/** 장소 — 줄마다 `이름 | 메모(선택)`. 좌표는 모델이 쓰지 않는다(앱이 찾는다). 장소 하나는 있어야 한다. */
export function parsePlacesBlock(code: string): PlaceRow[] | null {
  const rows: PlaceRow[] = [];
  for (const raw of code.split("\n")) {
    const line = raw.replace(/^[-*•]\s+/, "").trim();
    if (!line) continue;
    const [name, ...rest] = line.split("|");
    const n = name.trim();
    if (!n || n.length > 80) continue;
    const memo = rest.join("|").trim();
    rows.push(memo ? { name: n, memo } : { name: n });
    if (rows.length >= MAX_PLACES) break;
  }
  return rows.length ? rows : null;
}

export interface DateRow {
  year: number;
  month: number;
  day: number;
  title?: string;
  /** "HH:MM" — 줄에 시각이 있을 때만. */
  startTime?: string;
  endTime?: string;
  /** 한국어 반복("매주 월"·"매일"·"매월")을 옮긴 RRULE. */
  rrule?: string;
  remind?: boolean;
}

/** 실제로 있는 날짜인가(2월 30일 같은 것을 걸러낸다). */
function realDate(y: number, m: number, d: number): boolean {
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(y, m, 0).getDate();
}

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const pad = (s: string) => s.padStart(5, "0");

/** 줄의 반복 칸 — `매주 월`(`월수금`·`월요일` 허용)·`매일`·`매월`. 아니면 null(그 칸은 제목의 일부로 본다). en/fr 은 반복을 쓰지 않는다. */
export function parseKoRecurrence(raw: string): string | null {
  const s = raw.trim();
  if (s === "매일") return "FREQ=DAILY";
  if (s === "매월") return "FREQ=MONTHLY";
  const m = /^매주\s*([월화수목금토일]+)(?:요일)?$/.exec(s);
  if (!m) return null;
  const days = [...new Set([...m[1]].map((c) => KO_WEEKDAY_RRULE[c]))];
  return `FREQ=WEEKLY;BYDAY=${days.join(",")}`;
}

/**
 * 날짜 — 줄마다 `YYYY-MM-DD[ HH:MM[-HH:MM]] | 제목[ | 반복][ | 알림]`(옛 `YYYY-MM-DD | 제목` 그대로 읽힌다).
 * 틀린 날짜·시각이 하나라도 있으면 블록 전체를 믿지 않는다(null). 끝 칸이 `알림`/반복 모양이면 옵션으로, 아니면 제목의 일부로 둔다.
 */
export function parseDatesBlock(code: string): DateRow[] | null {
  const rows: DateRow[] = [];
  for (const raw of code.split("\n")) {
    const line = raw.replace(/^[-*•]\s+/, "").trim();
    if (!line) continue;
    const [head, ...rest] = line.split("|");
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}:\d{2})(?:\s*-\s*(\d{1,2}:\d{2}))?)?$/.exec(head.trim());
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!realDate(y, mo, d)) return null;
    if ((m[4] && !HHMM.test(m[4])) || (m[5] && !HHMM.test(m[5]))) return null;
    const cols = rest.map((c) => c.trim());
    let remind = false;
    let rrule: string | undefined;
    // 끝에서부터 옵션 칸을 벗긴다(순서 무관, 각 1회) — 제목 안의 `|` 는 남는다.
    for (let k = 0; k < 2 && cols.length > 1; k++) {
      const last = cols[cols.length - 1];
      if (!remind && last === "알림") remind = true;
      else if (!rrule && parseKoRecurrence(last)) rrule = parseKoRecurrence(last)!;
      else break;
      cols.pop();
    }
    const title = cols.join("|").trim();
    rows.push({
      year: y,
      month: mo,
      day: d,
      ...(title ? { title: title.slice(0, 80) } : {}),
      ...(m[4] ? { startTime: pad(m[4]) } : {}),
      ...(m[5] && m[4] ? { endTime: pad(m[5]) } : {}),
      ...(rrule ? { rrule } : {}),
      ...(remind ? { remind } : {}),
    });
    if (rows.length >= 20) break;
  }
  return rows.length ? rows : null;
}

export interface CompareItem {
  name: string;
  summary?: string;
  attrs: { key: string; value: string }[];
  pros: string[];
  cons: string[];
}

export interface CompareBlockData {
  /** 첫 항목 앞 설명 줄(또는 항목들 위의 제목). */
  intro?: string;
  items: CompareItem[];
}

/** 한 번에 펼쳐 보일 항목 수 — 넘는 항목은 버리지 않고 카드가 접어 알린다(W5). */
export const MAX_COMPARE_ITEMS = 6;

const PRO_HEAD = /^(장점|강점|좋은 점|pros|advantages|strengths|avantages|points forts)$/i;
const CON_HEAD = /^(단점|약점|아쉬운 점|나쁜 점|cons|disadvantages|drawbacks|weaknesses|inconvénients|points faibles)$/i;

/** 줄 전체(또는 이름·키)를 감싼 강조만 벗긴다 — 안쪽 강조는 카드가 마크다운으로 그린다. */
function unwrapEmphasis(s: string): string {
  const m = /^(\*\*|__|\*|_)([^*_]+)\1$/.exec(s.trim());
  return m ? m[2].trim() : s.trim();
}

/** `키: 값`. 주소(`https://…`)·시각(`9:30`)의 콜론은 구분자가 아니다. */
function keyValue(line: string): { key: string; value: string } | null {
  // `**키:** 값` · `**키**: 값` → `키: 값`
  const flat = unwrapEmphasis(line).replace(/^(\*\*|__)([^*_:：]+)(?:[:：]\1|\1\s*[:：])\s*/, "$2: ");
  const m = /^([^:：|]{1,24}?)\s*[:：]\s*(.+)$/.exec(flat);
  if (!m || m[2].startsWith("//") || /\d[:：]\d/.test(flat.slice(m[1].length - 1, m[1].length + 2))) return null;
  return { key: unwrapEmphasis(m[1]), value: m[2].trim() };
}

/** `+ 글` / `- 글` — 부호 뒤가 숫자면(`-5도`) 목록 표시가 아니라 값이다. */
const SIGN_LINE = /^([+\-−–])(?:\s+|(?=[^\s\d]))(.+)$/;
const RULE_LINE = /^([-*_])(?:\s*\1){2,}$/;

/**
 * 비교 — 줄 단위(PLAN-2026-11-24 W1·W5). `# 항목` · `속성: 값` · `+ 장점` · `- 단점` · 그 밖의 줄 = 한 줄 요약. 순위 = 순서.
 * 작은 모델의 흔한 변형을 받는다: `+` 가 없는 블록의 `- 키: 값` 은 속성, `## 장점`/`## 단점` 소제목, 첫 항목 앞 설명 줄.
 * 파이프를 쓰지 않아 코드 블록으로 떨어져도 그대로 읽힌다. 줄 없는 항목이 있으면 믿지 않는다(null).
 */
export function readCompareBlock(code: string): CompareBlockData | null {
  const lines = code
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !RULE_LINE.test(l));
  const usesPlus = lines.some((l) => SIGN_LINE.exec(l)?.[1] === "+");
  const items: CompareItem[] = [];
  const intro: string[] = [];
  let cur: CompareItem | null = null;
  let level = 0;
  let mode: "pro" | "con" | null = null;
  const empty = (i: CompareItem) => !i.summary && !i.attrs.length && !i.pros.length && !i.cons.length;

  for (const line of lines) {
    const head = /^(#+)\s*(.+)$/.exec(line);
    // `## 장점` · `**장점**` · `장점:` — 지금 항목의 소제목. 항목 자체가 장점/단점이면 다음도 항목이다.
    const label = unwrapEmphasis((head ? head[2] : line).replace(/\s*[:：]\s*(\*\*|__)?$/, "$1")).replace(/\s*[:：]$/, "");
    const isLabel = !!head || /[:：]\s*(\*\*|__)?$/.test(line) || unwrapEmphasis(line) !== line;
    const side = !isLabel ? null : PRO_HEAD.test(label) ? "pro" : CON_HEAD.test(label) ? "con" : null;
    if (side && cur && !PRO_HEAD.test(cur.name) && !CON_HEAD.test(cur.name)) {
      mode = side;
      continue;
    }
    if (head) {
      if (cur && empty(cur)) {
        // 맨 앞의 빈 제목 + 더 깊은 항목 = 블록 제목. 그 밖의 빈 항목은 깨진 블록이다.
        if (items.length > 1 || head[1].length <= level) return null;
        intro.push(cur.name);
        items.pop();
      }
      cur = { name: unwrapEmphasis(head[2]), attrs: [], pros: [], cons: [] };
      items.push(cur);
      level = head[1].length;
      mode = null;
      continue;
    }
    if (!cur) {
      intro.push(line);
      continue;
    }
    const sign = SIGN_LINE.exec(line);
    const bullet = /^[*•]\s+(.+)$/.exec(line);
    if (mode && (sign || bullet)) {
      (mode === "pro" ? cur.pros : cur.cons).push((sign ? sign[2] : bullet![1]).trim());
      continue;
    }
    const table = line.startsWith("|");
    const body = bullet ? bullet[1].trim() : sign ? sign[2].trim() : line;
    const kv = table ? null : keyValue(body);
    if (kv && PRO_HEAD.test(kv.key)) cur.pros.push(kv.value);
    else if (kv && CON_HEAD.test(kv.key)) cur.cons.push(kv.value);
    else if (kv && (!sign || !usesPlus)) cur.attrs.push(kv);
    else if (sign) (sign[1] === "+" ? cur.pros : cur.cons).push(body);
    else if (!cur.summary) cur.summary = body;
    else {
      // 표 줄은 줄을 지켜야 마크다운 표로 그려진다.
      const inTable: boolean = cur.summary.slice(cur.summary.lastIndexOf("\n") + 1).startsWith("|");
      cur.summary += `${table !== inTable ? "\n\n" : table ? "\n" : " "}${body}`;
    }
  }
  if (!items.length || items.some(empty)) return null;
  return intro.length ? { intro: intro.join("\n"), items } : { items };
}

export function parseCompareBlock(code: string): CompareItem[] | null {
  return readCompareBlock(code)?.items ?? null;
}

/** 시트 칸은 글자 그대로라 강조·링크 표기를 벗긴다. */
const plainCell = (s: string) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|`)(.+?)\1/g, "$2");

/** 비교 → 시트 행렬(행 = 항목, 열 = 속성 합집합 + 장점·단점). 열이 하나도 없으면 null(옮길 것이 없다). */
export function compareToMatrix(items: CompareItem[], labels: { pro: string; con: string } = { pro: "장점", con: "단점" }): string[][] | null {
  const keys = [...new Set(items.flatMap((i) => i.attrs.map((a) => a.key)))];
  const cols: [string, (i: CompareItem) => string][] = keys.map((k) => [
    k,
    (i) => i.attrs.filter((a) => a.key === k).map((a) => a.value).join("; "),
  ]);
  if (items.some((i) => i.pros.length)) cols.push([labels.pro, (i) => i.pros.join("; ")]);
  if (items.some((i) => i.cons.length)) cols.push([labels.con, (i) => i.cons.join("; ")]);
  if (!cols.length) return null;
  return [["", ...cols.map((c) => c[0])], ...items.map((i) => [i.name, ...cols.map((c) => c[1](i))].map(plainCell))];
}

/** 한 줄 그대로 — id·제목·메모로 나누는 것은 근거 집합을 아는 `resolveNoteRefs` 몫(제목 안에 `|` 가 있을 수 있다). */
export interface NoteRefRow {
  line: string;
}

/** 노트 참조 — 줄마다 `노트 id 또는 제목 | 한 줄 메모(선택)`, 8줄까지(chat-answer-ui W2). 값(제목·폴더·상태)은 앱이 채운다. */
export function parseNotesBlock(code: string): NoteRefRow[] | null {
  const rows = code
    .split("\n")
    .map((l) => ({ line: l.trim() }))
    .filter((r) => r.line && !/^[-|:\s]+$/.test(r.line))
    .slice(0, 8);
  return rows.length ? rows : null;
}

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

const WRAPPERS = [
  /^(?:[-*•]|\d{1,2}[.)])\s+(.+)$/, // 목록
  /^\[[ xX]\]\s+(.+)$/, // 작업 목록
  /^(?:note[_ ]?id|노트\s*id|id|제목|title|titre)\s*[:：=]\s*(.+)$/i,
  /^note:\/\/(.+)$/i,
  /^(?:\*\*|__)(.+)(?:\*\*|__)$/,
  /^[*_`"'](.+)[*_`"']$/,
  /^[“‘「『《〈<](.+)[”’」』》〉>]$/,
  /^\[(.+)\]$/,
];

/** 겉 표기를 한 겹씩 벗긴 모양들(원문 먼저) — 내용은 건드리지 않는다. 링크는 주소와 글 둘 다 후보. */
function peeled(raw: string): string[] {
  const out: string[] = [];
  const queue = [raw.trim()];
  while (queue.length && out.length < 24) {
    const s = queue.shift()!;
    if (!s || out.includes(s)) continue;
    out.push(s);
    const link = /^\[(.+)\]\(([^()\s]+)\)$/.exec(s);
    if (link) queue.push(link[2], link[1]);
    for (const re of WRAPPERS) {
      const m = re.exec(s);
      if (m) queue.push(m[1].trim());
    }
  }
  return out;
}

/**
 * 줄 → 노트. 표기를 벗긴 모양이 이번 턴 근거의 id 와 같으면(먼저) 또는 제목과 정확히 같으면(공백·대소문자 무시) 그 노트 —
 * 부분 일치는 없다. `|` 는 가장 긴 앞부분부터 맞춰 본다(제목 안의 `|`). 집합 밖 줄은 `dropped` 로 센다. 같은 노트는 한 번.
 */
export function resolveNoteRefs(rows: NoteRefRow[], notes: TurnNote[]): { notes: { id: string; memo?: string }[]; dropped: number } {
  const out: { id: string; memo?: string }[] = [];
  let dropped = 0;
  for (const { line } of rows) {
    const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|");
    let hit: { id: string; memo?: string } | null = null;
    for (let k = cells.length; k > 0 && !hit; k--) {
      const forms = peeled(cells.slice(0, k).join("|"));
      const n = notes.find((x) => forms.includes(x.id)) ?? notes.find((x) => x.title && forms.some((f) => norm(f) === norm(x.title)));
      const memo = cells.slice(k).join("|").trim();
      if (n) hit = memo ? { id: n.id, memo } : { id: n.id };
    }
    if (!hit) dropped++;
    else if (!out.some((o) => o.id === hit.id)) out.push(hit);
  }
  return { notes: out, dropped };
}

const squash = (s: string) => s.normalize("NFC").replace(/\s+/g, "").toLowerCase();

/**
 * 표의 열 머리(먼저)나 첫 열이 이번 턴 근거의 노트 **둘 이상**을 가리키나(W9 — 작은 모델은 비교 블록 대신 표를 쓴다). 칸 글(공백 무시) → 노트.
 * 제목과 같거나("… 노트" 꼬리 무시) 근거 안에서 유일한 제목의 일부, 그리고 적어도 하나는 제목 그대로 — 일반 비교표("클라우드 | 외장 디스크")에는
 * 아무것도 붙지 않게. 머리는 노트가 아닌 열(구석 칸 말고)이 하나까지, 첫 열은 전부 노트여야 한다. 같은 규칙: Rust `pet::table_notes`.
 */
export function tableNotes(matrix: string[][], notes: TurnNote[]): Map<string, TurnNote> | null {
  const resolve = (cells: string[], spare: number): Map<string, TurnNote> | null => {
    const out = new Map<string, TurnNote>();
    let exact = false;
    let miss = 0;
    for (const raw of cells) {
      const key = squash(raw);
      const c = key.length > 2 ? key.replace(/노트$/, "") : key;
      const same = notes.find((n) => n.title && squash(n.title) === c);
      const part = c.length >= 2 ? notes.filter((n) => squash(n.title).includes(c)) : [];
      const hit = same ?? (part.length === 1 ? part[0] : undefined);
      if (same) exact = true;
      if (hit && ![...out.values()].some((n) => n.id === hit.id)) out.set(key, hit);
      else miss++;
    }
    return exact && out.size >= 2 && miss <= spare ? out : null;
  };
  const head = matrix[0] ?? [];
  // 구석 칸("구분")은 노트가 아니어도 된다.
  return resolve(head.slice(1), 1) ?? resolve(head, 0) ?? resolve(matrix.slice(1).map((r) => r[0] ?? ""), 0);
}

/** 표 칸의 글 → `tableNotes` 열쇠. */
export const tableNoteKey = squash;

/** 마크다운 표(파이프) → 행렬. 구분 줄을 빼고 셀을 다듬는다. 헤더+1행 미만이면 null. */
export function tableToMatrix(rows: string[][]): string[][] | null {
  const m = rows.filter((r) => r.length > 0);
  return m.length >= 2 && m[0].length >= 2 ? m : null;
}
