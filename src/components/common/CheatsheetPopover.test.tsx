import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { CheatsheetPopover, type CheatsheetItem, Key } from "./CheatsheetPopover";

// Extracted from EditorPanel (2026-08-12) so the 관계도 hint bar could reuse it. These lock the two
// behaviours that make it usable at all: hover peeks, click PINS — a popover you have to keep the
// mouse on is unreadable while you try the thing it describes.
const ITEMS: CheatsheetItem[] = [
  { rule: "# ", desc: "제목" },
  { rule: "- ", desc: "목록" },
];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CheatsheetPopover", () => {
  const mount = (items: CheatsheetItem[] = ITEMS) => render(<CheatsheetPopover title="입력 규칙" items={items} />);

  it("starts closed and lists nothing", () => {
    mount();
    expect(screen.queryByTestId("cheatsheet-panel")).toBeNull();
    expect(screen.getByTestId("cheatsheet-toggle").getAttribute("title")).toBe("입력 규칙");
  });

  it("hover opens it and mouse-out closes it after the hover-intent delay (legacy {rule, desc} format backwards compatibility)", () => {
    vi.useFakeTimers();
    const view = mount();
    const host = view.container.firstElementChild!;
    fireEvent.mouseEnter(host);
    const panel = screen.getByTestId("cheatsheet-panel");
    // The chips keep their literal text, trailing space and all ("# " is not "#") — getByText
    // trims, so read the <code> nodes directly.
    expect(Array.from(panel.querySelectorAll("code")).map((c) => c.textContent)).toEqual(
      ITEMS.map((i) => ("rule" in i ? i.rule : "")),
    );
    for (const item of ITEMS) {
      if ("desc" in item) expect(panel.textContent).toContain(item.desc);
    }
    fireEvent.mouseLeave(host);
    expect(screen.getByTestId("cheatsheet-panel")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByTestId("cheatsheet-panel")).toBeNull();
  });

  it("keeps panel open when pointer moves from trigger across the gap into the portaled panel, then closes on panel leave", () => {
    vi.useFakeTimers();
    const view = mount();
    const host = view.container.firstElementChild!;
    fireEvent.mouseEnter(host);
    const panel = screen.getByTestId("cheatsheet-panel");

    fireEvent.mouseLeave(host);
    act(() => {
      vi.advanceTimersByTime(80);
    });
    fireEvent.mouseEnter(panel);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId("cheatsheet-panel")).toBeTruthy();

    fireEvent.mouseLeave(panel);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByTestId("cheatsheet-panel")).toBeNull();
  });

  it("click PINS it open — it survives the mouse leaving, and a second click unpins and closes immediately even while hovered", () => {
    vi.useFakeTimers();
    const view = mount();
    const host = view.container.firstElementChild!;
    fireEvent.mouseEnter(host);
    fireEvent.click(screen.getByTestId("cheatsheet-toggle"));
    fireEvent.mouseLeave(host);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId("cheatsheet-panel")).toBeTruthy();

    fireEvent.mouseEnter(host);
    fireEvent.click(screen.getByTestId("cheatsheet-toggle"));
    expect(screen.queryByTestId("cheatsheet-panel")).toBeNull();
  });

  it("renders description on the left and key/rule on the right for every row", () => {
    const view = mount([
      { rule: "# ", desc: "제목" },
      { rule: [Key("Ctrl"), Key("B")], desc: "굵게" },
    ]);
    fireEvent.click(screen.getByTestId("cheatsheet-toggle"));
    const rows = screen.getAllByTestId("cheatsheet-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].children[0].textContent).toBe("제목");
    expect(rows[0].children[1].tagName).toBe("CODE");
    expect(rows[0].children[1].textContent).toBe("# ");
    expect(rows[1].children[0].textContent).toBe("굵게");
    expect(rows[1].children[1].querySelectorAll("kbd")).toHaveLength(2);
    view.unmount();
  });

  it("renders heading items as section titles with styling", () => {
    const itemsWithHeadings: CheatsheetItem[] = [
      { heading: "구획 1 (편집)" },
      { rule: [Key("F2")], desc: "셀 편집" },
      { heading: "구획 2 (이동)" },
      { rule: [Key("Tab")], desc: "다음 셀" },
    ];

    const view = mount(itemsWithHeadings);
    const host = view.container.firstElementChild!;
    fireEvent.mouseEnter(host);

    const panel = screen.getByTestId("cheatsheet-panel");
    expect(panel.textContent).toContain("구획 1 (편집)");
    expect(panel.textContent).toContain("구획 2 (이동)");
    expect(panel.textContent).toContain("셀 편집");
    expect(panel.textContent).toContain("다음 셀");

    // Headings have muted color and small font
    const headingEls = Array.from(panel.querySelectorAll("div")).filter(
      (d) => d.textContent === "구획 1 (편집)" || d.textContent === "구획 2 (이동)",
    );
    expect(headingEls).toHaveLength(2);
    expect(headingEls[0].style.fontSize).toBe("var(--text-2xs)");
    expect(headingEls[0].style.color).toBe("var(--muted)");
    expect(headingEls[0].style.fontWeight).toBe("600");
  });

  it("portals panel with fixed popover positioning, 1px overlay border, and unified button sizing", () => {
    const view = mount();
    const toggle = screen.getByTestId("cheatsheet-toggle");
    expect(toggle.style.width).toBe("");
    expect(toggle.style.height).toBe("");

    fireEvent.click(toggle);
    const panel = screen.getByTestId("cheatsheet-panel");
    expect(view.container.contains(panel)).toBe(false);
    expect(document.body.contains(panel)).toBe(true);
    expect(panel.style.position).toBe("fixed");
    expect(panel.style.zIndex).toBe("var(--z-popover)");
    expect(panel.style.border).toBe("");
    expect(panel.style.width).toBe("min(260px, calc(100vw - var(--space-6)))");

    const scrollContainer = panel.querySelector(".scroll") as HTMLElement;
    expect(scrollContainer).not.toBeNull();
    expect(scrollContainer.style.overflowY).toBe("auto");
    expect(scrollContainer.style.maxHeight).toBe("min(46vh, 360px)");
  });

  it("aligns panel 8px above dock/corner top edge and right-aligned with .editor-corner", () => {
    Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });

    const view = render(
      <div className="editor-dock-host">
        <div className="editor-dock" />
        <div className="editor-corner">
          <CheatsheetPopover title="입력 규칙" items={ITEMS} />
        </div>
      </div>,
    );
    const dock = view.container.querySelector(".editor-dock") as HTMLElement;
    const corner = view.container.querySelector(".editor-corner") as HTMLElement;
    dock.getBoundingClientRect = () =>
      ({ top: 748, bottom: 784, left: 300, right: 900, width: 600, height: 36, x: 300, y: 748, toJSON: () => ({}) }) as DOMRect;
    corner.getBoundingClientRect = () =>
      ({ top: 750, bottom: 784, left: 1120, right: 1186, width: 66, height: 34, x: 1120, y: 750, toJSON: () => ({}) }) as DOMRect;

    fireEvent.click(screen.getByTestId("cheatsheet-toggle"));
    const panel = screen.getByTestId("cheatsheet-panel");
    // topEdge = min(750, 748) = 748 -> bottom = 800 - 748 + 8 = 60px; right = 1200 - 1186 = 14px; maxHeight = 800 - 60 - 8 = 732px
    expect(panel.style.bottom).toBe("60px");
    expect(panel.style.right).toBe("14px");
    expect(panel.style.maxHeight).toBe("732px");
  });

  it("info 는 열린 동안만 마운트된다(글자 수 세기가 닫힌 채 돌지 않게)", () => {
    render(<CheatsheetPopover title="입력 규칙" items={[]} info={<span>글자 12</span>} />);
    expect(screen.queryByTestId("cheatsheet-info")).toBeNull();
    fireEvent.click(screen.getByTestId("cheatsheet-toggle"));
    expect(screen.getByTestId("cheatsheet-info").textContent).toBe("글자 12");
  });
});
