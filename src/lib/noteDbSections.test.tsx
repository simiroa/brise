import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const note = { note: { id: "n1" }, sections: [] as unknown[] };
const state = { activeNote: note, activeDraft: false };
vi.mock("../stores/notes", () => ({ useNotesStore: (sel: (s: typeof state) => unknown) => sel(state) }));
const callSilent = vi.fn(async (..._a: unknown[]) => ({ sections: [{ id: "s1", body_md: "a" }, { id: "s2", body_md: "b" }] }));
vi.mock("./invoke", () => ({ callSilent: (...a: unknown[]) => callSilent(...a), flushAll: vi.fn() }));

import { noteSections, useDbSectionsSync } from "./noteDbSections";
import { useUiStore } from "../stores/ui";

describe("useDbSectionsSync", () => {
  it("섹션 저장 신호는 note_get 없이 그 섹션만 갈아 끼우고, 연달아 와도 하나도 놓치지 않는다", async () => {
    renderHook(() => useDbSectionsSync());
    await act(async () => {});
    expect(callSilent).toHaveBeenCalledTimes(1);
    act(() => {
      useUiStore.getState().notifySectionSaved("s1", "새 a");
      useUiStore.getState().notifySectionSaved("s2", "새 b");
    });
    expect(callSilent).toHaveBeenCalledTimes(1);
    expect(noteSections(note as never).map((s) => s.body_md)).toEqual(["새 a", "새 b"]);
    await act(async () => {
      useUiStore.getState().notifySectionSaved("s-new", "x"); // 캐시에 없는 섹션 — 다시 읽는다
    });
    expect(callSilent).toHaveBeenCalledTimes(2);
  });
});
