import { describe, it, expect, vi, beforeEach } from "vitest";

const nativeRequest = vi.fn();
vi.mock("../lib/nativeBridge", () => ({
  getNativeBridge: () => ({ postMessage: () => {}, onmessage: null }),
  nativeRequest: (...a: unknown[]) => nativeRequest(...a),
  NativeRequestError: class extends Error {
    constructor(public code: string) {
      super(code);
    }
  },
}));
vi.mock("../lib/diag", () => ({ reportFallback: vi.fn() }));

import { addDraftAtt, ATTACH_CHUNK_BYTES, QUEUE_SCHEMA_VERSION, bytesToBase64, enqueue, queueList, queueStatus, type QueueItemV1 } from "./syncQueue";

const ITEM = (atts: QueueItemV1["atts"] = []): QueueItemV1 => ({
  v: QUEUE_SCHEMA_VERSION,
  id: "7b1f0c2e-3a4d-4e5f-8a6b-9c0d1e2f3a4b",
  createdAt: "2026-12-02T09:00:00.000Z",
  note: { title: "폰 메모", bodyMd: "글" },
  atts,
});

beforeEach(() => nativeRequest.mockReset());

describe("queueStatus / queueList", () => {
  it("셸 응답을 화면 모양으로 옮긴다(숫자·불리언·null 정규화)", async () => {
    nativeRequest.mockResolvedValue({ ok: true, pending: 2, stuck: 1, hasConn: true, reachable: false, running: false, lastOkAt: 5, lastTryAt: 9, lastError: null });
    expect(await queueStatus()).toEqual({ pending: 2, stuck: 1, hasConn: true, reachable: false, running: false, lastOkAt: 5, lastTryAt: 9, lastError: null });
  });

  it("구형 셸(unknown_type)·응답 없음은 null — 화면은 '대기열 없음'으로 그린다", async () => {
    nativeRequest.mockResolvedValueOnce({ ok: false, error: "unknown_type" });
    expect(await queueStatus()).toBeNull();
    nativeRequest.mockRejectedValueOnce(new Error("timeout"));
    expect(await queueStatus()).toBeNull();
  });

  it("목록은 요약만 받아 필드를 정규화한다", async () => {
    nativeRequest.mockResolvedValue({ ok: true, items: [{ id: "a", title: "t", createdAt: "x", noteDone: true, attTotal: 3, attDone: 1, blocked: null, lastError: "too_large", tries: 2 }] });
    const [it] = await queueList();
    expect(it).toMatchObject({ id: "a", noteDone: true, attTotal: 3, attDone: 1, blocked: null, lastError: "too_large", tries: 2 });
  });
});

describe("addDraftAtt", () => {
  const att = { id: "a", name: "a.png", mime: "image/png", size: ATTACH_CHUNK_BYTES + 1 };
  it("두 번째 청크 실패 시 메타와 파일을 정리한다", async () => {
    nativeRequest.mockResolvedValue({ ok: true }).mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, error: "io" });
    const blob = { size: att.size, slice: () => ({ arrayBuffer: async () => new ArrayBuffer(1) }) } as Blob;
    expect(await addDraftAtt("d", att, blob)).toEqual({ ok: false, error: "io" });
    expect(nativeRequest.mock.calls.map(c => c[0])).toEqual(["queueAddAtt", "queueAttach", "queueAttach", "queueDropAtt"]);
  });
  it("빈 파일은 등록하지 않는다", async () => {
    expect((await addDraftAtt("d", { ...att, size: 0 }, new Blob())).ok).toBe(false);
    expect(nativeRequest).not.toHaveBeenCalled();
  });
});

describe("enqueue — put → attach(청크, offset) → seal", () => {
  it("첨부가 없으면 put 다음 바로 seal 이다", async () => {
    nativeRequest.mockResolvedValue({ ok: true });
    expect(await enqueue(ITEM())).toEqual({ ok: true });
    expect(nativeRequest.mock.calls.map((c) => c[0])).toEqual(["queuePut", "queueSeal"]);
  });

  it("큰 첨부는 청크로 쪼개 offset 을 이어 붙여 보내고, 마지막에 seal 한다", async () => {
    nativeRequest.mockResolvedValue({ ok: true });
    const size = ATTACH_CHUNK_BYTES * 2 + 10;
    const att = { id: "att-1", name: "a.jpg", mime: "image/jpeg", size };
    const r = await enqueue(ITEM([att]), { "att-1": new Blob([new Uint8Array(size)]) });
    expect(r).toEqual({ ok: true });
    const attaches = nativeRequest.mock.calls.filter((c) => c[0] === "queueAttach").map((c) => c[1] as { offset: number; data: string });
    expect(attaches.map((a) => a.offset)).toEqual([0, ATTACH_CHUNK_BYTES, ATTACH_CHUNK_BYTES * 2]);
    expect(nativeRequest.mock.calls[nativeRequest.mock.calls.length - 1][0]).toBe("queueSeal");
  });

  it("셸이 청크를 거절하면(bad_offset 등) seal 하지 않고 오류를 돌려준다 — 반쪽 항목이 올라가지 않는다", async () => {
    nativeRequest.mockImplementation(async (type: string) => (type === "queueAttach" ? { ok: false, error: "bad_offset:0" } : { ok: true }));
    const att = { id: "att-1", name: "a.jpg", mime: "image/jpeg", size: 4 };
    const r = await enqueue(ITEM([att]), { "att-1": new Blob([new Uint8Array(4)]) });
    expect(r).toEqual({ ok: false, error: "bad_offset:0" });
    expect(nativeRequest.mock.calls.some((c) => c[0] === "queueSeal")).toBe(false);
  });

  it("선언한 크기와 실제 Blob 크기가 다르면 아무것도 보내지 않고 거절한다", async () => {
    nativeRequest.mockResolvedValue({ ok: true });
    const att = { id: "att-1", name: "a.jpg", mime: "image/jpeg", size: 99 };
    const r = await enqueue(ITEM([att]), { "att-1": new Blob([new Uint8Array(4)]) });
    expect(r).toEqual({ ok: false, error: "att_size_mismatch" });
    expect(nativeRequest.mock.calls.some((c) => c[0] === "queueSeal")).toBe(false);
  });

  it("put 거절(예: bad_id)은 그대로 전한다", async () => {
    nativeRequest.mockResolvedValueOnce({ ok: false, error: "bad_id" });
    expect(await enqueue({ ...ITEM(), id: "x" })).toEqual({ ok: false, error: "bad_id" });
  });
});

describe("bytesToBase64", () => {
  it("큰 입력도 쪼개서 인코딩하고 원본과 같다", () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 251);
    const back = Uint8Array.from(atob(bytesToBase64(bytes)), (c) => c.charCodeAt(0));
    expect(back.length).toBe(bytes.length);
    expect(back[99_999]).toBe(bytes[99_999]);
  });
});

describe("초안 ↔ 올리기 경계", () => {
  it("putDraft 는 seal 하지 않는다 — 쓰는 중인 항목은 올라가지 않는다", async () => {
    const { putDraft } = await import("./syncQueue");
    nativeRequest.mockResolvedValue({ ok: true });
    expect(await putDraft(ITEM())).toEqual({ ok: true });
    expect(nativeRequest.mock.calls.map((c) => c[0])).toEqual(["queuePut"]);
  });

  it("editDraftNote 는 노트 필드만 보내고, seal 된 항목이면 sealed 오류를 그대로 전한다", async () => {
    const { editDraftNote } = await import("./syncQueue");
    nativeRequest.mockResolvedValueOnce({ ok: true });
    expect(await editDraftNote("id", { title: "t" })).toEqual({ ok: true });
    expect(nativeRequest).toHaveBeenLastCalledWith("queueEditNote", { itemId: "id", note: { title: "t" } }, 10_000);
    nativeRequest.mockResolvedValueOnce({ ok: false, error: "sealed" });
    expect(await editDraftNote("id", {})).toEqual({ ok: false, error: "sealed" });
  });

  it("queueReopen — 올라가기 전이면 항목을 돌려주고, 올리기를 시작했으면 already_uploading", async () => {
    const { queueReopen } = await import("./syncQueue");
    nativeRequest.mockResolvedValueOnce({ ok: true, item: ITEM() });
    expect(await queueReopen("id")).toMatchObject({ ok: true, item: { id: ITEM().id } });
    nativeRequest.mockResolvedValueOnce({ ok: false, error: "already_uploading" });
    expect(await queueReopen("id")).toEqual({ ok: false, error: "already_uploading" });
  });
});

describe("newUuid (비보안 HTTP http://100.x 폴백)", () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("crypto.randomUUID 가 없는 환경에서도 RFC-4122 UUIDv4 를 생성한다", async () => {
    const { newUuid } = await import("./syncQueue");
    const orig = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: { getRandomValues: (arr: Uint8Array<ArrayBuffer>) => realCrypto.getRandomValues(arr) },
    });
    try {
      const a = newUuid();
      const b = newUuid();
      expect(a).toMatch(UUID_V4);
      expect(b).toMatch(UUID_V4);
      expect(a).not.toBe(b);
    } finally {
      if (orig) Object.defineProperty(globalThis, "crypto", orig);
    }
  });

  it("crypto.randomUUID 가 있으면 그대로 사용한다", async () => {
    const { newUuid } = await import("./syncQueue");
    const spy = vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue("11111111-2222-4333-8444-555555555555");
    try {
      expect(newUuid()).toBe("11111111-2222-4333-8444-555555555555");
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
