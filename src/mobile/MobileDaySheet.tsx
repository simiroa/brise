import "../styles/mobileTimeline.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { dayAfter, useDayItems, useNow } from "../briefing/hooks/useBriefingData";
import { bumpScheduleVersion } from "../briefing/scheduleVersion";
import { dayLabel } from "../components/home/dateFmt";
import { TimeField } from "../components/TimeField";
import {
  axisContentPx,
  clampStoredEndMin,
  DAY_MIN,
  DEFAULT_SCROLL_HOUR,
  formatHhmm,
  hourLabelStep,
  MIN_SLOT_MIN,
  nowLineTop,
  parseHhmm,
  planTimedDay,
  SNAP_MIN,
  snapStartMin,
  tickIntervalMinFor,
  type TimedEvent,
} from "../components/home/calendarLayout";
import { commitDateRow, removeDateRow } from "../components/home/calendar/dateWrite";
import { t } from "../i18n/t";
import type { BriefingBlockCreateOutput, CalendarItem } from "../lib/commands.gen";
import { isoLocal, pad2 } from "../lib/dateUtils";
import { call } from "../lib/invoke";
import { displayTitleOf } from "../lib/noteTitle";
import { showUndoToast } from "../lib/undo";
import { useSettingsStore } from "../stores/settings";
import { MobileModal } from "./MobileModal";
import { useBackClosable } from "./useBackClosable";
import { useHorizontalSwipe } from "./useHorizontalSwipe";

export const DEFAULT_MOBILE_HOUR_H = 52;
export const MIN_MOBILE_HOUR_H = 24;
export const MAX_MOBILE_HOUR_H = 180;
const LONG_PRESS_MS = 350;
const MOVE_CANCEL_PX = 10;
const AXIS_LEFT_PX = 56;

export function clampMobileHourH(px: number): number {
  return Math.max(MIN_MOBILE_HOUR_H, Math.min(MAX_MOBILE_HOUR_H, Math.round(px)));
}

export function pinchScaleHourH(startH: number, startDist: number, currDist: number): number {
  if (startDist <= 0 || currDist <= 0) return startH;
  return clampMobileHourH(startH * (currDist / startDist));
}

function snapFloorMin(rawMin: number): number {
  return Math.max(0, Math.min(DAY_MIN - SNAP_MIN, Math.floor(rawMin / SNAP_MIN) * SNAP_MIN));
}

function touchDist(a: Touch, b: Touch): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

type GestureState =
  | { kind: "create"; startMin: number; endMin: number; anchorMin: number }
  | { kind: "move"; ev: TimedEvent; origStartMin: number; durationMin: number; startMin: number; moved: boolean }
  | { kind: "resize"; edge: "top" | "bottom"; ev: TimedEvent; startMin: number; endMin: number; origStartMin: number; origEndMin: number }
  | { kind: "place-allday"; item: CalendarItem; startMin: number; durationMin: number; overCanvas: boolean };

interface DraftModalState {
  title: string;
  memo: string;
  startTime: string;
  endTime: string;
}

interface EditModalState {
  item: CalendarItem;
  title: string;
  startTime: string;
  endTime: string;
}

/**
 * 전체 화면 모바일 타임라인 페이지 (목업·모바일 터치 전용 재설계).
 * - 상단 ← 뒤로가기 + `useBackClosable` 하드웨어 뒤로가기
 * - 두 손가락 핀치 확대/축소 + −/맞춤/+ 도구 줄 + 헤더 좌우 스와이프 날짜 이동
 * - 빈 시간 길게 눌러(350ms + 드래그) 새 일정 만들기
 * - 일정 탭(노트 열기) / 길게 눌러 드래그 이동 / 길게 누른 뒤 떼면 편집·삭제 모달 / 하단 손잡이 길이 조절
 */
export function MobileDaySheet({
  day,
  autoDraft = false,
  onChangeDay,
  onOpenNote,
  onClose,
  onAfterWrite,
}: {
  day: string;
  autoDraft?: boolean;
  onChangeDay: (nextDay: string) => void;
  onOpenNote: (noteId: string) => void;
  onClose: () => void;
  onAfterWrite?: () => void;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const now = useNow(60_000);
  const todayIso = isoLocal(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  useBackClosable(true, onClose);

  const { status: dayStatus, data } = useDayItems(day);
  const items = data?.items ?? [];
  const routines = data?.routines ?? [];

  const [hourRowH, setHourRowH] = useState(DEFAULT_MOBILE_HOUR_H);
  const hourRowHRef = useRef(hourRowH);
  hourRowHRef.current = hourRowH;

  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const pendingZoomFix = useRef<{ pinnedMin: number; cursorY: number } | null>(null);
  const autoScrolledDayRef = useRef<string | null>(null);

  const [gesture, setGesture] = useState<GestureState | null>(null);
  const gestureRef = useRef<GestureState | null>(null);
  gestureRef.current = gesture;
  const setGestureSync = (next: GestureState | null) => {
    gestureRef.current = next;
    setGesture(next);
  };

  const [draftModal, setDraftModal] = useState<DraftModalState | null>(null);
  const [editModal, setEditModal] = useState<EditModalState | null>(null);
  const [busy, setBusy] = useState(false);

  const longPressTimerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressResetTimerRef = useRef<number | null>(null);
  const draftedOnce = useRef(false);
  const headerSwipe = useHorizontalSwipe((step) => onChangeDay(dayAfter(day, step)));

  const scheduleSuppressReset = () => {
    if (suppressResetTimerRef.current !== null) window.clearTimeout(suppressResetTimerRef.current);
    suppressResetTimerRef.current = window.setTimeout(() => {
      suppressResetTimerRef.current = null;
      suppressClickRef.current = false;
    }, 60);
  };

  const plan = useMemo(() => planTimedDay(items, day, hourRowH), [items, day, hourRowH]);
  const pxPerMin = hourRowH / 60;
  const contentPx = axisContentPx(hourRowH, DAY_MIN, 1);
  const tickStep = tickIntervalMinFor(hourRowH);
  const hourStep = hourLabelStep(hourRowH, 16);
  const nowTop = nowLineTop(day, todayIso, nowMin, hourRowH);

  // autoDraft 진입 시 기본 시간대 생성 모달 즉시 오픈
  useEffect(() => {
    if (!autoDraft || draftedOnce.current) return;
    draftedOnce.current = true;
    const baseHour = day === todayIso ? Math.min(22, Math.max(8, now.getHours() + 1)) : DEFAULT_SCROLL_HOUR;
    setDraftModal({
      title: "",
      memo: "",
      startTime: formatHhmm(baseHour * 60),
      endTime: formatHhmm(Math.min(DAY_MIN - 1, baseHour * 60 + 60)),
    });
  }, [autoDraft, day, todayIso, now]);

  // 첫 진입·날짜 변경 시 지금 시각 또는 첫 일정으로 스크롤
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || autoScrolledDayRef.current === day) return;
    if (day !== todayIso && !(dayStatus === "ready" && data?.day === day)) return;
    autoScrolledDayRef.current = day;
    const targetMin =
      day === todayIso
        ? Math.max(0, nowMin - 90)
        : plan.timed.length > 0
          ? Math.max(0, plan.timed[0].startMin - 60)
          : DEFAULT_SCROLL_HOUR * 60;
    el.scrollTop = Math.round(targetMin * pxPerMin);
  }, [day, todayIso, dayStatus, data?.day, nowMin, plan.timed, pxPerMin]);

  // 확대/축소 후 커서·핀치 중심 시각을 같은 화면 높이에 고정
  useLayoutEffect(() => {
    const fix = pendingZoomFix.current;
    const el = scrollRef.current;
    if (!fix || !el) return;
    pendingZoomFix.current = null;
    el.scrollTop = Math.max(0, fix.pinnedMin * (hourRowH / 60) - fix.cursorY);
  }, [hourRowH]);

  const zoomAt = (nextH: number, anchorClientY?: number) => {
    const clamped = clampMobileHourH(nextH);
    if (clamped === hourRowHRef.current) return;
    const el = scrollRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const cursorY = anchorClientY !== undefined ? anchorClientY - rect.top : rect.height / 2;
      const pinnedMin = (el.scrollTop + cursorY) / (hourRowHRef.current / 60);
      pendingZoomFix.current = { pinnedMin, cursorY };
    }
    setHourRowH(clamped);
  };

  const toggleFitZoom = () => {
    const el = scrollRef.current;
    const viewH = el?.clientHeight || 600;
    const fitH = clampMobileHourH(Math.floor((viewH - 24) / 24));
    zoomAt(Math.abs(hourRowH - DEFAULT_MOBILE_HOUR_H) <= 4 ? fitH : DEFAULT_MOBILE_HOUR_H);
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  // 두 손가락 핀치 확대/축소 + Ctrl+Wheel 확대/축소
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let pinch: { startDist: number; startH: number; focalMin: number } | null = null;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        clearLongPress();
        setGestureSync(null);
        scheduleSuppressReset();
        const rect = el.getBoundingClientRect();
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const startH = hourRowHRef.current;
        pinch = {
          startDist: touchDist(e.touches[0], e.touches[1]),
          startH,
          focalMin: (el.scrollTop + (midY - rect.top)) / (startH / 60),
        };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (gestureRef.current && e.touches.length === 1) {
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (!pinch || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      const rect = el.getBoundingClientRect();
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const nextH = pinchScaleHourH(pinch.startH, pinch.startDist, touchDist(e.touches[0], e.touches[1]));
      pendingZoomFix.current = { pinnedMin: pinch.focalMin, cursorY: midY - rect.top };
      setHourRowH(nextH);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      zoomAt(hourRowHRef.current * factor, e.clientY);
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchEnd);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  useEffect(
    () => () => {
      clearLongPress();
      if (suppressResetTimerRef.current !== null) {
        window.clearTimeout(suppressResetTimerRef.current);
        suppressResetTimerRef.current = null;
      }
    },
    [],
  );

  const notifyChanged = () => {
    bumpScheduleVersion();
    onAfterWrite?.();
  };

  const yToMin = (clientY: number): number => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    return Math.max(0, Math.min(DAY_MIN, (clientY - rect.top) / pxPerMin));
  };

  // 빈 시간 칸 길게 눌러 생성(드래그로 길이 조절)
  const onCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement).closest(".mobile-day-event, button")) return;
    clearLongPress();
    const startX = e.clientX;
    const startY = e.clientY;
    pressOriginRef.current = { x: startX, y: startY, pointerId: e.pointerId };
    const startMin = snapFloorMin(yToMin(startY));
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      const endMin = Math.min(DAY_MIN, startMin + MIN_SLOT_MIN);
      setGestureSync({ kind: "create", startMin, endMin, anchorMin: startMin });
    }, LONG_PRESS_MS);
  };

  const onEventPointerDown = (ev: TimedEvent) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement).closest(".mobile-day-resize")) return;
    e.stopPropagation();
    clearLongPress();
    pressOriginRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      suppressClickRef.current = true;
      navigator.vibrate?.(15);
      const durationMin = Math.max(MIN_SLOT_MIN, ev.endMin - ev.startMin);
      setGestureSync({ kind: "move", ev, origStartMin: ev.startMin, durationMin, startMin: ev.startMin, moved: false });
    }, LONG_PRESS_MS);
  };

  const onAllDayPointerDown = (item: CalendarItem) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    clearLongPress();
    pressOriginRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    const durationMin = 60;
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      suppressClickRef.current = true;
      navigator.vibrate?.(15);
      const scrollRect = scrollRef.current?.getBoundingClientRect();
      const overCanvas = scrollRect ? e.clientY >= scrollRect.top : false;
      const startMin = Math.min(DAY_MIN - durationMin, snapFloorMin(yToMin(e.clientY)));
      setGestureSync({ kind: "place-allday", item, startMin: Math.max(0, startMin), durationMin, overCanvas });
    }, LONG_PRESS_MS);
  };

  const onPreGesturePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const origin = pressOriginRef.current;
    if (!gestureRef.current && origin && e.pointerId === origin.pointerId && longPressTimerRef.current !== null && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > MOVE_CANCEL_PX) {
      clearLongPress();
    }
  };

  const onResizePointerDown = (ev: TimedEvent, edge: "top" | "bottom") => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.stopPropagation();
    clearLongPress();
    suppressClickRef.current = true;
    pressOriginRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setGestureSync({ kind: "resize", edge, ev, startMin: ev.startMin, endMin: ev.endMin, origStartMin: ev.startMin, origEndMin: ev.endMin });
  };

  const applyGestureMove = (clientY: number) => {
    const origin = pressOriginRef.current;
    const cur = gestureRef.current;
    if (!cur) return;
    if (cur.kind === "create") {
      const m = snapFloorMin(yToMin(clientY)) + SNAP_MIN;
      const lo = Math.min(cur.anchorMin, m - SNAP_MIN);
      const hi = Math.max(cur.anchorMin + MIN_SLOT_MIN, m);
      setGestureSync({ ...cur, startMin: Math.max(0, lo), endMin: Math.min(DAY_MIN, hi) });
    } else if (cur.kind === "move" && origin) {
      const deltaPx = clientY - origin.y;
      const nextStart = snapStartMin(cur.origStartMin, deltaPx, cur.durationMin, hourRowHRef.current, cur.startMin);
      if (nextStart !== cur.startMin || Math.abs(deltaPx) >= 6) {
        setGestureSync({ ...cur, startMin: nextStart, moved: true });
      }
    } else if (cur.kind === "resize") {
      if (cur.edge === "bottom") {
        const rawEnd = Math.round(yToMin(clientY) / SNAP_MIN) * SNAP_MIN;
        const clampedEnd = Math.max(cur.startMin + SNAP_MIN, Math.min(DAY_MIN, rawEnd));
        if (clampedEnd !== cur.endMin) setGestureSync({ ...cur, endMin: clampedEnd });
      } else {
        const rawStart = Math.round(yToMin(clientY) / SNAP_MIN) * SNAP_MIN;
        const clampedStart = Math.max(0, Math.min(cur.endMin - SNAP_MIN, rawStart));
        if (clampedStart !== cur.startMin) setGestureSync({ ...cur, startMin: clampedStart });
      }
    } else if (cur.kind === "place-allday") {
      const scrollRect = scrollRef.current?.getBoundingClientRect();
      const overCanvas = scrollRect ? clientY >= scrollRect.top : true;
      const snapped = Math.max(0, Math.min(DAY_MIN - cur.durationMin, snapFloorMin(yToMin(clientY))));
      if (overCanvas !== cur.overCanvas || snapped !== cur.startMin) {
        setGestureSync({ ...cur, startMin: snapped, overCanvas });
      }
    }
  };

  const finishGesture = async () => {
    clearLongPress();
    pressOriginRef.current = null;
    const cur = gestureRef.current;
    if (!cur) return;
    setGestureSync(null);
    if (suppressClickRef.current) scheduleSuppressReset();

    if (cur.kind === "create") {
      setDraftModal({
        title: "",
        memo: "",
        startTime: formatHhmm(cur.startMin),
        endTime: formatHhmm(clampStoredEndMin(cur.endMin)),
      });
      return;
    }

    if (cur.kind === "move") {
      if (!cur.moved || cur.startMin === cur.origStartMin) {
        setEditModal({
          item: cur.ev.item,
          title: displayTitleOf(cur.ev.item.title),
          startTime: formatHhmm(cur.ev.startMin),
          endTime: formatHhmm(clampStoredEndMin(cur.ev.endMin)),
        });
        return;
      }
      const nextStart = formatHhmm(cur.startMin);
      const nextEnd = formatHhmm(clampStoredEndMin(cur.startMin + cur.durationMin));
      const ok = await commitDateRow(
        cur.ev.item.note_id,
        cur.ev.item.date_id,
        () => ({ start_time: nextStart, end_time: nextEnd }),
        t("mobile.timeline_event_moved", { time: nextStart }),
      );
      if (ok) notifyChanged();
      return;
    }

    if (cur.kind === "resize") {
      if (cur.edge === "bottom" && cur.endMin !== cur.origEndMin) {
        const nextEnd = formatHhmm(clampStoredEndMin(cur.endMin));
        const ok = await commitDateRow(
          cur.ev.item.note_id,
          cur.ev.item.date_id,
          () => ({ end_time: nextEnd }),
          t("mobile.timeline_event_resized", { time: nextEnd }),
        );
        if (ok) notifyChanged();
      } else if (cur.edge === "top" && cur.startMin !== cur.origStartMin) {
        const nextStart = formatHhmm(cur.startMin);
        const ok = await commitDateRow(
          cur.ev.item.note_id,
          cur.ev.item.date_id,
          () => ({ start_time: nextStart }),
          t("mobile.timeline_event_resized", { time: nextStart }),
        );
        if (ok) notifyChanged();
      }
      return;
    }

    if (cur.kind === "place-allday") {
      if (!cur.overCanvas) {
        setEditModal({
          item: cur.item,
          title: displayTitleOf(cur.item.title),
          startTime: "09:00",
          endTime: "10:00",
        });
        return;
      }
      const nextStart = formatHhmm(cur.startMin);
      const nextEnd = formatHhmm(clampStoredEndMin(cur.startMin + cur.durationMin));
      const ok = await commitDateRow(
        cur.item.note_id,
        cur.item.date_id,
        () => ({ start_time: nextStart, end_time: nextEnd }),
        t("mobile.timeline_event_moved", { time: nextStart }),
      );
      if (ok) notifyChanged();
    }
  };

  const gestureActive = gesture !== null;
  const moveRef = useRef(applyGestureMove);
  moveRef.current = applyGestureMove;
  const finishRef = useRef(finishGesture);
  finishRef.current = finishGesture;
  useEffect(() => {
    if (!gestureActive) return;
    const isTracked = (e: PointerEvent) => {
      const origin = pressOriginRef.current;
      if (!origin || !origin.pointerId || !e.pointerId) return true;
      return e.pointerId === origin.pointerId;
    };
    const onMove = (e: PointerEvent) => {
      if (isTracked(e)) moveRef.current(e.clientY);
    };
    const onUp = (e: PointerEvent) => {
      if (isTracked(e)) void finishRef.current();
    };
    const onCancel = (e: PointerEvent) => {
      if (!isTracked(e)) return;
      clearLongPress();
      pressOriginRef.current = null;
      setGestureSync(null);
      if (suppressClickRef.current) scheduleSuppressReset();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [gestureActive]);

  const submitDraft = async () => {
    if (!draftModal || busy) return;
    const title = draftModal.title.trim();
    const startMin = parseHhmm(draftModal.startTime);
    const endMin = parseHhmm(draftModal.endTime);
    if (!title || startMin === null || endMin === null || endMin <= startMin) return;
    setBusy(true);
    try {
      const res = await call<BriefingBlockCreateOutput>("briefing_block_create", {
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
        day,
        start_time: draftModal.startTime,
        end_time: draftModal.endTime,
        title,
        ...(draftModal.memo.trim() ? { memo: draftModal.memo.trim() } : {}),
      });
      setDraftModal(null);
      notifyChanged();
      showUndoToast(t("briefing.block_created", { title }), () => {
        void (async () => {
          try {
            await call("note_delete", { id: res.note_id });
            notifyChanged();
          } catch {
            // silent-ok: call() 이 이미 토스트·진단을 남긴다
          }
        })();
      });
    } catch {
      // silent-ok: call() 이 이미 토스트·진단을 남긴다
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editModal || busy) return;
    const startMin = parseHhmm(editModal.startTime);
    const endMin = parseHhmm(editModal.endTime);
    if (startMin === null || endMin === null || endMin <= startMin) return;
    setBusy(true);
    try {
      const ok = await commitDateRow(
        editModal.item.note_id,
        editModal.item.date_id,
        () => ({ start_time: editModal.startTime, end_time: editModal.endTime }),
        t("mobile.timeline_event_moved", { time: editModal.startTime }),
      );
      if (ok) {
        setEditModal(null);
        notifyChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  const deleteEditEvent = async () => {
    if (!editModal || busy) return;
    setBusy(true);
    try {
      const ok = await removeDateRow(editModal.item.note_id, editModal.item.date_id);
      if (ok) {
        setEditModal(null);
        notifyChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  const title = dayLabel(day, uiLang, { month: "long", day: "numeric", weekday: "short" });
  const ticks = useMemo(() => {
    const arr: number[] = [];
    for (let m = 0; m <= DAY_MIN; m += tickStep) arr.push(m);
    return arr;
  }, [tickStep]);
  const draftStartMin = draftModal ? parseHhmm(draftModal.startTime) : null;
  const draftEndMin = draftModal ? parseHhmm(draftModal.endTime) : null;
  const draftValid = Boolean(draftModal?.title.trim()) && draftStartMin !== null && draftEndMin !== null && draftEndMin > draftStartMin;
  const editStartMin = editModal ? parseHhmm(editModal.startTime) : null;
  const editEndMin = editModal ? parseHhmm(editModal.endTime) : null;
  const editValid = editStartMin !== null && editEndMin !== null && editEndMin > editStartMin;

  return (
    <section className="mobile-day-page" data-testid="mobile-day-sheet" aria-label={title}>
      <header className="mobile-head mobile-head--sub" {...headerSwipe}>
        <button type="button" className="mobile-iconbtn" data-testid="mobile-day-back" aria-label={t("mobile.back")} onClick={onClose}>
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 5-7 7 7 7" />
          </svg>
        </button>
        <div className="mobile-day-titlewrap">
          <button type="button" className="mobile-iconbtn" data-testid="mobile-day-prev" aria-label={t("briefing.day_prev")} onClick={() => onChangeDay(dayAfter(day, -1))}>
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 6l-6 6 6 6" />
            </svg>
          </button>
          <h1 className="mobile-day-title">{title}</h1>
          <button type="button" className="mobile-iconbtn" data-testid="mobile-day-next" aria-label={t("briefing.day_next")} onClick={() => onChangeDay(dayAfter(day, 1))}>
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>
        {day !== todayIso && (
          <button type="button" className="mobile-day-today-btn" onClick={() => onChangeDay(todayIso)}>
            {t("briefing.day_today")}
          </button>
        )}
        <button
          type="button"
          className="mobile-iconbtn"
          data-testid="mobile-day-add"
          aria-label={t("briefing.add")}
          onClick={() =>
            setDraftModal({
              title: "",
              memo: "",
              startTime: formatHhmm(DEFAULT_SCROLL_HOUR * 60),
              endTime: formatHhmm(DEFAULT_SCROLL_HOUR * 60 + 60),
            })
          }
        >
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </header>

      <div className="mobile-day-zoombar">
        <button type="button" className="mobile-day-zoom-btn" data-testid="mobile-day-zoom-out" aria-label={t("mobile.timeline_zoom_out")} onClick={() => zoomAt(hourRowH - 16)}>
          −
        </button>
        <button type="button" className="mobile-day-zoom-pill" data-testid="mobile-day-zoom-fit" onClick={toggleFitZoom}>
          {Math.round((hourRowH / DEFAULT_MOBILE_HOUR_H) * 100)}% · {t("mobile.timeline_zoom_fit")}
        </button>
        <button type="button" className="mobile-day-zoom-btn" data-testid="mobile-day-zoom-in" aria-label={t("mobile.timeline_zoom_in")} onClick={() => zoomAt(hourRowH + 20)}>
          +
        </button>
        <span className="mobile-day-hint">{t("mobile.timeline_hint")}</span>
      </div>

      {plan.allDay.length > 0 && (
        <div
          className="mobile-day-allday"
          data-testid="mobile-day-allday"
          onPointerMove={onPreGesturePointerMove}
          onContextMenu={(e) => e.preventDefault()}
        >
          <span className="mobile-day-allday-label">{t("mobile.timeline_all_day")}</span>
          {plan.allDay.map((it) => (
            <button
              key={it.date_id}
              type="button"
              className="mobile-chip"
              data-testid={`mobile-day-allday-${it.note_id}`}
              data-dragging={gesture?.kind === "place-allday" && gesture.item.date_id === it.date_id ? "true" : undefined}
              onPointerDown={onAllDayPointerDown(it)}
              onPointerUp={() => {
                if (!gestureRef.current) clearLongPress();
              }}
              onPointerCancel={() => {
                if (!gestureRef.current) clearLongPress();
              }}
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                onClose();
                onOpenNote(it.note_id);
              }}
            >
              {displayTitleOf(it.title)}
            </button>
          ))}
        </div>
      )}

      <div className="mobile-day-scroll" ref={scrollRef} data-gesture={gesture ? "true" : undefined} data-testid="mobile-day-scroll">
        <div
          ref={canvasRef}
          className="mobile-day-canvas"
          style={{ height: `${contentPx}px` }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onPreGesturePointerMove}
          onPointerUp={() => {
            if (!gestureRef.current) {
              clearLongPress();
              pressOriginRef.current = null;
            }
          }}
          onPointerCancel={() => {
            if (!gestureRef.current) {
              clearLongPress();
              pressOriginRef.current = null;
            }
          }}
        >
          {ticks.map((m) => {
            const isHour = m % 60 === 0;
            const hour = Math.floor(m / 60);
            const showLabel = (isHour && hour % hourStep === 0 && hour < 24) || !isHour;
            return (
              <div key={m} className="mobile-day-tick" data-minor={!isHour} data-zero={m === 0} style={{ top: `${Math.round(m * pxPerMin)}px` }}>
                {showLabel && <span className="mobile-day-tick-label">{isHour ? pad2(hour) : formatHhmm(m)}</span>}
              </div>
            );
          })}

          {routines.map((r) => {
            const s = parseHhmm(r.start_time);
            if (s === null) return null;
            const e = parseHhmm(r.end_time);
            const dur = e !== null && e > s ? e - s : 30;
            return (
              <div key={r.id} className="mobile-day-routine" style={{ top: `${s * pxPerMin}px`, height: `${Math.max(18, dur * pxPerMin)}px` }}>
                {`${r.start_time} ${r.title}`}
              </div>
            );
          })}

          {nowTop !== null && <div className="mobile-day-now" style={{ top: `${nowTop}px` }} />}

          {plan.timed.map((ev) => {
            const moving = gesture?.kind === "move" && gesture.ev.key === ev.key;
            const resizing = gesture?.kind === "resize" && gesture.ev.key === ev.key;
            const effStart = moving ? gesture.startMin : resizing ? gesture.startMin : ev.startMin;
            const effEnd = moving ? gesture.startMin + gesture.durationMin : resizing ? gesture.endMin : ev.endMin;
            const topPx = effStart * pxPerMin;
            const heightPx = Math.max(24, (effEnd - effStart) * pxPerMin);
            const leftPx = AXIS_LEFT_PX + ev.lane * 14;
            return (
              <div
                key={ev.key}
                role="button"
                tabIndex={0}
                className="mobile-day-event"
                data-testid={`mobile-day-event-${ev.item.note_id}`}
                data-dragging={moving || resizing || undefined}
                style={{ top: `${topPx}px`, height: `${heightPx}px`, left: `${leftPx}px` }}
                onPointerDown={onEventPointerDown(ev)}
                onClick={(e) => {
                  if (suppressClickRef.current || (e.target as HTMLElement).closest(".mobile-day-resize")) {
                    suppressClickRef.current = false;
                    return;
                  }
                  onClose();
                  onOpenNote(ev.item.note_id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onClose();
                    onOpenNote(ev.item.note_id);
                  }
                }}
              >
                <div className="mobile-day-resize mobile-day-resize--top" data-testid={`mobile-timeline-resize-top-${ev.item.note_id}`} onPointerDown={onResizePointerDown(ev, "top")} />
                <span className="mobile-day-event-time">{`${formatHhmm(effStart)}–${formatHhmm(effEnd)}`}</span>
                <span className="mobile-day-event-title">{displayTitleOf(ev.item.title)}</span>
                <div className="mobile-day-resize mobile-day-resize--bottom" data-testid={`mobile-timeline-resize-${ev.item.note_id}`} onPointerDown={onResizePointerDown(ev, "bottom")} />
              </div>
            );
          })}

          {gesture?.kind === "create" && (
            <div className="mobile-day-ghost" style={{ top: `${gesture.startMin * pxPerMin}px`, height: `${Math.max(24, (gesture.endMin - gesture.startMin) * pxPerMin)}px` }}>
              {`${formatHhmm(gesture.startMin)}–${formatHhmm(gesture.endMin)}`}
            </div>
          )}
          {gesture?.kind === "place-allday" && gesture.overCanvas && (
            <div className="mobile-day-ghost" style={{ top: `${gesture.startMin * pxPerMin}px`, height: `${Math.max(24, gesture.durationMin * pxPerMin)}px` }}>
              {`${displayTitleOf(gesture.item.title)} · ${formatHhmm(gesture.startMin)}–${formatHhmm(clampStoredEndMin(gesture.startMin + gesture.durationMin))}`}
            </div>
          )}
        </div>
      </div>

      {draftModal && (
        <MobileModal
          title={t("mobile.timeline_new_event")}
          onClose={() => !busy && setDraftModal(null)}
          footer={
            <>
              <button type="button" className="mobile-text-btn" disabled={busy} onClick={() => setDraftModal(null)}>
                {t("common.cancel")}
              </button>
              <button type="button" className="mobile-text-btn mobile-text-btn--accent" data-testid="mobile-timeline-draft-save" disabled={busy || !draftValid} onClick={() => void submitDraft()}>
                {t("mobile.save_button")}
              </button>
            </>
          }
        >
          <input
            className="mobile-modal-input"
            data-testid="mobile-timeline-draft-title"
            value={draftModal.title}
            placeholder={t("mobile.timeline_title_placeholder")}
            onChange={(e) => setDraftModal((cur) => (cur ? { ...cur, title: e.target.value } : cur))}
          />
          <div className="mobile-day-field-row">
            <label>{t("mobile.timeline_start_time")}</label>
            <TimeField immediate className="mobile-day-time-input" value={draftModal.startTime} ariaLabel={t("mobile.timeline_start_time")} onCommit={(v) => setDraftModal((cur) => (cur ? { ...cur, startTime: v } : cur))} />
          </div>
          <div className="mobile-day-field-row">
            <label>{t("mobile.timeline_end_time")}</label>
            <TimeField immediate className="mobile-day-time-input" value={draftModal.endTime} ariaLabel={t("mobile.timeline_end_time")} onCommit={(v) => setDraftModal((cur) => (cur ? { ...cur, endTime: v } : cur))} />
          </div>
          <input
            className="mobile-modal-input"
            value={draftModal.memo}
            placeholder={t("mobile.timeline_memo_placeholder")}
            onChange={(e) => setDraftModal((cur) => (cur ? { ...cur, memo: e.target.value } : cur))}
          />
        </MobileModal>
      )}

      {editModal && (
        <MobileModal
          title={editModal.title || t("mobile.timeline_event_actions")}
          onClose={() => !busy && setEditModal(null)}
          footer={
            <>
              <button type="button" className="mobile-text-btn mobile-text-btn--danger mobile-modal-footer-lead" data-testid="mobile-timeline-edit-delete" disabled={busy} onClick={() => void deleteEditEvent()}>
                {t("mobile.timeline_delete_event")}
              </button>
              <button
                type="button"
                className="mobile-text-btn"
                data-testid="mobile-timeline-edit-open"
                disabled={busy}
                onClick={() => {
                  const id = editModal.item.note_id;
                  setEditModal(null);
                  onClose();
                  onOpenNote(id);
                }}
              >
                {t("mobile.timeline_open_note")}
              </button>
              <button type="button" className="mobile-text-btn mobile-text-btn--accent" data-testid="mobile-timeline-edit-save" disabled={busy || !editValid} onClick={() => void saveEdit()}>
                {t("mobile.save_button")}
              </button>
            </>
          }
        >
          <div className="mobile-day-field-row">
            <label>{t("mobile.timeline_start_time")}</label>
            <TimeField immediate className="mobile-day-time-input" value={editModal.startTime} ariaLabel={t("mobile.timeline_start_time")} onCommit={(v) => setEditModal((cur) => (cur ? { ...cur, startTime: v } : cur))} />
          </div>
          <div className="mobile-day-field-row">
            <label>{t("mobile.timeline_end_time")}</label>
            <TimeField immediate className="mobile-day-time-input" value={editModal.endTime} ariaLabel={t("mobile.timeline_end_time")} onCommit={(v) => setEditModal((cur) => (cur ? { ...cur, endTime: v } : cur))} />
          </div>
        </MobileModal>
      )}
    </section>
  );
}
