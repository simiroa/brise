import { describe, expect, it } from "vitest";
import { chatPresetChipLabel, chatPresetTooltip, composeChatPreset } from "./chatPreset";

describe("chatPreset chip", () => {
  it("labels `이름: 대상` with the note title ellipsized, name only without a target", () => {
    expect(chatPresetChipLabel("열린노트수정", "2025년 사업 계획서 초안 버전")).toBe("열린노트수정: 2025년 사업 계획서…");
    expect(chatPresetChipLabel("요약하기", "짧은 제목")).toBe("요약하기: 짧은 제목");
    expect(chatPresetChipLabel("요약하기", undefined)).toBe("요약하기");
  });

  it("tooltip is the prompt that will actually be sent, capped; memo has none", () => {
    const p = { id: "summarize", prompt: "요약해줘" };
    expect(chatPresetTooltip(p)).toBe(composeChatPreset(p, ""));
    const long = { id: "x", prompt: Array.from({ length: 30 }, (_, i) => `줄${i}`).join("\n") };
    expect(chatPresetTooltip(long).endsWith("…")).toBe(true);
    expect(chatPresetTooltip({ id: "save_memo", prompt: "" })).toBe("");
  });
});
