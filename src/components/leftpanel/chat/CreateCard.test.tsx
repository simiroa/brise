import { beforeAll, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CreateCard, outlineOf, peekLines } from "./CreateCard";
import { LazyChatMarkdown } from "../../../lazySurfaces";

beforeAll(async () => {
  await LazyChatMarkdown.preload();
});

describe("만들고 채우기 카드(chat-answer-ui W4)", () => {
  it("outline: splits on # ~ ### headings, keeps a heading-less intro, drops blank chunks", () => {
    expect(outlineOf("머리말\n\n## 목표\n- 하나\n\n## 일정\n### 1주차\n준비\n")).toEqual([
      { lines: ["머리말"] },
      { heading: "목표", lines: ["- 하나"] },
      { heading: "일정", lines: [] },
      { heading: "1주차", lines: ["준비"] },
    ]);
    expect(outlineOf("\n\n")).toEqual([]);
  });

  it("card: title + one item per section with a two-line peek; expanding shows the rest", () => {
    render(<CreateCard title="여행 계획" body={"## 준비\n여권\n환전\n짐\n## 일정\n1일차"} />);
    const parts = screen.getAllByTestId("chat-create-part");
    expect(parts).toHaveLength(2);
    expect(parts[0].textContent).toContain("여권");
    expect(parts[0].textContent).not.toContain("짐");
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(parts[0].textContent).toContain("짐");
  });

  it("W5: bold, tables and links are drawn (same renderer as the answer), not shown raw", () => {
    render(<CreateCard title="비교" body={"## **가격** 표\n| 항목 | 값 |\n|---|---|\n| A | **1** |\n| B | 2 |\n| C | 3 |"} />);
    const part = screen.getByTestId("chat-create-part");
    expect(part.textContent).not.toMatch(/\*\*|\|---|####/);
    expect(part.querySelectorAll("td")).toHaveLength(4); // 접힌 표는 머리 + 두 행
    expect(part.querySelector("td strong")?.textContent).toBe("1");
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(part.querySelectorAll("td")).toHaveLength(6);
  });

  it("W5: a folded code fence is closed, and `#` inside a fence is not a section heading", () => {
    expect(peekLines(["```sh", "a", "b", "```"])).toEqual(["```sh", "a", "```"]);
    expect(peekLines(["글", "둘", "셋"])).toEqual(["글", "둘"]);
    expect(outlineOf("## 설치\n```sh\n# 주석\nnpm i\n```")).toEqual([{ heading: "설치", lines: ["```sh", "# 주석", "npm i", "```"] }]);
  });
});
