import { describe, expect, it } from "vitest";
import { importedDocHtml, isEmptyDocHtml } from "./docImportHtml";

describe("importedDocHtml", () => {
  it("그림은 att:<id> 로, 저장 못 한 그림은 지운다", () => {
    const out = importedDocHtml(
      '<p style="text-align: center;">가</p><img src="n/0-a.png" data-rel-path="n/0-a.png" style="width: 50%"><img src="n/1-b.png" data-rel-path="n/1-b.png">',
      [{ rel_path: "n/0-a.png", attachment_id: "att1" }],
    );
    expect(out).toContain('src="att:att1"');
    expect(out).toContain("width: 50%");
    expect(out).not.toContain("data-rel-path");
    expect(out).not.toContain("n/1-b.png");
    expect(out).toContain("text-align: center");
  });

  it("표 칸에 얇은 격자를 입힌다(기존 인라인 style 은 유지)", () => {
    const out = importedDocHtml('<table><tr><td colwidth="192" style="background-color: #eee"><p>a</p></td></tr></table>', []);
    expect(out).toContain("background-color: #eee");
    expect(out).toContain("border:1px solid");
    expect(out).not.toContain("colwidth");
  });

  it("isEmptyDocHtml: 글자나 그림이 있으면 비지 않았다", () => {
    expect(isEmptyDocHtml("<p> </p><p>&nbsp;</p>")).toBe(true);
    expect(isEmptyDocHtml("<p>가</p>")).toBe(false);
    expect(isEmptyDocHtml('<img src="att:x">')).toBe(false);
  });
});
