import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DiagramAssist } from "./DiagramAssist";
import { STARTER_IDS, starterBody } from "../diagram/starters";
import { t } from "../../i18n/t";
import type { usePresetEntries } from "./usePresetEntries";

type Entries = ReturnType<typeof usePresetEntries>;

function makeEntries(patch: Record<string, unknown> = {}) {
  return {
    hoverProps: vi.fn((_id: string, _body: string | (() => string)) => ({})),
    applyDiagramType: vi.fn(),
    showDiagramAiFill: false,
    aiFillPending: null,
    fillDiagramWithAi: vi.fn(),
    ...patch,
  } as unknown as Entries & {
    hoverProps: ReturnType<typeof vi.fn>;
    applyDiagramType: ReturnType<typeof vi.fn>;
    fillDiagramWithAi: ReturnType<typeof vi.fn>;
  };
}

describe("DiagramAssist · 시작 모드 · 시작 템플릿", () => {
  it("템플릿 3행만 보이고 옛 배치 바꾸기 그룹은 없다", () => {
    render(<DiagramAssist blank={true} entries={makeEntries()} glowOf={{}} setAskAiTarget={vi.fn()} />);
    expect(STARTER_IDS).toHaveLength(3);
    for (const id of STARTER_IDS) {
      expect(screen.getByTestId(`diagram-starter-${id}`)).toBeTruthy();
      expect(screen.getByText(t(`diagram.starter_${id}`))).toBeTruthy();
    }
    expect(screen.queryByTestId("diagram-layout-group")).toBeNull();
  });

  it("행 클릭 → applyDiagramType(id)", () => {
    const entries = makeEntries();
    render(<DiagramAssist blank={true} entries={entries} glowOf={{}} setAskAiTarget={vi.fn()} />);
    fireEvent.click(screen.getByTestId("diagram-starter-pipeline"));
    expect(entries.applyDiagramType).toHaveBeenCalledWith("pipeline");
  });

  it("호버 본문은 적용 본문(starterBody)과 같다", () => {
    const entries = makeEntries();
    render(<DiagramAssist blank={true} entries={entries} glowOf={{}} setAskAiTarget={vi.fn()} />);
    const call = entries.hoverProps.mock.calls.find((c) => c[0] === "mind")!;
    expect((call[1] as () => string)()).toBe(starterBody("mind"));
  });

  it("AI로 채우기 버튼은 showDiagramAiFill 일 때만 존재하고 id 를 넘긴다", () => {
    const off = render(<DiagramAssist blank={true} entries={makeEntries()} glowOf={{}} setAskAiTarget={vi.fn()} />);
    expect(screen.queryByTestId("diagram-starter-ai-mind")).toBeNull();
    off.unmount();

    const entries = makeEntries({ showDiagramAiFill: true });
    render(<DiagramAssist blank={true} entries={entries} glowOf={{}} setAskAiTarget={vi.fn()} />);
    fireEvent.click(screen.getByTestId("diagram-starter-ai-concept"));
    expect(entries.fillDiagramWithAi).toHaveBeenCalledWith("concept");
  });
});
