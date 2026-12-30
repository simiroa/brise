/** 하루 날짜·날씨 칩(PLAN-2026-11-25 E6) — 오늘 · 예보 있는 날 · 자료 없는 날 세 상태와 U-8 자정 틱. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import type { DailyForecast } from "../../../lib/weather";
import { useSettingsStore } from "../../../stores/settings";

const weather = vi.hoisted(() => ({ data: null as unknown, enabled: [] as unknown[] }));
vi.mock("../../../briefing/hooks/useBriefingData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../briefing/hooks/useBriefingData")>()),
  useBriefingWeather: (enabled?: boolean) => {
    weather.enabled.push(enabled);
    return { status: "ready", data: enabled ? weather.data : null, reload: () => {} };
  },
}));

import { DayWeatherChip } from "./DayWeatherChip";

const TODAY = "2026-08-09";
const LOC = { lat: 37.5665, lng: 126.978 };
const FORECAST: DailyForecast = {
  time: [TODAY, "2026-08-10"],
  weatherCode: [3, 61],
  tempMaxC: [28, 31.4],
  tempMinC: [20, 22.6],
  fetchedAt: 0,
};

const chip = (day: string, p: Partial<Parameters<typeof DayWeatherChip>[0]> = {}) =>
  render(<DayWeatherChip day={day} forecast={FORECAST} loc={LOC} {...p} />);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 7, 9, 10, 30, 0));
  weather.data = null;
  weather.enabled = [];
  useSettingsStore.setState({ uiLang: "en", regionEnabled: true, defaultMapLocationCustomized: true } as never);
});
afterEach(() => vi.useRealTimers());

describe("DayWeatherChip", () => {
  it("오늘 — 현재 시각 + 현재 기온 + 상태 + 최고/최저, 하늘이 깔린다", () => {
    weather.data = { now: { tempC: 25.6, weatherCode: 0 }, daily: FORECAST, hourly: null };
    const v = chip(TODAY);
    expect(v.getByTestId("cal-briefing-day").textContent).toBe("9");
    expect(v.getByTestId("cal-briefing-date").textContent).toContain("Sun");
    expect(v.getByTestId("cal-briefing-now").textContent).toBe("10:30");
    expect(v.getByTestId("cal-briefing-temp").textContent).toBe("26°");
    expect(v.getByTestId("cal-briefing-weather").textContent).toContain("Clear"); // 예보(3)가 아니라 지금(0)의 상태
    expect(v.getByTestId("cal-briefing-range").textContent).toBe("28°/20°");
    const el = v.getByTestId("cal-day-briefing");
    expect(el.getAttribute("data-sky")).not.toBeNull();
    expect(el.style.getPropertyValue("--text")).toBe("var(--on-sky)"); // 히어로와 같은 토큰 재바인딩
  });

  it("오늘인데 현재 기온이 없으면(기준 위치 없음·실패) 예보의 최고/최저로 — 조회도 켜지 않는다", () => {
    useSettingsStore.setState({ defaultMapLocationCustomized: false } as never);
    const v = chip(TODAY);
    expect(weather.enabled.every((e) => e === false)).toBe(true);
    expect(v.queryByTestId("cal-briefing-temp")).toBeNull();
    expect(v.getByTestId("cal-briefing-range").textContent).toBe("28°/20°");
    expect(v.getByTestId("cal-briefing-now").textContent).toBe("10:30");
  });

  it("예보 있는 날 — 최고/최저 + 정오 하늘, 현재 시각·현재 기온은 없다", () => {
    weather.data = { now: { tempC: 25.6, weatherCode: 0 }, daily: FORECAST, hourly: null };
    const v = chip("2026-08-10");
    expect(v.queryByTestId("cal-briefing-now")).toBeNull();
    expect(v.queryByTestId("cal-briefing-temp")).toBeNull();
    expect(v.getByTestId("cal-briefing-range").textContent).toBe("31°/23°");
    expect(v.getByTestId("cal-briefing-weather").textContent).toContain("Rain");
    const noon = v.getByTestId("cal-day-briefing").style.getPropertyValue("--sky-c0");
    // 밤에 봐도 그 날 정오의 하늘이다 — 지금 시각에 따라 바뀌지 않는다.
    v.unmount();
    vi.setSystemTime(new Date(2026, 7, 9, 23, 0, 0));
    expect(chip("2026-08-10").getByTestId("cal-day-briefing").style.getPropertyValue("--sky-c0")).toBe(noon);
  });

  it.each([
    ["과거", "2026-08-01", FORECAST],
    ["먼 미래", "2026-08-25", FORECAST],
    ["위치 없음·실패", "2026-08-10", null],
  ])("자료 없는 날(%s) — 날짜만 있는 보통 칩(하늘 없음)", (_name, day, forecast) => {
    const v = chip(day, { forecast });
    expect(v.queryByTestId("cal-briefing-weather")).toBeNull();
    const el = v.getByTestId("cal-day-briefing");
    expect(el.getAttribute("data-sky")).toBeNull();
    expect(el.getAttribute("style")).toBeNull();
    expect(v.getByTestId("cal-briefing-day").textContent).toBe(String(Number(day.slice(8))));
  });

  it("공휴일·기념일 이름이 있으면 낸다", () => {
    const v = chip("2026-08-15", { holidayName: "광복절", markLabel: "생일" });
    expect(v.getByTestId("cal-briefing-holiday").textContent).toBe("광복절");
    expect(v.getByTestId("cal-briefing-mark").textContent).toBe("생일");
    v.unmount();
    expect(chip("2026-08-15").queryByTestId("cal-briefing-holiday")).toBeNull();
  });

  it("그래프·문장·하늘 입자는 없다(정적)", () => {
    weather.data = { now: { tempC: 25.6, weatherCode: 61 }, daily: FORECAST, hourly: null };
    const { container } = chip(TODAY);
    expect(container.querySelector(".brf-hero-graph, .brf-quote, .brf-sky")).toBeNull();
  });

  it("U-8: 오늘이 아닌 날을 골랐으면 현재 시각을 붙이지 않는다", () => {
    vi.setSystemTime(new Date(2026, 7, 10, 10, 30, 0)); // 다음 날
    expect(chip(TODAY).queryByTestId("cal-briefing-now")).toBeNull();
  });

  it("U-8: 대시보드 없이도 자정을 넘기면 1분 틱으로 어제 칩의 현재 시각이 사라진다", () => {
    vi.setSystemTime(new Date(2026, 7, 9, 23, 59, 30));
    const v = chip(TODAY);
    expect(v.getByTestId("cal-briefing-now").textContent).toBe("23:59");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(v.queryByTestId("cal-briefing-now")).toBeNull();
  });
});
