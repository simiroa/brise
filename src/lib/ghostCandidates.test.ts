import { describe, expect, it } from "vitest";
import { cleanLines, exampleLines, followUps } from "./ghostCandidates";
import { GHOST_MAX_CHARS } from "./ghostMatch";
import { t } from "../i18n/t";
import type { ChatHistoryItem } from "../plugins/pet/bridge/petChatHistory";

const folders = [{ id: "f1", name: "업무" }];
const ask = (over: Partial<ChatHistoryItem>) => followUps({ role: "assistant", text: "답", ...over } as ChatHistoryItem, folders, []);
const view = (tool: string, data: unknown) => ask({ views: [{ tool, data }] as never });

describe("이어 물을 말", () => {
  it("카드마다 — 실제 이름이 들어간다", () => {
    expect(view("note_query", { query: { tags: ["여행"] }, notes: [{ title: "부산 여행" }] })[0]).toContain("여행");
    expect(view("note_query", { query: { tags: ["여행"], status: "done" }, notes: [{ title: "부산 여행" }] })).toEqual([t("ghost.note_summary", { title: "부산 여행" })]);
    expect(view("note_query", { query: { folder_ids: ["f1"] }, notes: [] })).toEqual([t("ghost.notes_folder", { folder: "업무" })]);
    expect(view("note_query", { notes: [] })).toEqual([]);
    expect(view("dashboard_calendar", { items: [] })[0]).toBe(t("ghost.schedule_next"));
    expect(view("dashboard_board", { columns: [{ status: null, label: "상태 없음" }, { status: "done", label: "완료" }] })[0]).toBe(t("ghost.board_column", { status: "완료" }));
    expect(view("tag_counts", { tags: [{ tag: "여행", count: 3 }] })).toEqual([t("ghost.tag_notes", { tag: "여행" })]);
    expect(view("habit_today", { items: [] })).toEqual([t("ghost.habit_left")]);
    expect(view("routine_today", { items: [] })).toEqual([t("ghost.routine_left")]);
    expect(view("workspace_list", {})).toEqual([]);
  });
  it("양식·쓰기 제안·만들기", () => {
    expect(ask({ text: "```compare\n# 아이패드\n가격: 비쌈\n# 갤럭시 탭\n가격: 쌈\n```" })).toEqual([t("ghost.compare_names", { a: "아이패드", b: "갤럭시 탭" })]);
    expect(ask({ text: "```dates\n2026-12-01 회의\n```" })).toEqual([t("ghost.dates")]);
    expect(ask({ text: "```places\n서울역\n```" })).toEqual([t("ghost.places")]);
    const w = [{ id: "w", tool: "section_update", args: {}, summary: "s" }] as never;
    expect(ask({ plannedWrites: w })[0]).toBe(t("ghost.write_shorter"));
    expect(ask({ plannedWrites: w, writesApplied: { applied: 1, undoToken: "x" } })).toEqual([]);
    expect(ask({ sectionBody: "본문" })[0]).toBe(t("ghost.create_table"));
  });
  it("실패·안내·보고 카드·사용자 글·빈 대화에는 없다", () => {
    const v = [{ tool: "habit_today", data: { items: [] } }] as never;
    for (const over of [{ failed: true }, { capability: "web_off" }, { report: {} as never }, { scheduled: {} as never }, { role: "user" as const }]) expect(ask({ views: v, ...over })).toEqual([]);
    expect(followUps(undefined, folders, [])).toEqual([]);
  });
  it("모델이 낸 다음 질문이 맨 앞 — 카드 문장과 겹치면 하나만, 실패한 답에는 없다", () => {
    const v = [{ tool: "habit_today", data: { items: [] } }] as never;
    expect(ask({ next: "이번 주 여행 일정도 보여줘", views: v })).toEqual(["이번 주 여행 일정도 보여줘", t("ghost.habit_left")]);
    expect(ask({ next: t("ghost.habit_left"), views: v })).toEqual([t("ghost.habit_left")]);
    expect(ask({ next: "두 줄\n질문" })).toEqual([]);
    expect(ask({ next: "이어 묻기", failed: true })).toEqual([]);
  });
  it("긴 이름은 문장에 넣지 않는다", () => {
    expect(view("tag_counts", { tags: [{ tag: "긴".repeat(40), count: 1 }] })).toEqual([]);
  });
});

it("예시는 열 개, 전부 한 줄 상한 안", () => {
  expect(exampleLines()).toHaveLength(10);
  for (const s of exampleLines()) expect([...s].length).toBeLessThanOrEqual(GHOST_MAX_CHARS);
  expect(cleanLines(["가나", "가나", "두\n줄", null, false])).toEqual(["가나"]);
});
