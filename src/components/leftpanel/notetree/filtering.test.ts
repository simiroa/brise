import { describe, it, expect, vi, afterEach } from "vitest";
import { createMatchesTagRegion } from "./filtering";
import type { NoteSummary } from "../../../lib/commands.gen";

describe("createMatchesTagRegion", () => {
  const dummyNote = (
    tags: string[],
    updatedAt = "2024-01-01T00:00:00Z",
    regionNames: string[] = []
  ): NoteSummary => ({
    id: "n1",
    title: "Test Note",
    year: 1900,
    folder_id: "f1",
    is_favorite: false,
    exported_at: null,
    has_image: false,
    tag_names: tags,
    region: null,
    region_names: regionNames,
    status: null,
    icon: null,
    lat: null,
    lng: null,
    created_at: "2024-01-01T00:00:00Z",
    updated_at: updatedAt,
    month: null,
    day: null,
  });

  it("a note with only 'alpha' passes in 'or' mode and FAILS in 'and' mode when both 'alpha' and 'beta' are selected", () => {
    const noteAlphaOnly = dummyNote(["alpha"]);
    const filterOr = createMatchesTagRegion({
      selectedTags: ["alpha", "beta"],
      tagMode: "or",
      regionFilter: null,
      statusFilter: [],
    });
    const filterAnd = createMatchesTagRegion({
      selectedTags: ["alpha", "beta"],
      tagMode: "and",
      regionFilter: null,
      statusFilter: [],
    });

    expect(filterOr(noteAlphaOnly)).toBe(true);
    expect(filterAnd(noteAlphaOnly)).toBe(false);
  });

  it("a note with both passes in either mode", () => {
    const noteBoth = dummyNote(["alpha", "beta"]);
    const filterOr = createMatchesTagRegion({
      selectedTags: ["alpha", "beta"],
      tagMode: "or",
      regionFilter: null,
      statusFilter: [],
    });
    const filterAnd = createMatchesTagRegion({
      selectedTags: ["alpha", "beta"],
      tagMode: "and",
      regionFilter: null,
      statusFilter: [],
    });

    expect(filterOr(noteBoth)).toBe(true);
    expect(filterAnd(noteBoth)).toBe(true);
  });

  it("omitting the mode behaves as 'or'", () => {
    const noteAlphaOnly = dummyNote(["alpha"]);
    const filterDefault = createMatchesTagRegion({
      selectedTags: ["alpha", "beta"],
      regionFilter: null,
      statusFilter: [],
    });

    expect(filterDefault(noteAlphaOnly)).toBe(true);
  });

  // N2-2: chip region filter must treat waypoints equal to the primary region (owner decision:
  // no "waypoint" label, plain union match) — mirrors note_query's server-side
  // RegionFilterSpec::Eq (n.region OR EXISTS note_regions).
  describe("region axis (primary ∪ waypoints)", () => {
    it("matches a note whose waypoint (not primary) equals the filter name", () => {
      const noteWaypointOnly = dummyNote([], undefined, ["경주"]);
      const filter = createMatchesTagRegion({
        selectedTags: [],
        regionFilter: { kind: "region", name: "경주" },
        statusFilter: [],
      });
      expect(filter(noteWaypointOnly)).toBe(true);
    });

    it("still matches on the primary region when waypoints are empty", () => {
      const noteWithPrimary: NoteSummary = { ...dummyNote([]), region: "서울" };
      const filter = createMatchesTagRegion({
        selectedTags: [],
        regionFilter: { kind: "region", name: "서울" },
        statusFilter: [],
      });
      expect(filter(noteWithPrimary)).toBe(true);
    });

    it("'none' filter excludes a note that only has a waypoint", () => {
      const noteWaypointOnly = dummyNote([], undefined, ["경주"]);
      const filter = createMatchesTagRegion({
        selectedTags: [],
        regionFilter: { kind: "none" },
        statusFilter: [],
      });
      expect(filter(noteWaypointOnly)).toBe(false);
    });

    it("does not match an unrelated waypoint name", () => {
      const noteWaypointOnly = dummyNote([], undefined, ["경주"]);
      const filter = createMatchesTagRegion({
        selectedTags: [],
        regionFilter: { kind: "region", name: "부산" },
        statusFilter: [],
      });
      expect(filter(noteWaypointOnly)).toBe(false);
    });
  });

  // §2.8: date-range chip must also narrow search_notes results — otherwise the filter is
  // silently ignored the instant a keyword query is also active (see filtering.ts doc comment).
  describe("dateRange axis (record axis, updated_at)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("null/omitted dateRange does not filter", () => {
      const filter = createMatchesTagRegion({
        selectedTags: [],
        regionFilter: null,
        statusFilter: [],
        dateRange: null,
      });
      expect(filter(dummyNote([], "2020-01-01T00:00:00Z"))).toBe(true);
    });

    it("excludes a note updated outside the resolved window", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-28T12:00:00.000Z"));
      const filter = createMatchesTagRegion({
        selectedTags: [],
        regionFilter: null,
        statusFilter: [],
        dateRange: "last7",
      });
      // 2026-07-10 is well before the last-7-days window (2026-07-22..2026-07-28).
      expect(filter(dummyNote([], "2026-07-10T00:00:00.000Z"))).toBe(false);
    });

    it("includes a note updated inside the resolved window, inclusive at both ends", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-28T12:00:00.000Z"));
      const filter = createMatchesTagRegion({
        selectedTags: [],
        regionFilter: null,
        statusFilter: [],
        dateRange: "last7",
      });
      expect(filter(dummyNote([], "2026-07-22T00:00:00.000Z"))).toBe(true); // window start
      expect(filter(dummyNote([], "2026-07-28T23:59:59.000Z"))).toBe(true); // window end (today)
    });

    it("ANDs with the tag axis", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-28T12:00:00.000Z"));
      const filter = createMatchesTagRegion({
        selectedTags: ["alpha"],
        regionFilter: null,
        statusFilter: [],
        dateRange: "last7",
      });
      // In range but wrong tag.
      expect(filter(dummyNote(["beta"], "2026-07-25T00:00:00.000Z"))).toBe(false);
      // Right tag but out of range.
      expect(filter(dummyNote(["alpha"], "2026-01-01T00:00:00.000Z"))).toBe(false);
      // Both.
      expect(filter(dummyNote(["alpha"], "2026-07-25T00:00:00.000Z"))).toBe(true);
    });
  });
  // 서버 note_query 의 W1 테스트와 같은 표 — 두 판정이 어긋나면 키워드를 넣는 순간 결과가 바뀐다.
  describe("제외 축(filter-axes W2)", () => {
    const note = (over: Partial<NoteSummary>): NoteSummary => ({ ...dummyNote([]), ...over });
    const base = { selectedTags: [], regionFilter: null, statusFilter: [] };

    it("제외 태그 — 그 태그가 있는 노트만 빠지고 태그 없는 노트는 남는다", () => {
      const f = createMatchesTagRegion({ ...base, excludedTags: ["alpha"] });
      expect(f(note({ tag_names: ["alpha"] }))).toBe(false);
      expect(f(note({ tag_names: ["alpha", "beta"] }))).toBe(false);
      expect(f(note({ tag_names: ["beta"] }))).toBe(true);
      expect(f(note({ tag_names: [] }))).toBe(true);
    });

    it("제외 상태 — 상태 없는 노트는 남는다", () => {
      const f = createMatchesTagRegion({ ...base, excludedStatuses: ["done"] });
      expect(f(note({ status: "done" }))).toBe(false);
      expect(f(note({ status: "in_progress" }))).toBe(true);
      expect(f(note({ status: null }))).toBe(true);
    });

    it("지역 포함·제외는 경유지까지 정확한 여집합", () => {
      const notes = [
        note({ region: "Joseon" }),
        note({ region: null, region_names: ["Joseon"] }),
        note({ region: "France" }),
        note({ region: null }),
      ];
      for (const rf of [{ kind: "region" as const, name: "Joseon" }, { kind: "none" as const }]) {
        const inc = createMatchesTagRegion({ ...base, regionFilter: rf });
        const exc = createMatchesTagRegion({ ...base, regionFilter: { ...rf, exclude: true } });
        for (const n of notes) expect(inc(n)).toBe(!exc(n));
      }
      const notJoseon = createMatchesTagRegion({ ...base, regionFilter: { kind: "region", name: "Joseon", exclude: true } });
      expect(notes.map(notJoseon)).toEqual([false, false, true, true]);
    });

    it("포함과 AND — 태그 alpha 포함 + 상태 done 제외", () => {
      const f = createMatchesTagRegion({ ...base, selectedTags: ["alpha"], excludedStatuses: ["done"] });
      expect(f(note({ tag_names: ["alpha"], status: "done" }))).toBe(false);
      expect(f(note({ tag_names: ["alpha"], status: null }))).toBe(true);
      expect(f(note({ tag_names: [], status: null }))).toBe(false);
    });
  });
  it("직접 지정 기간 — 경계 날짜 포함, 한쪽만도(filter-axes W4)", () => {
    const f = createMatchesTagRegion({ selectedTags: [], regionFilter: null, statusFilter: [], dateRange: { from: "2026-11-01", to: "2026-11-23" } });
    expect(f(dummyNote([], "2026-11-01T00:00:00Z"))).toBe(true);
    expect(f(dummyNote([], "2026-11-23T23:59:59Z"))).toBe(true);
    expect(f(dummyNote([], "2026-10-31T23:59:59Z"))).toBe(false);
    expect(f(dummyNote([], "2026-11-24T00:00:00Z"))).toBe(false);
    const toOnly = createMatchesTagRegion({ selectedTags: [], regionFilter: null, statusFilter: [], dateRange: { to: "2026-11-23" } });
    expect(toOnly(dummyNote([], "2001-01-01T00:00:00Z"))).toBe(true);
  });
});
