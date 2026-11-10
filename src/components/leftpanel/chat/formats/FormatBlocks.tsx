import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { call, callSilent, emitNotice } from "../../../../lib/invoke";
import { reportFallback } from "../../../../lib/diag";
import { t } from "../../../../i18n/t";
import { useSettingsStore } from "../../../../stores/settings";
import { useNotesStore } from "../../../../stores/notes";
import { insertAiSection } from "../../../../lib/aiSectionBridge";
import { serializeMap } from "../../../diagram/model";
import { DiagramStaticSvg } from "../../../diagram/staticSvg";
import { LazyChatPlacesMap } from "../../../../lazySurfaces";
import { IconCalendar, IconCheck, IconMapPin, IconNote, IconTable, IconUndo } from "../../../icons";
import { sheetFromMatrix } from "../../../../lib/sheet/fromMatrix";
import { serializeSheet } from "../../../../lib/sheet/types";
import { nextWaypointPosition } from "../../../attachments/regionDisplay";
import type { GeocodeResult, NoteRegion } from "../../../../lib/commands.gen";
import { createScheduleFromChat, recurrenceText, undoSchedule, type ScheduleDone } from "../../../../lib/chatSchedule";
import {
  parseDatesBlock,
  parseDiagramBlock,
  parsePlacesBlock,
  tableToMatrix,
  type FormatLang,
  type PlaceRow,
} from "./parse";

/**
 * 답변 양식 5종의 화면과 칩(PLAN-2026-10-30 W8). 그리기는 읽기 전용이고, 쓰기는 칩을 눌러야만 한다(원칙 1).
 * 칩은 열린 노트가 필요한 것이 많다 — 없으면 "열린 노트가 없어요" 알림만(조용히 무시하지 않는다).
 *
 * 쓰는 칩은 전부 `useChipRun` 한 곳을 지난다 — 진행 중 비활성, 끝나면 "추가됨 · 되돌리기"(재삽입 막기),
 * 여러 건을 넣다 실패하면 이미 넣은 것까지 되돌린다(함정 9).
 */

function activeNoteId(): string | undefined {
  return useNotesStore.getState().activeNote?.note.id;
}

type Undo = () => Promise<void>;

/** 끝난 칩의 되돌리기 — 같은 내용의 칩이 다시 마운트돼도 "추가됨"으로 남게 모듈에 둔다(세션 한정). */
const doneStore = new Map<string, Undo>();

type RunState = "idle" | "busy" | "done";

/**
 * `act` 는 쓰기를 하고 되돌리기를 돌려준다(null = 아무것도 안 함). throw 하면 act 가 이미 부분 성공을 되돌렸다는 약속이고,
 * 토스트는 `call()` 이 띄웠다. 진행 중이거나 끝난 칩은 다시 누를 수 없다.
 */
function useChipRun(key: string) {
  const [state, setState] = useState<RunState>(doneStore.has(key) ? "done" : "idle");
  const lock = useRef(false);
  const run = async (act: () => Promise<Undo | null>) => {
    if (lock.current || doneStore.has(key)) return;
    lock.current = true;
    setState("busy");
    try {
      const undo = await act();
      if (undo) doneStore.set(key, undo);
      setState(undo ? "done" : "idle");
    } catch {
      setState("idle"); // call() 이 토스트를 띄웠다 — act 가 이미 되돌렸다.
    } finally {
      lock.current = false;
    }
  };
  const undo = async () => {
    const u = doneStore.get(key);
    if (!u || lock.current) return;
    lock.current = true;
    setState("busy");
    try {
      await u();
      doneStore.delete(key);
      setState("idle");
    } catch {
      setState("done"); // 되돌리기 실패 — call() 이 토스트를 띄웠다. 그대로 남아 있다.
    } finally {
      lock.current = false;
    }
  };
  return { state, run, undo };
}

/** 되돌리는 도중 한 건이 또 실패해도 나머지는 계속 지운다 — 못 지운 건 기록한다(함정 11). */
async function removeAll(cmd: "note_region_remove" | "note_date_remove" | "section_delete" | "note_delete", ids: string[]) {
  for (const id of ids) {
    try {
      await callSilent(cmd, { id });
    } catch {
      reportFallback("chat", "format_rollback_failed", cmd);
    }
  }
}

function FormatChip({ id, label, onClick, disabled, icon, title }: { id: string; label: string; onClick: () => void; disabled?: boolean; icon?: ReactNode; title?: string }) {
  return (
    <button type="button" className="pet-chip pet-chip--plan chat-fmt__chip" data-testid={id} disabled={disabled} aria-label={label} title={title ?? label} onClick={onClick}>
      {icon}
      {label}
    </button>
  );
}

/** 쓰는 칩 — 끝나면 "추가됨 · 되돌리기"로 바뀌고, 진행 중엔 비활성. */
function RunChip({ id, label, icon, disabled, run, act }: { id: string; label: string; icon?: ReactNode; disabled?: boolean; run: ReturnType<typeof useChipRun>; act: () => Promise<Undo | null> }) {
  if (run.state === "done") {
    return (
      <span className="chat-msg__done" data-testid={`${id}-done`}>
        <span className="chat-msg__done-ok">
          <IconCheck size={13} strokeWidth={2} aria-hidden /> {t("search.chat_section_done")}
        </span>
        <button type="button" className="pet-chat__icon-btn" data-testid={`${id}-undo`} aria-label={t("search.chat_section_undo")} title={t("search.chat_section_undo")} onClick={() => void run.undo()}>
          <IconUndo size={13} strokeWidth={2} />
        </button>
      </span>
    );
  }
  return <FormatChip id={id} icon={icon} label={label} disabled={disabled || run.state === "busy"} onClick={() => void run.run(act)} />;
}

function Frame({ kind, children, chips }: { kind: string; children: ReactNode; chips: ReactNode }) {
  return (
    <div className="chat-fmt" data-fmt={kind} data-testid={`chat-fmt-${kind}`}>
      {children}
      <div className="chat-msg__chips">{chips}</div>
    </div>
  );
}

/** 열린 노트에 섹션 하나를 넣는다 — 되돌리기를 돌려준다(휴지통 경유). 노트가 없거나 실패하면 null. */
async function addSection(name: string, body: string, kind: "diagram" | "sheet"): Promise<Undo | null> {
  const noteId = activeNoteId();
  if (!noteId) {
    emitNotice(t("search.chat_no_active_note"));
    return null;
  }
  const sec = await insertAiSection(name, body, noteId, kind);
  if (!sec) return null;
  emitNotice(t("search.chat_section_inserted"));
  return async () => {
    await call("section_delete", { id: sec.id });
    if (activeNoteId() === noteId) await useNotesStore.getState().selectNote(noteId);
  };
}

// ── 1. diagram ────────────────────────────────────────────────────────────────
function DiagramBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const model = useMemo(() => parseDiagramBlock(code), [code]);
  useFallbackReport(!model, "diagram");
  const run = useChipRun(`diagram\t${code}`);
  if (!model) return <>{fallback}</>;
  return (
    <Frame
      kind="diagram"
      chips={
        <RunChip
          id="chat-fmt-diagram-save"
          icon={<IconNote size={12} strokeWidth={1.8} aria-hidden />}
          label={t("search.chat_fmt_diagram_save")}
          run={run}
          act={() => addSection(t("search.chat_fmt_diagram_name"), serializeMap(model), "diagram")}
        />
      }
    >
      <div className="chat-fmt__diagram">
        <DiagramStaticSvg model={model} fit />
      </div>
    </Frame>
  );
}

// ── 2. places ─────────────────────────────────────────────────────────────────
type Found = PlaceRow & { status: "idle" | "pending" | "found" | "missing"; lat?: number; lng?: number; label?: string };

function PlacesBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const rows = useMemo(() => parsePlacesBlock(code), [code]);
  useFallbackReport(!rows, "places");
  const uiLang = useSettingsStore((s) => s.uiLang);
  const [found, setFound] = useState<Found[]>([]);
  const [geo, setGeo] = useState<"idle" | "busy" | "done">("idle");
  const geoLock = useRef(false);
  const run = useChipRun(`places\t${code}`);
  useEffect(() => {
    setFound((rows ?? []).map((r) => ({ ...r, status: "idle" as const })));
    setGeo("idle");
  }, [rows]);
  const points = useMemo(
    () => found.filter((f) => f.status === "found").map((f, i) => ({ id: `p${i}`, lat: f.lat as number, lng: f.lng as number })),
    [found],
  );
  if (!rows) return <>{fallback}</>;

  // 지명이 외부 위치 검색(Nominatim)으로 나가므로 사용자가 "지도에 표시"를 눌렀을 때만 조회한다.
  // 좌표는 모델이 쓰지 않는다 — 앱이 찾는다. 초당 1건 정책이라 순차(백엔드가 간격을 지킨다).
  const showOnMap = async () => {
    if (geoLock.current) return;
    geoLock.current = true;
    setGeo("busy");
    setFound((prev) => prev.map((f) => ({ ...f, status: "pending" as const })));
    try {
      for (let i = 0; i < rows.length; i++) {
        let hit: GeocodeResult | undefined;
        try {
          const res = await callSilent<{ results: GeocodeResult[] }>("geocode_search", { query: rows[i].name, lang: uiLang });
          hit = res?.results?.[0];
        } catch {
          // silent-ok: callSilent 가 진단을 남겼다 — 이 장소는 "찾지 못함"으로 표시만 한다.
        }
        setFound((prev) =>
          prev.map((f, j) => (j === i ? (hit ? { ...f, status: "found", lat: hit.lat, lng: hit.lng, label: hit.label } : { ...f, status: "missing" }) : f)),
        );
      }
    } finally {
      geoLock.current = false;
      setGeo("done");
    }
  };

  const addRegions = async (): Promise<Undo | null> => {
    const noteId = activeNoteId();
    if (!noteId) {
      emitNotice(t("search.chat_no_active_note"));
      return null;
    }
    const hits = found.filter((f) => f.status === "found");
    if (!hits.length) return null;
    const added: string[] = [];
    const bump = () => useNotesStore.getState().bumpAttachmentRevision();
    try {
      const existing = await call<{ regions: NoteRegion[] }>("note_regions_list", { note_id: noteId });
      let position = nextWaypointPosition(existing?.regions ?? []);
      for (const h of hits) {
        const r = await call<{ id: string }>("note_region_add", { note_id: noteId, name: h.name, lat: h.lat, lng: h.lng, position: position++ });
        added.push(r.id);
      }
    } catch (e) {
      await removeAll("note_region_remove", added); // 일부만 들어간 채 남기지 않는다.
      bump();
      throw e;
    }
    bump();
    emitNotice(t("search.chat_fmt_places_added", { n: added.length }));
    return async () => {
      for (const id of added) await call("note_region_remove", { id });
      bump();
    };
  };

  return (
    <Frame
      kind="places"
      chips={
        <>
          {geo !== "done" ? (
            <FormatChip
              id="chat-fmt-places-show"
              icon={<IconMapPin size={12} strokeWidth={1.8} aria-hidden />}
              label={t("search.chat_fmt_places_show")}
              title={t("search.chat_fmt_places_show_tip")}
              disabled={geo === "busy"}
              onClick={() => void showOnMap()}
            />
          ) : null}
          {points.length ? (
            <RunChip id="chat-fmt-places-add" icon={<IconMapPin size={12} strokeWidth={1.8} aria-hidden />} label={t("search.chat_fmt_places_add")} run={run} act={addRegions} />
          ) : null}
        </>
      }
    >
      <ul className="chat-fmt__list" data-testid="chat-fmt-places-list">
        {found.map((f, i) => (
          <li key={i} data-status={f.status}>
            <strong>{f.name}</strong>
            {f.memo ? <span className="chat-fmt__memo"> — {f.memo}</span> : null}
            {f.status === "missing" ? <span className="chat-fmt__memo"> · {t("search.chat_fmt_places_missing")}</span> : null}
            {f.status === "pending" ? <span className="chat-fmt__memo"> · …</span> : null}
          </li>
        ))}
      </ul>
      {points.length ? (
        <Suspense fallback={null}>
          <LazyChatPlacesMap points={points} />
        </Suspense>
      ) : null}
    </Frame>
  );
}

// ── 4. dates ──────────────────────────────────────────────────────────────────
function DatesBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const rows = useMemo(() => parseDatesBlock(code), [code]);
  useFallbackReport(!rows, "dates");
  const run = useChipRun(`dates\t${code}`);
  if (!rows) return <>{fallback}</>;
  // 한 관문(createScheduleFromChat) — 열린 노트가 없으면 받은편지함 새 메모 하나에 모든 줄을 단다(2번째 줄부터 그 메모에).
  const addAll = async (): Promise<Undo | null> => {
    const done: ScheduleDone[] = [];
    const undoAll = async () => {
      if (done[0]?.newNote) await undoSchedule(done[0]); // 메모째 — 날짜는 같이 사라진다.
      else for (const d of done) await undoSchedule(d);
    };
    try {
      for (const r of rows) {
        done.push(
          await createScheduleFromChat(
            {
              title: r.title ?? t("search.chat_sched_default_title"),
              year: r.year,
              month: r.month,
              day: r.day,
              startTime: r.startTime,
              endTime: r.endTime,
              rrule: r.rrule,
              remind: !!r.remind,
              kind: "event",
            },
            { noteId: done[0]?.noteId },
          ),
        );
      }
    } catch (e) {
      // 일부만 들어간 채 남기지 않는다 — 못 지운 건 기록하고 계속 지운다.
      if (done[0]?.newNote) {
        try {
          await undoSchedule(done[0]);
        } catch (err) {
          reportFallback("chat", "dates_rollback_failed", String((err as { message?: string })?.message ?? err).slice(0, 80));
        }
      } else {
        await removeAll("note_date_remove", done.flatMap((d) => (d.dateId ? [d.dateId] : [])));
        useNotesStore.getState().bumpAttachmentRevision();
      }
      throw e;
    }
    emitNotice(t("search.chat_fmt_dates_added", { n: done.length }));
    return undoAll;
  };
  return (
    <Frame
      kind="dates"
      chips={<RunChip id="chat-fmt-dates-add" icon={<IconCalendar size={12} strokeWidth={1.8} aria-hidden />} label={t("search.chat_fmt_dates_add")} run={run} act={addAll} />}
    >
      <div className="chat-fmt__dates">
        {rows.map((r, i) => (
          <span key={i} className="pet-chip" data-testid="chat-fmt-date">
            {`${r.year}-${String(r.month).padStart(2, "0")}-${String(r.day).padStart(2, "0")}`}
            {r.startTime ? ` ${r.startTime}${r.endTime ? `–${r.endTime}` : ""}` : ""}
            {r.rrule ? ` · ${recurrenceText(r.rrule) ?? ""}` : ""}
            {r.title ? ` · ${r.title}` : ""}
          </span>
        ))}
      </div>
    </Frame>
  );
}

/** 코드 블록 이름이 양식이면 그 화면, 아니면(또는 깨졌으면) `fallback`(코드 블록 그대로). */
export function FormatBlock({ lang, code, fallback }: { lang: FormatLang; code: string; fallback: ReactNode }) {
  if (lang === "diagram") return <DiagramBlock code={code} fallback={fallback} />;
  if (lang === "places") return <PlacesBlock code={code} fallback={fallback} />;
  return <DatesBlock code={code} fallback={fallback} />;
}

/** 깨진 양식 블록은 코드 블록으로 남기되 한 번 기록한다(함정 11). 같은 마운트에서 반복하지 않는다. */
function useFallbackReport(broken: boolean, kind: string) {
  const done = useRef(false);
  useEffect(() => {
    if (broken && !done.current) {
      done.current = true;
      reportFallback("chat", "format_invalid", kind);
    }
  }, [broken, kind]);
}

// ── 3·5. 표 · 체크리스트 (일반 마크다운에 칩만 단다) ────────────────────────────────
export function TableWithChip({ matrix, children }: { matrix: string[][]; children: ReactNode }) {
  const m = tableToMatrix(matrix);
  const run = useChipRun(`table\t${JSON.stringify(matrix)}`);
  return (
    <div className="chat-fmt" data-fmt="table" data-testid="chat-fmt-table">
      <div className="chat-fmt__scroll">
        <table>
          <tbody>{children}</tbody>
        </table>
      </div>
      {m ? (
        <div className="chat-msg__chips">
          <RunChip
            id="chat-fmt-table-sheet"
            icon={<IconTable size={12} strokeWidth={1.8} aria-hidden />}
            label={t("search.chat_fmt_table_sheet")}
            run={run}
            act={async () => {
              const { doc, truncated } = sheetFromMatrix(m);
              const undo = await addSection(t("presets.sheet_name"), serializeSheet(doc), "sheet");
              if (undo && truncated) emitNotice(t("search.chat_fmt_table_truncated"));
              return undo;
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

export function ChecklistWithChip({ items, children }: { items: { text: string; checked: boolean }[]; children: ReactNode }) {
  const run = useChipRun(`checklist\t${JSON.stringify(items)}`);
  const make = async (): Promise<Undo | null> => {
    const lines = items.map((i) => `- [${i.checked ? "x" : " "}] ${i.text}`);
    if (!lines.length) return null;
    const created = await call<{ note_id: string; title: string }>("pet_note_create", { text: lines.join("\n"), title: t("search.chat_fmt_todo_title") });
    emitNotice(t("search.chat_fmt_todo_made", { title: created.title }));
    return async () => {
      await call("note_delete", { id: created.note_id }); // 소프트 삭제 — 휴지통에서 복구된다.
    };
  };
  return (
    <div className="chat-fmt" data-fmt="checklist" data-testid="chat-fmt-checklist">
      <ul data-type="taskList">{children}</ul>
      <div className="chat-msg__chips">
        <RunChip id="chat-fmt-todo-note" icon={<IconCheck size={12} strokeWidth={1.8} aria-hidden />} label={t("search.chat_fmt_todo_note")} disabled={!items.length} run={run} act={make} />
      </div>
    </div>
  );
}
