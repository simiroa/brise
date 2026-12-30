import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
// 캔버스(lazy) 첫 import 는 reactflow 변환 비용이 크다 — 미리 데워 콜드 로드가 테스트 대기 안에 들어오게.
beforeAll(() => import("./MapCanvas"), 60_000);

const updateSectionBodyMock = vi.fn();
let mockActiveNote: { sections: unknown[]; note?: { content_locked: boolean } } | null = null;

vi.mock("../../stores/notes", () => {
  const getState = () => ({ updateSectionBody: updateSectionBodyMock, activeNote: mockActiveNote, selectNote: vi.fn(), savedState: "saved" });
  const useNotesStore = Object.assign(
    (selector?: (s: ReturnType<typeof getState>) => unknown) => {
      const state = getState();
      return selector ? selector(state) : state;
    },
    { getState, setState: vi.fn() },
  );
  return { useNotesStore };
});
vi.mock("../../lib/noteSummaries", () => ({
  fetchNoteSummary: vi.fn().mockResolvedValue({ id: "note-1", title: "Target" }),
  fetchNoteSummariesMap: vi.fn().mockResolvedValue({}),
}));

import { DiagramSection } from "./DiagramSection";
import { parseMap, serializeMap } from "./model";
import { parseText } from "./text";
import { getDiagramTarget } from "../../lib/aiSectionBridge";
import { flushAll } from "../../lib/invoke";
import * as invoke from "../../lib/invoke";
import type { Section } from "../../lib/commands.gen";

const section = (body_md: string): Section => ({ id: "sec-1", name: "Map", body_md, position: 0, kind: "diagram" });
const body = (text: string) => {
  const r = parseText(text);
  if (!r.ok) throw new Error("fixture");
  return serializeMap(r.diagram);
};
const lastSaved = () => parseMap(updateSectionBodyMock.mock.calls[updateSectionBodyMock.mock.calls.length - 1]?.[1]);

describe("DiagramSection v2", () => {
  beforeEach(() => {
    updateSectionBodyMock.mockReset();
    updateSectionBodyMock.mockResolvedValue(undefined);
    mockActiveNote = null;
  });
  afterEach(() => vi.useRealTimers());

  it("빈 본문(또는 옛 v1)이면 열자마자 첫 노드 입력이 뜨고, 저장은 첫 편집 때 v2 로 덮어쓴다", async () => {
    render(<DiagramSection section={section(JSON.stringify({ v: 1, nodes: [{ id: "x", label: "옛것" }], edges: [] }))} />);
    const input = (await screen.findByTestId("map-empty-input")) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(updateSectionBodyMock).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "사업" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => n.label)).toEqual(["사업"]);
  });

  it("키보드만으로 3단 트리: 노드 선택 상태에서 Tab → 이름 → Tab → 이름", async () => {
    render(<DiagramSection section={section(body("루트"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("map-node-n1"));
    host.focus();

    fireEvent.keyDown(host, { key: "Tab" });
    let input = (await screen.findByTestId("map-node-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "둘째" } });
    fireEvent.keyDown(input, { key: "Tab" });
    input = (await screen.findByTestId("map-node-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "셋째" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true }); // Shift+Enter = 확정만

    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => [n.label, n.parent])).toEqual([["루트", undefined], ["둘째", "n1"], ["셋째", "n2"]]);
  });

  it("편집 중 Enter = 확정 + 형제 이어 만들기(빈 이름이어도), 빈 채 blur 하면 마지막 빈 노드만 취소", async () => {
    render(<DiagramSection section={section(body("루트"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("map-node-n1"));
    host.focus();
    fireEvent.keyDown(host, { key: "Enter" }); // 루트의 형제 = 새 루트
    let input = (await screen.findByTestId("map-node-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "둘" } });
    fireEvent.keyDown(input, { key: "Enter" });
    input = (await screen.findByTestId("map-node-input")) as HTMLInputElement;
    fireEvent.keyDown(input, { key: "Enter" }); // 빈 이름 Enter 도 이어 만든다
    input = (await screen.findByTestId("map-node-input")) as HTMLInputElement;
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByTestId("map-node-input");
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => [n.id, n.label, n.parent])).toEqual([["n1", "루트", undefined], ["n2", "둘", undefined], ["n3", "", undefined], ["n4", "", undefined], ["n5", "", undefined]]);
    fireEvent.blur(screen.getByTestId("map-node-input")); // 암묵 확정: 마지막 fresh 빈 노드만 취소
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => n.id)).toEqual(["n1", "n2", "n3", "n4"]);
  });

  it("Shift+Enter 로 확정하면 키보드가 캔버스로 돌아가 다음 Enter 가 바로 형제를 만든다(틈 없음)", async () => {
    render(<DiagramSection section={section(body("루트\n  가"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("map-node-n2"));
    host.focus();
    fireEvent.keyDown(host, { key: "F2" });
    const input = (await screen.findByTestId("map-node-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "가나" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    await waitFor(() => expect(document.activeElement).toBe(host));
    fireEvent.keyDown(host, { key: "Enter" }); // 곧바로 형제 추가
    await screen.findByTestId("map-node-input");
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => [n.label, n.parent])).toEqual([["루트", undefined], ["가나", "n1"], ["", "n1"]]);
  });

  it("선택 노드 Delete = 그 노드만(자식은 독립 루트), Shift+Delete = 하위까지, 둘 다 Ctrl+Z 한 번에 복구", async () => {
    render(<DiagramSection section={section(body("루트\n  가\n    가1\n  나"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
    const flush = () => act(async () => void (await flushAll()));
    fireEvent.click(screen.getByTestId("map-node-n2"));
    host.focus();
    fireEvent.keyDown(host, { key: "Delete" });
    await flush();
    expect(lastSaved()?.nodes.map((n) => [n.id, n.parent])).toEqual([["n1", undefined], ["n3", undefined], ["n4", "n1"]]);
    fireEvent.keyDown(host, { key: "z", ctrlKey: true });
    await flush();
    expect(lastSaved()?.nodes).toHaveLength(4);
    fireEvent.click(screen.getByTestId("map-node-n2"));
    host.focus();
    fireEvent.keyDown(host, { key: "Delete", shiftKey: true });
    await flush();
    expect(lastSaved()?.nodes.map((n) => n.id)).toEqual(["n1", "n4"]);
  });

  it("새 노드를 이름 없이 Esc 하면 만들기가 취소된다", async () => {
    render(<DiagramSection section={section(body("루트"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("map-node-n1"));
    host.focus();
    fireEvent.keyDown(host, { key: "Tab" });
    const input = await screen.findByTestId("map-node-input");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("map-node-input")).toBeNull());
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => n.label)).toEqual(["루트"]);
  });

  it("자동 정리는 고정 위치(pos)를 풀어 저장하고, 고정이 없으면 비활성이다", async () => {
    const pinned = JSON.stringify({ v: 2, nodes: [{ id: "n1", label: "루트" }], edges: [], pos: { n1: [5, 5] } });
    const { unmount } = render(<DiagramSection section={section(body("루트"))} />);
    await screen.findByTestId("map-canvas");
    expect((screen.getByTestId("diagram-arrange") as HTMLButtonElement).disabled).toBe(true);
    unmount();
    render(<DiagramSection section={section(pinned)} />);
    await screen.findByTestId("map-canvas");
    fireEvent.click(screen.getByTestId("diagram-arrange"));
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.pos).toBeUndefined();
  });

  it("AI 통로: source 는 텍스트 투영, replaceSection 은 텍스트를 받아 id 기준으로 병합한다", async () => {
    render(<DiagramSection section={section(body("루트\n  하나"))} />);
    await screen.findByTestId("map-canvas");
    const target = getDiagramTarget()!;
    expect(target.source).toBe("루트 ^n1\n  하나 ^n2");
    await act(async () => {
      await target.replaceSection("루트 ^n1\n  하나 ^n2\n  둘");
    });
    // 바로 적용되지 않고 유령 제안 — 수락해야 저장된다
    expect(updateSectionBodyMock).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("map-proposal-accept"));
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => n.label)).toEqual(["루트", "하나", "둘"]);
  });

  it("AI 제안을 거절하면 문서는 그대로다", async () => {
    render(<DiagramSection section={section(body("루트\n  하나"))} />);
    await screen.findByTestId("map-canvas");
    await act(async () => {
      await getDiagramTarget()!.replaceSection("루트 ^n1");
    });
    fireEvent.click(await screen.findByTestId("map-proposal-reject"));
    await act(async () => {
      await flushAll();
    });
    expect(screen.queryByTestId("map-proposal")).toBeNull();
    expect(updateSectionBodyMock).not.toHaveBeenCalled();
  });

  it("내용잠금이면 편집이 막힌다(키 동사도 저장 안 함)", async () => {
    mockActiveNote = { sections: [], note: { content_locked: true } };
    render(<DiagramSection section={section(body("루트"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("map-node-n1"));
    fireEvent.keyDown(host, { key: "Tab" });
    expect(screen.queryByTestId("map-node-input")).toBeNull();
    await act(async () => {
      await flushAll();
    });
    expect(updateSectionBodyMock).not.toHaveBeenCalled();
  });

  it("잠긴 노트에서는 AI 관계도 수정하기(replaceSection)가 문서를 바꾸지 않고 잠금 안내를 띄운다", async () => {
    mockActiveNote = { sections: [], note: { content_locked: true } };
    const notice = vi.spyOn(invoke, "emitNotice").mockImplementation(() => {});
    render(<DiagramSection section={section(body("루트"))} />);
    await screen.findByTestId("map-canvas");
    await act(async () => {
      await getDiagramTarget()!.replaceSection("루트 ^n1\n  새것");
      await flushAll();
    });
    expect(notice).toHaveBeenCalledWith("Content is locked — editing disabled");
    expect(updateSectionBodyMock).not.toHaveBeenCalled();
    notice.mockRestore();
  });

  it("선택한 노드의 색·삭제 동사는 도구줄에서 한 번에 저장된다", async () => {
    render(<DiagramSection section={section(body("루트\n  하나"))} />);
    await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
    expect(screen.queryByTestId("map-tone-dots")).toBeNull(); // 선택 전엔 노드 동사가 없다
    fireEvent.click(screen.getByTestId("map-node-n2"));
    const warn = await waitFor(() => screen.getByTitle(/Attention|주의/));
    fireEvent.click(warn);
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.find((n) => n.id === "n2")?.color).toBe("warn");

    fireEvent.click(screen.getByTestId("diagram-node-delete"));
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => n.id)).toEqual(["n1"]);
  });

  it("텍스트 패널을 열면 투영이 보이고, 거기서 고친 것이 저장된다", async () => {
    render(<DiagramSection section={section(body("루트"))} />);
    await screen.findByTestId("map-canvas");
    fireEvent.click(screen.getByTestId("diagram-text-toggle"));
    const area = (await screen.findByTestId("map-text-area")) as HTMLTextAreaElement;
    expect(area.value).toBe("루트 ^n1");
    vi.useFakeTimers();
    fireEvent.focus(area);
    fireEvent.change(area, { target: { value: "루트 ^n1\n  하위" } });
    act(() => void vi.advanceTimersByTime(400));
    vi.useRealTimers();
    await act(async () => {
      await flushAll();
    });
    expect(lastSaved()?.nodes.map((n) => [n.label, n.parent])).toEqual([["루트", undefined], ["하위", "n1"]]);
  });

  describe("W7 다중 선택", () => {
    const open = async () => {
      render(<DiagramSection section={section(body("루트\n  가\n  나\n  다"))} />);
      const host = await screen.findByTestId("map-canvas");
      await waitFor(() => expect(screen.getByTestId("map-node-n4")).toBeTruthy());
      host.focus();
      return host;
    };
    const flush = () => act(async () => void (await flushAll()));

    it("Ctrl+A 로 전체 선택 → 도구줄에 개수, 색을 한 번에, Esc 로 해제", async () => {
      const host = await open();
      fireEvent.keyDown(host, { key: "a", ctrlKey: true });
      expect((await screen.findByTestId("map-multi-count")).textContent).toContain("4");
      fireEvent.click(document.querySelector<HTMLElement>(".map-tone-dot[data-tone=\"warn\"]")!);
      await flush();
      expect(lastSaved()?.nodes.every((n) => n.color === "warn")).toBe(true);
      fireEvent.keyDown(host, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("map-multi-count")).toBeNull());
    });

    it("다중 선택 Delete 는 최상위 선택만 지우고 한 번에 되돌려진다", async () => {
      const host = await open();
      fireEvent.keyDown(host, { key: "a", ctrlKey: true });
      await screen.findByTestId("map-multi-count");
      fireEvent.keyDown(host, { key: "Delete" });
      await flush();
      expect(lastSaved()?.nodes).toEqual([]);
      fireEvent.keyDown(host, { key: "z", ctrlKey: true });
      await flush();
      expect(lastSaved()?.nodes).toHaveLength(4);
    });

    it("Ctrl+D 는 선택 서브트리를 같은 부모 아래 복제한다", async () => {
      const host = await open();
      fireEvent.click(screen.getByTestId("map-node-n2"));
      host.focus();
      fireEvent.keyDown(host, { key: "d", ctrlKey: true });
      await flush();
      expect(lastSaved()?.nodes.map((n) => [n.id, n.label, n.parent])).toContainEqual(["n5", "가", "n1"]);
    });

    it("노드 우클릭 메뉴: 복제·삭제, 읽기 전용에선 메뉴가 없다", async () => {
      await open();
      fireEvent.contextMenu(screen.getByTestId("map-node-n3"));
      fireEvent.click(await screen.findByTestId("map-menu-delete"));
      await flush();
      expect(lastSaved()?.nodes.map((n) => n.id)).toEqual(["n1", "n2", "n4"]);
    });
  });

  describe("W9 선택 도구(도크)", () => {
    const open = async (touch = false) => {
      render(<DiagramSection section={section(body("루트\n  가\n  나"))} touch={touch} />);
      const host = await screen.findByTestId("map-canvas");
      await waitFor(() => expect(screen.getByTestId("map-node-n3")).toBeTruthy());
      host.focus();
      return host;
    };
    const flush = () => act(async () => void (await flushAll()));

    it("노드를 선택하면 도크가 노드 맥락(모양·색)으로 바뀌고, 이름표를 누르면 선택이 풀린다", async () => {
      await open();
      const dock = screen.getByTestId("diagram-view-tools");
      expect(dock.getAttribute("role")).toBe("toolbar");
      expect(dock.querySelector("[data-testid=\"map-tone-dots\"]")).toBeNull();
      fireEvent.click(screen.getByTestId("map-node-n2"));
      await waitFor(() => expect(dock.querySelector("[data-testid=\"map-tone-dots\"]")).not.toBeNull());
      expect(dock.querySelector("[data-testid=\"map-shape-btns\"]")).not.toBeNull();
      expect(screen.queryByTestId("map-bubble")).toBeNull();
      fireEvent.click(within(screen.getByTestId("editor-dock-path")).getByRole("button"));
      await waitFor(() => expect(dock.querySelector("[data-testid=\"map-tone-dots\"]")).toBeNull());
      expect(screen.getByTestId("map-node-n2").getAttribute("data-selected")).toBeNull();
    });

    it("Esc 는 선택을 풀고 도크는 전체 맥락(방향·정리·검색)으로 돌아온다", async () => {
      const host = await open();
      fireEvent.click(screen.getByTestId("map-node-n2"));
      await screen.findByTestId("diagram-node-delete");
      fireEvent.keyDown(host, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("diagram-node-delete")).toBeNull());
      expect(screen.getByTestId("diagram-arrange")).toBeTruthy();
    });

    it("다중 선택은 도크 한 곳에서 개수 표시와 일괄 변경", async () => {
      const host = await open();
      fireEvent.keyDown(host, { key: "a", ctrlKey: true });
      const dock = screen.getByTestId("diagram-view-tools");
      await waitFor(() => expect(dock.textContent).toContain("3"));
      fireEvent.click(dock.querySelector<HTMLElement>(".map-tone-dot[data-tone=\"done\"]")!);
      await flush();
      expect(lastSaved()?.nodes.every((n) => n.color === "done")).toBe(true);
    });

    it("노드 추가 버튼: 노드를 고르면 그 자식, 아무것도 안 고르면 루트", async () => {
      await open();
      fireEvent.click(screen.getByTestId("map-node-n2"));
      await screen.findByTestId("diagram-node-delete");
      fireEvent.click(screen.getByTestId("diagram-add-node"));
      await flush();
      expect(lastSaved()?.nodes.find((n) => n.id === "n4")?.parent).toBe("n2");
    });

    it("도구는 하단 도크에 있다 — ⋯ 에 PNG 저장·첨부·Mermaid 복사", async () => {
      await open();
      fireEvent.click(screen.getByTestId("diagram-dock-more"));
      expect(screen.getByTestId("diagram-export-png")).toBeTruthy();
      expect(screen.getByTestId("diagram-export-png-attach")).toBeTruthy();
      expect(screen.getByTestId("diagram-copy-mermaid")).toBeTruthy();
    });

    it("읽기 전용(터치)에선 선택 도구가 없고 되돌리기·내보내기도 없다", async () => {
      await open(true);
      fireEvent.click(screen.getByTestId("map-node-n2"));
      expect(screen.queryByTestId("diagram-node-delete")).toBeNull();
      expect(screen.queryByTestId("diagram-undo")).toBeNull();
      expect(screen.queryByTestId("diagram-dock-more")).toBeNull();
    });
  });

  describe("W11 노드 검색 · 배경 메뉴", () => {
    const openDoc = async (text = "루트\n  가나\n  가다\n  라") => {
      render(<DiagramSection section={section(body(text))} />);
      const host = await screen.findByTestId("map-canvas");
      await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
      host.focus();
      return host;
    };
    const flush = () => act(async () => void (await flushAll()));
    const count = () => screen.getByTestId("map-search-stepper-count").textContent;

    it("돋보기 → 입력하면 불일치 노드가 흐려지고 0/m, Enter/Shift+Enter 로 순환 이동, Esc 로 닫으면 흐림은 풀리고 선택은 유지", async () => {
      await openDoc();
      fireEvent.click(screen.getByTestId("diagram-search"));
      const input = (await screen.findByTestId("map-search-input")) as HTMLInputElement;
      fireEvent.change(input, { target: { value: "가" } });
      await waitFor(() => expect(count()).toBe("0/2"));
      expect(screen.getByTestId("map-node-n1").getAttribute("data-dim")).toBe("true");
      expect(screen.getByTestId("map-node-n2").getAttribute("data-dim")).toBeNull();
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(count()).toBe("1/2"));
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(count()).toBe("2/2"));
      fireEvent.keyDown(input, { key: "Enter" }); // 순환
      await waitFor(() => expect(count()).toBe("1/2"));
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      await waitFor(() => expect(count()).toBe("2/2"));
      await waitFor(() => expect(screen.getByTestId("map-node-n3").getAttribute("data-selected")).toBe("true"));
      fireEvent.keyDown(input, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("map-search-input")).toBeNull());
      expect(screen.getByTestId("map-node-n1").getAttribute("data-dim")).toBeNull();
      expect(screen.getByTestId("map-node-n3").getAttribute("data-selected")).toBe("true");
    });

    it("한글 조합 중 Enter 는 이동하지 않는다", async () => {
      await openDoc();
      fireEvent.click(screen.getByTestId("diagram-search"));
      const input = (await screen.findByTestId("map-search-input")) as HTMLInputElement;
      fireEvent.change(input, { target: { value: "가" } });
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      expect(count()).toBe("0/2");
    });

    it("Ctrl+F 는 캔버스에서 검색을 연다", async () => {
      const host = await openDoc();
      fireEvent.keyDown(host, { key: "f", ctrlKey: true });
      expect(await screen.findByTestId("map-search-input")).toBeTruthy();
    });

    it("접힌 가지 안 노드도 찾고, 이동하면 조상이 펴지며 Ctrl+Z 한 번에 되돌아간다", async () => {
      const r = parseText("루트 ^n1\n  가 ^n2\n    깊은곳 ^n3");
      if (!r.ok) throw new Error("fixture");
      const folded = serializeMap({ ...r.diagram, nodes: r.diagram.nodes.map((n) => (n.id === "n2" ? { ...n, collapsed: true } : n)) });
      render(<DiagramSection section={section(folded)} />);
      const host = await screen.findByTestId("map-canvas");
      await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
      expect(screen.queryByTestId("map-node-n3")).toBeNull();
      fireEvent.click(screen.getByTestId("diagram-search"));
      const input = (await screen.findByTestId("map-search-input")) as HTMLInputElement;
      fireEvent.change(input, { target: { value: "깊은" } });
      await waitFor(() => expect(count()).toBe("0/1"));
      fireEvent.keyDown(input, { key: "Enter" });
      await flush();
      expect(lastSaved()?.nodes.find((n) => n.id === "n2")?.collapsed).toBeUndefined();
      await waitFor(() => expect(screen.getByTestId("map-node-n3").getAttribute("data-selected")).toBe("true"));
      host.focus();
      fireEvent.keyDown(host, { key: "z", ctrlKey: true });
      await flush();
      expect(lastSaved()?.nodes.find((n) => n.id === "n2")?.collapsed).toBe(true);
    });

    it("도구줄에 맞춤 버튼이 없고, 배경 우클릭 메뉴에 보기·편집 그룹이 있다", async () => {
      await openDoc();
      expect(screen.queryByTestId("diagram-fit")).toBeNull();
      fireEvent.contextMenu(document.querySelector(".react-flow__pane")!);
      for (const id of ["fit", "expand-all", "collapse-all", "arrange", "dir-down", "new-node", "paste-here", "open-text"]) expect(await screen.findByTestId(`map-menu-${id}`)).toBeTruthy();
      fireEvent.click(screen.getByTestId("map-menu-collapse-all"));
      await flush();
      expect(lastSaved()?.nodes.filter((n) => n.collapsed).map((n) => n.id)).toEqual(["n1"]);
    });

    it("잠금(폰·읽기 전용)에서는 편집 그룹이 없다", async () => {
      render(<DiagramSection section={section(body("루트\n  가"))} touch />);
      await screen.findByTestId("map-canvas");
      await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
      fireEvent.contextMenu(document.querySelector(".react-flow__pane")!);
      expect(await screen.findByTestId("map-menu-fit")).toBeTruthy();
      for (const id of ["new-node", "paste-here", "open-text", "expand-all", "collapse-all"]) expect(screen.queryByTestId(`map-menu-${id}`)).toBeNull();
    });

    it("여기에 붙여넣기: 복사한 서브트리가 클릭 자리에 새 루트로 놓인다", async () => {
      const host = await openDoc("루트\n  가나\n  라");
      fireEvent.click(screen.getByTestId("map-node-n2"));
      host.focus();
      fireEvent.keyDown(host, { key: "c", ctrlKey: true });
      fireEvent.contextMenu(document.querySelector(".react-flow__pane")!, { clientX: 300, clientY: 200 });
      fireEvent.click(await screen.findByTestId("map-menu-paste-here"));
      await flush();
      const added = lastSaved()?.nodes.find((n) => n.label === "가나" && n.id !== "n2");
      expect(added).toBeTruthy();
      expect(added?.parent).toBeUndefined(); // 루트로
      expect(lastSaved()?.pos?.[added!.id]).toBeDefined();
    });
  });
});
