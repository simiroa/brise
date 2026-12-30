import { useEffect, useState } from "react";
import { getMarkRange, type Editor } from "@tiptap/core";
import { t } from "../../../i18n/t";
import { copyText, copyWithNotice } from "../../../lib/clipboard";
import { fetchNoteSummary } from "../../../lib/noteSummaries";
import { linkSiteLabel, openExternalUrl } from "../../../lib/urls";
import { useNotesStore } from "../../../stores/notes";
import { InternalNotePicker } from "../../attachments/InternalNotePicker";
import { ToolbarButton, ToolbarDivider } from "../../common/toolbar";
import {
  IconBulletList, IconCheck, IconCodeBlock, IconCopy, IconExternalLink, IconH1, IconH2, IconH3, IconLink,
  IconMinimize, IconOrderedList, IconQuote, IconTable,
} from "../../icons";
import { shiftListItem } from "../toolbar/FormatMenus";
import { ImageButton, LinkButton } from "../toolbar/buttons";

/** 글자 있는 작은 버튼 — 들여쓰기·일반 문단으로 같은 동사. */
function TextBtn({ title, label, onClick, testId }: { title: string; label: string; onClick: () => void; testId?: string }) {
  return (
    <ToolbarButton className="toolbar-btn--text" testId={testId} title={title} onClick={onClick}>
      <span>{label}</span>
    </ToolbarButton>
  );
}

/** 링크 칩 — 도메인을 앞에, 전체 주소는 title. */
function Chip({ label, title, testId }: { label: string; title: string; testId: string }) {
  return (
    <span className="editor-dock-chip" data-testid={testId} title={title}>
      <IconLink size={13} strokeWidth={2} aria-hidden />
      <span>{label}</span>
    </span>
  );
}

/** 캐럿이 걸친 링크 전체 범위를 선택으로 넓힌다 — 캐럿만 있어도 링크 단위 동작이 된다. */
const onWholeLink = (editor: Editor) => editor.chain().focus().extendMarkRange("link");

/** 링크 맥락 — 주소 칩 · 브라우저로 열기(Ctrl+클릭과 같은 openExternalUrl) · 주소 복사 · 편집(LinkButton) · 링크 제거. */
export function LinkTools({ editor, href }: { editor: Editor; href: string }) {
  return (
    <>
      <Chip label={linkSiteLabel(href)} title={href} testId="dock-link-chip" />
      <ToolbarButton testId="dock-link-open" title={t("dock.link_open")} onClick={() => void openExternalUrl(href)}>
        <IconExternalLink size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarButton testId="dock-link-copy" title={t("dock.link_copy")} onClick={() => void copyWithNotice(href, t("dock.link_copied"))}>
        <IconCopy size={15} strokeWidth={2} />
      </ToolbarButton>
      <LinkButton editor={editor} editExisting />
      <TextBtn testId="dock-link-unset" title={t("editor.link_remove")} label={t("editor.link_remove")} onClick={() => onWholeLink(editor).unsetLink().run()} />
    </>
  );
}

/** 노트 제목 — 비동기 조회(노트가 사라졌으면 빈 값). */
function useNoteTitle(noteId: string): string {
  const [title, setTitle] = useState("");
  useEffect(() => {
    setTitle("");
    let alive = true;
    void fetchNoteSummary(noteId).then((s) => {
      if (alive && s) setTitle(s.title);
    });
    return () => {
      alive = false;
    };
  }, [noteId]);
  return title;
}

/**
 * 노트 링크 맥락 — 노트는 `note://<id>` 주소의 link 마크다. 제목 칩 · 노트 열기(onOpenNote = 본문 클릭과 같은 길) ·
 * 연결 해제(같은 글자의 일반 텍스트로) · 다른 노트로(기존 InternalNotePicker 로 주소와 글자를 새 노트 것으로).
 */
export function WikiLinkTools({ editor, href, onOpenNote }: { editor: Editor; href: string; onOpenNote: (noteId: string) => void }) {
  const noteId = href.slice("note://".length);
  const title = useNoteTitle(noteId);
  const [picking, setPicking] = useState<{ from: number; to: number } | null>(null);

  const startRetarget = () => {
    // 범위만 재고 선택은 그대로 둔다 — 링크 전체를 선택해 버리면 맥락이 `노트 링크 › 선택` 으로 바뀌어 이 도구(와 고르던 선택기)가 사라진다.
    const { $from } = editor.state.selection;
    const range = getMarkRange($from, editor.schema.marks.link, { href }) ?? getMarkRange(editor.state.doc.resolve(Math.max(0, $from.pos - 1)), editor.schema.marks.link, { href });
    if (range) setPicking(range);
  };
  const retarget = async (newId: string) => {
    const range = picking;
    setPicking(null);
    const summary = await fetchNoteSummary(newId);
    if (!range || !summary || editor.isDestroyed) return;
    const size = editor.state.doc.content.size;
    editor
      .chain()
      .focus()
      .insertContentAt(
        { from: Math.min(range.from, size), to: Math.min(range.to, size) },
        { type: "text", text: summary.title, marks: [{ type: "link", attrs: { href: `note://${newId}` } }] },
      )
      .run();
  };

  return (
    <>
      <Chip label={title || t("dock.seg_wiki_link")} title={title} testId="dock-wiki-chip" />
      <ToolbarButton testId="dock-wiki-open" title={t("dock.note_open")} onClick={() => onOpenNote(noteId)}>
        <IconExternalLink size={15} strokeWidth={2} />
      </ToolbarButton>
      <TextBtn testId="dock-wiki-retarget" title={t("dock.wiki_retarget")} label={t("dock.wiki_retarget")} onClick={startRetarget} />
      <TextBtn testId="dock-wiki-unset" title={t("dock.wiki_unlink")} label={t("dock.wiki_unlink")} onClick={() => onWholeLink(editor).unsetLink().run()} />
      {picking && (
        <InternalNotePicker
          excludeNoteId={useNotesStore.getState().activeNote?.note.id ?? null}
          onPick={(id) => void retarget(id)}
          onCancel={() => setPicking(null)}
        />
      )}
    </>
  );
}

/** 제목 맥락 — H1·H2·H3 전환(현재 단계가 눌림). 접기·링크 복사는 W6. */
export function HeadingTools({ editor, level }: { editor: Editor; level: number }) {
  const icons = { 1: IconH1, 2: IconH2, 3: IconH3 } as const;
  return (
    <>
      {([1, 2, 3] as const).map((lv) => {
        const Icon = icons[lv];
        return (
          <ToolbarButton
            key={lv}
            testId={`dock-heading-${lv}`}
            title={t(`editor.heading_${lv}`)}
            active={level === lv}
            onClick={() => editor.chain().focus().toggleHeading({ level: lv }).run()}
          >
            <Icon size={15} strokeWidth={2} />
          </ToolbarButton>
        );
      })}
    </>
  );
}

/** 목록·체크 맥락 — 종류 전환(글머리/번호/체크) | 내어쓰기·들여쓰기(문단 메뉴와 같은 shiftListItem). 체크 날짜는 W6. */
export function ListTools({ editor, kind }: { editor: Editor; kind: "bulletList" | "orderedList" | "taskList" }) {
  return (
    <>
      <ToolbarButton testId="dock-list-bullet" title={t("editor.bullet_list")} active={kind === "bulletList"} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <IconBulletList size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarButton testId="dock-list-ordered" title={t("editor.ordered_list")} active={kind === "orderedList"} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <IconOrderedList size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarButton testId="dock-list-task" title={t("editor.task")} active={kind === "taskList"} onClick={() => editor.chain().focus().toggleTaskList().run()}>
        <IconCheck size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarDivider />
      <TextBtn testId="dock-list-outdent" title={t("editor.outdent")} label={t("editor.outdent")} onClick={() => shiftListItem(editor, "out")} />
      <TextBtn testId="dock-list-indent" title={t("editor.indent")} label={t("editor.indent")} onClick={() => shiftListItem(editor, "in")} />
    </>
  );
}

/** 코드 맥락 — 코드 복사(본문 코드 블록의 복사 버튼과 같은 copyText) · 일반 문단으로. 언어 고르기는 W6. */
export function CodeTools({ editor }: { editor: Editor }) {
  return (
    <>
      <ToolbarButton
        testId="dock-code-copy"
        title={t("editor.code_copy")}
        onClick={() => void copyText(editor.state.selection.$from.parent.textContent, "editor", "code_copy_failed")}
      >
        <IconCopy size={15} strokeWidth={2} />
      </ToolbarButton>
      <TextBtn testId="dock-code-unwrap" title={t("dock.to_paragraph")} label={t("dock.to_paragraph")} onClick={() => editor.chain().focus().setParagraph().run()} />
    </>
  );
}

/** 인용 맥락 — 일반 문단으로(인용 해제). 콜아웃은 W6. */
export function QuoteTools({ editor }: { editor: Editor }) {
  return <TextBtn testId="dock-quote-unwrap" title={t("dock.to_paragraph")} label={t("dock.to_paragraph")} onClick={() => editor.chain().focus().toggleBlockquote().run()} />;
}

/** 빈 줄 맥락 — 이미지·표·코드·체크·인용·구분선 삽입(슬래시 메뉴와 같은 명령) + `/ 더 보기`(슬래시 메뉴 여는 글자 `/` 를 넣는다). */
export function EmptyTools({ editor, noteId, sectionRef }: { editor: Editor; noteId: string; sectionRef: { current: { id: string } | null } }) {
  return (
    <>
      <ImageButton editor={editor} noteId={noteId} sectionRef={sectionRef} />
      <ToolbarButton testId="dock-empty-table" title={t("editor.table_insert")} onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run()}>
        <IconTable size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarButton testId="dock-empty-code" title={t("editor.code_block")} onClick={() => editor.chain().focus().toggleCodeBlock().run()}>
        <IconCodeBlock size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarButton testId="dock-empty-task" title={t("editor.task")} onClick={() => editor.chain().focus().toggleTaskList().run()}>
        <IconCheck size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarButton testId="dock-empty-quote" title={t("editor.blockquote")} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <IconQuote size={15} strokeWidth={2} />
      </ToolbarButton>
      <ToolbarButton testId="dock-empty-divider" title={t("editor.divider")} onClick={() => editor.chain().focus().setHorizontalRule().run()}>
        <IconMinimize size={15} strokeWidth={2} />
      </ToolbarButton>
      <TextBtn testId="dock-empty-slash" title={t("dock.slash_more")} label={t("dock.slash_more")} onClick={() => editor.chain().focus().insertContent("/").run()} />
    </>
  );
}
