import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import type { Folder } from "../../lib/commands.gen";

// PLAN-2026-11-18-brain-methods M1 — 폴더 카드(들어오는 것 = folders.rules) · 사용법 카드.
const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
}));

const dialogSave = vi.fn(async () => "C:/x/내 PARA.json" as string | null);
const dialogOpen = vi.fn(async () => "C:/x/in.json" as string | null);
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: () => dialogSave(), open: () => dialogOpen() }));

import { BrainFoldersCard, BrainUsageCard } from "./BrainPageCards";
import { BRAIN_DEFAULTS } from "./useBrain";
import { useSettingsStore } from "../../stores/settings";

const folders = [
  { id: "in", name: "받은편지함", auto_role: "source", rules: null, ai_excluded: false },
  { id: "b", name: "세컨드 브레인", auto_role: null, brain_bundle: true, rules: null, ai_excluded: false },
  { id: "mat", name: "자료", auto_role: "material", parent_id: "b", rules: "자료 폴더 — 원본이 쌓이는 곳\n\n- 고치지 않는다", ai_excluded: false },
  { id: "wk", name: "위키", auto_role: "wiki", parent_id: "b", rules: "주제 노트", ai_excluded: false },
  { id: "mine", name: "회의", auto_role: null, rules: "회의록", ai_excluded: false },
  { id: "plain", name: "일기", auto_role: null, rules: null, ai_excluded: false },
  { id: "hid", name: "비밀", auto_role: null, rules: "x", ai_excluded: true },
] as unknown as Folder[];

beforeEach(() => {
  callMock.mockReset();
  callMock.mockResolvedValue({});
  useSettingsStore.setState({ uiLang: "ko" } as never);
});

describe("BrainFoldersCard", () => {
  it("칩 묶음 — 입구 · 묶음 골격 · 지침 있는 내 폴더만(AI 제외·설명 없는 폴더는 빠짐), 칩에 올리면 설명 첫 줄", () => {
    render(<BrainFoldersCard folders={folders} reloadFolders={async () => {}} workspaceId="ws" />);
    const chips = screen.getAllByTestId("brain-folder-row");
    expect(chips.map((r) => r.dataset.folder)).toEqual(["in", "mat", "wk", "mine"]);
    expect(chips[0].title).toContain("어디에도 안 맞는 것");
    expect(chips[1].title).toBe("자료 폴더 — 원본이 쌓이는 곳");
  });

  it("칩을 누르면 아래 패널에서 지침 전문을 고친다 — 저장 = folder_set_rules, 거절되면 앞 글로 되돌린다", async () => {
    const reload = vi.fn(async () => {});
    render(<BrainFoldersCard folders={folders} reloadFolders={reload} workspaceId="ws" />);
    const chip = () => screen.getAllByTestId("brain-folder-row").find((r) => r.dataset.folder === "mat")!;
    fireEvent.click(chip());
    const ta = screen.getByTestId("brain-folder-rules") as HTMLTextAreaElement;
    expect(ta.value).toContain("- 고치지 않는다"); // 첫 줄만이 아니라 전문
    fireEvent.change(ta, { target: { value: "논문·아티클" } });
    fireEvent.click(screen.getByTestId("brain-folder-save"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("folder_set_rules", { id: "mat", rules: "논문·아티클" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());

    callMock.mockRejectedValueOnce(new Error("nope"));
    fireEvent.click(chip());
    fireEvent.change(screen.getByTestId("brain-folder-rules"), { target: { value: "다른 글" } });
    fireEvent.click(screen.getByTestId("brain-folder-save"));
    await waitFor(() => expect(chip().title).toBe("자료 폴더 — 원본이 쌓이는 곳"));
  });
});

describe("BrainFoldersCard — 방식 (M3, 한 카드)", () => {
  it("고르면 폴더 줄마다 갈 자리가 붙고(새로 생길 폴더도),  [바꾸기] = brain_method_apply(고친 짝 포함), 되돌릴 것이 있으면 [되돌리기]", async () => {
    let method = "basic";
    let undo: string | null = null;
    callMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "brain_method_info") return { method, undo, presets: [] };
      if (cmd === "brain_method_preview")
        return {
          rows: [
            { folder_id: "mat", name: "자료", key: "m", suggested: "p3", fixed: false },
            { folder_id: "wk", name: "위키", key: "w", suggested: "w", fixed: true },
          ],
          cards_new: ["받은편지함 정리", "주간 리뷰"],
          cards_stop: ["분류"],
          cards_keep: ["내 카드"],
        };
      if (cmd === "brain_method_apply") {
        method = args.method as string;
        undo = "basic";
        return { ok: true };
      }
      return {};
    });
    const reload = vi.fn(async () => {});
    const onMethod = vi.fn();
    render(<BrainFoldersCard folders={folders} workspaceId="ws" reloadFolders={reload} onMethod={onMethod} />);
    const group = await screen.findByTestId("brain-method");
    const para = within(group).getByRole("radio", { name: /PARA/ }) as HTMLButtonElement;
    await waitFor(() => expect(para.disabled).toBe(false));
    fireEvent.click(para);
    const rows = await screen.findAllByTestId("brain-method-map-row");
    expect(rows).toHaveLength(2);
    expect(screen.getAllByTestId("brain-method-new-row").length).toBeGreaterThan(0); // 짝이 없는 새 골격 폴더
    expect(onMethod).toHaveBeenLastCalledWith({ id: "para", preview: true, use: expect.stringContaining("4 보관") }); // 사용법 「하기」 줄도 미리 보기(P8)
    fireEvent.change(within(rows[0]).getByRole("combobox"), { target: { value: "p1" } });
    // [바꾸기]는 곧장 적용하지 않고 확인 창(P5) — 바뀌는 것 · 그대로 · 주의.
    fireEvent.click(screen.getByTestId("brain-method-apply"));
    expect(callMock).not.toHaveBeenCalledWith("brain_method_apply", expect.anything());
    expect(screen.getByTestId("brain-method-confirm-cards").textContent).toContain("주간 리뷰");
    expect(screen.getByTestId("brain-method-confirm-notes").textContent).toContain("옮기지도");
    expect(screen.getByTestId("brain-method-confirm-warn").textContent).toContain("예상과 다르게");
    // [나중에] = 창만 닫고 미리 보기는 그대로.
    fireEvent.click(screen.getByTestId("brain-method-confirm-later"));
    await waitFor(() => expect(screen.queryByTestId("brain-method-confirm")).toBeNull());
    expect(screen.getAllByTestId("brain-method-map-row")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("brain-method-apply"));
    fireEvent.click(screen.getByTestId("brain-method-confirm-now"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_method_apply", { workspace_id: "ws", method: "para", map: { mat: "p1", wk: "w" }, keep_acts: true }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    fireEvent.click(await screen.findByTestId("brain-method-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_method_undo", { workspace_id: "ws" }));
  });

  it("업데이트 있음(W4) — 새 판이면 [다시 적용] = 같은 방식 미리 보기 → 확인 창 → brain_method_apply", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "brain_method_info") return { method: "para", undo: null, update: 2, presets: [] };
      if (cmd === "brain_method_preview") return { rows: [], cards_new: ["주간 리뷰"], cards_stop: ["주간 리뷰"], cards_keep: [] };
      return {};
    });
    render(<BrainFoldersCard folders={folders} workspaceId="ws" reloadFolders={async () => {}} />);
    expect((await screen.findByTestId("brain-method-update")).textContent).toContain("2판");
    fireEvent.click(screen.getByTestId("brain-method-reapply"));
    expect((await screen.findByTestId("brain-method-switch")).textContent).toContain("다시 적용");
    fireEvent.click(screen.getByTestId("brain-method-apply"));
    expect(screen.getByText(/새 판으로 다시 적용할까요/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("brain-method-confirm-now"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_method_apply", { workspace_id: "ws", method: "para", map: {}, keep_acts: true }));
    expect(callMock).not.toHaveBeenCalledWith("brain_resort_start", expect.anything()); // 다시 나누기는 기본 끔(P10)
  });

  it("다시 나누기(W6) — 확인 창에서 켜면 적용 뒤 brain_resort_start, 도는 동안 진행·[중지], 하루 상한에 남으면 [이어서](resume)", async () => {
    let running = false;
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "brain_method_info") return { method: "para", undo: null, update: 2, presets: [] };
      if (cmd === "brain_method_preview") return { rows: [], cards_new: [], cards_stop: [], cards_keep: [] };
      if (cmd === "brain_resort_start") {
        running = true;
        return { run_id: "r1" };
      }
      if (cmd === "brain_resort_status")
        return running ? { running: { run_id: "r1", done: 3, total: 40 }, last: null } : { running: null, last: { run_id: "r0", status: "ok", moved: 12, left: 28, stopped: false, cap_reached: true } };
      return {};
    });
    render(<BrainFoldersCard folders={folders} workspaceId="ws" reloadFolders={async () => {}} />);
    // 하루 상한에 닿아 남은 작업 — [이어서] = resume.
    expect((await screen.findByTestId("brain-resort-left")).textContent).toContain("28");
    fireEvent.click(screen.getByTestId("brain-resort-resume"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_resort_start", { workspace_id: "ws", resume: true }));
    expect((await screen.findByTestId("brain-resort-running")).textContent).toContain("3/40");
    fireEvent.click(screen.getByTestId("brain-resort-stop"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_resort_stop", { workspace_id: "ws" }));
    // 확인 창의 선택지 — 켜고 바꾸면 적용 다음에 새 작업(resume 아님).
    callMock.mockClear();
    fireEvent.click(await screen.findByTestId("brain-method-reapply"));
    fireEvent.click(await screen.findByTestId("brain-method-apply"));
    fireEvent.click(within(screen.getByTestId("brain-method-confirm-resort")).getByRole("checkbox"));
    expect(screen.getByTestId("brain-method-confirm-notes").textContent).toContain("다시 나누기"); // 「안 옮겨요」와 모순되지 않게
    fireEvent.click(screen.getByTestId("brain-method-confirm-now"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_resort_start", { workspace_id: "ws", resume: false }));
    const order = callMock.mock.calls.map((c) => c[0]);
    expect(order.indexOf("brain_method_apply")).toBeLessThan(order.indexOf("brain_resort_start"));
  });

  it("방식 파일(W5) — 내 방식은 [파일로 내보내기], [방식 파일 가져오기]는 새 방식을 바로 미리 보기로 연다", async () => {
    let presets = [{ id: "user:u1", name: "내 PARA", base: "para", use: "" }];
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "brain_method_info") return { method: "user:u1", undo: null, update: null, presets };
      if (cmd === "brain_preset_import") {
        presets = [...presets, { id: "user:u2", name: "가져온 방식", base: "gtd", use: "" }];
        return { method: "user:u2", name: "가져온 방식", unmatched_folders: ["X"] };
      }
      if (cmd === "brain_method_preview") return { rows: [], cards_new: [], cards_stop: [], cards_keep: [] };
      return {};
    });
    render(<BrainFoldersCard folders={folders} workspaceId="ws" reloadFolders={async () => {}} />);
    fireEvent.click(await screen.findByTestId("brain-preset-export"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_preset_export", { workspace_id: "ws", method: "user:u1", path: "C:/x/내 PARA.json" }));
    fireEvent.click(screen.getByTestId("brain-preset-import"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_preset_import", { workspace_id: "ws", path: "C:/x/in.json" }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_method_preview", { workspace_id: "ws", method: "user:u2" }));
    expect(await screen.findByTestId("brain-preset-export-pick")).toBeTruthy();
    expect(callMock).not.toHaveBeenCalledWith("brain_method_apply", expect.anything());
  });

  it("내 방식(W3) — 세그먼트에 붙고, 내장이면 [복제해서 고치기](하기 줄을 넘김), 내 방식이면 [지금 구성을 방식으로 저장], 미리 보는 내 방식은 [지우기]", async () => {
    let method = "para";
    const presets = [{ id: "user:u1", name: "내 PARA", base: "para", use: "내 하기 줄" }];
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "brain_method_info") return { method, undo: null, presets };
      if (cmd === "brain_preset_save") {
        method = "user:u1";
        return { method };
      }
      if (cmd === "brain_method_preview") return { rows: [], cards_new: [], cards_stop: [], cards_keep: [] };
      return {};
    });
    const onMethod = vi.fn();
    const { unmount } = render(<BrainFoldersCard folders={folders} workspaceId="ws" reloadFolders={async () => {}} onMethod={onMethod} />);
    const group = await screen.findByTestId("brain-method");
    expect(within(group).getByRole("radio", { name: /내 PARA/ })).toBeTruthy();
    fireEvent.click(await screen.findByTestId("brain-preset-clone"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_preset_save", { workspace_id: "ws", use_line: expect.stringContaining("4 보관") }));
    await screen.findByTestId("brain-preset-save");
    await waitFor(() => expect(onMethod).toHaveBeenLastCalledWith({ id: "user:u1", preview: false, use: "내 하기 줄" }));
    fireEvent.click(screen.getByTestId("brain-preset-save"));
    await waitFor(() => expect(callMock).toHaveBeenLastCalledWith("brain_preset_save", { workspace_id: "ws" }));
    // 지금 방식이 아닌 내 방식을 미리 보면 [지우기].
    unmount();
    method = "gtd";
    render(<BrainFoldersCard folders={folders} workspaceId="ws" reloadFolders={async () => {}} />);
    const g2 = await screen.findByTestId("brain-method");
    const mine = within(g2).getByRole("radio", { name: /내 PARA/ }) as HTMLButtonElement;
    await waitFor(() => expect(mine.disabled).toBe(false));
    fireEvent.click(mine);
    fireEvent.click(await screen.findByTestId("brain-preset-delete"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_preset_delete", { workspace_id: "ws", method: "user:u1" }));
  });
});

describe("BrainUsageCard", () => {
  it("두 줄 — 받은편지함에 메모 · 매일 그 시각에 알림(승인 대기가 있으면 누르면 덱)", () => {
    const onReview = vi.fn();
    const onAt = vi.fn();
    render(<BrainUsageCard folders={folders} groups={null} settings={BRAIN_DEFAULTS} reviewCount={2} onReview={onReview} digestAt="09:00" onDigestAt={onAt} />);
    const rows = screen.getAllByTestId("brain-usage-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("받은편지함");
    fireEvent.click(screen.getByTestId("brain-usage-review"));
    expect(onReview).toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("brain-digest-at"), { target: { value: "" } }); // 끔
    expect(onAt).toHaveBeenCalledWith("");
  });

  it("하기 줄 = 방식의 use(P9) — 없으면 줄도 없고, 미리 보기면 「바꾸면」", () => {
    const base = { folders, groups: null, settings: BRAIN_DEFAULTS, reviewCount: 0, onReview: () => {}, digestAt: "09:00", onDigestAt: () => {} };
    const { rerender } = render(<BrainUsageCard {...base} />);
    expect(screen.queryByTestId("brain-usage-do")).toBeNull();
    rerender(<BrainUsageCard {...base} method={{ id: "para", preview: false, use: "끝난 프로젝트는 4 보관으로" }} />);
    expect(screen.getByTestId("brain-usage-do").textContent).toContain("4 보관");
    expect(screen.getByTestId("brain-usage-do").textContent).not.toContain("바꾸면");
    rerender(<BrainUsageCard {...base} method={{ id: "gtd", preview: true, use: "끝냄" }} />);
    expect(screen.getByTestId("brain-usage-do").textContent).toContain("바꾸면");
    expect(screen.getByTestId("brain-usage-do").textContent).toContain("끝냄");
  });
});
