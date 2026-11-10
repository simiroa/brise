import React, { useMemo, useState } from "react";
import { useNotesStore } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";
import { useTaxonomyStore } from "../stores/taxonomy";
import { useArchiveStore } from "../stores/archive";
import { useTrashStore } from "../stores/trash";
import { runBatch, reportBatch, type BatchResult } from "../lib/batchActions";
import { addNoteTags, deleteNote, moveNote, setNotesStatus } from "../lib/noteActions";
import { folderPathLabel, nestedFolderOrder, pickableFolders as pickableOf } from "../lib/folderScope";
import { statusOptions, statusOptionLabel, useStatusStyle } from "../lib/status";
import { showUndoToast } from "../lib/undo";
import { t } from "../i18n/t";
import { IconFolder } from "./icons";
import { PromptDialog } from "./PromptDialog";
import { StatusDot } from "./titlebar/StatusControl";
import { AiBatchOrganizeModal } from "../lazySurfaces";

export type NoteBatchDialogKind = "move" | "tag" | "status" | "confirmDelete" | "ai";

/** 진행 표시를 켜는 문턱 — 이 아래는 눈 깜빡할 새라 표시가 오히려 깜빡임이 된다. */
const PROGRESS_MIN = 5;
/** 상태 선택지에서 null 을 나르는 sentinel — PromptDialog 의 choice value 는 string 이다. */
export const NO_STATUS = "__null__";

/**
 * "상태 변경" 대화상자의 선택지 — 한 장(ContextMenu)·여러 장(아래 훅)이 같은 목록을 그린다.
 * `current` 를 주면 지금 상태 항목에 "현재" 설명을 단다(한 장일 때만 의미가 있다).
 */
export function statusChoices(
  customs: Parameters<typeof statusOptions>[0],
  style: Parameters<typeof statusOptions>[1],
  current?: string | null,
) {
  return statusOptions(customs, style).map((opt) => {
    const value = opt.key === null ? NO_STATUS : opt.key;
    return {
      value,
      label: statusOptionLabel(opt, t, style),
      description: current !== undefined && value === (current ?? NO_STATUS) ? t("ctx.status_current") : undefined,
      icon: opt.colorVar ? (
        <StatusDot color={opt.colorVar} size={15} />
      ) : (
        <span
          aria-hidden
          style={{ width: 15, height: 15, borderRadius: "50%", border: "1.5px solid var(--faint)", boxSizing: "border-box" }}
        />
      ),
    };
  });
}

/**
 * 노트 여러 장 일괄 액션 — 트리 하단 선택 바(NoteSelectionBar)와 여러 장 우클릭 메뉴(ContextMenu,
 * 트리·칸반 공용)가 같은 실행·같은 대화상자를 쓰도록 한 곳에 모았다(2026-11-10 오너: "트리와 공유").
 *
 * 대상 id 는 **대화상자를 여는 순간 붙잡는다** — 우클릭 메뉴는 항목을 누르면 닫히며 ctxOpen 을
 * 비우므로, 그 뒤에 뜨는 대화상자가 메뉴 상태를 다시 읽으면 대상이 사라져 있다.
 * 실행은 전부 `runBatch`(lib/batchActions.ts — 천장·업그레이드 경로는 그 헤더 주석).
 * `onSettled` — 배치가 끝난 뒤 결과(실패 id 를 선택에 남기는 등)는 호출자 몫.
 */
export function useNoteBatchActions(onSettled?: (res: BatchResult) => void) {
  const folders = useNotesStore((s) => s.folders);
  const inboxId = useNotesStore((s) => s.inboxId);
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const customStatuses = useTaxonomyStore((s) => s.statuses);
  const statusStyle = useStatusStyle();

  const [dialog, setDialog] = useState<{ kind: NoteBatchDialogKind; ids: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  // ContextMenu 의 move-to-folder 와 같은 규칙 — 미분류(inbox)로 옮기는 경로는 노출하지 않는다.
  const pickableFolders = useMemo(() => pickableOf(folders, inboxId), [folders, inboxId]);

  const track = async (ids: string[], exec: (onProgress: (done: number, total: number) => void) => Promise<BatchResult>) => {
    setBusy(true);
    setProgress(ids.length >= PROGRESS_MIN ? { done: 0, total: ids.length } : null);
    const res = await exec((done, total) => {
      if (total >= PROGRESS_MIN) setProgress({ done, total });
    });
    setBusy(false);
    setProgress(null);
    reportBatch(res);
    onSettled?.(res);
    return res;
  };
  const run = (ids: string[], fn: (id: string) => Promise<void>) =>
    track(ids, (onProgress) => runBatch([...ids], fn, onProgress));

  const archive = (ids: string[]) =>
    void (async () => {
      const res = await run(ids, (id) => useArchiveStore.getState().archiveNote(id));
      if (res.ok.length === 0) return;
      showUndoToast(t("archive.moved"), () => {
        void runBatch(res.ok, (id) => useArchiveStore.getState().unarchiveNote(id));
      });
    })();

  const remove = (ids: string[]) =>
    void (async () => {
      const res = await run(ids, (id) => deleteNote(id));
      if (res.ok.length === 0) return;
      void useTrashStore.getState().loadTrash();
      showUndoToast(t("trash.moved"), () => {
        void runBatch(res.ok, (id) => useTrashStore.getState().restoreNote(id));
      });
    })();

  const open = (kind: NoteBatchDialogKind, ids: string[]) => setDialog({ kind, ids: [...ids] });
  const close = () => setDialog(null);

  const dialogs = dialog && (
    <>
      {dialog.kind === "move" && (
        <PromptDialog
          title={t("ctx.move_to_folder")}
          description={t("selection.n_selected", { n: dialog.ids.length })}
          mode="choice"
          choices={nestedFolderOrder(pickableFolders).map((f) => ({
            value: f.id,
            label: folderPathLabel(pickableFolders, f.id),
            icon: <IconFolder size={15} strokeWidth={1.8} />,
          }))}
          onCancel={close}
          onSubmit={(value) => {
            close();
            void run(dialog.ids, (id) => moveNote(id, value as string));
          }}
        />
      )}

      {dialog.kind === "tag" && (
        <PromptDialog
          title={t("selection.add_tags")}
          description={t("selection.add_tags_hint")}
          mode="input"
          placeholder={t("selection.add_tags_placeholder")}
          onCancel={close}
          onSubmit={(value) => {
            close();
            // 쉼표 구분 — PromptDialog 의 단일 입력 하나로 여러 태그를 받는다.
            const names = (value as string).split(",").map((s) => s.trim()).filter(Boolean);
            if (names.length > 0) void run(dialog.ids, (id) => addNoteTags(id, names));
          }}
        />
      )}

      {dialog.kind === "status" && (
        <PromptDialog
          title={t("ctx.change_status_prompt")}
          description={t("selection.n_selected", { n: dialog.ids.length })}
          mode="choice"
          choices={statusChoices(customStatuses, statusStyle)}
          onCancel={close}
          onSubmit={(value) => {
            close();
            const target = value === NO_STATUS ? null : (value as string);
            void track(dialog.ids, (onProgress) => setNotesStatus(dialog.ids, target, onProgress));
          }}
        />
      )}

      {/* 파괴적 액션은 배치 전체에 대해 **한 번만** 확인한다(항목마다 묻지 않는다). */}
      {dialog.kind === "confirmDelete" && (
        <PromptDialog
          title={t("selection.delete_confirm_title", { n: dialog.ids.length })}
          description={t("selection.delete_confirm_body")}
          mode="confirm"
          danger
          confirmLabel={t("selection.delete")}
          onCancel={close}
          onSubmit={() => {
            close();
            remove(dialog.ids);
          }}
        />
      )}

      {/* AiBatchOrganizeModal 은 임의의 noteIds 목록을 받는다 — 문구도 "임포트"에 묶여 있지 않다. */}
      {dialog.kind === "ai" && (
        <React.Suspense fallback={null}>
          <AiBatchOrganizeModal noteIds={dialog.ids} onClose={close} />
        </React.Suspense>
      )}
    </>
  );

  return { busy, progress, open, archive, canMove: pickableFolders.length > 0, aiEnabled, dialogs };
}
