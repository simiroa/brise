import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const callSilent = vi.fn();
vi.mock("../lib/invoke", async (orig) => ({ ...(await orig<typeof import("../lib/invoke")>()), callSilent: (...a: unknown[]) => callSilent(...a) }));

import { useNotesStore, useFolderColor, seedFoldersForColor, FOLDER_COLOR_FALLBACK } from "./notes";

const folder = (id: string, color_hue: number | null) => ({ id, name: id, color_hue }) as never;

describe("useFolderColor — 폴더 색 한 관문", () => {
  beforeEach(() => {
    callSilent.mockReset();
    useNotesStore.setState({ folders: [] });
  });

  it("색이 있으면 그 색, 없거나 폴더를 못 찾으면 --muted 하나", () => {
    useNotesStore.setState({ folders: [folder("a", 200), folder("b", null)] });
    expect(renderHook(() => useFolderColor("a")).result.current).toContain("200");
    expect(renderHook(() => useFolderColor("b")).result.current).toBe(FOLDER_COLOR_FALLBACK);
    expect(renderHook(() => useFolderColor("zzz")).result.current).toBe(FOLDER_COLOR_FALLBACK);
    expect(renderHook(() => useFolderColor(null)).result.current).toBe(FOLDER_COLOR_FALLBACK);
  });

  it("폴더 목록이 늦게 와도 따라간다 — 브리프 창은 seedFoldersForColor 가 채운다", async () => {
    callSilent.mockResolvedValue({ folders: [folder("a", 90)] });
    const { result } = renderHook(() => useFolderColor("a"));
    expect(result.current).toBe(FOLDER_COLOR_FALLBACK);
    await act(async () => {
      await seedFoldersForColor();
    });
    expect(result.current).toContain("90");
    await seedFoldersForColor(); // 이미 있으면 다시 읽지 않는다
    expect(callSilent).toHaveBeenCalledTimes(1);
  });
});
