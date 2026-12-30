/** 하늘을 누른 한 번(SkyTap)과, 눌렀을 때 잠깐 생겼다 사라지는 것들의 수명 — 별똥별(ShootingStars)·날씨 반응(SkyTapFx)이 같이 쓴다. */
import { useEffect, useRef, useState } from "react";

/** n 은 누를 때마다 늘고, x·y 는 카드 안 위치(%). */
export interface SkyTap {
  n: number;
  x: number;
  y: number;
}
export const NO_TAP: SkyTap = { n: 0, x: 0, y: 0 };

/** 누를 때마다 `make` 가 만든 것을 얹고, 각자 `lifeMs` 뒤에 지운다. 동시에 `max` 개까지(오래된 것부터 빠진다). */
export function useBursts<T extends { lifeMs: number }>(tap: SkyTap, max: number, make: (tap: SkyTap, live: readonly T[]) => T[]): (T & { id: string })[] {
  const [items, setItems] = useState<(T & { id: string })[]>([]);
  const live = useRef(items);
  const seen = useRef(tap.n); // 이 층이 생기기 전에 누른 것은 세지 않는다
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const makeRef = useRef(make);
  makeRef.current = make;
  useEffect(() => {
    if (tap.n === seen.current) return;
    seen.current = tap.n;
    const put = (next: (T & { id: string })[]) => {
      live.current = next;
      setItems(next);
    };
    const born = makeRef.current(tap, live.current).map((b, i) => ({ ...b, id: `${tap.n}-${i}` }));
    if (born.length === 0) return;
    put([...live.current, ...born].slice(-max));
    // 애니메이션 종료 신호가 아니라 시간으로 지운다 — 숨은 탭·모션 줄이기에선 신호가 오지 않아 요소가 남는다.
    for (const b of born) {
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        put(live.current.filter((x) => x.id !== b.id));
      }, b.lifeMs);
      timers.current.add(timer);
    }
  }, [tap, max]);
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);
  return items;
}
