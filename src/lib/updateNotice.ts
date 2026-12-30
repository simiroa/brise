import { getVersion } from "@tauri-apps/api/app";
import { t } from "../i18n/t";
import { isBrowser } from "./env";
import { reportFallback } from "./diag";
import { pushNotice, removeNotice } from "./frameNotices";
import { parseReleaseNotes } from "./releaseNotes";
import { openSettings } from "./openSettings";
import { useSettingsStore } from "../stores/settings";
import { useUpdateStatus } from "../components/settings/updateStatus";

/**
 * 업데이트 → 앱 알림 행(2026-11-27 오너) — 확인 대화상자도, 브리프의 별도 업데이트 카드도 없다. 벨·브리프 '알림·일정'이 같은 행을 본다.
 *  - 새 버전: `update:<버전>` 행 [설치 →] · [다음에 알림(7일 후)]. 미루기는 버전별이라 더 새 버전이 나오면 다시 뜬다.
 *  - 설치 뒤 첫 실행: `update-notes:<버전>` 행 [변경 사항 보기 →] = 설정 › 제품·업데이트의 변경 내용. 닫으면 보관값을 비운다.
 * 확인 자체는 App 의 부팅 15초 뒤 자동 확인(useUpdateStatus.probe)이 하고, 이 모듈은 그 상태를 알림으로 옮기기만 한다.
 */
export const UPDATE_SNOOZE_DAYS = 7;

function publishAvailable(version: string, installing: boolean): void {
  pushNotice({
    key: `update:${version}`,
    kind: "update",
    title: t("home.notice_update_title", { version }),
    text: t("home.notice_update_text", { version }),
    actionLabel: t(installing ? "home.notice_update_installing" : "home.notice_update_install"),
    busy: installing,
    snoozeDays: UPDATE_SNOOZE_DAYS,
    onAction: () => void useUpdateStatus.getState().install(),
  });
}

async function publishInstalledNotes(): Promise<void> {
  const s = useSettingsStore.getState();
  if (!s.releaseNotesPending) return;
  const appVersion = await getVersion();
  const pending = parseReleaseNotes(s.releaseNotesPending);
  if (!pending || pending.version !== appVersion) {
    await s.setReleaseNotesPending(""); // 낡거나 손상된 값 — 알림 없이 비운다
    return;
  }
  pushNotice({
    key: `update-notes:${pending.version}`,
    kind: "update",
    title: t("home.notice_updated_title", { version: pending.version }),
    text: pending.notes.split("\n").find((l) => l.trim())?.trim() ?? "",
    actionLabel: t("home.notice_updated_open"),
    onAction: () => void openSettings("update_notes"),
    onDismiss: () => void useSettingsStore.getState().setReleaseNotesPending(""),
  });
}

/** 본 창에서 한 번 — 업데이트 상태를 알림 행에 잇는다. 해제 함수를 돌려준다(알림 자체는 남긴다). */
export function installUpdateNotices(): () => void {
  if (isBrowser()) return () => {};
  publishInstalledNotes().catch((e) => reportFallback("update_notice", "notes_failed", String(e)));
  let shown: string | null = null;
  const sync = ({ phase, version }: { phase: string; version?: string }) => {
    if ((phase === "available" || phase === "installing") && version) {
      shown = version;
      publishAvailable(version, phase === "installing");
    } else if (phase === "error" && shown) {
      publishAvailable(shown, false); // 설치 실패 — 다시 누를 수 있게 잠금만 푼다(원인은 installUpdate 가 진단에 남겼다)
    } else if (phase === "latest" && shown) {
      removeNotice(`update:${shown}`);
      shown = null;
    }
  };
  sync(useUpdateStatus.getState());
  return useUpdateStatus.subscribe(sync);
}
