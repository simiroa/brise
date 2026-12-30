/**
 * 브리프 히어로의 기온 곡선·강수 막대·비 구간 — 순수 계산(PLAN-2026-11-08-brief-tab W3, D5·D19).
 *
 * 곡선은 **지금부터 앞으로 12시간**이다(2026-11-25 오너 — 예전의 오늘 06~23시 고정 축은 오후에 처음 열면 왼쪽이 비었다). 왼쪽 끝이 지금,
 * 자정을 넘으면 내일 시간(`ahead`)이 이어져 밤에도 가득 찬다. 입력은 `fetchHourlyForecast` 하나(추가 네트워크 없음). 그리기(SVG)는
 * 컴포넌트 몫이고 여기서는 좌표 비율(0..100)·정규화된 높이·구간만 돌려준다 — 테스트가 리터럴 입력→출력으로 고정한다.
 *
 * D19: 막대는 확률이 있으면 확률(%), 없으면 예상 강수량(mm) — 둘을 한 축에 섞지 않는다. 둘 다 없으면 막대가 없다.
 * 비 구간(`wet`)은 곡선과 따로 **오늘** 06~23시로 센다 — 우산 경고와 "일정 N개 영향"이 오늘 일정과 맞춰 보는 값이라서.
 */
import type { HourlyForecast, HourlySlice } from "../lib/weather";
import { isPrecipCode } from "./dayNav";
import type { DayEntry } from "./hooks/useBriefingData";
import { parseHhmm } from "../lib/dateUtils";

/** 곡선이 내다보는 시간. */
export const CURVE_HOURS = 12;
export const GRAPH_W = 100;
export const GRAPH_H = 100;
/** 곡선이 쓰는 세로 구간(위 22%는 라벨 여유, 아래 막대가 자리를 쓰는 만큼은 겹쳐도 된다). */
export const CURVE_TOP = 22;
export const CURVE_BOTTOM = 72;

export function curveY(minC: number, maxC: number, tempC: number): number {
  const span = maxC - minC || 1;
  return CURVE_BOTTOM - ((tempC - minC) / span) * (CURVE_BOTTOM - CURVE_TOP);
}

export interface TempGradientStop {
  /** 0(그래프 위)..1(그래프 아래) — `gradientUnits="userSpaceOnUse"` 의 y1=0..y2=GRAPH_H 기준. */
  offset: number;
  color: string;
}

const TEMP_ANCHORS = [36, 30, 1.5, -1.5, -10, -16] as const;

function mixPct(highVar: string, lowVar: string, pct: number): string {
  const p = Math.round(pct);
  if (p <= 0) return `var(${lowVar})`;
  if (p >= 100) return `var(${highVar})`;
  return `color-mix(in srgb, var(${highVar}) ${p}%, var(${lowVar}))`;
}

/** 기온 한 점의 색 — 0° ±1.5° 경계에서 영상(--hero-temp-warm)↔영하(--hero-temp-cold) 를 섞고,
 *  30→36° 는 더운 쪽(--hero-temp-hot), -10→-16° 는 얼음 쪽(--hero-temp-ice) 으로 밝힌다. */
export function tempColorExpr(tempC: number): string {
  if (tempC >= 36) return "var(--hero-temp-hot)";
  if (tempC > 30) return mixPct("--hero-temp-hot", "--hero-temp-warm", ((tempC - 30) / 6) * 100);
  if (tempC >= 1.5) return "var(--hero-temp-warm)";
  if (tempC > -1.5) return mixPct("--hero-temp-warm", "--hero-temp-cold", ((tempC + 1.5) / 3) * 100);
  if (tempC >= -10) return "var(--hero-temp-cold)";
  if (tempC > -16) return mixPct("--hero-temp-ice", "--hero-temp-cold", ((-10 - tempC) / 6) * 100);
  return "var(--hero-temp-ice)";
}

/** 기온 면의 가장 짙은 곳(곡선 쪽) — 0° 선 쪽으로 옅어져 0 이 된다. */
export const AREA_ALPHA = 0.32;

/**
 * 기온 면 — 곡선과 **0° 선** 사이를 채운다(오너 2026-12-21): 영상 구간은 곡선 아래로, 영하 구간은 곡선 위로 깔린다.
 * 하루 내내 영상이면 0° 선이 그래프 아래 밖이라 바닥까지(옛 모양), 내내 영하면 곡선 위쪽에 걸린다. 0° 를 오가면 위·아래 두 덩어리.
 * baseY: 면이 닫히는 y(0° 선, 0..GRAPH_H 로 자른다) · stops: 면 가림막(mask) 세로 불투명도 멈춤점(y 오름차순).
 */
export function areaFill(minC: number, maxC: number): { baseY: number; stops: { y: number; alpha: number }[] } {
  const flat = maxC - minC < 1e-6;
  const baseY = Math.min(GRAPH_H, Math.max(0, flat ? (minC < 0 ? 0 : GRAPH_H) : curveY(minC, maxC, 0)));
  const stops: { y: number; alpha: number }[] = [];
  if (flat && minC >= 0) return { baseY, stops: [{ y: CURVE_BOTTOM, alpha: AREA_ALPHA }, { y: GRAPH_H, alpha: 0 }] }; // 옛 모양 그대로
  if (baseY > CURVE_TOP) stops.push({ y: 0, alpha: AREA_ALPHA }, { y: CURVE_TOP, alpha: AREA_ALPHA }, { y: baseY, alpha: 0 });
  else stops.push({ y: baseY, alpha: 0 });
  if (baseY < CURVE_BOTTOM) stops.push({ y: CURVE_BOTTOM, alpha: AREA_ALPHA }, { y: GRAPH_H, alpha: AREA_ALPHA });
  else if (baseY < GRAPH_H) stops.push({ y: GRAPH_H, alpha: 0 });
  return { baseY, stops };
}

/** 세로 SVG 그라데이션 멈춤점 — 가로(시간)가 아니라 기온 y 좌표(curveY)로 놓아 0° 를 여러 번 오가도 맞는다. */
export function tempGradientStops(minC: number, maxC: number): TempGradientStop[] {
  if (maxC - minC < 1e-6) {
    const color = tempColorExpr(minC);
    return [
      { offset: 0, color },
      { offset: 1, color },
    ];
  }
  const temps = [maxC, ...TEMP_ANCHORS.filter((a) => a < maxC && a > minC), minC];
  return temps.map((t) => ({
    offset: curveY(minC, maxC, t) / GRAPH_H,
    color: tempColorExpr(t),
  }));
}
/** 비 구간을 세는 오늘의 시각 범위(자는 시간은 뺀다). */
const WET_FIRST_HOUR = 6;
const WET_LAST_HOUR = 23;
/** 이 확률 이상이면 "비 오는 시간". */
export const WET_PCT = 50;
/** 확률이 없을 때 이 강수량(mm/h) 이상이면 "비 오는 시간". */
export const WET_MM = 0.5;
/** mm 막대의 높이 기준 — 이만큼이면 막대가 가득 찬다. */
const MM_FULL = 4;
/** 이보다 낮은 막대는 그리지 않는다(바닥 먼지). */
const BAR_MIN = 0.08;
/** 다음 정시까지 이보다 가까우면(시간) 지금 칸의 막대는 뺀다 — 두 막대가 겹친다. */
const NOW_BAR_MIN_GAP = 0.4;
/** 시각 눈금이 설 수 있는 x 구간 — 왼쪽은 "지금" 글자, 오른쪽은 카드 끝. */
const TICK_X: readonly [number, number] = [12, 96];

export type PrecipBarKind = "pct" | "mm" | "none";

export interface HeroPoint {
  /** 0(지금)..100(곡선 끝). */
  x: number;
  /** 시계의 시(0..23). 첫 점은 지금의 시. */
  hour: number;
  tempC: number;
  /** 막대 높이 0..1 — 그릴 게 없으면 0. */
  bar: number;
  /** 막대의 원값(툴팁용) — `barKind` 가 pct 면 %, mm 면 mm. */
  barRaw: number | null;
}

export interface HeroCurve {
  points: HeroPoint[];
  /** 아래 눈금 — 3시간 단위 정시. */
  ticks: { x: number; hour: number }[];
  barKind: PrecipBarKind;
  minC: number;
  maxC: number;
  /** 지금의 보간 기온(첫 점). */
  nowTempC: number;
  /** 오늘, 지금 이후(진행 중 포함) 첫 비 구간 — 포함 범위 [from, to] 시. 없으면 null. */
  wet: { from: number; to: number } | null;
}

interface Cell {
  /** 지금에서 몇 시간 뒤인가(지난 시간은 음수). */
  off: number;
  hour: number;
  tempC: number;
  pct: number | null;
  mm: number | null;
}

function cellsOf(s: HourlySlice | undefined, now: Date): Cell[] {
  if (!s) return [];
  const base = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes());
  // time 은 기기 벽시계 문자열이다 — Date 로 되돌리지 않고 숫자로 잘라 같은 벽시계끼리 뺀다(weather.ts 규칙).
  return s.time.map((iso, i) => {
    const at = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), Number(iso.slice(11, 13)));
    return { off: (at - base) / 3_600_000, hour: Number(iso.slice(11, 13)), tempC: s.tempC[i], pct: s.precipPct?.[i] ?? null, mm: s.precipMm?.[i] ?? null };
  });
}

function barKindOf(cells: readonly { pct: number | null; mm: number | null }[]): PrecipBarKind {
  if (cells.some((c) => c.pct !== null)) return "pct";
  if (cells.some((c) => c.mm !== null)) return "mm";
  return "none";
}

const rawOf = (c: { pct: number | null; mm: number | null }, kind: PrecipBarKind): number | null => (kind === "pct" ? c.pct : kind === "mm" ? c.mm : null);

function barOf(raw: number | null, kind: PrecipBarKind): number {
  if (raw === null) return 0;
  const n = kind === "pct" ? raw / 100 : Math.min(raw / MM_FULL, 1);
  return n >= BAR_MIN ? Math.min(n, 1) : 0;
}

/** 오늘 06~23시 안에서, 지금 이후(진행 중 포함) 첫 비 구간. */
function todayWet(forecast: HourlyForecast, now: Date): HeroCurve["wet"] {
  const rows: { hour: number; code: number; pct: number | null; mm: number | null }[] = [];
  for (const s of [forecast.earlier, forecast]) {
    s?.time.forEach((iso, i) => {
      const hour = Number(iso.slice(11, 13));
      if (!Number.isFinite(hour) || hour < WET_FIRST_HOUR || hour > WET_LAST_HOUR) return;
      rows.push({ hour, code: s.weatherCode[i], pct: s.precipPct?.[i] ?? null, mm: s.precipMm?.[i] ?? null });
    });
  }
  const kind = barKindOf(rows);
  const isWet = (r: (typeof rows)[number]) => {
    if (isPrecipCode(r.code)) return true;
    const v = rawOf(r, kind);
    if (v === null) return false;
    return kind === "pct" ? v >= WET_PCT : kind === "mm" ? v >= WET_MM : false;
  };
  const nowHour = now.getHours();
  for (let k = 0; k < rows.length; k++) {
    if (!isWet(rows[k])) continue;
    let end = k;
    while (end + 1 < rows.length && isWet(rows[end + 1]) && rows[end + 1].hour === rows[end].hour + 1) end++;
    if (rows[end].hour >= nowHour) return { from: rows[k].hour, to: rows[end].hour };
    k = end;
  }
  return null;
}

export function buildHeroCurve(forecast: HourlyForecast | null, now: Date): HeroCurve | null {
  if (!forecast) return null;
  const all = [...cellsOf(forecast.earlier, now), ...cellsOf(forecast, now), ...cellsOf(forecast.ahead, now)].sort((a, b) => a.off - b.off);
  const next = all.filter((c) => c.off > 0 && c.off <= CURVE_HOURS);
  if (next.length < 2) return null; // 앞으로가 두 점도 안 되면 곡선이 아니다 — 호출자가 그래프를 숨긴다
  // 지금의 기온 = 방금 지난 정시와 다음 정시 사이. 지난 정시가 없으면(방금 처음 받은 응답) 다음 값을 왼쪽 끝까지 편다 — 왼쪽이 비지 않게.
  const prev = all.filter((c) => c.off <= 0 && c.off > -1.01).pop() ?? null;
  const nowTempC = prev ? prev.tempC + ((next[0].tempC - prev.tempC) * -prev.off) / (next[0].off - prev.off) : next[0].tempC;

  const barKind = barKindOf(prev ? [prev, ...next] : next);
  const span = next[next.length - 1].off; // 늘 오른쪽 끝까지 찬다
  const nowRaw = prev && next[0].off >= NOW_BAR_MIN_GAP ? rawOf(prev, barKind) : null;
  const points: HeroPoint[] = [
    { x: 0, hour: now.getHours(), tempC: nowTempC, bar: barOf(nowRaw, barKind), barRaw: nowRaw },
    ...next.map((c) => {
      const raw = rawOf(c, barKind);
      return { x: (c.off / span) * 100, hour: c.hour, tempC: c.tempC, bar: barOf(raw, barKind), barRaw: raw };
    }),
  ];
  const ticks = points.slice(1).filter((q) => q.hour % 3 === 0 && q.x >= TICK_X[0] && q.x <= TICK_X[1]).map(({ x, hour }) => ({ x, hour }));
  const temps = points.map((q) => q.tempC);
  return { points, ticks, barKind, minC: Math.min(...temps), maxC: Math.max(...temps), nowTempC, wet: todayWet(forecast, now) };
}

/**
 * 비 구간과 겹치는 오늘의 일정 수 — 우산 경고의 "일정 N개 중 M개 영향". 시각이 있는 일정(kind "event")만 센다
 * (종일·반복 일정 배경 띠는 비가 와도 같다). 끝이 없으면 한 시간짜리로 본다.
 */
export function eventsAffectedByRain(
  entries: readonly DayEntry[],
  wet: { from: number; to: number } | null,
): { total: number; affected: number } {
  const timed = entries.filter((e) => e.kind === "event" && e.start !== null);
  if (!wet) return { total: timed.length, affected: 0 };
  const w0 = wet.from * 60;
  const w1 = (wet.to + 1) * 60;
  const affected = timed.filter((e) => {
    const s = parseHhmm(e.start) ?? NaN; // 형식이 깨진 시각은 겹침에 안 센다
    const t = e.end ? Math.max(parseHhmm(e.end) ?? NaN, s + 1) : s + 60;
    return s < w1 && t > w0;
  }).length;
  return { total: timed.length, affected };
}
