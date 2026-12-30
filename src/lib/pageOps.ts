// 어시스트의 "쪽 정리" — 쪽 그림 섹션(.doc-pages > img, 예전에 가져온 PDF·HWP 쪽 보기)의 순서 바꾸기·삭제·분리. 본문 문자열만 다루는 순수 함수다
// (저장·되돌리기는 호출자). 쪽 말고 나머지 노드는 그대로 둔다. 슬라이드 쪽 정리는 2026-12-06 폐기.
import { isHtmlFamilyKind } from "./sectionKind";

export type PageMode = "image";

/** 이 본문이 쪽 단위를 갖는지 — 쪽 그림 섹션이면 image, 아니면 null. */
export function pageModeOf(kind: string | undefined, body: string): PageMode | null {
  if (isHtmlFamilyKind(kind) && /class="(doc|hwp)-pages"/.test(body)) return "image";
  return null;
}

const imgsOf = (root: ParentNode) => [...root.querySelectorAll(".doc-pages > img, .hwp-pages > img")];
const unitsOf = (root: ParentNode, _mode: PageMode) => imgsOf(root);
const parse = (body: string) => {
  const tpl = document.createElement("template");
  tpl.innerHTML = body;
  return tpl;
};

export const pageCount = (body: string, mode: PageMode) => unitsOf(parse(body).content, mode).length;

/** from 번째를 to 번째 자리(이동 뒤 순번)로. 범위 밖·같은 자리면 그대로. */
export function movePage(body: string, mode: PageMode, from: number, to: number): string {
  const tpl = parse(body);
  const units = unitsOf(tpl.content, mode);
  if (from === to || from < 0 || to < 0 || from >= units.length || to >= units.length) return body;
  const u = units[from];
  const parent = u.parentNode!;
  u.remove();
  parent.insertBefore(u, unitsOf(tpl.content, mode)[to] ?? null);
  return tpl.innerHTML;
}

/** i 번째 삭제. 마지막 하나는 지우지 않는다(빈 섹션 방지) — 호출자가 섹션 삭제를 쓴다. */
export function removePage(body: string, mode: PageMode, i: number): string {
  const tpl = parse(body);
  const units = unitsOf(tpl.content, mode);
  if (units.length < 2 || i < 0 || i >= units.length) return body;
  units[i].remove();
  return tpl.innerHTML;
}

/** at 번째부터 뒤를 다른 섹션으로 — { head: 앞쪽 본문, tail: 뒤쪽 본문 }. at 이 0 이거나 범위 밖이면 null. */
export function splitPages(body: string, mode: PageMode, at: number): { head: string; tail: string } | null {
  const head = parse(body);
  const tail = parse(body);
  const hu = unitsOf(head.content, mode);
  const tu = unitsOf(tail.content, mode);
  if (at <= 0 || at >= hu.length) return null;
  hu.slice(at).forEach((u) => u.remove());
  tu.slice(0, at).forEach((u) => u.remove());
  return { head: head.innerHTML, tail: tail.innerHTML };
}
