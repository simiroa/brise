// 온보딩의 비시각 흐름 — 노트북 이름 확정 · 마무리(새 노트 초안 / 저장 위치 이동) · 가져오기 뒤 완료.
// 컴포넌트는 `starting` 같은 화면 상태만 다루고, 스토어·IPC 를 만지는 순서는 여기서만 정한다.
import { useSettingsStore } from "../../stores/settings";
import { useWorkspacesStore } from "../../stores/workspaces";
import { useNotesStore } from "../../stores/notes";
import { useOnboardingSession } from "../../stores/onboardingSession";
import { runDataMove } from "../../lib/dataMove";
import { callSilent } from "../../lib/invoke";
import { reportFallback } from "../../lib/diag";

// 첫 실행 시드가 만든 이름들 — 이 이름이면 "사용자가 지은 이름"이 아니므로 그대로 두라는 안내를
// 띄우지 않는다. "Brise" 는 현재 시드(migrations.rs seed), 나머지는 옛 시드명.
export const SEEDED_NOTEBOOK_NAMES = new Set(["Brise", "Histoire de Corée"]);

/**
 * 노트북 이름 칸 기본값(오너 2026-09-29): 시드 이름이면 언어별 재밌는 이름을 제안한다(언어를 바꾸면
 * 제안도 바뀐다). 사용자가 지은 이름이 있으면 그 이름이 기본값이다 — 어느 경로를 타든 조용히 개명되지
 * 않는다(§4). 재밌는 제안은 새로고침(shuffle)을 눌렀을 때만 나타나고, 그때 "지금 이름 그대로 두기"로
 * 돌아올 수 있다.
 */
export function resolveNotebookName(args: {
  ideas: string[];
  ideaIdx: number;
  live: string;
  draft: string | null;
  shuffled: boolean;
}): { notebookName: string; hasOwnName: boolean } {
  const { ideas, ideaIdx, live, draft, shuffled } = args;
  const nameIdea = ideas.length ? ideas[ideaIdx % ideas.length] : live;
  const hasOwnName = !!live && !SEEDED_NOTEBOOK_NAMES.has(live);
  const notebookName = draft ?? (hasOwnName && !shuffled ? live : nameIdea);
  return { notebookName, hasOwnName };
}

// 첫 화면의 노트북 이름은 세 경로 중 무엇을 고르든 그때 확정한다 — 빈 값·변화 없음은 건너뛴다.
// 이름 저장이 실패하면(call() 이 토스트) 경로로 넘어가지 않고 첫 화면에 남는다.
export async function commitNotebookName(rawName: string): Promise<boolean> {
  const w = useWorkspacesStore.getState();
  const activeWs = w.workspaces.find((ws) => ws.id === w.activeId); // = 노트북
  const name = rawName.trim();
  if (!w.activeId || !name || name === activeWs?.name) return true;
  try {
    await useWorkspacesStore.getState().rename(w.activeId, name);
    return true;
  } catch {
    return false;
  }
}

// ── 쪽 확정 / 폐기 (초안·확정 계약 — stores/onboardingSession.ts 머리 주석) ─────────────────────

/** 4쪽 연결 테스트가 쓰는 ai_* 키 — 테스트는 설정을 실제로 바꾸므로 떠날 때 되돌릴 대상이다. */
export const AI_RESTORE_KEYS = ["ai_provider", "ai_api_key", "ai_endpoint", "ai_provider_creds", "ai_model"] as const;

/**
 * 쪽의 초안을 설정·저장 위치로 **확정**한다 — "다음/확인" 에서만 부른다. 하나라도 저장이 안 되면 false
 * (스토어가 롤백했고 call() 이 토스트를 띄웠다) — 호출자는 그 쪽에 머문다. 저장 뒤 값을 다시 읽어 확인하는 이유:
 * setSimplePref 류는 실패를 삼키고 롤백만 하므로 반환값으로는 성패를 알 수 없다.
 */
export async function commitPage(page: number): Promise<boolean> {
  const sess = useOnboardingSession.getState();
  const settings = () => useSettingsStore.getState();

  if (page === 2) {
    const mode = sess.attachModeDraft;
    if (mode && mode !== settings().attachmentStorageMode) {
      await settings().setAttachmentStorageMode(mode);
      if (settings().attachmentStorageMode !== mode) return false;
    }
    sess.patch({ pendingDataPath: sess.dataDraftPath, attachModeDraft: null });
    return true;
  }

  if (page === 3) {
    const sel = sess.regionDraft;
    if (!sel) return true; // 고른 곳이 없으면 확정할 것도 없다(확정값은 그대로).
    // 세 번의 저장이 한 묶음이다 — 뒤의 것이 실패하면 앞의 것을 되돌려, 이 쪽에 머물렀다 건너뛰어도 흔적이 남지 않는다
    // ("건너뛰기는 아무것도 바꾸지 않는다" 계약).
    const prevLoc = settings().defaultMapLocation;
    const prevEnabled = settings().regionEnabled;
    if (!(await settings().setDefaultMapLocation({ ...prevLoc, lat: sel.lat, lng: sel.lng }))) return false;
    const rollback = async () => {
      await settings().setDefaultMapLocation(prevLoc);
      if (settings().regionEnabled !== prevEnabled) await settings().setRegionEnabled(prevEnabled);
    };
    if (!prevEnabled) {
      await settings().setRegionEnabled(true);
      if (!settings().regionEnabled) {
        await rollback();
        return false;
      }
    }
    const holiday = sess.holidayDraft;
    if (holiday && holiday !== settings().holidayRegion) {
      await settings().setHolidayRegion(holiday);
      if (settings().holidayRegion !== holiday) {
        await rollback();
        return false;
      }
    }
    sess.patch({ confirmedRegion: sel, holidayDraft: null });
    return true;
  }

  return true;
}

/** "건너뛰기" — 쪽의 초안을 확정값으로 되돌린다. 건너뛴 쪽은 설정에도 마무리에도 아무 흔적을 남기지 않는다. */
export async function discardPage(page: number): Promise<void> {
  const sess = useOnboardingSession.getState();
  if (page === 2) {
    sess.patch({ dataDraftPath: sess.pendingDataPath, attachModeDraft: null });
  } else if (page === 3) {
    const confirmed = sess.confirmedRegion;
    sess.patch({ regionDraft: confirmed, regionQuery: confirmed?.label ?? "", holidayDraft: null });
  } else if (page === 4) {
    await settleAi();
  }
}

/**
 * 4쪽에서 테스트하느라 바뀐 ai_* 설정을, 채택하지 않은 채로 온보딩을 떠날 때(건너뛰기·X·마무리·가져오기) 원래대로 돌린다.
 * 채택(켜기 성공)은 확정이라 그 순간 스냅샷이 비워지므로(OnboardingAiStep.handleAdopt) 여기 남은 스냅샷은 항상 "채택
 * 안 된 테스트의 흔적"이다. 진행 중인 테스트가 있으면 그 쓰기가 끝난 뒤에 되돌린다 — 안 그러면 되돌린 다음에 테스트의
 * 설정 쓰기가 도착해 흔적이 남는다. 되돌리기가 실패해도 떠나는 길을 막지 않는다 — 진단에만 남긴다.
 */
export async function settleAi(): Promise<void> {
  const inflight = useOnboardingSession.getState().aiTestInFlight;
  if (inflight) await inflight; // 테스트 본문은 스스로 예외를 삼킨다(OnboardingAiStep.runTest)
  const sess = useOnboardingSession.getState();
  const snap = sess.aiRestore;
  if (!snap) return;
  sess.patch({ aiRestore: null });
  const entries: Record<string, unknown> = {};
  for (const k of AI_RESTORE_KEYS) if (snap[k] !== undefined) entries[k] = snap[k];
  if (Object.keys(entries).length === 0) return;
  try {
    await callSilent("settings_set", { entries });
  } catch (e) {
    reportFallback("onboarding", "ai_restore_failed", e instanceof Error ? e.message.slice(0, 60) : "error");
  }
}

/**
 * 바로 시작하기 / 요약 화면의 마지막 — 기존 새 노트 초안을 성공적으로 연 뒤에만 완료 처리한다(§4).
 * 실패하면 온보딩은 열린 채로 남고 onboarding_completed는 바뀌지 않는다.
 *
 * 읽는 것은 **확정값**(pendingDataPath)뿐이다 — 고르다 만 초안이 이동을 일으키지 않는다.
 *
 * 데이터 관리 쪽 D4(PLAN §6): 새 저장 위치가 확정돼 있으면 노트 초안은 만들지 않는다(어차피
 * 재시작 뒤 사라질 초안이라 저장할 이유가 없다) — onboardingCompleted 를 먼저 참으로 저장해
 * 그 값이 스냅샷에 실려 이동한 뒤(D4), lib/dataMove.ts 의 단일 관문(runDataMove, main 창 전용)
 * 이 복사 + 재시작을 맡는다. 성공하면 Rust 가 프로세스를 재시작하므로 이 아래는 더 돌지 않는다
 * (컴포넌트도 onboardingCompleted 게이트로 이미 언마운트됐다). 실패하면(call() 이 이미 토스트를
 * 띄운다) 완료 플래그는 그대로 두고(노트가 없어도 완료는 이미 확정) 위치 선택만 지워
 * 되풀이 재시도를 막은 뒤 — 그래도 사용자가 노트 하나엔 도착하도록 이제야 newNote() 를 연다.
 * 원본 데이터는 손대지 않았으므로 이동은 설정 > 일반의 "위치 변경"(같은 관문)으로 다시 시도할 수 있다.
 *
 * 완료 저장의 성패는 반환값이 아니라 **저장 뒤 스토어 값**으로 읽는다(setSimplePref 는 실패를 삼키고 롤백한다).
 * 롤백됐으면 "failed" — 낙관 갱신이 위저드를 잠깐 닫았다 다시 연 것이므로 입력은 세션 스토어에 그대로 있고,
 * 새 노트 초안은 noteOpened 로 다시 만들지 않는다.
 *
 * 반환: "restarting" 이면 재시작이 창을 대신하므로 호출자는 로컬 state 를 건드리지 않는다.
 * "settled"/"failed" 면 호출자가 진행 표시를 내린다.
 */
export async function finishOnboarding(): Promise<"restarting" | "settled" | "failed"> {
  await settleAi(); // 채택 안 한 테스트 흔적은 마무리 경로(첫 화면의 "바로 시작" 포함)에서도 남기지 않는다.
  const sess = useOnboardingSession.getState();
  const path = sess.pendingDataPath;

  const markCompleted = async () => {
    await useSettingsStore.getState().setOnboardingCompleted(true);
    return useSettingsStore.getState().onboardingCompleted;
  };

  if (path) {
    if (!(await markCompleted())) return "failed";
    try {
      await runDataMove(path);
      return "restarting"; // 재시작이 이 창을 대신할 것 — 더 이상 로컬 state 를 바꾸지 않는다.
    } catch {
      sess.patch({ pendingDataPath: null, dataDraftPath: null });
      try {
        await useNotesStore.getState().newNote();
      } catch {
        // silent-ok: newNote 의 call() 이 이미 토스트했다 — 완료는 이미 확정이라 더 할 일이 없다.
      }
      return "settled";
    }
  }

  if (!sess.noteOpened) {
    try {
      await useNotesStore.getState().newNote();
    } catch {
      return "settled";
    }
    sess.patch({ noteOpened: true });
  }
  return (await markCompleted()) ? "settled" : "failed";
}

// 가져오기는 실제 가져오기 성공(ImportSourcesPanel의 onImported)에서만 완료 처리한다 — 이미
// 노트가 만들어졌으므로 newNote()로 빈 초안을 더 열지 않는다.
export async function completeAfterImport(): Promise<void> {
  await settleAi(); // 4쪽에서 테스트만 하고 채택 안 한 흔적이 가져오기 경로로 완료되며 남지 않게
  await useSettingsStore.getState().setOnboardingCompleted(true);
}
