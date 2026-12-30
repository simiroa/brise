import { useEffect, useMemo, useState } from "react";
import type { Attachment } from "../../lib/commands.gen";
import { useAttachmentsBase } from "../../lib/attachmentsBase";
import { getBrowserToken, isBrowser } from "../../lib/env";
import { reportFallback } from "../../lib/diag";

/** 이미지 1장 및 문서 합계 바이트 상한(§5.2). 초과 첨부는 자리표시로 대체한다. */
export const ATT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const ATT_TOTAL_MAX_BYTES = 40 * 1024 * 1024;

function encodePathSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/**
 * `att:<id>` 목록을 부모 컨텍스트에서 읽어 `blob:` URL 맵으로 풀어 준다.
 * - 데스크톱: `useAttachmentsBase()` 의 `asset://` URL 을 fetch → `blob:` 변환
 * - 모바일(`/app`): `Authorization: Bearer` 헤더로 `/api/v1/attachments/{rel_path}` 요청 → `blob:` 변환
 *   (URL 에 토큰·파일 경로를 남기지 않고 iframe 안에는 `blob:` 만 넣는다).
 * - 언마운트·재해석 시 생성한 모든 `blob:` URL 을 `URL.revokeObjectURL` 로 해제한다.
 */
export function useAttBlobs(
  attIds: readonly string[],
  attachments: readonly Attachment[],
): { map: ReadonlyMap<string, string>; loading: boolean } {
  const { baseDir, convert } = useAttachmentsBase();
  const [map, setMap] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [loading, setLoading] = useState(false);

  // 실제로 필요한 첨부 메타만 추려 안정된 키로 만든다(다른 첨부 변화에 재요청하지 않게).
  const needed = useMemo(() => {
    if (attIds.length === 0) return [];
    const byId = new Map(attachments.map((a) => [a.id, a]));
    return attIds
      .map((id) => byId.get(id))
      .filter((a): a is Attachment => Boolean(a && a.kind === "image" && a.rel_path));
  }, [attIds, attachments]);

  const neededKey = useMemo(
    () => needed.map((a) => `${a.id}:${a.rel_path ?? ""}:${a.size_bytes ?? ""}`).join("|"),
    [needed],
  );

  useEffect(() => {
    if (needed.length === 0) {
      setMap((prev) => (prev.size === 0 ? prev : new Map()));
      setLoading(false);
      return;
    }
    const browser = isBrowser();
    if (!browser && (!baseDir || !convert)) {
      // 기반 폴더 콜드 캐시 — baseDir 이 풀리면 다시 돈다.
      return;
    }

    const ctrl = new AbortController();
    const created: string[] = [];
    setLoading(true);

    void (async () => {
      const next = new Map<string, string>();
      let totalBytes = 0;
      const token = browser ? getBrowserToken() : null;

      for (const att of needed) {
        if (ctrl.signal.aborted) break;
        if (!att.rel_path) continue;
        if (att.size_bytes && att.size_bytes > ATT_IMAGE_MAX_BYTES) {
          reportFallback("html-section", "att_image_too_large", String(att.size_bytes));
          continue;
        }
        try {
          const url = browser
            ? `/api/v1/attachments/${encodePathSegments(att.rel_path)}`
            : convert!(`${baseDir}/${att.rel_path}`);
          const init: RequestInit = { signal: ctrl.signal };
          if (browser && token) {
            init.headers = { Authorization: `Bearer ${token}` };
          }
          const res = await fetch(url, init);
          if (!res.ok) {
            reportFallback("html-section", "att_fetch_http", String(res.status));
            continue;
          }
          const blob = await res.blob();
          if (ctrl.signal.aborted) break;
          if (blob.size > ATT_IMAGE_MAX_BYTES || totalBytes + blob.size > ATT_TOTAL_MAX_BYTES) {
            reportFallback("html-section", "att_total_cap_exceeded", String(blob.size));
            continue;
          }
          totalBytes += blob.size;
          const objUrl = URL.createObjectURL(blob);
          created.push(objUrl);
          next.set(att.id, objUrl);
        } catch {
          if (!ctrl.signal.aborted) {
            reportFallback("html-section", "att_fetch_failed");
          }
        }
      }

      if (!ctrl.signal.aborted) {
        setMap(next);
        setLoading(false);
      } else {
        for (const u of created) URL.revokeObjectURL(u);
      }
    })();

    return () => {
      ctrl.abort();
      for (const u of created) URL.revokeObjectURL(u);
    };
    // neededKey 가 needed 내용을 대표한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neededKey, baseDir, convert]);

  return { map, loading };
}
