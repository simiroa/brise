import { beforeEach, describe, expect, it, vi } from "vitest";

// 포인트 삭제의 본문 정리(removeBookmark) · 형광펜 고정(pinHighlight) · 순수 문자열 변환 — PLAN-2026-12-07-points 웨이브 2.
let sections: { id: string; kind: string; body_md: string }[] = [];
const callMock = vi.fn(async (cmd: unknown, _a?: unknown) => (cmd === "note_get" ? { sections } : {}));
const updateBody = vi.fn(async (_id: string, _b: string): Promise<string> => "saved");
const reloadActive = vi.fn(async (_o?: unknown) => undefined);
vi.mock("./presetBridge", () => ({ navigateToSection: vi.fn(async () => undefined) }));
vi.mock("./invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./invoke")>()),
  call: (cmd: unknown, a?: unknown) => callMock(cmd, a),
  callSilent: vi.fn(async () => ({})),
  flushAll: vi.fn(async () => undefined),
  emitNotice: vi.fn(),
}));
vi.mock("../stores/notes", () => ({
  isNoteContentLocked: () => false,
  useNotesStore: { getState: () => ({ reloadActive, updateSectionBody: updateBody, activeNote: { note: { id: "n1" }, sections } }) },
}));

import { createPoint, pinHighlight, removeBookmark } from "./bookmarks";
import { clearConflictBodies, heldConflictBodies, holdConflictBody } from "./sectionTokens";
import { collectHighlights, pinHighlightInBody } from "./mdHighlights";
import { findPointText, unwrapPointSpan } from "./mdSerialize";
import { dropSheetPoint, resolveSheetPoint } from "./sheet/points";
import { emptySheet, serializeSheet } from "./sheet/types";
import { addChild, addPoint, dropDiagramPoint, emptyDiagram, resolveDiagramPoint, serializeMap } from "../components/diagram/model";

const att = (sec: string, id: string) => ({ id: "a1", name: "라벨", kind: "bookmark", url: `${sec}#pt-${id}`, rel_path: null, position: 0, size_bytes: null }) as never;

describe("본문 변환 — 순수 함수", () => {
  it("글: 포인트 span 만 벗기고 글은 남긴다(없으면 null)", () => {
    const body = 'a <span data-point="p1">중요 **문장**</span> b';
    expect(unwrapPointSpan(body, "p1")).toBe("a 중요 **문장** b");
    expect(unwrapPointSpan(body, "zz")).toBeNull();
  });
  it("시트·관계도: points 항목 삭제, 비면 필드째 생략", () => {
    const sheet = { ...emptySheet(), points: [{ id: "p1", a1: "A1", last: "1" }, { id: "p2", a1: null, last: "x" }] };
    const one = dropSheetPoint(serializeSheet(sheet), "p1")!;
    expect(resolveSheetPoint(one, "p1")).toBeNull();
    expect(resolveSheetPoint(one, "p2")?.status).toBe("broken");
    expect(JSON.parse(dropSheetPoint(one, "p2")!).points).toBeUndefined();
    expect(dropSheetPoint(one, "p1")).toBeNull();

    const d0 = emptyDiagram();
    const a = addChild(d0, undefined, "노드");
    const body = serializeMap(addPoint(a.d, "q1", a.id));
    const dropped = dropDiagramPoint(body, "q1")!;
    expect(resolveDiagramPoint(dropped, "q1")).toBeNull();
    expect(JSON.parse(dropped).points).toBeUndefined();
    expect(dropDiagramPoint(dropped, "q1")).toBeNull();
  });
  it("형광펜 수집 — 문서 순서, 코드 안은 제외, 이미 포인트면 pinned", () => {
    const body = "앞 ==하나== 중 `==코드==` \n```\n==블록==\n```\n<span data-point=\"p9\">==셋째 **굵게**==</span>";
    const hs = collectHighlights(body);
    expect(hs.map((h) => [h.index, h.text, h.pinned])).toEqual([[0, "하나", false], [1, "셋째 굵게", true]]);
  });
  it("형광펜 고정 — span 으로 감싸고 글은 안 바뀐다(이미 고정이면 null)", () => {
    const body = "앞 ==하나== 뒤 ==둘==";
    const next = pinHighlightInBody(body, 1, "p1")!;
    expect(next).toBe('앞 ==하나== 뒤 <span data-point="p1">==둘==</span>');
    expect(findPointText(next, "p1")).toBe("둘");
    expect(pinHighlightInBody(next, 1, "p2")).toBeNull();
    expect(pinHighlightInBody(body, 5, "p2")).toBeNull();
  });
});

describe("removeBookmark — 본문의 위치 기록까지 정리", () => {
  beforeEach(() => {
    callMock.mockClear();
    updateBody.mockClear();
    reloadActive.mockClear();
  });
  it("글: span 을 벗겨 DB 본문을 고쳐 쓰고(열린 에디터 다시 칠함) 첨부 행을 지운다", async () => {
    sections = [{ id: "s1", kind: "text", body_md: 'x <span data-point="p1">말</span> y' }];
    await removeBookmark(att("s1", "p1"));
    expect(updateBody).toHaveBeenCalledWith("s1", "x 말 y");
    expect(reloadActive).toHaveBeenCalledWith({ rewritten: ["s1"] });
    expect(callMock).toHaveBeenCalledWith("attachment_remove", { id: "a1" });
  });
  it("시트·관계도: points 항목이 사라진 본문을 쓴다", async () => {
    sections = [{ id: "s2", kind: "sheet", body_md: serializeSheet({ ...emptySheet(), points: [{ id: "p1", a1: "A1", last: "1" }] }) }];
    await removeBookmark(att("s2", "p1"));
    expect(JSON.parse(updateBody.mock.calls[0][1]).points).toBeUndefined();
    const a = addChild(emptyDiagram(), undefined, "노드");
    sections = [{ id: "s3", kind: "diagram", body_md: serializeMap(addPoint(a.d, "q1", a.id)) }];
    await removeBookmark(att("s3", "q1"));
    expect(JSON.parse(updateBody.mock.calls[1][1]).points).toBeUndefined();
  });
  it("이미 끊어져 기록이 없으면 본문은 안 건드리고 첨부 행만 지운다", async () => {
    sections = [{ id: "s1", kind: "text", body_md: "기록 없음" }];
    await removeBookmark(att("s1", "gone"));
    expect(updateBody).not.toHaveBeenCalled();
    expect(callMock).toHaveBeenCalledWith("attachment_remove", { id: "a1" });
  });
});

describe("pinHighlight — 형광펜이 포인트가 된다", () => {
  beforeEach(() => {
    callMock.mockClear();
    updateBody.mockClear();
  });
  it("본문에 data-point 를 입히고 같은 id 로 pt- 첨부 행을 만든다", async () => {
    sections = [{ id: "s1", kind: "text", body_md: "앞 ==핵심 구절== 뒤" }];
    await expect(pinHighlight("n1", "s1", 0, "핵심 구절")).resolves.toBe(true);
    const body = updateBody.mock.calls[0][1];
    const id = /data-point="([^"]+)"/.exec(body)![1];
    expect(body).toBe(`앞 <span data-point="${id}">==핵심 구절==</span> 뒤`);
    expect(callMock).toHaveBeenCalledWith("attachment_add_bookmark", { note_id: "n1", section_id: "s1", anchor: `pt-${id}`, name: "핵심 구절" });
  });
  it("이미 고정됐으면 아무것도 안 만든다", async () => {
    sections = [{ id: "s1", kind: "text", body_md: '<span data-point="p1">==a==</span>' }];
    await expect(pinHighlight("n1", "s1", 0, "a")).resolves.toBe(false);
    expect(callMock).not.toHaveBeenCalledWith("attachment_add_bookmark", expect.anything());
  });
});

describe("본문 저장이 안 되면 첨부 행을 건드리지 않는다", () => {
  const rows = () => callMock.mock.calls.filter((c) => String(c[0]).startsWith("attachment_"));
  beforeEach(() => {
    callMock.mockClear();
    updateBody.mockClear();
    reloadActive.mockClear();
    clearConflictBodies();
    sections = [{ id: "s1", kind: "text", body_md: '<span data-point="p1">말</span> ==핵심==' }];
  });
  it("충돌 게이트가 열린 섹션: 쓰지 않고(내 충돌 본문 그대로) 고정·삭제·만들기 모두 첨부 호출이 없다", async () => {
    holdConflictBody("s1", "내가 친 글");
    await expect(pinHighlight("n1", "s1", 0, "핵심")).resolves.toBe(false);
    await removeBookmark(att("s1", "p1"));
    await expect(createPoint("n1", "s1", "라벨", (id) => id)).resolves.toBe(false);
    expect(updateBody).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
    expect(heldConflictBodies()).toEqual([["s1", "내가 친 글"]]);
    clearConflictBodies();
  });
  it.each(["held", "failed"])("저장 결과가 %s 이면 첨부 행을 만들지도 지우지도 않고 화면을 다시 칠하지 않는다", async (r) => {
    updateBody.mockResolvedValueOnce(r).mockResolvedValueOnce(r);
    await expect(pinHighlight("n1", "s1", 0, "핵심")).resolves.toBe(false);
    await removeBookmark(att("s1", "p1"));
    expect(rows()).toEqual([]);
    expect(reloadActive).not.toHaveBeenCalled();
  });
});
