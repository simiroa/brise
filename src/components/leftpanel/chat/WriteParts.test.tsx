import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { PlannedWrite } from "../../../lib/commands.gen";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
}));
vi.mock("../../../stores/notes", () => ({
  useNotesStore: { getState: () => ({ loadTree: vi.fn().mockResolvedValue(undefined), reloadActive: vi.fn().mockResolvedValue(undefined) }) },
}));

import { WriteChips } from "./WriteParts";
import { chatParts } from "./chatParts";
import { parsePetMessageMeta } from "../../../plugins/pet/bridge/petChatHistory";
import { AiAgentReviewModal, LazyChatMarkdown, LazyWritePreviews } from "../../../lazySurfaces";
import { t } from "../../../i18n/t";
import { sha16 } from "../../../lib/hunks";
import { useChatInbox } from "../../../lib/chatInbox";

beforeAll(async () => {
  await Promise.all([AiAgentReviewModal.preload(), LazyChatMarkdown.preload(), LazyWritePreviews.preload()]); // 부하에서 1초를 넘긴 첫 로드가 플레이크였다
});

let seq = 0;
const w = (tool: string, summary: string, fromWeb = false): PlannedWrite => ({
  id: `w${++seq}`,
  tool,
  args: { note_id: "n1", title: summary, body: `${summary} 본문` },
  summary,
  note_id: "n1",
  note_title: "회의록",
  from_web: fromWeb,
});

const applyCalls = () => callMock.mock.calls.filter((c) => c[0] === "chat_plan_apply");

describe("쓰기 제안 파트(W9)", () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockImplementation(async (cmd: string) =>
      cmd === "chat_plan_apply" ? { applied: 1, undo_token: "chat-plan:x" } : { undone: 1, conflicts: 0, unrestorable: 0, skipped: [] },
    );
  });

  // C1(PLAN-2026-11-17): 다시 켠 앱 — 메시지 meta 의 적용 기록만으로 "적용됨" 이고 [적용] 칩이 다시 뜨지 않는다.
  it("shows the persisted apply record from message meta without applying again", () => {
    const one = { ...w("section_create", "요약"), id: "persisted-1" };
    render(<WriteChips writes={[one]} stale={false} applied={{ applied: 1, undoToken: "chat-plan:p" }} />);
    expect(screen.getByTestId("chat-writes-done")).toBeTruthy();
    expect(screen.queryByTestId("chat-writes-apply")).toBeNull();
    expect(applyCalls()).toHaveLength(0);
  });

  it("1건 → [적용] 칩 → chat_plan_apply 한 번, 되돌리기 → chat_plan_undo", async () => {
    const one = w("section_create", "요약");
    render(<WriteChips writes={[one]} stale={false} />);
    expect((await screen.findByTestId("chat-write-preview")).textContent).toContain("요약 본문");
    expect(screen.queryByTestId("chat-writes-review")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-writes-apply"));
    await waitFor(() => expect(screen.getByTestId("chat-writes-done")).toBeTruthy());
    expect(applyCalls()).toHaveLength(1);
    expect(applyCalls()[0][1]).toEqual({ items: [{ tool: "section_create", args: one.args }], write_id: one.id });
    fireEvent.click(screen.getByTestId("chat-writes-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("chat_plan_undo", { undo_token: "chat-plan:x", write_id: one.id }));
    await waitFor(() => expect(screen.getByTestId("chat-writes-apply")).toBeTruthy());
    expect(screen.queryByTestId("chat-writes-web")).toBeNull();
  });

  it("3건 → [쓰기 3건 검토] → 모달 체크박스(웹 항목은 기본 해제) → 체크한 것만 적용", async () => {
    const a = w("section_create", "요약");
    const b = w("note_set_status", "done");
    const c = w("attachment_add_link", "https://web.test", true);
    render(<WriteChips writes={[a, b, c]} stale={false} />);
    expect(screen.queryByTestId("chat-writes-apply")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-writes-review"));
    const boxA = (await screen.findByTestId(`ai-plan-action-${a.id}`)) as HTMLInputElement;
    const boxB = screen.getByTestId(`ai-plan-action-${b.id}`) as HTMLInputElement;
    const boxC = screen.getByTestId(`ai-plan-action-${c.id}`) as HTMLInputElement;
    expect([boxA.checked, boxB.checked, boxC.checked]).toEqual([true, true, false]);
    expect(screen.getByTestId(`ai-plan-badge-${c.id}-web`)).toBeTruthy();
    fireEvent.click(boxB); // 상태 변경은 뺀다
    fireEvent.click(screen.getByTestId("ai-plan-apply"));
    await waitFor(() => expect(screen.getByTestId("chat-writes-done")).toBeTruthy());
    expect(applyCalls()).toHaveLength(1);
    expect((applyCalls()[0][1] as { items: { tool: string }[] }).items.map((i) => i.tool)).toEqual(["section_create"]);
  });

  // PLAN-2026-12-02 B1: 폰(브라우저 모드)은 한 건만 적용 — 단건 칩은 보이고 묶음은 그리지 않는다(원격 가드가 묶음을 400).
  it("browser mode: a single write shows its chip, a bundle renders nothing", () => {
    sessionStorage.setItem("brise_sync_token", "t");
    try {
      const { unmount } = render(<WriteChips writes={[w("section_create", "요약")]} stale={false} />);
      expect(screen.getByTestId("chat-writes-apply")).toBeTruthy();
      unmount();
      render(<WriteChips writes={[w("section_create", "가"), w("section_create", "나")]} stale={false} />);
      expect(screen.queryByTestId("chat-writes-review")).toBeNull();
    } finally {
      sessionStorage.removeItem("brise_sync_token");
    }
  });

  it("1건이 웹 턴 제안이면 칩에 웹 근거 배지", () => {
    render(<WriteChips writes={[w("attachment_add_link", "https://web.test", true)]} stale={false} />);
    expect(screen.getByTestId("chat-writes-web")).toBeTruthy();
  });

  it("적용 실패(call 이 throw) → 칩이 그대로 남는다(되돌릴 것 없음)", async () => {
    callMock.mockRejectedValueOnce(new Error("item 1: boom"));
    render(<WriteChips writes={[w("note_create", "새 노트")]} stale={false} />);
    fireEvent.click(screen.getByTestId("chat-writes-apply"));
    await waitFor(() => expect(applyCalls()).toHaveLength(1));
    expect(screen.queryByTestId("chat-writes-done")).toBeNull();
    expect(screen.getByTestId("chat-writes-apply")).toBeTruthy();
  });

  it("meta: 정상은 plannedWrites(적용 가능), 잘린 것은 stub → stale 파트(적용 불가)", () => {
    const full = parsePetMessageMeta(JSON.stringify({ planned_writes: [{ id: "a", tool: "note_create", args: { title: "t", body: "b" }, summary: "t", from_web: false }] }));
    expect(full.plannedWrites?.[0].args).toEqual({ title: "t", body: "b" });
    const cut = parsePetMessageMeta(JSON.stringify({ planned_truncated: true, planned_writes: [{ id: "a", tool: "note_create", summary: "t", from_web: false }] }));
    expect(cut.plannedWrites).toBeUndefined();
    const parts = chatParts({ role: "assistant", text: "x", ...cut }, "x");
    expect(parts.find((p) => p.kind === "writes")).toMatchObject({ stale: true });
    render(<WriteChips writes={cut.plannedStubs ?? []} stale />);
    expect(screen.getByTestId("chat-writes-stale")).toBeTruthy();
    expect(screen.queryByTestId("chat-writes-apply")).toBeNull();
  });

  // chat-answer-ui W3 — 적용 전 미리보기.
  it("section_update: diff against the body read now; a moved token shows 'changed since'", async () => {
    const upd: PlannedWrite = {
      id: "u1",
      tool: "section_update",
      args: { note_id: "n1", section_id: "s1", section: "할 일", body: "a\nB\nc", expected_updated_at: "t1" },
      summary: "할 일",
      note_id: "n1",
      note_title: "회의록",
      from_web: false,
    };
    callMock.mockImplementation(async (cmd: string) => (cmd === "note_get" ? { sections: [{ id: "s1", body_md: "a\nb\nc", updated_at: "t2" }] } : {}));
    render(<WriteChips writes={[upd]} stale={false} />);
    const diff = await screen.findByTestId("chat-write-diff");
    expect([...diff.querySelectorAll("[data-op]")].map((d) => d.getAttribute("data-op"))).toEqual(["same", "del", "add", "same"]);
    expect(screen.getByTestId("chat-write-changed")).toBeTruthy();
  });

  it("new section / note: the body preview shows the first lines and expands", async () => {
    const one = { ...w("note_create", "긴 노트"), args: { title: "긴 노트", body: "**하나**\n둘\n셋\n넷\n다섯\n여섯" } };
    render(<WriteChips writes={[one]} stale={false} />);
    const card = await screen.findByTestId("chat-write-preview");
    await waitFor(() => expect(card.textContent).toContain("넷"));
    expect(card.textContent).not.toContain("다섯");
    await waitFor(() => expect(card.querySelector("strong")?.textContent).toBe("하나")); // 답 본문과 같은 렌더러(W6)
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    await waitFor(() => expect(card.textContent).toContain("여섯"));
  });

  // chat-answer-ui W6 — 여러 건은 한 줄 목록, 본문 있는 것만 펼친다(펼치기 전엔 노트를 읽지 않는다).
  it("several writes: one line each; a body opens on demand", async () => {
    const upd = { ...w("section_update", "할 일"), args: { note_id: "n1", section_id: "s1", section: "할 일", body: "새 본문", expected_updated_at: "t" } };
    callMock.mockImplementation(async (cmd: string) => (cmd === "note_get" ? { sections: [{ id: "s1", body_md: "옛 본문", updated_at: "t" }] } : {}));
    render(<WriteChips writes={[upd, w("note_set_status", "done")]} stale={false} />);
    const rows = await screen.findAllByTestId("chat-write-preview");
    expect(rows).toHaveLength(2);
    expect(callMock.mock.calls.filter((c) => c[0] === "note_get")).toHaveLength(0);
    const d = rows[0].querySelector("details")!;
    d.open = true;
    fireEvent(d, new Event("toggle"));
    expect((await screen.findByTestId("chat-write-diff")).textContent).toContain("새 본문");
    expect(rows[1].querySelector("details")).toBeNull();
  });

  // chat-answer-ui W9 — 덩어리 골라 적용.
  describe("덩어리 고르기", () => {
    const BASE = "머리\n가\n중간\n나\n중간2\n다\n";
    const NEXT = "머리\n가나다\n중간\n나나\n중간2\n다다";
    let n = 0;
    /** 서버 흉내 — 토큰이 다르면(본문이 제안 때와 같지 않은 한) 거절, 적용하면 토큰을 올리고 되돌리면 본문만 되돌린다. */
    async function setup(base = BASE, next = NEXT) {
      const id = `hunk${++n}`;
      const sec = { id: "s1", body_md: base, updated_at: "t1" };
      let tick = 1;
      const base_sha = await sha16(base);
      callMock.mockImplementation(async (cmd: string, a: { items?: { args: { body: string } }[] }) => {
        if (cmd === "note_get") return { sections: [{ ...sec }] };
        if (cmd === "chat_plan_undo") {
          Object.assign(sec, { body_md: base, updated_at: `t${++tick}` });
          return { undone: 1, conflicts: 0, unrestorable: 0, skipped: [] };
        }
        if (cmd === "chat_plan_apply") {
          if (sec.body_md !== base) throw { code: "CONFLICT", message: "conflict: chat_section_changed: item 1" };
          Object.assign(sec, { body_md: a.items![0].args.body, updated_at: `t${++tick}` });
          return { applied: 1, undo_token: "chat-plan:h", targets: [], snapshots: 1, section_updated_at: sec.updated_at };
        }
        return {};
      });
      const write: PlannedWrite = { id, tool: "section_update", args: { note_id: "n1", section_id: "s1", section: "할 일", body: next, expected_updated_at: "t1", base_sha }, summary: "할 일", note_id: "n1", note_title: "회의록", from_web: false };
      return { write, sec };
    }
    const boxes = async () => (await screen.findAllByTestId("chat-write-hunk")).map((h) => h.querySelector("input") as HTMLInputElement);
    const applyBtn = () => screen.getByTestId("chat-writes-apply") as HTMLButtonElement;

    it("all on by default = the stored proposal goes out untouched; none on = apply disabled", async () => {
      const { write } = await setup();
      render(<WriteChips writes={[write]} stale={false} />);
      const bs = await boxes();
      expect(bs.map((b) => b.checked)).toEqual([true, true, true]);
      expect(applyBtn().textContent).toBe(t("search.chat_writes_apply_hunks", { n: 3, total: 3 }));
      bs.forEach((b) => fireEvent.click(b));
      expect(applyBtn().textContent).toBe(t("search.chat_writes_apply_hunks", { n: 0, total: 3 }));
      expect(applyBtn().disabled).toBe(true);
      bs.forEach((b) => fireEvent.click(b));
      fireEvent.click(applyBtn());
      await screen.findByTestId("chat-writes-done");
      expect(applyCalls()[0][1]).toEqual({ items: [{ tool: "section_update", args: write.args }], write_id: write.id });
      expect(screen.getByTestId("chat-writes-done").textContent).toContain(t("search.chat_writes_done", { n: 1 }));
      expect(screen.queryByTestId("chat-write-left")).toBeNull();
    });

    it("two of three: composed body goes out, the rest stays as 'not applied', undo lets you pick again", async () => {
      const { write, sec } = await setup();
      render(<WriteChips writes={[write]} stale={false} />);
      fireEvent.click((await boxes())[1]);
      expect(applyBtn().textContent).toBe(t("search.chat_writes_apply_hunks", { n: 2, total: 3 }));
      fireEvent.click(applyBtn());
      await screen.findByTestId("chat-writes-done");
      expect(sec.body_md).toBe("머리\n가나다\n중간\n나\n중간2\n다다\n");
      expect((applyCalls()[0][1] as { hunks: boolean[] }).hunks).toEqual([true, false, true]);
      expect(screen.getByTestId("chat-writes-done").textContent).toContain(t("search.chat_writes_done_hunks", { n: 2, total: 3 }));
      const left = await screen.findByTestId("chat-write-left");
      expect([...left.querySelectorAll('[data-op="add"],[data-op="del"]')].map((d) => d.textContent)).toEqual(["−나", "+나나"]);
      fireEvent.click(screen.getByTestId("chat-writes-undo"));
      const again = await boxes();
      expect(sec.body_md).toBe(BASE);
      expect(again.map((b) => b.checked)).toEqual([true, true, true]);
      fireEvent.click(again[0]);
      fireEvent.click(applyBtn());
      await screen.findByTestId("chat-writes-done");
      expect(sec.body_md).toBe("머리\n가\n중간\n나나\n중간2\n다다\n");
    });

    it("reopened: the record in meta draws the same state; a section edited since then shows only the count", async () => {
      const { write, sec } = await setup();
      sec.body_md = "머리\n가나다\n중간\n나\n중간2\n다다\n";
      const meta = parsePetMessageMeta(JSON.stringify({ writes_applied: { applied: 1, undo_token: "chat-plan:h", hunks: [true, false, true], section_updated_at: "t1" } }));
      const { unmount } = render(<WriteChips writes={[write]} stale={false} applied={meta.writesApplied} />);
      expect(screen.getByTestId("chat-writes-done").textContent).toContain(t("search.chat_writes_done_hunks", { n: 2, total: 3 }));
      expect((await screen.findByTestId("chat-write-left")).textContent).toContain("나나");
      unmount();
      sec.updated_at = "t9";
      render(<WriteChips writes={[write]} stale={false} applied={meta.writesApplied} />);
      await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "note_get")).toHaveLength(2));
      expect(screen.queryByTestId("chat-write-left")).toBeNull();
    });

    it("a section edited after the preview: refused with the reason and [다시 제안받기], nothing recorded", async () => {
      const { write, sec } = await setup();
      render(<WriteChips writes={[write]} stale={false} />);
      fireEvent.click((await boxes())[0]);
      Object.assign(sec, { body_md: "사람이 고침", updated_at: "t5" });
      fireEvent.click(applyBtn());
      expect((await screen.findByTestId("chat-write-changed")).textContent).toBe(t("search.chat_write_changed_since"));
      expect(screen.queryByTestId("chat-writes-apply")).toBeNull();
      expect(sec.body_md).toBe("사람이 고침");
      fireEvent.click(screen.getByTestId("chat-write-reask"));
      expect(useChatInbox.getState().refs.slice(-1)[0]?.ref).toEqual({ t: "proposal", write_id: write.id });
      useChatInbox.setState({ refs: [], draft: "" });
    });

    it("what you see is what you pick: CRLF body has one box per visible change, one change has no box", async () => {
      const { write } = await setup(BASE.replace(/\n/g, "\r\n"));
      const { unmount } = render(<WriteChips writes={[write]} stale={false} />);
      expect(await boxes()).toHaveLength(3);
      expect(screen.getByTestId("chat-write-diff").querySelectorAll('[data-op="del"]')).toHaveLength(3);
      unmount();
      const one = await setup("가\n나\n", "가\n다");
      render(<WriteChips writes={[one.write]} stale={false} />);
      await screen.findByTestId("chat-write-diff");
      expect(screen.queryByTestId("chat-write-hunk")).toBeNull();
      expect(applyBtn().textContent).toBe(t("search.chat_writes_apply"));
    });
  });
});
