import { t } from "../i18n/t";
import { minutesSince } from "./syncQueue";

/** "방금 동기화 / n분 전 동기화" — 연결 화면·읽기용 사본 띠가 같은 표기를 쓴다(목업 `syncAgo()`). ts = epoch ms, 0 = 없음. */
export function syncAgoOf(ts: number, now = Date.now()): string {
  if (!ts) return t("mobile.sync_never");
  const m = minutesSince(ts, now);
  return m < 1 ? t("mobile.sync_just_now") : t("mobile.sync_minutes_ago", { n: m });
}
