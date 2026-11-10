import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { listenOutside, useDismiss } from "./ui";

describe("listenOutside / useDismiss 옵션 (감사 D8)", () => {
  it("inside 면 닫지 않고, ignoreSelector 대상도 바깥으로 치지 않는다", () => {
    const close = vi.fn();
    const inside = document.createElement("div");
    const lb = document.createElement("div");
    lb.setAttribute("role", "listbox");
    const out = document.createElement("div");
    document.body.append(inside, lb, out);
    const stop = listenOutside((t) => inside.contains(t), close, { ignoreSelector: '[role="listbox"]' });
    inside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    lb.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(close).not.toHaveBeenCalled();
    out.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(close).toHaveBeenCalledTimes(1);
    stop();
    out.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("pointer 옵션이면 pointerdown 에 반응하고 mousedown 엔 반응하지 않는다", () => {
    const close = vi.fn();
    renderHook(() => useDismiss(true, [], close, { pointer: true, escape: false }));
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(close).not.toHaveBeenCalled();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("Esc 는 overlayStack 을 거쳐 onEscape 로 간다", () => {
    const esc = vi.fn();
    renderHook(() => useDismiss(true, [], () => {}, { onEscape: esc }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(esc).toHaveBeenCalledTimes(1);
  });
});
