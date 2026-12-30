import { useState, type Dispatch, type SetStateAction } from "react";
import { DEFAULT_ICON, iconKind, isDday, type FormState } from "../components/settings/briefing/habitFormModel";
import { t } from "../i18n/t";
import { FOLDER_PRESET_HUES, folderColorCss, habitColorCss } from "../lib/ui";

const PRESET_EMOJIS = [
  "✅", "📚", "💧", "🏃", "💊", "🧘", "🛏️", "🥗",
  "✍️", "🎯", "📘", "💪", "🚶", "🧹", "🎸", "💰",
  "☕", "🌱", "🦷", "📵", "🙏", "🧠", "🎨", "📝",
] as const;

/**
 * 습관·목표 이름 + 아이콘·색 선택 필드(W9 3단계).
 */
export function HabitIdentityField({
  form,
  setForm,
  onClearError,
}: {
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  onClearError: () => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const dday = isDday(form);
  const defaultIcon = DEFAULT_ICON[iconKind(form)];
  const ringColor = form.id || form.hue != null ? habitColorCss({ id: form.id ?? "", hue: form.hue }) : "var(--accent)";

  return (
    <>
      <div className="mobile-hf-name">
        <button
          type="button"
          className="mobile-hf-icon"
          style={{ borderColor: ringColor }}
          aria-expanded={pickerOpen}
          aria-label={t("settings.briefing_habit_icon_label")}
          data-testid="mobile-habit-icon-btn"
          onClick={() => setPickerOpen((v) => !v)}
        >
          {(form.icon ?? "").trim() || defaultIcon}
        </button>
        <input
          type="text"
          className="mobile-modal-input"
          value={form.title}
          placeholder={dday ? t("mobile.habit_dday_placeholder") : t("mobile.habit_title_placeholder")}
          aria-label={t("settings.timeline_routine_title_label")}
          data-testid="mobile-habit-title"
          onChange={(e) => {
            setForm((f) => ({ ...f, title: e.target.value }));
            onClearError();
          }}
        />
      </div>

      {pickerOpen && (
        <div className="mobile-hf-picker" data-testid="mobile-habit-picker">
          <div className="mobile-hf-hues" role="group" aria-label={t("settings.briefing_habit_color_label")}>
            <button
              type="button"
              className="mobile-hf-hue is-auto"
              aria-pressed={form.hue === null}
              aria-label={t("settings.briefing_habit_color_auto")}
              onClick={() => setForm((f) => ({ ...f, hue: null }))}
            >
              {t("settings.briefing_habit_color_auto")}
            </button>
            {FOLDER_PRESET_HUES.map((h) => (
              <button
                key={h}
                type="button"
                className="mobile-hf-hue"
                style={{ background: folderColorCss(h) }}
                aria-pressed={form.hue === h}
                aria-label={`${t("settings.briefing_habit_color_label")} ${h}`}
                onClick={() => setForm((f) => ({ ...f, hue: h }))}
              />
            ))}
          </div>
          <div className="mobile-hf-emojis" role="group" aria-label={t("settings.briefing_habit_icon_label")}>
            {PRESET_EMOJIS.map((em) => (
              <button
                key={em}
                type="button"
                className="mobile-hf-emoji"
                aria-pressed={form.icon === em}
                onClick={() => setForm((f) => ({ ...f, icon: em }))}
              >
                {em}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="mobile-modal-input"
            maxLength={8}
            value={form.icon ?? ""}
            placeholder={t("settings.briefing_habit_icon_placeholder")}
            aria-label={t("settings.briefing_habit_icon_placeholder")}
            onChange={(e) => setForm((f) => ({ ...f, icon: e.target.value }))}
          />
        </div>
      )}
    </>
  );
}
