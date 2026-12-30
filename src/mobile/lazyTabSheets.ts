import { mobileLazy } from "./lazyMobile";

/** 탭 화면 내부에서만 지연 로드하는 보조 시트 — MobileApp 부팅 청크의 `__vite__mapDeps`에서 분리한다. */
export const MobileDaySheet = mobileLazy(() => import("./MobileDaySheet").then((m) => ({ default: m.MobileDaySheet })), {
  name: "MobileDaySheet",
});
export const MobileAiCreateSheet = mobileLazy(
  () => import("./MobileAiCreateSheet").then((m) => ({ default: m.MobileAiCreateSheet })),
  { name: "MobileAiCreateSheet" },
);
export const MobileActionLogSheet = mobileLazy(
  () => import("./MobileActionLogSheet").then((m) => ({ default: m.MobileActionLogSheet })),
  { name: "MobileActionLogSheet" },
);
