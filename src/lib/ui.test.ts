import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, render, screen } from "@testing-library/react";
import { FOLDER_PRESET_HUES, formatFileSize, habitHue, useMediaQuery, useMenuPos } from "./ui";

describe("formatFileSize", () => {
  it("returns the default empty label for null", () => {
    expect(formatFileSize(null)).toBe("—");
  });

  it("returns the custom empty label for null", () => {
    expect(formatFileSize(null, "")).toBe("");
  });

  it("labels sub-KB sizes in bytes", () => {
    expect(formatFileSize(0)).toBe("0 B");
  });

  it("labels kilobytes to one decimal", () => {
    expect(formatFileSize(1536)).toBe("1.5 KB");
  });

  it("labels megabytes to one decimal", () => {
    expect(formatFileSize(2 * 1024 * 1024)).toBe("2.0 MB");
  });
});

describe("useMenuPos", () => {
  it("recomputes position dynamically on window resize", () => {
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 800);

    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 200,
      height: 100,
      top: 0,
      left: 0,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    function TestMenu({ anchor }: { anchor: { x: number; y: number } | null }) {
      const { ref, x, y } = useMenuPos(anchor);
      return createElement("div", {
        ref,
        "data-testid": "menu",
        style: { position: "fixed", left: x, top: y },
      });
    }

    render(createElement(TestMenu, { anchor: { x: 900, y: 750 } }));
    const menu = screen.getByTestId("menu");

    // Initial render with innerWidth 1000, innerHeight 800:
    // 900 + 200 > 992 -> 700
    // 750 + 100 > 792 -> 650
    expect(menu.style.left).toBe("700px");
    expect(menu.style.top).toBe("650px");

    // Expand window so menu fits without flipping
    act(() => {
      vi.stubGlobal("innerWidth", 2000);
      vi.stubGlobal("innerHeight", 2000);
      window.dispatchEvent(new Event("resize"));
    });

    expect(menu.style.left).toBe("900px");
    expect(menu.style.top).toBe("750px");

    spy.mockRestore();
  });
});

describe("useMediaQuery", () => {
  function stubMatchMedia(initial: boolean) {
    const listeners: Array<() => void> = [];
    const mq = {
      matches: initial,
      addEventListener: (_: string, fn: () => void) => listeners.push(fn),
      removeEventListener: vi.fn(),
    };
    window.matchMedia = vi.fn().mockReturnValue(mq) as unknown as typeof window.matchMedia;
    return { mq, fire: () => listeners.forEach((fn) => fn()) };
  }

  function Probe() {
    return createElement("div", { "data-testid": "m" }, String(useMediaQuery("(max-width: 1100px)")));
  }

  it("reports the initial match and re-renders when the query flips", () => {
    const { mq, fire } = stubMatchMedia(false);
    render(createElement(Probe));
    expect(screen.getByTestId("m").textContent).toBe("false");

    // 창을 좁히면(= 미디어 쿼리가 매치로 뒤집히면) 훅이 그 자리에서 true 로 바뀌어야 한다 —
    // App.tsx 의 사이드바 자동 접힘이 이 전환 하나에 걸려 있다.
    act(() => {
      mq.matches = true;
      fire();
    });
    expect(screen.getByTestId("m").textContent).toBe("true");
  });
});

describe("habitHue", () => {
  it("고른 hue 가 있으면 그대로(0 도 값이다)", () => {
    expect(habitHue({ id: "h1", hue: 200 })).toBe(200);
    expect(habitHue({ id: "h1", hue: 0 })).toBe(0);
  });

  it("hue 가 null 이면 id 해시로 견본색 — 같은 id 는 항상 같은 색, 순서와 무관하다", () => {
    const presets: readonly number[] = FOLDER_PRESET_HUES;
    const ids = ["a", "b", "habit-1", "0b3f2c1e-9d77-4a8e-b1d2-5f6a7c8d9e0f", "물 마시기"];
    for (const id of ids) {
      const hue = habitHue({ id, hue: null });
      expect(presets).toContain(hue);
      expect(habitHue({ id, hue: null })).toBe(hue);
    }
    // 서로 다른 id 가 전부 한 색으로 쏠리지는 않는다(견본 8개에 흩어진다).
    const spread = new Set(Array.from({ length: 40 }, (_, i) => habitHue({ id: "id-" + i, hue: null })));
    expect(spread.size).toBeGreaterThan(3);
  });
});

describe("popoverRoot — data-float-layer (PLAN-2026-11-09 S6)", () => {
  it("층 표식 안의 앵커는 그 층으로, 밖은 body 로 포털한다", async () => {
    const { popoverRoot } = await import("./ui");
    document.body.innerHTML = `<div id="layer" data-float-layer=""><div><button id="in"></button></div></div><button id="out"></button>`;
    expect(popoverRoot(document.getElementById("in"))).toBe(document.getElementById("layer"));
    expect(popoverRoot(document.getElementById("out"))).toBe(document.body);
    expect(popoverRoot(null)).toBe(document.body);
    document.body.innerHTML = "";
  });

  it("높은 층(z 70 이상) 표면이 표식을 단다", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of [
      "ModalShell", "home/CreatePopover", "common/ContextMenuShell", "editor/DateEntryPopover", "editor/RegionEntryPopover",
      "editor/SelectionContextMenu", "IconPicker", "presets/PresetStylePopover", "leftpanel/NewFolderDialog", "SourcePanel", "ImportSourcesPanel",
    ]) {
      expect(readFileSync(`src/components/${f}.tsx`, "utf8"), f).toContain("data-float-layer");
    }
  });
});
