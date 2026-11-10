import { describe, it, expect } from "vitest";
import { folderTreeRows } from "./folderTreeRows";
import type { Folder } from "../../lib/commands.gen";

const f = (id: string, position: number, parent: string | null = null): Folder =>
  ({ id, workspace_id: "w", name: id, position, is_open: true, note_count: 0, color_hue: null, icon: null, rules: null, search_excluded: false, ai_excluded: false, parent_id: parent }) as Folder;

describe("folderTreeRows", () => {
  it("부모 → 자식 순서로 펴고 깊이를 준다(형제는 position 순)", () => {
    const rows = folderTreeRows([f("b", 2), f("a", 1), f("a2", 2, "a"), f("a1", 1, "a"), f("a1x", 1, "a1")]);
    expect(rows.map((r) => `${r.folder.id}:${r.depth}`)).toEqual(["a:0", "a1:1", "a1x:2", "a2:1", "b:0"]);
  });

  it("position 이 같으면 목록 순서가 동률을 깬다", () => {
    expect(folderTreeRows([f("x", 1), f("y", 1), f("z", 1)]).map((r) => r.folder.id)).toEqual(["x", "y", "z"]);
  });

  it("부모가 목록에 없는 폴더는 최상위로 올린다", () => {
    const rows = folderTreeRows([f("orphan", 1, "gone"), f("root", 2)]);
    expect(rows.map((r) => `${r.folder.id}:${r.depth}`)).toEqual(["orphan:0", "root:0"]);
  });

  it("순환 참조·자기 부모가 있어도 끝나고, 폴더는 사라지지 않고 한 번씩만 나온다", () => {
    const rows = folderTreeRows([f("self", 1, "self"), f("a", 2, "b"), f("b", 3, "a")]);
    expect(rows.map((r) => r.folder.id).sort()).toEqual(["a", "b", "self"]);
  });

  it("빈 목록", () => {
    expect(folderTreeRows([])).toEqual([]);
  });
});
