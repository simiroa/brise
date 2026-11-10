// 관계도 캔버스 — xyflow 위의 얇은 층. 보기 셋(마인드맵·자유·흐름)은 같은 모델을 treeLayout 으로 다르게 놓을 뿐이고,
// 손맛은 키보드/제스처 동사(editVerbs.ts)에서 나온다. 모든 편집은 doc.apply 한 번 = 되돌리기 한 단계.
import "@xyflow/react/dist/style.css";
import "./diagram.css";
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import {
  Background,
  ConnectionMode,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useUpdateNodeInternals,
  useReactFlow,
  type Edge,
  type OnConnectEnd,
  type OnConnectStart,
  type OnSelectionChangeParams,
} from "@xyflow/react";
import type { DiagramDoc } from "./useDiagramDoc";
import { addChild, addEdge, byId, clearPos, collapseAll, foldState, toggleFold, expandAll, expandAncestors, edgeStyleOf, isTreeEdgeId, patchEdgeStyle, patchNode, removeEdge, setDir, setEdgeColor, setEdgeLabel, setPos, treeEdgeId, visibleIds, type EdgeStyle, type Shape, type Tone } from "./model";
import { copySubtrees, detachFromParent, duplicate, patchNodes, pasteClip, pinPasted, removeKeepChildren, removeNodes, setParents, withDescendants, type Clip } from "./multi";
import { MapContextMenu, type MapMenuState } from "./MapContextMenu";
import { EdgeBottomContent, EdgeTopContent, MapBubble, NodeBottomContent, NodeTopContent, type BubbleAnchor } from "./MapBubble";
import { BRANCH_COLORS, TONE_STROKE, branchIndex, flippedIds, layoutFor, sizeOf } from "./treeLayout";
import { useAttachmentsBase } from "../../lib/attachmentsBase";
import { commitEdit, keyVerb, type EditState } from "./editVerbs";
import { MapCtx, mapNodeTypes, type MapFlowNode, type MapCtxValue } from "./MapNode";
import { t } from "../../i18n/t";
import type { Proposal } from "./proposal";
import type { Dir } from "./model";
import { emitNotice } from "../../lib/invoke";
import { noteDropTargetProps, registerNoteDropHandler } from "../../lib/noteDrag";
import { exportFlowPngAttachment, exportFlowPngToFile } from "./flowPng";
import { reportFallback } from "../../lib/diag";
import { useConnectionGuard } from "./useConnectionGuard";

export interface MapCanvasApi {
  fitView: () => void;
  /** 노드로 이동 — 선택 + 접힌 조상 펼침(되돌리기 한 단계) + 화면 따라가기. 검색·방향키·기존 이동이 같은 경로. */
  goTo: (id: string) => void;
  /** 지금 보이는 노드·연결 그림을 PNG 로 만들 때 쓰는 DOM(뷰포트). */
  viewportEl: () => HTMLElement | null;
  focus: () => void;
  select: (id: string | null) => void;
  /** 대표 선택 노드(다중이면 마지막) id. */
  selected: () => string | null;
  /** 선택된 노드 전부. */
  selectedIds: () => string[];
  /** 지금 그림 전체를 PNG 로 — 파일(저장 대화상자) 또는 노트 첨부. 안내 토스트까지 이 안에서 낸다. */
  exportPng: (to: "file" | "attach") => Promise<void>;
}

/** 노트를 캔버스에 끌어다 놓았다 — 놓은 곳 아래 노드(없으면 null)와 놓은 자리의 흐름 좌표. */
export interface NoteDropInfo {
  noteId: string;
  overNodeId: string | null;
  /** 갤러리 이미지를 끌어 놓았다면 그 첨부(원본 rel 경로)와 이름. */
  image?: { sourceId: string; title?: string };
  flow: { x: number; y: number };
}

interface Props {
  doc: DiagramDoc;
  readOnly: boolean;
  onOpenLink: (noteId: string, sectionId?: string) => void;
  apiRef?: MutableRefObject<MapCanvasApi | null>;
  /** 선택 노드가 바뀔 때(도구줄이 노드 동사를 보이게). 다중이면 대표 하나(마지막). */
  onSelect?: (id: string | null) => void;
  /** 선택 노드 전체(다중 선택 도구줄용). */
  onSelectMany?: (ids: string[]) => void;
  /** 선택 연결선(교차 연결)이 바뀔 때 — 도구줄이 선 스타일 동사를 보이게. */
  onSelectEdge?: (id: string | null) => void;
  /** 드롭 대상 id(`diagram:<sectionId>`) — 있으면 사이드바의 노트를 끌어다 놓을 수 있다(링크 노드가 된다). */
  dropId?: string;
  onDropNote?: (info: NoteDropInfo) => void;
  /** AI 유령 제안(수락/거절 대기) — 있으면 제안이 겹쳐 그려진다. */
  ghost?: Proposal | null;
  /** 홀로 선택한 노드의 선택 버블에 덧붙일 동사(링크 등) — 호출자가 노트 선택기를 쥐고 있어서 위로 올린다. */
  nodeExtras?: (id: string) => ReactNode;
  /** 노드 검색 중 일치하는 id — 있으면 나머지는 흐리게. */
  highlightIds?: Set<string> | null;
  /** 캔버스에서 Ctrl+F — 검색 열기. */
  onSearchOpen?: () => void;
  /** 배경 우클릭 메뉴의 "텍스트 패널 열기". */
  onOpenText?: () => void;
  children?: React.ReactNode;
}

export function MapCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <MapCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

/** 복사한 서브트리 — 모듈 수준이라 다른 관계도로 붙여넣을 수 있다(OS 클립보드는 건드리지 않는다). */
let mapClip: Clip | null = null;

/* type-scale-exempt: React Flow fitView 의 padding 은 뷰포트 비율 인자지 CSS 간격이 아니다 */
const FIT = { padding: 0.2 };
/** 선택 노드를 따라갈 때 화면 가장자리에서 남기는 여백(화면 px). */
const FOLLOW_MARGIN = 24;

/** 연결선이 붙을 핸들 — 가로: 오른쪽으로 나가 왼쪽으로 들어오되 both 의 거울쪽 노드는 반대. 세로: 아래로 나가 위로 들어온다. */
function handlesFor(down: boolean, fromFlipped: boolean, toFlipped: boolean) {
  if (down) return { sourceHandle: "sb", targetHandle: "tt" };
  // 부모가 거울쪽이면 왼쪽으로 나가고, 아니면 자식이 거울쪽일 때만 왼쪽으로 나간다.
  const left = fromFlipped || toFlipped;
  return { sourceHandle: left ? "sl" : "sr", targetHandle: left ? "tr" : "tl" };
}

function MapCanvasInner({ doc, readOnly, onOpenLink, apiRef, onSelect, onSelectMany, onSelectEdge, dropId, onDropNote, ghost, nodeExtras, highlightIds, onSearchOpen, onOpenText, children }: Props) {
  const { d, apply } = doc;
  const { screenToFlowPosition, fitView, getIntersectingNodes, getNodes, getViewport, setCenter } = useReactFlow();
  const hostRef = useRef<HTMLDivElement>(null);
  useConnectionGuard();
  // 선택은 id 목록이 원본이다. 대표(rep)는 마지막 하나 — 도구줄·AI 호환용. 키 동사(Tab/Enter/F2…)는 단일 선택일 때만 먹는다.
  const [selIds, setSelIds] = useState<string[]>([]);
  const setSel = (id: string | null) => setSelIds(id ? [id] : []);
  const sel = selIds.length === 1 ? selIds[0] : null;
  const rep = selIds[selIds.length - 1] ?? null;
  const selSet = useMemo(() => new Set(selIds), [selIds]);
  const [menu, setMenu] = useState<MapMenuState | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [edgeEdit, setEdgeEdit] = useState<{ id: string; x: number; y: number; value: string } | null>(null);
  const connectStart = useRef<{ x: number; y: number } | null>(null);
  const edgeCancelled = useRef(false);
  /** 키보드·만들기로 선택이 옮겨졌을 때 화면이 따라가야 할 노드 — 배치가 반영된 렌더 뒤에 한 번 처리한다. */
  const followRef = useRef<string | null>(null);
  const [followTick, setFollowTick] = useState(0);
  /** 화면이 따라가야 할 노드를 알린다 — 이미 보이면 안 움직인다. 선택 이동·새 노드·붙여넣기·검색이 전부 이 한 곳을 지난다. */
  const follow = (id: string) => {
    followRef.current = id;
    setFollowTick((n) => n + 1);
  };

  const state = (): EditState => ({ d, sel, editing, fresh });
  /** 전이 결과를 문서와 화면 상태에 한 번에 반영한다. */
  const run = (next: EditState, merge = false) => {
    if (next.d !== d) apply(next.d, { merge });
    if (next.sel) follow(next.sel);
    setSel(next.sel);
    setSelEdge(null);
    setEditing(next.editing);
    setFresh(next.fresh);
  };

  // ── 노드/연결 만들기 ─────────────────────────────────────────────────
  // AI 유령 제안이 있으면 겹친 그림(제안 + 지워질 노드)을 그린다 — 편집은 그동안 잠긴다(호출자가 readOnly 로).
  const shown = ghost?.shown ?? d;
  const layout = useMemo(() => layoutFor(shown), [shown]);
  const branch = useMemo(() => branchIndex(shown), [shown]);
  const vis = useMemo(() => visibleIds(shown), [shown]);
  const flipped = useMemo(() => flippedIds(shown, layout), [shown, layout]);
  const { baseDir, convert } = useAttachmentsBase();
  const ghostOf = (id: string): "add" | "remove" | "change" | undefined =>
    !ghost ? undefined : ghost.added.has(id) ? "add" : ghost.removed.has(id) ? "remove" : ghost.changed.has(id) ? "change" : undefined;

  const derived = useMemo<MapFlowNode[]>(() => {
    const kids = new Map<string, number>();
    for (const n of shown.nodes) if (n.parent) kids.set(n.parent, (kids.get(n.parent) ?? 0) + 1);
    return shown.nodes
      .filter((n) => vis.has(n.id) && layout[n.id])
      .map((n) => ({
        id: n.id,
        type: "map" as const,
        position: layout[n.id],
        selected: selSet.has(n.id),
        draggable: !readOnly,
        connectable: !readOnly,
        data: {
          label: n.label,
          width: sizeOf(n).w,
          height: sizeOf(n).h === 36 ? undefined : sizeOf(n).h,
          shape: n.shape,
          dir: shown.dir ?? "right",
          flip: flipped.has(n.id),
          imageSrc: n.link?.attachmentRel && baseDir && convert ? convert(`${baseDir}/${n.link.attachmentRel}`) : undefined,
          tone: n.color,
          branch: branch.get(n.id) ?? -1,
          link: n.link,
          childCount: kids.get(n.id) ?? 0,
          collapsed: !!n.collapsed,
          editing: editing === n.id,
          dropTarget: dropTarget === n.id,
          readOnly,
          ghost: ghostOf(n.id),
          dim: !!highlightIds && !highlightIds.has(n.id),
        },
      }));
    // resetKey: 끌다 놓은 노드를 배치 자리로 되돌리려고 같은 내용을 한 번 더 흘려보낸다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, ghost, layout, branch, vis, flipped, baseDir, convert, selSet, editing, dropTarget, readOnly, resetKey, highlightIds]);

  const [nodes, setNodes, onNodesChange] = useNodesState<MapFlowNode>(derived);
  useEffect(() => {
    // 측정된 크기는 유지한 채 위치·데이터만 갈아 끼운다(깜빡임 방지).
    setNodes((prev) => {
      const m = new Map(prev.map((p) => [p.id, p]));
      return derived.map((n) => {
        const p = m.get(n.id);
        // 끌고 있는 노드는 위치·dragging 을 건드리지 않는다 — 드롭 대상 강조가 바뀔 때 손에서 튀어 돌아가지 않게.
        return p?.dragging ? { ...n, position: p.position, dragging: true, measured: p.measured } : { ...n, measured: p?.measured };
      });
    });
  }, [derived, setNodes]);

  // 방향·거울쪽(flip)이 바뀌면 노드마다 Handle 구성이 달라진다(down = tt·sb / right·both = tl·tr·sr|sl). xyflow 는 핸들 위치를
  // 노드 크기 측정 때만 다시 재므로, 크기가 안 변하는 전환(right→down)에선 낡은 핸들 캐시 때문에 선이 전부 사라진다.
  // 핸들이 실제로 바뀐 렌더 뒤(= nodes 상태 기준)에 전 노드를 한 번만 다시 잰다 — 방향이 바뀌는 지점 한 곳.
  const updateNodeInternals = useUpdateNodeInternals();
  const handleSig = useMemo(() => nodes.map((n) => `${n.id}:${n.data.dir}:${n.data.flip ? 1 : 0}:${n.data.readOnly ? 1 : 0}`).join("|"), [nodes]);
  useEffect(() => {
    if (nodes.length) updateNodeInternals(nodes.map((n) => n.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleSig]);

  const edges = useMemo<Edge[]>(() => {
    const out: Edge[] = [];
    for (const n of shown.nodes) {
      if (!n.parent || !vis.has(n.id) || !vis.has(n.parent)) continue;
      const b = branch.get(n.id) ?? -1;
      const g = ghostOf(n.id);
      out.push({
        id: treeEdgeId(n.id),
        source: n.parent,
        target: n.id,
        ...handlesFor(shown.dir === "down", flipped.has(n.parent), flipped.has(n.id)),
        type: "default",
        selectable: !readOnly,
        focusable: false,
        selected: treeEdgeId(n.id) === selEdge,
        className: `map-edge map-edge--tree${n.edgeStyle?.dash ? " map-edge--dash" : ""}${n.edgeStyle?.thick ? " map-edge--thick" : ""}${g ? ` map-edge--ghost-${g}` : ""}`,
        data: { branch: b },
        style: n.edgeStyle?.color ? { stroke: TONE_STROKE[n.edgeStyle.color] } : b >= 0 ? { stroke: BRANCH_COLORS[b % BRANCH_COLORS.length] } : undefined,
      });
    }
    for (const e of shown.edges) {
      if (!vis.has(e.from) || !vis.has(e.to)) continue;
      const eg = ghost ? (ghost.edgesAdded.has(e.id) ? "add" : ghost.edgesRemoved.has(e.id) ? "remove" : "") : "";
      out.push({
        id: e.id,
        source: e.from,
        target: e.to,
        ...handlesFor(shown.dir === "down", flipped.has(e.from), flipped.has(e.to)),
        type: "default",
        label: e.label,
        selected: e.id === selEdge,
        className: `map-edge map-edge--cross${e.style?.dash ? " map-edge--dash" : ""}${e.style?.thick ? " map-edge--thick" : ""}${eg ? ` map-edge--ghost-${eg}` : ""}`,
        ...(e.style?.color ? { style: { stroke: TONE_STROKE[e.style.color] } } : {}),
        // 라벨 배경 = 알약 + 얇은 테두리(선 색과 연동). 둥글기는 diagram.css 의 rx.
        labelBgStyle: { stroke: e.style?.color ? TONE_STROKE[e.style.color] : "var(--muted)", strokeWidth: 1 },
        labelBgPadding: [12, 3],
        markerEnd: { type: "arrowclosed" as never, width: 14, height: 14, ...(e.style?.color ? { color: TONE_STROKE[e.style.color] } : {}) },
        ...(e.style?.both ? { markerStart: { type: "arrowclosed" as never, width: 14, height: 14, ...(e.style?.color ? { color: TONE_STROKE[e.style.color] } : {}) } } : {}),
      });
    }
    return out;
  }, [shown, ghost, vis, branch, selEdge, readOnly]);

  // ── 동사 ─────────────────────────────────────────────────────────────
  const focusHost = () => hostRef.current?.focus({ preventScroll: true });

  const ctxImpl: MapCtxValue = {
      commit: (label, then) => {
        const s = state();
        if (!s.editing) return;
        if (!label.trim() && s.fresh === s.editing && then === "stay") {
          // 이름 없이 확정한 새 노드는 만들지 않은 것으로 — 만들기 단계를 버린다(redo 에 안 남김). Enter/Tab 으로 이어 만든 경우는 해당 없음(앞의 빈 노드는 남는다).
          doc.drop();
          setEditing(null);
          setFresh(null);
          setSel(null);
          focusHost();
          return;
        }
        const { rename, after } = commitEdit(s, label, then);
        if (rename !== d) apply(rename, { merge: s.fresh === s.editing });
        run(after);
        if (then === "stay") focusHost();
      },
      cancel: () => {
        const s = state();
        if (s.fresh && s.fresh === s.editing) doc.drop();
        setEditing(null);
        setFresh(null);
        if (s.fresh) setSel(null);
        focusHost();
      },
      startEdit: (id) => {
        if (readOnly) return;
        follow(id);
        setSel(id);
        setEditing(id);
        setFresh(null);
      },
      addChild: (id) => {
        if (readOnly) return;
        const r = addChild(d, id);
        run({ d: r.d, sel: r.id, editing: r.id, fresh: r.id });
      },
      toggle: (id) => apply(patchNode(d, id, { collapsed: undefined })),
      openLink: (id) => {
        const link = byId(d).get(id)?.link;
        if (link) onOpenLink(link.noteId, link.sectionId);
      },
  };
  // ctx 는 정체가 안 바뀐다(노드가 전부 다시 그려지지 않게) — 메서드는 매 렌더 갱신되는 ctxImpl 을 부른다(latest-ref).
  const ctxImplRef = useRef(ctxImpl);
  ctxImplRef.current = ctxImpl;
  const ctx = useMemo<MapCtxValue>(
    () => ({
      commit: (l, th) => ctxImplRef.current.commit(l, th),
      cancel: () => ctxImplRef.current.cancel(),
      startEdit: (id) => ctxImplRef.current.startEdit(id),
      addChild: (id) => ctxImplRef.current.addChild(id),
      toggle: (id) => ctxImplRef.current.toggle(id),
      openLink: (id) => ctxImplRef.current.openLink(id),
    }),
    [],
  );

  // ── 다중 선택 동사 ───────────────────────────────────────────────────
  const selectIds = (ids: string[]) => {
    setSelIds(ids);
    setSelEdge(null);
  };
  /** 붙여넣기·복제 결과를 한 단계로 반영하고 새로 생긴 최상위 노드들을 선택한다. */
  const applyPaste = (r: { d: typeof d; ids: string[] } | null) => {
    if (!r) return;
    apply(r.d);
    if (r.ids[0]) follow(r.ids[0]);
    selectIds(r.ids);
  };
  /** 삭제: 기본은 선택한 노드만(자식은 독립 루트로 승격), deep 이면 하위까지. 한 번의 apply = 되돌리기 한 단계. */
  const removeSelection = (deep = false) => {
    if (!selIds.length) return;
    apply(deep ? removeNodes(d, selIds) : removeKeepChildren(d, selIds));
    selectIds([]);
  };
  /** 선택한 연결선 삭제 — 교차 연결은 선만, 트리 연결선은 자식을 부모에서 떼어 독립 루트로. */
  const removeSelectedEdge = (id: string) => {
    apply(isTreeEdgeId(id) ? detachFromParent(d, id.slice(2)) : removeEdge(d, id));
    setSelEdge(null);
  };
  const duplicateSelection = () => {
    if (readOnly || !selIds.length) return;
    applyPaste(duplicate(d, selIds));
  };

  /** 노드로 이동: 선택 + 접힌 조상 펼침(한 번의 apply = 되돌리기 한 단계) + 화면 따라가기. 잠금 중엔 펼치지 않는다. */
  const goTo = (id: string) => {
    if (!byId(d).has(id)) return;
    const opened = readOnly ? d : expandAncestors(d, id);
    if (opened !== d) apply(opened);
    setSelEdge(null);
    setSelIds([id]);
    follow(id);
  };

  // ── 선택 버블 ───────────────────────────────────────────────────────
  // 잠금(읽기 전용·유령 제안·폰)·끌기·이름 편집·메뉴가 열린 동안은 안 뜬다.
  const shownById = useMemo(() => byId(shown), [shown]);
  const bubble = ((): { kind: "nodes" | "edge"; anchor: BubbleAnchor } | null => {
    if (readOnly || dragging || editing || edgeEdit || menu) return null;
    const box = (id: string) => {
      const p = layout[id];
      const n = shownById.get(id);
      return p && n ? { x: p.x, y: p.y, ...sizeOf(n) } : null;
    };
    if (selIds.length) {
      const boxes = selIds.map(box).filter((b): b is NonNullable<ReturnType<typeof box>> => !!b);
      if (!boxes.length) return null;
      const x0 = Math.min(...boxes.map((b) => b.x));
      const x1 = Math.max(...boxes.map((b) => b.x + b.w));
      return { kind: "nodes", anchor: { cx: (x0 + x1) / 2, top: Math.min(...boxes.map((b) => b.y)), bottom: Math.max(...boxes.map((b) => b.y + b.h)) } };
    }
    if (!selEdge) return null;
    const tree = isTreeEdgeId(selEdge);
    const ce = tree ? undefined : shown.edges.find((x) => x.id === selEdge);
    const from = tree ? byId(shown).get(selEdge.slice(2))?.parent : ce?.from;
    const to = tree ? selEdge.slice(2) : ce?.to;
    const a = from ? box(from) : null;
    const b = to ? box(to) : null;
    if (!a || !b || !from || !to) return null;
    // 선 중간점 = 두 끝점의 평균(양 끝이 대칭인 곡선) — 끝점은 handlesFor 가 고르는 면.
    let sx: number, sy: number, ex: number, ey: number;
    if (shown.dir === "down") {
      [sx, sy, ex, ey] = [a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y];
    } else if (flipped.has(from) || flipped.has(to)) {
      [sx, sy, ex, ey] = [a.x, a.y + a.h / 2, b.x + b.w, b.y + b.h / 2];
    } else {
      [sx, sy, ex, ey] = [a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2];
    }
    const my = (sy + ey) / 2;
    return { kind: "edge", anchor: { cx: (sx + ex) / 2, top: my, bottom: my } };
  })();
  const setEdgeStyle = (patch: Partial<Record<"dash" | "thick" | "both", boolean>>) => {
    if (!selEdge) return;
    const next = patchEdgeStyle(d, selEdge, patch);
    if (next !== d) apply(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== hostRef.current) return; // 입력창·버튼의 키는 건드리지 않는다
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "f" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        onSearchOpen?.();
        return;
      }
      if (k === "a") {
        e.preventDefault();
        selectIds(d.nodes.filter((n) => vis.has(n.id)).map((n) => n.id));
        return;
      }
      if (!readOnly && (k === "c" || k === "v" || k === "d") && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (k === "c") mapClip = copySubtrees(d, selIds);
        else if (k === "d") duplicateSelection();
        else if (mapClip) applyPaste(pasteClip(d, mapClip, rep ?? undefined));
        return;
      }
      // 앱 전역 Ctrl+Z(토스트 되돌리기, useAppHotkeys)로 번지지 않게 막는다 — 이중 실행 방지.
      // 잠금(AI 제안 대기 등) 중엔 막기만 하고 실행하지 않는다 — 안 그러면 제안이 걸린 문서의 이력을 되돌린다.
      if (k === "z") {
        e.preventDefault();
        e.stopPropagation();
        if (readOnly) return;
        if (e.shiftKey) doc.redo();
        else doc.undo();
      } else if (k === "y") {
        e.preventDefault();
        e.stopPropagation();
        if (!readOnly) doc.redo();
      }
      return;
    }
    if (e.key === "Escape" && (selIds.length || selEdge)) {
      e.preventDefault();
      e.stopPropagation();
      selectIds([]);
      return;
    }
    if (e.key === "F6" && bubble) {
      e.preventDefault();
      hostRef.current?.querySelector<HTMLElement>(".map-bubble button:not([disabled])")?.focus();
      return;
    }
    if (readOnly) return;
    if (selIds.length > 1) {
      // 다중 선택: 일괄 삭제만. Tab/Enter/F2… 는 대상이 모호해 단일 선택에서만 먹는다.
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeSelection(e.shiftKey);
      } else if (e.key === " ") {
        // 묶음 접기/펴기 — 우클릭 메뉴와 같은 함수.
        e.preventDefault();
        const next = toggleFold(d, selIds);
        if (next !== d) apply(next);
      }
      return;
    }
    if (selEdge && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      removeSelectedEdge(selEdge);
      return;
    }
    const next = keyVerb(state(), { key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey });
    if (!next) return;
    e.preventDefault();
    run(next);
  };

  // ── 제스처 ───────────────────────────────────────────────────────────
  // 끌기 묶음 = xyflow 가 함께 움직이는 선택 노드들. 놓을 곳 후보에서는 묶음과 그 하위를 뺀다(사이클 방지).
  // 금지 집합(묶음+하위)은 끌기 시작에 한 번 만든다 — 움직임마다 다시 만들지 않는다.
  const bannedRef = useRef<Set<string> | null>(null);
  const dragTargetOf = useCallback(
    (node: MapFlowNode, group: { id: string }[]): string | null => {
      const banned = bannedRef.current ?? withDescendants(d, [node.id, ...group.map((g) => g.id)]);
      const hit = getIntersectingNodes(node).find((n) => !banned.has(n.id));
      return hit?.id ?? null;
    },
    [d, getIntersectingNodes],
  );

  const onNodeDrag = (_: unknown, node: MapFlowNode, group: MapFlowNode[]) => {
    const target = dragTargetOf(node, group);
    setDropTarget((cur) => (cur === target ? cur : target));
  };

  const onNodeDragStop = (_: unknown, node: MapFlowNode, group: MapFlowNode[]) => {
    bannedRef.current = null;
    setDropTarget(null);
    setDragging(false);
    if (readOnly) return;
    const moving = group.length ? group : [node];
    // 다른 노드 위에 놓으면 묶음 전체가 그 노드의 하위로, 빈 곳에 놓으면 각자 그 자리에 고정(pos) — "자동 정리"가 풀어 준다.
    const target = dragTargetOf(node, moving);
    if (target) {
      const moved = setParents(d, moving.map((m) => m.id), target);
      if (moved) {
        if (moving.length === 1) setSel(node.id);
        apply(moved);
      } else {
        setResetKey((k) => k + 1); // 자기 부모 위 같은 자리 — 제자리로
      }
      return;
    }
    apply(setPos(d, Object.fromEntries(moving.map((m) => [m.id, [Math.round(m.position.x), Math.round(m.position.y)] as [number, number]]))));
  };

  // xyflow 의 선택 알림은 우리가 내려보낸 `selected` 를 되받아 올리는 메아리이기도 하다 — 그대로 믿으면 선택 상태가
  // 둘 사이를 왕복하며 무한 렌더가 난다(선택된 연결선이 있는 채 `+` 연결 끌기로 새 노드를 만들면 재현).
  // 그래서 사용자가 박스 선택을 끄는 동안의 알림만 받는다. 클릭·Shift/Ctrl 클릭은 onNodeClick 이 직접 처리한다.
  const boxing = useRef(false);
  const onSelectionChange = useCallback(({ nodes: picked }: OnSelectionChangeParams) => {
    if (!boxing.current) return;
    const ids = picked.map((n) => n.id);
    setSelIds((cur) => (cur.length === ids.length && ids.every((id) => cur.includes(id)) ? cur : ids));
  }, []);

  // 우클릭 — 선택 밖 노드면 그 노드로 선택을 옮기고, 선택 안이면 묶음 그대로. 잠금(읽기 전용·유령 제안) 중엔 메뉴가 없다.
  // 다중 선택 박스(.react-flow__nodesselection)가 우클릭을 가로채 onNodeContextMenu 가 안 불린다 — 같은 노드 메뉴(묶음)를 연다.
  const onSelectionContextMenu = (ev: React.MouseEvent) => {
    ev.preventDefault();
    if (readOnly) return;
    setMenu({ x: ev.clientX, y: ev.clientY, onNode: true });
  };
  const onNodeContextMenu = (ev: React.MouseEvent, n: MapFlowNode) => {
    ev.preventDefault();
    if (readOnly) return;
    if (!selSet.has(n.id)) selectIds([n.id]);
    setMenu({ x: ev.clientX, y: ev.clientY, onNode: true });
  };
  // 교차 연결선 우클릭 — 선을 선택하고 스타일·라벨·삭제 메뉴. 트리 선(t:)은 자식의 parent 라 여기서 다루지 않는다.
  const onEdgeContextMenu = (ev: React.MouseEvent, e: Edge) => {
    ev.preventDefault();
    if (readOnly || e.id.startsWith("t:")) return;
    setSel(null);
    setSelEdge(e.id);
    setMenu({ x: ev.clientX, y: ev.clientY, onNode: false, edgeId: e.id });
  };
  const openEdgeLabelEdit = (id: string, clientX: number, clientY: number) => {
    const host = hostRef.current?.getBoundingClientRect();
    edgeCancelled.current = false;
    setEdgeEdit({ id, x: clientX - (host?.left ?? 0), y: clientY - (host?.top ?? 0), value: d.edges.find((x) => x.id === id)?.label ?? "" });
  };
  // 배경 우클릭. xyflow 는 오른쪽 버튼 끌기로 화면을 옮기게(panOnDrag=[1,2]) 해 두면 onPaneContextMenu 를 아예 부르지 않는다 —
  // 그래서 호스트에서 직접 받고, 오른쪽 버튼을 누른 자리에서 거의 안 움직였을 때(= 끌기 이동이 아닐 때)만 연다.
  const rightDown = useRef<{ x: number; y: number } | null>(null);
  const onHostContextMenu = (ev: React.MouseEvent) => {
    const el = ev.target as HTMLElement;
    if (!el.classList.contains("react-flow__pane")) {
      // 노드·선·선택 박스·버블·컨트롤 위는 각자의 핸들러가 메뉴를 연다. 어느 것도 안 맡은 자리(버블·컨트롤·접힘 뱃지 등)에서
      // 브라우저 기본 메뉴(뒤로/새로 고침/검사)가 뜨지 않게 막는다 — 입력칸(복사·붙여넣기)만 남긴다.
      if (!el.closest("input, textarea, [contenteditable=true]")) ev.preventDefault();
      return;
    }
    const down = rightDown.current;
    rightDown.current = null;
    ev.preventDefault();
    if (down && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 4) return; // 화면 끌기 뒤의 contextmenu
    onPaneContextMenu(ev);
  };
  const onPaneContextMenu = (ev: MouseEvent | React.MouseEvent) => {
    ev.preventDefault();
    // 잠금 중에도 "보기" 그룹(맞춤·전체 선택)은 쓸 수 있다 — 편집 항목은 메뉴가 숨긴다.
    setMenu({ x: ev.clientX, y: ev.clientY, onNode: false });
  };

  const onConnectStart: OnConnectStart = (event) => {
    const p = "changedTouches" in event ? event.changedTouches[0] : event;
    connectStart.current = { x: p.clientX, y: p.clientY };
  };

  const connectEnd: OnConnectEnd = (event, cs) => {
    if (readOnly || !cs.fromNode) return;
    const from = cs.fromNode.id;
    const p = "changedTouches" in event ? event.changedTouches[0] : event;
    const start = connectStart.current;
    const moved = start ? Math.hypot(p.clientX - start.x, p.clientY - start.y) : 99;
    if (cs.toNode && cs.toNode.id !== from) {
      const r = addEdge(d, from, cs.toNode.id);
      if (r) apply(r.d);
      return;
    }
    if (cs.toNode) return;
    // 움직이지 않은 클릭 = 자식 추가, 끌어서 빈 곳에 놓기 = 거기에 연결된 새 노드.
    const r = addChild(d, from);
    let nd = r.d;
    if (moved >= 6) {
      const flow = screenToFlowPosition({ x: p.clientX, y: p.clientY });
      nd = setPos(nd, { [r.id]: [Math.round(flow.x), Math.round(flow.y - 18)] });
    }
    run({ d: nd, sel: r.id, editing: r.id, fresh: r.id });
  };

  // xyflow 는 onConnectEnd 가 던지면 연결 정리(cancelConnection)를 건너뛰어 연결선이 허공에 남는다 — 여기서 삼키고 기록한다.
  const onConnectEnd: OnConnectEnd = (event, cs) => {
    try {
      connectEnd(event, cs);
    } catch (e) {
      reportFallback("diagram", "connect_end_failed", e instanceof Error ? e.message : String(e));
    }
  };

  const onPaneDoubleClick = (e: React.MouseEvent) => {
    if (readOnly) return;
    const el = e.target as HTMLElement;
    if (!el.classList.contains("react-flow__pane")) return;
    const r = addChild(d, undefined);
    const flow = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    run({ d: setPos(r.d, { [r.id]: [Math.round(flow.x), Math.round(flow.y - 18)] }), sel: r.id, editing: r.id, fresh: r.id });
  };

  // 선택·편집 노드가 화면 밖이면 한 줄 따라간다 — 이미 (여백 포함) 보이면 안 움직이고 줌도 유지.
  useEffect(() => {
    const id = followRef.current;
    if (!id) return;
    const p = layout[id];
    const node = byId(shown).get(id);
    if (!p || !node) {
      followRef.current = null;
      return;
    }
    followRef.current = null;
    const host = hostRef.current;
    if (!host || !host.clientWidth || !host.clientHeight) return;
    const { x, y, zoom } = getViewport();
    const { w, h } = sizeOf(node);
    const m = FOLLOW_MARGIN / zoom;
    const x0 = -x / zoom;
    const y0 = -y / zoom;
    const inside = p.x >= x0 + m && p.y >= y0 + m && p.x + w <= x0 + host.clientWidth / zoom - m && p.y + h <= y0 + host.clientHeight / zoom - m;
    if (!inside) void setCenter(p.x + w / 2, p.y + h / 2, { zoom, duration: 200 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, selIds, followTick]);

  // ── 바깥 API · 첫 그리기 ─────────────────────────────────────────────
  // 메서드가 낡은 d/readOnly/선택을 닫지 않게 최신 값을 ref 로 읽는다(non-selection 편집 뒤에도 goTo 가 현재 문서를 쓴다).
  const latest = useRef({ goTo, rep, selIds });
  latest.current = { goTo, rep, selIds };
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      fitView: () => void fitView({ ...FIT, duration: 250 }),
      goTo: (id) => latest.current.goTo(id),
      viewportEl: () => hostRef.current?.querySelector<HTMLElement>(".react-flow__viewport") ?? null,
      focus: focusHost,
      select: (id) => {
        setSel(id);
        setSelEdge(null);
      },
      selected: () => latest.current.rep,
      selectedIds: () => latest.current.selIds,
      exportPng: async (to) => {
        const host = hostRef.current;
        if (!host) return;
        try {
          // 투명 PNG 는 어디에 붙여도 읽을 수 없다 — 지금 캔버스 색을 배경으로 굽는다.
          const bg = getComputedStyle(host).getPropertyValue("--app-canvas").trim() || "white";
          const ok = await (to === "file" ? exportFlowPngToFile : exportFlowPngAttachment)(host, getNodes(), bg);
          if (!ok) emitNotice(t("editor.diagram_export_png_failed"));
        } catch {
          emitNotice(t("editor.diagram_export_png_failed"));
        }
      },
    };
    return () => {
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiRef, fitView, getNodes]);

  // 열자마자 키보드가 먹게 포커스 — 빈 관계도면 아래 EmptyStart 의 입력이 포커스를 가져간다.
  useEffect(() => {
    if (d.nodes.length) focusHost();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onSelect?.(rep);
  }, [rep, onSelect]);
  useEffect(() => {
    onSelectMany?.(selIds);
  }, [selIds, onSelectMany]);
  useEffect(() => {
    onSelectEdge?.(selEdge);
  }, [selEdge, onSelectEdge]);

  // 사이드바에서 끌어온 노트 — 놓은 자리 아래 노드가 있으면 그 노드에, 없으면 빈 곳에(호출자가 링크 노드를 만든다).
  useEffect(() => {
    if (!dropId || !onDropNote || readOnly) return;
    return registerNoteDropHandler((noteId, targetId, clientX, clientY, image) => {
      if (targetId !== dropId) return;
      const nodeEl = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>(".react-flow__node");
      onDropNote({ noteId, image, overNodeId: nodeEl?.dataset.id ?? null, flow: screenToFlowPosition({ x: clientX, y: clientY }) });
    });
  }, [dropId, onDropNote, readOnly, screenToFlowPosition]);

  const empty = d.nodes.length === 0;

  return (
    <MapCtx.Provider value={ctx}>
      <div
        ref={hostRef}
        className="map-canvas"
        data-testid="map-canvas"
        role="application"
        aria-label={t("diagram.canvas")}
        tabIndex={0}
        {...(dropId && !readOnly ? noteDropTargetProps(dropId) : {})}
        onKeyDown={onKeyDown}
        onDoubleClick={onPaneDoubleClick}
        onMouseDownCapture={(e) => {
          if (e.button === 2) rightDown.current = { x: e.clientX, y: e.clientY };
        }}
        onContextMenu={onHostContextMenu}
      >
        <ReactFlow<MapFlowNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={mapNodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(ev, n) => {
            focusHost();
            setSelEdge(null);
            // Shift/Ctrl+클릭 = 선택에 추가·해제(대표는 마지막), 그냥 클릭 = 그 노드만.
            if (ev.shiftKey || ev.ctrlKey || ev.metaKey) setSelIds((cur) => (cur.includes(n.id) ? cur.filter((x) => x !== n.id) : [...cur, n.id]));
            else setSel(n.id);
          }}
          onSelectionChange={onSelectionChange}
          onSelectionStart={() => {
            boxing.current = true;
          }}
          onSelectionEnd={() => {
            setTimeout(() => (boxing.current = false), 0); // 끝나는 순간의 마지막 알림까지 받는다
          }}
          onNodeContextMenu={onNodeContextMenu}
          onSelectionContextMenu={onSelectionContextMenu}
          onEdgeContextMenu={onEdgeContextMenu}
          onEdgeClick={(_, e) => {
            setSelEdge(e.id);
            setSel(null);
            focusHost();
          }}
          onEdgeDoubleClick={(ev, e) => {
            if (readOnly || e.id.startsWith("t:")) return;
            openEdgeLabelEdit(e.id, ev.clientX, ev.clientY);
          }}
          onPaneClick={() => {
            setSel(null);
            setSelEdge(null);
            focusHost();
          }}
          onNodeDragStart={(_, node, group) => {
            bannedRef.current = withDescendants(d, [node.id, ...group.map((g) => g.id)]);
            setDragging(true);
          }}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onConnectStart={onConnectStart}
          onConnectEnd={onConnectEnd}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={36}
          selectionOnDrag={!readOnly}
          panOnDrag={readOnly ? true : [1, 2]}
          multiSelectionKeyCode={["Shift", "Control", "Meta"]}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          deleteKeyCode={null}
          selectionKeyCode={null}
          disableKeyboardA11y
          zoomOnDoubleClick={false}
          minZoom={0.2}
          maxZoom={2}
          fitView
          fitViewOptions={FIT}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} size={1} className="map-bg" />
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
        {empty && !readOnly && <EmptyStart onStart={(label) => {
          const r = addChild(d, undefined, label);
          run({ d: r.d, sel: r.id, editing: null, fresh: null });
          requestAnimationFrame(focusHost);
        }} />}
        {edgeEdit && (
          <input
            className="map-edge-input"
            data-testid="map-edge-input"
            autoFocus
            style={{ left: edgeEdit.x, top: edgeEdit.y }}
            value={edgeEdit.value}
            placeholder={t("diagram.edge_label")}
            onChange={(e) => setEdgeEdit({ ...edgeEdit, value: e.target.value })}
            onBlur={() => {
              // Esc 가 먼저 취소 표시를 남기면 뒤이어 오는 blur 는 확정하지 않는다(focusHost 가 동기 blur 를 일으킨다).
              if (edgeCancelled.current) {
                edgeCancelled.current = false;
                return;
              }
              const next = setEdgeLabel(d, edgeEdit.id, edgeEdit.value.trim());
              if (next !== d) apply(next);
              setEdgeEdit(null);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                edgeCancelled.current = true;
                setEdgeEdit(null);
                focusHost();
              }
            }}
          />
        )}
        {bubble?.kind === "nodes" && (
          <MapBubble
            anchor={bubble.anchor}
            hostRef={hostRef}
            testId="map-bubble"
            topLabel={t("diagram.bubble_shape")}
            bottomLabel={t("diagram.bubble_node")}
            top={
              <NodeTopContent
                shape={selIds.length === 1 ? (byId(d).get(selIds[0])?.shape ?? undefined) : null}
                onShape={(shape: Shape | undefined) => apply(patchNodes(d, selIds, { shape }))}
              />
            }
            bottom={
              <NodeBottomContent
                count={selIds.length}
                tone={selIds.length === 1 ? byId(d).get(selIds[0])?.color : undefined}
                extras={selIds.length === 1 ? nodeExtras?.(selIds[0]) : undefined}
                onTone={(tone: Tone) => apply(patchNodes(d, selIds, { color: tone === "default" ? undefined : tone }))}
                onRemove={() => removeSelection()}
              />
            }
          />
        )}
        {bubble?.kind === "edge" && selEdge && (
          <MapBubble
            anchor={bubble.anchor}
            hostRef={hostRef}
            testId="map-bubble"
            topLabel={t("diagram.bubble_edge")}
            bottomLabel={t("diagram.bubble_edge_more")}
            top={
              <EdgeTopContent
                style={edgeStyleOf(d, selEdge)}
                onStyle={setEdgeStyle}
                onColor={(tone: Tone) => {
                  const next = setEdgeColor(d, selEdge, tone);
                  if (next !== d) apply(next);
                }}
              />
            }
            bottom={
              <EdgeBottomContent
                style={edgeStyleOf(d, selEdge)}
                tree={isTreeEdgeId(selEdge)}
                onStyle={setEdgeStyle}
                onLabel={() => {
                  const a = bubble.anchor;
                  const vp = getViewport();
                  const host = hostRef.current?.getBoundingClientRect();
                  openEdgeLabelEdit(selEdge, (host?.left ?? 0) + a.cx * vp.zoom + vp.x, (host?.top ?? 0) + a.top * vp.zoom + vp.y);
                }}
                onRemove={() => removeSelectedEdge(selEdge)}
              />
            }
          />
        )}
        <MapContextMenu
          menu={menu}
          count={selIds.length}
          tone={selIds.length === 1 ? byId(d).get(selIds[0])?.color : undefined}
          shape={selIds.length === 1 ? (byId(d).get(selIds[0])?.shape ?? undefined) : null}
          edgeStyle={menu?.edgeId ? d.edges.find((x) => x.id === menu.edgeId)?.style : undefined}
          canArrange={!!d.pos}
          readOnly={readOnly}
          fold={menu?.onNode ? foldState(d, selIds) : "none"}
          canPaste={!!mapClip}
          hasText={!!onOpenText}
          dir={d.dir ?? "right"}
          onClose={() => {
            setMenu(null);
            focusHost();
          }}
          actions={{
            addChild: () => rep && ctx.addChild(rep),
            rename: () => rep && ctx.startEdit(rep),
            duplicate: duplicateSelection,
            remove: () => removeSelection(),
            removeDeep: () => removeSelection(true),
            toggleFold: () => {
              const next = toggleFold(d, selIds);
              if (next !== d) apply(next);
            },
            tone: (tone: Tone) => apply(patchNodes(d, selIds, { color: tone === "default" ? undefined : tone })),
            shape: (shape: Shape | undefined) => apply(patchNodes(d, selIds, { shape })),
            arrange: () => {
              apply(clearPos(d));
              requestAnimationFrame(() => void fitView({ ...FIT, duration: 250 }));
            },
            fit: () => void fitView({ ...FIT, duration: 250 }),
            expandAll: () => {
              const next = expandAll(d);
              if (next !== d) apply(next);
              requestAnimationFrame(() => void fitView({ ...FIT, duration: 250 }));
            },
            collapseAll: () => {
              const next = collapseAll(d);
              if (next !== d) apply(next);
              requestAnimationFrame(() => void fitView({ ...FIT, duration: 250 }));
            },
            setDir: (dr: Dir) => {
              const next = setDir(d, dr);
              if (next === d) return;
              apply(next);
              requestAnimationFrame(() => void fitView({ ...FIT, duration: 250 }));
            },
            // 붙여넣기: 우클릭한 자리에 루트로 놓는다(여럿이면 세로로 이어서). 서브트리는 고정된 최상위를 따라간다.
            pasteHere: () => {
              if (!mapClip || !menu) return;
              const r = pasteClip(d, mapClip, undefined);
              const flow = screenToFlowPosition({ x: menu.x, y: menu.y });
              applyPaste({ d: pinPasted(r, r.ids.map((_, i) => [Math.round(flow.x), Math.round(flow.y + i * 56)] as [number, number])), ids: r.ids });
            },
            openText: () => onOpenText?.(),
            selectAll: () => selectIds(d.nodes.filter((n) => vis.has(n.id)).map((n) => n.id)),
            edgeStyle: (k: keyof EdgeStyle) => {
              const id = menu?.edgeId;
              const cur = id ? d.edges.find((x) => x.id === id) : undefined;
              if (id && cur) apply(patchEdgeStyle(d, id, { [k]: !cur.style?.[k] }));
            },
            edgeLabel: () => menu?.edgeId && openEdgeLabelEdit(menu.edgeId, menu.x, menu.y),
            edgeRemove: () => menu?.edgeId && removeSelectedEdge(menu.edgeId),
            newNode: () => {
              const r = addChild(d, undefined);
              const flow = menu ? screenToFlowPosition({ x: menu.x, y: menu.y }) : null;
              run({ d: flow ? setPos(r.d, { [r.id]: [Math.round(flow.x), Math.round(flow.y - 18)] }) : r.d, sel: r.id, editing: r.id, fresh: r.id });
            },
          }}
        />
        {children}
      </div>
    </MapCtx.Provider>
  );
}

/** 빈 관계도: 열자마자 커서가 여기 있다. 한 줄 쓰고 Enter 로 첫 노드, 이어서 Tab 으로 자식. */
function EmptyStart({ onStart }: { onStart: (label: string) => void }) {
  const [v, setV] = useState("");
  return (
    <div className="map-empty" data-testid="map-empty">
      <input
        className="map-empty__input"
        data-testid="map-empty-input"
        autoFocus
        value={v}
        placeholder={t("diagram.empty_placeholder")}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && v.trim()) {
            e.preventDefault();
            onStart(v.trim());
          }
        }}
      />
      <div className="map-empty__hint">{t("diagram.empty_hint")}</div>
    </div>
  );
}
