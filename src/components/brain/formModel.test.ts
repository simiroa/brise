import { describe, it, expect } from "vitest";
import { BUILTIN_FORM_PRESETS, applyFolderMap, folderNamesOf, missingFolders, parseForm } from "./formModel";

const sample = { v: 2, trigger: { folder_name: "Inbox" }, steps: [{ scope: { folder_names: ["Inbox", "A"] }, result: { move_to: { folder_names: ["B"] }, into: { folder_names: ["A"] } } }] };

describe("formModel", () => {
  it("기본 제공 프리셋은 가져올 수 있는 v2 글이다", () => {
    for (const p of BUILTIN_FORM_PRESETS) expect(parseForm(p.json).ok).toBe(true);
  });
  it("글을 읽는다: 깨진 JSON · 객체 아님 · 모르는 버전은 거절", () => {
    expect(parseForm("{")).toEqual({ ok: false, err: "json" });
    expect(parseForm("[]")).toEqual({ ok: false, err: "object" });
    expect(parseForm('{"v":9}')).toEqual({ ok: false, err: "version" });
    expect(parseForm('{"v":1}').ok).toBe(true);
  });
  it("이름으로 가리키는 폴더를 모으고, 없는 것만 남긴다", () => {
    expect(folderNamesOf(sample)).toEqual(["Inbox", "A", "B"]);
    expect(missingFolders(sample, ["Inbox", " A "])).toEqual(["B"]);
  });
  it("고른 이름으로 바꾼다(트리거 · 범위 · 결과 전부), 안 고른 건 그대로", () => {
    const out = JSON.parse(applyFolderMap(sample, { B: "Record", A: "Mat" }));
    expect(out.trigger.folder_name).toBe("Inbox");
    expect(out.steps[0].scope.folder_names).toEqual(["Inbox", "Mat"]);
    expect(out.steps[0].result.move_to.folder_names).toEqual(["Record"]);
    expect(out.steps[0].result.into.folder_names).toEqual(["Mat"]);
  });
});
