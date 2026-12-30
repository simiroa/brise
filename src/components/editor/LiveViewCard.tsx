import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LiveViewResult, PetChatView } from "../../lib/commands.gen";
import { useLiveView } from "../../lib/liveViewStore";
import { useNotesStore } from "../../stores/notes";
import { ChatViewPanel } from "../leftpanel/chat/ChatViewPanel";
import { IconEdit } from "../icons";
import { t } from "../../i18n/t";
import { missingText } from "../../lib/viewBlock/missing";
import { reportFallback } from "../../lib/diag";
import "../leftpanel/chat/chat.css";

export interface LiveViewCardProps {
  source: string;
  /** 조건 글이 펼쳐져 있다 — 고치는 동안은 앞선 조건의 카드를 그대로 둔다. */
  open: boolean;
  noteId?: string;
  onToggle: () => void;
  onValid: (source: string, ok: boolean) => void;
}

function titleOf(r: LiveViewResult): string {
  if (r.title) return r.title;
  const d = (r.data ?? {}) as { from?: string; to?: string };
  switch (r.tool) {
    case "note_query":
      return t("liveView.notes");
    case "dashboard_calendar":
      return d.from === d.to ? t("liveView.schedule_day", { from: d.from ?? "" }) : t("liveView.schedule", { from: d.from ?? "", to: d.to ?? "" });
    case "dashboard_board":
      return t("liveView.board");
    case "tag_counts":
      return t("liveView.tags");
    case "habit_today":
      return t("liveView.habits");
    case "sheet_block":
    case "section_block":
    case "video_block":
    case "point_block":
      return t("liveView.block");
    default:
      return t("liveView.routines");
  }
}

/** K6 데이터 블록(시트·섹션·영상) — 값 계산·그리기는 지연 청크(build.tsx). 챗 보기 패널이 모르는 tool 이라 이 길로 그린다. */
const BLOCK_TOOLS = new Set(["sheet_block", "section_block", "video_block", "point_block"]);
function BlockBody({ result }: { result: LiveViewResult }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    void import("../../lib/viewBlock/build")
      .then((m) => m.buildBlock(result))
      .then((node) => live && host.current?.replaceChildren(node))
      .catch(() => reportFallback("view-block", "card_failed"));
    return () => {
      live = false;
    };
  }, [result]);
  return <div ref={host} className="live-view__block" data-testid="live-view-block" />;
}

/**
 * 카드의 노트 열기 — 본문의 위키링크와 **같은 길**이다: 이 자리에서 `note://` 링크를 누른 것으로 흘려보내, 편집기·분리 창·폰이 각자의 이동 규칙
 * (저장 비우기·본 창에 열기·화면 전환)을 그대로 쓴다. 아무도 안 받으면(읽기 프리뷰) 이 창에서 연다.
 */
export function openNoteFrom(el: HTMLElement | null, noteId: string): void {
  let handled = false;
  if (el?.isConnected) {
    const a = document.createElement("a");
    a.href = `note://${noteId}`;
    a.hidden = true;
    el.append(a);
    const last = (e: Event) => {
      handled = e.defaultPrevented;
      e.preventDefault(); // 웹뷰가 note:// 로 나가지 않게
    };
    window.addEventListener("click", last);
    a.click();
    window.removeEventListener("click", last);
    a.remove();
  }
  if (!handled) void useNotesStore.getState().selectNote(noteId);
}

/** 살아 있는 보기 카드(W10) — 머리(이름·조건 보기) + 챗 보기 패널(같은 화면). 값은 저장하지 않고 읽은 것을 그린다. */
export function LiveViewCard({ source, open, noteId, onToggle, onValid }: LiveViewCardProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !ref.current) return;
    const io = new IntersectionObserver((es) => setVisible(es[es.length - 1].isIntersecting), { rootMargin: "200px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, []);
  // 글을 고치는 동안은 고치기 전 조건으로 — 한 글자마다 읽지 않는다.
  const [shown, setShown] = useState(source);
  if (!open && shown !== source) setShown(source);
  const { result, at, failed } = useLiveView(shown, noteId, visible);
  useLayoutEffect(() => {
    if (result) onValid(shown, result.valid);
  }, [result, shown, onValid]);
  const view = useMemo<PetChatView | null>(() => (result?.valid ? { tool: result.tool, data: result.data } : null), [result]);
  const sourceLabel = t(open ? "liveView.hide_source" : "liveView.show_source");
  return (
    <div ref={ref} className="chat-card" data-testid="live-view" data-tool={result?.tool}>
      <div className="chat-card__head">
        <span className="live-view__title">{result?.valid ? titleOf(result) : t(failed ? "liveView.failed" : "liveView.loading")}</span>
        <button type="button" className="icon-btn icon-btn--sm" data-testid="live-view-source" aria-pressed={open} aria-label={sourceLabel} title={sourceLabel} onMouseDown={(e) => e.preventDefault()} onClick={onToggle}>
          <IconEdit size={13} strokeWidth={2} />
        </button>
      </div>
      {result?.missing.length ? (
        <div className="chat-view">
          {result.missing.map((m, i) => (
            <span key={i} className="chat-view__empty" data-testid="live-view-missing">
              {missingText(m.kind, m.name)}
            </span>
          ))}
        </div>
      ) : result?.valid && BLOCK_TOOLS.has(result.tool) ? (
        <BlockBody result={result} />
      ) : view ? (
        <ChatViewPanel view={view} createdAt={at} live onOpenNote={(id) => openNoteFrom(ref.current?.closest<HTMLElement>(".brise-code-block") ?? null, id)} />
      ) : null}
      {result?.capped ? <span className="chat-view__empty">{t("liveView.capped")}</span> : null}
      {failed && result ? <span className="chat-view__empty">{t("liveView.stale")}</span> : null}
    </div>
  );
}
