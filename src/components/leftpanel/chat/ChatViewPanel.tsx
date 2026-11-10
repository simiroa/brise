import { useMemo } from "react";
import type { PetChatView } from "../../../lib/commands.gen";
import { emptySheet, type ChartSpec } from "../../../lib/sheet/types";
import { recurrenceText } from "../../../lib/chatSchedule";
import { displayTitle } from "../../../stores/notes";
import { SheetChart } from "../../sheet/SheetChart";
import { IconCheck } from "../../icons";
import { t } from "../../../i18n/t";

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
      return { kind: "notes", groups: [{ rows: arr(d.notes).map((r) => ({ noteId: str(r.note_id), title: str(r.title), sub: [str(r.folder), str(r.status)].filter(Boolean).join(" · ") })) }] };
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


/** 막대로 그릴 최대 항목 수 — 넘으면 글 표(좁은 폭에서 막대가 뭉개진다). */
const MAX_BARS = 12;

/**
 * 보기 칩을 펼친 패널(지연 로드 — lazySurfaces.ChatViewPanel). 도구가 돌려준 값을 그대로 그린다.
 * 통계는 시트 차트 렌더러(SheetChart)를 그대로 쓴다 — 작은 SheetDoc(A=이름, B=수)를 만들어 막대 한 장.
 */
export function ChatViewPanel({ view, onOpenNote }: { view: PetChatView; onOpenNote: (noteId: string) => void }) {
  const model = useMemo(() => viewModel(view), [view]);
  if (!model) return null;
  const empty = model.kind === "notes" ? model.groups.every((g) => !g.rows.length) : !model.rows.length;
  return (
    <div className="chat-view" data-testid="chat-view-panel">
      {empty ? (
        <span className="chat-view__empty">{t("search.chat_view_empty")}</span>
      ) : model.kind === "counts" ? (
        <CountsView rows={model.rows} />
      ) : model.kind === "schedule" ? (
        <RowList rows={model.rows} onOpenNote={onOpenNote} />
      ) : (
        model.groups.map((g, i) => (
          <div key={i}>
            {g.label ? <div className="chat-view__head">{g.label}</div> : null}
            <RowList rows={g.rows} onOpenNote={onOpenNote} />
          </div>
        ))
      )}
    </div>
  );
}

function RowList({ rows, onOpenNote }: { rows: ViewRow[]; onOpenNote: (noteId: string) => void }) {
  return (
    <ul className="chat-view__list">
      {rows.map((r, i) => {
        const rec = recurrenceText(r.rrule);
        const meta = [r.when, rec, r.sub].filter(Boolean).join(" · ");
        return (
          <li key={`${r.noteId}-${i}`}>
            <button type="button" className="chat-view__row" data-testid="chat-view-row" disabled={!r.noteId} onClick={() => r.noteId && onOpenNote(r.noteId)}>
              {r.done ? <IconCheck size={12} strokeWidth={2} aria-hidden /> : null}
              <span className="chat-view__title">{displayTitle(r.title)}</span>
              {meta ? <span className="chat-view__meta">{meta}</span> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function CountsView({ rows }: { rows: { label: string; count: number }[] }) {
  const chart = useMemo(() => {
    if (rows.length > MAX_BARS) return null;
    const doc = emptySheet();
    rows.forEach((r, i) => {
      // 이름이 '=' 로 시작해도 수식으로 읽히지 않게 한 칸 띄운다.
      doc.cells[`A${i + 1}`] = { raw: r.label.startsWith("=") ? ` ${r.label}` : r.label };
      doc.cells[`B${i + 1}`] = { raw: String(r.count) };
    });
    const spec: ChartSpec = { id: "chat-view", type: "bar", x: `A1:A${rows.length}`, series: [`B1:B${rows.length}`] };
    return { doc, spec };
  }, [rows]);
  return (
    <>
      {chart ? <SheetChart doc={chart.doc} spec={chart.spec} height={180} compact /> : null}
      <table className="chat-view__table" data-testid="chat-view-table">
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>{r.label}</td>
              <td>{r.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
