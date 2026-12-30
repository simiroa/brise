import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DueReminder } from "./commands.gen";

const callMock = vi.fn();
vi.mock("./invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  emitNotice: vi.fn(),
}));
const patchMock = vi.fn();
vi.mock("../stores/notes", () => ({ useNotesStore: { getState: () => ({ patchNoteSummary: () => {}, activeNote: null }) } }));
const noticeKeys: { key: string }[] = [];
vi.mock("./frameNotices", () => ({ useFrameNotices: (pick: (s: { notices: { key: string }[] }) => unknown) => pick({ notices: noticeKeys }) }));
vi.mock("./frameNoticesMirror", () => ({ useMirroredNotices: () => [] }));
vi.mock("./primaryDate", () => ({ patchDateRow: (...a: unknown[]) => patchMock(...a) }));

import { dismissReminder, fetchDueReminders, reminderNoticeKey, useUnnoticedReminders } from "./reminders";

const row = (id: string): DueReminder => ({ note_id: id, title: id, kind: "overdue", fire_at: null, related_date_id: "d" }) as DueReminder;

describe("reminders", () => {
  beforeEach(() => {
    callMock.mockReset().mockResolvedValue({ items: [] });
    patchMock.mockReset();
  });

  it("벨과 브리프의 조회는 한 요청을 나눠 쓰고, fresh 와 끄기 뒤에는 다시 읽는다", async () => {
    await Promise.all([fetchDueReminders("w", false), fetchDueReminders("w", false)]);
    expect(callMock).toHaveBeenCalledTimes(1);
    await fetchDueReminders("w", true);
    expect(callMock).toHaveBeenCalledTimes(2);
    patchMock.mockResolvedValue(undefined);
    await dismissReminder(row("a"), () => {});
    await fetchDueReminders("w", false);
    expect(callMock).toHaveBeenCalledTimes(3);
  });

  it("끄기가 실패하면 그 항목만 원래 자리로 — 그 사이 바뀐 목록은 그대로", async () => {
    let items = [row("a"), row("b"), row("c")];
    const update = (fn: (v: DueReminder[]) => DueReminder[]) => {
      items = fn(items);
    };
    patchMock.mockImplementation(async () => {
      items = [...items, row("d")];
      throw { code: "IO", message: "x" };
    });
    await dismissReminder(row("b"), update);
    expect(items.map((r) => r.note_id)).toEqual(["a", "b", "c", "d"]);
  });

  it("앱 알림 행으로 떠 있는 일정은 목록에서 빠진다(다른 날짜 행은 남는다)", () => {
    noticeKeys.push({ key: reminderNoticeKey("a", "d", "2026-11-27") });
    const items = [row("a"), row("b"), { ...row("a"), related_date_id: null }];
    const { result } = renderHook(() => useUnnoticedReminders(items));
    expect(result.current).toEqual([items[1], items[2]]);
  });
});
