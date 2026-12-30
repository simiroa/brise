/**
 * 브리프 히어로(K3) — PLAN-2026-11-08-brief-tab W3, D5·D6·D19. 옛 머리줄(`HeaderRow`)을 대신한다.
 *
 * 한 덩어리: [날짜 위 / 시각] [지역 위 / 날씨(아이콘·기온·상태·최고/최저)] [작은 기온 곡선 + 강수 막대 + 지금 점],
 * 아래 줄에 오늘의 한 문장(`QuoteLine`)과 한 줄 인사, 비 오는 날만 우산 경고.
 * 히어로에 "다음 일정" 줄·일출·일몰·체감·습도는 넣지 않는다(D5) — 일정은 아래 타임라인이 말한다.
 *
 * 위치(D6): 지역 기능이 켜져 있고 기본 위치를 사용자가 직접 정했을 때만(`useRegionReady`) 날씨 카드를 그린다 — 공장 기본 위치(서울)의
 * 예보를 "여기 날씨"처럼 보이면 거짓말이다. 그 밖에는 날씨 칸 전체가 빠지고 설정으로 가는 조용한 한마디만 남는다(시각·날짜는 위치와 무관).
 * 지역 이름은 역지오코딩(`usePlaceName`)으로 얻고, 못 얻으면 이름 줄만 빠진다.
 *
 * 하늘: 날씨가 보일 때만 히어로 배경이 태양고도·날씨 코드의 하늘 그라데이션(`skyStyle`)이다 — 날씨가 없으면 하늘도 없다(삭제된 헤더 날씨 박스 때부터의 규칙).
 */
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { t } from "../i18n/t";
import { useSettingsStore } from "../stores/settings";
import { skyStyle } from "../lib/skyGradient";
import { heroSkyStyle } from "./heroSkyStyle";
import { weatherTempColorVar } from "../lib/weather";
import { usePlaceName } from "../components/home/usePlaceName";
import { hhmm } from "./clockInfo";
import { resolveBriefingLocation, useBriefingWeather, useDaySchedule, useNow, type BriefingWeather } from "./hooks/useBriefingData";
import { useRegionReady } from "./hooks/useRegionReady";
import { openBriefingSettings } from "./openSettings";
import { weatherVisual } from "./weatherIcons";
import { isWetCode, weatherScene, type Scene } from "./weatherScene";
import { sunTimes } from "../lib/sunTimes";
import { firstSnowToday } from "./firstSnow";
import { areaFill, buildHeroCurve, curveY, eventsAffectedByRain, GRAPH_H, GRAPH_W, tempColorExpr, tempGradientStops, type HeroCurve } from "./heroCurve";
import { QuoteLine } from "./QuoteLine";
import { useBriefBlockOn } from "./blocks";
import { WeatherGlyph } from "./WeatherGlyph";
import { WeatherSky } from "./WeatherSky";
import { useCloudVariant } from "./cloudVariant";
import { NO_TAP, type SkyTap } from "./skyBursts";
import { pickTap } from "./SkyTapFx";
import { WindowBreath, type BreathHandle } from "./WindowBreath";
import { breathOn, HOLD_MS, MOVE_PX, pressKind } from "./breathPress";
import { safeSetPointerCapture, usePrefersReducedMotion } from "../lib/ui";
import type { SkyStyle } from "../lib/skyGradient";
import { isoLocal } from "../lib/dateUtils";

const BAR_MAX_H = 30;
const BAR_W = 3.2;
/** 꼭짓점 글자가 카드 밖으로 안 나가게 — 가운데 정렬이라 양 끝에서 안으로 당긴다. */
const inX = (x: number) => Math.min(96, Math.max(5, x));

function HeroGraph({ curve, wetLabel }: { curve: HeroCurve; wetLabel: string | null }) {
  const gid = useId();
  const { points } = curve;
  const max = points.find((q) => q.tempC === curve.maxC)!;
  const min = points.find((q) => q.tempC === curve.minC)!;
  const peaks = curve.maxC - curve.minC < 1 ? [] : [max, min]; // 내내 같은 기온이면 꼭짓점이 없다
  const line = points.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(2)} ${curveY(curve.minC, curve.maxC, q.tempC).toFixed(2)}`).join(" ");
  const stops = tempGradientStops(curve.minC, curve.maxC);
  const fill = areaFill(curve.minC, curve.maxC);
  const barKindLabel = curve.barKind === "pct" ? t("briefing.hero_bar_pct") : curve.barKind === "mm" ? t("briefing.hero_bar_mm") : "";
  const label = t("briefing.hero_graph_aria", { min: Math.round(curve.minC), max: Math.round(curve.maxC) }) + (wetLabel ? ` · ${wetLabel}` : "");
  return (
    <div className="brf-hero-graph" role="img" aria-label={label} data-testid="brf-hero-graph" data-bar-kind={curve.barKind}>
      <div className="brf-hero-plot">
        <svg viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`} preserveAspectRatio="none" aria-hidden>
          {/* 비 구간 띠는 뺐다(오너 2026-11-21 — 하늘 장면 위에서 박스로 읽힘). 비 시간은 막대·우산 경고·aria 가 말한다. */}
          <defs>
            <linearGradient id={`${gid}-temp`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={GRAPH_H}>
              {stops.map((s, i) => (
                <stop key={i} offset={`${(s.offset * 100).toFixed(2)}%`} stopColor={s.color} />
              ))}
            </linearGradient>
            {/* 면은 아래로 갈수록 투명 — 색은 위 기온 그라데이션, 투명은 마스크로(오너 2026-11-09 "선 없는 면 그래프") */}
            <linearGradient id={`${gid}-mask-grad`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={GRAPH_H}>
              {fill.stops.map((s, i) => (
                <stop key={i} offset={`${(s.y / GRAPH_H) * 100}%`} className="brf-hero-mask-stop" style={{ stopOpacity: s.alpha }} />
              ))}
            </linearGradient>
            <mask id={`${gid}-area-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width={GRAPH_W} height={GRAPH_H}>
              <rect x="0" y="0" width={GRAPH_W} height={GRAPH_H} fill={`url(#${gid}-mask-grad)`} />
            </mask>
          </defs>
          {points.map((q) =>
            q.bar > 0 ? (
              <rect
                key={q.x}
                className="brf-hero-bar"
                x={Math.min(GRAPH_W - BAR_W, Math.max(0, q.x - BAR_W / 2))}
                width={BAR_W}
                y={GRAPH_H - q.bar * BAR_MAX_H}
                height={q.bar * BAR_MAX_H}
                data-testid="brf-hero-bar"
              >
                <title>
                  {q.hour}
                  {t("briefing.hero_hour_suffix")} · {q.barRaw}
                  {curve.barKind === "pct" ? "%" : "mm"}
                </title>
              </rect>
            ) : null,
          )}
          <path className="brf-hero-area" fill={`url(#${gid}-temp)`} mask={`url(#${gid}-area-mask)`} d={`${line} L100 ${fill.baseY} L0 ${fill.baseY}Z`} />
          <path className="brf-hero-line" stroke={`url(#${gid}-temp)`} d={line} vectorEffect="non-scaling-stroke" />
        </svg>
        {/* 최고·최저는 곡선의 꼭짓점·바닥점 위에 — 따로 축을 두지 않는다 */}
        {peaks.map((q) => (
          <span key={q.x} className="brf-hero-peak" style={{ left: `${inX(q.x)}%`, top: `${curveY(curve.minC, curve.maxC, q.tempC)}%` }} aria-hidden>
            {Math.round(q.tempC)}°
          </span>
        ))}
        <i
          className="brf-hero-now"
          data-testid="brf-hero-now"
          style={{ left: 0, top: `${curveY(curve.minC, curve.maxC, curve.nowTempC)}%`, ["--hero-now-color" as string]: tempColorExpr(curve.nowTempC) }}
          aria-hidden
        />
      </div>
      <div className="brf-hero-axis" aria-hidden>
        <span className="brf-hero-axis-now">{t("briefing.hero_now")}</span>
        {curve.ticks.map(({ x, hour }) => (
          <span key={x} style={{ left: `${x}%` }}>
            {hour}
            {t("briefing.hero_hour_suffix")}
          </span>
        ))}
      </div>
      {barKindLabel && <span className="brf-sr">{barKindLabel}</span>}
    </div>
  );
}

function wetLabelOf(wet: HeroCurve["wet"]): string | null {
  if (!wet) return null;
  return wet.from === wet.to
    ? t("briefing.hero_rain_at", { hour: wet.from })
    : t("briefing.hero_rain_window", { from: wet.from, to: wet.to });
}

/** 날씨가 있을 때의 가운데·오른쪽 칸 — 지역 줄 + 지금 날씨 + 곡선. */
export function HeroWeather({ data, now, place, scene }: { data: BriefingWeather; now: Date; place: string | null; scene: Scene }) {
  const today = isoLocal(now);
  const i = data.daily?.time.indexOf(today) ?? -1;
  const max = i >= 0 ? data.daily!.tempMaxC[i] : undefined;
  const min = i >= 0 ? data.daily!.tempMinC[i] : undefined;
  const visual = weatherVisual(data.now!.weatherCode, scene.night, max);
  const curve = useMemo(() => buildHeroCurve(data.hourly, now), [data.hourly, now.getHours(), now.getMinutes()]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="brf-hero-wx" data-testid="brf-hero-wx">
        {place && (
          <span className="brf-hero-place" data-testid="brf-hero-place">
            {place}
          </span>
        )}
        <div className="brf-hero-now-row">
          <WeatherGlyph scene={scene} className="brf-hero-icon" />
          <span className="brf-hero-temp" key={Math.round(data.now!.tempC)}>
            {Math.round(data.now!.tempC)}°
          </span>
          <span className="brf-hero-cond">
            <span>{t(visual.labelKey)}</span>
            {max !== undefined && min !== undefined && (
              <span className="brf-hero-range" aria-label={t("briefing.weather_range_aria", { max: Math.round(max), min: Math.round(min) })}>
                <span style={{ color: weatherTempColorVar(max, min) }}>{Math.round(max)}°</span>
                <span className="brf-muted">/{Math.round(min)}°</span>
              </span>
            )}
          </span>
        </div>
      </div>
      {curve && <HeroGraph curve={curve} wetLabel={wetLabelOf(curve.wet)} />}
    </>
  );
}

/** 탭이 가려지면 히어로 애니메이션을 멈춘다(CSS 가 data-paused 를 본다). */
function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return hidden;
}

/** 최근 3시간 안에 비·눈이 왔나 — 오늘 이미 지나간 시간(`hourly.earlier`, rememberTodayHours)만 본다. 앱을 막 연 날은 기록이 없어 false(만들어내지 않는다). */
export function rainedRecently(earlier: NonNullable<BriefingWeather["hourly"]>["earlier"], now: Date): boolean {
  if (!earlier) return false;
  const day = isoLocal(now);
  const h = now.getHours();
  return earlier.time.some((k, i) => {
    const hh = Number(k.slice(11, 13));
    return k.startsWith(day) && hh >= h - 3 && hh < h && (isWetCode(earlier.weatherCode[i]) || (earlier.precipMm[i] ?? 0) >= 0.3);
  });
}

/** 히어로 장면 입력 한 곳 — 지금 날씨 + 오늘 최고/최저 + 위치(일출·일몰) + 지나간 시간. 하네스 장면 격자도 같은 길을 탄다. */
export function heroScene(wnow: NonNullable<BriefingWeather["now"]>, data: Pick<BriefingWeather, "daily" | "hourly">, now: Date, loc?: { lat: number; lng: number } | null, opts?: { firstSnow?: boolean }): Scene {
  const { daily } = data;
  const i = daily?.time.indexOf(isoLocal(now)) ?? -1;
  const sun = loc ? sunTimes(now, loc.lat, loc.lng) : null; // 일출·일몰 한 출처 = lib/sunTimes
  const mins = (d: Date) => d.getHours() * 60 + d.getMinutes();
  return weatherScene({
    code: wnow.weatherCode,
    minute: mins(now),
    sunriseMin: sun ? mins(sun.sunrise) : null,
    sunsetMin: sun ? mins(sun.sunset) : null,
    windMs: wnow.windMs,
    precipMm: wnow.precipMm,
    tempC: wnow.tempC,
    tempMaxC: i >= 0 ? daily!.tempMaxC[i] : null,
    tempMinC: i >= 0 ? daily!.tempMinC[i] : null,
    date: now,
    humidityPct: wnow.humidityPct,
    uvIndex: wnow.uvIndex,
    cloudPct: wnow.cloudPct,
    recentRain: rainedRecently(data.hourly?.earlier, now),
    firstSnow: opts?.firstSnow,
  });
}

/**
 * 히어로 카드 틀 — 날씨 하늘(WeatherSky)이 카드 전체 첫 자식. 하네스 장면 격자(.eval/brief-harness/scenes)도 이 틀을 그대로 쓴다.
 * 왼쪽 = 날짜·시각 + 날씨(children) + 그래프(+ 우산 경고), 아래 = 한마디(오너 2026-11-09) — 문장이 길어도 히어로 높이가 늘지 않는다(줄 수 상한).
 */
/** 그래프 위치 시안 — 오너가 고르기 전에는 지정하지 않는다(= 지금 모양). */
export type HeroGraphVariant = "fill" | "horizon";

/** 포인터 아래가 버튼·링크·입력이면 입김도 닦기도 끼지 않는다(클릭 처리와 같은 목록). */
const CONTROL = "button, a, input, textarea, [role='button']";
/** 글자 — 이 위에서 시작한 끌기는 글자 선택이 가져간다(닦기 아님). */
const TEXT = ".brf-hero-date, .brf-hero-clock, .brf-hero-place, .brf-hero-cond, .brf-hero-temp, .brf-quote-text, .brf-hero-alert";

interface Press {
  id: number;
  x: number;
  y: number;
  lastX: number;
  lastY: number;
  at: number;
  onText: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** 이 누름이 이미 입김·닦기가 되었다 — 뒤따르는 click 은 삼킨다. */
  used: "breath" | "rub" | null;
}

export function HeroFrame({ now, hidden, sky, scene, tempC, alert, foot, children }: { now: Date; hidden: boolean; sky: SkyStyle | null; scene: Scene | null; tempC?: number | null; alert?: ReactNode; foot?: ReactNode; children: ReactNode }) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const date = new Intl.DateTimeFormat(uiLang || "en", { month: "long", day: "numeric", weekday: "long" }).format(now);
  const [cloudVariant, shiftClouds] = useCloudVariant();
  const phraseOn = useBriefBlockOn("hero_phrase");
  const [tap, setTap] = useState<SkyTap>(NO_TAP);
  const reduced = usePrefersReducedMotion();
  const breath = !!scene && breathOn(tempC, reduced); // 추울 때만, 모션 줄이기면 없음 — 규칙은 breathPress.ts
  const breathRef = useRef<BreathHandle>(null);
  const press = useRef<Press | null>(null);
  const swallowClick = useRef(false);
  useEffect(() => () => { if (press.current?.timer) clearTimeout(press.current.timer); }, []);
  // 누르는 도중 기온·모션 설정으로 입김이 꺼지면(onPointerUp 핸들러가 사라짐) 진행 중인 타이머·호흡을 정리한다.
  useEffect(() => {
    if (breath) return;
    const p = press.current;
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    press.current = null;
    if (p.used === "breath") breathRef.current?.release();
  }, [breath]);
  // 이스터에그(2026-11-25 오너): 하늘의 빈 곳을 누르면 구름 모양이 서서히 바뀌거나 하늘이 답한다(별똥별·눈송이·잎) — 한 번에 하나(pickTap).
  // 추운 날은 입김도 그 한 가지로 끼고, 누르고 있기는 늘 입김이다(breathPress.ts). 버튼·링크·글자 긁기는 제 일을 한다.
  const onSkyClick = (e: MouseEvent<HTMLElement>) => {
    if (swallowClick.current) {
      swallowClick.current = false;
      return; // 입김·닦기가 된 누름의 click — 두 가지를 일으키지 않는다
    }
    if ((e.target as Element).closest(CONTROL) || window.getSelection()?.toString()) return;
    const what = scene && pickTap(scene, Math.random, breath);
    if (what === "clouds") shiftClouds();
    if (what === "breath") breathRef.current?.puff(e.clientX, e.clientY);
    if (what !== "sky") return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) setTap((cur) => ({ n: cur.n + 1, x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }));
  };
  const endPress = () => {
    const p = press.current;
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    press.current = null;
    if (p.used === "breath") breathRef.current?.release();
    swallowClick.current = p.used !== null;
  };
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    swallowClick.current = false;
    if (!breath || e.button !== 0 || (e.target as Element).closest(CONTROL)) return;
    const el = e.currentTarget;
    const p: Press = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, at: performance.now(), onText: !!(e.target as Element).closest(TEXT), timer: null, used: null };
    p.timer = setTimeout(() => {
      p.timer = null;
      if (press.current !== p || p.used) return;
      if (pressKind({ moved: false, heldMs: HOLD_MS, fogLeft: false, onText: p.onText }) !== "breath") return;
      p.used = "breath";
      safeSetPointerCapture(el, p.id);
      breathRef.current?.hold(p.x, p.y);
    }, HOLD_MS);
    press.current = p;
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - p.x, e.clientY - p.y) > MOVE_PX;
    if (p.used !== "rub" && moved) {
      const kind = pressKind({ moved: true, heldMs: performance.now() - p.at, fogLeft: !!breathRef.current?.hasFog(), onText: p.onText });
      if (p.timer) clearTimeout(p.timer); // 움직였으니 누르고 있기(입김)는 아니다
      p.timer = null;
      if (kind === "native") return; // 글자 선택·없는 김 — 이 누름은 입김·닦기와 상관없다
      if (p.used === "breath") breathRef.current?.release();
      p.used = "rub";
      safeSetPointerCapture(e.currentTarget, p.id);
      window.getSelection()?.removeAllRanges();
      p.lastX = p.x;
      p.lastY = p.y;
    }
    if (p.used === "rub") {
      breathRef.current?.rub(p.lastX, p.lastY, e.clientX, e.clientY);
      p.lastX = e.clientX;
      p.lastY = e.clientY;
    }
  };
  return (
    <section className="brf-hero" data-testid="brf-head" data-sky={sky ? sky.tone : undefined} data-paused={hidden ? "1" : undefined} style={heroSkyStyle(sky)} onClick={scene ? onSkyClick : undefined}
      onPointerDown={breath ? onPointerDown : undefined}
      onPointerMove={breath ? onPointerMove : undefined}
      onPointerUp={breath ? endPress : undefined}
      onPointerCancel={breath ? endPress : undefined}
    >
      {scene && <WeatherSky scene={scene} cloudVariant={cloudVariant} tap={tap} />}
      {/* tone 은 글자 쪽 이름이다 — "dark"(진한 글자) = 밝은 하늘 */}
      {breath && <WindowBreath ref={breathRef} paused={hidden} bright={sky?.tone === "dark"} />}
      <div className="brf-hero-body">
        <div className="brf-hero-left">
          <div className="brf-hero-main">
            <div className="brf-hero-when">
              <span className="brf-hero-date" data-testid="brf-hero-date">
                {date}
              </span>
              <time className="brf-hero-clock" dateTime={now.toISOString()} data-testid="brf-hero-clock">
                {hhmm(now)}
              </time>
            </div>
            {children}
          </div>
          {alert}
        </div>
        {(foot || phraseOn) && <div className="brf-hero-foot">{foot ?? <QuoteLine />}</div>}
      </div>
    </section>
  );
}

export function BriefHero() {
  const hidden = useDocumentHidden();
  const now = useNow(60_000);
  // 날씨 블록을 끄면 지역이 없는 것과 같다 — 조회·하늘·우산 경고·설정 링크가 모두 빠진다(PLAN-2026-11-27-brief-blocks-table).
  const weatherOn = useBriefBlockOn("hero_weather");
  const regionReady = useRegionReady() && weatherOn;
  const regionEnabled = useSettingsStore((s) => s.regionEnabled); // 지역 기능을 끈 사용자에게는 "날씨 설정" 링크도 권하지 않는다(W11 N5a)
  const weather = useBriefingWeather(regionReady);
  const lat = useSettingsStore((s) => s.defaultMapLocation.lat);
  const lng = useSettingsStore((s) => s.defaultMapLocation.lng);
  const loc = useMemo(() => (regionReady ? resolveBriefingLocation() : null), [regionReady, lat, lng]); // eslint-disable-line react-hooks/exhaustive-deps
  const place = usePlaceName(loc);
  const todaySchedule = useDaySchedule(isoLocal(now));

  const wnow = regionReady ? weather.data?.now ?? null : null;
  const scene = useMemo(
    () => (wnow ? heroScene(wnow, { daily: weather.data?.daily ?? null, hourly: weather.data?.hourly ?? null }, now, loc, { firstSnow: firstSnowToday(weatherScene({ code: wnow.weatherCode, minute: 720 }).precip === "snow", now) }) : null),
    [wnow?.weatherCode, wnow?.windMs, wnow?.precipMm, wnow?.tempC, wnow?.humidityPct, wnow?.uvIndex, wnow?.cloudPct, weather.data?.daily, weather.data?.hourly, loc, now.getHours(), now.getMinutes()], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const showWeather = regionReady && weather.status !== "loading" && !!weather.data?.now;
  const sky = useMemo(
    () => (showWeather && loc ? skyStyle({ date: now, loc, weatherCode: weather.data!.now!.weatherCode }) : null),
    [showWeather, loc, now.getHours(), now.getMinutes(), weather.data?.now?.weatherCode], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const curveForAlert = useMemo(
    () => (showWeather ? buildHeroCurve(weather.data!.hourly, now) : null),
    [showWeather, weather.data, now.getHours(), now.getMinutes()], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const rain = curveForAlert?.wet ?? null;
  const impact = eventsAffectedByRain(todaySchedule.entries, rain);

  return (
    <HeroFrame
      now={now}
      hidden={hidden}
      sky={sky}
      scene={scene}
      tempC={wnow?.tempC}
      alert={rain && (
        <div className="brf-hero-alert" role="status" data-testid="brf-hero-alert">
          {t("briefing.hero_umbrella", { when: wetLabelOf(rain) ?? "" })}
          {impact.affected > 0 && ` · ${t("briefing.hero_umbrella_events", { total: impact.total, n: impact.affected })}`}
        </div>
      )}
    >
        {!regionReady ? (
          !regionEnabled || !weatherOn ? null : <button type="button" className="brf-link-btn brf-hero-setup" data-testid="brf-hero-setup" onClick={() => void openBriefingSettings("weather")}>
            {t("briefing.weather_setup")}
          </button>
        ) : weather.status === "loading" && !weather.data ? (
          <span className="brf-muted brf-hero-setup">{t("common.loading")}</span>
        ) : !weather.data?.now ? (
          <span className="brf-muted brf-hero-setup" role="status">
            {t("briefing.weather_failed")}{" "}
            <button type="button" className="brf-link-btn" onClick={weather.reload}>
              {t("briefing.retry")}
            </button>
          </span>
        ) : (
          <HeroWeather data={weather.data} now={now} place={place} scene={scene!} />
        )}
    </HeroFrame>
  );
}
