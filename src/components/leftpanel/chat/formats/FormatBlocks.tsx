import { createContext, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { call, callSilent, emitNotice } from "../../../../lib/invoke";
import { folderDisplayName } from "../../../../lib/folderScope";
import { reportFallback } from "../../../../lib/diag";
import { t } from "../../../../i18n/t";
import { useSettingsStore } from "../../../../stores/settings";
import { displayTitle, useNotesStore } from "../../../../stores/notes";
import { useTaxonomyStore } from "../../../../stores/taxonomy";
import { statusLabel } from "../../../../lib/status";
import { MdCell } from "../chatMdRender";
import { ChatTurnContext, sameNotes, viewNoteIds } from "./turnContext";
import { insertAiSection } from "../../../../lib/aiSectionBridge";
import { serializeMap } from "../../../diagram/model";
import { DiagramStaticSvg, narrowerDir } from "../../../diagram/staticSvg";
import { LazyChatPlacesMap } from "../../../../lazySurfaces";
import { IconCalendar, IconCheck, IconMapPin, IconNote, IconTable } from "../../../icons";
import { ChatCard, DoneState } from "../ChatCard";
import { sheetFromMatrix } from "../../../../lib/sheet/fromMatrix";
import { serializeSheet } from "../../../../lib/sheet/types";
import { nextWaypointPosition } from "../../../attachments/regionDisplay";
import type { GeocodeResult, NoteRegion, NoteSummary } from "../../../../lib/commands.gen";
import { createScheduleFromChat, recurrenceText, undoSchedule, type ScheduleDone } from "../../../../lib/chatSchedule";
import {
  MAX_COMPARE_ITEMS,
  compareToMatrix,
  parseDatesBlock,
  parseDiagramBlock,
  parseNotesBlock,
  parsePlacesBlock,
  readCompareBlock,
  resolveNoteRefs,
  tableToMatrix,
  type CompareItem,
  type FormatLang,
  type PlaceRow,
  tableNoteKey,
  tableNotes,
} from "./parse";
import { chatNoteRow } from "../noteRow";
import { ViewActions } from "../ViewFoot";
import { NoteDiff } from "../NoteDiff";
import { AskNote, AskText } from "../AskIcon";
import "../chatBlocks.css";
import { pad2 } from "../../../../lib/dateUtils";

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
    <button type="button" className="chip-btn" data-testid={id} disabled={disabled} aria-label={label} title={title ?? label} onClick={onClick}>
      {icon}
      {label}
    </button>
  );
}

/** 쓰는 칩 — 끝나면 같은 자리에서 "추가됨 · 되돌리기"로 바뀌고, 진행 중엔 비활성. */
function RunChip({ id, label, icon, disabled, run, act }: { id: string; label: string; icon?: ReactNode; disabled?: boolean; run: ReturnType<typeof useChipRun>; act: () => Promise<Undo | null> }) {
  if (run.state === "done") return <DoneState id={id} onUndo={() => void run.undo()} />;
  return <FormatChip id={id} icon={icon} label={label} disabled={disabled || run.state === "busy"} onClick={() => void run.run(act)} />;
}

function Frame({ kind, children, chips }: { kind: string; children: ReactNode; chips?: ReactNode }) {
  return (
    <ChatCard kind={kind} testId={`chat-fmt-${kind}`} foot={chips}>
      {children}
    </ChatCard>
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
        <DiagramStaticSvg model={narrowerDir(model)} fit minScale={0.8} />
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
      <ul className="chat-rows chat-rows--wide2" data-testid="chat-fmt-places-list">
        {found.map((f, i) => (
          <li key={i} className="chat-row chat-askable" data-chat-ask="" data-status={f.status}>
            <span className="chat-row__title">{folderDisplayName(f)}</span>
            <span className="chat-row__meta">
              {[f.memo, f.status === "missing" ? t("search.chat_fmt_places_missing") : f.status === "pending" ? "…" : ""].filter(Boolean).join(" · ")}
            </span>
            <AskText name={folderDisplayName(f)} text={[folderDisplayName(f), f.memo].filter(Boolean).join(" | ")} />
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
      <ul className="chat-rows chat-rows--when">
        {rows.map((r, i) => (
          <li key={i} className="chat-row chat-row--when chat-askable" data-chat-ask="" data-testid="chat-fmt-date">
            <span className="chat-row__when">
              {`${r.year}-${pad2(r.month)}-${pad2(r.day)}`}
              {r.startTime ? ` ${r.startTime}${r.endTime ? `–${r.endTime}` : ""}` : ""}
            </span>
            <span className="chat-row__title">{r.title ?? ""}</span>
            <span className="chat-row__meta">{[r.rrule ? recurrenceText(r.rrule) : "", r.remind ? t("search.chat_fmt_dates_remind") : ""].filter(Boolean).join(" · ")}</span>
            <AskText
              name={r.title || t("search.chat_sched_default_title")}
              text={[`${r.year}-${pad2(r.month)}-${pad2(r.day)}${r.startTime ? ` ${r.startTime}${r.endTime ? `–${r.endTime}` : ""}` : ""}`, r.title, r.rrule ? recurrenceText(r.rrule) : ""].filter(Boolean).join(" | ")}
            />
          </li>
        ))}
      </ul>
    </Frame>
  );
}

// ── 6. compare (chat-answer-ui W1·W5) ────────────────────────────────────────
/** 항목을 나란히(2항목) 또는 쌓아서 — 표보다 좁은 폭에서 읽힌다. 순위는 순서(모델이 번호를 붙이면 그대로). 6개를 넘으면 접고 알린다. */
function CompareBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const block = useMemo(() => readCompareBlock(code), [code]);
  useFallbackReport(!block, "compare");
  const matrix = useMemo(
    () => (block ? compareToMatrix(block.items, { pro: t("search.chat_fmt_compare_pro"), con: t("search.chat_fmt_compare_con") }) : null),
    [block],
  );
  const run = useChipRun(`compare\t${code}`);
  const [all, setAll] = useState(false);
  // 머리가 이번 턴 근거의 노트를 가리키면(노트 블록과 같은 짚기) 앱이 그 노트로 그린다 — 근거에 없는 이름은 글자 그대로(W8).
  const turn = useContext(ChatTurnContext);
  const refs = useMemo(() => block?.items.map((it) => resolveNoteRefs([{ line: it.name }], turn.notes).notes[0]?.id ?? null) ?? [], [block, turn.notes]);
  const found = useNoteSummaries(refs.filter((x): x is string => !!x));
  const { onNotesShown } = turn;
  useLayoutEffect(() => (found?.size ? onNotesShown?.([...found.keys()]) : undefined), [found, onNotesShown]);
  const [diff, setDiff] = useState(false);
  if (!block) return <>{fallback}</>;
  const extra = block.items.length - MAX_COMPARE_ITEMS;
  const heads = refs.map((id) => (id ? (found?.get(id) ?? null) : null));
  const pair = heads.length === 2 && heads[0] && heads[1] && heads[0].id !== heads[1].id ? ([heads[0].id, heads[1].id] as const) : null;
  return (
    <Frame
      kind="compare"
      chips={
        <>
          {pair ? <DiffToggle open={diff} onToggle={() => setDiff((v) => !v)} /> : null}
          {matrix ? <SheetChip matrix={matrix} run={run} /> : null}
        </>
      }
    >
      {block.intro ? (
        <div className="chat-card__lead-line" data-testid="chat-fmt-compare-intro">
          <MdCell text={block.intro} />
        </div>
      ) : null}
      <CompareGrid items={all ? block.items : block.items.slice(0, MAX_COMPARE_ITEMS)} heads={heads} onOpenNote={turn.onOpenNote} />
      {extra > 0 ? (
        <button type="button" className="chat-card__more chat-card__more--row" data-testid="chat-fmt-compare-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? t("search.chat_write_less") : t("search.chat_fmt_compare_more", { n: extra })}
        </button>
      ) : null}
      {pair && diff ? <NoteDiff a={pair[0]} b={pair[1]} /> : null}
    </Frame>
  );
}

/**
 * 항목 × 줄 격자. 항목마다 **같은 줄 순서**(이름·요약·속성 합집합·장점·단점)로 칸을 만들어, 나란히 놓일 때(subgrid) 같은 속성이 같은
 * 높이에 온다. 좁으면 항목을 쌓는다 — 배치는 전부 chat.css 의 컨테이너 쿼리가 정하고 여기는 순서만 지킨다.
 */
/** 비교 항목 하나를 글로 — 이어 묻기 칩에 실린다. */
function compareItemText(it: CompareItem): string {
  return [it.name, it.summary, ...it.attrs.map((a) => `${a.key}: ${a.value}`), ...it.pros.map((x) => `+ ${x}`), ...it.cons.map((x) => `- ${x}`)].filter(Boolean).join("\n");
}

function CompareGrid({ items, heads, onOpenNote }: { items: CompareItem[]; heads: (NoteSummary | null)[]; onOpenNote?: (id: string) => void }) {
  const folders = useNotesStore((s) => s.folders);
  const keys = [...new Set(items.flatMap((i) => i.attrs.map((a) => a.key)))];
  const has = { sum: items.some((i) => i.summary), pro: items.some((i) => i.pros.length), con: items.some((i) => i.cons.length) };
  const rows = 1 + keys.length + Number(has.sum) + Number(has.pro) + Number(has.con);
  const lite = items.length > 2 && rows === 2 && keys.length === 1;
  const signs = (list: string[], kind: "pro" | "con") => (
    <ul className="chat-cmp__pc" data-empty={!list.length || undefined}>
      {list.length ? null : <li>–</li>}
      {list.map((x, j) => (
        <li key={j} data-pc={kind}>
          <span role="img" aria-label={t(`search.chat_fmt_compare_${kind}`)}>{kind === "pro" ? "+" : "−"}</span> <MdCell text={x} />
        </li>
      ))}
    </ul>
  );
  return (
    <ol className="chat-cmp chat-reveal" data-n={lite ? "lite" : Math.min(items.length, 5)} style={{ "--rows": rows } as CSSProperties}>
      {items.map((it, i) => (
        <li key={i} className="chat-cmp__item chat-askable" data-chat-ask="" style={{ "--i": i } as CSSProperties} data-testid="chat-fmt-compare-item">
          <div className="chat-cmp__name">
            {heads[i] ? (
              <button type="button" className="chat-cmp__note" data-testid="chat-cmp-note" {...chatNoteRow(heads[i].id, heads[i].title, (id) => onOpenNote?.(id))}>
                <span>{displayTitle(heads[i].title)}</span>
                <span className="chat-row__meta">{[folderDisplayName(folders.find((f) => f.id === heads[i]?.folder_id)), dateLabel(heads[i])].filter(Boolean).join(" · ")}</span>
              </button>
            ) : (
              <MdCell text={it.name} />
            )}
          </div>
          <div className="chat-cmp__body">
          {has.sum ? (
            <div className="chat-cmp__sum" data-empty={!it.summary || undefined}>
              {it.summary ? <MdCell text={it.summary} /> : "–"}
            </div>
          ) : null}
          {keys.map((k) => {
            const vals = it.attrs.filter((a) => a.key === k).map((a) => a.value);
            return (
              <dl key={k} className="chat-cmp__cell" data-empty={!vals.length || undefined}>
                <dt>
                  <MdCell text={k} />
                </dt>
                <dd>{vals.length ? <MdCell text={vals.join("; ")} /> : "–"}</dd>
              </dl>
            );
          })}
          {has.pro ? signs(it.pros, "pro") : null}
          {has.con ? signs(it.cons, "con") : null}
          </div>
          {heads[i] ? <AskNote id={heads[i].id} title={heads[i].title} /> : <AskText name={it.name} text={compareItemText(it)} />}
        </li>
      ))}
    </ol>
  );
}

/** 노트 요약을 트리 캐시에서(없으면 조회해) — 노트 블록·노트 비교가 같이 쓴다. null = 아직. */
function useNoteSummaries(list: string[]): Map<string, NoteSummary> | null {
  const [found, setFound] = useState<Map<string, NoteSummary> | null>(null);
  const ids = list.join("\n");
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    void useNotesStore
      .getState()
      .ensureNoteSummaries(ids.split("\n"))
      .then((m) => alive && setFound(m));
    return () => {
      alive = false;
    };
  }, [ids]);
  return found;
}

// ── 7. notes (chat-answer-ui W2) ─────────────────────────────────────────────
function dateLabel(n: NoteSummary): string {
  if (!n.year) return "";
  return n.month ? (n.day ? `${n.year}-${pad2(n.month)}-${pad2(n.day)}` : `${n.year}-${pad2(n.month)}`) : String(n.year);
}

/**
 * 살아있는 노트 카드 — 모델은 id(또는 근거에 나온 제목)만 쓰고, 제목·폴더·상태·날짜는 앱이 트리 캐시에서 채운다(A2UI 의 바인딩).
 * 이번 턴 근거 밖의 줄은 버리고 기록한다. 하나도 안 남으면 코드 블록 그대로(읽을 수 있다).
 */
function NotesBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const turn = useContext(ChatTurnContext);
  const resolved = useMemo(() => {
    const rows = parseNotesBlock(code);
    return rows ? resolveNoteRefs(rows, turn.notes) : null;
  }, [code, turn.notes]);
  const empty = !resolved?.notes.length;
  useFallbackReport(empty, "notes");
  const dropped = resolved && !empty ? resolved.dropped : 0;
  useEffect(() => {
    if (dropped) reportFallback("chat", "note_ref_dropped", String(dropped));
  }, [dropped]);
  const found = useNoteSummaries(resolved?.notes.map((n) => n.id) ?? []);
  // 카드로 **열 수 있게** 보인 노트만 알린다 — 근거 카드가 같은 노트를 또 보이지 않게(W5). 못 찾은 노트의 근거는 남는다.
  const { onNotesShown } = turn;
  useLayoutEffect(() => (found?.size ? onNotesShown?.([...found.keys()], true) : undefined), [found, onNotesShown]);
  const folders = useNotesStore((s) => s.folders);
  const statuses = useTaxonomyStore((s) => s.statuses);
  if (empty) return <>{fallback}</>;
  const view = found ? turn.views?.find((v) => sameNotes(viewNoteIds(v), [...found.keys()])) : undefined;
  return (
    <Frame kind="notes" chips={view ? <ViewActions view={view} /> : undefined}>
      <ul className="chat-rows chat-rows--wide2 chat-reveal">
        {resolved!.notes.map((r, i) => {
          const n = found?.get(r.id);
          const gone = found && !n;
          const meta = n ? [folderDisplayName(folders.find((f) => f.id === n.folder_id)), n.status ? statusLabel(n.status, statuses) : "", dateLabel(n)].filter(Boolean).join(" · ") : "";
          return (
            <li key={r.id} className="chat-askable" data-chat-ask="" style={{ "--i": i } as CSSProperties}>
              <button type="button" className="chat-row" data-testid="chat-fmt-note" disabled={!!gone} {...chatNoteRow(r.id, n?.title ?? "", (id) => turn.onOpenNote?.(id))}>
                <span className="chat-row__title">{gone ? t("search.chat_fmt_note_gone") : displayTitle(n?.title ?? turn.notes.find((x) => x.id === r.id)?.title ?? "")}</span>
                {meta ? <span className="chat-row__meta">{meta}</span> : null}
                {r.memo ? <span className="chat-row__sub">{r.memo}</span> : null}
              </button>
              {gone ? null : <AskNote id={r.id} title={n?.title ?? ""} />}
            </li>
          );
        })}
      </ul>
    </Frame>
  );
}

/** 코드 블록 이름이 양식이면 그 화면, 아니면(또는 깨졌으면) `fallback`(코드 블록 그대로). */
export function FormatBlock({ lang, code, fallback }: { lang: FormatLang; code: string; fallback: ReactNode }) {
  if (lang === "diagram") return <DiagramBlock code={code} fallback={fallback} />;
  if (lang === "places") return <PlacesBlock code={code} fallback={fallback} />;
  if (lang === "compare") return <CompareBlock code={code} fallback={fallback} />;
  if (lang === "notes") return <NotesBlock code={code} fallback={fallback} />;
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
/** [시트로] — 표와 비교 블록이 같은 경로(열린 노트에 시트 섹션)를 쓴다. */
function SheetChip({ matrix, run }: { matrix: string[][]; run: ReturnType<typeof useChipRun> }) {
  return (
    <RunChip
      id="chat-fmt-table-sheet"
      icon={<IconTable size={12} strokeWidth={1.8} aria-hidden />}
      label={t("search.chat_fmt_table_sheet")}
      run={run}
      act={async () => {
        const { doc, truncated } = sheetFromMatrix(matrix);
        const undo = await addSection(t("presets.sheet_name"), serializeSheet(doc), "sheet");
        if (undo && truncated) emitNotice(t("search.chat_fmt_table_truncated"));
        return undo;
      }}
    />
  );
}

export function TableWithChip({ matrix, children }: { matrix: string[][]; children: ReactNode }) {
  const m = tableToMatrix(matrix);
  const run = useChipRun(`table\t${JSON.stringify(matrix)}`);
  // 머리(또는 첫 열)가 이번 턴 근거의 노트 둘 이상이면 비교 블록과 똑같이 다룬다(W9).
  const turn = useContext(ChatTurnContext);
  const named = useMemo(() => tableNotes(matrix, turn.notes), [matrix, turn.notes]);
  const ids = named ? [...named.values()].map((n) => n.id) : [];
  const found = useNoteSummaries(ids);
  const { onNotesShown } = turn;
  useLayoutEffect(() => (found?.size ? onNotesShown?.([...found.keys()]) : undefined), [found, onNotesShown]);
  const cells = useMemo(() => {
    const out = new Map<string, NoteSummary>();
    for (const [k, n] of named ?? []) {
      const s = found?.get(n.id);
      if (s) out.set(k, s);
    }
    return { notes: out, onOpenNote: turn.onOpenNote };
  }, [named, found, turn.onOpenNote]);
  const pair = cells.notes.size === 2 ? [...cells.notes.values()].map((n) => n.id) : null;
  const [diff, setDiff] = useState(false);
  return (
    <TableNotesContext.Provider value={cells}>
      <Frame
        kind="table"
        chips={
          <>
            {pair ? <DiffToggle open={diff} onToggle={() => setDiff((v) => !v)} /> : null}
            {m ? <SheetChip matrix={m} run={run} /> : null}
          </>
        }
      >
        <div className="chat-fmt__scroll">
          <table>
            <tbody>{children}</tbody>
          </table>
        </div>
        {pair && diff ? <NoteDiff a={pair[0]} b={pair[1]} /> : null}
      </Frame>
    </TableNotesContext.Provider>
  );
}

const TableNotesContext = createContext<{ notes: Map<string, NoteSummary>; onOpenNote?: (id: string) => void }>({ notes: new Map() });

/** 표 칸 — 노트를 가리키면 그 노트로(열기·끌기·이어 묻기), 아니면 쓰인 그대로. */
export function TableCell({ head, text, children, ...span }: { head: boolean; text: string; colSpan?: number; rowSpan?: number; children?: ReactNode }) {
  const { notes, onOpenNote } = useContext(TableNotesContext);
  const n = notes.get(tableNoteKey(text));
  const Tag = head ? "th" : "td";
  if (!n) return <Tag {...span}>{children}</Tag>;
  return (
    <Tag {...span} className="chat-askable" data-chat-ask="">
      <button type="button" className="chat-cmp__note" data-testid="chat-table-note" {...chatNoteRow(n.id, n.title, (id) => onOpenNote?.(id))}>
        <span>{displayTitle(n.title)}</span>
      </button>
      <AskNote id={n.id} title={n.title} />
    </Tag>
  );
}

function DiffToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="chip-btn" data-testid="chat-cmp-diff" aria-expanded={open} onClick={onToggle}>
      {t(open ? "search.chat_cmp_diff_hide" : "search.chat_cmp_diff")}
    </button>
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
    <Frame
      kind="checklist"
      chips={<RunChip id="chat-fmt-todo-note" icon={<IconCheck size={12} strokeWidth={1.8} aria-hidden />} label={t("search.chat_fmt_todo_note")} disabled={!items.length} run={run} act={make} />}
    >
      <ul data-type="taskList" className="chat-fmt__todo">{children}</ul>
    </Frame>
  );
}
