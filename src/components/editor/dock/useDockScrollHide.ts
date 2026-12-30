import { useEffect, useRef, type RefObject } from "react";
import { useUiStore } from "../../../stores/ui";

/** 스크롤이 멈췄다고 보는 시간 = 마지막 scroll 이벤트 뒤 이만큼. */
export const DOCK_IDLE_MS = 450;
/** 이만큼 넘게 스크롤하면 헤더가 접힌 것으로 본다(D7). */
export const CHROME_COLLAPSE_PX = 24;
/**
 * 접힌 뒤엔 맨 위 근처까지 와야 다시 펼친다(히스테리시스). 접히면 헤더가 줄어 본문 칸이 커지고, 글이 짧으면 scrollTop 이
 * 24 밑으로 밀려 곧바로 다시 펼쳐지는 — 접힘·펼침이 번갈아 떨리는 — 고리가 생긴다.
 */
export const CHROME_EXPAND_PX = 4;

/**
 * 헤더(TitleBar)가 접힐 때 본문 칸이 얼마나 커지는지 실측한다.
 * 접히면 `.tb-meta-wrap`(메타 줄)이 0 으로 줄고 `.tb-title-row`(여러 줄 가능)가 한 줄 `.tb-title-collapsed` 로 바뀐다.
 * 제목이 여러 줄이거나 글꼴 배율(--fs)이 크면 47px 보다 훨씬 크므로 고정 상수가 아니라 DOM 에서 잰다.
 */
export function measureChromeShrink(scrollEl: HTMLElement): number {
  if (useUiStore.getState().focusMode) return 0;
  const scope = scrollEl.closest?.(".content-canvas") ?? scrollEl.ownerDocument ?? document;
  const tb = scope.querySelector?.(".tb-root") as HTMLElement | null;
  if (!tb) return 0;
  let shrink = 0;
  const meta = tb.querySelector<HTMLElement>(".tb-meta-wrap");
  if (meta) {
    const metaH = Math.max(meta.getBoundingClientRect().height, meta.scrollHeight);
    const mb = parseFloat(getComputedStyle(meta).marginBottom) || 0;
    // 펼침 전환(220ms) 도중 margin-bottom 이 아직 0 일 수 있어 메타 높이가 있으면 기본 2px(--space-2xs) 바닥을 둔다.
    shrink += metaH + (metaH > 0 ? Math.max(mb, 2) : mb);
  }
  const titleRow = tb.querySelector<HTMLElement>(".tb-title-row");
  if (titleRow) {
    const titleH = titleRow.getBoundingClientRect().height;
    // .tb-title-collapsed: font-size: var(--text-lg) (= body fontSize), line-height: 1.3, padding-bottom: 4px.
    const bodyFs = parseFloat(getComputedStyle(document.body).fontSize) || 15;
    const collapsedTitleH = bodyFs * 1.3 + 4;
    shrink += Math.max(0, titleH - collapsedTitleH);
  }
  return Math.ceil(shrink);
}

/**
 * 스크롤 위치 → 헤더 접힘 신호. 본문이 EditorPanel 이 아닌 곳에서 스크롤되는 섹션(HTML 계열)도 같은 규칙을 쓴다.
 * 접은 뒤에도 24px 넘게 스크롤이 남을 때만 접어, 넘침이 작은 문서에서 접힘↔펼침이 되풀이되는 고리를 막는다.
 */
export function syncChromeCollapse(scrollEl: HTMLElement): void {
  const ui = useUiStore.getState();
  if (scrollEl.scrollTop <= CHROME_EXPAND_PX) {
    ui.setEditorChromeCollapsed(false);
    return;
  }
  if (!ui.editorChromeCollapsed && scrollEl.scrollTop > CHROME_COLLAPSE_PX) {
    const shrink = measureChromeShrink(scrollEl);
    if (scrollEl.scrollHeight - scrollEl.clientHeight - shrink > CHROME_COLLAPSE_PX) {
      ui.setEditorChromeCollapsed(true);
    }
  }
}

/**
 * 본문을 스크롤하는 동안(위·아래 모두) 도크를 아래로 비키게 하고, 멈추면 450ms 뒤 다시 올라오게 한다.
 * 클래스만 토글한다 — 스크롤 이벤트마다 React 로 다시 그리면 전환 애니메이션이 끊긴다(목업에서 확인).
 * 같은 리스너가 헤더 접힘 신호(setEditorChromeCollapsed)도 건다: 같은 값이면 스토어가 no-op 이다.
 * 훅 순서(함정 1): EditorPanel 의 조기 반환 위에서 부른다.
 */
export function useDockScrollHide(scrollEl: HTMLElement | null): RefObject<HTMLDivElement | null> {
  const dockRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!scrollEl) return;
    let timer = 0;
    const onScroll = () => {
      dockRef.current?.classList.add("is-hidden");
      syncChromeCollapse(scrollEl);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => dockRef.current?.classList.remove("is-hidden"), DOCK_IDLE_MS);
    };
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      window.clearTimeout(timer);
      dockRef.current?.classList.remove("is-hidden");
    };
  }, [scrollEl]);
  return dockRef;
}
