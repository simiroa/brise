import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { addChild, addPoint, emptyDiagram } from "./model";
import { useDiagramDoc } from "./useDiagramDoc";
import type { Section } from "../../lib/commands.gen";

vi.mock("../../stores/notes", () => ({
  useNotesStore: Object.assign(() => ({}), { getState: () => ({ activeNote: null, savedState: "saved", updateSectionBody: async () => {} }) }),
}));
vi.mock("../../lib/sectionBodyCache", () => ({ patchSectionBodyCache: () => {} }));
vi.mock("../../lib/sectionTokens", () => ({ isSectionGated: () => false }));
vi.mock("../../lib/sectionSaveFailures", () => ({ clearSaveFailed: () => {}, markSaveFailed: () => {} }));
vi.mock("../../lib/invoke", () => ({ registerFlush: () => () => {} }));

describe("useDiagramDoc.drop", () => {
  it("직전 단계를 버리되 redo 에 남기지 않는다(undo 는 남긴다)", () => {
    const { result } = renderHook(() => useDiagramDoc({ id: "s1", body_md: "" } as Section));
    act(() => result.current.apply(addChild(emptyDiagram(), undefined, "A").d));
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.drop());
    expect(result.current.d.nodes).toHaveLength(0);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });
});

describe("useDiagramDoc starter marker", () => {
  it("첫 편집이 시작 예시 표지를 지운다", async () => {
    const { starterBody } = await import("./starters");
    const { result } = renderHook(() => useDiagramDoc({ id: "s2", body_md: starterBody("concept") } as Section));
    expect(result.current.d.starter).toBe("concept");
    act(() => result.current.apply(addChild(result.current.d, undefined, "X").d));
    expect(result.current.d.starter).toBeUndefined();
  });
});

describe("useDiagramDoc 포인트", () => {
  it("포인트를 찍기 전의 편집을 undo·redo 해도 위치 기록이 남는다", () => {
    const { result } = renderHook(() => useDiagramDoc({ id: "s3", body_md: "" } as Section));
    const a = addChild(emptyDiagram(), undefined, "A");
    act(() => result.current.apply(a.d));
    act(() => result.current.apply(addPoint(result.current.d, "q1", a.id), { silent: true }));
    act(() => result.current.undo());
    expect(result.current.d.nodes).toHaveLength(0);
    expect(result.current.d.points?.map((p) => p.id)).toEqual(["q1"]);
    act(() => result.current.redo());
    expect(result.current.d.points).toHaveLength(1);
  });
});
