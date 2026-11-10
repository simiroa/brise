import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const calls = vi.hoisted(() => ({ call: [] as unknown[][], silent: [] as unknown[][], fail: false }));
vi.mock("./invoke", () => ({
  call: async (...a: unknown[]) => {
    calls.call.push(a);
    if (calls.fail) throw new Error("x");
  },
  callSilent: async (...a: unknown[]) => {
    calls.silent.push(a);
    if (calls.fail) throw new Error("x");
  },
}));

import { openSettings, resolveSettingsTarget } from "./openSettings";
import { SETTINGS_TARGETS } from "../briefing/openSettings";

describe("openSettings 관문 (PLAN-2026-11-09 S5)", () => {
  beforeEach(() => {
    calls.call = [];
    calls.silent = [];
    calls.fail = false;
  });

  it("앵커 이름만으로 페이지를 색인에서 찾는다", () => {
    expect(resolveSettingsTarget("calendar_axis_tail_hours")).toEqual({ page: "notifications", anchor: "calendar_axis_tail_hours" });
    expect(resolveSettingsTarget("habits_add")).toEqual({ page: "dashboard", anchor: "habits_add" });
    expect(resolveSettingsTarget({ page: "ai" })).toEqual({ page: "ai" });
    expect(resolveSettingsTarget()).toEqual({});
  });

  it("브리프의 모든 목적지가 색인에서 풀린다", () => {
    for (const t of Object.values(SETTINGS_TARGETS)) expect(resolveSettingsTarget(t).page).toBeTruthy();
  });

  it("기본은 call(토스트), silent 면 callSilent; 어느 쪽도 던지지 않는다", async () => {
    await openSettings({ page: "ai" });
    expect(calls.call).toEqual([["settings_window_open", { page: "ai" }]]);
    await openSettings(undefined, { silent: true });
    expect(calls.silent).toEqual([["settings_window_open", {}]]);
    calls.fail = true;
    await expect(openSettings("weather")).resolves.toBeUndefined();
    await expect(openSettings(undefined, { silent: true })).resolves.toBeUndefined();
  });

  it("settings_window_open 을 직접 부르는 곳은 이 관문뿐이다", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e) && !/\.test\.tsx?$/.test(e) && !/commands\.gen\.ts$/.test(e)) {
          const src = readFileSync(p, "utf8");
          if (/["']settings_window_open["']/.test(src) && !/lib.openSettings\.ts$/.test(p)) hits.push(p);
        }
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });
});
