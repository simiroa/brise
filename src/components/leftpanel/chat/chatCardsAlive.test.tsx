import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  flushAll: async () => void (await callMock("flushAll")),
  registerFlush: () => () => {},
  emitNotice: vi.fn(),
}));
const startNoteDrag = vi.fn();
const dragEnded = { v: false };
vi.mock("../../../lib/noteDrag", async (orig) => ({
  ...(await orig<typeof import("../../../lib/noteDrag")>()),
  startNoteDrag: (...a: unknown[]) => startNoteDrag(...a),
  consumeDragClick: () => {
    const v = dragEnded.v;
    dragEnded.v = false;
    return v;
  },
}));

import type { PetChatView } from "../../../lib/commands.gen";
import { ChatViewPanel as LazyPanel, LazyChatMarkdown, LazyChatSearchToolCard } from "../../../lazySurfaces";
import { ChatViewPanel } from "./ChatViewPanel";
import { ChatMessage } from "./ChatMessage";
import { plainSnippet } from "./ChatSearchToolCard";
import { tableNotes } from "./formats/parse";
import { chatParts } from "./chatParts";
import { dashboardTargetOf, filterTargetOf, openAsFilter, openOnDashboard } from "./viewActions";
import { chatWriteLabel } from "../../../lib/chatWrites";
import { useChatInbox } from "../../../lib/chatInbox";
import { isoLocal } from "../../../lib/dateUtils";
import { useNotesStore } from "../../../stores/notes";
import { useSearchStore } from "../../../stores/search";
import { useSettingsStore } from "../../../stores/settings";
import { useTaxonomyStore } from "../../../stores/taxonomy";
import { HOME_TAB_ID, useTabsStore } from "../../../stores/tabs";
import { useUiStore } from "../../../stores/ui";
import { invalidate } from "../../../briefing/requestCache";
import { t } from "../../../i18n/t";

const view = (tool: string, data: unknown): PetChatView => ({ tool, data }) as PetChatView;
const now = () => new Date().toISOString();
const hits = [
  { note_id: "n1", title: "부산 여행", snippet: "- [ ] 숙소 **예약** [지도](http://x)" },
  { note_id: "n2", title: "제주 여행", snippet: "## 짐\n- 옷" },
];

beforeAll(async () => {
  await LazyChatSearchToolCard.preload();
  await (LazyPanel as unknown as { preload: () => Promise<unknown> }).preload();
});
beforeEach(() => {
  callMock.mockReset();
  callMock.mockResolvedValue({});
  startNoteDrag.mockReset();
  invalidate("habit:");
  useSettingsStore.setState({ activeWorkspaceId: "ws", dashboardTabs: [], weekStart: "monday", filterPresets: [] } as never);
  useNotesStore.setState({ folders: [], noteIndex: new Map(), activeNote: null } as never);
  useTaxonomyStore.setState({ statuses: [] } as never);
  useUiStore.setState({ dashboardReveal: null, homeInnerTab: "brief", ctxOpen: null });
});

describe("근거 카드(W7)", () => {
  it("folds to the last line when a main result card exists, and drops notes already in a view", () => {
    const item = { role: "assistant" as const, text: "이번 주예요", hits, views: [view("dashboard_calendar", { items: [{ note_id: "n1", title: "부산 여행" }] })] };
    const parts = chatParts(item, item.text);
    expect(parts.map((p) => p.kind)).toEqual(["text", "view", "evidence"]);
    expect(parts[2]).toMatchObject({ folded: true, hits: [hits[1]] });
    for (const text of ["할 일이에요\n\n- [ ] 짐", "| a | b |\n| - | - |"]) expect(chatParts({ role: "assistant", text, hits }, text).pop()).toMatchObject({ folded: true });
    expect(chatParts({ role: "assistant", text: "```compare\nA\n```", hits }, "x").pop()).toMatchObject({ kind: "evidence", folded: true });
  });

  it("stays open for a plain answer and for search results", () => {
    expect(chatParts({ role: "assistant", text: "그냥 글", hits }, "그냥 글").pop()).toMatchObject({ kind: "evidence", folded: false });
    const s = chatParts({ role: "assistant", text: "찾았어요", action: "search", hits, views: [view("tag_counts", { tags: [] })] }, "x").find((p) => p.kind === "evidence");
    expect(s).toMatchObject({ variant: "search" });
    expect((s as { folded?: boolean }).folded).toBeFalsy();
  });

  it("a folded card opens on click and strips markdown from snippets", () => {
    render(<ChatMessage item={{ role: "assistant", text: "a", hits, plannedWrites: [{ id: "w", tool: "note_create", args: { body: "b" }, summary: "새 노트" }] as never }} text="a" onOpenNote={() => {}} />);
    expect(screen.queryByText("부산 여행")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-evidence-fold"));
    expect(screen.getByText("부산 여행")).toBeTruthy();
    expect(screen.getByText("숙소 예약 지도")).toBeTruthy();
  });

  it("plainSnippet keeps ordinary text", () => {
    expect(plainSnippet("2 - 1 = 1, a_b, 3*4")).toBe("2 - 1 = 1, a_b, 3*4");
    expect(plainSnippet("앞 - [x] 하나 - [ ] 둘")).toBe("앞 하나 둘");
  });
});

it("a status write shows the status name, not its key", () => {
  useTaxonomyStore.setState({ statuses: [{ id: "c1", name: "검토" }] } as never);
  const w = (status: string) => chatWriteLabel({ id: "w", tool: "note_set_status", args: { status }, summary: status } as never);
  expect(w("done")).not.toContain("done");
  expect(w("c1")).toContain("검토");
});

describe("W8 A — 근거 수·겹친 보기", () => {
  const step = (notes?: { id: string; title: string }[]) => ({ kind: "step" as const, seconds: 2, steps: [{ step: "read", n: 1, detail: { tool: "x", notes } }] });
  const line = (item: object) => {
    const r = render(<ChatMessage item={{ role: "assistant", text: "a", ...item } as never} text="a" onOpenNote={() => {}} />);
    const text = screen.getByTestId("chat-step-summary").textContent;
    r.unmount();
    return text;
  };
  it("never says 0 sources — counts notes from hits, views and read steps, else only the time", () => {
    expect(line({ parts: [step()], views: [view("habit_today", { items: [{ habit_id: "h", title: "x" }] })] })).toBe(t("search.chat_step_summary_time", { t: 2 }));
    expect(line({ parts: [step([{ id: "n1", title: "a" }])], views: [view("note_query", { notes: [{ note_id: "n1" }, { note_id: "n2" }] })] })).toBe(t("search.chat_step_summary", { n: 2, t: 2 }));
    expect(line({ parts: [step([{ id: "n9", title: "a" }])] })).toBe(t("search.chat_step_summary", { n: 1, t: 2 }));
  });

  const summary = (id: string) => ({ id, title: id, folder_id: "f", status: null, year: 0 });
  const withNotes = (ids: string[]) => {
    useNotesStore.setState({ ensureNoteSummaries: async (x: string[]) => new Map(x.map((i) => [i, summary(i)])) } as never);
    const views = [view("note_query", { notes: ids.map((id) => ({ note_id: id, title: id })), query: { tags: ["여행"] } })];
    return render(<ChatMessage item={{ role: "assistant", text: "```notes\nn1\nn2\n```", views } as never} text={"```notes\nn1\nn2\n```"} onOpenNote={() => {}} />);
  };
  it("a notes block showing the same notes takes over the view's actions; a different set keeps both cards", async () => {
    await LazyChatMarkdown.preload();
    const same = withNotes(["n2", "n1"]);
    await waitFor(() => expect(screen.queryByTestId("chat-view")).toBeNull());
    expect(screen.getByTestId("chat-fmt-notes").querySelector("[data-testid=chat-view-filter]")).toBeTruthy();
    same.unmount();
    withNotes(["n1", "n2", "n3"]);
    await waitFor(() => expect(screen.getAllByTestId("chat-fmt-note")).toHaveLength(2));
    expect(screen.getByTestId("chat-view")).toBeTruthy();
    expect(screen.getByTestId("chat-fmt-notes").querySelector("[data-testid=chat-view-filter]")).toBeNull();
  });
});

describe("W8 C — 노트끼리 비교", () => {
  const sum = (id: string, title: string) => ({ id, title, folder_id: "f", status: null, year: 2026, month: 11, day: 28 });
  const all = [sum("n1", "부산 여행"), sum("n2", "제주 여행")];
  const md = (a: string, b: string) => "```compare\n# " + a + "\n비용: 1\n# " + b + "\n비용: 2\n```";
  const show = async (text: string, notes = hits) => {
    await LazyChatMarkdown.preload();
    useNotesStore.setState({ folders: [{ id: "f", name: "여행" }], ensureNoteSummaries: async (ids: string[]) => new Map(all.filter((n) => ids.includes(n.id)).map((n) => [n.id, n])) } as never);
    const open = vi.fn();
    render(<ChatMessage item={{ role: "assistant", text, hits: notes } as never} text={text} onOpenNote={open} />);
    return open;
  };
  it("a heading that names an evidence note becomes that note — app's title, folder, date, opens and drags", async () => {
    const open = await show(md("**부산 여행**", "제주 여행"));
    const heads = await screen.findAllByTestId("chat-cmp-note");
    expect(heads.map((h) => h.textContent)).toEqual(["부산 여행여행 · 2026-11-28", "제주 여행여행 · 2026-11-28"]);
    expect(screen.queryByTestId("chat-search-tool-card")).toBeNull(); // 머리로 보인 노트는 근거에 또 나오지 않는다
    fireEvent.click(heads[0]);
    expect(open).toHaveBeenCalledWith("n1");
    fireEvent.pointerDown(heads[1], { button: 0, pointerType: "mouse" });
    expect(startNoteDrag).toHaveBeenCalledWith(expect.anything(), "n2", "제주 여행", expect.anything());
  });
  it("a name outside this turn's evidence stays text and offers no diff — no invented notes", async () => {
    await show(md("부산 여행", "강릉 여행"));
    expect(await screen.findAllByTestId("chat-cmp-note")).toHaveLength(1);
    expect(screen.getByText("강릉 여행")).toBeTruthy();
    expect(screen.queryByTestId("chat-cmp-diff")).toBeNull();
  });
  // W9 — 작은 모델은 비교 블록 대신 표를 쓴다. 근거 노트 둘을 가리키는 표는 비교와 똑같이, 일반 표에는 아무것도 붙지 않는다.
  it("a table whose headings are two evidence notes gets note headings, the diff and no duplicate evidence", async () => {
    const open = await show("견줬어요\n\n| 구분 | **부산 여행** | 제주여행 노트 |\n| --- | --- | --- |\n| 비용 | 1 | 2 |");
    const heads = await screen.findAllByTestId("chat-table-note");
    expect(heads.map((h) => h.textContent)).toEqual(["부산 여행", "제주 여행"]);
    expect(screen.getByTestId("chat-cmp-diff")).toBeTruthy();
    expect(screen.queryByTestId("chat-search-tool-card")).toBeNull();
    fireEvent.click(heads[1]);
    expect(open).toHaveBeenCalledWith("n2");
    fireEvent.click(heads[0].parentElement!.querySelector("[data-testid=chat-ask]")!);
    expect(useChatInbox.getState().noteIds).toContain("n1");
    expect(screen.getByText("비용").closest("td")).toBeTruthy();
  });
  it("a general table — nothing attached, even when a word happens to be part of an evidence title", async () => {
    await show("| 구분 | 부산 | 제주 |\n| --- | --- | --- |\n| 날씨 | 맑음 | 흐림 |");
    expect(await screen.findByText("부산")).toBeTruthy();
    expect(screen.queryByTestId("chat-table-note")).toBeNull();
    expect(screen.queryByTestId("chat-cmp-diff")).toBeNull();
  });
  it("tableNotes: one exact plus unique parts, ambiguous parts and a lone match are refused, rows work too", () => {
    const notes = [{ id: "a", title: "백업 방법 클라우드" }, { id: "b", title: "백업 방법 외장 디스크" }, { id: "c", title: "제주 여행 기록" }];
    const ids = (m: string[][]) => [...(tableNotes(m, notes)?.values() ?? [])].map((n) => n.id);
    expect(ids([["구분", "백업 방법 클라우드", "외장 디스크"], ["값", "1", "2"]])).toEqual(["a", "b"]);
    expect(ids([["노트", "값"], ["백업 방법 클라우드", "1"], ["제주 여행 기록", "2"]])).toEqual(["a", "c"]);
    expect(ids([["구분", "백업 방법 클라우드", "백업 방법"], ["값", "1", "2"]])).toEqual([]);
    expect(ids([["구분", "클라우드", "외장 디스크"], ["값", "1", "2"]])).toEqual([]);
    expect(ids([["구분", "백업 방법 클라우드", "다른 것"], ["값", "1", "2"]])).toEqual([]);
    expect(ids([["노트", "값"], ["백업 방법 클라우드", "1"], ["제주 여행 기록", "2"], ["합계", "3"]])).toEqual([]);
  });
  it("two notes → text differences, sections paired by name, read when opened, read-only", async () => {
    const sec = (name: string, body_md: string, kind = "text") => ({ id: name + body_md, name, body_md, kind });
    callMock.mockImplementation(async (cmd: string, a: { id?: string }) =>
      cmd !== "note_get" ? {} : a.id === "n1" ? { note: all[0], sections: [sec("개요", "숙소\n바다"), sec("할 일", "짐"), sec("표", "{}", "sheet")] } : { note: all[1], sections: [sec(" 개요 ", "숙소\n산"), sec("기록", "끝")] },
    );
    await show(md("부산 여행", "제주 여행"));
    const btn = await screen.findByTestId("chat-cmp-diff");
    expect(callMock.mock.calls.some((c) => c[0] === "note_get")).toBe(false);
    fireEvent.click(btn);
    const box = await screen.findByTestId("chat-note-diff");
    expect([...box.querySelectorAll("[data-op=del]")].map((e) => e.textContent)).toEqual(["−바다"]);
    expect([...box.querySelectorAll("[data-op=add]")].map((e) => e.textContent)).toEqual(["+산"]);
    expect(box.textContent).toContain(t("search.chat_cmp_diff_only", { name: "부산 여행" }));
    expect(box.textContent).toContain(t("search.chat_cmp_diff_only", { name: "제주 여행" }));
    expect(box.textContent).toContain(t("search.chat_cmp_diff_skipped", { n: 1 }));
    expect(callMock.mock.calls.every((c) => c[0] === "note_get")).toBe(true);
  });
});

describe("W8 D — 카드에서 이어 묻기", () => {
  const box = () => useChatInbox.getState();
  beforeEach(() => useChatInbox.setState({ refs: [], noteIds: [], draft: "" }));
  const say = async (text: string, extra: object = {}) => {
    await LazyChatMarkdown.preload();
    return render(<ChatMessage item={{ role: "assistant", text, ...extra } as never} text={text} onOpenNote={() => {}} />);
  };
  const ask = (root: ParentNode, i = 0) => fireEvent.click(root.querySelectorAll("[data-testid=chat-ask]")[i]);

  it("one icon per row puts the row into the composer as a chip and a draft — nothing is sent", async () => {
    const r = await say("```dates\n2026-11-28 10:00 | 치과\n```\n\n```places\n경포호 | 산책로\n```\n\n```compare\n# 노션\n가격: 무료\n+ 협업\n# 옵시디언\n- 협업 불편\n```", { createdAt: "c1" });
    await waitFor(() => expect(r.container.querySelectorAll("[data-testid=chat-ask]")).toHaveLength(4));
    for (let i = 0; i < 4; i++) ask(r.container, i);
    expect(box().refs.map((x) => [x.label, x.ref])).toEqual([
      ["치과", { t: "text", text: "2026-11-28 10:00 | 치과", src: "c1" }],
      ["경포호", { t: "text", text: "경포호 | 산책로", src: "c1" }],
      ["노션", { t: "text", text: "노션\n가격: 무료\n+ 협업", src: "c1" }],
      ["옵시디언", { t: "text", text: "옵시디언\n- 협업 불편", src: "c1" }],
    ]);
    expect(box().draft.split("\n")).toHaveLength(4);
    expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(false);
  });

  it("a note row asks with a note chip", async () => {
    render(<ChatViewPanel view={view("note_query", { notes: [{ note_id: "n1", title: "노트 하나" }] })} onOpenNote={() => {}} />);
    ask(document);
    expect(box().noteIds).toEqual(["n1"]);
  });

  it("a write proposal asks for a rewrite of that same proposal — not once applied or when its body is gone", async () => {
    await (await import("../../../lazySurfaces")).LazyWritePreviews.preload();
    const w = { id: "w1", tool: "section_update", args: { note_id: "n1", section: "개요", body: "b" }, summary: "개요" };
    const live = await say("고쳤어요", { plannedWrites: [w] });
    await waitFor(() => expect(live.container.querySelector("[data-testid=chat-ask]")).toBeTruthy());
    ask(live.container);
    expect(box().refs[0].ref).toEqual({ t: "proposal", write_id: "w1" });
    live.unmount();
    const stale = await say("고쳤어요", { plannedStubs: [{ ...w, id: "w2", args: null }] });
    await waitFor(() => expect(stale.container.querySelector("[data-testid=chat-write-preview]")).toBeTruthy());
    expect(stale.container.querySelector("[data-testid=chat-ask]")).toBeNull();
    stale.unmount();
    const done = await say("고쳤어요", { plannedWrites: [{ ...w, id: "w3" }], writesApplied: { applied: 1, undoToken: "x" } });
    await waitFor(() => expect(done.container.querySelector("[data-testid=chat-write-preview]")).toBeTruthy());
    expect(done.container.querySelector("[data-testid=chat-ask]")).toBeNull();
  });
});

describe("노트 줄(끌기·메뉴)", () => {
  const row = () => screen.getByText("노트 하나").closest("button") as HTMLElement;
  const show = (onOpen = vi.fn()) => {
    render(<ChatViewPanel view={view("note_query", { notes: [{ note_id: "n1", title: "노트 하나" }] })} onOpenNote={onOpen} />);
    return onOpen;
  };
  it("starts a note drag with the mouse, never with touch", () => {
    show();
    fireEvent.pointerDown(row(), { button: 0, pointerType: "touch" });
    expect(startNoteDrag).not.toHaveBeenCalled();
    fireEvent.pointerDown(row(), { button: 0, pointerType: "mouse" });
    expect(startNoteDrag).toHaveBeenCalledWith(expect.anything(), "n1", "노트 하나", { skipTarget: "chat:list" });
  });
  it("a click opens the note, but the click that ends a drag does not", () => {
    const onOpen = show();
    dragEnded.v = true;
    fireEvent.click(row());
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(row());
    expect(onOpen).toHaveBeenCalledWith("n1");
  });
  it("right-click (menu key) opens the note menu, not the message menu", () => {
    const outer = vi.fn();
    render(
      <div onContextMenu={outer}>
        <ChatViewPanel view={view("note_query", { notes: [{ note_id: "n1", title: "노트 하나" }] })} onOpenNote={() => {}} />
      </div>,
    );
    fireEvent.contextMenu(row(), { clientX: 30, clientY: 40 });
    expect(useUiStore.getState().ctxOpen).toMatchObject({ noteId: "n1", x: 30, y: 40 });
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("바로 체크", () => {
  const habit = { id: "h1", title: "운동", icon: null, count_target: null, target_per_week: null, target_per_month: null, count_period: null };
  const week = (done: boolean) => ({ today: isoLocal(), rows: [{ habit, days: [{ day: isoLocal(), scheduled: true, done, count: 0 }], goal_days: [], goal_done: 0, due_today: true, streak: 0, done_count: 0, scheduled_count: 1 }], done_count: 0, scheduled_count: 1 });
  const saved = { items: [{ habit_id: "h1", title: "운동", done: false, due_today: true }] };

  it("draws the live value, not the saved copy, and checks through habit_check", async () => {
    let done = true; // 사본은 미체크, 지금은 체크됨
    callMock.mockImplementation(async (cmd: string, a: { done?: boolean }) => {
      if (cmd === "habit_week") return week(done);
      if (cmd === "habit_check") done = !!a.done;
      return {};
    });
    render(<ChatViewPanel view={view("habit_today", saved)} createdAt={now()} onOpenNote={() => {}} />);
    const box = (await screen.findByRole("checkbox")) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: isoLocal(), done: false }));
    await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false));
  });

  it("an answer from another day, or a failed read, stays a read-only copy", async () => {
    callMock.mockRejectedValue({ code: "IO", message: "x" });
    render(<ChatViewPanel view={view("habit_today", saved)} createdAt="2020-01-01T00:00:00Z" onOpenNote={() => {}} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(callMock).not.toHaveBeenCalled();
    render(<ChatViewPanel view={view("habit_today", saved)} createdAt={now()} onOpenNote={() => {}} />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_week", expect.anything()));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getAllByText(/운동/).length).toBe(2);
  });

  it("a routine check rolls back when the write fails", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "routine_today") return { items: [{ note_id: "r1", title: "약", done: false, time: "08:00" }] };
      throw { code: "IO", message: "x" };
    });
    render(<ChatViewPanel view={view("routine_today", { items: [{ note_id: "r1", title: "약", done: false }] })} createdAt={now()} onOpenNote={() => {}} />);
    const box = (await screen.findByRole("checkbox")) as HTMLInputElement;
    fireEvent.click(box);
    expect(callMock).toHaveBeenCalledWith("routine_toggle", { note_id: "r1", occur_on: isoLocal(), done: true });
    await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false));
  });

  it("board to-dos toggle with the live expected_checked and re-read on conflict", async () => {
    const item = { section_id: "s", line_index: 3, text: "숙소 예약", checked: false };
    const reloadActive = vi.fn().mockResolvedValue(undefined);
    const selectNote = vi.fn();
    useNotesStore.setState({ activeNote: { note: { id: "n1" } }, reloadActive, selectNote } as never);
    let toggles = 0;
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "dashboard_board") return { columns: [{ status: "done", notes: [{ id: "n1", title: "여행", items: [item, { ...item, line_index: 9, text: "끝난 일", checked: true }] }] }] };
      if (cmd === "todo_toggle") {
        toggles++;
        if (toggles === 2) throw { code: "CONFLICT", message: "x" };
        return { note_id: "n1", section_id: "s", line_index: 3, checked: true, updated_at: "" };
      }
      return {};
    });
    render(<ChatViewPanel view={view("dashboard_board", { columns: [{ status: "done", label: "완료", notes: [{ note_id: "n1", title: "여행", unchecked: 1 }] }] })} onOpenNote={() => {}} />);
    const box = (await screen.findByRole("checkbox")) as HTMLInputElement; // 남은 할 일만
    fireEvent.click(box);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("todo_toggle", { note_id: "n1", section_id: "s", line_index: 3, expected_checked: false }));
    // 저장 대기분을 먼저 비운다 — 뒤늦은 자동 저장이 체크를 덮지 않게(W10).
    const order = callMock.mock.calls.map((c) => c[0]).filter((c) => c === "flushAll" || c === "todo_toggle");
    expect(order).toEqual(["flushAll", "todo_toggle"]);
    // 열린 노트면 reloadActive — selectNote 는 편집기의 옛 본문 캐시를 남겨 다음 타이핑이 체크를 되돌려 썼다(W10 실앱).
    await waitFor(() => expect(reloadActive).toHaveBeenCalledTimes(1));
    expect(selectNote).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true));
    const reads = () => callMock.mock.calls.filter((c) => c[0] === "dashboard_board").length;
    const before = reads();
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });
});

describe("[대시보드에서 보기]", () => {
  const all = ["brief", "calendar", "timeline", "map", "board"];
  const cal = view("dashboard_calendar", { items: [{ note_id: "rep", title: "a", rrule: "FREQ=WEEKLY" }, { note_id: "c1", title: "b" }] });
  it("picks the tab for the view and the note to point at; a hidden tab means no button", () => {
    expect(dashboardTargetOf(cal, all, () => false)).toEqual({ tab: "calendar", noteId: "c1" });
    expect(dashboardTargetOf(cal, ["board"], () => false)).toBeNull();
    // 반복만 있는 일정·루틴은 시작 날(다른 달)로 가 버린다 — 버튼 없음.
    expect(dashboardTargetOf(view("dashboard_calendar", { items: [{ note_id: "rep", rrule: "FREQ=WEEKLY" }] }), all, () => false)).toBeNull();
    expect(dashboardTargetOf(view("routine_today", { items: [{ note_id: "r1", title: "약", done: false }] }), all, () => false)).toBeNull();
    const board = view("dashboard_board", { columns: [{ notes: [] }, { notes: [{ note_id: "b1" }] }] });
    expect(dashboardTargetOf(board, all, () => false)).toEqual({ tab: "board", noteId: "b1" });
    const q = view("note_query", { notes: [{ note_id: "q1" }] });
    expect(dashboardTargetOf(q, all, () => true)).toEqual({ tab: "map", noteId: "q1" });
    expect(dashboardTargetOf(q, all, () => false)).toEqual({ tab: "timeline", noteId: "q1" });
    expect(dashboardTargetOf(view("tag_counts", { tags: [] }), all, () => false)).toBeNull();
  });
  it("switches tabs and fires a reveal aimed at that tab", async () => {
    useNotesStore.setState({ ensureNoteSummaries: async () => new Map() } as never);
    await openOnDashboard("calendar", "c1");
    expect(useUiStore.getState()).toMatchObject({ homeInnerTab: "calendar", dashboardReveal: { noteId: "c1", tab: "calendar" } });
    expect(useTabsStore.getState().activeTabId).toBe(HOME_TAB_ID);
  });
});

describe("[필터로 열기]·저장", () => {
  const folders = [{ id: "f", name: "여행", parent_id: null }, { id: "p", name: "부모", parent_id: null }, { id: "k", name: "자식", parent_id: "p" }];
  const q = (query: object | undefined, n = 2) => view("note_query", { notes: Array.from({ length: n }, (_, i) => ({ note_id: `n${i}` })), ...(query ? { query } : {}) });
  const of = (query: object | undefined, n?: number) => filterTargetOf(q(query, n), folders, [{ id: "c1", name: "검토" }] as never);

  it("moves exactly the conditions that ran", () => {
    expect(of({ tags: ["여행", "맛집"], status: "c1" })).toMatchObject({ axes: { selectedTags: ["여행", "맛집"], tagMode: "or", statusFilter: ["c1"], folderFilter: null }, name: "검토 · #여행 · #맛집" });
    expect(of({ folder_ids: ["f"] })).toMatchObject({ axes: { folderFilter: "f" }, name: "여행" });
  });
  it("gives nothing when any condition cannot be moved", () => {
    for (const bad of [undefined, {}, { favorite: true, tags: ["a"] }, { year_from: 2024, tags: ["a"] }, { folder_ids: ["f", "p"] }, { folder_ids: ["p"] }, { folder_ids: ["gone"] }, { folder_ids: ["f"], tags: ["a"] }, { folder_ids: ["f"], status: "done" }, { status: "모름" }]) expect(of(bad), JSON.stringify(bad)).toBeNull();
    expect(of({ tags: ["a"], limit: 2 })).toBeNull(); // 사용자가 정한 개수에서 잘렸다
    expect(of({ tags: ["a"], limit: 5 })).not.toBeNull();
  });
  it("opening clears leftovers and shows the note list; a folder condition goes to the board", () => {
    useSearchStore.setState({ filterMode: "chat", query: "옛 검색어", regionFilter: { kind: "none" } } as never);
    openAsFilter(of({ tags: ["여행"] })!);
    expect(useSearchStore.getState()).toMatchObject({ filterMode: "tree", query: "", regionFilter: null, selectedTags: ["여행"], tagMode: "or" });
    useSearchStore.setState({ filterMode: "chat" } as never);
    openAsFilter(of({ folder_ids: ["f"] })!);
    expect(useSearchStore.getState()).toMatchObject({ filterMode: "chat", folderFilter: "f", selectedTags: [] });
    expect(useUiStore.getState().homeInnerTab).toBe("board");
  });
  it("saves the conditions without touching the current filter, with undo; a same-named preset is not overwritten", async () => {
    const other = { id: "x", name: "#여행", axes: { selectedTags: ["다른"] } };
    useSettingsStore.setState({ filterPresets: [other], setFilterPresets: async (p: unknown) => useSettingsStore.setState({ filterPresets: p } as never) } as never);
    useSearchStore.getState().resetAllFilters();
    render(<ChatViewPanel view={q({ tags: ["여행"] })} onOpenNote={() => {}} />);
    act(() => void fireEvent.click(screen.getByTestId("chat-view-save")));
    const list = useSettingsStore.getState().filterPresets;
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual(other);
    expect(list[1].axes).toMatchObject({ selectedTags: ["여행"], tagMode: "or" });
    expect(useSearchStore.getState().selectedTags).toEqual([]);
    fireEvent.click(screen.getByTestId("chat-view-save")); // 방금 저장한 것은 다시 누르면 되돌린다
    expect(useSettingsStore.getState().filterPresets).toEqual([other]);
    expect(screen.getByText(t("search.chat_view_open_filter"))).toBeTruthy();
  });
});
