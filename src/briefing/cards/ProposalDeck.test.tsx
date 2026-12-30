import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";
import type { BrainProposal, BrainProposals } from "../../lib/commands.gen";

const callMock = vi.fn();
const callSilentMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callSilentMock(...a),
  emitNotice: vi.fn(),
}));
const undoToast = vi.fn();
vi.mock("../../lib/undo", () => ({ showUndoToast: (...a: unknown[]) => undoToast(...a) }));
let remote = false;
vi.mock("../../lib/env", async (orig) => ({ ...(await orig<typeof import("../../lib/env")>()), isBrowser: () => remote }));

let proposals: BrainProposals | null = null;
const reload = vi.fn();
vi.mock("../hooks/useBriefingData", () => ({
  useBrainProposals: () => ({ status: "ready", data: proposals, reload }),
}));

import { ProposalDeck } from "./ProposalDeck";
import { OpenNoteContext } from "../openNote";

const base: BrainProposal = {
  kind: "review", id: "", title: "", note_id: null, keep_id: null, keep_title: null, drop_id: null, drop_title: null,
  folder_id: null, reason: null, line: null, key: null,
};
const review = (id: string, title: string): BrainProposal => ({ ...base, kind: "review", id, title, note_id: id });
const merge = (keep: string, drop: string): BrainProposal => ({
  ...base, kind: "merge", id: `${keep}:${drop}`, title: `${keep}제목`, keep_id: keep, keep_title: `${keep}제목`, drop_id: drop, drop_title: `${drop}제목`,
});
const rule = (): BrainProposal => ({
  ...base, kind: "rule", id: "f1:no_evidence", title: "자료", folder_id: "f1", reason: "no_evidence", line: "근거 없는 내용은 쓰지 않는다", key: "f1:no_evidence",
});
const set = (items: BrainProposal[], enabled = true) => {
  proposals = { enabled, items };
};
const renderDeck = (open?: (id: string) => void, ui: ReactNode = <ProposalDeck />) =>
  render(open ? <OpenNoteContext.Provider value={open}>{ui}</OpenNoteContext.Provider> : ui);

beforeEach(() => {
  sessionStorage.clear();
  callMock.mockReset().mockResolvedValue({});
  callSilentMock.mockReset().mockResolvedValue({});
  undoToast.mockReset();
  reload.mockReset();
  remote = false;
  proposals = null;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ProposalDeck — 덮어쓰기 제안(날짜·지역)", () => {
  const withMeta = (): BrainProposal => ({
    ...review("n1", "여행 메모"),
    meta_overwrite: [
      { suggestion_id: "s1", field: "date", current: "2026-05", proposed: "2024-03-05" },
      { suggestion_id: "s2", field: "region", current: "서울", proposed: "부산" },
    ],
  });

  it("날짜 성공 뒤 지역만 다시 보내고 확인 실패 뒤에는 확인만 보낸다", async () => {
    set([withMeta()]);
    renderDeck();
    callMock.mockResolvedValueOnce({}).mockRejectedValueOnce(Error("region"));
    fireEvent.click(screen.getByTestId("brf-deck-apply"));
    await waitFor(() => expect(screen.getAllByTestId("brf-deck-meta")).toHaveLength(1));
    expect(screen.getByTestId("brf-deck-meta").textContent).toContain("부산");
    expect(reload).toHaveBeenCalled();
    callMock.mockResolvedValueOnce({}).mockRejectedValueOnce(Error("confirm"));
    fireEvent.click(screen.getByTestId("brf-deck-apply"));
    await waitFor(() => expect(screen.getByTestId("brf-deck-primary")).toBeTruthy());
    fireEvent.click(screen.getByTestId("brf-deck-primary"));
    await waitFor(() => expect(callMock.mock.calls.map(([cmd, args]) => args.id ?? cmd))
      .toEqual(["s1", "s2", "s2", "brain_review_done", "brain_review_done"]));
  });

  it("현재 → 제안 줄을 보여 주고 [바꾸기]는 제안을 accepted 로 처리한 뒤 확인 필요를 푼다", async () => {
    set([withMeta()]);
    renderDeck();
    const lines = screen.getAllByTestId("brf-deck-meta").map((e) => e.textContent);
    expect(lines).toEqual(["Date: 2026-05 → 2024-03-05", "Place: 서울 → 부산"]);
    expect(screen.queryByTestId("brf-deck-primary")).toBeNull();
    fireEvent.click(screen.getByTestId("brf-deck-apply"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "n1" }));
    expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s1", status: "accepted" });
    expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s2", status: "accepted" });
  });

  it("[그대로]는 dismissed 로 처리하고, 실패하면 확인 필요를 풀지 않고 카드를 남긴다", async () => {
    set([withMeta()]);
    renderDeck();
    callMock.mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(screen.getByTestId("brf-deck-keep"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s1", status: "dismissed" }));
    expect(callMock).not.toHaveBeenCalledWith("brain_review_done", expect.anything());
    expect(screen.getByTestId("brf-deck-card")).toBeTruthy();
    fireEvent.click(screen.getByTestId("brf-deck-keep"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "n1" }));
    expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s2", status: "dismissed" });
  });
});

describe("ProposalDeck — 역할 시험 운행(brain-roles W4)", () => {
  const trial = (): BrainProposal => ({
    ...base, kind: "trial", id: "s9", title: "회의록 11/10", note_id: "n9",
    trial: { suggestion_id: "s9", role_name: "회의록은 기록으로", move_to: "기록", fields: ["tags"] },
  });

  it("역할 이름·할 결과를 보이고 [확인]은 accepted, [건너뛰기]는 dismissed — 폰에서는 빠진다", async () => {
    set([trial()]);
    renderDeck();
    expect(screen.getByTestId("brf-deck-kind").textContent).toBe("Trial run");
    expect(screen.getAllByTestId("brf-deck-trial").map((e) => e.textContent)).toEqual(["Move → 기록", "Fills: Tags"]);
    fireEvent.click(screen.getByTestId("brf-deck-primary"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s9", status: "accepted" }));
    cleanup();
    callMock.mockClear();
    set([trial()]);
    renderDeck();
    fireEvent.click(screen.getByTestId("brf-deck-skip"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s9", status: "dismissed" }));
    cleanup();
    remote = true;
    renderDeck();
    expect(screen.queryByTestId("brf-deck-card")).toBeNull();
  });
});

describe("ProposalDeck — 변경 검토(세컨드 브레인 제안 덱)", () => {
  it("데이터가 없거나 세컨드 브레인이 꺼져 있으면 칸째 없고, 켜졌는데 처리할 게 없으면 빈 문구 칸(G4)", () => {
    set([review("a", "A")], false);
    const off = renderDeck();
    expect(off.container.firstChild).toBeNull();
    expect(screen.queryByTestId("brf-deck")).toBeNull();
    expect(screen.queryByTestId("brf-deck-off")).toBeNull();
    off.unmount();
    proposals = null;
    expect(renderDeck().container.firstChild).toBeNull();
    cleanup();
    set([]);
    renderDeck();
    expect(screen.getByTestId("brf-deck-empty")).toBeTruthy();
    expect(screen.queryByTestId("brf-deck-card")).toBeNull();
  });

  it("맨 위 한 장만 읽히고(뒤 카드는 장식), 머리에 1 / 전체 가 나온다", () => {
    set([review("a", "첫째"), merge("m1", "m2"), rule()]);
    renderDeck();
    expect(screen.getAllByTestId("brf-deck-card")).toHaveLength(1);
    expect(screen.getByTestId("brf-deck-card").textContent).toContain("첫째");
    expect(screen.getByTestId("brf-deck-kind").textContent).toBeTruthy();
    expect(screen.getByTestId("brf-deck-count").textContent).toBe("3 left");
    expect(document.querySelectorAll(".brf-deck-back")).toHaveLength(2);
    expect(Array.from(document.querySelectorAll(".brf-deck-back")).every((e) => e.getAttribute("aria-hidden") === "true")).toBe(true);
  });

  it("[나중에]는 맨 위를 덱에서 접어 둔다 — 남은 수가 줄고 \"보류 N\"이 생긴다. 서버엔 쓰지 않는다", async () => {
    set([review("a", "첫째"), review("b", "둘째"), review("c", "셋째")]);
    renderDeck();
    fireEvent.click(screen.getByTestId("brf-deck-later"));
    await waitFor(() => expect(screen.getByTestId("brf-deck-card").textContent).toContain("둘째"));
    expect(screen.getByTestId("brf-deck-count").textContent).toContain("2 left");
    expect(screen.getByTestId("brf-deck-held").textContent).toBe("1 held");
    expect(callMock).not.toHaveBeenCalled();
  });

  it("보류는 노트북별로 기억돼 다시 열어도 그대로고, \"보류 N\"으로 되돌린다", async () => {
    set([review("a", "첫째"), review("b", "둘째")]);
    const first = renderDeck();
    fireEvent.click(screen.getByTestId("brf-deck-later"));
    await waitFor(() => expect(screen.getByTestId("brf-deck-card").textContent).toContain("둘째"));
    first.unmount();
    renderDeck();
    expect(screen.getByTestId("brf-deck-card").textContent).toContain("둘째");
    expect(screen.getByTestId("brf-deck-held")).toBeTruthy();
    fireEvent.click(screen.getByTestId("brf-deck-held"));
    expect(screen.getByTestId("brf-deck-count").textContent).toBe("2 left");
    expect(screen.queryByTestId("brf-deck-held")).toBeNull();
  });

  it("카드가 하나뿐이어도 보류할 수 있고, 남은 게 없으면 보류분을 다시 검토하는 단추가 나온다", async () => {
    set([review("a", "혼자")]);
    renderDeck();
    expect(document.querySelector(".brf-deck-dots")).toBeNull();
    fireEvent.click(screen.getByTestId("brf-deck-later"));
    await waitFor(() => expect(screen.getByTestId("brf-deck-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("brf-deck-restore"));
    expect(screen.getByTestId("brf-deck-card").textContent).toContain("혼자");
  });

  it("확인 필요: [확인] → brain_review_done(note_id) 뒤에 카드를 치우고 다시 읽는다", async () => {
    set([review("a", "첫째"), review("b", "둘째")]);
    renderDeck();
    fireEvent.click(screen.getByTestId("brf-deck-primary"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "a" }));
    await waitFor(() => expect(screen.getByTestId("brf-deck-card").textContent).toContain("둘째"));
    expect(screen.getByTestId("brf-deck-count").textContent).toBe("1 left");
    expect(reload).toHaveBeenCalled();
  });

  describe("키보드 · 사유 · 확인 필요의 이유 (W12 D3)", () => {
    it("덱에 포커스가 있을 때 → 는 나중에, Enter 는 처리 — 단추에서 올라온 키는 가로채지 않는다", async () => {
      set([review("a", "첫째"), review("b", "둘째")]);
      renderDeck();
      const deck = screen.getByTestId("brf-deck");
      expect(deck.getAttribute("tabindex")).toBe("0");
      fireEvent.keyDown(screen.getByTestId("brf-deck-later"), { key: "Enter" }); // 단추 위의 키 — 덱이 처리하지 않는다
      expect(callMock).not.toHaveBeenCalled();
      fireEvent.keyDown(deck, { key: "ArrowRight" });
      await waitFor(() => expect(screen.getByTestId("brf-deck-card").textContent).toContain("둘째"));
      fireEvent.keyDown(deck, { key: "Enter" });
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "b" }));
    });

    it("한 장뿐이면 → 는 아무 일도 안 하고, 수식키가 붙은 Enter 도 무시한다", () => {
      set([review("a", "혼자")]);
      renderDeck();
      fireEvent.keyDown(screen.getByTestId("brf-deck"), { key: "ArrowRight" });
      fireEvent.keyDown(screen.getByTestId("brf-deck"), { key: "Enter", ctrlKey: true });
      expect(callMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("brf-deck-card").textContent).toContain("혼자");
    });

    it("지침 제안은 사유 한 줄을 보여 준다(모르는 사유면 줄이 없다)", () => {
      set([rule()]);
      const { unmount } = renderDeck();
      expect(screen.getByTestId("brf-deck-reason").textContent).toContain("Reason: No source");
      unmount();
      set([{ ...rule(), reason: "something_new" }]);
      renderDeck();
      expect(screen.queryByTestId("brf-deck-reason")).toBeNull();
    });

    it("확인 필요는 왜 걸렸는지(수상함 / 분류 불확실)를 말하고, 이유를 모르면 옛 문구", () => {
      set([{ ...review("a", "수상"), flag: "suspicious" }]);
      const a = renderDeck();
      expect(screen.getByTestId("brf-deck-card").textContent).toContain("suspicious content");
      a.unmount();
      set([{ ...review("b", "불확실"), flag: "unsure" }]);
      const b = renderDeck();
      expect(screen.getByTestId("brf-deck-card").textContent).toContain("classification was uncertain");
      b.unmount();
      set([review("c", "모름")]);
      renderDeck();
      expect(screen.getByTestId("brf-deck-card").textContent).toContain("unclear or suspicious");
    });
  });

  it("처리가 실패하면(call 이 던짐) 카드는 그대로 남는다 — 성공한 뒤에만 치운다", async () => {
    callMock.mockRejectedValueOnce(new Error("boom"));
    set([review("a", "첫째"), review("b", "둘째")]);
    renderDeck();
    fireEvent.click(screen.getByTestId("brf-deck-primary"));
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 260));
    });
    expect(screen.getByTestId("brf-deck-card").textContent).toContain("첫째");
    expect(reload).not.toHaveBeenCalled();
  });

  it("합치기 제안: [합치기] → brain_topic_merge(keep, drop) + 되돌리기 토스트, 제목은 keep ← drop", async () => {
    callMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "brain_topic_merge" ? { run_id: "r1" } : {}));
    set([merge("k", "d")]);
    renderDeck();
    expect(screen.getByTestId("brf-deck-card").textContent).toContain("k제목 ← d제목");
    fireEvent.click(screen.getByTestId("brf-deck-primary"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_topic_merge", { keep_id: "k", drop_id: "d" }));
    expect(undoToast).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("brf-deck-card")).toBeNull()); // 마지막 한 장을 치우면 덱이 사라진다
  });

  it("지침 제안: [지침에 추가] → chat_rule_add, [무시] → chat_signal_log(rule_dismiss) — 둘 다 카드를 치운다", async () => {
    callMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "chat_rule_add" ? { added: true } : {}));
    set([rule(), review("a", "뒤")]);
    const { unmount } = renderDeck();
    expect(screen.getByTestId("brf-deck-dismiss")).toBeTruthy();
    fireEvent.click(screen.getByTestId("brf-deck-primary"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("chat_rule_add", { folder_id: "f1", reason: "no_evidence", key: "f1:no_evidence" }));
    expect(undoToast).toHaveBeenCalledTimes(1);
    unmount();

    set([rule(), review("a", "뒤")]);
    renderDeck();
    fireEvent.click(screen.getByTestId("brf-deck-dismiss"));
    await waitFor(() => expect(callSilentMock).toHaveBeenCalledWith("chat_signal_log", { kind: "rule_dismiss", key: "f1:no_evidence" }));
    await waitFor(() => expect(screen.getByTestId("brf-deck-card").textContent).toContain("뒤"));
  });

  it("제목을 누르면 주입된 openNote 로 연다 — 확인 필요 = 그 노트, 합치기 = keep 주제, 지침 제안은 열 노트가 없다", () => {
    const open = vi.fn();
    set([review("a", "A")]);
    const { unmount } = renderDeck(open);
    fireEvent.click(screen.getByTestId("brf-deck-open"));
    expect(open).toHaveBeenLastCalledWith("a");
    unmount();
    set([merge("k", "d")]);
    const m = renderDeck(open);
    fireEvent.click(screen.getByTestId("brf-deck-open"));
    expect(open).toHaveBeenLastCalledWith("k");
    m.unmount();
    set([rule()]);
    renderDeck(open);
    expect(screen.queryByTestId("brf-deck-open")).toBeNull();
  });

  it("폰(원격): http 로 열린 [확인]만 — 합치기·지침 제안은 데스크톱 전용이라 빠진다", () => {
    remote = true;
    set([merge("k", "d"), rule(), review("a", "확인만")]);
    renderDeck();
    expect(screen.getByTestId("brf-deck-count").textContent).toBe("1 left");
    expect(screen.getByTestId("brf-deck-card").getAttribute("data-kind")).toBe("review");
  });

  it("폰(원격)에서 처리할 수 있는 게 하나도 없으면(합치기·지침 제안뿐) 빈 문구 칸만 남는다", () => {
    remote = true;
    set([merge("k", "d"), rule()]);
    renderDeck();
    expect(screen.getByTestId("brf-deck-empty")).toBeTruthy();
    expect(screen.queryByTestId("brf-deck-card")).toBeNull();
  });
});
