import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({ queueStatus: vi.fn(), report: vi.fn() }));
vi.mock("./syncQueueRead", () => ({ QUEUE_EVENT: "brise-queue-changed", queueStatus: h.queueStatus, queueDrafts: async () => [] }));
vi.mock("../lib/diag", () => ({ reportFallback: h.report }));

import { useQueueStatus } from "./useQueueStatus";

describe("useQueueStatus.refresh", () => {
  it("늦게 온 옛 응답은 새 값을 덮지 않고, 실패는 새지 않고 기록한다", async () => {
    let first!: (v: unknown) => void;
    h.queueStatus.mockReturnValueOnce(new Promise((r) => { first = r; })).mockResolvedValueOnce({ pending: 0 });
    const { result } = renderHook(() => useQueueStatus());
    await act(async () => {
      await result.current.refresh();
    });
    await act(async () => {
      first({ pending: 3 });
    });
    expect(result.current.status).toEqual({ pending: 0 });

    h.queueStatus.mockRejectedValueOnce(new Error("bridge gone"));
    await act(async () => {
      await result.current.refresh();
    });
    expect(h.report).toHaveBeenCalledWith("mobile-queue", "status_refresh_failed", "bridge gone");
  });
});
