import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { useHorizontalSwipe } from "./useHorizontalSwipe";

function SwipeBox({ onStep, enabled = true }: { onStep: (step: -1 | 1) => void; enabled?: boolean }) {
  const swipe = useHorizontalSwipe(onStep, enabled);
  return <div data-testid="swipe-box" {...swipe} />;
}

describe("useHorizontalSwipe", () => {
  it("detects single-touch left/right swipes as +1 / -1", () => {
    const onStep = vi.fn();
    const { getByTestId } = render(<SwipeBox onStep={onStep} />);
    const el = getByTestId("swipe-box");

    // Left swipe -> +1 (next)
    fireEvent.touchStart(el, { touches: [{ clientX: 220, clientY: 100 }] });
    fireEvent.touchEnd(el, { touches: [], changedTouches: [{ clientX: 120, clientY: 105 }] });
    expect(onStep).toHaveBeenCalledWith(1);

    // Right swipe -> -1 (prev)
    fireEvent.touchStart(el, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(el, { touches: [], changedTouches: [{ clientX: 200, clientY: 102 }] });
    expect(onStep).toHaveBeenCalledWith(-1);
  });

  it("cancels swipe on multi-touch (>1 finger) and touchCancel", () => {
    const onStep = vi.fn();
    const { getByTestId } = render(<SwipeBox onStep={onStep} />);
    const el = getByTestId("swipe-box");

    fireEvent.touchStart(el, { touches: [{ clientX: 220, clientY: 100 }, { clientX: 250, clientY: 120 }] });
    fireEvent.touchEnd(el, { touches: [], changedTouches: [{ clientX: 100, clientY: 100 }] });
    expect(onStep).not.toHaveBeenCalled();

    fireEvent.touchStart(el, { touches: [{ clientX: 220, clientY: 100 }] });
    fireEvent.touchCancel(el);
    fireEvent.touchEnd(el, { touches: [], changedTouches: [{ clientX: 100, clientY: 100 }] });
    expect(onStep).not.toHaveBeenCalled();
  });
});
