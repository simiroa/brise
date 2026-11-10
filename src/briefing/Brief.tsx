/**
 * 브리프(Brief) 컴포넌트 — PLAN-2026-11-08-brief-tab W1.
 *
 * 브리핑 본문을 독립 컴포넌트로 분리해 독립 창(BriefingWindowApp)·대시보드 탭(W2)·폰(W8)에서
 * 같은 본문을 호스팅할 수 있도록 한다.
 *
 * 호스트 주입점(host: "window" | "tab" | "mobile"):
 *   ⓐ listenDataReplaced: window 호스트만 등록(tab 은 App.tsx 에 이미 있어 중복 방지)
 *   ⓑ 노트 열기: 호스트가 `onOpenNote` 를 주입한다(tab = 노트 스토어로 직접, mobile = 라우팅). 카드·축·인용은 직접 부르지 않고
 *      컨텍스트(`openNote.ts` 의 useOpenNote)로 받는다. 주입이 없으면 본 창으로 요청(emit) — window 호스트의 기본.
 *   ⓒ useRecentCollect: briefing_last_seen 고정 및 스탬프 시점을 호스트가 제어
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { listenDataReplaced } from "../lib/remoteNoteWrite";
import { useNoteQueryVersion } from "../lib/noteQuery";
import { isOverlayOpen } from "../lib/overlayStack";
import { useMediaQuery } from "../lib/ui";
import { requestOpenNoteInMain } from "../lib/openNoteInMain";
import { BriefActiveContext, BriefReadOnlyContext, OpenNoteContext } from "./openNote";
import { useSettingsStore } from "../stores/settings";
import {
  dayAfter,
  useHabitWeek,
  useNow,
  useRecentCollect,
  useRecentNotes,
  type BriefHost,
} from "./hooks/useBriefingData";
import { useOverdue } from "./hooks/useOverdue";
import { bumpScheduleVersion } from "./scheduleVersion";
import { isTypingTarget } from "./dayNav";
import { invalidate } from "./requestCache";
import { BriefHero } from "./BriefHero";
import { TodayAxisPane } from "./TodayAxisPane";
import { HabitsCard } from "./cards/HabitsCard";
import { RecentNotesCard } from "./cards/RecentNotesCard";
import { AgendaCard } from "./cards/AgendaCard";
import { UpdateCard } from "./cards/UpdateCard";
import { ProposalDeck } from "./cards/ProposalDeck";
import { isoLocal } from "../lib/dateUtils";
import "./briefing.css";

export type BriefingMode = "morning" | "recap";
export type { BriefHost } from "./hooks/useBriefingData";

/** 좁은 칸(§3.2) — 한 열, 습관 접힘. 판정은 브리프가 놓인 칸의 폭(W10) — 이 값은 briefing.css 의 `@container brf (max-width: 759px)` 와 같아야 한다. */
export const PANE_NARROW_PX = 760;
/** ResizeObserver 가 없는 환경(테스트)의 폴백 — 예전의 창 폭 판정. */
export const NARROW_QUERY = "(max-width: 639px)";

export interface BriefProps {
  /**
   * 브리프를 호스팅하는 환경.
   * - "window": 기존 독립 OS 보조 창. listenDataReplaced 등록, requestOpenNoteInMain 으로 본 창에 노트 열기 요청.
   * - "tab": 메인 창 대시보드의 브리프 탭. listenDataReplaced 중복 등록 방지, 메인 창에서 직접 열기.
   * - "mobile": 모바일 환경. 라우팅으로 노트 열기.
   * 기본값: "window"
   */
  host?: BriefHost;

  /** 브리핑 모드: "morning"(아침 브리핑) | "recap"(저녁 회고). 기본값: "morning" */
  mode?: BriefingMode;

  /**
   * 단축키([ / ] 하루 이동) 활성화 게이트.
   * 탭 호스트에서 다른 탭이나 에디터에 포커스가 있을 때 단축키를 뺏기지 않도록 제어한다.
   * 기본값: true
   */
  isActiveKeyGate?: boolean;

  /**
   * 노트 열기 핸들러.
   * 미지정 시 host 종류에 따라 적절한 기본 동작(window: requestOpenNoteInMain)을 수행한다.
   */
  onOpenNote?: (noteId: string) => void | Promise<void>;

  /**
   * 최근 수집 세션 기준 시각(ISO string) override.
   * tab 호스트처럼 상시 마운트되어 있는 환경에서 탭 전환 시점에 새 세션 시각을 주입받을 수 있다.
   */
  lastSeenSince?: string;

  /** 최근 수집 확인 도장(briefing_last_seen) 저장 시 호출되는 콜백. */
  onStampLastSeen?: () => void;

  /**
   * 지금 보이는가(N1) — 숨은 탭 호스트는 조회·분 틱을 멈추고, 다시 보이면 한 번 새로 읽는다. 기본 true(독립 창·폰은 항상 보인다).
   * `isActiveKeyGate`(단축키 게이트)와 값은 같게 쓰이지만 의미가 달라 따로 둔다 — 키 게이트는 포커스, 이건 화면 가시성.
   */
  active?: boolean;

  /**
   * 바깥에서 온 "이 날로 열어라" 신호(W12 D1·D4 — 달력 상세의 [시간표로 열기]·D-day 표지). 호스트(BriefTab)가 보이는 동안에만 넘기고, 소비하면 `onPickConsumed` 로 알린다.
   * 마운트 시점에 이미 있으면 첫 `picked` 로 쓴다(HomeTab 이 브리프를 이제 막 마운트하는 경우).
   */
  pickRequest?: { day: string; seq: number } | null;
  onPickConsumed?: () => void;
}

function BriefBody({
  host = "window",
  mode = "morning",
  isActiveKeyGate = true,
  onOpenNote,
  lastSeenSince,
  onStampLastSeen,
  pickRequest,
  onPickConsumed,
}: BriefProps) {
  // ⓐ 데이터가 통째로 바뀌면(초기화·복원·대체 가져오기) 노트북·설정까지 무효 — window 호스트만 창을 다시 불러온다.
  useEffect(() => {
    if (host !== "window") {
      // ponytail: tab 호스트는 App.tsx 가 이미 listenDataReplaced 를 등록해 창 전체를 reload 하므로 중복 등록하지 않는다.
      // mobile 호스트: W8 모바일 웹뷰/앱 수명 주기에 맞춘 재조회/초기화 경로 필요.
      return;
    }
    return listenDataReplaced();
  }, [host]);

  // 이 창의 달력 쓰기 경로(commitDateRow·removeDateRow·종일 드롭)는 bumpNoteQueryVersion 으로 끝난다.
  const noteQueryVersion = useNoteQueryVersion();
  const firstNqv = useRef(noteQueryVersion);
  useEffect(() => {
    if (noteQueryVersion !== firstNqv.current) bumpScheduleVersion();
  }, [noteQueryVersion]);

  const now = useNow(60_000);
  const todayIso = isoLocal(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // null = 오늘을 따라간다(자정을 넘기면 새 오늘로). 날짜를 고르면 그 날에 머문다.
  const [picked, setPicked] = useState<string | null>(() => pickRequest?.day ?? null);
  // 저녁 모드(D12)의 타임라인은 내일이 기본이다 — 고른 날이 없으면(null) 그 모드의 기본 날을 따라간다(자정을 넘기면 새 기본 날로).
  const defaultDay = mode === "recap" ? dayAfter(todayIso, 1) : todayIso;
  const day = picked ?? defaultDay;
  const goto = (d: string) => setPicked(d === defaultDay ? null : d);
  const step = (dir: 1 | -1) => goto(dayAfter(day, dir));
  const stepRef = useRef(step);
  stepRef.current = step;
  // 바깥 신호로 하루를 받는다 — 숨은 동안엔 호스트가 안 넘기고(N1), 보이게 되면 이 효과가 한 번 받아 소비한다.
  const pickSeq = pickRequest?.seq;
  useEffect(() => {
    if (!pickRequest) return;
    goto(pickRequest.day);
    onPickConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickSeq]);

  // `[` / `]` — 활성 게이트가 켜져 있을 때만 하루 이동. 글자 입력·조합 중·수식키·떠 있는 대화상자에서는 쓰지 않는다.
  useEffect(() => {
    if (!isActiveKeyGate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "[" && e.key !== "]") return;
      if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || isTypingTarget(e.target) || isOverlayOpen()) return;
      e.preventDefault();
      stepRef.current(e.key === "]" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActiveKeyGate]);

  const readOnly = host === "mobile";
  const canvasRef = useRef<HTMLDivElement>(null);
  const mqNarrow = useMediaQuery(NARROW_QUERY);
  const [paneNarrow, setPaneNarrow] = useState<boolean | null>(null);
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setPaneNarrow(e.contentRect.width < PANE_NARROW_PX));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = paneNarrow ?? mqNarrow;
  const weekStart = useSettingsStore((s) => s.weekStart);
  // 습관·지난 알림은 창 루트에 하나씩 — 저녁 "오늘 정리"와 오른쪽 카드가 같은 상태를 본다(체크가 양쪽에 바로 반영).
  const habits = useHabitWeek(todayIso, weekStart); // 주 시작 요일은 주 N회 목표 주 경계에 쓴다
  const toggleHabit = habits.toggle; // 카드·축 표지·저녁 정리가 같은 길(낙관적 갱신·롤백은 useHabitWeek 가 갖는다)
  // 카드 안 습관 폼에서 저장한 뒤 — 설정 창을 거치지 않으므로 신호가 없다: habit: 캐시를 비우고 주간을 바로 다시 읽는다.
  const reloadWeek = habits.reload;
  const onHabitSaved = useCallback(() => {
    invalidate("habit:");
    reloadWeek();
  }, [reloadWeek]);
  const overdue = useOverdue();

  // ⓒ 최근 수집: host 및 since/stamp 콜백 주입
  const collect = useRecentCollect({
    host,
    since: lastSeenSince,
    onStamp: onStampLastSeen,
  });

  const showUpcoming = useSettingsStore((s) => s.briefingShowUpcoming);
  const showCollectReview = useSettingsStore((s) => s.briefingShowCollectReview);
  const recentNotes = useRecentNotes();
  const recap = mode === "recap";

  // ⓑ 노트 열기: host 분기 및 onOpenNote 콜백
  const handleOpenNote = useCallback(
    (noteId: string) => {
      if (onOpenNote) {
        void onOpenNote(noteId);
        return;
      }
      // ponytail: 주입이 없는 tab/mobile 도 emit 으로 본 창이 연다(tab 은 같은 창이라 우회, mobile(브라우저)은 Tauri emit 이 없어
      // 실패한다) — tab 은 BriefTab 이, mobile 은 W8 이 onOpenNote 를 주입해 이 줄을 타지 않게 한다.
      void requestOpenNoteInMain(noteId);
    },
    [onOpenNote],
  );

  return (
    <OpenNoteContext.Provider value={handleOpenNote}>
    <BriefReadOnlyContext.Provider value={readOnly}>
    <div ref={canvasRef} className="brf-canvas">
      <div className="brf-root" data-mode={mode} data-narrow={narrow ? "1" : undefined} data-testid={recap ? "briefing-recap" : "briefing-root"}>
        <div className="brf-main">
        <div className="brf-left">
        <BriefHero />
        <div className={readOnly ? "brf-cols is-solo" : "brf-cols"}>
          {/* 폰(mobile)은 시간축이 없다 — 보기·습관 체크만(D22: 시간 블록 만들기·옮기기는 후속, 일정은 달력 보기에서). */}
          {!readOnly && <TodayAxisPane day={day} todayIso={todayIso} nowMin={nowMin} onStep={step} onToday={() => goto(todayIso)} onPickDay={goto} habits={habits.week} onToggleHabit={toggleHabit} />}
          <div className="brf-side">
            {/* 작은 달력 카드는 없다(D4·D11) — 날짜 라벨을 누르면 TodayAxisPane 이 같은 MiniCalendar 를 팝오버로 연다. */}
            <HabitsCard
              week={habits.week}
              status={habits.status}
              reload={habits.reload}
              toggle={toggleHabit}
              collapsible={narrow}
              onHabitSaved={onHabitSaved}
            />
          </div>
        </div>
        </div>
        {/* 오른쪽 레일(PLAN-2026-11-08-brief-tab 레이아웃 C) — 알림·일정 → 변경 검토 덱 → 최근 노트. */}
        <aside className="brf-rail">
            {host !== "mobile" && <UpdateCard />}
            <AgendaCard
              todayIso={todayIso}
              mode={mode}
              week={habits.week}
              toggleHabit={toggleHabit}
              overdue={overdue}
              collect={collect}
              showUpcoming={showUpcoming}
              showCollectReview={showCollectReview}
              onOpenNote={handleOpenNote}
            />
            <ProposalDeck />
            <RecentNotesCard {...recentNotes} />
        </aside>
        </div>
      </div>
    </div>
    </BriefReadOnlyContext.Provider>
    </OpenNoteContext.Provider>
  );
}

/**
 * 가시성 컨텍스트(N1)를 **본문 위**에 둔다 — 본문 안에서 부르는 훅(useLoad·useNow …)이 이 값을 읽어야 해서, 본문이 스스로 제공하는 Provider 로는 닿지 않는다.
 */
export function Brief(props: BriefProps) {
  return (
    <BriefActiveContext.Provider value={props.active ?? true}>
      <BriefBody {...props} />
    </BriefActiveContext.Provider>
  );
}

