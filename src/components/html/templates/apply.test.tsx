import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  flushAll: vi.fn(async () => undefined),
  emitNotice: vi.fn(),
  registerFlush: vi.fn(() => () => undefined),
}));
const reloadActive = vi.fn(async () => undefined);
vi.mock("../../../stores/notes", () => ({
  useNotesStore: Object.assign(
    (sel: (s: unknown) => unknown) => sel({ activeNote: { note: { id: "n1" } } }),
    { getState: () => ({ activeNote: { note: { id: "n1" } }, reloadActive }) },
  ),
}));
const undoToast = vi.fn();
vi.mock("../../../lib/undo", () => ({ showUndoToast: (...a: unknown[]) => undoToast(...a) }));

import { applyHtmlTemplate } from "./apply";
import { HtmlStartScreen } from "../HtmlStartScreen";
import { HTML_TEMPLATES } from "./index";

let body = "";
beforeEach(() => {
  callMock.mockReset();
  undoToast.mockReset();
  body = "";
  callMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "note_get") return { sections: [{ id: "s1", body_md: body }] };
    if (cmd === "section_update") {
      body = String(args?.body_md);
      return undefined;
    }
    return undefined;
  });
});

const updates = () => callMock.mock.calls.filter((c) => c[0] === "section_update");

describe("시작 화면 — 템플릿 고르기", () => {
  it("빈 섹션에서 고르면 AI 없이 본문이 저장되고 되돌리기 토스트가 뜬다", async () => {
    render(<HtmlStartScreen sectionId="s1" onPaste={() => undefined} />);
    expect(screen.getAllByTestId(/^html-start-tpl-/)).toHaveLength(6);
    fireEvent.click(screen.getByTestId("html-start-tpl-compare"));
    await waitFor(() => expect(updates()).toHaveLength(1));
    expect(updates()[0][1]).toMatchObject({ id: "s1" });
    expect(String(updates()[0][1].body_md)).toContain("<table>");
    expect(callMock.mock.calls.map((c) => c[0])).not.toContain("ai_run");
    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1));
    // 되돌리기 — 그대로면 비운다.
    expect(await undoToast.mock.calls[0][1]()).toBe(true);
    expect(body).toBe("");
  });

  it("쓰던 글이 있으면 덮지 않는다", async () => {
    body = "<p>내 글</p>";
    expect(await applyHtmlTemplate("s1", HTML_TEMPLATES[0])).toBe(false);
    expect(updates()).toHaveLength(0);
    expect(body).toBe("<p>내 글</p>");
  });

  it("넣은 뒤 고쳤으면 되돌리기가 그 글을 지우지 않는다", async () => {
    expect(await applyHtmlTemplate("s1", HTML_TEMPLATES[1])).toBe(true);
    body = body + "<p>추가</p>";
    expect(await undoToast.mock.calls[0][1]()).toBe(false);
    expect(body).toContain("추가");
  });

  it("폰(touch)은 파일 가져오기·코드 붙여넣기 없이 같은 화면", () => {
    render(<HtmlStartScreen sectionId="s1" touch onPaste={() => undefined} />);
    expect(screen.getAllByTestId(/^html-start-tpl-/)).toHaveLength(6);
    expect(screen.queryByTestId("html-start-import")).toBeNull();
    expect(screen.queryByTestId("html-start-paste")).toBeNull();
    expect(screen.getByTestId("html-start-ai")).toBeTruthy();
  });
});
