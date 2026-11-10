import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, act } from "@testing-library/react";
import { HomeTab } from "./HomeTab";
import { useUiStore } from "../../stores/ui";
import { useSettingsStore, normalizeDashboardTabs } from "../../stores/settings";
import { useSearchStore } from "../../stores/search";
import { BriefTab as LazyBriefTab } from "../../lazySurfaces";

// TimelineTab → useElementSize needs ResizeObserver (jsdom stub).
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// 브리프 탭 본문(Brief — 데이터 훅 다수)은 이 파일의 관심사가 아니다 — 지연 로드 청크를 껍데기로 바꾼다.
vi.mock("./BriefTab", () => ({
  BriefTab: ({ active }: { active: boolean }) => <div data-testid="brief-tab-stub" data-active={active ? "1" : "0"} />,
}));

vi.mock("../../lib/invoke", () => ({
  call: vi.fn().mockImplementation(async (cmd: string) => {
    if (cmd === "dashboard_timeline") {
      return {
        from_year: 1900,
        to_year: 2000,
        items: [],
        year_buckets: [],
        eras: [],
        total_matched: 0,
        cap: 2000,
        capped: false,
      };
    }
    if (cmd === "dashboard_board") {
      return { columns: [] };
    }
    if (cmd === "dashboard_calendar") {
      return { year: 2026, month: 7, items: [] };
    }
    if (cmd === "dashboard_graph") {
      return { nodes: [], edges: [], total: 0 };
    }
    if (cmd === "suggestions_list") {
      return { suggestions: [] };
    }
    if (cmd === "search_notes") {
      return { results: [], total: 0 };
    }
    // Soft-fail other IPC (weather, etc.)
    throw { code: "IO", message: "test" };
  }),
  callSilent: vi.fn().mockRejectedValue({ code: "IO", message: "test" }),
  registerFlush: () => () => {},
  flushAll: async () => {},
  emitNotice: () => {},
}));

describe("HomeTab shell (integrated dashboard)", () => {
  beforeEach(() => {
    // 시작 탭은 이미 정해진 상태로 시작한다(정하는 흐름은 아래 "시작 탭" describe 가 따로 본다).
    useUiStore.setState({ homeInnerTab: "board", homeStartResolved: true });
    useSettingsStore.setState({
      uiLang: "en",
      activeWorkspaceId: null,
      dashboardTabs: normalizeDashboardTabs([]),
      dashboardStartMode: "last",
      dashboardLastTab: "",
    });
    // Module-level singleton shared with every home pane — reset so a query left over from
    // another test in this file never leaks into an unrelated one.
    useSearchStore.setState({ query: "", searchResults: [] });
  });

  it("renders six inner tabs in the default order (brief first) with no header band", () => {
    const { getByTestId, queryByTestId, container } = render(<HomeTab />);

    expect(getByTestId("home-tab")).toBeDefined();
    // D14: 날짜·시계·날씨 헤더는 걷었다 — 브리프 히어로가 맡는다.
    expect(queryByTestId("home-header")).toBeNull();
    expect(getByTestId("home-inner-tabs")).toBeDefined();
    expect(getByTestId("home-pane").getAttribute("data-pane")).toBe("board");

    const tabs = container.querySelectorAll("[data-home-tab]");
    expect(tabs.length).toBe(6);
    expect(tabs[0].getAttribute("data-home-tab")).toBe("brief");
    expect(tabs[1].getAttribute("data-home-tab")).toBe("calendar");
    expect(tabs[2].getAttribute("data-home-tab")).toBe("timeline");
    expect(tabs[3].getAttribute("data-home-tab")).toBe("map");
    expect(tabs[4].getAttribute("data-home-tab")).toBe("board");
    expect(tabs[5].getAttribute("data-home-tab")).toBe("graph");
    expect(tabs[4].getAttribute("data-active")).toBe("true");
  });

  it("switching inner tabs updates ui store and the active pane", () => {
    const { getByTestId, container } = render(<HomeTab />);

    const cal = container.querySelector('[data-home-tab="calendar"]') as HTMLButtonElement;
    fireEvent.click(cal);

    expect(useUiStore.getState().homeInnerTab).toBe("calendar");
    expect(getByTestId("home-pane").getAttribute("data-pane")).toBe("calendar");
    expect(cal.getAttribute("data-active")).toBe("true");
  });

  it("keeps a visited pane mounted when switching away with display none/flex", () => {
    const { getByTestId, container } = render(<HomeTab />);
    expect(getByTestId("home-pane-board")).toBeTruthy();
    fireEvent.click(container.querySelector('[data-home-tab="calendar"]') as HTMLButtonElement);
    expect(getByTestId("home-pane-board")).toBeTruthy();
    expect(getByTestId("home-pane-calendar")).toBeTruthy();
    expect((getByTestId("home-pane-board") as HTMLElement).style.display).toBe("none");
    expect((getByTestId("home-pane-calendar") as HTMLElement).style.display).toBe("flex");

    fireEvent.click(container.querySelector('[data-home-tab="graph"]') as HTMLButtonElement);
    expect(getByTestId("home-pane-graph")).toBeTruthy();
    expect((getByTestId("home-pane-graph") as HTMLElement).style.display).toBe("flex");
    expect((getByTestId("home-pane-calendar") as HTMLElement).style.display).toBe("none");
  });

  it("shows the graph pane without outer scrolling", () => {
    const { getByTestId, container } = render(<HomeTab />);
    fireEvent.click(container.querySelector('[data-home-tab="graph"]') as HTMLButtonElement);

    expect(useUiStore.getState().homeInnerTab).toBe("graph");
    expect(getByTestId("home-pane").getAttribute("data-pane")).toBe("graph");
    expect((getByTestId("home-pane") as HTMLElement).style.overflow).toBe("hidden");
  });

  it("keeps the graph pane alive with display:none when switching away", () => {
    const { getByTestId, container } = render(<HomeTab />);
    fireEvent.click(container.querySelector('[data-home-tab="graph"]') as HTMLButtonElement);
    expect(getByTestId("home-pane-graph")).toBeTruthy();
    expect((getByTestId("home-pane-graph") as HTMLElement).style.display).toBe("flex");

    fireEvent.click(container.querySelector('[data-home-tab="calendar"]') as HTMLButtonElement);
    expect(getByTestId("home-pane-graph")).toBeTruthy();
    expect((getByTestId("home-pane-graph") as HTMLElement).style.display).toBe("none");
    expect(getByTestId("home-pane-calendar")).toBeTruthy();
    expect((getByTestId("home-pane-calendar") as HTMLElement).style.display).toBe("flex");

    fireEvent.click(container.querySelector('[data-home-tab="graph"]') as HTMLButtonElement);
    expect(getByTestId("home-pane-graph")).toBeTruthy();
    expect((getByTestId("home-pane-graph") as HTMLElement).style.display).toBe("flex");
  });

  it("remembers last-viewed inner tab across remount (session state)", () => {
    useUiStore.setState({ homeInnerTab: "timeline" });
    const { getByTestId, unmount } = render(<HomeTab />);
    expect(getByTestId("home-pane").getAttribute("data-pane")).toBe("timeline");
    unmount();

    const { getByTestId: get2 } = render(<HomeTab />);
    expect(get2("home-pane").getAttribute("data-pane")).toBe("timeline");
    expect(useUiStore.getState().homeInnerTab).toBe("timeline");
  });

  it("상단 줄은 탭 줄뿐이다 — 검색창·필터 버튼·필터 칩·적중 이동이 없다(W9, D3)", () => {
    // 폴더 필터와 검색어가 켜져 있어도 대시보드는 자기 입력창·칩 줄을 그리지 않는다(사이드바가 그 몫).
    useSearchStore.setState({ query: "hello", folderFilter: "f1" } as never);
    const { getByTestId, queryByTestId, container } = render(<HomeTab />);
    fireEvent.click(container.querySelector('[data-home-tab="calendar"]') as HTMLButtonElement);
    for (const id of ["home-search-input", "home-search-slot", "home-search-hits-nav", "home-inner-tabs-right", "dash-filter-btn", "dash-filter-chips"]) {
      expect(queryByTestId(id)).toBeNull();
    }
    const nav = getByTestId("home-inner-tabs") as HTMLElement;
    // 가운데 검색 칸을 대칭으로 맞추던 3열 grid 가 탭 줄을 잘랐다 — 이제 탭 줄이 자식 하나인 flex.
    expect(nav.style.display).toBe("flex");
    expect(nav.style.gridTemplateColumns).toBe("");
    expect(nav.children.length).toBe(1);
    expect(nav.children[0]).toBe(getByTestId("home-inner-tabs-left"));
    // W24: 좌우 인셋은 노트 TitleBar와 같은 --content-inset(HomeHeader와 동행).
    expect(nav.style.padding).toContain("var(--content-inset)");
    // 탭을 옮겨도 공유 검색 상태는 건드리지 않는다.
    expect(useSearchStore.getState().query).toBe("hello");
    expect(useSearchStore.getState().folderFilter).toBe("f1");
  });

  it("여섯 탭이 전부 탭 줄에 있다(관계 탭 포함 — 검색 칸 때문에 잘리던 문제)", () => {
    const { container } = render(<HomeTab />);
    const ids = Array.from(container.querySelectorAll("[data-home-tab]")).map((b) => b.getAttribute("data-home-tab"));
    expect(ids).toEqual(["brief", "calendar", "timeline", "map", "board", "graph"]);
  });

  it("renders inner tab buttons in customized dashboardTabs order (W7 §7.3)", () => {
    // W4: 저장 순서와 무관하게 탭 순서는 고정(canonical)이다.
    useSettingsStore.setState({
      dashboardTabs: normalizeDashboardTabs([
        { id: "timeline", enabled: true },
        { id: "map", enabled: true },
        { id: "board", enabled: true },
        { id: "calendar", enabled: true },
        { id: "graph", enabled: true },
      ]),
    });

    const { container } = render(<HomeTab />);
    const buttons = container.querySelectorAll("[data-home-tab]");
    const ids = Array.from(buttons).map((b) => b.getAttribute("data-home-tab"));
    expect(ids).toEqual(["brief", "calendar", "timeline", "map", "board", "graph"]);
  });

  it("hides disabled dashboard tabs and falls back homeInnerTab to the first enabled (W23-a)", () => {
    useUiStore.setState({ homeInnerTab: "map" });
    useSettingsStore.setState({
      dashboardTabs: [
        { id: "brief", enabled: false },
        { id: "board", enabled: true },
        { id: "calendar", enabled: true },
        { id: "timeline", enabled: true },
        { id: "map", enabled: false },
        { id: "graph", enabled: true },
      ],
    });

    const { container } = render(<HomeTab />);
    const ids = Array.from(container.querySelectorAll("[data-home-tab]")).map((b) =>
      b.getAttribute("data-home-tab"),
    );
    expect(ids).toEqual(["calendar", "timeline", "board", "graph"]);
    expect(ids).not.toContain("map");
    expect(useUiStore.getState().homeInnerTab).toBe("calendar");
  });
});


describe("HomeTab 시작 탭 · 마지막 탭 기억 (PLAN-2026-11-08-brief-tab D2)", () => {
  const setLastTab = vi.fn().mockResolvedValue(undefined);
  // 지연 로드 청크를 미리 받아 둔다 — 그래야 아래 테스트들이 대기 화면 없이 동기로 렌더를 단언할 수 있다.
  beforeAll(async () => {
    await LazyBriefTab.preload();
  });
  beforeEach(() => {
    setLastTab.mockClear();
    useUiStore.setState({ homeInnerTab: "brief", homeStartResolved: false });
    useSettingsStore.setState({
      uiLang: "en",
      activeWorkspaceId: null,
      loaded: true,
      dashboardTabs: normalizeDashboardTabs([]),
      dashboardStartMode: "last",
      dashboardLastTab: "",
      setDashboardLastTab: setLastTab,
    });
    useSearchStore.setState({ query: "", searchResults: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("마지막에 본 탭이 있으면 설정이 로드된 뒤 그 탭으로 시작한다(브리프 페인은 마운트되지 않는다)", () => {
    useSettingsStore.setState({ dashboardLastTab: "calendar" });
    const { getByTestId, queryByTestId } = render(<HomeTab />);
    expect(useUiStore.getState().homeInnerTab).toBe("calendar");
    expect(useUiStore.getState().homeStartResolved).toBe(true);
    expect(getByTestId("home-pane").getAttribute("data-pane")).toBe("calendar");
    expect(queryByTestId("home-pane-brief")).toBeNull();
    expect(queryByTestId("brief-tab-stub")).toBeNull();
  });

  it("마지막에 본 탭이 없으면(첫 실행) 탭 순서의 첫째인 브리프로 시작한다", async () => {
    const { findByTestId } = render(<HomeTab />);
    expect(useUiStore.getState().homeInnerTab).toBe("brief");
    expect((await findByTestId("brief-tab-stub")).getAttribute("data-active")).toBe("1");
  });

  it("시작 규칙이 first 면 마지막에 본 탭과 무관하게 켜진 탭의 첫째로 시작한다", () => {
    useSettingsStore.setState({
      dashboardStartMode: "first",
      dashboardLastTab: "board",
      dashboardTabs: normalizeDashboardTabs([
        { id: "brief", enabled: true },
        { id: "timeline", enabled: true },
        { id: "calendar", enabled: true },
        { id: "map", enabled: true },
        { id: "graph", enabled: true },
        { id: "board", enabled: true },
      ]).map((e) => (e.id === "brief" ? { ...e, enabled: false } : e)),
    });
    render(<HomeTab />);
    expect(useUiStore.getState().homeInnerTab).toBe("calendar");
  });

  it("마지막에 본 탭이 꺼져 있으면 첫째로 폴백한다", () => {
    useSettingsStore.setState({
      dashboardLastTab: "map",
      dashboardTabs: [
        { id: "brief", enabled: true },
        { id: "calendar", enabled: true },
        { id: "timeline", enabled: true },
        { id: "map", enabled: false },
        { id: "graph", enabled: true },
        { id: "board", enabled: true },
      ],
    });
    render(<HomeTab />);
    expect(useUiStore.getState().homeInnerTab).toBe("brief");
  });

  it("시작 탭이 정해지기 전에는 어떤 페인도 마운트하지 않고, 설정이 안 오면 대기 뒤 기본 탭으로 간다(폴백)", () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ loaded: false });
    const { getByTestId, queryByTestId } = render(<HomeTab />);
    expect(useUiStore.getState().homeStartResolved).toBe(false);
    expect(queryByTestId("home-pane-brief")).toBeNull();
    expect(queryByTestId("brief-tab-stub")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(useUiStore.getState().homeStartResolved).toBe(true);
    expect(getByTestId("brief-tab-stub")).toBeTruthy();
  });

  it("시작 탭이 정해진 뒤의 탭 이동만 마지막에 본 탭으로 저장한다(시작 전 기본값은 저장값을 덮지 않는다)", () => {
    useSettingsStore.setState({ dashboardLastTab: "calendar" });
    const { container } = render(<HomeTab />);
    // 시작 탭(calendar)은 저장값과 같으니 저장하지 않는다 — 기본값 brief 가 저장값을 덮는 일도 없다.
    expect(setLastTab).not.toHaveBeenCalled();

    fireEvent.click(container.querySelector('[data-home-tab="timeline"]') as HTMLButtonElement);
    expect(setLastTab).toHaveBeenCalledWith("timeline");
  });

  it("저장이 실패해도 같은 탭을 다시 저장하려 들지 않는다(무한 재시도 방지) — 설정이 늦어 기본 탭으로 시작해도 저장값을 덮지 않는다(W11)", () => {
    const setLastTab = vi.fn().mockRejectedValue(new Error("save failed"));
    useSettingsStore.setState({ loaded: true, dashboardLastTab: "calendar", setDashboardLastTab: setLastTab } as never);
    const { container } = render(<HomeTab />);
    expect(setLastTab).not.toHaveBeenCalled(); // 시작 탭을 정하는 것만으로는 저장하지 않는다
    fireEvent.click(container.querySelector('[data-home-tab="timeline"]') as HTMLButtonElement);
    expect(setLastTab).toHaveBeenCalledTimes(1);
    // 실패 뒤 설정 스토어가 lastTab 을 되돌려 효과가 다시 돌아도 같은 값은 다시 시도하지 않는다.
    act(() => useSettingsStore.setState({ dashboardLastTab: "calendar" } as never));
    act(() => useSettingsStore.setState({ dashboardLastTab: "map" } as never));
    act(() => useSettingsStore.setState({ dashboardLastTab: "calendar" } as never));
    expect(setLastTab).toHaveBeenCalledTimes(1);
  });

  it("브리프 탭에서 다른 탭으로 가도 브리프 페인은 display:none 으로 남고, 비활성 신호를 받는다", () => {
    const { getByTestId, container } = render(<HomeTab />);
    fireEvent.click(container.querySelector('[data-home-tab="calendar"]') as HTMLButtonElement);
    expect((getByTestId("home-pane-brief") as HTMLElement).style.display).toBe("none");
    expect(getByTestId("brief-tab-stub").getAttribute("data-active")).toBe("0");
  });
});
