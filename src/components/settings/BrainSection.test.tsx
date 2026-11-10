import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
      return { enabled: nbEnabled, wiki_folder_id: "wf", wiki_index_note_id: null, last_tidy_at: null, pending: 3, topics: 2, calls_today: 4, call_cap: 200, wiki_per_note: null, ...(nbRoles === undefined ? {} : { roles: nbRoles }) };
    case "brain_runs_list":
      return { runs };
    case "folder_list_meta":
      return { folders, notes_by_folder: {} };
    case "brain_run_undo":
      return { undone: 2, conflicts: 0, unrestorable: 0, skipped: [] };
    case "brain_disable":
      nbEnabled = false;
      return { ok: true };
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
  finished = null;
  callMock.mockClear();
  emitMock.mockClear();
  useSettingsStore.setState({ activeWorkspaceId: "w1", aiEnabled: true } as any);
});

describe("BrainSection — 처음 켜기 카드 (GRILL Q6, W3)", () => {
  it("역할이 없고 기기 스위치가 꺼져 있으면 스위치 대신 카드 둘 — [빈 채로 시작]은 brain_enable 없이 기기 스위치만 켠다", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    expect(await screen.findByTestId("brain-start-choice")).toBeTruthy();
    expect(screen.queryByTestId("brain-enabled-toggle")).toBeNull();
    await userEvent.click(screen.getByTestId("brain-start-empty"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect(calls("brain_enable")).toHaveLength(0);
    expect(await screen.findByTestId("brain-empty-roles")).toBeTruthy();
    expect(screen.queryByTestId("brain-start-choice")).toBeNull();
    // 빈 상태에서 기본 세트를 넣을 수 있다.
    await userEvent.click(screen.getByTestId("brain-add-default-set"));
    await waitFor(() => expect(calls("brain_enable")).toHaveLength(1));
    expect(await screen.findByTestId("brain-run-now")).toBeTruthy();
  });

  it("[기본 세트로 시작] = brain_enable 뒤 기기 스위치", async () => {
    nbRoles = 0;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-start-default"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect(calls("brain_enable")).toHaveLength(1);
    const order = callMock.mock.calls.map((c) => c[0]);
    expect(order.indexOf("brain_enable")).toBeLessThan(order.indexOf("settings_set"));
  });

  it("[빈 채로 시작] 저장이 실패하면 카드가 그대로 남는다(되돌림)", async () => {
    nbRoles = 0;
    failSet = () => true;
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-start-empty"));
    await waitFor(() => expect(calls("settings_set").length).toBe(1));
    expect(screen.getByTestId("brain-start-choice")).toBeTruthy();
    expect(db.brain_enabled).toBeUndefined();
  });
});

describe("BrainSection — 세컨드 브레인 카드 (WB1)", () => {
  // 테스트 환경의 기본 로케일은 en 이다 — ko/fr 문구는 check:i18n 이 키 파리티로 지킨다.
  it("꺼져 있으면 스위치와 설명만 있고, 설명이 이 PC 에서만 켜진다고 말한다", async () => {
    db = {};
    render(<BrainSection />);
    expect(await screen.findByTestId("brain-enabled-toggle")).toBeTruthy();
    expect(screen.getByTestId("brain-desc").textContent).toContain("Tidies your inbox every night and tends a wiki by topic.");
    expect(screen.getByTestId("brain-desc").textContent).toContain("for this PC only");
    expect(screen.queryByTestId("brain-run-now")).toBeNull();
  });

  it("켜기 — brain_enable 을 한 번 부르고, 성공한 뒤에야 brain_enabled=true 를 저장한다", async () => {
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await waitFor(() => expect(db.brain_enabled).toBe(true));
    expect(calls("brain_enable")).toHaveLength(1);
    expect(calls("brain_enable")[0][1]).toEqual({ workspace_id: "w1" });
    const order = callMock.mock.calls.map((c) => c[0]);
    expect(order.indexOf("brain_enable")).toBeLessThan(order.indexOf("settings_set"));
    expect(await screen.findByTestId("brain-run-now")).toBeTruthy();
  });

  it("기기 스위치가 켜져 있어도 이 노트북이 준비 안 됐으면 꺼진 것으로 보이고, 누르면 brain_enable 이다", async () => {
    db = { brain_enabled: true };
    render(<BrainSection />);
    const toggle = await screen.findByTestId("brain-enabled-toggle");
    await waitFor(() => expect(calls("brain_status").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("brain-run-now")).toBeNull();
    await userEvent.click(toggle);
    await waitFor(() => expect(calls("brain_enable")).toHaveLength(1));
    expect(calls("brain_disable")).toHaveLength(0);
    expect(await screen.findByTestId("brain-run-now")).toBeTruthy();
  });

  it("끄기 — 이 노트북만 brain_disable 하고 기기 스위치는 건드리지 않는다(다른 노트북의 정돈을 멈추지 않는다)", async () => {
    await renderOn();
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await waitFor(() => expect(calls("brain_disable")).toHaveLength(1));
    expect(calls("brain_disable")[0][1]).toEqual({ workspace_id: "w1" });
    expect(calls("settings_set")).toHaveLength(0);
    expect(db.brain_enabled).toBe(true);
    await waitFor(() => expect(screen.queryByTestId("brain-run-now")).toBeNull());
  });

  it("켜기 실패 — brain_enable 이 거절되면 기기 설정을 저장하지 않고 스위치는 꺼진 채다", async () => {
    failCmds.add("brain_enable");
    render(<BrainSection />);
    await userEvent.click(await screen.findByTestId("brain-enabled-toggle"));
    await waitFor(() => expect(calls("brain_enable")).toHaveLength(1));
    expect(calls("settings_set")).toHaveLength(0);
    expect(db.brain_enabled).toBeUndefined();
    expect(screen.queryByTestId("brain-run-now")).toBeNull();
  });

  it("낙관적 갱신 롤백 — 주기 저장이 거절되면 선택이 옛 값으로 돌아온다", async () => {
    await renderOn();
    failSet = () => true;
    const monthly = within(screen.getAllByRole("radiogroup")[0]).getAllByRole("radio").find((r) => r.textContent === "Monthly")!;
    await userEvent.click(monthly);
    await waitFor(() => expect(calls("settings_set").length).toBeGreaterThan(0));
    await waitFor(() => {
      const checked = within(screen.getAllByRole("radiogroup")[0]).getAllByRole("radio").find((r) => r.getAttribute("aria-checked") === "true");
      expect(checked?.textContent).toBe("Daily");
    });
  });

  it("주기 저장 — 키 이름 그대로 settings_set 으로 간다", async () => {
    await renderOn();
    const weekly = within(screen.getAllByRole("radiogroup")[0]).getAllByRole("radio").find((r) => r.textContent === "Weekly")!;
    await userEvent.click(weekly);
    await waitFor(() => expect(db.brain_tidy_period).toBe("weekly"));
  });

  it("상태 줄(brain_status)과 \"지금 정돈\"(brain_run_now) — 채우기 버튼은 없다", async () => {
    await renderOn();
    expect((await screen.findByTestId("brain-stat-pending")).textContent).toContain("3");
    expect(screen.getByTestId("brain-stat-calls").textContent).toContain("4 / 200");
    expect(screen.getByTestId("brain-forecast").textContent).toContain("at least 3 calls expected today");
    expect(screen.queryByText(/채우기/)).toBeNull();
    await userEvent.click(screen.getByTestId("brain-run-now"));
    await waitFor(() => expect(calls("brain_run_now")).toHaveLength(1));
    expect(calls("brain_run_now")[0][1]).toEqual({ workspace_id: "w1" });
  });

  it("AI 가 꺼져 있으면 \"지금 정돈\" 이 잠긴다", async () => {
    useSettingsStore.setState({ aiEnabled: false } as any);
    await renderOn();
    expect((screen.getByTestId("brain-run-now") as HTMLButtonElement).disabled).toBe(true);
  });

  it("역할 폴더 목록 — 이름·역할 배지·\"지침 열기\"(본 창에 이벤트)·역할 해제", async () => {
    await renderOn();
    const rows = await screen.findAllByTestId("brain-role-folder");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("받은편지함 폴더")).toBeTruthy();
    await userEvent.click(within(rows[1]).getByTestId("brain-role-rules"));
    await waitFor(() => expect(emitMock).toHaveBeenCalledWith("brain-open-folder-rules", { folder_id: "f2" }));
    await userEvent.click(within(rows[0]).getByTestId("brain-role-remove"));
    await waitFor(() => expect(calls("folder_set_auto_role")).toHaveLength(1));
    expect(calls("folder_set_auto_role")[0][1]).toEqual({ folder_id: "f1", role: null });
  });

  it("기록 — 실행이 나열되고, 되돌리기는 확인을 거친 뒤 brain_run_undo 를 부른다", async () => {
    runs = [run(), run({ id: "r2", status: "failed", applied_count: 0, pending_undo: 0, error_code: "transport" }), run({ id: "r3", dry_run: true })];
    await renderOn();
    const items = await screen.findAllByTestId("brain-run");
    expect(items).toHaveLength(3);
    // 실패한 실행·시험 실행에는 되돌리기가 없다.
    expect(within(items[1]).queryByTestId("brain-run-undo")).toBeNull();
    expect(within(items[2]).queryByTestId("brain-run-undo")).toBeNull();
    await userEvent.click(within(items[0]).getByTestId("brain-run-undo"));
    expect(calls("brain_run_undo")).toHaveLength(0);
    await userEvent.click(screen.getByTestId("brain-run-undo-yes"));
    await waitFor(() => expect(calls("brain_run_undo")).toHaveLength(1));
    expect(calls("brain_run_undo")[0][1]).toEqual({ run_id: "r1" });
    // 오류 코드는 그 줄에 바로 보인다.
    expect(within(items[1]).getByTestId("brain-run-error").textContent).toContain("transport");
  });

  it("변화 없는 실행은 접혀 있고, 보고서·정돈이 구분되며, 기록 더 보기로 펼친다", async () => {
    const quiet = { applied_count: 0, skipped_count: 0, notes_scanned: 0, ai_calls: 0, pending_undo: 0 };
    runs = [run({ id: "q1", ...quiet }), run({ id: "a1", applied_count: 8 }), run({ id: "rep", automation_kind: "report", applied_count: 8, pending_undo: 1 }), run({ id: "q2", ...quiet, automation_kind: "report" })];
    await renderOn();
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
    const items = await screen.findAllByTestId("brain-run");
    expect(within(items[0]).queryByTestId("brain-run-undo")).not.toBeNull();
    expect(within(items[1]).queryByTestId("brain-run-undo")).not.toBeNull();
    expect(within(items[2]).queryByTestId("brain-run-undo")).toBeNull();
  });

  it("brain-run-finished 이벤트가 오면 상태·기록을 다시 읽는다", async () => {
    await renderOn();
    const before = calls("brain_status").length;
    expect(finished).toBeTruthy();
    await act(async () => finished!());
    await waitFor(() => expect(calls("brain_status").length).toBe(before + 1));
  });

  it("고급 — 호출 상한은 범위 안일 때만 저장하고, 지침 편집기엔 분류·주제 노트 지침이 있다", async () => {
    await renderOn();
    const cap = screen.getByTestId("brain-cap") as HTMLInputElement;
    await userEvent.clear(cap);
    await userEvent.type(cap, "0");
    await userEvent.tab();
    expect(calls("settings_set").filter((c) => "brain_daily_call_cap" in c[1]!.entries)).toHaveLength(0);
    await userEvent.clear(cap);
    await userEvent.type(cap, "50");
    await userEvent.tab();
    await waitFor(() => expect(db.brain_daily_call_cap).toBe(50));
    const editor = screen.getByTestId("ai-internal-instructions-editor");
    expect((within(editor).getByRole("textbox") as HTMLTextAreaElement).value).toContain("{{FOLDERS}}");
  });
});

describe("expectedCallsToday", () => {
  it("대기 노트 수, 단 오늘 남은 상한(기기 합계)까지 — 넘치면 overflow, 비율 없으면 하한", () => {
    expect(expectedCallsToday({ pending: 3, calls_today: 4, call_cap: 200, wiki_per_note: null })).toEqual({ calls: 3, overflow: false, lowerBound: true });
    expect(expectedCallsToday({ pending: 500, calls_today: 150, call_cap: 200, wiki_per_note: null })).toEqual({ calls: 50, overflow: true, lowerBound: true });
    expect(expectedCallsToday({ pending: 5, calls_today: 250, call_cap: 200, wiki_per_note: null })).toEqual({ calls: 0, overflow: true, lowerBound: true });
  });

  it("위키 쓰기 실측 비율을 더한다(올림)", () => {
    expect(expectedCallsToday({ pending: 10, calls_today: 0, call_cap: 200, wiki_per_note: 0.25 })).toEqual({ calls: 13, overflow: false, lowerBound: false });
    expect(expectedCallsToday({ pending: 10, calls_today: 195, call_cap: 200, wiki_per_note: 0.25 })).toEqual({ calls: 5, overflow: true, lowerBound: false });
  });
});
