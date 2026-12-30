import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("./MobileNotesTree", () => ({ MobileNotesTree: ({ onLoadFailed }: { onLoadFailed?: () => void }) => <div data-testid="tree"><button onClick={onLoadFailed}>fail</button></div> }));
const viewed = vi.fn();
vi.mock("./recentViewed", () => ({ listViewed: () => viewed() }));
const qs = vi.hoisted(() => ({ drafts: vi.fn(async () => [] as unknown[]), list: vi.fn(async () => [] as unknown[]), status: vi.fn(async () => null as unknown), reopen: vi.fn() }));
vi.mock("./syncQueueRead", () => ({ QUEUE_EVENT: "brise-queue-changed", queueDrafts: () => qs.drafts(), queueStatus: () => qs.status(), hasQueueBridge: () => true }));
vi.mock("./syncQueue", async (orig) => ({ ...(await orig<typeof import("./syncQueue")>()), queueDrafts: () => qs.drafts(), queueList: () => qs.list(), queueStatus: () => qs.status(), queueReopen: (id: string) => qs.reopen(id) }));

import { MobileNotesTab } from "./MobileNotesTab";
import { useSettingsStore } from "../stores/settings";
import type { QueueStatus } from "./syncQueue";

const ST = (over: Partial<QueueStatus> = {}): QueueStatus => ({ pending: 0, stuck: 0, hasConn: true, reachable: true, running: false, lastOkAt: Date.now() - 3 * 60_000, lastTryAt: 0, lastError: null, ...over });
const props = () => ({ onOpenNote: vi.fn(), onOpenCached: vi.fn(), onOpenDraft: vi.fn() });
beforeEach(() => { viewed.mockReset(); viewed.mockResolvedValue([]); qs.drafts.mockResolvedValue([]); qs.list.mockResolvedValue([]); });

describe("MobileNotesTab", () => {
  it("AI 로 만들기 버튼은 AI 가 켜져 있을 때만 — 꺼져 있으면 숨긴다(M1-3)", () => {
    useSettingsStore.setState({ aiEnabled: false });
    const { unmount } = render(<MobileNotesTab status={ST()} {...props()} />);
    expect(screen.queryByTestId("notes-ai-create")).toBeNull();
    unmount();
    useSettingsStore.setState({ aiEnabled: true });
    render(<MobileNotesTab status={ST()} {...props()} />);
    expect(screen.getByTestId("notes-ai-create")).toBeTruthy();
  });

  it("연결됨 → 폴더 트리", () => {
    render(<MobileNotesTab status={ST()} {...props()} />);
    expect(screen.getByTestId("tree")).toBeTruthy();
    expect(screen.queryByTestId("notes-offline")).toBeNull();
  });

  it("PC 가 안 닿으면 최근에 본 노트만 — 이유와 마지막으로 받은 시각을 말하고, 누르면 사본으로 연다", async () => {
    viewed.mockResolvedValue([{ id: "n1", title: "본 노트", at: 1 }]);
    const p = props();
    render(<MobileNotesTab status={ST({ reachable: false })} {...p} />);
    expect(screen.queryByTestId("tree")).toBeNull();
    await waitFor(() => expect(screen.getByText("본 노트")).toBeTruthy());
    expect(screen.getByRole("status").textContent).toContain("Last received: Synced 3 min ago");
    fireEvent.click(screen.getByTestId("cached-note"));
    expect(p.onOpenCached).toHaveBeenCalledWith("n1");
  });

  it("캐시에서 사라진 노트는 온라인 전용으로 표시하고 열지 않는다", async () => {
    viewed.mockResolvedValue([{ id: "n1", title: "본 노트", at: 1, offline: false }]);
    const p = props();
    render(<MobileNotesTab status={ST({ reachable: false })} {...p} />);
    await screen.findByText("Online only");
    fireEvent.click(screen.getByTestId("cached-note"));
    expect(p.onOpenCached).not.toHaveBeenCalled();
  });

  it("사본이 하나도 없으면 빈칸이 아니라 이유를 말한다", async () => {
    render(<MobileNotesTab status={ST({ reachable: false })} {...props()} />);
    await waitFor(() => expect(screen.getByText(/No notes saved yet/)).toBeTruthy());
  });

  it("트리가 폴더를 못 받으면(연결 실패) 같은 읽기용 사본 목록으로 바뀐다", async () => {
    render(<MobileNotesTab status={ST()} {...props()} />);
    fireEvent.click(screen.getByText("fail"));
    await waitFor(() => expect(screen.getByTestId("notes-offline")).toBeTruthy());
  });

  it("쓰는 중 초안은 '쓰는 중' 줄로, 누르면 이어 쓴다 — 목록 맨 위", async () => {
    const draft = { v: 3, id: "d1", createdAt: "x", note: { title: "쓰던 글" }, atts: [] };
    qs.drafts.mockResolvedValue([draft]);
    const p = props();
    render(<MobileNotesTab status={ST()} {...p} />);
    await waitFor(() => expect(screen.getByText("쓰던 글")).toBeTruthy());
    expect(screen.getByText("Draft saved on device · queued when closed")).toBeTruthy();
    fireEvent.click(screen.getByText("쓰던 글"));
    expect(p.onOpenDraft).toHaveBeenCalledWith(draft);
  });

  it("연결 실패 뒤 상태가 다시 reachable=true 가 되면 트리로 복귀한다", async () => {
    const p = props();
    const { rerender } = render(<MobileNotesTab status={ST({ reachable: null })} {...p} />);
    fireEvent.click(screen.getByText("fail"));
    await waitFor(() => expect(screen.getByTestId("notes-offline")).toBeTruthy());
    rerender(<MobileNotesTab status={ST({ reachable: true })} {...p} />);
    await waitFor(() => expect(screen.getByTestId("tree")).toBeTruthy());
  });

  it("오프라인·AI 미연결이면 AI 로 만들기 시트 대신 경량 안내와 설정 바로가기를 연다", () => {
    useSettingsStore.setState({ aiEnabled: true });
    const onOpenSettings = vi.fn();
    render(<MobileNotesTab status={ST({ reachable: false })} {...props()} onOpenSettings={onOpenSettings} />);
    fireEvent.click(screen.getByTestId("notes-ai-create"));
    expect(screen.getByTestId("ai-create-gate-hint")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ai-gate-open-settings"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
