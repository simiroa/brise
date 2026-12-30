import { describe, expect, it } from "vitest";
import { folderNoteCountWithChildren, folderScopeIds } from "./folderScope";

const folders = [
  { id: "p", parent_id: null, note_count: 2 },
  { id: "c1", parent_id: "p", note_count: 3 },
  { id: "c2", parent_id: "p", note_count: 4 },
  { id: "x", parent_id: null, note_count: 5 },
  { id: "old" /* parent_id 없는 옛 응답 */, note_count: 1 },
];

describe("folderScope", () => {
  it("범위 = 고른 폴더 + 하위 폴더", () => {
    expect(folderScopeIds(folders, "p")).toEqual(["p", "c1", "c2"]);
  });
  it("하위 폴더를 고르면 자기뿐, 자식 없는 폴더도 자기뿐", () => {
    expect(folderScopeIds(folders, "c1")).toEqual(["c1"]);
    expect(folderScopeIds(folders, "x")).toEqual(["x"]);
  });
  it("접힌 부모의 노트 수는 자기 + 하위 합, note_count 자체는 안 바뀐다", () => {
    expect(folderNoteCountWithChildren(folders, "p")).toBe(9);
    expect(folderNoteCountWithChildren(folders, "x")).toBe(5);
    expect(folderNoteCountWithChildren(folders, "old")).toBe(1);
  });
});

import { folderPathLabel, isBrainLocked, nestedFolderOrder, parentCandidates } from "./folderScope";

describe("folderScope — 목록·후보", () => {
  const fs = [
    { id: "c1", name: "c1", parent_id: "p" },
    { id: "p", name: "p", parent_id: null },
    { id: "x", name: "x", parent_id: null },
    { id: "orphan", name: "orphan", parent_id: "gone" },
    { id: "c2", name: "c2", parent_id: "p" },
  ];
  it("nestedFolderOrder: 부모 바로 뒤에 그 하위 폴더, 부모 없는 하위 폴더는 최상위", () => {
    expect(nestedFolderOrder(fs).map((f) => f.id)).toEqual(["p", "c1", "c2", "x", "orphan"]);
  });
  it("folderPathLabel: 하위 폴더는 '부모 / 자식'", () => {
    expect(folderPathLabel(fs, "c1")).toBe("p / c1");
    expect(folderPathLabel(fs, "x")).toBe("x");
    expect(folderPathLabel(fs, "nope")).toBe("");
  });
  it("parentCandidates: 최상위만, 자기·제외 id 는 빼고, 하위 폴더를 가진 폴더는 후보 없음", () => {
    expect(parentCandidates(fs).map((f) => f.id)).toEqual(["p", "x"]);
    expect(parentCandidates(fs, { folderId: "x", excludeIds: ["p"] })).toEqual([]);
    expect(parentCandidates(fs, { folderId: "x" }).map((f) => f.id)).toEqual(["p"]);
    expect(parentCandidates(fs, { folderId: "p" })).toEqual([]); // 자식 있음
    expect(parentCandidates(fs, { folderId: "c1" }).map((f) => f.id)).toEqual(["p", "x"]); // 이미 하위 폴더여도 다른 부모로 옮길 수 있다
  });
});

describe("folderScope — 세컨드 브레인 묶음 잠금(0-10)", () => {
  const fs = [
    { id: "b", parent_id: null, brain_bundle: true, auto_role: null },
    { id: "wiki", parent_id: "b", brain_bundle: false, auto_role: "wiki" },
    { id: "plainIn", parent_id: "b", brain_bundle: false, auto_role: null },
    { id: "src", parent_id: null, brain_bundle: false, auto_role: "source" },
    { id: "mine", parent_id: null, brain_bundle: false, auto_role: null },
  ];
  it("묶음 안의 자료·기록·위키만 잠긴다", () => {
    expect(isBrainLocked(fs, "wiki")).toBe(true);
    expect(isBrainLocked(fs, "plainIn")).toBe(false);
    expect(isBrainLocked(fs, "src")).toBe(false);
    expect(isBrainLocked(fs, "b")).toBe(false);
  });
  it("잠긴 폴더는 상위 후보가 없고, 묶음 폴더는 누구의 상위 후보도 아니다", () => {
    expect(parentCandidates(fs, { folderId: "wiki" })).toEqual([]);
    expect(parentCandidates(fs, { folderId: "mine" }).map((f) => f.id)).toEqual(["src"]);
  });
});

import { dropAiExcluded } from "./folderScope";
describe("dropAiExcluded — 유효값(부모 상속)으로 거른다", () => {
  it("부모가 AI 제외인 하위 폴더의 노트도 빠진다 · 값이 없는 옛 행은 자기 칸", () => {
    const fs = [
      { id: "p", ai_excluded: true, search_excluded: false, effective_ai_excluded: true },
      { id: "c", ai_excluded: false, search_excluded: false, effective_ai_excluded: true },
      { id: "ok", ai_excluded: false, search_excluded: false, effective_ai_excluded: false },
      { id: "old", ai_excluded: true, search_excluded: false },
    ];
    const notes = ["p", "c", "ok", "old"].map((folder_id) => ({ id: `n-${folder_id}`, folder_id }));
    expect(dropAiExcluded(fs, notes).map((n) => n.id)).toEqual(["n-ok"]);
  });
});

describe("folderScope — 묶음 안 깊이 2(M2)", () => {
  const fs = [
    { id: "b", parent_id: null, brain_bundle: true, note_count: 0 },
    { id: "w", parent_id: "b", auto_role: "work", note_count: 1 },
    { id: "s", parent_id: "w", note_count: 2 },
    { id: "r", parent_id: "b", auto_role: "record", note_count: 0 },
    { id: "top", parent_id: null, note_count: 0 },
  ];
  it("범위·노트 수가 손주까지", () => {
    expect(folderScopeIds(fs, "b")).toEqual(["b", "w", "s", "r"]);
    expect(folderNoteCountWithChildren(fs, "b")).toBe(3);
  });
  it("상위 폴더 후보 = 최상위 + 묶음 안 작업·자료 폴더(역할 폴더는 못 들어간다)", () => {
    expect(parentCandidates(fs, { folderId: "top" }).map((f) => f.id)).toEqual(["w"]);
    expect(parentCandidates(fs).map((f) => f.id)).toEqual(["w", "top"]);
  });
});

import { folderDisplayName, folderLabel } from "./folderScope";
import { t } from "../i18n/t";

describe("folderDisplayName (QA2 B4)", () => {
  it("기본 이름 Inbox 는 원천·미분류일 때 현재 언어의 '정리 전'으로 보이고, 고친 이름은 그대로 둔다", () => {
    expect(folderDisplayName({ id: "ib", name: "Inbox", auto_role: "source" }, "other")).toBe(t("tree.inbox"));
    expect(folderDisplayName({ id: "ib", name: "Inbox", auto_role: null }, "ib")).toBe(t("tree.inbox"));
    expect(folderDisplayName({ id: "ib", name: "Inbox", auto_role: null })).toBe(t("tree.inbox"));
    expect(folderDisplayName({ id: "x", name: "Inbox", auto_role: null }, "ib")).toBe("Inbox");
    expect(folderDisplayName({ id: "ib", name: "임시 메모", auto_role: "source" }, "ib")).toBe("임시 메모");
    expect(folderDisplayName(null)).toBe("");
    expect(folderLabel([{ id: "ib", name: "Inbox", auto_role: "source" }], "ib", "", "ib")).toBe(t("tree.inbox"));
    expect(folderPathLabel([{ id: "ib", name: "Inbox", parent_id: null, auto_role: "source" }, { id: "c", name: "자료", parent_id: "ib" }], "c", "ib")).toBe(`${t("tree.inbox")} / 자료`);
  });
});
