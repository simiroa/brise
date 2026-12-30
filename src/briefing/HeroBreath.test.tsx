// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ hold: vi.fn(), release: vi.fn(), puff: vi.fn(), rub: vi.fn(), fog: false }));
vi.mock("./WindowBreath", () => ({
  WindowBreath: forwardRef(function Stub({ paused }: { paused: boolean }, ref) {
    useImperativeHandle(ref, () => ({ hold: h.hold, release: h.release, puff: h.puff, rub: h.rub, hasFog: () => h.fog }));
    return <div data-testid="breath-stub" data-paused={paused ? "1" : undefined} />;
  }),
}));
vi.mock("./QuoteLine", () => ({ QuoteLine: () => <div /> }));
vi.mock("./cloudVariant", () => ({ useCloudVariant: () => [0, shift] }));
const shift = vi.fn();

import { HeroFrame } from "./BriefHero";
import { weatherScene } from "./weatherScene";
import { HOLD_MS } from "./breathPress";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => {
  for (const f of [h.hold, h.release, h.puff, h.rub, shift]) f.mockReset();
  h.fog = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

const day = new Date(2026, 11, 20, 13, 0);
const scene = (code: number) => weatherScene({ code, minute: 13 * 60, sunriseMin: 420, sunsetMin: 1020, date: day, tempC: -2 });
const hero = (o: { tempC: number | null; code?: number; hidden?: boolean }) =>
  render(
    <HeroFrame now={day} hidden={!!o.hidden} sky={null} scene={scene(o.code ?? 63)} tempC={o.tempC} foot={<span>문장</span>}>
      <button type="button">버튼</button>
      <span className="brf-hero-temp">-2°</span>
    </HeroFrame>,
  );
const root = () => screen.getByTestId("brf-head");
const down = (el: Element, x = 50, y = 40) => fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: x, clientY: y });
const move = (el: Element, x: number, y: number) => fireEvent.pointerMove(el, { pointerId: 1, clientX: x, clientY: y });
const up = (el: Element) => fireEvent.pointerUp(el, { pointerId: 1 });

describe("HeroFrame — 추운 날 입김", () => {
  it("5° 이하에서만 층이 있고, 6° 이상·기온 모름에는 없다", () => {
    hero({ tempC: 5 });
    expect(screen.queryByTestId("breath-stub")).not.toBeNull();
    cleanup();
    hero({ tempC: 6 });
    expect(screen.queryByTestId("breath-stub")).toBeNull();
    cleanup();
    hero({ tempC: null });
    expect(screen.queryByTestId("breath-stub")).toBeNull();
  });

  it("모션 줄이기면 층이 없다", () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    try {
      hero({ tempC: -5 });
      expect(screen.queryByTestId("breath-stub")).toBeNull();
    } finally {
      window.matchMedia = orig;
    }
  });

  it("탭이 가려지면 층에 paused 가 간다", () => {
    hero({ tempC: -5, hidden: true });
    expect(screen.getByTestId("breath-stub").getAttribute("data-paused")).toBe("1");
  });

  it("누르고 있기 = 입김, 놓으면 release, 뒤따르는 click 은 구름·입김을 또 일으키지 않는다", () => {
    hero({ tempC: -5 });
    down(root());
    expect(h.hold).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(HOLD_MS));
    expect(h.hold).toHaveBeenCalledWith(50, 40);
    up(root());
    expect(h.release).toHaveBeenCalledTimes(1);
    fireEvent.click(root(), { clientX: 50, clientY: 40 });
    expect(h.puff).not.toHaveBeenCalled();
    expect(shift).not.toHaveBeenCalled();
    // 그다음 짧은 click 은 다시 제 일을 한다
    vi.spyOn(Math, "random").mockReturnValue(0);
    fireEvent.click(root());
    expect(shift).toHaveBeenCalledTimes(1);
  });

  it("짧게 누름(비) = 구름 변화 또는 입김 — 한 번에 하나", () => {
    hero({ tempC: -5, code: 63 });
    const r = vi.spyOn(Math, "random");
    r.mockReturnValue(0);
    down(root());
    up(root());
    fireEvent.click(root());
    expect([shift.mock.calls.length, h.puff.mock.calls.length]).toEqual([1, 0]);
    r.mockReturnValue(0.99);
    down(root());
    up(root());
    fireEvent.click(root(), { clientX: 70, clientY: 20 });
    expect([shift.mock.calls.length, h.puff.mock.calls.length]).toEqual([1, 1]);
    expect(h.puff).toHaveBeenCalledWith(70, 20);
    expect(h.hold).not.toHaveBeenCalled(); // 짧게 눌렀으니 길게-누르기 입김은 시작도 안 했다
  });

  it("눈(≤5°)도 짧게 누르면 하나만 — 구름 · 눈송이 · 입김 중", () => {
    hero({ tempC: -3, code: 73 });
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    fireEvent.click(root());
    expect(h.puff).toHaveBeenCalledTimes(1);
    expect(shift).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[data-testid='brf-sky-tap']").length).toBe(0);
  });

  it("김이 있을 때 끌기 = 닦기 — 입김은 시작하지 않고 click 도 삼킨다", () => {
    hero({ tempC: -5 });
    h.fog = true;
    down(root(), 10, 10);
    move(root(), 30, 10);
    expect(h.rub).toHaveBeenLastCalledWith(10, 10, 30, 10);
    move(root(), 50, 12);
    expect(h.rub).toHaveBeenLastCalledWith(30, 10, 50, 12);
    act(() => void vi.advanceTimersByTime(HOLD_MS * 2));
    expect(h.hold).not.toHaveBeenCalled();
    up(root());
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    fireEvent.click(root());
    expect(h.puff).not.toHaveBeenCalled();
    expect(shift).not.toHaveBeenCalled();
  });

  it("김이 없을 때 끌기·글자 위에서 시작한 끌기는 입김도 닦기도 아니다(글자 선택 몫)", () => {
    hero({ tempC: -5 });
    down(root(), 10, 10);
    move(root(), 40, 10);
    act(() => void vi.advanceTimersByTime(HOLD_MS * 2));
    expect(h.rub).not.toHaveBeenCalled();
    expect(h.hold).not.toHaveBeenCalled(); // 움직였으니 누르고 있기가 아니다
    up(root());
    h.fog = true;
    down(document.querySelector(".brf-hero-temp")!, 10, 10);
    move(root(), 40, 10);
    expect(h.rub).not.toHaveBeenCalled();
    up(root());
  });

  it("버튼 위의 누름은 입김에 끼지 않는다", () => {
    hero({ tempC: -5 });
    const btn = screen.getByRole("button");
    down(btn);
    act(() => void vi.advanceTimersByTime(HOLD_MS * 2));
    up(btn);
    fireEvent.click(btn);
    expect(h.hold).not.toHaveBeenCalled();
    expect(h.puff).not.toHaveBeenCalled();
    expect(shift).not.toHaveBeenCalled();
  });

  it("따뜻하면 옛 동작 그대로 — 누르고 있어도 입김 없음, click 은 pickTap", () => {
    hero({ tempC: 12, code: 63 });
    down(root());
    act(() => void vi.advanceTimersByTime(HOLD_MS * 2));
    up(root());
    fireEvent.click(root());
    expect(h.hold).not.toHaveBeenCalled();
    expect(h.puff).not.toHaveBeenCalled();
    expect(shift).toHaveBeenCalledTimes(1);
  });

  it("언마운트하면 대기 중인 누르고 있기 타이머가 남지 않는다", () => {
    const { unmount } = hero({ tempC: -5 });
    down(root());
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
