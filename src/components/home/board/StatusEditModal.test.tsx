import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent, screen, waitFor } from "@testing-library/react";
import { StatusEditModal } from "./StatusEditModal";
import { useSettingsStore } from "../../../stores/settings";
import { statusColorVar, builtInStatusLabel, normalizeStatusStyle, statusKind } from "../../../lib/status";
import { isPinned } from "./status";
import type { BoardNote } from "../../../lib/commands.gen";

const callMock = vi.fn(async (..._a: unknown[]) => null);
vi.mock("../../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  emitNotice: vi.fn(),
  registerFlush: () => () => {},
  flushAll: async () => {},
}));

beforeEach(() => {
  callMock.mockClear();
  useSettingsStore.setState({ statusStyle: {} });
});

describe("status_style resolver", () => {
  it("덮어쓴 색·이름이 우선, 없으면 기본", () => {
    expect(statusColorVar("done", {})).toBe("var(--ok)");
    expect(statusColorVar("done", { done: { color: "danger" } })).toBe("var(--danger)");
    expect(statusColorVar("custom-id", {})).toBe("var(--accent)");
    expect(builtInStatusLabel("done", { done: { name: "끝" } })).toBe("끝");
  });
  it("손상된 저장값은 버린다", () => {
    expect(normalizeStatusStyle({ a: { color: "#fff", name: " " }, b: "x", c: { color: "ok" } })).toEqual({ c: { color: "ok" } });
    expect(normalizeStatusStyle([])).toEqual({});
  });
  it("열 종류: 저장값 → 내장 기본(내보냄·완료=완료류) → 커스텀·null 은 진행", () => {
    expect(statusKind("in_progress", {})).toBe("active");
    expect(statusKind("exported", {})).toBe("done");
    expect(statusKind("custom-id", {})).toBe("active");
    expect(statusKind(null, {})).toBe("active");
    expect(statusKind("exported", { exported: { kind: "active" } })).toBe("active");
    expect(statusKind("custom-id", { "custom-id": { kind: "waiting" } })).toBe("waiting");
    expect(normalizeStatusStyle({ a: { kind: "archived" }, b: { kind: "reference" } })).toEqual({ b: { kind: "reference" } });
  });
  it("핀 면제는 '완료' 키가 아니라 완료류 종류를 따른다", () => {
    const overdue = { remind: true, end_year: 2000, end_month: 1, end_day: 1 } as BoardNote;
    expect(isPinned(overdue, "in_progress", {})).toBe(true);
    expect(isPinned(overdue, "exported", {})).toBe(false);
    expect(isPinned(overdue, "exported", { exported: { kind: "active" } })).toBe(true);
    expect(isPinned(overdue, "custom-id", { "custom-id": { kind: "done" } })).toBe(false);
  });
  it("핀 기준일 = 종료일, 없으면 시작일 — Rust pin_anchor_ord 와 같은 규칙", () => {
    const n = (o: Partial<BoardNote>) => ({ remind: true, year: 2000, month: null, day: null, end_year: null, end_month: null, end_day: null, ...o }) as BoardNote;
    expect(isPinned(n({ month: 1, day: 1 }), null)).toBe(true); // 시작일만 있는 과거 일정
    expect(isPinned(n({ month: 1, day: 1, end_year: 2999, end_month: 1, end_day: 1 }), null)).toBe(false); // 종료일이 미래
    expect(isPinned(n({ month: 1, day: 1, end_year: 2999, end_month: 1 }), null)).toBe(true); // 종료일 정밀도 모자람 → 시작일
    expect(isPinned(n({}), null)).toBe(false); // 연도만
    expect(isPinned(n({ month: 2, day: 30 }), null)).toBe(false); // 달력에 없는 날
  });
  it("모르는 필드는 보존한다 (새 버전이 더한 필드를 구버전이 지우지 않게)", () => {
    expect(normalizeStatusStyle({ done: { color: "#bad", future: { n: 7 } } })).toEqual({ done: { future: { n: 7 } } });
  });
});

describe("StatusEditModal", () => {
  it("내장 상태: 색·이름을 바꾸면 status_style 로 저장", async () => {
    const onClose = vi.fn();
    render(<StatusEditModal statusKey="done" onClose={onClose} />);
    fireEvent.change(screen.getByTestId("status-edit-name"), { target: { value: "마감" } });
    fireEvent.click(screen.getByTestId("status-edit-color-danger"));
    fireEvent.submit(screen.getByTestId("status-edit-modal"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { status_style: { done: { name: "마감", color: "danger" } } } }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("기본값으로 되돌리고 저장하면 항목이 지워진다", async () => {
    useSettingsStore.setState({ statusStyle: { done: { color: "danger" } } });
    render(<StatusEditModal statusKey="done" onClose={() => {}} />);
    fireEvent.click(screen.getByText("Reset to default"));
    fireEvent.submit(screen.getByTestId("status-edit-modal"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { status_style: {} } }));
  });

  it("종류: 기본과 다르면 kind 로 저장", async () => {
    render(<StatusEditModal statusKey="exported" onClose={() => {}} />);
    fireEvent.click(screen.getByTestId("status-edit-kind-active"));
    fireEvent.submit(screen.getByTestId("status-edit-modal"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { status_style: { exported: { kind: "active" } } } }));
  });

  it("이름·색 저장이 모르는 필드를 지우지 않는다", async () => {
    useSettingsStore.setState({ statusStyle: { done: { color: "danger", future: 1 } } });
    render(<StatusEditModal statusKey="done" onClose={() => {}} />);
    fireEvent.click(screen.getByText("Reset to default"));
    fireEvent.submit(screen.getByTestId("status-edit-modal"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { status_style: { done: { future: 1 } } } }));
  });
});
