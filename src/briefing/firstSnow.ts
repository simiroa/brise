/**
 * 첫눈(그 겨울의 첫 눈 오는 날) 판정 — 9월 1일부터 한 "겨울"로 센다. 이 기기에 `{season, day}` 하나만 적어 둔다(localStorage, 설정 키 아님).
 * 눈이 올 때 그 겨울 기록이 없으면 오늘을 첫눈 날로 기록하고, 그날 안에는 계속 true. 저장이 막히면(사생활 모드 등) 조용히 false — 연출 하나가 빠질 뿐이다.
 */
import { isoLocal } from "../lib/dateUtils";
const KEY = "brise.weather.firstSnow.v1";
type Rec = { season: number; day: string };

/** 9월 1일이 새 겨울의 시작 — 1~8월은 전년도 겨울. */
export const snowSeasonOf = (d: Date): number => (d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1);

function store(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // silent-ok: 저장소 접근 자체가 막힌 환경
  }
}

export function firstSnowToday(snowing: boolean, now: Date, st: Pick<Storage, "getItem" | "setItem"> | null = store()): boolean {
  if (!st) return false;
  const season = snowSeasonOf(now);
  const day = isoLocal(now);
  let rec: Rec | null = null;
  try {
    rec = JSON.parse(st.getItem(KEY) ?? "null") as Rec | null;
  } catch {
    rec = null; // silent-ok: 깨진 기록 — 없는 것으로 본다
  }
  if (rec && rec.season === season) return rec.day === day;
  if (!snowing) return false;
  try {
    st.setItem(KEY, JSON.stringify({ season, day }));
  } catch {
    return false; // silent-ok: 저장 실패 — 기록 없이는 1회성을 보장 못 하니 연출하지 않는다
  }
  return true;
}
