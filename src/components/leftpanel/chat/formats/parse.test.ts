import { describe, expect, it } from "vitest";
import { parseDatesBlock, parseKoRecurrence, parseDiagramBlock, parsePlacesBlock, tableToMatrix } from "./parse";

describe("answer format parsers (W8)", () => {
  it("diagram: the AI text grammar with 2+ nodes parses; a lone line or a dangling edge does not", () => {
    expect(parseDiagramBlock("사업\n  고객\n    -> 가격: 결정함\n  가격\n")?.nodes.length).toBe(3);
    expect(parseDiagramBlock("혼자")).toBeNull();
    expect(parseDiagramBlock("a\n  b\n    -> 없는 대상")).toBeNull();
    expect(parseDiagramBlock("")).toBeNull();
  });

  it("places: `이름 | 메모` lines, bullets tolerated, capped at 8, empty → null", () => {
    expect(parsePlacesBlock("성산일출봉 | 일출\n- 우도\n\n")).toEqual([{ name: "성산일출봉", memo: "일출" }, { name: "우도" }]);
    expect(parsePlacesBlock(Array.from({ length: 12 }, (_, i) => `장소${i}`).join("\n"))?.length).toBe(8);
    expect(parsePlacesBlock("  \n")).toBeNull();
  });

  it("dates: strict YYYY-MM-DD that really exist; one bad line voids the block", () => {
    expect(parseDatesBlock("2026-11-05 | 치과\n2026-12-1")).toEqual([
      { year: 2026, month: 11, day: 5, title: "치과" },
      { year: 2026, month: 12, day: 1 },
    ]);
    expect(parseDatesBlock("2026-02-30 | 없는 날")).toBeNull();
    expect(parseDatesBlock("내일 | 치과")).toBeNull();
    expect(parseDatesBlock("")).toBeNull();
  });

  it("dates: optional time range, 반복 and 알림 columns (old two-column lines still read)", () => {
    expect(parseDatesBlock("2026-11-05 14:00-15:30 | 치과 | 알림\n2026-11-09 9:00 | 팀 회의 | 매주 월수 | 알림\n2026-11-10 | 운동 | 매일")).toEqual([
      { year: 2026, month: 11, day: 5, title: "치과", startTime: "14:00", endTime: "15:30", remind: true },
      { year: 2026, month: 11, day: 9, title: "팀 회의", startTime: "09:00", rrule: "FREQ=WEEKLY;BYDAY=MO,WE", remind: true },
      { year: 2026, month: 11, day: 10, title: "운동", rrule: "FREQ=DAILY" },
    ]);
    // 알림 한 칸뿐이면 제목이다. 시각이 틀리면 블록 전체를 믿지 않는다.
    expect(parseDatesBlock("2026-11-05 | 알림")).toEqual([{ year: 2026, month: 11, day: 5, title: "알림" }]);
    expect(parseDatesBlock("2026-11-05 25:00 | x")).toBeNull();
    expect(parseKoRecurrence("매주 월요일")).toBe("FREQ=WEEKLY;BYDAY=MO");
    expect(parseKoRecurrence("매월")).toBe("FREQ=MONTHLY");
    expect(parseKoRecurrence("매주")).toBeNull();
  });

  it("table: needs a header and at least one more row with 2+ columns", () => {
    expect(tableToMatrix([["a", "b"], ["1", "2"]])).toEqual([["a", "b"], ["1", "2"]]);
    expect(tableToMatrix([["a", "b"]])).toBeNull();
    expect(tableToMatrix([["a"], ["1"]])).toBeNull();
  });
});
