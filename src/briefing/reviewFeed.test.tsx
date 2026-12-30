import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, act } from "@testing-library/react";
import type { BrainProposal, BrainProposals } from "../lib/commands.gen";

const callMock = vi.fn();
const callSilentMock = vi.fn();
vi.mock("../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callSilentMock(...a),
  emitNotice: vi.fn(),
}));
const undoToast = vi.fn();
vi.mock("../lib/undo", () => ({ showUndoToast: (...a: unknown[]) => undoToast(...a) }));
let remote = false;
vi.mock("../lib/env", async (orig) => ({ ...(await orig<typeof import("../lib/env")>()), isBrowser: () => remote }));

let proposals: BrainProposals | null = null;
const proposalCalls = () => callSilentMock.mock.calls.filter((c) => c[0] === "brain_proposals").length;

import { FrameNoticeRows } from "../components/home/FrameNoticeRows";
import { useReviewFeed } from "./reviewFeed";
import { useSettingsStore } from "../stores/settings";
import { resetRequestCache } from "./requestCache";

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
const trial = (): BrainProposal => ({
  ...base, kind: "trial", id: "s9", title: "회의록 11/10", note_id: "n9",
  trial: { suggestion_id: "s9", role_name: "회의록은 기록으로", move_to: "기록", fields: ["tags"] },
});
const withMeta = (): BrainProposal => ({
  ...review("n1", "여행 메모"),
  meta_overwrite: [
    { suggestion_id: "s1", field: "date", current: "2026-05", proposed: "2024-03-05" },
    { suggestion_id: "s2", field: "region", current: "서울", proposed: "부산" },
  ],
});
const set = (items: BrainProposal[], enabled = true) => {
  proposals = { enabled, items };
  resetRequestCache(); // 같은 테스트 안에서 데이터를 바꿔도 60초 캐시가 옛 것을 돌려주지 않게
};

let open: (id: string) => void;
function Host() {
  const feed = useReviewFeed();
  return <FrameNoticeRows notices={[]} onAction={() => {}} onDismiss={() => {}} onSnooze={() => {}} review={feed} onOpenNote={open} />;
}
/** 마운트 + 조회 응답 반영까지. */
const mount = async () => {
  const r = render(<Host />);
  await act(async () => {});
  return r;
};
const head = (key: string) => document.querySelector<HTMLElement>(`[data-notice-toggle="${key}"]`)!;
const rowOf = (id: string) => head(`review:${id}`);

beforeEach(() => {
  sessionStorage.clear();
  callMock.mockReset().mockResolvedValue({});
  resetRequestCache();
  callSilentMock.mockReset().mockImplementation(async (cmd: string) => (cmd === "brain_proposals" ? proposals : {}));
  undoToast.mockReset();
  open = vi.fn() as unknown as (id: string) => void;
  remote = false;
  proposals = null;
  useSettingsStore.setState({ briefingHiddenBlocks: [], activeWorkspaceId: "ws1", uiLang: "en" } as never);
});

describe("변경 검토 줄 — 알림 목록 안의 줄(QA2 F2)", () => {
  it("브레인이 꺼져 있거나 데이터가 없거나 설정의 \"변경 제안\" 블록이 꺼져 있으면 줄이 없다", async () => {
    set([review("a", "A")], false);
    const off = await mount();
    expect(off.container.firstChild).toBeNull();
    off.unmount();
    proposals = null;
    expect((await mount()).container.firstChild).toBeNull();
    cleanup();
    set([review("a", "A")]);
    useSettingsStore.setState({ briefingHiddenBlocks: ["proposals"] } as never);
    expect((await mount()).container.firstChild).toBeNull();
  });

  it("한 건이면 한 줄 — 접힌 때는 제목만, 펼치면 종류·설명·[확인]·[나중에]. 머리 숫자는 1", async () => {
    set([review("a", "확인할 노트")]);
    await mount();
    expect(screen.getByTestId("home-reminder-notices").querySelector(".reminder-section-head")?.textContent).toContain("1");
    expect(rowOf("a").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("home-review-review:a").textContent).toBe("확인할 노트");
    expect(screen.queryByTestId("home-review-action-primary-review:a")).toBeNull();
    fireEvent.click(rowOf("a"));
    expect(screen.getByTestId("home-review-kind").textContent).toBe("Needs review");
    expect(screen.getByTestId("home-review-action-primary-review:a")).toBeTruthy();
    expect(screen.getByTestId("home-review-later-review:a")).toBeTruthy();
  });

  it("여러 건이면 \"검토할 것 N개\" 한 줄로 묶고, 펼치면 한 건씩 — 숫자는 건수", async () => {
    set([review("a", "첫째"), merge("m1", "m2"), rule()]);
    await mount();
    expect(screen.getByTestId("home-review-group").textContent).toContain("3 things to review");
    expect(screen.getByTestId("home-reminder-notices").querySelector(".reminder-section-head")?.textContent).toContain("3");
    expect(screen.queryByTestId("home-review-review:a")).toBeNull();
    fireEvent.click(head("review"));
    expect(screen.getByTestId("home-review-review:a")).toBeTruthy();
    expect(rowOf("a").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(rowOf("a"));
    fireEvent.click(head("merge:m1:m2"));
    expect(rowOf("a").getAttribute("aria-expanded")).toBe("false"); // 한 건만 펼쳐진다
    expect(screen.getByTestId("home-review-merge:m1:m2").textContent).toContain("m1제목 ← m2제목");
  });

  it("[나중에]는 줄을 접어 둔다 — 서버엔 쓰지 않고, 보류는 노트북별로 기억돼 다시 열어도 그대로, \"다시 검토\"로 되돌린다", async () => {
    set([review("a", "첫째"), review("b", "둘째")]);
    const first = await mount();
    fireEvent.click(head("review"));
    fireEvent.click(rowOf("a"));
    fireEvent.click(screen.getByTestId("home-review-later-review:a"));
    expect(callMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("home-review-review:a")).toBeNull();
    expect(screen.getByTestId("home-review-review:b")).toBeTruthy(); // 한 건 남아 한 줄이 된다
    first.unmount();
    await mount();
    expect(screen.queryByTestId("home-review-review:a")).toBeNull();
    fireEvent.click(screen.getByTestId("home-review-restore"));
    expect(screen.getByTestId("home-review-group").textContent).toContain("2 things to review");
  });

  it("남은 게 전부 보류면 줄은 없고 \"다시 검토\" 단추만 남는다", async () => {
    set([review("a", "혼자")]);
    await mount();
    fireEvent.click(rowOf("a"));
    fireEvent.click(screen.getByTestId("home-review-later-review:a"));
    expect(screen.queryByTestId("home-review-review:a")).toBeNull();
    expect(screen.getByTestId("home-review-restore")).toBeTruthy();
    fireEvent.click(screen.getByTestId("home-review-restore"));
    expect(screen.getByTestId("home-review-review:a")).toBeTruthy();
  });

  it("확인 필요: [확인] → brain_review_done 뒤에 줄을 치우고 다시 읽는다 — 포커스는 다음 줄로", async () => {
    set([review("a", "첫째"), review("b", "둘째"), review("c", "셋째")]);
    await mount();
    fireEvent.click(head("review"));
    fireEvent.click(rowOf("a"));
    const btn = screen.getByTestId("home-review-action-primary-review:a");
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "a" }));
    await waitFor(() => expect(screen.queryByTestId("home-review-review:a")).toBeNull());
    expect(proposalCalls()).toBeGreaterThanOrEqual(2); // 처리 뒤 다시 읽는다
    expect(document.activeElement).toBe(rowOf("b"));
    expect(screen.getByTestId("home-review-group").textContent).toContain("2 things to review");
  });

  it("처리가 실패하면(call 이 던짐) 줄은 그대로 남고 펼침도 유지된다 — 성공한 뒤에만 치운다", async () => {
    callMock.mockRejectedValueOnce(new Error("boom"));
    set([review("a", "첫째")]);
    await mount();
    fireEvent.click(rowOf("a"));
    fireEvent.click(screen.getByTestId("home-review-action-primary-review:a"));
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.getByTestId("home-review-review:a")).toBeTruthy();
    expect(rowOf("a").getAttribute("aria-expanded")).toBe("true");
    expect(proposalCalls()).toBe(1);
    expect((screen.getByTestId("home-review-action-primary-review:a") as HTMLButtonElement).disabled).toBe(false);
  });

  describe("값이 바뀌는 검토 — 덮어쓰기(날짜·지역)", () => {
    it("두 번째 거절만 실패하면 남은 제안만 표시한다", async () => {
      set([withMeta()]);
      await mount();
      fireEvent.click(rowOf("n1"));
      callMock.mockResolvedValueOnce({}).mockRejectedValueOnce(Error("region"));
      fireEvent.click(screen.getByTestId("home-review-action-keep-review:n1"));
      await waitFor(() => expect(screen.getAllByTestId("home-review-meta")).toHaveLength(1));
      expect(screen.getByTestId("home-review-meta").textContent).toContain("부산");
      fireEvent.click(screen.getByTestId("home-review-action-keep-review:n1"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "n1" }));
      expect(callMock.mock.calls.map(([, args]) => args.id)).toEqual(["s1", "s2", "s2", undefined]);
    });

    it("현재 → 제안 줄을 보이고 단추는 [그대로 두기]/[바꾸기] 둘뿐 — 하나로 줄이지 않고, Enter·접힌 줄 클릭으로는 처리되지 않는다", async () => {
      set([withMeta()]);
      await mount();
      fireEvent.click(rowOf("n1"));
      expect(screen.getAllByTestId("home-review-meta").map((e) => e.textContent)).toEqual(["Date: 2026-05 → 2024-03-05", "Place: 서울 → 부산"]);
      expect(screen.queryByTestId("home-review-action-primary-review:n1")).toBeNull();
      fireEvent.keyDown(rowOf("n1"), { key: "Enter" });
      fireEvent.keyDown(screen.getByTestId("home-review-review:n1"), { key: "Enter" });
      expect(callMock).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId("home-review-action-apply-review:n1"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "n1" }));
      expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s1", status: "accepted" });
      expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s2", status: "accepted" });
    });

    it("[그대로 두기]는 dismissed 로 처리하고, 실패하면 확인 필요를 풀지 않고 줄을 남긴다", async () => {
      set([withMeta()]);
      await mount();
      fireEvent.click(rowOf("n1"));
      callMock.mockRejectedValueOnce(new Error("boom"));
      fireEvent.click(screen.getByTestId("home-review-action-keep-review:n1"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s1", status: "dismissed" }));
      expect(callMock).not.toHaveBeenCalledWith("brain_review_done", expect.anything());
      expect(screen.getByTestId("home-review-review:n1")).toBeTruthy();
      await waitFor(() => expect((screen.getByTestId("home-review-action-keep-review:n1") as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByTestId("home-review-action-keep-review:n1"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "n1" }));
      expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s2", status: "dismissed" });
    });
  });

  it("역할 시험 운행: 역할 이름·할 결과를 보이고 [확인]은 accepted, [건너뛰기]는 dismissed — 폰에서는 빠진다", async () => {
    set([trial()]);
    await mount();
    fireEvent.click(head("trial:s9"));
    expect(screen.getByTestId("home-review-kind").textContent).toBe("Trial run");
    const text = screen.getByTestId("home-review-trial:s9").textContent!;
    expect(text).toContain("Move → 기록");
    expect(text).toContain("Fills: Tags");
    fireEvent.click(screen.getByTestId("home-review-action-primary-trial:s9"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s9", status: "accepted" }));
    cleanup();
    callMock.mockClear();
    sessionStorage.clear();
    set([trial()]);
    await mount();
    fireEvent.click(head("trial:s9"));
    fireEvent.click(screen.getByTestId("home-review-action-skip-trial:s9"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("suggestion_set_status", { id: "s9", status: "dismissed" }));
    cleanup();
    remote = true;
    const r = await mount();
    expect(r.container.firstChild).toBeNull();
  });

  it("합치기 제안: [합치기] → brain_topic_merge(keep, drop) + 되돌리기 토스트, 제목은 keep ← drop", async () => {
    callMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "brain_topic_merge" ? { run_id: "r1" } : {}));
    set([merge("k", "d")]);
    await mount();
    expect(screen.getByTestId("home-review-merge:k:d").textContent).toContain("k제목 ← d제목");
    fireEvent.click(head("merge:k:d"));
    fireEvent.click(screen.getByTestId("home-review-action-primary-merge:k:d"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_topic_merge", { keep_id: "k", drop_id: "d" }));
    expect(undoToast).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("home-review-merge:k:d")).toBeNull());
  });

  it("지침 제안: [지침에 추가] → chat_rule_add, [무시] → chat_signal_log(rule_dismiss) · 사유 한 줄(모르는 사유면 없다)", async () => {
    callMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "chat_rule_add" ? { added: true } : {}));
    set([rule()]);
    const a = await mount();
    fireEvent.click(head("rule:f1:no_evidence"));
    expect(a.container.textContent).toContain("Reason: No source");
    fireEvent.click(screen.getByTestId("home-review-action-primary-rule:f1:no_evidence"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("chat_rule_add", { folder_id: "f1", reason: "no_evidence", key: "f1:no_evidence" }));
    expect(undoToast).toHaveBeenCalledTimes(1);
    a.unmount();

    sessionStorage.clear();
    set([rule()]);
    const b = await mount();
    fireEvent.click(head("rule:f1:no_evidence"));
    fireEvent.click(screen.getByTestId("home-review-action-dismiss-rule:f1:no_evidence"));
    await waitFor(() => expect(callSilentMock).toHaveBeenCalledWith("chat_signal_log", { kind: "rule_dismiss", key: "f1:no_evidence" }));
    b.unmount();

    sessionStorage.clear();
    set([{ ...rule(), reason: "something_new" }]);
    const c = await mount();
    fireEvent.click(head("rule:f1:no_evidence"));
    expect(c.container.textContent).not.toContain("Reason:");
  });

  it("확인 필요는 왜 걸렸는지(수상함 / 분류 불확실)를 말하고, 이유를 모르면 옛 문구", async () => {
    for (const [flag, text] of [["suspicious", "suspicious content"], ["unsure", "classification was uncertain"], [null, "unclear or suspicious"]] as const) {
      sessionStorage.clear();
      set([{ ...review("a", "x"), flag }]);
      const r = await mount();
      fireEvent.click(head("review:a"));
      expect(r.container.textContent).toContain(text);
      r.unmount();
    }
  });

  it("\"이 노트 열기\" 는 주입된 열기로 — 확인 필요 = 그 노트, 합치기 = keep 주제, 지침 제안은 열 노트가 없다", async () => {
    set([review("a", "A")]);
    const a = await mount();
    fireEvent.click(head("review:a"));
    fireEvent.click(screen.getByTestId("home-review-open-review:a"));
    expect(open).toHaveBeenLastCalledWith("a");
    a.unmount();
    set([merge("k", "d")]);
    const m = await mount();
    fireEvent.click(head("merge:k:d"));
    fireEvent.click(screen.getByTestId("home-review-open-merge:k:d"));
    expect(open).toHaveBeenLastCalledWith("k");
    m.unmount();
    set([rule()]);
    await mount();
    fireEvent.click(head("rule:f1:no_evidence"));
    expect(document.querySelector('[data-testid^="home-review-open-"]')).toBeNull();
  });

  it("폰(원격): http 로 열린 [확인]만 — 합치기·지침 제안은 데스크톱 전용이라 빠진다", async () => {
    remote = true;
    set([merge("k", "d"), rule(), review("a", "확인만")]);
    await mount();
    expect(screen.queryByTestId("home-review-group")).toBeNull();
    expect(screen.getByTestId("home-review-review:a")).toBeTruthy();
  });
});
