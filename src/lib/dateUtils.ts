/**
 * Centralized pure date/calendar/timeline utility functions for Brise.
 * Eliminates duplicate leap year, month days, date comparison, and range overlap calculations.
 */

/** Check whether a year is a leap year (Gregorian). */
export function isLeapYear(year: number): boolean {
  if (!Number.isFinite(year)) return false;
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Get the number of days in a month (1-indexed month: 1=Jan, 12=Dec). */
export function daysInMonth(year: number, month: number): number {
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return 30;
  }
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

export type DateTriple = {
  year: number;
  month?: number | null;
  day?: number | null;
};

/**
 * Compare two date triples chronologically.
 * Returns negative if a < b, positive if a > b, 0 if equal.
 */
export function compareDates(a: DateTriple, b: DateTriple): number {
  if (a.year !== b.year) return a.year - b.year;
  const ma = a.month ?? 1;
  const mb = b.month ?? 1;
  if (ma !== mb) return ma - mb;
  const da = a.day ?? 1;
  const db = b.day ?? 1;
  return da - db;
}

/**
 * Convert year, month (1-12), day into fractional year representation for smooth continuous timelines.
 */
export function toFractionalYear(year: number, month?: number | null, day?: number | null): number {
  const m = month ? Math.max(1, Math.min(12, month)) : 1;
  const totalDays = daysInMonth(year, m);
  const d = day ? Math.max(1, Math.min(totalDays, day)) : 1;
  const monthFraction = (m - 1) / 12;
  const dayFraction = (d - 1) / (totalDays * 12);
  return year + monthFraction + dayFraction;
}

/**
 * Check if a date falls within a given closed range [start, end].
 */
export function isDateInRange(
  date: DateTriple,
  start?: DateTriple | null,
  end?: DateTriple | null,
): boolean {
  if (start && compareDates(date, start) < 0) return false;
  if (end && compareDates(date, end) > 0) return false;
  return true;
}

/**
 * Check if two 1D numeric ranges [startA, endA] and [startB, endB] overlap.
 */
export function doRangesOverlap(
  startA: number,
  endA: number,
  startB: number,
  endB: number,
): boolean {
  const [minA, maxA] = startA <= endA ? [startA, endA] : [endA, startA];
  const [minB, maxB] = startB <= endB ? [startB, endB] : [endB, startB];
  return Math.max(minA, minB) <= Math.min(maxA, maxB);
}

// ── 로컬 날짜 관문 (감사 2026-11-09 X1) ─────────────────────────────────────────────
// "로컬 오늘/로컬 ISO 날짜"의 유일한 구현. `toISOString().slice(0,10)` 은 UTC 라 KST 00~09시에 어제를 낸다.
// lib/dateRange.ts 의 UTC 버킷은 히스토그램용이라 의도적으로 따로 둔다.

export const pad2 = (n: number): string => String(n).padStart(2, "0");

/** 로컬 달력 날짜 YYYY-MM-DD. */
export function isoLocal(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 지금의 로컬 날짜 YYYY-MM-DD. */
export const todayIso = (): string => isoLocal(new Date());

/** "HH:MM" → minutes past midnight. Null on anything else (incl. null/undefined). */
export function parseHhmm(v: string | null | undefined): number | null {
  if (!v) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** 분 → "HH:MM" — parseHhmm 의 역함수. 24시 이상은 00시부터로 접는다. */
export function formatHhmm(min: number): string {
  const m = Math.max(0, Math.round(min));
  return `${pad2(Math.floor(m / 60) % 24)}:${pad2(m % 60)}`;
}

/** Date 의 로컬 시각 "HH:MM". */
export const hhmm = (d: Date): string => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

const LOCALE_BY_UI: Record<string, string> = { ko: "ko-KR", en: "en-US", fr: "fr-FR" };

/** UI 언어("ko"|"en"|"fr") → Intl 로케일. 모르는 값은 en-US. */
export function localeForUi(uiLang: string): string {
  return LOCALE_BY_UI[uiLang] ?? "en-US";
}

/** 절대 시각 표시 — OS 로케일이 아니라 UI 언어를 따른다. 파싱 불가면 "" (호출자가 폴백을 고른다). */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  uiLang: string,
  opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string {
  if (value == null || value === "") return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(localeForUi(uiLang), opts).format(d);
}

/**
 * 사용자가 친 날짜 텍스트 → "YYYY-MM-DD". 구분자 `-` `.` `/` 와 YYYYMMDD 를 받고, 없는 날(2월 30일)은 null.
 * 구분자는 앞뒤가 같아야 한다("2026-01.05" 거부).
 */
export function parseDay(text: string): string | null {
  const t = text.trim();
  const m = /^(\d{4})([-./])(\d{1,2})\2(\d{1,2})$/.exec(t) ?? /^(\d{4})()(\d{2})(\d{2})$/.exec(t);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[3]);
  const d = Number(m[4]);
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return `${m[1]}-${pad2(mo)}-${pad2(d)}`;
}

/**
 * Format a date/timestamp relative to now (or a specified base time)
 * using Intl.RelativeTimeFormat (e.g. "5 minutes ago", "어제", "내일").
 */
export function formatRelativeTime(
  date: string | number | Date,
  lang: string = "en",
  baseTime: number | Date = Date.now(),
): string {
  const targetMs = typeof date === "number" ? date : new Date(date).getTime();
  if (!Number.isFinite(targetMs)) return "";
  const nowMs = typeof baseTime === "number" ? baseTime : new Date(baseTime).getTime();
  if (!Number.isFinite(nowMs)) return "";

  const diffMs = targetMs - nowMs;
  const abs = Math.abs(diffMs);
  const MIN = 60_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;

  const rtf = new Intl.RelativeTimeFormat(lang || "en", { numeric: "auto" });
  if (abs < MIN) return rtf.format(Math.round(diffMs / 1000), "second");
  if (abs < HOUR) return rtf.format(Math.round(diffMs / MIN), "minute");
  if (abs < DAY) return rtf.format(Math.round(diffMs / HOUR), "hour");
  return rtf.format(Math.round(diffMs / DAY), "day");
}

