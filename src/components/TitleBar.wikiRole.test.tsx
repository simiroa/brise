import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { NoteDetail } from "../lib/commands.gen";

// 장기 유지 L2 ⓒⓓ — 목차 노트 띠·잠금 해제 비활성, 멈춘 요약 [AI에게 다시 맡기기].
const callMock = vi.fn();

vi.mock("../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
  emitNotice: vi.fn(),
}));
vi.mock("./titlebar/AiActionsMenu", () => ({ AiActionsMenu: () => null }));
vi.mock("./PromptDialog", () => ({ PromptDialog: () => null }));
vi.mock("./map/RegionPickerDialog", () => ({ RegionPickerDialog: () => null }));

import { TitleBar } from "./TitleBar";
import { useNotesStore } from "../stores/notes";
import { useUiStore } from "../stores/ui";
import { useTaxonomyStore } from "../stores/taxonomy";
import { useSettingsStore } from "../stores/settings";
import { useAiStore } from "../stores/ai";

function note(locked: boolean): NoteDetail {
  return {
    note: {
      id: "n1", folder_id: "f1", title: "목차", year: null, is_favorite: false, content_locked: locked, exported_at: null,
      has_image: false, tag_names: [], region: null, status: null, icon: null, lat: null, lng: null,
      created_at: "2024-01-01T00:00:00Z", updated_at: "2024-01-01T00:00:00Z", month: null, day: null,
    },
    sections: [], sources: [], attachments: [],
  } as unknown as NoteDetail;
}

function role(r: { index: boolean; stalled: boolean }, resume: () => unknown = async () => ({ resumed: 1 })) {
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "brain_note_role") return r;
    if (cmd === "brain_summary_resume") return resume();
    return {};
  });
}

const toggleContentLock = vi.fn(async () => {});

beforeEach(() => {
  callMock.mockReset();
  toggleContentLock.mockClear();
  useUiStore.setState({ focusMode: false });
  useTaxonomyStore.setState({ statuses: [] });
  useSettingsStore.setState({ aiEnabled: false, uiLang: "en" } as never);
  useAiStore.setState({ aiReachable: null, aiGlowTargets: new Map(), ensureAiReachable: async () => {}, refreshTranslateGate: async () => true } as never);
  useNotesStore.setState({ activeNote: note(true), folders: [], savedState: "saved", loadTree: async () => {}, selectNote: async () => {}, toggleContentLock } as never);
});

const openMore = () => fireEvent.click(screen.getByRole("button", { name: "More" }));

describe("TitleBar — 세컨드 브레인 목차 노트", () => {
  it("목차 노트면 머리에 띠 한 줄, 잠금 아이콘·더보기 잠금 항목이 모두 비활성이라 눌러도 풀리지 않는다", async () => {
    role({ index: true, stalled: false });
    render(<TitleBar />);
    expect(await screen.findByTestId("wiki-index-band")).toBeTruthy();
    const icon = screen.getByTestId("titlebar-lock-icon") as HTMLButtonElement;
    expect(icon.disabled).toBe(true);
    fireEvent.click(icon);
    openMore();
    const item = screen.getByTestId("titlebar-menu-content-lock") as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    fireEvent.click(item);
    expect(toggleContentLock).not.toHaveBeenCalled();
    expect(callMock).toHaveBeenCalledWith("brain_note_role", { note_id: "n1" });
  });

  it("이미 풀려 있는 목차 노트는 더보기에서 다시 잠글 수 있다", async () => {
    role({ index: true, stalled: false });
    useNotesStore.setState({ activeNote: note(false) } as never);
    render(<TitleBar />);
    expect(await screen.findByTestId("wiki-index-band")).toBeTruthy();
    openMore();
    const item = screen.getByTestId("titlebar-menu-content-lock") as HTMLButtonElement;
    expect(item.disabled).toBe(false);
    fireEvent.click(item);
    expect(toggleContentLock).toHaveBeenCalledTimes(1);
  });

  it("음성 — 목차가 아닌 잠긴 노트는 띠가 없고 잠금 해제가 그대로 동작한다", async () => {
    role({ index: false, stalled: false });
    render(<TitleBar />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_note_role", { note_id: "n1" }));
    expect(screen.queryByTestId("wiki-index-band")).toBeNull();
    fireEvent.click(screen.getByTestId("titlebar-lock-icon"));
    expect(toggleContentLock).toHaveBeenCalledTimes(1);
  });
});

describe("TitleBar — 요약 갱신이 멈춘 주제", () => {
  it("멈춘 주제면 더보기에 [AI에게 다시 맡기기], 누르면 brain_summary_resume 후 항목이 사라진다", async () => {
    role({ index: false, stalled: true });
    render(<TitleBar />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_note_role", { note_id: "n1" }));
    openMore();
    fireEvent.click(await screen.findByTestId("titlebar-menu-summary-resume"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_summary_resume", { note_id: "n1" }));
    openMore();
    await waitFor(() => expect(screen.queryByTestId("titlebar-menu-summary-resume")).toBeNull());
  });

  it("다시 맡기기가 실패하면 항목이 남는다(낙관적 숨김 없음)", async () => {
    role({ index: false, stalled: true }, async () => {
      throw new Error("boom");
    });
    render(<TitleBar />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_note_role", { note_id: "n1" }));
    openMore();
    fireEvent.click(await screen.findByTestId("titlebar-menu-summary-resume"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_summary_resume", { note_id: "n1" }));
    openMore();
    expect(await screen.findByTestId("titlebar-menu-summary-resume")).toBeTruthy();
  });

  it("음성 — 멈추지 않은 노트엔 항목이 없다", async () => {
    role({ index: false, stalled: false });
    render(<TitleBar />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_note_role", { note_id: "n1" }));
    openMore();
    expect(screen.queryByTestId("titlebar-menu-summary-resume")).toBeNull();
  });
});
