import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useWorkspacesStore } from "../stores/workspaces";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

// jsdom has no matchMedia — some shared hooks/CSS paths read it on mount.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

vi.mock("../lib/workspaceBgBase", () => ({
  useWorkspaceBgBase: () => ({
    baseDir: "C:/fake/workspace_bg",
    convert: (p: string) => `asset://localhost/${p.replace(/\\/g, "/")}`,
  }),
}));

const ws = (id: string, name: string, bg_image_path: string | null = null) => ({
  id,
  name,
  note_count: 2,
  folder_count: 0,
  created_at: "2026-01-01T00:00:00Z",
  bg_image_path,
  icon: null,
});

const openSwitcher = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("WorkspaceSwitcher background image", () => {
  beforeEach(() => {
    useWorkspacesStore.setState({
      workspaces: [ws("w1", "My Notebook", "covers/a.jpg")],
      activeId: "w1",
      loaded: true,
      load: vi.fn(),
    } as any);
  });

  it("carries the cover as a CSS variable on the shell (the CSS owns size/position/tint)", () => {
    const { container } = render(<WorkspaceSwitcher />);
    const shell = container.querySelector(".ws-shell") as HTMLElement;
    expect(shell.hasAttribute("data-has-img")).toBe(true);
    expect(shell.style.getPropertyValue("--ws-img")).toMatch(/url\(/);
  });

  it("has no image layer when the notebook has no cover", () => {
    useWorkspacesStore.setState({ workspaces: [ws("w1", "Plain")] } as any);
    const { container } = render(<WorkspaceSwitcher />);
    const shell = container.querySelector(".ws-shell") as HTMLElement;
    expect(shell.hasAttribute("data-has-img")).toBe(false);
    expect(shell.style.getPropertyValue("--ws-img")).toBe("");
  });
});

// 복제: IPC 왕복 중 두 번째 클릭이 두 번째 workspace_duplicate 를 쏘지 않아야 한다(리그레션, 2026-09-19 리뷰).
// 2026-11-30 부터 복제는 ⋯ 메뉴 안에 있다 — 누르면 메뉴가 닫히므로, 왕복 중에 메뉴를 다시 열어 눌러도 막혀야 한다.
describe("WorkspaceSwitcher duplicate (⋯ menu)", () => {
  let duplicateMock: ReturnType<typeof vi.fn>;
  let resolveDuplicate: (v: unknown) => void;

  beforeEach(() => {
    duplicateMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveDuplicate = resolve;
        }),
    );
    useWorkspacesStore.setState({
      workspaces: [ws("w1", "My Notebook")],
      activeId: "w1",
      loaded: true,
      load: vi.fn(),
      duplicate: duplicateMock,
    } as any);
  });

  it("does not fire a second workspace_duplicate while the first is still in flight", async () => {
    render(<WorkspaceSwitcher />);
    openSwitcher(/My Notebook/i);
    fireEvent.click(screen.getByTestId("workspace-more-w1"));
    fireEvent.click(screen.getByTestId("workspace-duplicate-w1"));
    expect(duplicateMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("workspace-menu")).toBeNull();

    fireEvent.click(screen.getByTestId("workspace-more-w1"));
    expect(screen.getByTestId("workspace-duplicate-w1").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("workspace-duplicate-w1"));
    expect(duplicateMock).toHaveBeenCalledTimes(1);

    resolveDuplicate({ id: "w2", name: "My Notebook copy" });
    fireEvent.click(screen.getByTestId("workspace-more-w1"));
    await waitFor(() =>
      expect(screen.getByTestId("workspace-duplicate-w1").getAttribute("aria-disabled")).toBe("false"),
    );
    // 왕복이 끝난 뒤엔 다시 눌러 새 사본을 만들 수 있어야 한다 — 계속 막혀있지 않은지 확인.
    fireEvent.click(screen.getByTestId("workspace-duplicate-w1"));
    expect(duplicateMock).toHaveBeenCalledTimes(2);
  });

  it("delete is disabled for the last notebook", () => {
    const remove = vi.fn();
    useWorkspacesStore.setState({ remove } as any);
    render(<WorkspaceSwitcher />);
    openSwitcher(/My Notebook/i);
    fireEvent.click(screen.getByTestId("workspace-more-w1"));
    const del = screen.getByTestId("workspace-delete-w1");
    expect(del.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(del);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("WorkspaceSwitcher selection and dismiss", () => {
  let switchTo: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    switchTo = vi.fn();
    useWorkspacesStore.setState({
      workspaces: [ws("w1", "My Notebook"), ws("w2", "Work")],
      activeId: "w1",
      loaded: true,
      load: vi.fn(),
      switchTo,
    } as any);
  });

  it("열린 목록은 Esc 로 닫힌다(안 닫히면 다음 클릭이 엉뚱한 노트북으로 전환된다)", async () => {
    render(<WorkspaceSwitcher />);
    openSwitcher(/My Notebook/i);
    expect(screen.getByTestId("workspace-row-w1")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("button", { name: /My Notebook/i }).getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(screen.queryByTestId("workspace-row-w1")).toBeNull());
  });

  it("짧은 클릭은 그 노트북으로 바꾼다", () => {
    render(<WorkspaceSwitcher />);
    openSwitcher(/My Notebook/i);
    fireEvent.click(screen.getByTestId("workspace-row-w2"));
    expect(switchTo).toHaveBeenCalledWith("w2");
  });

  it("들리기 전에 움직인 누름(훑기·끌기 시도) 뒤의 click 은 선택이 아니다", () => {
    render(<WorkspaceSwitcher />);
    openSwitcher(/My Notebook/i);
    const row = screen.getByTestId("workspace-row-w2");
    fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(row, { clientX: 10, clientY: 40, pointerId: 1 });
    fireEvent.pointerUp(row, { clientX: 10, clientY: 40, pointerId: 1 });
    fireEvent.click(row);
    expect(switchTo).not.toHaveBeenCalled();
  });

  it("Alt+↓ 는 그 행을 한 칸 아래로 옮기고(전환 아님), 맨 끝에서는 아무것도 안 한다", () => {
    const reorder = vi.fn();
    useWorkspacesStore.setState({ reorder } as any);
    render(<WorkspaceSwitcher />);
    openSwitcher(/My Notebook/i);
    fireEvent.keyDown(screen.getByTestId("workspace-row-w1"), { key: "ArrowDown", altKey: true });
    expect(reorder).toHaveBeenCalledWith(["w2", "w1"]);
    fireEvent.keyDown(screen.getByTestId("workspace-row-w2"), { key: "ArrowDown", altKey: true });
    expect(reorder).toHaveBeenCalledTimes(1);
    expect(switchTo).not.toHaveBeenCalled();
  });

  it("⋯ 를 눌러도 노트북이 바뀌지 않고 메뉴만 열린다", () => {
    render(<WorkspaceSwitcher />);
    openSwitcher(/My Notebook/i);
    fireEvent.click(screen.getByTestId("workspace-more-w2"));
    expect(screen.getByTestId("workspace-menu")).toBeTruthy();
    expect(switchTo).not.toHaveBeenCalled();
  });
});
