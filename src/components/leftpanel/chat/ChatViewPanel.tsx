import { useMemo } from "react";
import type { HabitTodayItem, PetChatView } from "../../../lib/commands.gen";
import { recurrenceText } from "../../../lib/chatSchedule";
import { displayTitle } from "../../../stores/notes";
import { useTaxonomyStore } from "../../../stores/taxonomy";
import { isoLocal } from "../../../lib/dateUtils";
import { statusLabel } from "../../../lib/status";
import { IconCheck } from "../../icons";
import { BoardChecks, HabitChecks, RoutineChecks } from "./ChatViewChecks";
import { chatNoteRow } from "./noteRow";
import { AskNote } from "./AskIcon";
import { ViewActions } from "./ViewFoot";
import { t } from "../../../i18n/t";
import "./chatBlocks.css";

type ViewRow = { noteId?: string; title: string; sub?: string; when?: string; rrule?: string | null; done?: boolean };
type ViewModel =
  | { kind: "schedule"; rows: ViewRow[] }
  | { kind: "notes"; groups: { label?: string; rows: ViewRow[] }[] }
  | { kind: "counts"; rows: { label: string; count: number }[] };

const arr = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : []);
const str = (x: unknown): string => (typeof x === "string" ? x : "");

function timeRange(a: unknown, b: unknown): string {
  const s = str(a);
  return s ? (str(b) ? `${s}–${str(b)}` : s) : "";
}

function viewModel(v: PetChatView): ViewModel | null {
  const d = (v.data ?? {}) as Record<string, unknown>;
  switch (v.tool) {
    case "dashboard_calendar":
      return {
        kind: "schedule",
        rows: arr(d.items).map((r) => {
          const s = str(r.start);
          const e = str(r.end);
          const date = s.length === 10 ? s.slice(5) : s;
          return { noteId: str(r.note_id), title: str(r.title), when: [e && e !== s ? `${date}~${e.slice(5)}` : date, timeRange(r.start_time, r.end_time)].filter(Boolean).join(" "), rrule: typeof r.rrule === "string" ? r.rrule : null };
        }),
      };
    case "routine_today":
      return { kind: "schedule", rows: arr(d.items).map((r) => ({ noteId: str(r.note_id), title: str(r.title), when: str(r.time), done: r.done === true })) };
    case "habit_today":
      // 오늘의 습관(도구가 돌려준 HabitTodayItem) — 아이콘 + 제목, 체크했으면 ✓, 아니면 "오늘 남음"(갚아야 하는 것만), 목표가 있으면 "주 3회 중 2".
      return {
        kind: "schedule",
        rows: arr(d.items).map((r) => {
          const goal = str(r.goal);
          const progress = goal ? t("search.chat_view_habit_progress", { goal, done: Number(r.goal_done) || 0 }) : "";
          // 횟수형(count_target 이 있는 것)은 "5/8잔" — 목표 글자(하루 8잔 이상)가 이미 goal 에 있어 진행은 횟수로 갈음한다.
          const counting = r.count_target != null;
          const countText = counting ? `${Number(r.count) || 0}/${Number(r.count_target)}${str(r.count_unit)}` : "";
          const owed = r.done !== true && r.due_today === true ? t("search.chat_view_habit_owed") : "";
          return {
            title: [str(r.icon), str(r.title)].filter(Boolean).join(" "),
            done: r.done === true,
            sub: [owed, counting ? [countText, goal].filter(Boolean).join(" · ") : progress].filter(Boolean).join(" · "),
          };
        }),
      };
    case "note_query":
      return { kind: "notes", groups: [{ rows: arr(d.notes).map((r) => ({ noteId: str(r.note_id), title: str(r.title), sub: [str(r.folder), r.status ? statusLabel(str(r.status), useTaxonomyStore.getState().statuses) : ""].filter(Boolean).join(" · ") })) }] };
    case "note_related":
      return { kind: "notes", groups: [{ rows: arr(d.notes).map((r) => ({ noteId: str(r.note_id), title: str(r.title), sub: r.year ? String(r.year) : "" })) }] };
    case "collected_recent":
      return { kind: "notes", groups: [{ rows: arr(d.notes).map((r) => ({ noteId: str(r.note_id), title: str(r.title), sub: [str(r.source), str(r.collected_at).slice(0, 10)].filter(Boolean).join(" · ") })) }] };
    case "dashboard_board":
      return { kind: "notes", groups: arr(d.columns).map((c) => ({ label: str(c.label), rows: arr(c.notes).map((r) => ({ noteId: str(r.note_id), title: str(r.title) })) })) };
    case "tag_counts":
      return { kind: "counts", rows: arr(d.tags).map((r) => ({ label: str(r.tag), count: Number(r.count) || 0 })) };
    case "folder_list_meta":
      return { kind: "counts", rows: arr(d.folders).map((r) => ({ label: str(r.name), count: Number(r.note_count) || 0 })) };
    case "workspace_list":
      return { kind: "counts", rows: arr(d.workspaces).map((r) => ({ label: str(r.name), count: Number(r.note_count) || 0 })) };
    default:
      return null;
  }
}


/**
 * 보기 칩을 펼친 패널(지연 로드 — lazySurfaces.ChatViewPanel). 테두리는 바깥 카드(ViewChips) 몫. 도구가 돌려준 값을 그리되, 체크할 수 있는
 * 보기(습관·루틴·보드)는 지금 값을 읽어 체크까지(ChatViewChecks), 바닥 줄에는 대시보드·필터로 가는 동작(W7).
 * `live` = 노트 본문의 살아 있는 보기(W10) — 값이 이미 지금 것이고, 챗에 이어 묻기·노트에 붙이기는 내지 않는다.
 */
export function ChatViewPanel({ view, createdAt, live, onOpenNote }: { view: PetChatView; createdAt?: string; live?: boolean; onOpenNote: (noteId: string) => void }) {
  const model = useMemo(() => viewModel(view), [view]);
  if (!model) return null;
  const d = (view.data ?? {}) as Record<string, unknown>;
  // "오늘" 보기는 그 답을 받은 날에만 체크한다 — 어제 카드로 오늘을 체크하지 않게(읽기 전용 사본이 남는다).
  const sameDay = !!createdAt && isoLocal(new Date(createdAt)) === isoLocal();
  const empty = model.kind === "notes" ? model.groups.every((g) => !g.rows.length) : !model.rows.length;
  return (
    <div className="chat-view" data-testid="chat-view-panel">
      <div className="chat-view__scroll">
      {empty ? (
        <span className="chat-view__empty">{t("search.chat_view_empty")}</span>
      ) : model.kind === "counts" ? (
        <CountsView rows={model.rows} />
      ) : model.kind === "schedule" ? (
        view.tool === "habit_today" && sameDay ? (
          <HabitChecks items={arr(d.items) as unknown as HabitTodayItem[]} saved={<RowList rows={model.rows} live={live} onOpenNote={onOpenNote} />} />
        ) : view.tool === "routine_today" && sameDay ? (
          <RoutineChecks ids={model.rows.flatMap((r) => r.noteId ?? [])} saved={<RowList rows={model.rows} live={live} onOpenNote={onOpenNote} />} />
        ) : (
          <RowList rows={model.rows} live={live} onOpenNote={onOpenNote} />
        )
      ) : view.tool === "dashboard_board" ? (
        <BoardChecks columns={model.groups.map((g) => ({ label: g.label ?? "", notes: g.rows.flatMap((r) => (r.noteId ? [{ note_id: r.noteId, title: r.title }] : [])) }))} saved={<Groups groups={model.groups} live={live} onOpenNote={onOpenNote} />} onOpenNote={onOpenNote} />
      ) : (
        <Groups groups={model.groups} live={live} onOpenNote={onOpenNote} />
      )}
      </div>
      {empty ? null : (
        <div className="chat-card__foot">
          <ViewActions view={view} live={live} />
        </div>
      )}
    </div>
  );
}

function Groups({ groups, live, onOpenNote }: { groups: { label?: string; rows: ViewRow[] }[]; live?: boolean; onOpenNote: (noteId: string) => void }) {
  return (
    <>
      {groups.map((g, i) => (
        <div key={i}>
          {g.label ? <div className="chat-view__head">{g.label}</div> : null}
          <RowList rows={g.rows} live={live} onOpenNote={onOpenNote} />
        </div>
      ))}
    </>
  );
}

function RowList({ rows, live, onOpenNote }: { rows: ViewRow[]; live?: boolean; onOpenNote: (noteId: string) => void }) {
  return (
    <ul className="chat-rows">
      {rows.map((r, i) => {
        const rec = recurrenceText(r.rrule);
        const meta = [r.when, rec, r.sub].filter(Boolean).join(" · ");
        return (
          <li key={`${r.noteId}-${i}`} className={r.noteId && !live ? "chat-askable" : undefined} data-chat-ask={r.noteId && !live ? "" : undefined}>
            <button type="button" className="chat-row" data-testid="chat-view-row" disabled={!r.noteId} {...(r.noteId ? chatNoteRow(r.noteId, r.title, onOpenNote) : {})}>
              <span className="chat-row__title">
                {r.done ? <IconCheck size={12} strokeWidth={2} aria-hidden /> : null} {displayTitle(r.title)}
              </span>
              {meta ? <span className="chat-row__meta">{meta}</span> : null}
            </button>
            {r.noteId && !live ? <AskNote id={r.noteId} title={r.title} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** 통계 — 이름 · 막대 · 값이 한 줄(챗 폭에선 축·범례 있는 차트보다 읽힌다, chat-answer-ui W6). */
function CountsView({ rows }: { rows: { label: string; count: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <table className="chat-view__table" data-testid="chat-view-table">
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td>{r.label}</td>
            <td aria-hidden>
              <span className="chat-view__bar" style={{ width: `${(r.count / max) * 100}%` }} />
            </td>
            <td>{r.count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
