import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useToolbarRovingFocus } from "../../common/useToolbarRovingFocus";
import { ToolbarDivider } from "../../common/toolbar";
import "../../../styles/editorDock.css";

export interface DockPathSeg {
  key: string;
  label: string;
}

/**
 * 에디터 도크 껍데기 — 표현 컴포넌트 하나(PLAN-2026-11-26-editor-dock). 마크다운(MdDock)이 먼저 쓰고, 시트·관계도 섹션도
 * 같은 껍데기를 그대로 쓴다 — 그래서 마크다운 지식은 하나도 없다: 칸(slot)과 경로 칸 목록만 받는다.
 *
 *   [undoRedo] | [fixed] | [경로 이름표 + ctx] | [more]
 *
 * - 가로 위치 = 경계 중앙: 고정 칸이 끝나는 곳(= 맥락 칸 시작)을 본문 칸 가로 중앙선에 세운다. 고정 칸 폭을 ResizeObserver 로
 *   재어 `--dock-pivot` 변수로 넘기고, 나머지는 CSS(editorDock.css)가 한다. 맥락이 바뀌어도 앞 칸은 안 움직인다.
 * - 맥락이 바뀌어도 포커스를 뺏지 않는다. 포커스돼 있던 버튼이 사라져 포커스가 body 로 떨어졌을 때만 현재 경로 칸으로 옮긴다.
 * - 현재 칸(마지막)은 바뀔 때 한 번 반짝(CSS 감소 모션 설정이면 꺼짐).
 */
export function EditorDock({
  ariaLabel,
  pathLabel,
  undoRedo,
  fixed,
  path,
  onSelectSeg,
  ctx,
  more,
  dockRef,
  testId = "editor-dock",
}: {
  ariaLabel: string;
  /** 경로 칸 묶음의 접근성 이름. */
  pathLabel: string;
  /** 터치처럼 되돌리기를 뺄 때는 생략한다. */
  undoRedo?: ReactNode;
  fixed: ReactNode;
  path: DockPathSeg[];
  /** 누른 칸의 인덱스. 마지막(현재) 칸이면 "맥락 해제"다 — 해석은 호출자 몫. */
  onSelectSeg: (index: number) => void;
  ctx: ReactNode;
  more?: ReactNode;
  /** 바깥(EditorPanel 스크롤 숨김)이 클래스만 토글할 수 있게 도크 요소를 내준다. */
  dockRef?: RefObject<HTMLDivElement | null>;
  testId?: string;
}) {
  const roving = useToolbarRovingFocus<HTMLDivElement>();
  const fixedRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<HTMLDivElement>(null);
  const curSegRef = useRef<HTMLButtonElement>(null);
  const lastFocusRef = useRef<Element | null>(null);
  const firstRef = useRef(true);
  const ctxKey = path.map((s) => s.key).join(">");

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      roving.ref.current = el;
      if (dockRef) dockRef.current = el;
    },
    // roving.ref 는 안정 ref 객체다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dockRef],
  );

  // 경계 중앙: 맥락 칸의 왼쪽 끝(도크 안 오프셋) = 중앙선에 세울 거리. 고정 칸 폭이 바뀔 때만 다시 잰다.
  useLayoutEffect(() => {
    const fixedEl = fixedRef.current;
    const ctxEl = ctxRef.current;
    const dock = fixedEl?.parentElement;
    if (!fixedEl || !ctxEl || !dock) return;
    const apply = () => dock.style.setProperty("--dock-pivot", `${ctxEl.offsetLeft}px`);
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(apply);
    ro.observe(fixedEl);
    return () => ro.disconnect();
  }, []);

  // 맥락이 바뀌어 포커스돼 있던 버튼이 사라지면(포커스가 body 로 떨어짐) 경로 이름표로. 에디터 등 다른 곳에 포커스가 있으면 건드리지 않는다.
  useLayoutEffect(() => {
    const was = lastFocusRef.current;
    if (was && !was.isConnected && (document.activeElement === document.body || !document.activeElement)) {
      curSegRef.current?.focus({ preventScroll: true });
    }
  }, [ctxKey]);

  useEffect(() => {
    firstRef.current = false;
  }, []);

  return (
    <div
      ref={setRefs}
      className="editor-dock float-tool"
      role="toolbar"
      aria-label={ariaLabel}
      data-testid={testId}
      onKeyDown={roving.onKeyDown}
      onFocusCapture={(e) => {
        lastFocusRef.current = e.target as Element;
      }}
      onBlurCapture={(e) => {
        if (e.relatedTarget) lastFocusRef.current = null;
      }}
    >
      <div className="editor-dock-fixed" ref={fixedRef}>
        {undoRedo}
        {undoRedo && <ToolbarDivider />}
        {fixed}
        <ToolbarDivider />
      </div>
      <div className="editor-dock-ctx" ref={ctxRef}>
        <span className="editor-dock-path" role="group" aria-label={pathLabel} data-testid="editor-dock-path">
          {path.map((seg, i) => {
            const last = i === path.length - 1;
            return (
              <Fragment key={`${seg.key}:${i}`}>
                {i > 0 && (
                  <span className="editor-dock-chev" aria-hidden="true">
                    ›
                  </span>
                )}
                <button
                  type="button"
                  ref={last ? curSegRef : undefined}
                  // 바뀐 현재 칸은 새로 마운트돼 CSS 애니메이션이 한 번 돈다 — 첫 그림에서는 반짝이지 않는다.
                  className={last && !firstRef.current ? "editor-dock-seg is-pulse" : "editor-dock-seg"}
                  aria-current={last ? "true" : undefined}
                  onClick={() => onSelectSeg(i)}
                >
                  {seg.label}
                </button>
              </Fragment>
            );
          })}
        </span>
        <div className="editor-dock-tools" key={ctxKey}>
          {ctx}
        </div>
      </div>
      {more && (
        <div className="editor-dock-more">
          <ToolbarDivider />
          {more}
        </div>
      )}
    </div>
  );
}
