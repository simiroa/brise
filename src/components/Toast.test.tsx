import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let reportError: ((error: { code: string; message: string }) => void) | undefined;
let reportNotice: ((message: string) => void) | undefined;
let reportUndo:
  | ((toast: {
      id: number;
      label: string;
      onUndo: () => void;
      actionLabel?: string;
      extraAction?: { label: string; onAction: () => void };
    }) => void)
  | undefined;

vi.mock("../lib/invoke", () => ({
  onAppError: (listener: typeof reportError) => { reportError = listener; },
  onAppNotice: (listener: typeof reportNotice) => { reportNotice = listener; },
}));

vi.mock("../lib/undo", () => ({
  onUndoToast: (listener: typeof reportUndo) => { reportUndo = listener; },
  onUndoToastDismiss: vi.fn(),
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
});
