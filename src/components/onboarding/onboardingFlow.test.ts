import { describe, it, expect, vi, beforeEach } from "vitest";
import { useSettingsStore } from "../../stores/settings";
import { useOnboardingSession } from "../../stores/onboardingSession";
import { resolveNotebookName, commitPage, discardPage, settleAi, completeAfterImport } from "./onboardingFlow";

const callSilentMock = vi.fn();
vi.mock("../../lib/invoke", async () => ({
  ...(await vi.importActual<typeof import("../../lib/invoke")>("../../lib/invoke")),
  call: vi.fn(),
  callSilent: (...a: unknown[]) => callSilentMock(...a),
}));
vi.mock("../../lib/dataMove", () => ({ runDataMove: vi.fn() }));
vi.mock("../../lib/diag", () => ({ reportFallback: vi.fn() }));

// 노트북 이름 칸 기본값 규칙의 특성화 테스트 — 사용자가 지은 이름은 shuffle 전까지 보존된다.
const ideas = ["Alpha", "Beta", "Gamma"];
const base = { ideas, ideaIdx: 0, live: "My notes", draft: null, shuffled: false };

describe("resolveNotebookName", () => {
  it("keeps the user's own name unless shuffled", () => {
    expect(resolveNotebookName(base)).toEqual({ notebookName: "My notes", hasOwnName: true });
    expect(resolveNotebookName({ ...base, shuffled: true, ideaIdx: 4 }).notebookName).toBe("Beta");
  });

  it("proposes an idea when the name is a seeded one", () => {
    expect(resolveNotebookName({ ...base, live: "Brise", ideaIdx: 1 })).toEqual({ notebookName: "Beta", hasOwnName: false });
    expect(resolveNotebookName({ ...base, live: "Histoire de Corée" }).hasOwnName).toBe(false);
  });

  it("lets the draft win over everything", () => {
    expect(resolveNotebookName({ ...base, draft: "Draft", shuffled: true }).notebookName).toBe("Draft");
    expect(resolveNotebookName({ ...base, live: "Brise", draft: "" }).notebookName).toBe("");
  });

  it("falls back to the live name when there are no ideas", () => {
    expect(resolveNotebookName({ ...base, ideas: [], live: "Brise" }).notebookName).toBe("Brise");
  });
});

// 초안/확정 계약 — stores/onboardingSession.ts 머리 주석.
describe("page commit / discard / settle", () => {
  beforeEach(() => {
    callSilentMock.mockReset().mockResolvedValue(undefined);
    useOnboardingSession.getState().restart();
    useSettingsStore.setState({
      attachmentStorageMode: "copy",
      holidayRegion: "none",
      regionEnabled: false,
      defaultMapLocation: { lat: 0, lng: 0, zoom: 150 },
    } as never);
  });

  it("data page: Next confirms the draft path, Skip reverts it to the confirmed one", async () => {
    useOnboardingSession.getState().patch({ dataDraftPath: "/a", pendingDataPath: null });
    await discardPage(2);
    expect(useOnboardingSession.getState().dataDraftPath).toBeNull();

    useOnboardingSession.getState().patch({ dataDraftPath: "/a" });
    expect(await commitPage(2)).toBe(true);
    expect(useOnboardingSession.getState().pendingDataPath).toBe("/a");

    useOnboardingSession.getState().patch({ dataDraftPath: "/b" });
    await discardPage(2);
    expect(useOnboardingSession.getState().dataDraftPath).toBe("/a"); // 확정값으로 복귀
    expect(useOnboardingSession.getState().pendingDataPath).toBe("/a");
  });

  it("region page: a failed save keeps the draft unconfirmed and writes nothing else", async () => {
    const setHolidayRegion = vi.fn();
    useSettingsStore.setState({
      setDefaultMapLocation: vi.fn().mockResolvedValue(false),
      setRegionEnabled: vi.fn(),
      setHolidayRegion,
    } as never);
    useOnboardingSession.getState().patch({ regionDraft: { label: "Seoul", lat: 1, lng: 2 }, holidayDraft: "kr" });

    expect(await commitPage(3)).toBe(false);
    expect(useOnboardingSession.getState().confirmedRegion).toBeNull();
    expect(setHolidayRegion).not.toHaveBeenCalled();
  });

  it("region page: a swallowed setter failure (value rolled back) is detected by re-reading the store", async () => {
    useSettingsStore.setState({
      setDefaultMapLocation: vi.fn().mockResolvedValue(true),
      setRegionEnabled: vi.fn().mockResolvedValue(undefined), // 롤백돼 regionEnabled 는 여전히 false
    } as never);
    useOnboardingSession.getState().patch({ regionDraft: { label: "Seoul", lat: 1, lng: 2 } });

    expect(await commitPage(3)).toBe(false);
    expect(useOnboardingSession.getState().confirmedRegion).toBeNull();
  });

  it("AI: a leftover snapshot (never adopted) is restored once and cleared", async () => {
    const snap = { ai_provider: "ollama", ai_api_key: "", ai_model: "m" };
    useOnboardingSession.getState().patch({ aiRestore: snap });
    await settleAi();
    expect(callSilentMock).toHaveBeenCalledWith("settings_set", { entries: snap });
    expect(useOnboardingSession.getState().aiRestore).toBeNull();

    callSilentMock.mockClear();
    await settleAi(); // 이미 비웠다 — 두 번 되돌리지 않는다
    expect(callSilentMock).not.toHaveBeenCalled();
  });

  it("AI: settle waits for an in-flight test so the restore lands AFTER the test's own writes", async () => {
    const order: string[] = [];
    let finish!: () => void;
    const inflight = new Promise<void>((r) => (finish = () => (order.push("test-write"), r())));
    useOnboardingSession.getState().patch({ aiRestore: { ai_provider: "gemini" }, aiTestInFlight: inflight });
    callSilentMock.mockImplementation(async () => void order.push("restore"));

    const settling = settleAi();
    await Promise.resolve();
    expect(order).toEqual([]); // 아직 테스트가 안 끝났다 — 되돌리지 않는다
    finish();
    await settling;
    expect(order).toEqual(["test-write", "restore"]);
  });

  it("region commit: a later failed write rolls the map location back (skip leaves no trace)", async () => {
    const setDefaultMapLocation = vi.fn().mockResolvedValue(true);
    useSettingsStore.setState({
      setDefaultMapLocation,
      setRegionEnabled: vi.fn().mockResolvedValue(undefined), // 롤백돼 여전히 false
    } as never);
    useOnboardingSession.getState().patch({ regionDraft: { label: "Seoul", lat: 1, lng: 2 } });

    expect(await commitPage(3)).toBe(false);
    expect(setDefaultMapLocation).toHaveBeenCalledTimes(2);
    expect(setDefaultMapLocation).toHaveBeenLastCalledWith({ lat: 0, lng: 0, zoom: 150 }); // 원래 위치로
  });

  it("AI: Skip on page 4 restores like leaving does", async () => {
    useOnboardingSession.getState().patch({ aiRestore: { ai_provider: "gemini" } });
    await discardPage(4);
    expect(callSilentMock).toHaveBeenCalledWith("settings_set", { entries: { ai_provider: "gemini" } });
  });
});

describe("completeAfterImport", () => {
  it("restores an un-adopted AI test before completing — the import path must not leave test settings behind", async () => {
    callSilentMock.mockReset().mockResolvedValue(undefined);
    const setOnboardingCompleted = vi.fn().mockResolvedValue(undefined);
    useSettingsStore.setState({ setOnboardingCompleted } as never);
    useOnboardingSession.getState().patch({ aiRestore: { ai_provider: "gemini" } });

    await completeAfterImport();

    expect(callSilentMock).toHaveBeenCalledWith("settings_set", { entries: { ai_provider: "gemini" } });
    expect(setOnboardingCompleted).toHaveBeenCalledWith(true);
  });
});
