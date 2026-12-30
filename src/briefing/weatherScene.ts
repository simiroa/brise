/**
 * 날씨 장면 판정 한 곳(PLAN-2026-11-21-weather-scene) — 히어로 아이콘(WeatherGlyph)과 카드 전체 하늘(WeatherSky)이 같은 Scene 을 읽는다.
 * 1단계 축: 시간대 · 구름량 · 강수 종류 · 번개. 2단계: 강수 강도·소나기 · 바람 · 기온 특수.
 * 분류는 `weatherKind` 하나를 그대로 쓴다(두 번째 분류 금지). 3단계(달 위상·일출몰·무지개·안개·UV)는 Input 에 선택 필드를,
 * Scene 에 필드를 더하기만 한다 — 기존 필드의 뜻은 바뀌지 않는다.
 */
import { isNightAt, weatherKind, type WeatherKind } from "./weatherIcons";
import { moonPhase } from "./moonPhase";

export type TimeOfDay = "dawn" | "day" | "golden" | "dusk" | "night";
export type Precip = "rain" | "sleet" | "snow" | "hail" | "none";
export type Intensity = "none" | "light" | "moderate" | "heavy";
export type Wind = "calm" | "breeze" | "strong";
export type Special = "none" | "tropicalNight" | "heatwave" | "coldwave" | "crispNight";

export interface Scene {
  kind: WeatherKind;
  timeOfDay: TimeOfDay;
  /** isNightAt 그대로 — 아이콘의 달/해 선택이 이것을 읽는다(dawn·dusk 도 해가 없는 쪽이면 true). */
  night: boolean;
  /** 0 맑음 … 4 두꺼운 구름(비·눈·뇌우는 3~4). */
  cloud: 0 | 1 | 2 | 3 | 4;
  precip: Precip;
  /** 강수 강도 — WMO 세부 코드, 시간당 강수량(mm)이 있으면 그것이 이긴다(비·진눈깨비 0.5/4mm, 눈 0.3/2mm). 강수 없으면 "none". */
  intensity: Intensity;
  /** intensity === "heavy" (입자 예산 40이 이것을 본다). */
  heavy: boolean;
  /** 소나기류(80~82·85·86) — 몰아쳤다 잦아드는 주기로 그린다. */
  showers: boolean;
  thunder: boolean;
  wind: Wind;
  /** 기온 특수 하나(우선순위 coldwave > heatwave > tropicalNight > crispNight). 강수 장면에서는 공기색만 얹는다(WeatherSky). */
  special: Special;
  /** 달 위상 0 삭 · 2 상현 · 4 보름 · 6 하현 (날짜로 계산, date 가 없으면 null). */
  moon: number | null;
  /** 노을 — golden·dusk 이고 구름 ≤1, 강수 없음(위쪽 주황→분홍 띠). */
  sunset: boolean;
  /** 비 갠 뒤 — 최근 3시간 안에 비가 왔고 지금은 해가 있는 낮, 구름 ≤2, 강수 없음(옅은 무지개 호). */
  rainbow: boolean;
  /** 짙은 안개 — 안개 코드 & 습도 ≥95. */
  denseFog: boolean;
  /** 자외선 강함 — UV ≥8 & 맑은 낮(햇빛 번짐 크게). */
  glare: boolean;
  /** 계절 장식(한국) — 봄 3/25~4월 꽃잎, 가을 10/10~11월 낙엽. 마르고 바람이 강하지 않은 낮에만(강수가 우선). */
  season: "spring" | "autumn" | null;
  /** 그 겨울 첫눈이 오는 날(1회성 특별 연출) — 판정은 호출부(firstSnow.ts, 기기 저장), 눈이 올 때만 true. */
  firstSnow: boolean;
}

export interface SceneInput {
  code: number;
  /** 하루 중 분(0..1439). */
  minute: number;
  /** 일출·일몰(분) — 없으면 isNightAt 기본 6~18시. 3단계가 위경도로 계산해 넣는다. */
  sunriseMin?: number | null;
  sunsetMin?: number | null;
  /** 현재 풍속(m/s) · 지금 시간 강수량(mm) · 현재 기온 · 오늘 최고/최저 — 없으면 해당 축은 중립. */
  windMs?: number | null;
  precipMm?: number | null;
  tempC?: number | null;
  tempMaxC?: number | null;
  tempMinC?: number | null;
  /** 3단계 — 날짜(달 위상) · 습도(%) · 자외선 지수 · 구름량(0~100 %, met.no cloud_area_fraction) · 최근 3시간 안 강수 여부. */
  date?: Date | null;
  humidityPct?: number | null;
  uvIndex?: number | null;
  cloudPct?: number | null;
  recentRain?: boolean;
  firstSnow?: boolean;
}

const EDGE = 40; // 일출·일몰 앞뒤 분

/** dawn = 일출 -40~+40분, golden = 일몰 전 40분, dusk = 일몰 후 40분. 나머지는 낮/밤. */
export function timeOfDayAt(minute: number, sunriseMin?: number | null, sunsetMin?: number | null): TimeOfDay {
  const rise = sunriseMin ?? 360;
  const set = sunsetMin ?? 1080;
  const since = (from: number) => (((minute - from) % 1440) + 1440) % 1440; // 자정을 넘는 일출·일몰도 같은 식으로
  if (since(rise - EDGE) < EDGE * 2) return "dawn";
  if (since(set - EDGE) < EDGE) return "golden";
  if (since(set) < EDGE) return "dusk";
  return isNightAt(minute, rise, set) ? "night" : "day";
}

function precipOf(code: number): Precip {
  if (code === 96 || code === 99) return "hail";
  if (code === 56 || code === 57 || code === 66 || code === 67) return "sleet"; // 어는 비·어는 이슬비
  const kind = weatherKind(code);
  if (kind === "snow") return "snow";
  if (kind === "rain" || kind === "heavy" || code === 95) return "rain";
  return "none";
}

function cloudOf(kind: WeatherKind, code: number): Scene["cloud"] {
  switch (kind) {
    case "clear": return 0;
    case "partly": return code === 1 ? 1 : 2;
    case "overcast": return 4;
    case "fog": return 3;
    case "rain": case "snow": case "heavy": case "thunder": return 4; // 비·눈이 오면 하늘은 흐리다(2026-11-25 오너)
    default: return 2;
  }
}

/** 코드 → 강도. 51·61·80·71·85 약 / 55·65·82·75·86·96·99 강 / 나머지 보통. */
function intensityOf(code: number): Intensity {
  if (code === 51 || code === 61 || code === 80 || code === 71 || code === 85) return "light";
  if (code === 55 || code === 65 || code === 82 || code === 75 || code === 86 || code === 96 || code === 99) return "heavy";
  return "moderate";
}

function intensityFromMm(mm: number, snow: boolean): Intensity {
  const [lo, hi] = snow ? [0.3, 2] : [0.5, 4];
  return mm < lo ? "light" : mm < hi ? "moderate" : "heavy";
}

const WIND_BREEZE = 3;
const WIND_STRONG = 8;
const windOf = (ms: number | null | undefined): Wind => (ms == null ? "calm" : ms >= WIND_STRONG ? "strong" : ms >= WIND_BREEZE ? "breeze" : "calm");

function specialOf(night: boolean, cloud: number, i: SceneInput): Special {
  if (i.tempMinC != null && i.tempMinC <= -12) return "coldwave";
  if (!night && i.tempMaxC != null && i.tempMaxC >= 33) return "heatwave";
  if (night && i.tempC != null && i.tempC >= 25) return "tropicalNight";
  if (night && i.tempC != null && i.tempC < 0 && cloud === 0) return "crispNight";
  return "none";
}

/** 구름량 % → 0~4. 값이 있으면 WMO 추정보다 우선하되, 강수(4)·안개(3) 장면의 최소 구름은 지킨다. */
function cloudFromPct(pct: number): Scene["cloud"] {
  return pct < 10 ? 0 : pct < 30 ? 1 : pct < 60 ? 2 : pct < 85 ? 3 : 4;
}

/** 이 코드가 젖은 날씨(비·눈·진눈깨비·우박)인가 — 비 갠 뒤 판정이 지나간 시간 코드에 쓴다. */
export const isWetCode = (code: number): boolean => precipOf(code) !== "none";

/** 한국 계절 장식 — 날짜만 본다(날씨·바람 조건은 weatherScene 이 건다). */
export function seasonAt(d: Date): Scene["season"] {
  const [m, day] = [d.getMonth() + 1, d.getDate()];
  if ((m === 3 && day >= 25) || m === 4) return "spring";
  if ((m === 10 && day >= 10) || m === 11) return "autumn";
  return null;
}

export function weatherScene(i: SceneInput): Scene {
  const { code, minute, sunriseMin, sunsetMin } = i;
  const kind = weatherKind(code);
  const precip = precipOf(code);
  const night = isNightAt(minute, sunriseMin, sunsetMin);
  let cloud = cloudOf(kind, code);
  if (i.cloudPct != null && Number.isFinite(i.cloudPct)) {
    const floor = precip !== "none" ? 4 : kind === "fog" ? 3 : 0;
    cloud = Math.max(floor, cloudFromPct(i.cloudPct)) as Scene["cloud"];
  }
  const tod = timeOfDayAt(minute, sunriseMin, sunsetMin);
  let intensity: Intensity = precip === "none" ? "none" : intensityOf(code);
  // 우박·뇌우는 mm 로 낮추지 않는다. 0mm 는 "값 없음"과 같이 코드대로(met.no 가 0 을 채워 보내는 경우가 있다).
  if (precip !== "none" && precip !== "hail" && kind !== "thunder" && i.precipMm != null && i.precipMm > 0) {
    intensity = intensityFromMm(i.precipMm, precip === "snow");
  }
  return {
    kind,
    timeOfDay: tod,
    night,
    cloud,
    precip,
    intensity,
    heavy: intensity === "heavy",
    showers: (code >= 80 && code <= 82) || code === 85 || code === 86,
    thunder: kind === "thunder",
    wind: windOf(i.windMs),
    special: specialOf(night, cloud, i),
    moon: i.date ? moonPhase(i.date) : null,
    sunset: (tod === "golden" || tod === "dusk") && cloud <= 1 && precip === "none",
    rainbow: !!i.recentRain && !night && cloud <= 2 && precip === "none",
    denseFog: kind === "fog" && (i.humidityPct ?? 0) >= 95,
    glare: !night && kind === "clear" && (i.uvIndex ?? 0) >= 8,
    season: i.date && precip === "none" && !night && windOf(i.windMs) !== "strong" ? seasonAt(i.date) : null,
    firstSnow: precip === "snow" && !!i.firstSnow,
  };
}

/** 하늘이 보이는 밤 — 구름 조금(2)까지(2026-11-25 오너). 별과 별똥별은 여기서만. */
export const isOpenNight = (s: Scene): boolean => s.precip === "none" && s.night && s.cloud <= 2;

/** 장면이 달라졌는지 비교하는 키 — 교차 페이드·리마운트가 이것을 본다. */
export function sceneKey(s: Scene): string {
  return `${s.kind}|${s.timeOfDay}|${s.cloud}|${s.precip}|${s.intensity}|${s.showers ? 1 : 0}|${s.thunder ? 1 : 0}|${s.wind}|${s.special}|${s.moon}|${s.sunset ? 1 : 0}|${s.rainbow ? 1 : 0}|${s.denseFog ? 1 : 0}|${s.glare ? 1 : 0}|${s.season}|${s.firstSnow ? 1 : 0}`;
}
