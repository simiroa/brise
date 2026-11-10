import { describe, expect, it } from "vitest";
import { encodeReleaseNotes, parseReleaseNotes, RELEASE_NOTES_MAX } from "./releaseNotes";

describe("releaseNotes", () => {
  it("버전+notes 를 JSON 으로 왕복한다", () => {
    const raw = encodeReleaseNotes("0.5.5", " 고침\n추가 ");
    expect(JSON.parse(raw)).toEqual({ version: "0.5.5", notes: "고침\n추가" });
    expect(parseReleaseNotes(raw)).toEqual({ version: "0.5.5", notes: "고침\n추가" });
  });
  it("notes 가 없거나 버전이 비면 저장하지 않는다", () => {
    expect(encodeReleaseNotes("0.5.5", null)).toBe("");
    expect(encodeReleaseNotes("0.5.5", "  ")).toBe("");
    expect(encodeReleaseNotes("", "x")).toBe("");
  });
  it("notes 는 8000자에서 자른다", () => {
    const p = parseReleaseNotes(encodeReleaseNotes("1", "가".repeat(RELEASE_NOTES_MAX + 50)));
    expect(p?.notes.length).toBe(RELEASE_NOTES_MAX);
  });
  it("손상·빈 값은 null", () => {
    expect(parseReleaseNotes("")).toBeNull();
    expect(parseReleaseNotes("nope")).toBeNull();
    expect(parseReleaseNotes('{"version":"1"}')).toBeNull();
  });
});
