import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./invoke", () => ({ callSilent: vi.fn(), registerFlush: vi.fn(), call: vi.fn() }));
vi.mock("./diag", () => ({ reportFallback: vi.fn() }));

import { callSilent } from "./invoke";
import { emptySheet, serializeSheet } from "./sheet/types";
import {
  NOTE_QUOTES_PACK_ID,
  effectivePhraseSources,
  noteSourceId,
  phrasesFromSheetBody,
  pickSource,
  resolvePhraseSources,
} from "./phraseSources";

function sheet(cells: Record<string, string>): string {
  const doc = emptySheet();
  doc.cells = Object.fromEntries(Object.entries(cells).map(([k, raw]) => [k, { raw }]));
  return serializeSheet(doc);
}

describe("phrasesFromSheetBody — 머리글 우선, 없으면 A·B (PLAN-2026-11-27 B2)", () => {
  it("첫 행 머리글(출처·문구 순서가 달라도)이 있으면 그 열을 2행부터", () => {
    const body = sheet({ A1: "출처", B1: "문구", A2: "세네카", B2: "운은 준비가 기회를 만날 때", B3: "출처 없는 문구", A4: "빈 문구 행" });
    expect(phrasesFromSheetBody(body)).toEqual([
      { text: "운은 준비가 기회를 만날 때", source: "세네카" },
      { text: "출처 없는 문구" },
    ]);
  });

  it("머리글이 없으면 A=문구·B=출처를 1행부터, 수식 셀은 건너뛴다", () => {
    const body = sheet({ A1: "첫 문구", B1: "누군가", A2: "=B1", A3: "셋째" });
    expect(phrasesFromSheetBody(body)).toEqual([{ text: "첫 문구", source: "누군가" }, { text: "셋째" }]);
  });

  it("영문 머리글(quote/source)도 읽고, 시트가 아니면 빈 목록", () => {
    expect(phrasesFromSheetBody(sheet({ A1: "Quote", B1: "Source", A2: "Stay hungry", B2: "Jobs" }))).toEqual([{ text: "Stay hungry", source: "Jobs" }]);
    expect(phrasesFromSheetBody("not json")).toEqual([]);
  });
});

describe("소스 고르기", () => {
  beforeEach(() => {
    vi.mocked(callSilent).mockReset();
  });

  it("phrase_sources 가 없으면 옛 phrase_pack_id 하나, off 면 빈 목록, 있으면 그대로", () => {
    expect(effectivePhraseSources(null, "bundled:knowledge")).toEqual(["bundled:knowledge"]);
    expect(effectivePhraseSources(null, "off")).toEqual([]);
    expect(effectivePhraseSources(["note:a"], "bundled:knowledge")).toEqual(["note:a"]);
  });

  it("소스마다 같은 확률 — 문구 수와 무관하게 소스 인덱스를 고르고, 내 노트 인용은 마지막 칸", () => {
    const r = { packs: [{ id: "a", name: "a", items: Array(500).fill({ text: "x" }), origin: "bundled" as const }, { id: "b", name: "b", items: [{ text: "y" }], origin: "note" as const }], noteQuotes: true };
    expect(pickSource(r, () => 0)).toBe(0);
    expect(pickSource(r, () => 0.5)).toBe(1); // 큰 번들(500)이 아니라 세 소스를 똑같이 3등분
    expect(pickSource(r, () => 0.99)).toBe("noteQuotes");
    expect(pickSource({ packs: [], noteQuotes: false })).toBeNull();
  });

  it("문구 노트는 첫 시트 섹션을 읽어 노트 제목 이름의 소스가 되고, 시트 없는·빈 노트는 빠진다", async () => {
    vi.mocked(callSilent).mockImplementation((async (cmd: string, args?: { id: string }) => {
      if (cmd !== "note_get") throw new Error(`unexpected ${cmd}`);
      if (args?.id === "n1") return { note: { title: "내 명언" }, sections: [{ kind: "text", body_md: "" }, { kind: "sheet", body_md: sheet({ A1: "하나" }) }] };
      if (args?.id === "n2") return { note: { title: "글만" }, sections: [{ kind: "text", body_md: "x" }] };
      return { note: { title: "빈 시트" }, sections: [{ kind: "sheet", body_md: sheet({}) }] };
    }) as never);
    const r = await resolvePhraseSources([noteSourceId("n1"), noteSourceId("n2"), noteSourceId("n3"), NOTE_QUOTES_PACK_ID]);
    expect(r.packs.map((p) => [p.id, p.name, p.items.length])).toEqual([["note:n1", "내 명언", 1]]);
    expect(r.noteQuotes).toBe(true);
  });
});

describe("노트 프리셋 '브리프 문구' ↔ 소스 규칙", () => {
  it("프리셋 시트의 머리글은 소스 규칙이 머리글로 알아본다 — 예시 2행만 문구가 된다", async () => {
    const { createPhrasesSheetJson } = await import("../components/sheet/sheetStarter");
    const items = phrasesFromSheetBody(createPhrasesSheetJson());
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.source)).toBe(true);
  });
});
