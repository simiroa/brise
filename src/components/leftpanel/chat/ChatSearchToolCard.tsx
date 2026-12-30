import { useState } from "react";
import type { PetSearchHit } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { displayTitle } from "../../../stores/notes";
import { IconCaret, IconNote, IconSearch } from "../../icons";
import { ChatCard } from "./ChatCard";
import { chatNoteRow } from "./noteRow";
import { AskNote } from "./AskIcon";
import "./chatBlocks.css";

export interface ChatSearchToolCardProps {
  hits: PetSearchHit[];
  onOpen: (noteId: string) => void;
  /** "search" = 검색 액션 결과(머리말 "검색"), 기본 "evidence" = 답변 근거("참고한 노트"). */
  variant?: "evidence" | "search";
  /** 주 결과 카드가 따로 있는 답 — 한 줄로 접힌 채 시작한다. */
  folded?: boolean;
}

/** 발췌에서 마크다운 표시를 벗긴다(`- [ ]` · `##` · `**` · 링크) — 한 줄 발췌라 구조는 어차피 안 보인다. */
export function plainSnippet(s: string): string {
  return s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(^|\s)(?:[-*+]|\d+\.)\s+\[[ xX]\](?=\s|$)/g, "$1")
    .replace(/(^|\n)\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 근거·검색 카드 — 중성색(원칙 5). 줄마다 제목 왼쪽 · 발췌 오른쪽(좁으면 아래). 줄은 끌 수 있다(chatNoteRow). */
export function ChatSearchToolCard({ hits, onOpen, variant = "evidence", folded }: ChatSearchToolCardProps) {
  const Icon = variant === "search" ? IconSearch : IconNote;
  const [open, setOpen] = useState(!folded);
  const head = (
    <>
      <Icon size={12} strokeWidth={1.8} aria-hidden />
      <span>{t(variant === "search" ? "search.chat_search_tool" : "search.chat_evidence_tip")}</span>
      <span className="chat-card__count">{hits.length}</span>
    </>
  );
  return (
    <ChatCard testId="chat-search-tool-card">
      {folded ? (
        <button type="button" className="chat-card__head chat-card__head--btn" data-testid="chat-evidence-fold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {head}
          <IconCaret dir={open ? "up" : "down"} size={13} />
        </button>
      ) : (
        <div className="chat-card__head">{head}</div>
      )}
      {open ? (
        <ul className="chat-rows">
          {hits.map((h) => (
            <li key={h.note_id} className="chat-askable" data-chat-ask="">
              <button type="button" className="chat-row" {...chatNoteRow(h.note_id, h.title, onOpen)}>
                <span className="chat-row__title">{displayTitle(h.title)}</span>
                <span className="chat-row__meta">{plainSnippet(h.snippet)}</span>
              </button>
              <AskNote id={h.note_id} title={h.title} />
            </li>
          ))}
        </ul>
      ) : null}
    </ChatCard>
  );
}
