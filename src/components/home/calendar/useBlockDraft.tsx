/**
 * 시간축에서 "새 일정" 만들기 — 하루 타임라인(DayTimelineView: 브리프·달력 우측 패널·사이드바 달력)의
 * **한 흐름**(두 번째 구현 금지). 빈 시간을 끌면(또는 `N`) 그 자리에 임시 일정(고스트) + 제목칸이 뜨고,
 * Enter(IME 조합 중 아님) 때만 briefing_block_create 한 번(서버 한 트랜잭션: 받은편지함 노트 + 대표 날짜 행 시각)으로
 * 만든다. 제목 없이는 아무것도 쓰지 않는다 — Esc·빈 채 포커스 이탈 = 취소(쓰기 0).
 * 만든 뒤: 그 칩 선택(onFocus) + 화면 밖이면 스크롤(revealRange) + 되돌리기 토스트(= 휴지통) + aria-live 안내.
 *
 * 창마다 다른 것은 인자 하나다 — `afterWrite`(쓰기 뒤 재조회). 본 창은 트리 + 일정 신호(DayTimeline 기본), 독립 브리핑 창은
 * 트리가 없어 일정 신호(bumpNoteQueryVersion)만.
 */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { ModalShell } from "../../ModalShell";
import { CreatePopover, type AnchorRect } from "../CreatePopover";
import { FORM_MODAL_WIDTH, FormFooter, FormGrid, FormRow } from "../../settings/FormField";
import "./blockDraft.css";
import { t } from "../../../i18n/t";
import { call } from "../../../lib/invoke";
import { showUndoToast } from "../../../lib/undo";
import { useEscapeConsumer } from "../../../lib/overlayStack";
import { popoverRoot, useDismiss } from "../../../lib/ui";
import { useSettingsStore } from "../../../stores/settings";
import { offsetMinutesFromKey } from "../../titlebar/scheduleRrule";
import { Select } from "../../Select";
import type { BriefingBlockCreateOutput } from "../../../lib/commands.gen";
import { folderOptions, useFolderMeta } from "../../../lib/folderOptions";
import { defaultDraftRange, isTypingTarget, type DraftRange } from "../../../briefing/dayNav";
import { TimeField } from "../../TimeField";
import { DateField } from "../../common/DateField";
import { ReminderField } from "../../common/ReminderField";
import { clampStoredEndMin, DAY_MIN, formatHhmm, parseHhmm, type TimedDayPlan } from "../calendarLayout";
import type { AxisHandle } from "./AllDayStrip";
import { todayLocal } from "../dateFmt";

export interface BlockDraft extends DraftRange {
  day: string;
  title: string;
  memo: string;
  /** "" = 받은편지함(서버가 정한다). */
  folderId: string;
  /** "none" = 알림 없음, 그 밖에는 OFFSET_PRESETS 의 key(exact = 정시). */
  remind: string;
}

/**
 * `N` 으로 초안을 열어도 되는 키 이벤트인가. 입력칸·편집 영역은 물론, **포털로 뜬 모달**(일정 수정 모달 등)도 거른다 —
 * React 합성 이벤트는 포털을 건너 부모로 번져서, 모달 안의 버튼에서 누른 N 이 이 칸의 onKeyDown 에 닿는다.
 * DOM 상으로 이 칸 밖(포털)이거나 dialog 안이면 쓰지 않는다.
 */
function isCreateKey(e: ReactKeyboardEvent<HTMLElement>): boolean {
  if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || e.defaultPrevented || isTypingTarget(e.target)) return false;
  const target = e.target instanceof Element ? e.target : null;
  if (!target || !e.currentTarget.contains(target) || target.closest('[role="dialog"],[aria-modal="true"]')) return false;
  // 한글 자판에서도 같은 키(e.key 는 "ㅜ")가 되도록 물리 키(code)도 본다.
  return e.code === "KeyN" || e.key === "n" || e.key === "N";
}

export function useBlockDraft({
  day,
  plan,
  tailPlan = null,
  axisHandle,
  onFocus,
  afterWrite,
  todayIso,
  nowMin,
}: {
  /** 지금 보는 날(축의 기준일). null = 월 모드(그릴 축 없음) — 초안은 항상 닫힌다. */
  day: string | null;
  plan: TimedDayPlan | null;
  tailPlan?: TimedDayPlan | null;
  axisHandle: RefObject<AxisHandle | null>;
  /** 만든 칩을 선택 상태로 — 호스트의 focusedNoteId 갱신. */
  onFocus?: (noteId: string) => void;
  /** 쓰기(만들기·되돌리기) 뒤 재조회 — 창마다 다르다. */
  afterWrite: () => void;
  /** 키보드로 열 때의 첫 자리 기준 — 없으면 기기 시계. 브리핑은 자기 1분 틱을 넘긴다. */
  todayIso?: string;
  nowMin?: number;
}) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [draft, setDraft] = useState<BlockDraft | null>(null);
  const [surface, setSurface] = useState<"popover" | "modal">("modal");
  const [anchorRect, setAnchorRect] = useState<AnchorRect | null>(null);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false); // Enter 연타·Enter 직후 blur 가 두 번 만들지 않게
  const [announce, setAnnounce] = useState("");
  // 방금 만든 일정 — 데이터가 다시 읽혀 칩이 생기면 그 구간이 보이게 스크롤하고 한 번만 비운다.
  const [pendingReveal, setPendingReveal] = useState<{ noteId: string; startMin: number; endMin: number } | null>(null);

  useEffect(() => {
    if (!pendingReveal) return;
    const has = (p: TimedDayPlan | null) => p?.timed.some((e) => e.item.note_id === pendingReveal.noteId) ?? false;
    if (!has(plan) && !has(tailPlan)) return;
    axisHandle.current?.revealRange?.(pendingReveal.startMin, pendingReveal.endMin);
    setPendingReveal(null);
  }, [pendingReveal, plan, tailPlan, axisHandle]);
  // 다른 날로 넘어가면 초안·대기 중 스크롤은 버린다(쓰기 0).
  useEffect(() => {
    setDraft(null);
    setAnchorRect(null);
    setSurface("modal");
    setPendingReveal(null);
  }, [day]);

  const cancel = () => {
    if (!submitting.current) {
      setDraft(null);
      setAnchorRect(null);
      setSurface("modal");
    }
  };
  // Esc 는 창 닫기보다 먼저 이 칸이 먹는다 — 소비 체인에 올린다(조합 중 Esc 는 체인이 무시).
  useEscapeConsumer(draft !== null, cancel);

  const openAt = (d: string, startMin: number, endMin: number, rect?: AnchorRect) => {
    setDraft({
      day: d,
      title: draft?.title ?? "",
      memo: draft?.memo ?? "",
      folderId: draft?.folderId ?? "",
      remind: draft?.remind ?? "none",
      startMin,
      endMin,
    });
    setAnchorRect(rect ?? null);
    setSurface("popover");
  };
  const openDefault = () => {
    if (!day) return;
    const now = new Date();
    const r = defaultDraftRange(day, todayIso ?? todayLocal().day, nowMin ?? now.getHours() * 60 + now.getMinutes());
    setDraft({
      day,
      title: draft?.title ?? "",
      memo: draft?.memo ?? "",
      folderId: draft?.folderId ?? "",
      remind: draft?.remind ?? "none",
      startMin: r.startMin,
      endMin: r.endMin,
    });
    setAnchorRect(null);
    setSurface("modal");
  };
  const openMore = () => setSurface("modal");

  const submit = async () => {
    if (!draft || submitting.current) return;
    const title = draft.title.trim();
    if (!title) return; // 제목 없이는 쓰지 않는다 — 칸은 그대로 남아 입력을 기다린다.
    submitting.current = true;
    setSaving(true);
    const range = `${formatHhmm(draft.startMin)}–${formatHhmm(draft.endMin)}`;
    try {
      const res = await call<BriefingBlockCreateOutput>("briefing_block_create", {
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
        day: draft.day,
        start_time: formatHhmm(draft.startMin),
        // 자정(1440)은 "00:00" 이 되어 start 보다 앞선다 — 달력과 같은 규칙(clampStoredEndMin)으로 23:59.
        end_time: formatHhmm(clampStoredEndMin(draft.endMin)),
        title,
        ...(draft.folderId ? { folder_id: draft.folderId } : {}),
        ...(draft.memo.trim() ? { memo: draft.memo } : {}),
        ...(draft.remind !== "none" ? { remind_offset_min: offsetMinutesFromKey(draft.remind) ?? 0 } : {}),
      });
      const shift = day && draft.day !== day ? DAY_MIN : 0; // 익일 구간에서 만든 일정의 분은 그 날 기준이라 축 좌표로는 +24:00
      onFocus?.(res.note_id); // 만든 칩을 바로 선택 상태로(이어서 키보드로 미세조정)
      setPendingReveal({ noteId: res.note_id, startMin: draft.startMin + shift, endMin: draft.endMin + shift });
      setDraft(null);
      setAnchorRect(null);
      setSurface("modal");
      afterWrite();
      setAnnounce(t("briefing.block_created_live", { range, title }));
      // 만든 직후 되돌리기 = 그 노트를 휴지통으로(기존 휴지통 경로라 복원도 된다).
      showUndoToast(t("briefing.block_created", { title }), () => {
        void (async () => {
          try {
            await call("note_delete", { id: res.note_id });
            afterWrite();
            setAnnounce(t("briefing.block_undone", { title }));
          } catch {
            // call() 이 이미 토스트·진단을 남겼다 — 노트는 그대로 남아 축에 계속 보인다(화면이 거짓말하지 않는다).
          }
        })();
      });
    } catch {
      // call() 이 토스트를 띄웠다. 아무것도 쓰이지 않았으니 초안을 그대로 두어 다시 시도하거나 Esc 로 접게 한다.
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  // 초안 고스트 — 고른 실제 범위(시작–끝). 익일 구간에서 만든 초안은 축 좌표가 +24:00 이다.
  const shift = draft && day && draft.day !== day ? DAY_MIN : 0;
  const ghostTitle = draft ? draft.title || t("briefing.draft_ghost") : "";
  const ghost = draft
    ? {
        title: ghostTitle,
        startMin: draft.startMin + shift,
        endMin: draft.endMin + shift,
        label: `${formatHhmm(draft.startMin)}–${formatHhmm(draft.endMin)} ${ghostTitle}`,
      }
    : null;

  const sharedDraftProps = draft
    ? {
        draft,
        saving,
        onTitle: (title: string) => setDraft((d) => (d ? { ...d, title } : d)),
        onPatch: (p: Partial<BlockDraft>) => setDraft((d) => (d ? { ...d, ...p } : d)),
        onRange: (startMin: number, endMin: number) => setDraft((d) => (d ? { ...d, startMin, endMin } : d)),
        onSubmit: () => void submit(),
        onCancel: cancel,
      }
    : null;

  return {
    ghost,
    announce,
    openAt,
    openDefault,
    /** 호스트 루트(tabIndex -1 인 칸)의 onKeyDown — `N` 으로 초안을 연다. */
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (day && isCreateKey(e)) {
        e.preventDefault();
        openDefault();
      }
    },
    /** `{blockDraft.popoverProps && <BlockDraftPopover {...blockDraft.popoverProps} />}` */
    popoverProps:
      sharedDraftProps && surface === "popover"
        ? { ...sharedDraftProps, anchorRect, onMore: openMore }
        : null,
    /** `{blockDraft.rowProps && <BlockDraftRow {...blockDraft.rowProps} />}` */
    rowProps: sharedDraftProps && surface === "modal" ? sharedDraftProps : null,
  };
}

/** 시간축을 끌어 만든 직후 띄우는 컴팩트 팝오버(Q9) — [자세히] 로 같은 초안을 모달로 올린다. */
export function BlockDraftPopover({
  draft,
  saving,
  anchorRect,
  onTitle,
  onRange,
  onPatch,
  onSubmit,
  onCancel,
  onMore,
}: {
  draft: BlockDraft;
  saving: boolean;
  anchorRect: AnchorRect | null;
  onTitle: (title: string) => void;
  onRange: (startMin: number, endMin: number) => void;
  onPatch: (p: Partial<BlockDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  onMore: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const folders = useFolderMeta();

  useEffect(() => {
    if (!saving) inputRef.current?.focus();
  }, [draft.startMin, draft.endMin, saving]);

  useDismiss(true, [panelRef], () => {
    if (!saving) onCancel();
  }, { escape: false, ignoreSelector: '[role="listbox"]' });

  const range = `${formatHhmm(draft.startMin)}–${formatHhmm(draft.endMin)}`;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onSubmit();
    }
  };
  const time = (which: "start" | "end") => (
    <TimeField
      immediate
      className="field brf-draft-time"
      data-testid={`brf-draft-${which}`}
      value={formatHhmm(which === "start" ? draft.startMin : clampStoredEndMin(draft.endMin))}
      disabled={saving}
      ariaLabel={t(which === "start" ? "briefing.draft_start" : "briefing.draft_end")}
      onCommit={(v) => {
        const m = parseHhmm(v);
        if (m === null) return;
        if (which === "start") onRange(m, Math.max(draft.endMin, m + 15));
        else onRange(draft.startMin, Math.max(m, draft.startMin + 15));
      }}
      onKeyDown={onKeyDown}
    />
  );

  return createPortal(
    <CreatePopover
      testId="brf-draft-popover"
      anchor={null}
      avoidRect={anchorRect ?? { left: 16, right: 16, top: 16, bottom: 16 }}
      width={272}
      disableEscape
      panelRef={panelRef}
      title={t("briefing.draft_title")}
      subtitle={draft.day}
      ariaLabel={t("briefing.draft_aria", { range })}
      confirmLabel={t("briefing.draft_create")}
      cancelLabel={t("common.cancel")}
      confirmTestId="brf-draft-create"
      cancelTestId="brf-draft-cancel"
      creating={saving}
      confirmDisabled={!draft.title.trim()}
      onConfirm={onSubmit}
      onCancel={onCancel}
      extraAction={
        <button
          type="button"
          className="btn"
          data-testid="brf-draft-more"
          onClick={onMore}
          disabled={saving}
        >
          {t("briefing.draft_more")}
        </button>
      }
    >
      <div data-testid="brf-draft" className="brf-draft-pop">
        <input
          ref={inputRef}
          className="field"
          data-testid="brf-draft-input"
          value={draft.title}
          disabled={saving}
          aria-label={t("briefing.draft_name")}
          placeholder={t("briefing.draft_placeholder")}
          onChange={(e) => onTitle(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="brf-draft-times">
          {time("start")}
          <span aria-hidden>–</span>
          {time("end")}
        </div>
        <ReminderField
          kind="offset"
          on={draft.remind !== "none"}
          onToggle={(on) => onPatch({ remind: on ? "exact" : "none" })}
          offsetKey={draft.remind === "none" ? "exact" : draft.remind}
          onOffsetChange={(remind) => onPatch({ remind })}
          disabled={saving}
          bellLabel={t("briefing.draft_remind")}
          valueLabel={t("briefing.draft_remind")}
          testIds={{ bell: "brf-draft-remind-bell", value: "brf-draft-remind" }}
        />
        <Select
          value={draft.folderId}
          onChange={(v) => onPatch({ folderId: v })}
          options={folderOptions(folders, { inbox: t("briefing.draft_folder_default") })}
          ariaLabel={t("briefing.draft_folder")}
          testid="brf-draft-folder"
          style={{ width: "100%", minWidth: 0 }}
          disabled={saving}
        />
      </div>
    </CreatePopover>,
    popoverRoot(null),
  );
}

/** 새 일정 만들기 모달 — 임시 일정(축의 점선 미리보기)과 짝. 제목 + 시작/끝 시각. Enter = 만들기, Esc·바깥 클릭 = 취소. */
export function BlockDraftRow({
  draft,
  saving,
  onTitle,
  onRange,
  onPatch,
  onSubmit,
  onCancel,
}: {
  draft: BlockDraft;
  saving: boolean;
  onTitle: (title: string) => void;
  onRange: (startMin: number, endMin: number) => void;
  onPatch: (p: Partial<BlockDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // 저장 위치 후보 — 모달이 열릴 때 한 번. 못 읽어도 기본(받은편지함)으로 만들 수 있다.
  const folders = useFolderMeta();
  // 범위를 다시 끌어 바꾸거나 저장 실패로 풀리면 제목칸으로 돌아와야 Enter 가 산다.
  useEffect(() => {
    if (!saving) ref.current?.focus();
  }, [draft.startMin, draft.endMin, saving]);
  const range = `${formatHhmm(draft.startMin)}–${formatHhmm(draft.endMin)}`;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    // 조합 중 Enter 는 글자 확정이다(저장소 관례 — PlaceSearch.tsx). 만들기로 보지 않는다.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onSubmit();
    }
  };
  const time = (which: "start" | "end") => (
    <TimeField
      immediate
      className="field brf-draft-time"
      data-testid={`brf-draft-${which}`}
      value={formatHhmm(which === "start" ? draft.startMin : clampStoredEndMin(draft.endMin))} // 24:00 은 못 그린다 — 저장 규칙과 같이 23:59
      disabled={saving}
      ariaLabel={t(which === "start" ? "briefing.draft_start" : "briefing.draft_end")}
      onCommit={(v) => {
        const m = parseHhmm(v);
        if (m === null) return;
        if (which === "start") onRange(m, Math.max(draft.endMin, m + 15));
        else onRange(draft.startMin, Math.max(m, draft.startMin + 15));
      }}
      onKeyDown={onKeyDown}
    />
  );
  // 폼 모달 계약(DESIGN.md "폼 모달", PLAN-2026-11-09 S4) — 습관 폼·일정 수정과 같은 껍데기(ModalShell)·폭·라벨 왼쪽 2열·푸터.
  return (
    <ModalShell
      title={t("briefing.draft_title")}
      ariaLabel={t("briefing.draft_aria", { range })}
      onClose={onCancel}
      width={FORM_MODAL_WIDTH}
      busy={saving}
      footer={
        <FormFooter
          end={
            <>
              <button type="button" className="btn" data-testid="brf-draft-cancel" onClick={onCancel} disabled={saving}>
                {t("common.cancel")}
              </button>
              <button type="button" className="btn btn-primary" data-testid="brf-draft-create" onClick={onSubmit} disabled={saving || !draft.title.trim()}>
                {t("briefing.draft_create")}
              </button>
            </>
          }
        />
      }
    >
      <div data-testid="brf-draft">
        <FormGrid>
          <FormRow as="label" label={t("briefing.draft_name")}>
            <input
              ref={ref}
              className="field"
              data-testid="brf-draft-input"
              value={draft.title}
              disabled={saving}
              placeholder={t("briefing.draft_placeholder")}
              onChange={(e) => onTitle(e.target.value)}
              onKeyDown={onKeyDown}
            />
          </FormRow>
          <FormRow label={t("briefing.draft_date")}>
            <DateField value={draft.day} onChange={(day) => onPatch({ day })} disabled={saving} ariaLabel={t("briefing.draft_date")} testId="brf-draft-day" onKeyDown={onKeyDown} />
          </FormRow>
          <FormRow label={t("briefing.draft_time")}>
            <div className="brf-draft-times">
              {time("start")}
              <span aria-hidden>–</span>
              {time("end")}
            </div>
          </FormRow>
          <FormRow label={t("briefing.draft_remind")}>
            <ReminderField
              kind="offset"
              on={draft.remind !== "none"}
              onToggle={(on) => onPatch({ remind: on ? "exact" : "none" })}
              offsetKey={draft.remind === "none" ? "exact" : draft.remind}
              onOffsetChange={(remind) => onPatch({ remind })}
              disabled={saving}
              bellLabel={t("briefing.draft_remind")}
              valueLabel={t("briefing.draft_remind")}
              testIds={{ bell: "brf-draft-remind-bell", value: "brf-draft-remind" }}
            />
          </FormRow>
          <FormRow label={t("briefing.draft_folder")}>
            <Select
              value={draft.folderId}
              onChange={(v) => onPatch({ folderId: v })}
              options={folderOptions(folders, { inbox: t("briefing.draft_folder_default") })}
              ariaLabel={t("briefing.draft_folder")}
              testid="brf-draft-folder"
              style={{ flex: 1, minWidth: 0 }}
              disabled={saving}
            />
          </FormRow>
          <FormRow as="label" label={t("briefing.draft_memo")}>
            <textarea
              className="field brf-draft-memo"
              data-testid="brf-draft-memo"
              rows={3}
              value={draft.memo}
              disabled={saving}
              placeholder={t("briefing.draft_memo_placeholder")}
              onChange={(e) => onPatch({ memo: e.target.value })}
              onKeyDown={(e) => {
                // 메모에서는 Enter = 줄바꿈, Ctrl/⌘+Enter = 만들기.
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  onSubmit();
                }
              }}
            />
          </FormRow>
        </FormGrid>
      </div>
    </ModalShell>
  );
}

/** 만들기·되돌리기 결과 안내(보이지 않는 aria-live). testid 는 호스트 테스트 호환용. */
export function BlockDraftLive({ text, testId }: { text: string; testId: string }) {
  return (
    <span
      aria-live="polite"
      data-testid={testId}
      style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}
    >
      {text}
    </span>
  );
}
