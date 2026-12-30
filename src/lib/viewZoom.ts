// 섹션 안 보기 배율 — Ctrl+휠(트랙패드 핀치 포함)로 크게/작게. 섹션마다 따로 기억한다(다시 열어도 그대로, 이 기기 안에서만).
// 글(마크다운)은 글자 배율 --fs 에 곱하고, 시트·HTML 계열은 CSS zoom, 관계도는 자체 휠 확대(React Flow)를 쓴다.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

export const VIEW_ZOOM_MIN = 0.5;
export const VIEW_ZOOM_MAX = 3;
const KEY = "brise.viewZoom";
const MAX_ENTRIES = 300;

let map: Record<string, number> = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "number" && v >= VIEW_ZOOM_MIN && v <= VIEW_ZOOM_MAX)) as Record<string, number>;
  } catch {
    return {}; // silent-ok: 저장된 배율이 깨졌으면 전부 100% 에서 다시 시작한다.
  }
})();
const subs = new Set<() => void>();
const clamp = (z: number) => Math.min(VIEW_ZOOM_MAX, Math.max(VIEW_ZOOM_MIN, Math.round(z * 100) / 100));

function persist() {
  try {
    const keys = Object.keys(map);
    if (keys.length > MAX_ENTRIES) for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete map[k]; // 오래된 것부터 버린다
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    // silent-ok: 저장소가 막힌 환경 — 이번 실행 동안만 기억한다.
  }
}

export function getViewZoom(key: string): number {
  return map[key] ?? 1;
}
export function setViewZoom(key: string, z: number): void {
  const v = clamp(z);
  if (v === getViewZoom(key)) return;
  map = { ...map };
  if (v === 1) delete map[key];
  else {
    delete map[key]; // 최근에 만진 것이 뒤로
    map[key] = v;
  }
  persist();
  subs.forEach((f) => f());
}

/** 섹션 하나의 배율 [값, 바꾸기]. key 가 null 이면 항상 1. */
export function useViewZoom(key: string | null): [number, (z: number) => void] {
  const z = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => (key ? getViewZoom(key) : 1),
  );
  return [z, (v) => key && setViewZoom(key, v)];
}

/** Ctrl+휠 한 번이 만드는 다음 배율 — 휠 한 칸(100)은 약 14%, 트랙패드 핀치의 작은 델타는 그만큼만. */
export const nextZoom = (z: number, deltaY: number) => clamp(z * Math.exp(-deltaY * 0.0015));

/** el 안에서 Ctrl+휠이면 브라우저 확대 대신 우리 배율을 바꾼다. get/set 은 호출 때마다 최신 값을 쓴다. */
export function useCtrlWheelZoom(el: HTMLElement | null, get: () => number, set: (z: number) => void): void {
  const g = useRef(get);
  const s = useRef(set);
  g.current = get;
  s.current = set;
  useEffect(() => {
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      s.current(nextZoom(g.current(), e.deltaY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [el]);
}

/** 배율이 바뀔 때 잠깐(1초) 떠서 지금 몇 %인지 알려 주는 말풍선. 100% 로 돌아가면 사라진다. */
export function useZoomHint(zoom: number): number | null {
  const [shown, setShown] = useState<number | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false; // 열 때는 알리지 않는다 — 바뀔 때만
      return;
    }
    setShown(zoom);
    const id = window.setTimeout(() => setShown(null), 1000);
    return () => window.clearTimeout(id);
  }, [zoom]);
  return shown;
}
