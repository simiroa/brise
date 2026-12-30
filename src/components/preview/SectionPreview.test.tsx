import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { SectionPreview } from "./SectionPreview";
import { starterBody } from "../diagram/starters";
import { parseMap } from "../diagram/model";
import { t } from "../../i18n/t";
import { registerSectionNavigator } from "../../lib/presetBridge";

const callMock = vi.fn();

vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: vi.fn(() => () => {}),
}));

// 프리뷰가 부르는 건 note_get 하나 — 섹션 본문은 DB 에서 다시 읽는다(CLAUDE.md 함정 4).
function noteWith(section: { id: string; name: string; kind: string; body_md: string }) {
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "note_get") return { note: { id: "n1", title: "t" }, sections: [section] };
    return {};
  });
}

describe("SectionPreview — 관계도 분기", () => {
  beforeEach(() => {
    callMock.mockReset();
  });

  it("관계도 섹션은 라벨 칩이 아니라 정적 SVG 로 그린다 — 노드 수 = <g data-node> 수, 개수 줄은 유지", async () => {
    const source = starterBody("pipeline");
    noteWith({ id: "s1", name: "관계도", kind: "diagram", body_md: source });
    const { container } = render(<SectionPreview noteId="n1" sectionId="s1" />);
    await waitFor(() => expect(screen.getByTestId("section-preview-diagram")).toBeTruthy());

    const model = parseMap(source)!;
    expect(container.querySelectorAll('svg[data-testid="diagram-static-svg"]').length).toBe(1);
    expect(container.querySelectorAll("g[data-node]").length).toBe(model.nodes.length);
    expect(container.querySelectorAll("[data-edge]").length).toBe(model.edges.length);
    expect(screen.getByText(t("editor.diagram_count_nodes", { n: model.nodes.length }))).toBeTruthy();
    expect(screen.getByText(t("editor.diagram_count_edges", { n: model.edges.length }))).toBeTruthy();
  });

  it("파싱 안 되는 관계도 본문은 SVG 없이 개수 0 줄만 — 프리뷰가 죽지 않는다", async () => {
    noteWith({ id: "s2", name: "깨진 관계도", kind: "diagram", body_md: "graph TD\nA-->B" });
    const { container } = render(<SectionPreview noteId="n1" sectionId="s2" />);
    await waitFor(() => expect(screen.getByTestId("section-preview-diagram")).toBeTruthy());
    expect(container.querySelector('svg[data-testid="diagram-static-svg"]')).toBeNull();
    expect(screen.getByText(t("editor.diagram_count_nodes", { n: 0 }))).toBeTruthy();
  });

  it("기본 유형명 섹션은 '{{유형}} · {{n}}번째 섹션'으로, 사용자 이름은 그대로 + 탭 머리줄/아이콘 이동 버튼", async () => {
    const sheetJson = JSON.stringify({ v: 1, rows: 1, cols: 1, cells: {} });
    const defaultSheetName = t("editor.new_section_sheet");
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_get") {
        return {
          note: { id: "n1", title: "t" },
          sections: [
            { id: "s1", name: "개요", kind: "text", body_md: "intro" },
            { id: "s2", name: defaultSheetName, kind: "sheet", body_md: sheetJson },
            { id: "s3", name: "2026 예산", kind: "sheet", body_md: sheetJson },
          ],
        };
      }
      return {};
    });

    const navSpy = vi.fn().mockResolvedValue(undefined);
    const unregister = registerSectionNavigator(navSpy);
    try {
      const { rerender } = render(<SectionPreview noteId="n1" sectionId="s2" />);
      await waitFor(() => expect(screen.getByTestId("section-preview-tab")).toBeTruthy());

      const expectedDefault = t("attachments.preview_section_default_title", { kind: defaultSheetName, n: 2 });
      expect(screen.getByTestId("section-preview-tab").textContent).toBe(expectedDefault);

      const header = screen.getByTestId("section-preview-header") as HTMLElement;
      expect(header.style.height).toBe("var(--row-tabs)");
      expect(header.style.background).toBe("");

      const tab = screen.getByTestId("section-preview-tab") as HTMLElement;
      expect(tab.style.boxShadow).toBe("inset 0 -2px 0 var(--accent)");

      const goBtn = screen.getByTestId("section-preview-go-to") as HTMLButtonElement;
      expect(goBtn.textContent).toBe("");
      expect(goBtn.getAttribute("title")).toBe(t("attachments.go_to_section"));
      expect(goBtn.getAttribute("aria-label")).toBe(t("attachments.go_to_section"));
      fireEvent.click(goBtn);
      expect(navSpy).toHaveBeenCalledWith("s2");

      rerender(<SectionPreview noteId="n1" sectionId="s3" />);
      await waitFor(() => expect(screen.getByTestId("section-preview-tab").textContent).toBe("2026 예산"));
    } finally {
      unregister();
    }
  });
});
