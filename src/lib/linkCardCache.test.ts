import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLinkCardCached, requestLinkCard, resetLinkCardCacheForTest } from "./linkCardCache";

const callSilentMock = vi.fn();
const reportFallbackMock = vi.fn();

vi.mock("./invoke", () => ({
  callSilent: (...args: unknown[]) => callSilentMock(...args),
}));

vi.mock("./diag", async () => {
  const actual = await vi.importActual<typeof import("./diag")>("./diag");
  return {
    ...actual,
    reportFallback: (...args: unknown[]) => reportFallbackMock(...args),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://${p}`,
}));

const YT_TARGET = {
  provider: "youtube" as const,
  videoId: "dQw4w9WgXcQ",
  canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
};

describe("linkCardCache", () => {
  beforeEach(() => {
    resetLinkCardCacheForTest();
    callSilentMock.mockReset();
    reportFallbackMock.mockReset();
  });

  it("caches ok response with asset-converted thumbUrl and deduplicates inflight requests", async () => {
    let resolveIpc!: (v: unknown) => void;
    callSilentMock.mockReturnValue(new Promise((r) => (resolveIpc = r)));

    const cb1 = vi.fn();
    const cb2 = vi.fn();
    requestLinkCard(YT_TARGET, cb1);
    requestLinkCard(YT_TARGET, cb2);
    expect(callSilentMock).toHaveBeenCalledTimes(1);

    resolveIpc({
      status: "ok",
      title: "Sample Video",
      site_name: "YouTube",
      thumb_path: "C:/data/link_previews/abc.jpg",
      reason: null,
    });
    await vi.waitFor(() => expect(cb1).toHaveBeenCalledTimes(1));
    expect(cb2).toHaveBeenCalledTimes(1);
    expect(getLinkCardCached(YT_TARGET.canonicalUrl)).toEqual({
      status: "ok",
      provider: "youtube",
      canonicalUrl: YT_TARGET.canonicalUrl,
      title: "Sample Video",
      siteName: "YouTube",
      thumbUrl: "asset://C:/data/link_previews/abc.jpg",
    });
    expect(reportFallbackMock).not.toHaveBeenCalled();
  });

  it("records reportFallback on fresh failure without throwing, and skips duplicate diag on cached_fail", async () => {
    callSilentMock.mockResolvedValueOnce({
      status: "failed",
      title: null,
      site_name: null,
      thumb_path: null,
      reason: "http_status",
    });

    const cb = vi.fn();
    requestLinkCard(YT_TARGET, cb);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledTimes(1));

    expect(getLinkCardCached(YT_TARGET.canonicalUrl)?.status).toBe("failed");
    expect(reportFallbackMock).toHaveBeenCalledWith("link_card", "http_status", "youtube");

    // cached_fail does not re-report
    resetLinkCardCacheForTest();
    reportFallbackMock.mockReset();
    callSilentMock.mockResolvedValueOnce({
      status: "failed",
      title: null,
      site_name: null,
      thumb_path: null,
      reason: "cached_fail",
    });
    const cb2 = vi.fn();
    requestLinkCard(YT_TARGET, cb2);
    await vi.waitFor(() => expect(cb2).toHaveBeenCalledTimes(1));
    expect(reportFallbackMock).not.toHaveBeenCalled();
  });

  it("handles IPC rejection gracefully via reportFallback", async () => {
    callSilentMock.mockRejectedValueOnce(new Error("offline"));
    const cb = vi.fn();
    requestLinkCard(YT_TARGET, cb);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledTimes(1));
    expect(getLinkCardCached(YT_TARGET.canonicalUrl)?.status).toBe("failed");
    expect(reportFallbackMock).toHaveBeenCalledWith("link_card", "ipc_failed", "offline");
  });
});
