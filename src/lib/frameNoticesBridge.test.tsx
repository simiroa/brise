import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

// 창 사이 이벤트를 한 프로세스 안의 버스로 흉내 낸다 — emit 은 같은 이름의 모든 listen 에 간다(Tauri 전역 방송과 같은 모양).
const bus = new Map<string, Set<(e: { payload: unknown }) => void>>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    if (!bus.has(name)) bus.set(name, new Set());
    bus.get(name)!.add(cb);
    return () => bus.get(name)!.delete(cb);
  }),
  emit: vi.fn(async (name: string, payload?: unknown) => {
    bus.get(name)?.forEach((cb) => cb({ payload }));
  }),
}));
vi.mock("./diag", () => ({ reportFallback: vi.fn() }));

import { pushNotice, resetFrameNoticesForTests, useFrameNotices } from "./frameNotices";
import { installFrameNoticeBroadcast, useNoticeFeed } from "./frameNoticesBridge";

describe("frameNoticesBridge — 본 창 방송 ↔ 브리핑 거울", () => {
  beforeEach(() => {
    bus.clear();
    resetFrameNoticesForTests();
  });

  it("거울은 열릴 때 현재 목록을 받고, 본 창 목록이 바뀌면 따라온다 — 행동·닫기는 본 창이 실행한다", async () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    act(() => pushNotice({ key: "b", kind: "backup", title: "백업 권장", text: "본문", actionLabel: "지금 백업", onAction, onDismiss }, { toast: false }));
    const off = installFrameNoticeBroadcast();
    await act(async () => {}); // 본 창 listen 이 붙는다
    const { result } = renderHook(() => useNoticeFeed("mirror"));
    await waitFor(() => expect(result.current.notices.map((n) => n.key)).toEqual(["b"]));
    expect(result.current.notices[0]).toMatchObject({ title: "백업 권장", hasAction: true, kind: "backup" });
    expect(result.current.notices[0]).not.toHaveProperty("onAction"); // 함수는 창을 건너지 않는다

    act(() => result.current.act("b"));
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));

    act(() => pushNotice({ key: "s", text: "용량", dismissLabel: "닫기" }, { toast: false }));
    await waitFor(() => expect(result.current.notices.map((n) => n.key)).toEqual(["b", "s"]));

    act(() => result.current.dismiss("b"));
    await waitFor(() => expect(result.current.notices.map((n) => n.key)).toEqual(["s"]));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(useFrameNotices.getState().notices.map((n) => n.key)).toEqual(["s"]); // 본 창에서도 지워졌다
    off();
  });

  it("local 은 스토어를 직접", () => {
    act(() => pushNotice({ key: "x", text: "t" }, { toast: false }));
    expect(renderHook(() => useNoticeFeed("local")).result.current.notices.map((n) => n.key)).toEqual(["x"]);
  });
});
