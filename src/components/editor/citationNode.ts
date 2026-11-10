/**
 * Live-editor citation node(지식 봉투 K4) — 스키마 SSOT 는 `BriseCitation`(src/lib/mdSerialize.ts): 같은 이름·속성·마크다운(빈 HTML 섬).
 * 여기는 클릭만 더한다: 칩(†)을 누르면 그 노트의 출처 목록(note_citations_list)에서 열쇠를 찾아 `note://` 면 그 노트를, URL 이면
 * 브라우저로 연다. 열쇠가 출처 목록에 없거나 대상 노트가 영구 삭제됐으면 "출처 없음" 알림(장기 유지 L8 의 줄 단위 표시를 문장 단위로).
 * 비동기 뒤에는 에디터를 건드리지 않는다(TipTap 수명 함정 2 — 노트 이동만 한다).
 */
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { BriseCitation } from "../../lib/mdSerialize";
import { callSilent, emitNotice } from "../../lib/invoke";
import { openExternalUrl } from "../../lib/urls";
import { useNotesStore } from "../../stores/notes";
import { t } from "../../i18n/t";
import type { NoteCitation } from "../../lib/commands.gen";

const citationClickKey = new PluginKey("briseCitationClick");

/** 열쇠 → 출처를 열거나 "출처 없음". 노트 id 는 지금 열린 노트(인용은 그 노트의 출처 목록 열쇠다). */
export async function openCitation(key: string): Promise<void> {
  const noteId = useNotesStore.getState().activeNote?.note.id;
  if (!noteId) return;
  let list: NoteCitation[] = [];
  try {
    list = (await callSilent<{ citations: NoteCitation[] }>("note_citations_list", { note_id: noteId }))?.citations ?? [];
  } catch {
    // silent-ok: callSilent 가 진단을 남겼다 — 아래에서 "출처 없음"으로.
  }
  const c = list.find((x) => x.key === key);
  const target = c?.resource.startsWith("note://") ? c.resource.slice("note://".length) : null;
  if (target) {
    try {
      await useNotesStore.getState().selectNote(target);
      return;
    } catch {
      // silent-ok: selectNote 가 실패를 알린다 — 영구 삭제된 출처면 아래 안내.
    }
  } else if (c && /^https?:\/\//i.test(c.resource)) {
    await openExternalUrl(c.resource);
    return;
  }
  emitNotice(t("editor.citation_missing"));
}

export const CitationNode = BriseCitation.extend({
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: citationClickKey,
        props: {
          handleClickOn(_view, _pos, node) {
            if (node.type.name !== "citation") return false;
            const key = node.attrs.key as string | null;
            if (key) void openCitation(key);
            return true;
          },
        },
      }),
    ];
  },
});
