import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const weatherHook = vi.fn();
const scheduleHook = vi.fn();
const openSettings = vi.fn();
let nowValue = new Date(2026, 10, 7, 9, 41, 0);

vi.mock("./hooks/useBriefingData", () => ({
  useNow: () => nowValue,
  useBriefingWeather: (enabled?: boolean) => weatherHook(enabled),
  useDaySchedule: () => scheduleHook(),
  resolveBriefingLocation: () => ({ lat: 37.5, lng: 127 }),
}));
vi.mock("./QuoteLine", () => ({ QuoteLine: () => <div data-testid="quote-stub" /> }));
vi.mock("../components/home/usePlaceName", () => ({ usePlaceName: () => placeName }));
vi.mock("./openSettings", () => ({ openBriefingSettings: (k: string) => openSettings(k) }));

let placeName: string | null = null;
let regionReady = true;
vi.mock("./hooks/useRegionReady", () => ({ useRegionReady: () => regionReady }));

import { useSettingsStore } from "../stores/settings";
import { BriefHero } from "./BriefHero";
import type { HourlyForecast } from "../lib/weather";
import type { DayEntry } from "./hooks/useBriefingData";

const D = "2026-11-07";

function hourly(over: { pct?: Record<number, number>; mm?: Record<number, number>; code?: Record<number, number> } = {}): HourlyForecast {
  const hs = Array.from({ length: 18 }, (_, k) => k + 6);
  return {
    time: hs.map((h) => `${D}T${String(h).padStart(2, "0")}:00`),
    tempC: hs.map((h) => 10 + (h - 6) / 2),
    weatherCode: hs.map((h) => over.code?.[h] ?? 0),
    precipPct: hs.map((h) => over.pct?.[h] ?? null),
    precipMm: hs.map((h) => over.mm?.[h] ?? null),
    fetchedAt: 0,
  };
}

const ready = (hourlyData: HourlyForecast | null = hourly()) => ({
  status: "ready" as const,
  reload: vi.fn(),
  data: {
    now: { tempC: 13.6, weatherCode: 0, fetchedAt: 0 },
    daily: { time: [D], weatherCode: [0], tempMaxC: [17.4], tempMinC: [8.6], fetchedAt: 0 },
    hourly: hourlyData,
  },
});

const ev = (start: string, end: string): DayEntry => ({ key: start, title: "x", start, end, kind: "event", noteId: null, hue: null });

beforeEach(() => {
  weatherHook.mockReset().mockReturnValue(ready());
  scheduleHook.mockReset().mockReturnValue({ status: "ready", entries: [], reload: vi.fn() });
  openSettings.mockReset();
  nowValue = new Date(2026, 10, 7, 9, 41, 0);
  placeName = null;
  regionReady = true;
  useSettingsStore.setState({ uiLang: "en", defaultMapLocation: { lat: 37.5, lng: 127, zoom: 100 } });
});

describe("BriefHero (K3)", () => {
  it("날짜(위)와 시각(아래)을 보여 주고, 문구 줄을 아래에 둔다 — 인사 한 줄은 없다(오너 2026-11-09)", () => {
    render(<BriefHero />);
    expect(screen.getByTestId("brf-hero-date").textContent).toContain("November 7");
    expect(screen.getByTestId("brf-hero-clock").textContent).toBe("09:41");
    expect(screen.getByTestId("quote-stub")).toBeTruthy();
    expect(screen.queryByTestId("brf-head-greeting")).toBeNull();
  });

  it("D6: 지역 설정이 없으면 날씨를 조회하지 않고(enabled=false) 날씨 칸 전체가 빠지고 설정 링크 한마디만 남는다 — 시각·날짜는 유지", () => {
    regionReady = false;
    render(<BriefHero />);
    expect(weatherHook).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("brf-hero-wx")).toBeNull();
    expect(screen.queryByTestId("brf-hero-graph")).toBeNull();
    expect(screen.getByTestId("brf-hero-clock")).toBeTruthy();
    fireEvent.click(screen.getByTestId("brf-hero-setup"));
    expect(openSettings).toHaveBeenCalledWith("weather");
  });

  it("지역 설정이 있으면 날씨를 조회한다(enabled=true)", () => {
    render(<BriefHero />);
    expect(weatherHook).toHaveBeenCalledWith(true);
  });

  it("불러오는 중에는 날씨 칸 대신 조용한 문구, 실패하면 다시 시도 단추", () => {
    weatherHook.mockReturnValue({ status: "loading", data: null, reload: vi.fn() });
    const { unmount } = render(<BriefHero />);
    expect(screen.queryByTestId("brf-hero-wx")).toBeNull();
    unmount();

    const reload = vi.fn();
    weatherHook.mockReturnValue({ status: "error", data: null, reload });
    render(<BriefHero />);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("히어로 아이콘은 날씨 분류(data-kind)를 단 움직이는 글리프이고 곡선 뒤에 분위기 층이 있다", () => {
    render(<BriefHero />);
    expect(screen.getByTestId("brf-hero-glyph").getAttribute("data-kind")).toBe("clear");
    expect(screen.getByTestId("brf-hero-amb").getAttribute("data-kind")).toBe("clear");
  });

  it("날씨: 기온(반올림)·최고/최저·하늘 톤을 그리고, 지역 이름이 있을 때만 이름 줄이 있다(D6)", () => {
    const { unmount } = render(<BriefHero />);
    expect(screen.getByTestId("brf-hero-wx").textContent).toContain("14°");
    expect(screen.getByTestId("brf-hero-wx").textContent).toContain("17°");
    expect(screen.getByTestId("brf-hero-wx").textContent).toContain("/9°");
    expect(screen.queryByTestId("brf-hero-place")).toBeNull();
    expect(screen.getByTestId("brf-head").getAttribute("data-sky")).toMatch(/light|dark/);
    unmount();

    placeName = "Seoul";
    render(<BriefHero />);
    expect(screen.getByTestId("brf-hero-place").textContent).toBe("Seoul");
  });

  it("곡선: 지금 점이 있고, 막대가 없는 날(강수 값 없음)은 막대·비 구간·우산 경고가 없다", () => {
    render(<BriefHero />);
    const g = screen.getByTestId("brf-hero-graph");
    expect(g.getAttribute("data-bar-kind")).toBe("none");
    expect(screen.getByTestId("brf-hero-now")).toBeTruthy();
    expect(screen.queryAllByTestId("brf-hero-bar")).toHaveLength(0);
    expect(screen.queryByTestId("brf-hero-wet")).toBeNull();
    expect(screen.queryByTestId("brf-hero-alert")).toBeNull();
  });

  it("D19: 비 오는 날 — 확률 막대와 비 구간 띠, 우산 경고에 시간대와 영향받는 일정 수가 붙는다", () => {
    weatherHook.mockReturnValue(ready(hourly({ pct: { 14: 40, 15: 80, 16: 90, 17: 70 } })));
    scheduleHook.mockReturnValue({ status: "ready", entries: [ev("09:00", "10:30"), ev("14:00", "15:30"), ev("19:30", "20:30")], reload: vi.fn() });
    render(<BriefHero />);
    expect(screen.getByTestId("brf-hero-graph").getAttribute("data-bar-kind")).toBe("pct");
    expect(screen.getAllByTestId("brf-hero-bar").length).toBe(4);
    expect(screen.getByTestId("brf-hero-wet")).toBeTruthy();
    const alert = screen.getByTestId("brf-hero-alert").textContent!;
    expect(alert).toContain("Rain 15–17h");
    expect(alert).toContain("affects 1 of 3 events");
  });

  it("D19: 확률이 없고 강수량만 있으면 mm 막대", () => {
    weatherHook.mockReturnValue(ready(hourly({ mm: { 15: 2, 16: 3 } })));
    render(<BriefHero />);
    expect(screen.getByTestId("brf-hero-graph").getAttribute("data-bar-kind")).toBe("mm");
    expect(screen.getAllByTestId("brf-hero-bar").length).toBe(2);
  });

  it("영향받는 일정이 없으면 경고는 시간대만 말한다", () => {
    weatherHook.mockReturnValue(ready(hourly({ pct: { 15: 80, 16: 80 } })));
    scheduleHook.mockReturnValue({ status: "ready", entries: [ev("09:00", "10:30")], reload: vi.fn() });
    render(<BriefHero />);
    const alert = screen.getByTestId("brf-hero-alert").textContent!;
    expect(alert).toContain("Rain 15–16h");
    expect(alert).not.toContain("affects");
  });

  it("시간별 예보가 없으면 곡선만 빠지고 날씨 숫자는 남는다", () => {
    weatherHook.mockReturnValue(ready(null));
    render(<BriefHero />);
    expect(screen.queryByTestId("brf-hero-graph")).toBeNull();
    expect(screen.getByTestId("brf-hero-wx")).toBeTruthy();
  });
});
