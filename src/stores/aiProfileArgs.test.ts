import { describe, it, expect, vi } from "vitest";

let settings: Record<string, unknown> = {};
vi.mock("../lib/invoke", async (orig) => ({
  ...(await orig<typeof import("../lib/invoke")>()),
  call: vi.fn(async (cmd: string) => (cmd === "settings_get_all" ? { settings } : undefined)),
  callSilent: vi.fn(async () => undefined),
}));

import { aiProfileArgs } from "./ai";

describe("aiProfileArgs — W4: 웹뷰는 프로필 id 만 보낸다 (자격은 서버가 푼다)", () => {
  it("기본 프로필이면 id 를 생략하고, 프리셋/명시 profile_id 는 그대로 실으며, 자격 필드는 절대 없다", async () => {
    settings = {
      ai_provider: "ollama",
      ai_api_key: "sk-main",
      ai_profiles: [{ id: "work", name: "회사", provider: "OpenAI", api_key: "sk-work", model: "gpt-4o" }],
      ai_action_presets: [{ id: "p1", profile_id: "work" }, { id: "p2" }],
    };
    expect(await aiProfileArgs()).toEqual({});
    expect(await aiProfileArgs({ presetId: "p1" })).toEqual({ profile_id: "work" });
    expect(await aiProfileArgs({ presetId: "p2" })).toEqual({});
    expect(await aiProfileArgs({ profileId: "work", presetId: "p2" })).toEqual({ profile_id: "work" });
    for (const a of [await aiProfileArgs(), await aiProfileArgs({ presetId: "p1" })]) {
      expect(Object.keys(a).filter((k) => ["provider", "endpoint", "api_key", "model"].includes(k))).toEqual([]);
    }
  });
});
