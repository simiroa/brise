import { describe, it, expect } from "vitest";
import { folderIconComp, noteIconComp } from "./noteIcons";
import { IconBookOpen, IconBrain, IconFolder, IconInbox, IconLibrary, IconNotebookPen } from "../components/icons";

describe("folderIconComp — 세컨드 브레인 폴더 기본 아이콘", () => {
  it("묶음·역할마다 정해진 아이콘, 일반 폴더는 폴더", () => {
    expect(folderIconComp({ brain_bundle: true })).toBe(IconBrain);
    expect(folderIconComp({ auto_role: "source" })).toBe(IconInbox);
    expect(folderIconComp({ auto_role: "material" })).toBe(IconLibrary);
    expect(folderIconComp({ auto_role: "record" })).toBe(IconNotebookPen);
    expect(folderIconComp({ auto_role: "wiki" })).toBe(IconBookOpen);
    expect(folderIconComp({})).toBe(IconFolder);
    expect(folderIconComp(null)).toBe(IconFolder);
  });

  it("사용자가 고른 아이콘이 먼저, 기본값 \"folder\" 는 고른 것으로 치지 않는다", () => {
    expect(folderIconComp({ auto_role: "wiki", icon: "star" })).toBe(noteIconComp("star", IconFolder));
    expect(folderIconComp({ auto_role: "wiki", icon: "folder" })).toBe(IconBookOpen);
  });
});
