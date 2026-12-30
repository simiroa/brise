import { useEffect, useState } from "react";
import { ModalShell } from "../ModalShell";
import { t } from "../../i18n/t";
import { callSilent } from "../../lib/invoke";
import { openSettings } from "../../lib/openSettings";
import { useFeatureBriefStore } from "../../stores/featureBrief";
import { getFeatureBrief } from "../../lib/featureBriefs";
import { ConceptFigure, type GuideSnapshot } from "../guide/ConceptFigure";
import type { CollectSourceListOutput } from "../../lib/commands.gen";

/**
 * 작동 안내 모달 (= 옛 기능 브리핑. DESIGN.md §안내, PLAN-2026-11-20-guide-structure).
 *
 * 슬롯 고정: 제목 · 한 줄 요약 · 개념 도해(이 기능 칸 강조) · 관련 개념 칩 · 푸터 [설정 열기][알겠습니다].
 * 본문 문단·"자세히" 펼침은 없다.
 *
 * 여는 쪽: 제목 옆 ?(설정 페이지·카드·챗) · 넛지 칩 ⋯ · 빈 상태 링크 → `useFeatureBriefStore.open(id)`,
 * 자동 표시는 useFeatureBrief.ts 의 화살표 판정만. 마운트 지점은 설정 창(SettingsPanel)과 본 창(App) 둘 —
 * 웹뷰마다 스토어가 따로라 각 창이 자기 모달을 연다. activeId 가 null 이면 아무 것도 그리지 않는다.
 */
export function FeatureBriefModal() {
  const activeId = useFeatureBriefStore((s) => s.activeId);
  const open = useFeatureBriefStore((s) => s.open);
  const close = useFeatureBriefStore((s) => s.close);
  const [snap, setSnap] = useState<GuideSnapshot | null>(null);

  const brief = activeId ? getFeatureBrief(activeId) : undefined;
  const live = brief ? brief.figure === "data_map" || brief.figure === "connect" || brief.figure === "collect" : false;

  // 살아있는 도해는 열 때 한 번 설정 원시값을 읽는다(읽기 전용). 실패하면 중립 그림으로 남는다.
  useEffect(() => {
    if (!live) return;
    let alive = true;
    void (async () => {
      try {
        const [r, src] = await Promise.all([
          callSilent<{ settings: Record<string, unknown> }>("settings_get_all"),
          callSilent<CollectSourceListOutput>("collect_source_list", {}).catch(() => null), // silent-ok: callSilent 가 진단 로그에 남겼다 — 소스 수만 모름
        ]);
        if (alive) setSnap({ settings: r.settings, collectSources: src?.sources?.length ?? 0 });
      } catch {
        // callSilent 가 진단 로그에 남겼다 — 도해는 상태 없이 그린다.
      }
    })();
    return () => {
      alive = false;
    };
  }, [activeId, live]);

  if (!brief) return null;

  const goSettings = () => {
    if (brief.settingsTarget) void openSettings(brief.settingsTarget);
    close();
  };

  const footer = (
    <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
      {brief.settingsTarget ? (
        <button type="button" className="btn" data-testid="feature-brief-settings" onClick={goSettings}>
          {t("guide.open_settings")}
        </button>
      ) : null}
      <button type="button" className="btn btn-primary" data-testid="feature-brief-ack" onClick={close}>
        {t("guide.ack")}
      </button>
    </div>
  );

  return (
    <ModalShell title={t(brief.titleKey)} onClose={close} width={600} footer={footer}>
      <div className="guide-modal" data-testid={`feature-brief-modal-${brief.id}`}>
        <p className="guide-modal__summary">{t(brief.summaryKey)}</p>
        <ConceptFigure figure={brief.figure} highlight={brief.highlight} snap={live ? snap : null} />
        {brief.related && brief.related.length > 0 ? (
          <div className="guide-modal__related" data-testid="feature-brief-related">
            {brief.related.map((id) => {
              const r = getFeatureBrief(id);
              return r ? (
                <button key={id} type="button" className="chip" onClick={() => open(id)}>
                  {t(r.titleKey)}
                </button>
              ) : null;
            })}
          </div>
        ) : null}
      </div>
    </ModalShell>
  );
}
