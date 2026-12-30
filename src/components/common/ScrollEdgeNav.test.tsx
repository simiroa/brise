import { useRef } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { ScrollEdgeNav } from "./ScrollEdgeNav";

function HorizontalFixture({ step }: { step?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <ScrollEdgeNav axis="x" scrollRef={ref} step={step}>
      <div ref={ref} data-testid="scroller" />
    </ScrollEdgeNav>
  );
}

function VerticalFixture({ topThreshold }: { topThreshold?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <ScrollEdgeNav axis="y" scrollRef={ref} topThreshold={topThreshold}>
      <div ref={ref} data-testid="scroller" />
    </ScrollEdgeNav>
  );
}

describe("ScrollEdgeNav", () => {
  it("horizontal: toggles mask/edge classes, scrolls by step, and maps vertical wheel", () => {
    const { container, getByTestId } = render(<HorizontalFixture step={200} />);
    const nav = container.querySelector(".scroll-edge-nav") as HTMLElement;
    const scroller = getByTestId("scroller") as HTMLDivElement;

    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
    scroller.scrollBy = vi.fn(({ left }: ScrollToOptions) => {
      scroller.scrollLeft += left ?? 0;
    }) as any;

    fireEvent.scroll(scroller);
    expect(nav.classList.contains("scroll-edge-nav--s")).toBe(false);
    expect(nav.classList.contains("scroll-edge-nav--e")).toBe(true);
    expect(scroller.classList.contains("scroll-edge-mask--x-e")).toBe(true);

    fireEvent.click(getByTestId("scroll-edge-end"));
    expect(scroller.scrollLeft).toBe(200);
    fireEvent.scroll(scroller);
    expect(nav.classList.contains("scroll-edge-nav--s")).toBe(true);
    expect(nav.classList.contains("scroll-edge-nav--e")).toBe(true);
    expect(scroller.classList.contains("scroll-edge-mask--x-both")).toBe(true);

    fireEvent.wheel(scroller, { deltaY: 100, deltaX: 0 });
    expect(scroller.scrollLeft).toBe(300);

    fireEvent.click(getByTestId("scroll-edge-start"));
    expect(scroller.scrollLeft).toBe(100);
    scroller.scrollLeft = 600;
    fireEvent.scroll(scroller);
    expect(scroller.classList.contains("scroll-edge-mask--x-s")).toBe(true);
    expect(nav.classList.contains("scroll-edge-nav--e")).toBe(false);
  });

  it("vertical: gates TOP button behind topThreshold and omits bottom button by default", () => {
    const { container, getByTestId, queryByTestId } = render(<VerticalFixture topThreshold={100} />);
    const nav = container.querySelector(".scroll-edge-nav") as HTMLElement;
    const scroller = getByTestId("scroller") as HTMLDivElement;

    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: 20 });
    scroller.scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      scroller.scrollTop = top ?? 0;
    }) as any;

    expect(queryByTestId("scroll-edge-end")).toBeNull();

    fireEvent.scroll(scroller);
    expect(scroller.classList.contains("scroll-edge-mask--y-both")).toBe(true);
    expect(nav.classList.contains("scroll-edge-nav--s")).toBe(false);

    scroller.scrollTop = 150;
    fireEvent.scroll(scroller);
    expect(nav.classList.contains("scroll-edge-nav--s")).toBe(true);

    fireEvent.click(getByTestId("scroll-edge-start"));
    expect(scroller.scrollTop).toBe(0);
  });
});
