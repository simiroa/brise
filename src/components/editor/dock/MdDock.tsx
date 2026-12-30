import { useState, type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { t } from "../../../i18n/t";
import { ToolbarDivider } from "../../common/toolbar";
import { EmojiPicker } from "../EmojiPicker";
import { useSpellcheckAttr } from "../SpellcheckToggle";
import {
  BoldButton, ColorButton, HeadingStepButtons, HighlightButton, ImageButton, ItalicButton, LinkButton,
  RedoButton, StrikeButton, TableButton, UnderlineButton, UndoButton,
} from "../toolbar/buttons";
import { BlockFormatMenu, ClearFormattingButton, InlineCodeButton, ParagraphFormatMenu } from "../toolbar/FormatMenus";
import { dockRepaintKey, dockSegKey, resolveMdDockPath, type DockSeg } from "./dockContext";
import { DockMoreMenu } from "./DockMoreMenu";
import { BookmarkTool } from "../../html/BookmarkTool";
import { useNotesStore } from "../../../stores/notes";
import { createTextPoint, pointIdInSelection } from "../pointMark";
import { findBookmark, pointAnchor, removeBookmark } from "../../../lib/bookmarks";
import { EditorDock, type DockPathSeg } from "./EditorDock";
import { FootnoteButton } from "./FootnoteButton";
import { ImageDockTools } from "./ImageDockTools";
import { TableDockTools } from "./TableDockTools";
import { useEditorFlagsRefresh } from "./useEditorFlagsRefresh";
import { CodeTools, EmptyTools, HeadingTools, LinkTools, ListTools, QuoteTools, WikiLinkTools } from "./MdDockTools";
import { copyEditorSelection } from "../selectionClipboard";
import { ensureAiAskGate } from "../../../stores/ai";
import type { AskAiTarget } from "../../AskAiModal";
import { ToolbarButton } from "../../common/toolbar";
import { IconAi, IconCopy } from "../../icons";

const mdDockKey = (editor: Editor): string => dockRepaintKey(resolveMdDockPath(editor.state));

const SEG_LABEL_KEY: Record<string, string> = {
  text: "dock.seg_text",
  empty: "dock.seg_empty",
  selection: "dock.seg_selection",
  link: "editor.link",
  wikiLink: "dock.seg_wiki_link",
  image: "editor.image",
  table: "editor.table",
  codeBlock: "editor.code_block",
  blockquote: "editor.blockquote",
  bulletList: "editor.bullet_list",
  orderedList: "editor.ordered_list",
  taskList: "editor.task",
};

function segLabel(seg: DockSeg): string {
  if (seg.kind === "selection" && seg.detail) return t("dock.seg_selection_n", { n: seg.detail });
  if (seg.kind === "heading") return t(`editor.heading_${Math.min(seg.level ?? 1, 3)}`);
  return t(SEG_LABEL_KEY[seg.kind]);
}

/** 글 맥락 — 예전 고정 툴바의 나머지(취소선·코드·형광펜·색·링크 | 이미지·표·이모지). */
function TextTools({ editor, noteId, sectionRef }: { editor: Editor; noteId: string; sectionRef: { current: { id: string } | null } }) {
  return (
    <>
      <StrikeButton editor={editor} />
      <InlineCodeButton editor={editor} />
      <HighlightButton editor={editor} />
      <ColorButton editor={editor} />
      <LinkButton editor={editor} />
      <ToolbarDivider />
      <ImageButton editor={editor} noteId={noteId} sectionRef={sectionRef} />
      <TableButton editor={editor} />
      <EmojiPicker editor={editor} />
    </>
  );
}

/** 선택 맥락 — 예전 선택 버블(TextBubbleMenu)이 주던 것 전부 + 색·링크. B/I/U 는 고정 칸에 이미 있다. */
function SelectionTools({ editor, onAskAi }: { editor: Editor; onAskAi?: (target: AskAiTarget) => void }) {
  // AI에게 묻기 — 우클릭 메뉴와 같은 입구(AI 게이트 확인 → EditorPanel 의 AskAi 대상 `selection`).
  const askAi = async () => {
    const { from, to } = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(from, to, "\n");
    if (!onAskAi || !selectedText.trim() || !(await ensureAiAskGate())) return;
    onAskAi({ kind: "selection", selectedText, from, to });
  };
  return (
    <>
      <HeadingStepButtons editor={editor} />
      <ToolbarDivider />
      <StrikeButton editor={editor} />
      <HighlightButton editor={editor} />
      <InlineCodeButton editor={editor} />
      <ColorButton editor={editor} />
      <LinkButton editor={editor} />
      <ToolbarDivider />
      <BlockFormatMenu editor={editor} />
      <ClearFormattingButton editor={editor} />
      <FootnoteButton editor={editor} />
      <ToolbarDivider />
      <ToolbarButton testId="dock-selection-copy" title={t("editor.copy")} onClick={() => void copyEditorSelection(editor)}>
        <IconCopy size={15} strokeWidth={2} />
      </ToolbarButton>
      {onAskAi && (
        <ToolbarButton testId="dock-selection-ask-ai" title={t("ctx.ask_ai")} onClick={() => void askAi()}>
          <IconAi size={15} strokeWidth={2} />
        </ToolbarButton>
      )}
    </>
  );
}

/**
 * 마크다운 섹션의 도크(예전 상단 FixedToolbar + 떠 있는 글·표·이미지 버블을 한 곳으로 — PLAN-2026-11-26-editor-dock W1).
 * 맥락 판정은 resolveMdDockPath 하나. 경로 키가 바뀔 때만 다시 그린다(훅 useEditorFlagsRefresh) — 한글 조합 중 입력은 리렌더 없음.
 * 맥락마다 자기 도구를 갖는다(W5) — 그 밖(일반 글)은 글 도구. 맥락별 도구는 MdDockTools.tsx.
 */
export function MdDock({
  editor,
  noteId,
  sectionRef,
  dockRef,
  onOpenNote,
  onAskAi,
}: {
  editor: Editor;
  noteId: string;
  sectionRef: { current: { id: string } | null };
  dockRef: RefObject<HTMLDivElement | null>;
  /** 노트 링크 맥락의 "노트 열기" — 본문에서 노트 링크를 누를 때와 같은 길(EditorPanel 이 정한다). */
  onOpenNote: (noteId: string) => void;
  /** 선택 맥락의 "AI에게 묻기" — 없으면 버튼이 없다. */
  onAskAi?: (target: AskAiTarget) => void;
}) {
  useEditorFlagsRefresh(editor, mdDockKey);
  useSpellcheckAttr(editor); // ⋯ 메뉴는 닫혀 있으면 마운트되지 않는다 — 맞춤법 속성은 늘 켜진 여기서 반영.

  // 선택·커서가 이미 포인트인 글 위인가 — 그 포인트의 첨부(있으면 버튼이 켜지고 누르면 지운다).
  const pointHere = () => {
    const pid = pointIdInSelection(editor);
    return pid ? findBookmark(useNotesStore.getState().activeNote?.attachments, sectionRef.current?.id ?? "", pointAnchor(pid)) : undefined;
  };
  const resolved = resolveMdDockPath(editor.state);
  const key = dockRepaintKey(resolved);
  // 경로 이름표를 눌러 고른 맥락. 실제 경로 키가 바뀌면 from 이 어긋나 자동으로 풀린다(상태 정리 불필요).
  const [picked, setPicked] = useState<{ from: string; path: DockSeg[] } | null>(null);
  const path = picked && picked.from === key ? picked.path : resolved;

  const onSelectSeg = (i: number) => {
    if (i === path.length - 1) {
      // 현재 칸 = 맥락 해제 → 기본(글) 도구로.
      if (path.length > 1 || path[0].kind !== "text") setPicked({ from: key, path: [{ kind: "text" }] });
    } else {
      setPicked({ from: key, path: path.slice(0, i + 1) });
    }
  };

  const last = path[path.length - 1];
  const current = last.kind;
  const segs: DockPathSeg[] = path.map((s) => ({ key: dockSegKey(s), label: segLabel(s) }));
  const ctx = (() => {
    switch (current) {
      case "table":
        return <TableDockTools editor={editor} />;
      case "image":
        return <ImageDockTools editor={editor} />;
      case "selection":
        return <SelectionTools editor={editor} onAskAi={onAskAi} />;
      case "link":
        return <LinkTools editor={editor} href={last.detail ?? ""} />;
      case "wikiLink":
        return <WikiLinkTools editor={editor} href={last.detail ?? ""} onOpenNote={onOpenNote} />;
      case "heading":
        return <HeadingTools editor={editor} level={last.level ?? 1} />;
      case "bulletList":
      case "orderedList":
      case "taskList":
        return <ListTools editor={editor} kind={current} />;
      case "codeBlock":
        return <CodeTools editor={editor} />;
      case "blockquote":
        return <QuoteTools editor={editor} />;
      case "empty":
        return <EmptyTools editor={editor} noteId={noteId} sectionRef={sectionRef} />;
      default:
        return <TextTools editor={editor} noteId={noteId} sectionRef={sectionRef} />;
    }
  })();

  return (
    <EditorDock
      dockRef={dockRef}
      ariaLabel={t("editor.text_toolbar")}
      pathLabel={t("dock.path")}
      undoRedo={
        <>
          <UndoButton editor={editor} />
          <RedoButton editor={editor} />
        </>
      }
      fixed={
        <>
          <ParagraphFormatMenu editor={editor} />
          <BoldButton editor={editor} />
          <ItalicButton editor={editor} />
          <UnderlineButton editor={editor} />
          <BookmarkTool here={pointHere()} onAdd={async () => {
            const noteId = useNotesStore.getState().activeNote?.note.id;
            const sid = sectionRef.current?.id; // 글 섹션은 활성 섹션이 클릭 때 정해진다
            if (!noteId || !sid) return;
            // 이미 포인트인 글을 누르면 지운다(시트·관계도와 같은 here 토글) — 클릭 시점의 선택으로 다시 판정한다.
            const here = pointHere();
            if (here) return removeBookmark(here);
            await createTextPoint(editor, noteId, sid); // 못 만든 이유는 관문이 알린다
          }} />
        </>
      }
      path={segs}
      onSelectSeg={onSelectSeg}
      ctx={ctx}
      more={<DockMoreMenu editor={editor} />}
    />
  );
}
