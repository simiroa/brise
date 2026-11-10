import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { addChild, emptyDiagram, type DiagramV2 } from "./model";
import { parseText, serializeText } from "./text";
import { dropNoteOnDiagram, linkNode, unlinkNode } from "./noteLinks";
import { appendDiagram, isSummonKey } from "./summon";
import { TextPanel } from "./TextPanel";
import type { DiagramDoc } from "./useDiagramDoc";

const build = (text: string): DiagramV2 => {
  const r = parseText(text);
  if (!r.ok) throw new Error("fixture");
  return r.diagram;
};

describe("noteLinks", () => {
  it("끌어 놓은 노트는 노드 아래 하위로, 빈 곳이면 루트(+자유 보기 위치)로 링크 노드가 된다", () => {
    const d = build("루트\n  하나");
    const onNode = dropNoteOnDiagram(d, { id: "N1", title: "회의록" }, "n2");
    expect(onNode.d.nodes.find((n) => n.id === onNode.id)).toMatchObject({ label: "회의록", parent: "n2", link: { noteId: "N1" } });
    const blank = dropNoteOnDiagram(d, { id: "N1", title: "회의록" }, null, { x: 100, y: 118 });
    expect(blank.d.nodes.find((n) => n.id === blank.id)!.parent).toBeUndefined();
    expect(blank.d.pos?.[blank.id]).toEqual([100, 100]);
  });

  it("같은 노트를 두 번 끌어 놓아도 링크 노드는 하나다", () => {
    const once = dropNoteOnDiagram(build("루트"), { id: "N1", title: "A" }, null);
    const twice = dropNoteOnDiagram(once.d, { id: "N1", title: "A" }, "n1");
    expect(twice.d).toBe(once.d);
    expect(twice.id).toBe(once.id);
  });

  it("link/unlink 는 링크만 바꾼다", () => {
    const d = linkNode(build("루트"), "n1", "N9");
    expect(d.nodes[0].link).toEqual({ noteId: "N9" });
    expect(unlinkNode(d, "n1").nodes[0].link).toBeUndefined();
  });
});

describe("summon", () => {
  it("단축키는 Ctrl/⌘+Shift+M", () => {
    expect(isSummonKey({ key: "M", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toBe(true);
    expect(isSummonKey({ key: "m", ctrlKey: false, metaKey: true, shiftKey: true, altKey: false })).toBe(true);
    expect(isSummonKey({ key: "m", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })).toBe(false);
  });

  it("appendDiagram 은 id 를 겹치지 않게 다시 매겨 뒤에 붙인다", () => {
    const base = build("A\n  B");
    const add = build("X ^n1\n  Y ^n2\n  -> X");
    const m = appendDiagram(base, add);
    expect(m.nodes.map((n) => [n.id, n.label, n.parent])).toEqual([
      ["n1", "A", undefined], ["n2", "B", "n1"], ["n3", "X", undefined], ["n4", "Y", "n3"],
    ]);
    expect(m.edges).toEqual([{ id: "e1", from: "n4", to: "n3" }]);
  });
});

describe("TextPanel", () => {
  const docOf = (d: DiagramV2, apply = vi.fn()): DiagramDoc => ({ d, apply, undo() {}, redo() {}, drop() {}, flush: () => undefined, canUndo: false, canRedo: false, fresh: false });

  it("텍스트 투영을 보여 주고, id 꼬리는 흐리게 그린다", () => {
    const { container } = render(<TextPanel doc={docOf(build("루트\n  하나"))} readOnly={false} />);
    expect((screen.getByTestId("map-text-area") as HTMLTextAreaElement).value).toBe(serializeText(build("루트\n  하나")));
    expect(container.querySelectorAll(".map-text__id").length).toBe(2);
  });

  it("고치면 디바운스 뒤 id 기준으로 병합해 apply, 오류면 줄 번호와 함께 apply 하지 않는다", () => {
    vi.useFakeTimers();
    const d = build("루트\n  하나");
    const apply = vi.fn();
    render(<TextPanel doc={docOf(d, apply)} readOnly={false} />);
    const area = screen.getByTestId("map-text-area");
    fireEvent.focus(area);
    fireEvent.change(area, { target: { value: "루트 ^n1\n  하나 ^n2\n  둘" } });
    act(() => void vi.advanceTimersByTime(400));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0].nodes.map((n: { label: string }) => n.label)).toEqual(["루트", "하나", "둘"]);

    apply.mockClear();
    fireEvent.change(area, { target: { value: "루트 ^n1\n  -> 없는곳" } });
    act(() => void vi.advanceTimersByTime(400));
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByTestId("map-text-error").textContent).toContain("2");
    vi.useRealTimers();
  });

  it("대기 중인 파싱은 언마운트 때 버려지지 않고 적용된다", () => {
    vi.useFakeTimers();
    const apply = vi.fn();
    const { unmount } = render(<TextPanel doc={docOf(build("루트\n  하나"), apply)} readOnly={false} />);
    fireEvent.change(screen.getByTestId("map-text-area"), { target: { value: "루트 ^n1\n  하나 ^n2\n  둘" } });
    unmount(); // 350ms 가 지나기 전
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0].nodes.map((n: { label: string }) => n.label)).toEqual(["루트", "하나", "둘"]);
    vi.useRealTimers();
  });

  it("읽기 전용이면 apply 하지 않는다", () => {
    vi.useFakeTimers();
    const apply = vi.fn();
    render(<TextPanel doc={docOf(addChild(emptyDiagram(), undefined, "A").d, apply)} readOnly />);
    fireEvent.change(screen.getByTestId("map-text-area"), { target: { value: "B" } });
    act(() => void vi.advanceTimersByTime(400));
    expect(apply).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("TextPanel — Mermaid 가져오기", () => {
  it("Mermaid 로 보이는 글이면 가져오기 버튼이 뜨고, 누르면 구조로 바꿔 apply 한다", async () => {
    const apply = vi.fn();
    const doc: DiagramDoc = { d: emptyDiagram(), apply, undo() {}, redo() {}, drop() {}, flush: () => undefined, canUndo: false, canRedo: false, fresh: false };
    render(<TextPanel doc={doc} readOnly={false} />);
    expect(screen.queryByTestId("map-text-import-mermaid")).toBeNull();
    fireEvent.change(screen.getByTestId("map-text-area"), { target: { value: "mindmap\n  root((A))\n    B" } });
    fireEvent.click(await screen.findByTestId("map-text-import-mermaid"));
    await vi.waitFor(() => expect(apply).toHaveBeenCalled());
    expect(apply.mock.calls[0][0].nodes.map((n: { label: string }) => n.label)).toEqual(["A", "B"]);
  });
});
