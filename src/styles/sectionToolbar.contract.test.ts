import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("sectionToolbar contract", () => {
  // 시트의 .sheet-toolbar 계약은 2026-11-26 삭제 — 시트 도구는 하단 도크(SheetDock)로 옮겨 갔다.
  const tokensCss = fs.readFileSync(path.resolve(__dirname, "tokens.css"), "utf-8");

  it("tokens.css defines --row-toolbar", () => {
    expect(tokensCss).toMatch(/--row-toolbar:\s*calc\(18px \+ 14px\*var\(--fs\)\);/);
  });

  it(".section-toolbar block has height:var(--row-toolbar)", () => {
    const sectionToolbarMatch = tokensCss.match(/\.section-toolbar\s*\{([^}]+)\}/);
    expect(sectionToolbarMatch).toBeTruthy();
    expect(sectionToolbarMatch![1]).toContain("height:var(--row-toolbar)");
  });

  it("tokens.css defines .toolbar-btn--text", () => {
    expect(tokensCss).toContain(".toolbar-btn--text");
  });
});
