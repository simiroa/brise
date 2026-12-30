import { describe, it, expect, beforeEach } from "vitest";
import {
  applyHistory,
  parsePetMessageMeta,
  rememberChatExtras,
  resetChatExtrasCache,
  visibleChatText,
  type ChatHistoryItem,
} from "./petChatHistory";
import type { PetMessage } from "../../../lib/commands.gen";

const hits = [{ note_id: "n1", title: "Alpha", snippet: "snippet" }];

function msg(role: "user" | "assistant", text: string, created_at: string): PetMessage {
  return { role, text, created_at };
}

function extra(
  role: "user" | "assistant",
  text: string,
  createdAt: string,
  rest: Partial<ChatHistoryItem> = {},
): ChatHistoryItem {
  return { role, text, createdAt, ...rest };
}

describe("applyHistory", () => {
  beforeEach(() => {
    resetChatExtrasCache();
  });

  it("keeps the section chip's done state across a refetch and forgets it once undone", () => {
    const done = { noteId: "n1", sectionId: "s1" };
    rememberChatExtras({ role: "assistant", text: "답", createdAt: "t2", sectionInserted: true, sectionDone: done });
    const msgs = [msg("user", "q", "t1"), msg("assistant", "답", "t2")];
    expect(applyHistory(msgs, [])[1].sectionDone).toEqual(done);
    rememberChatExtras({ role: "assistant", text: "답", createdAt: "t2", sectionInserted: false, sectionDone: undefined });
    expect(applyHistory(msgs, [])[1].sectionDone).toBeUndefined();
  });

  it("keeps search hits and plan chips when history timestamps differ", () => {
    const extras: ChatHistoryItem[] = [
      extra("user", "찾아줘", "client-u"),
      extra("assistant", "찾았어요", "client-a", {
        hits,
        planKind: "prune_plan",
        planId: "p1",
        visionStatus: "fallback_text",
        imagePreview: "blob:preview",
        attaches: [{ name: "shot.png", kind: "image", previewUrl: "blob:preview" }],
      }),
    ];
    const messages = [
      msg("user", "찾아줘", "server-u"),
      msg("assistant", "찾았어요", "server-a"),
    ];
    const out = applyHistory(messages, extras);
    expect(out).toHaveLength(2);
    expect(out[0].createdAt).toBe("server-u");
    expect(out[0].persisted).toBe(true);
    expect(out[1].hits).toEqual(hits);
    expect(out[1].planKind).toBe("prune_plan");
    expect(out[1].planId).toBe("p1");
    expect(out[1].visionStatus).toBe("fallback_text");
    expect(out[1].imagePreview).toBe("blob:preview");
    expect(out[1].attaches?.[0]?.name).toBe("shot.png");
    expect(out[1].createdAt).toBe("server-a");
  });

  it("prefers createdAt over end-alignment", () => {
    const extras: ChatHistoryItem[] = [
      extra("assistant", "old", "t-old", { hits: [{ note_id: "old", title: "Old", snippet: "o" }] }),
      extra("assistant", "new", "t-new", { hits }),
    ];
    const messages = [
      msg("assistant", "old", "t-old"),
      msg("assistant", "new", "t-new"),
    ];
    const out = applyHistory(messages, extras);
    expect(out[0].hits?.[0]?.note_id).toBe("old");
    expect(out[1].hits).toEqual(hits);
  });

  it("does not steal older extras when history grows with new text", () => {
    const extras: ChatHistoryItem[] = [
      extra("user", "first", "client-u"),
      extra("assistant", "ok", "client-a", { hits }),
    ];
    const messages = [
      msg("user", "first", "server-u"),
      msg("assistant", "ok", "server-a"),
      msg("user", "from pet", "server-u2"),
      msg("assistant", "later", "server-a2"),
    ];
    const out = applyHistory(messages, extras);
    expect(out[1].hits).toEqual(hits);
    expect(out[3].hits).toBeUndefined();
  });

  it("never attaches another session's saved rows — same text or last position (chat-answer-ui W7)", () => {
    const views = [{ tool: "tag_counts", data: {} }];
    const plannedWrites = [{ id: "w1", tool: "note_create", args: {}, summary: "새 노트" }] as unknown as ChatHistoryItem["plannedWrites"];
    const sessionA: ChatHistoryItem[] = [
      extra("user", "할 일 보여줘", "a-u", { persisted: true }),
      extra("assistant", "정리했어요", "a-a", { persisted: true, views, plannedWrites }),
      extra("assistant", "또 있어요", "a-b", { persisted: true, views }),
    ];
    const out = applyHistory([msg("user", "할 일 보여줘", "b-u"), msg("assistant", "정리했어요", "b-a"), msg("assistant", "다른 답", "b-b")], sessionA);
    for (const row of out) expect([row.views, row.plannedWrites]).toEqual([undefined, undefined]);
    // 캐시에도 남지 않는다.
    expect(applyHistory([msg("assistant", "정리했어요", "b-a")])[0].views).toBeUndefined();
  });

  it("still joins a just-sent local row (not saved yet) with its server stamp", () => {
    const attaches = [{ name: "shot.png", kind: "image" as const, previewUrl: "blob:x" }];
    const out = applyHistory(
      [msg("user", "전", "t0"), msg("assistant", "전 답", "t1"), msg("user", "이 그림", "t2")],
      [extra("user", "전", "t0", { persisted: true }), extra("assistant", "전 답", "t1", { persisted: true, hits }), extra("user", "이 그림", "client", { attaches })],
    );
    expect(out[1].hits).toEqual(hits);
    expect(out[2].attaches).toEqual(attaches);
  });

  it("restores extras from the session cache after remount (no extras arg)", () => {
    rememberChatExtras(
      extra("assistant", "찾았어요", "server-a", { hits, planKind: "fill_note", planId: "p2" }),
    );
    const out = applyHistory([
      msg("user", "찾아줘", "server-u"),
      msg("assistant", "찾았어요", "server-a"),
    ]);
    expect(out[1].hits).toEqual(hits);
    expect(out[1].planKind).toBe("fill_note");
    expect(out[1].planId).toBe("p2");
  });

  it("parses server meta into chips and lets it win over the session cache", () => {
    rememberChatExtras(
      extra("assistant", "정리할까요?", "server-a", {
        planKind: "fill_note",
        planId: "cached",
        hits: [{ note_id: "old", title: "Old", snippet: "o" }],
      }),
    );
    const messages: PetMessage[] = [
      msg("user", "이 노트 설명", "server-u"),
      {
        role: "assistant",
        text: "정리할까요?",
        created_at: "server-a",
        meta: JSON.stringify({
          plan_kind: "prune_plan",
          plan_id: "plan-9",
          note_id: "n9",
          note_title: "대상",
          hits: [{ note_id: "n1", title: "Alpha", snippet: "snippet" }],
          vision_status: "fallback_text",
          failed: true,
        }),
      },
      {
        role: "user",
        text: "LONG PROMPT",
        created_at: "server-u2",
        meta: JSON.stringify({ display_text: "이 노트 설명" }),
      },
    ];
    const out = applyHistory(messages);
    expect(out[1].planKind).toBe("prune_plan");
    expect(out[1].planId).toBe("plan-9");
    expect(out[1].noteId).toBe("n9");
    expect(out[1].noteTitle).toBe("대상");
    expect(out[1].hits).toEqual(hits);
    expect(out[1].visionStatus).toBe("fallback_text");
    expect(out[1].failed).toBe(true);
    expect(out[2].displayText).toBe("이 노트 설명");
  });

  it("restores section_title from server meta", () => {
    const messages: PetMessage[] = [
      {
        role: "assistant",
        text: "요청을 구체화했습니다.",
        created_at: "server-s",
        meta: JSON.stringify({ section_title: "업무일지 템플릿" }),
      },
    ];
    const out = applyHistory(messages);
    expect(out[0].sectionTitle).toBe("업무일지 템플릿");
  });

  it("restores action from server meta", () => {
    const messages: PetMessage[] = [
      {
        role: "assistant",
        text: "검색 결과입니다.",
        created_at: "server-s",
        meta: JSON.stringify({ action: "search", hits }),
      },
    ];
    const out = applyHistory(messages);
    expect(out[0].action).toBe("search");
    expect(out[0].hits).toEqual(hits);
  });
});

describe("visibleChatText", () => {
  it("prefers displayText, then a known preset name", () => {
    const presets = [{ name: "이 노트 설명", prompt: "LONG PROMPT" }];
    expect(visibleChatText({ role: "user", text: "LONG PROMPT", displayText: "표시" }, presets)).toBe(
      "표시",
    );
    expect(visibleChatText({ role: "user", text: "LONG PROMPT" }, presets)).toBe("이 노트 설명");
    expect(visibleChatText({ role: "user", text: "그냥 질문" }, presets)).toBe("그냥 질문");
    expect(visibleChatText({ role: "assistant", text: "LONG PROMPT" }, presets)).toBe("LONG PROMPT");
  });
});

describe("parsePetMessageMeta web_sources", () => {
  it("restores web sources and drops entries without a url", () => {
    const meta = JSON.stringify({ web_sources: [{ title: "기사", url: "https://news.test/a" }, { title: "x" }] });
    expect(parsePetMessageMeta(meta).webSources).toEqual([{ title: "기사", url: "https://news.test/a" }]);
  });
});

describe("parsePetMessageMeta capability", () => {
  it("restores capability and stale_knowledge", () => {
    expect(parsePetMessageMeta(JSON.stringify({ action: "need_capability", capability: "realtime" }))).toMatchObject({ action: "need_capability", capability: "realtime" });
    expect(parsePetMessageMeta(JSON.stringify({ stale_knowledge: true })).staleKnowledge).toBe(true);
    expect(parsePetMessageMeta(JSON.stringify({ stale_knowledge: "yes" })).staleKnowledge).toBeUndefined();
    expect(parsePetMessageMeta(JSON.stringify({ next: "이번 주 일정도 보여줘" })).next).toBe("이번 주 일정도 보여줘"); // W13
    expect(parsePetMessageMeta(JSON.stringify({ next: 3 })).next).toBeUndefined();
  });
});

describe("parsePetMessageMeta views", () => {
  it("restores views and views_truncated, drops malformed entries", () => {
    const meta = JSON.stringify({
      views: [{ tool: "tag_counts", data: { tags: [{ tag: "a", count: 1 }] } }, { tool: "x" }, { data: {} }, "junk"],
      views_truncated: true,
    });
    const out = parsePetMessageMeta(meta);
    expect(out.views).toEqual([{ tool: "tag_counts", data: { tags: [{ tag: "a", count: 1 }] } }]);
    expect(out.viewsTruncated).toBe(true);
    expect(parsePetMessageMeta(JSON.stringify({ views: "nope" })).views).toBeUndefined();
  });
});

describe("parsePetMessageMeta create card (chat-answer-ui W7)", () => {
  it("restores the body and the inserted record — or the outline when the body did not fit", () => {
    const out = parsePetMessageMeta(JSON.stringify({ action: "create_section", section_title: "계획", section_body: "## 준비\n- 표", section_done: { note_id: "n1", section_id: "s1", new_note: false } }));
    expect(out).toMatchObject({ sectionTitle: "계획", sectionBody: "## 준비\n- 표", sectionInserted: true, sectionDone: { noteId: "n1", sectionId: "s1" } });
    const cut = parsePetMessageMeta(JSON.stringify({ action: "create_section", section_title: "계획", section_outline: ["준비", 3] }));
    expect([cut.sectionBody, cut.sectionOutline, cut.sectionDone]).toEqual([undefined, ["준비"], undefined]);
  });
});

describe("parsePetMessageMeta writes_applied / from_web (PLAN-2026-11-17 C1·C3)", () => {
  it("restores the persisted apply record and the outside-text badge", () => {
    const out = parsePetMessageMeta(JSON.stringify({ writes_applied: { applied: 2, undo_token: "chat-plan:x" }, from_web: true }));
    expect(out.writesApplied).toEqual({ applied: 2, undoToken: "chat-plan:x" });
    expect(out.fromWeb).toBe(true);
  });
  it("ignores a malformed apply record", () => {
    const out = parsePetMessageMeta(JSON.stringify({ writes_applied: { applied: "2" } }));
    expect(out.writesApplied).toBeUndefined();
    expect(out.fromWeb).toBeUndefined();
  });
});
