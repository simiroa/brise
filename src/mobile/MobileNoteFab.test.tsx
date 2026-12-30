import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { t } from "../i18n/t";
import { useSettingsStore } from "../stores/settings";

const useKeyboardOpenMock = vi.fn(() => false);
vi.mock("./useKeyboardOpen", () => ({
  useKeyboardOpen: () => useKeyboardOpenMock(),
}));

import { MobileNoteFab } from "./MobileNoteFab";

function setup(props?: { scrollEl?: HTMLElement | null }) {
  const h = { onOpenVoice: vi.fn(), onPickPhoto: vi.fn(), onOpenAttach: vi.fn(), onOpenAi: vi.fn(), aiReady: true };
  render(<MobileNoteFab {...h} {...props} />);
  return h;
}

function createMockScrollEl(initialTop = 0, scrollHeight = 1000, clientHeight = 500) {
  const el = document.createElement("div");
  Object.defineProperty(el, "scrollTop", { value: initialTop, writable: true });
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, writable: true });
  Object.defineProperty(el, "clientHeight", { value: clientHeight, writable: true });
  return el;
}

function scroll(el: HTMLElement, newTop: number) {
  el.scrollTop = newTop;
  fireEvent.scroll(el);
}

beforeEach(() => useSettingsStore.setState({ aiEnabled: true }));

describe("MobileNoteFab — the floating ＋ speed dial on text sections (오너 2026-10-07)", () => {
  it("is ONE ＋ toggle in the floating wrapper (the old mic + attach pair is gone)", () => {
    setup();
    const fab = screen.getByTestId("mobile-note-fab");
    // 항상 보이는 버튼은 ＋ 하나뿐이다 — 나머지 셋은 다이얼 안의 펼침 항목이다.
    const toggle = screen.getByTestId("mobile-fab-toggle");
    expect(fab.contains(toggle)).toBe(true);
    expect(toggle.getAttribute("aria-label")).toBe(t("mobile.fab_group"));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("mobile-speed-dial").getAttribute("data-placement")).toBe("float");
    expect(fab.querySelectorAll("button:not(.mobile-speed-dial-item)").length).toBe(1);
  });

  it("＋ → 녹음 opens the recorder; ＋ → 사진 picks from the gallery; ＋ → 파일 첨부 opens the attach sheet — each exactly once", () => {
    const h = setup();
    const open = () => fireEvent.click(screen.getByTestId("mobile-fab-toggle"));

    open();
    fireEvent.click(screen.getByTestId("mobile-fab-mic"));
    expect(h.onOpenVoice).toHaveBeenCalledTimes(1);
    expect(h.onPickPhoto).not.toHaveBeenCalled();
    expect(h.onOpenAttach).not.toHaveBeenCalled();

    open();
    fireEvent.click(screen.getByTestId("mobile-fab-photo"));
    expect(h.onPickPhoto).toHaveBeenCalledTimes(1);

    open();
    fireEvent.click(screen.getByTestId("mobile-fab-attach"));
    expect(h.onOpenAttach).toHaveBeenCalledTimes(1);
    expect(h.onOpenVoice).toHaveBeenCalledTimes(1);
    expect(h.onPickPhoto).toHaveBeenCalledTimes(1);
  });

  it("nothing steals the editor focus (mousedown default prevented → the keyboard stays up)", () => {
    setup();
    fireEvent.click(screen.getByTestId("mobile-fab-toggle"));
    // fireEvent.mouseDown 은 기본 동작이 막혔으면 false.
    for (const id of ["mobile-fab-toggle", "mobile-fab-mic", "mobile-fab-photo", "mobile-fab-attach", "mobile-fab-ai"]) {
      expect(fireEvent.mouseDown(screen.getByTestId(id)), id).toBe(false);
    }
  });
});

describe("Wave FAB — hide while scrolling down (Q16)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useKeyboardOpenMock.mockReturnValue(false);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides after ≥ 8 px of downward scroll", () => {
    const scrollEl = createMockScrollEl(0);
    setup({ scrollEl });
    const fab = screen.getByTestId("mobile-note-fab");
    expect(fab.getAttribute("data-hidden")).toBeNull();

    // 5px 스크롤: 8px 미만이므로 아직 숨겨지지 않음
    act(() => scroll(scrollEl, 5));
    expect(fab.getAttribute("data-hidden")).toBeNull();

    // 추가 3px (총 8px): 숨겨짐!
    act(() => scroll(scrollEl, 8));
    expect(fab.getAttribute("data-hidden")).toBe("true");
  });

  it("shows immediately on upward scroll", () => {
    const scrollEl = createMockScrollEl(0);
    setup({ scrollEl });
    const fab = screen.getByTestId("mobile-note-fab");

    // 아래로 50px 스크롤 -> 숨겨짐
    act(() => scroll(scrollEl, 50));
    expect(fab.getAttribute("data-hidden")).toBe("true");

    // 위로 1px 스크롤 -> 즉시 나타남
    act(() => scroll(scrollEl, 49));
    expect(fab.getAttribute("data-hidden")).toBeNull();
  });

  it("shows after ~600 ms of scroll idle", () => {
    const scrollEl = createMockScrollEl(0);
    setup({ scrollEl });
    const fab = screen.getByTestId("mobile-note-fab");

    // 아래로 스크롤하여 숨김
    act(() => scroll(scrollEl, 50));
    expect(fab.getAttribute("data-hidden")).toBe("true");

    // 500ms 경과: 아직 숨겨짐
    act(() => vi.advanceTimersByTime(500));
    expect(fab.getAttribute("data-hidden")).toBe("true");

    // 600ms 경과: 나타남!
    act(() => vi.advanceTimersByTime(100));
    expect(fab.getAttribute("data-hidden")).toBeNull();
  });

  it("shows when reaching the bottom of the scroll container", () => {
    const scrollEl = createMockScrollEl(0, 1000, 500);
    setup({ scrollEl });
    const fab = screen.getByTestId("mobile-note-fab");

    // 중간 스크롤 -> 숨겨짐
    act(() => scroll(scrollEl, 200));
    expect(fab.getAttribute("data-hidden")).toBe("true");

    // 바닥(scrollTop = 500, clientHeight = 500, scrollHeight = 1000) 도달 -> 나타남!
    act(() => scroll(scrollEl, 500));
    expect(fab.getAttribute("data-hidden")).toBeNull();
  });

  it("never hides while the speed dial is open", () => {
    const scrollEl = createMockScrollEl(0);
    setup({ scrollEl });
    const fab = screen.getByTestId("mobile-note-fab");

    // 다이얼 열기
    fireEvent.click(screen.getByTestId("mobile-fab-toggle"));
    expect(screen.getByTestId("mobile-fab-toggle").getAttribute("aria-expanded")).toBe("true");

    // 아래로 스크롤해도 숨겨지지 않음
    act(() => scroll(scrollEl, 50));
    expect(fab.getAttribute("data-hidden")).toBeNull();
  });

  it("never hides while the keyboard is up", () => {
    useKeyboardOpenMock.mockReturnValue(true);
    const scrollEl = createMockScrollEl(0);
    setup({ scrollEl });
    const fab = screen.getByTestId("mobile-note-fab");

    // 아래로 스크롤해도 키보드가 열려 있으면 숨겨지지 않음
    act(() => scroll(scrollEl, 50));
    expect(fab.getAttribute("data-hidden")).toBeNull();
  });
});
