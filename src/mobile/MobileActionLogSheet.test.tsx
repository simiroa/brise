import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  reportDiag: vi.fn(),
  emitNotice: vi.fn(),
  hasQueueBridge: vi.fn(() => false),
}));

vi.mock("../lib/diag", () => ({
  reportDiag: mocks.reportDiag,
}));

vi.mock("../lib/invoke", () => ({
  emitNotice: mocks.emitNotice,
}));

vi.mock("./syncQueue", () => ({
  hasQueueBridge: () => mocks.hasQueueBridge(),
}));

vi.mock("./useBackClosable", () => ({
  useBackClosable: vi.fn(),
}));

import { t } from "../i18n/t";
import { clearMobileActionLogs, getMobileActionLogs, logMobileAction, setMobileLogScreen } from "./mobileActionLog";
import { MobileActionLogSheet } from "./MobileActionLogSheet";

describe("MobileActionLogSheet", () => {
  beforeEach(() => {
    localStorage.clear();
    clearMobileActionLogs();
    setMobileLogScreen("tab:habits");
    logMobileAction("tap", "click", undefined, "button#habit-strip-1");
    logMobileAction("error", "window_error", { msg: "TypeError: boom" });
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders log items, filters by kind, and adds a bug marker", () => {
    render(<MobileActionLogSheet appVersion="0.6.0" onClose={vi.fn()} />);

    expect(screen.getAllByTestId("mobile-log-item").length).toBeGreaterThanOrEqual(3);

    fireEvent.click(screen.getByTestId("mobile-log-filter-error"));
    expect(screen.getAllByTestId("mobile-log-item").length).toBe(1);

    fireEvent.click(screen.getByTestId("mobile-log-filter-all"));
    fireEvent.change(screen.getByTestId("mobile-log-memo-input"), { target: { value: "잔디 열 정렬 어긋남" } });
    fireEvent.click(screen.getByTestId("mobile-log-mark-save"));

    expect(getMobileActionLogs().some((e) => e.kind === "mark" && e.data?.memo === "잔디 열 정렬 어긋남")).toBe(true);
    expect(mocks.emitNotice).toHaveBeenCalledWith(t("mobile.log_marked"));
  });

  it("copies report via clipboard or shows fallback textarea, exports .md, sends digest to PC, and clears", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:mock-qa");
    URL.revokeObjectURL = vi.fn();

    try {
      render(<MobileActionLogSheet appVersion="0.6.0" onClose={vi.fn()} />);

      fireEvent.click(screen.getByTestId("mobile-log-copy"));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining("# Brise Mobile QA Log"));
      });
      expect(mocks.emitNotice).toHaveBeenCalledWith(t("mobile.log_copied"));

      writeText.mockRejectedValueOnce(new Error("denied"));
      fireEvent.click(screen.getByTestId("mobile-log-copy"));
      await waitFor(() => {
        expect((screen.getByTestId("mobile-log-fallback") as HTMLTextAreaElement).value).toContain("# Brise Mobile QA Log");
      });

      fireEvent.click(screen.getByTestId("mobile-log-export"));
      expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
      expect(mocks.emitNotice).toHaveBeenCalledWith(t("mobile.log_exported"));

      fireEvent.click(screen.getByTestId("mobile-log-send-pc"));
      expect(mocks.reportDiag).toHaveBeenCalled();

      fireEvent.click(screen.getByTestId("mobile-log-clear"));
      expect(getMobileActionLogs().length).toBe(0);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
