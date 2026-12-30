/**
 * Q6 W4 링크 카드 메모리 캐시 + `link_card_resolve` IPC 호출 조율.
 *
 * - 키는 `target.canonicalUrl` (`watch?v=`, `youtu.be/`, `/shorts/` 가 같은 캐시를 공유).
 * - 동시에 같은 URL 을 여는 여러 섹션/문단은 하나의 IPC 호출로 묶는다(in-flight dedupe).
 * - `callSilent` 로만 불러 실패 시 사용자 토스트를 띄우지 않고, 신규 실패는 `reportFallback`
 *   ("link_card") 에 기록한다(`cached_fail` 은 24시간 디스크 캐시 재응답이라 중복 보고 생략).
 */
import type { LinkCardResolveOutput } from "./commands.gen";
import { reportFallback, safeErrorDetail } from "./diag";
import { isBrowser } from "./env";
import { callSilent } from "./invoke";
import type { LinkCardTarget } from "./urlKind";

export type LinkCardEntry =
  | {
      status: "ok";
      provider: LinkCardTarget["provider"];
      canonicalUrl: string;
      title: string;
      siteName: string;
      thumbUrl: string | null;
    }
  | {
      status: "failed";
      provider: LinkCardTarget["provider"];
      canonicalUrl: string;
    };

const cache = new Map<string, LinkCardEntry>();
const inflight = new Map<string, Set<() => void>>();

async function toAssetUrl(filePath: string | null): Promise<string | null> {
  if (!filePath) return null;
  try {
    const core = await import("@tauri-apps/api/core");
    return core.convertFileSrc(filePath);
  } catch {
    // silent-ok: Tauri 런타임이 없는 단위 테스트/브라우저 환경에서는 썸네일 URL 만 생략한다
    return null;
  }
}

export function getLinkCardCached(canonicalUrl: string): LinkCardEntry | undefined {
  return cache.get(canonicalUrl);
}

export function requestLinkCard(target: LinkCardTarget, onSettled: () => void): void {
  const key = target.canonicalUrl;
  if (cache.has(key)) return;

  if (isBrowser()) {
    cache.set(key, { status: "failed", provider: target.provider, canonicalUrl: key });
    return;
  }

  let listeners = inflight.get(key);
  if (listeners) {
    listeners.add(onSettled);
    return;
  }
  listeners = new Set([onSettled]);
  inflight.set(key, listeners);

  void (async () => {
    try {
      const res = await callSilent<LinkCardResolveOutput>("link_card_resolve", { url: key });
      if (res.status === "ok" && res.title) {
        const thumbUrl = await toAssetUrl(res.thumb_path);
        cache.set(key, {
          status: "ok",
          provider: target.provider,
          canonicalUrl: key,
          title: res.title,
          siteName: res.site_name ?? (target.provider === "youtube" ? "YouTube" : "GitHub"),
          thumbUrl,
        });
      } else {
        cache.set(key, { status: "failed", provider: target.provider, canonicalUrl: key });
        if (res.status === "failed" && res.reason !== "cached_fail") {
          reportFallback("link_card", res.reason ?? "fetch_failed", target.provider);
        }
      }
    } catch (err) {
      cache.set(key, { status: "failed", provider: target.provider, canonicalUrl: key });
      reportFallback("link_card", "ipc_failed", safeErrorDetail(err));
    } finally {
      const waiting = inflight.get(key);
      inflight.delete(key);
      if (waiting) {
        for (const fn of waiting) fn();
      }
    }
  })();
}

export function resetLinkCardCacheForTest(): void {
  cache.clear();
  inflight.clear();
}
