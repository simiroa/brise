import { describe, expect, it } from "vitest";
import fixtures from "./liveView.fixtures.json";
import { liveViewFence, liveViewSource } from "./liveView";
import type { PetChatView } from "./commands.gen";

const folders = [{ id: "70b9fd89-2482-4a26-ad7b-1375b0895d2b", name: "업무" }];
const statuses = [{ id: "3f2a9c10-0000-4000-8000-000000000000", name: "검토 중", position: 0 }] as never;
const src = (tool: string, data: unknown) => liveViewSource({ tool, data } as PetChatView, folders, statuses);
const q = (query: unknown) => src("note_query", { notes: [], query });

describe("챗 보기 → 펜스 글", () => {
  it("노트 목록 조건을 사람이 읽는 줄로", () => {
    expect(q({ tags: ["여행"], status: "in_progress" })).toMatch(/^title: .+ · #여행\nview: notes\nstatus: in_progress\ntags: 여행$/);
    expect(q({ folder_ids: [folders[0].id], year_from: 2020, year_to: 2024, favorite: true, limit: 20 })).toBe(`title: 업무 · 2020~2024\nview: notes\nfolder: 업무 (${folders[0].id})\nfavorite: yes\nyear: 2020~2024\nlimit: 20`);
    expect(q({ status: "3f2a9c10-0000-4000-8000-000000000000", year_from: 2024, year_to: 2024 })).toBe("title: 검토 중 · 2024\nview: notes\nstatus: 검토 중 (3f2a9c10-0000-4000-8000-000000000000)\nyear: 2024");
    expect(q({ year_to: 1900 })).toContain("year: ~1900");
    expect(q({})).toBe("view: notes");
  });
  it("온전히 다시 읽을 수 없으면 버튼이 없다(null)", () => {
    expect(src("note_query", { notes: [] })).toBeNull(); // 조건이 깎여 실리지 않은 답
    expect(q({ folder_ids: ["gone"] })).toBeNull();
    expect(q({ status: "unknown" })).toBeNull();
    expect(q({ tags: ["가,나"] })).toBeNull();
    for (const tool of ["note_related", "collected_recent", "folder_list_meta", "workspace_list", "search_notes"]) expect(src(tool, {})).toBeNull();
    expect(src("dashboard_calendar", { items: [] })).toBeNull();
  });
  it("달력 보기는 그 달의 절대 기간, 나머지는 종류만", () => {
    expect(src("dashboard_calendar", { year: 2024, month: 2, items: [] })).toBe("view: schedule\nrange: 2024-02-01~2024-02-29");
    expect(src("dashboard_calendar", { year: 2026, month: 12 })).toBe("view: schedule\nrange: 2026-12-01~2026-12-31");
    expect([src("dashboard_board", {}), src("tag_counts", {}), src("habit_today", {}), src("routine_today", {})]).toEqual(["view: board", "view: tags", "view: habits", "view: routines"]);
  });
  it("만든 글은 Rust 파서의 표본에 있는 모양이다", () => {
    // 표본(fixtures.valid)은 repo/live_view.rs 테스트가 실제로 파싱한다 — 여기서는 같은 칸만 쓰는지 본다.
    const keys = new Set(fixtures.valid.flatMap((f) => f.split(/\r?\n/).filter(Boolean).map((l) => l.split(":")[0].trim())));
    for (const s of [q({ tags: ["여행"], status: "done", folder_ids: [folders[0].id], favorite: true, year_from: 1, limit: 3 }), src("dashboard_calendar", { year: 2026, month: 1 })])
      for (const l of s!.split("\n")) expect(keys.has(l.split(":")[0])).toBe(true);
  });
  it("본문에 넣을 펜스", () => {
    expect(liveViewFence("view: tags")).toBe("```brise-view\nview: tags\n```");
  });
});
