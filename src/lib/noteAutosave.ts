import type { StoreApi } from "zustand";
import type { NoteDetail } from "./commands.gen";
import { callSilent, emitNotice, registerFlush } from "./invoke";
import { t } from "../i18n/t";
import type { NotesState } from "../stores/notes";
import { clearSaveFailed, fieldFailureKey, markSaveFailed, noteHasSaveFailure } from "./sectionSaveFailures";

type Field = "title" | "year";
type Edit = {
  id: string;
  field: Field;
  value: string | number;
  base: string | number;
  remote?: string | number;
  timer?: ReturnType<typeof setTimeout>;
  sending?: Promise<void>;
  failed: boolean;
};

// 전환 후에도 노트별로 마지막 값을 보존한다. 실패한 값은 명시적 재시도나 다음 편집 때만 보낸다.
export function createFieldAutosave(set: StoreApi<NotesState>["setState"], get: () => NotesState) {
  const edits = new Map<string, Edit>();

  function updateStatus(id: string) {
    const active = get().activeNote;
    if (!active || active.note.id !== id) return;
    const failed = noteHasSaveFailure(id, active.sections.map((s) => s.id));
    const pending = [...edits.values()].some((edit) => edit.id === id);
    set({ savedState: failed ? "failed" : pending ? "saving" : "saved" });
  }

  async function send(key: string, edit: Edit) {
    const { id, field } = edit;
    while (edits.get(key) === edit) {
      clearTimeout(edit.timer);
      const value = edit.value;
      try {
        if (edit.failed) {
          // 응답만 유실됐거나 실패 중 다른 기기에서 고친 경우에는 그대로 덮지 않는다.
          const { note } = await callSilent<NoteDetail>("note_get", { id });
          if (edits.get(key) !== edit) return;
          if (edit.value !== value) continue;
          edit.remote = note[field];
          if (note[field] !== value && (note.content_locked || note[field] !== edit.base)) {
            emitNotice(t("note.field_retry_conflict", { title: note.title }));
            return;
          }
          if (note[field] !== value) await callSilent("note_update", { id, [field]: value });
        } else {
          await callSilent("note_update", { id, [field]: value });
        }
        edit.base = value;
        if (edit.value !== value) continue;
        get().patchNoteSummary(id, { [field]: value });
      } catch (error) {
        if ((error as { code?: string })?.code !== "NOT_FOUND") {
          if (edit.value !== value) continue;
          edit.failed = true;
          markSaveFailed(key, () => flush(key, edit), {
            noteId: id,
            discard: () => {
              clearTimeout(edit.timer);
              edits.delete(key);
              // 닫기가 트레이 숨김일 수도 있으므로 편집기와 목록도 마지막 서버 값으로 돌린다.
              const patch = { [field]: edit.remote ?? edit.base };
              const active = get().activeNote;
              if (active?.note.id === id) set({ activeNote: { ...active, note: { ...active.note, ...patch } } });
              get().patchNoteSummary(id, patch);
              updateStatus(id);
            },
          });
          updateStatus(id);
          emitNotice(t(field === "title" ? "note.save_title_failed" : "note.save_year_failed"));
          return;
        }
      }
      clearSaveFailed(key);
      edits.delete(key);
      updateStatus(id);
    }
  }

  function flush(key: string, edit: Edit): Promise<void> {
    if (edits.get(key) !== edit) return Promise.resolve();
    edit.sending ??= send(key, edit).finally(() => { edit.sending = undefined; });
    return edit.sending;
  }

  registerFlush(async () => {
    await Promise.all([...edits].map(([key, edit]) => edit.failed ? edit.sending : flush(key, edit)));
  });

  function schedule(id: string, field: Field, value: string | number, base: string | number) {
    const key = fieldFailureKey(id, field);
    const edit: Edit = edits.get(key) ?? { id, field, value, base, failed: false };
    clearTimeout(edit.timer);
    edit.value = value;
    edit.failed = false;
    edits.set(key, edit);
    edit.timer = setTimeout(() => void flush(key, edit), 700);
  }

  function restore(detail: NoteDetail, reloading = false): NoteDetail {
    const note = { ...detail.note };
    for (const edit of edits.values()) {
      if (edit.id === note.id && (edit.failed || reloading)) Object.assign(note, { [edit.field]: edit.value });
    }
    return { ...detail, note };
  }

  return { schedule, restore };
}
