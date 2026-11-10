import { describe, it, expect, beforeEach, vi } from "vitest";

const callMock = vi.fn();
const deleteNoteMock = vi.fn();
const browser = { on: false };
vi.mock("./invoke", () => ({ registerFlush: () => () => {}, flushAll: vi.fn(), emitNotice: vi.fn(), call: (...a: unknown[]) => callMock(...a), callSilent: (...a: unknown[]) => callMock(...a) }));
vi.mock("./diag", () => ({ reportFallback: vi.fn() }));
vi.mock("./env", async (orig) => ({ ...(await orig<object>()), isBrowser: () => browser.on }));
vi.mock("./noteActions", () => ({
  createInboxMemo: (text: string, title?: string) => callMock("pet_note_create", { text, title }),
  deleteNote: (...a: unknown[]) => deleteNoteMock(...a),
}));

import {
  bandEndTime,
  canBeBand,
  createScheduleFromChat,
  recurrenceText,
  scheduleSummary,
  undoSchedule,
  weekdayMaskFromRrule,
  type ScheduleDraft,
} from "./chatSchedule";
import { cleanScheduleTitle, guessKoBareHour, proposeScheduleFromText } from "./chatScheduleProposal";
import { useNotesStore } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";

// 2026-11-02(월) 정오 — "다음 주"·"매주 월요일" 같은 상대 표현의 기준.
const NOW = new Date(2026, 10, 2, 12, 0, 0);

const event: ScheduleDraft = { title: "팀 회의", year: 2026, month: 11, day: 9, startTime: "10:00", endTime: "11:00", rrule: "FREQ=WEEKLY;BYDAY=MO", remind: true, kind: "event" };

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ uiLang: "ko" }); // 전역 setup 이 매 테스트 en 으로 되돌린다(사전은 setup 이 미리 받아 둔다).
  browser.on = false;
  useNotesStore.setState({ activeNote: null, bumpAttachmentRevision: vi.fn() } as never);
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "pet_note_create") return { note_id: "n9", title: "x" };
    if (cmd === "note_date_add") return { id: "d1" };
    if (cmd === "note_dates_list") return { dates: [{ id: "p0", position: 0 }] };
    if (cmd === "timeline_routine_create") return { id: "r1" };
    return {};
  });
});

describe("band mapping", () => {
  it("weekday mask: bit0 = Monday .. bit6 = Sunday; daily = all; unsupported rules = null", () => {
    expect(weekdayMaskFromRrule("FREQ=WEEKLY;BYDAY=MO")).toBe(1);
    expect(weekdayMaskFromRrule("FREQ=WEEKLY;BYDAY=MO,WE,FR")).toBe(1 + 4 + 16);
    expect(weekdayMaskFromRrule("FREQ=WEEKLY;BYDAY=SU")).toBe(64);
    expect(weekdayMaskFromRrule("FREQ=DAILY")).toBe(127);
    expect(weekdayMaskFromRrule("FREQ=WEEKLY")).toBeNull();
    expect(weekdayMaskFromRrule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO")).toBeNull();
    expect(weekdayMaskFromRrule("FREQ=MONTHLY")).toBeNull();
    expect(weekdayMaskFromRrule(null)).toBeNull();
  });

  it("end time: kept when later than start, else start + 60 min, clamped before midnight", () => {
    expect(bandEndTime("10:00", "11:30")).toBe("11:30");
    expect(bandEndTime("10:00")).toBe("11:00");
    expect(bandEndTime("10:00", "09:00")).toBe("11:00");
    expect(bandEndTime("23:30")).toBe("23:59");
    expect(bandEndTime("23:59")).toBeNull();
  });

  it("a band needs a start time and a band-able rule, and never exists in the browser", () => {
    expect(canBeBand({ startTime: "09:00", rrule: "FREQ=WEEKLY;BYDAY=TU" })).toBe(true);
    expect(canBeBand({ rrule: "FREQ=WEEKLY;BYDAY=TU" })).toBe(false);
    expect(canBeBand({ startTime: "09:00", rrule: "FREQ=MONTHLY" })).toBe(false);
    browser.on = true;
    expect(canBeBand({ startTime: "09:00", rrule: "FREQ=WEEKLY;BYDAY=TU" })).toBe(false);
  });
});

describe("createScheduleFromChat", () => {
  it("band → timeline_routine_create with mask and a defaulted end; undo deletes the routine", async () => {
    const done = await createScheduleFromChat({ ...event, endTime: undefined, kind: "band", remind: false });
    expect(callMock).toHaveBeenCalledWith("timeline_routine_create", { title: "팀 회의", weekday_mask: 1, start_time: "10:00", end_time: "11:00" });
    expect(done).toEqual({ kind: "band", routineId: "r1" });
    await undoSchedule(done);
    expect(callMock).toHaveBeenCalledWith("timeline_routine_delete", { id: "r1" });
  });

  it("band is refused in the browser", async () => {
    browser.on = true;
    await expect(createScheduleFromChat({ ...event, kind: "band" })).rejects.toThrow("band_unavailable");
    expect(callMock).not.toHaveBeenCalled();
  });

  it("event with no open note → new inbox note whose primary date (position 0) becomes the schedule; undo deletes the note", async () => {
    const done = await createScheduleFromChat(event);
    expect(callMock.mock.calls.map((c) => c[0])).toEqual(["pet_note_create", "note_dates_list", "note_date_update"]);
    expect(callMock).toHaveBeenCalledWith("note_date_update", {
      id: "p0", year: 2026, month: 11, day: 9, end_year: null, end_month: null, end_day: null,
      start_time: "10:00", end_time: "11:00", remind: true, remind_offset_min: null, rrule: "FREQ=WEEKLY;BYDAY=MO", label: null,
    });
    expect(done).toEqual({ kind: "event", noteId: "n9", dateId: "p0", newNote: true });
    await undoSchedule(done);
    expect(deleteNoteMock).toHaveBeenCalledWith("n9");
  });

  it("event on the open note adds only the date; undo removes just that date", async () => {
    useNotesStore.setState({ activeNote: { note: { id: "n1" }, sections: [] } } as never);
    const done = await createScheduleFromChat({ ...event, rrule: undefined, remind: false });
    expect(callMock.mock.calls.map((c) => c[0])).toEqual(["note_date_add"]);
    expect(callMock).toHaveBeenCalledWith("note_date_add", expect.objectContaining({ note_id: "n1", remind: false }));
    await undoSchedule(done);
    expect(callMock).toHaveBeenCalledWith("note_date_remove", { id: "d1" });
    expect(deleteNoteMock).not.toHaveBeenCalled();
  });

  it("rollback: a failed date add on a freshly created note deletes that note and rethrows", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_note_create") return { note_id: "n9", title: "x" };
      if (cmd === "note_dates_list") return { dates: [{ id: "p0", position: 0 }] };
      if (cmd === "note_date_update") throw new Error("boom");
      return {};
    });
    await expect(createScheduleFromChat(event)).rejects.toThrow("boom");
    expect(deleteNoteMock).toHaveBeenCalledWith("n9");
  });

  it("rollback: a failed date add on an existing note deletes nothing", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_date_add") throw new Error("boom");
      return {};
    });
    await expect(createScheduleFromChat(event, { noteId: "n1" })).rejects.toThrow("boom");
    expect(deleteNoteMock).not.toHaveBeenCalled();
  });
});

describe("proposeScheduleFromText (deterministic, no LLM)", () => {
  it("'매주 월요일 10시 팀 회의 반복 일정 만들어줘' → band draft, Monday, 10:00, title '팀 회의'", () => {
    const d = proposeScheduleFromText("매주 월요일 오전 10시 팀 회의 반복 일정 만들어줘", "ko", NOW);
    expect(d).toMatchObject({ title: "팀 회의", rrule: "FREQ=WEEKLY;BYDAY=MO", kind: "band", remind: false });
    expect(d?.startTime).toBe("10:00");
    expect(weekdayMaskFromRrule(d?.rrule)).toBe(1);
    expect(bandEndTime(d!.startTime!, d!.endTime)).toBe("11:00");
  });

  it("without '반복 일정' the same sentence is an event with a reminder", () => {
    const d = proposeScheduleFromText("매주 월요일 오전 10시 팀 회의 등록해줘", "ko", NOW);
    expect(d).toMatchObject({ title: "팀 회의", rrule: "FREQ=WEEKLY;BYDAY=MO", kind: "event", remind: true });
  });

  it("'다음 주 화요일 3시 치과 예약해줘' → event draft on that date", () => {
    const d = proposeScheduleFromText("다음 주 화요일 오후 3시 치과 예약해줘", "ko", NOW);
    expect(d).toMatchObject({ title: "치과 예약", kind: "event", year: 2026, month: 11, day: 10 });
  });

  it("'내일 회의 일정 잡아줘' → draft; search / query / past phrasing → none", () => {
    expect(proposeScheduleFromText("내일 회의 일정 잡아줘", "ko", NOW)).toMatchObject({ title: "회의", month: 11, day: 3 });
    expect(proposeScheduleFromText("어제 회의 노트 찾아줘", "ko", NOW)).toBeNull();
    expect(proposeScheduleFromText("내일 일정 알려줘", "ko", NOW)).toBeNull();
    expect(proposeScheduleFromText("지난주 금요일에 치과 예약했어", "ko", NOW)).toBeNull();
    expect(proposeScheduleFromText("어제 회의 일정 등록해줘", "ko", NOW)).toBeNull(); // 지난 날짜의 단발 일정은 제안하지 않는다
    expect(proposeScheduleFromText("회의 일정 만들어줘", "ko", NOW)).toBeNull(); // 날짜 없음
    expect(proposeScheduleFromText("   ", "ko", NOW)).toBeNull();
    expect(proposeScheduleFromText(undefined, "ko", NOW)).toBeNull();
  });

  it("'반복 일정' in the browser falls back to an event; no start time also falls back", () => {
    browser.on = true;
    expect(proposeScheduleFromText("매주 월요일 오전 10시 팀 회의 반복 일정 만들어줘", "ko", NOW)?.kind).toBe("event");
    browser.on = false;
    expect(proposeScheduleFromText("매주 월요일 팀 회의 반복 일정 만들어줘", "ko", NOW)?.kind).toBe("event");
  });

  it("bare '10시' (no 오전/오후) — chat guesses business hours and marks it; the parser itself still never guesses", () => {
    const bare = proposeScheduleFromText("매주 월요일 10시 팀 회의 반복 일정 만들어줘", "ko", NOW);
    expect(bare).toMatchObject({ kind: "band", title: "팀 회의", startTime: "10:00", timeGuessed: true, rrule: "FREQ=WEEKLY;BYDAY=MO" });
    expect(proposeScheduleFromText("내일 3시 치과 예약해줘", "ko", NOW)).toMatchObject({ startTime: "15:00", timeGuessed: true });
    expect(proposeScheduleFromText("내일 12시 반 점심 약속 잡아줘", "ko", NOW)?.timeGuessed).toBeUndefined(); // 점심 = 시간대 단어 → 파서 몫
    expect(guessKoBareHour("2시간 회의 잡아줘")).toBeNull();
    expect(guessKoBareHour("저녁 7시 약속")).toBeNull();
    expect(scheduleSummary({ title: "팀 회의", year: 2026, month: 11, day: 9, startTime: "10:00", rrule: "FREQ=WEEKLY;BYDAY=MO", remind: false, kind: "band", timeGuessed: true })).toContain("(추정)");
  });

  it("english: 'schedule dentist tomorrow at 3pm' → event; 'what did I do tomorrow' → none", () => {
    expect(proposeScheduleFromText("schedule dentist tomorrow at 3pm", "en", NOW)).toMatchObject({ kind: "event", day: 3 });
    expect(proposeScheduleFromText("find my notes from tomorrow", "en", NOW)).toBeNull();
  });
});

describe("title cleanup and chip summary", () => {
  it("strips command phrases but keeps the noun '예약'; empty falls back to the default title", () => {
    expect(cleanScheduleTitle("팀 회의 반복 일정 만들어줘", "ko")).toBe("팀 회의");
    expect(cleanScheduleTitle("치과 예약해줘", "ko")).toBe("치과 예약");
    expect(cleanScheduleTitle("회의를 등록해줘", "ko")).toBe("회의");
    expect(cleanScheduleTitle("일정 잡아줘", "ko")).toBe("새 일정");
    expect(cleanScheduleTitle(null, "ko")).toBe("새 일정");
  });

  it("recurrence words and the one-line summary", () => {
    expect(recurrenceText("FREQ=WEEKLY;BYDAY=MO")).toBe("매주 월");
    expect(recurrenceText("FREQ=WEEKLY;BYDAY=MO,WE")).toBe("매주 월수");
    expect(recurrenceText("FREQ=DAILY")).toBe("매일");
    expect(recurrenceText("FREQ=WEEKLY;INTERVAL=2;BYDAY=FR")).toBe("2주마다 금");
    expect(recurrenceText("FREQ=YEARLY")).toBeNull();
    expect(scheduleSummary(event)).toBe("팀 회의 · 매주 월 10:00–11:00 · 알림");
    expect(scheduleSummary({ ...event, rrule: undefined, endTime: undefined, startTime: undefined, remind: false })).toBe("팀 회의 · 11/9");
  });
});
