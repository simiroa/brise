import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { stepTime, TimeField } from "./TimeField";

function setup(value = "08:00") {
  const onCommit = vi.fn();
  const utils = render(<TimeField value={value} onCommit={onCommit} ariaLabel="시각" data-testid="tf" />);
  const input = screen.getByTestId("tf") as HTMLInputElement;
  return { onCommit, input, ...utils };
}

describe("TimeField", () => {
  it("입력 중엔 커밋하지 않고 Enter 에서 한 번", () => {
    const { onCommit, input } = setup();
    fireEvent.change(input, { target: { value: "09:15" } });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith("09:15");
  });

  it("빈 값·같은 값은 보내지 않고 빈 값은 원래 값으로 돌아간다", () => {
    const { onCommit, input } = setup();
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe("08:00");
  });

  it("Escape 는 초안을 버리고, 바꾼 게 있을 때만 이벤트를 삼킨다", () => {
    const { onCommit, input } = setup();
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    fireEvent.change(input, { target: { value: "10:00" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("08:00");
    expect(outer).not.toHaveBeenCalled();
    // 바뀐 게 없으면 Escape 는 그대로 흘러가(설정 창 닫기 등) 막지 않는다.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(outer).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", outer);
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("밖에서 값이 바뀌면(롤백·다른 창) 초안이 따라간다", () => {
    function Host() {
      const [v, setV] = useState("08:00");
      return (
        <>
          <TimeField value={v} onCommit={() => {}} ariaLabel="시각" data-testid="tf" />
          <button onClick={() => setV("07:30")}>ext</button>
        </>
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByText("ext"));
    expect((screen.getByTestId("tf") as HTMLInputElement).value).toBe("07:30");
  });

  it("관대한 입력(오후 3시 반 등)은 정규화된 24시 값으로 커밋한다", () => {
    const { onCommit, input } = setup();
    fireEvent.change(input, { target: { value: "오후 3:30" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("15:30");
    expect(input.value).toBe("15:30");
  });

  it("immediate: 두 자리:두 자리가 완성되는 순간 커밋하고, 미완성은 보내지 않는다. allowEmpty 면 비움도 보낸다", () => {
    const onCommit = vi.fn();
    render(<TimeField immediate allowEmpty value="08:00" onCommit={onCommit} ariaLabel="시각" data-testid="tf" />);
    const input = screen.getByTestId("tf") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "09" } });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "09:30" } });
    expect(onCommit).toHaveBeenLastCalledWith("09:30");
    fireEvent.change(input, { target: { value: "" } });
    expect(onCommit).toHaveBeenLastCalledWith("");
  });

  it("칸을 누르면 시·분 휠 팝오버 — 지금 값이 골라져 있고, 시·분을 누르면 바로 커밋한다", () => {
    const { onCommit, input } = setup("08:00");
    fireEvent.mouseDown(input);
    expect(screen.getByTestId("tf-pop")).toBeTruthy();
    expect(screen.getByTestId("tf-h08").hasAttribute("data-selected")).toBe(true);
    expect(screen.getByTestId("tf-m00").hasAttribute("data-selected")).toBe(true);
    fireEvent.click(screen.getByTestId("tf-h14"));
    expect(onCommit).toHaveBeenLastCalledWith("14:00");
    fireEvent.click(screen.getByTestId("tf-m35"));
    expect(onCommit).toHaveBeenLastCalledWith("14:35");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("tf-pop")).toBeNull();
  });

  it("↑↓·휠(포커스 있을 때만)은 5분씩 — 격자 밖 값은 먼저 격자로, 설정 행은 멈춘 뒤 한 번 커밋", () => {
    vi.useFakeTimers();
    try {
      const { onCommit, input } = setup("08:07");
      fireEvent.wheel(input, { deltaY: -100 }); // 포커스 없음 — 페이지 스크롤 몫
      expect(input.value).toBe("08:07");
      input.focus();
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(input.value).toBe("08:10");
      fireEvent.wheel(input, { deltaY: -100 });
      expect(input.value).toBe("08:15");
      fireEvent.wheel(input, { deltaY: 100 });
      expect(input.value).toBe("08:10");
      expect(onCommit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(450);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith("08:10");
    } finally {
      vi.useRealTimers();
    }
  });
});

// AUDIT-11-27 B4 — "HH:MM" 해석을 parseHhmm 으로 바꾸기 전에 고정한 동작.
describe("TimeField 값 해석", () => {
  it("stepTime: 격자 맞춤과 자정 넘김", () => {
    expect([stepTime("08:07", 1), stepTime("08:07", -1), stepTime("23:55", 1), stepTime("00:00", -1)]).toEqual(["08:10", "08:05", "00:00", "23:55"]);
  });

  it('"9" 만 쳐도 ↑ 는 09:00 에서 이어 간다 · 빈 값의 ↑ 는 09:00 다음 칸', () => {
    const onCommit = vi.fn();
    render(<TimeField immediate allowEmpty value="" onCommit={onCommit} ariaLabel="시각" data-testid="tf" />);
    const input = screen.getByTestId("tf") as HTMLInputElement;
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("09:05");
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("09:05");
  });
});
