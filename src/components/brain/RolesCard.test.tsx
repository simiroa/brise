import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RolesCard } from "./RolesCard";
import { STEP_DRAG } from "./ActionCard";
import { BRAIN_DEFAULTS } from "../settings/useBrain";

const { notice } = vi.hoisted(() => ({ notice: vi.fn() }));
let fail = new Set<string>();
let failMsg: Record<string, string> = {};
let failSaveAt = 0; // N번째 automation_save 를 거절(0 = 없음)
let saveCount = 0;
let saveDelay = 0;
let draftResp: Record<string, unknown> = { trigger_kind: "manual", trigger: {}, steps: [], notify: null, notes: [] };
let checkReport: Record<string, unknown> = { ok: true, issues: [], warnings: [], passed_at: "2026-11-12T00:00:00Z" };
let roles: Array<Record<string, unknown>> = [];
let groups: Array<Record<string, unknown>> = [];
let builtins: Array<Record<string, unknown>> = [];
let estimateResp: unknown = { ok: true }; // 기본 = 모양이 틀린 응답(카드가 줄만 숨긴다)

const step = (id: string, extra: Record<string, unknown> = {}) => ({
  id, step_no: 0, kind: "move", builtin_key: null, name: id, instruction: "", condition: "", scope: { folders: ["inbox"] }, result: { where: "note_itself", move_to: { folders: ["rec"] } },
  config: {}, notify: null, input_source: "folder", held: false, rides_tidy: true, trial_left: 3, scope_folders: [], dest_folders: [], ...extra,
});
const group = (id: string, name: string, steps: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  id, name, trigger_kind: "manual", trigger: {}, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: steps.map((s) => s.id), step_rows: steps, ...extra,
});
const role = (id: string, extra: Record<string, unknown> = {}) => ({
  id, kind: "meta", name: "태그", instruction: "참석자", condition: "", trigger_kind: "manual", trigger: {}, scope: { folders: ["rec"] }, result: { where: "note_itself", notify: "silent" },
  config: { fields: ["tags"], profile_id: "p1" }, grade_overrides: { add_meta: "approve" }, trial_left: 3, rank: 2, enabled: true, rides_tidy: false, scope_folders: [], dest_folders: [], ...extra,
});

/** 틀 저장 모의 — 칸 값을 그룹에 적용한다(폴더 참조 f:<id> · 알림 · 동사). 새 행동은 "new-<n>". */
const applyFrame = (a: Record<string, any>) => {
  const g = groups.find((x) => x.id === a.group_id) as Record<string, any>;
  const ids = (refs: string[]) => refs.map((r) => r.slice(2));
  if (a.steps) {
    g.step_rows = (a.steps as Record<string, any>[]).map((s, i) => {
      const old = (g.step_rows as Record<string, any>[]).find((r) => r.id === s.id) ?? step(`new-${i}`, { step_no: i, input_source: s.input ?? "folder", scope: {}, result: {} });
      const next = { ...old };
      if (s.verb) next.kind = s.verb;
      if (s.folders) next.scope = { folders: ids(s.folders) };
      if (s.memo !== undefined) next.instruction = s.memo;
      return next;
    });
    g.steps = (g.step_rows as Record<string, any>[]).map((r) => r.id);
  }
  if (a.notify) g.step_rows = (g.step_rows as Record<string, any>[]).map((r) => ({ ...r, notify: a.notify }));
  groups = groups.map((x) => (x.id === g.id ? { ...g } : x));
  return g;
};
let refineResp: Record<string, unknown> | null = null;
const callMock = vi.fn(async (cmd: string, args?: Record<string, any>) => {
  if (fail.has(cmd)) throw Object.assign(new Error(failMsg[cmd] ?? `${cmd} failed`), { code: "VALIDATION" });
  switch (cmd) {
    case "folder_list":
      return { folders: [], notes_by_folder: { gd: [{ id: "n-g", folder_id: "gd", title: "위키 운영 지침" }], free: [{ id: "n-x", folder_id: "free", title: "회의 메모" }], wk: [{ id: "n-w", folder_id: "wk", title: "회의 주제" }] } };
    case "automation_list":
      return { roles, paused: false, builtins, tidy_profile_id: "", groups };
    case "automation_save":
      if (failSaveAt && ++saveCount === failSaveAt) throw new Error("automation_save failed");
      if (saveDelay && !args?.id) await new Promise((r) => setTimeout(r, saveDelay));
      return { id: args?.id ?? "new-step" };
    case "automation_step_move":
      return { groups, removed_group_id: null };
    case "brain_runs_list": {
      const run = (id: string, automation_id: string) => ({ id, automation_id, automation_kind: "meta", trigger: "manual", dry_run: false, started_at: "2026-11-01T00:00:00Z", finished_at: null, status: "ok", notes_scanned: 3, applied_count: 2, skipped_count: 0, ai_calls: 1, model_used: null, redactions: 0, error_code: null, report: null, plan: null, pending_undo: 0 });
      return { runs: [run("run1", "m2"), run("run2", "elsewhere")] };
    }
    case "automation_group_check":
      return checkReport;
    case "automation_group_estimate":
      return estimateResp;
    case "automation_group_draft":
      return draftResp;
    case "brain_run_all":
      return { queued: 1, skipped_answer: 0 };
    case "brain_card_refine":
      return refineResp ?? { skipped_ai: true, when: null, steps: [], notify: null, changes: [], questions: [], system_problems: [], complete: true };
    case "automation_card_save_lines":
      return groups.find((g) => g.id === args?.group_id);
    case "automation_card_save_frame":
      return applyFrame(args ?? {});
    case "automation_group_save":
      return { ...(groups.find((g) => g.id === args?.group_id) as object), trigger_kind: args?.trigger_kind, trigger: args?.trigger };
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
// 줄 지우기의 5초 지연 커밋 — 테스트가 직접 커밋을 부른다.
const sched = vi.fn();
vi.mock("../../lib/undo", () => ({ showUndoToast: vi.fn(), scheduleUndoableDelete: (o: unknown) => sched(o) }));

const folders = [
  { id: "inbox", name: "받은편지함", auto_role: "source", rules: null },
  { id: "rec", name: "기록", auto_role: "record", rules: null },
  { id: "mat", name: "자료", auto_role: "material", rules: null },
  { id: "free", name: "자유", auto_role: null, rules: null },
  { id: "gd", name: "지침", auto_role: "guide", rules: null },
  { id: "wk", name: "위키", auto_role: "wiki", rules: null },
] as never[];

/** 틀 칸 · 열린 메뉴의 항목 · 틀 저장 호출. */
const slotOf = (gid: string, key: string) => card(gid).querySelector(`[data-slot="${key}"]`) as HTMLElement;
const itemOf = (v: string) => screen.getByTestId("frame-menu").querySelector(`[data-v="${v}"]`) as HTMLElement;
const saves = () => calls("automation_card_save_frame");
const calls = (cmd: string) => callMock.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, any>);
const renderCard = (aiEnabled = true) => render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled={aiEnabled} builtin={{ settings: BRAIN_DEFAULTS, save: async () => true }} />);
const dt = (type: string, payload: string) => ({ dataTransfer: { types: [type], setData: vi.fn(), getData: () => payload, effectAllowed: "" } });
const card = (id: string) => document.querySelector(`[data-group-id="${id}"]`) as HTMLElement;
const expand = async (id: string) => {
  await userEvent.click(within(card(id)).getByTestId("action-toggle"));
  return within(card(id));
};

/** 검사 = 카드의 [검사하고 저장] — 시스템 검사 + AI 다듬기 + 질문까지 카드에서(D5). 모달을 거치지 않는다. */
const runCheck = async (c: ReturnType<typeof within>) => {
  await userEvent.click(c.getByTestId("action-check-open"));
  await waitFor(() => expect(calls("automation_group_check").some((a) => !a.dry)).toBe(true));
};

describe("RolesCard — 액션 목록 (4차 V1b)", () => {
  beforeEach(() => {
    refineResp = null;
    fail = new Set();
    failMsg = {};
    failSaveAt = 0;
    saveCount = 0;
    saveDelay = 0;
    checkReport = { ok: true, issues: [], warnings: [], passed_at: "2026-11-12T00:00:00Z" };
    notice.mockClear();
    callMock.mockClear();
    sched.mockClear();
    builtins = [
      { id: "t1", key: "tidy", enabled: true },
      { id: "r1", key: "report", enabled: true },
    ];
    roles = [role("m2"), role("m1", { kind: "move", instruction: "", condition: "회의록", scope: { folders: ["inbox"] }, result: { where: "note_itself", move_to: { folders: ["rec"] } }, trigger_kind: "arrive", rides_tidy: true })];
    groups = [
      group("gt", "정돈", [step("t1", { builtin_key: "tidy", kind: "tidy", scope: { roles: ["source"] }, result: { move_to: { roles: ["material", "record"] } } }), step("m1", { step_no: 1, condition: "회의록" }), step("w1", { step_no: 2, builtin_key: "wiki", kind: "wiki", scope: {}, result: { into: { roles: ["wiki"] } } }), step("l1", { step_no: 3, builtin_key: "lint", kind: "lint", scope: { roles: ["wiki"] }, result: {} })], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "03:00", start: "2025-12-01" }, rank: 0 }),
      group("gu", "주간 정리", [step("m2", { kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, instruction: "참석자", rides_tidy: false })], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "09:00", start: "2026-01-01" }, rank: 1 }),
      group("gr", "보고서", [step("r1", { builtin_key: "report", kind: "report", scope: {}, result: {} })], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "03:00", start: "2025-12-01" }, rank: 2 }),
    ];
  });

  it("저장 그룹마다 접힌 카드 한 장 — 이름 · 한 줄 요약(트리거 — 행동 → 행동) · 켜짐, 탭 없음", async () => {
    renderCard();
    const cards = await screen.findAllByTestId("action-card");
    expect(cards.map((c) => c.dataset.groupId)).toEqual(["gt", "gu", "gr"]);
    expect(cards.every((c) => c.dataset.open === "false")).toBe(true);
    expect((within(card("gu")).getByTestId("action-name-input") as HTMLInputElement).value).toBe("주간 정리");
    // 접힌 줄 = 제목만(2026-11-18 오너) — 언제·단계는 펼친 틀에서.
    expect(card("gu").querySelector("[data-slot]")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("켜짐 스위치는 그룹 머리 단계의 automation_set_enabled — 실패하면 되돌린다", async () => {
    renderCard();
    const sw = await within(await screen.findByTestId("brain-roles-table")).findAllByTestId("action-enabled");
    await userEvent.click(sw[1]);
    await waitFor(() => expect(calls("automation_set_enabled")).toContainEqual({ id: "m2", enabled: false }));
    fail.add("automation_set_enabled");
    await userEvent.click(sw[0]);
    await waitFor(() => expect(calls("automation_set_enabled")).toContainEqual({ id: "t1", enabled: false }));
    await waitFor(() => expect(sw[0].getAttribute("aria-checked")).toBe("true"));
  });

  it("H1 — 머리줄은 접어도 펴도 같은 모양: 이름 입력은 같은 자리·같은 요소 · 머리줄 아무 데나 = 펼치기/접기 · 이름은 두 번 눌러야 그 자리 편집(벗어나면 automation_group_save)", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const head = () => Array.from(card("gu").querySelector(".ac__head")!.children).map((e) => e.getAttribute("data-testid") ?? e.className);
    const closed = head();
    const nameEl = within(card("gu")).getByTestId("action-name-input");
    await expand("gu");
    expect(head()).toEqual(closed); // 같은 요소·같은 순서
    expect(within(card("gu")).getByTestId("action-name-input")).toBe(nameEl); // 같은 노드(다시 만들지 않는다)
    expect(within(card("gu")).queryByTestId("action-check")).toBeNull(); // 머리줄에 ✓ 단추 없음(검사는 상태 줄·모달)
    expect((nameEl as HTMLInputElement).readOnly).toBe(true); // 한 번 누르기 = 펼치기
    fireEvent.click(nameEl);
    await waitFor(() => expect(card("gu").dataset.open).toBe("false")); // 머리줄 아무 데나 = 접기
    fireEvent.doubleClick(nameEl); // 두 번 = 그 자리 편집
    fireEvent.change(nameEl, { target: { value: "새 이름" } });
    fireEvent.blur(nameEl);
    await waitFor(() => expect(calls("automation_group_save")).toHaveLength(1));
    expect(calls("automation_group_save")[0]).toMatchObject({ group_id: "gu", name: "새 이름" });
  });

  it("머리줄 단추는 아이콘뿐 — [지금 실행]·[수정하기] 에 aria-label 과 title, 행동 ⚙ 도 이름표", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const run = within(card("gu")).getByTestId("action-run");
    const edit = within(card("gu")).getByTestId("action-edit");
    expect(run.getAttribute("aria-label")).toBe("Run now");
    expect(run.textContent).toBe("");
    expect(run.querySelector("svg")).toBeTruthy();
    expect(edit.getAttribute("aria-label")).toBe("Edit");
    expect(edit.getAttribute("title")).toBe("Edit");
    expect(edit.textContent).toBe("");
    await expand("gu");
    const gear = within(card("gu")).getByTestId("frame-step-gear");
    expect(gear.getAttribute("aria-label")).toBeTruthy();
    expect(gear.getAttribute("title")).toBeTruthy();
  });

  it("[수정하기] = 상세 설정 모달 — 내장 그룹은 그 모달, 사용자 그룹은 첫 단계의 역할 폼(AI 프로필 등)", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gu")).getByTestId("action-edit"));
    const modal = await screen.findByTestId("action-detail");
    expect(screen.queryByTestId("role-form")).toBeNull();
    expect(["form", "run", "log"].map((k) => !!screen.queryByTestId(`detail-tab-${k}`))).toEqual([true, true, true]); // H3 탭 셋
    expect(modal.querySelector('[data-testid="role-notify"]')).toBeNull();
    expect(modal.querySelector('[data-testid="role-folder-rules"]')).toBeNull();
    expect(modal.querySelector('[data-testid="detail-profile-m2"]')).toBeTruthy(); // 정돈에 안 실린 메타 = 자기 AI
    await waitFor(() => expect(within(modal).queryByTestId("brain-history-empty")).toBeNull()); // run1(m2) 만 — run2 는 다른 액션
    expect(calls("brain_runs_list")[0]).toMatchObject({ workspace_id: "ws" });
    fireEvent.change(screen.getByTestId("detail-name"), { target: { value: "새 이름" } });
    fireEvent.blur(screen.getByTestId("detail-name")); // 이름은 벗어나면 저장(정의가 아니라 상태)
    await waitFor(() => expect(calls("automation_group_save")).toHaveLength(1));
    expect(calls("automation_group_save")[0]).toMatchObject({ group_id: "gu", name: "새 이름" });
    expect(calls("automation_group_save")[0].rules).toBeUndefined(); // 이름만 — 규칙은 안 보낸다
    cleanup();
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gr")).getByTestId("action-edit")); // 보고서 = AI 없음, 기록 비어 있음
    const rep = await screen.findByTestId("action-detail");
    expect(within(rep).getByTestId("detail-no-ai")).toBeTruthy();
    await waitFor(() => expect(within(rep).getByTestId("brain-history-empty")).toBeTruthy());
    cleanup();
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gt")).getByTestId("action-edit")); // 정돈 = 정돈 AI 한 줄
    expect((await screen.findByTestId("action-detail")).querySelector('[data-testid="detail-profile-t1"]')).toBeTruthy();
  });

  it("그룹 끌어 놓기 → automation_group_reorder (새 순서)", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    fireEvent.dragStart(within(card("gu")).getByTestId("action-grip"), dt("application/x-brise-group", "gu"));
    fireEvent.dragOver(card("gt"), dt("application/x-brise-group", "gu"));
    fireEvent.drop(card("gt"), dt("application/x-brise-group", "gu"));
    await waitFor(() => expect(calls("automation_group_reorder")).toHaveLength(1));
    expect(calls("automation_group_reorder")[0]).toEqual({ workspace_id: "ws", group_ids: ["gu", "gt", "gr"] });
  });

  it("단계 줄 끌어 놓기 → automation_step_move — 어느 그룹·자리든 간다(정돈·보고서 그룹도) — 규칙 위반은 검사가 말한다", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    fireEvent.drop(card("gt"), dt(STEP_DRAG, JSON.stringify({ id: "m2", groupId: "gu" })));
    await waitFor(() => expect(calls("automation_step_move")).toHaveLength(1));
    expect(calls("automation_step_move")[0]).toEqual({ automation_id: "m2", group_id: "gt", step_no: 0 });
    // 정돈에 실린 m1 도 밖으로 간다 · 보고서 그룹도 받는다 — 분류 없는 그룹의 실린 단계는 검사(riding_without_classify)가 말한다
    fireEvent.drop(card("gu"), dt(STEP_DRAG, JSON.stringify({ id: "m1", groupId: "gt" })));
    fireEvent.drop(card("gr"), dt(STEP_DRAG, JSON.stringify({ id: "m2", groupId: "gu" })));
    await waitFor(() => expect(calls("automation_step_move")).toHaveLength(3));
  });

  it("AI 꺼짐 — 정돈 카드의 [지금 실행] 이 잠긴다(보고서는 모델이 없어 열려 있다)", async () => {
    renderCard(false);
    await screen.findAllByTestId("action-card");
    expect((within(card("gt")).getByTestId("action-run") as HTMLButtonElement).disabled).toBe(true);
    expect((within(card("gr")).getByTestId("action-run") as HTMLButtonElement).disabled).toBe(false);
  });

  it("[지금 실행] = brain_run_group — 정돈·사용자 그룹 모두 group_id 로", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gt")).getByTestId("action-run"));
    await waitFor(() => expect(calls("brain_run_group")).toContainEqual({ group_id: "gt" }));
    await userEvent.click(within(card("gu")).getByTestId("action-run"));
    await waitFor(() => expect(calls("brain_run_group")).toContainEqual({ group_id: "gu" }));
    expect(calls("brain_run_now")).toHaveLength(0);
    expect(notice).toHaveBeenCalledTimes(2);
  });

  it("brain_run_group 거절(VALIDATION 첫 토큰)은 문구로 — group_not_checked 면 카드를 펼친다 · 모르는 오류는 메시지 그대로", async () => {
    fail.add("brain_run_group");
    failMsg.brain_run_group = "group_not_checked: this action changed since its last check — run the check first";
    renderCard();
    await screen.findAllByTestId("action-card");
    await userEvent.click(within(card("gu")).getByTestId("action-run"));
    await waitFor(() => expect(notice).toHaveBeenCalledWith(expect.stringContaining("run the check")));
    await waitFor(() => expect(card("gu").dataset.open).toBe("true"));
    expect(within(card("gu")).getByTestId("action-status").getAttribute("data-status")).toBe("needs");
    for (const [msg, expected] of [["group_off: x", "turn it on"], ["brain_off: x", "second brain is off"], ["group_empty: x", "no steps"], ["boom", "boom"]] as const) {
      failMsg.brain_run_group = msg;
      notice.mockClear();
      await userEvent.click(within(card("gt")).getByTestId("action-run"));
      await waitFor(() => expect(notice).toHaveBeenCalledWith(expect.stringContaining(expected)));
    }
  });

  it("견적 — 바닥에 '노트 약 N개 · 토큰' 한 줄, 통과한 카드는 [미리 돌려보기] 가 단계마다 노트·AI 호출을 보이고 아무것도 저장하지 않는다", async () => {
    groups = [group("gv", "다른 정리", [step("m3", { kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, instruction: "x", rides_tidy: false })], { passed: true, passed_at: "2026-11-12T03:00:00Z", enabled: false })];
    estimateResp = { steps: [{ step_id: "m3", kind: "meta", notes: 240, calls: 8, tokens: 290000 }], notes: 240, calls: 8, tokens: 290000 };
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gv");
    expect((await c.findByTestId("action-estimate")).textContent).toBe("Each run touches about 240 notes · about 290k tokens");
    await userEvent.click(c.getByTestId("action-preview"));
    const panel = c.getByTestId("action-preview-panel");
    expect(panel.textContent).toContain("Line 2");
    expect(panel.textContent).toContain("240 notes · 8 AI calls");
    expect(calls("automation_save")).toHaveLength(0);
    estimateResp = { ok: true };
  });

  it("검사 상태 — passed=false 는 '검사 필요', passed=true 는 통과 날짜 · 검사 문제는 코드별 문구를 줄 번호와 함께", async () => {
    groups = [
      group("gu", "주간 정리", [step("m2", { kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, instruction: "참석자", rides_tidy: false })], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "09:00", start: "2026-01-01" }, passed: false, passed_at: "2026-11-11T00:00:00Z" }),
      group("gv", "다른 정리", [step("m3", { kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, instruction: "x", rides_tidy: false })], { passed: true, passed_at: "2026-11-12T03:00:00Z" }),
    ];
    renderCard();
    await screen.findAllByTestId("action-card");
    expect(within(card("gu")).getByTestId("action-status").getAttribute("data-status")).toBe("needs");
    expect(within(card("gv")).getByTestId("action-status").getAttribute("data-status")).toBe("ok");
    expect(within(card("gv")).getByTestId("action-status").textContent).toContain("2026-11-12");
    checkReport = {
      ok: false,
      issues: [{ step_id: "m2", code: "destructive_words", params: { word: "delete" } }, { step_id: null, code: "empty_group", params: {} }],
      warnings: [{ step_id: "m2", code: "self_arrive", params: { folder_id: "rec" } }],
      passed_at: null,
    };
    const c = await expand("gu");
    await runCheck(c);
    const list = await c.findByTestId("action-issues"); // 검사 결과는 카드의 고칠 것 목록(모달과 같은 컴포넌트) — 등급 순 · 코드별 문구
    expect(Array.from(list.querySelectorAll("li")).map((li) => `${li.hasAttribute("data-blocking") ? "bad" : "note"}:${li.getAttribute("data-code")}`)).toEqual(["bad:empty_group", "bad:destructive_words", "note:self_arrive"]); // 줄 없는 것 먼저 · 같은 줄은 막는 것 먼저
    expect(list.querySelector('li[data-code="destructive_words"] .ckl__n')!.textContent).toBe("2");
    expect(list.textContent).toContain("delete");
    expect(c.getByTestId("action-status").getAttribute("data-status")).toBe("fail");
    // 검사 문제가 있으면 눌러도 실행하지 않는다(▶ 는 검사부터 — 실패하면 카드에 문제를 보인다)
    await userEvent.click(c.getByTestId("action-run"));
    expect(calls("brain_run_group")).toHaveLength(0);
    expect(card("gu").querySelector('[data-step-id="m2"]')!.hasAttribute("data-bad")).toBe(true); // 문제 있는 행동
    expect(((await c.findByTestId("action-issues")).textContent ?? "")).toContain("delete");
    expect(c.getByTestId("action-issues").querySelector('li[data-code="self_arrive"]:not([data-blocking])')).toBeTruthy();
    expect(c.getByTestId("action-problem-count").textContent).toContain("2"); // 머리줄 알약 = 막는 문제 수
  });

  it("한 번도 통과 못 한 그룹은 켜짐·▶ 가 숨고 [검사하고 저장] 이 있다 — 통과 이력이 있으면(고친 뒤) 그대로 보인다", async () => {
    groups = [
      group("gu", "새 액션", [step("m2", { kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, instruction: "x", rides_tidy: false })], { passed: false, passed_at: null }),
      group("gv", "고친 액션", [step("m3", { kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, instruction: "x", rides_tidy: false })], { passed: false, passed_at: "2026-11-11T00:00:00Z" }),
    ];
    renderCard();
    await screen.findAllByTestId("action-card");
    expect(within(card("gu")).queryByTestId("action-run")).toBeNull();
    expect(within(card("gu")).queryByTestId("action-enabled")).toBeNull();
    expect(within(card("gv")).getByTestId("action-run")).toBeTruthy();
    expect(within(card("gv")).getByTestId("action-enabled")).toBeTruthy();
    const c = await expand("gu");
    await userEvent.click(c.getByTestId("action-check-save"));
    await waitFor(() => expect(calls("automation_group_check")).toHaveLength(1));
  });

  it("[전체 실행] 과 [역할 추가] 머리줄 단추가 있다", async () => {
    renderCard();
    await userEvent.click(await screen.findByTestId("roles-run-all"));
    await waitFor(() => expect(calls("brain_run_all")).toHaveLength(1));
    expect(screen.getByTestId("role-add")).toBeTruthy();
  });

  // ── 카드 틀(PLAN-2026-11-17-card-frame K3) — 시안의 "해 볼 것" 전부. 칸 하나 = 단추 하나 · 메뉴 하나, 저장은 바뀐 칸만(automation_card_save_frame). ──
  it("틀(A안) — 머리 언제 · 줄마다 [어디의][무엇을][어떻게] · 끝 알림과 칸에서 만든 문장 · 이름을 누르면 그것만 고르고 닫힘 · 저장은 바뀐 칸만", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    for (const r of ["frame-row-when", "frame-row-steps", "frame-row-notify"]) expect(c.getByTestId(r)).toBeTruthy();
    expect(c.getByTestId("frame-sentence").textContent).toContain("기록");
    expect(card("gu").querySelector(".ProseMirror")).toBeNull(); // 줄 전체를 치는 길은 없다(F2)
    fireEvent.click(slotOf("gu", "s0.subj"));
    fireEvent.click(itemOf("mat"));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toEqual({ group_id: "gu", steps: [{ id: "m2", folders: ["f:mat"] }] });
    expect(screen.queryByTestId("frame-menu")).toBeNull();
    await waitFor(() => expect(slotOf("gu", "s0.subj").textContent).toBe("자료"));
  });

  it("틀 — 네모는 더하기/빼기(메뉴가 다시 마운트되지 않는다 — 같은 노드, ✓ 만 바뀜) · 받은편지함을 더하면 선택이 그쪽으로 바뀌고 한 줄 안내", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    fireEvent.click(slotOf("gu", "s0.subj"));
    const menu = screen.getByTestId("frame-menu");
    const check = (v: string) => itemOf(v).querySelector("[data-ck]") as HTMLElement;
    fireEvent.click(check("mat"));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].steps).toEqual([{ id: "m2", folders: ["f:rec", "f:mat"] }]);
    await waitFor(() => expect(check("mat").textContent).toBe("✓"));
    expect(screen.getByTestId("frame-menu")).toBe(menu); // 깜박임 없음 — 같은 메뉴 노드
    fireEvent.click(check("inbox"));
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1].steps).toEqual([{ id: "m2", folders: ["f:inbox"] }]);
    expect(c.getByTestId("frame-note").textContent).toMatch(/unsorted/i);
    expect(screen.getByTestId("frame-menu")).toBe(menu);
  });

  it("틀 — ⌫ 1번 = 메뉴 + '한 번 더' 안내 · 2번(메뉴 안) = 칸 비움(빈 필수 칸은 저장하지 않고 빨간 점선) · 빈 칸에서 3번 = 앞 칸으로 · 메뉴 안의 ⌫ 는 칸으로 새지 않는다", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    const days = slotOf("gu", "when.days");
    days.focus();
    fireEvent.keyDown(days, { key: "Backspace" });
    const menu = await screen.findByTestId("frame-menu");
    expect(menu.textContent).toContain("again");
    fireEvent.keyDown(menu, { key: "Backspace" });
    await waitFor(() => expect(screen.queryByTestId("frame-menu")).toBeNull());
    await waitFor(() => expect(slotOf("gu", "when.days").classList.contains("fc__slot--need")).toBe(true));
    expect(c.getByTestId("frame-missing")).toBeTruthy();
    expect(saves()).toHaveLength(0); // 빈 요일은 보내지 않는다(깨진 BYDAY=)
    await waitFor(() => expect(document.activeElement).toBe(slotOf("gu", "when.days")));
    fireEvent.keyDown(slotOf("gu", "when.days"), { key: "Backspace" });
    await waitFor(() => expect(document.activeElement).toBe(slotOf("gu", "when.kind")));
    expect(screen.queryByTestId("frame-menu")).toBeNull();
  });

  it("틀 — 동사가 칸을 만든다(요약 → '어디에' 빈 필수 칸) · 못 고르는 동사는 숨기고 이유 · 메뉴로만 새 줄(폴더 기준 — 앞 줄 결과는 [어디의]에서)", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    fireEvent.click(slotOf("gu", "s0.verb"));
    expect(c.getByTestId("frame-menu-hidden").textContent).toMatch(/Sort/);
    expect(itemOf("tidy")).toBeNull();
    fireEvent.click(itemOf("summarize"));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].steps).toEqual([{ id: "m2", verb: "summarize" }]);
    await waitFor(() => expect(slotOf("gu", "s0.dest").classList.contains("fc__slot--need")).toBe(true));
    expect(c.getByTestId("frame-sentence").textContent).toContain("…");
    // 메뉴로만 새 행동 — 동사를 고르면 그 자리에 앞 결과를 받는 행동이 저장된다.
    await userEvent.click(c.getByTestId("frame-add-step"));
    const menu = await screen.findByTestId("frame-menu");
    expect(menu.getAttribute("data-slot-menu")).toBe("s1.verb");
    fireEvent.click(itemOf("move"));
    // 새 줄은 폴더에서 읽는다 — [어디의]가 비면 아직 보내지 않는다.
    await waitFor(() => expect(slotOf("gu", "s1.subj").classList.contains("fc__slot--need")).toBe(true));
    expect(saves()).toHaveLength(1);
    fireEvent.click(slotOf("gu", "s1.subj"));
    fireEvent.click(itemOf("@prev"));
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1].steps[1]).toMatchObject({ verb: "move", input: "prev" });
    expect(saves()[1].steps[1].id).toBeUndefined();
  });

  it("틀 — 저장이 거절되면 칸을 되돌리고 그 줄에 이유 한 줄(낙관적 갱신의 롤백)", async () => {
    fail.add("automation_card_save_frame");
    failMsg.automation_card_save_frame = "scope_empty: scope must name at least one folder of this notebook";
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    const before = slotOf("gu", "notify").textContent;
    fireEvent.click(slotOf("gu", "notify"));
    fireEvent.click(itemOf("chat"));
    await waitFor(() => expect(c.getByTestId("frame-error")).toBeTruthy());
    expect(slotOf("gu", "notify").textContent).toBe(before);
    expect(saves()[0]).toMatchObject({ notify: "chat" });
  });

  it("카드 지침 문서 — 설명 아래 한 줄: 지침 폴더 노트를 고르면 그룹 규칙 guide_notes 저장(다른 칸은 그대로), 옛 단계 칸은 걷는다, 다른 노트는 제목으로 찾기", async () => {
    const st = (groups[1].step_rows as Array<Record<string, unknown>>)[0];
    st.config = { ...(st.config as object), guide_note_id: "n-old" };
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    expect(c.queryByTestId("frame-memo")).toBeNull();
    expect(c.getAllByTestId("frame-guide")).toHaveLength(1); // 옛 단계 칸도 카드에 보인다(엔진이 읽는 그대로)
    fireEvent.click(c.getByTestId("frame-guide-pick"));
    const menu = await c.findByTestId("guide-menu");
    await waitFor(() => expect(within(menu).getAllByTestId("guide-item").map((b) => b.textContent)).toEqual(["위키 운영 지침"])); // 찾기 전엔 지침 폴더만
    fireEvent.change(within(menu).getByRole("textbox"), { target: { value: "회의" } });
    expect(within(menu).getAllByTestId("guide-item").map((b) => b.textContent)).toEqual(["회의 메모"]); // 위키 노트(AI 가 쓰는 글)는 지침 후보가 아니다 — 레드팀 J6
    fireEvent.change(within(menu).getByRole("textbox"), { target: { value: "" } });
    fireEvent.click(within(menu).getAllByTestId("guide-item")[0]);
    await waitFor(() => expect(calls("automation_group_save")).toHaveLength(1));
    expect(calls("automation_group_save")[0].rules).toMatchObject({ guide_notes: ["n-old", "n-g"], max_per_run: 50 });
    await waitFor(() => expect(saves()).toEqual([{ group_id: "gu", steps: [{ id: "m2", guide: "" }] }]));
  });

  it("[설정 초기화] — 확인을 거쳐 automation_group_reset, 그 뒤 다시 읽는다", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    fireEvent.click(c.getByTestId("action-reset"));
    expect(calls("automation_group_reset")).toHaveLength(0); // 한 번 누르면 확인만
    fireEvent.click(c.getByTestId("action-reset-yes"));
    await waitFor(() => expect(calls("automation_group_reset")).toEqual([{ group_id: "gu" }]));
  });

  it("설명 [AI로 만들기] — 지금 줄이 시작 글, 한 문단이면 행동 줄 하나로 다듬기(brain_card_refine) → 줄 저장(automation_card_save_lines), 언제·끝나면은 그대로", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    const c = await expand("gu");
    fireEvent.click(c.getByTestId("frame-compose-open"));
    const box = c.getByTestId("frame-compose-text") as HTMLTextAreaElement;
    expect(box.value.split("\n").length).toBeGreaterThanOrEqual(3); // 언제 · 행동 · 끝나면
    fireEvent.change(box, { target: { value: "기록 폴더 새 노트에 태그 달고 자료로 옮겨" } });
    fireEvent.click(c.getByTestId("frame-compose-go"));
    await waitFor(() => expect(calls("automation_card_save_lines")).toHaveLength(1));
    const refine = calls("brain_card_refine")[0];
    expect(refine.steps).toEqual(["기록 폴더 새 노트에 태그 달고 자료로 옮겨"]);
    const saved = calls("automation_card_save_lines")[0];
    expect(saved.steps).toEqual([{ id: "m2", line: "기록 폴더 새 노트에 태그 달고 자료로 옮겨" }]);
    expect(saved.when).toBe(refine.when);
    await waitFor(() => expect(c.queryByTestId("frame-compose")).toBeNull());
  });

  it("틀 — 동사 칸 ⌫⌫ = 그 행동 지우기(바로 숨기고 5초 지연 커밋 automation_delete, 되돌리면 서버를 건드리지 않는다)", async () => {
    renderCard();
    await screen.findAllByTestId("action-card");
    await expand("gu");
    fireEvent.keyDown(slotOf("gu", "s0.verb"), { key: "Backspace" });
    const menu = await screen.findByTestId("frame-menu");
    expect(menu.textContent).toContain("remove this step");
    fireEvent.keyDown(menu, { key: "Backspace" });
    await waitFor(() => expect(card("gu").querySelector('[data-step-id="m2"]')).toBeNull());
    expect(sched).toHaveBeenCalledTimes(1);
    expect(calls("automation_delete")).toHaveLength(0);
    await sched.mock.calls[0][0].commit();
    expect(calls("automation_delete")).toEqual([{ id: "m2" }]);
  });

  it("틀 다듬기(R5) — 대상 수는 안 보임 · ↑↓ 단추 · 검사 목록 줄 번호 → 그 행동의 칸 · 고친 액션이 돌고 있으면 한 줄 경고(D6) · [검사하고 저장] = 서버 검사(AI 다듬기 없음)", async () => {
    groups = [
      group("gu", "주간 정리", [step("m2", { kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, config: { fields: ["tags"] }, instruction: "a", rides_tidy: false }), step("m3", { step_no: 1, kind: "meta", scope: { folders: ["rec"] }, result: { where: "note_itself" }, config: { fields: ["tags"] }, instruction: "b", rides_tidy: false })], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "09:00", start: "2026-01-01" }, passed: false, passed_at: "2026-11-11T00:00:00Z" }),
    ];
    estimateResp = { steps: [{ step_id: "m3", kind: "meta", notes: 12, calls: 0, tokens: 0 }], notes: 12, calls: 0, tokens: 0 };
    checkReport = { ok: false, issues: [{ step_id: "m3", code: "destructive_words", params: { word: "delete" } }], warnings: [], passed_at: null };
    try {
      renderCard();
      await screen.findAllByTestId("action-card");
      const c = await expand("gu");
      const m3 = () => card("gu").querySelector('[data-step-id="m3"]') as HTMLElement;
      await waitFor(() => expect(within(m3()).getByTestId("frame-step-up")).toBeTruthy());
      expect(within(m3()).queryByTestId("frame-target")).toBeNull(); // 대상 수는 화면에 없다(실행 기록에만, 2026-11-18 오너)
      fireEvent.click(within(m3()).getByTestId("frame-step-up"));
      await waitFor(() => expect(calls("automation_step_move")).toHaveLength(1));
      await runCheck(c);
      expect(calls("brain_card_refine")).toHaveLength(0);
      expect(m3().hasAttribute("data-bad")).toBe(true);
      fireEvent.click(await c.findByTestId("ckl-go")); // 줄 번호 3 = 둘째 행동
      await waitFor(() => expect(m3().contains(document.activeElement)).toBe(true));
      fireEvent.click(slotOf("gu", "notify"));
      fireEvent.click(itemOf("chat"));
      expect(await c.findByTestId("action-run-warn")).toBeTruthy();
    } finally {
      estimateResp = { ok: true };
    }
  });
});
