import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let reportError: ((error: { code: string; message: string }) => void) | undefined;
let reportNotice: ((message: string) => void) | undefined;
let reportUndo:
  | ((toast: {
      id: number;
      label: string;
      onUndo: () => unknown;
      isUndo?: boolean;
      actionLabel?: string;
      extraAction?: { label: string; onAction: () => void };
    }) => void)
  | undefined;

vi.mock("../lib/invoke", () => ({
  onAppError: (listener: typeof reportError) => { reportError = listener; },
  onAppNotice: (listener: typeof reportNotice) => { reportNotice = listener; },
}));

const holdUndoTimers = vi.hoisted(() => vi.fn());
let dismissUndo: ((undoId: number) => void) | undefined;
vi.mock("../lib/undo", () => ({
  holdUndoTimers,
  onUndoToast: (listener: typeof reportUndo) => { reportUndo = listener; },
  onUndoToastDismiss: (listener: typeof dismissUndo) => { dismissUndo = listener; },
}));

import { Toast } from "./Toast";
import { emitProgress } from "../lib/progressToast";
import { runNoticeAction, useFrameNotices } from "../lib/frameNotices";
import { useSettingsStore } from "../stores/settings";

describe("Toast", () => {
  beforeEach(() => {
    reportError = undefined;
    reportNotice = undefined;
    reportUndo = undefined;
  });

  it("announces errors assertively, preserves the complete message, and exposes a keyboard-close button", () => {
    render(<Toast />);
    act(() => reportError?.({ code: "NETWORK", message: "The AI request timed out. Check your connection and try again." }));

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("aria-live")).toBe("assertive");
    expect(alert.textContent).toContain("The AI request timed out. Check your connection and try again.");

    const close = screen.getByRole("button", { name: /close notification/i });
    fireEvent.click(close);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders friendly i18n title and rewrites technical IO error message", () => {
    useSettingsStore.setState({ uiLang: "ko" });
    render(<Toast />);
    act(() => reportError?.({ code: "IO", message: "Failed with os error 32: sharing violation" }));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("파일 오류");
    expect(alert.textContent).toContain("다른 앱에서 열려 있어요");
  });

  it("--toast-top 이 있으면(폰) 알림이 위 앵커로 뜨고 되돌리기 버튼이 눌린다 · 없으면 기존 하단 우측", () => {
    const onUndo = vi.fn();
    document.documentElement.style.setProperty("--toast-top", "40px");
    try {
      render(<Toast />);
      act(() => reportUndo?.({ id: 1, label: "Updated", onUndo, isUndo: true }));
      const region = screen.getByRole("region");
      expect(region.hasAttribute("data-top")).toBe(true);
      expect(region.style.top).toBe("var(--toast-top)");
      expect(region.style.bottom).toBe("");
      fireEvent.click(screen.getByRole("button", { name: /undo/i }));
      expect(onUndo).toHaveBeenCalledTimes(1);
    } finally {
      document.documentElement.style.removeProperty("--toast-top");
    }
    cleanup();
    render(<Toast />);
    act(() => reportNotice?.("hello"));
    expect(screen.getByRole("region").hasAttribute("data-top")).toBe(false);
    expect(screen.getByRole("region").style.bottom).not.toBe("");
  });

  it("announces notices without interrupting the current task", () => {
    render(<Toast />);
    act(() => reportNotice?.("AI suggestions are ready."));

    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("AI suggestions are ready.");
  });

  it("updates a progress toast in place for the same key instead of stacking, and clears it on null", () => {
    render(<Toast />);
    act(() => emitProgress("import", "Importing 1/5"));

    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("Importing 1/5");

    act(() => emitProgress("import", "Importing 2/5"));

    expect(screen.getAllByRole("status")).toHaveLength(1); // no second toast stacked
    expect(screen.getByRole("status").textContent).toContain("Importing 2/5");

    act(() => emitProgress("import", null));

    expect(screen.queryByRole("status")).toBeNull();
  });

  // 그릴 2026-10-29 Q3: 진행 토스트의 × 는 숨기기 — 배치는 계속 돌고 벨 메뉴 알림 행으로 남는다.
  it("hiding a progress toast moves it to the bell notices, Show brings it back, finishing clears both", () => {
    useSettingsStore.setState({ uiLang: "en" });
    render(<Toast />);
    act(() => emitProgress("hide-me", "Importing 1/5"));
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByText(/Importing/)).toBeNull();

    act(() => emitProgress("hide-me", "Importing 2/5"));
    expect(screen.queryByText(/Importing/)).toBeNull(); // 숨긴 동안은 토스트로 다시 안 뜬다
    const row = useFrameNotices.getState().notices.find((n) => n.key === "progress:hide-me");
    expect(row?.text).toBe("Importing 2/5");

    act(() => runNoticeAction("progress:hide-me"));
    expect(screen.getByRole("status").textContent).toContain("Importing 2/5");
    expect(useFrameNotices.getState().notices.some((n) => n.key === "progress:hide-me")).toBe(false);

    act(() => emitProgress("hide-me", null));
    expect(screen.queryByText(/Importing/)).toBeNull();
  });

  it("does not evict a progress toast when the 3-toast cap is exceeded by notices", () => {
    render(<Toast />);
    act(() => emitProgress("import", "Importing 1/5"));
    act(() => reportNotice?.("n1"));
    act(() => reportNotice?.("n2"));
    act(() => reportNotice?.("n3"));

    expect(screen.getByText("Importing 1/5")).toBeTruthy();
  });

  it("an action toast with a second action shows both buttons; each runs its own callback and closes the toast", () => {
    render(<Toast />);
    const onOpen = vi.fn();
    const onFolder = vi.fn();
    act(() =>
      reportUndo?.({
        id: 1,
        label: "report.hwpx saved",
        onUndo: onOpen,
        actionLabel: "Open",
        extraAction: { label: "Show folder", onAction: onFolder },
      }),
    );

    expect(screen.getByText("report.hwpx saved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show folder" }));
    expect(onFolder).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();

    act(() =>
      reportUndo?.({
        id: 2,
        label: "again",
        onUndo: onOpen,
        actionLabel: "Open",
        extraAction: { label: "Show folder", onAction: onFolder },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onFolder).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("merges an identical error into the toast already showing instead of stacking a second one", () => {
    render(<Toast />);
    act(() => reportError?.({ code: "NETWORK", message: "Request failed." }));
    act(() => reportError?.({ code: "NETWORK", message: "Request failed." }));

    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("×2");
  });

  it("a one-action toast keeps its old layout: action then close, no second button", () => {
    render(<Toast />);
    act(() => reportUndo?.({ id: 3, label: "Deleted", onUndo: vi.fn(), actionLabel: "Undo" }));

    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent || b.getAttribute("aria-label"))).toEqual(["Undo", "Close notification"]);
  });

  // 카드 더미(2026-11-25)
  describe("card stack", () => {
    const card = (text: string) => screen.getByText(text).closest<HTMLElement>(".u435-t")!;
    const region = () => screen.getByRole("region");
    beforeEach(() => {
      holdUndoTimers.mockClear();
      useSettingsStore.setState({ uiLang: "en" });
    });

    it("stacks newest in front, fans out on hover, and shows over-cap undo toasts only when fanned", () => {
      render(<Toast />);
      act(() => {
        for (const n of [1, 2, 3, 4]) reportUndo?.({ id: n, label: `u${n}`, onUndo: vi.fn(), isUndo: true });
      });
      expect(card("u4").hasAttribute("data-back")).toBe(false);
      expect(card("u3").hasAttribute("data-back")).toBe(true);
      expect(card("u1").style.getPropertyValue("--o")).toBe("0");

      fireEvent.pointerEnter(region());
      expect(card("u1").style.getPropertyValue("--o")).toBe("1");
      expect(card("u1").style.getPropertyValue("--y")).toBe("-192px"); // 3 × (56 + 8)
      expect(card("u3").hasAttribute("data-back")).toBe(false);
    });

    it("an error still shows when undo toasts already fill the cap", () => {
      render(<Toast />);
      act(() => {
        for (const n of [1, 2, 3]) reportUndo?.({ id: n, label: `u${n}`, onUndo: vi.fn(), isUndo: true });
        reportError?.({ code: "DB", message: "boom" });
      });
      expect(screen.getByRole("alert")).toBeTruthy();
    });

    it("hover stops both the lifetime and the delayed commit; leaving resumes them", () => {
      vi.useFakeTimers();
      try {
        render(<Toast />);
        act(() => reportNotice?.("hold me"));
        fireEvent.pointerEnter(region());
        expect(holdUndoTimers).toHaveBeenLastCalledWith(true);
        act(() => void vi.advanceTimersByTime(20_000));
        expect(screen.getByText("hold me")).toBeTruthy();

        fireEvent.pointerLeave(region());
        act(() => void vi.advanceTimersByTime(200));
        expect(holdUndoTimers).toHaveBeenLastCalledWith(false);
        act(() => void vi.advanceTimersByTime(4000));
        expect(screen.queryByText("hold me")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("closing the last toast while hovering releases the pause (no pointerleave ever arrives)", () => {
      render(<Toast />);
      act(() => reportNotice?.("bye"));
      fireEvent.pointerEnter(region());
      fireEvent.click(screen.getByRole("button", { name: /close notification/i }));
      expect(screen.queryByRole("region")).toBeNull();
      expect(holdUndoTimers).toHaveBeenLastCalledWith(false);
    });

    it("undo turns the same card into the confirmation, even though the primitive dismisses it synchronously", () => {
      render(<Toast />);
      const onUndo = vi.fn(() => dismissUndo?.(7));
      act(() => reportUndo?.({ id: 7, label: "Deleted", onUndo, isUndo: true }));
      const el = card("Deleted");
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(el.isConnected).toBe(true);
      expect(el.classList.contains("is-undo")).toBe(true);
      expect((screen.getByText("Undo") as HTMLButtonElement).disabled).toBe(true);
    });

    it("never claims success: a false result closes the card, and an error after undo withdraws the confirmation", () => {
      render(<Toast />);
      act(() => reportUndo?.({ id: 8, label: "skipped", onUndo: () => false, isUndo: true }));
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      expect(screen.queryByText("skipped")).toBeNull();

      act(() => reportUndo?.({ id: 9, label: "failed", onUndo: vi.fn(), isUndo: true }));
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      act(() => reportError?.({ code: "DB", message: "boom" }));
      expect(screen.queryByText("failed")).toBeNull();
      expect(screen.getByRole("alert")).toBeTruthy();
    });

    it("a plain action toast closes instead of claiming it undid something", () => {
      render(<Toast />);
      act(() => reportUndo?.({ id: 10, label: "Suggestions ready", onUndo: vi.fn(), actionLabel: "View" }));
      fireEvent.click(screen.getByRole("button", { name: "View" }));
      expect(screen.queryByText("Suggestions ready")).toBeNull();
    });

    it("Escape closes the focused toast, moves focus to the next one, then back where it came from", () => {
      render(<><button type="button">outside</button><Toast /></>);
      screen.getByText("outside").focus();
      act(() => reportNotice?.("first"));
      act(() => reportNotice?.("second"));
      const x = (text: string) => card(text).querySelector<HTMLElement>(".u435-x")!;
      act(() => x("second").focus());
      const escaped = vi.fn();
      document.addEventListener("keydown", escaped);
      fireEvent.keyDown(x("second"), { key: "Escape" });
      expect(document.activeElement).toBe(x("first"));
      fireEvent.keyDown(x("first"), { key: "Escape" });
      document.removeEventListener("keydown", escaped);
      expect(escaped).not.toHaveBeenCalled(); // 뒤의 모달까지 닫지 않는다
      expect(document.activeElement).toBe(screen.getByText("outside"));
    });
  });
});
