import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AiProfileList } from "./AiProfileList";
import { useAiProfiles } from "./useAiProfiles";
import { t } from "../../i18n/t";

let db: Record<string, unknown> = {};
let usage: Record<string, unknown> = { count: 0 };
let today: Record<string, { calls: number; cap: number }> = {};
const notifyMock = vi.fn();
vi.mock("../../lib/useFeatureBrief", () => ({ useFeatureBriefTrigger: () => (...a: unknown[]) => notifyMock(...a) }));
const callMock = vi.fn(async (cmd: string, args?: { entries?: Record<string, unknown>; profile_id?: string }) => {
  if (cmd === "ai_profile_usage") {
    const d = today[args!.profile_id!] ?? { calls: 0, cap: 0 };
    return { today: { calls: d.calls }, window: { calls: d.calls }, top_features: [], cap: d.cap };
  }
  if (cmd === "settings_get_all") return { settings: JSON.parse(JSON.stringify(db)) };
  if (cmd === "settings_set") Object.assign(db, JSON.parse(JSON.stringify(args!.entries)));
  if (cmd === "automation_profile_usage") return usage;
  return undefined;
});
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string, { entries?: Record<string, unknown> }])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string, { entries?: Record<string, unknown> }])),
}));

const work = { id: "work", name: "회사", provider: "openai", endpoint: "", api_key: "sk", model: "gpt-4o", daily_call_cap: 7 };
const sets = () => callMock.mock.calls.filter((c) => c[0] === "settings_set").map((c) => c[1]!.entries!);
const onSelect = vi.fn();

/** 부모(AiProviderSection)가 하는 일 — 목록 훅을 쥐고 내려 준다. */
function Harness({ selectedId = "main" }: { selectedId?: string }) {
  const ai = useAiProfiles();
  return <AiProfileList ai={ai} selectedId={selectedId} onSelect={onSelect} />;
}
const openMenu = async (id: string) => {
  await userEvent.click(await screen.findByTestId(`ai-profile-more-${id}`));
  return screen.findByTestId("ai-profile-menu");
};
const menuBtn = (menu: HTMLElement, label: string) => Array.from(menu.querySelectorAll("button")).find((b) => b.textContent === label)!;

describe("AiProfileList (관리 카드)", () => {
  beforeEach(() => {
    callMock.mockClear();
    onSelect.mockClear();
    notifyMock.mockClear();
    today = {};
    db = { ai_provider: "ollama", ai_profiles: [work] };
    usage = { count: 0 };
  });

  it("메인 + 추가 프로필을 줄로 보이고, 기본에 배지·PC 안/밖 표시를 단다", async () => {
    render(<Harness />);
    const main = await screen.findByTestId("ai-profile-row-main");
    expect(main.textContent).toContain(t("settings.ai_profile_main"));
    expect(main.textContent).toContain(t("settings.ai_profile_default_badge"));
    expect(main.textContent).toContain(t("settings.ai_profile_local"));
    const w = screen.getByTestId("ai-profile-row-work");
    expect(w.textContent).toContain("회사");
    expect(w.textContent).toContain(t("settings.ai_profile_leaves"));
    expect(w.textContent).not.toContain(t("settings.ai_profile_default_badge"));
  });

  it("메인 이름은 ai_main_profile_name 에서 온다", async () => {
    db.ai_main_profile_name = "내 Ollama";
    render(<Harness />);
    expect((await screen.findByTestId("ai-profile-row-main")).textContent).toContain("내 Ollama");
  });

  it("줄을 누르면 그 프로필을 고른다", async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByTestId("ai-profile-row-work"));
    expect(onSelect).toHaveBeenCalledWith("work");
  });

  it("쓰는 곳 칩: 서비스 · 프리셋 n · 역할 n", async () => {
    usage = { count: 1, services: ["chat", "link"], presets: 2, roles: 3 };
    render(<Harness />);
    const chips = await screen.findByTestId("ai-profile-usage-main");
    await waitFor(() => expect(chips.textContent).toContain(t("settings.ai_use_chat")));
    expect(chips.textContent).toContain(t("settings.ai_use_link"));
    expect(chips.textContent).toContain(t("settings.ai_use_presets", { n: 2 }));
    expect(chips.textContent).toContain(t("settings.ai_use_roles", { n: 3 }));
  });

  it("아무 데서도 안 쓰면 그렇게 말한다", async () => {
    usage = { count: 0, services: [], presets: 0, roles: 0 };
    render(<Harness />);
    expect((await screen.findByTestId("ai-profile-usage-work")).textContent).toBe(t("settings.ai_use_none"));
  });

  it("⋯ › 기본으로 → ai_default_profile 을 저장한다", async () => {
    render(<Harness />);
    const menu = await openMenu("work");
    await userEvent.click(menuBtn(menu, t("settings.ai_profile_set_default")));
    await waitFor(() => expect(sets()).toContainEqual({ ai_default_profile: "work" }));
  });

  it("기본 프로필은 삭제할 수 없고, 메인에는 삭제 항목이 없다", async () => {
    db.ai_default_profile = "work";
    render(<Harness />);
    const row = await screen.findByTestId("ai-profile-row-work");
    await waitFor(() => expect(row.textContent).toContain(t("settings.ai_profile_default_badge")));
    const menu = await openMenu("work");
    expect((menuBtn(menu, t("common.delete")) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.keyboard("{Escape}");
    const menu2 = await openMenu("main");
    expect(menuBtn(menu2, t("common.delete"))).toBeUndefined();
  });

  it("[+ 프로필 추가] 는 새 항목을 저장하고 고른다 — 기존 항목의 모르는 필드는 남는다", async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByTestId("ai-profile-add"));
    await waitFor(() => expect(sets()).toHaveLength(1));
    const saved = sets()[0].ai_profiles as Record<string, unknown>[];
    expect(saved[0]).toEqual(work);
    expect(saved[1].name).toBe(t("settings.ai_profile_new_name"));
    expect(saved[1].id).toMatch(/^p-[a-z0-9]+$/);
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(saved[1].id));
  });

  it("복제는 항목을 통째로(이 화면이 모르는 필드까지) 새 id·새 이름으로 붙인다", async () => {
    render(<Harness />);
    const menu = await openMenu("work");
    await userEvent.click(menuBtn(menu, t("settings.ai_profile_clone")));
    await waitFor(() => expect(sets()).toHaveLength(1));
    const saved = sets()[0].ai_profiles as Record<string, unknown>[];
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject({ provider: "openai", api_key: "sk", model: "gpt-4o", daily_call_cap: 7, name: t("settings.ai_profile_copy_name", { name: "회사" }) });
    expect(saved[1].id).not.toBe("work");
  });

  it("메인을 복제하면 ai_* 값으로 새 추가 프로필이 생긴다", async () => {
    db = { ai_provider: "gemini", ai_api_key: "g", ai_model: "gm", ai_profiles: [] };
    render(<Harness />);
    const menu = await openMenu("main");
    await userEvent.click(menuBtn(menu, t("settings.ai_profile_clone")));
    await waitFor(() => expect(sets()).toHaveLength(1));
    expect((sets()[0].ai_profiles as Record<string, unknown>[])[0]).toMatchObject({ provider: "gemini", api_key: "g", model: "gm" });
  });

  it("삭제는 확인 뒤에 하고, 고른 프로필을 지우면 기본으로 옮긴다", async () => {
    usage = { count: 3 };
    render(<Harness selectedId="work" />);
    const menu = await openMenu("work");
    await userEvent.click(menuBtn(menu, t("common.delete")));
    expect(sets()).toHaveLength(0);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain(t("settings.ai_profile_delete_confirm_used", { n: 3 })));
    await userEvent.click(screen.getAllByRole("button", { name: t("common.delete") }).slice(-1)[0]);
    await waitFor(() => expect(sets()).toContainEqual({ ai_profiles: [] }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("main"));
  });

  it("줄 끝에 오늘 호출 수 — 한도가 있으면 n/한도", async () => {
    today = { main: { calls: 4, cap: 0 }, work: { calls: 7, cap: 10 } };
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("ai-profile-today-main").textContent).toBe(t("settings.ai_usage_today_row", { n: 4 })));
    expect(screen.getByTestId("ai-profile-today-work").textContent).toBe(t("settings.ai_usage_today_row_cap", { n: 7, cap: 10 }));
    expect(callMock).toHaveBeenCalledWith("ai_profile_usage", { profile_id: "work", days: 1 });
  });

  it("기본을 PC 안 → PC 밖 프로필로 옮기면 작동 안내 트리거를 부른다 (AI 켜짐일 때)", async () => {
    db.ai_enabled = true;
    render(<Harness />);
    const menu = await openMenu("work");
    await userEvent.click(menuBtn(menu, t("settings.ai_profile_set_default")));
    await waitFor(() => expect(notifyMock).toHaveBeenCalledWith("ai", false, true));
  });

  it("기본을 옮겨도 PC 밖 화살표가 새로 생기지 않으면(PC 밖 → PC 안, AI 꺼짐) 트리거는 새 화살표 없음으로 부른다", async () => {
    db.ai_default_profile = "work";
    db.ai_enabled = true;
    render(<Harness />);
    const row = await screen.findByTestId("ai-profile-row-work");
    await waitFor(() => expect(row.textContent).toContain(t("settings.ai_profile_default_badge")));
    const menu = await openMenu("main");
    await userEvent.click(menuBtn(menu, t("settings.ai_profile_set_default")));
    await waitFor(() => expect(notifyMock).toHaveBeenCalledWith("ai", true, false));
  });

  it("복제한 이름도 UTF-8 64바이트를 넘기지 않는다", async () => {
    db.ai_profiles = [{ ...work, name: "가".repeat(21) }];
    render(<Harness />);
    const menu = await openMenu("work");
    await userEvent.click(menuBtn(menu, t("settings.ai_profile_clone")));
    await waitFor(() => expect(sets()).toHaveLength(1));
    const copy = (sets()[0].ai_profiles as { name: string }[])[1].name;
    expect(new TextEncoder().encode(copy).length).toBeLessThanOrEqual(64);
  });
});
