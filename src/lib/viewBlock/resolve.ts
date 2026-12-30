// K6 — 정화된 페이지 HTML 안의 데이터 블록(`data-b="view"`)을 부모가 치환한다. 블록 안의 글이 곧 brise-view 의 `칸: 값` 줄이고,
// 해석은 글 섹션의 카드와 **같은** `live_view_read` 한 곳 — 두 번째 문법·파서는 없다. 스크립트는 없고(샌드박스는 allow-same-origin 뿐),
// 결과는 build.tsx 가 textContent 로 만든 요소를 srcdoc 에 직렬화해 넣는다. 지연 청크(HtmlSandboxFrame 이 동적 import).
import type { LiveViewResult } from "../commands.gen";
import { callSilent } from "../invoke";
import { reportFallback } from "../diag";
import { t } from "../../i18n/t";
import { buildBlock, placeholder } from "./build";

/** 페이지 하나에서 읽는 블록 수 상한 — 넘는 블록은 자리표시(AI 가 수백 개를 쓰는 폭주 방지). */
export const MAX_BLOCKS = 12;
const SEL = '[data-b="view"]';

/** 아직 치환 전이라 조건 글이 그대로 비치지 않도록 블록 안을 비운 본문(첫 그리기용). */
export function hasViewBlocks(html: string): boolean {
  return html.includes('data-b="view"');
}

/** AI 가 쓴 페이지의 블록 중 읽지 못하는(형식 오류·없는 참조) 것의 수 — 해석은 resolve 와 같은 live_view_read 한 곳이다. */
export async function countUnresolvedBlocks(html: string, noteId: string): Promise<number> {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const nodes = [...tpl.content.querySelectorAll<HTMLElement>(SEL)];
  const rs = await Promise.all(nodes.slice(0, MAX_BLOCKS).map((n) => callSilent<LiveViewResult>("live_view_read", { source: (n.textContent ?? "").trim(), note_id: noteId })));
  return rs.filter((r) => !r.valid || r.missing.length).length + Math.max(0, nodes.length - MAX_BLOCKS);
}

export async function resolveViewBlocks(sanitizedHtml: string, noteId: string | undefined): Promise<string> {
  const tpl = document.createElement("template");
  tpl.innerHTML = sanitizedHtml;
  const nodes = [...tpl.content.querySelectorAll<HTMLElement>(SEL)];
  await Promise.all(
    nodes.map(async (node, i) => {
      let block: HTMLElement;
      let prov: string | null | undefined;
      try {
        if (i >= MAX_BLOCKS) {
          reportFallback("view-block", "too_many");
          block = placeholder(t("liveView.block_failed"));
        } else {
          const source = (node.textContent ?? "").trim();
          const r = await callSilent<LiveViewResult>("live_view_read", { source, ...(noteId ? { note_id: noteId } : {}) });
          if (!r.valid || r.missing.length) reportFallback("view-block", r.valid ? "missing" : "invalid", r.missing[0]?.kind);
          block = await buildBlock(r);
          prov = r.provenance;
        }
      } catch (e) {
        reportFallback("view-block", "failed", String((e as { message?: unknown })?.message ?? e).slice(0, 80));
        block = placeholder(t("liveView.block_failed"));
      }
      node.replaceChildren(block);
      // 출처 한 줄 — 눈에 보이는 요소를 더하지 않고 속성·툴팁으로만(sanitize 는 이미 끝났다: HtmlSandboxFrame 이 정화 → 치환 순).
      if (prov) {
        node.setAttribute("data-prov", prov);
        node.setAttribute("title", prov);
      }
    }),
  );
  return tpl.innerHTML;
}
