import { t } from "../i18n/t";
import { preloadIntentProps } from "../lib/lazyPreload";
import { MobileBriefTab, MobileChatTab, MobileHabitsTab, MobileNotesTab, MobileSettings } from "./lazyMobile";
import { TAB_ORDER, type MobileTab } from "./mobileScreens";

const TAB_PRELOAD: Partial<Record<MobileTab, { preload: () => Promise<void> }>> = {
  brief: MobileBriefTab,
  habits: MobileHabitsTab,
  notes: MobileNotesTab,
  chat: MobileChatTab,
  settings: MobileSettings,
};

/** 탭 라벨의 i18n 키 — 머리 줄 제목도 같은 키를 쓴다. */
export const TAB_LABEL_KEY: Record<MobileTab, string> = {
  brief: "mobile.brief_tab",
  habits: "mobile.tab_habits",
  notes: "mobile.tab_filter",
  chat: "mobile.tab_chat",
  settings: "mobile.tab_settings",
};

// 목업(v2-app.html `P`)의 24px 선 아이콘 — 폰 탭 전용이라 공용 icons.tsx 를 건드리지 않는다.
const TAB_PATH: Record<MobileTab, React.ReactNode> = {
  brief: <path d="M4 6h16M4 12h11M4 18h7" />,
  habits: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 12.2l2.4 2.4 4.6-4.8" />
    </>
  ),
  notes: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M14 3v5h5" />
    </>
  ),
  chat: <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />,
  settings: (
    <>
      <path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1" />
      <circle cx="15" cy="6" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="18" r="2" />
    </>
  ),
};

export function MobileTabBar({ tab, onTab, chat = true }: { tab: MobileTab; onTab: (next: MobileTab) => void; chat?: boolean }) {
  return (
    <nav className="mobile-tabs" aria-label={t("mobile.tabs_label")}>
      {TAB_ORDER.filter((id) => id !== "chat" || chat).map((id) => {
        const target = TAB_PRELOAD[id];
        return (
          <button
            key={id}
            type="button"
            className="mobile-tab"
            aria-current={tab === id ? "page" : undefined}
            aria-label={t(TAB_LABEL_KEY[id])}
            title={t(TAB_LABEL_KEY[id])}
            {...(target ? preloadIntentProps(target) : undefined)}
            onClick={() => onTab(id)}
          >
            <span className="mobile-tab-mark">
              <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
                {TAB_PATH[id]}
              </svg>
            </span>
          </button>
        );
      })}
    </nav>
  );
}
