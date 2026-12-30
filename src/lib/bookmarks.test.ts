import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.fn(async (_id: string) => undefined);
const callMock = vi.fn(async (..._a: unknown[]) => ({}));
const notice = vi.fn();
let sections: { id: string; kind: string; body_md: string }[] = [];
/** DB(note_get) 본문 — 스토어 사본(sections)과 따로 둔다. null 이면 note_get 이 실패한다. */
let dbSections: typeof sections | null = null;
const callSilentMock = vi.fn(async (..._a: unknown[]) => {
  if (!dbSections) throw new Error("note_get failed");
  return { sections: dbSections };
});
vi.mock("./presetBridge", () => ({ navigateToSection: (id: string) => nav(id) }));
vi.mock("./invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./invoke")>()),
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callSilentMock(...a),
  flushAll: vi.fn(async () => undefined),
  emitNotice: (m: string) => notice(m),
}));
vi.mock("../stores/notes", () => ({
  useNotesStore: { getState: () => ({ reloadActive: vi.fn(async () => undefined), activeNote: { note: { id: "n1" }, sections } }) },
}));

import { createPoint, findBookmark, newPointId, openBookmark, parseBookmark, pointAnchor, pointIdOf, resolvePoint } from "./bookmarks";
import { madePointsOf } from "./notePoints";
import { onAnchorGoto } from "../components/html/htmlSectionEvents";
import { serializeSheet, emptySheet } from "./sheet/types";
import { addPoint, addChild, emptyDiagram, removeNode, serializeMap } from "../components/diagram/model";

const bm = { id: "b1", name: "결론", kind: "bookmark", url: "sec-1#pt-ab12cd34", rel_path: null, position: 0, size_bytes: null } as never;

describe("bookmarks 앵커", () => {
  it("url 을 섹션과 앵커로 가르고, 북마크가 아닌 것은 무시한다", () => {
    expect(parseBookmark(bm)).toEqual({ sectionId: "sec-1", anchor: "pt-ab12cd34" });
    expect(parseBookmark({ kind: "link", url: "sec-1#x" })).toBeNull();
    expect(madePointsOf([bm, { ...(bm as object), id: "c", kind: "chart" } as never])).toHaveLength(1);
    expect(findBookmark([bm], "sec-1", pointAnchor("ab12cd34"))?.id).toBe("b1");
  });
  it("포인트 id 는 8자 안정 id, 앵커는 pt- 접두", () => {
    expect(newPointId()).toMatch(/^[0-9a-z]{8}$/);
    expect(pointIdOf("pt-ab12")).toBe("ab12");
    expect(pointIdOf("h-3")).toBeNull();
    expect(pointIdOf("cell-A1")).toBeNull();
  });
});

describe("createPoint — 단일 생성 관문", () => {
  beforeEach(() => callMock.mockClear());
  it("섹션 쓰기가 id 를 돌려주면 pt-<id> 첨부 행을 만든다(라벨은 80자까지)", async () => {
    const write = vi.fn((id: string) => id);
    await expect(createPoint("n1", "sec-1", "  라벨 ", write)).resolves.toBe(true);
    const id = write.mock.results[0].value as string;
    expect(callMock).toHaveBeenCalledWith("attachment_add_bookmark", { note_id: "n1", section_id: "sec-1", anchor: `pt-${id}`, name: "라벨" });
    await createPoint("n1", "sec-1", "가".repeat(200), (i) => i);
    expect((callMock.mock.calls[1][1] as { name: string }).name).toHaveLength(80);
  });
  it("쓰기가 막히면(false) 첨부를 만들지 않고, 이어 쓴 id 를 그대로 쓴다", async () => {
    await expect(createPoint("n1", "sec-1", "x", () => false)).resolves.toBe(false);
    expect(callMock).not.toHaveBeenCalled();
    await createPoint("n1", "sec-1", "x", async () => "kept1234");
    expect((callMock.mock.calls[0][1] as { anchor: string }).anchor).toBe("pt-kept1234");
  });
});

describe("resolvePoint — 종류별 순수 판정", () => {
  it("시트: 살아 있으면 계산값, a1=null 이면 끊어짐+마지막 값, 기록이 없으면 끊어짐+라벨", () => {
    const d = emptySheet();
    d.cells.A1 = { raw: "3" };
    d.cells.A2 = { raw: "=A1*2" };
    d.points = [{ id: "ok", a1: "A2", last: "?" }, { id: "br", a1: null, last: "9" }];
    const sec = { kind: "sheet", body_md: serializeSheet(d) };
    expect(resolvePoint(sec, "pt-ok", "라벨")).toEqual({ status: "ok", value: "6", label: "라벨" });
    expect(resolvePoint(sec, "pt-br", "라벨")).toEqual({ status: "broken", value: "9", label: "라벨" });
    expect(resolvePoint(sec, "pt-zz", "라벨")).toEqual({ status: "broken", value: "라벨", label: "라벨" });
  });
  it("관계도: 노드가 있으면 라벨, 지워지면 끊어짐+마지막 라벨", () => {
    const a = addChild(emptyDiagram(), undefined, "루트");
    const d = addPoint(a.d, "p1", a.id);
    expect(resolvePoint({ kind: "diagram", body_md: serializeMap(d) }, "pt-p1", "L")).toEqual({ status: "ok", value: "루트", label: "L" });
    const gone = { ...removeNode(d, a.id), points: d.points };
    expect(resolvePoint({ kind: "diagram", body_md: serializeMap(gone) }, "pt-p1", "L")).toMatchObject({ status: "broken", value: "루트" });
  });
  it("글: span 의 글, span 이 사라지면 끊어짐+라벨", () => {
    const sec = { kind: "text", body_md: '가 <span data-point="t1">찍은 글</span> 나' };
    expect(resolvePoint(sec, "pt-t1", "라벨")).toEqual({ status: "ok", value: "찍은 글", label: "라벨" });
    expect(resolvePoint({ kind: "text", body_md: "가 나" }, "pt-t1", "라벨")).toEqual({ status: "broken", value: "라벨", label: "라벨" });
  });
  it("섹션이 없으면 끊어짐, 페이지 앵커(b-/h-)는 본문으로 못 풀어 ok", () => {
    expect(resolvePoint(undefined, "pt-x", "라벨").status).toBe("broken");
    expect(resolvePoint({ kind: "page", body_md: "<h1>x</h1>" }, "b-abc~0", "라벨")).toEqual({ status: "ok", value: "라벨", label: "라벨" });
  });
});

describe("openBookmark", () => {
  beforeEach(() => {
    nav.mockClear();
    notice.mockClear();
    dbSections = null; // 기본: note_get 실패 → 스토어 사본으로 판정
  });
  it("스토어 사본이 낡아도 DB 본문으로 판정한다 — 사본은 살아 있지만 DB 에서 지워졌으면 끊어짐", async () => {
    sections = [{ id: "sec-1", kind: "text", body_md: '<span data-point="ab12cd34">글</span>' }];
    dbSections = [{ id: "sec-1", kind: "text", body_md: "지워진 본문" }];
    await openBookmark(bm);
    expect(nav).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledTimes(1);
  });
  it("사본엔 없지만 DB 엔 있는 포인트(처음 친 것)는 열린다", async () => {
    sections = [{ id: "sec-1", kind: "text", body_md: "아직 사본엔 없다" }];
    dbSections = [{ id: "sec-1", kind: "text", body_md: '<span data-point="ab12cd34">글</span>' }];
    await openBookmark(bm);
    expect(nav).toHaveBeenCalledWith("sec-1");
  });
  it("시트 행을 지운 뒤(DB 의 a1=null)에는 열지 않고 알린다", async () => {
    const sheet = { ...emptySheet(), points: [{ id: "ab12cd34", a1: null, last: "42" }] };
    dbSections = [{ id: "sec-1", kind: "sheet", body_md: serializeSheet(sheet) }];
    await openBookmark(bm);
    expect(nav).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledTimes(1);
  });
  it("살아 있는 포인트는 대기 값을 두고 섹션으로 이동한다 — 늦게 뜬 섹션도 받는다", async () => {
    sections = [{ id: "sec-1", kind: "text", body_md: '<span data-point="ab12cd34">글</span>' }];
    await openBookmark(bm);
    expect(nav).toHaveBeenCalledWith("sec-1");
    const got = vi.fn();
    const off = onAnchorGoto("sec-1", got);
    expect(got).toHaveBeenCalledWith("pt-ab12cd34");
    off();
    const again = vi.fn();
    onAnchorGoto("sec-1", again)();
    expect(again).not.toHaveBeenCalled();
  });
  it("끊어진 포인트는 가지 않고 알린다", async () => {
    sections = [{ id: "sec-1", kind: "text", body_md: "지워진 본문" }];
    await openBookmark(bm);
    expect(nav).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledTimes(1);
  });
});
