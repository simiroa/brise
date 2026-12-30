/**
 * 세컨드 브레인(PLAN-2026-10-28-second-brain-M1) 화면 공용 조각 — 역할 이름표와 창 사이 신호.
 * 설정 창·본 창·브리핑 창이 모두 쓰므로 스토어를 import 하지 않는다(창마다 스토어가 따로다).
 * 역할 id(source/material/record/wiki)는 DB 값(`folders.auto_role`) 그대로다 — 개명하지 않는다.
 */
import { emit } from "@tauri-apps/api/event";
import { t } from "../i18n/t";
import { callSilent } from "./invoke";

export const BRAIN_ROLES = ["source", "material", "record", "wiki"] as const;
export type BrainRole = (typeof BRAIN_ROLES)[number];
/** 폴더 성격(방식 골격이 정한다, PLAN-2026-11-18-brain-methods M2) — 역할 고르기 목록(`BRAIN_ROLES`)에는 없다. */
export const BRAIN_NATURES: readonly string[] = ["work", "guide", "archive"];

/** 정돈이 끝날 때 워커가 내는 이벤트(`brain-run-finished`) — 본 창 트리와 설정 카드가 다시 읽는다. */
export const BRAIN_RUN_FINISHED_EVENT = "brain-run-finished";
/** 설정 창 → 본 창: 이 폴더의 설정(지침) 모달을 열어라. 모달은 본 창에만 있다. */
export const BRAIN_OPEN_RULES_EVENT = "brain-open-folder-rules";

/** 역할 이름표 — 알 수 없는 값·역할 없음은 null(배지를 그리지 않는다). 키는 일부러 리터럴로 쓴다(i18n 미사용 키 검사가 동적 키를 못 본다). */
export function roleLabel(role: string | null | undefined): string | null {
  switch (role) {
    case "source":
      return t("brain.role_source");
    case "material":
      return t("brain.role_material");
    case "record":
      return t("brain.role_record");
    case "wiki":
      return t("brain.role_wiki");
    // 성격(방식 골격이 정한다 — 사용자가 고르지 않는다, M2 B7).
    case "work":
      return t("brain.role_work");
    case "guide":
      return t("brain.role_guide");
    case "archive":
      return t("brain.role_archive");
    // 성격이 아니라 "지침 글이 있는 내 폴더" 묶음(분류 목적지 참조 `r:rules`) — 이름표가 없으면 키 `rules` 가 화면에 샜다(2026-11-18).
    case "rules":
      return t("brain.role_rules");
    default:
      return null;
  }
}

/** 설정 창에서 "지침 열기" — 본 창을 앞으로 띄우고(펫 칩과 같은 경로) 그 폴더의 설정 모달을 열게 한다. */
export async function openFolderRulesInMain(folderId: string): Promise<void> {
  await callSilent("pet_open_main", {}).catch(() => undefined); // silent-ok: 창 앞으로 가져오기는 보조 — 이벤트가 본 동작
  await emit(BRAIN_OPEN_RULES_EVENT, { folder_id: folderId });
}
