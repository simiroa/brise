import { create } from "zustand";

/** 어시스트 → HtmlSection 의 얇은 신호 하나("코드 붙여넣기" = 코드 모드로). 둘이 형제 컴포넌트라 window 이벤트로 잇는다(aiSectionBridge 류 pub-sub 의 최소형).
 *  대상 섹션 id 를 실어 보내고 받는 쪽은 자기 id 일 때만 반응한다 — 분할 보기·미리보기에 HTML 섹션이 둘 떠 있어도 엉뚱한 곳에 붙지 않는다. */
const EVT = "brise:html-section-code-mode";

export function requestHtmlCodeMode(sectionId: string): void {
  window.dispatchEvent(new CustomEvent<string>(EVT, { detail: sectionId }));
}

export function onHtmlCodeModeRequest(sectionId: string, cb: () => void): () => void {
  const h = (e: Event) => {
    if ((e as CustomEvent<string>).detail === sectionId) cb();
  };
  window.addEventListener(EVT, h);
  return () => window.removeEventListener(EVT, h);
}

/** 상단 도구 "AI로 만들기" → EditorPanel 의 AI 모달(AskAiModal 은 거기가 소유한다). 대상 섹션 id 를 싣는다. */
const AI = "brise:html-section-ai";
export function requestHtmlAskAi(sectionId: string): void {
  window.dispatchEvent(new CustomEvent<string>(AI, { detail: sectionId }));
}
export function onHtmlAskAi(cb: (sectionId: string) => void): () => void {
  const h = (e: Event) => cb((e as CustomEvent<string>).detail);
  window.addEventListener(AI, h);
  return () => window.removeEventListener(AI, h);
}

/** 어시스트 → 보기의 동작 신호 — 페이지 "인쇄"·"저장". 대상 섹션 id 로 거른다. */
export type HtmlSectionAction = "print" | "save";
const ACT = "brise:html-section-action";
export function requestHtmlSectionAction(sectionId: string, action: HtmlSectionAction): void {
  window.dispatchEvent(new CustomEvent<{ id: string; action: HtmlSectionAction }>(ACT, { detail: { id: sectionId, action } }));
}
export function onHtmlSectionAction(sectionId: string, cb: (action: HtmlSectionAction) => void): () => void {
  const h = (e: Event) => {
    const d = (e as CustomEvent<{ id: string; action: HtmlSectionAction }>).detail;
    if (d.id === sectionId) cb(d.action);
  };
  window.addEventListener(ACT, h);
  return () => window.removeEventListener(ACT, h);
}

/** 어시스트 페이지 목차 → 보기의 "N번째 제목으로"(0-based). 제목 = 렌더된 문서의 h1~h3 순서. */
const PGOTO = "brise:page-goto";
export function requestPageGoto(sectionId: string, index: number): void {
  window.dispatchEvent(new CustomEvent<{ id: string; index: number }>(PGOTO, { detail: { id: sectionId, index } }));
}
export function onPageGoto(sectionId: string, cb: (index: number) => void): () => void {
  const h = (e: Event) => {
    const d = (e as CustomEvent<{ id: string; index: number }>).detail;
    if (d.id === sectionId) cb(d.index);
  };
  window.addEventListener(PGOTO, h);
  return () => window.removeEventListener(PGOTO, h);
}

/** 북마크 → 섹션 안 지점으로("h-2" = 3번째 제목). 섹션이 아직 안 떠 있을 수 있어(탭 전환 직후) 대기 값을 두고, 섹션이 뜨며 받는다(3초 안에). */
const ANCHOR = "brise:html-anchor-goto";
let pendingAnchor: { id: string; anchor: string; at: number } | null = null;
export function requestAnchorGoto(sectionId: string, anchor: string): void {
  pendingAnchor = { id: sectionId, anchor, at: Date.now() };
  window.dispatchEvent(new CustomEvent<{ id: string; anchor: string }>(ANCHOR, { detail: { id: sectionId, anchor } }));
}
export function onAnchorGoto(sectionId: string, cb: (anchor: string) => void): () => void {
  const take = (anchor: string) => {
    pendingAnchor = null;
    cb(anchor);
  };
  if (pendingAnchor?.id === sectionId && Date.now() - pendingAnchor.at < 3000) take(pendingAnchor.anchor);
  const h = (e: Event) => {
    const d = (e as CustomEvent<{ id: string; anchor: string }>).detail;
    if (d.id === sectionId) take(d.anchor);
  };
  window.addEventListener(ANCHOR, h);
  return () => window.removeEventListener(ANCHOR, h);
}

/** 지금 보이는 HTML 계열 섹션 — 어시스트가 활성 섹션 전환(같은 종류끼리)을 반응형으로 따라가게 한다(AssistPanel 은 종류가 같으면 다시 그리지 않는다). */
export const useActiveHtmlId = create<{ id: string | null }>(() => ({ id: null }));
