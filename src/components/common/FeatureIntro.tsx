import { useEffect, useState } from "react";
import { t } from "../../i18n/t";
import { useSettingsStore } from "../../stores/settings";
import { getFeatureIntro } from "../../lib/featureIntros";
import { IconHelp, IconInfo } from "../icons";
import "./featureIntro.css";

/**
 * 기능 첫 진입 안내(lib/featureIntros.ts). 처음 그 화면에 들어오면 한 번 열린다. 뜬 순간 "본 것"으로
 * 기록한다 — 시작하기를 눌러야 기능을 쓸 수 있으니 따로 확인을 기다리지 않는다(그릴 2026-10-30).
 * 다시 보기는 호스트가 `?` 버튼(FeatureIntroHelpButton)으로 `show()` 를 부른다.
 */
export function useFeatureIntro(id: string | undefined) {
  const [open, setOpen] = useState(false);
  const loaded = useSettingsStore((s) => s.loaded);

  useEffect(() => {
    setOpen(false);
    const intro = getFeatureIntro(id);
    if (!intro || !loaded || useSettingsStore.getState().seenFeatureBriefs.includes(intro.id)) return;
    let alive = true;
    void intro.wasUsed().then((used) => {
      const { seenFeatureBriefs, setSeenFeatureBriefs } = useSettingsStore.getState();
      if (!alive || seenFeatureBriefs.includes(intro.id)) return;
      void setSeenFeatureBriefs([...seenFeatureBriefs, intro.id]);
      if (!used) setOpen(true);
    });
    return () => {
      alive = false;
    };
  }, [id, loaded]);

  return { open, show: () => setOpen(true), close: () => setOpen(false) };
}

/** 호스트 영역(position: relative) 전체를 덮고 카드를 한가운데 둔다 — 한쪽에 치우치지 않는다. */
export function FeatureIntroOverlay({ id, onClose }: { id: string; onClose: () => void }) {
  const intro = getFeatureIntro(id);
  if (!intro) return null;
  const titleId = `feature-intro-${intro.id}`;
  return (
    <div className="feature-intro" data-testid={`feature-intro-${intro.id}`}>
      <div className="overlay feature-intro__card" role="group" aria-labelledby={titleId}>
        <div id={titleId} className="feature-intro__title">{t(intro.titleKey)}</div>
        <ol className="feature-intro__steps">
          {intro.stepKeys.map((k) => (
            <li key={k}>{t(k)}</li>
          ))}
        </ol>
        {intro.noticeKey && (
          <p className="feature-intro__notice">
            <IconInfo size={16} aria-hidden="true" />
            <span>{t(intro.noticeKey)}</span>
          </p>
        )}
        <div className="feature-intro__foot">
          <button type="button" className="btn btn-primary" onClick={onClose} autoFocus data-testid="feature-intro-start">
            {t("featureIntro.start")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function FeatureIntroHelpButton({ onClick, className = "icon-btn" }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      className={className}
      aria-label={t("featureIntro.help")}
      title={t("featureIntro.help")}
      onClick={onClick}
      data-testid="feature-intro-help"
    >
      <IconHelp size={14} strokeWidth={2} />
    </button>
  );
}
