import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { t } from "../../../i18n/t";
import { ensureAiAskGate } from "../../../stores/ai";
import { PromptDialog } from "../../PromptDialog";
import { TableAiModal } from "../TableAiModal";
import { TableMenuButtons, fillSelectedTableCells } from "../toolbar/TableMenu";

/** 도크의 표 맥락 — 예전 TableBubbleMenu 의 버튼 줄 + 채우기·AI 대화상자를 그대로 옮겼다. */
export function TableDockTools({ editor }: { editor: Editor }) {
  const [aiOpen, setAiOpen] = useState(false);
  const [fillOpen, setFillOpen] = useState(false);

  const openAi = async () => {
    if (await ensureAiAskGate()) setAiOpen(true);
  };

  return (
    <>
      <TableMenuButtons editor={editor} onAi={() => void openAi()} onFill={() => setFillOpen(true)} />
      {fillOpen && (
        <PromptDialog
          title={t("editor.table_cell_fill")}
          mode="input"
          placeholder={t("editor.table_cell_fill_placeholder")}
          onCancel={() => setFillOpen(false)}
          onSubmit={(value) => {
            if (!editor.isDestroyed) fillSelectedTableCells(editor, typeof value === "string" ? value : "");
            setFillOpen(false);
          }}
        />
      )}
      {aiOpen && <TableAiModal editor={editor} onClose={() => setAiOpen(false)} />}
    </>
  );
}
