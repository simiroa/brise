import type { Mark } from "@tiptap/pm/model";
import { NodeSelection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { countDocText } from "../wordCount";

/**
 * 에디터 도크의 맥락 판정 — **한 관문**. 도크가 지금 어떤 맥락 도구를 보여 줄지는 이 순수 함수 하나가 정한다
 * (PLAN-2026-11-26-editor-dock). Tiptap 없이 ProseMirror state 만 받으므로 표로 시험한다(dockContext.test.ts).
 *
 * 경로는 바깥→안쪽 순서. 가장 안쪽이 이긴다(표 안 링크 → 링크 도구) — 앞 칸을 누르면 바깥 맥락 도구로 바뀐다.
 * ponytail: 모바일 `dockSlotKind`(mobile/MobileDockSlot.tsx)는 아직 이 판정 위에 있지 않다. 옮길 때는 이 함수의
 * 경로에서 image/none 을 읽으면 된다(범위 밖).
 */
export type DockSegKind =
  | "text"
  | "empty"
  | "table"
  | "codeBlock"
  | "blockquote"
  | "bulletList"
  | "orderedList"
  | "taskList"
  | "heading"
  | "image"
  | "link"
  | "wikiLink"
  | "selection";

export interface DockSeg {
  kind: DockSegKind;
  /** heading 일 때만 1~6. */
  level?: number;
  /** link·wikiLink = 주소(href), selection = 글자 수. 도구·이름표가 읽는다 — 바뀌면 도크를 다시 그린다(dockRepaintKey). */
  detail?: string;
}

const CONTAINERS = new Set<string>(["table", "codeBlock", "blockquote", "bulletList", "orderedList", "taskList", "heading"]);

/** 칸의 정체(이름표 요소 키) — detail 은 넣지 않는다: 선택 글자 수가 바뀔 때마다 이름표가 새로 마운트(반짝)되면 안 된다. */
export const dockSegKey = (s: DockSeg): string => (s.level ? `${s.kind}${s.level}` : s.kind);
export const dockPathKey = (path: DockSeg[]): string => path.map(dockSegKey).join(">");
/** 다시 그릴지 가르는 키 = 경로 + detail. 링크 주소·선택 글자 수가 바뀌어도 도크가 갱신된다. 같으면 아무것도 안 그린다(IME 조합 중 입력). */
export const dockRepaintKey = (path: DockSeg[]): string => path.map((s) => `${dockSegKey(s)}${s.detail ? `:${s.detail}` : ""}`).join(">");

/** 선택·캐럿에 걸린 link 마크 — 캐럿뿐이면 저장 마크/앞 글자의 마크, 범위면 안에서 처음 만나는 것. */
export function linkMarkAt(state: EditorState): Mark | null {
  const link = state.schema.marks.link;
  if (!link) return null;
  const { selection, doc } = state;
  if (selection.empty) return (state.storedMarks ?? selection.$from.marks()).find((m) => m.type === link) ?? null;
  let found: Mark | null = null;
  doc.nodesBetween(selection.from, selection.to, (node) => {
    if (found) return false;
    found = node.marks.find((m) => m.type === link) ?? null;
    return true;
  });
  return found;
}

/** 큰 선택의 글자 수는 세는 값이 비싸다 — 이 길이를 넘으면 위치 차이로 어림한다(ponytail: 정확히 세려면 증분 계산). */
const COUNT_LIMIT = 20_000;

export function resolveMdDockPath(state: EditorState): DockSeg[] {
  const { selection } = state;
  const { $from } = selection;
  const path: DockSeg[] = [];

  for (let d = 1; d <= $from.depth; d++) {
    const node = $from.node(d);
    const kind = node.type.name;
    if (!CONTAINERS.has(kind)) continue;
    const prev = path[path.length - 1];
    // 중첩 목록(목록 › 목록)은 한 칸으로 — 같은 도구가 두 번 보일 이유가 없다.
    if (prev && prev.kind === kind && kind !== "heading") continue;
    path.push(kind === "heading" ? { kind: "heading", level: Number(node.attrs.level) || 1 } : { kind: kind as DockSegKind });
  }

  if (selection instanceof NodeSelection) {
    if (selection.node.type.name === "image") path.push({ kind: "image" });
  } else {
    // 노트 링크(`[[`)는 별도 노드가 아니라 href 가 `note://<id>` 인 link 마크다(wikiLink.tsx) — 주소로 가른다.
    const href = String(linkMarkAt(state)?.attrs.href ?? "");
    if (linkMarkAt(state)) path.push({ kind: href.startsWith("note://") ? "wikiLink" : "link", detail: href });
    if (!selection.empty && selection instanceof TextSelection) {
      const text = state.doc.textBetween(selection.from, selection.to, "\n");
      if (text.trim().length > 0) {
        const n = selection.to - selection.from > COUNT_LIMIT ? selection.to - selection.from : countDocText(text).chars;
        path.push({ kind: "selection", detail: String(n) });
      }
    }
  }

  if (path.length === 0) {
    // 최상위의 빈 문단만 `empty` — 빈 표 칸처럼 컨테이너 안은 컨테이너 도구가 먼저 닿아야 한다.
    const empty = selection.empty && $from.parent.type.name === "paragraph" && $from.parent.content.size === 0;
    return [{ kind: empty ? "empty" : "text" }];
  }
  return path;
}
