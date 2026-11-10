/**
 * 챗 → 일정의 단 하나의 관문(PLAN-2026-11-02 W2). 사용자가 친 글에서 결정적으로 뽑은 제안(칩)과 `dates` 양식 칩이
 * 같은 `createScheduleFromChat` 을 지난다 — 노트 없음 처리·페이로드 사다리·되돌리기가 한 곳이다.
 *
 * 용어: 일정 = 노트의 날짜(시각·반복·알림이 붙을 수 있음, `note_dates`), 반복 일정 = 브리핑 배경 띠(`timeline_routine_*`,
 * 알림 없음·데스크톱 전용). 둘을 `kind: "event" | "band"` 로 가른다.
 */
import type { NoteDate, NoteDateAddOutput, NoteDateAddInput, TimelineRoutine } from "./commands.gen";
import { call } from "./invoke";
import { isBrowser } from "./env";
import { reportFallback } from "./diag";
import { buildNoteDateAddPayload } from "./noteDatePayload";
import type { NlDateParseResult } from "./nlDate/types";
import { useNotesStore } from "../stores/notes";
import { t } from "../i18n/t";

export interface ScheduleDraft {
  title: string;
  year: number;
  month: number;
  day: number;
  startTime?: string;
  endTime?: string;
  rrule?: string;
  remind: boolean;
  kind: "event" | "band";
  /** 오전/오후 없는 "10시"를 챗 제안이 추정했다 — 요약에 표시해 누르기 전에 보이게 한다. */
  timeGuessed?: boolean;
}

/**
 * 예약 실행 제안(W8) — "매일 8시에 정치·경제 보고서 만들어줘" → AI 프리셋 + schedule. `prompt` = 요청에서 날짜·시각 구절을 뺀 글,
 * `name` = 그 글에서 명령어구까지 뺀 짧은 이름. 누르기 전엔 저장하지 않는다(칩).
 */
export interface RunDraft {
  name: string;
  prompt: string;
  rrule: string;
  time: string;
  /** rrule 기준일(YYYY-MM-DD) — 매월·격주가 여기서 날짜·요일을 얻는다. */
  start: string;
  timeGuessed?: boolean;
}

/** 칩을 누른 결과 — 되돌리기(`undoSchedule`)에 필요한 것만. */
export interface ScheduleDone {
  kind: "event" | "band";
  noteId?: string;
  dateId?: string;
  routineId?: string;
  /** 열린 노트가 없어 받은편지함 메모를 새로 만들었다(되돌리기 = 메모째 삭제). */
  newNote?: boolean;
}

// ── 반복 일정(띠) 변환 ────────────────────────────────────────────────

const RRULE_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]; // 비트 0=월 .. 6=일 (timeline_routines.sql)
const BAND_DEFAULT_MIN = 60;

/** rrule → 요일 비트마스크. 띠로 표현 못 하는 규칙(월간·INTERVAL>1·요일 없는 주간)은 null. */
export function weekdayMaskFromRrule(rrule: string | null | undefined): number | null {
  if (!rrule) return null;
  const freq = /FREQ=(\w+)/.exec(rrule)?.[1];
  const interval = Number(/INTERVAL=(\d+)/.exec(rrule)?.[1] ?? 1);
  if (interval > 1) return null;
  if (freq === "DAILY") return 127;
  if (freq !== "WEEKLY") return null;
  const by = /BYDAY=([A-Z,]+)/.exec(rrule)?.[1];
  if (!by) return null;
  let mask = 0;
  for (const d of by.split(",")) {
    const i = RRULE_DAYS.indexOf(d);
    if (i >= 0) mask |= 1 << i;
  }
  return mask || null;
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** 끝 시각 — 없거나 시작보다 늦지 않으면 시작 + 60분, 자정을 넘기면 23:59 로 자른다(자정 넘김 v1 미지원). 시작이 23:59 이후면 null. */
export function bandEndTime(start: string, end?: string): string | null {
  if (end && toMin(end) > toMin(start)) return end;
  const s = toMin(start);
  if (s >= 23 * 60 + 59) return null;
  return toHhmm(Math.min(s + BAND_DEFAULT_MIN, 23 * 60 + 59));
}

/** 이 초안을 띠로 만들 수 있는가 — 데스크톱 + 시작 시각 + 띠로 표현되는 규칙. */
export function canBeBand(d: Pick<ScheduleDraft, "startTime" | "rrule" | "endTime">): boolean {
  return !isBrowser() && !!d.startTime && weekdayMaskFromRrule(d.rrule) != null && bandEndTime(d.startTime, d.endTime) != null;
}

// ── 쓰기 ────────────────────────────────────────────────────────────

/** 초안 → `NlDateParseResult` 모양 — 정밀도 사다리는 `buildNoteDateAddPayload` 하나만 쓴다. */
function asParsed(d: ScheduleDraft): NlDateParseResult {
  return {
    start: { year: d.year, month: d.month, day: d.day },
    startTime: d.startTime ?? null,
    end: { end_year: null, end_month: null, end_day: null },
    endTime: d.endTime ?? null,
    rrule: d.rrule ?? null,
    title: d.title,
    matchRange: [0, 0],
    confidence: "high",
  };
}

/**
 * 일정/띠를 만든다. event: `opts.noteId`(양식의 2번째 줄부터 — 첫 줄이 만든 메모) → 열린 노트 → 받은편지함 새 메모 순.
 * 새 메모를 만든 뒤 날짜 추가가 실패하면 그 메모를 지우고 다시 던진다(토스트는 call() 이 띄웠다).
 */
export async function createScheduleFromChat(draft: ScheduleDraft, opts?: { noteId?: string }): Promise<ScheduleDone> {
  if (draft.kind === "band") {
    const mask = weekdayMaskFromRrule(draft.rrule);
    const end = draft.startTime ? bandEndTime(draft.startTime, draft.endTime) : null;
    if (isBrowser() || mask == null || !draft.startTime || !end) throw new Error("band_unavailable");
    const r = await call<TimelineRoutine>("timeline_routine_create", { title: draft.title, weekday_mask: mask, start_time: draft.startTime, end_time: end });
    return { kind: "band", routineId: r.id };
  }
  let noteId = opts?.noteId ?? useNotesStore.getState().activeNote?.note.id;
  let newNote = false;
  if (!noteId) {
    // 동적 import — noteActions 는 탭·문서 가져오기까지 끌고 온다(petChatSection 과 같은 이유).
    const { createInboxMemo } = await import("./noteActions");
    const created = await createInboxMemo(draft.title, draft.title);
    noteId = created.note_id;
    newNote = true;
  }
  try {
    const payload: Omit<NoteDateAddInput, "note_id"> = { ...buildNoteDateAddPayload(asParsed(draft)), remind: draft.remind };
    if (newNote) {
      // 새 메모의 대표 날짜(position 0)는 "오늘"로 만들어진다 — 관련 날짜로 덧붙이면 노트가 오늘 달력에도 뜨고 습관 체크(notes.rrule = 대표 투영)에도
      // 안 잡힌다. 대표 행 자체를 일정으로 고친다(대표는 라벨을 받지 않는다 — 노트 제목이 곧 일정 이름).
      const { dates } = await call<{ dates: NoteDate[] }>("note_dates_list", { note_id: noteId });
      const primary = dates.find((r) => r.position === 0);
      if (!primary) throw new Error("primary_date_missing");
      await call<NoteDate>("note_date_update", {
        id: primary.id,
        year: payload.year,
        month: payload.month ?? null,
        day: payload.day ?? null,
        end_year: payload.end_year ?? null,
        end_month: payload.end_month ?? null,
        end_day: payload.end_day ?? null,
        start_time: payload.start_time ?? null,
        end_time: payload.end_time ?? null,
        remind: payload.remind ?? false,
        remind_offset_min: null,
        rrule: payload.rrule ?? null,
        label: null,
      });
      useNotesStore.getState().bumpAttachmentRevision();
      return { kind: "event", noteId, dateId: primary.id, newNote };
    }
    const d = await call<NoteDateAddOutput>("note_date_add", { note_id: noteId, ...payload });
    useNotesStore.getState().bumpAttachmentRevision();
    return { kind: "event", noteId, dateId: d.id, newNote };
  } catch (e) {
    if (newNote) await discardNote(noteId);
    throw e;
  }
}

async function discardNote(noteId: string): Promise<void> {
  try {
    const { deleteNote } = await import("./noteActions");
    await deleteNote(noteId);
  } catch (e) {
    reportFallback("chat", "schedule_rollback_failed", String((e as { message?: string })?.message ?? e).slice(0, 80));
  }
}

/** 되돌리기 — 새 메모면 메모째(탭 포함), 아니면 날짜만. 띠는 삭제. 실패하면 던진다(호출자가 칩을 그대로 둔다). */
export async function undoSchedule(done: ScheduleDone): Promise<void> {
  if (done.kind === "band") {
    if (done.routineId) await call("timeline_routine_delete", { id: done.routineId });
    return;
  }
  if (done.newNote && done.noteId) {
    const { deleteNote } = await import("./noteActions");
    await deleteNote(done.noteId);
    return;
  }
  if (done.dateId) {
    await call("note_date_remove", { id: done.dateId });
    useNotesStore.getState().bumpAttachmentRevision();
  }
}

// ── 칩 요약 ─────────────────────────────────────────────────────────

/** FREQ/INTERVAL/BYDAY 부분집합의 사람 말 — 모르는 규칙이면 null(요약에서 생략). */
export function recurrenceText(rrule: string | null | undefined): string | null {
  if (!rrule) return null;
  const freq = /FREQ=(\w+)/.exec(rrule)?.[1];
  const n = Number(/INTERVAL=(\d+)/.exec(rrule)?.[1] ?? 1);
  if (freq === "DAILY") return n > 1 ? t("search.chat_sched_rec_daily_n", { n }) : t("search.chat_sched_rec_daily");
  if (freq === "MONTHLY") return n > 1 ? t("search.chat_sched_rec_monthly_n", { n }) : t("search.chat_sched_rec_monthly");
  if (freq === "WEEKLY") {
    const names = t("search.chat_sched_weekdays").split(",");
    const sep = names.every((n) => n.length === 1) ? "" : ",";
    const days = (/BYDAY=([A-Z,]+)/.exec(rrule)?.[1] ?? "").split(",").map((d) => names[RRULE_DAYS.indexOf(d)]).filter(Boolean).join(sep);
    return (n > 1 ? t("search.chat_sched_rec_weekly_n", { n, days }) : t("search.chat_sched_rec_weekly", { days })).trim();
  }
  return null;
}

/** "정치·경제 보고서 · 매일 08:00" — 예약 칩·설정 목록이 같은 요약을 쓴다. */
export function runSummary(d: Pick<RunDraft, "name" | "rrule" | "time" | "timeGuessed">): string {
  const when = [recurrenceText(d.rrule) ?? d.rrule, d.timeGuessed ? `${d.time} ${t("search.chat_sched_time_guessed")}` : d.time].join(" ");
  return [d.name, when].filter(Boolean).join(" · ");
}

/** "팀 회의 · 매주 월 10:00–11:00 · 알림" — 반복이 없으면 날짜가 앞에 선다. */
export function scheduleSummary(d: ScheduleDraft): string {
  const when = recurrenceText(d.rrule) ?? `${d.month}/${d.day}`;
  const end = d.kind === "band" && d.startTime ? bandEndTime(d.startTime, d.endTime) : d.endTime;
  const span = d.startTime ? (end ? `${d.startTime}–${end}` : d.startTime) : "";
  const time = span && d.timeGuessed ? `${span} ${t("search.chat_sched_time_guessed")}` : span;
  return [d.title, [when, time].filter(Boolean).join(" "), d.remind ? t("search.chat_sched_remind") : ""].filter(Boolean).join(" · ");
}
