import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { t } from "../../i18n/t";
import { useSettingsStore } from "../../stores/settings";
import { BrainSection } from "./BrainSection";
import { expectedCallsToday } from "./useBrain";

/** 가짜 백엔드 — settings 메모리 DB + brain_* · folder_list_meta. 호출 기록은 callMock 에 남는다. */
let db: Record<string, unknown> = {};
let failCmds = new Set<string>();
let failSet: ((entries: Record<string, unknown>) => boolean) | null = null;
let folders: Array<Record<string, unknown>> = [];
let runs: Array<Record<string, unknown>> = [];
// 이 노트북이 준비됐는가(brain_status.enabled) — 기기 스위치(settings.brain_enabled)와 따로다.
let nbEnabled = false;
// 이 노트북의 brain 역할 행 수(brain_status.roles) — undefined 면 옛 응답(필드 없음).
let nbRoles: number | undefined;
let userRoles: Array<Record<string, unknown>> = [];
// true 면 automation_list 가 내장 줄(정돈·보고서) 없이 사용자 역할만 돌려준다.
let noBuiltins = false;
let proposals: Array<Record<string, unknown>> = [];
// brain_propose_roles 의 답(없으면 거절).
let proposeRows: Array<Record<string, unknown>> | null = null;
// true 면 내장 정돈 그룹이 '직접'(처음 시작 직후 — W5).
let tidyManual = false;
// 방식 적용 뒤 — 새 정돈 카드(arrive)·새 다듬기 카드(repeat)가 켜진 채 생기고 옛 내장 정돈 그룹은 꺼진다.
let methodApplied = false;
// 카드 틀 저장이 덮은 일정(group_id → when) — 목록이 그것을 돌려준다.
let frames: Record<string, { trigger_kind: string; trigger: unknown }> = {};

// 저장 그룹(V1a) — 내장 줄 = 정돈·보고서 그룹, 사용자 역할 = 한 단계짜리 그룹.
const stepOf = (id: string, extra: Record<string, unknown> = {}) => ({ id, step_no: 0, kind: "move", builtin_key: null, name: id, instruction: "", condition: "", scope: {}, result: {}, config: {}, notify: null, input_source: "folder", held: false, rides_tidy: false, trial_left: 0, scope_folders: [], dest_folders: [], ...extra });
const groupOf = (id: string, name: string, rows: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({ id, name, trigger_kind: "repeat", trigger: {}, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: rows.map((r) => r.id), step_rows: rows, ...extra });
const withFrame = (g: Record<string, any>) => (frames[g.id] ? { ...g, ...frames[g.id] } : g);
const groupsOf = () => [
  ...(noBuiltins ? [] : [groupOf("gt", "정돈", [stepOf("bt", { builtin_key: "tidy", kind: "tidy", scope: { roles: ["source"] } })], { rank: 0, enabled: !methodApplied, ...(tidyManual ? { trigger_kind: "manual", trigger: {} } : { trigger: { rrule: "FREQ=DAILY", time: "03:00", start: "2025-12-01" } }) })]),
  ...(methodApplied
    ? [
        groupOf("gm", "받은편지함 정리", [stepOf("sm", { builtin_key: "tidy", kind: "tidy" })], { rank: 5, trigger_kind: "arrive", trigger: { event: "new", settle_min: 10 } }),
        groupOf("gz", "다듬기", [stepOf("sz", { kind: "rewrite" })], { rank: 6, trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "21:30" } }),
      ]
    : []),
  ...userRoles.map((r, i) => groupOf(`g-${r.id}`, String(r.name), [stepOf(String(r.id), { kind: r.kind, scope: r.scope, result: r.result, name: r.name })], { rank: i + 1, trigger_kind: r.trigger_kind as string, trigger: r.trigger })),
  ...(noBuiltins ? [] : [groupOf("gr", "보고서", [stepOf("br", { builtin_key: "report", kind: "report" })], { rank: 99, trigger: { rrule: "FREQ=DAILY", time: "03:00", start: "2025-12-01" } })]),
].map(withFrame);

let ranWhileOpen = false;
const callMock = vi.fn(async (cmd: string, args?: Record<string, any>) => {
  if (failCmds.has(cmd)) throw new Error(`${cmd} failed`);
  switch (cmd) {
    case "settings_get_all":
      return { settings: JSON.parse(JSON.stringify(db)) };
    case "settings_set":
      if (failSet?.(args!.entries)) throw new Error("VALIDATION");
      Object.assign(db, JSON.parse(JSON.stringify(args!.entries)));
      return undefined;
    case "brain_status":
      return { enabled: nbEnabled, wiki_folder_id: "wf", wiki_index_note_id: null, last_tidy_at: null, pending: 3, topics: 2, calls_today: 4, call_cap: 200, calls_per_note: null, ...(nbRoles === undefined ? {} : { roles: nbRoles }) };
    case "automation_list":
      return { roles: userRoles, paused: false, builtins: noBuiltins ? [] : [{ id: "bt", key: "tidy", enabled: true }, { id: "br", key: "report", enabled: true }], tidy_profile_id: "", groups: groupsOf() };
    case "brain_proposals":
      return { enabled: true, items: proposals };
    case "folder_set_auto_role":
      return {};
    case "brain_runs_list":
      return { runs };
    case "folder_list_meta":
      return { folders, notes_by_folder: {} };
    case "brain_run_undo":
      return { undone: 2, conflicts: 0, unrestorable: 0, skipped: [] };
    case "brain_disable":
      nbEnabled = false;
      return { ok: true };
    case "brain_apply_roles":
      nbEnabled = true;
      nbRoles = 2;
      return { ok: true };
    case "brain_propose_roles":
      if (!proposeRows) throw { code: "VALIDATION", message: "today's AI call limit (200) is used up" };
      return proposeRows;
    case "automation_card_save_frame":
      if (args!.when) frames[args!.group_id] = args!.when;
      if (args!.group_id === "gt" && args!.when?.trigger_kind === "repeat") tidyManual = false;
      return groupsOf().find((g) => g.id === args!.group_id);
    case "brain_method_preview":
      return { rows: [{ folder_id: "f2", name: "자료", key: "m", suggested: "p3", fixed: false }], cards_new: [], cards_stop: [], cards_keep: [] };
    case "brain_method_apply":
      methodApplied = true;
      if (nbEnabled) ranWhileOpen = true; // 새 카드는 켜진 채 만들어진다 — 노트북이 켜져 있으면 동의 전에 돌 수 있다
      return { ok: true };
    case "brain_method_undo":
      methodApplied = false;
      for (const g of ["gm", "gz"]) delete frames[g];
      return { ok: true };
    case "automation_group_check":
      return { ok: true, issues: [], warnings: [], passed_at: "2026-12-14T00:00:00Z" };
    case "brain_enable":
      nbEnabled = true;
      if (nbRoles !== undefined) nbRoles = 2;
      return { wiki_folder_id: "wf", wiki_index_note_id: "ix", created_folder_ids: [] };
    default:
      return undefined;
  }
});

vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string, Record<string, any>])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string, Record<string, any>])),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
}));
vi.mock("../../lib/diag", () => ({ reportFallback: vi.fn() }));

let finished: (() => void) | null = null;
vi.mock("../../lib/tauriListen", () => ({
  listenMany: (specs: ReadonlyArray<readonly [string, () => void]>) => {
    // 듣는 곳이 여럿(브레인 카드 · 역할 목록) — 모두 부르게 잇는다.
    for (const [ev, h] of specs) {
      if (ev !== "brain-run-finished") continue;
      const prev = finished;
      finished = prev ? () => (prev(), h()) : h;
    }
    return () => {};
  },
}));
vi.mock("../../briefing/cards/ProposalDeck", () => ({ ProposalDeck: () => <div data-testid="brf-deck">deck</div> }));
const emitMock = vi.fn().mockResolvedValue(undefined);
vi.mock("@tauri-apps/api/event", () => ({ emit: (...a: unknown[]) => emitMock(...a), listen: vi.fn().mockResolvedValue(() => {}) }));

const folder = (id: string, name: string, auto_role: string | null = null) => ({
  id, workspace_id: "w1", name, position: 0, is_open: true, note_count: 0, color_hue: null, icon: null, rules: null, search_excluded: false, ai_excluded: false, auto_role,
});
const run = (over: Record<string, unknown> = {}) => ({
  id: "r1", automation_kind: "tidy", trigger: "schedule", dry_run: false, started_at: "2026-10-28T03:00:00Z", finished_at: "2026-10-28T03:01:00Z",
  status: "ok", notes_scanned: 5, applied_count: 4, skipped_count: 1, ai_calls: 3, model_used: "m", redactions: 0, error_code: null, report: {}, plan: null, pending_undo: 4, ...over,
});
const calls = (cmd: string) => callMock.mock.calls.filter((c) => c[0] === cmd);

async function renderOn(stored: Record<string, unknown> = { brain_enabled: true }) {
  db = { ...stored };
  nbEnabled = true;
  render(<BrainSection onNavigate={vi.fn()} />);
  await waitFor(() => expect(calls("brain_status").length).toBeGreaterThan(0));
}

beforeEach(() => {
  db = {};
  failCmds = new Set();
  failSet = null;
  folders = [folder("f1", "받은편지함 폴더", "source"), folder("f2", "위키 폴더", "wiki"), folder("f3", "일반 폴더")];
  runs = [];
  nbEnabled = false;
  nbRoles = undefined;
  userRoles = [];
  noBuiltins = false;
  proposals = [];
  proposeRows = null;
  tidyManual = false;
  methodApplied = false;
  frames = {};
  localStorage.clear();
  finished = null;
  callMock.mockClear();
  emitMock.mockClear();
  ranWhileOpen = false;
  useSettingsStore.setState({ activeWorkspaceId: "w1", aiEnabled: true } as any);
});


// 정돈 카드를 펴고 폴더 낱말을 눌러 보통 단계의 폴더 칩 메뉴를 연다.
const openTidyFolderMenu = async () => {
  const table = await screen.findByTestId("brain-roles-table");
  const tidy = await waitFor(() => table.querySelector('li[data-group-id="gt"]') as HTMLElement);
  await userEvent.click(within(tidy).getByTestId("action-toggle"));
  const tok = await waitFor(() => {
    const el = tidy.querySelector('[data-slot="s0.subj"]');
    if (!el) throw new Error("no slot");
    return el as HTMLElement;
  });
  fireEvent.click(tok);
  return screen.findByTestId("frame-menu");
};
// 정돈 카드를 펴고 조건 칸을 눌러 일정 메뉴를 연다(틀, PLAN-2026-11-17-card-frame).
const openTidySchedule = async () => {
  const table = await screen.findByTestId("brain-roles-table");
  const tidy = await waitFor(() => table.querySelector('li[data-group-id="gt"]') as HTMLElement);
  await userEvent.click(within(tidy).getByTestId("action-toggle"));
  const tok = await waitFor(() => {
    const el = tidy.querySelector('[data-slot="when.kind"]');
    if (!el) throw new Error("no slot");
    return el as HTMLElement;
  });
  fireEvent.click(tok);
  return { tidy, pop: await screen.findByTestId("frame-menu") };
};

describe("BrainSection — 사용법 카드는 실제로 켜진 예약만 말한다 (PLAN-2026-12-14 W0)", () => {
  it("보고서 액션이 켜져 있으면 그 이름·주기를 보이고, 예약 없음 문구는 없다", async () => {
    await renderOn();
    const rows = await screen.findAllByTestId("brain-usage-report");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("보고서");
    expect(screen.queryByTestId("brain-usage-none")).toBeNull();
  });

  it("켜진 예약이 하나도 없으면(빈 구성) 보고서를 약속하지 않고 「예약된 작업이 없어요」", async () => {
    noBuiltins = true;
    await renderOn();
    expect(await screen.findByTestId("brain-usage-none")).toBeTruthy();
    expect(screen.queryByTestId("brain-usage-report")).toBeNull();
  });

  it("수동 실행 액션만 있으면 예약 없음으로 본다", async () => {
    noBuiltins = true;
    userRoles = [{ id: "u1", name: "수동", kind: "move", scope: {}, result: {}, trigger_kind: "manual", trigger: {} }];
    await renderOn();
    expect(await screen.findByTestId("brain-usage-none")).toBeTruthy();
  });
});

describe("BrainSection — 제목 줄과 켜기 (GRILL-2026-11-11 Q6′)", () => {
  // 테스트 환경의 기본 로케일은 en 이다 — ko/fr 문구는 check:i18n 이 키 파리티로 지킨다.
  it("꺼져 있으면 제목 줄(이름·도움말·스위치)만 있다 — 요약·표·로그 단추 없음", async () => {
    db = {};
    render(<BrainSection />);
    expect(await screen.findByTestId("brain-enabled-toggle")).toBeTruthy();
    expect(screen.getByRole("img", { name: /AI-powered note-management automation/ })).toBeTruthy();
    expect(screen.queryByTestId("brain-summary")).toBeNull();
    expect(screen.queryByTestId("brain-roles-card")).toBeNull();
    expect(screen.queryByTestId("brain-advanced-open")).toBeNull();
    expect(screen.queryByTestId("brain-run-now")).toBeNull();
  });

  it("처음 켜기(역할 0) — 스위치가 좌우 2단 시작 창을 연다(방식·돌아보기 드롭다운 + 정리 주기), 닫으면 저장 0 · 스위치 꺼짐", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    const modal = await screen.findByTestId("brain-start");
    expect(within(modal).getByTestId("brain-start-method")).toBeTruthy();
    expect(within(modal).getByTestId("brain-start-review")).toBeTruthy();
    expect(within(modal).getByTestId("brain-start-cycle")).toBeTruthy();
    expect(within(modal).queryAllByRole("checkbox")).toHaveLength(0); // 예전 네 기능 체크는 없다
    // 폴더 이름은 데이터에서 — 시작 전엔 받은편지함 폴더가 없어 기존 문구 키로 채운다. 자리표시자가 그대로 남으면 안 된다.
    expect(within(modal).getByTestId("brain-start-where").textContent).not.toContain("{{");
    expect(calls("brain_enable")).toHaveLength(0);
    await userEvent.click(screen.getByTestId("modal-close-btn"));
    await waitFor(() => expect(screen.queryByTestId("brain-start")).toBeNull());
    expect(calls("brain_apply_roles")).toHaveLength(0);
    expect(calls("brain_disable")).toHaveLength(0); // 아무것도 서지 않았으니 끌 것도 없다
    expect(calls("settings_set")).toHaveLength(0);
    expect(screen.getByTestId("brain-enabled-toggle").getAttribute("aria-checked")).toBe("false");
  });

  it("기본값 그대로 [시작하기] — 정돈만 start 로 세우고(방식 명령 0) 고른 주기는 기억만 한다: 예약 저장 0 · 그 뒤 기기 스위치 · 온보딩", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.click(await screen.findByTestId("brain-start-go"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    const [[, args]] = calls("brain_apply_roles");
    expect(args).toMatchObject({ workspace_id: "w1", start: true });
    expect(args!.defs.map((d: { builtin?: string }) => d.builtin)).toEqual(["tidy"]);
    expect(calls("brain_method_preview")).toHaveLength(0);
    expect(calls("brain_method_apply")).toHaveLength(0);
    // 안전 규칙 — 동의(변경 미리보기) 전에는 어떤 그룹에도 일정을 쓰지 않는다.
    expect(calls("automation_card_save_frame")).toHaveLength(0);
    expect(calls("automation_group_check")).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem("brise.brainStartPlan:w1")!)).toMatchObject({ when: { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "07:00" } }, held: [] });
    const order = callMock.mock.calls.map((c) => c[0]);
    expect(order.indexOf("brain_apply_roles")).toBeLessThan(order.indexOf("settings_set"));
    // 한 창 통합 — 두 번째 온보딩 모달이 열리지 않고 같은 창이 완료 화면으로 전환된다.
    expect(screen.queryByTestId("brain-onboarding")).toBeNull();
    expect(await screen.findByTestId("brain-start-done")).toBeTruthy();
    expect(screen.getByTestId("brain-start-preview")).toBeTruthy();
    expect(screen.getByTestId("brain-start-run-ten")).toBeTruthy();
    expect(screen.getByTestId("brain-start-later")).toBeTruthy();
  });

  it("내 상황 알려주기(선택)를 채우고 [시작하기] — 맥락·제외 폴더를 함께 저장하고 같은 창에서 마무리한다", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.click(await screen.findByTestId("brain-start-more-toggle"));
    await userEvent.click(await screen.findByTestId("onb-kind-design"));
    await userEvent.click(screen.getByTestId("onb-length-short"));
    await userEvent.click(screen.getByTestId("onb-exclude-f3"));
    await userEvent.click(screen.getByTestId("brain-start-go"));
    expect(await screen.findByTestId("brain-start-done")).toBeTruthy();
    expect(screen.queryByTestId("brain-onboarding")).toBeNull();
    expect(calls("notebook_context_append").map((c) => c[1])).toEqual([
      { section: "me", text: t("brain.onb_kind_design") },
      { section: "standards", text: t("brain.onb_length_short") },
    ]);
    expect(calls("folder_set_exclusions").map((c) => c[1])).toEqual([
      { id: "f3", search_excluded: false, ai_excluded: true },
    ]);
    await userEvent.click(screen.getByTestId("brain-start-later"));
    await waitFor(() => expect(screen.queryByTestId("brain-start-done")).toBeNull());
    expect(calls("brain_disable")).toHaveLength(0);
  });

  it("방식·돌아보기·주기를 골라 시작 — 순서 roles → 돌아보기 예약 → 방식 적용 → 새 카드 '직접'으로 · 정돈 예약은 동의 전 0, 동의하면 고른 주기와 원래 일정", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.selectOptions(await screen.findByTestId("brain-start-method"), "para");
    await userEvent.selectOptions(screen.getByTestId("brain-start-review"), "weekly");
    await userEvent.click(screen.getByTestId("brain-start-cycle-weekly"));
    await userEvent.click(screen.getByTestId("brain-start-time-21:00"));
    await userEvent.click(screen.getByTestId("brain-start-go"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect(calls("brain_apply_roles")[0][1]!.defs.map((d: { builtin?: string }) => d.builtin)).toEqual(["tidy", "report"]);
    expect(calls("brain_method_apply")[0][1]).toMatchObject({ workspace_id: "w1", method: "para", map: { f2: "p3" } });
    const order = callMock.mock.calls.map((c) => c[0]);
    expect(order.indexOf("brain_apply_roles")).toBeLessThan(order.indexOf("brain_method_apply"));
    expect(order.indexOf("brain_method_apply")).toBeLessThan(order.indexOf("settings_set"));
    // 다른 노트북 때문에 기기 스위치가 이미 켜져 있어도 — 방식을 바꾸고 새 카드를 다 누를 때까지 이 노트북은 꺼져 있다.
    expect(ranWhileOpen).toBe(false);
    expect(order.lastIndexOf("automation_card_save_frame")).toBeLessThan(order.indexOf("brain_enable"));
    expect(nbEnabled).toBe(true);
    // 동의 전 — 정돈 그룹 어디에도 '직접'이 아닌 일정이 저장되지 않았다(보고서만 예약).
    const saved = calls("automation_card_save_frame").map((c) => c[1] as { group_id: string; when: { trigger_kind: string } });
    expect(saved.filter((s) => s.group_id !== "gr").every((s) => s.when.trigger_kind === "manual")).toBe(true);
    expect(saved.filter((s) => s.group_id !== "gr").map((s) => s.group_id).sort()).toEqual(["gm", "gz"]); // 방식이 만든 노트 바꾸는 카드 둘 — 보고서·옛 내장 정돈(꺼짐)은 건드리지 않는다
    expect(saved.find((s) => s.group_id === "gr")!.when).toMatchObject({ trigger_kind: "repeat", trigger: { rrule: "FREQ=WEEKLY;BYDAY=MO" } });
    // 동의 — 변경 미리보기의 [자동 정돈 켜기] 와 같은 길(설정의 줄 단추).
    await userEvent.click(await screen.findByTestId("brain-start-later"));
    const tidy = (await screen.findAllByTestId("brain-feature")).find((r) => r.dataset.feature === "tidy" && r.textContent?.includes(t("brain.ft_tidy_held")))!;
    callMock.mockClear();
    await userEvent.click(within(tidy).getByTestId("brain-feature-auto-on"));
    await waitFor(() => expect(calls("automation_group_check").length).toBeGreaterThanOrEqual(2));
    const after = calls("automation_card_save_frame").map((c) => c[1] as { group_id: string; when: { trigger_kind: string; trigger: Record<string, unknown> } });
    expect(after.find((s) => s.group_id === "gm")!.when).toMatchObject({ trigger_kind: "repeat", trigger: { rrule: "FREQ=WEEKLY;BYDAY=SU", time: "21:00" } });
    expect(after.find((s) => s.group_id === "gz")!.when).toMatchObject({ trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "21:30" } });
    expect(localStorage.getItem("brise.brainStartPlan:w1")).toBeNull();
  });

  it("조건 드롭다운(종류·날짜·태그) — 기본 방식에서 고르면 정돈 카드에 scope.conds 를 저장·검사한다", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.selectOptions(await screen.findByTestId("brain-start-kind"), "clip");
    await userEvent.selectOptions(screen.getByTestId("brain-start-age"), "7d");
    await userEvent.selectOptions(screen.getByTestId("brain-start-tag-op"), "has");
    await userEvent.type(screen.getByTestId("brain-start-tag-value"), "#업무");
    await userEvent.click(screen.getByTestId("brain-start-go"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    const saved = calls("automation_card_save_frame").map((c) => c[1] as { group_id: string; steps?: Array<{ id: string; conds?: unknown }> });
    expect(saved).toEqual([
      {
        group_id: "gt",
        steps: [
          {
            id: "bt",
            conds: [
              { field: "type", op: "is", value: "clip" },
              { field: "created", op: "within", n: 7, unit: "day", from: "today" },
              { field: "tag", op: "has", value: "업무" },
            ],
          },
        ],
      },
    ]);
    expect(calls("automation_group_check").map((c) => c[1])).toEqual([{ group_id: "gt" }]);
  });

  it("조건 드롭다운(종류·날짜·태그) — 다른 방식(para)에서는 새 정돈 카드를 '직접'으로 누르며 함께 저장한다", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.selectOptions(await screen.findByTestId("brain-start-method"), "para");
    await userEvent.selectOptions(screen.getByTestId("brain-start-kind"), "voice");
    await userEvent.selectOptions(screen.getByTestId("brain-start-age"), "30d");
    await userEvent.click(screen.getByTestId("brain-start-go"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    const saved = calls("automation_card_save_frame").map((c) => c[1] as { group_id: string; when?: { trigger_kind: string }; steps?: Array<{ id: string; conds?: unknown }> });
    const gm = saved.find((s) => s.group_id === "gm");
    expect(gm).toEqual({
      group_id: "gm",
      when: { trigger_kind: "manual", trigger: {} },
      steps: [
        {
          id: "sm",
          conds: [
            { field: "type", op: "is", value: "voice" },
            { field: "created", op: "within", n: 30, unit: "day", from: "today" },
          ],
        },
      ],
    });
    expect(saved.find((s) => s.group_id === "gz")?.steps).toBeUndefined();
  });

  it("실패 — 방식 적용이 거절되면 기기 스위치를 쓰지 않고 창이 열린 채, 다시 누르면 끝낸 roles 는 건너뛰고 이어서 · 닫으면 이 노트북만 brain_disable", async () => {
    nbRoles = 0;
    failCmds.add("brain_method_apply");
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.selectOptions(await screen.findByTestId("brain-start-method"), "para");
    await userEvent.click(screen.getByTestId("brain-start-go"));
    expect(await screen.findByTestId("brain-start-failed")).toBeTruthy();
    expect(calls("settings_set")).toHaveLength(0);
    expect(db.brain_enabled).toBeUndefined();
    expect(screen.getByTestId("brain-start")).toBeTruthy();
    failCmds.delete("brain_method_apply");
    await userEvent.click(screen.getByTestId("brain-start-go"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect(calls("brain_apply_roles")).toHaveLength(1); // 이어서 — 다시 세우지 않았다
    expect(calls("brain_method_apply")).toHaveLength(2);
  });

  it.each(["automation_card_save_frame", "automation_group_check", "automation_list"])("실패 — 방식을 적용한 뒤 %s 가 막히면 되돌리고 노트북은 꺼진 채, 다시 누르면 새 카드를 빠짐없이 '직접'으로 누른 뒤에만 켠다", async (cmd) => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.selectOptions(await screen.findByTestId("brain-start-method"), "para");
    const real = callMock.getMockImplementation()!;
    callMock.mockImplementation(async (c, a) => {
      if (methodApplied && c === cmd) throw new Error("blocked");
      return real(c, a);
    });
    await userEvent.click(screen.getByTestId("brain-start-go"));
    expect(await screen.findByTestId("brain-start-failed")).toBeTruthy();
    expect(calls("brain_method_undo")).toHaveLength(1);
    expect(nbEnabled).toBe(false);
    expect(db.brain_enabled).toBeUndefined();
    callMock.mockImplementation(real);
    await userEvent.click(screen.getByTestId("brain-start-go"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect([frames.gm, frames.gz].map((f) => (f as { trigger_kind: string }).trigger_kind)).toEqual(["manual", "manual"]);
    expect(nbEnabled).toBe(true);
  });

  it("실패 — 되돌리기까지 막혀도 노트북은 꺼진 채고, 다시 누르면 남아 있던 새 카드를 마저 누른다", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.selectOptions(await screen.findByTestId("brain-start-method"), "para");
    failCmds.add("automation_group_check").add("brain_method_undo");
    await userEvent.click(screen.getByTestId("brain-start-go"));
    expect(await screen.findByTestId("brain-start-failed")).toBeTruthy();
    expect(nbEnabled).toBe(false);
    failCmds.clear();
    await userEvent.click(screen.getByTestId("brain-start-go"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect([frames.gm, frames.gz].map((f) => (f as { trigger_kind: string }).trigger_kind)).toEqual(["manual", "manual"]);
  });

  it("실패 뒤 닫기 — 이미 선 것이 있으니 이 노트북만 끈다(기기 스위치는 쓴 적 없다)", async () => {
    nbRoles = 0;
    failCmds.add("brain_method_apply");
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.selectOptions(await screen.findByTestId("brain-start-method"), "para");
    await userEvent.click(screen.getByTestId("brain-start-go"));
    await screen.findByTestId("brain-start-failed");
    await userEvent.click(screen.getByTestId("modal-close-btn"));
    await waitFor(() => expect(screen.queryByTestId("brain-start")).toBeNull());
    expect(calls("brain_disable")).toHaveLength(1);
    expect(calls("settings_set")).toHaveLength(0);
  });

  it("시작 실패 — brain_apply_roles 가 거절되면 기기 설정을 저장하지 않고 창이 열린 채다", async () => {
    nbRoles = 0;
    failCmds.add("brain_apply_roles");
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.click(await screen.findByTestId("brain-start-go"));
    await waitFor(() => expect(calls("brain_apply_roles")).toHaveLength(1));
    expect(calls("settings_set")).toHaveLength(0);
    expect(db.brain_enabled).toBeUndefined();
    expect(screen.getByTestId("brain-start")).toBeTruthy();
  });

  it("이어서 보기 폴더는 설정의 읽기 기능 카드에서 고른다 — 브리핑의 이어서 보기 자리(localStorage)에 쓴다", async () => {
    await renderOn();
    await userEvent.selectOptions(await screen.findByTestId("brain-resume-folder"), "f3");
    expect(localStorage.getItem("brise.resumeFolder:w1")).toBe("f3");
  });

  // [직접 고르기] = 예전 시작 제안 모달(액션 목록 · AI 다듬기) — 같은 brain_apply_roles(start).
  const openCustom = async () => {
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await userEvent.click(await screen.findByTestId("brain-start-custom"));
  };

  it("[직접 고르기] → [이대로 시작] — 한 번의 brain_apply_roles(start) 뒤 기기 스위치를 켜고 온보딩", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await openCustom();
    expect(await screen.findAllByTestId("proposal-sentence")).toHaveLength(2);
    await userEvent.click(await screen.findByTestId("proposal-apply"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    const [[, args]] = calls("brain_apply_roles");
    expect(args).toMatchObject({ workspace_id: "w1", start: true });
    expect(args!.defs.map((d: { builtin?: string }) => d.builtin)).toEqual(["tidy", "report"]);
    expect(await screen.findByText(/Skip/i)).toBeTruthy(); // 온보딩 모달
  });

  it("[직접 고르기] — × 로 정돈을 빼고 시작하면 보고서만 · 온보딩 없음", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await openCustom();
    await userEvent.click((await screen.findAllByTestId("proposal-remove"))[0]);
    expect(screen.getAllByTestId("proposal-sentence")).toHaveLength(1);
    await userEvent.click(screen.getByTestId("proposal-apply"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect(calls("brain_apply_roles")[0][1]!.defs.map((d: { builtin?: string }) => d.builtin)).toEqual(["report"]);
    expect(screen.queryByText(/Skip/i)).toBeNull();
  });

  it("[직접 고르기] → [빈 채로 시작] = 빈 목록으로 brain_apply_roles(start)", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await openCustom();
    await userEvent.click(await screen.findByTestId("proposal-start-empty"));
    await waitFor(() => expect(calls("brain_apply_roles")).toHaveLength(1));
    expect(calls("brain_apply_roles")[0][1]).toEqual({ workspace_id: "w1", defs: [], start: true });
  });

  it("[직접 고르기] 제안 — 목록을 바꾸고 새로·할 수 없음 표시, 할 수 없는 줄이 있으면 적용 잠김 · 실패하면 입력칸 아래 사유", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await openCustom();
    // 실패: 사유가 입력칸 아래, 목록은 그대로.
    await userEvent.type(await screen.findByTestId("proposal-input"), "회의록은 기록으로");
    await userEvent.click(screen.getByTestId("proposal-ask"));
    expect((await screen.findByTestId("proposal-error")).textContent).toContain("limit");
    expect(screen.getAllByTestId("proposal-sentence")).toHaveLength(2);
    // 성공: 목록이 바뀐다.
    const move = { kind: "move", name: "회의록", instruction: "", condition: "회의록", trigger_kind: "arrive", trigger: {}, scope: { roles: ["source"] }, result: { move_to: { roles: ["record"] } }, config: {}, grade_overrides: {} };
    proposeRows = [
      { def: { builtin: "tidy", ...move, kind: "", name: "" }, ok: true, status: "same" },
      { def: move, ok: true, status: "new" },
      { def: { ...move, trigger_kind: "manual" }, ok: false, reason: "trigger_kind 'manual' is not allowed", status: "new" },
    ];
    expect((screen.getByTestId("proposal-input") as HTMLInputElement).value).toBe("회의록은 기록으로"); // 실패하면 입력은 남는다
    await userEvent.click(screen.getByTestId("proposal-ask"));
    await waitFor(() => expect(screen.getAllByTestId("proposal-line")).toHaveLength(3));
    expect(calls("brain_propose_roles").slice(-1)[0][1]).toMatchObject({ workspace_id: "w1", start: true, request: "회의록은 기록으로" });
    expect(screen.getAllByTestId("proposal-badge")).toHaveLength(2);
    expect(screen.getByTestId("proposal-reason").textContent).toContain("manual");
    expect((screen.getByTestId("proposal-apply") as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getAllByTestId("proposal-remove")[2]);
    expect((screen.getByTestId("proposal-apply") as HTMLButtonElement).disabled).toBe(false);
  });

  it("이미 시작한 노트북을 다시 켜면 brain_enable 만 — 온보딩은 처음에만", async () => {
    nbRoles = 2;
    db = { brain_enabled: true };
    render(<BrainSection />);
    const toggle = await screen.findByTestId("brain-enabled-toggle");
    await waitFor(() => expect(calls("brain_status").length).toBeGreaterThan(0));
    await userEvent.click(toggle);
    await waitFor(() => expect(calls("brain_enable")).toHaveLength(1));
    expect(calls("brain_disable")).toHaveLength(0);
    expect(await screen.findByTestId("brain-summary")).toBeTruthy();
    expect(screen.queryByText(/Skip/i)).toBeNull();
  });

  it("끄기 — 이 노트북만 brain_disable 하고 기기 스위치는 건드리지 않는다", async () => {
    await renderOn();
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await waitFor(() => expect(calls("brain_disable")).toHaveLength(1));
    expect(calls("brain_disable")[0][1]).toEqual({ workspace_id: "w1" });
    expect(calls("settings_set")).toHaveLength(0);
    expect(db.brain_enabled).toBe(true);
    await waitFor(() => expect(screen.queryByTestId("brain-summary")).toBeNull());
    expect(screen.queryByTestId("brain-roles-card")).toBeNull();
  });

  it("AI 가 꺼져 있으면 스위치가 잠기고 AiOffLink 가 서 있다", async () => {
    useSettingsStore.setState({ aiEnabled: false } as any);
    render(<BrainSection onNavigate={vi.fn()} />);
    expect(await screen.findByTestId("ai-off-link")).toBeTruthy();
    expect(screen.getByTestId("brain-enabled-toggle").getAttribute("aria-disabled")).toBe("true");
  });
});

describe("BrainSection — 요약·검토 카드 (①)", () => {
  it("최근 작업(마지막 실행·바뀐 노트 수) · 대기 중(받은편지함 수·예상 호출) · 검토 요청 수", async () => {
    runs = [run({ applied_count: 4 })];
    proposals = [{ kind: "review", id: "n1" }, { kind: "merge", id: "m1" }];
    await renderOn();
    expect((await screen.findByTestId("brain-sum-recent")).textContent).toContain("4 notes changed");
    expect(screen.getByTestId("brain-sum-pending").textContent).toContain("3 in Unsorted");
    expect(screen.getByTestId("brain-forecast").textContent).toContain("at least 1 calls expected today");
    await userEvent.click(screen.getByTestId("brain-band-review-head"));
    await waitFor(() => expect(screen.getByTestId("brain-sum-review").textContent).toBe("2"));
  });

  it("검토 요청이 없으면 [검토하기] 가 잠기고, 있으면 브리프의 검토 덱을 모달로 연다(새 검토 UI 없음)", async () => {
    await renderOn();
    await userEvent.click(await screen.findByTestId("brain-band-review-head"));
    expect(((await screen.findByTestId("brain-review-open")) as HTMLButtonElement).disabled).toBe(true);
    proposals = [{ kind: "review", id: "n1" }];
    await act(async () => finished!());
    await waitFor(() => expect((screen.getByTestId("brain-review-open") as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByTestId("brain-review-open"));
    expect(await screen.findByTestId("brf-deck")).toBeTruthy();
  });

  it("[지금 정돈] 단추는 없다 — 정돈 카드의 [지금 실행] 이 brain_run_group(group_id)", async () => {
    await renderOn();
    expect(screen.queryByTestId("brain-run-now")).toBeNull();
    await userEvent.click((await screen.findAllByTestId("action-run"))[0]);
    await waitFor(() => expect(calls("brain_run_group")).toHaveLength(1));
    expect(calls("brain_run_group")[0][1]).toEqual({ group_id: "gt" });
  });

  it("AI 꺼짐 — 정돈 줄의 [지금 실행] 이 잠긴다", async () => {
    useSettingsStore.setState({ aiEnabled: false } as any);
    await renderOn();
    expect(((await screen.findAllByTestId("action-run"))[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it("brain-run-finished 이벤트가 오면 상태·기록을 다시 읽는다", async () => {
    await renderOn();
    const before = calls("brain_status").length;
    expect(finished).toBeTruthy();
    await act(async () => finished!());
    await waitFor(() => expect(calls("brain_status").length).toBe(before + 1));
  });
});

describe("BrainSection — 역할 표 (②)", () => {
  it("기본 그룹(정돈·보고서)은 보통 카드 — 일정은 카드의 언제 줄(그룹 트리거)이 소유하고 설정 키는 쓰지 않는다 · 폴더 낱말은 보통 폴더 칩 메뉴", async () => {
    await renderOn();
    const table = await screen.findByTestId("brain-roles-table");
    const tidy = await waitFor(() => table.querySelector('li[data-group-id="gt"]') as HTMLElement);
    expect(document.querySelector('li[data-group-id="gr"]')).toBeTruthy();
    expect(screen.queryByTestId("brain-row-folder")).toBeNull();
    expect(screen.queryByTestId("brain-folder-add")).toBeNull();
    const { pop } = await openTidySchedule();
    expect(within(tidy).getByTestId("frame-row-when").textContent).toContain("03:00"); // 접힌 줄은 제목만 — 언제는 펼친 틀의 언제 줄
    expect(pop).toBeTruthy(); // 일반 트리거 메뉴
    expect(calls("settings_set").some(([, a]) => JSON.stringify(a).includes("brain_tidy") || JSON.stringify(a).includes("brain_report"))).toBe(false);
  });

  it("정돈 단계의 폴더 낱말 → 보통 폴더 칩 메뉴(폴더 용도 직접 저장 없음)", async () => {
    await renderOn();
    await openTidyFolderMenu();
    expect(calls("folder_set_auto_role")).toHaveLength(0);
  });

  it("사용자 역할은 한 단계짜리 그룹 카드로 나오고, 켜짐 스위치는 그 그룹 머리의 automation_set_enabled 다", async () => {
    userRoles = [
      { id: "u1", kind: "move", name: "회의록", instruction: "", condition: "", trigger_kind: "arrive", trigger: {}, scope: { folders: ["f1"] }, result: { where: "note_itself", move_to: { folders: ["f3"] } }, config: {}, grade_overrides: {}, trial_left: 0, rank: 0, enabled: true, rides_tidy: false },
    ];
    await renderOn();
    const table = await screen.findByTestId("brain-roles-table");
    const c = await waitFor(() => table.querySelector('li[data-group-id="g-u1"]') as HTMLElement);
    expect((within(c).getByTestId("action-name-input") as HTMLInputElement).value).toBe("회의록");
    await userEvent.click(within(c).getByTestId("action-enabled"));
    await waitFor(() => expect(calls("automation_set_enabled")[0][1]).toEqual({ id: "u1", enabled: false }));
  });

  it("[추가] 는 같은 제안 모달 — 첫 목록 = 지금 역할, [적용] 은 start 없이", async () => {
    noBuiltins = true;
    userRoles = [{ id: "u1", kind: "move", name: "옮기기", instruction: "", condition: "", trigger_kind: "arrive", trigger: {}, scope: { folders: ["f3"] }, result: { move_to: { folders: ["f3"] } }, config: {}, grade_overrides: {}, trial_left: 0, rank: 0, enabled: true, rides_tidy: false }];
    await renderOn();
    await userEvent.click(await screen.findByTestId("role-add"));
    expect(await screen.findAllByTestId("proposal-sentence")).toHaveLength(1);
    expect(screen.queryByTestId("proposal-start-empty")).toBeNull();
    await userEvent.click(screen.getByTestId("proposal-apply"));
    await waitFor(() => expect(calls("brain_apply_roles")).toHaveLength(1));
    // 추가 = 더하기만 — 손대지 않은 기존 줄은 보내지 않는다(서버도 빠진 역할을 지우지 않는다).
    expect(calls("brain_apply_roles")[0][1]).toMatchObject({ workspace_id: "w1", start: false, defs: [] });
  });

  it("기존 역할을 고친 줄이 할 수 없음이면 × 는 지우지 않고 고치기 전으로 되돌린다", async () => {
    const u1 = { id: "u1", kind: "move", name: "옮기기", instruction: "", condition: "", trigger_kind: "arrive", trigger: {}, scope: { folders: ["f3"] }, result: { move_to: { folders: ["f3"] } }, config: {}, grade_overrides: {} };
    userRoles = [{ ...u1, trial_left: 0, rank: 0, enabled: true, rides_tidy: false }];
    proposeRows = [{ def: { ...u1, trigger_kind: "manual" }, ok: false, reason: "no", status: "changed" }];
    await renderOn();
    await userEvent.click(await screen.findByTestId("role-add"));
    await userEvent.type(await screen.findByTestId("proposal-input"), "수동으로");
    await userEvent.click(screen.getByTestId("proposal-ask"));
    await screen.findByTestId("proposal-reason");
    await userEvent.click(screen.getByTestId("proposal-remove"));
    expect(screen.getAllByTestId("proposal-line")).toHaveLength(1);
    expect(screen.queryByTestId("proposal-reason")).toBeNull();
    await userEvent.click(screen.getByTestId("proposal-apply"));
    await waitFor(() => expect(calls("brain_apply_roles")).toHaveLength(1));
    expect(calls("brain_apply_roles")[0][1]!.defs).toEqual([]); // 고치기 전으로 되돌린 줄 = 손대지 않은 줄
  });
});

describe("BrainSection — 로그 (③) · ⚙ 고급", () => {
  it("[최근 실행] 아코디언이 실행 기록을 펼친다 — 되돌리기는 확인을 거친 뒤 brain_run_undo 를 부른다", async () => {
    runs = [run(), run({ id: "r2", status: "failed", applied_count: 0, pending_undo: 0, error_code: "transport" }), run({ id: "r3", dry_run: true })];
    await renderOn();
    expect(screen.queryAllByTestId("brain-run")).toHaveLength(0);
    await userEvent.click(await screen.findByTestId("brain-band-runs-head"));
    const items = await screen.findAllByTestId("brain-run");
    expect(items).toHaveLength(3);
    expect(within(items[1]).queryByTestId("brain-run-undo")).toBeNull();
    expect(within(items[2]).queryByTestId("brain-run-undo")).toBeNull();
    await userEvent.click(within(items[0]).getByTestId("brain-run-undo"));
    expect(calls("brain_run_undo")).toHaveLength(0);
    await userEvent.click(screen.getByTestId("brain-run-undo-yes"));
    await waitFor(() => expect(calls("brain_run_undo")).toHaveLength(1));
    expect(calls("brain_run_undo")[0][1]).toEqual({ run_id: "r1" });
    expect(within(items[1]).getByTestId("brain-run-error").textContent).toContain("transport");
  });

  it("변화 없는 실행은 접혀 있고, 보고서·정돈이 구분되며, 기록 더 보기로 펼친다", async () => {
    const quiet = { applied_count: 0, skipped_count: 0, notes_scanned: 0, ai_calls: 0, pending_undo: 0 };
    runs = [run({ id: "q1", ...quiet }), run({ id: "a1", applied_count: 8 }), run({ id: "rep", automation_kind: "report", applied_count: 8, pending_undo: 1 }), run({ id: "q2", ...quiet, automation_kind: "report" })];
    await renderOn();
    await userEvent.click(await screen.findByTestId("brain-band-runs-head"));
    const items = await screen.findAllByTestId("brain-run");
    expect(items.map((i) => i.dataset.runId)).toEqual(["a1", "rep"]);
    expect(items[1].textContent).toContain("Report");
    await userEvent.click(screen.getByTestId("brain-history-more"));
    expect(await screen.findAllByTestId("brain-run")).toHaveLength(4);
  });

  it("되돌리기 판정은 남은 저널 줄 수 — 주제 노트만 쓴 실행·부분 쓰기 뒤 실패한 실행도 되돌릴 수 있고, 되돌린 실행은 아니다", async () => {
    runs = [
      run({ id: "w1", applied_count: 0, pending_undo: 3 }),
      run({ id: "w2", status: "failed", applied_count: 0, pending_undo: 2, error_code: "internal_error" }),
      run({ id: "w3", status: "undone", pending_undo: 0 }),
    ];
    await renderOn();
    await userEvent.click(await screen.findByTestId("brain-band-runs-head"));
    const items = await screen.findAllByTestId("brain-run");
    expect(within(items[0]).queryByTestId("brain-run-undo")).not.toBeNull();
    expect(within(items[1]).queryByTestId("brain-run-undo")).not.toBeNull();
    expect(within(items[2]).queryByTestId("brain-run-undo")).toBeNull();
  });

  it("하루 호출 상한은 고급 설정에서 고친다 — 0 은 한 번 되묻고, 지침 편집기도 고급 설정에 있다", async () => {
    await renderOn();
    expect(screen.queryByTestId("brain-advanced-open")).toBeNull();
    await userEvent.click(await screen.findByTestId("brain-advanced-toggle")); // 호출 한도·지침은 고급 설정(W5)
    const cap = (await screen.findByTestId("brain-cap")) as HTMLInputElement;
    await userEvent.clear(cap);
    await userEvent.type(cap, "0");
    await userEvent.tab();
    expect(calls("settings_set").filter((c) => "brain_daily_call_cap" in c[1]!.entries)).toHaveLength(0); // 확인 전엔 저장 안 함
    await userEvent.click(await screen.findByTestId("brain-cap-zero-yes"));
    await waitFor(() => expect(db.brain_daily_call_cap).toBe(0));
    await userEvent.clear(cap);
    await userEvent.type(cap, "50");
    await userEvent.tab();
    await waitFor(() => expect(db.brain_daily_call_cap).toBe(50));
    expect(screen.queryByTestId("brain-light-model")).toBeNull();
    // 내부 지침은 잠겨 있다 — 선택·편집창이 없고, 주의 문구는 잠금 버튼 툴팁으로 옮겼다. Enter → 확인 → 열림.
    expect(screen.queryByTestId("ai-internal-instructions-editor")).toBeNull();
    expect(screen.getByTestId("brain-instructions-lock").getAttribute("title")).toBe(t("ai.internal_instructions_warning"));
    fireEvent.keyDown(screen.getByTestId("brain-instructions-lock"), { key: "Enter" });
    await userEvent.click(await screen.findByTestId("brain-instructions-unlock-yes"));
    const editor = await screen.findByTestId("ai-internal-instructions-editor");
    expect((within(editor).getByRole("textbox") as HTMLTextAreaElement).value).toContain("{{FOLDERS}}");
    expect(within(editor).queryByRole("note")).toBeNull(); // 상단 경고 배너 없음
  });

  it("내부 지침 잠금 — 길게 눌러 열린다", async () => {
    await renderOn();
    const lock = await screen.findByTestId("brain-instructions-lock");
    fireEvent.pointerDown(lock);
    await waitFor(() => expect(screen.getByTestId("ai-internal-instructions-editor")).toBeTruthy(), { timeout: 2000 });
    fireEvent.pointerUp(lock);
  });
});

describe("BrainSection — 첫 화면 「하는 일」과 고급 설정 (PLAN-2026-12-14 W5)", () => {
  // 화면을 열고 닫는 것만으로 부르는 명령 — 읽기뿐이어야 한다(저장 IPC 가 하나라도 끼면 실패). 검사는 dry 만.
  const READ_ONLY = new Set(["settings_get_all", "brain_status", "brain_runs_list", "folder_list_meta", "brain_proposals", "automation_list", "brain_method_info", "brain_resort_status", "automation_group_estimate", "automation_run_changes", "ai_presets_list"]);
  const writes = () => callMock.mock.calls.filter(([cmd, a]) => !(READ_ONLY.has(cmd) || (cmd === "automation_group_check" && a?.dry === true)));

  it("기존 사용자 구성 — 열고(고급 펼치기·접기·띠 펼치기) 닫아도 저장·정의 변경 IPC 가 없다 · 내장 = 스위치, 그 밖 = 「사용자 지정」 + [편집]", async () => {
    const custom = { id: "u1", kind: "move", name: "회의록 옮기기", instruction: "", condition: "회의록", trigger_kind: "arrive", trigger: {}, scope: { folders: ["f1"] }, result: { where: "note_itself", move_to: { folders: ["f3"] } }, config: {}, grade_overrides: { add_meta: "approve" }, trial_left: 0, rank: 0, enabled: true, rides_tidy: false };
    userRoles = [custom];
    runs = [run()];
    proposals = [{ kind: "review", id: "n1" }];
    await renderOn({ brain_enabled: true, brain_daily_call_cap: 77, brain_review_digest_at: "21:00" });
    const rows = await screen.findAllByTestId("brain-feature");
    expect(rows.map((r) => r.dataset.feature)).toEqual(["tidy", "custom", "report"]);
    expect(within(rows[0]).getByTestId("brain-feature-toggle-tidy")).toBeTruthy();
    expect(within(rows[1]).getByTestId("brain-feature-custom").textContent).toBe(t("brain.ft_custom"));
    expect(within(rows[1]).queryByRole("switch")).toBeNull();
    // 고급(액션 편집기·방식·폴더·지침·호출 한도)은 접혀 있다 — [편집] 이 펼친다.
    expect(screen.getByTestId("brain-advanced").style.display).toBe("none");
    await userEvent.click(within(rows[1]).getByTestId("brain-feature-edit"));
    await waitFor(() => expect(screen.getByTestId("brain-advanced").style.display).toBe("flex"));
    expect(await screen.findByTestId("brain-roles-table")).toBeTruthy();
    await userEvent.click(screen.getByTestId("brain-advanced-toggle"));
    await userEvent.click(screen.getByTestId("brain-band-review-head"));
    await userEvent.click(screen.getByTestId("brain-band-runs-head"));
    await new Promise((r) => setTimeout(r, 50));
    expect(writes()).toEqual([]);
    expect(db).toEqual({ brain_enabled: true, brain_daily_call_cap: 77, brain_review_digest_at: "21:00" });
  });

  it("처음 시작 뒤 정돈이 '직접'이면 「미리보기·직접 실행만」 + [자동 정돈 켜기] — 누르면 매일 03:00 으로 저장하고 검사(동의 = 이것뿐)", async () => {
    tidyManual = true;
    await renderOn();
    const tidy = (await screen.findAllByTestId("brain-feature")).find((r) => r.dataset.feature === "tidy")!;
    expect(tidy.textContent).toContain(t("brain.ft_tidy_held"));
    await userEvent.click(within(tidy).getByTestId("brain-feature-auto-on"));
    await waitFor(() => expect(calls("automation_group_check")).toHaveLength(1));
    expect(calls("automation_card_save_frame")[0][1]).toMatchObject({ group_id: "gt", when: { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "03:00" } } });
    expect(calls("automation_group_check")[0][1]).toEqual({ group_id: "gt" });
    await waitFor(() => expect(screen.queryByTestId("brain-feature-auto-on")).toBeNull());
    expect(calls("settings_set")).toHaveLength(0); // 기기 스위치가 아니다
  });

  it("내장 스위치 = 그 액션 머리의 automation_set_enabled", async () => {
    await renderOn();
    const report = (await screen.findAllByTestId("brain-feature")).find((r) => r.dataset.feature === "report")!;
    await userEvent.click(within(report).getByTestId("brain-feature-toggle-report"));
    await waitFor(() => expect(calls("automation_set_enabled")[0][1]).toEqual({ id: "br", enabled: false }));
  });
});

describe("expectedCallsToday", () => {
  it("대기 노트 수, 단 오늘 남은 상한(기기 합계)까지 — 넘치면 overflow, 비율 없으면 하한", () => {
    expect(expectedCallsToday({ pending: 3, calls_today: 4, call_cap: 200, calls_per_note: null })).toEqual({ calls: 1, overflow: false, lowerBound: true });
    expect(expectedCallsToday({ pending: 501, calls_today: 150, call_cap: 200, calls_per_note: null })).toEqual({ calls: 50, overflow: true, lowerBound: true });
    expect(expectedCallsToday({ pending: 5, calls_today: 250, call_cap: 200, calls_per_note: null })).toEqual({ calls: 0, overflow: true, lowerBound: true });
  });

  it("노트당 실측 호출 수를 곱한다(올림)", () => {
    expect(expectedCallsToday({ pending: 10, calls_today: 0, call_cap: 200, calls_per_note: 0.25 })).toEqual({ calls: 3, overflow: false, lowerBound: false });
    expect(expectedCallsToday({ pending: 10, calls_today: 198, call_cap: 200, calls_per_note: 0.25 })).toEqual({ calls: 2, overflow: true, lowerBound: false });
  });
});

describe("BrainSection — 자동으로 쌓기 장 나누기 (PLAN-2026-12-19 G2)", () => {
  it("summary 켜짐: 모으기 줄 + 정리하기 스위치 + 세 하위 장 이동", async () => {
    db = { brain_enabled: true };
    nbEnabled = true;
    const go = vi.fn();
    render(<BrainSection section="summary" onNavigate={go} />);
    expect(await screen.findByTestId("stack-collect-card")).toBeTruthy();
    expect(screen.getByTestId("settings-brain-card")).toBeTruthy();
    await userEvent.click(await screen.findByTestId("stack-nav-how"));
    expect(go).toHaveBeenLastCalledWith("brain_how");
    await userEvent.click(screen.getByTestId("stack-nav-log"));
    expect(go).toHaveBeenLastCalledWith("brain_log");
    await userEvent.click(screen.getByTestId("stack-nav-adv"));
    expect(go).toHaveBeenLastCalledWith("brain_adv");
  });

  it("summary 꺼짐 / AI 꺼짐: 각각 sk_off · sk_ai_off, 브레인 하위 이동 숨김, 수집 스위치는 AI 꺼짐에도 동작", async () => {
    db = { brain_enabled: false };
    nbEnabled = false;
    const { rerender } = render(<BrainSection section="summary" onNavigate={vi.fn()} />);
    expect((await screen.findByTestId("brain-summary-lines")).textContent).toContain(t("brain.sk_off"));
    expect(screen.queryByTestId("stack-nav-how")).toBeNull();
    expect(screen.queryByTestId("stack-nav-log")).toBeNull();
    expect(screen.queryByTestId("stack-nav-adv")).toBeNull();

    const setPaused = vi.fn().mockResolvedValue(undefined);
    act(() => useSettingsStore.setState({ aiEnabled: false, collectPausedUntil: "", setCollectPausedUntil: setPaused } as never));
    rerender(<BrainSection section="summary" onNavigate={vi.fn()} />);
    expect((await screen.findByTestId("brain-summary-lines")).textContent).toContain(t("brain.sk_ai_off"));
    const collectToggle = screen.getByTestId("stack-collect-toggle");
    expect(collectToggle.getAttribute("aria-disabled")).not.toBe("true");
    await userEvent.click(collectToggle);
    expect(setPaused).toHaveBeenCalledWith("2099-12-31T23:59:59+00:00");
  });

  it("how / log / advanced 장이 각각 알맞은 카드를 그리고 advanced 는 토글 없이 펼쳐진다", async () => {
    db = { brain_enabled: true };
    nbEnabled = true;
    const { rerender } = render(<BrainSection section="how" onNavigate={vi.fn()} />);
    expect(await screen.findByTestId("brain-features-card")).toBeTruthy();
    expect(screen.getByTestId("brain-read-features-card")).toBeTruthy();
    expect(screen.queryByTestId("brain-log-card")).toBeNull();
    expect(screen.queryByTestId("brain-advanced")).toBeNull();

    rerender(<BrainSection section="log" onNavigate={vi.fn()} />);
    expect(await screen.findByTestId("brain-log-card")).toBeTruthy();
    expect(screen.queryByTestId("brain-features-card")).toBeNull();

    rerender(<BrainSection section="advanced" onNavigate={vi.fn()} />);
    const adv = await screen.findByTestId("brain-advanced");
    expect(adv.style.display).toBe("flex");
    expect(screen.queryByTestId("brain-advanced-toggle")).toBeNull();
  });
});
