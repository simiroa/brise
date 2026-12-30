import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({ drafts: [] as unknown[], viewed: [] as { id: string; title: string; at: number }[] }));
vi.mock("./syncQueueRead", () => ({ QUEUE_EVENT: "brise-queue-changed", queueDrafts: async () => m.drafts }));
vi.mock("./recentViewed", () => ({ listViewed: async () => m.viewed }));

import { MobileResumeDock } from "./MobileResumeDock";

const draft = (id: string, title: string) => ({ v: 1, id, createdAt: "", note: { title }, atts: [] });
const setup = (over: Partial<React.ComponentProps<typeof MobileResumeDock>> = {}) => {
  const p = { dismissed: null, onDismiss: vi.fn(), offline: false, onOpenNote: vi.fn(), onOpenCached: vi.fn(), onOpenDraft: vi.fn(), ...over };
  render(<MobileResumeDock {...p} />);
  return p;
};

beforeEach(() => { m.drafts = []; m.viewed = []; });

describe("MobileResumeDock", () => {
  it("돌아갈 곳이 없으면 아무것도 그리지 않는다(자리 없음)", async () => {
    setup();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("resume-dock")).toBeNull();
  });

  it("최근 본 노트가 있으면 제목과 '방금 본 노트' 를 보이고, 누르면 노트를 연다", async () => {
    m.viewed = [{ id: "n1", title: "장보기", at: 5 }, { id: "n0", title: "옛 노트", at: 1 }];
    const p = setup();
    await screen.findByText("장보기");
    expect(screen.getByText("Last viewed")).toBeTruthy();
    fireEvent.click(screen.getByText("장보기"));
    expect(p.onOpenNote).toHaveBeenCalledWith("n1");
  });

  it("쓰던 초안이 있으면 노트보다 우선 — '이어 쓰기', 누르면 그 초안으로 쓰기 화면", async () => {
    m.viewed = [{ id: "n1", title: "장보기", at: 5 }];
    m.drafts = [draft("d1", "첫 초안"), draft("d2", "마지막 초안")];
    const p = setup();
    await screen.findByText("마지막 초안");
    expect(screen.getByText("Keep writing")).toBeTruthy();
    expect(screen.queryByText("장보기")).toBeNull();
    fireEvent.click(screen.getByText("마지막 초안"));
    expect(p.onOpenDraft).toHaveBeenCalledWith(m.drafts[1]);
  });

  it("PC 가 안 닿으면 읽기용 사본 경로로 연다", async () => {
    m.viewed = [{ id: "n1", title: "장보기", at: 5 }];
    const p = setup({ offline: true });
    fireEvent.click(await screen.findByText("장보기"));
    expect(p.onOpenCached).toHaveBeenCalledWith("n1");
    expect(p.onOpenNote).not.toHaveBeenCalled();
  });

  it("x 는 그 대상의 key 로 닫기를 알리고, 닫힌 key 와 같으면 숨는다", async () => {
    m.viewed = [{ id: "n1", title: "장보기", at: 5 }];
    const p = setup();
    fireEvent.click(await screen.findByLabelText("Dismiss recent note chip"));
    expect(p.onDismiss).toHaveBeenCalledWith("note:n1:5");
  });

  it("닫은 key 와 같은 대상이면 숨고, 같은 노트를 다시 열어 at 이 바뀌면(key 변경) 다시 뜬다", async () => {
    m.viewed = [{ id: "n1", title: "장보기", at: 5 }];
    const { unmount } = render(<MobileResumeDock dismissed="note:n1:5" onDismiss={vi.fn()} offline={false} onOpenNote={vi.fn()} onOpenCached={vi.fn()} onOpenDraft={vi.fn()} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("resume-dock")).toBeNull();
    unmount();
    m.viewed = [{ id: "n1", title: "장보기", at: 9 }];
    render(<MobileResumeDock dismissed="note:n1:5" onDismiss={vi.fn()} offline={false} onOpenNote={vi.fn()} onOpenCached={vi.fn()} onOpenDraft={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("resume-dock")).toBeTruthy());
  });
});
