import { describe, expect, it, vi, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { DashboardTabStrip } from "./DashboardTabStrip";

// 이름 축약 기준 = 실제로 넘칠 때. jsdom 은 레이아웃이 없어 폭을 직접 심는다.
const cbs: Array<() => void> = [];
const fire = () => cbs.forEach((cb) => cb());
vi.stubGlobal(
  "ResizeObserver",
  class {
    constructor(cb: () => void) {
      cbs.push(cb);
    }
    observe() {}
    disconnect() {}
  },
);
afterEach(() => vi.restoreAllMocks());

function setup(hostW: number, contentW: number) {
  const host = { w: hostW };
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "NAV" ? host.w : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === "home-inner-tabs-left" ? contentW : 0;
  });
  render(
    <nav>
      <DashboardTabStrip activeId="brief" />
    </nav>,
  );
  return {
    strip: () => screen.getByTestId("home-inner-tabs-left"),
    resize: (w: number) => {
      host.w = w;
      act(() => fire());
    },
  };
}

describe("DashboardTabStrip — 이름은 넘칠 때만 접힌다", () => {
  it("넉넉하면 이름을 보이고, 좁아져 넘치면 접고, 이름 폭만큼 다시 넓어지면 편다", () => {
    const s = setup(900, 600);
    expect(s.strip().dataset.compact).toBeUndefined();
    s.resize(500);
    expect(s.strip().dataset.compact).toBe("true");
    s.resize(590); // 아직 이름 폭(600)보다 좁다 — 진동하지 않고 접힌 채
    expect(s.strip().dataset.compact).toBe("true");
    s.resize(620);
    expect(s.strip().dataset.compact).toBeUndefined();
  });
});
