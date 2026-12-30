import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { SheetDock, resolveSheetDockCtx, type SheetDockCtx, type SheetDockProps } from "./SheetDock";
import { t } from "../../i18n/t";

afterEach(() => cleanup());

const CELL: SheetDockCtx = { kind: "cell", label: "C3" };

function setup(over: Partial<SheetDockProps> = {}) {
  const props: SheetDockProps = {
    canUndo: false,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onSetFormat: vi.fn(),
    onSetDecimals: vi.fn(),
    onInsertRow: vi.fn(),
    onDeleteRow: vi.fn(),
    onInsertCol: vi.fn(),
    onDeleteCol: vi.fn(),
    onAddRow: vi.fn(),
    onAddCol: vi.fn(),
    onSortAsc: vi.fn(),
    onSortDesc: vi.fn(),
    onClear: vi.fn(),
    canClear: true,
    onOpenChart: vi.fn(),
    onExportCsv: vi.fn(),
    ctx: CELL,
    ...over,
  };
  render(<SheetDock {...props} />);
  return props;
}

const btn = (id: string) => screen.getByTestId(id) as HTMLButtonElement;

describe("resolveSheetDockCtx", () => {
  const size = { rows: 10, cols: 5 };
  const active = { row: 2, col: 2 };
  it.each([
    ["no range = cell", null, "cell", "C3"],
    ["1x1 range = cell", { r1: 2, c1: 2, r2: 2, c2: 2 }, "cell", "C3"],
    ["block = range", { r1: 2, c1: 2, r2: 5, c2: 3 }, "range", "C3:D6"],
    ["full-width single row = row", { r1: 2, c1: 0, r2: 2, c2: 4 }, "row", () => t("dock.seg_row", { n: 3 })],
    ["full-height single col = col", { r1: 0, c1: 2, r2: 9, c2: 2 }, "col", () => t("dock.seg_col", { col: "C" })],
    ["several header rows = range (tools only act on the active row)", { r1: 2, c1: 0, r2: 4, c2: 4 }, "range", "A3:E5"],
    ["select-all = range", { r1: 0, c1: 0, r2: 9, c2: 4 }, "range", "A1:E10"],
  ])("%s", (_n, range, kind, label) => {
    expect(resolveSheetDockCtx({ range }, active, size)).toEqual({ kind, label: typeof label === "function" ? label() : label });
  });
});

describe("SheetDock", () => {
  it("is a toolbar; fixed zone has undo/redo, format and decimals; path shows the label", () => {
    setup();
    expect(screen.getByRole("toolbar").getAttribute("data-testid")).toBe("sheet-dock");
    expect(screen.getByTestId("sheet-format-trigger")).toBeTruthy();
    expect(btn("sheet-dp-less")).toBeTruthy();
    expect(screen.getByTestId("editor-dock-path").textContent).toBe("C3");
  });

  it("셀: 지우기만 — 구조 편집·차트는 없다", () => {
    setup();
    expect(btn("sheet-clear")).toBeTruthy();
    expect(screen.queryByLabelText(t("editor.sheet_insert_row_above"))).toBeNull();
    expect(screen.queryByLabelText(t("editor.sheet_chart"))).toBeNull();
  });

  it("범위: 통계 + 지우기 + 차트", () => {
    const p = setup({ ctx: { kind: "range", label: "C3:D6" }, stats: { sum: 10, count: 4, cells: 8, skipped: false } });
    expect(screen.getByTestId("sheet-dock-stat").textContent).toBe(t("dock.stat_numbers", { sum: "10", avg: "2.5", count: 4 }));
    fireEvent.click(screen.getByLabelText(t("editor.sheet_chart")));
    expect(p.onOpenChart).toHaveBeenCalledTimes(1);
  });

  it("범위에 숫자가 없으면 칸 수를 보여 준다", () => {
    setup({ ctx: { kind: "range", label: "A1:B2" }, stats: { sum: 0, count: 0, cells: 4, skipped: false } });
    expect(screen.getByTestId("sheet-dock-stat").textContent).toBe(t("dock.stat_cells", { n: 4 }));
  });

  it("행: 위에 삽입 · 아래(끝)에 추가 · 삭제가 콜백을 부른다", () => {
    const p = setup({ ctx: { kind: "row", label: "3행" } });
    fireEvent.click(screen.getByLabelText(t("editor.sheet_insert_row_above")));
    fireEvent.click(screen.getByLabelText(t("editor.sheet_add_row")));
    fireEvent.click(screen.getByLabelText(t("editor.sheet_delete_row")));
    expect(p.onInsertRow).toHaveBeenCalledTimes(1);
    expect(p.onAddRow).toHaveBeenCalledTimes(1);
    expect(p.onDeleteRow).toHaveBeenCalledTimes(1);
  });

  it("열: 삽입 · 추가 · 삭제 + 정렬", () => {
    const p = setup({ ctx: { kind: "col", label: "C열" } });
    fireEvent.click(screen.getByLabelText(t("editor.sheet_insert_col_left")));
    fireEvent.click(screen.getByLabelText(t("editor.sheet_add_col")));
    fireEvent.click(screen.getByLabelText(t("editor.sheet_delete_col")));
    fireEvent.click(screen.getByLabelText(t("editor.sheet_sort_asc")));
    fireEvent.click(screen.getByLabelText(t("editor.sheet_sort_desc")));
    expect(p.onInsertCol).toHaveBeenCalledTimes(1);
    expect(p.onAddCol).toHaveBeenCalledTimes(1);
    expect(p.onDeleteCol).toHaveBeenCalledTimes(1);
    expect(p.onSortAsc).toHaveBeenCalledTimes(1);
    expect(p.onSortDesc).toHaveBeenCalledTimes(1);
  });

  it("소수 자릿수 ± 는 비숫자 서식에서 (숨김이 아니라) 비활성", () => {
    setup({ activeFormat: "text", activeDp: 0 });
    expect(btn("sheet-dp-more").disabled).toBe(true);
    expect(btn("sheet-dp-less").disabled).toBe(true);
  });

  it("숫자 서식: − 는 0 에서 잠기고 + 는 6 에서 잠긴다", () => {
    const p = setup({ activeFormat: "currency", activeDp: 0 });
    expect(btn("sheet-dp-less").disabled).toBe(true);
    fireEvent.click(screen.getByTestId("sheet-dp-more"));
    expect(p.onSetDecimals).toHaveBeenCalledWith(1);
  });

  it("소수 자릿수 상한 6", () => {
    setup({ activeFormat: "number", activeDp: 6 });
    expect(btn("sheet-dp-more").disabled).toBe(true);
    expect(btn("sheet-dp-less").disabled).toBe(false);
  });

  it("지울 내용이 없으면 지우기 버튼이 진짜로 비활성", () => {
    setup({ canClear: false });
    expect(btn("sheet-clear").disabled).toBe(true);
  });

  it("서식 팝오버: 트리거는 현재 서식을 접근 이름에 싣고, 고르면 콜백이 온다", () => {
    const p = setup({ activeFormat: "percent" });
    const trigger = screen.getByTestId("sheet-format-trigger");
    expect(trigger.getAttribute("aria-label")).toContain(t("editor.sheet_fmt_percent"));
    expect(screen.queryByTestId("sheet-format-list")).toBeNull();

    fireEvent.click(trigger);
    const list = screen.getByTestId("sheet-format-list");
    expect(list.querySelectorAll('[role="option"]')).toHaveLength(6);
    fireEvent.click(screen.getByText(t("editor.sheet_fmt_date")));
    expect(p.onSetFormat).toHaveBeenCalledWith("date");
    expect(screen.queryByTestId("sheet-format-list")).toBeNull();
  });

  it("⋯ 에 CSV 내보내기가 있다", () => {
    const p = setup();
    fireEvent.click(screen.getByTestId("sheet-dock-more"));
    fireEvent.click(screen.getByTestId("sheet-export-csv"));
    expect(p.onExportCsv).toHaveBeenCalledTimes(1);
  });

  // 2026-09-26: AI 진입점은 노트 제목 줄(☆ 옆) 한 곳 — 섹션 도크에도 두지 않는다.
  it("does not render an AI entry", () => {
    setup();
    expect(screen.queryByTestId("ai-actions-menu")).toBeNull();
  });
});
