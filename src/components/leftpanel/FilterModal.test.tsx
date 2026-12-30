import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { FilterModal } from "./FilterModal";
import { useUiStore } from "../../stores/ui";
import { useSearchStore, countActiveFilterAxes } from "../../stores/search";
import { useNotesStore } from "../../stores/notes";
import { useTaxonomyStore } from "../../stores/taxonomy";
import { useSettingsStore } from "../../stores/settings";
import { t } from "../../i18n/t";
import { builtInStatusLabel } from "../../lib/status";

vi.mock("../../lib/invoke", () => ({
  call: vi.fn(async () => ({})),
  callSilent: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: vi.fn(() => () => {}),
  emitNotice: vi.fn(),
}));

global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

describe("FilterModal", () => {
  beforeEach(() => {
    useUiStore.setState({ filtersOpen: false });
    useSearchStore.setState({
      query: "",
      yearBounds: { min: 1900, max: 2000 },
      yearFrom: 1900,
      yearTo: 2000,
      selectedTags: [],
      excludedTags: [],
      tagMode: "and",
      statusFilter: [],
      excludedStatuses: [],
      dateRange: null,
      regionFilter: null,
      folderFilter: null,
    } as never);
    useNotesStore.setState({
      folders: [],
      notesByFolder: {},
      tagCounts: { fantasy: 3, scifi: 1 },
      tagColors: {},
    });
    useTaxonomyStore.setState({
      workspaceId: "ws1",
      regions: [
        { id: "r1", name: "서울" } as never,
        { id: "r2", name: "부산" } as never,
      ],
      eras: [],
      statuses: [],
      loaded: true,
    });
  });

  it("renders nothing when closed", () => {
    const { container } = render(<FilterModal />);
    expect(container.firstChild).toBeNull();
  });

  it("renders a dialog with all 4 sections when open", () => {
    useUiStore.setState({ filtersOpen: true });
    render(<FilterModal />);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(t("search.filter_section_status"))).toBeTruthy();
    expect(screen.getByText(t("search.mode_tags"))).toBeTruthy();
    expect(screen.getByText(t("search.mode_region"))).toBeTruthy();
    expect(screen.getByText(t("search.filter_section_date"))).toBeTruthy();
  });

  it("region chip click sets regionFilter; re-click clears it", () => {
    useUiStore.setState({ filtersOpen: true });
    render(<FilterModal />);
    fireEvent.click(screen.getByText("서울"));
    expect(useSearchStore.getState().regionFilter).toEqual({ kind: "region", name: "서울" });
    fireEvent.click(screen.getByText("서울"));
    expect(useSearchStore.getState().regionFilter).toBeNull();
  });

  it("tag search input filters the cloud", () => {
    useUiStore.setState({ filtersOpen: true });
    render(<FilterModal />);
    expect(screen.getByText("fantasy")).toBeTruthy();
    expect(screen.getByText("scifi")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(t("search.filter_tag_search")), {
      target: { value: "fan" },
    });
    expect(screen.getByText("fantasy")).toBeTruthy();
    expect(screen.queryByText("scifi")).toBeNull();
  });

  it("reset clears every filter axis", () => {
    useUiStore.setState({ filtersOpen: true });
    useSearchStore.setState({
      query: "hello",
      yearFrom: 1950,
      yearTo: 1990,
      selectedTags: ["fantasy"],
      regionFilter: { kind: "none" },
      statusFilter: ["done"],
      dateRange: "last7",
    });
    render(<FilterModal />);
    fireEvent.click(screen.getByText(t("search.filter_reset")));
    expect(countActiveFilterAxes(useSearchStore.getState())).toBe(0);
  });

  describe("포함|제외 토글 (filter-axes W3)", () => {
    beforeEach(() => useUiStore.setState({ filtersOpen: true }));

    it("상태 — 제외 모드에서 누르면 제외 목록이 켜지고, 포함으로 돌아가 누르면 반대쪽에서 빠진다", () => {
      render(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-status-mode-exclude"));
      fireEvent.click(screen.getByText(builtInStatusLabel("done")));
      expect(useSearchStore.getState().excludedStatuses).toEqual(["done"]);
      expect(useSearchStore.getState().statusFilter).toEqual([]);
      fireEvent.click(screen.getByTestId("filter-status-mode-include"));
      fireEvent.click(screen.getByText(builtInStatusLabel("done")));
      expect(useSearchStore.getState().statusFilter).toEqual(["done"]);
      expect(useSearchStore.getState().excludedStatuses).toEqual([]);
    });

    it("태그 — 제외 모드 클릭은 바꿔치기 없이 토글", () => {
      render(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-tag-axis-mode-exclude"));
      fireEvent.click(screen.getByText("fantasy"));
      fireEvent.click(screen.getByText("scifi"));
      expect(useSearchStore.getState().excludedTags).toEqual(["fantasy", "scifi"]);
      expect(useSearchStore.getState().selectedTags).toEqual([]);
    });

    it("제외만 걸린 채 열면 제외 모드로 연다", () => {
      useSearchStore.setState({ excludedTags: ["fantasy"] } as never);
      render(<FilterModal />);
      expect(screen.getByTestId("filter-tag-axis-mode-exclude").getAttribute("aria-checked")).toBe("true");
    });

    it("태그 맞춤 방식은 포함 태그가 둘 이상일 때만 보이고 tagMode 를 바꾼다", () => {
      useSearchStore.setState({ selectedTags: ["fantasy"] } as never);
      const { rerender } = render(<FilterModal />);
      expect(screen.queryByTestId("filter-tag-mode")).toBeNull();
      useSearchStore.setState({ selectedTags: ["fantasy", "scifi"] } as never);
      rerender(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-tag-mode-or"));
      expect(useSearchStore.getState().tagMode).toBe("or");
    });

    it("지역 — 걸린 값은 모드를 바꾸면 바로 뒤집히고, 비었을 때 고른 모드는 다음 칩의 뜻이 된다", () => {
      render(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-region-mode-exclude"));
      fireEvent.click(screen.getByText("서울"));
      expect(useSearchStore.getState().regionFilter).toEqual({ kind: "region", name: "서울", exclude: true });
      fireEvent.click(screen.getByTestId("filter-region-mode-include"));
      expect(useSearchStore.getState().regionFilter).toEqual({ kind: "region", name: "서울" });
      fireEvent.click(screen.getByText("서울"));
      expect(useSearchStore.getState().regionFilter).toBeNull();
    });
  });

  describe("기간 직접 지정 (filter-axes W4)", () => {
    beforeEach(() => useUiStore.setState({ filtersOpen: true }));

    it("날짜를 넣으면 칩이 꺼지고, 칩을 누르면 날짜가 빈다", () => {
      useSearchStore.setState({ dateRange: "last7" } as never);
      render(<FilterModal />);
      fireEvent.change(screen.getByTestId("date-range-to"), { target: { value: "2026-11-23" } });
      expect(useSearchStore.getState().dateRange).toEqual({ to: "2026-11-23" });
      fireEvent.click(screen.getByText(t("search.date_range_last30")));
      expect(useSearchStore.getState().dateRange).toBe("last30");
      expect((screen.getByTestId("date-range-to") as HTMLInputElement).value).toBe("");
    });

    it("시작 > 끝은 받지 않는다(서버 VALIDATION 을 화면에서 막는다)", () => {
      useSearchStore.setState({ dateRange: { to: "2026-11-01" } } as never);
      render(<FilterModal />);
      fireEvent.change(screen.getByTestId("date-range-from"), { target: { value: "2026-11-05" } });
      expect(useSearchStore.getState().dateRange).toEqual({ to: "2026-11-01" });
    });
  });

  describe("저장된 필터 (filter-axes W5)", () => {
    beforeEach(() => {
      useUiStore.setState({ filtersOpen: true });
      useSettingsStore.setState({ filterPresets: [] } as never);
    });

    it("조건이 없고 저장된 것도 없으면 구역이 없다", () => {
      render(<FilterModal />);
      expect(screen.queryByTestId("filter-presets")).toBeNull();
    });

    it("지금 조건을 이름 붙여 저장하고(settings_set), 비운 뒤 칩을 누르면 그 조건이 돌아오며, 다시 누르면 풀린다", async () => {
      useSearchStore.setState({ statusFilter: ["done"], excludedTags: ["scifi"], query: "keep" } as never);
      render(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-preset-save"));
      fireEvent.change(screen.getByTestId("filter-preset-name"), { target: { value: "  끝난 것  " } });
      fireEvent.keyDown(screen.getByTestId("filter-preset-name"), { key: "Enter" });
      const saved = useSettingsStore.getState().filterPresets;
      expect(saved).toHaveLength(1);
      expect(saved[0].name).toBe("끝난 것");
      expect(saved[0].axes).toMatchObject({ statusFilter: ["done"], excludedTags: ["scifi"] });
      expect(saved[0].axes).not.toHaveProperty("query");
      const { call } = await import("../../lib/invoke");
      expect(call).toHaveBeenCalledWith("settings_set", { entries: { filter_presets: saved } });

      fireEvent.click(screen.getByText(t("search.filter_reset")));
      expect(useSearchStore.getState().statusFilter).toEqual([]);
      fireEvent.click(screen.getByText("끝난 것"));
      expect(useSearchStore.getState().statusFilter).toEqual(["done"]);
      expect(useSearchStore.getState().excludedTags).toEqual(["scifi"]);
      fireEvent.click(screen.getByText("끝난 것"));
      expect(useSearchStore.getState().statusFilter).toEqual([]);
    });

    it("같은 이름으로 저장하면 덮어쓴다", () => {
      useSettingsStore.setState({ filterPresets: [{ id: "p1", name: "A", axes: { statusFilter: ["done"] } }] } as never);
      useSearchStore.setState({ statusFilter: ["in_progress"] } as never);
      render(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-preset-save"));
      fireEvent.change(screen.getByTestId("filter-preset-name"), { target: { value: "A" } });
      fireEvent.keyDown(screen.getByTestId("filter-preset-name"), { key: "Enter" });
      const saved = useSettingsStore.getState().filterPresets;
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ id: "p1", axes: { statusFilter: ["in_progress"] } });
    });

    it("저장 실패면 목록을 되돌린다", async () => {
      const { call } = await import("../../lib/invoke");
      vi.mocked(call).mockRejectedValueOnce(new Error("boom"));
      useSearchStore.setState({ statusFilter: ["done"] } as never);
      render(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-preset-save"));
      fireEvent.change(screen.getByTestId("filter-preset-name"), { target: { value: "X" } });
      fireEvent.keyDown(screen.getByTestId("filter-preset-name"), { key: "Enter" });
      await vi.waitFor(() => expect(useSettingsStore.getState().filterPresets).toEqual([]));
    });
  });

  describe("폴더 필터 구역 (W9 — 대시보드 상단 필터가 사이드바로 옮겨 옴)", () => {
    const folder = (id: string, name: string, position: number, parent: string | null = null) =>
      ({ id, workspace_id: "w", name, position, is_open: true, note_count: 0, color_hue: 120, icon: null, rules: null, search_excluded: false, ai_excluded: false, parent_id: parent }) as never;

    it("폴더가 둘 이상이면 트리(들여쓰기)로 보이고, 고르면 folderFilter 가 켜지며 다시 누르면 풀린다", () => {
      useNotesStore.setState({ folders: [folder("f1", "Work", 1), folder("f2", "Life", 2), folder("f1a", "Project A", 1, "f1")] } as never);
      useUiStore.setState({ filtersOpen: true });
      render(<FilterModal />);
      const rows = screen.getAllByTestId("filter-folder");
      expect(rows.map((r) => r.textContent)).toEqual(["Work", "Project A", "Life"]);
      expect(rows[1].style.paddingLeft).toContain("1 *");
      fireEvent.click(rows[0]);
      expect(useSearchStore.getState().folderFilter).toBe("f1");
      expect(screen.getAllByTestId("filter-folder")[0].getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(screen.getAllByTestId("filter-folder")[0]);
      expect(useSearchStore.getState().folderFilter).toBeNull();
    });

    it("제외 모드(filter-axes W6) — 걸린 폴더가 바로 제외로 뒤집히고, 초기화가 모드도 되돌린다", () => {
      useNotesStore.setState({ folders: [folder("f1", "Work", 1), folder("f2", "Life", 2)] } as never);
      useSearchStore.setState({ folderFilter: "f1", folderFilterExclude: false } as never);
      useUiStore.setState({ filtersOpen: true });
      render(<FilterModal />);
      fireEvent.click(screen.getByTestId("filter-folder-mode-exclude"));
      expect(useSearchStore.getState().folderFilterExclude).toBe(true);
      expect(useSearchStore.getState().folderFilter).toBe("f1");
      fireEvent.click(screen.getByText(t("search.filter_reset")));
      expect(useSearchStore.getState().folderFilter).toBeNull();
      expect(useSearchStore.getState().folderFilterExclude).toBe(false);
    });

    it("폴더가 하나뿐이면 구역이 없다", () => {
      useNotesStore.setState({ folders: [folder("only", "Only", 1)] } as never);
      useUiStore.setState({ filtersOpen: true });
      render(<FilterModal />);
      expect(screen.queryByTestId("filter-folders")).toBeNull();
    });

    it("초기화는 폴더 필터도 푼다 — 활성 축 개수(사이드바 활성 표시)에는 들어간다", () => {
      useSearchStore.setState({ folderFilter: "f1" } as never);
      expect(countActiveFilterAxes(useSearchStore.getState())).toBe(1);
      useUiStore.setState({ filtersOpen: true });
      render(<FilterModal />);
      fireEvent.click(screen.getByText(t("search.filter_reset")));
      expect(useSearchStore.getState().folderFilter).toBeNull();
    });
  });
});
