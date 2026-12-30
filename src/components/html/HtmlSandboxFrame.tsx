import { useEffect, useMemo, useRef, useState } from "react";
import type { Attachment } from "../../lib/commands.gen";
import { htmlKindLabelKey, type HtmlFamilyKind } from "../../lib/sectionKind";
import { useSettingsStore } from "../../stores/settings";
import { resolveTheme } from "../../lib/appearance";
import { reportFallback } from "../../lib/diag";
import { t } from "../../i18n/t";
import {
  HTML_SANDBOX_ATTR,
  buildSrcdocDocument,
  buildThemeStyleCss,
  collectAttIds,
  sanitizeHtmlSection,
  substituteAttRefs,
} from "./sanitizeHtml";
import { useAttBlobs } from "./useAttBlobs";

const MIN_FRAME_HEIGHT = 120;
/** 설계 크기(designSize)로 고정한 프레임은 기본 본문 여백·스크롤을 끈다(부모가 이 크기를 CSS 로 축소 — 쪽 그림 썸네일). */
const FIXED_SIZE_CSS = "<style>html,body{padding:0!important;overflow:hidden}</style>";
const MAX_FRAME_HEIGHT = 120000; // 쪽 그림 수십 장(HWP 쪽 보기)도 안쪽 스크롤 없이 한 흐름으로 — 이보다 길면 프레임 안에서 스크롤

export interface HtmlSandboxFrameProps {
  /** 원본 HTML 문자열. 렌더 직전 sanitizer + 메타 CSP 를 거친다. */
  html: string;
  /** HTML 계열 섹션 종류(기본 `"page"`). iframe title·기본 프로필에 쓰인다. */
  kind?: HtmlFamilyKind;
  /** `att:<id>` 해석에 쓸 노트의 첨부 목록. 생략 시 `att:` 참조는 자리표시로 렌더된다. */
  attachments?: readonly Attachment[];
  /** 이 섹션이 든 노트 — `data-b="view"` 데이터 블록(K6)이 **같은 노트**의 시트·섹션만 읽는다. 없으면 블록은 자리표시. */
  noteId?: string;
  /** 설계 크기(px)로 고정하고 자동 높이 측정을 끈다. 축소는 부모(PageThumbs)가 CSS 로 한다. */
  designSize?: { w: number; h: number };
  /** 문서 인쇄 등 부모가 iframe 에 접근해야 할 때(contentWindow.print). */
  frameRef?: React.Ref<HTMLIFrameElement>;
  /** 프레임 안에서 Ctrl+휠 — 확대·축소(lib/viewZoom). iframe 안 휠은 부모로 안 올라와서 문서에 직접 건다. 브라우저 기본 확대는 막는다. */
  onZoomWheel?: (deltaY: number) => void;
  /** 크기 상한 초과 등 렌더 폴백이 발생했을 때 호출(코드 보기로 전환 안내용). */
  onFallback?: (reason: "too_large") => void;
  /** 미리보기(좌측 패널 등)처럼 고정 최대 높이로 제한할 때. */
  maxHeight?: number;
  className?: string;
}

/**
 * HTML 섹션 공용 샌드박스 렌더러(안 B 확정 — 데스크톱·모바일·미리보기 단일 구현).
 * - `sandbox="allow-same-origin"` (`allow-scripts` 절대 금지) + DOMPurify/CSS/`href` sanitizer + 강화 메타 CSP
 * - 부모 `ResizeObserver` 로 스크립트 없이 자동 높이 맞춤
 * - 다크/라이트·외형 토큰 변경 시 `<style id="__brise_theme">` 인플레이스 교체(스크롤 보존·무깜빡임)
 */
export function HtmlSandboxFrame({
  html,
  kind = "page",
  attachments = [],
  noteId,
  designSize,
  frameRef,
  onZoomWheel,
  onFallback,
  maxHeight,
  className,
}: HtmlSandboxFrameProps) {
  const zoomWheelRef = useRef(onZoomWheel);
  zoomWheelRef.current = onZoomWheel;
  const themePref = useSettingsStore((s) => s.theme);
  const accent = useSettingsStore((s) => s.accent);
  const bgDim = useSettingsStore((s) => s.bgDim);
  const bgTone = useSettingsStore((s) => s.bgTone);
  const fontFamily = useSettingsStore((s) => s.fontFamily);
  const theme = resolveTheme(themePref);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>(MIN_FRAME_HEIGHT);
  const loadedRef = useRef(false);

  const sanitized = useMemo(() => sanitizeHtmlSection(html), [html]);
  const attIds = useMemo(() => collectAttIds(sanitized.html), [sanitized.html]);
  const { map: attBlobs } = useAttBlobs(attIds, attachments);

  const resolvedBody = useMemo(
    () => substituteAttRefs(sanitized.html, attBlobs, t("editor.html_image_unavailable")),
    [sanitized.html, attBlobs],
  );

  // K6 데이터 블록 — 부모가 치환한다(지연 청크). 첫 결과 전에는 빈 화면(조건 글이 비치지 않게), 본문이 바뀌면 앞 결과를 둔 채 다시 읽는다.
  const hasBlocks = resolvedBody.includes('data-b="view"');
  const [blocks, setBlocks] = useState<string | null>(null);
  useEffect(() => {
    if (!hasBlocks) return;
    let live = true;
    void import("../../lib/viewBlock/resolve")
      .then((m) => m.resolveViewBlocks(resolvedBody, noteId))
      .then((h) => live && setBlocks(h))
      .catch(() => reportFallback("view-block", "resolve_failed"));
    return () => {
      live = false;
    };
  }, [hasBlocks, resolvedBody, noteId]);
  const finalBody = hasBlocks ? (blocks ?? "") : resolvedBody;

  // 초기 srcdoc 에 들어갈 테마 CSS. 이후 테마/강조색만 바뀔 때는 아래 effect 가 `<style id="__brise_theme">` 를
  // 인플레이스로 갈아끼워 srcdoc 재로드·스크롤 초기화를 막는다(P0-3 실측: 4.4ms vs 33.6ms).
  const themeCss = useMemo(
    () => buildThemeStyleCss(theme),
    // 외형 토큰이 바뀔 때 getComputedStyle 을 다시 읽는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theme, accent, bgDim, bgTone, fontFamily],
  );
  const themeCssRef = useRef(themeCss);
  themeCssRef.current = themeCss;

  const srcdoc = useMemo(
    () => (sanitized.truncated || (hasBlocks && blocks === null) ? "" : buildSrcdocDocument((designSize ? FIXED_SIZE_CSS : "") + finalBody, themeCssRef.current, kind)),
    [finalBody, sanitized.truncated, hasBlocks, blocks, kind, designSize],
  );

  useEffect(() => {
    if (sanitized.truncated) onFallback?.("too_large");
  }, [sanitized.truncated, onFallback]);

  // 인플레이스 테마 동기화(스크롤 위치 유지, 재로드 없음).
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !loadedRef.current) return;
    try {
      const doc = iframe.contentDocument;
      const tag = doc?.getElementById("__brise_theme");
      if (tag) tag.textContent = themeCss;
    } catch {
      reportFallback("html-section", "theme_sync_failed");
    }
  }, [themeCss]);

  // 스크립트 없는 자동 높이 측정(ResizeObserver + 이미지 로드 추종).
  useEffect(() => {
    loadedRef.current = false;
    const iframe = iframeRef.current;
    if (!iframe || !srcdoc || designSize) return;

    let ro: ResizeObserver | null = null;
    const measure = () => {
      try {
        const doc = iframe.contentDocument;
        if (!doc) return;
        const h = Math.max(
          doc.documentElement?.scrollHeight ?? 0,
          doc.body?.scrollHeight ?? 0,
          MIN_FRAME_HEIGHT,
        );
        const cap = maxHeight ?? MAX_FRAME_HEIGHT;
        setHeight(Math.min(h, cap));
      } catch {
        // silent-ok: jsdom 등 contentDocument 측정 미지원 환경은 MIN_FRAME_HEIGHT 유지
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !zoomWheelRef.current) return;
      e.preventDefault();
      zoomWheelRef.current(e.deltaY);
    };
    let wheelDoc: Document | null = null;
    const onLoad = () => {
      loadedRef.current = true;
      try {
        wheelDoc?.removeEventListener("wheel", onWheel);
        wheelDoc = iframe.contentDocument;
        wheelDoc?.addEventListener("wheel", onWheel, { passive: false });
      } catch {
        // silent-ok: 문서에 못 닿는 환경(jsdom 일부)은 프레임 안 Ctrl+휠만 안 된다.
      }
      // 로드 직전 테마가 바뀌었을 수 있으므로 최신 토큰 반영
      try {
        const doc = iframe.contentDocument;
        const tag = doc?.getElementById("__brise_theme");
        if (tag && tag.textContent !== themeCssRef.current) {
          tag.textContent = themeCssRef.current;
        }
        measure();
        if (doc && typeof ResizeObserver !== "undefined") {
          ro?.disconnect();
          ro = new ResizeObserver(() => requestAnimationFrame(measure)); // 같은 프레임에 크기를 되먹임하면 "ResizeObserver loop" 오류가 뜬다
          if (doc.documentElement) ro.observe(doc.documentElement);
          if (doc.body) ro.observe(doc.body);
        }
      } catch {
        reportFallback("html-section", "height_observe_failed");
      }
    };

    iframe.addEventListener("load", onLoad);
    return () => {
      iframe.removeEventListener("load", onLoad);
      wheelDoc?.removeEventListener("wheel", onWheel);
      ro?.disconnect();
    };
  }, [srcdoc, maxHeight, designSize]);

  if (sanitized.truncated) {
    return (
      <div className="html-section__fallback" data-testid="html-section-fallback">
        {t("editor.html_too_large")}
      </div>
    );
  }

  return (
    <div className={className ? `html-section__frame-wrap ${className}` : "html-section__frame-wrap"}>
      <iframe
        ref={(el) => {
          iframeRef.current = el;
          if (typeof frameRef === "function") frameRef(el);
          else if (frameRef) (frameRef as React.MutableRefObject<HTMLIFrameElement | null>).current = el;
        }}
        data-testid="html-sandbox-iframe"
        title={t(htmlKindLabelKey(kind))}
        sandbox={HTML_SANDBOX_ATTR}
        srcDoc={srcdoc}
        className="html-section__iframe"
        style={designSize ? { width: designSize.w, height: designSize.h, colorScheme: theme } : { height, colorScheme: theme }}
      />
    </div>
  );
}
