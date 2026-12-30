import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

// Owner QA 6, item 7 (multiple images per line): the SCHEMA-level proof (two images end up as
// siblings in one paragraph and survive a byte-identical round-trip) lives in
// src/lib/mdSerialize.test.ts's "9b." case — that's the behavior the owner actually cares about.
// This file covers the DOM/CSS wiring that behavior depends on: ReactNodeViewRenderer only
// switches ImageNodeView's OUTER wrapper element to <span> automatically once the node is
// inline (checked indirectly by the schema test above actually working); the INNER wrapper
// (rendered by ImageNodeView.tsx itself, and its CSS) has to be updated by hand to match, which
// is what regresses silently if someone reverts the JSX/CSS without reverting the schema flag.
// Source-text assertions (same pattern as EditorPanel.colorSchema.test.tsx) rather than mounting
// a live NodeView — that needs ReactNodeViewRenderer's own context provider, which isn't
// constructible from outside the library.
describe("ImageNodeView wrapper is span/inline-block with width on outer node & pill handle (W3 Q2)", () => {
  const nodeViewSrc = readFileSync("src/components/editor/ImageNodeView.tsx", "utf8");
  const extensionSrc = readFileSync("src/components/editor/imageExtension.ts", "utf8");
  const tokensCss = readFileSync("src/styles/tokens.css", "utf8");

  it("NodeViewWrapper renders as=\"span\" and carries width/maxWidth (not the inner wrap span)", () => {
    expect(nodeViewSrc).toMatch(/<NodeViewWrapper\s[\s\S]*?as="span"[\s\S]*?style=\{\{\s*width,\s*maxWidth:/);
    expect(nodeViewSrc).toMatch(/<span\s+ref=\{wrapRef\}\s+className="brise-image-wrap"\s*>/);
    expect(nodeViewSrc).not.toMatch(/<div\s*\n?\s*ref=\{wrapRef\}/);
  });

  it("tokens.css puts box-sizing:border-box + inner padding on .brise-image-node, 100% width on .brise-image-wrap, and 4x28px pill on handle::after", () => {
    expect(tokensCss).toMatch(/\.brise-image-node\s*\{[^}]*display:\s*inline-block/);
    expect(tokensCss).toMatch(/\.brise-image-node\s*\{[^}]*box-sizing:\s*border-box/);
    expect(tokensCss).toMatch(/\.brise-image-node\s*\{[^}]*padding:/);
    expect(tokensCss).toMatch(/\.brise-image-wrap\s*\{[^}]*display:\s*inline-block/);
    expect(tokensCss).toMatch(/\.brise-image-wrap\s*\{[^}]*width:\s*100%/);
    expect(tokensCss).toMatch(/\.brise-image-resize-handle::after\s*\{[^}]*width:\s*4px[^}]*height:\s*28px[^}]*border-radius:\s*var\(--radius-pill\)/s);
  });

  it("BriseImage renderHTML emits inline-block + box-sizing:border-box for preview and HTML export", () => {
    expect(extensionSrc).toContain("display: inline-block");
    expect(extensionSrc).toContain("box-sizing: border-box");
    expect(extensionSrc).not.toMatch(/height:\s*auto;\s*display:\s*block/);
  });
});
