import { anchorId, useSettingsAnchorOnce } from "../settingsAnchor";
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../../../lib/invoke";
import { t } from "../../../i18n/t";
import { TableSection } from "../TableSection";
import { SettingsTable, SettingsTableRow } from "../SettingsTable";
import { IconAction } from "../IconAction";
import { IconArrowDown, IconArrowUp, IconEdit, IconPlus, IconSmile, IconTrash, IconUndo } from "../../icons";
import { Badge } from "../Badge";
import { PromptDialog } from "../../PromptDialog";
import { weekdayShortLabels } from "../../home/dateFmt";
import { useSettingsStore } from "../../../stores/settings";
import { reportFallback } from "../../../lib/diag";
import { habitColorCss } from "../../../lib/ui";
import type { Habit, HabitListOutput } from "../../../lib/commands.gen";
import { ALL_DAYS, asTimeOfDay, HabitForm, TOD_LABEL } from "./HabitForm";
import { setHabitArchived } from "../../../briefing/habitActions";
import { isoLocal } from "../../../lib/dateUtils";

/**
 * 습관 표(PLAN-2026-09-30-briefing D1·D2) — `habits` 테이블 CRUD. 시간 없는 "매일 체크" 항목이라
 * 시간대 반복 일정(TimelineRoutineSection)과는 별개다. 표 블록(TableSection)·모달 폼(FormField)·삭제 확인
 * 문법은 그 섹션과 같다. 삭제를 묻는 이유: 되돌리기로 다시 만들면 체크 기록이 따라오지 않는다.
 *
 * 추가·수정 폼은 HabitForm.tsx(3줄 폼 — 아이콘·색·목표·알림·기한 규칙은 거기 주석). 여기는 목록·순서·삭제만 갖는다.
 * 삭제·순서 변경은 낙관적 갱신 + 실패 시 롤백(CLAUDE.md 함정 #9). 아이콘(이모지 한 글자)·색(견본 8개 + 자동)은 이 폼이 정한다
 * (GRILL-2026-11-03 H5) — `habit_update` 는 icon/hue 를 통째 교체하므로 만들 때도 고칠 때도 폼 값을 그대로 보내고, 비우면(null) 지워진다.
 * 색을 안 고르면(자동) 카드와 같은 함수(habitHue)가 id 해시로 견본색을 고른다.
 * 주 N회 목표(target_per_week)와 기한(ends_on, 그날 포함)도 같은 규칙(H4) — 통째 교체라 비우면 지워진다. N 은 고른 요일 수를 못 넘는다(서버도 검증).
 * 저장 실패는 call() 토스트 하나로 알리고, 폼 아래 오류 줄은 클라이언트 검증 문구만 보여준다.
 */

/** 목록의 기한 글자 — "~11.30", 올해가 아니면 연도까지. */
const shortDeadline = (iso: string, nowIso: string) => `~${iso.slice(0, 4) === nowIso.slice(0, 4) ? iso.slice(5) : iso}`.replace(/-/g, ".");

export function HabitsEditor() {
  const uiLang = useSettingsStore((s) => s.uiLang) || "en";
  const weekdayLabels = weekdayShortLabels(uiLang, "monday");
  const nowIso = isoLocal(new Date());

  const [habits, setHabits] = useState<Habit[]>([]);
  const [archived, setArchived] = useState<Habit[]>([]); // 보관함(B2) — 기록은 남아 있고 [되살리기]로 원래 자리에 돌아온다
  const [formFor, setFormFor] = useState<{ habit: Habit | null } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Habit | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const [r, a] = await Promise.all([call<HabitListOutput>("habit_list", {}), call<HabitListOutput>("habit_list_archived", {})]);
      if (!alive.current) return;
      setHabits(r.habits ?? []);
      setArchived(a.habits ?? []);
    } catch (e) {
      reportFallback("briefing", "habit_list_failed", String((e as Error)?.message ?? e).slice(0, 120));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (h: Habit) => {
    const prev = habits;
    setHabits(prev.filter((x) => x.id !== h.id));
    try {
      await call("habit_delete", { id: h.id });
    } catch {
      if (alive.current) setHabits(prev); // 롤백 — call() 이 이미 토스트를 띄웠다
    }
  };

  const restore = async (h: Habit) => {
    try {
      await setHabitArchived(h.id, false);
      await load();
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다 — 목록은 그대로
    }
  };

  const move = async (i: number, d: -1 | 1) => {
    const prev = habits;
    const next = [...prev];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setHabits(next);
    try {
      await call("habit_reorder", { ids: next.map((x) => x.id) });
    } catch {
      if (alive.current) setHabits(prev);
    }
  };

  const openNew = () => setFormFor({ habit: null });

  // 딥링크 habits_add — 추가 폼을 1회 연다(패널이 앵커를 지우므로 닫은 폼은 다시 안 열린다).
  useSettingsAnchorOnce("habits_add", openNew);

  return (
    <TableSection
      anchor="habits"
      data-testid="briefing-habits-section"
      title={t("settings.briefing_habits_section")}
      hint={t("settings.briefing_habits_hint")}
      icon={<IconSmile size={14} strokeWidth={2} />}
      actions={
        <IconAction
          icon={<IconPlus size={16} strokeWidth={1.8} />}
          label={t("settings.briefing_habit_add")}
          id={anchorId("habits_add")}
          data-testid="habit-add-btn"
          onClick={openNew}
        />
      }
    >
      <SettingsTable
        columns="minmax(140px, 1.4fr) minmax(120px, 1fr) 72px 112px"
        isEmpty={habits.length === 0}
        emptyText={t("settings.briefing_habits_empty")}
        bodyTestId="habit-list"
        header={
          <>
            <div>{t("settings.timeline_routine_title_label")}</div>
            <div>{t("settings.timeline_routine_weekday_label")}</div>
            <div>{t("settings.briefing_habit_time_label")}</div>
            <div style={{ textAlign: "right" }}>{t("settings.collect_table_actions")}</div>
          </>
        }
      >
        {habits.map((h, i) => (
          <SettingsTableRow key={h.id} isLast={i === habits.length - 1} data-testid={`habit-row-${h.id}`}>
            <span style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", minWidth: 0 }}>
              <span
                aria-hidden
                data-testid={`habit-color-dot-${h.id}`}
                style={{ flex: "none", width: 8, height: 8, borderRadius: "50%", background: habitColorCss(h) }}
              />
              {h.icon && <span aria-hidden>{h.icon}</span>}
              <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.title}</span>
              {h.ends_on && h.ends_on < nowIso && (
                <span style={{ flex: "none" }} data-testid={`habit-ended-${h.id}`}>
                  <Badge>{t("settings.briefing_habit_ended")}</Badge>
                </span>
              )}
            </span>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>
              <div>
                {h.weekday_mask === ALL_DAYS
                  ? t("settings.briefing_habit_every_day")
                  : weekdayLabels.filter((_, b) => (h.weekday_mask & (1 << b)) !== 0).join(" ")}
              </div>
              {(h.target_per_week != null || h.target_per_month != null || h.ends_on || h.remind_at) && (
                <div data-testid={`habit-goal-${h.id}`}>
                  {[
                    h.target_per_week != null ? t("settings.briefing_habit_goal_n", { n: h.target_per_week }) : null,
                    h.target_per_month != null ? t("settings.briefing_habit_goal_month_n", { n: h.target_per_month }) : null,
                    h.ends_on ? shortDeadline(h.ends_on, nowIso) : null,
                    h.remind_at ? `🔔 ${h.remind_at}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              )}
            </div>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>
              {t(TOD_LABEL[asTimeOfDay(h.time_of_day)])}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-1)" }}>
              <IconAction
                icon={<IconArrowUp size={14} />}
                label={t("settings.briefing_move_up")}
                size="sm"
                disabled={i === 0}
                data-testid={`habit-up-${h.id}`}
                onClick={() => void move(i, -1)}
              />
              <IconAction
                icon={<IconArrowDown size={14} />}
                label={t("settings.briefing_move_down")}
                size="sm"
                disabled={i === habits.length - 1}
                data-testid={`habit-down-${h.id}`}
                onClick={() => void move(i, 1)}
              />
              <IconAction
                icon={<IconEdit size={14} strokeWidth={1.8} />}
                label={t("settings.timeline_routine_edit")}
                size="sm"
                data-testid={`habit-edit-${h.id}`}
                onClick={() => setFormFor({ habit: h })}
              />
              <IconAction
                icon={<IconTrash size={14} strokeWidth={1.8} />}
                label={t("common.delete")}
                size="sm"
                danger
                data-testid={`habit-delete-${h.id}`}
                onClick={() => setPendingDelete(h)}
              />
            </div>
          </SettingsTableRow>
        ))}
      </SettingsTable>

      {archived.length > 0 && (
        <SettingsTable columns="minmax(140px, 1fr) 112px" bodyTestId="habit-archived-list" header={<div>{t("settings.briefing_habit_archived_section", { n: archived.length })}</div>}>
          {archived.map((h, i) => (
            <SettingsTableRow key={h.id} isLast={i === archived.length - 1} data-testid={`habit-archived-row-${h.id}`}>
              <span style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", minWidth: 0, color: "var(--muted)" }}>
                {h.icon && <span aria-hidden>{h.icon}</span>}
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.title}</span>
              </span>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <IconAction
                  icon={<IconUndo size={14} />}
                  label={t("settings.briefing_habit_restore")}
                  size="sm"
                  data-testid={`habit-restore-${h.id}`}
                  onClick={() => void restore(h)}
                />
              </div>
            </SettingsTableRow>
          ))}
        </SettingsTable>
      )}

      {formFor && (
        <HabitForm key={formFor.habit?.id ?? "new"} habit={formFor.habit} onClose={() => setFormFor(null)} onSaved={load} />
      )}

      {pendingDelete && (
        <PromptDialog
          title={t("settings.briefing_habit_delete_title", { name: pendingDelete.title })}
          description={t("settings.briefing_habit_delete_confirm")}
          mode="confirm"
          danger
          confirmLabel={t("common.delete")}
          onCancel={() => setPendingDelete(null)}
          onSubmit={() => {
            const target = pendingDelete;
            setPendingDelete(null);
            void remove(target);
          }}
        />
      )}
    </TableSection>
  );
}
