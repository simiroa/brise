import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent } from "@testing-library/react";
import type React from "react";
import {
  consumeDragClick,
  folderDropZone,
  folderRowProps,
  isOutsideViewport,
  noteDropTargetProps,
  registerFolderDropHandler,
  registerNoteDragDwellHandler,
  registerNoteDropHandler,
  SPRING_OPEN_MS,
  startNoteDrag,
} from "./noteDrag";
import { DETACH_DWELL_MS } from "./pointerContract";

// jsdom 뷰포트 = 1024×768. 레이아웃이 없어 elementFromPoint 는 테스트가 지정한다.
const W = window.innerWidth;
let under: Element | null = null;

function down(x = 100, y = 100) {
  return { button: 0, clientX: x, clientY: y } as unknown as React.PointerEvent;
}
const move = (x: number, y: number) => fireEvent.pointerMove(window, { clientX: x, clientY: y });
const up = (x: number, y: number) => fireEvent.pointerUp(window, { clientX: x, clientY: y, screenX: 2000, screenY: 50 });
const ghost = () => document.querySelector<HTMLElement>(".note-drag-ghost");

describe("isOutsideViewport", () => {
  it("밖·가장자리 4px 이내는 밖, 안쪽은 안", () => {
    expect(isOutsideViewport(-10, 300, 1000, 800)).toBe(true);
    expect(isOutsideViewport(4, 300, 1000, 800)).toBe(true);
    expect(isOutsideViewport(996, 300, 1000, 800)).toBe(true);
    expect(isOutsideViewport(500, 799, 1000, 800)).toBe(true);
    expect(isOutsideViewport(5, 5, 1000, 800)).toBe(false);
    expect(isOutsideViewport(500, 400, 1000, 800)).toBe(false);
  });
});

describe("startNoteDrag — 창 밖 분리(onOutsideDrop)", () => {
  const onOutsideDrop = vi.fn();
  const handler = vi.fn();
  let unregister: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    onOutsideDrop.mockReset();
    handler.mockReset();
    under = null;
    (document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => under;
    unregister = registerNoteDropHandler(handler);
  });
  afterEach(() => {
    unregister();
    vi.useRealTimers();
  });

  const drag = () =>
    startNoteDrag(down(), "n1", "Sec", {
      section: { id: "s1", noteId: "n1" },
      outsideLabel: "Release",
      onOutsideDrop,
    });

  it("가장자리에 600ms 머문 뒤 놓으면 screen 좌표로 onOutsideDrop, 드롭 핸들러는 안 부른다", () => {
    drag();
    move(W - 2, 100);
    vi.advanceTimersByTime(DETACH_DWELL_MS - 1);
    expect(ghost()!.textContent).toBe("Sec");
    vi.advanceTimersByTime(1);
    expect(ghost()!.textContent).toBe("Release");
    up(W - 2, 100);
    expect(onOutsideDrop).toHaveBeenCalledWith(2000, 50);
    expect(handler).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
  });

  it("무장 전에 놓으면 아무 일도 없다", () => {
    drag();
    move(W + 50, 100);
    vi.advanceTimersByTime(DETACH_DWELL_MS - 100);
    up(W + 50, 100);
    expect(onOutsideDrop).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("무장 뒤 창 안으로 돌아오면 해제 — 고스트 원복, 재진출 시 타이머 재시작", () => {
    drag();
    move(-20, 100);
    vi.advanceTimersByTime(DETACH_DWELL_MS);
    expect(ghost()!.textContent).toBe("Release");
    move(300, 300);
    expect(ghost()!.textContent).toBe("Sec");
    move(-20, 100);
    vi.advanceTimersByTime(DETACH_DWELL_MS - 1);
    up(-20, 100);
    expect(onOutsideDrop).not.toHaveBeenCalled();
  });

  it("가장자리라도 커서 아래 드롭 대상이 있으면 밖이 아니다 — 기존 드롭으로 간다", () => {
    const row = document.createElement("div");
    row.setAttribute("data-note-drop-target", "note:n2");
    document.body.appendChild(row);
    under = row;
    drag();
    move(2, 100);
    vi.advanceTimersByTime(DETACH_DWELL_MS * 2);
    expect(ghost()!.textContent).toBe("Sec");
    up(2, 100);
    expect(onOutsideDrop).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledWith("n1", "note:n2", 2, 100, undefined, { id: "s1", noteId: "n1" });
    row.remove();
  });

  it("무장 상태라도 pointercancel 이면 아무 일도 없다", () => {
    drag();
    move(-20, 100);
    vi.advanceTimersByTime(DETACH_DWELL_MS);
    fireEvent.pointerCancel(window, { clientX: -20, clientY: 100 });
    expect(onOutsideDrop).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
  });

  it("창 blur·Escape 는 취소 — 고스트·리스너가 남지 않아 이후 pointerup 이 드롭하지 않는다", () => {
    for (const cancel of [() => fireEvent.blur(window), () => fireEvent.keyDown(window, { key: "Escape" })]) {
      drag();
      move(-20, 100);
      vi.advanceTimersByTime(DETACH_DWELL_MS);
      cancel();
      expect(ghost()).toBeNull();
      up(-20, 100);
      expect(onOutsideDrop).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it("onOutsideDrop 이 없는 드래그(노트)는 창 밖에 오래 머물러도 무장되지 않는다", () => {
    startNoteDrag(down(), "n1", "Note");
    move(-20, 100);
    vi.advanceTimersByTime(DETACH_DWELL_MS * 3);
    expect(ghost()!.textContent).toBe("Note");
    up(-20, 100);
    expect(handler).not.toHaveBeenCalled();
  });
});

// ── 폴더 드래그(트리에서 폴더 끌어 옮기기) ──

/** 높이 40px(top 100) 폴더 행. jsdom 은 레이아웃이 없어 rect 를 박아 둔다. */
function folderRow(id: string, sub = false, lock: { bundle?: boolean; inBundle?: boolean } = {}): HTMLElement {
  const el = document.createElement("div");
  for (const [k, v] of Object.entries({ ...noteDropTargetProps(`folder:${id}`), ...folderRowProps(sub, lock) })) el.setAttribute(k, v);
  el.getBoundingClientRect = () =>
    ({ top: 100, height: 40, bottom: 140, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

describe("folderDropZone", () => {
  const plain = { id: "me", hasChildren: false };
  const parent = { id: "me", hasChildren: true };
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("최상위 행: 위 25% 앞 · 가운데 안 · 아래 25% 뒤", () => {
    const row = folderRow("f");
    expect(folderDropZone(row, 105, plain)).toBe("before");
    expect(folderDropZone(row, 120, plain)).toBe("inside");
    expect(folderDropZone(row, 135, plain)).toBe("after");
  });

  it("하위 폴더 행이나 하위 폴더를 가진 폴더를 끌 때는 안이 없고 반씩 앞/뒤", () => {
    const sub = folderRow("c", true);
    expect(folderDropZone(sub, 115, plain)).toBe("before");
    expect(folderDropZone(sub, 125, plain)).toBe("after");
    const top = folderRow("f");
    expect(folderDropZone(top, 121, parent)).toBe("after");
    expect(folderDropZone(top, 119, parent)).toBe("before");
  });

  it("묶음 잠금: 묶음 행은 앞뒤 없음·역할 폴더만 안으로, 묶음 안 행 사이엔 잠긴 형제만, 잠긴 폴더는 밖 어디에도 못 감", () => {
    const bundle = folderRow("b", false, { bundle: true });
    expect(folderDropZone(bundle, 105, plain)).toBeNull();
    expect(folderDropZone(bundle, 135, plain)).toBeNull();
    expect(folderDropZone(bundle, 120, { ...plain, brainRole: true })).toBe("inside");
    const locked = { ...plain, locked: true, brainRole: true };
    expect(folderDropZone(bundle, 120, locked)).toBeNull();
    const inside = folderRow("w", true, { inBundle: true });
    expect(folderDropZone(inside, 115, plain)).toBeNull();
    expect(folderDropZone(inside, 115, locked)).toBe("before");
    expect(folderDropZone(folderRow("f"), 120, locked)).toBeNull();
    expect(folderDropZone(folderRow("c", true), 115, locked)).toBeNull();
  });

  it("자기 자신 위, 하위 폴더를 가진 폴더를 하위 폴더 행 위로 = null", () => {
    expect(folderDropZone(folderRow("me"), 120, plain)).toBeNull();
    expect(folderDropZone(folderRow("c", true), 105, parent)).toBeNull();
  });
});

describe("startNoteDrag — 폴더 드래그 · 스프링 열기", () => {
  const noteHandler = vi.fn();
  const folderHandler = vi.fn();
  const dwell = vi.fn();
  let offs: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    noteHandler.mockReset();
    folderHandler.mockReset();
    dwell.mockReset();
    under = null;
    (document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => under;
    offs = [registerNoteDropHandler(noteHandler), registerFolderDropHandler(folderHandler), registerNoteDragDwellHandler(dwell)];
  });
  afterEach(() => {
    offs.forEach((o) => o());
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const dragFolder = (hasChildren = false, onDragStart?: () => void) =>
    startNoteDrag(down(10, 10), "me", "Me", { folder: { id: "me", hasChildren }, onDragStart });

  it("폴더 행 위 아래쪽 1/4 에 놓으면 폴더 핸들러로 after — 노트 핸들러는 안 부른다", () => {
    const row = folderRow("f");
    under = row;
    const start = vi.fn();
    dragFolder(false, start);
    move(50, 136);
    expect(start).toHaveBeenCalledTimes(1);
    expect(row.classList.contains("note-drop-after")).toBe(true);
    move(50, 120);
    expect(row.classList.contains("note-drop-after")).toBe(false);
    expect(row.classList.contains("note-drop-over")).toBe(true);
    move(50, 104);
    expect(row.classList.contains("note-drop-before")).toBe(true);
    up(50, 136);
    expect(folderHandler).toHaveBeenCalledWith("me", "f", "after");
    expect(noteHandler).not.toHaveBeenCalled();
    expect(row.className).toBe("");
  });

  it("폴더 드래그는 미분류 헤더(folder: 대상이지만 폴더 행 표식 없음)를 받지 않는다", () => {
    const inbox = document.createElement("div");
    inbox.setAttribute("data-note-drop-target", "folder:inbox");
    document.body.appendChild(inbox);
    under = inbox;
    dragFolder();
    move(50, 120);
    expect(inbox.classList.contains("note-drop-over")).toBe(false);
    up(50, 120);
    expect(folderHandler).not.toHaveBeenCalled();
    expect(noteHandler).not.toHaveBeenCalled();
  });

  it("노트 드래그는 폴더 행을 예전처럼 받는다(폴더 핸들러로는 안 간다)", () => {
    under = folderRow("f");
    startNoteDrag(down(10, 10), "n1", "Note");
    move(50, 120);
    up(50, 120);
    expect(noteHandler).toHaveBeenCalledWith("n1", "folder:f", 50, 120, undefined, undefined);
    expect(folderHandler).not.toHaveBeenCalled();
  });

  it("같은 대상 위에 SPRING_OPEN_MS 머물면 dwell 한 번, 대상이 바뀌면 다시 센다, 끝나면 멈춘다", () => {
    const a = folderRow("a");
    const b = folderRow("b");
    under = a;
    startNoteDrag(down(10, 10), "n1", "Note");
    move(50, 120);
    vi.advanceTimersByTime(SPRING_OPEN_MS - 100);
    move(52, 121); // 같은 대상 — 타이머 유지
    vi.advanceTimersByTime(100);
    expect(dwell).toHaveBeenCalledWith("folder:a");
    under = b;
    move(50, 120);
    vi.advanceTimersByTime(SPRING_OPEN_MS - 1);
    expect(dwell).toHaveBeenCalledTimes(1);
    under = a;
    move(50, 120); // 다시 a — b 타이머는 버려진다
    vi.advanceTimersByTime(SPRING_OPEN_MS - 1);
    up(50, 120);
    vi.advanceTimersByTime(SPRING_OPEN_MS * 2);
    expect(dwell).toHaveBeenCalledTimes(1);
  });

  it("자기 행 위(놓을 수 없는 자리)에서는 dwell 도 드롭도 없다", () => {
    under = folderRow("me");
    dragFolder();
    move(50, 120);
    vi.advanceTimersByTime(SPRING_OPEN_MS * 2);
    expect(dwell).not.toHaveBeenCalled();
    up(50, 120);
    expect(folderHandler).not.toHaveBeenCalled();
  });

  it("드래그가 끝난 직후 click 한 번은 consumeDragClick 이 삼키고, 단순 클릭은 삼키지 않는다", () => {
    under = folderRow("me");
    dragFolder();
    move(50, 120);
    up(50, 120);
    expect(consumeDragClick()).toBe(true);
    expect(consumeDragClick()).toBe(false);
    dragFolder();
    up(10, 10); // 임계값을 못 넘긴 클릭
    expect(consumeDragClick()).toBe(false);
  });
});
