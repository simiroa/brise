/**
 * 노트 만들기 관문(AUDIT-2026-11-27 C2) — 받은편지함 해석 · 빈 제목 정리 · 만든 뒤 새로고침을 한 곳에서.
 * 설정·브리핑 창도 지나므로 가볍게 둔다(invoke 와 노트 스토어만). 초안 저장(stores/notesActive `ensureMaterialized`)은
 * 스토어 자신의 원시 동작이라 여기를 지나지 않는다.
 */
import { call } from "./invoke";
import { useNotesStore } from "../stores/notes";
import type { NoteDetail, PetNoteCreateOutput, Section } from "./commands.gen";

export interface CreateNoteInput {
  /** 비우면 받은편지함. */
  folderId?: string | null;
  /** 비우면 서버 기본(본문이 있으면 첫 줄에서). */
  title?: string;
  /** 있으면 본문까지 한 번에 — `pet_note_create`(받은편지함도 서버가 정해, 트리 없는 창에서도 쓴다). */
  body?: string;
  /** 본문 없는 만들기 전용 — 비운 칸은 서버가 오늘로 채운다. 기간까지 붙이려면 primaryDate.createNoteWithDates. */
  date?: { year?: number | null; month?: number | null; day?: number | null };
  /** 만든 뒤 이 창의 재조회. 기본 = 트리 다시 읽기. 이어서 더 쓸 호출자·트리 없는 창은 바꿔 넣는다. */
  afterWrite?: () => void | Promise<void>;
}

/** 이어서 섹션·날짜를 더 쓰는 호출자 — 새로고침은 다 쓴 뒤에 스스로 한다. */
export const noRefresh = () => {};

/** `sections` = 만들며 생긴 섹션(응답의 저장 토큰 포함) — 본문 있는 만들기는 빈 배열. */
export interface CreatedNote {
  id: string;
  title: string;
  sections: Section[];
}

/**
 * 만들기 실패는 throw(call() 이 토스트). 만든 뒤 새로고침 실패는 삼킨다 — 노트가 이미 있는데 실패로 알리면 다시 눌러 두 벌이 된다.
 */
export async function createNoteIn({ folderId, title, body, date, afterWrite }: CreateNoteInput = {}): Promise<CreatedNote> {
  const name = title?.trim() || undefined;
  let created: CreatedNote;
  if (body !== undefined) {
    const r = await call<PetNoteCreateOutput>("pet_note_create", { text: body, ...(name ? { title: name } : {}), ...(folderId ? { folder_id: folderId } : {}) });
    created = { id: r.note_id, title: r.title, sections: [] };
  } else {
    const s = useNotesStore.getState();
    const folder = folderId || s.inboxId || (await s.ensureInboxId());
    const { note, sections } = await call<NoteDetail>("note_create", { folder_id: folder, ...(name ? { title: name } : {}), ...date });
    created = { id: note.id, title: note.title, sections };
  }
  try {
    await (afterWrite ? afterWrite() : useNotesStore.getState().loadTree());
  } catch {
    // silent-ok: 새로고침 실패 — 노트는 만들어졌다. 다음 loadTree 가 진실을 그린다(store 액션·call() 이 진단을 남긴다).
  }
  return created;
}
