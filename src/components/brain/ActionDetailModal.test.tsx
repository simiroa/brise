import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActionDetailModal } from "./ActionDetailModal";
import type { AutomationGroup, AutomationStep, Folder, RoleRow } from "../../lib/commands.gen";
import { USABILITY } from "./usability";

// ✎ 모달(시안 H3) — 프롬프트 변환→미리보기→적용, 검사 결과 그리기·고치기, 에이전트 규칙 저장, 가져오기·내보내기. invoke 만 가짜.

const { notice, undoToast } = vi.hoisted(() => ({ notice: vi.fn(), undoToast: vi.fn() }));
let draftResp: Record<string, unknown> = {};
let checkResp: Record<string, unknown> = { ok: true, issues: [], warnings: [], passed_at: "2026-11-12T00:00:00Z" };
let refineResp: Record<string, unknown> | null = null;
let importResp: Record<string, unknown> = {};
const callMock = vi.fn(async (cmd: string, _args?: Record<string, any>) => {
  switch (cmd) {
    case "automation_group_draft":
      return draftResp;
    case "automation_group_check":
      return checkResp;
    case "brain_card_refine":
      return refineResp ?? { skipped_ai: false, when: null, steps: [], notify: null, changes: [], questions: [], system_problems: [], complete: true };
    case "automation_group_export":
      return { json: '{"v":1}' };
    case "automation_group_import":
      return importResp;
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
vi.mock("../../lib/undo", () => ({ showUndoToast: (...a: unknown[]) => undoToast(...a), scheduleUndoableDelete: vi.fn() }));
vi.mock("../../lib/tauriListen", () => ({ listenMany: () => () => {} }));

const folders = [
  { id: "inbox", name: "Inbox", auto_role: "source", rules: null },
  { id: "rec", name: "Record", auto_role: "record", rules: null },
  { id: "mat", name: "Material", auto_role: "material", rules: null },
] as unknown as Folder[];

const step = (id: string, extra: Partial<AutomationStep> = {}): AutomationStep =>
  ({ id, step_no: 0, kind: "move", builtin_key: null, name: id, instruction: "", condition: "", scope: { folders: ["inbox"] }, result: { where: "note_itself", move_to: { folders: ["rec"] }, notify: "report" }, config: {}, notify: "report", input_source: "folder", held: false, rides_tidy: false, trial_left: 0, scope_folders: [], dest_folders: [], ...extra }) as AutomationStep;
const role = (id: string): RoleRow =>
  ({ id, kind: "move", name: id, instruction: "", condition: "", trigger_kind: "manual", trigger: {}, scope: { folders: ["inbox"] }, result: { where: "note_itself", move_to: { folders: ["rec"] }, notify: "report" }, config: { profile_id: "p1" }, grade_overrides: { move_source_to_role: "approve" }, trial_left: 0, rank: 3, enabled: true, rides_tidy: false, scope_folders: [], dest_folders: [] }) as unknown as RoleRow;
const mkGroup = (steps: AutomationStep[], extra: Record<string, unknown> = {}): AutomationGroup =>
  ({ id: "g1", name: "Weekly", trigger_kind: "manual", trigger: {}, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: steps.map((s) => s.id), step_rows: steps, passed: false, passed_at: "2026-11-10T00:00:00Z", ...extra }) as unknown as AutomationGroup;

let group: AutomationGroup;
const api = { stepSave: vi.fn(), removeStep: vi.fn(), stepMove: vi.fn(), groupSave: vi.fn(), reload: vi.fn() };
const onChecked = vi.fn();
const onChanged = vi.fn();
const onClose = vi.fn();
const calls = (cmd: string) => callMock.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, any>);

const renderModal = (extra: Partial<React.ComponentProps<typeof ActionDetailModal>> = {}) => {
  return render(<ActionDetailModal group={group} groups={[group]} roles={[role("s1"), role("s2")]} folders={folders} workspaceId="ws" aiEnabled needsCheck api={api} onChecked={onChecked} onChanged={onChanged} onClose={onClose} {...extra} />);
};

beforeEach(() => {
  callMock.mockClear();
  notice.mockClear();
  undoToast.mockClear();
  refineResp = null;
  Object.values(api).forEach((f) => f.mockReset());
  api.stepSave.mockResolvedValue("new-id");
  api.removeStep.mockResolvedValue(true);
  api.stepMove.mockResolvedValue(true);
  api.groupSave.mockResolvedValue(true);
  api.reload.mockResolvedValue(undefined);
  onChecked.mockClear();
  onChanged.mockClear();
  onClose.mockClear();
  checkResp = { ok: true, issues: [], warnings: [], passed_at: "2026-11-12T00:00:00Z" };
  group = mkGroup([step("s1"), step("s2", { step_no: 1, scope: { folders: ["mat"] }, result: { where: "note_itself", move_to: { folders: ["rec"] }, notify: "report" } })]);
});

describe("ActionDetailModal — 틀(H3)", () => {
  it("머리줄(이름 · 알약) + 탭 셋 = 양식 · 실행 설정 · 기록 · 바닥줄 없음 · Esc 로 닫힌다(ModalShell)", async () => {
    renderModal();
    const m = await screen.findByTestId("action-detail");
    for (const k of ["form", "run", "log"]) expect(within(m).getByTestId(`detail-tab-${k}`)).toBeTruthy();
    expect(screen.queryByTestId("modal-footer")).toBeNull();
    expect(screen.getByTestId("detail-check").textContent).toContain("Check"); // 통과 전 = "검사 필요 · 검사"
    expect(screen.queryByTestId("detail-lint")).toBeNull(); // 검사 전엔 결과 목록 없음
    expect(screen.getByTestId("detail-sec-form").closest("[role=tabpanel]")!.hasAttribute("hidden")).toBe(false);
    expect(screen.getByTestId("detail-sec-rules").closest("[role=tabpanel]")!.hasAttribute("hidden")).toBe(true);
    await userEvent.click(screen.getByTestId("detail-tab-run"));
    expect(screen.getByTestId("detail-sec-rules").closest("[role=tabpanel]")!.hasAttribute("hidden")).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("통과한 정의면 알약이 ✓ 통과 날짜", async () => {
    group = mkGroup([step("s1")], { passed: true, passed_at: "2026-11-10T00:00:00Z" });
    render(<ActionDetailModal group={group} groups={[group]} roles={[role("s1")]} folders={folders} workspaceId="ws" aiEnabled needsCheck={false} api={api} onChecked={onChecked} onChanged={onChanged} onClose={onClose} />);
    expect((await screen.findByTestId("detail-check")).textContent).toContain("11-10");
  });
});

describe("ActionDetailModal — Y1 통합", () => {
  it("정돈 계열 단계가 든 그룹도 내보내기·변환이 막히지 않는다(builtin_group: 은 사라졌다) · 규칙 칸에 적용 범위 한 줄", async () => {
    group = mkGroup([step("t1", { builtin_key: "tidy", kind: "tidy" })]);
    renderModal();
    await waitFor(() => expect((screen.getByTestId("frm-export") as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(await screen.findByTestId("detail-tab-run"));
    expect(screen.getByTestId("detail-sec-rules").textContent).toContain("only when a schedule or a manual run scans");
  });

  it("새 검사 코드 missing_folder{name} 는 이름이 든 문구", async () => {
    checkResp = { ok: false, issues: [{ step_id: "s1", code: "missing_folder", params: { name: "Meetings" } }], warnings: [], infos: [{ step_id: null, code: "opened_fallback", params: {} }], passed_at: null };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    const list = await screen.findByTestId("detail-lint");
    expect(list.textContent).toContain("“Meetings” folder doesn't exist");
    expect(list.querySelector('li[data-code="opened_fallback"]:not([data-blocking])')).toBeTruthy(); // 새 infos 칸 — 알아만 두기(○)
  });
});

describe("ActionDetailModal — 검사·린트", () => {
  it("[검사] 는 dry 없이 automation_group_check — 실패 → 주의 → 알림 순, 코드별 문구(새 코드·모르는 코드 포함) · onChecked", async () => {
    checkResp = {
      ok: false,
      issues: [{ step_id: "s1", code: "prev_on_first_step", params: {} }, { step_id: null, code: "brand_new_code", params: {} }],
      warnings: [{ step_id: "s2", code: "self_arrive", params: { folder_id: "rec" } }, { step_id: null, code: "opened_fallback", params: {} }],
      passed_at: null,
    };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    const list = await screen.findByTestId("detail-lint");
    expect(calls("automation_group_check")).toEqual([{ group_id: "g1" }]);
    // 줄 순서 한 목록 — 줄 없는 것 먼저, 같은 줄은 막는 것(●) 먼저
    expect(Array.from(list.querySelectorAll("li")).map((li) => `${li.hasAttribute("data-blocking") ? "bad" : "note"}:${li.getAttribute("data-code")}`)).toEqual(["bad:brand_new_code", "note:opened_fallback", "bad:prev_on_first_step", "note:self_arrive"]);
    expect(list.querySelector('li[data-code="prev_on_first_step"] .ckl__n')!.textContent).toBe("2"); // 언제=1 · 첫 단계=2
    expect(list.textContent).toContain("Check result: brand_new_code"); // 모르는 코드도 그린다
    expect(list.textContent).toContain("Opened"); // opened_fallback 문구
    expect(onChecked).toHaveBeenCalledWith(checkResp);
  });

  it("칩 값 하나로 고칠 수 있는 코드(앞 단계 결과를 못 받는 첫 줄)에는 [고치기] — 입력을 폴더 전체로 저장하고 결과를 비운다", async () => {
    checkResp = { ok: false, issues: [{ step_id: "s1", code: "prev_on_first_step", params: {} }], warnings: [], passed_at: null };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    await userEvent.click(await screen.findByTestId("detail-fix"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.stepSave).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", group_id: "g1", input_source: "folder", grade_overrides: { move_source_to_role: "approve" } }));
    expect(screen.queryByTestId("detail-lint")).toBeNull();
  });

  it("통과하면 '통과' 한 줄", async () => {
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check")); // 알약 = 검사 단추
    expect(await screen.findByTestId("detail-lint-ok")).toBeTruthy();
  });
});

describe("ActionDetailModal — 에이전트 규칙", () => {
  it("원본 불변은 잠긴 줄 · 잠긴 노트 건너뛰기 칸은 없다 · 바꿔 저장하면 groupSave(rules) 와 onChanged", async () => {
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-tab-run"));
    const sec = await screen.findByTestId("detail-sec-rules");
    expect(within(sec).getByTestId("rule-original").textContent).toContain("Always");
    expect(sec.textContent).not.toMatch(/locked note/i); // 화면 ≠ 실행 — 계약 밖 칸 없음
    expect((within(sec).getByTestId("rules-save") as HTMLButtonElement).disabled).toBe(true);
    // 기본값: 최근 7일 · 최대 50 · 3번 연속 실패
    expect((within(sec).getByTestId("rule-recent-n") as HTMLInputElement).value).toBe("7");
    expect((within(sec).getByTestId("rule-max-n") as HTMLInputElement).value).toBe("50");
    expect((within(sec).getByTestId("rule-fail-n") as HTMLInputElement).value).toBe("3");
    fireEvent.change(within(sec).getByTestId("rule-max-n"), { target: { value: "999" } }); // 상한 500
    expect((within(sec).getByTestId("rule-max-n") as HTMLInputElement).value).toBe("500");
    fireEvent.click(within(sec).getByTestId("rule-recent-on")); // 끄기 → 0
    expect(within(sec).getByTestId("rule-reprocess-on").getAttribute("aria-checked")).toBe("false"); // 기본 끔
    fireEvent.click(within(sec).getByTestId("rule-reprocess-on"));
    fireEvent.change(within(sec).getByTestId("rule-note"), { target: { value: "keep names as written" } });
    await userEvent.click(within(sec).getByTestId("rules-save"));
    await waitFor(() => expect(api.groupSave).toHaveBeenCalledTimes(1));
    expect(api.groupSave).toHaveBeenCalledWith(group, { rules: { skip_recent_human_days: 0, max_per_run: 500, skip_after_failures: 3, agent_note: "keep names as written", reprocess_on_change: true } });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("저장된 rules 를 읽어 보인다", async () => {
    group = mkGroup([step("s1")], { rules: { skip_recent_human_days: 14, max_per_run: 20, skip_after_failures: 0, agent_note: "n" } });
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-tab-run"));
    const sec = await screen.findByTestId("detail-sec-rules");
    expect((within(sec).getByTestId("rule-recent-n") as HTMLInputElement).value).toBe("14");
    expect((within(sec).getByTestId("rule-max-n") as HTMLInputElement).value).toBe("20");
    expect(within(sec).queryByTestId("rule-fail-n")).toBeNull(); // 0 = 끔
    expect((within(sec).getByTestId("rule-note") as HTMLTextAreaElement).value).toBe("n");
  });
});

describe("ActionDetailModal — 양식 탭(가져오기·내보내기·프리셋)", () => {
  const FORM = JSON.stringify({ v: 2, name: "Weekly", steps: [{ scope: { folder_names: ["Inbox", "Meetings"] }, result: {} }] });
  beforeEach(() => {
    importResp = { group: { ...group, id: "g2", name: "Imported" }, unmatched_folders: [] };
  });
  const withForm = () => {
    const base = callMock.getMockImplementation()!;
    callMock.mockImplementation(async (cmd, args) => (cmd === "automation_group_export" ? { json: FORM } : cmd === "settings_get_all" ? { settings: {} } : base(cmd, args)));
  };
  const rawBox = () => screen.getByTestId("frm-raw") as HTMLTextAreaElement;

  it("지금 값 글을 보이고, 내보내기는 그 글을 파일로 내려받는다", async () => {
    withForm();
    const create = vi.fn(() => "blob:x");
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    renderModal();
    await waitFor(() => expect(rawBox().value).toBe(FORM));
    expect(calls("automation_group_export")).toEqual([{ group_id: "g1" }]);
    await userEvent.click(screen.getByTestId("frm-export"));
    expect(create).toHaveBeenCalled();
    expect(screen.queryByTestId("frm-apply")).toBeNull(); // 고치기 전엔 적용 없음
  });

  it("글을 고치면 상태줄이 바뀐다 — 깨진 글은 오류, 없는 폴더는 이을 곳을 고르고 가져오면 이름이 바뀌어 automation_group_import 로", async () => {
    withForm();
    renderModal();
    await waitFor(() => expect(rawBox().value).toBe(FORM));
    fireEvent.change(rawBox(), { target: { value: "{" } });
    expect(screen.getByTestId("frm-err")).toBeTruthy();
    fireEvent.change(rawBox(), { target: { value: FORM } }); // 지금 값과 같으면 다시 조용
    expect(screen.queryByTestId("frm-apply")).toBeNull();
    fireEvent.change(rawBox(), { target: { value: FORM + " " } });
    fireEvent.change(screen.getByTestId("frm-map-Meetings"), { target: { value: "Record" } });
    expect(screen.queryByTestId("frm-map-Inbox")).toBeNull(); // 있는 폴더는 묻지 않는다
    await userEvent.click(screen.getByTestId("frm-apply"));
    await waitFor(() => expect(calls("automation_group_import")).toHaveLength(1));
    const sent = JSON.parse(calls("automation_group_import")[0].json);
    expect(sent.steps[0].scope.folder_names).toEqual(["Inbox", "Record"]);
    expect(calls("automation_group_import")[0].workspace_id).toBe("ws");
    expect(calls("automation_group_import")[0].replace_group_id).toBe(group.id); // 새 액션이 아니라 이 카드를 덮어쓴다
    await waitFor(() => expect(api.reload).toHaveBeenCalled());
    expect(notice).toHaveBeenCalledWith(expect.stringContaining("Replaced"));
  });

  it("파일 가져오기는 글 칸으로 읽어 온다(바로 만들지 않는다)", async () => {
    withForm();
    renderModal();
    await waitFor(() => expect(rawBox().value).toBe(FORM));
    await userEvent.upload(screen.getByTestId("frm-file"), new File(['{"v":1,"name":"x"}'], "a.json", { type: "application/json" }));
    await waitFor(() => expect(rawBox().value).toBe('{"v":1,"name":"x"}'));
    expect(calls("automation_group_import")).toHaveLength(0);
    expect(screen.getByTestId("frm-apply")).toBeTruthy();
  });

  it("프리셋 ▾ 는 기본 제공을 보이고 고르면 글 칸에 불러온다 · ＋ 는 지금 값을 내 프리셋(settings_set)으로 추가, 거절되면 목록을 되돌린다", async () => {
    withForm();
    renderModal();
    await waitFor(() => expect(rawBox().value).toBe(FORM));
    await userEvent.click(screen.getByTestId("frm-add-preset"));
    await waitFor(() => expect(calls("settings_set")).toHaveLength(1));
    expect(calls("settings_set")[0].entries.brain_form_presets).toEqual([expect.objectContaining({ name: "Weekly", json: FORM })]);
    await userEvent.click(screen.getByTestId("frm-preset"));
    expect(within(screen.getByTestId("frm-preset-list")).getAllByRole("menuitem")).toHaveLength(2); // 내 것 1 + 기본 제공 1
    await userEvent.click(screen.getByTestId("frm-pick-builtin:llm-wiki"));
    expect(rawBox().value).toContain("LLM");
    expect(screen.getByTestId("frm-apply")).toBeTruthy();
    // 거절 — 추가했던 목록이 되돌아간다(2 → 그대로 2: 새 항목이 붙지 않는다)
    const base = callMock.getMockImplementation()!;
    callMock.mockImplementation(async (cmd, args) => {
      if (cmd === "settings_set") throw new Error("nope");
      return base(cmd, args);
    });
    await userEvent.click(screen.getByTestId("frm-reset"));
    await userEvent.click(screen.getByTestId("frm-add-preset"));
    await userEvent.click(screen.getByTestId("frm-preset"));
    await waitFor(() => expect(within(screen.getByTestId("frm-preset-list")).getAllByRole("menuitem")).toHaveLength(2));
  });
});

describe("ActionDetailModal — W6 usability · brain_card_refine · 질문 단계", () => {
  it("specs/brain/usability.yaml 정책 값이 §9 대로 읽힌다", () => {
    expect(USABILITY).toMatchObject({
      undo_toast_ms: 8000,
      skip_ai_on_matching_signature: true,
      assumed_time_step_min: 30,
      max_questions_per_check: 3,
      side_hint_single_mistake_only: true,
      enter_once: "reparse",
      enter_twice: "new_line",
    });
  });

  it("서명 일치 + 시스템 검사 통과(skipped_ai=true) 시 AI 생략 배지를 보인다", async () => {
    group = mkGroup([
      step("s1", { config: { line: "받은편지함 노트를 기록으로 옮기기" } }),
    ], { trigger: { trigger_text: "매일 아침 9시에" } });
    refineResp = {
      skipped_ai: true,
      when: "매일 아침 9시에",
      steps: ["받은편지함 노트를 기록으로 옮기기"],
      notify: "",
      changes: [],
      questions: [],
      system_problems: [],
      complete: true,
    };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    expect(await screen.findByTestId("refine-skipped-ai")).toBeTruthy();
    expect(undoToast).not.toHaveBeenCalled();
  });

  it("AI 제안이 보존 검사에 걸리면(ai_rejected) 원문을 두고 이유 한 줄을 보인다 — 적용·되돌리기 토스트 없음", async () => {
    group = mkGroup([
      step("s1", { config: { line: "받은편지함 노트를 기록으로 옮기기" } }),
    ], { trigger: { trigger_text: "매일 아침 9시에" } });
    refineResp = {
      skipped_ai: false,
      ai_rejected: true,
      when: "매일 아침 9시에",
      steps: ["받은편지함 노트를 기록으로 옮기기"],
      notify: "",
      changes: [],
      questions: [],
      system_problems: [],
      complete: true,
    };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    expect(await screen.findByTestId("refine-ai-rejected")).toBeTruthy();
    expect(screen.queryByTestId("refine-skipped-ai")).toBeNull();
    expect(undoToast).not.toHaveBeenCalled();
  });

  it("AI 고침(changes)이 오면 즉시 적용하고 8초 되돌리기 토스트를 띄우며, 되돌리기 시 원래 줄로 복원한다", async () => {
    group = mkGroup([
      step("s1", { config: { line: "받은편지함 정리해줘" }, result: { where: "note_itself", move_to: { folders: ["rec"] }, notify: "report", notify_text: "보고" } }),
    ], { trigger: { trigger_text: "매일 아침" } });
    refineResp = {
      skipped_ai: false,
      when: "매일 09:00에",
      steps: ["받은편지함 노트를 기록으로 옮기기"],
      notify: "실패할 때만 알림",
      changes: [{ line: "받은편지함 정리해줘", reason: "명확화" }],
      questions: [],
      system_problems: [],
      complete: true,
    };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1));
    const [, onUndo, opts] = undoToast.mock.calls[0];
    expect(opts).toEqual({ delayMs: 8000 });
    // 줄 → 칸 변환은 서버 한 곳 — 프런트는 줄 글만 보낸다(PLAN-2026-11-17 W2).
    expect(calls("automation_card_save_lines").slice(-1)[0]).toMatchObject({ group_id: "g1", when: "매일 09:00에", steps: [{ id: "s1", line: "받은편지함 노트를 기록으로 옮기기" }], notify: "실패할 때만 알림" });
    expect(onChanged).toHaveBeenCalled();

    // 8초 토스트의 되돌리기 실행 → 이전 글을 같은 길로 다시 보낸다(서버가 지금 DB 와 비교해 쓴다)
    callMock.mockClear();
    onUndo();
    await waitFor(() => expect(calls("automation_card_save_lines")).toHaveLength(1));
    expect(calls("automation_card_save_lines")[0]).toMatchObject({ group_id: "g1", when: "매일 아침", steps: [{ id: "s1", line: "받은편지함 정리해줘" }], notify: "보고" });
  });

  it("W4 R2 — 저장을 막는 문제(●)에서 나온 질문이 남아 있으면 검사는 미리 보기(dry)로만 — 통과 버전을 만들지 않는다 · ○ 질문만이면 평소대로", async () => {
    group = mkGroup([step("s1", { config: { line: "받은편지함 노트를 옮기기" } })], { trigger: { trigger_text: "매일 아침 9시에" } });
    const q = (blocking: boolean) => ({ kind: "Q-dest", line: "0", ask: "어디로?", blocking, options: [{ label: "기록", text: "받은편지함 노트를 기록 폴더로 옮긴다", line: "받은편지함 노트를 옮기기", loop_warning: false }], default: 0 });
    refineResp = { skipped_ai: false, when: null, steps: ["받은편지함 노트를 옮기기"], notify: null, changes: [], questions: [q(true)], system_problems: [], complete: false };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    await waitFor(() => expect(calls("automation_group_check")).toHaveLength(1));
    expect(calls("automation_group_check")[0]).toEqual({ group_id: "g1", dry: true });
    cleanup();
    callMock.mockClear();
    refineResp = { skipped_ai: false, when: null, steps: ["받은편지함 노트를 옮기기"], notify: null, changes: [], questions: [q(false)], system_problems: [], complete: false };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    await waitFor(() => expect(calls("automation_group_check")).toHaveLength(1));
    expect(calls("automation_group_check")[0]).toEqual({ group_id: "g1" });
  });

  it("W4 R1 — AI 를 못 불렀다(ai_unavailable)면 검사 칸에 ○ 한 줄, 코드 질문은 그대로 보인다", async () => {
    group = mkGroup([step("s1", { config: { line: "받은편지함 노트를 옮기기" } })], { trigger: { trigger_text: "매일 아침 9시에" } });
    refineResp = { skipped_ai: false, when: null, steps: ["받은편지함 노트를 옮기기"], notify: null, changes: [], ai_unavailable: "AI_DISABLED", questions: [{ kind: "Q-dest", line: "0", ask: "어디로?", blocking: false, options: [{ label: "기록", text: "받은편지함 노트를 기록 폴더로 옮긴다", line: "받은편지함 노트를 옮기기", loop_warning: false }], default: 0 }], system_problems: [], complete: false };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    expect(await screen.findByTestId("refine-ai-unavailable")).toBeTruthy();
    expect(await screen.findByTestId("refine-questions")).toBeTruthy();
  });

  it("질문 단계는 한 번에 최대 3개까지 순서대로 보이고, loop_warning 은 ⚠ 표식 · 보기 선택 후 재검사한다", async () => {
    group = mkGroup([
      step("s1", { config: { line: "받은편지함 노트를 옮기기" } }),
    ], { trigger: { trigger_text: "매일 아침 9시에" } });
    refineResp = {
      skipped_ai: false,
      when: "매일 아침 9시에",
      steps: ["받은편지함 노트를 옮기기"],
      notify: "",
      changes: [],
      questions: [
        {
          kind: "Q-DEST",
          line: "받은편지함 노트를 옮기기",
          ask: "어느 폴더로 옮길까요?",
          options: [
            { label: "기록 폴더", text: "받은편지함 노트를 기록으로 옮기기", line: "받은편지함 노트를 옮기기", loop_warning: false },
            { label: "다시 받은편지함으로", text: "받은편지함 노트를 받은편지함으로 옮기기", line: "받은편지함 노트를 옮기기", loop_warning: true },
            { label: "그대로 두기", text: null, line: "받은편지함 노트를 옮기기", loop_warning: false },
          ],
          default: 0,
        },
        {
          kind: "Q-COND",
          line: "받은편지함 노트를 기록으로 옮기기",
          ask: "모든 노트를 옮길까요?",
          options: [
            { label: "모두", text: "받은편지함 노트를 모두 기록으로 옮기기", line: "받은편지함 노트를 기록으로 옮기기", loop_warning: false },
            { label: "건너뛰기", text: null, line: "받은편지함 노트를 기록으로 옮기기", loop_warning: false },
          ],
          default: 0,
        },
        {
          kind: "Q-NOTIFY",
          line: "",
          ask: "알림을 보낼까요?",
          options: [{ label: "건너뛰기", text: null, line: "", loop_warning: false }],
          default: 0,
        },
        {
          kind: "Q-EXTRA-4TH",
          line: "",
          ask: "네 번째 질문은 3개 제한으로 잘려야 한다",
          options: [{ label: "건너뛰기", text: null, line: "", loop_warning: false }],
          default: 0,
        },
      ],
      system_problems: [],
      complete: false,
    };
    renderModal();
    await userEvent.click(await screen.findByTestId("detail-check"));
    const qBox = await screen.findByTestId("refine-questions");
    // 최대 3개로 잘림 (4번째는 표시 안 됨)
    expect(within(qBox).getByTestId("refine-question-progress").textContent).toContain("1 / 3");
    expect(within(qBox).getByTestId("question-loop-warning")).toBeTruthy();
    expect(within(qBox).getAllByTestId("refine-question-option")).toHaveLength(3);

    // 1번 질문 보기 선택 → 줄 저장 후 2번 질문으로 이동
    await userEvent.click(within(qBox).getAllByTestId("refine-question-option")[0]);
    await waitFor(() => expect(calls("automation_card_save_lines").some((a) => a.steps?.[0]?.line === "받은편지함 노트를 기록으로 옮기기")).toBe(true));
    expect(within(qBox).getByTestId("refine-question-progress").textContent).toContain("2 / 3");

    // 2번 질문 빠져나갈 보기(text=null) → 3번 질문으로 이동
    await userEvent.click(within(qBox).getAllByTestId("refine-question-option")[1]);
    expect(within(qBox).getByTestId("refine-question-progress").textContent).toContain("3 / 3");

    // 3번 질문 완료 → 질문 패널 닫히고 automation_group_check 재호출
    const beforeChecks = calls("automation_group_check").length;
    await userEvent.click(within(qBox).getAllByTestId("refine-question-option")[0]);
    await waitFor(() => expect(screen.queryByTestId("refine-questions")).toBeNull());
    expect(calls("automation_group_check").length).toBeGreaterThan(beforeChecks);
  });
});
