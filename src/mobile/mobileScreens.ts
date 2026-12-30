/** 하단 탭 다섯(목업 v2-app.html §30 이후, 계획 D4) — 순서가 곧 탭 순서다. */
export const TAB_ORDER = ["brief", "habits", "notes", "chat", "settings"] as const;
export type MobileTab = (typeof TAB_ORDER)[number];
