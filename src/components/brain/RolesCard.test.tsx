import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RolesCard } from "./RolesCard";
import { useAiPresetsStore } from "../../stores/aiPresets";

let roles: Array<Record<string, unknown>> = [];
let fail = new Set<string>();
let paused = false;
const callMock = vi.fn(async (cmd: string, args?: Record<string, any>) => {
  if (fail.has(cmd)) throw new Error(`${cmd} failed`);
  switch (cmd) {
    case "automation_list":
      return { roles, paused };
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

const calls = (cmd: string) => callMock.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, any>);

describe("RolesCard", () => {
  beforeEach(() => {
    roles = [];
    paused = false;
    fail = new Set();
    callMock.mockClear();
  });

  it("new move role on the inbox: rides tidy, shows the existing-notes estimate, saves the registry shape and turns it on", async () => {
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    await userEvent.click(await screen.findByTestId("role-add"));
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
    expect(calls("brain_run_now")).toHaveLength(0); // 기본 = 새로 들어오는 노트만
  });

  it("'run once now' after save processes existing notes", async () => {
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    await userEvent.click(await screen.findByTestId("role-add"));
    await userEvent.click(screen.getByTestId("role-dest"));
    await userEvent.click(await screen.findByRole("option", { name: /^기록/ }));
    await userEvent.click(screen.getByText("Run once now"));
    await userEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(calls("brain_run_now")).toHaveLength(1));
    expect(calls("brain_run_now")[0]).toEqual({ workspace_id: "ws", automation_id: "new-role", include_existing: true });
  });

  it("toggle rolls back when the backend refuses, drag-drop reorders by rank", async () => {
    roles = [row("a", "첫째"), row("b", "둘째")];
    fail.add("automation_set_enabled");
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    const rows = await screen.findAllByTestId("role-row");
    expect(rows).toHaveLength(2);
    const toggle = screen.getAllByTestId("role-enabled")[0];
    await userEvent.click(toggle);
    await waitFor(() => expect(calls("automation_set_enabled")).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByTestId("role-enabled")[0].getAttribute("aria-checked")).toBe("true"));
    // 둘째를 첫째 위로 끌어 놓기.
    fireEvent.dragStart(rows[1]);
    fireEvent.dragOver(rows[0]);
    fireEvent.drop(rows[0]);
    await waitFor(() => expect(calls("automation_reorder")[0]).toEqual({ workspace_id: "ws", ids: ["b", "a"] }));
    expect(screen.getAllByTestId("role-row")[0].getAttribute("data-role-id")).toBe("b");
  });

  it("tidy off: shows the paused hint and disables run-now", async () => {
    roles = [row("a", "첫째")];
    paused = true;
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    expect((await screen.findByTestId("roles-paused")).textContent).toContain("paused");
    expect((screen.getByTestId("role-run-now") as HTMLButtonElement).disabled).toBe(true);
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
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    await userEvent.click(await screen.findByTestId("role-add"));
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
    expect(calls("brain_run_now")).toHaveLength(0);
  });

  it("answer role row: shows the referenced preset's name and its run-now ignores the tidy pause", async () => {
    useAiPresetsStore.setState({ list: [{ id: "p1", name: "아침 정리", prompt: "x", kind: "text", isBuiltin: false, hidden: false }], loaded: true, loadFailed: false } as never);
    roles = [row("a", "아침 답변", { kind: "answer", trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "08:00", start: "2026-11-10" }, scope: {}, result: { where: "new_note", notify: "chat" }, config: { preset_id: "p1" }, trial_left: 0, rides_tidy: false })];
    paused = true;
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    const rowEl = await screen.findByTestId("role-row");
    expect(rowEl.textContent).toContain("아침 정리");
    expect((screen.getByTestId("role-run-now") as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(screen.getByTestId("role-run-now"));
    await waitFor(() => expect(calls("brain_run_now")[0]).toEqual({ workspace_id: "ws", automation_id: "a" }));
  });

  it("a retry after save succeeded but turning on failed updates the same role (no duplicate)", async () => {
    fail.add("automation_set_enabled");
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    await userEvent.click(await screen.findByTestId("role-add"));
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

  it("editing a role locks its kind; the paused hint offers the default set (brain_enable)", async () => {
    roles = [row("a", "첫째")];
    paused = true;
    render(<RolesCard workspaceId="ws" folders={folders} reloadFolders={async () => {}} aiEnabled />);
    await userEvent.click(await screen.findByTestId("roles-add-default-set"));
    await waitFor(() => expect(calls("brain_enable")[0]).toEqual({ workspace_id: "ws" }));
    await userEvent.click(screen.getByTestId("role-edit"));
    const kind = screen.getByTestId("role-kind");
    const meta = Array.from(kind.querySelectorAll("button")).find((b) => b.textContent === "Fill details") as HTMLButtonElement;
    expect(meta.getAttribute("aria-disabled")).toBe("true");
  });

  it("no source folder yet: offers the inbox as source through brain_ensure_source", async () => {
    const noSource = [{ id: "rec", name: "기록", auto_role: "record", rules: null }] as never[];
    render(<RolesCard workspaceId="ws" folders={noSource} reloadFolders={async () => {}} aiEnabled />);
    await userEvent.click(await screen.findByTestId("role-add"));
    await userEvent.click(screen.getByTestId("role-source-use-inbox"));
    await waitFor(() => expect(calls("brain_ensure_source")[0]).toEqual({ workspace_id: "ws" }));
  });
});
