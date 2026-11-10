import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChatFailureCard } from "./ChatFailureCard";
import { redactSecrets } from "../../../lib/chatFailure";

describe("ChatFailureCard", () => {
  it("title + step on top, raw error folded (toggle + copy), action and dismiss are separate buttons", () => {
    const act = vi.fn();
    const dismiss = vi.fn();
    render(
      <ChatFailureCard title="AI 제공자가 요청을 거부했어요" step="답 쓰는 중 단계에서 멈췄어요" raw={'{ "error": 403 }'} onDismiss={dismiss} actions={[{ id: "retry", label: "설정 열기", icon: <i />, onClick: act }]} />,
    );
    expect(screen.getByTestId("chat-failure-title").textContent).toContain("거부");
    expect(screen.queryByTestId("chat-failure-step")).toBeNull(); // 단계·원문은 자세히 안에서만
    expect(screen.queryByTestId("chat-failure-raw")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-failure-detail-toggle"));
    expect(screen.getByTestId("chat-failure-step")).toBeTruthy();
    expect(screen.getByTestId("chat-failure-raw").textContent).toContain("403");
    expect(screen.getByTestId("chat-failure-copy")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-failure-retry"));
    expect(act).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("chat-failure-dismiss"));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("a stored failure line is just the card (no actions, no raw)", () => {
    render(<ChatFailureCard title="잘 안 됐어요" />);
    expect(screen.getByTestId("chat-failure").textContent).toContain("잘 안 됐어요");
    expect(screen.queryByTestId("chat-failure-detail-toggle")).toBeNull();
    // 옛 실패 기록은 live 알림이 아니다 — 챗을 열 때마다 과거 실패를 읽어 주지 않는다.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("only a fresh failure (live) is announced", () => {
    render(<ChatFailureCard title="방금 실패" live />);
    expect(screen.getByRole("alert").textContent).toContain("방금 실패");
  });
});

describe("redactSecrets", () => {
  it("hides key-looking strings but keeps the readable error", () => {
    const raw =
      'gemini request failed with status 403 — check your API key: {"error":{"message":"API key not valid","key":"AIzaSyA1234567890abcdefghijkl"}} url=https://x/y?key=SECRETSECRET123&a=1 Authorization: Bearer abcdef1234567890';
    const out = redactSecrets(raw);
    expect(out).toContain("403");
    expect(out).toContain("API key not valid");
    expect(out).not.toContain("AIzaSyA1234567890abcdefghijkl");
    expect(out).not.toContain("SECRETSECRET123");
    expect(out).not.toContain("abcdef1234567890");
    expect(redactSecrets("x".repeat(3000)).length).toBeLessThanOrEqual(1500);
  });
});

describe("ChatFailureCard (copy reduction)", () => {
  it("a short tag title shows alone; the sentence moves into details", () => {
    render(<ChatFailureCard title="API 키 확인" sentence="AI 제공자가 요청을 거부했어요 — 키를 확인해 주세요." />);
    expect(screen.getByTestId("chat-failure-title").textContent).toBe("API 키 확인");
    expect(screen.queryByTestId("chat-failure-sentence")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-failure-detail-toggle"));
    expect(screen.getByTestId("chat-failure-sentence").textContent).toContain("거부");
  });
});
