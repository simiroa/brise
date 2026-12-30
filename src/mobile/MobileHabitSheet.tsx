import { useState } from "react";
import { habitStartDay } from "../briefing/cards/habitCells";
import { weekdayShortLabels } from "../components/home/dateFmt";
import { NEW_FORM, formFromHabit, isDday, type FormState } from "../components/settings/briefing/habitFormModel";
import { HabitStatsLine } from "../components/settings/briefing/HabitStatsLine";
import { t } from "../i18n/t";
import type { Habit } from "../lib/commands.gen";
import { useSettingsStore } from "../stores/settings";
import { HabitIdentityField } from "./HabitIdentityField";
import { HabitPeriodFields } from "./HabitPeriodFields";
import { HabitScheduleFields } from "./HabitScheduleFields";
import { MobileModal } from "./MobileModal";
import { useHabitSheetActions } from "./useHabitSheetActions";

/**
 * 습관·목표 추가/편집 바텀 시트(W6, 목업 §32·§41 / W9 책임 분리).
 * - 순수 모델: `components/settings/briefing/habitFormModel.ts` (PC `HabitForm` 과 공유)
 * - 저장·건너뛰기·보관 액션: `useHabitSheetActions.ts`
 * - 입력 필드: `HabitIdentityField` · `HabitScheduleFields` · `HabitPeriodFields`
 * 원격 `http:false` 인 삭제·순서·기록 초기화는 노출하지 않고 PC 안내 한 줄만 둔다.
 */
export function MobileHabitSheet({
  habit,
  skippedToday = false,
  isRestToday = false,
  today,
  onClose,
}: {
  habit: Habit | null;
  skippedToday?: boolean;
  isRestToday?: boolean;
  today: string;
  onClose: () => void;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const weekdayLabels = weekdayShortLabels(uiLang, "monday");
  const [initial] = useState<FormState>(() => (habit ? formFromHabit(habit) : NEW_FORM));
  const [form, setForm] = useState<FormState>(initial);

  const dday = isDday(form);
  const defaultStart = habit ? habitStartDay(habit) || today : today;
  const isDailyHabit = Boolean(
    habit && habit.kind !== "dday" && habit.target_per_week == null && habit.target_per_month == null && habit.count_period == null,
  );

  const { saving, error, setError, save, toggleSkipToday, archiveHabit } = useHabitSheetActions({
    habit,
    form,
    initial,
    today,
    defaultStart,
    skippedToday,
    onClose,
  });

  return (
    <MobileModal
      title={habit ? t("settings.briefing_habit_edit_title") : t("settings.briefing_habit_add_title")}
      placement="bottom"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="mobile-text-btn" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="mobile-btn"
            data-primary=""
            data-testid="mobile-habit-save"
            disabled={saving || !form.title.trim()}
            onClick={() => void save()}
          >
            {t("mobile.save_button")}
          </button>
        </>
      }
    >
      <div className="mobile-hf" data-testid="mobile-habit-sheet">
        {!habit && (
          <div className="mobile-seg2 mobile-seg2--inline" role="group" aria-label={t("settings.briefing_habit_type_label")}>
            <button
              type="button"
              aria-selected={form.kind === "check"}
              data-testid="habit-kind-check"
              onClick={() => setForm((f) => ({ ...f, kind: "check", endsOpen: false }))}
            >
              {t("briefing.habits_section")}
            </button>
            <button
              type="button"
              aria-selected={form.kind === "dday"}
              data-testid="habit-kind-dday"
              onClick={() => setForm((f) => ({ ...f, kind: "dday", endsOpen: true }))}
            >
              {t("settings.briefing_habit_type_dday")}
            </button>
          </div>
        )}

        <HabitIdentityField form={form} setForm={setForm} onClearError={() => { if (error) setError(null); }} />

        {!dday && <HabitScheduleFields form={form} setForm={setForm} weekdayLabels={weekdayLabels} />}

        <HabitPeriodFields form={form} setForm={setForm} defaultStart={defaultStart} />

        {error && (
          <p className="mobile-write-error" role="alert" data-testid="mobile-habit-error">
            {error}
          </p>
        )}

        {habit && (
          <div className="mobile-hf-edit-extra">
            <HabitStatsLine habit={habit} today={today} />
            <div className="mobile-hf-actions">
              {isDailyHabit && (!isRestToday || skippedToday) && (
                <button
                  type="button"
                  className="mobile-btn"
                  data-testid="mobile-habit-skip"
                  disabled={saving}
                  onClick={() => void toggleSkipToday()}
                >
                  {skippedToday ? t("briefing.habit_btn_skipped") : t("settings.briefing_habit_skip_today")}
                </button>
              )}
              <button
                type="button"
                className="mobile-btn"
                data-testid="mobile-habit-archive"
                disabled={saving}
                onClick={() => void archiveHabit()}
              >
                {t("settings.briefing_habit_archive")}
              </button>
            </div>
            <p className="mobile-hint" data-testid="mobile-habit-pc-hint">
              {t("mobile.habit_pc_only_hint")}
            </p>
          </div>
        )}
      </div>
    </MobileModal>
  );
}
