// 빠른 보기 4줄(B3) — 정리 전(미분류, 비어도 고정) · 즐겨찾기 · 최근(최대 10개) · 위키(브레인 켜짐일 때만) · 맨 아래 보관함·휴지통.
import { describe, expect, it } from "vitest";
import { flattenRows, type FlattenRowsInput, type TreeRow } from "./rows";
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
  inboxId: "ib",
  inboxOpen: false,
  inboxNotes: [],
  draftFolderId: null,
};

const folder = (id: string, extra: Partial<Folder> = {}): Folder => ({
  id, workspace_id: "w", name: id, position: 0, is_open: false, note_count: 1, color_hue: null, icon: null, rules: null,
  search_excluded: false, ai_excluded: false, auto_role: null, parent_id: null, ...extra,
});
const note = (id: string) => ({ id, folder_id: "x", title: id }) as unknown as NoteSummary;

const kinds = (rows: TreeRow[]) => rows.map((r) => (r.kind === "note" ? `note:${r.note.id}` : r.kind === "folder" ? `folder:${r.folder.id}` : r.kind));

describe("flattenRows — 빠른 보기 4줄 및 하단 보관함·휴지통 (B3)", () => {
  it("미분류가 비어 있어도 빠른 보기 첫 줄을 유지하고, 브레인이 꺼져 있으면 위키 줄을 생략한다", () => {
    const rows = flattenRows({ ...base, folders: [folder("f1")] });
    expect(kinds(rows)).toEqual(["inbox_hdr", "favorites_hdr", "recent_hdr", "divider", "section_hdr", "folder:f1"]);
  });

  it("브레인이 켜져 있고 위키 폴더가 있으면 4줄 순서대로 서고, 보관함·휴지통은 맨 아래 구분선 뒤에 놓인다", () => {
    const wiki = folder("wf", { name: "위키", auto_role: "wiki", is_open: false });
    const rows = flattenRows({
      ...base,
      folders: [folder("f1"), wiki],
      wikiFolder: wiki,
      wikiNotes: [note("w1")],
      archiveCount: 2,
      trashCount: 3,
    });
    expect(kinds(rows)).toEqual([
      "inbox_hdr",
      "favorites_hdr",
      "recent_hdr",
      "wiki_hdr",
      "divider",
      "section_hdr",
      "folder:f1",
      "folder:wf",
      "divider",
      "archive",
      "trash",
    ]);
  });

  it("위키 폴더의 is_open 을 공유해 빠른 보기와 폴더 트리가 함께 펼쳐지고 접힌다", () => {
    const wiki = folder("wf", { name: "위키", auto_role: "wiki", is_open: true });
    const rows = flattenRows({
      ...base,
      folders: [wiki],
      filteredByFolder: { wf: [note("w1")] },
      wikiFolder: wiki,
      wikiNotes: [note("w1")],
    });
    expect(kinds(rows)).toEqual(["inbox_hdr", "favorites_hdr", "recent_hdr", "wiki_hdr", "note:w1", "divider", "section_hdr", "folder:wf", "note:w1"]);
  });

  it("최근은 펼쳤을 때 최대 10개만 그리고 단수 1의 가지 선을 가진다", () => {
    const many = Array.from({ length: 14 }, (_, i) => note(`r${i}`));
    const rows = flattenRows({ ...base, recentOpen: true, recentNotes: many, folders: [folder("f1")] });
    const notes = rows.filter((r) => r.kind === "note");
    expect(notes).toHaveLength(10);
    expect((notes[0] as { guide?: { depth: number; last: boolean } }).guide).toEqual({ depth: 1, last: false, up: 0 });
    expect((notes[9] as { guide?: { depth: number; last: boolean } }).guide).toEqual({ depth: 1, last: true, up: 0 });
  });
});
