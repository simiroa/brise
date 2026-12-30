import { describe, it, expect } from "vitest";
import { weatherScene, timeOfDayAt, type Scene } from "./weatherScene";

const at = (h: number, m = 0) => h * 60 + m;

describe("weatherScene — code × minute → scene", () => {
  const cases: [string, number, number, Partial<Scene>][] = [
    ["맑은 낮", 0, at(12), { kind: "clear", timeOfDay: "day", night: false, cloud: 0, precip: "none", intensity: "none", thunder: false, wind: "calm", special: "none" }],
    ["맑은 밤", 0, at(23), { kind: "clear", timeOfDay: "night", night: true, cloud: 0 }],
    ["대체로 맑음", 1, at(12), { cloud: 1 }],
    ["구름 조금", 2, at(12), { kind: "partly", cloud: 2 }],
    ["흐림", 3, at(12), { kind: "overcast", cloud: 4, precip: "none" }],
    ["안개", 45, at(9), { kind: "fog", cloud: 3, precip: "none" }],
    ["이슬비", 51, at(12), { kind: "rain", precip: "rain", cloud: 4, heavy: false }],
    ["비", 63, at(12), { precip: "rain", heavy: false }],
    ["굵은 비", 65, at(12), { kind: "heavy", precip: "rain", heavy: true, intensity: "heavy", cloud: 4 }],
    ["소나기(보통)", 81, at(12), { kind: "heavy", precip: "rain", heavy: false, intensity: "moderate", showers: true }],
    ["약한 소나기", 80, at(12), { intensity: "light", showers: true }],
    ["강한 소나기", 82, at(12), { intensity: "heavy", heavy: true, showers: true }],
    ["약한 비", 61, at(12), { intensity: "light", showers: false }],
    ["약한 눈", 71, at(12), { intensity: "light" }],
    ["폭설", 75, at(12), { intensity: "heavy", precip: "snow" }],
    ["소낙눈 강", 86, at(12), { intensity: "heavy", showers: true }],
    ["어는 비", 66, at(12), { precip: "sleet" }],
    ["어는 이슬비", 57, at(12), { precip: "sleet" }],
    ["눈", 73, at(12), { kind: "snow", precip: "snow", cloud: 4 }],
    ["싸락눈", 77, at(12), { precip: "snow" }],
    ["소낙눈", 85, at(12), { precip: "snow" }],
    ["뇌우", 95, at(12), { kind: "thunder", thunder: true, precip: "rain", cloud: 4 }],
    ["우박 뇌우", 96, at(12), { thunder: true, precip: "hail" }],
    ["우박 뇌우 강", 99, at(23), { thunder: true, precip: "hail", night: true }],
    ["미지 코드", 123, at(12), { kind: "unknown", precip: "none", thunder: false }],
  ];
  it.each(cases)("%s (code %i @ %i)", (_n, code, minute, want) => {
    expect(weatherScene({ code, minute })).toMatchObject(want);
  });
});

describe("timeOfDayAt — 기본 일출 6시·일몰 18시", () => {
  const cases: [number, string][] = [
    [at(3), "night"], [at(5, 20), "dawn"], [at(6), "dawn"], [at(6, 39), "dawn"], [at(6, 40), "day"],
    [at(12), "day"], [at(17, 19), "day"], [at(17, 20), "golden"], [at(17, 59), "golden"],
    [at(18), "dusk"], [at(18, 39), "dusk"], [at(18, 40), "night"], [at(23, 59), "night"],
  ];
  it.each(cases)("minute %i -> %s", (m, tod) => expect(timeOfDayAt(m)).toBe(tod));
  it("honours given sunrise/sunset", () => {
    expect(timeOfDayAt(at(7, 30), 450, 1020)).toBe("dawn");
    expect(timeOfDayAt(at(17), 450, 1020)).toBe("dusk");
  });
  it("기기 시간대가 장소와 멀어 낮이 자정을 넘을 때(UTC 기기 · 서울: 일출 21:54 · 일몰 08:28)", () => {
    const tod = (m: number) => timeOfDayAt(m, at(21, 54), at(8, 28));
    expect([tod(at(0, 41)), tod(at(23)), tod(at(21, 40)), tod(at(8)), tod(at(8, 40)), tod(at(14, 10))]).toEqual(["day", "day", "dawn", "golden", "dusk", "night"]);
    // 새벽 띠가 자정에 걸쳐도 같다.
    expect(timeOfDayAt(at(23, 50), at(0, 10), at(12))).toBe("dawn");
  });
});

describe("weatherScene — 2단계 축", () => {
  it("강수량이 코드 강도를 이긴다(비 0.5/4, 눈 0.3/2)", () => {
    const i = (code: number, precipMm: number) => weatherScene({ code, minute: at(12), precipMm }).intensity;
    expect([i(63, 0.2), i(61, 1.5), i(63, 4), i(73, 0.2), i(71, 2.5), i(63, 0), i(96, 0.1), i(0, 3)]).toEqual(["light", "moderate", "heavy", "light", "heavy", "moderate", "heavy", "none"]);
  });
  it("바람 3/8 m/s", () => {
    const w = (windMs: number | null) => weatherScene({ code: 0, minute: at(12), windMs }).wind;
    expect([w(null), w(2.9), w(3), w(7.9), w(8), w(15)]).toEqual(["calm", "calm", "breeze", "breeze", "strong", "strong"]);
  });
  const sp = (o: Partial<Parameters<typeof weatherScene>[0]>) => weatherScene({ code: 0, minute: at(12), ...o }).special;
  it("기온 특수 4종과 우선순위", () => {
    expect(sp({ minute: at(23), tempC: 25 })).toBe("tropicalNight");
    expect(sp({ minute: at(23), tempC: 24 })).toBe("none");
    expect(sp({ tempC: 30, tempMaxC: 33 })).toBe("heatwave");
    expect(sp({ minute: at(23), tempC: 28, tempMaxC: 34 })).toBe("tropicalNight");
    expect(sp({ tempC: -10, tempMinC: -12 })).toBe("coldwave");
    expect(sp({ minute: at(23), tempC: -3 })).toBe("crispNight");
    expect(sp({ minute: at(23), tempC: -3, code: 3 })).toBe("none");
    expect(sp({ minute: at(23), tempC: -14, tempMinC: -14 })).toBe("coldwave");
    expect(sp({})).toBe("none");
  });
  it("강수 장면에도 special 이 남는다(공기색용)", () => {
    expect(weatherScene({ code: 63, minute: at(23), tempC: 26 })).toMatchObject({ precip: "rain", special: "tropicalNight" });
  });
});

describe("weatherScene — 3단계 축", () => {
  const base = { code: 0, minute: at(12) };
  it("달 위상: 날짜가 있어야 하고(없으면 null) 보름 4 · 삭 0", () => {
    expect(weatherScene(base).moon).toBeNull();
    expect(weatherScene({ ...base, date: new Date("2026-11-24T15:00:00Z") }).moon).toBe(4);
    expect(weatherScene({ ...base, date: new Date("2026-11-09T07:00:00Z") }).moon).toBe(0);
  });
  it("노을: golden·dusk & 구름 ≤1 & 강수 없음", () => {
    expect(weatherScene({ code: 0, minute: at(17, 30) }).sunset).toBe(true);
    expect(weatherScene({ code: 1, minute: at(18, 10) }).sunset).toBe(true);
    expect(weatherScene({ code: 2, minute: at(17, 30) }).sunset).toBe(false); // 구름 2
    expect(weatherScene({ code: 63, minute: at(17, 30) }).sunset).toBe(false);
    expect(weatherScene({ code: 0, minute: at(12) }).sunset).toBe(false);
  });
  it("진짜 일출·일몰이 시간대를 정한다", () => {
    expect(weatherScene({ code: 0, minute: at(7, 10), sunriseMin: 7 * 60 + 5, sunsetMin: 17 * 60 + 20 }).timeOfDay).toBe("dawn");
    expect(weatherScene({ code: 0, minute: at(17, 0), sunriseMin: 7 * 60 + 5, sunsetMin: 17 * 60 + 20 }).timeOfDay).toBe("golden");
    expect(weatherScene({ code: 0, minute: at(18, 0), sunriseMin: 7 * 60 + 5, sunsetMin: 17 * 60 + 20 }).night).toBe(true);
  });
  it("비 갠 뒤 무지개: 최근 비 & 낮 & 구름 ≤2 & 강수 없음", () => {
    expect(weatherScene({ ...base, recentRain: true }).rainbow).toBe(true);
    expect(weatherScene({ code: 2, minute: at(12), recentRain: true }).rainbow).toBe(true);
    expect(weatherScene({ code: 3, minute: at(12), recentRain: true }).rainbow).toBe(false);
    expect(weatherScene({ code: 63, minute: at(12), recentRain: true }).rainbow).toBe(false);
    expect(weatherScene({ code: 0, minute: at(23), recentRain: true }).rainbow).toBe(false);
    expect(weatherScene(base).rainbow).toBe(false);
  });
  it("짙은 안개: 안개 & 습도 ≥95", () => {
    const f = (humidityPct: number | null, code = 45) => weatherScene({ code, minute: at(8), humidityPct }).denseFog;
    expect([f(95), f(94.9), f(null), f(99, 3)]).toEqual([true, false, false, false]);
  });
  it("자외선: UV ≥8 & 맑은 낮", () => {
    expect(weatherScene({ ...base, uvIndex: 8 }).glare).toBe(true);
    expect(weatherScene({ ...base, uvIndex: 7.9 }).glare).toBe(false);
    expect(weatherScene({ code: 3, minute: at(12), uvIndex: 9 }).glare).toBe(false);
    expect(weatherScene({ code: 0, minute: at(23), uvIndex: 9 }).glare).toBe(false);
  });
  it("구름량 %가 WMO 추정을 이기되 강수는 늘 흐림(4), 안개는 3 이상", () => {
    const c = (code: number, cloudPct: number | null) => weatherScene({ code, minute: at(12), cloudPct }).cloud;
    expect([c(0, 5), c(0, 25), c(0, 45), c(0, 70), c(0, 95), c(3, 5), c(0, null), c(63, 10), c(45, 5), c(63, 95)]).toEqual([0, 1, 2, 3, 4, 0, 0, 4, 3, 4]);
  });
});

describe("weatherScene — 계절·첫눈", () => {
  const dry = { code: 0, minute: at(13) };
  it("season: 봄 3/25~4월, 가을 10/10~11월 — 마르고 바람이 강하지 않은 낮만", () => {
    const s = (y: number, m: number, d: number, o: object = {}) => weatherScene({ ...dry, date: new Date(y, m - 1, d, 13), ...o }).season;
    expect([s(2026, 3, 24), s(2026, 3, 25), s(2026, 4, 30), s(2026, 5, 1), s(2026, 10, 9), s(2026, 10, 10), s(2026, 11, 30), s(2026, 12, 1)]).toEqual([null, "spring", "spring", null, null, "autumn", "autumn", null]);
    expect(s(2026, 4, 10, { code: 63 })).toBeNull(); // 강수가 우선
    expect(s(2026, 4, 10, { windMs: 9 })).toBeNull(); // 강풍
    expect(s(2026, 4, 10, { windMs: 5 })).toBe("spring"); // 산들바람까지는 OK
    expect(s(2026, 4, 10, { minute: at(23) })).toBeNull(); // 밤
  });
  it("firstSnow 는 눈일 때만", () => {
    expect(weatherScene({ code: 73, minute: at(11), firstSnow: true }).firstSnow).toBe(true);
    expect(weatherScene({ code: 63, minute: at(11), firstSnow: true }).firstSnow).toBe(false);
    expect(weatherScene({ code: 73, minute: at(11) }).firstSnow).toBe(false);
  });
});
