import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const callMock = vi.fn();
vi.mock("../../lib/invoke", async (orig) => ({ ...(await orig<object>()), call: (...a: unknown[]) => callMock(...a), callSilent: (...a: unknown[]) => callMock(...a) }));
vi.mock("./AssistPanel", () => ({ MutedFormatHeader: ({ label }: { label: string }) => <div>{label}</div> }));
vi.mock("./rows", () => ({
  getActiveSectionContext: () => ({ sec: (globalThis as { __sec?: unknown }).__sec ?? { id: "p1", name: "Page", body_md: "" }, snap: null }),
  buildSectionAskAiTarget: (ctx: unknown, kind: string, initialPrompt?: string) => ({ kind: "section", sectionKind: kind, initialPrompt, ctx }),
}));

import { HtmlAssist } from "./HtmlAssist";
import { useNotesStore } from "../../stores/notes";
import { t } from "../../i18n/t";
import { onHtmlCodeModeRequest } from "../html/htmlSectionEvents";
import { HTML_TEMPLATES } from "../html/templates";

describe("HtmlAssist", () => {
  const setAskAiTarget = vi.fn();
  beforeEach(() => setAskAiTarget.mockClear());

  it("시작 모드: 무엇을 만들까요? + 예시 + 코드 붙여넣기. AI 행은 기존 AI 모달을 page 대상으로 연다", () => {
    render(<HtmlAssist blank setAskAiTarget={setAskAiTarget} />);
    expect(screen.getByText(t("presets.html_start_title"))).toBeTruthy();
    fireEvent.click(screen.getByTestId("html-assist-create"));
    expect(setAskAiTarget).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "section", sectionKind: "page", initialPrompt: undefined }));
    fireEvent.click(screen.getByTestId("html-assist-report"));
    expect(setAskAiTarget).toHaveBeenLastCalledWith(expect.objectContaining({ sectionKind: "page", initialPrompt: t("presets.html_example_report") }));
  });

  it("K6 프리셋: 이 노트의 시트마다 한 장 보고서 한 줄 — 누르면 AI 없이 데이터 블록 페이지를 쓴다", async () => {
    callMock.mockReset();
    callMock.mockResolvedValue({});
    const reload = vi.fn().mockResolvedValue(undefined);
    const sheet = { id: "sh-1", name: "매출표", kind: "sheet", body_md: JSON.stringify({ cells: { A1: { raw: "월" }, B2: { raw: "5" } }, charts: [{ id: "c1" }] }) };
    useNotesStore.setState({ activeNote: { note: { id: "n1" }, sections: [sheet, { id: "p1", name: "P", kind: "page", body_md: "" }] } as never, reloadActive: reload } as never);
    render(<HtmlAssist blank setAskAiTarget={setAskAiTarget} />);
    fireEvent.click(screen.getByTestId("html-assist-report-sh-1"));
    await vi.waitFor(() => expect(reload).toHaveBeenCalledWith({ rewritten: ["p1"] }));
    expect(callMock).toHaveBeenCalledWith("section_update", expect.objectContaining({ id: "p1", body_md: expect.stringContaining('data-b="view"') }));
    expect(callMock.mock.calls[0][1].body_md).toContain("show: chart\nchart: c1");
    expect(setAskAiTarget).not.toHaveBeenCalled();
    useNotesStore.setState({ activeNote: null } as never);
  });

  it("쪽 그림 섹션(예전 가져오기)은 작업 모드에서 쪽 목록을 보인다", () => {
    (globalThis as { __sec?: unknown }).__sec = { id: "p1", name: "S", kind: "page", body_md: '<div class="doc-pages"><img src="att:a"><img src="att:b"></div>' };
    render(<HtmlAssist blank={false} setAskAiTarget={setAskAiTarget} />);
    expect(screen.getAllByText(t("htmlTools.page_n", { n: 2 })).length).toBeGreaterThan(0);
    expect(screen.getByTestId("html-assist-slide-1")).toBeTruthy();
    delete (globalThis as { __sec?: unknown }).__sec;
  });

  it("시작 모드: 템플릿 6개가 같은 목록으로 표시되고 누르면 AI 없이 적용된다", async () => {
    callMock.mockReset();
    let body = "";
    callMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "note_get") return { sections: [{ id: "p1", body_md: body }] };
      if (cmd === "section_update") {
        body = String(args?.body_md ?? "");
        return undefined;
      }
      return undefined;
    });
    const reload = vi.fn().mockResolvedValue(undefined);
    useNotesStore.setState({ activeNote: { note: { id: "n1" }, sections: [{ id: "p1", name: "P", kind: "page", body_md: "" }] } as never, reloadActive: reload } as never);
    try {
      render(<HtmlAssist blank setAskAiTarget={setAskAiTarget} />);
      expect(screen.getAllByTestId(/^html-assist-tpl-/)).toHaveLength(HTML_TEMPLATES.length);
      fireEvent.click(screen.getByTestId("html-assist-tpl-compare"));
      await vi.waitFor(() => expect(callMock).toHaveBeenCalledWith("section_update", expect.objectContaining({ id: "p1", body_md: expect.stringContaining("<table>") })));
      expect(setAskAiTarget).not.toHaveBeenCalled();
    } finally {
      useNotesStore.setState({ activeNote: null } as never);
    }
  });

  it("코드 붙여넣기는 코드 모드 신호를 보낸다", () => {
    const got = vi.fn();
    const off = onHtmlCodeModeRequest("p1", got);
    render(<HtmlAssist blank setAskAiTarget={setAskAiTarget} />);
    fireEvent.click(screen.getByTestId("html-assist-paste"));
    expect(got).toHaveBeenCalledTimes(1);
    off();
  });

  it("작업 모드: 수정 요청 한 행만", () => {
    render(<HtmlAssist blank={false} setAskAiTarget={setAskAiTarget} />);
    expect(screen.queryByTestId("html-assist-start")).toBeNull();
    fireEvent.click(screen.getByTestId("html-assist-edit"));
    expect(setAskAiTarget).toHaveBeenCalledWith(expect.objectContaining({ sectionKind: "page" }));
  });
});
