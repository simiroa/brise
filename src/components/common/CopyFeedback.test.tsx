import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emitNotice = vi.hoisted(() => vi.fn());
const reportFallback = vi.hoisted(() => vi.fn());
vi.mock("../../lib/invoke", () => ({ emitNotice, call: vi.fn(), callSilent: vi.fn() }));
vi.mock("../../lib/diag", () => ({ reportFallback }));

import { ChatCard, DoneState } from "../leftpanel/chat/ChatCard";
import { CheckDraw } from "./CheckDraw";
import { SwapText, useCopied } from "./CopyFeedback";

function Probe() {
  const { copied, copy } = useCopied("test", "copy_failed");
  return (
    <button type="button" onClick={() => void copy("body")}>
      <SwapText>{copied ? "copied" : "copy"}</SwapText>
    </button>
  );
}
const setClipboard = (writeText: () => Promise<void>) => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

describe("useCopied", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    emitNotice.mockClear();
    reportFallback.mockClear();
  });
  afterEach(() => void vi.useRealTimers());

  it("shows copied briefly; a second click restarts the time, and only a changed label animates", async () => {
    setClipboard(() => Promise.resolve());
    render(<Probe />);
    expect(screen.getByText("copy").className).toBe("");
    const click = () => act(async () => void fireEvent.click(screen.getByRole("button")));
    await click();
    expect(screen.getByText("copied").className).toBe("swap-text");
    act(() => void vi.advanceTimersByTime(1000));
    await click();
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByText("copied")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(700));
    expect(screen.getByText("copy")).toBeTruthy();
  });

  it("a failed copy is announced and logged, never shown as copied", async () => {
    setClipboard(() => Promise.reject(new Error("denied")));
    render(<Probe />);
    await act(async () => void fireEvent.click(screen.getByRole("button")));
    expect(screen.queryByText("copied")).toBeNull();
    expect(emitNotice).toHaveBeenCalledTimes(1);
    expect(reportFallback).toHaveBeenCalledWith("test", "copy_failed", expect.any(String));
  });
});

describe("CheckDraw", () => {
  const drawing = (c: HTMLElement) => !!c.querySelector(".check-draw.is-drawing");

  it("draws only when it turns on, not when it was already on", () => {
    const { container, rerender } = render(<CheckDraw on />);
    expect(container.querySelector(".check-draw")).not.toBeNull();
    expect(drawing(container)).toBe(false);
    rerender(<CheckDraw on={false} />);
    expect(container.querySelector(".check-draw")).toBeNull();
    rerender(<CheckDraw on />);
    expect(drawing(container)).toBe(true);
  });

  it("a chat card reopened as done does not draw; one that becomes done does", () => {
    const { container, rerender } = render(<ChatCard foot={<DoneState id="a" />} />);
    expect(drawing(container)).toBe(false);
    rerender(<ChatCard foot={<span>todo</span>} />);
    rerender(<ChatCard foot={<DoneState id="a" />} />);
    expect(drawing(container)).toBe(true);
  });
});
