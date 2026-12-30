// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WindowBreath, type BreathHandle } from "./WindowBreath";

/** jsdom 에는 캔버스·ResizeObserver·이미지 해독이 없다 — 층이 부르는 만큼만 흉내 낸다. */
let rafs: Map<number, FrameRequestCallback>;
let nextId = 1;
const cancel = vi.fn();
const decodes: (() => void)[] = [];

beforeEach(() => {
  rafs = new Map();
  nextId = 1;
  cancel.mockReset();
  decodes.length = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (rafs.set(nextId, cb), nextId++));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => (cancel(id), rafs.delete(id)));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  const ctx = { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }), putImageData() {}, clearRect() {} };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AAAA");
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(760);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(220);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 760, height: 220, right: 760, bottom: 220, x: 0, y: 0, toJSON() {} });
  // 해독은 테스트가 끝내 줄 때까지 대기한다
  vi.stubGlobal("Image", class { src = ""; decode() { return new Promise<void>((r) => decodes.push(r)); } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const frame = (t: number) => {
  const [id, cb] = [...rafs][0];
  rafs.delete(id);
  act(() => cb(t));
};
const blur = () => screen.getByTestId("brf-breath-blur");

describe("WindowBreath", () => {
  it("김이 없으면 그리기 반복도 없고 흐림 층은 숨어 있다", () => {
    render(<WindowBreath paused={false} />);
    expect(rafs.size).toBe(0);
    expect(blur().hasAttribute("data-on")).toBe(false);
  });

  it("불면 반복이 돌고, 가면이 해독된 뒤에야 흐림이 켜진다", async () => {
    const ref = createRef<BreathHandle>();
    render(<WindowBreath ref={ref} paused={false} rnd={() => 0.5} />);
    act(() => ref.current!.hold(300, 100));
    expect(rafs.size).toBe(1);
    expect(ref.current!.hasFog()).toBe(true);
    frame(100); // 첫 프레임(dt 0)
    frame(150);
    frame(200);
    expect(decodes.length).toBe(1); // 해독 대기 — 아직 켜지지 않았다
    expect(blur().hasAttribute("data-on")).toBe(false);
    await act(async () => decodes[0]());
    expect(blur().hasAttribute("data-on")).toBe(true);
    expect(blur().style.maskImage).toContain("data:image/png");
  });

  it("탭이 가려지면 반복이 멈추고, 돌아오면 다시 돈다", () => {
    const ref = createRef<BreathHandle>();
    const { rerender } = render(<WindowBreath ref={ref} paused={false} rnd={() => 0.5} />);
    act(() => ref.current!.hold(300, 100));
    expect(rafs.size).toBe(1);
    rerender(<WindowBreath ref={ref} paused rnd={() => 0.5} />);
    expect(rafs.size).toBe(0);
    expect(cancel).toHaveBeenCalled();
    rerender(<WindowBreath ref={ref} paused={false} rnd={() => 0.5} />);
    expect(rafs.size).toBe(1);
  });

  it("언마운트하면 반복·타이머가 끊긴다(해독이 늦게 끝나도 아무 일 없다)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ref = createRef<BreathHandle>();
    const { unmount } = render(<WindowBreath ref={ref} paused={false} rnd={() => 0.5} />);
    act(() => ref.current!.puff(300, 100)); // release 타이머가 걸린다
    frame(100);
    frame(200);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(rafs.size).toBe(0);
    await act(async () => decodes.forEach((d) => d()));
    vi.useRealTimers();
  });

  it("다 마르면 반복이 멈추고 흐림이 숨는다", async () => {
    const ref = createRef<BreathHandle>();
    render(<WindowBreath ref={ref} paused={false} rnd={() => 0.5} />);
    act(() => ref.current!.hold(300, 100));
    frame(0);
    // 부는 동안 + 놓고 난 뒤 16초 넘게 — 프레임당 50ms(상한)
    let t = 0;
    frame((t += 50));
    for (let i = 0; i < 30; i++) frame((t += 50)); // 1.5s 분다
    act(() => ref.current!.rub(0, 0, 0, 0)); // 부는 중이면 놓는다
    let guard = 0;
    while (rafs.size && guard++ < 2000) {
      frame((t += 50));
      if (decodes.length) await act(async () => decodes.splice(0).forEach((d) => d()));
    }
    expect(guard).toBeLessThan(2000);
    expect(rafs.size).toBe(0);
    expect(ref.current!.hasFog()).toBe(false);
    expect(blur().hasAttribute("data-on")).toBe(false);
  });

  it("해독이 진행 중인 채로 김이 다 마르면 뒤늦게 끝난 decode 가 흐림을 되살리지 않는다", async () => {
    const ref = createRef<BreathHandle>();
    render(<WindowBreath ref={ref} paused={false} rnd={() => 0.5} />);
    act(() => ref.current!.hold(300, 100));
    let t = 0;
    frame((t += 50));
    frame((t += 50));
    act(() => ref.current!.rub(0, 0, 0, 0));
    // decode 를 풀지 않은 채(st.maskBusy === true) 다 마를 때까지 진행한다.
    let guard = 0;
    while (rafs.size && guard++ < 2000) frame((t += 50));
    expect(decodes.length).toBeGreaterThan(0);
    expect(blur().hasAttribute("data-on")).toBe(false);
    await act(async () => decodes.splice(0).forEach((d) => d()));
    expect(blur().hasAttribute("data-on")).toBe(false);
  });
});
