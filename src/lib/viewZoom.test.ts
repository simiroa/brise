import { beforeEach, describe, expect, it } from "vitest";
import { VIEW_ZOOM_MAX, VIEW_ZOOM_MIN, getViewZoom, nextZoom, setViewZoom } from "./viewZoom";

describe("viewZoom", () => {
  beforeEach(() => setViewZoom("k", 1));
  it("휠 한 칸은 위로 크게·아래로 작게, 범위를 넘지 않는다", () => {
    expect(nextZoom(1, -100)).toBeGreaterThan(1);
    expect(nextZoom(1, 100)).toBeLessThan(1);
    expect(nextZoom(VIEW_ZOOM_MAX, -1000)).toBe(VIEW_ZOOM_MAX);
    expect(nextZoom(VIEW_ZOOM_MIN, 1000)).toBe(VIEW_ZOOM_MIN);
  });
  it("섹션마다 따로 기억하고 100% 는 저장을 비운다", () => {
    setViewZoom("k", 1.5);
    expect(getViewZoom("k")).toBe(1.5);
    expect(getViewZoom("other")).toBe(1);
    expect(JSON.parse(localStorage.getItem("brise.viewZoom") ?? "{}").k).toBe(1.5);
    setViewZoom("k", 1);
    expect(JSON.parse(localStorage.getItem("brise.viewZoom") ?? "{}").k).toBeUndefined();
  });
});
