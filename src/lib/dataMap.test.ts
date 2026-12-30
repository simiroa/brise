import { describe, expect, it } from "vitest";
import { aiLeavesPc, collectPaused, isLocalEndpoint, outwardArrows } from "./dataMap";

const arrows = (settings: Record<string, unknown>, collectSources = 0) =>
  [...outwardArrows({ settings, collectSources })].sort();

describe("dataMap", () => {
  it("로컬 Ollama 는 밖으로 안 나가고, 원격 Ollama·제미니는 나간다", () => {
    expect(isLocalEndpoint("")).toBe(true);
    expect(isLocalEndpoint("http://127.0.0.1:11434")).toBe(true);
    expect(isLocalEndpoint("localhost:11434")).toBe(true);
    expect(aiLeavesPc("ollama", "")).toBe(false);
    expect(aiLeavesPc("ollama", "https://ollama.example.com")).toBe(true);
    expect(aiLeavesPc("gemini", "")).toBe(true);
  });

  it("AI 꺼짐이면 ai·web 화살표가 없다", () => {
    expect(arrows({ ai_enabled: false, ai_provider: "gemini", region_enabled: "0" })).toEqual([]);
  });

  it("제미니로 켜면 ai·web, Ollama(로컬)면 web 만", () => {
    expect(arrows({ ai_enabled: true, ai_provider: "gemini", region_enabled: "0" })).toEqual(["ai", "web"]);
    expect(arrows({ ai_enabled: true, ai_provider: "ollama", region_enabled: "0" })).toEqual(["web"]);
    expect(
      arrows({ ai_enabled: true, ai_provider: "ollama", web_search_provider: "off", region_enabled: "0" }),
    ).toEqual([]);
  });

  it("기본을 클라우드 추가 프로필로 옮기면 메인이 Ollama 여도 ai 화살표가 선다", () => {
    const cloud = { id: "work", name: "회사", provider: "gemini", endpoint: "", api_key: "k", model: "" };
    const s = { ai_enabled: true, ai_provider: "ollama", ai_profiles: [cloud], region_enabled: "0" };
    expect(arrows({ ...s, ai_default_profile: "work" })).toEqual(["ai", "web"]);
    expect(arrows(s)).toEqual(["web"]);
    // 반대로 메인이 클라우드여도 기본이 로컬 추가 프로필이면 화살표가 없다.
    const local = { id: "home", name: "집", provider: "ollama", endpoint: "", api_key: "", model: "" };
    expect(arrows({ ai_enabled: true, ai_provider: "gemini", ai_profiles: [local], ai_default_profile: "home", region_enabled: "0" })).toEqual(["web"]);
  });

  it("수집은 소스가 있고 멈춤이 지났을 때만", () => {
    const base = { region_enabled: "0" };
    expect(arrows({ ...base, collect_paused_until: "2099-12-31T23:59:59+00:00" }, 3)).toEqual([]);
    expect(arrows({ ...base, collect_paused_until: "2000-01-01T00:00:00+00:00" }, 3)).toEqual(["collect"]);
    expect(arrows({ ...base, collect_paused_until: "" }, 0)).toEqual([]);
    expect(collectPaused("2099-01-01T00:00:00Z", Date.parse("2026-11-20"))).toBe(true);
  });

  it("동기화·캡처 채널은 devices 하나, 지역은 기본 켜짐", () => {
    expect(arrows({ sync_enabled: true, region_enabled: "0" })).toEqual(["devices"]);
    expect(arrows({ capture_clip_enabled: "1", region_enabled: "0" })).toEqual(["devices"]);
    expect(arrows({})).toEqual(["location"]);
  });
});
