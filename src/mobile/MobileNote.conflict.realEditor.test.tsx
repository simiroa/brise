import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { useNotesStore } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";
import { useAiStore } from "../stores/ai";
import { usePresetsStore } from "../stores/presets";
import { useWorkspacesStore } from "../stores/workspaces";
import { __resetSectionTokens, seedSectionTokens } from "../lib/sectionTokens";

/**
 * MobileNote(노트 화면 — 보기·고치기 **하나**) 의 겹침 처리(W4): 진짜 Tiptap + 진짜 notes 스토어(저장 길 notesActive.updateSectionBody)로
 * 세 선택지 각각이 글을 잃지 않는지 본다. 서버는 가짜 call() 하나 — 섹션 토큰이 다르면 CONFLICT(실제 서버와 같은 계약,
 * Rust 쪽 왕복은 sync_server/drill3_tests.rs). 사본 = 새 노트(새 id 의 대기열 항목).
 */
const server = vi.hoisted(() => ({ body: "서버 원본", token: "T1" }));
const callMock = vi.hoisted(() => vi.fn());
const q = vi.hoisted(() => ({
  hasQueueBridge: vi.fn(() => true),
  enqueue: vi.fn(async (_i: unknown) => ({ ok: true as const })),
}));
vi.mock("../lib/invoke", async (orig) => ({ ...(await orig<typeof import("../lib/invoke")>()), call: callMock, callSilent: callMock, emitNotice: vi.fn() }));
vi.mock("./syncQueue", async (orig) => ({ ...(await orig<typeof import("./syncQueue")>()), ...q }));
vi.mock("../lib/noteSummaries", () => ({ fetchNoteSummary: vi.fn() }));
vi.mock("../lib/regionRegistry", () => ({ loadRegionRegistry: vi.fn(async () => []) }));
vi.mock("../components/home/useNoteWaypoints", () => ({ useNoteWaypoints: () => [] }));
vi.mock("../lib/tauriListen", () => ({ listenMany: () => () => {} }));
vi.mock("../components/diagram/DiagramSection", () => ({ DiagramSection: () => <div /> }));

import { MobileNote } from "./MobileNote";

const NOTE_ID = "note-1";
const detail = () => ({
  note: { id: NOTE_ID, folder_id: "f1", title: "회의", year: 2026, month: 12, day: 2, is_favorite: false, exported_at: null, has_image: false, tag_names: [], region: null, status: null, icon: null, lat: null, lng: null, created_at: "", updated_at: "" },
  sections: [{ id: "s1", name: "본문", body_md: server.body, position: 0, kind: "text", updated_at: server.token }],
  sources: [], attachments: [],
}) as any;
const liveEditor = (): Editor => (document.querySelector(".ProseMirror") as any).editor;
const typeMine = (text: string) => act(() => void liveEditor().commands.insertContentAt(liveEditor().state.doc.content.size, text));
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const sectionUpdates = () => callMock.mock.calls.filter((c) => c[0] === "section_update");

beforeEach(() => {
  vi.useFakeTimers();
  server.body = "서버 원본"; server.token = "T1";
  callMock.mockReset();
  callMock.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === "note_get") return detail();
    if (cmd === "section_update") {
      if (args.expected_updated_at && args.expected_updated_at !== server.token) throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
      server.body = args.body_md; server.token = `T${Number(server.token.slice(1)) + 1}`;
      return { updated_at: "2026-12-02T00:00:00Z", section_updated_at: server.token };
    }
    if (cmd === "workspace_status_list") return { statuses: [] };
    return {};
  });
  q.hasQueueBridge.mockReturnValue(true);
  q.enqueue.mockClear();
  __resetSectionTokens();
  useSettingsStore.setState({ aiEnabled: false, uiLang: "en", dateNudgeEnabled: false } as any);
  useAiStore.setState({ aiReachable: false, ensureAiReachable: vi.fn().mockResolvedValue(undefined) } as any);
  usePresetsStore.setState({ customPresets: [], loaded: true, load: vi.fn() } as any);
  useWorkspacesStore.setState({ activeId: "ws-home" } as never);
  seedSectionTokens([{ id: "s1", updated_at: "T1" }]);
  useNotesStore.setState({ activeNote: detail(), activeBodyEmpty: false, savedState: "saved", saveConflict: null } as never);
});
afterEach(() => { vi.useRealTimers(); useNotesStore.setState({ activeNote: null, saveConflict: null } as never); });

const pcEdits = () => { server.body = "PC 에서 고친 글"; server.token = "T2"; };
const mount = () => render(<MobileNote onBack={() => {}} onOpenNote={() => {}} />);

async function intoConflict() {
  mount();
  await tick(0);
  expect(liveEditor().getText()).toContain("서버 원본");
  pcEdits();
  typeMine(" 폰에서 쓴 글");
  await tick(700);
}

describe("MobileNote — 겹침(W4) 세 선택지", () => {
  it("토큰을 싣고 저장한다 — 겹침이 없으면 배너 없이 서버가 바뀐다", async () => {
    mount();
    await tick(0);
    typeMine(" 추가");
    await tick(700);
    expect(sectionUpdates()[0][1].expected_updated_at).toBe("T1");
    expect(server.body).toContain("추가");
    expect(screen.queryByTestId("mobile-save-failed")).toBeNull();
  });

  it("PC 가 먼저 고쳤으면 저장을 막고 세 선택지를 묻는다 — 묻는 동안 폰 글은 편집기에 그대로", async () => {
    await intoConflict();
    expect(screen.getByTestId("mobile-save-failed")).toBeTruthy();
    for (const id of ["mobile-conflict-overwrite", "mobile-conflict-copy", "mobile-conflict-reload"]) expect(screen.getByTestId(id)).toBeTruthy();
    expect(liveEditor().getText()).toContain("폰에서 쓴 글");
    expect(server.body).toBe("PC 에서 고친 글");
  });

  it("① 내 것으로 덮기 — 폰 글이 서버에 올라가고 배너가 사라진다", async () => {
    await intoConflict();
    await act(async () => { fireEvent.click(screen.getByTestId("mobile-conflict-overwrite")); });
    await tick(0);
    expect(server.body).toContain("폰에서 쓴 글");
    expect(screen.queryByTestId("mobile-conflict-overwrite")).toBeNull();
  });

  it("② 새로 받기 — 서버 최신이 편집기에 오고, 내 글은 버려진다(다시 보내지 않는다)", async () => {
    await intoConflict();
    const before = sectionUpdates().length;
    await act(async () => { fireEvent.click(screen.getByTestId("mobile-conflict-reload")); });
    await tick(0);
    expect(liveEditor().getText()).toContain("PC 에서 고친 글");
    expect(liveEditor().getText()).not.toContain("폰에서 쓴 글");
    expect(server.body).toBe("PC 에서 고친 글");
    expect(sectionUpdates().length).toBe(before);
    expect(screen.queryByTestId("mobile-conflict-reload")).toBeNull();
  });

  it("③ 사본으로 남기기 — 내 글이 새 id 의 대기열 항목(새 노트)으로 가고, 서버 최신을 받는다", async () => {
    await intoConflict();
    await act(async () => { fireEvent.click(screen.getByTestId("mobile-conflict-copy")); });
    await tick(0);
    expect(q.enqueue).toHaveBeenCalledTimes(1);
    const item = q.enqueue.mock.calls[0][0] as { id: string; note: { title: string; sections: { body: string }[]; workspaceId?: string; folderId?: string } };
    expect(item.id).not.toBe(NOTE_ID);
    expect(item.note.title).toContain("copy");
    expect(item.note.sections[0].body).toContain("폰에서 쓴 글");
    expect(item.note.workspaceId).toBe("ws-home");
    expect(item.note.folderId).toBe("f1");
    expect(liveEditor().getText()).toContain("PC 에서 고친 글");
    expect(server.body).toBe("PC 에서 고친 글");
  });

  it("③-b 사본을 못 남기면(대기열 거절) 버리지 않는다 — 충돌과 내 글이 그대로", async () => {
    q.enqueue.mockResolvedValueOnce({ ok: false, error: "put_failed" } as never);
    await intoConflict();
    const gets = callMock.mock.calls.filter((c) => c[0] === "note_get").length;
    await act(async () => { fireEvent.click(screen.getByTestId("mobile-conflict-copy")); });
    await tick(0);
    expect(screen.getByTestId("mobile-conflict-copy")).toBeTruthy();
    expect(liveEditor().getText()).toContain("폰에서 쓴 글");
    expect(callMock.mock.calls.filter((c) => c[0] === "note_get").length).toBe(gets);
  });

  it("③-c 셸이 없으면 같은 새 id 로 note_create_queued 를 서버에 바로 — 같은 길", async () => {
    q.hasQueueBridge.mockReturnValue(false);
    await intoConflict();
    await act(async () => { fireEvent.click(screen.getByTestId("mobile-conflict-copy")); });
    await tick(0);
    const c = callMock.mock.calls.find((x) => x[0] === "note_create_queued")!;
    expect(c[1].id).not.toBe(NOTE_ID);
    expect(JSON.stringify(c[1].sections)).toContain("폰에서 쓴 글");
  });
});

describe("MobileNote — 읽기용 사본(PC 안 닿음)", () => {
  it("offlineSavedAt 이 있으면 편집을 막고(내용 잠금) 이유와 마지막으로 받은 시각을 말한다 — 저장은 한 번도 나가지 않는다", async () => {
    const locked = detail(); locked.note.content_locked = true;
    useNotesStore.setState({ activeNote: locked } as never);
    render(<MobileNote onBack={() => {}} onOpenNote={() => {}} offlineSavedAt={Date.now() - 5 * 60_000} />);
    await tick(0);
    expect(screen.getByTestId("offline-readonly").textContent).toContain("read only");
    expect(screen.getByTestId("offline-readonly").textContent).toContain("5 min ago");
    expect(document.querySelector(".ProseMirror")).toBeNull(); // 편집기가 아니라 읽기 전용 본문 — 칠 곳이 없다
    await tick(700);
    expect(sectionUpdates().length).toBe(0);
  });
});
