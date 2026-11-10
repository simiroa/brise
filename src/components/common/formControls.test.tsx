import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Stepper } from "./Stepper";
import { ReminderField } from "./ReminderField";
import { DateField } from "./DateField";
import { SegmentedControl } from "./SegmentedControl";

describe("Stepper", () => {
  it("− + 는 한계에서 꺼지고 입력은 NaN 까지 그대로 올린다", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Stepper value={1} min={1} max={3} onChange={onChange} ariaLabel="n" decLabel="dec" incLabel="inc" />);
    expect((screen.getByLabelText("dec") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("inc"));
    expect(onChange).toHaveBeenLastCalledWith(2);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(NaN);
    rerender(<Stepper value={3} min={1} max={3} onChange={onChange} ariaLabel="n" decLabel="dec" incLabel="inc" />);
    expect((screen.getByLabelText("inc") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("ReminderField", () => {
  it("꺼지면 값 칸 자리에 '알림 없음', 종을 누르면 켜짐 요청", () => {
    const onToggle = vi.fn();
    render(<ReminderField kind="offset" on={false} onToggle={onToggle} offsetKey="exact" onOffsetChange={() => {}} bellLabel="bell" valueLabel="val" testIds={{ value: "v" }} />);
    expect(screen.getByTestId("v-off")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("bell"));
    expect(onToggle).toHaveBeenCalledWith(true);
  });
  it("time 종류는 켜졌을 때 시각 칸을 보인다", () => {
    const onTime = vi.fn();
    render(<ReminderField kind="time" on onToggle={() => {}} time="09:00" onTimeChange={onTime} bellLabel="bell" valueLabel="val" testIds={{ value: "v" }} />);
    fireEvent.change(screen.getByTestId("v"), { target: { value: "10:30" } });
    expect(onTime).toHaveBeenCalledWith("10:30");
  });
});

describe("DateField", () => {
  it("글자는 blur 에서 parseDay 로 확정하고 틀린 글자는 되돌린다", () => {
    const onChange = vi.fn();
    render(<DateField value="2026-11-09" onChange={onChange} ariaLabel="d" testId="d" />);
    const input = screen.getByTestId("d") as HTMLInputElement;
    expect(input.value).toBe("2026.11.09");
    fireEvent.change(input, { target: { value: "2026/12/01" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith("2026-12-01");
    fireEvent.change(input, { target: { value: "2026.02.30" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("2026.11.09");
  });
  it("달력 버튼은 single 모드 팝오버를 열고 날짜를 고르면 닫힌다", () => {
    const onChange = vi.fn();
    render(<DateField value="2026-11-09" onChange={onChange} ariaLabel="d" testId="d" />);
    fireEvent.click(screen.getByTestId("d-cal"));
    fireEvent.click(screen.getByLabelText("2026.11.15"));
    expect(onChange).toHaveBeenCalledWith("2026-11-15");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("SegmentedControl — 다중 토글·폭·compact", () => {
  it("multiple 은 aria-pressed group 이고 칸을 누르면 그 값이 온다", () => {
    const onChange = vi.fn();
    render(<SegmentedControl compact multiple={{ isOn: (v) => v === "a" }} value="a" onChange={onChange} ariaLabel="g" options={[{ value: "a", label: "A", testId: "oa" }, { value: "b", label: "B" }]} />);
    expect(screen.getByRole("group", { name: "g" })).toBeTruthy();
    expect(screen.getByTestId("oa").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByText("B"));
    expect(onChange).toHaveBeenCalledWith("b");
  });
});
