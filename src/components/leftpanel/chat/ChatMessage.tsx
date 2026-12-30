import { Fragment, memo, Suspense, useCallback, useMemo, useState, type HTMLAttributes, type ReactNode } from "react";
import { ChatTurnContext } from "./formats/turnContext";
import { sameNotes, turnNotes, viewNoteIds } from "./formats/turnContext";
import { CHAT_BUBBLE_LABELS } from "../../../plugins/pet/ChatBubble";
import { IconCaret, IconFile, IconImage, IconNote, IconPaperclip, IconSearch, IconSparkles } from "../../icons";
import { droppedNotice } from "../../../lib/chatContext";
import { clampTooltip } from "../../../lib/chatPreset";
import { ChatViewPanel, LazyChatMarkdown, LazyChatSearchToolCard, LazyCreateCard, LazyMemoryChips, LazyRunChip, LazyScheduleCard, LazyScheduledCard, LazyWriteChips, ReportModal } from "../../../lazySurfaces";
import { preloadIntentProps } from "../../../lib/lazyPreload";
import { viewLabel } from "./chatViews";
import { ChatFailureCard } from "./ChatFailureCard";
import { ReportDeliveryCard } from "./ReportDeliveryCard";
import { ChatCard, DoneState } from "./ChatCard";
import { isBrowser } from "../../../lib/env";
import { chatParts, type ScheduleAction, type ChatItemWithParts, type ChatPart, type ChatStep } from "./chatParts";
import type { PetChatView } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import "./chat.css";

/** 펼침 연출을 이미 재생한 답(createdAt) — 같은 답이 다시 마운트돼도 한 번만. 세션 한정. */
const revealed = new Set<string>();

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
  hidePlanChip,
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
  /** 모바일처럼 plan 모달을 열 수 없는 호스트는 plan 칩(`chat-plan-chip`)을 숨기고 섹션 넣기 카드만 남긴다. */
  hidePlanChip?: boolean;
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
  // 단계 연출 — 이번 세션에 막 끝난 턴(step 파트는 세션 한정)의 첫 마운트에만. 다시 마운트되면 정지 화면.
  const [reveal] = useState(() => {
    const live = !isUser && !item.failed && !!item.parts?.some((p) => p.kind === "step");
    const key = item.createdAt ?? "";
    if (!live || !key || revealed.has(key)) return false;
    revealed.add(key);
    return true;
  });
  // 노트 카드(```notes)로 보인 노트 — 근거 카드에서 뺀다(W5). 블록마다 한 묶음, 사라지면 되돌린다.
  const [shown, setShown] = useState<Shown[]>([]);
  const onNotesShown = useCallback((ids: string[], replacesView = false) => {
    const entry = { ids, replacesView };
    setShown((p) => [...p, entry]);
    return () => setShown((p) => p.filter((x) => x !== entry));
  }, []);
  return (
    <div
      {...rootProps?.(index)}
      className={`chat-msg chat-msg--${item.role}${item.failed ? " chat-msg--failed" : ""}`}
      data-chat-bubble=""
      data-failed={item.failed ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-reveal={reveal ? "" : undefined}
    >
      {parts.map((part, i) => (
        <Part
          key={`${part.kind}-${i}`}
          part={part}
          item={item}
          shown={shown}
          onNotesShown={onNotesShown}
          isUser={isUser}
          labels={labels}
          onOpenNote={onOpenNote}
          onOpenPlan={onOpenPlan ? (row) => onOpenPlan(row, index) : undefined}
          hidePlanChip={hidePlanChip}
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

/** 카드가 보인 노트 한 묶음. */
interface Shown {
  ids: string[];
  replacesView: boolean;
}

function Part({
  part,
  item,
  shown,
  onNotesShown,
  isUser,
  labels,
  onOpenNote,
  onOpenPlan,
  hidePlanChip,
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
  shown: Shown[];
  onNotesShown: (ids: string[], replacesView?: boolean) => () => void;
  isUser: boolean;
  labels: typeof CHAT_BUBBLE_LABELS;
  onOpenNote: (noteId: string) => void;
  onOpenPlan?: (item: ChatItemWithParts) => void;
  hidePlanChip?: boolean;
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
      return (
        <Suspense fallback={null}>
          <LazyRunChip draft={part.draft} />
        </Suspense>
      );
    case "memory":
      return (
        <Suspense fallback={null}>
          <LazyMemoryChips texts={part.texts} />
        </Suspense>
      );
    case "writes":
      // 폰(원격)은 한 건만 적용할 수 있다(PLAN-2026-12-02 B1 — 원격 가드가 묶음을 400) — 묶음은 그리지 않는다(WriteChips 도 같은 판정).
      return isBrowser() && part.writes.length !== 1 ? null : (
        <Suspense fallback={null}>
          <LazyWriteChips writes={part.writes} stale={part.stale} applied={part.applied} />
        </Suspense>
      );
    case "scheduled":
      return (
        <Suspense fallback={null}>
          <LazyScheduledCard scheduled={part.scheduled} onOpenNote={onOpenNote} onFollowup={onFollowupNote} />
        </Suspense>
      );
    case "schedule":
      return (
        <Suspense fallback={null}>
          <LazyScheduleCard draft={part.draft} done={part.done} busy={item.chipBusy} onOpenNote={onOpenNote} onSchedule={onSchedule} />
        </Suspense>
      );
    case "view": {
      // 노트 카드(```notes)가 같은 노트들을 이미 보였으면 보기 카드는 내지 않는다 — 그 바닥 동작은 노트 카드가 갖는다(W8).
      const views = part.views.filter((v) => !shown.some((s) => s.replacesView && sameNotes(viewNoteIds(v), s.ids)));
      if (!views.length) return null;
      return <ViewChips views={views} openFirst={views.length === 1 && !item.text.includes("```notes")} createdAt={item.createdAt} onOpenNote={onOpenNote} />;
    }
    case "capability": {
      const webNotice = part.capability === "search_unconfigured" || part.capability === "web_off";
      return (
        <div className="chat-acts" data-testid="chat-capability">
          {webNotice && onOpenWebSettings ? (
            <button type="button" className="btn btn--sm" data-testid="chat-cap-web-settings" onClick={onOpenWebSettings}>
              {t("search.chat_cap_web_settings")}
            </button>
          ) : null}
          {!webNotice && onSearchWeb ? (
            <button type="button" className="btn btn--sm" data-testid="chat-cap-search-web" disabled={item.chipBusy} onClick={onSearchWeb}>
              {t("search.chat_cap_search_web")}
            </button>
          ) : null}
          {onAnswerAnyway ? (
            <button type="button" className="btn btn--sm" data-testid="chat-cap-answer-anyway" disabled={item.chipBusy} onClick={onAnswerAnyway}>
              {t("search.chat_cap_answer_anyway")}
            </button>
          ) : null}
          {!webNotice && onOpenCollectSettings ? (
            <button type="button" className="chip-btn" data-testid="chat-cap-register-source" onClick={onOpenCollectSettings}>
              {t("search.chat_cap_register_source")}
            </button>
          ) : null}
        </div>
      );
    }
    case "stale":
      return (
        <span className="badge chat-msg__stale" data-testid="chat-stale-badge" title={t("search.chat_stale_badge_tip")}>
          {t("search.chat_stale_badge")}
        </span>
      );
    case "collect":
      return (
        <div className="chat-acts">
          {part.result ? (
            <span className="chat-card__note" data-testid="chat-collect-done">{part.result}</span>
          ) : (
            <button type="button" className="btn btn--sm" data-testid="chat-collect-register" disabled={item.chipBusy} title={part.target} onClick={onRegisterCollect}>
              {part.target ? t("search.chat_collect_register_chip_target", { target: [...part.target].length > 40 ? `${[...part.target].slice(0, 40).join("")}…` : part.target }) : t("search.chat_collect_register_chip")}
            </button>
          )}
        </div>
      );
    case "report":
      return <ReportDeliveryCard report={part.report} onOpen={() => onOpenReport?.(part.report)} intent={reportIntent} />;
    case "step":
      return <StepLine steps={part.steps} seconds={part.seconds} evidence={evidenceCount(item, part.steps)} onOpenNote={onOpenNote} />;
    case "question":
      return (
        <div className="chat-acts">
          <button type="button" className="btn btn--sm" data-testid="chat-ask-decision" onClick={onAsk}>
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
        <AnswerText item={item} text={part.text} onOpenNote={onOpenNote} onNotesShown={onNotesShown} />
      );
    case "evidence": {
      const hits = part.hits.filter((h) => !shown.some((s) => s.ids.includes(h.note_id)));
      return hits.length ? (
        <Suspense fallback={null}>
          <LazyChatSearchToolCard hits={hits} onOpen={onOpenNote} variant={part.variant} folded={part.folded} />
        </Suspense>
      ) : null;
    }
    case "plan": {
      const { section, done } = part;
      const planBtn =
        !hidePlanChip && onOpenPlan && (part.planKind || part.planId) ? (
          <button type="button" className="btn btn-primary btn--sm" data-testid="chat-plan-chip" onClick={() => onOpenPlan(item)}>
            {part.planKind === "fill_note" ? labels.planFill : part.planKind === "rename_plan" || part.planKind === "prune_plan" ? labels.planDetails : labels.planChip}
          </button>
        ) : null;
      const openBtn = part.noteId ? (
        <button type="button" className="chip-btn" onClick={() => onOpenNote(part.noteId as string)}>
          {part.noteTitle || labels.openNote}
        </button>
      ) : null;
      /* C3: 웹·수집 글을 읽은 턴이 만든 노트·섹션 — 쓰기 제안과 같은 배지(인젝션이 고른 내용일 수 있다). */
      const web =
        part.fromWeb && (section === "insert" || part.noteId) ? (
          <span className="badge chat-card__lead" data-tone="warn" data-testid="chat-plan-web" title={t("search.chat_writes_from_web_tip")}>{t("search.chat_writes_from_web")}</span>
        ) : null;
      if (!section) {
        return (
          <div className="chat-acts">
            {web}
            {openBtn}
            {planBtn}
          </div>
        );
      }
      // 만들고 채우기 카드(chat-answer-ui W4·W6) — 제안 본문과 [넣기]가 한 카드, 넣은 뒤에도 같은 자리.
      return (
        <ChatCard
          testId="chat-plan-card"
          foot={
            <>
              {web}
              {openBtn}
              {section === "insert" ? (
                <button type="button" className="btn btn-primary btn--sm" data-testid="chat-insert-section" disabled={item.chipBusy} onClick={() => onOpenPlan?.(item)}>
                  {labels.insertSection}
                </button>
              ) : done ? (
                <DoneState id="chat-section" busy={item.chipBusy} onOpen={() => onOpenNote(done.noteId)} onUndo={onUndoSection} />
              ) : section === "lost" ? (
                <span className="chat-card__note" data-testid="chat-section-lost">{t("search.chat_section_lost")}</span>
              ) : null}
              {planBtn}
            </>
          }
        >
          {section === "insert" && item.sectionBody ? (
            <Suspense fallback={null}>
              <LazyCreateCard title={item.sectionTitle} body={item.sectionBody} onOpenNote={onOpenNote} />
            </Suspense>
          ) : item.sectionTitle ? (
            <div className="chat-card__body">
              <div className="chat-card__title">{item.sectionTitle}</div>
              {section === "lost" && item.sectionOutline?.length ? <div className="chat-card__note">{item.sectionOutline.join(" · ")}</div> : null}
            </div>
          ) : null}
        </ChatCard>
      );
    }
  }
}

/** AI 답 본문 — 노트 참조 블록이 이번 턴 근거(hits·views) 안에서만 풀리게 턴 맥락을 내려준다(chat-answer-ui W2). */
function AnswerText({ item, text, onOpenNote, onNotesShown }: { item: ChatItemWithParts; text: string; onOpenNote: (noteId: string) => void; onNotesShown: (ids: string[], replacesView?: boolean) => () => void }) {
  const notes = useMemo(() => turnNotes(item.hits, item.views), [item.hits, item.views]);
  const turn = useMemo(() => ({ notes, views: item.views, createdAt: item.createdAt, onOpenNote, onNotesShown }), [notes, item.views, item.createdAt, onOpenNote, onNotesShown]);
  return (
    <ChatTurnContext.Provider value={turn}>
      <Suspense fallback={<span className="chat-msg__plain">{text}</span>}>
        <LazyChatMarkdown text={text} onOpenNote={onOpenNote} formats />
      </Suspense>
    </ChatTurnContext.Provider>
  );
}

/** 보기 칩(W4) — 보기가 하나뿐이면 그게 주 결과라 펼친 채로(chat-answer-ui W2), 여럿이면 접힘. 패널은 지연 로드. */
const viewIntent = preloadIntentProps(ChatViewPanel);
const reportIntent = preloadIntentProps(ReportModal);
function ViewChips({ views, openFirst, createdAt, onOpenNote }: { views: PetChatView[]; openFirst: boolean; createdAt?: string; onOpenNote: (noteId: string) => void }) {
  const [open, setOpen] = useState<number | null>(openFirst ? 0 : null);
  return (
    <ChatCard testId="chat-view">
      {views.map((v, i) => (
        <Fragment key={i}>
          <button type="button" className="chat-card__head chat-card__head--btn" data-testid="chat-view-chip" aria-expanded={open === i} title={t("search.chat_view_tip")} {...viewIntent} onClick={() => setOpen(open === i ? null : i)}>
            <span>{viewLabel(v)}</span>
            <IconCaret dir={open === i ? "up" : "down"} size={13} />
          </button>
          {open === i ? (
            <Suspense fallback={null}>
              <ChatViewPanel view={v} createdAt={createdAt} onOpenNote={onOpenNote} />
            </Suspense>
          ) : null}
        </Fragment>
      ))}
    </ChatCard>
  );
}

/** 이 턴이 실제로 본 노트 수 — 근거(hits)·보기(views)·단계가 읽은 노트를 합쳐 센다(show_evidence 가 꺼진 턴은 hits 가 비어 있다, W8). */
function evidenceCount(item: ChatItemWithParts, steps: ChatStep[]): number {
  const ids = new Set(turnNotes(item.hits, item.views).map((n) => n.id));
  for (const s of steps) for (const n of s.detail?.notes ?? []) ids.add(n.id);
  return ids.size;
}

/** 단계 줄 — 기본 접힘(좁은 폭 우선, GRILL §4-4). 중성색 — 실행 칩이 아니다. */
function StepLine({ steps, seconds, evidence, onOpenNote }: { steps: ChatStep[]; seconds: number; evidence: number; onOpenNote: (noteId: string) => void }) {
  const [open, setOpen] = useState(false);
  const shown = steps.filter((s) => s.step !== "done");
  // 노트가 아닌 것(습관·집계)만 읽었거나 아무것도 안 읽은 턴은 "근거 0개"라고 말하지 않는다 — 시간만.
  const summary = evidence ? t("search.chat_step_summary", { n: evidence, t: seconds }) : t("search.chat_step_summary_time", { t: seconds });
  const tip = evidence ? t("search.chat_step_summary_tip", { n: evidence, k: shown.length, t: seconds }) : t("search.chat_step_summary_time_tip", { k: shown.length, t: seconds });
  return (
    <div className="chat-msg__steps">
      <button type="button" className="chat-msg__steps-toggle" aria-expanded={open} data-testid="chat-step-summary" title={tip} aria-label={tip} onClick={() => setOpen((v) => !v)}>
        <IconSearch size={12} strokeWidth={1.8} aria-hidden />
        {summary}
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
                    <button key={n.id} type="button" className="chip-btn" data-testid="chat-step-note" onClick={() => onOpenNote(n.id)}>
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
