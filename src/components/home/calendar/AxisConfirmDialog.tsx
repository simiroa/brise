import { PromptDialog } from "../../PromptDialog";
import { t } from "../../../i18n/t";
import type { ConfirmState } from "./useAxisConfirmFlow";

export type AxisConfirmDialogProps = {
  confirm: ConfirmState | null;
  onResolveRepeatApply: (c: Extract<ConfirmState, { kind: "repeatApply" }>) => void | Promise<void>;
  onResolveDeleteRepeat: (c: Extract<ConfirmState, { kind: "deleteRepeat" }>) => void;
  onResolveDeleteEvent: (c: Extract<ConfirmState, { kind: "deleteEvent" }>) => void;
  onCancel: () => void;
};

export function AxisConfirmDialog({
  confirm,
  onResolveRepeatApply,
  onResolveDeleteRepeat,
  onResolveDeleteEvent,
  onCancel,
}: AxisConfirmDialogProps) {
  if (!confirm) return null;

  return (
    <>
      {/* D4 — 반복 편집의 "적용"은 초안일 뿐, 실제 저장 전에 한 번 더 확인한다. */}
      {confirm.kind === "repeatApply" && (
        <PromptDialog
          title={t("home.cal_repeat_apply_title")}
          description={t("home.cal_repeat_apply_confirm")}
          mode="confirm"
          confirmLabel={t("common.apply")}
          onSubmit={() => void onResolveRepeatApply(confirm)}
          onCancel={onCancel}
        />
      )}

      {/* D5 — 회차 칩의 Delete 는 반복이면 확인 뒤 removeDateRow(대표 행 삭제 → 반복 전체 제거). */}
      {confirm.kind === "deleteRepeat" && (
        <PromptDialog
          title={t("home.cal_repeat_delete_title")}
          description={t("home.cal_repeat_delete_confirm")}
          mode="confirm"
          danger
          confirmLabel={t("common.delete")}
          onSubmit={() => onResolveDeleteRepeat(confirm)}
          onCancel={onCancel}
        />
      )}

      {/* 오너 실기 2026-09-16 — 반복 없는 칩의 Delete/Backspace 도 이제 한 번 물어본다. */}
      {confirm.kind === "deleteEvent" && (
        <PromptDialog
          title={t("home.cal_delete_title")}
          description={t("home.cal_delete_confirm")}
          mode="confirm"
          danger
          confirmLabel={t("common.delete")}
          onSubmit={() => onResolveDeleteEvent(confirm)}
          onCancel={onCancel}
        />
      )}
    </>
  );
}
