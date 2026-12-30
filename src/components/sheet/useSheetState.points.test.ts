import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useSheetState } from "./useSheetState";
import { registerSheetTarget } from "../../lib/aiSectionBridge";
import { emptySheet, parseSheet, serializeSheet } from "../../lib/sheet/types";
import type { Section } from "../../lib/commands.gen";

const saved: string[] = [];
vi.mock("../../lib/invoke", () => ({ registerFlush: vi.fn(() => () => {}), emitNotice: vi.fn(), call: vi.fn(), callSilent: vi.fn() }));
vi.mock("../../lib/aiSectionBridge", () => ({ registerSheetTarget: vi.fn(() => () => {}) }));
vi.mock("../../stores/notes", () => ({
  useNotesStore: {
    getState: () => ({
      updateSectionBody: (_id: string, text: string) => {
        saved.push(text);
        return Promise.resolve();
      },
      activeNote: null,
    }),
    setState: vi.fn(),
  },
}));

const sec = (body: string): Section => ({ id: "sec-1", name: "S", kind: "sheet", body_md: body, position: 0 });

afterEach(() => {
  vi.useRealTimers();
  saved.length = 0;
});

describe("useSheetState 포인트", () => {
  it("저장할 때 last 를 지금 표시값으로 갱신한다(단일 직렬화 관문)", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSheetState(sec(serializeSheet(emptySheet()))));
    act(() => result.current.setCell("A1", "5"));
    act(() => void result.current.addPoint("p1", "A1"));
    act(() => result.current.setCell("A1", "9"));
    act(() => void vi.advanceTimersByTime(800));
    const body = parseSheet(saved[saved.length - 1])!;
    expect(body.points).toEqual([{ id: "p1", a1: "A1", last: "9" }]);
  });

  it("행 삽입이 포인트를 옮기고 undo 가 되돌린다 — addPoint 는 이력 밖이라 기록이 남는다", () => {
    const { result } = renderHook(() => useSheetState(sec(serializeSheet(emptySheet()))));
    act(() => result.current.setCell("B2", "x"));
    act(() => void result.current.addPoint("p1", "B2"));
    act(() => result.current.insertRow(0));
    expect(result.current.doc.points![0].a1).toBe("B3");
    act(() => result.current.undo());
    expect(result.current.doc.points![0].a1).toBe("B2");
    act(() => result.current.undo()); // setCell 취소 — 포인트는 그대로
    expect(result.current.doc.points).toHaveLength(1);
  });

  it("포인트보다 앞선 구조 편집을 undo 해도 뒤에 찍은 포인트는 남는다", () => {
    const { result } = renderHook(() => useSheetState(sec(serializeSheet(emptySheet()))));
    act(() => result.current.insertRow(0));
    act(() => void result.current.addPoint("p1", "A1"));
    act(() => result.current.undo());
    expect(result.current.doc.points!.map((p) => p.id)).toEqual(["p1"]);
  });

  it("AI 교체: 모델에게 포인트를 안 보이고, 결과가 무엇을 들고 와도 지금 포인트를 유지한다", async () => {
    const { result } = renderHook(() => useSheetState(sec(serializeSheet(emptySheet()))));
    act(() => void result.current.addPoint("p1", "A1"));
    const target = vi.mocked(registerSheetTarget).mock.calls.slice(-1)[0][0]()!;
    expect(parseSheet(target.source)!.points).toBeUndefined();
    await act(async () => {
      await target.replaceSection(serializeSheet({ ...emptySheet(), points: [{ id: "zz", a1: "C3", last: "?" }] }));
    });
    expect(result.current.doc.points!.map((p) => p.id)).toEqual(["p1"]);
  });

  it("셀을 지우는 행 삭제 뒤에는 끊어짐(a1=null)이고 last 가 남는다", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSheetState(sec(serializeSheet(emptySheet()))));
    act(() => result.current.setCell("A2", "42"));
    act(() => void result.current.addPoint("p1", "A2"));
    act(() => result.current.deleteRow(1));
    act(() => void vi.advanceTimersByTime(800));
    expect(parseSheet(saved[saved.length - 1])!.points).toEqual([{ id: "p1", a1: null, last: "42" }]);
  });
});
