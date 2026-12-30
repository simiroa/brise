import { describe, it, expect } from "vitest";
import { LADDER, checkLadder, scanFile } from "./check-z-ladder.mjs";

const TOKENS = "src/styles/tokens.css";
const ladder = (values) => [{ file: TOKENS, text: `:root{${LADDER.map((n, i) => `--z-${n}:${values?.[n] ?? i + 1};`).join("")}}` }];
const rules = (file, text) => scanFile(file, text).hits.map((h) => h.rule);

describe("checkLadder", () => {
  it("순서대로면 통과", () => expect(checkLadder(ladder())).toEqual([]));
  it("순서·중복·미등록·다른 파일 선언은 실패", () => {
    expect(checkLadder(ladder({ sticky: 99 }))).toHaveLength(1);
    expect(checkLadder([...ladder(), { file: TOKENS, text: "a{--z-modal:99}" }])).toHaveLength(1);
    expect(checkLadder([...ladder(), { file: TOKENS, text: "a{--z-new:1}" }])).toHaveLength(1);
    expect(checkLadder([...ladder(), { file: "src/x.css", text: "a{--z-modal:1}" }])).toHaveLength(1);
  });
});

describe("scanFile", () => {
  it("ⓑ body 직행 — popoverRoot 는 통과, 한 파일의 여러 곳은 각각 센다", () => {
    expect(rules("a.tsx", "createPortal(<div/>, document.body);\ncreatePortal(m, host ?? document.body,\n);")).toEqual(["b", "b"]);
    expect(rules("a.tsx", "popoverRoot(el).appendChild(p); createPortal(<div/>, popoverRoot(ref.current));")).toEqual([]);
    expect(rules("a.ts", "document.body.appendChild(popup);")).toEqual(["b"]);
  });
  it("ⓒ fixed 없는 dropdown/popover 층만 걸린다", () => {
    expect(rules("a.tsx", 'const s = { position: "absolute", zIndex: "var(--z-dropdown)" };')).toEqual(["c"]);
    expect(rules("a.tsx", 'const s = { position: "fixed", pad: { a: 1 }, zIndex: "var(--z-dropdown)" };')).toEqual([]);
    expect(rules("a.css", ".a{position:absolute;z-index:var(--z-popover)}\n.b{position:fixed;z-index:var(--z-popover)}")).toEqual(["c"]);
  });
  it("ⓓ type-scale 이 못 보는 생값만", () => {
    expect(rules("a.ts", "el.style.zIndex = String(20 - i);")).toEqual(["d"]);
    expect(rules("a.ts", 'el.style.setProperty("z-index", "50");')).toEqual(["d"]);
    expect(rules("a.ts", 'const css = ["z-index:40"];')).toEqual(["d"]);
    expect(rules("a.ts", 'el.style.zIndex = "var(--z-drag)"; el.style.zIndex = "2"; const s = { zIndex: 40 };')).toEqual([]);
  });
  it("z-ok 는 이유가 있어야 면제", () => {
    expect(rules("a.ts", "// z-ok: 지역 순서\nel.style.zIndex = String(20 - i);")).toEqual([]);
    expect(scanFile("a.ts", "// z-ok\nel.style.zIndex = String(20 - i);").badExempt).toEqual([1]);
  });
});
