import { describe, it, expect } from "vitest";
import { classifyChatFailure } from "./chatFailure";

describe("classifyChatFailure", () => {
  // C2(PLAN-2026-11-17): 같은 노트북의 챗 턴이 이미 도는 중 — 서버 CONFLICT(chat_busy) 는 다른 범주보다 먼저.
  it("classifies a busy notebook before other keywords", () => {
    expect(classifyChatFailure("chat_busy: a chat turn is already running for this notebook")).toBe("busy");
  });
  it("keeps the existing categories", () => {
    expect(classifyChatFailure("cloud AI requires ai_enabled (Settings > AI)")).toBe("privacy");
    expect(classifyChatFailure("HTTP 429 Too Many Requests")).toBe("quota");
  });

  it("프로필 하루 한도 거절은 접두사로 알아본다(다른 범주 낱말보다 먼저)", () => {
    expect(classifyChatFailure("profile_cap_reached: today's AI call limit (5) is used up")).toBe("profile_cap");
  });
});
