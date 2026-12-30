import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";

const openExternalUrl = vi.fn(async (_u: string) => {});
vi.mock("../../../lib/urls", () => ({ openExternalUrl: (u: string) => openExternalUrl(u) }));

import { ChatMessage } from "./ChatMessage";
import { ChatViewPanel, LazyChatMarkdown, LazyChatSearchToolCard } from "../../../lazySurfaces";

// 마크다운 렌더러는 지연 로드 — 받아 둔 뒤에는 동기로 그려진다(lazyPreload).
beforeAll(async () => {
  await LazyChatMarkdown.preload();
  await ChatViewPanel.preload();
  await LazyChatSearchToolCard.preload();
});
import { chatParts } from "./chatParts";
import { useNotesStore } from "../../../stores/notes";
import { t } from "../../../i18n/t";
import { recurrenceText } from "../../../lib/chatSchedule";

const MD = `# 제목

- 하나
- [x] 끝남

| a | b |
|---|---|
| 1 | 2 |

[웹](https://example.com) [노트](note://n1) [나쁜](javascript:alert(1))

<img src=x onerror=alert(1)> <script>alert(3)</script> <iframe src="https://evil"></iframe> <span data-date="d1" onclick="alert(4)">날짜</span>

\`\`\`js
const x = 1;
\`\`\`

![첨부](attachments/a.png)
`;

describe("ChatMessage", () => {
  beforeEach(() => openExternalUrl.mockClear());

  it("renders assistant markdown without any editor instance and strips unsafe markup", () => {
    const onOpenNote = vi.fn();
    const { container } = render(
      <div>
        {Array.from({ length: 50 }, (_, i) => (
          <ChatMessage key={i} item={{ role: "assistant", text: MD }} text={MD} onOpenNote={onOpenNote} />
        ))}
      </div>,
    );
    expect(container.querySelectorAll(".ProseMirror")).toHaveLength(0);
    const first = container.querySelector(".chat-msg") as HTMLElement;
    expect(first.querySelector("h1")?.textContent).toBe("제목");
    expect(first.querySelector("table")).not.toBeNull();
    const box = first.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
    const html = first.innerHTML;
    expect(html).not.toMatch(/onerror|onclick|<script|<iframe|javascript:/i);
    // 첨부 상대 경로 이미지는 그리지 않고 대체 글자.
    expect(first.querySelector('img[src="attachments/a.png"]')).toBeNull();
    expect(first.querySelector(".brise-code-block-copy")).not.toBeNull();
  });

  it("routes link clicks: note:// in-app, http out, others inert", () => {
    const onOpenNote = vi.fn();
    const { container } = render(
      <ChatMessage item={{ role: "assistant", text: MD }} text={MD} onOpenNote={onOpenNote} />,
    );
    const links = [...container.querySelectorAll("a")];
    fireEvent.click(links.find((a) => a.textContent === "노트")!);
    expect(onOpenNote).toHaveBeenCalledWith("n1");
    fireEvent.click(links.find((a) => a.textContent === "웹")!);
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com");
    fireEvent.click(links.find((a) => a.textContent === "나쁜")!);
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
  });

  it("never auto-loads a remote image — it is a link that opens only on click", () => {
    const md = "![유출](https://evil.example/p.png?q=secret)";
    const { container } = render(<ChatMessage item={{ role: "assistant", text: md }} text={md} onOpenNote={() => {}} />);
    expect(container.querySelector("img")).toBeNull();
    const link = container.querySelector("a.chat-md__remote-image") as HTMLElement;
    expect(link.textContent).toBe("유출");
    expect(openExternalUrl).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(openExternalUrl).toHaveBeenCalledWith("https://evil.example/p.png?q=secret");
  });

  it("user message stays a plain-text bubble", () => {
    const { container } = render(
      <ChatMessage item={{ role: "user", text: "**굵게 아님**" }} text="**굵게 아님**" onOpenNote={() => {}} />,
    );
    expect(container.querySelector(".chat-msg--user")?.textContent).toBe("**굵게 아님**");
    expect(container.querySelector("strong")).toBeNull();
  });

  it("derives parts from legacy fields", () => {
    const parts = chatParts(
      { role: "assistant", text: "x", hits: [{ note_id: "a", title: "A", snippet: "" }], noteId: "n" },
      "x",
    );
    expect(parts.map((p) => p.kind)).toEqual(["text", "evidence", "plan"]);
  });

  it("keeps the turn's chips above a user bubble, read-only, with the delivered prompt as tooltip and a dropped notice", () => {
    const item = {
      role: "user" as const,
      text: "요약해줘\n\n대상: 지금 보고 있는 노트.",
      context: [
        { kind: "preset" as const, label: "요약하기: 2025…" },
        { kind: "image" as const, label: "a.png", state: "dropped" as const },
      ],
    };
    const { getAllByTestId, getByTestId } = render(<ChatMessage item={item} text={item.text} onOpenNote={() => {}} />);
    const chips = getAllByTestId("chat-msg-ctx-chip");
    expect(chips).toHaveLength(2);
    expect(chips[0].getAttribute("title")).toContain("요약해줘");
    expect(chips[1].getAttribute("data-active")).toBe("false");
    expect(getByTestId("chat-msg-ctx-notice").textContent).toMatch(/이미지 1개|1 image|1 image\(s\)|image/);
  });

  it("expanded step line shows what each step really did: tool, query, note titles that open the note", () => {
    const onOpenNote = vi.fn();
    const item = {
      role: "assistant" as const,
      text: "답",
      hits: [{ note_id: "n1", title: "여행", snippet: "" }],
      parts: [
        {
          kind: "step" as const,
          seconds: 3,
          steps: [
            { step: "searching" },
            { step: "read", n: 1, detail: { tool: "search_notes", query: "제주 맛집", ok: true, notes: [{ id: "n1", title: "여행" }] } },
            { step: "done" },
          ],
        },
      ],
    };
    const { getByTestId, getAllByTestId } = render(<ChatMessage item={item} text="답" onOpenNote={onOpenNote} />);
    fireEvent.click(getByTestId("chat-step-summary"));
    expect(getByTestId("chat-step-detail").textContent).toContain("제주 맛집");
    fireEvent.click(getAllByTestId("chat-step-note")[0]);
    expect(onOpenNote).toHaveBeenCalledWith("n1");
  });
});

describe("capability notice parts", () => {
  it("emits a localized text part plus a capability part, and a stale badge part", () => {
    const parts = chatParts({ role: "assistant", text: "서버 템플릿", capability: "realtime" }, "서버 템플릿");
    const text = parts.find((p) => p.kind === "text");
    expect(text && "text" in text && text.text).not.toBe("서버 템플릿");
    expect(parts.some((p) => p.kind === "capability" && p.capability === "realtime")).toBe(true);
    expect(chatParts({ role: "assistant", text: "답", staleKnowledge: true }, "답").some((p) => p.kind === "stale")).toBe(true);
    expect(chatParts({ role: "assistant", text: "답" }, "답").some((p) => p.kind === "stale" || p.kind === "capability")).toBe(false);
  });

  it("falls back to the stored text for an unknown capability kind", () => {
    const parts = chatParts({ role: "assistant", text: "저장 문구", capability: "mystery" }, "저장 문구");
    expect(parts.find((p) => p.kind === "text")).toEqual({ kind: "text", text: "저장 문구" });
  });

  it("renders the answer-anyway chip and calls back with the index", () => {
    const onAnswerAnyway = vi.fn();
    const { getByTestId } = render(
      <ChatMessage item={{ role: "assistant", text: "x", capability: "realtime" }} index={3} text="x" onOpenNote={() => {}} onAnswerAnyway={onAnswerAnyway} />,
    );
    fireEvent.click(getByTestId("chat-cap-answer-anyway"));
    expect(onAnswerAnyway).toHaveBeenCalledWith(3);
  });
});

describe("view chips (W4)", () => {
  const calendar = { tool: "dashboard_calendar", data: { year: 2026, month: 11, items: [
    { note_id: "n1", title: "팀 회의", start: "2026-11-02", end: "2026-11-02", start_time: "10:00", end_time: "11:00", rrule: "FREQ=WEEKLY;BYDAY=MO" },
    { note_id: "n2", title: "치과", start: "2026-11-05", end: "2026-11-05", start_time: null, end_time: null, rrule: null },
  ] } };
  const tags = { tool: "tag_counts", data: { tags: [{ tag: "여행", count: 7 }, { tag: "=수식", count: 2 }] } };

  it("emits one view part with the item's views, none otherwise", () => {
    expect(chatParts({ role: "assistant", text: "답", views: [calendar] }, "답").find((p) => p.kind === "view")).toEqual({ kind: "view", views: [calendar] });
    expect(chatParts({ role: "assistant", text: "답" }, "답").some((p) => p.kind === "view")).toBe(false);
  });

  it("labels chips from the tool's rows (count comes from data, not the reply text) and generic for unknown tools", () => {
    const { getAllByTestId } = render(
      <ChatMessage item={{ role: "assistant", text: "일정은 99건이에요", views: [calendar, tags, { tool: "mystery", data: {} }] }} text="일정은 99건이에요" onOpenNote={() => {}} />,
    );
    expect(getAllByTestId("chat-view-chip").map((c) => c.textContent)).toEqual([t("search.chat_view_dashboard_calendar", { n: 2 }), t("search.chat_view_tag_counts"), t("search.chat_view_generic")]);
    expect(t("search.chat_view_dashboard_calendar", { n: 2 })).toContain("2");
  });

  it("a single view is the main result — it starts open (chat-answer-ui W2); several start collapsed", () => {
    const { queryByTestId } = render(<ChatMessage item={{ role: "assistant", text: "답", views: [calendar, tags] }} text="답" onOpenNote={() => {}} />);
    expect(queryByTestId("chat-view-panel")).toBeNull();
  });

  it("expands schedule rows with date/time/recurrence, opens the note on click, and the chip collapses it", () => {
    const onOpenNote = vi.fn();
    const { getByTestId, queryByTestId, getAllByTestId } = render(
      <ChatMessage item={{ role: "assistant", text: "답", views: [calendar] }} text="답" onOpenNote={onOpenNote} />,
    );
    const rows = getAllByTestId("chat-view-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("팀 회의");
    expect(rows[0].textContent).toContain("11-02 10:00–11:00");
    expect(rows[0].textContent).toContain(recurrenceText("FREQ=WEEKLY;BYDAY=MO") as string);
    fireEvent.click(rows[1]);
    expect(onOpenNote).toHaveBeenCalledWith("n2");
    fireEvent.click(getByTestId("chat-view-chip"));
    expect(queryByTestId("chat-view-panel")).toBeNull();
  });

  it("W6: a view that the answer already shows as note cards stays folded, and status keys read as names", () => {
    const q = { tool: "note_query", data: { notes: [{ note_id: "n1", title: "A", folder: "여행", status: "done" }] } };
    const plain = render(<ChatMessage item={{ role: "assistant", text: "답", views: [q] }} text="답" onOpenNote={() => {}} />);
    expect(plain.getByTestId("chat-view-row").textContent).toContain(t("status.done"));
    plain.unmount();
    const cards = "찾았어요\n\n```notes\nn1\n```";
    expect(render(<ChatMessage item={{ role: "assistant", text: cards, views: [q] }} text={cards} onOpenNote={() => {}} />).queryByTestId("chat-view-panel")).toBeNull();
  });

  it("counts: one row per item — name, a bar scaled to the largest, the exact number", () => {
    const { getByTestId } = render(<ChatMessage item={{ role: "assistant", text: "답", views: [tags] }} text="답" onOpenNote={() => {}} />);
    const rows = [...getByTestId("chat-view-table").querySelectorAll("tr")];
    expect(rows[0].textContent).toBe("여행7");
    expect((rows[0].querySelector(".chat-view__bar") as HTMLElement).style.width).toBe("100%");
    const second = parseFloat((rows[1].querySelector(".chat-view__bar") as HTMLElement).style.width);
    expect(second).toBeGreaterThan(0);
    expect(second).toBeLessThan(100);
  });

  it("groups board columns and lists related notes", () => {
    const board = { tool: "dashboard_board", data: { columns: [{ status: "todo", label: "할 일", notes: [{ note_id: "a", title: "A", unchecked: 1 }] }, { status: "done", label: "완료", notes: [{ note_id: "b", title: "B", unchecked: 0 }] }] } };
    const { getByTestId, getAllByTestId } = render(<ChatMessage item={{ role: "assistant", text: "답", views: [board] }} text="답" onOpenNote={() => {}} />);
    expect(getByTestId("chat-view-chip").textContent).toBe(t("search.chat_view_dashboard_board", { n: 2 }));
    expect(getByTestId("chat-view-panel").textContent).toContain("할 일");
    expect(getAllByTestId("chat-view-row")).toHaveLength(2);
  });

  it("habit_today: 횟수형은 \"5/8잔\" 로 읽힌다", () => {
    const habits = { tool: "habit_today", data: { items: [
      { habit_id: "h1", title: "물", icon: "💧", done: false, due_today: true, goal: "하루 8잔 이상", goal_done: 0, streak: 0, lifetime_rate: null, remind_at: null, ends_on: null, count: 5, count_target: 8, count_dir: "min", count_unit: "잔" },
    ] } };
    const { getAllByTestId } = render(<ChatMessage item={{ role: "assistant", text: "답", views: [habits] }} text="답" onOpenNote={() => {}} />);
    const row = getAllByTestId("chat-view-row")[0];
    expect(row.textContent).toContain("5/8잔");
    expect(row.textContent).toContain("하루 8잔 이상");
    expect(row.textContent).not.toContain(t("search.chat_view_habit_progress", { goal: "하루 8잔 이상", done: 0 }));
  });

  it("habit_today: 칩은 건수, 패널은 아이콘+제목·남음·목표 진행(\"주 3회 중 2\"), 체크한 건 ✓", () => {
    const habits = { tool: "habit_today", data: { items: [
      { habit_id: "h1", title: "운동", icon: "🏃", done: false, due_today: true, goal: "주 3회", goal_done: 2, streak: 1, lifetime_rate: 0.5, remind_at: "21:00", ends_on: null },
      { habit_id: "h2", title: "독서", icon: null, done: true, due_today: true, goal: null, goal_done: 0, streak: 4, lifetime_rate: null, remind_at: null, ends_on: null },
    ] } };
    const { getByTestId, getAllByTestId } = render(<ChatMessage item={{ role: "assistant", text: "답", views: [habits] }} text="답" onOpenNote={() => {}} />);
    expect(getByTestId("chat-view-chip").textContent).toBe(t("search.chat_view_habit_today", { n: 2 }));
    const rows = getAllByTestId("chat-view-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("🏃 운동");
    expect(rows[0].textContent).toContain(t("search.chat_view_habit_owed"));
    expect(rows[0].textContent).toContain(t("search.chat_view_habit_progress", { goal: "주 3회", done: 2 }));
    expect(rows[1].textContent).toContain("독서");
    expect(rows[1].textContent).not.toContain(t("search.chat_view_habit_owed"));
    expect(rows[1].querySelector("svg")).toBeTruthy(); // ✓
  });
});

describe("근거 카드와 노트 카드(chat-answer-ui W5)", () => {
  const hits = [
    { note_id: "n1", title: "부산 여행", snippet: "s1" },
    { note_id: "n2", title: "제주 여행", snippet: "s2" },
  ];
  const summary = (id: string) => ({ id, title: id, folder_id: "f", status: null, year: 0 });
  const show = (known: string[], text: string) => {
    useNotesStore.setState({ folders: [], ensureNoteSummaries: async (ids: string[]) => new Map(ids.filter((i) => known.includes(i)).map((i) => [i, summary(i)])) } as never);
    return render(<ChatMessage item={{ role: "assistant", text, hits }} text={text} onOpenNote={() => {}} />);
  };
  // 노트 카드가 있는 답의 근거는 한 줄로 접힌다(W7) — 펼쳐서 센다.
  const evidence = (root: HTMLElement) => {
    const fold = root.querySelector("[data-testid=chat-evidence-fold][aria-expanded=false]");
    if (fold) fireEvent.click(fold);
    return rowsOf(root);
  };
  const rowsOf = (root: HTMLElement) => [...root.querySelectorAll("[data-testid=chat-search-tool-card] .chat-row__title")].map((e) => e.textContent);

  it("drops only the hits already shown as note cards", async () => {
    const { container } = show(["n1", "n2"], "찾았어요\n\n```notes\n부산 여행\n```");
    await waitFor(() => expect(evidence(container)).toEqual(["제주 여행"]));
  });

  it("drops the whole evidence card when every hit is a card, but keeps evidence whose card cannot open", async () => {
    const all = show(["n1", "n2"], "```notes\nn1\nn2\n```");
    await waitFor(() => expect(evidence(all.container)).toEqual([]));
    all.unmount();
    const gone = show(["n2"], "```notes\nn1\nn2\n```");
    await waitFor(() => expect(evidence(gone.container)).toEqual(["부산 여행"]));
  });

  it("no note card → evidence untouched", () => {
    expect(evidence(show([], "그냥 글").container)).toEqual(["부산 여행", "제주 여행"]);
  });
});
