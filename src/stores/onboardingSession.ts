import { create } from "zustand";
import type { AttachmentStorageMode, HolidayRegion } from "./prefs";

/**
 * 온보딩의 **이번 실행** 상태(PLAN-2026-09-28 §4). 영속하지 않는다 — 다음 실행은 첫 화면부터.
 *
 * 컴포넌트 state 가 아니라 스토어인 이유: 온보딩 페이지는 App.tsx 의 `.app`(key={uiLang}) 안에
 * 있어서 언어를 바꾸면 통째로 리마운트된다. 첫 화면에서 언어를 고르는 순간 입력한 노트북 이름·
 * 보던 화면이 날아가던 것을 여기서 막는다. `dismissed`(X) 도 App 의 표시 게이트가 읽어야 해서 여기.
 *
 * ── 초안 / 확정 계약 (2026-10-28 온보딩 재정비) ──────────────────────────────────────────────
 * 쪽마다 **초안**(…Draft·regionQuery·dataDraftPath)과 **확정값**(confirmedRegion·pendingDataPath)이 갈려 있다.
 *   · 쪽 안의 입력은 전부 초안이고 이 스토어에 산다 — 쪽 컴포넌트가 언마운트돼도(요약에서 이전, 언어 변경)
 *     입력이 남아, 화면에 안 보이는 선택이 저장되는 일이 없다.
 *   · 설정·저장 위치에 닿는 일은 그 쪽의 "다음"(onboardingFlow.commitPage) 에서만 일어난다.
 *   · "건너뛰기"(discardPage)는 초안을 확정값으로 되돌린다 — 건너뛴 쪽은 아무것도 바꾸지 않는다.
 *   · "이전"은 아무것도 하지 않는다(초안 유지).
 * 마무리(finishOnboarding)는 확정값만 읽는다.
 *
 * 예외(의도적으로 즉시 적용되고 건너뛰어도 되돌리지 않는다): 1쪽 테마·재질·강조색(미리보기가 곧 적용), 5쪽 동기화 서버
 * 켜기(사용자가 누른 명시적 행동 — 끄기 버튼이 같은 쪽에 있다). 4쪽 AI 테스트는 설정을 실제로 바꾸지만 aiRestore 로
 * 되돌릴 수 있다(채택하지 않고 떠나면 settleAi).
 */
export type OnboardingScreen = "first" | "import" | "setup" | "done";

export interface RegionSelection {
  label: string;
  lat: number;
  lng: number;
}

interface OnboardingSessionState {
  dismissed: boolean;
  screen: OnboardingScreen;
  setupPage: number;
  /** 첫 화면 노트북 이름 입력 — null 이면 아직 손대지 않음(재밌는 이름 제안을 보여준다). */
  notebookDraft: string | null;
  /** 첫 화면에 제안하는 재밌는 노트북 이름의 순번 — 목록은 언어별 i18n(onboarding.notebook_name_ideas). */
  nameIdeaIdx: number;
  /** 새로고침(shuffle)을 한 번이라도 눌렀는지 — 이미 지은 이름이 있는 노트북은 이때부터만 재밌는 제안을 보인다. */
  nameShuffled: boolean;

  /** 2쪽(데이터) 초안 — 고른 새 저장 위치(점검 통과분)와 첨부 저장 방식. "다음"에서 확정된다. */
  dataDraftPath: string | null;
  attachModeDraft: AttachmentStorageMode | null;
  /**
   * **확정된** 새 저장 위치 — PLAN-2026-09-28-onboarding-rebuild.md §6 D4: 온보딩에서는 위치만 골라 두고
   * 실제 이동(복사+재시작)은 요약 화면 "내 노트 시작하기"에서 한 번만 일어난다. null = 기본 위치 유지.
   */
  pendingDataPath: string | null;

  /** 3쪽(지역) 초안 — 검색어·고른 곳·휴일 칩(null = 손 안 댐). "확인"에서 확정된다. */
  regionQuery: string;
  regionDraft: RegionSelection | null;
  holidayDraft: HolidayRegion | null;
  /** 요약에 보이는 지역은 "확정해서 저장한" 것뿐 — 고르기만 하고 건너뛰면 저장되지 않았으므로 "설정 안 함". */
  confirmedRegion: RegionSelection | null;

  /**
   * 4쪽(AI) — 연결 테스트가 쓰기 전의 ai_* 설정 원본(첫 테스트 때 한 번 찍는다). 채택하지 않고 떠나면 이걸로 되돌린다.
   * 채택(켜기 성공)이 확정 시점이라 그때 null 로 비운다 — 채택 뒤 다시 테스트하면 그 시점의 설정이 새 원본이 된다.
   */
  aiRestore: Record<string, unknown> | null;
  /** 진행 중인 4쪽 연결 테스트 — settleAi 가 이게 끝나기를 기다린 뒤 되돌린다(건너뛰기·X 가 테스트의 설정 쓰기와 엇갈리지 않게). */
  aiTestInFlight: Promise<void> | null;
  aiAdopted: { provider: string; model: string | null } | null;

  /** 5쪽(기기 연결) — 요약이 읽는다. 쪽이 언마운트돼도 마지막으로 안 값이 남는다. */
  connect: { enabled: boolean; qrSvg: string | null };

  /** 마무리에서 새 노트 초안을 이미 열었는가 — 완료 저장이 실패해 다시 눌렀을 때 초안이 또 생기지 않게. */
  noteOpened: boolean;

  dismiss: () => void;
  /** 설정의 "온보딩 다시 시작하기" — 첫 화면부터, 초안 없이. 데이터·설정은 건드리지 않는다. */
  restart: () => void;
  setScreen: (s: OnboardingScreen) => void;
  setSetupPage: (n: number) => void;
  setNotebookDraft: (v: string) => void;
  /** 다른 이름 추천 — 손대지 않은 상태(초안 없음)로 되돌려 새 제안이 보이게 한다. */
  shuffleNameIdea: () => void;
  /** 쪽 초안·확정값을 한꺼번에 갱신한다(흐름 로직과 쪽 컴포넌트가 같은 한 길로). */
  patch: (p: Partial<OnboardingDraftState>) => void;
}

export type OnboardingDraftState = Pick<
  OnboardingSessionState,
  | "dataDraftPath"
  | "attachModeDraft"
  | "pendingDataPath"
  | "regionQuery"
  | "regionDraft"
  | "holidayDraft"
  | "confirmedRegion"
  | "aiRestore"
  | "aiTestInFlight"
  | "aiAdopted"
  | "connect"
  | "noteOpened"
>;

const randomIdx = () => Math.floor(Math.random() * 1000);

const freshDrafts = (): OnboardingDraftState => ({
  dataDraftPath: null,
  attachModeDraft: null,
  pendingDataPath: null,
  regionQuery: "",
  regionDraft: null,
  holidayDraft: null,
  confirmedRegion: null,
  aiRestore: null,
  aiTestInFlight: null,
  aiAdopted: null,
  connect: { enabled: false, qrSvg: null },
  noteOpened: false,
});

export const useOnboardingSession = create<OnboardingSessionState>((set) => ({
  dismissed: false,
  screen: "first",
  setupPage: 1,
  notebookDraft: null,
  nameIdeaIdx: randomIdx(),
  nameShuffled: false,
  ...freshDrafts(),
  dismiss: () => set({ dismissed: true }),
  restart: () =>
    set({
      dismissed: false,
      screen: "first",
      setupPage: 1,
      notebookDraft: null,
      nameIdeaIdx: randomIdx(),
      nameShuffled: false,
      ...freshDrafts(),
    }),
  setScreen: (screen) => set({ screen }),
  setSetupPage: (setupPage) => set({ setupPage }),
  setNotebookDraft: (notebookDraft) => set({ notebookDraft }),
  shuffleNameIdea: () => set((s) => ({ nameIdeaIdx: s.nameIdeaIdx + 1, nameShuffled: true, notebookDraft: null })),
  patch: (p) => set(p),
}));
