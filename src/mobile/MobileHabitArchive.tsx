import { useCallback, useEffect, useState } from "react";
import { setHabitArchived } from "../briefing/habitActions";
import { notifyHabitsChanged } from "../briefing/hooks/useBriefingData";
import { t } from "../i18n/t";
import type { Habit, HabitListArchivedOutput } from "../lib/commands.gen";
import { callSilent } from "../lib/invoke";
import { showUndoToast } from "../lib/undo";
import { useSettingsStore } from "../stores/settings";
import { useBackClosable } from "./useBackClosable";

/**
 * 습관 보관함 하위 화면(W6, 목업 §43) — `habit_list_archived` + [되살리기](`habit_set_archived`).
 */
export function MobileHabitArchive({
  offline,
  onBack,
}: {
  offline: boolean;
  onBack: () => void;
}) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [busyId, setBusyId] = useState<string | null>(null);

  useBackClosable(true, onBack);

  const load = useCallback(() => {
    if (!workspaceId || offline) {
      setStatus("ready");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    callSilent<HabitListArchivedOutput>("habit_list_archived", { workspace_id: workspaceId })
      .then((res) => {
        if (cancelled) return;
        setHabits(res.habits ?? []);
        setStatus("ready");
      })
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 오류 문구로 대체
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, offline]);

  useEffect(() => load(), [load]);

  const restore = async (h: Habit) => {
    if (busyId || offline) return;
    setBusyId(h.id);
    try {
      await setHabitArchived(h.id, false);
      setHabits((prev) => prev.filter((item) => item.id !== h.id));
      notifyHabitsChanged();
      showUndoToast(t("mobile.habit_restored_toast", { name: h.title }), async () => {
        try {
          await setHabitArchived(h.id, true);
          notifyHabitsChanged();
        } catch {
          // silent-ok: call() 이 토스트를 띄웠다
        }
      });
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다
    } finally {
      setBusyId(null);
    }
  };

  const goals = habits.filter((h) => h.kind === "dday");
  const regular = habits.filter((h) => h.kind !== "dday");

  const renderRow = (h: Habit) => (
    <div key={h.id} className="mobile-line" data-testid={`habit-archived-${h.id}`}>
      <div className="mobile-row mobile-row--static">
        <span className="mobile-habit-glyph" aria-hidden="true">
          {h.icon || (h.kind === "dday" ? "📅" : "✅")}
        </span>
        <span className="mobile-row-title">
          <span>{h.title}</span>
          {h.ends_on && <small>{t("settings.briefing_habit_period_end", { date: h.ends_on })}</small>}
        </span>
      </div>
      <button
        type="button"
        className="mobile-btn mobile-btn--compact"
        data-testid={`habit-restore-${h.id}`}
        disabled={busyId === h.id || offline}
        onClick={() => void restore(h)}
      >
        {t("settings.briefing_habit_restore")}
      </button>
    </div>
  );

  return (
    <div className="mobile-habits-tab" data-testid="mobile-habit-archive">
      <header className="mobile-head mobile-head--sub">
        <button type="button" className="mobile-iconbtn" aria-label={t("mobile.back")} onClick={onBack}>
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </button>
        <h1>{t("mobile.habit_archive_title")}</h1>
      </header>

      <div className="mobile-scroll">
        {offline ? (
          <p className="mobile-hint" role="status">
            {t("mobile.offline_habits_hint")}
          </p>
        ) : status === "loading" ? (
          <p className="mobile-hint">{t("briefing.loading")}</p>
        ) : status === "error" ? (
          <div className="mobile-void">
            <p>{t("briefing.load_failed")}</p>
          </div>
        ) : habits.length === 0 ? (
          <p className="mobile-hint" data-testid="habit-archive-empty">
            {t("mobile.habit_archive_empty")}
          </p>
        ) : (
          <>
            {goals.length > 0 && (
              <>
                <h2 className="mobile-box-title">{t("briefing.goals_section")}</h2>
                <div className="mobile-box">{goals.map(renderRow)}</div>
              </>
            )}
            {regular.length > 0 && (
              <>
                <h2 className="mobile-box-title">{t("briefing.habits_section")}</h2>
                <div className="mobile-box">{regular.map(renderRow)}</div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
