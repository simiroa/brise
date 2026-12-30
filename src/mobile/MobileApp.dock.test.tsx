import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
  ai: true,
  fail: false,
  drafts: [] as unknown[],
  viewed: [{ id: "n1", title: "장보기", at: 5 }] as { id: string; title: string; at: number }[],
}));

vi.mock("../stores/settings", () => {
  const state = { uiLang: "ko", loaded: true, get aiEnabled() { return m.ai; } };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});
vi.mock("../stores/notes", () => {
  const state = { activeNote: null as unknown, selectNoteWithResult: vi.fn(async (id: string) => { if (m.fail) return "failed"; state.activeNote = { note: { id, title: "장보기" }, sections: [] }; return "opened"; }) };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useNotesStore: fn };
});
vi.mock("../lib/invoke", async (orig) => ({ ...(await orig<typeof import("../lib/invoke")>()), emitNotice: vi.fn(), flushAll: vi.fn(async () => {}) }));
vi.mock("./useMobileBoot", () => ({ useMobileBoot: () => {} }));
vi.mock("./useKeyboardOpen", () => ({ useKeyboardOpen: () => false }));
vi.mock("./useShareIn", () => ({ useShareIn: () => {} }));
vi.mock("./useBackClosable", () => ({ useBackClosable: () => {} }));
vi.mock("./useQueueStatus", () => ({ useQueueStatus: () => ({ status: { pending: 0, stuck: 0, hasConn: true, reachable: true, running: false, lastOkAt: Date.now(), lastTryAt: 0, lastError: null } }) }));
vi.mock("./syncQueueRead", () => ({ QUEUE_EVENT: "brise-queue-changed", queueDrafts: async () => m.drafts, queueStatus: async () => null }));
vi.mock("./syncQueue", () => ({ QUEUE_EVENT: "brise-queue-changed", queueDrafts: async () => m.drafts }));
vi.mock("./recentViewed", () => ({ listViewed: async () => m.viewed, rememberViewed: async () => {}, readCachedNote: async () => null }));
vi.mock("./lazyMobile", () => {
  const stub = (id: string) => Object.assign(() => <div data-testid={id}>{id}</div>, { preload: async () => {} });
  return {
    MobileAiResultSheet: stub("s"), MobileBriefTab: stub("stub-brief"), MobileHabitsTab: stub("stub-habits"), MobileNotesTab: stub("stub-notes"),
    MobileSettings: stub("stub-settings"), MobileSyncScreen: stub("stub-sync"), MobileNote: stub("stub-note"),
    MobileChatTab: stub("stub-chat"), MobileQaOverlay: stub("stub-qa"),
  };
});

import { MobileApp } from "./MobileApp";

beforeEach(() => { m.ai = true; m.drafts = []; m.viewed = [{ id: "n1", title: "장보기", at: 5 }]; });

describe("MobileApp — 하단 도킹 칩", () => {
  it("탭을 바꿔도 같은 자리에 남고, 탭 줄 바로 위(탭 줄보다 앞 형제)에 놓인다", async () => {
    const { container } = render(<MobileApp />);
    const dock = await screen.findByTestId("resume-dock");
    expect(dock.nextElementSibling?.getAttribute("aria-label") ?? dock.nextElementSibling?.tagName).toBeTruthy();
    expect(dock.nextElementSibling).toBe(screen.getByRole("navigation"));
    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[2]);
    expect(screen.getByTestId("resume-dock").nextElementSibling).toBe(screen.getByRole("navigation"));
    expect(container.querySelectorAll("[data-testid=resume-dock]")).toHaveLength(1);
  });

  it("탭 4개(챗 접힘)·5개 모두에서 뜬다", async () => {
    m.ai = false;
    const { unmount } = render(<MobileApp />);
    await screen.findByTestId("resume-dock");
    expect(screen.getByRole("navigation").querySelectorAll("button")).toHaveLength(4);
    unmount();
    m.ai = true;
    render(<MobileApp />);
    await screen.findByTestId("resume-dock");
    expect(screen.getByRole("navigation").querySelectorAll("button")).toHaveLength(5);
  });

  it("열기 실패 시 이전 노트로 이동하지 않는다", async () => {
    const { emitNotice } = await import("../lib/invoke");
    vi.mocked(emitNotice).mockClear();
    m.fail = true;
    try {
      render(<MobileApp />);
      fireEvent.click(await screen.findByText("장보기"));
      await waitFor(() => expect(emitNotice).toHaveBeenCalled());
      expect(screen.queryByTestId("stub-note")).toBeNull();
    } finally { m.fail = false; }
  });

  it("누르면 노트 화면으로 가고(칩·탭 줄 없음), x 로 닫으면 사라진다", async () => {
    render(<MobileApp />);
    fireEvent.click(await screen.findByText("장보기"));
    await waitFor(() => expect(screen.getByTestId("stub-note")).toBeTruthy());
    expect(screen.queryByTestId("resume-dock")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("닫으면 다음 노트를 열 때까지 다시 뜨지 않는다", async () => {
    const { unmount } = render(<MobileApp />);
    fireEvent.click(await screen.findByLabelText("최근 노트 칩 닫기"));
    expect(screen.queryByTestId("resume-dock")).toBeNull();
    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[1]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("resume-dock")).toBeNull();
    unmount();
  });

  it("brise-queue-changed 이벤트가 오면 하단 이어쓰기 칩을 새로 고친다", async () => {
    render(<MobileApp />);
    await screen.findByText("장보기");
    m.drafts = [{ id: "d1", createdAt: "2026-12-06T00:00:00Z", note: { title: "새 대기 초안", bodyMd: "" }, atts: [] }];
    window.dispatchEvent(new Event("brise-queue-changed"));
    expect(await screen.findByText("새 대기 초안")).toBeTruthy();
  });
});
