/**
 * 겹침(W4)의 "사본으로 남기기" — 내 본문을 **새 노트**로 남긴다. 새 id 의 대기열 항목이라 오프라인이어도 같은 길이고,
 * 셸이 없으면(일반 브라우저) 같은 새 id 로 `note_create_queued` 를 바로 부른다. 성공해야만 호출자가 서버 최신을 받는다(내 글을 버리지 않는다).
 * 열린 노트 화면(MobileNote — useMobileNoteSave.handleConflict)과 [그래도 나가기] 가 같은 함수를 쓴다.
 */
import { t } from "../i18n/t";
import { call, emitNotice } from "../lib/invoke";
import { reportFallback } from "../lib/diag";
import { useWorkspacesStore } from "../stores/workspaces";
import { enqueue, hasQueueBridge, newUuid, QUEUE_SCHEMA_VERSION, type QueueSection } from "./syncQueue";

export async function saveCopyAsNote(parts: QueueSection[], origin: { title?: string | null; folderId?: string | null }): Promise<boolean> {
  if (!parts.length) return true;
  const base = origin.title?.trim() || t("mobile.queue_untitled");
  const workspaceId = useWorkspacesStore.getState().activeId ?? undefined;
  const note = { title: `${base} (${t("mobile.write_copy_suffix")})`, sections: parts, folderId: origin.folderId ?? undefined, workspaceId };
  const id = newUuid();
  const createdAt = new Date().toISOString();
  try {
    if (hasQueueBridge()) {
      const r = await enqueue({ v: QUEUE_SCHEMA_VERSION, id, createdAt, note, atts: [] });
      if (!r.ok) throw new Error(r.error);
    } else {
      await call("note_create_queued", { id, workspace_id: workspaceId, folder_id: note.folderId, title: note.title, created_at: createdAt, sections: parts });
    }
    return true;
  } catch (e) {
    reportFallback("mobile-conflict", "copy_as_note_failed", e instanceof Error ? e.message.slice(0, 60) : "error");
    emitNotice(t("mobile.save_failed"));
    return false;
  }
}
