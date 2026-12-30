import { describe, expect, it } from "vitest";
import { compareToMatrix, parseCompareBlock, parseDatesBlock, parseKoRecurrence, parseDiagramBlock, parseNotesBlock, parsePlacesBlock, readCompareBlock, resolveNoteRefs, tableToMatrix } from "./parse";
import { turnNotes } from "./turnContext";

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

  it("compare: `# 항목` + `속성: 값` / ± / summary lines; order is the ranking", () => {
    const items = parseCompareBlock("# 1. 아이패드\n태블릿의 기준\n가격: 80만원\n무게：460g\n+ 앱이 많다\n- 비싸다\n\n# 2. 갤럭시 탭\n* 가격: 70만원\n- 무겁다");
    expect(items).toEqual([
      { name: "1. 아이패드", summary: "태블릿의 기준", attrs: [{ key: "가격", value: "80만원" }, { key: "무게", value: "460g" }], pros: ["앱이 많다"], cons: ["비싸다"] },
      { name: "2. 갤럭시 탭", attrs: [{ key: "가격", value: "70만원" }], pros: [], cons: ["무겁다"] },
    ]);
  });

  it("compare: an empty item or no items voids the block (a title heading above deeper items does not)", () => {
    expect(parseCompareBlock("# a\n# b\n+ x")).toBeNull();
    expect(parseCompareBlock("# a\n+ x\n# b")).toBeNull();
    expect(parseCompareBlock("")).toBeNull();
    expect(readCompareBlock("# 노션과 옵시디언\n## 노션\n가격: 유료\n## 옵시디언\n가격: 무료")).toMatchObject({ intro: "노션과 옵시디언", items: [{ name: "노션" }, { name: "옵시디언" }] });
  });

  // W5-1 — `-` 는 블록 전체를 보고 가른다.
  it("compare W5: `- 키: 값` is an attribute unless the block also uses `+`", () => {
    expect(parseCompareBlock("# A\n- 가격: 80만원\n- 무게: 500g\n# B\n- 가격: 70만원")).toEqual([
      { name: "A", attrs: [{ key: "가격", value: "80만원" }, { key: "무게", value: "500g" }], pros: [], cons: [] },
      { name: "B", attrs: [{ key: "가격", value: "70만원" }], pros: [], cons: [] },
    ]);
    // `+` 가 있는 블록의 `-` 는 단점 — 콜론이 있어도. 다른 항목의 `+` 도 센다.
    expect(parseCompareBlock("# A\n+ 빠름\n- 가격: 비쌈")?.[0]).toMatchObject({ attrs: [], pros: ["빠름"], cons: ["가격: 비쌈"] });
    expect(parseCompareBlock("# A\n- 가격: 비쌈\n# B\n+ 빠름")?.[0]).toMatchObject({ attrs: [], cons: ["가격: 비쌈"] });
    // 콜론 없는 `-` 는 여전히 단점.
    expect(parseCompareBlock("# A\n- 무겁다")?.[0].cons).toEqual(["무겁다"]);
  });

  it("compare W5: rules, negative numbers, URLs and times are not cons or attributes", () => {
    expect(parseCompareBlock("# A\n가격: 1\n---\n# B\n가격: 2\n***")?.map((i) => [i.cons, i.summary])).toEqual([[[], undefined], [[], undefined]]);
    expect(parseCompareBlock("# A\n온도: -5도\n-5도까지 견딤")?.[0]).toEqual({ name: "A", summary: "-5도까지 견딤", attrs: [{ key: "온도", value: "-5도" }], pros: [], cons: [] });
    const url = parseCompareBlock("# A\nhttps://a.com\n참고 https://b.com\n링크: https://c.com\n오전 9:30 출발\n시간: 9:30")!;
    expect(url[0].attrs).toEqual([{ key: "링크", value: "https://c.com" }, { key: "시간", value: "9:30" }]);
    expect(url[0].summary).toBe("https://a.com 참고 https://b.com 오전 9:30 출발");
  });

  it("compare W5: bold keys and names lose only their wrapping", () => {
    expect(parseCompareBlock("# **A**\n**가격**: 80만원\n**무게:** 5g\n- **색**: 빨강\n**특징: 가볍다**\n크기: **작다** 아주")?.[0]).toEqual({
      name: "A",
      attrs: [{ key: "가격", value: "80만원" }, { key: "무게", value: "5g" }, { key: "색", value: "빨강" }, { key: "특징", value: "가볍다" }, { key: "크기", value: "**작다** 아주" }],
      pros: [],
      cons: [],
    });
  });

  // W5-5 — 관대함.
  it("compare W5: a lead-in line becomes the intro, not a void", () => {
    expect(readCompareBlock("아래는 비교입니다\n# A\n가격: 1")).toMatchObject({ intro: "아래는 비교입니다", items: [{ name: "A" }] });
    expect(readCompareBlock("아래는 비교입니다")).toBeNull();
  });

  it("compare W5: 장점/단점 sub-headings (ko·en·fr) collect their lines into the current item", () => {
    const want = { name: "A", attrs: [], pros: ["좋다", "싸다"], cons: ["느림"] };
    expect(parseCompareBlock("# A\n## 장점\n+ 좋다\n- 싸다\n## 단점\n- 느림\n# B\n+ 좋다")?.[0]).toEqual(want);
    expect(parseCompareBlock("# A\n**Pros:**\n- 좋다\n- 싸다\n### Cons\n- 느림")?.[0]).toEqual(want);
    expect(parseCompareBlock("# A\n## Avantages\n- 좋다\n- 싸다\n## Inconvénients\n- 느림")?.[0]).toEqual(want);
    expect(parseCompareBlock("# A\n장점:\n* 좋다\n* 싸다\n단점:\n* 느림")?.[0]).toEqual(want);
    expect(parseCompareBlock("# A\n- 장점: 좋다\n- 장점: 싸다\n- 단점: 느림")?.[0]).toEqual(want);
    // 하나를 장점/단점 두 항목으로 쓴 블록은 항목 그대로, "Pro" 요금제는 소제목이 아니다.
    expect(parseCompareBlock("# 장점\n- 빠름\n# 단점\n- 비쌈")?.map((i) => i.name)).toEqual(["장점", "단점"]);
    expect(parseCompareBlock("# Free\n가격: 0\n# Pro\n가격: 10")?.map((i) => i.name)).toEqual(["Free", "Pro"]);
  });

  it("compare W5: nothing is cut silently — all items and rows come back (the card decides what to fold)", () => {
    expect(parseCompareBlock(Array.from({ length: 9 }, (_, i) => `# ${i}\n+ x`).join("\n"))).toHaveLength(9);
    expect(parseCompareBlock(`# a\n${Array.from({ length: 20 }, (_, i) => `k${i}: v`).join("\n")}`)?.[0].attrs).toHaveLength(20);
  });

  it("compare W5: table rows inside an item keep their lines so the card can draw a table", () => {
    expect(parseCompareBlock("# A\n설명\n| 가격: 원 | 무게 |\n|---|---|\n| 1 | 2 |\n끝")?.[0].summary).toBe("설명\n\n| 가격: 원 | 무게 |\n|---|---|\n| 1 | 2 |\n\n끝");
  });

  // W5-4 — 시트.
  it("compare W5: the sheet carries pros and cons, also when there is nothing else", () => {
    expect(compareToMatrix(parseCompareBlock("# A\n가격: 1\n+ 좋음\n+ **싸다**\n# B\n가격: 2\n- 나쁨")!)).toEqual([
      ["", "가격", "장점", "단점"],
      ["A", "1", "좋음; 싸다", ""],
      ["B", "2", "", "나쁨"],
    ]);
    expect(compareToMatrix(parseCompareBlock("# A\n+ 좋음\n# B\n- 나쁨")!, { pro: "Pros", con: "Cons" })).toEqual([["", "Pros", "Cons"], ["A", "좋음", ""], ["B", "", "나쁨"]]);
    expect(compareToMatrix(parseCompareBlock("# 재택근무\n+ 편하다\n- 외롭다")!)).toEqual([["", "장점", "단점"], ["재택근무", "편하다", "외롭다"]]);
    expect(compareToMatrix(parseCompareBlock("# A\n글뿐\n# B\n글뿐")!)).toBeNull();
  });

  it("table: needs a header and at least one more row with 2+ columns", () => {
    expect(tableToMatrix([["a", "b"], ["1", "2"]])).toEqual([["a", "b"], ["1", "2"]]);
    expect(tableToMatrix([["a", "b"]])).toBeNull();
    expect(tableToMatrix([["a"], ["1"]])).toBeNull();
  });
});

describe("note reference block (chat-answer-ui W2)", () => {
  const notes = [
    { id: "n-1", title: "회의록" },
    { id: "n-2", title: "Busan Trip" },
  ];
  it("parses `ref | memo` lines (8 max) and resolves by id first, then exact title (case/space-insensitive)", () => {
    const rows = parseNotesBlock("- n-1 | 지난주 결정\n  busan   trip \n없는 노트 | x\nn-1\n")!;
    expect(rows).toHaveLength(4);
    expect(resolveNoteRefs(rows, notes)).toEqual({ notes: [{ id: "n-1", memo: "지난주 결정" }, { id: "n-2" }], dropped: 1 });
    expect(parseNotesBlock(Array.from({ length: 12 }, (_, i) => `n${i}`).join("\n"))).toHaveLength(8);
    expect(parseNotesBlock(" \n")).toBeNull();
  });

  // W5-3 — 표기만 벗기고, 이번 턴 근거 안에서 id·제목이 **정확히** 같을 때만.
  it("W5: peels markdown/list/quote/link notation around an exact id or title", () => {
    const N = [{ id: "id1", title: "부산 여행 계획" }, { id: "id2", title: "A|B 비교" }, { id: "id3", title: "1. 목표" }];
    const one = (line: string) => resolveNoteRefs(parseNotesBlock(line) ?? [], N);
    const cases: [string, string?][] = [
      ["[부산 여행 계획] | 메모", "메모"],
      ["**부산 여행 계획**"],
      ["1. 부산 여행 계획 | x", "x"],
      ["「부산 여행 계획」"],
      ["『부산 여행 계획』"],
      ['"부산 여행 계획" | 메모', "메모"],
      ["- [ ] 부산 여행 계획"],
      ["[[부산 여행 계획]]"],
      ["| 부산 여행 계획 | 메모 |", "메모"],
      ["note://id1 | x", "x"],
      ["[부산 여행 계획](note://id1)"],
      ["[아무 글](note://id1) | x", "x"],
      ["id: id1"],
      ["note_id: `id1` | x", "x"],
      ["제목: 부산 여행 계획"],
      ["2) **[부산 여행 계획](note://id1)** | x", "x"],
    ];
    for (const [line, memo] of cases) expect(one(line), line).toEqual({ notes: [memo ? { id: "id1", memo } : { id: "id1" }], dropped: 0 });
    expect(one("A|B 비교 | 메모")).toEqual({ notes: [{ id: "id2", memo: "메모" }], dropped: 0 });
    expect(one("A|B 비교")).toEqual({ notes: [{ id: "id2" }], dropped: 0 });
    expect(one("1. 목표")).toEqual({ notes: [{ id: "id3" }], dropped: 0 }); // 제목이 진짜 "1. 목표" 면 벗기기 전에 맞는다.
    // 부분 일치·집합 밖은 여전히 버린다.
    for (const line of ["부산 여행", "부산 여행 계획서", "**부산**", "note://id9", "[부산 여행](note://id9)", "id: id"]) expect(one(line), line).toEqual({ notes: [], dropped: 1 });
    // 표 머리 구분선은 줄로 세지 않는다.
    expect(one("|---|---|\nid1")).toEqual({ notes: [{ id: "id1" }], dropped: 0 });
  });

  it("the allowed set is this turn's hits plus every note_id inside its views", () => {
    const got = turnNotes([{ note_id: "a", title: "A" }], [{ data: { columns: [{ notes: [{ note_id: "b", title: "B" }, { note_id: "a", title: "dup" }] }] } }]);
    expect(got).toEqual([{ id: "a", title: "A" }, { id: "b", title: "B" }]);
    expect(turnNotes(undefined, undefined)).toEqual([]);
  });
});
