/**
 * Q6 W4 — 유튜브 · 깃허브 단독 링크 장식 카드 (ProseMirror Decoration 전용).
 *
 * - 데스크톱 라이브 에디터(`EditorPanel.tsx`) 전용 — `PREVIEW_EXTENSIONS`·`mdSerialize.ts`·폰에는
 *   넣지 않는다(문서·저장 글 `body_md` · 내보내기는 일반 링크 그대로).
 * - 문단 내용이 링크 하나뿐(공백 제외)이고 유튜브 영상(/watch, youtu.be, /shorts) 또는 깃허브
 *   저장소/이슈/PR 일 때만 카드를 그린다.
 * - 커서/선택 영역이 그 문단에 들어오면(에디터 포커스 중) 카드를 접고 원래 링크를 그대로 보여
 *   편집을 방해하지 않는다.
 * - 비동기 응답 반영 시 한글 IME 조합 중(`view.composing`)이면 `compositionend` 이후 프레임으로
 *   미뤄 조합 끊김을 막는다.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { parseLinkCardTarget, type LinkCardTarget } from "../../lib/urlKind";
import { soleUrlFromPasteText, openExternalUrl } from "../../lib/urls";
import { getLinkCardCached, requestLinkCard, type LinkCardEntry } from "../../lib/linkCardCache";
import { useSettingsStore } from "../../stores/settings";
import { shouldOpenLinkOnPlainClick } from "./linkClickPolicy";

export interface LinkParagraphCandidate {
  pos: number;
  nodeSize: number;
  href: string;
  target: LinkCardTarget;
}

interface LinkCardState {
  candidates: LinkParagraphCandidate[];
  focused: boolean;
  decos: DecorationSet;
}

type LinkCardMeta =
  | { type: "refresh" }
  | { type: "focus"; focused: boolean };

const linkCardKey = new PluginKey<LinkCardState>("briseLinkCard");

/**
 * 문서의 최상위 문단 중 "유튜브·깃허브 링크 하나만" 담긴 문단을 찾는다.
 * - 비텍스트 인라인 노드(이미지·줄바꿈·각주 칩)나 인라인 `code` 마크가 섞이면 제외.
 * - link 마크가 있는 경우: 앞뒤 공백을 제외한 모든 텍스트가 동일한 href 를 가리킬 때만 허용.
 * - link 마크가 없는 경우: 문단 전체 텍스트가 `soleUrlFromPasteText` 로 단일 HTTP(S) URL 일 때 허용.
 */
export function findSingleLinkParagraphs(doc: PMNode): LinkParagraphCandidate[] {
  const out: LinkParagraphCandidate[] = [];

  doc.forEach((node, pos) => {
    if (node.type.name !== "paragraph" || node.childCount === 0) return;

    let valid = true;
    let phase: "lead" | "link" | "trail" = "lead";
    let linkHref: string | null = null;
    let sawPlainNonWs = false;

    node.forEach((child) => {
      if (!valid) return;
      if (!child.isText || child.marks.some((m) => m.type.name === "code")) {
        valid = false;
        return;
      }
      const text = child.text ?? "";
      const hasNonWs = text.trim().length > 0;
      const linkMark = child.marks.find((m) => m.type.name === "link");

      if (linkMark) {
        if (sawPlainNonWs) {
          valid = false;
          return;
        }
        const href = String(linkMark.attrs.href ?? "").trim();
        if (!href) {
          valid = false;
          return;
        }
        if (phase === "lead") {
          phase = "link";
          linkHref = href;
        } else if (phase === "link") {
          if (linkHref !== href) valid = false;
        } else {
          // 공백 뒤에 두 번째 링크가 이어진 경우
          valid = false;
        }
        return;
      }

      if (hasNonWs) {
        if (phase !== "lead") {
          valid = false;
          return;
        }
        sawPlainNonWs = true;
      } else if (phase === "link") {
        phase = "trail";
      }
    });

    if (!valid) return;

    let href: string | null = null;
    if (linkHref !== null && !sawPlainNonWs) {
      href = linkHref;
    } else if (linkHref === null && sawPlainNonWs) {
      href = soleUrlFromPasteText(node.textContent);
    }
    if (!href) return;

    const target = parseLinkCardTarget(href);
    if (!target) return;

    out.push({ pos, nodeSize: node.nodeSize, href, target });
  });

  return out;
}

/** 에디터 선택 영역이 해당 문단 안쪽(`pos+1 .. pos+nodeSize-1`)과 겹치는지. */
export function selectionIntersectsParagraph(
  sel: { from: number; to: number },
  pos: number,
  nodeSize: number,
): boolean {
  const start = pos + 1;
  const end = pos + nodeSize - 1;
  return sel.from <= end && sel.to >= start;
}

function buildCardDom(
  entry: Extract<LinkCardEntry, { status: "ok" }>,
  href: string,
  getPos: (() => number | undefined) | boolean,
  view: EditorView,
): HTMLElement {
  const a = document.createElement("a");
  a.className = "brise-link-card";
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.contentEditable = "false";
  a.setAttribute("data-provider", entry.provider);
  a.setAttribute("data-testid", "editor-link-card");
  a.title = href;

  if (entry.thumbUrl) {
    const thumb = document.createElement("span");
    thumb.className = "brise-link-card__thumb";
    const img = document.createElement("img");
    img.className = "brise-link-card__img";
    img.src = entry.thumbUrl;
    img.alt = "";
    img.draggable = false;
    img.addEventListener("error", () => {
      thumb.style.display = "none";
    });
    thumb.appendChild(img);
    a.appendChild(thumb);
  }

  const body = document.createElement("span");
  body.className = "brise-link-card__body";

  const title = document.createElement("span");
  title.className = "brise-link-card__title";
  title.textContent = entry.title;

  const site = document.createElement("span");
  site.className = "brise-link-card__site";
  site.textContent = entry.siteName;

  body.appendChild(title);
  body.appendChild(site);
  a.appendChild(body);

  a.addEventListener("mousedown", (e) => {
    if (e.button === 0) e.preventDefault();
  });

  a.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    if (e.ctrlKey || e.metaKey) {
      void openExternalUrl(href);
      return;
    }

    const winSel = typeof window !== "undefined" ? window.getSelection() : null;
    if (
      shouldOpenLinkOnPlainClick({
        pref: useSettingsStore.getState().linkOpenOnClick,
        button: e.button,
        editable: view.editable,
        endsTextSelection: !!winSel && !winSel.isCollapsed,
        onLinkEditUi: false,
      })
    ) {
      void openExternalUrl(href);
      return;
    }

    if (view.isDestroyed) return;
    const rawPos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof rawPos === "number" && rawPos >= 0) {
      const clamped = Math.min(rawPos, view.state.doc.content.size);
      const tr = view.state.tr
        .setSelection(TextSelection.near(view.state.doc.resolve(clamped)))
        .setMeta(linkCardKey, { type: "focus", focused: true } satisfies LinkCardMeta);
      view.dispatch(tr);
      view.focus();
    }
  });

  return a;
}

function buildDecos(
  doc: PMNode,
  candidates: LinkParagraphCandidate[],
  selection: { from: number; to: number },
  focused: boolean,
): DecorationSet {
  if (candidates.length === 0) return DecorationSet.empty;

  const decos: Decoration[] = [];
  for (const c of candidates) {
    const cached = getLinkCardCached(c.target.canonicalUrl);
    if (!cached || cached.status !== "ok") continue;
    if (focused && selectionIntersectsParagraph(selection, c.pos, c.nodeSize)) continue;

    decos.push(
      Decoration.node(c.pos, c.pos + c.nodeSize, { class: "brise-link-card-host" }),
      Decoration.inline(c.pos + 1, c.pos + c.nodeSize - 1, { class: "brise-link-card-raw" }),
      Decoration.widget(c.pos + 1, (view, getPos) => buildCardDom(cached, c.href, getPos, view), {
        side: -1,
        ignoreSelection: true,
        stopEvent: (e) => e.type === "mousedown" || e.type === "click",
        key: `link-card:${cached.canonicalUrl}:${cached.thumbUrl ?? ""}`,
      }),
    );
  }

  return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty;
}

function visibilityKey(
  candidates: LinkParagraphCandidate[],
  selection: { from: number; to: number },
  focused: boolean,
): string {
  if (!focused || candidates.length === 0) return focused ? "f:" : "b:";
  return `f:${candidates.map((c) => (selectionIntersectsParagraph(selection, c.pos, c.nodeSize) ? "1" : "0")).join("")}`;
}

export const LinkCard = Extension.create({
  name: "briseLinkCard",

  addProseMirrorPlugins() {
    return [
      new Plugin<LinkCardState>({
        key: linkCardKey,
        state: {
          init(_config, instance) {
            const candidates = findSingleLinkParagraphs(instance.doc);
            return {
              candidates,
              focused: false,
              decos: buildDecos(instance.doc, candidates, instance.selection, false),
            };
          },
          apply(tr, prev, oldState) {
            const meta = tr.getMeta(linkCardKey) as LinkCardMeta | undefined;
            const candidates = tr.docChanged
              ? findSingleLinkParagraphs(tr.doc)
              : prev.candidates;
            const focused = meta?.type === "focus" ? meta.focused : prev.focused;

            const visChanged =
              candidates.length > 0 &&
              visibilityKey(prev.candidates, oldState.selection, prev.focused) !==
                visibilityKey(candidates, tr.selection, focused);

            if (!tr.docChanged && meta?.type !== "refresh" && focused === prev.focused && !visChanged) {
              return prev;
            }

            return {
              candidates,
              focused,
              decos: buildDecos(tr.doc, candidates, tr.selection, focused),
            };
          },
        },
        props: {
          decorations(state) {
            return linkCardKey.getState(state)?.decos;
          },
          handleDOMEvents: {
            focus(view) {
              const st = linkCardKey.getState(view.state);
              if (st && !st.focused) {
                view.dispatch(
                  view.state.tr.setMeta(linkCardKey, { type: "focus", focused: true } satisfies LinkCardMeta),
                );
              }
              return false;
            },
            blur(view) {
              const st = linkCardKey.getState(view.state);
              if (st && st.focused) {
                view.dispatch(
                  view.state.tr.setMeta(linkCardKey, { type: "focus", focused: false } satisfies LinkCardMeta),
                );
              }
              return false;
            },
          },
        },
        view(editorView) {
          let destroyed = false;
          let pendingRefresh = false;
          let rafId: number | null = null;

          const dispatchRefresh = () => {
            if (destroyed || editorView.isDestroyed) return;
            if (editorView.composing) {
              pendingRefresh = true;
              return;
            }
            pendingRefresh = false;
            editorView.dispatch(
              editorView.state.tr.setMeta(linkCardKey, { type: "refresh" } satisfies LinkCardMeta),
            );
          };

          const scheduleRefresh = () => {
            dispatchRefresh();
          };

          const onCompositionEnd = () => {
            if (!pendingRefresh || destroyed || editorView.isDestroyed) return;
            if (rafId !== null) cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(() => {
              rafId = null;
              dispatchRefresh();
            });
          };
          editorView.dom.addEventListener("compositionend", onCompositionEnd);

          const ensureRequests = (state: EditorState) => {
            const candidates = linkCardKey.getState(state)?.candidates ?? [];
            for (const c of candidates) {
              if (!getLinkCardCached(c.target.canonicalUrl)) {
                requestLinkCard(c.target, scheduleRefresh);
              }
            }
          };

          ensureRequests(editorView.state);
          if (editorView.hasFocus()) {
            queueMicrotask(() => {
              if (destroyed || editorView.isDestroyed) return;
              const st = linkCardKey.getState(editorView.state);
              if (st && !st.focused && editorView.hasFocus()) {
                editorView.dispatch(
                  editorView.state.tr.setMeta(linkCardKey, { type: "focus", focused: true } satisfies LinkCardMeta),
                );
              }
            });
          }

          return {
            update(viewNow, prevState) {
              if (viewNow.state.doc !== prevState.doc) {
                ensureRequests(viewNow.state);
              }
            },
            destroy() {
              destroyed = true;
              if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
              }
              editorView.dom.removeEventListener("compositionend", onCompositionEnd);
            },
          };
        },
      }),
    ];
  },
});
