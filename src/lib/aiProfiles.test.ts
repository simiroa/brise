import { describe, it, expect } from "vitest";
import { clampUtf8, utf8Bytes, MAIN_AI_PROFILE, isLocalProfile, newProfileId, parseExtraProfiles, presetProfileId, profilesFromSettings, resolveAiCreds } from "./aiProfiles";

describe("aiProfiles", () => {
  const w = { id: "work", name: "회사", provider: "OpenAI", endpoint: "", api_key: "sk", model: "gpt-4o" };
  it("resolveAiCreds: id 없음 = 기본, 모르는 id = 기본, 명시 id = 그 프로필(Rust resolve_ai_creds 와 같은 규칙)", () => {
    const s = { ai_provider: "ollama", ai_model: "q", ai_profiles: [w] };
    expect(resolveAiCreds(s).provider).toBe("ollama");
    expect(resolveAiCreds(s, "work")).toEqual({ provider: "openai", endpoint: undefined, api_key: "sk", model: "gpt-4o" });
    expect(resolveAiCreds(s, "gone").provider).toBe("ollama");
    expect(resolveAiCreds({ ...s, ai_default_profile: "work" }).provider).toBe("openai");
    expect(resolveAiCreds({ ...s, ai_default_profile: "work" }, "main").provider).toBe("ollama");
  });
  it("presetProfileId · isLocalProfile", () => {
    expect(presetProfileId({ ai_action_presets: [{ id: "a", profile_id: "work" }, { id: "b" }] }, "a")).toBe("work");
    expect(presetProfileId({ ai_action_presets: [{ id: "b" }] }, "b")).toBe("");
    expect(presetProfileId({}, "b")).toBe("");
    expect(isLocalProfile({ provider: "ollama", endpoint: "" })).toBe(true);
    expect(isLocalProfile({ provider: "ollama", endpoint: "http://localhost:11434" })).toBe(true);
    expect(isLocalProfile({ provider: "ollama", endpoint: "http://10.0.0.5:11434" })).toBe(false);
    expect(isLocalProfile({ provider: "openai", endpoint: "" })).toBe(false);
  });
  it("메인이 맨 앞이고 기본 지정이 없는 id 면 메인으로 폴백한다", () => {
    const w = { id: "work", name: "회사", provider: "openai", endpoint: "", api_key: "k", model: "m" };
    const a = profilesFromSettings({ ai_provider: "gemini", ai_profiles: [w], ai_default_profile: "work" }, "메인");
    expect(a.profiles.map((p) => p.id)).toEqual([MAIN_AI_PROFILE, "work"]);
    expect(a.defaultId).toBe("work");
    expect(profilesFromSettings({ ai_profiles: [w], ai_default_profile: "gone" }, "메인").defaultId).toBe(MAIN_AI_PROFILE);
  });
  it("메인 이름은 ai_main_profile_name 에서 읽고, 비면 넘겨 준 기본 이름이다", () => {
    expect(profilesFromSettings({}, "메인").profiles[0].name).toBe("메인");
    expect(profilesFromSettings({ ai_main_profile_name: "  " }, "메인").profiles[0].name).toBe("메인");
    expect(profilesFromSettings({ ai_main_profile_name: " 내 서버 " }, "메인").profiles[0].name).toBe("내 서버");
  });
  it("모양이 틀린 항목은 버린다 · 새 id 는 규칙을 지킨다", () => {
    expect(parseExtraProfiles([null, 1, { name: "x" }, { id: "a", name: "A" }])).toHaveLength(1);
    expect(parseExtraProfiles("x")).toEqual([]);
    expect(newProfileId(["p-aaaaaa"])).toMatch(/^p-[a-z0-9]{1,6}$/);
  });

  it("UTF-8 바이트 세기·자르기 — 글자 경계를 지키며 한도 안으로", () => {
    expect(utf8Bytes("가a")).toBe(4);
    expect(clampUtf8("가".repeat(30), 64)).toBe("가".repeat(21));
    expect(clampUtf8("abc", 64)).toBe("abc");
  });
  it("추가 프로필의 model_fallback·daily_call_cap 을 읽는다(없으면 비워 둔다)", () => {
    const [a, b] = parseExtraProfiles([{ id: "a", name: "A", model_fallback: "m2", daily_call_cap: 5 }, { id: "b", name: "B" }]);
    expect(a).toMatchObject({ model_fallback: "m2", daily_call_cap: 5 });
    expect("model_fallback" in b).toBe(false);
  });
});
