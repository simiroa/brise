import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AiProfileSelect } from "./AiProfileSelect";
import { t } from "../../i18n/t";

const LABEL = () => t("settings.ai_profile_select_label");

let db: Record<string, unknown> = {};
vi.mock("../../lib/invoke", () => ({
  call: vi.fn(),
  callSilent: vi.fn(async (cmd: string) => (cmd === "settings_get_all" ? { settings: db } : undefined)),
}));

const work = { id: "work", name: "회사", provider: "openai", endpoint: "", api_key: "sk", model: "gpt-4o" };

describe("AiProfileSelect", () => {
  beforeEach(() => {
    db = { ai_provider: "ollama", ai_profiles: [work] };
  });

  it("첫 항목은 기본(<기본 프로필 이름>) 이고 라벨은 '사용할 AI'", async () => {
    render(<AiProfileSelect value="" onChange={() => {}} />);
    const trigger = await screen.findByRole("button", { name: LABEL() });
    await waitFor(() => expect((trigger).textContent).toContain(t("settings.ai_profile_default_option", { name: t("settings.ai_profile_main") })));
  });

  it("기본 프로필을 바꾸면 첫 항목 이름이 따라간다", async () => {
    db.ai_default_profile = "work";
    render(<AiProfileSelect value="" onChange={() => {}} />);
    const trigger = await screen.findByRole("button", { name: LABEL() });
    await waitFor(() => expect((trigger).textContent).toContain(t("settings.ai_profile_default_option", { name: "회사" })));
  });

  it("프로필을 골라 id 를 돌려준다", async () => {
    const onChange = vi.fn();
    render(<AiProfileSelect value="" onChange={onChange} />);
    const trigger = await screen.findByRole("button", { name: LABEL() });
    await waitFor(() => expect((trigger).textContent).toContain(t("settings.ai_profile_default_option", { name: t("settings.ai_profile_main") })));
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("option", { name: "회사" }));
    expect(onChange).toHaveBeenCalledWith("work");
  });

  it("localOnly: 외부 전송을 막은 노트북에선 클라우드 프로필이 비활성이다", async () => {
    const onChange = vi.fn();
    render(<AiProfileSelect value="" onChange={onChange} localOnly />);
    const trigger = await screen.findByRole("button", { name: LABEL() });
    await waitFor(() => expect(trigger.textContent).toContain(t("settings.ai_profile_default_option", { name: t("settings.ai_profile_main") })));
    await userEvent.click(trigger);
    const opt = await screen.findByRole("option", { name: "회사" });
    expect(opt.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(opt);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("목록에 없는 id 는 '이 기기에 없는 프로필' 로 보인다", async () => {
    render(<AiProfileSelect value="gone" onChange={() => {}} />);
    const trigger = await screen.findByRole("button", { name: LABEL() });
    await waitFor(() => expect((trigger).textContent).toContain(t("settings.ai_profile_missing")));
  });
});
