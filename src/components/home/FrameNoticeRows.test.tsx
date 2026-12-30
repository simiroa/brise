import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { FrameNoticeRows } from "./FrameNoticeRows";
import type { NoticeView } from "../../lib/frameNoticesBridge";

const n = (key: string, extra: Partial<NoticeView> = {}): NoticeView => ({
  key,
  text: `${key} 문장`,
  title: `${key} 제목`,
  detail: `${key} 설명`,
  hasAction: true,
  actionLabel: "열기",
  ...extra,
});
const noop = () => {};
const head = (key: string) => document.querySelector<HTMLElement>(`[data-notice-toggle="${key}"]`)!;

describe("FrameNoticeRows — 펼쳐 보기(QA2 F1)", () => {
  it("긴 제목은 접힌 줄에서 한 줄(title 속성에 전체), 펼치면 전부", () => {
    const long = "GitHub - microsoft/ai-agents-for-beginners 와 비슷한 노트 3개";
    render(<FrameNoticeRows notices={[n("a", { title: long })]} onAction={noop} onDismiss={noop} onSnooze={noop} />);
    const title = screen.getByTestId("home-notice-a").querySelector(".reminder-notice-title")!;
    expect(title.getAttribute("title")).toBe(long);
    expect(title.getAttribute("data-open")).toBeNull();
    fireEvent.click(head("a"));
    expect(title.getAttribute("data-open")).toBe("true");
  });

  it("새 알림이 위에 끼어도 펼친 줄은 key 로 그대로 — 번호가 밀려 다른 줄이 열리지 않는다", () => {
    const { rerender } = render(<FrameNoticeRows notices={[n("a"), n("b")]} onAction={noop} onDismiss={noop} onSnooze={noop} />);
    fireEvent.click(head("b"));
    rerender(<FrameNoticeRows notices={[n("new"), n("a"), n("b")]} onAction={noop} onDismiss={noop} onSnooze={noop} />);
    expect(head("b").getAttribute("aria-expanded")).toBe("true");
    expect(head("a").getAttribute("aria-expanded")).toBe("false");
    expect(head("new").getAttribute("aria-expanded")).toBe("false");
  });

  it("중요 알림(storage·diag)은 들어오면 펼쳐지고, 사용자가 접으면 다시 펼치지 않는다", () => {
    const { rerender } = render(<FrameNoticeRows notices={[n("a")]} onAction={noop} onDismiss={noop} onSnooze={noop} />);
    rerender(<FrameNoticeRows notices={[n("a"), n("s", { kind: "storage" })]} onAction={noop} onDismiss={noop} onSnooze={noop} />);
    expect(head("s").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(head("s"));
    rerender(<FrameNoticeRows notices={[n("a"), n("s", { kind: "storage", detail: "바뀜" })]} onAction={noop} onDismiss={noop} onSnooze={noop} />);
    expect(head("s").getAttribute("aria-expanded")).toBe("false");
  });

  it("[나중에]: snoozeDays 가 있으면 미루기, 없으면 닫기(dismissLabel 이 있으면 그 문구)", () => {
    const onSnooze = vi.fn();
    const onDismiss = vi.fn();
    render(<FrameNoticeRows notices={[n("a", { snoozeDays: 7 }), n("b", { dismissLabel: "다시 안 알림" })]} onAction={noop} onDismiss={onDismiss} onSnooze={onSnooze} />);
    fireEvent.click(head("a"));
    fireEvent.click(screen.getByTestId("home-notice-snooze-a"));
    expect(onSnooze).toHaveBeenCalledWith("a");
    fireEvent.click(head("b"));
    const dismiss = screen.getByTestId("home-notice-dismiss-b");
    expect(dismiss.textContent).toBe("다시 안 알림");
    fireEvent.click(dismiss);
    expect(onDismiss).toHaveBeenCalledWith("b");
  });

  it("Esc 는 펼친 줄만 접는다(이벤트는 위로 번지지 않는다)", () => {
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <FrameNoticeRows notices={[n("a")]} onAction={noop} onDismiss={noop} onSnooze={noop} />
      </div>,
    );
    fireEvent.click(head("a"));
    fireEvent.keyDown(head("a"), { key: "Escape" });
    expect(head("a").getAttribute("aria-expanded")).toBe("false");
    expect(outer).not.toHaveBeenCalled();
    fireEvent.keyDown(head("a"), { key: "Escape" }); // 이미 접힘 — 그대로 위로 간다(팝오버가 닫힐 수 있다)
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("처리하면 포커스가 다음 줄로, 마지막 줄이면 앞 줄로 간다 — 처리가 실패해 줄이 남으면 그대로", () => {
    function Host({ fail }: { fail?: boolean }) {
      const [list, setList] = useState([n("a"), n("b"), n("c")]);
      return (
        <FrameNoticeRows
          notices={list}
          onAction={(key) => {
            if (!fail) setList((l) => l.filter((x) => x.key !== key));
          }}
          onDismiss={noop}
          onSnooze={noop}
        />
      );
    }
    const { unmount } = render(<Host />);
    fireEvent.click(head("a"));
    screen.getByTestId("home-notice-action-a").focus();
    fireEvent.click(screen.getByTestId("home-notice-action-a"));
    expect(screen.queryByTestId("home-notice-a")).toBeNull();
    expect(document.activeElement).toBe(head("b"));
    fireEvent.click(head("c"));
    screen.getByTestId("home-notice-action-c").focus();
    fireEvent.click(screen.getByTestId("home-notice-action-c"));
    expect(document.activeElement).toBe(head("b"));
    unmount();

    render(<Host fail />);
    fireEvent.click(head("a"));
    fireEvent.click(screen.getByTestId("home-notice-action-a"));
    expect(screen.getByTestId("home-notice-a")).toBeTruthy();
    expect(head("a").getAttribute("aria-expanded")).toBe("true");
  });

  it("펼칠 것이 없는 진행 알림은 버튼이 아니다 — 진행 상태가 오른쪽에", () => {
    render(<FrameNoticeRows notices={[{ key: "p", kind: "progress", text: "내보내는 중", hasAction: false }]} onAction={noop} onDismiss={noop} onSnooze={noop} />);
    const row = screen.getByTestId("home-notice-p");
    expect(row.querySelector("button")).toBeNull();
    expect(row.querySelector(".reminder-notice-status")).not.toBeNull();
  });
});
