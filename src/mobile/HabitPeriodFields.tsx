import type { Dispatch, SetStateAction } from "react";
import { DEFAULT_REMIND, isDday, type FormState } from "../components/settings/briefing/habitFormModel";
import { t } from "../i18n/t";

/**
 * 습관·D-day 의 알림 시각 및 기간(시작일·종료일/목표일·알림일) 설정 필드(W9 3단계).
 */
export function HabitPeriodFields({
  form,
  setForm,
  defaultStart,
}: {
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  defaultStart: string;
}) {
  const dday = isDday(form);

  const toggleRemindDay = (dayOffset: number) => {
    setForm((prev) => {
      const exists = prev.remindDays.includes(dayOffset);
      const next = exists ? prev.remindDays.filter((d) => d !== dayOffset) : [...prev.remindDays, dayOffset];
      return { ...prev, remindDays: next.length > 0 ? next : [0] };
    });
  };

  const remindRow = (
    <div className="mobile-hf-line">
      <span className="mobile-hf-k">{t("settings.briefing_habit_remind_time")}</span>
      <div className="mobile-hf-remind">
        {form.remindAt ? (
          <>
            <input
              type="time"
              className="mobile-modal-input mobile-hf-time"
              value={form.remindAt}
              aria-label={t("settings.briefing_habit_remind_time")}
              onChange={(e) => setForm((f) => ({ ...f, remindAt: e.target.value }))}
            />
            <button
              type="button"
              className="mobile-text-btn"
              onClick={() => setForm((f) => ({ ...f, remindAt: "" }))}
            >
              {t("settings.briefing_habit_remind_remove")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="mobile-chip"
            onClick={() => setForm((f) => ({ ...f, remindAt: DEFAULT_REMIND }))}
          >
            {t("settings.briefing_habit_remind_add")}
          </button>
        )}
      </div>
    </div>
  );

  if (!dday) {
    return (
      <>
        {remindRow}

        <div className="mobile-hf-line">
          <span className="mobile-hf-k">{t("settings.briefing_habit_period_label")}</span>
          <div className="mobile-hf-seg" role="group" aria-label={t("settings.briefing_habit_period_label")}>
            <button
              type="button"
              aria-pressed={!form.endsOpen}
              onClick={() => setForm((f) => ({ ...f, endsOpen: false, startsOn: "", endsOn: "" }))}
            >
              {t("settings.briefing_habit_period_unlimited")}
            </button>
            <button
              type="button"
              aria-pressed={form.endsOpen}
              onClick={() => setForm((f) => ({ ...f, endsOpen: true, startsOn: f.startsOn || defaultStart }))}
            >
              {t("settings.briefing_habit_period_set")}
            </button>
          </div>
        </div>

        {form.endsOpen && (
          <div className="mobile-hf-dates">
            <label className="mobile-hf-date-field">
              <span>{t("settings.briefing_habit_start_label")}</span>
              <input
                type="text"
                inputMode="numeric"
                className="mobile-modal-input"
                placeholder="YYYY-MM-DD"
                value={form.startsOn}
                onChange={(e) => setForm((f) => ({ ...f, startsOn: e.target.value }))}
              />
            </label>
            <label className="mobile-hf-date-field">
              <span>{t("settings.briefing_habit_period_label")}</span>
              <input
                type="text"
                inputMode="numeric"
                className="mobile-modal-input"
                placeholder="YYYY-MM-DD"
                value={form.endsOn}
                onChange={(e) => setForm((f) => ({ ...f, endsOn: e.target.value }))}
              />
            </label>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <div className="mobile-hf-dates">
        <label className="mobile-hf-date-field">
          <span>{t("settings.briefing_habit_type_dday")}</span>
          <input
            type="text"
            inputMode="numeric"
            className="mobile-modal-input"
            placeholder="YYYY-MM-DD"
            value={form.endsOn}
            data-testid="mobile-habit-dday-end"
            onChange={(e) => setForm((f) => ({ ...f, endsOn: e.target.value }))}
          />
        </label>
        <label className="mobile-hf-date-field">
          <span>{t("settings.briefing_dday_start_label")}</span>
          <input
            type="text"
            inputMode="numeric"
            className="mobile-modal-input"
            placeholder="YYYY-MM-DD"
            value={form.startsOn}
            onChange={(e) => setForm((f) => ({ ...f, startsOn: e.target.value }))}
          />
        </label>
      </div>

      {remindRow}

      {form.remindAt && (
        <div className="mobile-hf-line">
          <span className="mobile-hf-k">{t("settings.briefing_habit_remind_days_label")}</span>
          <div className="mobile-hf-seg" role="group" aria-label={t("settings.briefing_habit_remind_days_label")}>
            {(
              [
                [0, "settings.briefing_habit_remind_before_0"],
                [1, "settings.briefing_habit_remind_before_1"],
                [2, "settings.briefing_habit_remind_before_2"],
              ] as const
            ).map(([d, k]) => (
              <button
                key={d}
                type="button"
                aria-pressed={form.remindDays.includes(d)}
                onClick={() => toggleRemindDay(d)}
              >
                {t(k)}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
