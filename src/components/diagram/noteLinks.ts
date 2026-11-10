// 노드 ↔ 노트 링크 동사 — 모델 변경은 순수 함수, 노트 만들기만 IPC.
// 노드는 라벨 상자 + (선택) 노트 링크다(R2). 노트를 끌어다 놓으면 링크 노드, "노트로 승격"은 라벨=제목인 새 노트를 만들어 링크한다.
import { call } from "../../lib/invoke";
import { useNotesStore } from "../../stores/notes";
import type { NoteDetail } from "../../lib/commands.gen";
import { addChild, patchNode, setPos, type DiagramV2 } from "./model";

/**
 * 끌어 놓은 노트 → 링크 노드. `overNodeId` 가 있으면 그 노드의 하위로, 없으면 루트로(자유 보기에서 `flow` 자리).
 * 이미 같은 노트를 가리키는 노드가 있으면 새로 만들지 않고 그 노드를 돌려준다(중복 링크 노드 방지).
 */
export function dropNoteOnDiagram(
  d: DiagramV2,
  note: { id: string; title: string },
  overNodeId: string | null,
  flow?: { x: number; y: number },
): { d: DiagramV2; id: string } {
  const dup = d.nodes.find((n) => n.link?.noteId === note.id && !n.link.attachmentRel);
  if (dup) return { d, id: dup.id };
  const r = addChild(d, overNodeId ?? undefined, note.title);
  let next = patchNode(r.d, r.id, { link: { noteId: note.id } });
  if (!overNodeId && flow) next = setPos(next, { [r.id]: [Math.round(flow.x), Math.round(flow.y - 18)] });
  return { d: next, id: r.id };
}

/**
 * 끌어 놓은 갤러리 이미지 → 이미지 노드(W6 e). 첨부는 복사하지 않고 소유 노트(noteId)와 rel 경로로 **참조**만 한다.
 * 같은 이미지가 이미 노드면 새로 만들지 않는다.
 */
export function dropImageOnDiagram(
  d: DiagramV2,
  img: { noteId: string; rel: string; title: string },
  overNodeId: string | null,
  flow?: { x: number; y: number },
): { d: DiagramV2; id: string } {
  const dup = d.nodes.find((n) => n.link?.attachmentRel === img.rel);
  if (dup) return { d, id: dup.id };
  const r = addChild(d, overNodeId ?? undefined, img.title);
  let next = patchNode(r.d, r.id, { link: { noteId: img.noteId, attachmentRel: img.rel } });
  if (!overNodeId && flow) next = setPos(next, { [r.id]: [Math.round(flow.x), Math.round(flow.y - 18)] });
  return { d: next, id: r.id };
}

export const linkNode = (d: DiagramV2, id: string, noteId: string): DiagramV2 => patchNode(d, id, { link: { noteId } });
export const unlinkNode = (d: DiagramV2, id: string): DiagramV2 => patchNode(d, id, { link: undefined });

/**
 * 노트로 승격 — 현재 노트와 같은 폴더·날짜에 라벨을 제목으로 하는 새 노트를 만든다. 새 노트 id, 만들 수 없으면 null.
 * 실패 토스트는 `call()` 이 낸다.
 */
export async function createNoteForLabel(label: string): Promise<string | null> {
  const src = useNotesStore.getState().activeNote?.note;
  let folderId = src?.folder_id ?? null;
  if (!folderId) {
    const s = useNotesStore.getState();
    folderId = s.inboxId ?? (await s.ensureInboxId());
  }
  if (!folderId) return null;
  const detail = await call<NoteDetail>("note_create", {
    folder_id: folderId,
    title: label.trim() || undefined,
    ...(src ? { year: src.year, month: src.month, day: src.day } : {}),
  });
  await useNotesStore.getState().loadTree();
  return detail.note.id;
}
