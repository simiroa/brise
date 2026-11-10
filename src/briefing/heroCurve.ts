/**
 * 브리프 히어로의 오늘 기온 곡선·강수 막대·비 구간 — 순수 계산(PLAN-2026-11-08-brief-tab W3, D5·D19).
 *
 * 입력은 `fetchHourlyForecast` 가 주는 오늘의 시간별 예보뿐이다(추가 네트워크 없음). 그리기(SVG)는 컴포넌트 몫이고
 * 여기서는 좌표 비율(0..100)·정규화된 높이·구간만 돌려준다 — 테스트가 리터럴 입력→출력으로 고정한다.
 *
 * D19: 막대는 확률이 있으면 확률(%), 없으면 예상 강수량(mm) — 둘을 한 축에 섞지 않는다. 둘 다 없으면 막대가 없다.
 */
import type { HourlyForecast } from "../lib/weather";
import { isPrecipCode } from "./dayNav";
import type { DayEntry } from "./hooks/useBriefingData";

/** 곡선이 다루는 시각 범위(자는 시간은 뺀다) — x = (시 − 6) / 17 × 100. */
export const CURVE_FIRST_HOUR = 6;
export const CURVE_LAST_HOUR = 23;
/** 이 확률 이상이면 "비 오는 시간". */
export const WET_PCT = 50;
/** 확률이 없을 때 이 강수량(mm/h) 이상이면 "비 오는 시간". */
export const WET_MM = 0.5;
/** mm 막대의 높이 기준 — 이만큼이면 막대가 가득 찬다. */
const MM_FULL = 4;
/** 이보다 낮은 막대는 그리지 않는다(바닥 먼지). */
const BAR_MIN = 0.08;

export type PrecipBarKind = "pct" | "mm" | "none";

export interface HeroCurve {
  hours: number[];
  tempC: number[];
  /** 막대 높이 0..1 — 그릴 게 없는 시간은 0. */
  bars: number[];
  /** 막대의 원값(툴팁용) — `barKind` 가 pct 면 %, mm 면 mm. */
  barRaw: Array<number | null>;
  barKind: PrecipBarKind;
  minC: number;
  maxC: number;
  /** 지금의 x(0..100). 곡선 범위 밖이면 null. */
  nowX: number | null;
  /** 지금의 보간 기온. */
  nowTempC: number | null;
  /** 이 x(0..100) 왼쪽은 지나간 시간 — 그래프가 흑백으로 그린다. 곡선 범위 밖이면 0(전부 앞으로) 또는 100(전부 지남). */
  pastX: number;
  /** 지금 이후(진행 중 포함) 첫 비 구간 — 포함 범위 [from, to] 시. 없으면 null. */
  wet: { from: number; to: number } | null;
}

export const xOfHour = (hour: number): number => ((hour - CURVE_FIRST_HOUR) / (CURVE_LAST_HOUR - CURVE_FIRST_HOUR)) * 100;

const hourOf = (iso: string): number => Number(iso.slice(11, 13));

function barKindOf(h: HourlyForecast): PrecipBarKind {
  if (h.precipPct?.some((v) => v !== null && v !== undefined)) return "pct";
  if (h.precipMm?.some((v) => v !== null && v !== undefined)) return "mm";
  return "none";
}

export function buildHeroCurve(forecast: HourlyForecast | null, now: Date): HeroCurve | null {
  if (!forecast) return null;
  // 지나간 오늘 시간(앞서 받아 둔 예보, weather.rememberTodayHours) + 지금부터의 예보를 한 줄로 — 지나간 쪽은 그래프가 흑백으로 그린다.
  const e = forecast.earlier;
  const hourly: HourlyForecast = e
    ? {
        time: [...e.time, ...forecast.time],
        tempC: [...e.tempC, ...forecast.tempC],
        weatherCode: [...e.weatherCode, ...forecast.weatherCode],
        precipPct: [...e.precipPct, ...forecast.precipPct],
        precipMm: [...e.precipMm, ...forecast.precipMm],
        fetchedAt: forecast.fetchedAt,
      }
    : forecast;
  const hours: number[] = [];
  const tempC: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < hourly.time.length; i++) {
    const h = hourOf(hourly.time[i]);
    if (!Number.isFinite(h) || h < CURVE_FIRST_HOUR || h > CURVE_LAST_HOUR) continue;
    hours.push(h);
    tempC.push(hourly.tempC[i]);
    idx.push(i);
  }
  if (hours.length < 2) return null; // 점 하나로는 곡선이 아니다 — 호출자가 그래프를 숨긴다

  const barKind = barKindOf(hourly);
  const barRaw: Array<number | null> = idx.map((i) =>
    barKind === "pct" ? (hourly.precipPct?.[i] ?? null) : barKind === "mm" ? (hourly.precipMm?.[i] ?? null) : null,
  );
  const bars = barRaw.map((v) => {
    if (v === null) return 0;
    const n = barKind === "pct" ? v / 100 : Math.min(v / MM_FULL, 1);
    return n >= BAR_MIN ? Math.min(n, 1) : 0;
  });

  const wetAt = idx.map((i, k) => {
    if (isPrecipCode(hourly.weatherCode[i])) return true;
    const v = barRaw[k];
    if (v === null) return false;
    return barKind === "pct" ? v >= WET_PCT : barKind === "mm" ? v >= WET_MM : false;
  });
  const nowHour = now.getHours();
  let wet: HeroCurve["wet"] = null;
  for (let k = 0; k < hours.length && !wet; k++) {
    if (!wetAt[k]) continue;
    let end = k;
    while (end + 1 < hours.length && wetAt[end + 1] && hours[end + 1] === hours[end] + 1) end++;
    if (hours[end] >= nowHour) wet = { from: hours[k], to: hours[end] };
    k = end;
  }

  const nowF = now.getHours() + now.getMinutes() / 60;
  let nowX: number | null = null;
  let nowTempC: number | null = null;
  if (nowF >= hours[0] && nowF <= hours[hours.length - 1]) {
    nowX = xOfHour(nowF);
    for (let k = 0; k < hours.length - 1; k++) {
      if (nowF >= hours[k] && nowF <= hours[k + 1]) {
        const span = hours[k + 1] - hours[k] || 1;
        nowTempC = tempC[k] + ((tempC[k + 1] - tempC[k]) * (nowF - hours[k])) / span;
        break;
      }
    }
  }

  const pastX = Math.min(100, Math.max(0, xOfHour(nowF)));
  return { hours, tempC, bars, barRaw, barKind, minC: Math.min(...tempC), maxC: Math.max(...tempC), nowX, nowTempC, pastX, wet };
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
  const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const affected = timed.filter((e) => {
    const s = mins(e.start!);
    const t = e.end ? Math.max(mins(e.end), s + 1) : s + 60;
    return s < w1 && t > w0;
  }).length;
  return { total: timed.length, affected };
}
