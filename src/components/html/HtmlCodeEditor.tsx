import "./htmlCodeEditor.css";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import {
  bracketMatching,
  foldEffect,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { html } from "@codemirror/lang-html";
import { tags as t } from "@lezer/highlight";

export interface HtmlCodeEditorHandle {
  openSearch: () => void;
  foldStyles: () => number;
  focus: () => void;
}

export interface HtmlCodeEditorProps {
  value: string;
  readOnly?: boolean;
  wordWrap?: boolean;
  placeholder?: string;
  onChange: (next: string) => void;
  onBlur?: () => void;
  onFormat?: () => void;
}

/**
 * Syntax colors derived strictly from Brise CSS variables (check:colors).
 */
const briseHighlight = HighlightStyle.define([
  { tag: [t.tagName, t.typeName, t.keyword], color: "var(--accent)" },
  { tag: [t.attributeName, t.propertyName], color: "var(--warn)" },
  { tag: [t.attributeValue, t.string], color: "var(--ok)" },
  { tag: [t.comment, t.meta], color: "var(--faint)", fontStyle: "italic" },
  { tag: [t.number, t.bool, t.atom], color: "var(--danger)" },
  { tag: [t.angleBracket, t.bracket, t.punctuation], color: "var(--muted)" },
  { tag: [t.content], color: "var(--text)" },
]);

const briseTheme = EditorView.theme({
  "&": { height: "100%" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
});

/** `<style...>...</style>` 블록의 첫 줄 끝 ~ 닫는 태그 끝 범위를 찾는다. */
function findStyleRanges(docText: string): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(docText)) !== null) {
    const nl = m[0].indexOf("\n");
    if (nl < 0) continue; // 한 줄 <style> 은 접을 것이 없다
    const from = m.index + nl;
    const to = m.index + m[0].length;
    if (to > from) ranges.push({ from, to });
  }
  return ranges;
}

export const HtmlCodeEditor = forwardRef<HtmlCodeEditorHandle, HtmlCodeEditorProps>(
  function HtmlCodeEditor(
    {
      value,
      readOnly = false,
      wordWrap = true,
      placeholder: placeholderText = "",
      onChange,
      onBlur,
      onFormat,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const readOnlyComp = useRef(new Compartment());
    const wrapComp = useRef(new Compartment());
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onBlurRef = useRef(onBlur);
    onBlurRef.current = onBlur;
    const onFormatRef = useRef(onFormat);
    onFormatRef.current = onFormat;
    const lastValueRef = useRef(value);

    useImperativeHandle(
      ref,
      () => ({
        openSearch: () => {
          const view = viewRef.current;
          if (!view) return;
          view.focus();
          openSearchPanel(view);
        },
        foldStyles: () => {
          const view = viewRef.current;
          if (!view) return 0;
          const ranges = findStyleRanges(view.state.doc.toString());
          if (ranges.length === 0) return 0;
          view.dispatch({ effects: ranges.map((r) => foldEffect.of(r)) });
          return ranges.length;
        },
        focus: () => {
          viewRef.current?.focus();
        },
      }),
      [],
    );

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const state = EditorState.create({
        doc: lastValueRef.current,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          dropCursor(),
          indentOnInput(),
          foldGutter(),
          bracketMatching(),
          closeBrackets(),
          html({ autoCloseTags: true, matchClosingTags: true }),
          syntaxHighlighting(briseHighlight),
          briseTheme,
          search({ top: true }),
          placeholder(placeholderText),
          readOnlyComp.current.of([
            EditorState.readOnly.of(readOnly),
            EditorView.editable.of(!readOnly),
          ]),
          wrapComp.current.of(wordWrap ? EditorView.lineWrapping : []),
          keymap.of([
            {
              key: "Shift-Alt-f",
              preventDefault: true,
              run: () => {
                onFormatRef.current?.();
                return true;
              },
            },
            indentWithTab,
            ...closeBracketsKeymap,
            ...searchKeymap,
            ...foldKeymap,
            ...historyKeymap,
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            const next = update.state.doc.toString();
            lastValueRef.current = next;
            onChangeRef.current(next);
          }),
          EditorView.domEventHandlers({
            blur: () => {
              onBlurRef.current?.();
            },
          }),
        ],
      });
      const view = new EditorView({ state, parent: host });
      viewRef.current = view;
      return () => {
        viewRef.current = null;
        view.destroy();
      };
      // placeholderText is initial setup; readOnly/wordWrap/value sync via compartments/effects below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: readOnlyComp.current.reconfigure([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
      });
    }, [readOnly]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: wrapComp.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
      });
    }, [wordWrap]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const cur = view.state.doc.toString();
      if (value === cur) return;
      lastValueRef.current = value;
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: value },
      });
    }, [value]);

    return (
      <div
        ref={hostRef}
        className="html-cm"
        data-testid="html-code-editor"
        data-word-wrap={String(wordWrap)}
        data-read-only={String(readOnly)}
      />
    );
  },
);
