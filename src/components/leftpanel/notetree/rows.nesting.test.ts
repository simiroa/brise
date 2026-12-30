// 하위 폴더(1단 중첩) 행 평탄화 — PLAN-2026-10-29-subfolders S4.
import { describe, expect, it } from "vitest";
import { flattenRows, folderMovePlan, type FlattenRowsInput, type TreeRow } from "./rows";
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

const label = (r: TreeRow) =>
  r.kind === "folder" ? `${r.sub ? "  " : ""}folder:${r.folder.id}${r.count !== undefined ? `(${r.count})` : ""}`
  : r.kind === "note" ? `${r.deep ? "    " : "  "}note:${r.note.id}`
  : r.kind;

describe("flattenRows — 하위 폴더", () => {
  const folders = [folder("p"), folder("c1", "p"), folder("c2", "p", false), folder("other")];
  const filteredByFolder = { p: [note("np")], c1: [note("n1")], c2: [note("n2")], other: [note("no")] };
  const rows = (over: Partial<FlattenRowsInput> = {}) =>
    flattenRows({ ...base, folders, filteredByFolder, ...over }).map(label).filter((l) => l !== "favorites_hdr" && l !== "recent_hdr" && l !== "divider" && l !== "section_hdr");

  it("열린 부모 아래에 하위 폴더 행(들여씀), 열린 하위 폴더의 노트(한 단 더), 그 뒤에 부모 자신의 노트", () => {
    expect(rows()).toEqual([
      "folder:p",
      "  folder:c1",
      "    note:n1",
      "  folder:c2",
      "  note:np",
      "folder:other",
      "  note:no",
    ]);
  });

  it("부모를 접으면 하위 폴더와 그 노트가 함께 숨고, 접힌 부모는 자기 + 하위 폴더의 노트 수를 보인다", () => {
    const closed = [folder("p", null, false), folder("c1", "p"), folder("c2", "p", false)];
    const got = flattenRows({ ...base, folders: closed, filteredByFolder }).map(label).filter((l) => l !== "favorites_hdr" && l !== "recent_hdr" && l !== "divider" && l !== "section_hdr");
    expect(got).toEqual(["folder:p(3)"]);
  });

  it("하위 폴더가 없는 접힌 폴더는 count 를 싣지 않는다(note_count 그대로)", () => {
    const got = flattenRows({ ...base, folders: [folder("solo", null, false)], filteredByFolder: {} }).filter((r) => r.kind === "folder");
    expect(got).toEqual([{ kind: "folder", folder: expect.objectContaining({ id: "solo" }) }]);
    expect((got[0] as { count?: number }).count).toBeUndefined();
  });

  it("부모를 목록에서 못 찾는 하위 폴더(미분류가 부모라 빠짐 등)는 최상위로 그린다", () => {
    expect(rows({ folders: [folder("orphan", "gone"), folder("x")] })[0]).toBe("folder:orphan");
  });

  it("묶음 폴더 하나만 맨 아래로 가라앉고, 그 하위 폴더(자료·기록·위키)는 함께 내려간다", () => {
    const fs = [
      folder("brain", null, true, { brain_bundle: true }),
      folder("wiki", "brain", true, { auto_role: "wiki" }),
      folder("a"),
      folder("a1", "a"),
    ];
    const got = flattenRows({ ...base, folders: fs, filteredByFolder: {} }).filter((r) => r.kind === "folder").map((r) => (r.kind === "folder" ? r.folder.id : ""));
    expect(got).toEqual(["a", "a1", "brain", "wiki"]);
  });

  it("드래프트는 그 폴더(하위 폴더 포함) 안에 끼운다", () => {
    const got = rows({ draftFolderId: "c1" });
    expect(got.indexOf("draft")).toBe(got.indexOf("    note:n1") + 1);
  });
});

describe("folderMovePlan — 폴더 끌어 옮기기의 folder_move 인자", () => {
  // 표시 순서: A, P(c1, c2), B, Bundle — 묶음은 목록(DB) 순서상 맨 앞이지만 맨 아래로 그려진다.
  const fs = [
    folder("Bundle", null, true, { brain_bundle: true }),
    folder("A"),
    folder("P"),
    folder("c1", "P"),
    folder("c2", "P"),
    folder("B"),
  ];
  const plan = (d: string, t: string, z: "before" | "after" | "inside") => folderMovePlan(fs, d, t, z);

  it("최상위 앞/뒤: 뒤 = 다음 형제 앞(끄는 폴더 자신은 건너뛴다)", () => {
    expect(plan("B", "A", "before")).toEqual({ parent_id: null, before_id: "A" });
    expect(plan("A", "P", "after")).toEqual({ parent_id: null, before_id: "B" });
  });

  it("묶음 폴더는 before_id 로 보내지 않는다 — 마지막 사용자 폴더 뒤·묶음 앞뒤는 null(맨 뒤)", () => {
    expect(plan("A", "B", "after")).toEqual({ parent_id: null, before_id: null });
    expect(plan("A", "Bundle", "before")).toEqual({ parent_id: null, before_id: null });
    expect(plan("A", "Bundle", "after")).toEqual({ parent_id: null, before_id: null });
  });

  it("하위 폴더 행 앞/뒤 = 그 부모 아래로, 최상위 행 앞/뒤 = 최상위로", () => {
    expect(plan("A", "c2", "before")).toEqual({ parent_id: "P", before_id: "c2" });
    expect(plan("A", "c2", "after")).toEqual({ parent_id: "P", before_id: null });
    expect(plan("c1", "A", "after")).toEqual({ parent_id: null, before_id: "P" });
    expect(plan("c2", "c1", "before")).toEqual({ parent_id: "P", before_id: "c1" });
  });

  it("안으로 = 그 폴더의 하위 폴더 맨 뒤 — 하위 폴더 행·자식 있는 폴더는 불가", () => {
    expect(plan("A", "B", "inside")).toEqual({ parent_id: "B", before_id: null });
    expect(plan("A", "c1", "inside")).toBeNull();
    expect(plan("P", "A", "inside")).toBeNull();
    expect(plan("P", "c1", "before")).toBeNull();
  });

  it("제자리·자기 자신은 null", () => {
    expect(plan("A", "A", "before")).toBeNull();
    expect(plan("A", "P", "before")).toBeNull(); // 이미 P 앞
    expect(plan("P", "A", "after")).toBeNull();
    expect(plan("c1", "c2", "before")).toBeNull();
  });
});

// 묶음 안 깊이 2(PLAN-2026-11-18-brain-methods M2) — 묶음 > 작업 폴더 > 하위 폴더.
describe("flattenRows · folderMovePlan — 묶음 안 깊이 2", () => {
  const folders = [
    folder("b", null, true, { brain_bundle: true }),
    folder("w", "b", true, { auto_role: "work" }),
    folder("s", "w"),
    folder("r", "b", true, { auto_role: "record" }),
    folder("mine"),
  ];
  const filteredByFolder = { s: [note("ns")], w: [note("nw")] };

  it("손주 폴더 행(level2)과 그 노트(deeper)가 부모 노트 앞에", () => {
    const rows = flattenRows({ ...base, folders, filteredByFolder }).filter((r) => r.kind === "folder" || r.kind === "note");
    const s = rows.find((r) => r.kind === "folder" && r.folder.id === "s");
    expect(s && s.kind === "folder" && s.level2).toBe(true);
    const ns = rows.find((r) => r.kind === "note" && r.note.id === "ns");
    expect(ns && ns.kind === "note" && ns.deeper).toBe(true);
    const ids = rows.map((r) => (r.kind === "folder" ? r.folder.id : r.kind === "note" ? r.note.id : ""));
    expect(ids.indexOf("s")).toBeLessThan(ids.indexOf("nw"));
  });

  it("작업 폴더 안으로는 놓을 수 있고, 기록 폴더 안으로는 못 놓는다", () => {
    expect(folderMovePlan(folders, "mine", "w", "inside")).toEqual({ parent_id: "w", before_id: null });
    expect(folderMovePlan(folders, "mine", "r", "inside")).toBeNull();
  });
});
