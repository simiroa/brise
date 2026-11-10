import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ddayDaysFrom, useDdayDays } from "./ddayDays";
import { resetRequestCache } from "../briefing/requestCache";
import { useSettingsStore } from "../stores/settings";

const callSilent = vi.fn();
vi.mock("./invoke", () => ({ call: vi.fn(), callSilent: (...a: unknown[]) => callSilent(...a) }));

const row = (id: string, kind: string, ends_on: string | null, title = id) => ({ habit: { id, kind, ends_on, title, hue: 10 } as never });

describe("ddayDaysFrom (W12 D4)", () => {
  it("D-day 목표만, 목표일별로 모은다 — 같은 날 둘이면 둘 다", () => {
    const m = ddayDaysFrom([row("a", "dday", "2026-12-01", "시험"), row("b", "dday", "2026-12-01", "제출"), row("c", "check", "2026-12-02"), row("d", "dday", null)]);
    expect([...m.keys()]).toEqual(["2026-12-01"]);
    expect(m.get("2026-12-01")!.map((x) => x.title)).toEqual(["시험", "제출"]);
  });
  it("없음·빈 입력은 빈 맵", () => {
    expect(ddayDaysFrom(null).size).toBe(0);
    expect(ddayDaysFrom([]).size).toBe(0);
  });
});


describe("useDdayDays (W13 4c — 요청 캐시 공유·숨은 탭 정지)", () => {
  beforeEach(() => {
    resetRequestCache();
    callSilent.mockReset();
    callSilent.mockResolvedValue({ habits: [{ id: "g", kind: "dday", ends_on: "2026-12-01", title: "시험", hue: 3 }] });
    useSettingsStore.setState({ activeWorkspaceId: "w1" } as never);
  });

  it("habit_list 한 번으로 표지를 만들고, 같은 키 재요청은 캐시에서 — 포커스가 TTL 안에 겹쳐도 한 번", async () => {
    const { result, rerender } = renderHook(({ day }) => useDdayDays(day), { initialProps: { day: "2026-11-08" } });
    await waitFor(() => expect(result.current.get("2026-12-01")?.[0].title).toBe("시험"));
    rerender({ day: "2026-11-09" }); // 자정 넘김 — 같은 노트북 키라 캐시 적중
    await act(async () => {});
    expect(callSilent).toHaveBeenCalledTimes(1);
    expect(callSilent.mock.calls[0][0]).toBe("habit_list");
  });

  it("숨은 탭(active=false)은 읽지도 포커스를 듣지도 않고, 다시 보이면 읽는다", async () => {
    const { result, rerender } = renderHook(({ active }) => useDdayDays("2026-11-08", active), { initialProps: { active: false } });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(callSilent).not.toHaveBeenCalled();
    rerender({ active: true });
    await waitFor(() => expect(result.current.size).toBe(1));
    expect(callSilent).toHaveBeenCalledTimes(1);
  });
});
