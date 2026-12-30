import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import { t } from "../../../i18n/t";
import { emitNotice } from "../../../lib/invoke";
import { reportFallback } from "../../../lib/diag";
import { IconCopy, IconTrash } from "../../icons";
import { ToolbarButton, ToolbarDivider } from "../../common/toolbar";
import { copyImageToClipboard } from "../imageClipboard";
import { parseImageWidth, widthFromDrag } from "../imageResize";

/**
 * 도크의 이미지 맥락 — 너비 표시(드래그로 조절) · 복사 · 삭제. 예전 ImageBubbleMenu 를 그대로 옮겼다.
 * 데스크톱 크기 조절은 NodeView 핸들(D5)이 주고, 여기 너비 칸은 같은 값을 자유 드래그로 만지는 두 번째 손잡이다.
 */
export function ImageDockTools({ editor }: { editor: Editor }) {
  const width = useEditorState({
    editor,
    selector: ({ editor: ed }) => (ed.getAttributes("image").width as string) || "40%",
  });

  const copyImage = async () => {
    if (editor.isDestroyed) return;
    const node = editor.view.nodeDOM(editor.state.selection.from) as HTMLElement | null;
    // 사용자가 보는 바로 그 <img> — ImageNodeView 가 이미 asset:// 표시 src 로 풀어 놓았다.
    const img = node?.querySelector<HTMLImageElement>(".brise-image-img");
    if (!img?.src) {
      emitNotice(t("editor.image_copy_unsupported"));
      return;
    }
    try {
      await copyImageToClipboard(img.src);
    } catch (err) {
      // 정직한 강등 — WebView2 의 이미지 클립보드 지원은 불확실하고 원격 이미지 fetch 는 CSP 가 막는다. 안 된 걸 됐다고 하지 않는다.
      reportFallback("editor-dock", "image-copy-failed", err instanceof Error ? err.message : String(err));
      emitNotice(t("editor.image_copy_unsupported"));
    }
  };

  const onWidthPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // silent-ok: 포인터 캡처는 보조 — 실패해도 window 리스너가 드래그를 끝까지 따라간다
    }

    const startClientX = e.clientX;
    const startWidthPct = parseImageWidth(width);
    const { selection } = editor.state;
    const node = selection instanceof NodeSelection ? (editor.view.nodeDOM(selection.from) as HTMLElement | null) : null;
    const parentWidthPx = node?.closest(".ProseMirror")?.clientWidth || editor.view.dom.clientWidth || 0;

    const onMove = (ev: PointerEvent) => {
      if (editor.isDestroyed) return;
      editor.commands.updateAttributes("image", {
        width: widthFromDrag({ startWidthPct, startClientX, clientX: ev.clientX, parentWidthPx }),
      });
    };
    const onUp = (ev: PointerEvent) => {
      try {
        el.releasePointerCapture(ev.pointerId);
      } catch {
        // silent-ok: 이미 해제됨
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <>
      <span className="editor-dock-width" onPointerDown={onWidthPointerDown} title={t("editor.image_resize_handle")}>
        {width}
      </span>
      <ToolbarDivider />
      <ToolbarButton title={t("editor.image_copy")} onClick={() => void copyImage()}>
        <IconCopy size={15} strokeWidth={1.8} />
      </ToolbarButton>
      <ToolbarButton
        title={t("ctx.remove")}
        className="editor-dock-danger"
        onClick={() => editor.chain().focus().deleteSelection().run()}
      >
        <IconTrash size={15} strokeWidth={1.8} />
      </ToolbarButton>
    </>
  );
}
