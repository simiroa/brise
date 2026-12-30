import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { useSettingsStore } from "../../stores/settings";
import { PhraseSourcesPanel as PhrasePacksSection } from "./PhrasePacksSection";
import * as phraseLib from "../../lib/phrasePacks";

const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  registerFlush: () => () => {},
  flushAll: async () => {},
  emitNotice: () => {},
}));

const generateMock = vi.fn();
vi.mock("../../stores/ai", () => ({
  ensureAiAskGate: async () => true,
  useAiStore: (sel: (s: unknown) => unknown) => sel({ generateFromPrompt: generateMock }),
}));
const reportFallbackMock = vi.fn();
vi.mock("../../lib/diag", () => ({
  reportFallback: (...a: unknown[]) => reportFallbackMock(...a),
}));

vi.mock("../../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(async () => {}) }));

/** 명령 목 — 폴더·노트 조회/생성을 흉내 낸다. 호출 기록은 callMock 에 남는다. */
function backend(extra: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  callMock.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
    if (extra[cmd]) return extra[cmd](args);
    if (cmd === "folder_list_meta") return { folders: [], notes_by_folder: {} };
    if (cmd === "folder_create") return { id: "pf", name: args.name };
    if (cmd === "note_create") return { note: { id: "newnote", title: args.title }, sections: [{ id: "ov", kind: "text", body_md: "" }] };
    if (cmd === "section_create_with_body") return { id: "sh", kind: "sheet", body_md: args.body_md };
    if (cmd === "section_delete") return { deleted: true };
    if (cmd === "note_get") return { note: { id: args.id, title: "내 명언" }, sections: [{ kind: "sheet", body_md: JSON.stringify({ v: 1, rows: 3, cols: [], cells: { A1: { raw: "하나" } } }) }] };
    return { ok: true };
  });
}

describe("PhrasePacksSection — 문구 소스 여럿 (PLAN-2026-11-27 B)", () => {
  const setPhraseSources = vi.fn(async (v: string[]) => {
    useSettingsStore.setState({ phraseSources: v });
  });
  beforeEach(() => {
    callMock.mockReset();
    backend();
    setPhraseSources.mockClear();
    useSettingsStore.setState({ phrasePackId: "bundled:knowledge", phraseSources: null, aiEnabled: false, setPhraseSources } as never);
    vi.spyOn(phraseLib, "loadAllPhrasePacks").mockResolvedValue([
      { id: "bundled:knowledge", name: "General knowledge", origin: "bundled", items: [{ text: "Hello", source: "World" }, { text: "Two" }] },
      { id: "user:mine", name: "Mine", origin: "user", items: [{ text: "m" }] },
    ]);
  });

  it("옛 단일 키(phrase_pack_id)가 켜진 소스로 보이고, 이름을 누르면 문구를 미리 본다", async () => {
    render(<PhrasePacksSection />);
    const row = await screen.findByTestId("phrase-source-bundled:knowledge");
    expect(row.hasAttribute("data-on")).toBe(true);
    expect(row.textContent).toContain("2");
    fireEvent.click(row.querySelector(".phrase-source-name")!);
    expect(screen.getByTestId("phrase-source-preview-bundled:knowledge").textContent).toContain("Hello");
  });

  it("여러 소스를 켜고 끈다 — phrase_sources 로 저장", async () => {
    render(<PhrasePacksSection />);
    fireEvent.click(await screen.findByTestId("phrase-source-toggle-user:mine"));
    expect(setPhraseSources).toHaveBeenLastCalledWith(["bundled:knowledge", "user:mine"]);
    fireEvent.click(screen.getByTestId("phrase-source-toggle-bundled:knowledge"));
    expect(setPhraseSources).toHaveBeenLastCalledWith(["user:mine"]);
  });

  it("노트로 복제 — '브리프 문구' 폴더에 시트 노트를 만들고, 선택이 원본에서 복제본으로 옮겨 간다", async () => {
    render(<PhrasePacksSection />);
    fireEvent.click(await screen.findByTestId("phrase-source-dup-bundled:knowledge"));
    await waitFor(() => expect(setPhraseSources).toHaveBeenCalledWith(["note:newnote"]));
    expect(callMock).toHaveBeenCalledWith("folder_create", expect.objectContaining({ name: expect.any(String) }));
    const sheetCall = callMock.mock.calls.find((c) => c[0] === "section_create_with_body")!;
    expect(sheetCall[1]).toMatchObject({ note_id: "newnote", kind: "sheet" });
    expect(String(sheetCall[1].body_md)).toContain("Hello");
    expect(callMock).toHaveBeenCalledWith("section_delete", { id: "ov" }); // 빈 기본 섹션은 치운다
  });

  it("문구 노트 소스는 노트 제목·문구 수로 보이고 열기가 있다", async () => {
    useSettingsStore.setState({ phraseSources: ["note:n1"] });
    render(<PhrasePacksSection />);
    const row = await screen.findByTestId("phrase-source-note:n1");
    await waitFor(() => expect(row.textContent).toContain("내 명언"));
    expect(screen.getByTestId("phrase-source-open-note:n1")).toBeTruthy();
  });

  it("팩 목록을 못 읽어도 그려지고 진단에 남긴다", async () => {
    vi.spyOn(phraseLib, "loadAllPhrasePacks").mockRejectedValue(new Error("io"));
    render(<PhrasePacksSection />);
    await waitFor(() => expect(reportFallbackMock).toHaveBeenCalledWith("phrase_packs", "load_failed", "io"));
    expect(screen.getByTestId("phrase-source-new")).toBeTruthy();
  });

  it("AI 생성은 브리핑 창 머리줄 문구로 묻고 JSON 응답(purpose: json)을 요청하며, 저장하면 문구 노트가 된다", async () => {
    useSettingsStore.setState({ aiEnabled: true, uiLang: "en" } as never);
    generateMock.mockReset().mockResolvedValue('[{"text":"a"}]');
    render(<PhrasePacksSection />);
    fireEvent.click(await screen.findByTestId("settings-phrase-pack-ai-btn"));
    fireEvent.change(await screen.findByTestId("settings-phrase-pack-ai-topic"), { target: { value: "calm" } });
    fireEvent.click(screen.getByTestId("settings-phrase-pack-ai-generate"));
    await waitFor(() => expect(generateMock).toHaveBeenCalled());
    const [prompt, ctx, opts] = generateMock.mock.calls[0];
    expect(prompt).toContain("briefing window");
    expect(ctx).toBeNull();
    expect(opts).toEqual({ purpose: "json" });
    fireEvent.click(await screen.findByTestId("settings-phrase-pack-ai-save"));
    await waitFor(() => expect(setPhraseSources).toHaveBeenCalledWith(["bundled:knowledge", "note:newnote"]));
    expect(callMock.mock.calls.some((c) => c[0] === "phrase_pack_save")).toBe(false);
  });
});
