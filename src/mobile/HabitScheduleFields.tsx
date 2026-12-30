import type { Dispatch, SetStateAction } from "react";
import {
  TIMES_OF_DAY,
  TOD_LABEL,
  clampN,
  isCounted,
  maxN,
  type Cycle,
  type FormState,
} from "../components/settings/briefing/habitFormModel";
import { t } from "../i18n/t";

/**
 * 습관의 주기·요일·방향·횟수·시간대 설정 필드(W9 3단계).
 */
export function HabitScheduleFields({
  form,
  setForm,
  weekdayLabels,
}: {
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  weekdayLabels: string[];
}) {
  const counted = isCounted(form);

  const toggleWeekday = (bit: number) => {
    setForm((prev) => {
      const nextMask = prev.weekdayMask ^ (1 << bit);
      if (nextMask === 0) return prev;
      const next = { ...prev, weekdayMask: nextMask };
      return { ...next, n: clampN(next) };
    });
  };

  const setDailyMode = (mode: "check" | "min" | "max") => {
    setForm((prev) => {
      if (mode === "check") return { ...prev, dir: "min", n: 1, wasCount: false };
      return { ...prev, dir: mode, n: Math.max(1, prev.n), wasCount: true };
    });
  };

  const setCycle = (cycle: Cycle) => {
    setForm((prev) => {
      const next: FormState = {
        ...prev,
        cycle,
        wasCount: cycle === "daily" ? prev.wasCount : false,
      };
      return { ...next, n: clampN(next) };
    });
  };

  return (
    <>
      <div className="mobile-hf-line">
        <span className="mobile-hf-k">{t("settings.briefing_habit_cycle_label")}</span>
        <div className="mobile-hf-seg" role="group" aria-label={t("settings.briefing_habit_cycle_label")}>
          {(
            [
              ["daily", "settings.briefing_habit_cycle_daily"],
              ["week", "settings.briefing_habit_cycle_week"],
              ["month", "settings.briefing_habit_cycle_month"],
            ] as const
          ).map(([v, k]) => (
            <button
              key={v}
              type="button"
              aria-pressed={form.cycle === v}
              onClick={() => setCycle(v)}
            >
              {t(k)}
            </button>
          ))}
        </div>
      </div>

      {!counted && (
        <div className="mobile-hf-line">
          <span className="mobile-hf-k">{t("settings.timeline_routine_weekday_label")}</span>
          <div className="mobile-hf-days" role="group" aria-label={t("settings.timeline_routine_weekday_label")}>
            {weekdayLabels.map((lbl, i) => (
              <button
                key={`${lbl}-${i}`}
                type="button"
                aria-pressed={(form.weekdayMask & (1 << i)) !== 0}
                onClick={() => toggleWeekday(i)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mobile-hf-line">
        <span className="mobile-hf-k">{t("settings.briefing_habit_dir_label")}</span>
        {form.cycle === "daily" ? (
          <div className="mobile-hf-seg" role="group" aria-label={t("settings.briefing_habit_dir_label")}>
            <button type="button" aria-pressed={!counted} onClick={() => setDailyMode("check")}>
              {t("settings.briefing_habit_kind_check")}
            </button>
            <button type="button" aria-pressed={counted && form.dir === "min"} onClick={() => setDailyMode("min")}>
              {t("settings.briefing_habit_count_dir_min")}
            </button>
            <button type="button" aria-pressed={counted && form.dir === "max"} onClick={() => setDailyMode("max")}>
              {t("settings.briefing_habit_count_dir_max")}
            </button>
          </div>
        ) : (
          <div className="mobile-hf-seg" role="group" aria-label={t("settings.briefing_habit_dir_label")}>
            <button
              type="button"
              aria-pressed={form.dir === "min"}
              onClick={() => setForm((f) => ({ ...f, dir: "min", n: Math.min(f.n, maxN({ ...f, dir: "min" })) }))}
            >
              {t("settings.briefing_habit_count_dir_min")}
            </button>
            <button type="button" aria-pressed={form.dir === "max"} onClick={() => setForm((f) => ({ ...f, dir: "max" }))}>
              {t("settings.briefing_habit_count_dir_max")}
            </button>
          </div>
        )}
      </div>

      {(counted || form.cycle !== "daily") && (
        <div className="mobile-hf-line">
          <span className="mobile-hf-k">{t("settings.briefing_habit_count_n")}</span>
          <div className="mobile-hf-target">
            <div className="mobile-hf-step">
              <button
                type="button"
                aria-label={t("settings.briefing_habit_n_dec")}
                disabled={form.n <= 1}
                onClick={() => setForm((f) => ({ ...f, n: Math.max(1, f.n - 1) }))}
              >
                −
              </button>
              <b>{form.n}</b>
              <button
                type="button"
                aria-label={t("settings.briefing_habit_n_inc")}
                disabled={form.n >= maxN(form)}
                onClick={() => setForm((f) => ({ ...f, n: Math.min(maxN(f), f.n + 1) }))}
              >
                +
              </button>
            </div>
            {counted && (
              <input
                type="text"
                className="mobile-modal-input mobile-hf-unit"
                maxLength={8}
                value={form.unit}
                placeholder={t("settings.briefing_habit_count_unit")}
                aria-label={t("settings.briefing_habit_count_unit")}
                onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
              />
            )}
          </div>
        </div>
      )}

      <div className="mobile-hf-line">
        <span className="mobile-hf-k">{t("settings.briefing_habit_time_label")}</span>
        <div className="mobile-hf-seg" role="group" aria-label={t("settings.briefing_habit_time_label")}>
          {TIMES_OF_DAY.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={form.timeOfDay === v}
              onClick={() => setForm((f) => ({ ...f, timeOfDay: v }))}
            >
              {t(TOD_LABEL[v])}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
