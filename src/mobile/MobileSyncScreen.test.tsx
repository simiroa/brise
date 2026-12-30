import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const hasBridge = vi.fn(() => true);
const status = vi.fn();
const list = vi.fn();
const drafts = vi.fn(async () => [] as unknown[]);
const flush = vi.fn(async () => true);
const retry = vi.fn(async (_id: string) => true);
const remove = vi.fn(async (_id: string) => true);
vi.mock("./syncQueueRead", async (orig) => ({
  ...(await orig<typeof import("./syncQueueRead")>()),
  hasQueueBridge: () => hasBridge(),
  queueStatus: () => status(),
  queueDrafts: () => drafts(),
}));
vi.mock("./syncQueue", async (orig) => ({
  ...(await orig<typeof import("./syncQueue")>()),
  hasQueueBridge: () => hasBridge(),
  queueStatus: () => status(),
  queueList: () => list(),
  queueDrafts: () => drafts(),
  queueFlush: () => flush(),
  queueRetry: (id: string) => retry(id),
  queueRemove: (id: string) => remove(id),
}));
vi.mock("./useBackClosable", () => ({ useBackClosable: () => {} }));
vi.mock("../stores/workspaces", () => ({
  useWorkspacesStore: (sel: (s: unknown) => unknown) => sel({ workspaces: [{ id: "w", name: "일상 노트북" }], activeId: "w" }),
}));

import { MobileSyncScreen } from "./MobileSyncScreen";
import { MobileStatusBar } from "./MobileStatusBar";
import type { QueueStatus } from "./syncQueue";

const ST = (over: Partial<QueueStatus> = {}): QueueStatus => ({ pending: 0, stuck: 0, hasConn: true, reachable: true, running: false, lastOkAt: Date.now(), lastTryAt: 0, lastError: null, ...over });

beforeEach(() => {
  hasBridge.mockReset().mockReturnValue(true);
  status.mockReset(); list.mockReset(); drafts.mockReset(); drafts.mockResolvedValue([]); flush.mockClear(); retry.mockClear(); remove.mockClear();
});

describe("MobileStatusBar", () => {
  it("평소엔 점만 — 보낼 게 있으면 ↑n", () => {
    const { rerender } = render(<MobileStatusBar status={ST()} onOpenSync={() => {}} />);
    expect(screen.queryByText(/↑/)).toBeNull();
    rerender(<MobileStatusBar status={ST({ pending: 3 })} onOpenSync={() => {}} />);
    expect(screen.getByText("↑3")).toBeTruthy();
  });

  it("끊기면 글자로 또렷하게 — 'PC 연결 안 됨 · 대기 n'", () => {
    render(<MobileStatusBar status={ST({ reachable: false, pending: 2 })} onOpenSync={() => {}} />);
    expect(screen.getByRole("button").textContent).toContain("2 waiting");
  });

  it("셸이 없으면(status null) 숫자 없이 점만, 눌러서 연결 화면을 연다", () => {
    const open = vi.fn();
    render(<MobileStatusBar status={null} onOpenSync={open} />);
    fireEvent.click(screen.getByRole("button"));
    expect(open).toHaveBeenCalled();
  });
});

describe("MobileSyncScreen", () => {
  it("인증이 거절되면 ping에 응답해도 연결 완료로 표시하지 않는다", async () => {
    status.mockResolvedValue(ST({ lastError: "auth" }));
    list.mockResolvedValue([]);
    render(<MobileSyncScreen onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("mobile-conn-card").textContent).toMatch(/token/i));
  });

  it("연결됨 + 대기 없음 → '모두 올라갔어요', 지금 맞추기가 셸에 올리기를 요청한다", async () => {
    status.mockResolvedValue(ST());
    list.mockResolvedValue([]);
    render(<MobileSyncScreen onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("Everything is uploaded")).toBeTruthy());
    fireEvent.click(screen.getByText("Sync now"));
    expect(flush).toHaveBeenCalled();
  });

  it("끊김 → '연결되면 올려요'와 마지막 연결 시각, 일부 올린 항목은 n/m", async () => {
    status.mockResolvedValue(ST({ reachable: false, pending: 2 }));
    list.mockResolvedValue([
      { id: "a", title: "회의", createdAt: "x", noteDone: false, attTotal: 0, attDone: 0, blocked: null, lastError: null, tries: 0 },
      { id: "b", title: "사진", createdAt: "y", noteDone: true, attTotal: 3, attDone: 1, blocked: null, lastError: null, tries: 1 },
    ]);
    render(<MobileSyncScreen onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("Saved on device · sends when connected")).toBeTruthy());
    expect(screen.getByText("Note sent · attachments 1/3")).toBeTruthy();
    expect(screen.getByText("Can't reach your PC")).toBeTruthy();
  });

  it("막힌 항목만 [다시 시도]·[지우기]를 갖고, 눌러서 셸에 전한다", async () => {
    status.mockResolvedValue(ST({ stuck: 1 }));
    list.mockResolvedValue([{ id: "b", title: "큰 사진", createdAt: "y", noteDone: true, attTotal: 1, attDone: 0, blocked: "att", lastError: "too_large", tries: 1 }]);
    render(<MobileSyncScreen onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText(/Upload failed/)).toBeTruthy());
    expect(screen.getByText(/File is too large/)).toBeTruthy();
    fireEvent.click(screen.getByText("Retry"));
    expect(retry).toHaveBeenCalledWith("b");
    fireEvent.click(screen.getByText("Delete"));
    expect(remove).toHaveBeenCalledWith("b");
  });
  it("쓰는 중인 초안은 '쓰는 중' 줄로 보이고, 이어 쓰기가 그 초안을 연다", async () => {
    const draft = { v: 3, id: "d1", createdAt: "x", note: { title: "쓰던 글" }, atts: [] };
    status.mockResolvedValue(ST());
    list.mockResolvedValue([]);
    drafts.mockResolvedValue([draft]);
    const onEdit = vi.fn();
    render(<MobileSyncScreen onClose={() => {}} onEdit={onEdit} />);
    await waitFor(() => expect(screen.getByTestId("queue-draft")).toBeTruthy());
    expect(screen.getByText("쓰던 글")).toBeTruthy();
    expect(screen.getByText("Draft saved on device · queued when closed")).toBeTruthy();
    expect(screen.queryByText("Everything is uploaded")).toBeNull();
    fireEvent.click(screen.getByText("Continue"));
    expect(onEdit).toHaveBeenCalledWith(draft);
  });

  it("브라우저 모드(셸 없음) → 직접 연결 안내를 보이고 비활성 [지금 맞추기]·15분 안내를 숨긴다", async () => {
    hasBridge.mockReturnValue(false);
    status.mockResolvedValue(null);
    list.mockResolvedValue([]);
    render(<MobileSyncScreen onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("Connected directly in browser")).toBeTruthy());
    expect(screen.getByText("Queue and background sync require the phone app.")).toBeTruthy();
    expect(screen.queryByText("Sync now")).toBeNull();
    expect(screen.queryByText(/every 15 minutes/)).toBeNull();
  });
});
