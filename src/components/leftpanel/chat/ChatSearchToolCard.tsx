import type { PetSearchHit } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { displayTitle } from "../../../stores/notes";
import { IconNote, IconSearch } from "../../icons";

export interface ChatSearchToolCardProps {
  hits: PetSearchHit[];
  onOpen: (noteId: string) => void;
  /** "search" = 검색 액션 결과(머리말 "검색"), 기본 "evidence" = 답변 근거("참고한 노트"). */
  variant?: "evidence" | "search";
}

export function ChatSearchToolCard({ hits, onOpen, variant = "evidence" }: ChatSearchToolCardProps) {
  return (
    <div className="chat-evidence" data-testid="chat-search-tool-card">
      <div className="chat-evidence__bar">
        <span
          className="chat-evidence__head"
          title={t(variant === "search" ? "search.chat_search_tool" : "search.chat_evidence_tip")}
          aria-label={t(variant === "search" ? "search.chat_search_tool" : "search.chat_evidence_tip")}
        >
          {variant === "search" ? <IconSearch size={12} strokeWidth={1.8} aria-hidden /> : <IconNote size={12} strokeWidth={1.8} aria-hidden />}
        </span>
        <span>{hits.length}</span>
      </div>
      <ul className="pet-hits" style={{ margin: 0 }}>
        {hits.map((h) => (
          <li key={h.note_id}>
            <button type="button" className="pet-hit" onClick={() => onOpen(h.note_id)}>
              <strong>{displayTitle(h.title)}</strong>
              <span>{h.snippet}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
