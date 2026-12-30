import { describe, it, expect } from "vitest";
import { placeBesideRect } from "./CreatePopover";

describe("placeBesideRect — 고스트 사각형 옆 팝오버 배치 (Q9)", () => {
  const pop = { width: 272, height: 220 };

  it.each([
    {
      name: "오른쪽 공간이 충분하면 고스트 오른쪽에 붙인다 (사이드바 등)",
      avoid: { left: 24, right: 260, top: 140, bottom: 210 },
      viewport: { width: 1400, height: 900 },
      want: { x: 268, y: 140 },
    },
    {
      name: "오른쪽 공간이 모자라면 왼쪽에 붙인다 (우측 달력 패널)",
      avoid: { left: 1100, right: 1380, top: 140, bottom: 210 },
      viewport: { width: 1400, height: 900 },
      want: { x: 820, y: 140 },
    },
    {
      name: "아래쪽 끝 근처면 뷰포트 하단 여백 안으로 끌어올린다",
      avoid: { left: 1100, right: 1380, top: 760, bottom: 840 },
      viewport: { width: 1400, height: 900 },
      want: { x: 820, y: 672 },
    },
    {
      name: "좁은 창(~420px)에서 좌우 공간이 모두 부족하면 고스트 아래로 내린다",
      avoid: { left: 40, right: 400, top: 100, bottom: 180 },
      viewport: { width: 420, height: 800 },
      want: { x: 40, y: 188 },
    },
    {
      name: "좁은 창에서 아래도 부족하면 고스트 위로 올린다",
      avoid: { left: 40, right: 400, top: 620, bottom: 720 },
      viewport: { width: 420, height: 800 },
      want: { x: 40, y: 392 },
    },
    {
      name: "좁은 창에서 위·아래도 모두 부족하면 화면 안쪽으로 클램프한다",
      avoid: { left: 200, right: 390, top: 180, bottom: 320 },
      viewport: { width: 420, height: 420 },
      want: { x: 140, y: 180 },
    },
  ])("$name", ({ avoid, viewport, want }) => {
    expect(placeBesideRect(avoid, pop, viewport)).toEqual(want);
  });
});
