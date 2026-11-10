import { describe, expect, it } from "vitest";
import { flattenRows, type FlattenRowsInput } from "./rows";

const base: FlattenRowsInput = {
  searchActive: true,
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

describe("flattenRows — 검색 대기/0건 구분 (L-4)", () => {
  it("응답 대기 중 빈 결과는 search_pending 이지 search_empty 가 아니다", () => {
    expect(flattenRows({ ...base, searching: true }).map((r) => r.kind)).toEqual(["search_pending"]);
  });

  it("응답이 와서 0건이면 search_empty, 키워드 유무를 싣는다", () => {
    expect(flattenRows({ ...base, searching: false, keywordActive: true })).toEqual([{ kind: "search_empty", keyword: true }]);
    expect(flattenRows({ ...base, searching: false })).toEqual([{ kind: "search_empty", keyword: false }]);
  });
});

describe("flattenRows — 세컨드 브레인 역할 폴더 (WB1)", () => {
  const folder = (id: string, auto_role: string | null = null, is_open = false) => ({
    id, workspace_id: "w", name: id, position: 0, is_open, note_count: 0, color_hue: null, icon: null, rules: null,
    search_excluded: false, ai_excluded: false, auto_role,
  });
  const noRole = { ...base, searchActive: false };
  const kinds = (rows: ReturnType<typeof flattenRows>) => rows.map((r) => (r.kind === "folder" ? `${r.kind}:${r.folder.id}` : r.kind));

  it("세컨드 브레인 묶음 폴더(brain_bundle) 하나만 사용자 폴더 뒤로 가라앉고, 묶음 밖 역할 폴더는 일반 정렬이다(S6)", () => {
    const bundle = { ...folder("brain"), brain_bundle: true };
    const rows = flattenRows({ ...noRole, folders: [bundle, folder("wiki", "wiki"), folder("a"), folder("src", "source"), folder("b")] });
    expect(kinds(rows).filter((k) => k.startsWith("folder:"))).toEqual(["folder:wiki", "folder:a", "folder:src", "folder:b", "folder:brain"]);
  });

  it("묶음 폴더가 없으면(포인터가 끊김) 아무것도 가라앉지 않는다", () => {
    const rows = flattenRows({ ...noRole, folders: [folder("wiki", "wiki"), folder("a")] });
    expect(kinds(rows).filter((k) => k.startsWith("folder:"))).toEqual(["folder:wiki", "folder:a"]);
  });
});
