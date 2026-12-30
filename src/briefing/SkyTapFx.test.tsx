// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickTap, SkyTapFx, tapFxFor } from "./SkyTapFx";
import { shotsFor } from "./ShootingStars";
import { weatherScene, type SceneInput } from "./weatherScene";

afterEach(cleanup);

const summer = new Date(2026, 6, 15);
const scene = (o: Partial<SceneInput>) => weatherScene({ code: 0, minute: 13 * 60, sunriseMin: 360, sunsetMin: 1080, date: summer, ...o });

describe("tapFxFor — 장면마다 누르면 일어나는 일", () => {
  it.each([
    ["눈", { code: 73 }, "puff"],
    ["가을 마른 낮", { code: 0, date: new Date(2026, 10, 10) }, "leaves"],
    ["봄 흐린 낮", { code: 3, date: new Date(2026, 3, 10) }, "leaves"],
    ["가을 비", { code: 63, date: new Date(2026, 10, 10) }, null],
    ["뇌우", { code: 95 }, null],
    ["여름 맑은 낮", { code: 0 }, null],
    ["여름 노을", { code: 0, minute: 1060 }, null],
    ["별밤", { code: 0, minute: 1380 }, null],
  ] as [string, Partial<SceneInput>, string | null][])("%s", (_, input, want) => {
    expect(tapFxFor(scene(input))).toBe(want);
  });
});

it("pickTap — 겹치는 장면은 한 번에 하나, 하나뿐이면 늘 그것, 없으면 없음", () => {
  const partlyNight = scene({ code: 2, minute: 1380 });
  expect([pickTap(partlyNight, () => 0), pickTap(partlyNight, () => 0.99)]).toEqual(["clouds", "sky"]);
  expect(pickTap(scene({ code: 0, minute: 1380 }), () => 0)).toBe("sky"); // 맑은 밤 = 별똥별뿐
  expect(pickTap(scene({ code: 63 }), () => 0.99)).toBe("clouds"); // 비 = 구름뿐
  expect(pickTap(scene({ code: 3, minute: 1380 }), () => 0.99)).toBe("clouds"); // 흐린 밤
  expect(pickTap(scene({ code: 0 }))).toBeNull(); // 여름 맑은 낮
});

it("pickTap — 추운 날은 입김이 한 가지로 끼되 한 번에 하나, 옛 반응은 그 장면이 가진 경우에만", () => {
  // 비(구름만) ≤5° : 구름 · 입김 둘 중 하나
  const rain = scene({ code: 63 });
  expect([pickTap(rain, () => 0, true), pickTap(rain, () => 0.99, true)]).toEqual(["clouds", "breath"]);
  // 눈 ≤5° : 구름 · 눈송이(하늘) · 입김 셋 중 하나 — 눈 장면도 늘 무언가 한 가지로 답한다
  const snow = scene({ code: 73, tempC: -3 });
  expect([0, 0.4, 0.9].map((r) => pickTap(snow, () => r, true))).toEqual(["clouds", "sky", "breath"]);
  // 구름도 하늘 반응도 없는 장면(여름 맑은 낮 모양, 추워도) : 입김이 그 자리를 채운다
  expect(pickTap(scene({ code: 0 }), () => 0, true)).toBe("breath");
  // 따뜻하면 이전 그대로
  expect(pickTap(scene({ code: 0 }), () => 0, false)).toBeNull();
  expect(pickTap(snow, () => 0.99, false)).toBe("sky");
});

it("SkyTapFx — 이어 누르면 잎이 쌓이되 한도가 있고, 다 떨어지면 사라진다", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const s = scene({ date: new Date(2026, 10, 10) });
    const { rerender } = render(<SkyTapFx scene={s} tap={{ n: 3, x: 1, y: 1 }} />);
    expect(screen.queryAllByTestId("brf-sky-tap")).toHaveLength(0); // 이 층이 생기기 전에 누른 것
    const tap = (n: number) => rerender(<SkyTapFx scene={s} tap={{ n, x: 40, y: 20 }} />);
    tap(4);
    const one = document.querySelectorAll(".brf-tap-leaf").length;
    expect(one).toBeGreaterThanOrEqual(3);
    for (let n = 5; n < 8; n++) tap(n);
    expect(document.querySelectorAll(".brf-tap-leaf").length).toBeGreaterThan(one * 2);
    for (let n = 8; n < 40; n++) tap(n);
    expect(screen.getAllByTestId("brf-sky-tap")).toHaveLength(12);
    act(() => void vi.advanceTimersByTime(8100));
    expect(screen.queryAllByTestId("brf-sky-tap")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it("한 번에 떨어지는 별똥별은 거의 나란하다(±3°)", () => {
  for (let i = 0; i < 50; i++) {
    const angles = shotsFor({ n: 1, x: 50, y: 20 }).map((s) => s.angle);
    expect(Math.max(...angles) - Math.min(...angles)).toBeLessThanOrEqual(6);
  }
});

it("등록한 % 변수(@property)는 키프레임만 쓴다 — 같은 이름을 길이·시간으로 쓰면 그 값이 조용히 무효가 된다(빗줄기가 사라진 사고)", () => {
  const css = readFileSync("src/briefing/briefing.css", "utf8");
  const names = [...css.matchAll(/@property (--[\w-]+) \{ syntax: "<percentage>"/g)].map((m) => m[1]);
  expect(names.length).toBeGreaterThan(0);
  const plain = css.split("\n").filter((l) => !l.startsWith("@keyframes"));
  for (const n of names) expect(plain.filter((l) => new RegExp(`[{;\s]${n}:`).test(l)), n).toEqual([]);
});
