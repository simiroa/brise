import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("./invoke", () => ({
  call: vi.fn(async () => ({})),
  callSilent: vi.fn(async () => ({})),
  registerFlush: () => () => {},
  flushAll: async () => {},
  emitNotice: () => {},
}));

import { useFolderFilter } from "./useFolderFilter";
import { folderFilterScope } from "./folderScope";
import { useNotesStore } from "../stores/notes";
import { useSearchStore, countActiveFilterAxes, isSearchFiltered } from "../stores/search";

const f = (id: string, parent: string | null = null) => ({ id, parent_id: parent, workspace_id: "w", name: id, position: 1, is_open: true, note_count: 0, color_hue: null, icon: null, rules: null, search_excluded: false, ai_excluded: false }) as never;

describe("폴더 필터 범위 (W11)", () => {
  it("folderFilterScope: 고른 폴더 + 하위 폴더, 없는 id·null 은 필터 없음(null)", () => {
    const folders = [f("a"), f("a1", "a"), f("b")];
    expect([...folderFilterScope(folders, "a")!].sort()).toEqual(["a", "a1"]);
    expect([...folderFilterScope(folders, "b")!]).toEqual(["b"]);
    expect(folderFilterScope(folders, "gone")).toBeNull();
    expect(folderFilterScope(folders, null)).toBeNull();
  });

  it("제외(filter-axes W6): 여집합 — 고른 폴더와 하위 폴더만 빠지고, 낡은 id 면 여전히 필터 없음", () => {
    const folders = [f("a"), f("a1", "a"), f("b"), f("c")];
    expect([...folderFilterScope(folders, "a", true)!].sort()).toEqual(["b", "c"]);
    expect(folderFilterScope(folders, "gone", true)).toBeNull();
    const inc = folderFilterScope(folders, "a")!;
    const exc = folderFilterScope(folders, "a", true)!;
    for (const x of folders as unknown as { id: string }[]) expect(inc.has(x.id)).toBe(!exc.has(x.id));
  });

  it("useFolderFilter 는 exclude 를 함께 돌려주고, 필터가 없으면 exclude 도 false", () => {
    useNotesStore.setState({ folders: [f("a"), f("b")] } as never);
    useSearchStore.setState({ folderFilter: "a", folderFilterExclude: true } as never);
    const { result } = renderHook(() => useFolderFilter());
    expect(result.current.exclude).toBe(true);
    expect([...result.current.scope!]).toEqual(["b"]);
    act(() => useSearchStore.setState({ folderFilter: null } as never));
    expect(result.current.exclude).toBe(false);
    expect(result.current.scope).toBeNull();
    useSearchStore.setState({ folderFilterExclude: false } as never);
  });

  it("useFolderFilter: 낡은 id(삭제·다른 노트북)는 id·scope 모두 null — 다섯 탭이 비지 않는다", () => {
    useNotesStore.setState({ folders: [f("a"), f("b")] } as never);
    useSearchStore.setState({ folderFilter: "a" } as never);
    const { result } = renderHook(() => useFolderFilter());
    expect(result.current.id).toBe("a");
    expect(result.current.scope!.has("a")).toBe(true);
    act(() => useNotesStore.setState({ folders: [f("b")] } as never));
    expect(result.current.id).toBeNull();
    expect(result.current.scope).toBeNull();
  });

  it("폴더가 목록에서 사라지면 저장된 folderFilter 도 비워진다(notes 스토어 가드)", () => {
    useNotesStore.setState({ folders: [f("a"), f("b")] } as never);
    useSearchStore.setState({ folderFilter: "a" } as never);
    act(() => useNotesStore.setState({ folders: [f("b")] } as never));
    expect(useSearchStore.getState().folderFilter).toBeNull();
  });

  it("적재 전(폴더 목록이 빈) 동안에는 필터를 건드리지 않는다", () => {
    useNotesStore.setState({ folders: [f("a")] } as never);
    useSearchStore.setState({ folderFilter: "a" } as never);
    act(() => useNotesStore.setState({ folders: [] } as never));
    expect(useSearchStore.getState().folderFilter).toBe("a");
    useSearchStore.setState({ folderFilter: null } as never);
  });

  it("활성 축 개수·필터 여부에 폴더가 들어간다(SearchBox 활성 표시)", () => {
    const base = { query: "", yearFrom: 1900, yearTo: 2000, yearBounds: { min: 1900, max: 2000 }, selectedTags: [], regionFilter: null, statusFilter: [], dateRange: null };
    expect(countActiveFilterAxes(base)).toBe(0);
    expect(countActiveFilterAxes({ ...base, folderFilter: "a" })).toBe(1);
    expect(isSearchFiltered({ ...base, folderFilter: "a" })).toBe(true);
  });
});
