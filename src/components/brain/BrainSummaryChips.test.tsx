import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { BrainSummaryChips, hasBrainSummary } from "./BrainSummaryChips";

const sum = { material: 0, record: 2, topics: 0, links: 1, pending: 0, needs_review: 4, unverified: 0 };

describe("BrainSummaryChips", () => {
  it("0 인 칸은 숨기고, 각 칩 툴팁에 숫자의 정의를 적는다", () => {
    const { container } = render(<BrainSummaryChips summary={sum} />);
    const keys = [...container.querySelectorAll(".bsc__chip")].map((c) => c.getAttribute("data-key"));
    expect(keys).toEqual(["record", "links", "needs_review"]);
    expect(container.querySelector("[data-key=record]")?.getAttribute("title")).toMatch(/2 — .+/);
  });

  it("omit 으로 뺀 칸과 compact 의 라벨", () => {
    const { container } = render(<BrainSummaryChips summary={sum} omit={["needs_review"]} compact />);
    expect(container.querySelectorAll(".bsc__chip")).toHaveLength(2);
    expect(container.querySelector(".bsc__chip span")).toBeNull();
  });

  it("그릴 게 없으면 아무것도 안 그리고 hasBrainSummary 도 false", () => {
    const zero = { ...sum, record: 0, links: 0, needs_review: 0 };
    expect(render(<BrainSummaryChips summary={zero} />).container.firstChild).toBeNull();
    expect(hasBrainSummary(zero)).toBe(false);
    expect(hasBrainSummary(sum, ["record", "links", "needs_review"])).toBe(false);
  });
});
