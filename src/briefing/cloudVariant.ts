/**
 * 구름 노이즈의 모양 번호 — 히어로 하늘을 누르면 하나씩 넘어가고(이스터에그), 고른 모양은 이 기기에 남아 다음에도 그 모양이다.
 * 저장이 막혀도(사생활 모드 등) 이번 화면에서만 바뀔 뿐이다.
 */
import { useCallback, useState } from "react";

const KEY = "brise.sky.cloudVariant.v1";

function read(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0; // silent-ok: 저장소가 막힌 환경 — 처음 모양으로
  }
}

export function useCloudVariant(): [number, () => void] {
  const [variant, setVariant] = useState(read);
  const shift = useCallback(() => {
    const next = variant + 1;
    setVariant(next);
    try {
      localStorage.setItem(KEY, String(next));
    } catch {
      // silent-ok: 저장 실패 — 다음에 열면 이전 모양일 뿐
    }
  }, [variant]);
  return [variant, shift];
}
