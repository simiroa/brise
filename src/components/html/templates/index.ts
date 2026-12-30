// 빈 페이지 섹션의 시작 템플릿 6개 — 시작 화면(HtmlStartScreen)과 어시스트 시작 목록(HtmlAssist)이 이 한 목록을 쓴다.
// 고르면 AI 없이 바로 들어간다. `starterHtmlForKind` 는 계속 빈 글이다(새 섹션은 비어서 만들어지고, 고르는 순간에만 채워진다).
import { t } from "../../../i18n/t";
import { compare } from "./compare";
import { intro } from "./intro";
import { mockup } from "./mockup";
import { report } from "./report";
import type { HtmlTemplate, Tr } from "./shared";
import { timeline } from "./timeline";
import { todo } from "./todo";

export type { HtmlTemplate } from "./shared";

export const HTML_TEMPLATES: readonly HtmlTemplate[] = [compare, report, mockup, intro, timeline, todo];

export function buildTemplateHtml(tpl: HtmlTemplate, tr: Tr = t): string {
  return tpl.build(tr);
}
