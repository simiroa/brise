import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RoleForm } from "./RoleForm";
import { useAiPresetsStore } from "../../stores/aiPresets";

let roles: Array<Record<string, unknown>> = [];
let fail = new Set<string>();
let paused = false;
let builtins: Array<Record<string, unknown>> = [];
let tidyProfileId = "";
let settingsDb: Record<string, unknown> = {};
let runAllResult: Record<string, number> = { queued: 1, skipped_answer: 0 };
const callMock = vi.fn(async (cmd: string, args?: Record<string, any>) => {
  if (fail.has(cmd)) throw new Error(`${cmd} failed`);
  switch (cmd) {
    case "automation_list":
      return { roles, paused, builtins, tidy_profile_id: tidyProfileId };
    case "brain_run_all":
      return runAllResult;
    case "settings_get_all":
      return { settings: settingsDb };
    case "automation_scope_preview":
      return { notes: 7, calls: 0, rides_tidy: true };
    case "automation_save":
      return { id: args?.id ?? "new-role" };
    case "folder_create":
      return { id: "f-new", name: args!.name };
    default:
      return { ok: true };
  }
});
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string, Record<string, any>])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string, Record<string, any>])),
  emitNotice: vi.fn(),
}));
vi.mock("../../lib/tauriListen", () => ({ listenMany: () => () => {} }));

const folders = [
  { id: "inbox", name: "받은편지함", auto_role: "source", rules: null },
  { id: "rec", name: "기록", auto_role: "record", rules: null },
  { id: "mat", name: "자료", auto_role: "material", rules: null },
] as never[];

const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "move",
  name,
  instruction: "",
  condition: "",
  trigger_kind: "arrive",
  trigger: {},
  scope: { folders: ["inbox"] },
  result: { where: "note_itself", move_to: { folders: ["rec"] } },
  config: {},
  grade_overrides: {},
  trial_left: 3,
  rank: 0,
  enabled: true,
  rides_tidy: true,
  ...extra,
});

// 새 역할 폼(RoleForm 새로 모드) — [추가]는 제안 모달을 연다(Q4), 폼 자체의 흐름은 여기서 직접 띄워 본다.
const renderNewForm = (f: never[]) => render(<RoleForm workspaceId="ws" folders={f} roles={[]} onSaved={() => {}} onCancel={() => {}} reloadFolders={async () => {}} />);

const renderEdit = (initial: Record<string, unknown>) => render(<RoleForm workspaceId="ws" folders={folders} roles={[initial as never]} initial={initial as never} onSaved={() => {}} onCancel={() => {}} onDelete={() => {}} reloadFolders={async () => {}} />);

const calls = (cmd: string) => callMock.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, any>);

describe("RoleForm (⚙ 로 여는 사용자 역할 폼)", () => {
  beforeEach(() => {
    roles = [];
    paused = false;
    builtins = [];
    tidyProfileId = "";
    settingsDb = {};
    fail = new Set();
    runAllResult = { queued: 1, skipped_answer: 0 };
    callMock.mockClear();
  });

  it("따로 도는 메타 역할 폼에 '사용할 AI' 가 있고 config.profile_id 로 저장된다 · 정돈에 실린 역할엔 없다", async () => {
    settingsDb = { ai_profiles: [{ id: "loc", name: "로컬 큰 모델", provider: "ollama", endpoint: "", api_key: "", model: "q" }] };
    roles = [row("m1", "태그 붙이기", { kind: "meta", scope: { folders: ["rec"] }, config: { fields: ["tags"] }, trigger_kind: "manual", rides_tidy: false })];
    renderEdit(roles[0]);
    await userEvent.click(await screen.findByTestId("role-profile"));
    await userEvent.click(await screen.findByRole("option", { name: "로컬 큰 모델" }));
    await userEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(calls("automation_save")).toHaveLength(1));
    expect(calls("automation_save")[0].config).toEqual({ fields: ["tags"], profile_id: "loc" });
  });

  it("정돈에 실리는 옮기기 역할 폼엔 '사용할 AI' 칸이 없다(정돈의 AI 를 쓴다)", async () => {
    roles = [row("a", "회의록")];
    renderEdit(roles[0]);
    await screen.findByTestId("role-form");
    expect(screen.queryByTestId("role-profile")).toBeNull();
  });

  it("new move role on the inbox: rides tidy, shows the existing-notes estimate, saves the registry shape and turns it on", async () => {
    renderNewForm(folders);
    expect(screen.getByTestId("role-when-tidy")).toBeTruthy();
    expect((await screen.findByTestId("role-preview")).textContent).toContain("7");
    await userEvent.type(screen.getByTestId("role-name"), "회의록은 기록으로");
    await userEvent.type(screen.getByTestId("role-condition"), "회의록이면");
    // 옮길 곳 없이 저장 → 막힌다.
    await userEvent.click(screen.getByTestId("role-save"));
    expect(screen.getByTestId("role-error")).toBeTruthy();
    expect(calls("automation_save")).toHaveLength(0);
    // 새 폴더 만들기 → 역할(기록)을 주고 그 폴더를 목적지로.
    await userEvent.click(screen.getByTestId("role-dest"));
    await userEvent.click(await screen.findByRole("option", { name: /New folder/ }));
    await userEvent.type(screen.getByTestId("role-dest-new-name"), "회의록");
    await userEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(calls("automation_set_enabled")).toHaveLength(1));
    expect(calls("folder_set_auto_role")[0]).toEqual({ folder_id: "f-new", role: "record" });
    const saved = calls("automation_save")[0];
    expect(saved).toMatchObject({
      kind: "move",
      name: "회의록은 기록으로",
      condition: "회의록이면",
      trigger_kind: "arrive",
      scope: { folders: ["inbox"] },
      result: { where: "note_itself", move_to: { folders: ["f-new"] } },
    });
  });

  it("answer role: picks an AI preset by id (no text copied), a repeat time, saves the answer shape with no scope/instruction, and keeps run-now when tidy is paused", async () => {
    useAiPresetsStore.setState({
      list: [
        { id: "p1", name: "아침 정리", prompt: "어제 노트 정리해줘", kind: "text", isBuiltin: false, hidden: false },
        { id: "b1", name: "내장", prompt: "내장 지침", kind: "text", isBuiltin: true, hidden: false },
      ],
      loaded: true,
      loadFailed: false,
    } as never);
    paused = true;
    renderNewForm(folders);
    await userEvent.click(screen.getByText("Answer a question"));
    expect(screen.queryByTestId("role-scope-folder")).toBeNull();
    expect(screen.queryByTestId("role-instruction")).toBeNull();
    expect(screen.queryByTestId("role-existing")).toBeNull();
    await userEvent.click(screen.getByTestId("role-save"));
    expect(screen.getByTestId("role-error")).toBeTruthy(); // 프리셋 없이는 저장 안 됨
    expect(calls("automation_save")).toHaveLength(0);
    await userEvent.click(screen.getByTestId("role-preset"));
    expect(screen.queryByRole("option", { name: "내장" })).toBeNull(); // 내장 프리셋은 고르지 않는다
    await userEvent.click(await screen.findByRole("option", { name: "아침 정리" }));
    await userEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(calls("automation_save")).toHaveLength(1));
    const saved = calls("automation_save")[0];
    expect(saved).toMatchObject({
      workspace_id: "ws",
      kind: "answer",
      name: "아침 정리",
      instruction: "",
      condition: "",
      trigger_kind: "repeat",
      scope: {},
      result: { where: "new_note", notify: "chat" },
      config: { preset_id: "p1", allow_web: false },
    });
    expect(saved.trigger).toMatchObject({ rrule: "FREQ=DAILY" });
    expect(calls("automation_set_enabled")[0]).toEqual({ id: "new-role", enabled: true });
  });

  it("a retry after save succeeded but turning on failed updates the same role (no duplicate)", async () => {
    fail.add("automation_set_enabled");
    renderNewForm(folders);
    await userEvent.click(screen.getByTestId("role-dest"));
    await userEvent.click(await screen.findByRole("option", { name: /^기록/ }));
    await userEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(calls("automation_set_enabled")).toHaveLength(1));
    fail.delete("automation_set_enabled");
    await userEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(calls("automation_set_enabled")).toHaveLength(2));
    const saves = calls("automation_save");
    expect(saves[0].id).toBeUndefined();
    expect(saves[1].id).toBe("new-role");
  });

  it("editing a role locks its kind", async () => {
    roles = [row("a", "첫째")];
    renderEdit(roles[0]);
    const kind = await screen.findByTestId("role-kind");
    const meta = Array.from(kind.querySelectorAll("button")).find((b) => b.textContent === "Fill details") as HTMLButtonElement;
    expect(meta.getAttribute("aria-disabled")).toBe("true");
  });

  it("no source folder yet: offers the inbox as source through brain_ensure_source", async () => {
    const noSource = [{ id: "rec", name: "기록", auto_role: "record", rules: null }] as never[];
    renderNewForm(noSource);
    await userEvent.click(screen.getByTestId("role-source-use-inbox"));
    await waitFor(() => expect(calls("brain_ensure_source")[0]).toEqual({ workspace_id: "ws" }));
  });

});
