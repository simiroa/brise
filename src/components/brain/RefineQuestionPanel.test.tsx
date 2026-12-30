import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { RefineQuestionPanel } from "./RefineQuestionPanel";

const q = (kind: string, n: number, def = 0) => ({
  kind, line: "줄", ask: "어디로?", candidates: [], default: def,
  options: Array.from({ length: n }, (_, i) => ({ label: `보기${i + 1}`, text: `글${i + 1}`, loop_warning: false })),
}) as never;

describe("RefineQuestionPanel — 키보드만으로 답한다", () => {
  it("뜨면 기본 보기에 포커스 · 숫자 키로 고르고 · Alt+← 이전 · Esc 건너뛰기(모달로 새지 않는다)", () => {
    const onPick = vi.fn(), onIndex = vi.fn(), onDismiss = vi.fn(), outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <RefineQuestionPanel questions={[q("Q-dest", 3), q("Q-tag", 2, 1)]} index={1} onIndexChange={onIndex} onPickOption={onPick} onDismiss={onDismiss} />
      </div>,
    );
    const opts = screen.getAllByTestId("refine-question-option");
    expect(document.activeElement).toBe(opts[1]); // default = 1
    expect(opts[0].textContent).toContain("1");
    fireEvent.keyDown(opts[1], { key: "1" });
    expect(onPick.mock.calls[0][1].label).toBe("보기1");
    fireEvent.keyDown(opts[1], { key: "9" }); // 없는 번호 — 무시
    expect(onPick).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(opts[1], { key: "ArrowLeft", altKey: true });
    expect(onIndex).toHaveBeenCalledWith(0);
    fireEvent.keyDown(opts[1], { key: "Escape" });
    expect(onDismiss).toHaveBeenCalled();
    expect(outer.mock.calls.some(([e]) => e.key === "Escape")).toBe(false);
  });

  it("줄 참조는 그 줄 글로 보이고(참조 코드 '1' 그대로 아님), 보기 없는 질문엔 [그 줄 고치기] — 2026-11-17 감사 4d", () => {
    const onGo = vi.fn();
    const bare = { kind: "Q-unclear", line: "1", ask: "무엇을 하려는지?", candidates: [], options: [] } as never;
    render(<RefineQuestionPanel questions={[bare]} index={0} onIndexChange={vi.fn()} onPickOption={vi.fn()} onDismiss={vi.fn()} lineText={(r) => (r === "1" ? "자료 폴더의 노트를 정리한다" : "")} onGoLine={onGo} />);
    expect(screen.getByTestId("refine-question-line").textContent).toBe("자료 폴더의 노트를 정리한다");
    fireEvent.click(screen.getByTestId("refine-question-go-line"));
    expect(onGo).toHaveBeenCalledWith("1");
  });
});
