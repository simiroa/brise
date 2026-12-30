import { useEffect, useMemo, useState } from "react";
import { habitStartDay } from "../briefing/cards/habitCells";
import { isCountHabit } from "../briefing/cards/habitCount";
import { dayAfter, notifyHabitsChanged, useHabitRange } from "../briefing/hooks/useBriefingData";
import { dayLabel } from "../components/home/dateFmt";
import { t } from "../i18n/t";
import type { HabitWeekRow } from "../lib/commands.gen";
import { call } from "../lib/invoke";
import { habitColorCss } from "../lib/ui";
import { useSettingsStore } from "../stores/settings";
import { MobileModal } from "./MobileModal";

const MAX_COUNT = 99; // 스테퍼(MobileHabitsTab)와 같은 상한

/**
 * 값 고치기 모달(롱프레스) — 최근 7일 중 하루를 골라 횟수(수치형: − n + 또는 직접 입력)나 완료 여부를 고친다.
 * 저장은 기존 `habit_check`(call) 한 번 — 스테퍼·12주 달력과 같은 길이라 동기화·되돌림 규칙이 그대로다.
 */
export function MobileHabitValueModal({ row, today, onClose }: { row: HabitWeekRow; today: string; onClose: () => void }) {
  const h = row.habit;
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const counted = isCountHabit(h);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => dayAfter(today, -i)), [today]);
  const { history } = useHabitRange(h.id, days[6], today, today, true);
  const startDay = habitStartDay(h);
  const blocked = (d: string) => Boolean((startDay && d < startDay) || (h.ends_on && d > h.ends_on));
  const [day, setDay] = useState(today);
  const stored = useMemo(() => {
    const rec = history?.days.find((d) => d.day === day) ?? (day === today ? row.days.find((d) => d.day === day) : undefined);
    return { count: Number(rec?.count ?? 0), done: Number(rec?.done ?? 0) > 0 };
  }, [history, day, today, row.days]);
  // 저장된 값이 바뀌면(날짜 변경·이력 도착) 편집 값을 그 값으로 맞춘다 — 사용자가 만지기 전까지만 의미 있는 초기화.
  const [count, setCount] = useState(stored.count);
  const [done, setDone] = useState(stored.done);
  useEffect(() => { setCount(stored.count); setDone(stored.done); }, [stored.count, stored.done, day]);
  const [saving, setSaving] = useState(false);

  const clamp = (n: number) => Math.max(0, Math.min(MAX_COUNT, Math.round(n) || 0));
  const dirty = counted ? count !== stored.count : done !== stored.done;
  const save = async () => {
    if (!dirty) { onClose(); return; }
    setSaving(true);
    try {
      if (counted) await call("habit_check", { habit_id: h.id, day, done: count > 0, count });
      else await call("habit_check", { habit_id: h.id, day, done });
      notifyHabitsChanged();
      onClose();
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다 — 모달은 열어 둬 다시 시도하게 한다
    } finally {
      setSaving(false);
    }
  };

  return (
    <MobileModal
      title={t("mobileHabit.value_title", { title: h.title })}
      placement="bottom"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="mobile-text-btn" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className="mobile-btn" data-primary="" data-testid="habit-value-save" disabled={saving} onClick={() => void save()}>
            {t("common.save")}
          </button>
        </>
      }
    >
      <div className="mobile-habit-value" style={{ "--habit-color": habitColorCss(h) } as React.CSSProperties} data-testid="habit-value-modal">
        <div className="mobile-habit-value-days" role="group" aria-label={t("mobileHabit.value_days")}>
          {days.map((d) => (
            <button key={d} type="button" data-testid={`habit-value-day-${d}`} aria-pressed={d === day} disabled={blocked(d)} onClick={() => setDay(d)}>
              {d === today ? t("briefing.day_today") : dayLabel(d, uiLang, { month: "numeric", day: "numeric" })}
            </button>
          ))}
        </div>
        {counted ? (
          <div className="mobile-habit-value-big">
            <button type="button" aria-label={t("briefing.habit_count_dec_aria", { title: h.title })} disabled={count <= 0} onClick={() => setCount((c) => clamp(c - 1))}>−</button>
            <label>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_COUNT}
                data-testid="habit-value-input"
                aria-label={t("mobileHabit.value_input", { title: h.title })}
                value={count}
                onChange={(e) => setCount(clamp(Number(e.target.value)))}
              />
              <small>{t("mobileHabit.value_target", { n: h.count_target ?? 1 })}</small>
            </label>
            <button type="button" aria-label={t("briefing.habit_count_inc_aria", { title: h.title })} disabled={count >= MAX_COUNT} onClick={() => setCount((c) => clamp(c + 1))}>+</button>
          </div>
        ) : (
          <div className="mobile-habit-value-big">
            <output data-testid="habit-value-state">{t(done ? "mobileHabit.value_done" : "mobileHabit.value_undone")}</output>
          </div>
        )}
        <div className="mobile-habit-value-row">
          {counted ? (
            <button type="button" data-testid="habit-value-zero" onClick={() => setCount(0)}>{t("mobileHabit.value_zero")}</button>
          ) : (
            <button type="button" data-testid="habit-value-toggle" aria-pressed={done} onClick={() => setDone((v) => !v)}>
              {t(done ? "mobileHabit.value_clear" : "briefing.habit_btn_check")}
            </button>
          )}
        </div>
      </div>
    </MobileModal>
  );
}
