import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AiServiceProfileRow } from "./AiServiceProfileRow";
import { t } from "../../i18n/t";

let db: Record<string, unknown> = {};
let failSet = false;
const callMock = vi.fn(async (cmd: string, args?: { entries?: Record<string, unknown> }) => {
  if (cmd === "settings_get_all") return { settings: JSON.parse(JSON.stringify(db)) };
  if (cmd === "settings_set") {
    if (failSet) throw new Error("save failed");
    Object.assign(db, args!.entries);
  }
  return undefined;
});
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string, { entries?: Record<string, unknown> }])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string, { entries?: Record<string, unknown> }])),
}));

const work = { id: "work", name: "회사", provider: "openai", endpoint: "", api_key: "sk", model: "gpt-4o" };
const trigger = () => screen.getByRole("button", { name: t("settings.ai_profile_select_label") });

describe("AiServiceProfileRow", () => {
  beforeEach(() => {
    callMock.mockClear();
    failSet = false;
    db = { ai_profiles: [work], chat_ai_profile: "work" };
  });

  it("저장된 프로필 id 를 보여 주고, 고르면 그 설정 키에 저장한다", async () => {
    render(<AiServiceProfileRow settingKey="chat_ai_profile" />);
    await waitFor(() => expect(trigger().textContent).toContain("회사"));
    await userEvent.click(trigger());
    await userEvent.click((await screen.findAllByRole("option"))[0]); // 기본
    await waitFor(() => expect(db.chat_ai_profile).toBe(""));
    expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { chat_ai_profile: "" } });
  });

  it("저장이 실패하면 이전 선택으로 되돌린다", async () => {
    render(<AiServiceProfileRow settingKey="chat_ai_profile" />);
    await waitFor(() => expect(trigger().textContent).toContain("회사"));
    failSet = true;
    await userEvent.click(trigger());
    await userEvent.click((await screen.findAllByRole("option"))[0]);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { chat_ai_profile: "" } }));
    await waitFor(() => expect(trigger().textContent).toContain("회사"));
  });

  it("링크 제안 줄 — link_ai_profile 키에 저장하고, 줄 이름이 수집 요약과 구분된다", async () => {
    render(<AiServiceProfileRow settingKey="link_ai_profile" label={t("settings.ai_profile_label_link")} />);
    expect(screen.getByText(t("settings.ai_profile_label_link"))).toBeTruthy();
    await userEvent.click(trigger());
    await userEvent.click((await screen.findAllByRole("option")).find((o) => o.textContent === "회사")!);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { link_ai_profile: "work" } }));
  });
});
