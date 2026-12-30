import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { NoteDetail, NoteKnowledge } from "../lib/commands.gen";

// 지식 봉투 K1 — 더보기 [확인]·노트 맥락, 대체된 노트 머리의 새 판 링크 줄(칩 없음, R7).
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
      id: "n1", folder_id: "f1", title: "노트", year: null, is_favorite: false, content_locked: locked, exported_at: null,
      has_image: false, tag_names: [], region: null, status: null, icon: null, lat: null, lng: null,
      created_at: "2024-01-01T00:00:00Z", updated_at: "2024-01-01T00:00:00Z", month: null, day: null,
    },
    sections: [], sources: [], attachments: [],
  } as unknown as NoteDetail;
}

const K = (over: Partial<NoteKnowledge>): NoteKnowledge => ({
  note_id: "n1", kind: "note", description: null, lifecycle: "current", superseded_by: null, superseded_by_title: null, stale_after: null,
  generated_by: "brise/unknown", generated_at: null, trust: "unverified", verified_at: null, changed_since_verify: false, ...over,
});

function knowledge(k: NoteKnowledge) {
  callMock.mockImplementation(async (cmd: string, args: { verified?: boolean }) => {
    if (cmd === "brain_note_role") return { index: false, stalled: false };
    if (cmd === "note_knowledge_get") return k;
    if (cmd === "note_verify") return { ...k, trust: args.verified ? "reviewed" : "unverified" };
    return {};
  });
}

const selectNote = vi.fn(async () => {});

beforeEach(() => {
  callMock.mockReset();
  selectNote.mockClear();
  useUiStore.setState({ focusMode: false });
  useTaxonomyStore.setState({ statuses: [] });
  useSettingsStore.setState({ aiEnabled: false, uiLang: "en" } as never);
  useAiStore.setState({ aiReachable: null, aiGlowTargets: new Map(), ensureAiReachable: async () => {}, refreshTranslateGate: async () => true } as never);
  useNotesStore.setState({ activeNote: note(false), folders: [], savedState: "saved", loadTree: async () => {}, selectNote } as never);
});

const openMore = () => fireEvent.click(screen.getByRole("button", { name: "More" }));

describe("TitleBar — 지식 봉투", () => {
  it("AI 가 만든 미확인 노트는 더보기 [확인] → note_verify(true), 그다음 메뉴는 [확인 취소]", async () => {
    knowledge(K({}));
    render(<TitleBar />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("note_knowledge_get", { note_id: "n1" }));
    openMore();
    fireEvent.click(await screen.findByTestId("titlebar-menu-verify"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("note_verify", { note_id: "n1", verified: true }));
    openMore();
    await waitFor(() => expect(screen.getByTestId("titlebar-menu-verify").textContent).toContain("Undo verify"));
  });

  it("음성 — 사람이 쓴 노트엔 [확인]이 없다(등급 대상 아님), 노트 맥락은 있다", async () => {
    knowledge(K({ generated_by: "human:local", trust: "authored" }));
    render(<TitleBar />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("note_knowledge_get", { note_id: "n1" }));
    openMore();
    expect(await screen.findByTestId("titlebar-menu-note-context")).toBeTruthy();
    expect(screen.queryByTestId("titlebar-menu-verify")).toBeNull();
  });

  it("대체된 노트는 머리에 새 판 링크 줄 — 누르면 그 노트로", async () => {
    knowledge(K({ lifecycle: "past", superseded_by: "n2", superseded_by_title: "새 판" }));
    render(<TitleBar />);
    const link = await screen.findByTestId("superseded-link");
    expect(link.textContent).toContain("새 판");
    fireEvent.click(link);
    expect(selectNote).toHaveBeenCalledWith("n2");
  });

  it("음성 — 대체되지 않은 노트엔 링크 줄이 없다", async () => {
    knowledge(K({}));
    render(<TitleBar />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("note_knowledge_get", { note_id: "n1" }));
    expect(screen.queryByTestId("superseded-link")).toBeNull();
  });
});
