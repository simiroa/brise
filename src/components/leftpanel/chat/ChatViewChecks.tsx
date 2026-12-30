import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { call, callSilent } from "../../../lib/invoke";
import { useSettingsStore } from "../../../stores/settings";
import { displayTitle } from "../../../stores/notes";
import { isoLocal } from "../../../lib/dateUtils";
import { toggleTodo } from "../../../lib/todoToggle";
import { useHabitWeek } from "../../../briefing/hooks/useBriefingData";
import { countAchieved, countProgressText, isCountHabit } from "../../../briefing/cards/habitCount";
import type { BoardNote, BoardResult, BoardTodoItem, HabitTodayItem, RoutineTodayItem, RoutineTodayResult } from "../../../lib/commands.gen";
import { chatNoteRow } from "./noteRow";
import { t } from "../../../i18n/t";

/**
 * 보기 카드에서 바로 체크(chat-answer-ui W7) — 습관·루틴·보드의 할 일. 카드의 값은 답할 때의 사본이라, 펼치면 **지금 값**을 읽어 그것으로
 * 그리고 체크한다(낡은 사본으로 체크하지 않는다). 읽는 중이거나 못 읽으면 `saved`(사본, 읽기 전용). 사용자가 직접 누르는 것이라 AI 쓰기 승인과 별개다.
 * "오늘" 보기(습관·루틴)는 그 답을 받은 날에만 체크할 수 있다 — 어제 카드로 오늘을 체크하지 않게(호출자 ChatViewPanel 이 가른다).
 */
function CheckRow({ checked, disabled, onToggle, title, meta }: { checked: boolean; disabled?: boolean; onToggle: () => void; title: ReactNode; meta?: string }) {
  return (
    <label className="chat-row chat-row--check" data-testid="chat-check-row">
      <span className="chat-row__title">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} /> {title}
      </span>
      {meta ? <span className="chat-row__meta">{meta}</span> : null}
    </label>
  );
}

export function HabitChecks({ items, saved }: { items: HabitTodayItem[]; saved: ReactNode }) {
  const weekStart = useSettingsStore((s) => s.weekStart);
  const today = isoLocal();
  const { week, toggle } = useHabitWeek(today, weekStart); // 브리프 카드와 같은 읽기·쓰기(낙관적 갱신 + 롤백)
  if (!week) return <>{saved}</>;
  const rows = items.flatMap((it) => {
    const row = week.rows.find((r) => r.habit.id === it.habit_id);
    return row ? [{ it, row, d: row.days.find((x) => x.day === week.today) }] : [];
  });
  return (
    <ul className="chat-rows">
      {rows.map(({ it, row, d }) => {
        const counting = isCountHabit(row.habit);
        const owed = !d?.done && row.due_today ? t("search.chat_view_habit_owed") : "";
        const progress = counting ? [countProgressText(row.habit, d?.count ?? 0), it.goal].filter(Boolean).join(" · ") : it.goal ? t("search.chat_view_habit_progress", { goal: it.goal, done: row.goal_done }) : "";
        const meta = [owed, progress].filter(Boolean).join(" · ");
        const title = [row.habit.icon, row.habit.title].filter(Boolean).join(" ");
        const off = !d || (!d.scheduled && !d.done);
        return (
          <li key={row.habit.id}>
            {counting ? (
              // 횟수형은 체크가 아니라 한 번 더하기 — 브리프 저녁 정리의 칸과 같은 규칙.
              <div className="chat-row chat-row--static" data-testid="chat-check-row">
                <span className="chat-row__title">
                  <button type="button" className="chip-btn" data-testid="chat-check-count" disabled={off} aria-label={t("briefing.habit_check_today_aria", { title: row.habit.title })} onClick={() => d && void toggle(row.habit.id, d.day, countAchieved(row.habit, d.count + 1), d.count + 1)}>
                    +1
                  </button>{" "}
                  {title}
                </span>
                {meta ? <span className="chat-row__meta">{meta}</span> : null}
              </div>
            ) : (
              <CheckRow checked={!!d?.done} disabled={off} onToggle={() => d && void toggle(row.habit.id, d.day, !d.done)} title={title} meta={meta} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function RoutineChecks({ ids, saved }: { ids: string[]; saved: ReactNode }) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [live, setLive] = useState<{ day: string; items: RoutineTodayItem[] } | null>(null);
  const busy = useRef(new Set<string>());
  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    const day = isoLocal();
    void callSilent<RoutineTodayResult>("routine_today", { workspace_id: workspaceId })
      .then((r) => alive && setLive({ day, items: r.items ?? [] }))
      .catch(() => {
        // silent-ok: callSilent 이 진단에 남겼다 — 저장된 사본이 읽기 전용으로 남는다.
      });
    return () => {
      alive = false;
    };
  }, [workspaceId]);
  if (!live) return <>{saved}</>;
  const set = (id: string, done: boolean) => setLive((p) => (p ? { ...p, items: p.items.map((x) => (x.note_id === id ? { ...x, done } : x)) } : p));
  const toggle = async (it: RoutineTodayItem) => {
    if (busy.current.has(it.note_id)) return;
    busy.current.add(it.note_id);
    set(it.note_id, !it.done);
    try {
      await call("routine_toggle", { note_id: it.note_id, occur_on: live.day, done: !it.done });
    } catch {
      set(it.note_id, it.done); // call() 이 토스트를 띄웠다 — 낙관적 갱신을 되돌린다.
    } finally {
      busy.current.delete(it.note_id);
    }
  };
  return (
    <ul className="chat-rows">
      {live.items
        .filter((it) => ids.includes(it.note_id))
        .map((it) => (
          <li key={it.note_id}>
            <CheckRow checked={it.done} onToggle={() => void toggle(it)} title={displayTitle(it.title)} meta={it.time ?? ""} />
          </li>
        ))}
    </ul>
  );
}

/** 한 노트에서 보이는 할 일 — 열 때 남아 있던 것 앞 5개. 체크해도 자리를 지키게(되돌리기) 열 때 한 번 고른다. */
const TODOS_PER_NOTE = 5;
const todoKey = (it: BoardTodoItem) => `${it.section_id}:${it.line_index}`;

export function BoardChecks({ columns, saved, onOpenNote }: { columns: { label: string; notes: { note_id: string; title: string }[] }[]; saved: ReactNode; onOpenNote: (id: string) => void }) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [live, setLive] = useState<Map<string, BoardNote> | null>(null);
  const picked = useRef(new Map<string, Set<string>>());
  const busy = useRef(new Set<string>());
  const load = useCallback(async () => {
    if (!workspaceId) return null;
    const r = await callSilent<BoardResult>("dashboard_board", { workspace_id: workspaceId });
    const map = new Map<string, BoardNote>();
    for (const c of r.columns ?? []) for (const n of c.notes) map.set(n.id, n);
    return map;
  }, [workspaceId]);
  const refresh = useCallback(
    (alive: () => boolean) =>
      load().then(
        (m) => {
          if (!m || !alive()) return;
          for (const [id, n] of m) picked.current.set(id, new Set(n.items.filter((x) => !x.checked).slice(0, TODOS_PER_NOTE).map(todoKey)));
          setLive(m);
        },
        () => {
          // silent-ok: callSilent 이 진단에 남겼다 — 저장된 사본이 읽기 전용으로 남는다.
        },
      ),
    [load],
  );
  useEffect(() => {
    let alive = true;
    void refresh(() => alive);
    return () => {
      alive = false;
    };
  }, [refresh]);
  if (!live) return <>{saved}</>;

  // 칸반 카드와 같은 규칙 — 낙관적으로 바꾸지 않고 서버 답으로 그 줄만 고친다. 그새 바뀌었으면(CONFLICT) 다시 읽는다.
  const toggle = async (note: BoardNote, it: BoardTodoItem) => {
    const k = `${note.id}:${todoKey(it)}`;
    if (busy.current.has(k)) return;
    busy.current.add(k);
    try {
      const r = await toggleTodo(note.id, it.section_id, it.line_index, it.checked);
      setLive((p) => {
        const cur = p?.get(note.id);
        if (!p || !cur) return p;
        return new Map(p).set(note.id, { ...cur, items: cur.items.map((x) => (todoKey(x) === todoKey(it) ? { ...x, checked: r.checked } : x)) });
      });
    } catch {
      void refresh(() => true); // call() 이 토스트를 띄웠다.
    } finally {
      busy.current.delete(k);
    }
  };
  return (
    <>
      {columns.map((c, i) => (
        <div key={i}>
          {c.label ? <div className="chat-view__head">{c.label}</div> : null}
          <ul className="chat-rows">
            {c.notes.map((r) => {
              const n = live.get(r.note_id);
              const pick = picked.current.get(r.note_id);
              const todos = n?.items.filter((x) => pick?.has(todoKey(x))) ?? [];
              return (
                <li key={r.note_id}>
                  <button type="button" className="chat-row" data-testid="chat-view-row" {...chatNoteRow(r.note_id, n?.title ?? r.title, onOpenNote)}>
                    <span className="chat-row__title">{displayTitle(n?.title ?? r.title)}</span>
                  </button>
                  {n
                    ? todos.map((it) => <CheckRow key={todoKey(it)} checked={it.checked} onToggle={() => void toggle(n, it)} title={it.text} />)
                    : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );
}
