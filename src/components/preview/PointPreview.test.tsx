import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { t } from "../../i18n/t";
import { emptySheet, serializeSheet } from "../../lib/sheet/types";

// 포인트 미리보기(구역: 직접 찍은 것·형광펜·각주) + 어시스트 목록이 같은 PointRow 를 쓴다 — PLAN-2026-12-07-points 웨이브 2.
let state: { activeNote: unknown } = { activeNote: null };
vi.mock("../../stores/notes", () => ({
  isNoteContentLocked: () => false,
  useNotesStore: Object.assign((sel: (s: typeof state) => unknown) => sel(state), { getState: () => state }),
}));
const callSilentMock = vi.fn(async (..._a: unknown[]) => ({ sections: [] as unknown[] }));
vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  callSilent: (...a: unknown[]) => callSilentMock(...a),
  flushAll: vi.fn(async () => undefined),
}));
const pinHighlight = vi.fn(async (..._a: unknown[]) => true);
const jumpHighlight = vi.fn(async (..._a: unknown[]) => undefined);
const openBookmark = vi.fn(async (..._a: unknown[]) => undefined);
const removeBookmark = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock("../../lib/bookmarks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bookmarks")>()),
  pinHighlight: (...a: unknown[]) => pinHighlight(...a),
  jumpHighlight: (...a: unknown[]) => jumpHighlight(...a),
  openBookmark: (...a: unknown[]) => openBookmark(...a),
  removeBookmark: (...a: unknown[]) => removeBookmark(...a),
}));

import { PointPreview } from "./PointPreview";
import { PointList as AssistPointList } from "../assist/PointList";

const bm = (id: string, sec: string, anchor: string, name: string) => ({ id, name, kind: "bookmark", url: `${sec}#${anchor}`, rel_path: null, position: 0, size_bytes: null });
const sheetBody = serializeSheet({ ...emptySheet(), points: [{ id: "p1", a1: null, last: "1,200" }] });
const sections = [
  { id: "s1", name: "본문", kind: "text", body_md: "앞 ==노랑 구절== 뒤 <span data-point=\"p2\">==이미 고정==</span> 와 <span data-point=\"p3\">직접 찍음</span>", position: 0 },
  { id: "s2", name: "표", kind: "sheet", body_md: sheetBody, position: 1 },
];
const attachments = [bm("a1", "s2", "pt-p1", "합계"), bm("a2", "s1", "pt-p3", "직접 찍음")];

beforeEach(() => {
  state = { activeNote: { note: { id: "n1" }, sections, attachments, sources: [] } };
  callSilentMock.mockReset();
  callSilentMock.mockResolvedValue({ sections });
  [pinHighlight, jumpHighlight, openBookmark, removeBookmark].forEach((m) => m.mockClear());
});

describe("PointPreview", () => {
  it("구역 셋 — 직접 찍은 것(끊어짐+마지막 값)·형광펜·각주(없으면 구역 없음)", async () => {
    render(<PointPreview footnotes={[]} />);
    await waitFor(() => expect(screen.getByTestId("point-a1")).toBeTruthy());
    expect(screen.getByTestId("point-group-made")).toBeTruthy();
    // 시트 포인트 — a1 이 지워져 끊어짐 · 마지막 값
    const row = screen.getByTestId("point-a1");
    expect(row.textContent).toContain("합계");
    expect(row.textContent).toContain(t("points.broken_row", { value: "1,200" }));
    // 글 포인트 — 살아 있음(값이 라벨과 같아 값 칸 생략)
    expect(screen.getByTestId("point-a2").textContent).not.toContain(t("points.broken_row", { value: "" }).slice(0, 6));
    // 형광펜 2개(고정된 것 포함), 각주 구역은 비어 있어 안 그린다
    expect(screen.getAllByTestId("point-highlight-row")).toHaveLength(2);
    expect(screen.queryByTestId("footnote-preview")).toBeNull();
  });

  it("형광펜 행: 누르면 그 섹션의 N번째로, '포인트로 고정'은 고정 안 된 것에만", async () => {
    render(<PointPreview footnotes={[]} />);
    const rows = await screen.findAllByTestId("point-highlight-row");
    fireEvent.click(rows[0].querySelector("button.point-row__open")!);
    expect(jumpHighlight).toHaveBeenCalledWith("s1", 0);
    expect(screen.getAllByTestId("point-pin")).toHaveLength(1);
    expect(screen.getAllByTestId("point-pinned")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("point-pin"));
    await waitFor(() => expect(pinHighlight).toHaveBeenCalledWith("n1", "s1", 0, "노랑 구절"));
  });

  it("긴 형광펜은 60자에서 자른다", async () => {
    const long = "가".repeat(100);
    state = { activeNote: { note: { id: "n1" }, sections: [{ ...sections[0], body_md: `==${long}==` }], attachments: [], sources: [] } };
    callSilentMock.mockResolvedValue({ sections: (state.activeNote as { sections: unknown[] }).sections });
    render(<PointPreview footnotes={[]} />);
    const row = await screen.findByTestId("point-highlight-row");
    expect(row.textContent).toContain("가".repeat(60) + "…");
    expect(row.textContent).not.toContain("가".repeat(61));
  });

  it("포인트 행: 열기·지우기는 공용 관문으로", async () => {
    render(<PointPreview footnotes={[]} />);
    fireEvent.click(await screen.findByTestId("point-a2"));
    expect(openBookmark).toHaveBeenCalledWith(attachments[1]);
    fireEvent.click(screen.getByTestId("point-remove-a2"));
    expect(removeBookmark).toHaveBeenCalledWith(attachments[1]);
  });
});

describe("어시스트 PointList — 같은 PointRow", () => {
  it("같은 줄 컴포넌트·같은 해석(끊어짐 · 마지막 값)으로 그린다", () => {
    render(<AssistPointList />);
    const list = screen.getByTestId("html-assist-points");
    expect(list.querySelectorAll("li.point-row")).toHaveLength(2);
    expect(screen.getByTestId("point-a1").textContent).toContain(t("points.broken_row", { value: "1,200" }));
  });
});
