/**
 * MobileNote 오프라인 셸 대기열 초안 모드(P0 + P1) 통합 검증 — 진짜 Tiptap + 진짜 스토어 액션.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import { createRef } from "react";
import type { Editor } from "@tiptap/core";

const hoisted = vi.hoisted(() => ({
  emitNoticeMock: vi.fn(),
  hasBridge: true,
  putDraft: vi.fn(async () => ({ ok: true as const })),
  editDraftNote: vi.fn(async () => ({ ok: true as const })),
  addDraftAtt: vi.fn(async () => ({ ok: true as const })),
  dropDraftAtt: vi.fn(async () => ({ ok: true as const })),
  sealDraft: vi.fn(async () => ({ ok: true as const })),
  queueRemove: vi.fn(async () => true),
  ackImport: vi.fn(async () => {}),
  fetchImportFile: vi.fn(async (f: { name: string; mime: string }) => new File([new Uint8Array([1, 2, 3])], f.name, { type: f.mime })),
  uuidSeq: 0,
}));

const callMock = vi.fn(async (cmd: string) => {
  if (cmd === "workspace_status_list") return { statuses: [] };
  return {};
});

vi.mock("../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(a[0] as string),
  callSilent: vi.fn(async () => ({ statuses: [], counts: {} })),
  emitNotice: hoisted.emitNoticeMock,
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(() => () => {}),
}));
vi.mock("./syncQueue", () => ({
  QUEUE_SCHEMA_VERSION: 3,
  hasQueueBridge: () => hoisted.hasBridge,
  newUuid: () => `00000000-0000-4000-8000-${String(++hoisted.uuidSeq).padStart(12, "0")}`,
  putDraft: (...a: unknown[]) => (hoisted.putDraft as (...x: unknown[]) => unknown)(...a),
  editDraftNote: (...a: unknown[]) => (hoisted.editDraftNote as (...x: unknown[]) => unknown)(...a),
  addDraftAtt: (...a: unknown[]) => (hoisted.addDraftAtt as (...x: unknown[]) => unknown)(...a),
  dropDraftAtt: (...a: unknown[]) => (hoisted.dropDraftAtt as (...x: unknown[]) => unknown)(...a),
  sealDraft: (...a: unknown[]) => (hoisted.sealDraft as (...x: unknown[]) => unknown)(...a),
  queueRemove: (...a: unknown[]) => (hoisted.queueRemove as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("./mobileImportBridge", () => ({
  ackImport: (...a: unknown[]) => (hoisted.ackImport as (...x: unknown[]) => unknown)(...a),
  fetchImportFile: (...a: unknown[]) => (hoisted.fetchImportFile as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("../lib/noteSummaries", () => ({ fetchNoteSummary: vi.fn() }));
vi.mock("../lib/regionRegistry", () => ({ loadRegionRegistry: vi.fn(async () => []) }));
vi.mock("../components/home/useNoteWaypoints", () => ({ useNoteWaypoints: () => [] }));
vi.mock("../lib/tauriListen", () => ({ listenMany: () => () => {} }));
vi.mock("../components/diagram/DiagramSection", () => ({ DiagramSection: () => null }));

import { t } from "../i18n/t";
import { useNotesStore } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";
import { useAiStore } from "../stores/ai";
import { usePresetsStore } from "../stores/presets";
import { useWorkspacesStore } from "../stores/workspaces";
import { MobileNote, type MobileNoteHandle } from "./MobileNote";

const liveEditor = (): Editor => (document.querySelector(".ProseMirror") as any).editor;
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function draft() {
  return {
    note: {
      id: "__draft__",
      folder_id: "inbox1",
      title: "Untitled Note",
      year: 2026,
      month: 12,
      day: 6,
      is_favorite: false,
      exported_at: null,
      has_image: false,
      tag_names: [],
      region: null,
      status: null,
      icon: null,
      lat: null,
      lng: null,
      created_at: "",
      updated_at: "",
    },
    sections: [{ id: "draft_sec", name: "Overview", body_md: "", position: 0, kind: "text" }],
    sources: [],
    attachments: [],
  } as any;
}

const ensureAiMock = vi.fn().mockResolvedValue(undefined);
let serverUp = false;
const ensureMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  hoisted.hasBridge = true;
  hoisted.uuidSeq = 0;
  hoisted.emitNoticeMock.mockClear();
  hoisted.putDraft.mockClear().mockResolvedValue({ ok: true });
  hoisted.editDraftNote.mockClear().mockResolvedValue({ ok: true });
  hoisted.addDraftAtt.mockClear().mockResolvedValue({ ok: true });
  hoisted.dropDraftAtt.mockClear().mockResolvedValue({ ok: true });
  hoisted.sealDraft.mockClear().mockResolvedValue({ ok: true });
  hoisted.queueRemove.mockClear().mockResolvedValue(true);
  hoisted.ackImport.mockClear();
  hoisted.fetchImportFile.mockClear();
  callMock.mockClear();
  ensureAiMock.mockClear();
  serverUp = false;
  ensureMock.mockReset().mockImplementation(async () => {
    if (!serverUp) throw { code: "IO", message: "offline" };
    return "real1";
  });
  useSettingsStore.setState({ aiEnabled: true, uiLang: "ko", dateNudgeEnabled: false } as any);
  useAiStore.setState({ aiReachable: false, ensureAiReachable: ensureAiMock } as any);
  usePresetsStore.setState({ customPresets: [], loaded: true, load: vi.fn() } as any);
  useWorkspacesStore.setState({ activeId: "ws1" } as any);
  useNotesStore.setState({
    activeNote: draft(),
    activeDraft: true,
    activeBodyEmpty: true,
    savedState: "saved",
    saveConflict: null,
    ensureMaterialized: ensureMock,
  } as any);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useNotesStore.setState({ activeNote: null, activeDraft: false } as any);
});

describe("MobileNote — 오프라인 대기열 초안 모드", () => {
  it("오프라인 새 노트에서 700ms 자동 저장이 putDraft/editDraftNote 를 부르고, 상태·알림 뱃지와 AI 프로브를 끈다", async () => {
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    expect(screen.getByTestId("mobile-queue-draft-banner").textContent).toContain(t("mobile.queue_writing"));
    expect(screen.queryByTestId("mobile-reminder-badge")).toBeNull();
    expect(ensureAiMock).not.toHaveBeenCalled();

    act(() => {
      liveEditor().commands.setContent("오프라인 메모 첫 줄");
    });
    await settle(750);

    expect(ensureMock).not.toHaveBeenCalled();
    expect(hoisted.putDraft).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("mobile-save-status").textContent).toBe(t("mobile.write_state_saved"));
    expect(screen.queryByTestId("mobile-save-failed")).toBeNull();

    // 이어 치면 editDraftNote 로 본문만 갱신한다
    act(() => {
      liveEditor().commands.setContent("오프라인 메모 둘째 줄");
    });
    await settle(750);
    expect(hoisted.editDraftNote).toHaveBeenCalledTimes(1);

    // 나갈 때 sealDraft 로 올린다
    let res: string | undefined;
    await act(async () => {
      res = await ref.current!.leaveQueueDraft!();
    });
    expect(res).toBe("closed");
    expect(hoisted.sealDraft).toHaveBeenCalledTimes(1);
  });

  it("청크 실패 뒤 닫으면서 재시도해도 같은 첨부 id로 한 번만 전송한다", async () => {
    const ref = createRef<MobileNoteHandle>();
    const { container } = render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();
    hoisted.addDraftAtt.mockRejectedValueOnce(new Error("chunk failed"));
    const input = container.querySelector('input[type="file"][accept="image/*"]')!;
    fireEvent.change(input, { target: { files: [new File(["abc"], "pic.png", { type: "image/png" })] } });
    await settle();
    expect(ref.current!.hasUnsavedFailure()).toBe(true);
    await act(async () => { expect(await ref.current!.leaveQueueDraft!()).toBe("closed"); });
    const ids = hoisted.addDraftAtt.mock.calls.map((args: unknown[]) => (args[1] as { id: string }).id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).toBe(ids[1]);
    expect(hoisted.sealDraft).toHaveBeenCalledTimes(1);
  });

  it("오프라인 사진 첨부는 addDraftAtt 로 청크 저장하고 × 삭제 시 dropDraftAtt 를 부른다", async () => {
    const ref = createRef<MobileNoteHandle>();
    const { container } = render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    const fileInput = container.querySelector('input[type="file"][accept="image/*"]') as HTMLInputElement;
    const img = new File([new Uint8Array([137, 80, 78, 71])], "pic.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [img] } });
    });
    await settle();

    expect(ensureMock).not.toHaveBeenCalled();
    expect(hoisted.putDraft).toHaveBeenCalledTimes(1);
    expect(hoisted.addDraftAtt).toHaveBeenCalledTimes(1);
    expect(ref.current!.hasUnsavedFailure()).toBe(false);
    const thumb = container.querySelector('.mobile-attach-thumb--pending[data-status="queued"]');
    expect(thumb).toBeTruthy();

    hoisted.dropDraftAtt.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: t("mobile.queue_remove") }));
    await settle();
    expect(thumb?.isConnected).toBe(true);
    await act(async () => { expect(await ref.current!.leaveQueueDraft!()).toBe("blocked"); });
    expect(hoisted.sealDraft).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: t("mobile.queue_remove") }));
    await settle();
    expect(hoisted.dropDraftAtt).toHaveBeenCalledTimes(2);
    expect(thumb?.isConnected).toBe(false);
  });

  it("온라인 초안에서 작성 중 서버가 끊기면 자동으로 대기열 초안으로 승격한다", async () => {
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture offline={false} onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    expect(ref.current!.isQueueDraftActive!()).toBe(false);

    act(() => {
      liveEditor().commands.setContent("갑자기 끊긴 메모");
    });
    await settle(750);

    // ensureMaterialized 실패 후 자동으로 대기열 초안 모드로 전환
    expect(ensureMock).toHaveBeenCalled();
    expect(ref.current!.isQueueDraftActive!()).toBe(true);
    expect(hoisted.putDraft).toHaveBeenCalledTimes(1);
    expect(ref.current!.hasUnsavedFailure()).toBe(false);
  });

  it("재개(resume) 초안은 제목·본문·대기 첨부를 복원하고, 빈 채 나가면 queueRemove 로 지운다", async () => {
    const ref = createRef<MobileNoteHandle>();
    const resume = {
      v: 3 as const,
      id: "11111111-1111-4111-8111-111111111111",
      createdAt: "2026-12-06T01:00:00Z",
      note: {
        title: "이어 쓸 제목",
        bodyMd: "이어 쓸 본문",
        year: 2026,
        month: 12,
        day: 6,
        region: { name: "서울", lat: 37.56, lng: 126.97 },
      },
      atts: [{ id: "a1", name: "voice.m4a", mime: "audio/mp4", size: 1024 }],
    };
    render(<MobileNote ref={ref} capture queueDraft={resume} onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    expect((screen.getByDisplayValue("이어 쓸 제목") as HTMLInputElement).value).toBe("이어 쓸 제목");
    expect(liveEditor().getText()).toContain("이어 쓸 본문");
    expect(screen.getByText("voice.m4a")).toBeTruthy();

    // 첨부 지우고 제목·본문 비우면 seal 대신 queueRemove
    fireEvent.click(screen.getByRole("button", { name: t("mobile.queue_remove") }));
    fireEvent.change(screen.getByDisplayValue("이어 쓸 제목"), { target: { value: "" } });
    act(() => {
      liveEditor().commands.setContent("");
    });
    await settle();

    await act(async () => {
      await ref.current!.leaveQueueDraft!();
    });
    expect(hoisted.queueRemove).toHaveBeenCalledWith(resume.id);
    expect(hoisted.sealDraft).not.toHaveBeenCalled();
  });

  it("공유 가져오기(seed)는 초안 저장 성공 뒤에만 ackImport 를 부르고, 실패하면 ack 하지 않는다", async () => {
    hoisted.putDraft.mockResolvedValueOnce({ ok: false, error: "disk_full" } as never);
    const seed = {
      importId: "imp-1",
      title: "공유 제목",
      text: "공유 본문",
      files: [{ idx: 0, name: "photo.jpg", mime: "image/jpeg", size: 3, url: "/__shell/import/imp-1/0" }],
      skipped: 0,
      hasContent: true,
      markdown: false,
    };
    const { unmount } = render(<MobileNote capture seed={seed} onBack={() => {}} onOpenNote={() => {}} />);
    await settle();
    expect(hoisted.ackImport).not.toHaveBeenCalled();
    unmount();

    // 두 번째 시도에서는 저장 성공 → 파일 추가 + ackImport 완료
    useNotesStore.setState({ activeNote: draft(), activeDraft: true, activeBodyEmpty: true, savedState: "saved" } as any);
    hoisted.putDraft.mockResolvedValueOnce({ ok: true });
    render(<MobileNote capture seed={seed} onBack={() => {}} onOpenNote={() => {}} />);
    await settle();
    expect(hoisted.addDraftAtt).toHaveBeenCalledTimes(1);
    expect(hoisted.ackImport).toHaveBeenCalledWith("imp-1");
  });

  it("아무것도 안 쓰고 나가면 아무것도 남기지 않는다", async () => {
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    let res: string | undefined;
    await act(async () => {
      res = await ref.current!.leaveQueueDraft!();
    });
    expect(res).toBe("closed");
    expect(hoisted.putDraft).not.toHaveBeenCalled();
    expect(hoisted.sealDraft).not.toHaveBeenCalled();
    expect(hoisted.queueRemove).not.toHaveBeenCalled();
  });

  it("seal 이 실패하면 화면에 머물고 안내를 띄운다 — 글은 셸 초안에 남아 있고 다시 나가면 재시도한다", async () => {
    hoisted.sealDraft.mockResolvedValueOnce({ ok: false, error: "io" } as never);
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    act(() => {
      liveEditor().commands.setContent("실패 테스트 본문");
    });
    await settle(750);

    let res: string | undefined;
    await act(async () => {
      res = await ref.current!.leaveQueueDraft!();
    });
    expect(res).toBe("blocked");
    expect(hoisted.emitNoticeMock).toHaveBeenCalledWith(t("mobile.write_leave_failed"));

    hoisted.sealDraft.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      res = await ref.current!.leaveQueueDraft!();
    });
    expect(res).toBe("closed");
  });

  it("＋ 로 관계도 섹션을 만들면 sections 배열(글 → 관계도, 순서 보존)로 저장된다", async () => {
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    act(() => {
      liveEditor().commands.setContent("본문 섹션");
    });
    fireEvent.click(screen.getByTestId("mobile-section-add"));
    fireEvent.click(screen.getByTestId("mobile-section-add-diagram"));
    await settle(750);

    const putCalls = hoisted.putDraft.mock.calls;
    const editCalls = hoisted.editDraftNote.mock.calls;
    const lastPut = putCalls[putCalls.length - 1] as unknown[] | undefined;
    const lastEdit = editCalls[editCalls.length - 1] as unknown[] | undefined;
    const savedNote = ((lastEdit?.[1] ?? (lastPut?.[0] as { note?: unknown } | undefined)?.note) ?? {}) as {
      sections?: { kind: string; body: string }[];
    };
    expect(savedNote.sections?.map((s) => s.kind)).toEqual(["text", "diagram"]);
    expect(savedNote.sections?.[0]?.body).toContain("본문 섹션");
  });

  it("사진을 고르면 초안을 먼저 만든 뒤 첨부를 더한다(순서) — 25MB 를 넘으면 거절한다", async () => {
    const ref = createRef<MobileNoteHandle>();
    const { container } = render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    const fileInput = container.querySelector('input[type="file"][accept="image/*"]') as HTMLInputElement;
    const big = { name: "huge.png", type: "image/png", size: 25 * 1024 * 1024 + 1, lastModified: 0 } as unknown as File;
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [big] } });
    });
    await settle();
    expect(hoisted.addDraftAtt).not.toHaveBeenCalled();
    expect(hoisted.emitNoticeMock).toHaveBeenCalledWith(t("mobile.attach_too_large"));

    const order: string[] = [];
    hoisted.putDraft.mockImplementationOnce(async () => {
      order.push("put");
      return { ok: true };
    });
    hoisted.addDraftAtt.mockImplementationOnce(async () => {
      order.push("att");
      return { ok: true };
    });
    const okFile = new File([new Uint8Array([1, 2, 3])], "small.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [okFile] } });
    });
    await settle();
    expect(order).toEqual(["put", "att"]);
  });

  it("첨부만 있고 글이 없어도 빈 노트가 아니다 — 나가면 seal 한다", async () => {
    const ref = createRef<MobileNoteHandle>();
    const { container } = render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    const fileInput = container.querySelector('input[type="file"][accept="image/*"]') as HTMLInputElement;
    const img = new File([new Uint8Array([1, 2, 3])], "only.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [img] } });
    });
    await settle();

    await act(async () => {
      await ref.current!.leaveQueueDraft!();
    });
    expect(hoisted.sealDraft).toHaveBeenCalledTimes(1);
    expect(hoisted.queueRemove).not.toHaveBeenCalled();
  });

  it("초안의 folder_id 가 노트 필드의 folderId 로 보존된다", async () => {
    const d = draft();
    d.note.folder_id = "f-work";
    useNotesStore.setState({ activeNote: d, activeDraft: true, activeBodyEmpty: true, savedState: "saved" } as any);

    render(<MobileNote capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    act(() => {
      liveEditor().commands.setContent("업무 메모");
    });
    await settle(750);

    const firstPut = (hoisted.putDraft.mock.calls[0] as unknown[] | undefined)?.[0] as { note?: { folderId?: string } } | undefined;
    expect(firstPut?.note?.folderId).toBe("f-work");
  });

  it("재개(resume) 초안의 이름 없는 page·구(slide/document) 섹션은 페이지 라벨과 page 종류로 정규화된다", async () => {
    const ref = createRef<MobileNoteHandle>();
    const resume = {
      v: 3 as const,
      id: "22222222-2222-4222-8222-222222222222",
      createdAt: "2026-12-07T00:00:00Z",
      note: {
        title: "멀티 섹션 초안",
        sections: [
          { kind: "text" as const, body: "첫 본문" },
          { kind: "page" as const, body: "<p>p1</p>" },
          { kind: "slide" as never, body: "<p>old slide</p>" },
          { kind: "document" as never, body: "<p>old doc</p>" },
        ],
      },
      atts: [],
    };
    render(<MobileNote ref={ref} capture queueDraft={resume} onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((el) => el.textContent)).toEqual([
      t("mobile.write_kind_text"),
      t("editor.new_section_page"),
      t("editor.new_section_page"),
      t("editor.new_section_page"),
    ]);
    expect(useNotesStore.getState().activeNote?.sections.map((s) => s.kind)).toEqual(["text", "page", "page", "page"]);

    await act(async () => {
      await ref.current!.leaveQueueDraft!();
    });
    const editCalls = hoisted.editDraftNote.mock.calls as unknown[][];
    const saved = editCalls[editCalls.length - 1]?.[1] as { sections?: { kind: string }[] } | undefined;
    expect(saved?.sections?.map((s) => s.kind)).toEqual(["text", "page", "page", "page"]);
  });

  it("저장 못 한 온라인 초안을 나갈 때: put 이 실패하면 초안을 남기고 '넣었다'고 하지 않는다 — 되면 종류·제목 그대로 seal 한다", async () => {
    const d = draft();
    d.sections[0] = { ...d.sections[0], kind: "page", body_md: "<p>페이지</p>" };
    useNotesStore.setState({ activeNote: d, activeDraft: true } as any);
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture onBack={() => {}} onOpenNote={() => {}} />);
    await settle();

    hoisted.putDraft.mockResolvedValueOnce({ ok: false } as never);
    let res: string | undefined;
    await act(async () => {
      res = await ref.current!.leaveQueueDraft!();
    });
    expect(res).toBe("blocked");
    expect(hoisted.sealDraft).not.toHaveBeenCalled();
    expect(useNotesStore.getState().activeNote?.sections[0].body_md).toBe("<p>페이지</p>");
    expect(hoisted.emitNoticeMock).not.toHaveBeenCalledWith(t("mobile.offline_draft_queued"));

    await act(async () => {
      res = await ref.current!.leaveQueueDraft!();
    });
    expect(res).toBe("closed");
    const put = (hoisted.putDraft.mock.calls as unknown[][]).slice(-1)[0][0] as { note: { title: string; sections: { kind: string }[] } };
    expect(put.note.sections[0].kind).toBe("page");
    expect(put.note.title).not.toBe("Untitled Note");
    expect(hoisted.emitNoticeMock).toHaveBeenCalledWith(t("mobile.offline_draft_queued"));
  });

  it("연타: 나가기를 겹쳐 불러도 seal 은 한 번이고 seal 한 항목을 지우지 않는다", async () => {
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();
    act(() => {
      liveEditor().commands.setContent("한 번만");
    });
    await act(async () => {
      const leave = ref.current!.leaveQueueDraft!;
      await Promise.all([leave(), leave()]);
      await leave();
    });
    expect(hoisted.sealDraft).toHaveBeenCalledTimes(1);
    expect(hoisted.queueRemove).not.toHaveBeenCalled();
  });

  it("디바운스를 기다리던 저장은 화면이 사라질 때 한 번 내보낸다 — leaveAndSeal 뒤에는 다시 쓰지 않는다", async () => {
    const ref = createRef<MobileNoteHandle>();
    const view = render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();
    act(() => {
      liveEditor().commands.setContent("먼저 한 번");
    });
    await settle(750);
    hoisted.editDraftNote.mockClear();
    fireEvent.click(screen.getByTestId("mobile-section-add"));
    fireEvent.click(screen.getByTestId("mobile-section-add-diagram"));
    await settle();
    const before = hoisted.editDraftNote.mock.calls.length;
    view.unmount();
    await settle(2000);
    expect(hoisted.editDraftNote.mock.calls.length).toBe(before + 1);
  });

  it("빈 초안 제거가 실패하면 있는 것으로 남긴다 — 다음에 나갈 때 다시 지운다", async () => {
    const ref = createRef<MobileNoteHandle>();
    render(<MobileNote ref={ref} capture offline onBack={() => {}} onOpenNote={() => {}} />);
    await settle();
    act(() => {
      liveEditor().commands.setContent("지울 글");
    });
    await settle(750);
    act(() => {
      liveEditor().commands.setContent("");
    });
    await settle(750);

    hoisted.queueRemove.mockResolvedValueOnce(false);
    const keep = useNotesStore.getState().activeNote;
    await act(async () => {
      await ref.current!.leaveQueueDraft!();
    });
    act(() => {
      useNotesStore.setState({ activeNote: keep, activeDraft: true } as any);
    });
    await act(async () => {
      await ref.current!.leaveQueueDraft!();
    });
    expect(hoisted.queueRemove).toHaveBeenCalledTimes(2);
  });
});
