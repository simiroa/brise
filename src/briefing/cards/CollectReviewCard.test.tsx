import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("../../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(() => Promise.resolve()) }));

import type { CollectedNote } from "../../lib/commands.gen";
import { requestOpenNoteInMain } from "../../lib/openNoteInMain";
import { useSettingsStore } from "../../stores/settings";
import { resetNowStores } from "../hooks/useNow";
import type { RecentCollect } from "../hooks/useBriefingData";
import { CollectReviewCard } from "./CollectReviewCard";

const note = (id: string, over: Partial<CollectedNote> = {}): CollectedNote => ({
  note_id: id,
  title: `제목 ${id}`,
  excerpt: null,
  source_id: "s1",
  source_name: "RSS 하나",
  source_kind: "rss",
  collected_at: new Date(Date.now() - 12 * 60_000).toISOString(),
  tags: [],
  ...over,
});
const data = (items: CollectedNote[], newCount = items.length): RecentCollect => ({ items, newCount, hasSources: true, allHidden: false });

describe("CollectReviewCard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 4, 15, 0, 0));
    resetNowStores();
    useSettingsStore.setState({ uiLang: "en" } as never);
    vi.mocked(requestOpenNoteInMain).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetNowStores();
  });

  it("행 = 제목 · 출처 이름 · 상대 시각, 누르면 본 창에서 노트를 연다", () => {
    const items = [note("a", { collected_at: new Date(Date.now() - 12 * 60_000).toISOString() }), note("b", { source_name: null })];
    render(<CollectReviewCard status="ready" data={data(items)} />);
    const rows = screen.getAllByTestId("brf-collect-review-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("제목 a");
    expect(rows[0].textContent).toContain("RSS 하나");
    expect(rows[0].textContent).toContain("12 minutes ago");
    expect(rows[1].textContent).not.toContain("RSS");
    fireEvent.click(rows[0].querySelector("button")!);
    expect(requestOpenNoteInMain).toHaveBeenCalledWith("a");
  });

  it("새 항목이 없거나(소스 없음·전부 숨김 포함) 로딩·오류면 칸이 없다", () => {
    const cases: ["ready" | "loading" | "error", RecentCollect | null][] = [
      ["ready", data([], 0)],
      ["ready", { items: [], newCount: 0, hasSources: false, allHidden: false }],
      ["ready", { items: [], newCount: 0, hasSources: true, allHidden: true }],
      ["ready", null],
      ["loading", data([note("a")])],
      ["error", null],
    ];
    for (const [status, d] of cases) {
      const { unmount } = render(<CollectReviewCard status={status} data={d} />);
      expect(screen.queryByTestId("brf-collect-review")).toBeNull();
      unmount();
    }
  });
});
