/**
 * 길게 누르기 진행 효과(방사) — 폴더 행·칸반 카드·습관 카드 공용 한 벌. 규칙은 styles/pressFx.css.
 *
 * 훅이 아니라 DOM 직접 조작인 이유: 폴더 행은 react-window 가 인스턴스를 재활용해 분기 안에서 훅을 못 쓰고(TreeListRow
 * 주석), 상태로 들면 누르는 동안 행 전체가 다시 그려진다. 속성·CSS 변수는 React 가 관리하는 props 가 아니라 덮어써지지 않는다.
 * lib/longPress.ts 와 같은 가정 — 포인터는 한 번에 하나뿐이라 진행 중인 요소는 하나(ponytail: 동시 두 곳 불가).
 */
import "../styles/pressFx.css";

/** 방사가 번쩍이지 않게 시작을 늦추는 시간 — 짧은 클릭은 아무것도 안 보인다. 발동 시점은 그대로(CSS 가 남은 시간으로 퍼진다). */
export const PRESS_FX_DELAY_MS = 70;
/** 길게 누르는 시간 — 폴더 행·칸반 카드·습관 카드가 같은 값(2026-11-25 오너 250ms). */
export const PRESS_HOLD_MS = 250;
/** 다 찬 뒤 안쪽 테두리가 한 번 빛나는 길이. CSS 는 --press-fired-ms 로 받는다. */
export const PRESS_FIRED_MS = 520;
/** 화면을 통째로 바꾸는 동작(칸반 → 노트 열기)이 빛의 가장 밝은 때를 보여 주려고 기다리는 시간. */
const PRESS_PEAK_MS = 120;

/** 발동 뒤 화면이 바뀌는 동작은 이 함수로 부른다 — 빛이 가장 밝아진 다음에 넘어간다. 모션 줄이기면 바로. */
export function afterPressGlow(fn: () => void): void {
  if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) fn();
  else window.setTimeout(fn, PRESS_PEAK_MS);
}

/** 물결 가장자리는 반경의 70%부터 옅어진다(pressFx.css) — 그만큼 키워야 다 찬 순간 가장 먼 구석까지 찬다. */
const EDGE_SPREAD = 1.4;

let current: HTMLElement | null = null;
let firedEl: HTMLElement | null = null;
let firedTimer: number | null = null;

function clearFired(): void {
  if (firedTimer !== null) window.clearTimeout(firedTimer);
  firedTimer = null;
  firedEl?.removeAttribute("data-fired");
  firedEl = null;
}

/** pointerdown 에서: 누른 점·가장 먼 꼭짓점 반경·길이를 CSS 변수로 싣고 data-pressing 을 세운다. 대상 = e.currentTarget(.press-fx). */
export function pressFxStart(
  e: { currentTarget: EventTarget; clientX: number; clientY: number },
  ms: number,
): void {
  pressFxEnd();
  const el = e.currentTarget as HTMLElement;
  const r = el.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  el.style.setProperty("--press-x", `${x}px`);
  el.style.setProperty("--press-y", `${y}px`);
  el.style.setProperty("--press-r", `${Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y)) * EDGE_SPREAD}px`);
  el.style.setProperty("--press-ms", `${ms}ms`);
  el.style.setProperty("--press-delay", `${Math.min(PRESS_FX_DELAY_MS, ms / 2)}ms`);
  el.style.setProperty("--press-fired-ms", `${PRESS_FIRED_MS}ms`);
  if (firedEl === el) clearFired();
  el.setAttribute("data-pressing", "1");
  current = el;
}

/** 떼거나 취소·드래그 시작: 진행을 내린다. fired = 발동 — 안쪽이 한 번 빛난다(data-fired). */
export function pressFxEnd(fired = false): void {
  const el = current;
  if (!el) return;
  current = null;
  el.removeAttribute("data-pressing");
  if (!fired) return;
  clearFired(); // 앞 요소의 빛이 아직 남았으면 거둔다(타이머가 하나라 안 거두면 속성이 남는다)
  el.setAttribute("data-fired", "1");
  firedEl = el;
  firedTimer = window.setTimeout(clearFired, PRESS_FIRED_MS);
}
