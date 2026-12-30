/* 모양·시간·움직임: Lucian UX/UI Prompt #456 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#456 */
import { useEffect, useId, useLayoutEffect, useReducer, useRef } from "react";
import type { Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import { matchGhost, type GhostHit } from "../../../lib/ghostMatch";
import { t } from "../../../i18n/t";
import "../../../i18n/lazyNamespaces";
import { AT_PLUGIN_KEY, SLASH_PLUGIN_KEY } from "./slashSuggestion";
import "./ghostSuggest.css";

/** 문장 제안의 출처(chat-answer-ui W11) — 상자는 무엇을 제안할지 모른다. */
export interface SuggestSource {
  /** 친 글에 맞는 첫 제안. */
  find: (typed: string, composing: boolean) => GhostHit | null;
  /** 이 문장이 아직 후보인가 — 떠 있는 동안 출처가 바뀌었을 때. */
  has: (full: string) => boolean;
  /** 빈 입력에 띄울 문장 — `key` 는 그 답(Esc 로 지우면 그 답에는 다시 안 뜬다). */
  empty?: { key: string; text: string } | null;
  /** 포커스를 받았다 — 후보를 읽어 둘 때. */
  prepare?: () => void;
  /** 받았다 · Esc 로 지웠다(조합을 지우는 Esc 는 아니다) — 순서를 배울 때. */
  onTake?: (full: string) => void;
  onDismiss?: (full: string) => void;
}

/** 멈춤 · 받기 · 숨긴 뒤 비우기. 받기만 원본 값 — 멈춤 420·숨김 320 은 늦게 느껴져 줄였다(오너 2026-11-26). CSS 의 숨김 시간과 함께 바꾼다. */
export const PAUSE_MS = 120;
export const TAKE_MS = 460;
export const CLEAR_MS = 140;

type Phase = "off" | "ghost" | "hiding" | "take";
interface View {
  phase: Phase;
  /** 거울에 투명하게 깔리는 글(받는 동안에는 보인다). */
  typed: string;
  rest: string;
  full: string;
  /** 빈 입력에 뜬 것 — placeholder 를 숨긴다. */
  empty?: string;
}
const OFF: View = { phase: "off", typed: "", rest: "", full: "" };

/** 빈 입력의 제안을 Esc 로 지운 답 — 상자를 닫았다 열어도 그 답에는 다시 안 뜬다(이 실행 동안). */
const mutedEmpty = new Set<string>();

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 문서가 글 한 조각뿐이고 캐럿이 그 끝이면 그 글, 아니면 null(슬롯 칩·선택·가운데 캐럿). */
function typedAtEnd(editor: Editor): string | null {
  const { doc, selection } = editor.state;
  const p = doc.firstChild;
  if (!selection.empty || doc.childCount !== 1 || !p || p.childCount > 1 || (p.firstChild && !p.firstChild.isText)) return null;
  return selection.from === doc.content.size - 1 ? p.textContent : null;
}

/**
 * 입력 위에 겹친 **거울 층** — contenteditable 안에는 아무것도 넣지 않는다(한글 조합이 끊긴다). 글꼴·줄높이·여백은 프리셋 미리보기와 같은 규칙
 * (`.askai-ghost`)에서 온다. 받기는 문서에 **먼저** 넣고(되돌리기 한 번) 거울이 같은 자리에서 색만 물들인다 — 그래서 움직이는 460ms 동안
 * 무엇을 누르든 글이 사라지거나 두 번 들어가지 않는다.
 */
export function GhostSuggest({ editor, source, off }: { editor: Editor | null; source: SuggestSource; off: boolean }) {
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const offRef = useRef(off);
  offRef.current = off;
  const view = useRef<View>(OFF);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const timers = useRef<{ pause?: ReturnType<typeof setTimeout>; clear?: ReturnType<typeof setTimeout>; accept?: ReturnType<typeof setTimeout> }>({});
  const layer = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const helpId = useId();
  const recheck = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const root = dom.closest<HTMLElement>(".askai-composer");
    const T = timers.current;
    /** Esc 로 지웠다 — 다음 입력 전까지. 빈 입력은 그 답 동안. */
    let muted = false;
    /** 조합 중에 받기를 눌렀다 — 조합이 글로 확정된 뒤 한 번 받는다. */
    let pendingTake = false;

    const set = (v: View) => {
      view.current = v;
      if (root) {
        root.dataset.suggest = v.phase;
        root.toggleAttribute("data-suggest-empty", v.phase === "ghost" && v.empty !== undefined);
      }
      draw();
    };
    const say = (text: string) => {
      if (status.current) status.current.textContent = text;
    };
    const menuOpen = () => [SLASH_PLUGIN_KEY, AT_PLUGIN_KEY].some((k) => (k.getState(editor.state) as { active?: boolean } | undefined)?.active);

    /** 지금 띄울 것 — 조건이 안 되면 null. */
    const lookup = (): View | null => {
      if (offRef.current || editor.isDestroyed || !editor.isEditable || !editor.isFocused || menuOpen()) return null;
      const typed = typedAtEnd(editor);
      if (typed === null) return null;
      const e = sourceRef.current.empty;
      if (!typed) return e && !mutedEmpty.has(e.key) ? { phase: "ghost", typed: "", rest: e.text, full: e.text, empty: e.key } : null;
      const hit = sourceRef.current.find(typed, editor.view.composing);
      return hit && { phase: "ghost", typed, rest: hit.rest, full: hit.full };
    };
    const hide = () => {
      clearTimeout(T.pause);
      const v = view.current;
      if (v.phase === "off" || v.phase === "hiding") return;
      clearTimeout(T.clear);
      if (v.phase === "take" || reducedMotion()) return set(OFF);
      set({ ...v, phase: "hiding" });
      T.clear = setTimeout(() => set(OFF), CLEAR_MS);
    };
    const show = (v: View, fresh: boolean) => {
      clearTimeout(T.clear);
      set(v);
      if (fresh) say(t("ghost.shown", { text: v.full }));
    };
    const schedule = () => {
      clearTimeout(T.pause);
      T.pause = setTimeout(() => {
        const v = muted ? null : lookup();
        if (v) show(v, true);
      }, PAUSE_MS);
    };
    /** 떠 있는 제안이 지금 글에도 맞나 — 한 글자만 쳤어도(빈 입력에 뜬 것을 이어 치는 중) 그 제안을 줄인다. */
    const current = (composing: boolean): GhostHit | null => {
      const v = view.current;
      const typed = typedAtEnd(editor);
      if (typed === null) return null;
      if (!typed) return v.empty !== undefined ? { drop: 0, insert: v.full, rest: v.full, full: v.full } : null;
      return matchGhost(typed, v.full, composing, 1);
    };
    /** 글·캐럿이 바뀌었다 — 떠 있던 제안이 아직 맞으면 줄이기만(다시 움직이지 않음), 아니면 숨기고 다시 잰다. */
    const changed = () => {
      const v = view.current;
      if (v.phase === "ghost" && !muted && !offRef.current && editor.isEditable && editor.isFocused && !menuOpen()) {
        const hit = current(editor.view.composing);
        // 출처에서 사라진 문장(노트북 전환·지운 대화·새 답)은 이어 치는 중이어도 거둔다.
        const typed = typedAtEnd(editor) ?? "";
        const known = !typed || [...typed.trim()].length < 2 ? v.empty === undefined || sourceRef.current.empty?.text === v.full : !!sourceRef.current.has(v.full);
        if (hit && known) return show({ ...v, typed, rest: hit.rest }, false);
      }
      hide();
      schedule();
    };

    const take = (composed: boolean) => {
      const typed = typedAtEnd(editor);
      const hit = current(composed);
      if (typed === null || !hit) return hide();
      const end = editor.state.doc.content.size - 1;
      // 되돌리기 한 번에 받은 글만 — 앞뒤의 타이핑과 다른 묶음으로(뒤쪽은 빈 트랜잭션이 끊는다).
      editor.view.dispatch(closeHistory(editor.state.tr.insertText(hit.insert, end - hit.drop, end)));
      editor.view.dispatch(closeHistory(editor.state.tr));
      clearTimeout(T.pause);
      clearTimeout(T.clear);
      say(t("ghost.taken"));
      sourceRef.current.onTake?.(hit.full);
      dom.scrollTop = dom.scrollHeight;
      if (reducedMotion()) return set(OFF);
      const before = typed.slice(0, typed.length - hit.drop);
      set({ phase: "take", typed: before, rest: hit.insert, full: hit.full });
      T.clear = setTimeout(() => {
        set(OFF);
        changed();
      }, TAKE_MS);
    };
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean; selectionSet: boolean } }) => {
      if (transaction.docChanged) {
        muted = false;
      } else if (!transaction.selectionSet) return;
      if (view.current.phase === "take") set(OFF); // 움직이는 중에 또 쳤다 — 글은 이미 문서에 있으니 그대로 보이면 된다.
      changed();
    };
    const onFocus = () => {
      sourceRef.current.prepare?.();
      schedule();
    };
    const onScroll = () => {
      if (layer.current) layer.current.scrollTop = dom.scrollTop;
    };

    /** 제안이 떠 있을 때만 — 그 밖의 키는 지금 동작 그대로. 편집기보다 먼저 본다(조합 중엔 편집기 키맵이 불리지 않는다). */
    const onKeyDown = (event: KeyboardEvent) => {
      const v = view.current;
      const composing = event.isComposing || event.keyCode === 229;
      const key = event.key === "Process" || event.key === "Unidentified" ? event.code : event.key;
      const accept = (key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) || (key === "ArrowRight" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey);
      if (pendingTake && accept) {
        // 조합을 끝낸 IME 가 같은 키를 한 번 더 보낸다 — 이미 받기로 했다.
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (v.phase !== "ghost") return;
      if (key === "Escape") {
        muted = true;
        if (v.empty) mutedEmpty.add(v.empty);
        hide();
        if (composing) return; // 조합을 지우는 것은 IME 몫
        sourceRef.current.onDismiss?.(v.full);
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!accept) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!composing) return take(false);
      pendingTake = true;
      clearTimeout(T.accept);
      T.accept = setTimeout(settle, 160); // 조합 끝 이벤트가 안 오는 IME — 확정을 재촉하고 받는다.
    };
    const settle = () => {
      if (!pendingTake) return;
      if (editor.view.composing) {
        dom.blur();
        dom.focus();
      }
      clearTimeout(T.accept);
      // 확정된 글을 편집기가 문서에 옮길 때까지(ProseMirror 는 조합 끝을 20ms 뒤에 정리한다).
      T.accept = setTimeout(() => {
        if (!pendingTake) return;
        pendingTake = false;
        take(true); // 조합은 막 끝났지만 떠 있던 제안은 조합 중 글자에 맞춘 것이다("이ㅂ")
      }, 40);
    };
    const onCompositionEnd = () => {
      if (pendingTake) settle();
    };
    const onBlur = () => {
      if (pendingTake) return;
      hide();
    };

    recheck.current = () => {
      if (view.current.phase === "take") return;
      changed();
    };
    editor.on("transaction", onTransaction);
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    dom.addEventListener("keydown", onKeyDown, true);
    dom.addEventListener("compositionend", onCompositionEnd);
    dom.addEventListener("scroll", onScroll);
    dom.setAttribute("aria-describedby", helpId);
    if (editor.isFocused) onFocus();
    return () => {
      editor.off("transaction", onTransaction);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
      dom.removeEventListener("keydown", onKeyDown, true);
      dom.removeEventListener("compositionend", onCompositionEnd);
      dom.removeEventListener("scroll", onScroll);
      dom.removeAttribute("aria-describedby");
      for (const id of Object.values(T)) clearTimeout(id);
      recheck.current = null;
      if (root) {
        delete root.dataset.suggest;
        root.removeAttribute("data-suggest-empty");
      }
      view.current = OFF;
    };
  }, [editor, helpId]);

  // 출처(새 답·노트북 전환·삭제)나 끔이 바뀌면 떠 있는 것도 다시 본다.
  useEffect(() => {
    recheck.current?.();
  }, [source, off]);

  const v = view.current;
  // 세로 스크롤바가 생기면 입력의 글 폭이 줄어든다 — 거울도 같은 폭으로.
  const width = editor && !editor.isDestroyed ? editor.view.dom.clientWidth : 0;
  // 긴 제안은 상자를 그 높이까지(상한 max-height) 키운다 — 안 키우면 끝줄과 Tab 표시가 잘린다. 어차피 받으면 그 높이다.
  useLayoutEffect(() => {
    const L = layer.current;
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom as HTMLElement;
    const root = dom.closest<HTMLElement>(".askai-composer");
    const p = L?.firstElementChild as HTMLElement | null | undefined;
    if (!L || !p) return void root?.style.removeProperty("--suggest-h");
    const cs = getComputedStyle(L);
    const need = p.offsetHeight + (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    root?.style.setProperty("--suggest-h", `${Math.min(need, parseFloat(getComputedStyle(dom).maxHeight) || need)}px`);
    L.scrollTop = dom.scrollTop;
  });
  return (
    <>
      {v.phase !== "off" ? (
        <div ref={layer} className="askai-ghost field askai-suggest" aria-hidden data-testid="askai-suggest" data-phase={v.phase} style={width ? { width } : undefined}>
          <p>
            <span className="askai-suggest__typed">{v.typed}</span>
            <span className="askai-suggest__rest">
              <span className="askai-suggest__text">{v.rest}</span>
              <kbd className="askai-suggest__key">{t("ghost.key")}</kbd>
            </span>
          </p>
        </div>
      ) : null}
      <span id={helpId} hidden>
        {t("ghost.help")}
      </span>
      <span ref={status} role="status" aria-live="polite" className="askai-suggest__status" />
    </>
  );
}
