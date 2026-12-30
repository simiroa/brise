// 가지 선(B2) — flattenRows 가 행마다 싣는 guide(단수·마지막 여부·위 단 선 계속 여부).
import { describe, expect, it } from "vitest";
import { applyGuides, flattenRows, rowHeightOf, type FlattenRowsInput, type TreeRow } from "./rows";
import type { Folder, NoteSummary } from "../../../lib/commands.gen";

const base: FlattenRowsInput = {
  searchActive: false,
  filteredSearchResults: [],
  favoritesOpen: false,
  favoriteNotes: [],
  trashCount: 0,
  sectionTrashCount: 0,
  archiveCount: 0,
  folders: [],
  filteredByFolder: {},
  tagRegionFilterActive: false,
  visibleTreeCount: 0,
  inboxId: null,
  inboxOpen: true,
  inboxNotes: [],
  draftFolderId: null,
};
const folder = (id: string, parent_id: string | null = null, is_open = true, extra: Partial<Folder> = {}): Folder => ({
  id, workspace_id: "w", name: id, position: 0, is_open, note_count: 1, color_hue: null, icon: null, rules: null,
  search_excluded: false, ai_excluded: false, auto_role: null, parent_id, ...extra,
});
const note = (id: string) => ({ id, folder_id: "x", title: id }) as unknown as NoteSummary;

/** "id:단수[L][^up비트]" — L = 마지막 형제, ^ 뒤는 위 단 선이 계속되는 단(비트). 선이 없는 행은 id 만. */
const sketch = (rows: TreeRow[]) =>
  rows
    .filter((r) => r.kind === "folder" || r.kind === "note" || r.kind === "draft")
    .map((r) => {
      const id = r.kind === "folder" ? r.folder.id : r.kind === "note" ? r.note.id : "draft";
      const g = (r as { guide?: { depth: number; last: boolean; up: number } }).guide;
      return g ? `${id}:${g.depth}${g.last ? "L" : ""}${g.up ? `^${g.up}` : ""}` : id;
    });

describe("flattenRows — 가지 선", () => {
  it("하위 폴더가 먼저, 부모 노트가 뒤: 부모의 마지막 노트에서 선이 끝나고 위 단 선은 하위 폴더의 노트를 지나 계속된다", () => {
    const folders = [folder("p"), folder("c1", "p"), folder("c2", "p", false), folder("other")];
    const filteredByFolder = { p: [note("np1"), note("np2")], c1: [note("n1"), note("n2")], other: [note("no")] };
    expect(sketch(flattenRows({ ...base, folders, filteredByFolder }))).toEqual([
      "p",
      "c1:1",
      "n1:2^2", // c1 은 마지막이 아니라 1단 선(비트 1 = 값 2)이 이 줄을 지난다
      "n2:2L^2",
      "c2:1",
      "np1:1",
      "np2:1L",
      "other",
      "no:1L",
    ]);
  });

  it("하위 폴더가 부모의 마지막 자식이면 그 안의 노트에는 위 단 선이 없다", () => {
    const folders = [folder("p"), folder("c1", "p")];
    expect(sketch(flattenRows({ ...base, folders, filteredByFolder: { c1: [note("n1")] } }))).toEqual(["p", "c1:1L", "n1:2L"]);
  });

  it("깊이 3단(묶음 › 작업 폴더 › 하위 폴더 › 노트): 위 두 단의 선이 함께 지난다", () => {
    const folders = [
      folder("b", null, true, { brain_bundle: true }),
      folder("w", "b", true, { auto_role: "work" }),
      folder("s", "w"),
      folder("r", "b", true, { auto_role: "record" }),
    ];
    const filteredByFolder = { s: [note("ns")], w: [note("nw")] };
    expect(sketch(flattenRows({ ...base, folders, filteredByFolder }))).toEqual([
      "b",
      "w:1",
      "s:2^2",
      "ns:3L^6", // 1단(w)·2단(s) 선이 모두 계속 — 비트 1+2 = 값 2+4
      "nw:2L^2",
      "r:1L",
    ]);
  });

  it("드래프트 행은 형제로 센다 — 그 앞의 노트는 마지막이 아니고 드래프트가 마지막", () => {
    const folders = [folder("p")];
    expect(sketch(flattenRows({ ...base, folders, filteredByFolder: { p: [note("n1")] }, draftFolderId: "p" }))).toEqual(["p", "n1:1", "draft:1L"]);
  });

  it("같은 노트가 즐겨찾기와 폴더에 두 번 나와도 행마다 자기 자리의 선을 가진다", () => {
    const folders = [folder("p")];
    const rows = flattenRows({ ...base, folders, filteredByFolder: { p: [note("n1")] }, favoritesOpen: true, favoriteNotes: [note("n1")] });
    expect(sketch(rows)).toEqual(["n1:1L", "p", "n1:1L"]);
  });

  it("미분류 · 즐겨찾기 아래 노트도 한 단 선을 가지고, 휴지통·구분선 같은 행은 선을 끊는다", () => {
    const folders = [folder("p")];
    const rows = flattenRows({
      ...base, folders, filteredByFolder: {}, trashCount: 1, favoritesOpen: true, favoriteNotes: [note("f1"), note("f2")],
      inboxId: "ib", inboxNotes: [note("i1")],
    });
    expect(sketch(rows)).toEqual(["i1:1L", "f1:1", "f2:1L", "p"]);
  });

  it("폴더 구역 이름(section_hdr)은 구분선 바로 뒤에 한 줄로 들어가고 높이가 있다", () => {
    const rows = flattenRows({ ...base, folders: [folder("p")], filteredByFolder: {} });
    const i = rows.findIndex((r) => r.kind === "divider");
    expect(rows[i + 1]?.kind).toBe("section_hdr");
    expect(rowHeightOf(rows[i + 1]!, false)).toBeGreaterThan(0);
    expect(rowHeightOf(rows[i + 1]!, false)).toBeLessThan(rowHeightOf(rows[i]!, false) * 3);
  });

  it("applyGuides 는 단수 없는 행을 그대로 두고 입력을 바꾸지 않는다", () => {
    const g = { depth: 1, last: false, up: 0 };
    const input: TreeRow[] = [{ kind: "trash" }, { kind: "note", note: note("a"), indented: true, guide: g }];
    const out = applyGuides(input);
    expect(out[0]).toBe(input[0]);
    expect(g.last).toBe(false);
    expect((out[1] as { guide: { last: boolean } }).guide.last).toBe(true);
  });
});
