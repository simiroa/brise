import { useEffect, useState } from "react";
import { callSilent } from "../../lib/invoke";
import { reportFallback } from "../../lib/diag";
import type { DocRenderPagesOutput } from "../../lib/commands.gen";
import { IconFile } from "../icons";
import { t } from "../../i18n/t";
import { NoFormatFallback } from "./shared";

/** 처음 그리는 쪽 수 · "더 보기" 한 번에 더 그리는 쪽 수. */
const FIRST_PAGES = 5;
const MORE_PAGES = 10;

/** 쪽 하나 — SVG 문자열을 Blob URL 로 <img> 에 건다. 마운트된 쪽만 URL 을 갖고, 내려가면 revoke 한다. */
function PageImg({ svg, n }: { svg: string; n: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [svg]);
  if (!url) return null;
  return (
    <img
      src={url}
      alt={t("attachments.preview_page_n", { n })}
      data-testid="hwp-preview-page"
      // 쪽 배경은 앱 테마와 무관하게 흰색 — SVG 가 투명이면 어두운 테마에서 검은 글자가 사라진다.
      style={{ display: "block", width: "100%", maxWidth: 794, margin: "0 auto", background: "white", border: "1px solid var(--divider)", boxSizing: "border-box" }}
    />
  );
}

/**
 * HWP(5.0)·HWPX 첨부 미리보기 — rhwp 가 쪽마다 그린 SVG(doc_render_pages)를 저장 없이 세로로 보여 준다(첨부·DB 에 아무것도 안 만든다).
 * 처음 몇 쪽만 그리고 "더 보기" 로 이어 본다. 렌더 실패는 진단 기록에 남기고 일반 파일 카드(외부에서 열기)로 물러난다.
 */
export function HwpPreview({ path, onOpenExternal }: { path: string; onOpenExternal: () => void }) {
  const [state, setState] = useState<DocRenderPagesOutput | "pending" | "failed">("pending");
  const [shown, setShown] = useState(FIRST_PAGES);

  useEffect(() => {
    let cancelled = false;
    setState("pending");
    setShown(FIRST_PAGES);
    callSilent<DocRenderPagesOutput>("doc_render_pages", { file_path: path })
      .then((r) => { if (!cancelled) setState(r); })
      .catch((e: unknown) => {
        if (cancelled) return;
        const code = e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : "unknown";
        reportFallback("hwp-preview", "render_failed", `code=${code}`);
        setState("failed");
      });
    return () => { cancelled = true; };
  }, [path]);

  if (state === "failed" || (state !== "pending" && state.pages.length === 0)) {
    return <NoFormatFallback icon={<IconFile size={48} strokeWidth={1.5} style={{ color: "var(--faint)" }} />} onOpenExternal={onOpenExternal} />;
  }
  if (state === "pending") {
    return <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--faint)", fontSize: "var(--text-md)" }}>{t("attachments.preview_pages_loading")}</div>;
  }
  const more = state.pages.length - shown;
  return (
    <div className="scroll" data-testid="hwp-preview" style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", gap: "var(--space-3)", padding: "var(--space-3)" }}>
      {state.pages.slice(0, shown).map((svg, i) => (
        <PageImg key={i} svg={svg} n={i + 1} />
      ))}
      {more > 0 && (
        <button type="button" className="btn btn--sm" data-testid="hwp-preview-more" style={{ alignSelf: "center" }} onClick={() => setShown((s) => s + MORE_PAGES)}>
          {t("attachments.preview_pages_more", { n: Math.min(more, MORE_PAGES) })}
        </button>
      )}
      {more <= 0 && state.truncated && (
        <div style={{ textAlign: "center", fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("attachments.preview_pages_truncated", { n: state.page_count })}</div>
      )}
    </div>
  );
}
