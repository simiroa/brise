import { useEffect, useRef, useState } from "react";
import { setHabitArchived, setHabitSkip } from "../briefing/habitActions";
import { notifyHabitsChanged } from "../briefing/hooks/useBriefingData";
import {
  buildHabitSaveFields,
  isDday,
  parseDeadline,
  parseStartDay,
  type FormState,
} from "../components/settings/briefing/habitFormModel";
import { t } from "../i18n/t";
import type { Habit } from "../lib/commands.gen";
import { call } from "../lib/invoke";
import { showUndoToast } from "../lib/undo";
import { useSettingsStore } from "../stores/settings";

/**
 * 모바일 습관 시트의 저장·오늘 건너뛰기·보관 액션 훅(W9 3단계).
 * 폼 검증과 IPC 호출·되돌리기 토스트·`notifyHabitsChanged` 갱신 책임을 시트 JSX 에서 분리한다.
 */
export function useHabitSheetActions({
  habit,
  form,
  initial,
  today,
  defaultStart,
  skippedToday,
  onClose,
}: {
  habit: Habit | null;
  form: FormState;
  initial: FormState;
  today: string;
  defaultStart: string;
  skippedToday: boolean;
  onClose: () => void;
}) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const dday = isDday(form);

  const save = async () => {
    const title = form.title.trim();
    if (!title) return setError(t("settings.timeline_routine_title_required"));
    if (!Number.isInteger(form.n) || form.n < 1 || form.n > 99) return setError(t("settings.briefing_habit_count_invalid"));

    let endsOn: string | undefined;
    let startsOn: string | undefined;

    if (dday) {
      const parsedEnd = parseDeadline(form.endsOn, today, initial.endsOn);
      if ("error" in parsedEnd) {
        return setError(t(parsedEnd.error === "past" ? "settings.briefing_habit_ends_past" : "settings.briefing_habit_ends_invalid"));
      }
      endsOn = parsedEnd.iso;
      if (form.startsOn.trim()) {
        const parsedStart = parseStartDay(form.startsOn);
        if ("error" in parsedStart) return setError(t("settings.briefing_habit_ends_invalid"));
        if (parsedStart.iso > parsedEnd.iso) return setError(t("settings.briefing_habit_range_invalid"));
        startsOn = parsedStart.iso;
      }
    } else if (form.endsOpen) {
      if (form.endsOn.trim()) {
        const parsedEnd = parseDeadline(form.endsOn, today, initial.endsOn);
        if ("error" in parsedEnd) {
          return setError(t(parsedEnd.error === "past" ? "settings.briefing_habit_ends_past" : "settings.briefing_habit_ends_invalid"));
        }
        endsOn = parsedEnd.iso;
      }
      if (form.startsOn.trim()) {
        const parsedStart = parseStartDay(form.startsOn);
        if ("error" in parsedStart) return setError(t("settings.briefing_habit_ends_invalid"));
        if (endsOn && parsedStart.iso > endsOn) return setError(t("settings.briefing_habit_range_invalid"));
        if (parsedStart.iso !== defaultStart) startsOn = parsedStart.iso;
      }
    }

    const fields = buildHabitSaveFields(form, initial, { title, endsOn, startsOn });
    if (fields.weekday_mask === 0) return setError(t("settings.timeline_routine_weekday_required"));

    setSaving(true);
    setError(null);
    try {
      if (form.id) {
        await call("habit_update", { id: form.id, ...fields });
      } else {
        // PC(HabitForm)는 데스크톱 활성 노트북에서 동작해 workspace_id 를 생략(Rust ws_or_active 가 서버 활성 노트북 사용)하지만,
        // 모바일은 폰에서 노트북을 따로 전환할 수 있으므로 habit_create 시 선택된 workspace_id 를 명시적으로 넘긴다(commands/habits.rs:68).
        await call("habit_create", {
          workspace_id: workspaceId ?? undefined,
          ...fields,
        });
      }
      if (!alive.current) return;
      notifyHabitsChanged();
      onClose();
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다 — 입력을 지킨다
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const toggleSkipToday = async () => {
    if (!habit || saving) return;
    const nextSkipped = !skippedToday;
    setSaving(true);
    try {
      await setHabitSkip(habit.id, today, nextSkipped);
      if (!alive.current) return;
      notifyHabitsChanged();
      onClose();
      if (nextSkipped) {
        showUndoToast(t("settings.briefing_habit_skipped_toast", { name: habit.title }), async () => {
          try {
            await setHabitSkip(habit.id, today, false);
            notifyHabitsChanged();
          } catch {
            // silent-ok: call() 이 토스트를 띄웠다
          }
        });
      }
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const archiveHabit = async () => {
    if (!habit || saving) return;
    const id = habit.id;
    const name = habit.title;
    setSaving(true);
    try {
      await setHabitArchived(id, true);
      if (!alive.current) return;
      notifyHabitsChanged();
      onClose();
      showUndoToast(t("settings.briefing_habit_archived_toast", { name }), async () => {
        try {
          await setHabitArchived(id, false);
          notifyHabitsChanged();
        } catch {
          // silent-ok: call() 이 토스트를 띄웠다
        }
      });
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  return { saving, error, setError, save, toggleSkipToday, archiveHabit };
}
