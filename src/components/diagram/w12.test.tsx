// W12 — 방향 전환 시 노드 내부(핸들 캐시) 재측정, 묶음 우클릭 메뉴의 접기/펴기.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
beforeAll(() => import("./MapCanvas"), 60_000);

const internalsSpy = vi.fn();
vi.mock("@xyflow/react", async (orig) => {
  const actual = await orig<typeof import("@xyflow/react")>();
  return { ...actual, useUpdateNodeInternals: () => internalsSpy };
});

const updateSectionBodyMock = vi.fn();
vi.mock("../../stores/notes", () => {
  const getState = () => ({ updateSectionBody: updateSectionBodyMock, activeNote: null, selectNote: vi.fn(), savedState: "saved" });
  const useNotesStore = Object.assign((selector?: (s: ReturnType<typeof getState>) => unknown) => (selector ? selector(getState()) : getState()), { getState, setState: vi.fn() });
  return { useNotesStore };
});
vi.mock("../../lib/noteSummaries", () => ({ fetchNoteSummary: vi.fn().mockResolvedValue(null), fetchNoteSummariesMap: vi.fn().mockResolvedValue({}) }));

import { DiagramSection } from "./DiagramSection";
import { parseMap, serializeMap } from "./model";
import { parseText } from "./text";
import { flushAll } from "../../lib/invoke";
import type { Section } from "../../lib/commands.gen";

const section = (body_md: string): Section => ({ id: "sec-1", name: "Map", body_md, position: 0, kind: "diagram" });
const body = (text: string) => {
  const r = parseText(text);
  if (!r.ok) throw new Error("fixture");
  return serializeMap(r.diagram);
};
const lastSaved = () => parseMap(updateSectionBodyMock.mock.calls[updateSectionBodyMock.mock.calls.length - 1]?.[1]);
const flush = () => act(async () => void (await flushAll()));

describe("W12", () => {
  beforeEach(() => {
    updateSectionBodyMock.mockReset();
    updateSectionBodyMock.mockResolvedValue(undefined);
    internalsSpy.mockClear();
  });

  it("방향을 바꾸면(핸들 구성이 달라지면) 전 노드의 내부(핸들 위치 캐시)를 다시 잰다 — 안 바뀌면 안 잰다", async () => {
    render(<DiagramSection section={section(body("루트\n  가\n  나"))} />);
    await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n3")).toBeTruthy());
    await waitFor(() => expect(internalsSpy).toHaveBeenCalled());
    internalsSpy.mockClear();
    fireEvent.click(screen.getByTestId("diagram-dir-down"));
    await waitFor(() => expect(internalsSpy).toHaveBeenCalledWith(expect.arrayContaining(["n1", "n2", "n3"])));
    internalsSpy.mockClear();
    await flush();
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    expect(internalsSpy).not.toHaveBeenCalled(); // 같은 방향에서 다시 렌더돼도 재측정 폭주 없음
  });

  it("다중 선택 우클릭 메뉴: 하위 있는 노드만 접기, 전부 접혔으면 \"펴기\", 한 번의 Ctrl+Z 로 복구", async () => {
    render(<DiagramSection section={section(body("루트\n  가\n    가1\n  나\n    나1"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
    host.focus();
    fireEvent.keyDown(host, { key: "a", ctrlKey: true });
    fireEvent.contextMenu(screen.getByTestId("map-node-n2"));
    const fold = await screen.findByTestId("map-menu-fold");
    expect(fold.textContent).toMatch(/접기|Collapse/);
    fireEvent.click(fold);
    await flush();
    expect(lastSaved()?.nodes.filter((n) => n.collapsed).map((n) => n.id)).toEqual(["n1", "n2", "n4"]);
    host.focus();
    fireEvent.keyDown(host, { key: "z", ctrlKey: true });
    await flush();
    expect(lastSaved()?.nodes.some((n) => n.collapsed)).toBe(false);
  });

  it("Space 도 묶음 접기를 같은 함수로 한다(선택 두 개)", async () => {
    render(<DiagramSection section={section(body("루트\n  가\n    가1\n  나\n    나1"))} />);
    const host = await screen.findByTestId("map-canvas");
    await waitFor(() => expect(screen.getByTestId("map-node-n2")).toBeTruthy());
    host.focus();
    fireEvent.click(screen.getByTestId("map-node-n2"));
    fireEvent.click(screen.getByTestId("map-node-n4"), { shiftKey: true });
    host.focus();
    fireEvent.keyDown(host, { key: " " });
    await flush();
    expect(lastSaved()?.nodes.filter((n) => n.collapsed).map((n) => n.id)).toEqual(["n2", "n4"]);
  });
});
