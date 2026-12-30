/**
 * 브리프(Brief) 컴포넌트 — PLAN-2026-11-08-brief-tab W1.
 *
 * 브리핑 본문을 독립 컴포넌트로 분리해 독립 창(BriefingWindowApp)·대시보드 탭(W2)에서
 * 같은 본문을 호스팅할 수 있도록 한다. 폰은 이 본문을 쓰지 않는다(src/mobile/MobileBriefTab — 훅만 공유).
 *
 * 호스트 주입점(host: "window" | "tab"):
 *   ⓐ listenDataReplaced: window 호스트만 등록(tab 은 App.tsx 에 이미 있어 중복 방지)
 *   ⓑ 노트 열기: 호스트가 `onOpenNote` 를 주입한다(tab = 노트 스토어로 직접). 카드·축·인용은 직접 부르지 않고
 *      컨텍스트(`openNote.ts` 의 useOpenNote)로 받는다. 주입이 없으면 본 창으로 요청(emit) — window 호스트의 기본.
 *   ⓒ useRecentCollect: briefing_last_seen 도장 시점이 호스트마다 다르다
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { listenDataReplaced } from "../lib/remoteNoteWrite";
import { bumpNoteQueryVersion } from "../lib/noteQuery";
import { isOverlayOpen } from "../lib/overlayStack";
import { useMediaQuery } from "../lib/ui";
import { requestOpenNoteInMain } from "../lib/openNoteInMain";
import { BriefActiveContext, OpenNoteContext } from "./openNote";
import { useSettingsStore } from "../stores/settings";
import { useNotesStore } from "../stores/notes";
import {
  dayAfter,
  notifyHabitsChanged,
  useHabitWeek,
  useNow,
  useRecentCollect,
  useRecentNotes,
  type BriefHost,
} from "./hooks/useBriefingData";
import { useOverdue } from "./hooks/useOverdue";
import { isTypingTarget } from "./dayNav";
import { BriefHero } from "./BriefHero";
import { TodayAxisPane } from "./TodayAxisPane";
import { HabitsCard } from "./cards/HabitsCard";
import { RecentNotesCard } from "./cards/RecentNotesCard";
import { ResumeSection } from "./cards/ResumeSection";
import { QuickNoteCard } from "./cards/QuickNoteCard";
import { useNoticeFeed } from "../lib/frameNoticesBridge";
import { AgendaCard } from "./cards/AgendaCard";
import { useReviewFeed } from "./reviewFeed";
import { isoLocal } from "../lib/dateUtils";
import { useBriefBlockOn } from "./blocks";
import "./briefing.css";

export type BriefingMode = "morning" | "recap";
const reloadTree = () => void useNotesStore.getState().loadTree().catch(() => {}); // silent-ok: 노트는 만들어졌다 — 트리 읽기 실패는 store 액션이 진단에 남긴다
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
   * 지금 보이는가(N1) — 숨은 탭 호스트는 조회·분 틱을 멈추고, 다시 보이면 한 번 새로 읽는다. 기본 true(독립 창은 항상 보인다).
   * `isActiveKeyGate`(단축키 게이트)와 값은 같게 쓰이지만 의미가 달라 따로 둔다 — 키 게이트는 포커스, 이건 화면 가시성.
   */
  active?: boolean;

  /**
   * 바깥에서 온 "이 날로 열어라" 신호(W12 D1·D4 — 달력 D-day 표지). 호스트(BriefTab)가 보이는 동안에만 넘기고, 소비하면 `onPickConsumed` 로 알린다.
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
  pickRequest,
  onPickConsumed,
}: BriefProps) {
  // ⓐ 데이터가 통째로 바뀌면(초기화·복원·대체 가져오기) 노트북·설정까지 무효 — window 호스트만 창을 다시 불러온다.
  useEffect(() => {
    if (host !== "window") {
      // ponytail: tab 호스트는 App.tsx 가 이미 listenDataReplaced 를 등록해 창 전체를 reload 하므로 중복 등록하지 않는다.
      return;
    }
    return listenDataReplaced();
  }, [host]);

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
  const overdue = useOverdue();
  // 앱 알림(백업 권장·비슷한 노트·용량·진행) — 벨과 같은 목록(2026-11-26 통합). 독립 창은 본 창 방송의 거울, 대시보드 탭은 본 창 스토어.
  const notices = useNoticeFeed(host === "window" ? "mirror" : "local");
  // 변경 검토(세컨드 브레인 제안) — 알림 카드의 줄(QA2 F2). 별도 카드는 없다. 독립 창도 이 창에서 직접 읽는다(처리는 같은 관문).
  const review = useReviewFeed();

  const collect = useRecentCollect({ host }); // ⓒ

  const recentNotes = useRecentNotes();
  const recap = mode === "recap";
  // 블록 켜짐(PLAN-2026-11-27-brief-blocks-table) — 꺼진 블록은 마운트하지 않는다. 머리 날씨·한 문장은 BriefHero·QuoteLine 이 스스로 본다.
  const axisOn = useBriefBlockOn("axis");
  const habitsOn = useBriefBlockOn("habits");
  const noticesOn = useBriefBlockOn("notices");
  const overdueOn = useBriefBlockOn("overdue");
  const proposalsOn = useBriefBlockOn("proposals");
  const quickNoteOn = useBriefBlockOn("quick_note");
  const recentOn = useBriefBlockOn("recent_notes");
  const showUpcoming = useBriefBlockOn("upcoming");
  const showCollectReview = useBriefBlockOn("collect_review");
  const agendaOn = recap || noticesOn || overdueOn || showUpcoming || showCollectReview || proposalsOn;
  const noLeft = !axisOn && !habitsOn; // 왼쪽 열이 비면 레일이 두 열 격자로 넓어진다(Q3)

  // ⓑ 노트 열기: host 분기 및 onOpenNote 콜백
  const handleOpenNote = useCallback(
    (noteId: string) => {
      if (onOpenNote) {
        void onOpenNote(noteId);
        return;
      }
      // ponytail: 주입이 없는 tab 도 emit 으로 본 창이 연다(같은 창이라 우회) — BriefTab 이 onOpenNote 를 주입해 이 줄을 타지 않는다.
      void requestOpenNoteInMain(noteId);
    },
    [onOpenNote],
  );

  return (
    <OpenNoteContext.Provider value={handleOpenNote}>
    <div ref={canvasRef} className="brf-canvas">
      <div className="brf-root" data-mode={mode} data-narrow={narrow ? "1" : undefined} data-noleft={noLeft ? "1" : undefined} data-testid={recap ? "briefing-recap" : "briefing-root"}>
        <div className="brf-main">
        <div className="brf-left">
        <BriefHero />
        {!noLeft && <div className={axisOn && habitsOn ? "brf-cols" : "brf-cols is-solo"}>
          {/* 독립 창은 트리를 싣지 않으니 만들기 뒤 일정 신호만(트리·격자는 본 창이 remote-note-write 로 받는다). 탭은 본 창의 기본 길(트리 + 신호). */}
          {axisOn && <TodayAxisPane day={day} todayIso={todayIso} nowMin={nowMin} onStep={step} onToday={() => goto(todayIso)} onPickDay={goto} habits={habits.week} onToggleHabit={toggleHabit} afterWrite={host === "window" ? bumpNoteQueryVersion : undefined} />}
          {habitsOn && <div className="brf-side">
            {/* 작은 달력 카드는 없다(D4·D11) — 날짜 라벨을 누르면 TodayAxisPane 이 같은 MiniCalendar 를 팝오버로 연다. */}
            <HabitsCard
              week={habits.week}
              status={habits.status}
              reload={habits.reload}
              toggle={toggleHabit}
              collapsible={narrow}
              onHabitSaved={notifyHabitsChanged} // 카드 안 폼은 설정 창을 거치지 않아 신호가 없다
            />
          </div>}
        </div>}
        </div>
        {/* 오른쪽 레일(PLAN-2026-11-08-brief-tab 레이아웃 C) — 알림·일정(변경 검토 줄 포함) → 빠른 노트 → 최근 노트. */}
        <aside className="brf-rail">
            {agendaOn && <AgendaCard
              todayIso={todayIso}
              mode={mode}
              week={habits.week}
              toggleHabit={toggleHabit}
              overdue={overdue}
              notices={notices}
              review={review}
              collect={collect}
              showUpcoming={showUpcoming}
              showCollectReview={showCollectReview}
              showNotices={noticesOn}
              showOverdue={overdueOn}
              onOpenNote={handleOpenNote}
            />}
            {/* 빠른 노트 — 독립 카드(PLAN-2026-11-26 W3). */}
            {/* 독립 창은 트리가 없어 조회 신호만(본 창은 remote-note-write 로 받는다). 이 창이 낸 쓰기는 이벤트가 안 오니 탭은 트리를 스스로 읽는다 — 저장 확인을 붙잡지 않게 기다리지 않는다. */}
            {quickNoteOn && <QuickNoteCard onSaved={recentNotes.reload} afterWrite={host === "window" ? bumpNoteQueryVersion : reloadTree} />}
            {recentOn && (
              <RecentNotesCard {...recentNotes}>
                <ResumeSection />
              </RecentNotesCard>
            )}
        </aside>
        </div>
      </div>
    </div>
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

