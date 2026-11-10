import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const win = {
  label: "main",
  close: vi.fn(async () => {}),
  minimize: vi.fn(async () => {}),
  toggleMaximize: vi.fn(async () => {}),
  setAlwaysOnTop: vi.fn(async () => {}),
  isAlwaysOnTop: vi.fn(async () => false),
};

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => win,
}));

vi.mock("../i18n/t", () => ({
  t: (k: string) => k,
}));

import {
  WindowControls,
  WindowPinButton,
  WindowMinimizeButton,
  WindowMaximizeButton,
} from "./WindowControls";

beforeEach(() => {
  win.close.mockClear();
  win.minimize.mockClear();
  win.toggleMaximize.mockClear();
  win.setAlwaysOnTop.mockClear();
  win.isAlwaysOnTop.mockClear();
});

describe("WindowControls", () => {
  it("renders all four controls by default with data-tauri-drag-region='false'", () => {
    const { container } = render(<WindowControls browser={false} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root).toBeTruthy();
    expect(root.getAttribute("data-tauri-drag-region")).toBe("false");

    expect(screen.getByTitle("window.always_on_top")).toBeTruthy();
    expect(screen.getByTitle("window.minimize")).toBeTruthy();
    expect(screen.getByTitle("window.maximize")).toBeTruthy();
    expect(screen.getByTitle("window.close")).toBeTruthy();
  });

  it("returns null in browser mode", () => {
    const { container } = render(<WindowControls browser={true} />);
    expect(container.firstChild).toBeNull();
  });

  it("selectively hides controls when show* flags are false", () => {
    const { rerender } = render(
      <WindowControls
        browser={false}
        showPin={false}
        showMinimize={true}
        showMaximize={true}
        showClose={true}
      />,
    );
    expect(screen.queryByTitle("window.always_on_top")).toBeNull();
    expect(screen.getByTitle("window.minimize")).toBeTruthy();
    expect(screen.getByTitle("window.maximize")).toBeTruthy();
    expect(screen.getByTitle("window.close")).toBeTruthy();

    rerender(
      <WindowControls
        browser={false}
        showPin={true}
        showMinimize={false}
        showMaximize={true}
        showClose={true}
      />,
    );
    expect(screen.getByTitle("window.always_on_top")).toBeTruthy();
    expect(screen.queryByTitle("window.minimize")).toBeNull();

    rerender(
      <WindowControls
        browser={false}
        showPin={true}
        showMinimize={true}
        showMaximize={false}
        showClose={true}
      />,
    );
    expect(screen.queryByTitle("window.maximize")).toBeNull();

    rerender(
      <WindowControls
        browser={false}
        showPin={true}
        showMinimize={true}
        showMaximize={true}
        showClose={false}
      />,
    );
    expect(screen.queryByTitle("window.close")).toBeNull();
  });

  it("passes testId to each button", () => {
    render(
      <WindowControls
        browser={false}
        pinTestId="test-pin"
        minimizeTestId="test-min"
        maximizeTestId="test-max"
        closeTestId="test-close"
      />,
    );
    expect(screen.getByTestId("test-pin")).toBeTruthy();
    expect(screen.getByTestId("test-min")).toBeTruthy();
    expect(screen.getByTestId("test-max")).toBeTruthy();
    expect(screen.getByTestId("test-close")).toBeTruthy();
  });

  it("triggers custom action callbacks when clicked", () => {
    const onTogglePin = vi.fn();
    const onMinimize = vi.fn();
    const onMaximize = vi.fn();
    const onClose = vi.fn();

    render(
      <WindowControls
        browser={false}
        onTogglePin={onTogglePin}
        onMinimize={onMinimize}
        onMaximize={onMaximize}
        onClose={onClose}
        pinTestId="pin-btn"
        minimizeTestId="min-btn"
        maximizeTestId="max-btn"
        closeTestId="close-btn"
      />,
    );

    fireEvent.click(screen.getByTestId("pin-btn"));
    expect(onTogglePin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("min-btn"));
    expect(onMinimize).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("max-btn"));
    expect(onMaximize).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("close-btn"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("falls back to default useWindowControls handlers when callbacks are omitted", () => {
    render(<WindowControls browser={false} />);

    fireEvent.click(screen.getByTitle("window.minimize"));
    expect(win.minimize).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTitle("window.maximize"));
    expect(win.toggleMaximize).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTitle("window.close"));
    expect(win.close).toHaveBeenCalledTimes(1);
  });

  it("reflects isPinned and isPinBusy states on pin button", () => {
    const { rerender } = render(
      <WindowControls
        browser={false}
        isPinned={true}
        isPinBusy={false}
        pinTestId="pin-state-btn"
      />,
    );
    const btn = screen.getByTestId("pin-state-btn");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.getAttribute("aria-busy")).toBe("false");
    expect(btn.style.color).toBe("var(--accent)");
    expect(btn.style.opacity).toBe("1");
    expect(btn.hasAttribute("disabled")).toBe(false);

    rerender(
      <WindowControls
        browser={false}
        isPinned={false}
        isPinBusy={true}
        pinTestId="pin-state-btn"
      />,
    );
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.style.color).toBe("");
    expect(btn.style.opacity).toBe("0.6");
    expect(btn.hasAttribute("disabled")).toBe(true);
  });

  it("supports className and style props on the container", () => {
    const { container } = render(
      <WindowControls
        browser={false}
        className="custom-window-controls"
        style={{ opacity: 0.9 }}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("custom-window-controls")).toBe(true);
    expect(root.style.opacity).toBe("0.9");
  });
});

describe("Granular window buttons", () => {
  it("WindowPinButton renders standalone with correct attributes and handles click", () => {
    const onToggle = vi.fn();
    render(
      <WindowPinButton
        isPinned={true}
        isPinBusy={false}
        onTogglePin={onToggle}
        testId="standalone-pin"
      />,
    );
    const btn = screen.getByTestId("standalone-pin");
    expect(btn.getAttribute("title")).toBe("window.always_on_top");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.style.color).toBe("var(--accent)");

    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("WindowMinimizeButton renders standalone and handles click", () => {
    const onMinimize = vi.fn();
    render(
      <WindowMinimizeButton onMinimize={onMinimize} testId="standalone-min" />,
    );
    const btn = screen.getByTestId("standalone-min");
    expect(btn.getAttribute("title")).toBe("window.minimize");
    expect(btn.getAttribute("aria-label")).toBe("window.minimize");

    fireEvent.click(btn);
    expect(onMinimize).toHaveBeenCalledTimes(1);
  });

  it("WindowMaximizeButton renders standalone and handles click", () => {
    const onMaximize = vi.fn();
    render(
      <WindowMaximizeButton onMaximize={onMaximize} testId="standalone-max" />,
    );
    const btn = screen.getByTestId("standalone-max");
    expect(btn.getAttribute("title")).toBe("window.maximize");
    expect(btn.getAttribute("aria-label")).toBe("window.maximize");

    fireEvent.click(btn);
    expect(onMaximize).toHaveBeenCalledTimes(1);
  });
});
