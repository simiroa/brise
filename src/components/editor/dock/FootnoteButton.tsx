import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { ToolbarButton } from "../../common/toolbar";
import { applyFootnoteFromSelection, buildFootnoteAssistActions } from "../footnoteMark";
import { PromptDialog } from "../../PromptDialog";
import { IconAsterisk } from "../../icons";
import { useAiStore } from "../../../stores/ai";
import { t } from "../../../i18n/t";

/**
 * 선택한 글에 각주 달기 — 예전 TextBubbleMenu 의 각주 버튼·본문 입력 대화상자를 도크 선택 맥락으로 옮긴 것이다
 * (버블은 도크로 흡수, PLAN-2026-11-26-editor-dock Q2).
 */
export function FootnoteButton({ editor }: { editor: Editor }) {
  // from/to 를 열 때 붙잡아 두어, 대화상자가 떠 있는 동안 선택이 움직여도 범위가 안정된다(SelectionContextMenu 와 같은 자세).
  const [ctx, setCtx] = useState<{ from: number; to: number } | null>(null);

  // 대화상자의 번역/설명 빠른 동작은 다른 AI 진입점과 같은 translate-gate 플래그를 본다 — 마운트 때 한 번 갱신.
  const translateGateOk = useAiStore((s) => s.translateGateOk);
  useEffect(() => {
    void useAiStore.getState().refreshTranslateGate();
  }, []);

  const open = () => {
    const { from, to } = editor.state.selection;
    if (from === to) return;
    if (!editor.state.doc.textBetween(from, to, " ").trim()) return;
    setCtx({ from, to });
  };

  return (
    <>
      <ToolbarButton title={t("editor.footnote")} onClick={open}>
        <IconAsterisk size={15} strokeWidth={2} />
      </ToolbarButton>
      {ctx && (
        <PromptDialog
          title={t("editor.footnote")}
          mode="input"
          multiline
          placeholder={t("editor.footnote_placeholder")}
          confirmLabel={t("editor.footnote_confirm")}
          assistActions={buildFootnoteAssistActions(editor.state.doc.textBetween(ctx.from, ctx.to, "\n"), translateGateOk === true)}
          onCancel={() => setCtx(null)}
          onSubmit={(value) => {
            const body = (typeof value === "string" ? value : "").trim();
            const range = ctx;
            setCtx(null);
            if (!body || editor.isDestroyed) return;
            void applyFootnoteFromSelection(editor, range, body);
          }}
        />
      )}
    </>
  );
}
