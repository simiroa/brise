import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PetSection } from "./PetSection";
import { useSettingsStore } from "../../stores/settings";

const callMock = vi.fn();
vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
}));

const listeners = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  },
}));

const openMock = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...args: unknown[]) => openMock(...args),
}));

vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: async () => [
    { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 }, scaleFactor: 1 },
  ],
  getCurrentWindow: () => ({ label: "main" }),
}));

let settings: Record<string, unknown> = {};

function mockBackend(s: Record<string, unknown>, packages: Array<Record<string, unknown>> = []) {
  settings = s;
  callMock.mockReset().mockImplementation((cmd: string) => {
    if (cmd === "settings_get_all") return Promise.resolve({ settings });
    if (cmd === "pet_packages_list") return Promise.resolve({ items: packages });
    if (cmd === "pet_package_asset") return Promise.resolve({ data_url: "data:image/png;base64,AAA" });
    if (cmd === "pet_position_reset") return Promise.resolve({ x: 1744, y: 884 });
    return Promise.resolve({ ok: true });
  });
}

const pkg = (id: string, selected: boolean) => ({
  id,
  display_name: id.toUpperCase(),
  description: "",
  sprite_version_number: 2,
  rows: 11,
  selected,
  dialect: "codex-v2",
  has_preview: false,
  clips: [],
});

describe("PetSection — 설정 > 펫 (Milestone 3, Wave 6+W7)", () => {
  beforeEach(() => {
    mockBackend({});
    openMock.mockReset();
    listeners.clear();
    useSettingsStore.setState({ aiEnabled: true, closeToTray: true, uiLang: "en" } as never);
  });

  it("꺼져 있으면 리드 카드와 한 줄 안내만 렌더링되고 하위 설정은 숨겨진다", async () => {
    mockBackend({ pet_enabled: "0" });
    render(<PetSection />);
    expect(await screen.findByTestId("settings-pet-off-hint")).toBeTruthy();
    expect(screen.getByTestId("settings-pet-enabled-switch").getAttribute("aria-checked")).toBe("false");
    const masterCard = screen.getByTestId("settings-pet-master-card");
    expect(masterCard).toBeTruthy();
    expect(masterCard.id).toBe("settings-anchor-pet_enable");
    expect(screen.queryByTestId("settings-pet-position-select")).toBeNull();
    expect(screen.queryByTestId("settings-pet-dblclick-action")).toBeNull();
  });

  it("켜져 있으면 서브탭 없이 리드 카드, 위치 드롭다운, 동작 섹션이 단일 페이지로 순차 렌더링된다", async () => {
    mockBackend({ pet_enabled: "1" });
    const onNavigate = vi.fn();
    render(<PetSection onNavigate={onNavigate} />);

    // 1. 리드 카드
    const masterCard = await screen.findByTestId("settings-pet-master-card");
    expect(masterCard).toBeTruthy();
    expect(masterCard.id).toBe("settings-anchor-pet_enable");
    expect(screen.getByTestId("pet-preview-96")).toBeTruthy();
    expect(screen.getByTestId("settings-pet-gallery-btn")).toBeTruthy();
    expect(screen.getByTestId("settings-pet-enabled-switch").getAttribute("aria-checked")).toBe("true");

    // 서브탭이 없음을 확인
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("radio", { name: "Character" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Behavior" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Persona" })).toBeNull();
    expect(screen.queryByTestId("settings-pet-persona-card")).toBeNull();

    // 2. 위치 드롭다운 & 리셋 버튼
    expect(screen.getByTestId("settings-pet-position-select")).toBeTruthy();
    expect(screen.getByTestId("settings-pet-position-reset")).toBeTruthy();

    // 3. 더블클릭 동작 & 페르소나 링크
    expect(screen.getByTestId("settings-pet-dblclick-action")).toBeTruthy();
    expect(screen.getByTestId("settings-pet-persona-link")).toBeTruthy();
  });

  it("마스터 토글을 누르면 pet_set_enabled 를 호출한다", async () => {
    mockBackend({ pet_enabled: "0" });
    render(<PetSection />);
    const toggle = await screen.findByTestId("settings-pet-enabled-switch");
    await userEvent.click(toggle);
    expect(callMock).toHaveBeenCalledWith("pet_set_enabled", { enabled: true });
  });

  it("트레이 상주가 꺼져 있으면 경고 배너가 뜨고 버튼 클릭 시 close_to_tray 를 켠다", async () => {
    useSettingsStore.setState({ closeToTray: false } as never);
    mockBackend({ pet_enabled: "1" });
    render(<PetSection />);
    const enableBtn = await screen.findByTestId("settings-pet-needs-tray-enable");
    await userEvent.click(enableBtn);
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { close_to_tray: true } }),
    );
  });

  it("변경 버튼을 누르면 팝오버 갤러리가 열리고 캐릭터 선택 시 즉시 적용 후 팝오버가 닫힌다", async () => {
    mockBackend({ pet_enabled: "1" }, [pkg("pkg-a", true), pkg("pkg-b", false)]);
    render(<PetSection />);

    const changeBtn = await screen.findByTestId("settings-pet-gallery-btn");
    expect(screen.queryByTestId("settings-pet-gallery-popover")).toBeNull();

    // 변경 버튼 클릭하여 팝오버 열기
    await userEvent.click(changeBtn);
    expect(await screen.findByTestId("settings-pet-gallery-popover")).toBeTruthy();
    expect(screen.getByTestId("settings-pet-gallery-drop")).toBeTruthy();

    // pkg-b 선택 시 pet_package_select 호출 및 팝오버 닫힘
    const pkgB = screen.getByTestId("settings-pet-package-pkg-b");
    await userEvent.click(pkgB);
    expect(callMock).toHaveBeenCalledWith("pet_package_select", { id: "pkg-b" });
    await waitFor(() => {
      expect(screen.queryByTestId("settings-pet-gallery-popover")).toBeNull();
    });
  });

  it("페르소나 링크 클릭 시 onNavigate('ai_chat')을 호출한다", async () => {
    mockBackend({ pet_enabled: "1" });
    const onNavigate = vi.fn();
    render(<PetSection onNavigate={onNavigate} />);

    const link = await screen.findByTestId("settings-pet-persona-link");
    await userEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith("ai_chat");
  });

  it("화면 위치 드롭다운 변경 시 pet_set_position 을 호출한다", async () => {
    mockBackend({ pet_enabled: "1" });
    render(<PetSection />);

    const select = await screen.findByTestId("settings-pet-position-select");
    await userEvent.click(select);
    const topLeftOption = await screen.findByRole("option", { name: "Top left" });
    await userEvent.click(topLeftOption);

    expect(callMock).toHaveBeenCalledWith("pet_set_position", { x: 16, y: 16 });
  });

  it("기본 위치로 버튼 클릭 시 pet_position_reset 을 호출한다", async () => {
    mockBackend({ pet_enabled: "1" });
    render(<PetSection />);

    const resetBtn = await screen.findByTestId("settings-pet-position-reset");
    await userEvent.click(resetBtn);
    expect(callMock).toHaveBeenCalledWith("pet_position_reset", {});
  });
});
