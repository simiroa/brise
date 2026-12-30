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
import { EditorCornerTools } from "../editor/EditorCornerTools";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { ToolbarButton } from "../common/toolbar";
import { Gesture, Key, Sep, type CheatsheetItem } from "../common/CheatsheetPopover";
import { IconCode, IconGrab, IconMouseDoubleClick, IconSearch, IconTree } from "../icons";
import { InternalNotePicker } from "../attachments/InternalNotePicker";
import { MapCanvas } from "../../lazySurfaces";
import type { MapCanvasApi, NoteDropInfo } from "./MapCanvas";
import { addPoint, byId, parseMap, clearPos, DIRS, setDir, patchEdgeStyle, setEdgeColor, removeEdge, isTreeEdgeId, type Dir, type Shape, type Tone } from "./model";
import { detachFromParent, patchNodes, removeKeepChildren } from "./multi";
import { DiagramDock, EdgeDockTools, NodeDockTools, type DiagramDockKind } from "./DiagramDock";
import { useUiStore } from "../../stores/ui";
import { TextPanel } from "./TextPanel";
import { SearchStepper } from "../common/SearchStepper";
import { createNoteForLabel, dropImageOnDiagram, dropNoteOnDiagram, linkNode, unlinkNode } from "./noteLinks";
import { serializeText, parseText } from "./text";
import { toMermaid } from "./mermaid";
import { buildProposal, isNoop, type Proposal } from "./proposal";
import { useDiagramDoc } from "./useDiagramDoc";
import { InkLayer } from "./InkLayer";
import { useInkSketch } from "./useInkSketch";
import { addRefToChat, useCanAddToChat } from "../../lib/addToChat";
import { createPoint, findBookmark, pointAnchor, pointIdOf } from "../../lib/bookmarks";
import { BookmarkTool } from "../html/BookmarkTool";
import { onAnchorGoto } from "../html/htmlSectionEvents";

const DIR_GLYPH: Record<Dir, string> = { right: "→", down: "↓", both: "↔" };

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

export function DiagramSection(props: { section: Section; touch?: boolean; readOnly?: boolean }) {
  return (
    <ErrorBoundary>
      <DiagramSectionInner {...props} />
    </ErrorBoundary>
  );
}

function DiagramSectionInner({ section, touch = false, readOnly: readOnlyProp = false }: { section: Section; touch?: boolean; readOnly?: boolean }) {
  const canChat = useCanAddToChat();
  // readOnlyProp: 폰의 오프라인 사본처럼 쓰기가 닿지 않는 때 — 잠금과 같게 다룬다.
  const lockedByNote = useNotesStore((s) => s.activeNote?.note?.content_locked ?? false);
  const contentLocked = lockedByNote || readOnlyProp;
  const doc = useDiagramDoc(section);
  const apiRef = useRef<MapCanvasApi | null>(null);
  const glowClass = useAiGlow(AI_GLOW_KEYS.section(section.id));
  const { d, apply } = doc;
  const sketch = useInkSketch(doc, apiRef);
  const [sel, setSel] = useState<string | null>(null);
  // 도크 맥락의 원본 — 캔버스가 알려 주는 선택(노드 id 목록 / 연결선 id).
  const [selIds, setSelIds] = useState<string[]>([]);
  const [selEdge, setSelEdge] = useState<string | null>(null);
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
  const onSelectMany = useCallback((ids: string[]) => setSelIds(ids), []);
  const onSelectEdge = useCallback((id: string | null) => setSelEdge(id), []);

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

  const noteId = useNotesStore((s) => s.activeNote?.note.id);
  // 포인트(PLAN-2026-12-07-points): DiagramV2.points 에 {id, node_id, last} 를 적고 첨부 행 "pt-<id>" 를 만든다(lib/bookmarks.ts createPoint).
  // 노드 id 는 문서 안에서 안정적이라 앵커는 그대로 노드, 노드가 지워지면 끊어진다(last = 마지막 라벨).
  const attachments = useNotesStore((s) => s.activeNote?.attachments);
  const bookmarkNode = async (id: string, label: string) => {
    if (!noteId) return;
    try {
      await createPoint(noteId, section.id, label || t("search.chat_ref_node"), (pid) => {
        const same = dRef.current.points?.find((p) => p.node_id === id); // 같은 노드에 이미 있으면 그 id 를 이어 쓴다
        if (same) return same.id;
        if (contentLocked) return false;
        apply(addPoint(dRef.current, pid, id), { silent: true }); // 이력 밖 — 되돌리면 첨부 행만 남는다
        return pid;
      });
    } catch {
      // silent-ok: call() 이 실패 토스트를 이미 띄웠다.
    }
  };
  useEffect(
    () =>
      onAnchorGoto(section.id, (a) => {
        const pid = pointIdOf(a);
        if (!pid) return;
        const pt = dRef.current.points?.find((p) => p.id === pid);
        if (pt && dRef.current.nodes.some((n) => n.id === pt.node_id)) apiRef.current?.goTo(pt.node_id);
        else emitNotice(t("points.broken", { value: pt?.last ?? "" })); // 끊어짐(노드 삭제) — 조용히 끝내지 않는다
      }),
    [section.id],
  );

  const readOnly = touch || contentLocked || !!proposal;
  // 읽기 전용(폰·잠금·제안 대기)이면 선택 도구는 안 낸다 — 예전 선택 버블이 안 뜨던 조건과 같다.
  // 검색 중에는 검색 입력·스테퍼가 맥락 칸을 쥔다 — ◀▶ 가 노드를 고를 때마다 도구가 노드로 바뀌면 스테퍼가 사라진다.
  const kind: DiagramDockKind = readOnly || searchOpen
    ? "all"
    : selEdge
      ? "edge"
      : selIds.length > 1
        ? "nodes"
        : selIds.length === 1
          ? "node"
          : "all";
  const pointHereOf = (nodeId: string) => {
    const pt = d.points?.find((p) => p.node_id === nodeId);
    return pt ? findBookmark(attachments, section.id, pointAnchor(pt.id)) : undefined;
  };
  const clearSelection = () => apiRef.current?.select(null);
  const pickedNode = selIds.length === 1 ? byId(d).get(selIds[0]) : undefined;
  const exportMermaid = () => {
    void navigator.clipboard
      .writeText(toMermaid(d))
      .then(() => emitNotice(t("diagram.mermaid_copied")))
      .catch(() => emitNotice(t("diagram.mermaid_copy_failed")));
  };

  /** 맥락 칸의 도구 — 맥락별로 조립한다(노드·연결 도구는 DiagramDock.tsx, 전체 도구는 검색 상태를 쥔 여기). */
  const tools =
    kind === "edge" && selEdge ? (
      <EdgeDockTools
        style={d.edges.find((x) => x.id === selEdge)?.style}
        tree={isTreeEdgeId(selEdge)}
        onStyle={(patch) => {
          const next = patchEdgeStyle(d, selEdge, patch);
          if (next !== d) apply(next);
        }}
        onColor={(tone: Tone) => {
          const next = setEdgeColor(d, selEdge, tone);
          if (next !== d) apply(next);
        }}
        onLabel={() => apiRef.current?.editEdgeLabel()}
        onRemove={() => {
          apply(isTreeEdgeId(selEdge) ? detachFromParent(d, selEdge.slice(2)) : removeEdge(d, selEdge));
          clearSelection();
        }}
      />
    ) : kind === "node" || kind === "nodes" ? (
      <NodeDockTools
        count={selIds.length}
        node={pickedNode}
        onShape={(shape: Shape | undefined) => apply(patchNodes(d, selIds, { shape }))}
        onTone={(tone: Tone) => apply(patchNodes(d, selIds, { color: tone === "default" ? undefined : tone }))}
        onRemove={() => {
          apply(removeKeepChildren(d, selIds));
          clearSelection();
        }}
        onOpenLink={(noteId) => void openLink(noteId)}
        onUnlink={() => pickedNode && apply(unlinkNode(d, pickedNode.id))}
        onPickLink={() => setPicking(true)}
        onPromote={() => void promote()}
        extra={!touch && pickedNode ? <BookmarkTool here={pointHereOf(pickedNode.id)} onAdd={() => bookmarkNode(pickedNode.id, pickedNode.label)} /> : undefined}
      />
    ) : (
      <>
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
                e.stopPropagation(); // 도크 로빙·캔버스 키 동사로 번지지 않게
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
      </>
    );

  return (
    <div className={`map-section ${glowClass}`.trim()} data-testid="diagram-section">
      {/* editor-dock-host: 도크 높이(--dock-h)·위치 기준. 첫 pointerdown 은 헤더 접힘 신호(D7). 도크는 스크롤·이동으로 숨지 않는다. */}
      <div
        className="map-stage editor-dock-host"
        data-text={textOpen || undefined}
        onPointerDownCapture={() => useUiStore.getState().setEditorChromeCollapsed(true)}
      >
        <Suspense fallback={null}>
          <MapCanvas
            doc={doc}
            readOnly={touch || contentLocked || !!proposal}
            ghost={proposal}
            onOpenLink={(noteId) => void openLink(noteId)}
            apiRef={apiRef}
            onSelect={onSelect}
            onSelectMany={onSelectMany}
            onSelectEdge={onSelectEdge}
            highlightIds={matchSet}
            onSearchOpen={openSearch}
            onOpenText={() => setTextOpen(true)}
            onBookmark={touch || contentLocked ? undefined : (id, label) => void bookmarkNode(id, label)}
            onAddToChat={canChat ? (id, label) => addRefToChat({ t: "node", section_id: section.id, node_id: id }, label || t("search.chat_ref_node")) : undefined}
            dropId={`diagram:${section.id}`}
            onDropNote={(info) => void dropNote(info)}
          >
            {!touch && !contentLocked && <InkLayer sketch={sketch} penAuto />}
          </MapCanvas>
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
        {/* 도크가 서는 칸 — 우하단 도구(코너)·텍스트 패널 옆으로 비킨다(diagram.css). Esc 는 키보드를 캔버스로 돌려준다. */}
        <div
          className="map-dock-area"
          onKeyDown={(e) => {
            if (e.key === "Escape") apiRef.current?.focus();
          }}
        >
          <DiagramDock
            kind={kind}
            count={selIds.length}
            touch={touch}
            tools={tools}
            canUndo={doc.canUndo}
            canRedo={doc.canRedo}
            onUndo={doc.undo}
            onRedo={doc.redo}
            onAddNode={() => apiRef.current?.addNode()}
            addDisabled={readOnly}
            onClearSelection={clearSelection}
            onPng={(to) => void apiRef.current?.exportPng(to)}
            onCopyMermaid={exportMermaid}
            sketch={touch ? undefined : { on: sketch.active, toggle: () => sketch.setActive(!sketch.active) }}
          />
        </div>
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
      {/* 텍스트 패널(.map-text, min(320px,42%))이 열리면 그 왼쪽으로 비킨다 — 글 칸을 덮지 않게. */}
      {!touch && (
        <EditorCornerTools
          title={t("diagram.cheat_title")}
          items={cheats()}
          style={textOpen ? { right: "calc(min(320px, 42%) + var(--content-inset))" } : undefined}
        />
      )}
    </div>
  );
}
