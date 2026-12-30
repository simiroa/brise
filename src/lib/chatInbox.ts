import { create } from "zustand";

/**
 * 챗에 얹은 앱의 것(chat-answer-ui W8) — **값이 아니라 가리킴**이다. 보낼 때 칩 목록(`pet_chat.context`)에 실려 가고, 값은 서버가
 * 그 순간 앱에서 읽는다(Rust repo::pet::context_refs). `text` 만 화면에서 고른 글 그대로.
 */
export type ChatRef =
  | { t: "column"; status: string | null }
  | { t: "day"; day: string }
  | { t: "sheet"; section_id: string; range: string }
  | { t: "node"; section_id: string; node_id: string }
  | { t: "proposal"; write_id: string }
  /** `src` = 그 줄이 나온 답의 created_at — 바깥 글(웹)에서 온 답이면 다음 제안이 물려받는다(서버가 판정, 모르면 바깥 글로 본다). */
  | { t: "text"; text: string; src?: string };

export interface ChatRefChip {
  label: string;
  ref: ChatRef;
  active: boolean;
}

/** 서버가 한 턴에 푸는 수(context_refs::MAX_REFS). */
export const CHAT_REFS_MAX = 6;

/** 챗 밖(칸반·달력·시트·관계도·카드)에서 챗 입력창으로 — 입력창은 여기서 꺼내 간다. 보내지 않는다: 글과 칩만 놓인다. */
interface ChatInbox {
  refs: ChatRefChip[];
  /** 아직 꺼내 가지 않은 노트 칩·덧붙일 글. */
  noteIds: string[];
  draft: string;
  add: (chip: Omit<ChatRefChip, "active">) => boolean;
  put: (x: { noteId?: string; draft?: string }) => void;
  take: () => { noteIds: string[]; draft: string };
}

const key = (r: ChatRef) => JSON.stringify(r);

export const useChatInbox = create<ChatInbox>((set, get) => ({
  refs: [],
  noteIds: [],
  draft: "",
  add: (chip) => {
    const { refs } = get();
    if (refs.some((r) => key(r.ref) === key(chip.ref))) return true;
    if (refs.length >= CHAT_REFS_MAX) return false;
    set({ refs: [...refs, { ...chip, active: true }] });
    return true;
  },
  put: ({ noteId, draft }) =>
    set((s) => ({
      noteIds: noteId && !s.noteIds.includes(noteId) ? [...s.noteIds, noteId] : s.noteIds,
      draft: draft ? (s.draft ? `${s.draft}\n${draft}` : draft) : s.draft,
    })),
  take: () => {
    const { noteIds, draft } = get();
    if (noteIds.length || draft) set({ noteIds: [], draft: "" });
    return { noteIds, draft };
  },
}));
