import { describe, it, expect, vi, beforeEach } from "vitest";

const store = new Map<string, { value: string; savedAt: number }>();
vi.mock("./syncQueue", () => ({
  cachePut: vi.fn(async (k: string, v: string) => { store.set(k, { value: v, savedAt: 1000 }); return true; }),
  readableNoteIds: async () => null,
  cacheGet: vi.fn(async (k: string) => store.get(k) ?? null),
}));
vi.mock("../lib/diag", () => ({ reportFallback: vi.fn() }));

import { cachePut } from "./syncQueue";
import { KEY_RECENT_IDS, listViewed, readCachedNote, RECENT_MAX, rememberViewed } from "./recentViewed";

const detail = (id: string, title = id) => ({ note: { id, title }, sections: [], sources: [], attachments: [] }) as never;
beforeEach(() => store.clear());

describe("recentViewed — 읽기용 사본", () => {
  it("열어 본 노트를 사본(note:<id>)·최근 목록(recent:meta)·셸 미리받기 id 목록(recent:ids)에 남긴다", async () => {
    await rememberViewed(detail("a", "첫"));
    await rememberViewed(detail("b", "둘"));
    await rememberViewed(detail("a", "첫 다시"));
    expect((await listViewed()).map((x) => [x.id, x.title])).toEqual([["a", "첫 다시"], ["b", "둘"]]);
    expect(JSON.parse(store.get(KEY_RECENT_IDS)!.value)).toEqual(["a", "b"]);
    expect((await readCachedNote("b"))!.detail.note.title).toBe("둘");
    expect((await readCachedNote("b"))!.savedAt).toBe(1000);
  });
  it("최근 50개까지만 — 넘으면 가장 오래된 것부터 목록에서 빠진다", async () => {
    for (let i = 0; i < RECENT_MAX + 5; i++) await rememberViewed(detail(`n${i}`));
    const l = await listViewed();
    expect(l.length).toBe(RECENT_MAX);
    expect(l[0].id).toBe(`n${RECENT_MAX + 4}`);
  });
  it("does not advertise a failed write", async () => {
    vi.mocked(cachePut).mockResolvedValueOnce(false);
    await rememberViewed(detail("missing"));
    expect(await listViewed()).toEqual([]);
  });
  it("keeps both concurrent opens and repairs stale background IDs on restart", async () => {
    await Promise.all(["a","b"].map(id => rememberViewed(detail(id))));
    expect((await listViewed()).map(x => x.id)).toEqual(["b","a"]);
    store.delete(KEY_RECENT_IDS);
    store.delete("note:b");
    const recent = await listViewed();
    expect(recent.map(x => x.offline)).toEqual([false,true]);
    expect(JSON.parse(store.get(KEY_RECENT_IDS)!.value)).toEqual(["b","a"]);
  });
  it("keeps the last committed list when metadata fails and ignores malformed copies", async () => {
    await rememberViewed(detail("a"));
    vi.mocked(cachePut).mockImplementationOnce(async (key, value) => {
      store.set(key, { value, savedAt: 2000 });
      return true;
    }).mockResolvedValueOnce(false);
    await rememberViewed(detail("b"));
    store.set("note:a", { value: JSON.stringify(detail("wrong")), savedAt: 1000 });
    expect((await listViewed()).map(x => [x.id,x.offline])).toEqual([["a",false]]);
    expect(JSON.parse(store.get(KEY_RECENT_IDS)!.value)).toEqual(["a"]);
  });
  it("stops a pending update when the native bridge changes", async () => {
    vi.mocked(cachePut).mockImplementationOnce(async () => {
      vi.stubGlobal("BriseNative", {});
      return true;
    });
    try {
      await rememberViewed(detail("a"));
      expect(store.has("recent:meta")).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });
  it("사본이 없으면 null", async () => expect(await readCachedNote("nope")).toBeNull());
});
