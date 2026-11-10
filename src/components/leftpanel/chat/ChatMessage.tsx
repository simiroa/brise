import { memo, Suspense, useState, type HTMLAttributes, type ReactNode } from "react";
import { CHAT_BUBBLE_LABELS } from "../../../plugins/pet/ChatBubble";
import { IconCheck, IconExternalLink, IconFile, IconImage, IconNote, IconPaperclip, IconSearch, IconSparkles, IconUndo } from "../../icons";
import { droppedNotice } from "../../../lib/chatContext";
import { clampTooltip } from "../../../lib/chatPreset";
import { ChatViewPanel, LazyChatMarkdown, ReportModal } from "../../../lazySurfaces";
import { preloadIntentProps } from "../../../lib/lazyPreload";
import { viewLabel } from "./chatViews";
import { ChatFailureCard } from "./ChatFailureCard";
import { ChatSearchToolCard } from "./ChatSearchToolCard";
import { RunChip, ScheduledCard } from "./ScheduledRunParts";
import { ReportDeliveryCard } from "./ReportDeliveryCard";
import { MemoryChips } from "./MemoryChips";
import { WriteChips } from "./WriteParts";
import { chatParts, type ScheduleAction, type ChatItemWithParts, type ChatPart, type ChatStep } from "./chatParts";
import type { PetChatView } from "../../../lib/commands.gen";
import { scheduleSummary } from "../../../lib/chatSchedule";
import { t } from "../../../i18n/t";
import "./chat.css";

/**
 * 사이드바 챗 메시지 한 줄(PLAN-2026-10-30 W1). 내 메시지 = 오른쪽 말풍선(일반 텍스트),
 * AI 응답 = 말풍선 없이 전체 폭 마크다운(읽기 글꼴). 근거 칩·후속 칩은 본문 밖 줄.
 * 펫 창은 미러라 `ChatBubble` 을 그대로 쓴다(Q10).
 */
export const ChatMessage = memo(function ChatMessage({
  item: rawItem,
  index = 0,
  askDecision,
  text,
  labels = CHAT_BUBBLE_LABELS,
  onOpenNote,
  onOpenPlan,
  selected,
  rootProps,
  footer,
  extraFooter,
  onAsk,
  onOpenReport,
  onUndoSection,
  onRegisterCollect,
  onAnswerAnyway,
  onOpenCollectSettings,
  onSearchWeb,
  onOpenWebSettings,
  onSchedule,
  onFollowupNote,
}: {
  item: ChatItemWithParts;
  /** 목록 안 위치 — 콜백이 이것을 받으므로 부모는 콜백을 한 번만 만들면 된다(memo 가 실제로 걸리게). */
  index?: number;
  /** 감지 칩 "결정으로 남길까요?"를 이 말풍선에 띄운다. */
  askDecision?: boolean;
  text: string;
  labels?: typeof CHAT_BUBBLE_LABELS;
  onOpenNote: (noteId: string) => void;
  onOpenPlan?: (item: ChatItemWithParts, index: number) => void;
  selected?: boolean;
  /** 메뉴 진입(꾹·우클릭·Shift+F10)은 부모가 단다. */
  rootProps?: (index: number) => HTMLAttributes<HTMLDivElement>;
  /** 본문 아래 한 줄(마지막 응답의 호버 줄). */
  footer?: ReactNode;
  /** 호버 줄 아래에 펼치는 줄(👎 이유 칩). */
  extraFooter?: ReactNode;
  /** question 파트 칩을 눌렀을 때. */
  onAsk?: (index: number) => void;
  onOpenReport?: (r: NonNullable<ChatItemWithParts["report"]>) => void;
  /** 섹션 칩 결과의 되돌리기. */
  onUndoSection?: (index: number) => void;
  /** "수집 소스로 등록" 칩. */
  onRegisterCollect?: (index: number) => void;
  /** 기능 안내 칩 [일단 응답하기] — 같은 질문을 학습 지식 허용으로 다시. */
  onAnswerAnyway?: (index: number) => void;
  /** 기능 안내 칩 [뉴스 소스 등록] — 설정 > 수집 페이지. */
  onOpenCollectSettings?: () => void;
  /** 기능 안내 칩 [웹에서 찾기] — 같은 질문을 이번 턴만 웹 검색 허용으로 다시(W7). */
  onSearchWeb?: (index: number) => void;
  /** 웹 검색 안내 칩 [웹 검색 설정] — 설정 > AI. */
  onOpenWebSettings?: () => void;
  /** 일정 칩 — create(초안 그대로) · as_event(띠 → 알림 있는 일정) · undo. */
  onSchedule?: (index: number, action: ScheduleAction) => void;
  /** 질문 답변(역할) 배달 카드의 [이어 묻기] — 결과 노트를 컨텍스트로 붙이고 입력창을 채운다(W8). */
  onFollowupNote?: (noteId: string, title: string) => void;
}) {
  const item: ChatItemWithParts = askDecision ? { ...rawItem, parts: [{ kind: "question", ask: "decision" }] } : rawItem;
  const isUser = item.role === "user";
  const parts = chatParts(item, text);
  return (
    <div
      {...rootProps?.(index)}
      className={`chat-msg chat-msg--${item.role}${item.failed ? " chat-msg--failed" : ""}`}
      data-chat-bubble=""
      data-failed={item.failed ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
    >
      {parts.map((part, i) => (
        <Part
          key={`${part.kind}-${i}`}
          part={part}
          item={item}
          isUser={isUser}
          labels={labels}
          onOpenNote={onOpenNote}
          onOpenPlan={onOpenPlan ? (row) => onOpenPlan(row, index) : undefined}
          onAsk={onAsk ? () => onAsk(index) : undefined}
          onOpenReport={onOpenReport}
          onUndoSection={onUndoSection ? () => onUndoSection(index) : undefined}
          onRegisterCollect={onRegisterCollect ? () => onRegisterCollect(index) : undefined}
          onAnswerAnyway={onAnswerAnyway ? () => onAnswerAnyway(index) : undefined}
          onOpenCollectSettings={onOpenCollectSettings}
          onSearchWeb={onSearchWeb ? () => onSearchWeb(index) : undefined}
          onOpenWebSettings={onOpenWebSettings}
          onSchedule={onSchedule ? (a) => onSchedule(index, a) : undefined}
          onFollowupNote={onFollowupNote}
        />
      ))}
      {item.visionStatus === "fallback_text" ? (
        <span className="pet-chat__vision-hint" title={t("search.chat_vision_fallback_tip")}>{labels.visionFallback}</span>
      ) : null}
      {footer}
      {extraFooter}
    </div>
  );
});

function Part({
  part,
  item,
  isUser,
  labels,
  onOpenNote,
  onOpenPlan,
  onAsk,
  onOpenReport,
  onUndoSection,
  onRegisterCollect,
  onAnswerAnyway,
  onOpenCollectSettings,
  onSearchWeb,
  onOpenWebSettings,
  onSchedule,
  onFollowupNote,
}: {
  part: ChatPart;
  item: ChatItemWithParts;
  isUser: boolean;
  labels: typeof CHAT_BUBBLE_LABELS;
  onOpenNote: (noteId: string) => void;
  onOpenPlan?: (item: ChatItemWithParts) => void;
  onAsk?: () => void;
  onOpenReport?: (r: NonNullable<ChatItemWithParts["report"]>) => void;
  onUndoSection?: () => void;
  onRegisterCollect?: () => void;
  onAnswerAnyway?: () => void;
  onOpenCollectSettings?: () => void;
  onSearchWeb?: () => void;
  onOpenWebSettings?: () => void;
  onSchedule?: (a: ScheduleAction) => void;
  onFollowupNote?: (noteId: string, title: string) => void;
}) {
  switch (part.kind) {
    case "run":
      return <RunChip draft={part.draft} />;
    case "memory":
      return <MemoryChips texts={part.texts} />;
    case "writes":
      return <WriteChips writes={part.writes} stale={part.stale} />;
    case "scheduled":
      return <ScheduledCard scheduled={part.scheduled} onOpenNote={onOpenNote} onFollowup={onFollowupNote} />;
    case "schedule": {
      const { draft, done } = part;
      if (done) {
        return (
          <span className="chat-msg__done" data-testid="chat-schedule-done">
            <span className="chat-msg__done-ok">
              <IconCheck size={13} strokeWidth={2} aria-hidden /> {t("search.chat_section_done")}
            </span>
            {done.noteId ? (
              <button type="button" className="pet-chat__icon-btn" data-testid="chat-schedule-open" aria-label={t("search.chat_open_note")} title={t("search.chat_open_note")} onClick={() => onOpenNote(done.noteId as string)}>
                <IconExternalLink size={13} strokeWidth={2} />
              </button>
            ) : null}
            <button type="button" className="pet-chat__icon-btn" data-testid="chat-schedule-undo" disabled={item.chipBusy} aria-label={t("search.chat_section_undo")} title={t("search.chat_section_undo")} onClick={() => onSchedule?.("undo")}>
              <IconUndo size={13} strokeWidth={2} />
            </button>
          </span>
        );
      }
      const band = draft.kind === "band";
      return (
        <div className="chat-msg__chips" data-testid="chat-schedule">
          <span className="chat-msg__sched" data-testid="chat-schedule-summary">{scheduleSummary(draft)}</span>
          {/* 반복 규칙이 붙은 일정은 습관 체크(routine_today)에도 오른다 — 띠(반복 일정)는 아니다. */}
          <button
            type="button"
            className="pet-chip pet-chip--plan"
            data-testid="chat-schedule-create"
            disabled={item.chipBusy}
            title={band ? t("search.chat_sched_band_tip") : draft.rrule ? t("search.chat_sched_habit_tip") : undefined}
            onClick={() => onSchedule?.("create")}
          >
            {band ? t("search.chat_sched_band") : t("search.chat_sched_create")}
          </button>
          {band ? (
            <button type="button" className="pet-chip" data-testid="chat-schedule-as-event" disabled={item.chipBusy} title={t("search.chat_sched_habit_tip")} onClick={() => onSchedule?.("as_event")}>
              {t("search.chat_sched_as_event")}
            </button>
          ) : null}
        </div>
      );
    }
    case "view":
      return <ViewChips views={part.views} onOpenNote={onOpenNote} />;
    case "capability": {
      const webNotice = part.capability === "search_unconfigured" || part.capability === "web_off";
      return (
        <div className="chat-msg__chips" data-testid="chat-capability">
          {webNotice && onOpenWebSettings ? (
            <button type="button" className="pet-chip pet-chip--plan" data-testid="chat-cap-web-settings" onClick={onOpenWebSettings}>
              {t("search.chat_cap_web_settings")}
            </button>
          ) : null}
          {!webNotice && onSearchWeb ? (
            <button type="button" className="pet-chip pet-chip--plan" data-testid="chat-cap-search-web" disabled={item.chipBusy} onClick={onSearchWeb}>
              {t("search.chat_cap_search_web")}
            </button>
          ) : null}
          {onAnswerAnyway ? (
            <button type="button" className="pet-chip pet-chip--plan" data-testid="chat-cap-answer-anyway" disabled={item.chipBusy} onClick={onAnswerAnyway}>
              {t("search.chat_cap_answer_anyway")}
            </button>
          ) : null}
          {!webNotice && onOpenCollectSettings ? (
            <button type="button" className="pet-chip" data-testid="chat-cap-register-source" onClick={onOpenCollectSettings}>
              {t("search.chat_cap_register_source")}
            </button>
          ) : null}
        </div>
      );
    }
    case "stale":
      return (
        <span className="chat-msg__stale" data-testid="chat-stale-badge" title={t("search.chat_stale_badge_tip")}>
          {t("search.chat_stale_badge")}
        </span>
      );
    case "collect":
      return (
        <div className="chat-msg__chips">
          {part.result ? (
            <span className="chat-msg__done" data-testid="chat-collect-done">{part.result}</span>
          ) : (
            <button
              type="button"
              className="pet-chip pet-chip--plan"
              data-testid="chat-collect-register"
              disabled={item.chipBusy}
              title={part.target}
              onClick={onRegisterCollect}
            >
              {part.target ? t("search.chat_collect_register_chip_target", { target: [...part.target].length > 40 ? `${[...part.target].slice(0, 40).join("")}…` : part.target }) : t("search.chat_collect_register_chip")}
            </button>
          )}
        </div>
      );
    case "report":
      return <ReportDeliveryCard report={part.report} onOpen={() => onOpenReport?.(part.report)} intent={reportIntent} />;
    case "step":
      return <StepLine steps={part.steps} seconds={part.seconds} evidence={item.hits?.length ?? 0} onOpenNote={onOpenNote} />;
    case "question":
      return (
        <div className="chat-msg__chips">
          <button type="button" className="pet-chip pet-chip--plan" data-testid="chat-ask-decision" onClick={onAsk}>
            {t("search.chat_decision_ask")}
          </button>
        </div>
      );
    case "context": {
      // 읽기 전용 — 보낸 뒤에도 그 턴의 칩이 남는다. 호버하면 실제로 전달된 프롬프트가 툴팁.
      const tip = clampTooltip(part.prompt);
      const notice = droppedNotice(part.chips);
      return (
        <div className="chat-msg__ctx" data-testid="chat-msg-ctx">
          <div className="askai-ctxstrip">
            {part.chips.map((c, i) => {
              const Icon = c.kind === "preset" ? IconSparkles : c.kind === "note" ? IconNote : c.kind === "image" ? IconImage : IconPaperclip;
              return (
                <span key={`${c.kind}-${i}`} className="askai-ctxstrip__chip" data-k={c.kind}>
                  <span
                    className="askai-ctxstrip__item"
                    data-readonly="true"
                    data-active={c.state === "dropped" ? "false" : undefined}
                    data-testid="chat-msg-ctx-chip"
                    tabIndex={0}
                    title={tip || undefined}
                  >
                    <Icon size={12} strokeWidth={1.8} aria-hidden />
                    <span className="askai-ctxstrip__label">{c.label}</span>
                  </span>
                </span>
              );
            })}
          </div>
          {notice ? <span className="chat-msg__ctx-notice" data-testid="chat-msg-ctx-notice">{notice}</span> : null}
        </div>
      );
    }
    case "attachment":
      return part.attaches?.length ? (
        <div className="pet-chat__thumbs">
          {part.attaches.map((a, idx) =>
            item.context?.length && !(a.kind === "image" && a.previewUrl) ? null : a.kind === "image" && a.previewUrl ? (
              <img key={`${a.name}-${idx}`} className="pet-chat__thumb" src={a.previewUrl} alt={a.name} />
            ) : (
              <span key={`${a.name}-${idx}`} className="pet-chat__file-chip">
                <IconFile size={12} strokeWidth={1.8} />
                {a.name}
              </span>
            ),
          )}
        </div>
      ) : part.imagePreview ? (
        <img className="pet-chat__thumb" src={part.imagePreview} alt="" />
      ) : null;
    case "text":
      if (isUser) return <UserText item={item} body={part.text} />;
      // 실패 줄은 우리가 쓴 고정 문구다 — 마크다운으로 해석할 이유가 없다.
      if (item.failed) return <ChatFailureCard title={part.text} />;
      // 지연 로드 — 받기 전엔 글자 그대로(깜빡임 없이 읽힌다), 받으면 마크다운으로 바뀐다.
      return (
        <Suspense fallback={<span className="chat-msg__plain">{part.text}</span>}>
          <LazyChatMarkdown text={part.text} onOpenNote={onOpenNote} formats />
        </Suspense>
      );
    case "evidence":
      return <ChatSearchToolCard hits={part.hits} onOpen={onOpenNote} variant={part.variant} />;
    case "plan":
      return (
        <div className="chat-msg__chips">
          {part.noteId ? (
            <button type="button" className="pet-chip" onClick={() => onOpenNote(part.noteId as string)}>
              {part.noteTitle || labels.openNote}
            </button>
          ) : null}
          {part.section === "insert" ? (
            <button
              type="button"
              className="pet-chip pet-chip--plan"
              data-testid="chat-insert-section"
              disabled={item.chipBusy}
              onClick={() => onOpenPlan?.(item)}
            >
              {labels.insertSection}
            </button>
          ) : null}
          {part.section === "done" && part.done ? (
            <span className="chat-msg__done" data-testid="chat-section-done">
              <span className="chat-msg__done-ok">
                <IconCheck size={13} strokeWidth={2} aria-hidden /> {t("search.chat_section_done")}
              </span>
              <button type="button" className="pet-chat__icon-btn" data-testid="chat-section-done-open" aria-label={t("search.chat_open_note")} title={t("search.chat_open_note")} onClick={() => onOpenNote(part.done!.noteId)}>
                <IconExternalLink size={13} strokeWidth={2} />
              </button>
              <button type="button" className="pet-chat__icon-btn" data-testid="chat-section-done-undo" disabled={item.chipBusy} aria-label={t("search.chat_section_undo")} title={t("search.chat_section_undo")} onClick={onUndoSection}>
                <IconUndo size={13} strokeWidth={2} />
              </button>
            </span>
          ) : null}
          {onOpenPlan && (part.planKind || part.planId) ? (
            <button
              type="button"
              className="pet-chip pet-chip--plan"
              data-testid="chat-plan-chip"
              onClick={() => onOpenPlan(item)}
            >
              {part.planKind === "fill_note"
                ? labels.planFill
                : part.planKind === "rename_plan" || part.planKind === "prune_plan"
                  ? labels.planDetails
                  : labels.planChip}
            </button>
          ) : null}
        </div>
      );
  }
}

/** 보기 칩(W4) — 접힘 기본, 누르면 그 도구가 돌려준 값을 말풍선 폭 안에 펼친다. 패널은 지연 로드. */
const viewIntent = preloadIntentProps(ChatViewPanel);
const reportIntent = preloadIntentProps(ReportModal);
function ViewChips({ views, onOpenNote }: { views: PetChatView[]; onOpenNote: (noteId: string) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const shown = open === null ? null : views[open];
  return (
    <div className="chat-msg__view" data-testid="chat-view">
      <div className="chat-msg__chips">
        {views.map((v, i) => (
          <button key={i} type="button" className="pet-chip" data-testid="chat-view-chip" aria-expanded={open === i} title={t("search.chat_view_tip")} {...viewIntent} onClick={() => setOpen(open === i ? null : i)}>
            {viewLabel(v)}
          </button>
        ))}
      </div>
      {shown ? (
        <Suspense fallback={null}>
          <ChatViewPanel view={shown} onOpenNote={onOpenNote} />
        </Suspense>
      ) : null}
    </div>
  );
}

/** 단계 줄 — 기본 접힘(좁은 폭 우선, GRILL §4-4). 중성색 — 실행 칩이 아니다. */
function StepLine({ steps, seconds, evidence, onOpenNote }: { steps: ChatStep[]; seconds: number; evidence: number; onOpenNote: (noteId: string) => void }) {
  const [open, setOpen] = useState(false);
  const shown = steps.filter((s) => s.step !== "done");
  return (
    <div className="chat-msg__steps">
      <button type="button" className="chat-msg__steps-toggle" aria-expanded={open} data-testid="chat-step-summary" title={t("search.chat_step_summary_tip", { n: evidence, k: shown.length, t: seconds })} aria-label={t("search.chat_step_summary_tip", { n: evidence, k: shown.length, t: seconds })} onClick={() => setOpen((v) => !v)}>
        <IconSearch size={12} strokeWidth={1.8} aria-hidden />
        {t("search.chat_step_summary", { n: evidence, t: seconds })}
      </button>
      {open ? (
        <ol className="chat-msg__steps-list">
          {shown.map((s, i) => (
            <li key={i}>
              {stepLabel(s)}
              {s.detail ? (
                <span className="chat-msg__step-detail" data-testid="chat-step-detail">
                  {s.detail.tool ? <span>{t("search.chat_step_detail_tool", { tool: s.detail.tool })}</span> : null}
                  {s.detail.query ? <span>{t("search.chat_step_detail_query", { q: s.detail.query })}</span> : null}
                  {s.detail.ok === false ? <span>{t("search.chat_step_detail_refused")}</span> : null}
                  {s.detail.notes?.map((n) => (
                    <button key={n.id} type="button" className="pet-chip" data-testid="chat-step-note" onClick={() => onOpenNote(n.id)}>
                      {n.title || t("search.chat_open_note")}
                    </button>
                  ))}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export function stepLabel(s: { step: string; n?: number; failed_step?: string }): string {
  switch (s.step) {
    case "searching":
      return t("search.chat_step_searching");
    case "read":
      return t("search.chat_step_read", { n: s.n ?? 1 });
    case "writing":
      return t("search.chat_step_writing");
    case "cap":
      return t("search.chat_step_cap");
    case "section_ready":
      return t("search.chat_step_section_ready");
    case "failed":
      return t("search.chat_step_failed", { step: stepLabel({ step: s.failed_step ?? "" }) });
    default:
      return s.step;
  }
}

/** 프리셋으로 보낸 메시지는 이름표로 접고, 누르면 실제 전달 본문을 펼친다(ChatBubble 과 같은 규칙). */
function UserText({ item, body }: { item: ChatItemWithParts; body: string }) {
  const [expanded, setExpanded] = useState(false);
  if (body === item.text) return <span className="chat-msg__plain">{body}</span>;
  return (
    <button
      type="button"
      className="pet-chat__preset-reveal"
      data-testid="chat-preset-reveal"
      onClick={() => setExpanded((v) => !v)}
    >
      {expanded ? item.text : `[${body}]`}
    </button>
  );
}
