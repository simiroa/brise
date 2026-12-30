import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  drafts: [] as unknown[],
  newNote: vi.fn(async () => {}),
  discardDraft: vi.fn(),
  noteProps: [] as Array<{ capture?: boolean; queueDraft?: unknown; autoOpen?: string }>,
  online: true,
}));

vi.mock("../stores/settings", () => {
  const state = { uiLang: "ko", loaded: true, aiEnabled: true };
  const fn = <T,>(sel: (s: typeof state) => T): T => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});

vi.mock("../stores/notes", () => {
  const state = {
    activeNote: null as unknown,
    activeDraft: false,
    selectNoteWithResult: vi.fn(async () => {}),
    newNote: mocks.newNote,
    discardDraft: mocks.discardDraft,
  };
  const fn = <T,>(sel: (s: typeof state) => T): T => sel(state);
  fn.getState = () => state;
  return { useNotesStore: fn };
});

vi.mock("../lib/invoke", async (orig) => ({
  ...(await orig<typeof import("../lib/invoke")>()),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
}));
vi.mock("./useMobileBoot", () => ({ useMobileBoot: () => {} }));
vi.mock("./useKeyboardOpen", () => ({ useKeyboardOpen: () => false }));
vi.mock("./useShareIn", () => ({ useShareIn: () => {} }));
vi.mock("./useQuickAction", () => ({ useQuickAction: () => {} }));
vi.mock("./useBackClosable", () => ({ useBackClosable: () => {} }));
vi.mock("./useChatTabVisible", () => ({ useChatTabVisible: () => false }));
vi.mock("./useQueueStatus", () => ({
  useQueueStatus: () => ({
    status: {
      pending: 0,
      stuck: 0,
      hasConn: true,
      reachable: mocks.online,
      running: false,
      lastOkAt: Date.now(),
      lastTryAt: 0,
      lastError: null,
    },
  }),
}));
vi.mock("./syncQueueRead", () => ({
  QUEUE_EVENT: "brise-queue-changed",
  queueDrafts: async () => mocks.drafts,
  hasQueueBridge: () => false,
  queueStatus: async () => null,
}));
vi.mock("./syncQueue", () => ({
  QUEUE_EVENT: "brise-queue-changed",
  queueDrafts: async () => mocks.drafts,
  hasQueueBridge: () => false,
}));
vi.mock("./recentViewed", () => ({ listViewed: async () => [], rememberViewed: async () => {}, readCachedNote: async () => null }));
vi.mock("./lazyMobile", () => {
  const stub = (id: string) => Object.assign(() => <div data-testid={id}>{id}</div>, { preload: async () => {} });
  return {
    MobileAiResultSheet: stub("stub-ai"),
    MobileBriefTab: stub("stub-brief"),
    MobileHabitsTab: stub("stub-habits"),
    MobileNotesTab: stub("stub-notes"),
    MobileSettings: stub("stub-settings"),
    MobileSyncScreen: stub("stub-sync"),
    MobileChatTab: stub("stub-chat"),
    MobileQaOverlay: stub("stub-qa"),
    MobileNote: Object.assign(
      ({ capture, queueDraft, autoOpen }: { capture?: boolean; queueDraft?: unknown; autoOpen?: string }) => {
        mocks.noteProps.push({ capture: !!capture, queueDraft, autoOpen });
        return (
          <div
            data-testid="stub-note"
            data-capture={String(!!capture)}
            data-resume={queueDraft ? "1" : "0"}
            data-auto-open={autoOpen ?? ""}
          />
        );
      },
      { preload: async () => {} },
    ),
  };
});

import { t } from "../i18n/t";
import { MobileApp } from "./MobileApp";

describe("MobileApp — 새 노트 통일(MobileNote 한 화면)", () => {
  beforeEach(() => {
    mocks.drafts = [];
    mocks.noteProps = [];
    mocks.online = true;
    mocks.newNote.mockClear();
    mocks.discardDraft.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("대기 초안이 없으면 온라인·오프라인 모두 + 버튼이 MobileNote(capture=true)를 연다", async () => {
    mocks.online = false;
    render(<MobileApp />);

    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[2]);
    const fab = screen.getByRole("button", { name: t("mobile.write_button") });
    fireEvent.click(fab);

    await waitFor(() => {
      expect(mocks.newNote).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("stub-note").getAttribute("data-capture")).toBe("true");
    });
    expect(screen.queryByTestId("stub-write")).toBeNull();
  });

  it("셸 대기 초안이 남아 있어도 이어 쓰기를 위해 MobileNote(queueDraft)를 연다", async () => {
    mocks.drafts = [{ id: "q1" }];
    render(<MobileApp />);

    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[2]);
    fireEvent.click(screen.getByRole("button", { name: t("mobile.write_button") }));

    await waitFor(() => {
      const note = screen.getByTestId("stub-note");
      expect(note.getAttribute("data-capture")).toBe("true");
      expect(note.getAttribute("data-resume")).toBe("1");
    });
    expect(mocks.newNote).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("stub-write")).toBeNull();
  });

  it("+ 버튼을 길게 누르면 음성 녹음 새 노트(autoOpen='voice')로 바로 열고 뒤따른 클릭은 무시한다", async () => {
    mocks.drafts = [{ id: "q1" }];
    vi.useFakeTimers();
    render(<MobileApp />);

    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[2]);
    const fab = screen.getByRole("button", { name: t("mobile.write_button") });

    fireEvent.pointerDown(fab, { clientX: 100, clientY: 100, button: 0, pointerType: "touch" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    fireEvent.pointerUp(fab, { clientX: 100, clientY: 100, pointerType: "touch" });
    fireEvent.click(fab);

    expect(mocks.newNote).toHaveBeenCalledTimes(1);
    const note = screen.getByTestId("stub-note");
    expect(note.getAttribute("data-capture")).toBe("true");
    expect(note.getAttribute("data-resume")).toBe("0");
    expect(note.getAttribute("data-auto-open")).toBe("voice");
  });

  it("+ 버튼을 누른 채 10px 이상 움직이면 롱프레스가 취소된다", async () => {
    vi.useFakeTimers();
    render(<MobileApp />);

    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[2]);
    const fab = screen.getByRole("button", { name: t("mobile.write_button") });

    fireEvent.pointerDown(fab, { clientX: 100, clientY: 100, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(fab, { clientX: 120, clientY: 100, pointerType: "touch" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(mocks.newNote).not.toHaveBeenCalled();
    expect(screen.queryByTestId("stub-note")).toBeNull();
  });

  it("+ 버튼을 짧게 탭하면(400ms 미만) 일반 새 노트를 연다", async () => {
    vi.useFakeTimers();
    render(<MobileApp />);

    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[2]);
    const fab = screen.getByRole("button", { name: t("mobile.write_button") });

    fireEvent.pointerDown(fab, { clientX: 100, clientY: 100, button: 0, pointerType: "touch" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    fireEvent.pointerUp(fab, { clientX: 100, clientY: 100, pointerType: "touch" });
    fireEvent.click(fab);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.newNote).toHaveBeenCalledTimes(1);
    const note = screen.getByTestId("stub-note");
    expect(note.getAttribute("data-capture")).toBe("true");
    expect(note.getAttribute("data-auto-open")).toBe("");
  });

  it("쓰기 버튼 연타 — 첫 열기가 도는 동안 newNote 를 다시 부르지 않는다", async () => {
    let release!: () => void;
    mocks.newNote.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    render(<MobileApp />);

    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[2]);
    const fab = screen.getByRole("button", { name: t("mobile.write_button") });
    fireEvent.click(fab);
    fireEvent.click(fab);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(fab);
    expect(mocks.newNote).toHaveBeenCalledTimes(1);

    await act(async () => {
      release();
    });
    expect(screen.getByTestId("stub-note")).toBeTruthy();
  });
});
