import { describe, expect, it, vi, beforeEach } from "vitest";
import type { LiveViewResult } from "../commands.gen";
import { emptySheet, type SheetDoc } from "../sheet/types";

const callMock = vi.fn();
vi.mock("../invoke", () => ({ callSilent: (...a: unknown[]) => callMock(...a), call: (...a: unknown[]) => callMock(...a) }));
const reportMock = vi.fn();
vi.mock("../diag", () => ({ reportFallback: (...a: unknown[]) => reportMock(...a) }));

import { buildBlock } from "./build";
import { resolveViewBlocks, countUnresolvedBlocks, MAX_BLOCKS } from "./resolve";

const doc: SheetDoc = {
  ...emptySheet(),
  cells: {
    A1: { raw: "월" }, B1: { raw: "매출" },
    A2: { raw: "1월" }, B2: { raw: "100", fmt: "number" },
    A3: { raw: "2월" }, B3: { raw: "=B2*2", fmt: "number" },
    A4: { raw: "<script>x</script>" },
    C1: { raw: "150" }, C2: { raw: "100" },
  },
  charts: [{ id: "c1", type: "bar", x: "A2:A3", series: ["B2:B3"], title: "월별" }],
};
const res = (show: string, extra: Record<string, unknown> = {}, title = ""): LiveViewResult => ({
  valid: true, title, tool: "sheet_block", missing: [], capped: false,
  data: { section_id: "s1", name: "표", show, doc, ...extra },
});

describe("K6 데이터 블록 그리기", () => {
  beforeEach(() => {
    callMock.mockReset();
    reportMock.mockReset();
  });

  it("값: 수식을 계산하고 셀 서식으로 보인다", async () => {
    const e = await buildBlock(res("value", { range: "B3" }));
    expect(e.textContent).toBe("200");
  });

  it("셀 서식이 없으면 열 서식을 따른다 — 시트 화면과 같은 숫자 모양", async () => {
    const colDoc: SheetDoc = { ...emptySheet(), cols: [{}, { fmt: "currency", cur: "KRW" }], cells: { B2: { raw: "98000" } } };
    const e = await buildBlock({ ...res("value", { range: "B2" }), data: { section_id: "s1", name: "표", show: "value", range: "B2", doc: colDoc } });
    expect(e.textContent).toContain("98,000");
    expect(e.textContent).not.toBe("98000");
  });

  it("표: 첫 줄은 머리글, 값은 textContent 로만 들어간다(마크업이 되지 않는다)", async () => {
    const e = await buildBlock(res("table", { range: "A1:B4" }));
    expect(e.querySelectorAll("th").length).toBe(2);
    expect(e.querySelectorAll("tr").length).toBe(4);
    expect(e.textContent).toContain("<script>x</script>");
    expect(e.querySelector("script")).toBeNull();
  });

  it("지표: 큰 숫자 + 증감 비율", async () => {
    const e = await buildBlock(res("kpi", { range: "C1", delta: "C2" }, "매출"));
    expect(e.textContent).toContain("매출");
    expect(e.textContent).toContain("150");
    expect(e.textContent).toContain("▲ 50.0%");
  });

  it("차트: 시트 차트와 같은 렌더러의 정적 SVG(막대 2개, 제목)", async () => {
    const e = await buildBlock(res("chart", { chart: "c1" }));
    expect(e.querySelector("svg")).not.toBeNull();
    expect(e.querySelectorAll(".recharts-bar-rectangle").length).toBe(2);
    expect(e.textContent).toContain("월별");
    expect(e.querySelector("script")).toBeNull();
  });

  it("못 찾은 참조·형식 오류는 자리표시", async () => {
    const miss = await buildBlock({ ...res("table"), data: null, missing: [{ kind: "sheet", name: "옛표" }] });
    expect(miss.textContent).toContain("옛표");
    const bad = await buildBlock({ valid: false, title: "", tool: "", data: null, missing: [], capped: false });
    expect(bad.textContent).not.toBe("");
  });

  it("글 섹션: 마크다운을 정화된 HTML 로", async () => {
    const e = await buildBlock({ valid: true, title: "", tool: "section_block", missing: [], capped: false, data: { section_id: "x", name: "요약", body_md: "# 제목\n\n본문 **굵게** <script>alert(1)</script>" } });
    expect(e.querySelector("h1")?.textContent).toBe("제목");
    expect(e.querySelector("script")).toBeNull();
  });
});

describe("페이지의 data-b=view 치환(resolve)", () => {
  it("블록 안 글을 같은 live_view_read 로 읽어 결과로 바꾼다 — 노트 id 와 함께", async () => {
    callMock.mockResolvedValue(res("value", { range: "B3" }));
    const out = await resolveViewBlocks('<p>합계 <span data-b="view">view: sheet\nsheet: 표 (s1)\nshow: value\nrange: B3</span></p>', "note-1");
    expect(callMock).toHaveBeenCalledWith("live_view_read", { source: "view: sheet\nsheet: 표 (s1)\nshow: value\nrange: B3", note_id: "note-1" });
    expect(out).toContain("200");
    expect(out).not.toContain("view: sheet");
  });

  it("출처 한 줄이 있으면 블록 노드에 data-prov·title 만 붙고 눈에 보이는 요소는 늘지 않는다(정화 뒤 치환이라 속성이 산다)", async () => {
    callMock.mockResolvedValue({ ...res("value", { range: "B3" }), provenance: "출처: 외부 수집 · 미확인 · 3개월 전 기준" });
    const withProv = await resolveViewBlocks('<span data-b="view">view: sheet\nsheet: 표 (s1)\nshow: value\nrange: B3</span>', "n");
    expect(withProv).toContain('data-prov="출처: 외부 수집 · 미확인 · 3개월 전 기준"');
    expect(withProv).toContain('title="출처: 외부 수집 · 미확인 · 3개월 전 기준"');
    callMock.mockResolvedValue({ ...res("value", { range: "B3" }), provenance: null });
    const plain = await resolveViewBlocks('<span data-b="view">view: sheet\nsheet: 표 (s1)\nshow: value\nrange: B3</span>', "n");
    expect(plain).not.toContain("data-prov");
    expect(plain).not.toContain("title=");
  });

  it("포인트 블록 — 라벨 + 값 한 줄, 끊어지면 마지막 값, 섹션이 없으면 끊어짐", async () => {
    const pt = (body_md: string | null, kind = "text") => ({ valid: true, title: "", tool: "point_block", missing: [], capped: false, data: { point_id: "p1", label: "핵심", section_id: "s", section: "요약", kind, body_md } });
    const ok = await buildBlock(pt('앞 <span data-point="p1">핵심 문장</span>'));
    expect(ok.textContent).toBe("핵심핵심 문장");
    expect(ok.getAttribute("data-point-status")).toBe("ok");
    const sheet = JSON.stringify({ cols: [], cells: {}, charts: [], points: [{ id: "p1", a1: null, last: "1,200" }] });
    const broken = await buildBlock(pt(sheet, "sheet"));
    expect(broken.getAttribute("data-point-status")).toBe("broken");
    expect(broken.textContent).toContain("1,200");
    expect((await buildBlock(pt(null))).getAttribute("data-point-status")).toBe("broken");
    const miss = await buildBlock({ valid: true, title: "", tool: "point_block", data: null, missing: [{ kind: "point", name: "x" }], capped: false });
    expect(miss.textContent).toContain("x");
  });

  it("읽기가 실패하면 자리표시 + 진단 기록, 블록 수는 상한", async () => {
    callMock.mockRejectedValue(new Error("boom"));
    const one = await resolveViewBlocks('<div data-b="view">view: tags</div>', undefined);
    expect(one).not.toContain("view: tags");
    expect(reportMock).toHaveBeenCalledWith("view-block", "failed", "boom");
    callMock.mockReset();
    callMock.mockResolvedValue(res("value", { range: "B3" }));
    const many = Array.from({ length: MAX_BLOCKS + 2 }, () => '<div data-b="view">view: tags</div>').join("");
    await resolveViewBlocks(many, "n");
    expect(callMock).toHaveBeenCalledTimes(MAX_BLOCKS);
    expect(reportMock).toHaveBeenCalledWith("view-block", "too_many");
  });
});

describe("저장 때 검사(countUnresolvedBlocks)", () => {
  it("읽지 못하는 블록(형식 오류·없는 참조)만 센다", async () => {
    const ok = res("value", { range: "B3" });
    const bad = { valid: false, title: "", tool: "", data: null, missing: [], capped: false };
    const gone = { ...res("table"), data: null, missing: [{ kind: "sheet", name: "옛표" }] };
    callMock.mockReset();
    callMock.mockResolvedValueOnce(ok).mockResolvedValueOnce(bad).mockResolvedValueOnce(gone);
    const html = '<div data-b="view">a</div><div data-b="view">b</div><span data-b="view">c</span><p>블록 아님</p>';
    expect(await countUnresolvedBlocks(html, "n1")).toBe(2);
    expect(callMock).toHaveBeenCalledWith("live_view_read", { source: "a", note_id: "n1" });
  });
});
