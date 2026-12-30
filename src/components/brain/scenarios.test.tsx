import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RolesCard } from "./RolesCard";
import { BRAIN_DEFAULTS } from "../settings/useBrain";
import { useSettingsStore } from "../../stores/settings";
import type { AutomationGroup, AutomationStep, Folder } from "../../lib/commands.gen";
import { groupLines, type LineCtx } from "./actionModel";

// 사용 시나리오 — 키보드만으로 칩 메뉴, 새 줄 채우기 → 검사 → 실행, 검사 실패의 줄 표시, 안 맞은 채 [지금 실행], 로케일별 문장.
// 모의는 RolesCard.test.tsx 와 같은 모양(invoke 만 가짜).

const { notice } = vi.hoisted(() => ({ notice: vi.fn() }));
let failCmd = new Map<string, string>();
let checkReport: Record<string, unknown> = { ok: true, issues: [], warnings: [], passed_at: "2026-11-12T00:00:00Z" };
let groups: Array<Record<string, unknown>> = [];

const step = (id: string, extra: Record<string, unknown> = {}) => ({
  id, step_no: 0, kind: "meta", builtin_key: null, name: id, instruction: "", condition: "", scope: { folders: ["rec"] }, result: { where: "note_itself" },
  config: { fields: ["tags"] }, notify: null, input_source: "folder", held: false, rides_tidy: false, trial_left: 0, scope_folders: [], dest_folders: [], ...extra,
});
const group = (id: string, name: string, steps: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  id, name, trigger_kind: "manual", trigger: {}, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: steps.map((s) => s.id), step_rows: steps, ...extra,
});

const order: string[] = [];
const callMock = vi.fn(async (cmd: string, args?: Record<string, any>) => {
  order.push(cmd);
  if (failCmd.has(cmd)) throw Object.assign(new Error(failCmd.get(cmd)), { code: "VALIDATION" });
  switch (cmd) {
    case "automation_list":
      return { roles: [], paused: false, builtins: [{ id: "t1", key: "tidy", enabled: true }], tidy_profile_id: "", groups };
    case "automation_save":
      return { id: args?.id ?? "new-step" };
    case "automation_group_save":
      return { ...(groups.find((g) => g.id === args?.group_id) as object), trigger_kind: args?.trigger_kind, trigger: args?.trigger };
    case "automation_group_check":
      return checkReport;
    case "automation_card_save_frame":
      return groups.find((g) => g.id === args?.group_id);
    case "brain_runs_list":
      return { runs: [] };
    default:
      return { ok: true };
  }
});
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string, Record<string, any>])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string, Record<string, any>])),
  emitNotice: (m: string) => notice(m),
  registerFlush: vi.fn(),
}));
vi.mock("../../lib/tauriListen", () => ({ listenMany: () => () => {} }));
vi.mock("../../lib/undo", () => ({ showUndoToast: vi.fn(), scheduleUndoableDelete: vi.fn() }));

const folders = [
  { id: "inbox", name: "Inbox", auto_role: "source", rules: null },
  { id: "rec", name: "Record", auto_role: "record", rules: null },
  { id: "mat", name: "Material", auto_role: "material", rules: null },
] as unknown as Folder[];

const calls = (cmd: string) => callMock.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, any>);
const renderCard = () => render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled builtin={{ settings: BRAIN_DEFAULTS, save: async () => true }} />);
const card = (id: string) => document.querySelector(`[data-group-id="${id}"]`) as HTMLElement;
const expand = async (id: string) => {
  await userEvent.click(within(card(id)).getByTestId("action-toggle"));
  return within(card(id));
};
const slotEl = (key: string) => card("gu").querySelector(`[data-slot="${key}"]`) as HTMLElement;

beforeEach(() => {
  failCmd = new Map();
  checkReport = { ok: true, issues: [], warnings: [], passed_at: "2026-11-12T00:00:00Z" };
  notice.mockClear();
  callMock.mockClear();
  order.length = 0;
  groups = [
    group("gu", "주간 정리", [step("m2"), step("m3", { step_no: 1, input_source: "prev", config: { fields: ["status"] } })], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "09:00", start: "2026-01-01" }, passed: true, passed_at: "2026-11-12T00:00:00Z" }),
  ];
});

describe("시나리오 — 키보드만", () => {
  it("조건 칸 Enter 로 메뉴를 열고 ↑↓ 로 옮겨 Enter 로 고르면 그 칸만 저장 · 메뉴가 닫히고 포커스는 칸으로", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findAllByTestId("action-card");
    await expand("gu");
    const kind = await waitFor(() => slotEl("when.kind"));
    kind.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByTestId("frame-menu");
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    const first = document.activeElement as HTMLElement;
    await user.keyboard("{ArrowDown}");
    const down = document.activeElement as HTMLElement;
    expect(down).not.toBe(first);
    expect(down.dataset.v).toBe("interval"); // 지금 값(되면) 다음 = 마다
    await user.keyboard("{Enter}");
    // 칸이 원본(F1) — 조건 칸만 구조 값으로 저장한다(줄 글 없음).
    await waitFor(() => expect(calls("automation_card_save_frame")).toHaveLength(1));
    expect(calls("automation_card_save_frame")[0]).toMatchObject({ group_id: "gu", when: { trigger_kind: "repeat", trigger: { interval_hours: 3 } } });
    expect(calls("automation_card_save_frame")[0].steps).toBeUndefined();
    await waitFor(() => expect(screen.queryByTestId("frame-menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(slotEl("when.kind")));
  });

  it("Esc 는 메뉴를 닫고(저장 없음) 칸을 다시 눌러 열 수 있다", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findAllByTestId("action-card");
    await expand("gu");
    fireEvent.click(await waitFor(() => slotEl("when.kind")));
    await screen.findByTestId("frame-menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("frame-menu")).toBeNull());
    expect(calls("automation_card_save_frame")).toHaveLength(0);
    fireEvent.click(slotEl("when.kind"));
    expect(await screen.findByTestId("frame-menu")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("frame-menu")).toBeNull());
  });

  it("Esc 로 닫고 한 프레임 안에 다시 열어도 포커스는 새 메뉴 안에 남는다", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    await expand("gu");
    fireEvent.click(await waitFor(() => slotEl("when.kind")));
    const raf: FrameRequestCallback[] = [];
    const spy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => raf.push(cb));
    try {
      fireEvent.keyDown(await screen.findByTestId("frame-menu"), { key: "Escape" });
      fireEvent.click(slotEl("when.kind"));
      const menu = await screen.findByTestId("frame-menu");
      await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
      raf.forEach((cb) => cb(0)); // 늦게 온 포커스 되돌리기
      expect(menu.contains(document.activeElement)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

/** 검사 = 카드의 [검사하고 저장](D5 — 모달을 거치지 않는다). */
const runCheck = async (c: ReturnType<typeof within>) => {
  await userEvent.click(await c.findByTestId("action-check-open"));
};

describe("시나리오 — 검사 실패는 맞는 행동에", () => {
  it("둘째 행동의 문제는 둘째 행동만 붉게 · 줄 번호 3 으로 가리키고 · 그 상태로 실행하지 않는다", async () => {
    checkReport = { ok: false, issues: [{ step_id: "m3", code: "prev_on_first_step", params: {} }], warnings: [], passed_at: null };
    groups = [{ ...groups[0], passed: false, passed_at: "2026-11-11T00:00:00Z" }];
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    await userEvent.click(c.getByTestId("action-run")); // ▶ = 검사부터 — 실패하면 카드에 문제를 보인다
    const list = await c.findByTestId("action-issues");
    expect(list.querySelector('li[data-code="prev_on_first_step"] .ckl__n')!.textContent).toBe("3"); // 조건=1 · 첫 행동=2 · 둘째 행동=3
    expect(card("gu").querySelector('[data-step-id="m3"]')!.hasAttribute("data-bad")).toBe(true);
    expect(card("gu").querySelector('[data-step-id="m2"]')!.hasAttribute("data-bad")).toBe(false);
    expect(c.getByTestId("action-status").getAttribute("data-status")).toBe("fail");
    await userEvent.click(c.getByTestId("action-run"));
    expect(calls("brain_run_group")).toHaveLength(0);
  });

  it("고친 뒤엔 이전 실패 표시가 남지 않는다 — 다시 검사해 통과하면 행동·이슈가 지워진다", async () => {
    checkReport = { ok: false, issues: [{ step_id: "m3", code: "destructive_words", params: { word: "delete" } }], warnings: [], passed_at: null };
    groups = [{ ...groups[0], passed: false, passed_at: "2026-11-11T00:00:00Z" }];
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    await runCheck(c);
    await c.findByTestId("action-issues");
    expect(card("gu").querySelector("[data-bad]")).toBeTruthy();
    checkReport = { ok: true, issues: [], warnings: [], passed_at: "2026-11-12T01:00:00Z" };
    await runCheck(c);
    await waitFor(() => expect(card("gu").querySelector("li[data-code]")).toBeNull());
    expect(card("gu").querySelector("[data-bad]")).toBeNull();
  });
});

describe("시나리오 — 검사 안 한 채 [지금 실행]", () => {
  it("검사 필요 상태에서 누르면 검사부터 하고(brain_run_group 보다 앞) 통과하면 실행한다", async () => {
    groups = [{ ...groups[0], passed: false, passed_at: "2026-11-11T00:00:00Z" }];
    renderCard();
    await screen.findAllByTestId("action-card");
    expect(within(card("gu")).getByTestId("action-status").getAttribute("data-status")).toBe("needs");
    await userEvent.click(within(card("gu")).getByTestId("action-run"));
    await waitFor(() => expect(calls("brain_run_group")).toContainEqual({ group_id: "gu" }));
    expect(order.indexOf("automation_group_check")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("automation_group_check")).toBeLessThan(order.indexOf("brain_run_group"));
  });

  it("검사가 실패하면 실행하지 않고 실패 상태로 표시한다", async () => {
    groups = [{ ...groups[0], passed: false, passed_at: "2026-11-11T00:00:00Z" }];
    checkReport = { ok: false, issues: [{ step_id: null, code: "empty_group", params: {} }], warnings: [], passed_at: null };
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gu")).getByTestId("action-run"));
    await waitFor(() => expect(calls("automation_group_check")).toHaveLength(1));
    expect(calls("brain_run_group")).toHaveLength(0);
    await waitFor(() => expect(within(card("gu")).getByTestId("action-status").getAttribute("data-status")).toBe("fail"));
  });

  // BUG: [지금 실행] 안의 검사가 실패해도 카드가 접힌 채라 이슈 목록(왜 실패했는지)이 안 보인다 — group_not_checked 거절 땐 펼쳐지는 것과 다르다.
  it("실행 전 검사 실패 시 카드가 펼쳐져 이슈가 보인다", async () => {
    groups = [{ ...groups[0], passed: false, passed_at: "2026-11-11T00:00:00Z" }];
    checkReport = { ok: false, issues: [{ step_id: null, code: "empty_group", params: {} }], warnings: [], passed_at: null };
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gu")).getByTestId("action-run"));
    await waitFor(() => expect(card("gu").dataset.open).toBe("true"));
  });

  it("서버가 group_not_checked 로 거절하면(검사 뒤 누가 고침) 문구를 알리고 검사 필요로 표시한다", async () => {
    failCmd.set("brain_run_group", "group_not_checked: this action changed since its last check — run the check first");
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gu")).getByTestId("action-run"));
    await waitFor(() => expect(notice).toHaveBeenCalledWith(expect.stringContaining("run the check")));
    expect(within(card("gu")).getByTestId("action-status").getAttribute("data-status")).toBe("needs");
  });
});

// ── 로케일별 문장 ───────────────────────────────────────────────────────────────────────

const sgroup = (id: string, steps: AutomationStep[], extra: Partial<AutomationGroup> = {}): AutomationGroup =>
  ({ id, name: id, trigger_kind: "manual", trigger: {}, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: steps.map((s) => s.id), step_rows: steps, ...extra }) as unknown as AutomationGroup;
const sstep = (id: string, extra: Partial<AutomationStep> = {}): AutomationStep =>
  ({ id, step_no: 0, kind: "move", builtin_key: null, name: id, instruction: "", condition: "", scope: { folders: ["inbox"] }, result: { where: "note_itself", move_to: { folders: ["rec"] } }, config: {}, notify: null, input_source: "folder", held: false, rides_tidy: true, trial_left: 3, scope_folders: [], dest_folders: [], ...extra }) as unknown as AutomationStep;
const lctx = (gs: AutomationGroup[]): LineCtx => ({ folders, groups: gs, settings: BRAIN_DEFAULTS, presetName: () => undefined });

const TRIGGERS: Array<Partial<AutomationGroup>> = [
  { trigger_kind: "manual", trigger: {} },
  { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", times: ["07:00", "22:00"], start: "2026-01-01" } },
  { trigger_kind: "repeat", trigger: { rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", interval_hours: 3, start: "2026-01-01" } },
  { trigger_kind: "arrive", trigger: { event: "new", settle_min: 10 } },
  { trigger_kind: "arrive", trigger: { event: "edit", settle_min: 0 } },
  { trigger_kind: "arrive", trigger: { event: "tag", settle_min: 30, folder: "rec" } },
  { trigger_kind: "arrive", trigger: { event: "status", settle_min: 60 } },
  { trigger_kind: "arrive", trigger: { event: "moved", settle_min: 5 } },
  { trigger_kind: "arrive", trigger: { event: "new", count: 3, settle_min: 0 } },
  { trigger_kind: "after", trigger: { after_group_id: "g0", on: "fail" } },
  { trigger_kind: "after", trigger: { after_group_id: "g0", on: "ok" } },
  { trigger_kind: "after", trigger: { after_group_id: "g0", on: "done" } },
];

const HANGUL = /[가-힣ㄱ-ㅎㅏ-ㅣ]/;

describe.each(["en", "fr"] as const)("시나리오 — %s 문장", (lang) => {
  beforeEach(() => useSettingsStore.setState({ uiLang: lang } as never));
  afterEach(() => useSettingsStore.setState({ uiLang: "en" } as never));

  it("트리거 줄: 칩 순서 = 글 속 순서 · 한글·빈 {자리}·번역 키 잔재가 없다", () => {
    const g0 = sgroup("g0", [sstep("a")], { name: "Tidy" });
    for (const trig of TRIGGERS) {
      const g = sgroup("g1", [sstep("s1")], trig);
      const line = groupLines(g, lctx([g0, g]))[0];
      const text = line.toks.map((k) => k.label).join("");
      expect(text, JSON.stringify(trig)).not.toMatch(HANGUL);
      expect(text, JSON.stringify(trig)).not.toMatch(/[{}]|undefined|NaN|roles\./);
      expect(text.trim().length).toBeGreaterThan(0);
      let at = -1;
      for (const k of line.toks.filter((k) => k.label)) {
        const i = text.indexOf(k.label, at + 1);
        expect(i, `${JSON.stringify(trig)} · ${k.label}`).toBeGreaterThan(-1);
        expect(i).toBeGreaterThanOrEqual(at);
        at = i;
      }
    }
  });

  it("단계 줄(옮기기·메타, 앞 단계 입력, 조건): 폴더 칩이 문장 안에 제 이름대로 나오고 한국어 조사가 남지 않는다", () => {
    const variants: AutomationStep[] = [
      sstep("m"),
      sstep("t", { kind: "meta", config: { fields: ["tags"] }, result: { where: "note_itself" }, scope: { folders: ["rec", "mat"] } }),
      sstep("p", { kind: "meta", step_no: 1, input_source: "prev", config: { fields: ["status"] }, result: { where: "note_itself" }, scope: { folders: ["rec"], cond: { kind: "stale_days", n: 90 } } as never }),
      sstep("c", { kind: "meta", config: { fields: ["tags"] }, result: { where: "note_itself" }, scope: { folders: ["rec"], cond: { kind: "tag", tag: "meeting" } } as never }),
    ];
    for (const s of variants) {
      const g = sgroup("g1", [s]);
      const line = groupLines(g, lctx([g]))[1];
      const text = line.toks.map((k) => k.label).join("");
      expect(text, s.id).not.toMatch(HANGUL);
      expect(text, s.id).not.toMatch(/[{}]|undefined|NaN/);
      expect(text, s.id).not.toMatch(/\b(을|를|은|는|이|가|으로)\b/);
      // 폴더 칩은 글 속에 이름 그대로 들어 있고, 칩 순서 = 글 속 순서.
      let at = -1;
      for (const k of line.toks.filter((k) => k.label)) {
        const i = text.indexOf(k.label, at + 1);
        expect(i, `${s.id} · ${k.kind}:${k.label}`).toBeGreaterThan(-1);
        at = i;
      }
      for (const k of line.toks.filter((k) => k.kind === "folder" && !k.empty)) expect(["Unsorted", "À trier", "Record", "Material"].some((n) => k.label.includes(n)), `${s.id}:${k.label}`).toBe(true);
    }
  });

  it("결과(알림) 줄: 5값 모두 현지어 문구 — 번역 키가 그대로 새지 않는다", () => {
    for (const n of ["chat", "report", "fail", "approve", "silent"]) {
      const g = sgroup("g1", [sstep("s1", { notify: n } as never)]);
      const res = groupLines(g, lctx([g])).find((l) => l.type === "result")!;
      const label = res.toks.map((k) => k.label).join("");
      expect(label, n).not.toMatch(HANGUL);
      expect(label, n).not.toMatch(/roles\.|undefined/);
      expect(label.length).toBeGreaterThan(0);
    }
  });
});
