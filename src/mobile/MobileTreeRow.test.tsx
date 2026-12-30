import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { NoteSummary } from "../lib/commands.gen";
import { MobileTreeRow } from "./MobileTreeRow";

const note = (over: Partial<NoteSummary> = {}): NoteSummary => ({
  id: "n1", folder_id: "f1", title: "아주 아주 긴 제목이 들어가도 날짜 자리를 침범하지 않는다", year: 2026, is_favorite: false,
  exported_at: null, has_image: false, tag_names: [], region: null, status: null, icon: null, lat: null, lng: null,
  created_at: "2020-01-01T09:00:00.000Z", updated_at: "2020-01-01T09:00:00.000Z", month: null, day: null, ...over,
});
const noop = vi.fn();
const base = {
  searchQuery: "", favoriteCount: 0, favoritesOpen: false, inboxCount: 0, inboxOpen: false, selectionActive: false, selected: false,
  folderNameById: new Map([["f1", "여행"]]), onToggleFavorites: noop, onToggleInbox: noop, onToggleFolder: noop, onOpenTrash: noop,
  onOpenArchive: noop, onOpenNote: noop, onToggleSelect: noop, onLongPressNote: noop, onLongPressFolder: noop, onAddFolder: noop,
};

describe("MobileTreeRow 노트 행", () => {
  it("폴더 아래 노트: 제목 한 줄 + 오른쪽 끝 날짜(아래 줄 없음) — 날짜는 time 요소·접근성 이름을 가진다", () => {
    const { container } = render(<MobileTreeRow {...base} row={{ kind: "note", note: note(), indented: true }} />);
    expect(container.querySelectorAll(".mobile-tree-row-meta").length).toBe(0);
    const t = container.querySelector("time.mobile-tree-row-count") as HTMLTimeElement;
    expect(t.dateTime).toBe("2020-01-01T09:00:00.000Z");
    expect(t.textContent).toMatch(/2020/);
    expect(t.getAttribute("aria-label")).toMatch(/2020/);
    // 날짜가 행의 마지막 자식 = 폴더 행의 개수와 같은 오른쪽 끝
    expect(container.querySelector('[role="button"]')!.lastElementChild).toBe(t);
  });

  it("폴더 밖 목록(검색·즐겨찾기): 폴더 이름은 아래 줄에 남고 날짜는 여전히 오른쪽", () => {
    const { container } = render(<MobileTreeRow {...base} row={{ kind: "note", note: note({ snippet: "조각" }), indented: false }} />);
    expect(screen.getByText("여행")).toBeTruthy();
    expect(screen.getByText("조각")).toBeTruthy();
    expect(container.querySelector("time.mobile-tree-row-count")).toBeTruthy();
  });

  it("날짜를 못 읽으면 time 을 그리지 않는다", () => {
    const { container } = render(<MobileTreeRow {...base} row={{ kind: "note", note: note({ updated_at: "x" }), indented: true }} />);
    expect(container.querySelector("time")).toBeNull();
  });
});
