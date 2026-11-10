/**
 * 드래그 중 **가장자리 자동 스크롤** 규칙 — 손이 스크롤 영역의 가장자리에 닿으면 그 방향으로 계속 흐른다.
 *
 * 규칙(감지 폭·머무름·깊이 비례 속도)은 달력 시간축(W17, `home/calendar/useAxisAutoScroll.ts`)에서 처음 정했고
 * 여기가 그 출처다 — 노트 드래그(lib/noteDrag.ts: 칸반 화면 밖 열, 긴 트리)와 칸반 상자 선택이 같은 감각으로
 * 흐르도록 한 곳에 둔다. 상수는 전부 **동작** 값이라 토큰이 아니다.
 */

/** 가장자리 영역의 상한. 작은 스크롤러에서 영역이 너무 넓어지지 않게 보이는 길이의 12% 로도 죈다. */
const EDGE_PX = 32;
const EDGE_RATIO = 0.12;
/** 가장자리에 이만큼 **머문 뒤에만** 흐른다 — 스치기만 한 손에는 움직이지 않는다. */
export const AUTO_SCROLL_DWELL_MS = 250;
const MIN_PX_PER_S = 80;
const MAX_PX_PER_S = 480;
/** 한 프레임에 밀 수 있는 시간 상한 — 탭이 멈췄다 돌아와도 한 번에 날아가지 않게. */
export const AUTO_SCROLL_MAX_DT_MS = 50;

/** 보이는 길이에 따른 가장자리 영역 폭. */
export function autoScrollEdgePx(visible: number): number {
  return Math.min(EDGE_PX, visible * EDGE_RATIO);
}

/** 가장자리 깊이(0~1)에 따른 초당 속도. */
export function autoScrollSpeed(depth: number): number {
  const d = Math.max(0, Math.min(1, depth));
  return MIN_PX_PER_S + (MAX_PX_PER_S - MIN_PX_PER_S) * d;
}

type Axis = "x" | "y";
interface EdgeHit {
  el: HTMLElement;
  dir: -1 | 1;
  depth: number;
}

/** 한 요소가 그 축으로 지금 위치에서 dir 방향으로 더 갈 수 있는지(스크롤 가능한 overflow + 남은 거리). */
function edgeOf(el: HTMLElement, axis: Axis, x: number, y: number): EdgeHit | null {
  const cs = getComputedStyle(el);
  const ov = axis === "y" ? cs.overflowY : cs.overflowX;
  if (ov !== "auto" && ov !== "scroll") return null;
  const max = axis === "y" ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
  if (max <= 0) return null;
  const r = el.getBoundingClientRect();
  const [p, lo, hi] = axis === "y" ? [y, r.top, r.bottom] : [x, r.left, r.right];
  const [q, qlo, qhi] = axis === "y" ? [x, r.left, r.right] : [y, r.top, r.bottom];
  // 손이 그 스크롤러 **안**일 때만 — 밖까지 가장자리로 치면 잡는 순간부터 엉뚱한 쪽이 흐른다.
  if (p < lo || p > hi || q < qlo || q > qhi) return null;
  const edge = autoScrollEdgePx(hi - lo);
  const pos = axis === "y" ? el.scrollTop : el.scrollLeft;
  if (p <= lo + edge && pos > 0) return { el, dir: -1, depth: (lo + edge - p) / edge };
  if (p >= hi - edge && pos < max) return { el, dir: 1, depth: (p - (hi - edge)) / edge };
  return null;
}

/** 손 아래 요소부터 위로 올라가며 그 축의 가장자리에 걸린 첫 스크롤러. `within` 이면 그 요소만 본다. */
function findEdge(x: number, y: number, axis: Axis, within?: HTMLElement): EdgeHit | null {
  if (within) return edgeOf(within, axis, x, y);
  let el = document.elementFromPoint(x, y) as HTMLElement | null;
  while (el && el !== document.documentElement) {
    const hit = edgeOf(el, axis, x, y);
    if (hit) return hit;
    el = el.parentElement;
  }
  return null;
}

/**
 * 드래그 하나 동안 쓰는 자동 스크롤. `track(x, y)` 를 pointermove 마다 부르고 끝나면 `stop()`.
 * 포인터가 가만히 있어도 루프(rAF)가 계속 밀고, 민 프레임마다 `onScrolled` 를 부른다 — 손 아래 대상이
 * 바뀌었으니 호버·선택을 다시 계산하는 자리다(pointermove 가 안 오므로).
 * `within` — 이 스크롤러만 민다(칸반 상자 선택: 그 열 목록만, 보드 가로 스크롤은 건드리지 않음).
 */
export function createEdgeAutoScroll(onScrolled: () => void, within?: HTMLElement) {
  let x = 0;
  let y = 0;
  let raf = 0;
  let last = 0;
  const since: Record<Axis, number | null> = { x: null, y: null };
  const acc: Record<Axis, number> = { x: 0, y: 0 };

  const frame = (t: number) => {
    raf = 0;
    const dt = Math.min(AUTO_SCROLL_MAX_DT_MS, Math.max(0, t - last));
    last = t;
    let live = false;
    let moved = false;
    for (const axis of ["x", "y"] as const) {
      const hit = findEdge(x, y, axis, within);
      if (!hit) {
        since[axis] = null;
        acc[axis] = 0;
        continue;
      }
      live = true;
      if (since[axis] === null) since[axis] = t;
      if (t - since[axis]! < AUTO_SCROLL_DWELL_MS) continue;
      acc[axis] += (hit.dir * autoScrollSpeed(hit.depth) * dt) / 1000;
      const whole = Math.trunc(acc[axis]);
      if (whole === 0) continue;
      acc[axis] -= whole;
      if (axis === "y") hit.el.scrollTop += whole;
      else hit.el.scrollLeft += whole;
      moved = true;
    }
    if (moved) onScrolled();
    if (live) raf = requestAnimationFrame(frame);
  };

  return {
    track(px: number, py: number) {
      x = px;
      y = py;
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    },
    stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      since.x = since.y = null;
    },
  };
}
