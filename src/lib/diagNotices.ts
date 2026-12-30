/**
 * Rust diag::notify_user()/worker_stopped() 가 쌓아 둔 사용자 알림 → 앱 알림(AUDIT-2026-11-27 A1). 중대한 것은 프레임 알림
 * (토스트 + 벨·브리프 행, lib/frameNotices.ts)으로 남고, 매일 돌아오는 안내 둘만 토스트로 끝난다. 대기열을 가져오는(drain) 시점은
 * App.tsx 가 갖는다(부팅 뒤에만).
 */
import { t } from "../i18n/t";
import { emitNotice } from "./invoke";
import { pushNotice } from "./frameNotices";
import type { DiagNotice } from "./commands.gen";

/** 놓쳐도 되는 안내 — 승인 대기 모아 보기(하루 한 번)·AI 하루 상한 근접. 벨에 쌓지 않는다. */
const TOAST_ONLY = new Set(["review_digest", "brain_cap_near"]);

export function diagWorkerDisplayName(worker: string): string {
  if (worker === "schedule") return t("common.diag_worker_schedule");
  if (worker === "collect") return t("common.diag_worker_collect");
  return worker;
}

/** AUDIT-2026-09-26-fallback-observability.md §7 item 6 — PINNED code 는 전용 문구, 미지 code 는 feature/code 를 보여주는 공용 문구. */
export function diagNoticeMessage(notice: DiagNotice): string {
  switch (notice.code) {
    case "db_restored_from_backup":
      return t("common.diag_notice_db_restored_from_backup", {
        backup: notice.params.backup ?? "",
        quarantine: notice.params.quarantine ?? "",
      });
    case "worker_stopped":
      return t("common.diag_notice_worker_stopped", {
        worker: diagWorkerDisplayName(notice.params.worker ?? ""),
      });
    // 교체 스왑(복원·초기화)이 실패해 되돌리기마저 어긋난 경우(Rust backup.rs::swap_live_state) — 재시작 안내 + 스냅샷 파일 이름.
    case "db_connection_lost":
      return t("common.diag_notice_db_connection_lost", { snapshot: notice.params.snapshot ?? "" });
    case "swap_recovery_failed":
      return t("common.diag_notice_swap_recovery_failed", { snapshot: notice.params.snapshot ?? "" });
    case "unsaved_edits_lost":
      return t("common.diag_notice_unsaved_edits_lost");
    case "tray_create_failed":
      return t("common.diag_notice_tray_create_failed");
    // 세컨드 브레인 정돈이 기기 하루 상한의 80% 에 닿음(L1 ⓘ, run.rs) — 하루 한 번.
    case "brain_cap_near":
      return t("common.diag_notice_brain_cap_near", {
        used: notice.params.used ?? "",
        cap: notice.params.cap ?? "",
        backlog: notice.params.backlog ?? "",
      });
    // 승인 대기 모아 보기(PLAN-2026-11-18-brain-methods M4, automation::review_digest_tick) — 설정한 시각에 하루 한 번.
    case "review_digest":
      return t("common.diag_notice_review_digest", { n: notice.params.n ?? "" });
    // 챗 쓰기 묶음 적용이 실패했는데 앞서 쓴 것까지 되돌리지 못했다(C5, commands/pet.rs) — 노트에 일부가 남았다.
    case "chat_plan_rollback_incomplete":
      return t("common.diag_notice_chat_plan_rollback_incomplete");
    default:
      return t("common.diag_notice_generic", { feature: notice.feature, code: notice.code });
  }
}

/** W7 Q11 — 진단 알림도 벨·브리프 행에서 제목 + 설명 두 단으로 읽히도록 code 별 짧은 제목을 붙인다. */
export function diagNoticeTitle(notice: DiagNotice): string {
  switch (notice.code) {
    case "db_restored_from_backup":
      return t("common.diag_title_db_restored_from_backup");
    case "worker_stopped":
      return t("common.diag_title_worker_stopped", {
        worker: diagWorkerDisplayName(notice.params.worker ?? ""),
      });
    case "db_connection_lost":
      return t("common.diag_title_db_connection_lost");
    case "swap_recovery_failed":
      return t("common.diag_title_swap_recovery_failed");
    case "unsaved_edits_lost":
      return t("common.diag_title_unsaved_edits_lost");
    case "tray_create_failed":
      return t("common.diag_title_tray_create_failed");
    case "chat_plan_rollback_incomplete":
      return t("common.diag_title_chat_plan_rollback_incomplete");
    default:
      return t("common.diag_title_generic");
  }
}

export function publishDiagNotice(notice: DiagNotice): void {
  const text = diagNoticeMessage(notice);
  if (TOAST_ONLY.has(notice.code)) {
    emitNotice(text);
    return;
  }
  // 멈춘 작업자는 종류마다 한 행 — 같은 code 라도 서로 덮지 않는다. 같은 알림이 또 오면 토스트도 다시 뜬다(again).
  const worker = notice.params.worker;
  pushNotice(
    {
      key: `diag:${notice.code}${worker ? `:${worker}` : ""}`,
      kind: "diag",
      title: diagNoticeTitle(notice),
      text,
    },
    { again: true },
  );
}
