/**
 * 하루 머리의 날짜·날씨 칩(PLAN-2026-11-25 E6) — 달력 우측 패널과 사이드바 "오늘 할 일"이 같이 쓴다.
 *
 * 하늘(skyStyle → heroSkyStyle)·글리프(WeatherGlyph)는 브리프 히어로와 같은 것이고, 그래프·문장·입자는 없다(정적).
 * 세 상태:
 *  - 오늘: 현재 시각 + 현재 기온(브리프 날씨 — 기준 위치를 정했을 때)·상태·최고/최저, 하늘은 지금.
 *  - 예보가 있는 날: 최고/최저·상태, 하늘은 그 날 정오.
 *  - 자료 없는 날(과거·먼 미래·위치 없음·실패): 날짜만 있는 보통 칩.
 * 판정은 예보(`forecast.time`)에 그 날이 있는가 하나다. 예보는 월 격자와 같은 값(useMonthForecast)이고, 현재 기온은 기준 위치가
 * 정해졌을 때만 있다 — 그때 격자의 위치(useWeatherLocation)도 같은 기준 위치라 두 값의 출처가 갈리지 않는다.
 */
import { useMemo, type ReactNode } from "react";
import { t } from "../../../i18n/t";
import { skyStyle } from "../../../lib/skyGradient";
import { sunTimes } from "../../../lib/sunTimes";
import { weatherLabelKey, weatherTempColorVar, type DailyForecast, type LatLng } from "../../../lib/weather";
import { useSettingsStore } from "../../../stores/settings";
import { heroSkyStyle } from "../../../briefing/heroSkyStyle";
import { WeatherGlyph } from "../../../briefing/WeatherGlyph";
import { weatherScene } from "../../../briefing/weatherScene";
import { useBriefingWeather } from "../../../briefing/hooks/useBriefingData";
import { useRegionReady } from "../../../briefing/hooks/useRegionReady";
import { formatHhmm } from "../calendarLayout";
import { useNowTick } from "./DayAxis";
import "../../../briefing/briefing.css";
import "./dayTimeline.css";
import { dayParts } from "../dateFmt";

const NOON_MIN = 12 * 60;

export function DayWeatherChip({
  day,
  holidayName = null,
  markLabel = null,
  forecast,
  loc,
}: {
  day: string;
  holidayName?: string | null;
  markLabel?: string | null;
  /** 월 격자와 같은 일별 예보. 없으면 브리프 날씨의 일별로 대신한다. */
  forecast: DailyForecast | null;
  /** 그 예보의 위치 — 하늘의 태양고도용. */
  loc: LatLng | null;
}): ReactNode {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const tick = useNowTick();
  const isToday = day === tick.todayIso;
  const { data: weather } = useBriefingWeather(useRegionReady());
  const daily = forecast ?? weather?.daily ?? null;
  const i = daily?.time.indexOf(day) ?? -1;
  const range = daily && i >= 0 ? { max: daily.tempMaxC[i], min: daily.tempMinC[i] } : null;
  const current = isToday ? (weather?.now ?? null) : null;
  const code = current?.weatherCode ?? (daily && i >= 0 ? daily.weatherCode[i] : null);
  const minute = isToday ? tick.minutes : NOON_MIN;

  const lat = loc?.lat ?? null;
  const lng = loc?.lng ?? null;
  const sky = useMemo(() => {
    if (code === null) return null;
    const [y, m, d] = day.split("-").map(Number);
    const date = new Date(y, m - 1, d, Math.floor(minute / 60), minute % 60);
    const at = lat !== null && lng !== null ? { lat, lng } : null;
    const sun = at ? sunTimes(date, at.lat, at.lng) : null;
    const mins = (x: Date) => x.getHours() * 60 + x.getMinutes();
    return {
      style: skyStyle({ date, loc: at, weatherCode: code }),
      scene: weatherScene({ code, minute, sunriseMin: sun ? mins(sun.sunrise) : null, sunsetMin: sun ? mins(sun.sunset) : null, date }),
    };
  }, [code, day, minute, lat, lng]);

  const dateParts = dayParts(day, uiLang, { month: "short", day: "numeric", weekday: "short" });

  return (
    <div className="day-wx" data-testid="cal-day-briefing" data-sky={sky?.style.tone} style={heroSkyStyle(sky?.style ?? null)}>
      <div className="day-wx-when">
        <span className="day-wx-date" data-testid="cal-briefing-date">
          {dateParts.map((p, k) =>
            p.type === "day" ? (
              <span key={k} data-testid="cal-briefing-day">
                {p.value}
              </span>
            ) : (
              p.value
            ),
          )}
        </span>
        {isToday && (
          <span className="day-wx-now" data-testid="cal-briefing-now" title={t("home.cal_now_time")}>
            {formatHhmm(tick.minutes)}
          </span>
        )}
      </div>
      {sky && code !== null && (
        <div className="day-wx-sky" data-testid="cal-briefing-weather">
          <WeatherGlyph scene={sky.scene} size={22} />
          {current && (
            <span className="day-wx-temp" data-testid="cal-briefing-temp">
              {Math.round(current.tempC)}°
            </span>
          )}
          <span className="day-wx-cond">{t(weatherLabelKey(code))}</span>
          {range && (
            <span
              className="day-wx-range"
              data-testid="cal-briefing-range"
              aria-label={t("briefing.weather_range_aria", { max: Math.round(range.max), min: Math.round(range.min) })}
            >
              <span style={{ color: weatherTempColorVar(range.max, range.min) }}>{Math.round(range.max)}°</span>
              <span className="day-wx-range-min">/{Math.round(range.min)}°</span>
            </span>
          )}
        </div>
      )}
      {(holidayName || markLabel) && (
        <div className="day-wx-marks">
          {/* 공휴일은 일요일처럼 읽는다(월 그리드와 같은 --danger) — 하늘 위에서는 대비가 모자라 하늘 글자색(dayTimeline.css). */}
          {holidayName && (
            <span className="day-wx-holiday" data-testid="cal-briefing-holiday">
              {holidayName}
            </span>
          )}
          {markLabel && (
            <span className="day-wx-mark" data-testid="cal-briefing-mark">
              {markLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
