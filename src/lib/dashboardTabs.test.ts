import { describe, it, expect } from "vitest";
import { DASHBOARD_TABS, orderedVisibleTabs, resolveStartTab } from "./dashboardTabs";

describe("orderedVisibleTabs", () => {
  it("저장값이 없으면 기본 순서 그대로 전부", () => {
    expect(orderedVisibleTabs(undefined).map((t) => t.id)).toEqual(DASHBOARD_TABS.map((t) => t.id));
    expect(orderedVisibleTabs([]).map((t) => t.id)).toEqual(DASHBOARD_TABS.map((t) => t.id));
  });

  it("고정 순서를 따르고 꺼진 탭은 빼며 저장 순서는 무시한다", () => {
    const ids = orderedVisibleTabs([
      { id: "map", enabled: true },
      { id: "board", enabled: false },
      { id: "calendar", enabled: true },
    ]).map((t) => t.id);
    expect(ids).toEqual(["brief", "calendar", "timeline", "map", "graph"]);
  });

  it("모르는 id 는 버린다", () => {
    const ids = orderedVisibleTabs([{ id: "space" as never, enabled: true }, { id: "brief", enabled: false }]).map(
      (t) => t.id,
    );
    expect(ids[0]).toBe("calendar");
    expect(ids).not.toContain("space");
    expect(ids).not.toContain("brief");
  });
});

describe("resolveStartTab (D2 — 마지막에 본 탭 우선, 설정으로 첫 번째 탭 고정)", () => {
  const visible = DASHBOARD_TABS.filter((t) => t.id !== "map"); // 지도 탭이 꺼진 상태

  it("last: 마지막에 본 탭이 보이는 탭이면 그 탭", () => {
    expect(resolveStartTab("last", "calendar", visible)).toBe("calendar");
  });

  it("last: 마지막 탭이 없거나(빈 값) 꺼졌거나 모르는 id 면 첫 탭", () => {
    expect(resolveStartTab("last", "", visible)).toBe("brief");
    expect(resolveStartTab("last", "map", visible)).toBe("brief"); // 꺼진 탭
    expect(resolveStartTab("last", "space", visible)).toBe("brief"); // 은퇴한 탭
  });

  it("first: 마지막 탭과 무관하게 보이는 탭의 첫째", () => {
    expect(resolveStartTab("first", "calendar", visible)).toBe("brief");
    const reordered = [visible[2], visible[0], visible[1]];
    expect(resolveStartTab("first", "calendar", reordered)).toBe(visible[2].id);
  });

  it("보이는 탭이 없으면 null", () => {
    expect(resolveStartTab("last", "calendar", [])).toBeNull();
  });
});
