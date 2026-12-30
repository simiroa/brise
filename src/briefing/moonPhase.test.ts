import { describe, it, expect } from "vitest";
import { moonPhase } from "./moonPhase";

describe("moonPhase", () => {
  const cases: [string, number][] = [
    ["2000-01-06T18:14:00Z", 0], ["2000-01-14T00:00:00Z", 2], ["2000-01-21T04:40:00Z", 4], ["2000-01-28T00:00:00Z", 6],
    ["2026-11-09T07:00:00Z", 0], ["2026-11-24T15:00:00Z", 4], ["1999-12-23T00:00:00Z", 4], // 기준 이전 날짜도 0~7
    ["2026-11-12T12:00:00Z", 1], ["2026-11-20T00:00:00Z", 3],
  ];
  it.each(cases)("%s -> %i", (iso, want) => expect(moonPhase(new Date(iso))).toBe(want));
});
