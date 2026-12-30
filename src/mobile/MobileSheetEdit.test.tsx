import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MobileSheetEdit } from "./MobileSheetEdit";
import { applyPatch, emptySheet, serializeSheet } from "../lib/sheet/types";
import type { Section } from "../lib/commands.gen";

const h = vi.hoisted(() => ({ persist: vi.fn(), notice: vi.fn() }));
vi.mock("../lib/sheet/persist", () => ({ persistSheetCells: h.persist, patchSheetSectionCache: vi.fn() }));
vi.mock("../lib/invoke", () => ({ emitNotice: h.notice, call: vi.fn(), callSilent: vi.fn(), registerFlush: () => () => {} }));
vi.mock("../lib/diag", () => ({ reportFallback: vi.fn(), logError: vi.fn() }));

const sec = { id: "s1", kind: "sheet", body_md: serializeSheet(applyPatch(emptySheet(), { A1: { raw: "10" }, A2: { raw: "=A1*2" } })) } as unknown as Section;

beforeEach(() => h.persist.mockReset().mockResolvedValue(undefined));

describe("MobileSheetEdit", () => {
  it("수식 결과를 보여 주고, 셀을 탭해 고치면 sheet_set_cells 경로로 저장한다", async () => {
    render(<MobileSheetEdit section={sec} readOnly={false} />);
    expect(screen.getByTestId("msheet-A2").textContent).toBe("20");
    fireEvent.click(screen.getByTestId("msheet-A1"));
    fireEvent.change(screen.getByTestId("msheet-input"), { target: { value: "7" } });
    fireEvent.click(screen.getByTestId("msheet-save"));
    await waitFor(() => expect(h.persist).toHaveBeenCalledWith("s1", { A1: { raw: "7" } }));
    await waitFor(() => expect(screen.getByTestId("msheet-A2").textContent).toBe("14"));
  });
  it("저장 중 중복 제출을 막고 이후 입력을 보존한다", async () => {
    let finish!: () => void;
    h.persist.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    render(<MobileSheetEdit section={sec} readOnly={false} />);
    fireEvent.click(screen.getByTestId("msheet-A1"));
    const input = screen.getByTestId("msheet-input");
    fireEvent.change(input, { target: { value: "7" } });
    fireEvent.click(screen.getByTestId("msheet-save"));
    fireEvent.click(screen.getByTestId("msheet-save"));
    expect(h.persist).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: "78" } });
    finish();
    await waitFor(() => expect(screen.getByTestId("msheet-A2").textContent).toBe("14"));
    expect(screen.getByTestId("msheet-input")).toHaveProperty("value", "78");
  });
  it("읽기 전용이면 탭해도 입력창이 안 열린다", () => {
    render(<MobileSheetEdit section={sec} readOnly />);
    fireEvent.click(screen.getByTestId("msheet-A1"));
    expect(screen.queryByTestId("msheet-input")).toBeNull();
  });
});
