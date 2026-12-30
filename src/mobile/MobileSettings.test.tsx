import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  settingsState: {
    uiLang: "ko" as "ko" | "en" | "fr",
    aiEnabled: true,
    photoMetaMode: "ask" as "auto" | "ask" | "off",
    voiceTranscribeMode: "auto" as "auto" | "ask" | "off",
    voiceCleanupMode: "auto" as "auto" | "ask" | "off",
    notificationsEnabled: true,
    reminderAllDayAt: "09:00",
    setUiLang: vi.fn(async () => {}),
    setPhotoMetaMode: vi.fn(async () => {}),
    setVoiceTranscribeMode: vi.fn(async () => {}),
    setVoiceCleanupMode: vi.fn(async () => {}),
    setNotificationsEnabled: vi.fn(async () => {}),
    setReminderAllDayAt: vi.fn(async () => {}),
  },
  workspacesState: {
    workspaces: [
      { id: "ws-1", name: "기본 노트북" },
      { id: "ws-2", name: "업무 노트북" },
    ],
    activeId: "ws-1" as string | null,
    loaded: true,
    load: vi.fn(async () => {}),
    switchTo: vi.fn(async () => {}),
  },
  aiPresetsState: {
    list: [
      {
        id: "builtin-summary",
        name: "요약",
        prompt: "핵심만 정리해줘",
        kind: "text" as const,
        isBuiltin: true,
        order: 0,
      },
      {
        id: "custom-1",
        name: "번역",
        prompt: "영어로 번역",
        kind: "text" as const,
        isBuiltin: false,
        order: 1,
      },
    ],
    loaded: true,
    load: vi.fn(async () => {}),
    addCustom: vi.fn(async () => {}),
    updateItem: vi.fn(async () => {}),
    deleteItem: vi.fn(async () => {}),
    resetItem: vi.fn(async () => {}),
  },
  fetchPing: vi.fn(async () => ({
    app_version: "1.4.2",
    schema_version: 12,
    device_id: "dev-1",
    workspace_count: 2,
  })),
  hasQueueBridge: vi.fn(() => true),
  queueFlush: vi.fn(async () => true),
}));

vi.mock("../stores/settings", () => {
  const hook = <T,>(selector: (s: typeof mocks.settingsState) => T): T => selector(mocks.settingsState);
  hook.getState = () => mocks.settingsState;
  return { useSettingsStore: hook };
});

vi.mock("../stores/workspaces", () => ({
  useWorkspacesStore: <T,>(selector: (s: typeof mocks.workspacesState) => T): T => selector(mocks.workspacesState),
}));

vi.mock("../stores/aiPresets", () => ({
  useAiPresetsStore: <T,>(selector: (s: typeof mocks.aiPresetsState) => T): T => selector(mocks.aiPresetsState),
  visiblePresets: (list: typeof mocks.aiPresetsState.list) => list,
}));

vi.mock("./mobileApi", () => ({
  fetchPing: () => mocks.fetchPing(),
}));

vi.mock("./syncQueue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./syncQueue")>();
  return {
    ...actual,
    hasQueueBridge: () => mocks.hasQueueBridge(),
    queueFlush: () => mocks.queueFlush(),
  };
});

vi.mock("./useBackClosable", () => ({
  useBackClosable: vi.fn(),
}));

import { t } from "../i18n/t";
import { clearMobileActionLogs, getMobileQaMode, setMobileQaMode } from "./mobileActionLog";
import { getLocMode, getMobileTheme, setLocMode, setMobileFontSize, setMobileTheme } from "./mobilePrefs";
import { MobileSettings } from "./MobileSettings";

describe("MobileSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    setMobileQaMode(false);
    clearMobileActionLogs();
    setMobileTheme("system");
    setMobileFontSize("medium");
    setLocMode("ask");
    mocks.settingsState.aiEnabled = true;
    mocks.settingsState.photoMetaMode = "ask";
    mocks.settingsState.voiceTranscribeMode = "auto";
    mocks.settingsState.voiceCleanupMode = "auto";
    mocks.settingsState.notificationsEnabled = true;
    mocks.settingsState.reminderAllDayAt = "09:00";
    mocks.workspacesState.activeId = "ws-1";
    mocks.workspacesState.loaded = true;
    mocks.aiPresetsState.loaded = true;
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders all 6 settings sections, version, and triggers sync/notebook sheets", async () => {
    const onOpenSync = vi.fn();
    render(
      <MobileSettings
        status={{
          pending: 2,
          stuck: 1,
          hasConn: true,
          reachable: true,
          running: false,
          lastOkAt: Date.now() - 60_000,
          lastTryAt: Date.now(),
          lastError: null,
        }}
        onOpenSync={onOpenSync}
      />,
    );

    expect(screen.getByTestId("mobile-conn-card")).toBeTruthy();
    expect(screen.getByTestId("mobile-settings-sync").textContent).toContain(t("mobile.settings_queue_count", { n: 3 }));
    fireEvent.click(screen.getByTestId("mobile-settings-sync"));
    expect(onOpenSync).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(screen.getByTestId("mobile-settings-version").textContent).toContain("v1.4.2");
    });

    fireEvent.click(screen.getByTestId("mobile-settings-notebook"));
    const dialog = screen.getByRole("dialog", { name: t("mobile.workspace_switch_title") });
    fireEvent.click(within(dialog).getByText("업무 노트북"));
    await waitFor(() => {
      expect(mocks.workspacesState.switchTo).toHaveBeenCalledWith("ws-2");
    });
  });

  it("opens appearance and input pickers and saves selections", async () => {
    render(<MobileSettings />);
    await waitFor(() => expect(mocks.fetchPing).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("mobile-settings-choice-theme"));
    const themeDialog = screen.getByRole("dialog", { name: t("mobile.settings_theme") });
    fireEvent.click(within(themeDialog).getByText(t("mobile.theme_dark")));
    expect(getMobileTheme()).toBe("dark");

    fireEvent.click(screen.getByTestId("mobile-settings-choice-photo"));
    const photoDialog = screen.getByRole("dialog", { name: t("mobileSettingsInput.photo_label") });
    fireEvent.click(within(photoDialog).getByText(t("mobileSettingsInput.mode_auto")));
    expect(mocks.settingsState.setPhotoMetaMode).toHaveBeenCalledWith("auto");

    fireEvent.click(screen.getByTestId("mobile-settings-choice-loc"));
    const locDialog = screen.getByRole("dialog", { name: t("mobileSettingsInput.loc_label") });
    fireEvent.click(within(locDialog).getByText(t("mobileSettingsInput.mode_off")));
    expect(getLocMode()).toBe("off");
  });

  it("hides voice cleanup when voice transcribe is off, disables voice when AI is off, and hides preset list when AI is off", async () => {
    mocks.settingsState.voiceTranscribeMode = "off";
    mocks.settingsState.aiEnabled = false;
    render(<MobileSettings />);
    await waitFor(() => expect(mocks.fetchPing).toHaveBeenCalled());

    expect(screen.queryByTestId("mobile-settings-choice-cleanup")).toBeNull();
    expect((screen.getByTestId("mobile-settings-choice-voice") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("mobile-settings-presets-off")).toBeTruthy();
    expect(screen.queryByTestId("mobile-settings-ai-add")).toBeNull();
  });

  it("toggles notifications and shows/hides reminder time field", async () => {
    const { rerender } = render(<MobileSettings />);
    await waitFor(() => expect(mocks.fetchPing).toHaveBeenCalled());

    const toggle = screen.getByTestId("mobile-settings-notifications");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("mobile-settings-reminder-time")).toBeTruthy();

    fireEvent.click(toggle);
    expect(mocks.settingsState.setNotificationsEnabled).toHaveBeenCalledWith(false);

    mocks.settingsState.notificationsEnabled = false;
    rerender(<MobileSettings />);
    expect(screen.queryByTestId("mobile-settings-reminder-time")).toBeNull();
  });

  it("edits an existing AI preset and adds a custom AI preset via modal", async () => {
    render(<MobileSettings />);
    await waitFor(() => expect(mocks.fetchPing).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("mobile-settings-ai-edit-builtin-summary"));
    const editModal = screen.getByRole("dialog", { name: "요약" });
    const nameInput = within(editModal).getByPlaceholderText(t("ai.action_name_placeholder"));
    fireEvent.change(nameInput, { target: { value: "긴 요약" } });
    fireEvent.click(within(editModal).getByText(t("mobile.save_button")));
    await waitFor(() => {
      expect(mocks.aiPresetsState.updateItem).toHaveBeenCalledWith("builtin-summary", {
        name: "긴 요약",
        prompt: "핵심만 정리해줘",
      });
    });

    fireEvent.click(screen.getByTestId("mobile-settings-ai-add"));
    const addModal = screen.getByRole("dialog", { name: t("ai.action_add") });
    fireEvent.change(within(addModal).getByPlaceholderText(t("ai.action_name_placeholder")), { target: { value: "목차" } });
    fireEvent.change(within(addModal).getByPlaceholderText(t("ai.action_prompt_placeholder")), {
      target: { value: "목차 만들어줘" },
    });
    fireEvent.click(within(addModal).getByText(t("mobile.save_button")));
    await waitFor(() => {
      expect(mocks.aiPresetsState.addCustom).toHaveBeenCalledWith("목차", "목차 만들어줘");
    });
  });

  it("toggles QA action log mode and opens the diagnostic log sheet", async () => {
    render(<MobileSettings />);
    await waitFor(() => expect(mocks.fetchPing).toHaveBeenCalled());

    const qaSwitch = screen.getByTestId("mobile-settings-qa-mode");
    expect(qaSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(qaSwitch);
    expect(getMobileQaMode()).toBe(true);
    expect(qaSwitch.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByTestId("mobile-settings-action-log"));
    await waitFor(() => {
      expect(screen.getByTestId("mobile-action-log-sheet")).toBeTruthy();
    });
  });
});
