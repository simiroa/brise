import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, act } from "@testing-library/react";
import { HtmlCodeEditor, type HtmlCodeEditorHandle } from "./HtmlCodeEditor";

describe("HtmlCodeEditor (CodeMirror 6)", () => {
  it("mounts with initial HTML, syncs external value changes, and folds <style> blocks", () => {
    const onChange = vi.fn();
    const ref = createRef<HtmlCodeEditorHandle>();
    const initial = "<style>\n  body { color: var(--text); }\n</style>\n<p>안녕</p>";
    const { rerender } = render(
      <HtmlCodeEditor ref={ref} value={initial} onChange={onChange} wordWrap />,
    );
    const root = screen.getByTestId("html-code-editor");
    expect(root.getAttribute("data-word-wrap")).toBe("true");
    expect(root.textContent).toContain("안녕");

    act(() => {
      const folded = ref.current?.foldStyles();
      expect(folded).toBe(1);
    });

    rerender(
      <HtmlCodeEditor ref={ref} value="<p>바뀜</p>" onChange={onChange} wordWrap={false} readOnly />,
    );
    expect(root.getAttribute("data-word-wrap")).toBe("false");
    expect(root.getAttribute("data-read-only")).toBe("true");
    expect(root.textContent).toContain("바뀜");
  });

  it("triggers onFormat on Shift+Alt+F", () => {
    const onFormat = vi.fn();
    render(
      <HtmlCodeEditor value="<div><p>x</p></div>" onChange={vi.fn()} onFormat={onFormat} />,
    );
    const content = screen.getByTestId("html-code-editor").querySelector(".cm-content") as HTMLElement;
    fireEvent.keyDown(content, { key: "f", shiftKey: true, altKey: true });
    expect(onFormat).toHaveBeenCalledTimes(1);
  });
});
