import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, act } from "@testing-library/react";
import { BoardCard } from "./BoardCard";
import { cancelLongPress } from "../../../lib/longPress";
import { useSettingsStore } from "../../../stores/settings";
import type { BoardNote } from "../../../lib/commands.gen";

vi.mock("../../../lib/invoke", () => ({
  call: vi.fn(async () => null),
  callSilent: vi.fn(async () => null),
  emitNotice: vi.fn(),
  registerFlush: () => () => {},
  flushAll: async () => {},
}));

vi.mock("../../../lib/attachmentsBase", () => ({
  useAttachmentsBase: () => ({ baseDir: null, convert: null }),
}));

const startNoteDragMock = vi.fn();
vi.mock("../../../lib/noteDrag", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/noteDrag")>("../../../lib/noteDrag");
  return { ...actual, startNoteDrag: (...args: unknown[]) => startNoteDragMock(...args) };
});

function note(title: string): BoardNote {
  return {
    id: "n1",
    title,
    year: 2026,
    month: null,
    day: null,
    end_year: null,
    end_month: null,
    end_day: null,
    remind: false,
    updated_at: "2026-10-18T00:00:00Z",
    unchecked_count: 0,
    items: [],
  };
}

function renderCard(title: string) {
  return render(
    <BoardCard
      note={note(title)}
      columnStatus={null}
      expanded={false}
      onToggleExpand={() => {}}
      onSelect={() => {}}
      onOpen={() => {}}
      onToggleTodo={() => {}}
      onContextMenu={() => {}}
      onDragStartCollapse={() => {}}
    />,
  );
}

describe("BoardCard — 제목 표시는 displayTitle 판정을 거친다", () => {
  let prevLang: ReturnType<typeof useSettingsStore.getState>["uiLang"];
  beforeEach(() => {
    prevLang = useSettingsStore.getState().uiLang;
    // en 의 note.untitled_note 는 센티널과 같은 "Untitled Note" 라 en 으로는 회귀를 못 잡는다.
    useSettingsStore.setState({ uiLang: "ko" });
    startNoteDragMock.mockReset();
  });
  afterEach(() => {
    useSettingsStore.setState({ uiLang: prevLang });
  });

  it('새 노트의 저장 센티널 "Untitled Note" 를 "제목 없음"으로 그린다(칸반 카드·드래그 라벨)', () => {
    const { getByTestId } = renderCard("Untitled Note");
    const card = getByTestId("board-card");
    expect(card.textContent).toContain("제목 없음");
    expect(card.textContent).not.toContain("Untitled Note");

    fireEvent.pointerDown(card, { button: 0 });
    expect(startNoteDragMock).toHaveBeenCalledWith(expect.anything(), "n1", "제목 없음", expect.anything());
  });

  it("실제 제목은 그대로 그린다", () => {
    const { getByTestId } = renderCard("장보기 목록");
    expect(getByTestId("board-card").textContent).toContain("장보기 목록");
  });
});

describe("BoardCard — 한 번 클릭·Space 로 펼친다(2026-11-10)", () => {
  function setup() {
    const h = { toggle: vi.fn(), open: vi.fn(), select: vi.fn() };
    const r = render(
      <BoardCard
        note={note("t")}
        columnStatus={null}
        expanded={false}
        onToggleExpand={h.toggle}
        onSelect={h.select}
        onOpen={h.open}
        onToggleTodo={() => {}}
        onContextMenu={() => {}}
        onDragStartCollapse={() => {}}
      />,
    );
    return { ...h, card: r.getByTestId("board-card") };
  }

  it("plain click selects and toggles; Ctrl/Shift click only selects", () => {
    const { card, toggle, select } = setup();
    fireEvent.click(card);
    expect(select).toHaveBeenCalledTimes(1);
    expect(toggle).toHaveBeenCalledWith("n1");
    fireEvent.click(card, { ctrlKey: true });
    fireEvent.click(card, { shiftKey: true });
    expect(select).toHaveBeenCalledTimes(3);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("Space toggles, Enter opens", () => {
    const { card, toggle, open } = setup();
    fireEvent.keyDown(card, { key: " " });
    expect(toggle).toHaveBeenCalledWith("n1");
    expect(open).not.toHaveBeenCalled();
    fireEvent.keyDown(card, { key: "Enter" });
    expect(open).toHaveBeenCalledWith("n1");
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("길게 누르면 열고(방사 효과가 서고) 뒤따르는 click 은 삼킨다; 일찍 떼면 평범한 클릭", () => {
    cancelLongPress(); // 앞 테스트가 pointerup 없이 끝나 남긴 무장 상태(모듈 전역)를 비운다
    vi.useFakeTimers();
    try {
      const { card, toggle, open } = setup();
      fireEvent.pointerDown(card, { button: 0, clientX: 5, clientY: 5 });
      expect(card.getAttribute("data-pressing")).toBe("1");
      act(() => void vi.advanceTimersByTime(250));
      expect(card.getAttribute("data-pressing")).toBeNull();
      expect(card.getAttribute("data-fired")).toBe("1");
      expect(open).not.toHaveBeenCalled(); // 안쪽 빛이 가장 밝아진 다음(120ms) 넘어간다
      act(() => void vi.advanceTimersByTime(120));
      expect(open).toHaveBeenCalledWith("n1");
      fireEvent.pointerUp(card);
      fireEvent.click(card);
      expect(toggle).not.toHaveBeenCalled();

      fireEvent.pointerDown(card, { button: 0, clientX: 5, clientY: 5 });
      act(() => void vi.advanceTimersByTime(100));
      fireEvent.pointerUp(card);
      act(() => void vi.advanceTimersByTime(500));
      expect(open).toHaveBeenCalledTimes(1);
      fireEvent.click(card);
      expect(toggle).toHaveBeenCalledWith("n1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("체크 배지에서 시작한 누름은 길게 누르기가 아니다", () => {
    cancelLongPress();
    vi.useFakeTimers();
    try {
      const h = { open: vi.fn() };
      const n = { ...note("t"), items: [{ section_id: "s", line_index: 0, text: "a", checked: false }], unchecked_count: 1 };
      const r = render(
        <BoardCard note={n} columnStatus={null} expanded={false} onToggleExpand={() => {}} onSelect={() => {}} onOpen={h.open}
          onToggleTodo={() => {}} onContextMenu={() => {}} onDragStartCollapse={() => {}} />,
      );
      fireEvent.pointerDown(r.getByTestId("board-unchecked-badge"), { button: 0 });
      act(() => void vi.advanceTimersByTime(500));
      expect(h.open).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
