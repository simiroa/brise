import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TREE_ICON_PX } from "./rows";

const css = readFileSync(join(__dirname, "treeRow.css"), "utf8");

// 정렬 기준 한 벌의 TS 쪽 값이 CSS 와 어긋나면 아이콘 가운데가 행마다 흔들린다 — 같은 숫자인지만 본다.
describe("트리 정렬 기준 (treeRow.css ↔ rows.ts)", () => {
  it("--tr-icon 이 TREE_ICON_PX 와 같다", () => {
    expect(css).toMatch(new RegExp(`--tr-icon:\\s*${TREE_ICON_PX}px`));
  });

  it("한 단 들여쓰기는 14px — 좁은 사이드바 기준", () => {
    expect(css).toMatch(/--tr-step:\s*14px/);
  });

  it("깊이 1~3 의 시작 위치를 CSS 가 계산한다(행마다 24/40/56 같은 숫자를 쓰지 않는다)", () => {
    for (const d of [1, 2, 3]) expect(css).toContain(`.tr-row[data-depth="${d}"]`);
  });
});
