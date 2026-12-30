// PLAN-2026-09-11 사이드바 W1 D5 — createNoteForRange 의 IPC 순서. replacePrimaryDate 자체는
// stores/notes.smoke.test.ts 가 이미 본다.
import { describe, it, expect, vi, beforeEach } from "vitest";

const callMock = vi.fn();
vi.mock("./invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
}));

const loadTreeMock = vi.fn(async () => {
  order.push("loadTree");
});
const order: string[] = [];
const selectNoteMock = vi.fn(async () => {
  order.push("selectNote");
});
const ensureInboxIdMock = vi.fn(async () => "inbox-ensured");
let inboxId: string | null = "inbox";
vi.mock("../stores/notes", () => ({
  useNotesStore: {
    getState: () => ({ inboxId, ensureInboxId: ensureInboxIdMock, loadTree: loadTreeMock, selectNote: selectNoteMock }),
  },
}));

const bumpMock = vi.fn();
vi.mock("./noteQuery", () => ({ bumpNoteQueryVersion: () => bumpMock() }));

import { createNoteForRange, createNoteWithDates, planDateRemoval } from "./primaryDate";

const NOTE = { year: 2026, month: 9, day: 11, end_year: null, end_month: null, end_day: null };

function wireCalls() {
  callMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "note_create") return { note: { id: "n1", ...NOTE } };
    if (cmd === "note_get") return { note: { id: args.id, ...NOTE } };
    if (cmd === "note_dates_list") return { dates: [{ id: "d0", position: 0, ...NOTE }] };
    return undefined;
  });
}

const calls = () => callMock.mock.calls.map((c) => c[0] as string);

describe("createNoteForRange", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    inboxId = "inbox";
    wireCalls();
  });

  it("ⓐ 하루면 note_create 만 — 종료 트리플을 붙이지 않는다", async () => {
    const id = await createNoteForRange("2026-09-11", "2026-09-11", { title: "  x  " });
    expect(id).toBe("n1");
    expect(calls()).toEqual(["note_create"]);
    expect(callMock.mock.calls[0][1]).toEqual({
      folder_id: "inbox",
      title: "x",
      year: 2026,
      month: 9,
      day: 11,
    });
  });

  it("ⓑ 기간이면 note_create 뒤 replacePrimaryDate 로 end 트리플 (역순 입력도 정렬)", async () => {
    const id = await createNoteForRange("2026-09-13", "2026-09-11");
    expect(id).toBe("n1");
    expect(calls()).toEqual(["note_create", "note_get", "note_dates_list", "note_date_update", "note_get"]);
    const update = callMock.mock.calls.find((c) => c[0] === "note_date_update")![1] as Record<string, unknown>;
    expect(update).toMatchObject({ id: "d0", year: 2026, month: 9, day: 11, end_year: 2026, end_month: 9, end_day: 13 });
  });

  it("ⓒ 성공하면 loadTree 와 bumpNoteQueryVersion 을 부른다; inbox 없으면 ensureInboxId", async () => {
    inboxId = null;
    await createNoteForRange("2026-09-11", "2026-09-11");
    expect(ensureInboxIdMock).toHaveBeenCalledTimes(1);
    expect(callMock.mock.calls[0][1]).toMatchObject({ folder_id: "inbox-ensured" });
    expect(loadTreeMock).toHaveBeenCalledTimes(1);
    expect(bumpMock).toHaveBeenCalledTimes(1);
  });

  it("ⓓ note_create 실패면 null — replacePrimaryDate·loadTree·bump 는 안 부른다, throw 도 없다", async () => {
    callMock.mockRejectedValueOnce(new Error("boom"));
    await expect(createNoteForRange("2026-09-11", "2026-09-13")).resolves.toBeNull();
    expect(calls()).toEqual(["note_create"]);
    expect(loadTreeMock).not.toHaveBeenCalled();
    expect(bumpMock).not.toHaveBeenCalled();
  });

  it("잘못된 ISO 는 IPC 없이 null", async () => {
    await expect(createNoteForRange("nope", "2026-09-11")).resolves.toBeNull();
    expect(callMock).not.toHaveBeenCalled();
  });
});

describe("createNoteWithDates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    inboxId = "inbox";
    wireCalls();
  });

  it("ⓔ 연·월 정밀도는 그대로 넘긴다 — ISO 일자로 바꾸면 잃는 정밀도", async () => {
    await createNoteWithDates({ year: 2026, month: null, day: null }, null);
    expect(callMock.mock.calls[0][1]).toMatchObject({ year: 2026, month: null, day: null });
  });

  it("ⓕ open 이면 loadTree 다음에 selectNote — 트리에 없는 노트를 먼저 고르지 않는다", async () => {
    const id = await createNoteWithDates({ year: 2026, month: 9, day: 11 }, null, { open: true });
    expect(id).toBe("n1");
    expect(order).toEqual(["loadTree", "selectNote"]);
    expect(selectNoteMock).toHaveBeenCalledWith("n1");
  });

  it("ⓖ open 이 아니면 열지 않는다; folderId 가 인박스보다 우선한다", async () => {
    await createNoteWithDates({ year: 2026, month: 9, day: 11 }, null, { folderId: "f9" });
    expect(selectNoteMock).not.toHaveBeenCalled();
    expect(callMock.mock.calls[0][1]).toMatchObject({ folder_id: "f9" });
    expect(ensureInboxIdMock).not.toHaveBeenCalled();
  });

  it("ⓘ 만든 뒤 loadTree 가 실패해도 id 를 돌려준다 — null 이면 호출자가 같은 노트를 또 만든다", async () => {
    loadTreeMock.mockRejectedValueOnce(new Error("tree"));
    await expect(createNoteWithDates({ year: 2026, month: 9, day: 11 }, null)).resolves.toBe("n1");
    expect(bumpMock).toHaveBeenCalledTimes(1);
  });

  it("ⓙ 종료 날짜 붙이기가 실패해도 id 를 돌려주고 갱신은 계속한다", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_create") return { note: { id: "n1", ...NOTE } };
      throw new Error("update failed");
    });
    const end = { year: 2026, month: 9, day: 13 };
    await expect(createNoteWithDates({ year: 2026, month: 9, day: 11 }, end)).resolves.toBe("n1");
    expect(loadTreeMock).toHaveBeenCalledTimes(1);
  });

  it("ⓗ 열기 실패는 null 이 아니다 — 노트는 이미 만들어졌다", async () => {
    selectNoteMock.mockRejectedValueOnce(new Error("boom"));
    await expect(createNoteWithDates({ year: 2026, month: 9, day: 11 }, null, { open: true })).resolves.toBe("n1");
    expect(loadTreeMock).toHaveBeenCalledTimes(1);
  });
});

describe("planDateRemoval", () => {
  const r = (id: string, position: number) => ({ id, position });
  it.each([
    ["related row", r("b", 1), [r("a", 0), r("b", 1)], { kind: "remove" }],
    ["primary with related rows → lowest position promoted", r("a", 0), [r("a", 0), r("c", 2), r("b", 1)], { kind: "promote", nextId: "b" }],
    ["lone primary", r("a", 0), [r("a", 0)], { kind: "clear" }],
  ])("%s", (_name, row, rows, expected) => {
    expect(planDateRemoval(row, rows)).toEqual(expected);
  });
});
