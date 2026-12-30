import { renderNestedMarkdownContent } from "@tiptap/core";
import { getListMarker, ListItem } from "@tiptap/extension-list";
import { Underline } from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";

// 기존 문서의 == 글 == 도 mdHighlights의 검색 결과와 같은 순서로 표시한다.
export const BriseHighlight = Highlight.extend({
  markdownTokenizer: {
    name: "highlight",
    level: "inline",
    start: (src) => src.indexOf("=="),
    tokenize(src, _tokens, lexer) {
      const match = /^==([^=]+)==/.exec(src);
      if (!match) return;
      const text = match[1].trim();
      return { type: "highlight", raw: match[0], text, tokens: lexer.inlineTokens(text) };
    },
  },
});

// 저장된 Brise Markdown은 밑줄을 ++로 감싼다. Tiptap 3.35의 <u> 입력도 계속 읽는다.
const htmlUnderline = Underline.config.markdownTokenizer!;
export const BriseUnderline = Underline.extend({
  renderMarkdown(node, helpers) {
    return "++" + helpers.renderChildren(node) + "++";
  },
  markdownTokenizer: {
    name: "underline",
    level: "inline",
    start: (src) => src.search(/\+\+|<u>/i),
    tokenize(src, tokens, lexer) {
      const match = /^\+\+([\s\S]+?)\+\+/.exec(src);
      if (!match) return htmlUnderline.tokenize(src, tokens, lexer);
      const text = match[1].trim();
      return { type: "underline", raw: match[0], text, tokens: lexer.inlineTokens(text) };
    },
  },
});

// 번호 너비에 맞춰 들여쓰면 3.35 파서가 표 뒤 문단에 공백을 한 칸씩 남긴다.
// 기존 노트처럼 Markdown에 설정된 들여쓰기를 그대로 사용한다.
export const BriseListItem = ListItem.extend({
  renderMarkdown(node, helpers, ctx) {
    if (ctx?.parentType !== "orderedList") return this.parent!(node, helpers, ctx);
    const attrs = ctx.meta?.parentAttrs;
    const index = Number(attrs?.start ?? 1) - 1 + ctx.index;
    return renderNestedMarkdownContent(node, helpers, getListMarker(attrs?.type, index, ". "));
  },
});
