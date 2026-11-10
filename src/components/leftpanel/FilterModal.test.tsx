import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { FilterModal } from "./FilterModal";
import { useUiStore } from "../../stores/ui";
import { useSearchStore, countActiveFilterAxes } from "../../stores/search";
import { useNotesStore } from "../../stores/notes";
import { useTaxonomyStore } from "../../stores/taxonomy";
import { t } from "../../i18n/t";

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
      statusFilter: [],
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
