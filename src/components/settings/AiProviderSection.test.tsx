import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSettingsStore } from "../../stores/settings";
import { useAiStore } from "../../stores/ai";
import { AiProviderSection, ollamaModelOptions, OLLAMA_RECOMMENDED } from "./AiProviderSection";

/** 메모리 DB — settings_get_all / settings_set 을 흉내 낸다. 나머지 커맨드는 그냥 통과. */
let db: Record<string, unknown> = {};
let failSet: ((entries: Record<string, unknown>) => boolean) | null = null;
let usageResp: unknown = undefined;
const callMock = vi.fn(async (cmd: string, args?: { entries?: Record<string, unknown> }) => {
  if (cmd === "ai_profile_usage") return usageResp;
  if (cmd === "settings_get_all") return { settings: JSON.parse(JSON.stringify(db)) };
  if (cmd === "settings_set") {
    if (failSet?.(args!.entries!)) throw new Error("VALIDATION");
    Object.assign(db, JSON.parse(JSON.stringify(args!.entries)));
    return undefined;
  }
  return undefined;
});
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...(args as [string, { entries?: Record<string, unknown> }])),
  callSilent: (...args: unknown[]) => callMock(...(args as [string, { entries?: Record<string, unknown> }])),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
}));
const notifyMock = vi.fn();
vi.mock("../../lib/useFeatureBrief", () => ({ useFeatureBriefTrigger: () => (...a: unknown[]) => notifyMock(...a) }));
const reportFallbackMock = vi.fn();
vi.mock("../../lib/diag", () => ({ reportFallback: (...a: unknown[]) => reportFallbackMock(...a) }));

function settingsSets() {
  return callMock.mock.calls.filter((c) => c[0] === "settings_set").map((c) => c[1]!.entries!);
}

async function renderLoaded(stored: Record<string, unknown>) {
  db = { ...stored };
  render(<AiProviderSection />);
  await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_get_all"));
  // 첫 읽기가 화면에 반영될 때까지(프로바이더 SegGroup 의 선택 칸으로 확인).
  const want = String(stored.ai_provider ?? "ollama").toLowerCase();
  if (useSettingsStore.getState().aiEnabled) {
    await waitFor(() =>
      expect(
        screen.getAllByRole("radio").find((r) => r.getAttribute("aria-checked") === "true")?.textContent?.toLowerCase(),
      ).toBe(want),
    );
  }
}

beforeEach(() => {
  db = {};
  usageResp = undefined;
  failSet = null;
  callMock.mockClear();
  reportFallbackMock.mockClear();
  notifyMock.mockClear();
  useAiStore.setState({
    aiReachable: null,
    aiReachableChecking: false,
    availableModels: [],
    ensureAiReachable: vi.fn().mockResolvedValue(undefined),
  } as any);
});

describe("AiProviderSection — collapse when AI disabled", () => {
  beforeEach(() => {
    useSettingsStore.setState({ aiEnabled: false } as any);
  });

  it("hides provider/endpoint/key/model/test fields when ai_enabled is off, keeps header", () => {
    render(<AiProviderSection />);

    expect(screen.getAllByText("AI Provider")[0]).toBeTruthy();
    expect(document.querySelector('[role="radiogroup"]')).toBeNull();
    expect(screen.queryByText("Endpoint")).toBeNull();
    expect(screen.queryByText("API Key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
  });

  it("collapses/expands live when the store flag flips, no remount", () => {
    render(<AiProviderSection />);
    expect(screen.queryByText("Endpoint")).toBeNull();
    act(() => useSettingsStore.setState({ aiEnabled: true } as any));
    expect(screen.getByText("Endpoint")).toBeTruthy();
    act(() => useSettingsStore.setState({ aiEnabled: false } as any));
    expect(screen.queryByText("Endpoint")).toBeNull();
  });

  // PLAN-2026-10-24 D7: 마스터 스위치의 유일한 거처. 접히는 본문 밖이라 꺼진 상태에서도 보인다.
  it("the master AI toggle is the first row of this page and stays visible while collapsed", () => {
    const { container } = render(<AiProviderSection />);
    // 2026-10-27: 마스터 줄은 연결 카드의 첫 줄로 흡수됐다(맨 위는 정보 스트립 자리). 꺼진 상태에서도 카드 안에 늘 보인다.
    // W9: 마스터 스위치는 리드 카드(페이지 맨 위)로 올라갔다 — 연결 카드 밖, 꺼진 상태에서도 늘 보인다.
    const lead = screen.getByTestId("settings-ai-provider-card");
    expect(container.firstElementChild).toBe(lead);
    const toggle = screen.getByTestId("settings-ai-enabled-toggle");
    expect(lead.contains(toggle)).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByTestId("ai-off-banner")).toBeNull();
    expect(screen.queryByTestId("ai-off-link")).toBeNull();
  });

  it("turning the master on saves ai_enabled, then checks reachability", async () => {
    const ensureAiReachable = vi.fn().mockResolvedValue(undefined);
    useAiStore.setState({ ensureAiReachable } as any);
    render(<AiProviderSection />);

    fireEvent.click(screen.getByTestId("settings-ai-enabled-toggle"));
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_enabled: true }));
    await waitFor(() => expect(ensureAiReachable).toHaveBeenCalled());
    // 켜지면 접혀 있던 본문이 펼쳐진다.
    await waitFor(() => expect(screen.getByText("Endpoint")).toBeTruthy());
  });
});

describe("AiProviderSection — fields come from settings", () => {
  beforeEach(() => {
    useSettingsStore.setState({ aiEnabled: true } as any);
  });

  it("cloud provider (Gemini) shows key, endpoint, model, fallback and test button", async () => {
    await renderLoaded({ ai_provider: "gemini", ai_api_key: "AIza-1", ai_model: "gemini-x", ai_model_fallback: "gemma" });
    expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("AIza-1");
    expect((screen.getByPlaceholderText("gemma-4-31b") as HTMLInputElement).value).toBe("gemma");
    expect(screen.getByRole("button", { name: "Test connection" })).toBeTruthy();
  });

  it("Ollama hides the key row and shows the local notice", async () => {
    await renderLoaded({ ai_provider: "ollama" });
    expect(screen.getByText("Endpoint")).toBeTruthy();
    expect(screen.queryByText("API Key")).toBeNull();
  });

  it("an unknown stored provider is treated as external and recorded, not shown as Ollama", async () => {
    db = { ai_provider: "mistral" };
    render(<AiProviderSection />);
    await waitFor(() => expect(reportFallbackMock).toHaveBeenCalledWith("ai", "unknown_provider", "mistral"));
    await waitFor(() => expect(screen.getByText("External transmission")).toBeTruthy());
    expect(screen.getAllByRole("radio").some((r) => r.getAttribute("aria-checked") === "true")).toBe(false);
  });

  it("a focus reload does not clobber a field the user is editing", async () => {
    await renderLoaded({ ai_provider: "gemini", ai_api_key: "AIza-1" });
    const key = screen.getByLabelText("API Key") as HTMLInputElement;
    fireEvent.change(key, { target: { value: "AIza-typing" } });
    db.ai_api_key = "AIza-from-elsewhere";
    db.ai_model = "changed-elsewhere";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect((screen.getAllByLabelText("Model")[0] as HTMLInputElement).value).toBe("changed-elsewhere"));
    expect(key.value).toBe("AIza-typing");
  });
});

describe("AiProviderSection — saving", () => {
  beforeEach(() => {
    useSettingsStore.setState({ aiEnabled: true } as any);
  });

  it("the fallback model persists under its own key, trimmed", async () => {
    await renderLoaded({ ai_provider: "gemini" });
    const input = screen.getByPlaceholderText("gemma-4-31b");
    await userEvent.type(input, "  gemma-4-31b ");
    await userEvent.tab();
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_model_fallback: "gemma-4-31b" }));
  });

  it("blur without a change does not save", async () => {
    await renderLoaded({ ai_provider: "gemini", ai_api_key: "AIza-1" });
    await userEvent.click(screen.getByLabelText("API Key"));
    await userEvent.tab();
    expect(settingsSets()).toEqual([]);
  });

  it("a failed key save rolls the field back to the last saved value", async () => {
    await renderLoaded({ ai_provider: "gemini", ai_api_key: "AIza-1" });
    failSet = (e) => "ai_api_key" in e;
    const key = screen.getByLabelText("API Key") as HTMLInputElement;
    await userEvent.clear(key);
    await userEvent.type(key, "AIza-bad");
    await userEvent.tab();
    await waitFor(() => expect(key.value).toBe("AIza-1"));
  });

  it("switching provider stashes the old key and restores the new one's — keys are never dropped", async () => {
    await renderLoaded({
      ai_provider: "openai",
      ai_api_key: "sk-openai",
      ai_endpoint: "",
      ai_provider_creds: { gemini: { api_key: "AIza-saved", endpoint: "" } },
    });
    await userEvent.click(screen.getByRole("radio", { name: "Gemini" }));
    await waitFor(() => expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("AIza-saved"));
    expect(db.ai_provider).toBe("gemini");
    expect((db.ai_provider_creds as Record<string, { api_key?: string }>).openai.api_key).toBe("sk-openai");

    await userEvent.click(screen.getByRole("radio", { name: "OpenAI" }));
    await waitFor(() => expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("sk-openai"));
  });

  it("a key typed right before switching is stashed under the old provider, not sent to the new one", async () => {
    await renderLoaded({ ai_provider: "openai", ai_api_key: "" });
    await userEvent.type(screen.getByLabelText("API Key"), "sk-fresh");
    // 클릭이 입력칸의 blur 를 먼저 일으킨다 — blur 저장이 끝난 뒤 전환이 돈다.
    await userEvent.click(screen.getByRole("radio", { name: "Gemini" }));
    await waitFor(() => expect(db.ai_provider).toBe("gemini"));
    expect(db.ai_api_key).toBe("");
    expect((db.ai_provider_creds as Record<string, { api_key?: string }>).openai.api_key).toBe("sk-fresh");
  });

  it("a failed provider switch reverts the selection", async () => {
    await renderLoaded({ ai_provider: "openai", ai_api_key: "sk-openai" });
    failSet = (e) => "ai_provider" in e;
    await userEvent.click(screen.getByRole("radio", { name: "Gemini" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "OpenAI" }).getAttribute("aria-checked")).toBe("true"));
    expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("sk-openai");
  });
});

describe("AiProviderSection — connection test", () => {
  beforeEach(() => {
    useSettingsStore.setState({ aiEnabled: true } as any);
  });

  it("waits for the pending key save before testing (no stale-key test)", async () => {
    const order: string[] = [];
    useAiStore.setState({
      testConnection: vi.fn(async () => {
        order.push(`test:${db.ai_api_key ?? ""}`);
        return { latencyMs: 5, models: [] };
      }),
    } as any);
    db = { ai_provider: "gemini" };
    render(<AiProviderSection />);
    await waitFor(() => expect(screen.getByRole("radio", { name: "Gemini" }).getAttribute("aria-checked")).toBe("true"));
    await userEvent.type(screen.getByLabelText("API Key"), "AIza-new");
    await userEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(order).toEqual(["test:AIza-new"]));
  });

  it("ok:false shows one inline error", async () => {
    useAiStore.setState({ testConnection: vi.fn().mockRejectedValue(new Error("connection_failed")) } as any);
    await renderLoaded({ ai_provider: "ollama" });
    await userEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(screen.getByTestId("settings-ai-test-error")).toBeTruthy());
  });

  it("an IPC rejection (already toasted by call()) adds no second inline error", async () => {
    useAiStore.setState({
      testConnection: vi.fn(async () => {
        useAiStore.setState({ aiReachable: false, aiReachableError: "boom" } as any);
        throw new Error("boom");
      }),
    } as any);
    await renderLoaded({ ai_provider: "ollama" });
    await userEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(useAiStore.getState().aiReachable).toBe(false));
    expect(screen.queryByTestId("settings-ai-test-error")).toBeNull();
    expect(screen.queryByText(/boom/)).toBeNull();
  });
});

/** PLAN-2026-09-15 W3: 히어로 + 연결 상태 배지 + 통계 타일 + SubGroup 3 */
describe("AiProviderSection — hero, badge, tiles, groups", () => {
  beforeEach(() => {
    useSettingsStore.setState({ aiEnabled: true } as any);
  });

  it("renders the reachability badge in the first card's header", () => {
    useSettingsStore.setState({ aiEnabled: true } as any);
    render(<AiProviderSection />);
    expect(screen.getByTestId("settings-ai-provider-card").contains(screen.getByTestId("ai-reach-badge"))).toBe(true);
    expect(screen.getByTestId("ai-reach-badge").textContent).toBe("Not checked");
  });

  it("badge follows aiReachableChecking / aiReachable", () => {
    render(<AiProviderSection />);
    act(() => useAiStore.setState({ aiReachableChecking: true } as any));
    expect(screen.getByTestId("ai-reach-badge").textContent).toBe("Checking");
    act(() => useAiStore.setState({ aiReachableChecking: false, aiReachable: true } as any));
    expect(screen.getByTestId("ai-reach-badge").textContent).toBe("Connected");
    act(() => useAiStore.setState({ aiReachable: false } as any));
    expect(screen.getByTestId("ai-reach-badge").textContent).toBe("Unreachable");
  });

  it("별도 통계 타일이 없고 현재 모델은 첫 카드 안에 있다", () => {
    useAiStore.setState({ availableModels: ["llama3", "gemma"] } as any);
    render(<AiProviderSection />);
    expect(screen.queryByTestId("metric-tile-model")).toBeNull();
    expect(screen.queryByTestId("metric-tile-models")).toBeNull();
    expect(screen.getByTestId("settings-ai-provider-card").textContent).toContain("Default");
  });

  it("splits the body into auth / models / diag sub-groups; the link-model row moved to the collect page", async () => {
    await renderLoaded({ ai_provider: "gemini" });
    expect(screen.getByTestId("settings-ai-group-auth")).toBeTruthy();
    expect(screen.getByTestId("settings-ai-group-models")).toBeTruthy();
    expect(screen.getByTestId("settings-ai-group-diag")).toBeTruthy();
    expect(screen.queryByTestId("settings-link-suggestions-model")).toBeNull();
    expect(screen.getByRole("radio", { name: "Gemini" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("ollamaModelOptions — 권장 모델", () => {
  it("권장 모델을 권장 순서대로 앞에 두고 표시를 붙인다, 나머지는 그대로", () => {
    const opts = ollamaModelOptions(["llama3.2", "qwen3.5:4b", "gemma4:e2b"], "권장");
    expect(opts.map((o) => o.value)).toEqual(["gemma4:e2b", "qwen3.5:4b", "llama3.2"]);
    expect(opts[0].label).toBe("gemma4:e2b · 권장");
    expect(opts[2].label).toBe("llama3.2");
  });
  it("첫 권장 = 백엔드 기본값(DEFAULT_OLLAMA_MODEL)", () => {
    expect(OLLAMA_RECOMMENDED[0]).toBe("gemma4:e2b");
  });
});


// PLAN-2026-11-20 W1 — 폼은 관리 카드에서 고른 프로필에 묶인다.
describe("AiProviderSection — 고른 프로필에 바인딩", () => {
  const work = { id: "work", name: "회사", provider: "openai", endpoint: "", api_key: "sk-w", model: "gpt-4o", model_fallback: "gpt-mini", daily_call_cap: 5 };
  beforeEach(() => {
    useSettingsStore.setState({ aiEnabled: true } as any);
  });
  const open = async (stored: Record<string, unknown>) => {
    db = { ...stored };
    render(<AiProviderSection />);
    await screen.findByTestId("ai-profile-row-work");
  };
  const pickWork = async () => {
    await userEvent.click(screen.getByTestId("ai-profile-row-work"));
    await waitFor(() => expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("sk-w"));
  };

  it("처음엔 기본 프로필을 고르고, 제목이 그 이름을 보인다", async () => {
    await open({ ai_provider: "ollama", ai_default_profile: "work", ai_profiles: [work] });
    await waitFor(() => expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("sk-w"));
    expect(screen.getByTestId("settings-ai-selected-title").textContent).toContain("회사");
  });

  it("추가 프로필의 모델을 고치면 그 항목만 바뀌고 모르는 필드는 남는다 — 메인 ai_* 는 안 건드린다", async () => {
    await open({ ai_provider: "ollama", ai_model: "main-m", ai_profiles: [work] });
    await pickWork();
    const model = screen.getByLabelText("Model") as HTMLInputElement;
    await userEvent.clear(model);
    await userEvent.type(model, "gpt-4.1-mini");
    await userEvent.tab();
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_profiles: [{ ...work, model: "gpt-4.1-mini" }] }));
    expect(settingsSets().some((e) => "ai_model" in e || "ai_api_key" in e)).toBe(false);
    expect(db.ai_model).toBe("main-m");
  });

  it("메인 이름을 바꾸면 ai_main_profile_name 으로 저장되고 관리 카드 줄에 보인다", async () => {
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    await userEvent.type(name, "내 서버");
    await userEvent.tab();
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_main_profile_name: "내 서버" }));
    await waitFor(() => expect(screen.getByTestId("ai-profile-row-main").textContent).toContain("내 서버"));
  });

  it("추가 프로필의 이름은 비울 수 없다 — 빈 채로 떠나면 되돌린다", async () => {
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    await pickWork();
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.tab();
    await waitFor(() => expect(name.value).toBe("회사"));
    expect(settingsSets()).toHaveLength(0);
  });

  it("추가 프로필의 프로바이더 전환은 키 보관함(ai_provider_creds)·메인 키를 건드리지 않고 항목만 바꾼다", async () => {
    await open({ ai_provider: "gemini", ai_api_key: "main-key", ai_profiles: [work] });
    await pickWork();
    await userEvent.click(screen.getByRole("radio", { name: "Claude" }));
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_profiles: [{ ...work, provider: "claude", api_key: "", endpoint: "" }] }));
    expect(settingsSets().some((e) => "ai_provider_creds" in e || "ai_provider" in e || "ai_api_key" in e)).toBe(false);
    expect(db.ai_api_key).toBe("main-key");
  });

  it("작동 안내는 편집한 프로필이 기본일 때만 뜬다", async () => {
    // 기본 = 메인(Ollama). 추가 프로필(Ollama)을 Gemini 로 바꿔도 데이터 지도는 안 바뀐다 → 안내 없음.
    await open({ ai_provider: "ollama", ai_profiles: [{ ...work, provider: "ollama", api_key: "" }] });
    await userEvent.click(screen.getByTestId("ai-profile-row-work"));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Ollama" }).getAttribute("aria-checked")).toBe("true"));
    await userEvent.click(screen.getByRole("radio", { name: "Gemini" }));
    await waitFor(() => expect(settingsSets().length).toBe(1));
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("기본이 추가 프로필이면 그 프로필의 전환이 안내를 부른다", async () => {
    await open({ ai_provider: "ollama", ai_default_profile: "work", ai_profiles: [{ ...work, provider: "ollama", api_key: "" }] });
    await waitFor(() => expect(screen.getByRole("radio", { name: "Ollama" }).getAttribute("aria-checked")).toBe("true"));
    await userEvent.click(screen.getByRole("radio", { name: "Gemini" }));
    await waitFor(() => expect(notifyMock).toHaveBeenCalledWith("ai", false, true));
  });

  it("추가 프로필 저장이 실패하면 칸이 마지막 저장값으로 돌아간다", async () => {
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    await pickWork();
    failSet = (e) => "ai_profiles" in e;
    const key = screen.getByLabelText("API Key") as HTMLInputElement;
    await userEvent.clear(key);
    await userEvent.type(key, "bad");
    await userEvent.tab();
    await waitFor(() => expect(key.value).toBe("sk-w"));
  });

  it("대체 모델 줄은 프로필마다 있고 — 메인은 ai_model_fallback, 추가는 그 항목의 model_fallback", async () => {
    await open({ ai_provider: "gemini", ai_model_fallback: "main-fb", ai_profiles: [work] });
    expect((screen.getByPlaceholderText("gemma-4-31b") as HTMLInputElement).value).toBe("main-fb");
    await pickWork();
    const fb = screen.getByPlaceholderText("gemma-4-31b") as HTMLInputElement;
    expect(fb.value).toBe("gpt-mini");
    await userEvent.clear(fb);
    await userEvent.type(fb, "gpt-nano");
    await userEvent.tab();
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_profiles: [{ ...work, model_fallback: "gpt-nano" }] }));
    expect(settingsSets().some((e) => "ai_model_fallback" in e)).toBe(false);
  });

  const stat = (o: Record<string, unknown> = {}) => ({ calls: 0, ok: 0, err: 0, tokens_in: 0, tokens_out: 0, estimated_calls: 0, ...o });

  it("사용량: 오늘·7일 호출, 성공률, 평균 응답, 토큰, 상위 기능 — 고른 프로필 id 로 7일을 읽는다", async () => {
    usageResp = {
      today: stat({ calls: 3, ok: 3 }),
      window: stat({ calls: 20, ok: 19, err: 1, tokens_in: 12_400, tokens_out: 800, ms_p50: 2100 }),
      top_features: [{ feature: "summarize_note", calls: 12 }, { feature: "chat:turn", calls: 6 }],
      cap: 0,
    };
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    await pickWork();
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("ai_profile_usage", { profile_id: "work", days: 7 }));
    await waitFor(() => expect(screen.getByTestId("ai-usage-calls").textContent).toBe("Today 3 · 7 days 20"));
    expect(screen.getByTestId("ai-usage-success").textContent).toBe("95%");
    expect(screen.getByTestId("ai-usage-latency").textContent).toBe("2.1 s");
    expect(screen.getByTestId("ai-usage-tokens").textContent).toBe("In 12k · out 800"); // 어림 아님 → ≈ 없음
    expect(screen.queryByTestId("ai-usage-estimated-note")).toBeNull();
    expect(screen.getByTestId("ai-usage-top").textContent).toContain("Summarize Note");
  });

  it("사용량: 어림 호출이 섞이면 ≈ 를 붙이고 한 줄로 뜻을 말한다", async () => {
    usageResp = { today: stat(), window: stat({ calls: 4, ok: 4, tokens_in: 500, tokens_out: 90, estimated_calls: 2 }), top_features: [], cap: 0 };
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    await waitFor(() => expect(screen.getByTestId("ai-usage-tokens").textContent).toBe("≈ In 500 · out 90"));
    expect(screen.getByTestId("ai-usage-estimated-note")).toBeTruthy();
  });

  it("[기록 보기] 는 프로필 id 를 남기고 히스토리 창을 연다", async () => {
    localStorage.removeItem("brise.ai_history_profile");
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    await pickWork();
    await userEvent.click(screen.getByTestId("ai-usage-history"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("ai_history_window_open", {}));
    expect(JSON.parse(localStorage.getItem("brise.ai_history_profile")!).id).toBe("work");
    localStorage.removeItem("brise.ai_history_profile");
  });

  it("하루 한도: 메인은 ai_main_daily_call_cap, 추가는 항목의 daily_call_cap — 비우면 0(없음)", async () => {
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    const cap = screen.getByLabelText("Daily call limit") as HTMLInputElement;
    await userEvent.type(cap, "50");
    await userEvent.tab();
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_main_daily_call_cap: 50 }));
    await pickWork();
    await waitFor(() => expect((screen.getByLabelText("Daily call limit") as HTMLInputElement).value).toBe("5"));
    const cap2 = screen.getByLabelText("Daily call limit") as HTMLInputElement;
    await userEvent.clear(cap2);
    await userEvent.tab();
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_profiles: [{ ...work, daily_call_cap: 0 }] }));
  });

  it("하루 한도: 숫자가 아니면 저장하지 않고 되돌린다", async () => {
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    const cap = screen.getByLabelText("Daily call limit") as HTMLInputElement;
    await userEvent.type(cap, "abc");
    await userEvent.tab();
    await waitFor(() => expect(cap.value).toBe(""));
    expect(settingsSets()).toHaveLength(0);
  });

  it("이름은 글자가 아니라 UTF-8 바이트 ≤64 — 한글 22자(66바이트)째는 받지 않는다", async () => {
    await open({ ai_provider: "ollama", ai_profiles: [work] });
    await pickWork();
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.type(name, "가".repeat(25));
    expect(name.value).toBe("가".repeat(21)); // 63바이트
    await userEvent.tab();
    await waitFor(() => expect(settingsSets()).toContainEqual({ ai_profiles: [{ ...work, name: "가".repeat(21) }] }));
  });
});
