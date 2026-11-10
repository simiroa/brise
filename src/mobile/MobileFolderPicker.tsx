import type { Folder } from "../lib/commands.gen";
import { t } from "../i18n/t";
import { MobileModal } from "./MobileModal";
import { IconFolder } from "../components/icons";
import { folderPathLabel, nestedFolderOrder } from "../lib/folderScope";

interface MobileFolderPickerProps {
  /** Caller filters (e.g. excludes inbox — same rule as desktop's NoteSelectionBar
   *  pickableFolders: "미분류로 옮기는 경로는 노출하지 않는다"). */
  folders: Folder[];
  /** 기본은 "폴더로 이동". 상위 폴더 고르기("다른 폴더 안으로")는 제목을 바꿔 같은 피커를 쓴다. */
  title?: string;
  onPick: (folderId: string) => void;
  onClose: () => void;
}

/** Mobile stand-in for desktop's drag-to-folder move (§3.4 — drag conflicts with touch scroll).
 *  MobileModal gives it the same centered/keyboard-safe shell every other mobile sheet uses. */
export function MobileFolderPicker({ folders, title, onPick, onClose }: MobileFolderPickerProps) {
  return (
    <MobileModal
      title={title ?? t("ctx.move_to_folder")}
      onClose={onClose}
      placement="bottom"
      footer={
        <button type="button" className="mobile-text-btn" onClick={onClose}>
          {t("common.cancel")}
        </button>
      }
    >
      <div className="mobile-ai-actions mobile-modal-options">
        {folders.length === 0 && <div className="mobile-empty">{t("ctx.move_no_folders")}</div>}
        {/* 하위 폴더는 부모 바로 뒤에 "부모 / 자식" 으로 — 평평한 목록에서 어느 부모 밑인지 읽히게 */}
        {nestedFolderOrder(folders).map((f) => (
          <button
            key={f.id}
            type="button"
            className="menu-row mobile-ai-action"
            onClick={() => onPick(f.id)}
            style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}
          >
            <IconFolder size={15} strokeWidth={1.8} aria-hidden style={{ flex: "none" }} />
            {folderPathLabel(folders, f.id)}
          </button>
        ))}
      </div>
    </MobileModal>
  );
}
