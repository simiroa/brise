// 관계도 섹션(kind='diagram') — 문서 상태(useDiagramDoc) + 도구줄 + 캔버스(MapCanvas)를 잇는 얇은 조립부.
import "./diagram.css";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Section } from "../../lib/commands.gen";
import { useNotesStore } from "../../stores/notes";
import { registerDiagramTarget } from "../../lib/aiSectionBridge";
import { emitNotice } from "../../lib/invoke";
import { useAiGlow, AI_GLOW_KEYS } from "../../stores/ai";
import { fetchNoteSummary } from "../../lib/noteSummaries";
import { t } from "../../i18n/t";
import { BodyCollapseToggle } from "../BodyCollapseToggle";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { ToolbarButton, ToolbarDivider } from "../common/toolbar";
import { useToolbarRovingFocus } from "../common/useToolbarRovingFocus";
import { CheatsheetPopover, Gesture, Key, Sep, type CheatsheetItem } from "../common/CheatsheetPopover";
import {
  IconCode, IconCopy, IconGrab, IconImageExport, IconLink, IconMouseDoubleClick, IconNote, IconPaperclip, IconRedo,
  IconSearch, IconTree, IconUndo,
} from "../icons";
import { InternalNotePicker } from "../attachments/InternalNotePicker";
import { MapCanvas } from "../../lazySurfaces";
import type { MapCanvasApi, NoteDropInfo } from "./MapCanvas";
import { byId, parseMap, clearPos, DIRS, setDir, type Dir } from "./model";
import { TextPanel } from "./TextPanel";
import { SearchStepper } from "../common/SearchStepper";
import { createNoteForLabel, dropImageOnDiagram, dropNoteOnDiagram, linkNode, unlinkNode } from "./noteLinks";
import { serializeText, parseText } from "./text";
import { toMermaid } from "./mermaid";
import { buildProposal, isNoop, type Proposal } from "./proposal";
import { useDiagramDoc } from "./useDiagramDoc";

const DIR_GLYPH: Record<Dir, string> = { right: "→", down: "↓", both: "↔" };

/** 되돌리기 버튼을 눌러도 편집 중인 입력의 blur(=확정)가 먼저 일어나지 않게 — 안 막으면 취소+되돌리기가 두 번 먹는다. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

const cheats = (): CheatsheetItem[] => [
  { heading: t("diagram.cheat_keys") },
  { rule: [Key("Tab")], desc: t("diagram.cheat_tab") },
  { rule: [Key("Enter")], desc: t("diagram.cheat_enter") },
  { rule: [Key(t("common.key_shift")), Sep("+"), Key("Tab")], desc: t("diagram.cheat_shift_tab") },
  { rule: [Key("F2")], desc: t("diagram.cheat_f2") },
  { rule: [Key("Space")], desc: t("diagram.cheat_space") },
  { rule: [Key(t("common.key_delete"))], desc: t("diagram.cheat_delete") },
  { rule: [Key("←↑↓→")], desc: t("diagram.cheat_arrows") },
  { rule: [Key(t("common.key_ctrl")), Sep("+"), Key("F")], desc: t("diagram.cheat_search") },
  { rule: [Key(t("diagram.cheat_bubble"))], desc: t("diagram.cheat_bubble_desc") },
  { rule: [Key(t("common.key_ctrl")), Sep("+"), Key("Z")], desc: t("diagram.cheat_undo") },
  { rule: [Key(t("common.key_ctrl")), Sep("+"), Key("A")], desc: t("diagram.cheat_select_all") },
  { rule: [Key(t("common.key_ctrl")), Sep("+"), Key("C / V / D")], desc: t("diagram.cheat_copy") },
  { heading: t("diagram.cheat_mouse") },
  { rule: [Gesture(IconMouseDoubleClick, t("common.gesture_dbl_click"))], desc: t("diagram.cheat_dbl") },
  { rule: [Gesture(IconMouseDoubleClick, t("common.gesture_dbl_click"))], desc: t("diagram.cheat_blank_dbl") },
  { rule: [Gesture(IconGrab, t("diagram.cheat_plus"))], desc: t("diagram.cheat_plus_desc") },
  { rule: [Gesture(IconGrab, t("diagram.cheat_drag"))], desc: t("diagram.cheat_drag_desc") },
  { rule: [Gesture(IconMouseDoubleClick, t("diagram.cheat_edge_dbl"))], desc: t("diagram.cheat_edge_desc") },
  { rule: [Gesture(IconGrab, t("diagram.cheat_multi"))], desc: t("diagram.cheat_multi_desc") },
  { rule: [Gesture(IconGrab, t("diagram.cheat_box"))], desc: t("diagram.cheat_box_desc") },
  { rule: [Gesture(IconGrab, t("diagram.cheat_ctx"))], desc: t("diagram.cheat_ctx_desc") },
];

export function DiagramSection(props: { section: Section; touch?: boolean }) {
  return (
    <ErrorBoundary>
      <DiagramSectionInner {...props} />
    </ErrorBoundary>
  );
}

function DiagramSectionInner({ section, touch = false }: { section: Section; touch?: boolean }) {
  const contentLocked = useNotesStore((s) => s.activeNote?.note?.content_locked ?? false);
  const doc = useDiagramDoc(section);
  const apiRef = useRef<MapCanvasApi | null>(null);
  const roving = useToolbarRovingFocus<HTMLDivElement>();
  const glowClass = useAiGlow(AI_GLOW_KEYS.section(section.id));
  const { d, apply } = doc;
  const [sel, setSel] = useState<string | null>(null);
  const [textOpen, setTextOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const selNode = sel ? byId(d).get(sel) : undefined;
  /** 화면 맞춤 — 방향·정리·펴기 뒤처럼 배치가 바뀐 다음 프레임에 맞춘다(호출 한 곳). */
  const fitSoon = () => requestAnimationFrame(() => apiRef.current?.fitView());

  // 노드 검색 — 이름(label)만, 접힌 가지 안 노드 포함 전체. 입력은 흐림만 바꾸고 이동·펼침은 Enter/◀▶ 가 한다.
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hit, setHit] = useState(-1);
  const searchRef = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => (needle ? d.nodes.filter((n) => n.label.toLowerCase().includes(needle)).map((n) => n.id) : []), [d.nodes, needle]);
  const matchSet = useMemo(() => (needle ? new Set(matches) : null), [needle, matches]);
  const stepSearch = (dir: 1 | -1) => {
    if (!matches.length) return;
    const i = hit < 0 || hit >= matches.length ? (dir > 0 ? 0 : matches.length - 1) : (hit + dir + matches.length) % matches.length;
    setHit(i);
    apiRef.current?.goTo(matches[i]);
  };
  const openSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  }, []);
  const closeSearch = () => {
    setSearchOpen(false);
    setQuery("");
    setHit(-1);
    apiRef.current?.focus();
  };
  const onSelect = useCallback((id: string | null) => setSel(id), []);

  // AI 가 이 섹션을 읽고 고치는 통로 — 원본은 텍스트 투영이고, 돌려받는 값은 텍스트(또는 v2 JSON)다(R5).
  const dRef = useRef(d);
  dRef.current = d;
  // AI 결과는 바로 적용하지 않고 유령 제안으로 겹쳐 보인다 — 수락/거절만 고른다(O3 ②③).
  const [proposal, setProposal] = useState<(Proposal & { base: typeof d }) | null>(null);
  useEffect(() => {
    // 제안을 받은 문서가 바깥에서 바뀌었다(동기화 등) — 낡은 제안은 버린다.
    if (proposal && proposal.base !== d) setProposal(null);
  }, [d, proposal]);
  const selRef = useRef<string | null>(null);
  selRef.current = sel;

  useEffect(
    () =>
      registerDiagramTarget(() => {
        const selected = selRef.current ? dRef.current.nodes.find((n) => n.id === selRef.current) : undefined;
        return {
          sectionId: section.id,
          source: serializeText(dRef.current),
          selectedNodeId: selected?.id,
          selectedNodeLabel: selected?.label,
          replaceSection: async (body: string) => {
            if (useNotesStore.getState().activeNote?.note?.content_locked) {
              emitNotice(t("editor.content_locked_tooltip"));
              return;
            }
            const parsed = parseMap(body);
            const incoming = parsed ?? (() => {
              const r = parseText(body, dRef.current);
              return r.ok ? r.diagram : null;
            })();
            if (!incoming) {
              emitNotice(t("diagram.proposal_invalid"));
              return;
            }
            const p = buildProposal(dRef.current, incoming);
            if (isNoop(p)) {
              emitNotice(t("diagram.proposal_noop"));
              return;
            }
            setProposal({ ...p, base: dRef.current });
          },
        };
      }),
    [section.id],
  );

  const openLink = async (noteId: string) => {
    const summary = await fetchNoteSummary(noteId);
    if (!summary) {
      emitNotice(t("editor.diagram_link_target_missing"));
      return;
    }
    void useNotesStore.getState().selectNote(noteId);
  };

  const dropNote = async (info: NoteDropInfo) => {
    if (info.image) {
      const rel = info.image.sourceId;
      const title = info.image.title || rel.split("/").pop() || rel;
      apply(dropImageOnDiagram(dRef.current, { noteId: info.noteId, rel, title }, info.overNodeId, info.flow).d);
      return;
    }
    const summary = await fetchNoteSummary(info.noteId);
    if (!summary) {
      emitNotice(t("editor.diagram_link_target_missing"));
      return;
    }
    // 비동기 사이에 문서가 바뀌었을 수 있다 — 최신 문서 위에 얹는다.
    const r = dropNoteOnDiagram(dRef.current, { id: info.noteId, title: summary.title }, info.overNodeId, info.flow);
    apply(r.d);
  };

  const promote = async () => {
    if (!selNode || selNode.link) return;
    const noteId = await createNoteForLabel(selNode.label);
    if (noteId) apply(linkNode(dRef.current, selNode.id, noteId));
  };

  /** 선택 버블에 얹는 노드 동사 — 노트 링크 열기/해제, 새 노트로 승격(노트 선택기를 이 조립부가 쥐고 있다). */
  const nodeExtras = (id: string) => {
    const n = byId(d).get(id);
    if (!n) return null;
    return (
      <>
        <ToolbarButton
          testId="diagram-node-link"
          title={n.link ? t("editor.diagram_unlink_note") : t("editor.diagram_link_note")}
          active={!!n.link}
          onClick={() => (n.link ? apply(unlinkNode(d, n.id)) : setPicking(true))}
        >
          <IconLink size={15} strokeWidth={2} />
        </ToolbarButton>
        {!n.link && (
          <ToolbarButton testId="diagram-node-promote" title={t("diagram.promote_note")} onClick={() => void promote()}>
            <IconNote size={15} strokeWidth={2} />
          </ToolbarButton>
        )}
      </>
    );
  };

  return (
    <div className={`map-section ${glowClass}`.trim()} data-testid="diagram-section">
      <div
        className="section-toolbar"
        data-testid="diagram-view-tools"
        role="toolbar"
        aria-label={t("diagram.tools")}
        ref={roving.ref}
        onKeyDown={roving.onKeyDown}
        style={{ gap: "var(--space-2)" }}
      >
        {!touch && (
          <>
            <ToolbarButton testId="diagram-undo" disabled={!doc.canUndo} title={t("diagram.undo")} onMouseDown={keepFocus} onClick={doc.undo}>
              <IconUndo size={15} strokeWidth={2} />
            </ToolbarButton>
            <ToolbarButton testId="diagram-redo" disabled={!doc.canRedo} title={t("diagram.redo")} onMouseDown={keepFocus} onClick={doc.redo}>
              <IconRedo size={15} strokeWidth={2} />
            </ToolbarButton>
            <ToolbarDivider />
          </>
        )}
        <div className="map-toolbar-spacer" />
        {!touch && (
          <>
            <ToolbarButton testId="diagram-export-png" title={t("editor.diagram_export_png")} onClick={() => void apiRef.current?.exportPng("file")}>
              <IconImageExport size={15} strokeWidth={2} />
            </ToolbarButton>
            <ToolbarButton testId="diagram-export-png-attach" title={t("editor.diagram_export_png_attach")} onClick={() => void apiRef.current?.exportPng("attach")}>
              <IconPaperclip size={15} strokeWidth={2} />
            </ToolbarButton>
            <ToolbarButton
              testId="diagram-copy-mermaid"
              title={t("diagram.copy_mermaid")}
              onClick={() => {
                void navigator.clipboard
                  .writeText(toMermaid(d))
                  .then(() => emitNotice(t("diagram.mermaid_copied")))
                  .catch(() => emitNotice(t("diagram.mermaid_copy_failed")));
              }}
            >
              <IconCopy size={15} strokeWidth={2} />
            </ToolbarButton>
            <ToolbarDivider />
          </>
        )}
        {!touch && !contentLocked && (
          <span className="map-dir-btns" role="group" aria-label={t("diagram.dir_label")} data-testid="map-dir-btns">
            {DIRS.map((dr: Dir) => (
              <ToolbarButton
                key={dr}
                testId={`diagram-dir-${dr}`}
                title={t(`diagram.dir_${dr}`)}
                active={(d.dir ?? "right") === dr}
                onClick={() => {
                  apply(setDir(d, dr));
                  fitSoon();
                }}
              >
                <span aria-hidden>{DIR_GLYPH[dr]}</span>
              </ToolbarButton>
            ))}
          </span>
        )}
        <ToolbarButton
          testId="diagram-arrange"
          title={t("diagram.arrange")}
          disabled={!d.pos || contentLocked}
          onClick={() => {
            apply(clearPos(d));
            fitSoon();
          }}
        >
          <IconTree size={15} strokeWidth={2} />
        </ToolbarButton>
        {searchOpen ? (
          <span className="map-search" data-testid="map-search">
            <input
              ref={searchRef}
              className="map-search__input"
              data-testid="map-search-input"
              value={query}
              placeholder={t("diagram.search_placeholder")}
              aria-label={t("diagram.search")}
              onChange={(e) => {
                setQuery(e.target.value);
                setHit(-1);
              }}
              onKeyDown={(e) => {
                e.stopPropagation(); // 도구줄 로빙·캔버스 키 동사로 번지지 않게
                if (e.nativeEvent.isComposing) return; // 한글 조합 중 Enter 는 글자 확정이다 — 이동 금지
                if (e.key === "Enter") {
                  e.preventDefault();
                  stepSearch(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  closeSearch();
                }
              }}
            />
            {needle && <SearchStepper index={hit >= 0 && hit < matches.length ? hit + 1 : 0} count={matches.length} onPrev={() => stepSearch(-1)} onNext={() => stepSearch(1)} testId="map-search-stepper" />}
            <ToolbarButton testId="map-search-close" title={t("diagram.search_close")} onClick={closeSearch}>
              <span aria-hidden>×</span>
            </ToolbarButton>
          </span>
        ) : (
          <ToolbarButton testId="diagram-search" title={t("diagram.search")} onClick={openSearch}>
            <IconSearch size={15} strokeWidth={2} />
          </ToolbarButton>
        )}
        <ToolbarButton testId="diagram-text-toggle" title={t("diagram.text_toggle")} active={textOpen} onClick={() => setTextOpen((v) => !v)}>
          <IconCode size={15} strokeWidth={2} />
        </ToolbarButton>
      </div>
      <div className="map-stage">
        <Suspense fallback={null}>
          <MapCanvas
            doc={doc}
            readOnly={touch || contentLocked || !!proposal}
            ghost={proposal}
            onOpenLink={(noteId) => void openLink(noteId)}
            apiRef={apiRef}
            onSelect={onSelect}
            nodeExtras={(id) => nodeExtras(id)}
            highlightIds={matchSet}
            onSearchOpen={openSearch}
            onOpenText={() => setTextOpen(true)}
            dropId={`diagram:${section.id}`}
            onDropNote={(info) => void dropNote(info)}
          />
        </Suspense>
        {proposal && (
          <div className="map-proposal" role="alertdialog" aria-label={t("diagram.proposal_title")} data-testid="map-proposal" onKeyDown={(e) => { if (e.key === "Escape") setProposal(null); }}>
            <span>{t("diagram.proposal_title")}</span>
            <span className="map-proposal__sum">
              {t("diagram.proposal_summary", { added: proposal.added.size, changed: proposal.changed.size, removed: proposal.removed.size })}
            </span>
            <button
              type="button"
              className="btn btn--sm"
              data-testid="map-proposal-accept"
              autoFocus
              onClick={() => {
                apply(proposal.next);
                setProposal(null);
                apiRef.current?.focus();
              }}
            >
              {t("diagram.proposal_accept")}
            </button>
            <button type="button" className="btn btn--sm" data-testid="map-proposal-reject" onClick={() => { setProposal(null); apiRef.current?.focus(); }}>
              {t("diagram.proposal_reject")}
            </button>
          </div>
        )}
        {textOpen && <TextPanel doc={doc} readOnly={contentLocked || !!proposal} touch={touch} />}
      </div>
      {picking && selNode && (
        <InternalNotePicker
          excludeNoteId={useNotesStore.getState().activeNote?.note.id ?? null}
          onPick={(noteId) => {
            apply(linkNode(dRef.current, selNode.id, noteId));
            setPicking(false);
          }}
          onCancel={() => setPicking(false)}
        />
      )}
      {!touch && (
        <div data-testid="diagram-hint-bar" className="section-statusbar">
          <BodyCollapseToggle />
          <CheatsheetPopover title={t("diagram.cheat_title")} items={cheats()} />
        </div>
      )}
    </div>
  );
}
