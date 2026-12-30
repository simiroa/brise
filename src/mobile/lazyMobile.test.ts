import { describe, expect, it, vi, beforeEach } from "vitest";
import { isChunkLoadError, tryRecoverChunkError } from "./lazyMobile";

describe("lazyMobile — PC 재빌드 직후 청크 404 복구", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("동적 import 실패 메시지를 정확히 감지하고 비청크 에러는 거른다", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/a.js"))).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Network timeout"))).toBe(false);
  });

  it("온라인에서 청크 404 시 1회 새로고침하고 15초 이내 재시도는 무한 루프를 막는다", () => {
    const reload = vi.fn();
    const err = new Error("Failed to fetch dynamically imported module: /assets/MobileSyncScreen-abc.js");

    expect(tryRecoverChunkError(err, "MobileSyncScreen", reload, 100_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // 15초 내에는 다시 새로고침하지 않는다
    expect(tryRecoverChunkError(err, "MobileSyncScreen", reload, 105_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // 15초 경과 후에는 다시 1회 허용한다
    expect(tryRecoverChunkError(err, "MobileSyncScreen", reload, 116_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("오프라인 상태(navigator.onLine=false)에서는 새로고침하지 않는다", () => {
    const reload = vi.fn();
    const prevOnLine = navigator.onLine;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    try {
      const err = new Error("Failed to fetch dynamically imported module: /assets/MobileSyncScreen-abc.js");
      expect(tryRecoverChunkError(err, "MobileSyncScreen", reload, 200_000)).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, "onLine", { value: prevOnLine, configurable: true });
    }
  });
});
