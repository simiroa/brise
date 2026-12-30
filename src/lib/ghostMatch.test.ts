import { describe, expect, it } from "vitest";
import { composingCovers, firstGhost, ghostLine, matchGhost } from "./ghostMatch";

const C = "이번 주 일정 보여줘";

describe("앞부분 일치", () => {
  it.each([
    ["이번", "이번 주 일정 보여줘", " 주 일정 보여줘"],
    ["이번 ", "이번 주 일정 보여줘", "주 일정 보여줘"],
    ["  이번  주", "이번 주 일정 보여줘", " 일정 보여줘"],
    ["show", "Show my notes", " my notes"],
    ["SHOW m", "Show my notes", "y notes"],
  ])("%j", (typed, cand, rest) => expect(matchGhost(typed, cand, false)).toEqual({ drop: 0, insert: rest, rest, full: cand }));

  it.each([["이"], ["저번"], ["이번 달"], [C], [`${C} `], [" 이"]])("안 뜬다: %j", (typed) => expect(matchGhost(typed, C, false)).toBeNull());

  it("조합이 끝난 글은 자모로 보지 않는다 — 친 글자를 바꾸지 않는다", () => {
    expect(matchGhost("이ㅂ", C, false)).toBeNull();
    expect(matchGhost("입", "이번 주", false)).toBeNull();
  });

  it("받은 결과는 늘 후보 문장으로 끝난다", () => {
    for (const typed of ["이번", "이번 주 일", "이ㅂ", "이버", "이번 주 이", "이번 주 일저", "이번 주 일정 보ㅇ", "이번 주 일정 봉"]) {
      const h = matchGhost(typed, C, true);
      expect(h, typed).not.toBeNull();
      expect(typed.slice(0, typed.length - h!.drop) + h!.insert).toBe(C);
      expect(C.endsWith(h!.rest)).toBe(true);
    }
  });
});

describe("조합 중인 마지막 음절", () => {
  it.each([
    // [친 글자, 후보 글자, 다음 글자, 덮는 글자 수]
    ["ㅂ", "번", " ", 1],
    ["ㅂ", "보", "여", 1],
    ["ㄱ", "번", " ", 0],
    ["ㅏ", "아", "침", 0], // 홀모음은 길이 아니다
    ["버", "번", " ", 1],
    ["보", "볼", " ", 1],
    ["오", "와", " ", 1], // ㅗ 다음 ㅏ
    ["우", "워", " ", 1],
    ["으", "의", " ", 1],
    ["오", "외", "부", 1],
    ["옥", "와", "ㄱ", 0], // 받침이 붙으면 겹모음이 될 수 없다
    ["일", "읽", "은", 1], // ㄹ ⊂ ㄺ
    ["업", "없", "는", 1], // ㅂ ⊂ ㅄ
    ["입", "이", "번", 2], // 받침 → 다음 초성
    ["봉", "보", "여", 2],
    ["읺", "인", "하", 2], // 겹받침의 뒤가 넘어간다
    ["읽", "일", "기", 2],
    ["없", "업", "속", 2],
    ["읺", "일", "하", 0],
    ["입", "이", "전", 0],
    ["입", "이", undefined, 0],
    ["갑", "각", "본", 0], // 초·중성은 같지만 받침이 다르다
    ["a", "번", " ", 0],
    ["버", "x", " ", 0],
  ] as const)("%s → %s%s = %i", (typed, a, b, n) => expect(composingCovers(typed, a, b)).toBe(n));

  it.each([
    ["이ㅂ", 1, "번 주 일정 보여줘", " 주 일정 보여줘"],
    ["이버", 1, "번 주 일정 보여줘", " 주 일정 보여줘"],
    ["이번", 0, " 주 일정 보여줘", " 주 일정 보여줘"],
    ["이번 주 일저", 1, "정 보여줘", " 보여줘"],
  ])("%s", (typed, drop, insert, rest) => expect(matchGhost(typed, C, true)).toEqual({ drop, insert, rest, full: C }));

  it("받침이 넘어갈 글자는 두 글자를 덮는다 — 흐린 글은 그 뒤부터", () => {
    expect(matchGhost("이입", "이이번 주", true)).toEqual({ drop: 1, insert: "이번 주", rest: " 주", full: "이이번 주" });
    expect(matchGhost("회읺", "회인하기", true)).toEqual({ drop: 1, insert: "인하기", rest: "기", full: "회인하기" });
  });

  it("마지막 한 글자만 남았고 조합 중이면 그릴 것이 없다", () => {
    expect(matchGhost("이버", "이번", true)).toBeNull();
  });
});

describe("후보", () => {
  it("첫 일치 하나", () => {
    expect(firstGhost("이번", ["저번 주", "이번 달 일정", C], false)?.full).toBe("이번 달 일정");
    expect(firstGhost("없는", [C], false)).toBeNull();
  });
  it("한 줄·80자 이하만", () => {
    expect(ghostLine("  이번   주  ")).toBe("이번 주");
    expect(ghostLine("두 줄\n글")).toBeNull();
    expect(ghostLine("가".repeat(81))).toBeNull();
    expect(ghostLine("가")).toBeNull();
  });
});
