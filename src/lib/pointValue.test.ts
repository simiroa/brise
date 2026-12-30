import { describe, expect, it } from "vitest";
import fixtures from "./pointValue.fixtures.json";
import { findPointText } from "./mdSerialize";
import { resolveSheetPoint } from "./sheet/points";
import { resolveDiagramPoint } from "../components/diagram/model";

// 같은 표본을 Rust(repo/note_context.rs)도 읽는다 — AI 맥락의 값과 화면의 값이 갈리지 않게.
describe("포인트 값 풀이 — 공용 표본", () => {
  it.each(fixtures.cases)("$name", ({ kind, body, id, status, value }) => {
    const text = kind === "text" ? findPointText(body, id) : null;
    const r =
      kind === "sheet" ? resolveSheetPoint(body, id) : kind === "diagram" ? resolveDiagramPoint(body, id) : text === null ? null : { status: "ok", value: text };
    expect(r ? [r.status, r.value] : ["missing", ""]).toEqual([status, value]);
  });
});
