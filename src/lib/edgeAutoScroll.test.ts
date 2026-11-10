import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AUTO_SCROLL_DWELL_MS, createEdgeAutoScroll } from "./edgeAutoScroll";

// jsdom 에는 레이아웃이 없다 — 스크롤러 하나(위 0, 높이 300, 내용 1000)를 손으로 세운다.
function scroller(overflow: "auto" | "visible" = "auto"): HTMLElement {
  const el = document.createElement("div");
  el.style.overflowY = overflow;
  document.body.appendChild(el);
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 300 });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 1000 });
  el.getBoundingClientRect = () => ({ left: 0, right: 200, top: 0, bottom: 300, width: 200, height: 300, x: 0, y: 0 }) as DOMRect;
  return el;
}

describe("createEdgeAutoScroll", () => {
  let frames: FrameRequestCallback[] = [];
  const runFrame = (t: number) => {
    const fs = frames;
    frames = [];
    fs.forEach((f) => f(t));
  };
  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => (frames.push(f), frames.length));
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
    vi.spyOn(performance, "now").mockReturnValue(0);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("near the bottom edge it waits out the dwell, then keeps scrolling down while the hand is still", () => {
    const el = scroller();
    document.elementFromPoint = () => el;
    const onScrolled = vi.fn();
    const as = createEdgeAutoScroll(onScrolled);

    as.track(100, 295); // 아래 가장자리 안쪽
    runFrame(0);
    runFrame(AUTO_SCROLL_DWELL_MS - 10);
    expect(el.scrollTop).toBe(0); // 스치기만 한 손에는 안 흐른다

    runFrame(AUTO_SCROLL_DWELL_MS + 40);
    const after = el.scrollTop;
    expect(after).toBeGreaterThan(0);
    expect(onScrolled).toHaveBeenCalled();
    runFrame(AUTO_SCROLL_DWELL_MS + 80); // pointermove 없이도 계속
    expect(el.scrollTop).toBeGreaterThan(after);
    as.stop();
  });

  it("the middle of a scroller, a non-scrolling ancestor, or the top edge at scrollTop 0 does nothing", () => {
    const el = scroller();
    const plain = scroller("visible");
    const as = createEdgeAutoScroll(vi.fn());

    document.elementFromPoint = () => el;
    as.track(100, 150);
    runFrame(0);
    expect(frames).toHaveLength(0); // 걸린 가장자리가 없으면 루프도 멈춘다

    as.track(100, 2); // 위 가장자리지만 이미 맨 위
    runFrame(0);
    runFrame(AUTO_SCROLL_DWELL_MS + 40);
    expect(el.scrollTop).toBe(0);

    document.elementFromPoint = () => plain;
    as.track(100, 295);
    runFrame(0);
    runFrame(AUTO_SCROLL_DWELL_MS + 40);
    expect(plain.scrollTop).toBe(0);
  });

  it("`within` scrolls only that element even when the hand is over another scroller", () => {
    const inner = scroller();
    const other = scroller();
    document.elementFromPoint = () => other;
    const as = createEdgeAutoScroll(vi.fn(), inner);
    as.track(100, 295);
    runFrame(0);
    runFrame(AUTO_SCROLL_DWELL_MS + 40);
    expect(inner.scrollTop).toBeGreaterThan(0);
    expect(other.scrollTop).toBe(0);
    as.stop();
  });
});
