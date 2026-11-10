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
import { useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { t } from "../i18n/t";
import { useSettingsStore } from "../stores/settings";
import { skyStyle } from "../lib/skyGradient";
import { weatherTempColorVar } from "../lib/weather";
import { usePlaceName } from "../components/home/usePlaceName";
import { toIsoDateLocal } from "../components/home/dateFmt";
import { hhmm } from "./clockInfo";
import { resolveBriefingLocation, useBriefingWeather, useDaySchedule, useNow, type BriefingWeather } from "./hooks/useBriefingData";
import { useRegionReady } from "./hooks/useRegionReady";
import { openBriefingSettings } from "./openSettings";
import { useBriefReadOnly } from "./openNote";
import { isNightAt, weatherVisual } from "./weatherIcons";
import { buildHeroCurve, eventsAffectedByRain, xOfHour, type HeroCurve } from "./heroCurve";
import { QuoteLine } from "./QuoteLine";
import { WeatherAmbience, WeatherGlyph } from "./WeatherGlyph";
import type { WeatherKind } from "./weatherIcons";

const GRAPH_W = 100;
const GRAPH_H = 100;
/** 곡선이 쓰는 세로 구간(위 18%는 라벨 여유, 아래 막대가 자리를 쓰는 만큼은 겹쳐도 된다). */
const CURVE_TOP = 22;
const CURVE_BOTTOM = 72;
const BAR_MAX_H = 30;
const AXIS_HOURS = [9, 12, 15, 18, 21] as const;

function curveY(c: HeroCurve, tempC: number): number {
  const span = c.maxC - c.minC || 1;
  return CURVE_BOTTOM - ((tempC - c.minC) / span) * (CURVE_BOTTOM - CURVE_TOP);
}

function HeroGraph({ curve, wetLabel, kind, night }: { curve: HeroCurve; wetLabel: string | null; kind: WeatherKind; night: boolean }) {
  const clip = useId(); // 지나간 시간(흑백)·앞으로(색) 두 겹을 같은 곡선으로 그리고 x 로 자른다
  const px = curve.pastX;
  const kMax = curve.tempC.indexOf(curve.maxC);
  const kMin = curve.tempC.indexOf(curve.minC);
  const peaks =
    curve.maxC - curve.minC < 1
      ? [] // 하루 종일 같은 기온이면 꼭짓점이 없다
      : [
          { key: "max", x: xOfHour(curve.hours[kMax]), y: curveY(curve, curve.maxC), c: curve.maxC },
          { key: "min", x: xOfHour(curve.hours[kMin]), y: curveY(curve, curve.minC), c: curve.minC },
        ];
  const pts = curve.hours.map((h, k) => [xOfHour(h), curveY(curve, curve.tempC[k])] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`).join(" ");
  const nowY = curve.nowX !== null && curve.nowTempC !== null ? curveY(curve, curve.nowTempC) : null;
  const wet = curve.wet;
  const barKindLabel = curve.barKind === "pct" ? t("briefing.hero_bar_pct") : curve.barKind === "mm" ? t("briefing.hero_bar_mm") : "";
  const label = t("briefing.hero_graph_aria", { min: Math.round(curve.minC), max: Math.round(curve.maxC) }) + (wetLabel ? ` · ${wetLabel}` : "");
  return (
    <div className="brf-hero-graph" role="img" aria-label={label} data-testid="brf-hero-graph" data-bar-kind={curve.barKind}>
      <div className="brf-hero-plot">
        <WeatherAmbience key={`${kind}-${night}`} kind={kind} night={night} />
        <svg viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`} preserveAspectRatio="none" aria-hidden>
          {wet && (
            <rect
              className="brf-hero-wet"
              x={xOfHour(wet.from - 0.5)}
              width={xOfHour(wet.to + 0.5) - xOfHour(wet.from - 0.5)}
              y={0}
              height={GRAPH_H}
              data-testid="brf-hero-wet"
            />
          )}
          <defs>
            <clipPath id={`${clip}-past`}>
              <rect x={0} y={-10} width={px} height={GRAPH_H + 20} />
            </clipPath>
            <clipPath id={`${clip}-next`}>
              <rect x={px} y={-10} width={GRAPH_W - px} height={GRAPH_H + 20} />
            </clipPath>
            {/* 면은 아래로 갈수록 투명 — 바닥선 없이 바탕에 녹는다(오너 2026-11-09 "선 없는 면 그래프") */}
            <linearGradient id={`${clip}-fade`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" className="brf-hero-fade-top" />
              <stop offset="100%" className="brf-hero-fade-bottom" />
            </linearGradient>
          </defs>
          {(["past", "next"] as const).map((part) => (
          <g key={part} clipPath={`url(#${clip}-${part})`} className={part === "past" ? "brf-hero-past" : undefined}>
          {curve.bars.map((v, k) =>
            v > 0 && (part === "past") === (xOfHour(curve.hours[k]) < px) ? ( // 막대는 자기 시각이 속한 쪽에서 한 번만
              <rect
                key={curve.hours[k]}
                className="brf-hero-bar"
                x={xOfHour(curve.hours[k]) - 1.6}
                width={3.2}
                y={GRAPH_H - v * BAR_MAX_H}
                height={v * BAR_MAX_H}
                data-testid="brf-hero-bar"
              >
                <title>
                  {curve.hours[k]}
                  {t("briefing.hero_hour_suffix")} · {curve.barRaw[k]}
                  {curve.barKind === "pct" ? "%" : "mm"}
                </title>
              </rect>
            ) : null,
          )}
          <path className="brf-hero-area" fill={`url(#${clip}-fade)`} d={`${line} L${pts[pts.length - 1][0].toFixed(2)} ${GRAPH_H} L${pts[0][0].toFixed(2)} ${GRAPH_H}Z`} />
          <path className="brf-hero-line" d={line} vectorEffect="non-scaling-stroke" />
          </g>
          ))}
        </svg>
        {/* 최고·최저는 곡선의 꼭짓점·바닥점 위에 — 따로 축을 두지 않는다 */}
        {peaks.map(({ key, x, y, c }) => (
          <span key={key} className="brf-hero-peak" style={{ left: `${x}%`, top: `${y}%` }} aria-hidden>
            {Math.round(c)}°
          </span>
        ))}
        {curve.nowX !== null && <i className="brf-hero-nowline" style={{ left: `${curve.nowX}%` }} aria-hidden />}
        {curve.nowX !== null && nowY !== null && (
          <i
            className="brf-hero-now"
            data-testid="brf-hero-now"
            style={{ left: `${curve.nowX}%`, top: `${nowY}%` } as CSSProperties}
            aria-hidden
          />
        )}
      </div>
      <div className="brf-hero-axis" aria-hidden>
        {AXIS_HOURS.map((h) => (
          <span key={h} style={{ left: `${xOfHour(h)}%` }}>
            {h}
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
function HeroWeather({ data, now, place }: { data: BriefingWeather; now: Date; place: string | null }) {
  const today = toIsoDateLocal(now);
  const i = data.daily?.time.indexOf(today) ?? -1;
  const max = i >= 0 ? data.daily!.tempMaxC[i] : undefined;
  const min = i >= 0 ? data.daily!.tempMinC[i] : undefined;
  const night = isNightAt(now.getHours() * 60 + now.getMinutes());
  const visual = weatherVisual(data.now!.weatherCode, night, max);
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
          <WeatherGlyph kind={visual.kind} night={night} className="brf-hero-icon" />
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
      {curve && <HeroGraph curve={curve} wetLabel={wetLabelOf(curve.wet)} kind={visual.kind} night={night} />}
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

export function BriefHero() {
  const hidden = useDocumentHidden();
  const uiLang = useSettingsStore((s) => s.uiLang);
  const now = useNow(60_000);
  const regionReady = useRegionReady();
  const regionEnabled = useSettingsStore((s) => s.regionEnabled); // 지역 기능을 끈 사용자에게는 "날씨 설정" 링크도 권하지 않는다(W11 N5a)
  const readOnly = useBriefReadOnly();
  const weather = useBriefingWeather(regionReady);
  const lat = useSettingsStore((s) => s.defaultMapLocation.lat);
  const lng = useSettingsStore((s) => s.defaultMapLocation.lng);
  const loc = useMemo(() => (regionReady ? resolveBriefingLocation() : null), [regionReady, lat, lng]); // eslint-disable-line react-hooks/exhaustive-deps
  const place = usePlaceName(loc);
  const todaySchedule = useDaySchedule(toIsoDateLocal(now));

  const date = new Intl.DateTimeFormat(uiLang || "en", { month: "long", day: "numeric", weekday: "long" }).format(now);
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

  // 하늘 그라데이션 위에서는 글자색을 하늘 톤(--on-sky*)으로 — 박스 안에서만 토큰을 다시 묶는다(헤더 날씨 박스가 쓰던 방식 그대로).
  const skyStyleProps: CSSProperties | undefined = sky
    ? ({
        background: sky.background,
        border: "1px solid var(--on-sky-line)",
        color: "var(--on-sky)",
        ...sky.vars,
        "--text": "var(--on-sky)",
        "--muted": "var(--on-sky-muted)",
        "--faint": "var(--on-sky-faint)",
        "--text-muted": "var(--on-sky-muted)",
        "--text-tertiary": "var(--on-sky-faint)",
        "--accent-text": "var(--on-sky)",
      } as CSSProperties)
    : undefined;

  return (
    <section className="brf-hero" data-testid="brf-head" data-sky={sky ? sky.tone : undefined} data-paused={hidden ? "1" : undefined} style={skyStyleProps}>
      {/* 왼쪽 = 날짜·시각 + 날씨 + 그래프(+ 우산 경고), 오른쪽 = 한마디(오너 2026-11-09) — 문장이 길어도 히어로 높이가 늘지 않는다(줄 수 상한). */}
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
        {!regionReady ? (
          readOnly || !regionEnabled ? null : <button type="button" className="brf-link-btn brf-hero-setup" data-testid="brf-hero-setup" onClick={() => void openBriefingSettings("weather")}>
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
          <HeroWeather data={weather.data} now={now} place={place} />
        )}
      </div>
      {rain && (
        <div className="brf-hero-alert" role="status" data-testid="brf-hero-alert">
          {t("briefing.hero_umbrella", { when: wetLabelOf(rain) ?? "" })}
          {impact.affected > 0 && ` · ${t("briefing.hero_umbrella_events", { total: impact.total, n: impact.affected })}`}
        </div>
      )}
      </div>
      <div className="brf-hero-foot">
        <QuoteLine />
      </div>
      </div>
    </section>
  );
}
