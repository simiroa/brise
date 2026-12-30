import { useEffect } from "react";
import { callSilent } from "./invoke";
import { useSettingsStore } from "../stores/settings";
import { useFeatureBriefStore } from "../stores/featureBrief";
import { ARROW_GUIDE, FEATURE_BRIEF_SEED_SENTINEL_V2 } from "./featureBriefs";
import { arrowSeenId, outwardArrows, type DataArrow } from "./dataMap";
import type { CollectSourceListOutput } from "./commands.gen";

/**
 * 작동 안내 자동 표시의 단일 관문 (GRILL-2026-11-20 Q5, DESIGN.md §안내 "자동으로 띄우는 때").
 *
 * 규칙 하나: **데이터 지도에 PC 밖으로 나가는 화살표가 새로 생길 때만** 그 화살표의 안내를 띄운다.
 * 판정(화살표가 있나)은 lib/dataMap.ts 하나 — 이 훅은 "전에 없었고 지금 있다 + 아직 안 봤다"만 본다.
 * 호출하는 쪽(AI 켜기·제공자 바꾸기·동기화 켜기·웹 검색 켜기·지역 켜기)은 자기 핸들러에서 한 줄로 부른다.
 *
 * "본 것" 기록은 화살표 단위(`arrow:ai` …)이고, 뜬 순간 기록한다(ESC 로 닫는 사람이 매번 다시 보지 않게).
 */
export function useFeatureBriefTrigger(): (arrow: DataArrow, wasOut: boolean, nowOut: boolean) => void {
  const open = useFeatureBriefStore((s) => s.open);
  return (arrow, wasOut, nowOut) => {
    if (wasOut || !nowOut) return;
    const { seenFeatureBriefs: seen, setSeenFeatureBriefs: setSeen } = useSettingsStore.getState();
    const id = arrowSeenId(arrow);
    if (seen.includes(id)) return;
    void setSeen([...seen, id]);
    open(ARROW_GUIDE[arrow]);
  };
}

/** 안내를 띄우지 않고 "본 것"으로만 기록 — 그 자리에 도해가 이미 인라인으로 나온 경우(온보딩 AI 단계). */
export function markArrowSeen(arrow: DataArrow): void {
  const { seenFeatureBriefs: seen, setSeenFeatureBriefs: setSeen } = useSettingsStore.getState();
  const id = arrowSeenId(arrow);
  if (!seen.includes(id)) void setSeen([...seen, id]);
}

/**
 * 소급 금지 시딩 v2 — 업데이트 직후 **이미 있는 화살표**를 본 것으로 채운다. 그다음부터 화살표가
 * 새로 생겨야만(예: 껐다 켜기, Ollama→제미니) 안내가 뜬다. 옛 v1 기록(ai_master·sync_server 같은 기능
 * 단위 id)은 판정에 더 쓰이지 않는다 — 지금 상태 기준으로 다시 채우므로 옮길 필요가 없다.
 * sentinel 이 있으면 IPC 없이 즉시 끝난다.
 */
export function useSeedFeatureBriefsOnce(): void {
  const loaded = useSettingsStore((s) => s.loaded);
  const seen = useSettingsStore((s) => s.seenFeatureBriefs);
  const setSeen = useSettingsStore((s) => s.setSeenFeatureBriefs);

  useEffect(() => {
    if (!loaded || seen.includes(FEATURE_BRIEF_SEED_SENTINEL_V2)) return;
    let cancelled = false;
    void (async () => {
      try {
        const [r, src] = await Promise.all([
          callSilent<{ settings: Record<string, unknown> }>("settings_get_all"),
          callSilent<CollectSourceListOutput>("collect_source_list", {}).catch(() => null), // silent-ok: callSilent 가 진단 로그에 남겼다 — 소스 수 0 으로 본다
        ]);
        if (cancelled) return;
        const present = outwardArrows({ settings: r.settings, collectSources: src?.sources?.length ?? 0 });
        const merged = Array.from(new Set([...seen, ...[...present].map(arrowSeenId), FEATURE_BRIEF_SEED_SENTINEL_V2]));
        await setSeen(merged);
      } catch {
        // callSilent 가 진단 로그에 남겼다 — sentinel 이 안 심어졌으니 다음 설정 창 오픈 때 다시 시도.
      }
    })();
    return () => {
      cancelled = true;
    };
    // loaded false→true 전환 1회에만 반응한다(seen 을 넣으면 이 effect 가 갱신해 무한 루프).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
}
