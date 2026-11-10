import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewFolderDialog } from "./NewFolderDialog";

describe("NewFolderDialog", () => {
  it("submits name, picked icon, and color together (ai off → null rules)", async () => {
    const onSubmit = vi.fn();
    render(<NewFolderDialog aiEnabled={false} onCancel={() => {}} onSubmit={onSubmit} />);

    await userEvent.type(screen.getByTestId("new-folder-name"), "여행");
    await userEvent.click(screen.getByTestId("new-folder-icon-toggle"));
    await userEvent.click(screen.getByRole("button", { name: "map" }));
    await userEvent.click(screen.getByRole("radio", { name: "90°" }));
    await userEvent.click(screen.getByTestId("new-folder-submit"));

    expect(onSubmit).toHaveBeenCalledWith({
      name: "여행",
      icon: "map",
      colorHue: 90,
      rules: null,
      role: null,
      parentId: null,
    });
  });

  it("상위 폴더 칸은 최상위 폴더만 후보로 두고 고르면 parentId 를 실어 보낸다 · 폴더가 없으면 칸이 없다", async () => {
    const onSubmit = vi.fn();
    const { unmount } = render(<NewFolderDialog onCancel={() => {}} onSubmit={onSubmit} />);
    expect(screen.queryByTestId("new-folder-parent")).toBeNull();
    unmount();
    const folders = [
      { id: "a", name: "A", parent_id: null },
      { id: "c", name: "C", parent_id: "a" },
      { id: "b", name: "B", parent_id: null },
    ];
    render(<NewFolderDialog folders={folders} onCancel={() => {}} onSubmit={onSubmit} />);
    await userEvent.type(screen.getByTestId("new-folder-name"), "새");
    await userEvent.click(screen.getByTestId("new-folder-parent"));
    expect(screen.queryByRole("option", { name: "C" })).toBeNull(); // 하위 폴더는 후보가 아니다(깊이 1)
    await userEvent.click(screen.getByRole("option", { name: "B" }));
    await userEvent.click(screen.getByTestId("new-folder-submit"));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ name: "새", parentId: "b" }));
  });

  it("does not submit an empty name", async () => {
    const onSubmit = vi.fn();
    render(<NewFolderDialog onCancel={() => {}} onSubmit={onSubmit} />);
    expect((screen.getByTestId("new-folder-submit") as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByTestId("new-folder-submit"));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("hides rules field when ai is disabled", () => {
    render(<NewFolderDialog aiEnabled={false} onCancel={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByTestId("new-folder-rules")).toBeNull();
  });

  it("shows rules field when ai is enabled and submits trimmed rules", async () => {
    const onSubmit = vi.fn();
    render(<NewFolderDialog aiEnabled onCancel={() => {}} onSubmit={onSubmit} />);

    const rules = screen.getByTestId("new-folder-rules") as HTMLTextAreaElement;
    expect(rules).toBeTruthy();
    await userEvent.type(screen.getByTestId("new-folder-name"), "레시피");
    await userEvent.type(
      rules,
      "   레시피 관련은 한국어로만 정리. 분량은 200자 내외.   "
    );
    await userEvent.click(screen.getByTestId("new-folder-submit"));

    expect(onSubmit).toHaveBeenCalledWith({
      name: "레시피",
      icon: null,
      colorHue: null,
      rules: "레시피 관련은 한국어로만 정리. 분량은 200자 내외.",
      role: null,
      parentId: null,
    });
  });

  it("disables submit when rules exceed the 4096-char cap", async () => {
    const onSubmit = vi.fn();
    render(<NewFolderDialog aiEnabled onCancel={() => {}} onSubmit={onSubmit} />);

    await userEvent.type(screen.getByTestId("new-folder-name"), "x");
    fireEvent.change(screen.getByTestId("new-folder-rules"), {
      target: { value: "a".repeat(4097) },
    });
    expect((screen.getByTestId("new-folder-submit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("toggles the icon picker popover on click", async () => {
    render(<NewFolderDialog onCancel={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByRole("button", { name: "map" })).toBeNull();
    await userEvent.click(screen.getByTestId("new-folder-icon-toggle"));
    expect(screen.getByRole("button", { name: "map" })).toBeTruthy();
    await userEvent.click(screen.getByTestId("new-folder-icon-toggle"));
    expect(screen.queryByRole("button", { name: "map" })).toBeNull();
  });

  it("dismisses the popover on outside click", async () => {
    render(<NewFolderDialog onCancel={() => {}} onSubmit={() => {}} />);
    await userEvent.click(screen.getByTestId("new-folder-icon-toggle"));
    expect(screen.getByRole("button", { name: "map" })).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("button", { name: "map" })).toBeNull();
  });

  // 세컨드 브레인 역할(WB1) — 없음/받은편지함/자료/기록/위키. 위키는 노트북당 하나라 이미 있으면 못 고른다.
  it("역할을 골라 같이 제출한다", async () => {
    const onSubmit = vi.fn();
    render(<NewFolderDialog onCancel={() => {}} onSubmit={onSubmit} />);
    await userEvent.type(screen.getByTestId("new-folder-name"), "자료실");
    await userEvent.click(screen.getByTestId("new-folder-role"));
    await userEvent.click(screen.getByRole("option", { name: "Materials" }));
    await userEvent.click(screen.getByTestId("new-folder-submit"));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ name: "자료실", role: "material" }));
  });

  it("이 노트북에 위키 폴더가 이미 있으면 위키 역할은 고를 수 없다", async () => {
    render(<NewFolderDialog wikiTaken onCancel={() => {}} onSubmit={() => {}} />);
    await userEvent.click(screen.getByTestId("new-folder-role"));
    const wiki = screen.getByRole("option", { name: "Wiki" });
    expect(wiki.getAttribute("aria-disabled")).toBe("true");
  });
});
