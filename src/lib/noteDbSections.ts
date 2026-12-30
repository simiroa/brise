// 포인트가 보는 섹션 본문의 단일 출처 — DB 본문(note_get). 스토어 사본(activeNote.sections)은 낡을 수 있다(CLAUDE.md 함정 4:
// updateSectionBody 는 캐럿 튐 방지로 그 사본을 안 갱신한다). 타일 개수·미리보기 목록·열기 판정이 전부 여기서 읽는다.
// 새로 읽는 때: 노트 전환·노트 다시 읽기(activeNote 참조)·섹션 저장 신호(sectionSaveEvent — 그 섹션 본문만 갈아 끼운다). 열기·미리보기 진입은 flush 후 읽는다.
import { useEffect } from "react";
import { create } from "zustand";
import type { NoteDetail, Section } from "./commands.gen";
import { callSilent, flushAll } from "./invoke";
import { useNotesStore } from "../stores/notes";
import { useUiStore } from "../stores/ui";

const useDb = create<{ noteId: string | null; sections: Section[] | null }>(() => ({ noteId: null, sections: null }));

let seq = 0;
let inflight = 0;

/** 저장된 섹션 하나만 캐시에 반영한다. 못 하면 false(본문을 모름·캐시에 없음·먼저 시작한 전체 읽기가 옛 값으로 덮을 수 있음). */
function patchDbSection(noteId: string, sectionId: string, body: string | undefined): boolean {
  const s = useDb.getState();
  if (inflight > 0 || body === undefined || s.noteId !== noteId || !s.sections?.some((x) => x.id === sectionId)) return false;
  useDb.setState({ sections: s.sections.map((x) => (x.id === sectionId ? { ...x, body_md: body } : x)) });
  return true;
}

/** DB 본문을 읽어 캐시에 싣는다(가장 나중에 부른 읽기만 반영). 실패하면 null — 진단은 callSilent 가 남겼으니 호출자는 스토어 사본으로 넘어간다. 절대 reject 하지 않는다. */
export async function loadDbSections(noteId: string, opts?: { flush?: boolean }): Promise<Section[] | null> {
  const mine = ++seq;
  inflight++;
  try {
    if (opts?.flush) await flushAll();
    const d = await callSilent<NoteDetail>("note_get", { id: noteId });
    if (mine === seq) useDb.setState({ noteId, sections: d.sections });
    return d.sections;
  } catch {
    return null; // silent-ok: callSilent 가 진단 로그를 남겼다 — 스토어 사본으로 그린다.
  } finally {
    inflight--;
  }
}

/** 동기 판정용(previewResolver 등) — 캐시가 이 노트 것이면 DB 본문, 아니면 스토어 사본. */
export function noteSections(note: Pick<NoteDetail, "note" | "sections">): Section[] {
  const s = useDb.getState();
  return s.noteId === note.note.id && s.sections ? s.sections : note.sections;
}

/** 반응형 — 캐시가 바뀌면 다시 그린다. 값은 noteSections 로 고른다. */
export function useNoteSections(note: Pick<NoteDetail, "note" | "sections"> | null): Section[] | undefined {
  const cached = useDb((s) => (note && s.noteId === note.note.id ? s.sections : null));
  return note ? (cached ?? note.sections) : undefined;
}

/** DB 캐시가 바뀔 때 파생값(보통 불리언)이 달라지면 다시 그린다 — 스토어 선택자 안에서 noteSections 로 판정하는 곳(SourcePanel)이 캐시 변화도 구독하게. */
export const useDbDerived = <T,>(derive: () => T): T => useDb(derive);

/** 늘 떠 있는 곳(첨부 바) 한 군데서 건다 — 캐시를 최신으로 유지한다. 초안(아직 DB 에 없는 노트)은 읽지 않는다. */
export function useDbSectionsSync(): void {
  const note = useNotesStore((s) => s.activeNote);
  const draft = useNotesStore((s) => s.activeDraft);
  const noteId = note?.note.id;
  useEffect(() => {
    if (noteId && !draft) void loadDbSections(noteId);
  }, [noteId, note, draft]);
  // 저장 신호는 구독으로 — 렌더에 묶이면 연달아 온 저장이 합쳐져 앞 섹션의 본문을 놓친다.
  useEffect(() => {
    if (!noteId || draft) return;
    return useUiStore.subscribe((s, prev) => {
      const ev = s.sectionSaveEvent;
      if (ev && ev !== prev.sectionSaveEvent && !patchDbSection(noteId, ev.sectionId, ev.body)) void loadDbSections(noteId);
    });
  }, [noteId, draft]);
}
