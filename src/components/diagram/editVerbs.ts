// 관계도 키보드 동사 — 순수 전이 함수. 캔버스는 키 이벤트를 여기 넘기고 결과만 반영한다(손맛은 동사에서 나온다, R7).
//
// 선택됨(편집 중 아님):  Tab 자식 · Enter 형제 · Shift+Tab 한 단계 위로 · Delete 그 노드만 지우기(자식은 독립) · Shift+Delete 하위까지 · F2 이름 바꾸기
//                        Space 접기/펴기 · 방향키 이동 — 트리가 뻗는 쪽이 자식/부모, 직각이 형제(dir 별: right →←·↑↓ / down ↓↑·←→ / both 는 거울쪽 가지에서 →← 가 뒤집힌다)
// 편집 중:               commitEdit 이 Enter(형제 만들어 계속)·Tab(자식 만들어 계속)·Shift+Enter(확정만, 선택 유지)를 처리한다.
import {
  addChild, addSibling, byId, childrenOf, patchNode, removeNode, renameNode, rootsOf, setParent, visibleIds,
  toggleFold, type DiagramV2, type MapNode,
} from "./model";
import { flippedIds, layoutFor, usesLayered } from "./treeLayout";
import { removeKeepChildren } from "./multi";

export interface EditState {
  d: DiagramV2;
  /** 선택된 노드. */
  sel: string | null;
  /** 라벨을 편집 중인 노드. */
  editing: string | null;
  /** 방금 만들어 아직 이름이 없는 노드 — 빈 채로 Esc/blur 하면 만들기 자체를 취소(되돌리기)한다. */
  fresh: string | null;
}

export interface KeyInput {
  key: string;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
}

/** 방향키 → 자식/부모/형제. 캔버스 배치(dir)에 맞춘다: 트리가 뻗는 축이 자식·부모, 직각 축이 형제. */
function arrowMove(s: EditState, me: MapNode, key: string): EditState | null {
  const { d } = s;
  const dir = d.dir ?? "right";
  const down = dir === "down";
  const horiz = key === "ArrowRight" || key === "ArrowLeft";
  if (down === horiz) {
    // 직각 축 = 형제 (right/both: ↑↓, down: ←→)
    const vis = visibleIds(d);
    const sibs = childrenOf(d, me.parent).filter((n) => vis.has(n.id));
    const i = sibs.findIndex((n) => n.id === me.id);
    const to = sibs[i + (key === "ArrowDown" || key === "ArrowRight" ? 1 : -1)];
    return to ? { ...s, sel: to.id } : null;
  }
  // 뻗는 축 = 자식/부모. both 의 거울쪽 노드는 왼쪽이 자식 쪽이고, 루트는 양쪽에 자식이 있다.
  const flip = dir === "both" && !usesLayered(d) ? flippedIds(d, layoutFor(d)) : new Set<string>();
  let kids = childrenOf(d, me.id);
  let toChild: boolean;
  if (dir === "both" && !me.parent) {
    kids = kids.filter((c) => (key === "ArrowLeft") === flip.has(c.id));
    toChild = true;
  } else {
    toChild = key === (down ? "ArrowDown" : flip.has(me.id) ? "ArrowLeft" : "ArrowRight");
  }
  if (!toChild) return me.parent ? { ...s, sel: me.parent } : null;
  if (!kids[0]) return null;
  // 접힌 가지는 펴면서 들어간다.
  return { ...s, d: me.collapsed ? patchNode(d, me.id, { collapsed: undefined }) : d, sel: kids[0].id };
}

const born = (d: DiagramV2, id: string): EditState => ({ d, sel: id, editing: id, fresh: id });

/** 키 하나 → 다음 상태. 처리하지 않는 키는 null(브라우저에 맡긴다). */
export function keyVerb(s: EditState, k: KeyInput): EditState | null {
  if (s.editing || k.ctrl || k.alt) return null;
  const { d, sel } = s;
  const me = sel ? d.nodes.find((n) => n.id === sel) : undefined;

  if (!me) {
    // 선택 없음: Tab/Enter 는 루트를 하나 더한다(빈 관계도 포함).
    if (k.key === "Tab" || k.key === "Enter") {
      const r = addChild(d, undefined);
      return born(r.d, r.id);
    }
    // 방향키는 첫 루트를 잡는다.
    if (k.key.startsWith("Arrow") && d.nodes.length) return { ...s, sel: rootsOf(d)[0]?.id ?? d.nodes[0].id };
    return null;
  }

  switch (k.key) {
    case "Tab": {
      if (k.shift) {
        if (!me.parent) return null;
        const up = byId(d).get(me.parent)?.parent;
        const moved = setParent(d, me.id, up);
        return moved ? { ...s, d: moved } : null;
      }
      const r = addChild(d, me.id);
      return born(r.d, r.id);
    }
    case "Enter": {
      const r = addSibling(d, me.id);
      return born(r.d, r.id);
    }
    case "F2":
      return { ...s, editing: me.id, fresh: null };
    case "Delete":
    case "Backspace": {
      const sibs = childrenOf(d, me.parent);
      const i = sibs.findIndex((n) => n.id === me.id);
      const next = sibs[i + 1]?.id ?? sibs[i - 1]?.id ?? me.parent ?? null;
      // Delete = 그 노드만(자식은 루트로 승격), Shift+Delete = 하위까지.
      return { d: k.shift ? removeNode(d, me.id) : removeKeepChildren(d, [me.id]), sel: next, editing: null, fresh: null };
    }
    case " ": {
      const toggled = toggleFold(d, [me.id]);
      return toggled === d ? null : { ...s, d: toggled };
    }
    case "ArrowRight":
    case "ArrowLeft":
    case "ArrowDown":
    case "ArrowUp":
      return arrowMove(s, me, k.key);
    default:
      return null;
  }
}

/**
 * 편집 확정. `then`: stay=선택만 유지 · child=자식 만들어 계속 · sibling=형제 만들어 계속.
 * `rename` 과 `after.d` 는 별개 문서다 — 호출자가 이름 붙이기(방금 만든 노드면 만들기 단계에 합침)와 새 노드 만들기를
 * 되돌리기 두 단계로 나눠 쌓는다(그래야 새 노드를 Esc 로 취소해도 앞 노드의 이름이 남는다).
 * Enter/Tab 을 명시로 눌렀으면 빈 라벨이어도 이어 만든다(앞의 빈 노드는 남는다). 이름 없는 fresh 노드를 취소할지(blur·Esc·Shift+Enter)는 호출자가 고른다.
 */
export function commitEdit(s: EditState, label: string, then: "stay" | "child" | "sibling" = "stay"): { rename: DiagramV2; after: EditState } {
  if (!s.editing) return { rename: s.d, after: s };
  const id = s.editing;
  const text = label.trim();
  const cur = s.d.nodes.find((n) => n.id === id);
  const rename = cur && cur.label === text ? s.d : renameNode(s.d, id, text);
  const stay: EditState = { d: rename, sel: id, editing: null, fresh: null };
  if (then === "stay") return { rename, after: stay };
  const r = then === "child" ? addChild(rename, id) : addSibling(rename, id);
  return { rename, after: born(r.d, r.id) };
}
