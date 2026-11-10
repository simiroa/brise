import { parseText } from "../../../diagram/text";
import type { DiagramV2 } from "../../../diagram/model";
import { KO_WEEKDAY_RRULE } from "../../../../lib/nlDate/ko";

/**
 * 답변 양식 블록의 파서·검증(PLAN-2026-10-30 W8). 순수 함수 — 필수 항목이 없거나 깨졌으면 `null`이고,
 * 호출자(FormatBlock)는 그때 코드 블록 그대로 두고 `reportFallback` 으로 남긴다.
 */

export const FORMAT_LANGS = ["diagram", "places", "dates"] as const;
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

/** 마크다운 표(파이프) → 행렬. 구분 줄을 빼고 셀을 다듬는다. 헤더+1행 미만이면 null. */
export function tableToMatrix(rows: string[][]): string[][] | null {
  const m = rows.filter((r) => r.length > 0);
  return m.length >= 2 && m[0].length >= 2 ? m : null;
}
