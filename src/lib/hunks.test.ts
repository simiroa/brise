import { describe, expect, it } from "vitest";
import { composeHunks, hunksOf } from "./hunks";

const BASE = "머리\n가\n중간\n나\n중간2\n다\n";
const NEXT = "머리\n가나다\n중간\n나나\n중간2\n다다";
const pick = (base: string, next: string, ...on: boolean[]) => composeHunks(base, next, on);

describe("덩어리 나누기", () => {
  it("runs of changed lines are the hunks", () => {
    const h = hunksOf(BASE, NEXT);
    expect(h.count).toBe(3);
    expect(h.parts.map((p) => p.kind)).toEqual(["same", "hunk", "same", "hunk", "same", "hunk"]);
  });
  it("a trailing newline the model dropped is not a hunk", () => {
    expect(hunksOf("가\n나\n", "가\n나").count).toBe(0);
    expect(hunksOf("가\n나\n\n", "가\n다").count).toBe(1);
  });
  it("two changes inside one table or code fence are one hunk; a fence put around kept lines too", () => {
    const tbl = (a: string, z: string) => `앞\n| 이름 | 값 |\n| - | - |\n| ${a} | 1 |\n| 나 | 2 |\n| ${z} | 3 |\n뒤`;
    expect(hunksOf(tbl("가", "다"), tbl("가가", "다다")).count).toBe(1);
    expect(hunksOf("```js\na\nb\nc\n```", "```js\nA\nb\nC\n```").count).toBe(1);
    expect(hunksOf("앞\nx = 1\ny = 2\n뒤", "앞\n```\nx = 1\ny = 2\n```\n뒤").count).toBe(1);
    // 살아 있는 보기(```brise-view)도 울타리다 — 조건 두 줄이 떨어져 바뀌어도 한 덩어리, 통째로 지워도 한 덩어리(원문으로 보인다).
    const lv = (a: string, z: string) => `앞\n\n\`\`\`brise-view\ntitle: ${a}\nview: notes\ntags: ${z}\n\`\`\`\n\n뒤`;
    expect(hunksOf(lv("가", "여행"), lv("나", "제주")).count).toBe(1);
    expect(hunksOf(lv("가", "여행"), "앞\n\n뒤").parts.filter((p) => p.kind === "hunk").flatMap((p) => p.lines.map((l) => l.text))).toContain("tags: 여행");
    // 표 앞뒤의 글이 바뀐 것은 표와 별개다.
    expect(hunksOf("앞\n| a | b |\n| - | - |\n| 1 | 2 |\n뒤", "앞2\n| a | b |\n| - | - |\n| 1 | 2 |\n뒤2").count).toBe(2);
    // 글과 표가 따로 바뀌면 둘.
    expect(hunksOf("앞\n\n| a | b |\n| - | - |\n| 1 | 2 |", "앞2\n\n| a | b |\n| - | - |\n| 1 | 9 |").count).toBe(2);
  });
  it("says when the tail was not compared", () => {
    const long = Array.from({ length: 450 }, (_, i) => `줄${i}`).join("\n");
    expect(hunksOf(long, `${long}\n끝`).truncated).toBe(true);
  });
});

describe("고른 것만 합치기", () => {
  it.each([
    ["앞만", [true, false, false], "머리\n가나다\n중간\n나\n중간2\n다\n"],
    ["뒤만", [false, false, true], "머리\n가\n중간\n나\n중간2\n다다\n"],
    ["가운데 빼기", [true, false, true], "머리\n가나다\n중간\n나\n중간2\n다다\n"],
    ["가운데만", [false, true, false], "머리\n가\n중간\n나나\n중간2\n다\n"],
  ])("%s — 끝 개행은 지금 본문 것", (_n, on, want) => expect(pick(BASE, NEXT, ...on)).toBe(want));
  it("전부 켬 = 합치지 않는다(null), 전부 끔 = 지금 본문 바이트 그대로", () => {
    expect(pick(BASE, NEXT, true, true, true)).toBeNull();
    expect(pick(BASE, NEXT, false, false, false)).toBe(BASE);
    for (const odd of ["", "\n", "가", "가\r\n나\n다\r\n\r\n", "  들여\n\n\n", "끝 공백  \n \n"]) {
      const n = hunksOf(odd, "전혀 다른\n글").count;
      expect(composeHunks(odd, "전혀 다른\n글", Array.from({ length: n }, () => false))).toBe(n ? odd : null);
    }
  });
  it("CRLF — 안 고른 줄은 그대로, 넣는 줄은 CRLF, 끝 개행 보존", () => {
    const base = BASE.replace(/\n/g, "\r\n");
    expect(hunksOf(base, NEXT).count).toBe(3); // 줄끝 차이는 변화가 아니다
    expect(pick(base, NEXT, false, true, false)).toBe("머리\r\n가\r\n중간\r\n나나\r\n중간2\r\n다\r\n");
  });
  it("섞인 줄끝 — 안 고른 줄의 줄끝은 손대지 않는다", () => {
    expect(pick("a\r\nb\nc\r\nd\n", "A\nb\nc\nD", true, false)).toBe("A\nb\nc\r\nd\n");
  });
  it("끝에 붙이기·지우기·빈 본문", () => {
    expect(pick("가\n나", "가\n나\n다\n\n라", true)).toBeNull();
    expect(pick("머리\n가", "머리2\n가\n나", false, true)).toBe("머리\n가\n나");
    expect(pick("머리\n가\n나\n", "머리2\n가", false, true)).toBe("머리\n가\n");
    expect(hunksOf("", "새 글").count).toBe(1);
  });
});
