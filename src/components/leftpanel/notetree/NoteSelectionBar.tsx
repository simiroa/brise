import { useSelectionStore } from "../../../stores/selection";
import { t } from "../../../i18n/t";
import { IconBook, IconFolder, IconSparkles, IconTag, IconTrash } from "../../icons";
import { SelectionActionBar, SelectionActionButton } from "../../SelectionActionBar";
import { useNoteBatchActions } from "../../useNoteBatchActions";
import { AiBatchOrganizeModal } from "../../../lazySurfaces";
import { preloadIntentProps } from "../../../lib/lazyPreload";

/**
 * W7-g 노트 다중선택 액션 바. 2개 이상 선택했을 때만 뜬다(1개는 우클릭 메뉴가 이미 전부 한다).
 *
 * 실행·대화상자는 `useNoteBatchActions` — 여러 장 우클릭 메뉴(ContextMenu)와 같은 경로다.
 * 실패는 삼키지 않고 개수를 알리며, 실패한 id 는 선택에 그대로 남겨 재시도할 대상이 화면에서
 * 사라지지 않게 한다.
 */
export function NoteSelectionBar() {
  const selected = useSelectionStore((s) => s.notes.ids);
  const clearNotes = useSelectionStore((s) => s.clearNotes);
  const keepNotes = useSelectionStore((s) => s.keepNotes);
  // 성공한 것만 선택에서 뺀다 — 실패한 것은 남겨 재시도 대상이 그대로 보이게.
  const batch = useNoteBatchActions((res) => keepNotes(res.failed));

  if (selected.length < 2 && !batch.dialogs) return null;

  return (
    <>
      {/* W8-c: placement="panel" — notetree/index.tsx 가 이 컴포넌트를 트리 영역(position:relative)
          안에 렌더링한다. 화면 중앙 고정이던 것을 그 영역 하단으로 옮겨 선택 중인 목록과 가깝게
          붙인다(오너 피드백). */}
      {selected.length >= 2 && (
        <SelectionActionBar
          count={selected.length}
          onClear={clearNotes}
          busy={batch.busy}
          progress={batch.progress}
          placement="panel"
        >
          <SelectionActionButton
            label={t("ctx.move_to_folder")}
            icon={<IconFolder size={14} strokeWidth={1.8} />}
            onClick={() => batch.open("move", selected)}
            disabled={batch.busy || !batch.canMove}
            testid="selection-move"
          />
          <SelectionActionButton
            label={t("selection.add_tags")}
            icon={<IconTag size={14} strokeWidth={1.8} />}
            onClick={() => batch.open("tag", selected)}
            disabled={batch.busy}
            testid="selection-tag"
          />
          <SelectionActionButton
            label={t("archive.title")}
            icon={<IconBook size={14} strokeWidth={1.8} />}
            onClick={() => batch.archive(selected)}
            disabled={batch.busy}
            testid="selection-archive"
          />
          <SelectionActionButton
            label={t("selection.delete")}
            icon={<IconTrash size={14} strokeWidth={1.8} />}
            onClick={() => batch.open("confirmDelete", selected)}
            disabled={batch.busy}
            danger
            testid="selection-delete"
          />
          {batch.aiEnabled && (
            <SelectionActionButton
              label={t("selection.ai_organize")}
              icon={<IconSparkles size={14} strokeWidth={1.8} />}
              onClick={() => batch.open("ai", selected)}
              disabled={batch.busy}
              testid="selection-ai"
              intentProps={preloadIntentProps(AiBatchOrganizeModal)}
            />
          )}
        </SelectionActionBar>
      )}
      {batch.dialogs}
    </>
  );
}
