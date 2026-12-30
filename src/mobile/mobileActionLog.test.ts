import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

const diagMock = vi.hoisted(() => ({
  reportDiag: vi.fn(),
}));

vi.mock("../lib/diag", () => ({
  reportDiag: diagMock.reportDiag,
}));

import {
  addMobileBugMark,
  clearMobileActionLogs,
  describeTarget,
  formatMobileActionReport,
  getMobileActionLogs,
  getMobileQaMode,
  installMobileActionLog,
  logMobileAction,
  scrubLogText,
  sendMobileLogDigestToPc,
  setMobileLogScreen,
  setMobileQaMode,
  summarizeScreenFlow,
  type MobileLogEntry,
} from "./mobileActionLog";

describe("mobileActionLog", () => {
  beforeEach(() => {
    localStorage.clear();
    setMobileQaMode(false);
    clearMobileActionLogs();
    setMobileLogScreen("tab:brief");
    clearMobileActionLogs();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("summarizes the screen flow: path of visits and per-screen visits/time/actions/errors/marks", () => {
    const e = (ts: number, screen: string, kind: MobileLogEntry["kind"], action = "x"): MobileLogEntry => ({ id: ts, ts, screen, kind, action });
    const lines = summarizeScreenFlow(
      [
        e(0, "tab:brief", "tap"),
        e(1000, "note", "nav", "screen"),
        e(1500, "note", "tap"),
        e(2000, "note", "error", "invoke"),
        e(3000, "tab:brief", "nav", "screen"),
        e(3500, "tab:brief", "mark", "bug"),
      ],
      5000,
    );
    expect(lines[0]).toBe("- path: tab:brief → note → tab:brief");
    expect(lines).toContain("| tab:brief | 2 | 3.0s | 2 | 0 | 1 |");
    expect(lines).toContain("| note | 1 | 2.0s | 2 | 1 | 0 |");
    expect(summarizeScreenFlow([])).toEqual(["- (none)"]);
  });

  it("scrubs tokens and app URLs and masks note titles/editor/inputs in describeTarget", () => {
    expect(scrubLogText("GET https://100.1.2.3:18765/app?token=secret123 failed")).toBe("GET [app-url] failed");
    expect(scrubLogText("Bearer abc.def.ghi")).toBe("Bearer [redacted]");

    const btn = document.createElement("button");
    btn.className = "mobile-tree-row mobile-tree-row--note";
    btn.setAttribute("aria-label", "Secret Note Title");
    const desc = describeTarget(btn);
    expect(desc?.target).toContain("[note-row]");
    expect(desc?.target).not.toContain("Secret Note Title");

    const input = document.createElement("input");
    input.value = "private text";
    const inDesc = describeTarget(input);
    expect(inDesc?.target).toContain("[input]");
    expect(inDesc?.target).not.toContain("private text");

    const qaWrap = document.createElement("div");
    qaWrap.setAttribute("data-qa-ui", "true");
    const qaBtn = document.createElement("button");
    qaWrap.appendChild(qaBtn);
    expect(describeTarget(qaBtn)).toBeNull();
  });

  it("enforces ring buffer cap of 300 entries and persists markers immediately", () => {
    for (let i = 0; i < 310; i++) {
      logMobileAction("tap", "click", { n: i });
    }
    const logs = getMobileActionLogs();
    expect(logs.length).toBe(300);
    expect(logs[0].data?.n).toBe(10);

    addMobileBugMark("습관 펼침 겹침", "layout");
    const saved = JSON.parse(localStorage.getItem("brise_mobile_action_log_v1") || "[]") as Array<{ kind: string }>;
    expect(saved.length).toBe(300);
    expect(saved[saved.length - 1].kind).toBe("mark");
    expect(diagMock.reportDiag).toHaveBeenCalledWith("info", "mobile-qa", "layout", expect.stringContaining("습관 펼침 겹침"));
  });

  it("captures clicks, network status, and /api/v1/invoke cmd without args, then formats AI report", async () => {
    const origFetch = window.fetch;
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 500 }));
    window.fetch = fetchSpy as unknown as typeof window.fetch;

    const uninstall = installMobileActionLog();
    try {
      const btn = document.createElement("button");
      btn.setAttribute("data-testid", "sample-btn");
      btn.setAttribute("aria-label", "설정 열기");
      document.body.appendChild(btn);
      btn.click();
      btn.remove();

      await window.fetch("/api/v1/invoke", {
        method: "POST",
        body: JSON.stringify({ cmd: "note_save", args: { body: "TOP SECRET NOTE BODY" } }),
      });

      // Skips diag_record loop
      await window.fetch("/api/v1/invoke", {
        method: "POST",
        body: JSON.stringify({ cmd: "diag_record", args: { message: "hi" } }),
      });

      // QA mode logs even successful invokes
      setMobileQaMode(true);
      expect(getMobileQaMode()).toBe(true);
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      await window.fetch("/api/v1/invoke", {
        method: "POST",
        body: JSON.stringify({ cmd: "ping_check", args: { secret: "xyz" } }),
      });

      addMobileBugMark("레이아웃 밀림", "layout");
      const report = formatMobileActionReport({ appVersion: "0.6.0", hasShell: false });
      expect(report).toContain("# Brise Mobile QA Log");
      expect(report).toContain("## Screen Flow");
      expect(report).toContain("## Bug Markers");
      expect(report).toContain("레이아웃 밀림");
      expect(report).toContain("## Errors & Failed Calls");
      expect(report).toContain('"cmd":"note_save"');
      expect(report).not.toContain("TOP SECRET NOTE BODY");
      expect(report).not.toContain("diag_record");
      expect(report).toContain('"cmd":"ping_check"');
      expect(report).not.toContain("xyz");

      const sent = sendMobileLogDigestToPc();
      expect(sent).toBeGreaterThanOrEqual(2);
    } finally {
      uninstall();
      window.fetch = origFetch;
    }
  });

  it("logs attachment upload errors/successes and file input selections without filenames", async () => {
    const origFetch = window.fetch;
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "a1" }), { status: 201 }))
      .mockResolvedValueOnce(new Response("err", { status: 413 }));
    window.fetch = fetchSpy as unknown as typeof window.fetch;

    const uninstall = installMobileActionLog();
    try {
      const inp = document.createElement("input");
      inp.type = "file";
      inp.accept = "image/*";
      inp.setAttribute("data-testid", "test-file-in");
      document.body.appendChild(inp);
      Object.defineProperty(inp, "files", {
        value: [{ name: "my-private-photo.jpg", size: 2048 }],
        configurable: true,
      });
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      inp.remove();

      await window.fetch("/api/v1/notes/n1/attachments?filename=my-private-photo.jpg", { method: "POST" });
      await window.fetch("/api/v1/notes/n1/attachments?filename=secret.pdf", { method: "POST" });

      const logs = getMobileActionLogs();
      expect(logs.some((e) => e.action === "file_pick" && e.data?.count === 1)).toBe(true);
      expect(logs.some((e) => e.action === "attach_upload" && e.data?.status === 201)).toBe(true);
      expect(logs.some((e) => e.action === "attach_err" && e.data?.status === 413)).toBe(true);
      const serialized = JSON.stringify(logs);
      expect(serialized).not.toContain("my-private-photo.jpg");
      expect(serialized).not.toContain("secret.pdf");
    } finally {
      uninstall();
      window.fetch = origFetch;
    }
  });
});
