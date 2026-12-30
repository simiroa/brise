/** 폰 전용 지연 화면의 한 곳 — 청크 로드 실패 복구(`mobileLazy`)와 화면 정의. */
import type { ComponentType } from "react";
import { lazyPreload, type LazyPreloadOptions, type PreloadableComponent } from "../lib/lazyPreload";
import { reportFallback } from "../lib/diag";

const CHUNK_ERR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;
const CHUNK_RELOAD_KEY = "brise_mobile_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return CHUNK_ERR_RE.test(msg);
}

/** PC 재빌드 직후 청크 404 시 온라인 + 15초 쿨다운 밖이면 1회 새로고침으로 복구한다. */
export function tryRecoverChunkError(
  err: unknown,
  name: string,
  reloadFn: () => void = () => window.location.reload(),
  now = Date.now(),
): boolean {
  if (!isChunkLoadError(err)) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    const prev = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
    if (prev > 0 && now - prev < CHUNK_RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    // silent-ok: 저장소 접근 불가 시 1회 새로고침 허용
  }
  reportFallback("mobile-lazy", "chunk_reload", name);
  reloadFn();
  return true;
}

export function mobileLazy<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  opts: LazyPreloadOptions,
): PreloadableComponent<T> {
  return lazyPreload(
    () =>
      loader().catch((err: unknown) => {
        if (tryRecoverChunkError(err, opts.name)) {
          return new Promise<{ default: T }>(() => {});
        }
        throw err;
      }),
    opts,
  );
}

/**
 * 쓰기 화면은 Tiptap(ProseMirror, ~700KB)을 물고 있어 폰 부팅 번들에서 뺀다 — 쓰기 버튼에 손이 닿을 때 미리 받는다(`preloadIntentProps`).
 * 지연 화면 레지스트리는 원래 `src/lazySurfaces.ts` 한 곳이지만, 그 파일을 MobileApp 이 정적으로 불러오면 모든 창의 지연 화면 표(~38KB)가
 * 폰 부팅 집합에 딸려 온다(2026-12-02 실측: boot_mobile_js +42KB). 폰 전용 지연 화면은 여기서 `lazyPreload` 로 한 번만 정의한다.
 * 이 이유가 사라지면(레지스트리가 쪼개지면) lazySurfaces.ts 로 합친다.
 */
export const MobileBriefTab = mobileLazy(() => import("./MobileBriefTab").then((m) => ({ default: m.MobileBriefTab })), { name: "MobileBriefTab" });
export const MobileHabitsTab = mobileLazy(() => import("./MobileHabitsTab").then((m) => ({ default: m.MobileHabitsTab })), { name: "MobileHabitsTab" });
export const MobileChatTab = mobileLazy(() => import("./MobileChatTab").then((m) => ({ default: m.MobileChatTab })), { name: "MobileChatTab" });
export const MobileNotesTab = mobileLazy(() => import("./MobileNotesTab").then((m) => ({ default: m.MobileNotesTab })), { name: "MobileNotesTab" });
export const MobileSettings = mobileLazy(() => import("./MobileSettings").then((m) => ({ default: m.MobileSettings })), { name: "MobileSettings" });
export const MobileSyncScreen = mobileLazy(() => import("./MobileSyncScreen").then((m) => ({ default: m.MobileSyncScreen })), { name: "MobileSyncScreen" });
export const MobileAiResultSheet = mobileLazy(() => import("./MobileAiResultSheet").then((m) => ({ default: m.MobileAiResultSheet })), { name: "MobileAiResultSheet" });
export const MobileNote = mobileLazy(() => import("./MobileNote").then((m) => ({ default: m.MobileNote })), { name: "MobileNote" });
export const MobileQaOverlay = mobileLazy(() => import("./MobileQaOverlay").then((m) => ({ default: m.MobileQaOverlay })), { name: "MobileQaOverlay" });
